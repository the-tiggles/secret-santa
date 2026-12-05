const nodemailer = require('nodemailer');

const smtpConfigured = Boolean(process.env.SMTP_HOST);

const transporter = smtpConfigured
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true',
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
        : undefined,
    })
  : nodemailer.createTransport({ jsonTransport: true }); // dev mode: emails are logged, not sent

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
      <p><em>Remember: keep it a secret!</em></p>
    </div>`;

  const info = await transporter.sendMail({
    from: FROM,
    to: giver.email,
    subject: `🎁 Your Secret Santa match for ${group.name}`,
    text,
    html,
  });

  if (!smtpConfigured) {
    console.log(`[dev mail] To: ${giver.email}\n${text}\n`);
  }
  return info;
}

module.exports = { sendAssignment, smtpConfigured };
