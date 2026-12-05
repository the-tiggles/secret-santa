const path = require('path');
const crypto = require('crypto');
const express = require('express');
const store = require('./src/store');
const { drawNames } = require('./src/draw');
const { sendAssignment, smtpConfigured } = require('./src/mailer');

const app = express();
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const MAX_ITEMS = 20;
const MAX_ITEM_LEN = 200;
const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I to avoid confusion

// ---------- helpers ----------

function newGroupId() {
  let id;
  do {
    id = Array.from({ length: 6 }, () => ID_ALPHABET[crypto.randomInt(ID_ALPHABET.length)]).join('');
  } while (store.getGroup(id));
  return id;
}

const token = () => crypto.randomBytes(24).toString('hex');

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function cleanText(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function validateParticipant(body) {
  const name = cleanText(body.name, 80);
  const email = cleanText(body.email, 254).toLowerCase();
  const wishlist = (Array.isArray(body.wishlist) ? body.wishlist : [])
    .map((i) => cleanText(i, MAX_ITEM_LEN))
    .filter(Boolean)
    .slice(0, MAX_ITEMS);
  if (!name) return { error: 'Please enter your name.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Please enter a valid email address.' };
  return { name, email, wishlist };
}

function publicGroup(g) {
  return { id: g.id, name: g.name, drawn: Boolean(g.drawnAt), participantCount: g.participants.length };
}

function ownView(p) {
  return { id: p.id, name: p.name, email: p.email, wishlist: p.wishlist };
}

// Loads the group or responds 404.
function withGroup(req, res, next) {
  const group = store.getGroup(req.params.id);
  if (!group) return res.status(404).json({ error: 'Group not found. Check the ID and try again.' });
  req.group = group;
  next();
}

function requireAdmin(req, res, next) {
  if (!safeEqual(req.get('x-admin-key'), req.group.adminKey)) {
    return res.status(403).json({ error: 'Only the group creator can do that.' });
  }
  next();
}

function findByToken(group, t) {
  return group.participants.find((p) => safeEqual(p.token, t)) || null;
}

// ---------- API ----------

// Create a group
app.post('/api/groups', (req, res) => {
  const name = cleanText(req.body.name, 100) || 'Secret Santa';
  const group = {
    id: newGroupId(),
    name,
    adminKey: token(),
    createdAt: new Date().toISOString(),
    drawnAt: null,
    participants: [],
  };
  store.addGroup(group);
  res.status(201).json({ ...publicGroup(group), adminKey: group.adminKey });
});

// Look up a group (used by "join" and the group page's member list).
// Names only: emails and gift ideas stay private.
app.get('/api/groups/:id', withGroup, (req, res) => {
  res.json({
    ...publicGroup(req.group),
    members: req.group.participants.map((p) => ({ id: p.id, name: p.name })),
  });
});

// Join a group
app.post('/api/groups/:id/participants', withGroup, (req, res) => {
  const { group } = req;
  if (group.drawnAt) return res.status(409).json({ error: 'Names have already been drawn for this group.' });
  const data = validateParticipant(req.body);
  if (data.error) return res.status(400).json({ error: data.error });
  if (group.participants.some((p) => p.email === data.email)) {
    return res.status(409).json({
      error: 'That email has already joined this group. Use the browser you joined from to edit, or ask the organizer to remove you.',
    });
  }
  const participant = {
    id: crypto.randomUUID(),
    token: token(),
    ...data,
    joinedAt: new Date().toISOString(),
    assignedTo: null,
    emailSent: false,
  };
  group.participants.push(participant);
  store.save();
  res.status(201).json({ participant: ownView(participant), token: participant.token });
});

// Get my own entry (identified by the token saved in the browser)
app.get('/api/groups/:id/me', withGroup, (req, res) => {
  const me = findByToken(req.group, req.get('x-participant-token'));
  if (!me) return res.status(404).json({ error: 'Not found.' });
  res.json({ participant: ownView(me) });
});

// Update my own entry
app.put('/api/groups/:id/me', withGroup, (req, res) => {
  const { group } = req;
  const me = findByToken(group, req.get('x-participant-token'));
  if (!me) return res.status(404).json({ error: 'Not found.' });
  if (group.drawnAt) return res.status(409).json({ error: 'Names have already been drawn — entries are locked.' });
  const data = validateParticipant(req.body);
  if (data.error) return res.status(400).json({ error: data.error });
  if (group.participants.some((p) => p !== me && p.email === data.email)) {
    return res.status(409).json({ error: 'Someone else in this group already uses that email.' });
  }
  Object.assign(me, data);
  store.save();
  res.json({ participant: ownView(me) });
});

// Leave the group
app.delete('/api/groups/:id/me', withGroup, (req, res) => {
  const { group } = req;
  const me = findByToken(group, req.get('x-participant-token'));
  if (!me) return res.status(404).json({ error: 'Not found.' });
  if (group.drawnAt) return res.status(409).json({ error: 'Names have already been drawn — you can no longer leave.' });
  group.participants = group.participants.filter((p) => p !== me);
  store.save();
  res.status(204).end();
});

// ----- organizer -----

app.get('/api/groups/:id/admin', withGroup, requireAdmin, (req, res) => {
  const g = req.group;
  res.json({
    ...publicGroup(g),
    drawnAt: g.drawnAt,
    smtpConfigured,
    // Deliberately excludes who drew whom, so the organizer can play too.
    participants: g.participants.map((p) => ({
      id: p.id,
      name: p.name,
      email: p.email,
      itemCount: p.wishlist.length,
      emailSent: p.emailSent,
    })),
  });
});

app.delete('/api/groups/:id/participants/:pid', withGroup, requireAdmin, (req, res) => {
  const g = req.group;
  if (g.drawnAt) return res.status(409).json({ error: 'Names have already been drawn.' });
  const before = g.participants.length;
  g.participants = g.participants.filter((p) => p.id !== req.params.pid);
  if (g.participants.length === before) return res.status(404).json({ error: 'Participant not found.' });
  store.save();
  res.status(204).end();
});

async function sendPending(group) {
  const byId = new Map(group.participants.map((p) => [p.id, p]));
  const failed = [];
  for (const giver of group.participants) {
    if (giver.emailSent) continue;
    try {
      await sendAssignment({ group, giver, receiver: byId.get(giver.assignedTo) });
      giver.emailSent = true;
    } catch (err) {
      console.error(`Failed to email ${giver.email}:`, err.message);
      failed.push(giver.name);
    }
    store.save();
  }
  return failed;
}

const drawing = new Set(); // guards against a double-click starting two draws

app.post('/api/groups/:id/draw', withGroup, requireAdmin, async (req, res) => {
  const g = req.group;
  if (g.drawnAt) return res.status(409).json({ error: 'Names have already been drawn for this group.' });
  if (g.participants.length < 2) return res.status(400).json({ error: 'You need at least 2 participants to draw names.' });
  if (drawing.has(g.id)) return res.status(409).json({ error: 'A draw is already in progress.' });
  drawing.add(g.id);
  try {
    const pairs = drawNames(g.participants.map((p) => p.id));
    for (const p of g.participants) {
      p.assignedTo = pairs.get(p.id);
      p.emailSent = false;
    }
    g.drawnAt = new Date().toISOString();
    store.save();
    const failed = await sendPending(g);
    res.json({ ok: true, sent: g.participants.length - failed.length, failed });
  } finally {
    drawing.delete(g.id);
  }
});

// Retry emails that failed during the draw
app.post('/api/groups/:id/resend', withGroup, requireAdmin, async (req, res) => {
  const g = req.group;
  if (!g.drawnAt) return res.status(400).json({ error: 'Names have not been drawn yet.' });
  const failed = await sendPending(g);
  res.json({ ok: true, failed });
});

// ---------- pages ----------

app.get('/g/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'group.html')));
app.get('/g/:id/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Secret Santa running at http://localhost:${PORT}`);
    if (!smtpConfigured) console.log('SMTP_HOST not set: emails will be printed to this console instead of sent.');
  });
}

module.exports = app;
