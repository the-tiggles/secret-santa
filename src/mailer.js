const nodemailer = require('nodemailer');

// Which way emails go out:
//   brevo   - Brevo's HTTPS API (works on hosts that block SMTP, like Render's free plan)
//   smtp    - any SMTP server, e.g. Gmail (fine locally)
//   console - nothing configured: emails are printed to the server log
const emailMode = process.env.BREVO_API_KEY ? 'brevo' : process.env.SMTP_HOST ? 'smtp' : 'console';

const transporter =
  emailMode === 'smtp'
    ? nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: process.env.SMTP_SECURE === 'true',
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
      })
    : nodemailer.createTransport({ jsonTransport: true });

const FROM = process.env.MAIL_FROM || 'Secret Santa <santa@example.com>';

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function sendAssignment({ group, giver, receiver }) {
  const items = receiver.wishlist || [];
  const text = [
    `Hi ${giver.name},`,
    '',
    `The names have been drawn for "${group.name}" (group ${group.id}).`,
    '',
    `You are the Secret Santa for: ${receiver.name}`,
    '',
    items.length ? `${receiver.name}'s gift ideas:` : `${receiver.name} didn't add any gift ideas — get creative!`,
    ...items.map((i) => `  • ${i}`),
    '',
    ...(group.budget ? [`Gift budget: ${group.budget}`, ''] : []),
    'Remember: keep it a secret!',
  ].join('\n');

  const html = `
    <div style="font-family:Georgia,serif;max-width:520px;margin:auto;padding:24px;border:2px solid #b3202a;border-radius:12px">
      <h2 style="color:#b3202a;margin-top:0">🎅 Your Secret Santa draw</h2>
      <p>Hi ${escapeHtml(giver.name)},</p>
      <p>The names have been drawn for <strong>${escapeHtml(group.name)}</strong> (group ${escapeHtml(group.id)}).</p>
      <p style="font-size:1.3em">You are the Secret Santa for <strong style="color:#1d6b3a">${escapeHtml(receiver.name)}</strong>!</p>
      ${
        items.length
          ? `<p>${escapeHtml(receiver.name)}'s gift ideas:</p><ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>`
          : `<p>${escapeHtml(receiver.name)} didn't add any gift ideas — get creative!</p>`
      }
      ${
        group.budget
          ? `<p style="background:#fdf3e1;border-left:4px solid #1d6b3a;padding:10px 14px;border-radius:6px">💰 <strong>Gift budget:</strong> ${escapeHtml(group.budget)}</p>`
          : ''
      }
      <p><em>Remember: keep it a secret!</em></p>
      <img src="https://static.klipy.com/ii/39f2394ae36df6e199be9eb7c9fa1012/db/d4/LalmaqnQ.gif" alt="Shh, it's a secret!" width="472" style="display:block;width:100%;max-width:472px;height:auto;border:0;border-radius:8px;margin:16px auto 0">
    </div>`;

  const message = { to: giver.email, toName: giver.name, subject: `🎁 Your Secret Santa match for ${group.name}`, text, html };
  if (emailMode === 'brevo') return sendViaBrevo(message);
  const info = await transporter.sendMail({ from: FROM, to: message.to, subject: message.subject, text, html });
  if (emailMode === 'console') console.log(`[dev mail] To: ${giver.email}\n${text}\n`);
  return info;
}

// "Secret Santa <santa@example.com>" -> { name, email }
function parseAddress(addr) {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(addr);
  return m ? { name: m[1] || undefined, email: m[2].trim() } : { email: addr.trim() };
}

async function sendViaBrevo({ to, toName, subject, text, html }) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: parseAddress(FROM),
      to: [{ email: to, name: toName }],
      subject,
      textContent: text,
      htmlContent: html,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`Brevo ${res.status}: ${body.message || res.statusText}`);
  }
  const body = await res.json().catch(() => ({}));
  // Brevo accepting a message doesn't mean it was delivered. Search this ID in
  // Brevo > Transactional > Logs to see what happened to it next.
  console.log(`Brevo accepted email to ${to} (messageId ${body.messageId || 'unknown'})`);
  return body;
}

module.exports = { sendAssignment, emailMode, parseAddress };
