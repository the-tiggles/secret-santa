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

// changed: true when someone joined late and this person's match was handed to them.
async function sendAssignment({ group, giver, receiver, changed = false }) {
  const items = receiver.wishlist || [];
  const text = [
    `Hi ${giver.name},`,
    '',
    changed
      ? `Change of plans for "${group.name}" (group ${group.id}): someone new joined, so your match has changed. Please ignore your earlier email.`
      : `The names have been drawn for "${group.name}" (group ${group.id}).`,
    '',
    `You are ${changed ? 'now ' : ''}the Secret Santa for: ${receiver.name}`,
    '',
    items.length ? `${receiver.name}'s gift ideas:` : `${receiver.name} didn't add any gift ideas — get creative!`,
    ...items.map((i) => `  • ${i}`),
    '',
    ...(receiver.message ? [`A message from ${receiver.name}:`, ...receiver.message.split('\n').map((l) => `  ${l}`), ''] : []),
    ...(group.budget ? [`Gift budget: ${group.budget}`, ''] : []),
    'Remember: keep it a secret!',
  ].join('\n');

  const html = `
    <div style="font-family:Georgia,serif;max-width:520px;margin:auto;padding:24px;border:2px solid #b3202a;border-radius:12px">
      <h2 style="color:#b3202a;margin-top:0">🎅 ${changed ? 'Your Secret Santa match has changed' : 'Your Secret Santa draw'}</h2>
      <p>Hi ${escapeHtml(giver.name)},</p>
      ${
        changed
          ? `<p style="background:#fdf3e1;border-left:4px solid #b3202a;padding:10px 14px;border-radius:6px"><strong>Change of plans!</strong> Someone new joined <strong>${escapeHtml(group.name)}</strong> (group ${escapeHtml(group.id)}), so your match has changed. Please ignore your earlier email.</p>`
          : `<p>The names have been drawn for <strong>${escapeHtml(group.name)}</strong> (group ${escapeHtml(group.id)}).</p>`
      }
      <p style="font-size:1.3em">You are ${changed ? 'now ' : ''}the Secret Santa for <strong style="color:#1d6b3a">${escapeHtml(receiver.name)}</strong>!</p>
      ${
        items.length
          ? `<p>${escapeHtml(receiver.name)}'s gift ideas:</p><ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>`
          : `<p>${escapeHtml(receiver.name)} didn't add any gift ideas — get creative!</p>`
      }
      ${
        receiver.message
          ? `<p style="margin-bottom:6px">A message from ${escapeHtml(receiver.name)}:</p><blockquote style="margin:0 0 16px;padding:10px 14px;border-left:4px solid #b3202a;background:#faf6f0;border-radius:6px;font-style:italic;white-space:pre-line">${escapeHtml(receiver.message)}</blockquote>`
          : ''
      }
      ${
        group.budget
          ? `<p style="background:#fdf3e1;border-left:4px solid #1d6b3a;padding:10px 14px;border-radius:6px">💰 <strong>Gift budget:</strong> ${escapeHtml(group.budget)}</p>`
          : ''
      }
      <p><em>Remember: keep it a secret!</em></p>
      <img src="https://static.klipy.com/ii/39f2394ae36df6e199be9eb7c9fa1012/db/d4/LalmaqnQ.gif" alt="Shh, it's a secret!" width="472" style="display:block;width:100%;max-width:472px;height:auto;border:0;border-radius:8px;margin:16px auto 0">
    </div>`;

  return deliver({ to: giver.email, toName: giver.name, subject: changed ? `🔄 Your Secret Santa match for ${group.name} has changed` : `🎁 Your Secret Santa match for ${group.name}`, text, html });
}

// The person's private link back to their entry, for editing from any device.
async function sendPersonalLink({ group, participant, link }) {
  const text = [
    `Hi ${participant.name},`,
    '',
    `Here's your personal link for the Secret Santa group "${group.name}" (group ${group.id}):`,
    '',
    link,
    '',
    'Open it on any device to update your details and gift ideas until the names are drawn.',
    "It's private to you, so please don't share it.",
  ].join('\n');

  const html = `
    <div style="font-family:Georgia,serif;max-width:520px;margin:auto;padding:24px;border:2px solid #b3202a;border-radius:12px">
      <h2 style="color:#b3202a;margin-top:0">🎅 Your Secret Santa link</h2>
      <p>Hi ${escapeHtml(participant.name)},</p>
      <p>Here's your personal link for <strong>${escapeHtml(group.name)}</strong> (group ${escapeHtml(group.id)}). Open it on any device to update your details and gift ideas until the names are drawn.</p>
      <p style="text-align:center;margin:24px 0">
        <a href="${escapeHtml(link)}" style="background:#1d6b3a;color:#fff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:8px;display:inline-block">Open my entry</a>
      </p>
      <p style="font-size:0.9em;color:#6b6259">It's private to you, so please don't share it.</p>
    </div>`;

  return deliver({ to: participant.email, toName: participant.name, subject: `🔗 Your link for ${group.name}`, text, html });
}

async function deliver(message) {
  if (emailMode === 'brevo') return sendViaBrevo(message);
  const { to, subject, text, html } = message;
  const info = await transporter.sendMail({ from: FROM, to, subject, text, html });
  if (emailMode === 'console') console.log(`[dev mail] To: ${to}\n${text}\n`);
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

module.exports = { sendAssignment, sendPersonalLink, emailMode, parseAddress };
