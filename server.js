const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const store = require('./src/store');
const { drawNames, addToDraw, ImpossibleDrawError } = require('./src/draw');
const { sendAssignment, sendPersonalLink, emailMode } = require('./src/mailer');

const app = express();
// Behind one proxy on hosts like Render, so req.protocol reports https correctly.
app.set('trust proxy', 1);
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const MAX_ITEMS = 20;
const MAX_ITEM_LEN = 200;
const MAX_BUDGET_LEN = 40;
const MAX_EXCLUSIONS = 2;
const MAX_MESSAGE_LEN = 250;
const AVATAR_DIR = path.join(__dirname, 'public', 'images', 'avatars');
const DEFAULT_AVATAR_COLOR = '#1d6b3a';

// The avatar images people can pick from: whatever is in public/images/avatars.
// Read on each request (it's a small folder), so adding a file needs no restart.
async function avatarFiles() {
  const files = await fs.promises.readdir(AVATAR_DIR).catch(() => []);
  return files.filter((f) => /\.(svg|png|jpe?g|gif|webp)$/i.test(f)).sort();
}
const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I to avoid confusion

// ---------- helpers ----------

// Thrown inside route logic (including inside store.update, which then saves nothing).
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function newGroupId() {
  for (;;) {
    const id = Array.from({ length: 6 }, () => ID_ALPHABET[crypto.randomInt(ID_ALPHABET.length)]).join('');
    if (!(await store.get(id))) return id;
  }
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
  // Line breaks are kept (it's a textarea); Windows-style ones are normalised so they count once.
  const message = typeof body.message === 'string' ? body.message.replace(/\r\n?/g, '\n').trim() : '';
  if (!name) return { error: 'Please enter your name.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Please enter a valid email address.' };
  // undefined = "not sent", so an update without this field leaves exclusions alone.
  const exclusions = Array.isArray(body.exclusions)
    ? [...new Set(body.exclusions.filter((x) => typeof x === 'string'))]
    : undefined;
  if (message.length > MAX_MESSAGE_LEN) {
    return { error: `Your message to your Secret Santa can be at most ${MAX_MESSAGE_LEN} characters.` };
  }
  if (exclusions && exclusions.length > MAX_EXCLUSIONS) {
    return { error: `You can exclude at most ${MAX_EXCLUSIONS} people.` };
  }
  return { name, email, wishlist, message, exclusions };
}

// Keeps only exclusions that point at someone else currently in the group.
function cleanExclusions(group, selfId, ids) {
  const valid = new Set(group.participants.map((p) => p.id).filter((id) => id !== selfId));
  return [...new Set(ids)].filter((id) => valid.has(id));
}

// When someone leaves, nobody needs to keep excluding them.
function removeParticipant(group, id) {
  group.participants = group.participants.filter((p) => p.id !== id);
  for (const p of group.participants) {
    if (p.exclusions) p.exclusions = p.exclusions.filter((x) => x !== id);
  }
}

function publicGroup(g) {
  return { id: g.id, name: g.name, budget: g.budget || '', exclusionsEnabled: Boolean(g.exclusionsEnabled), drawn: Boolean(g.drawnAt), reopened: Boolean(g.reopenedAt), participantCount: g.participants.length };
}

function ownView(p) {
  return { id: p.id, name: p.name, email: p.email, wishlist: p.wishlist, message: p.message || '', exclusions: p.exclusions || [], inDraw: Boolean(p.assignedTo) };
}

// Origin used in emailed links. PUBLIC_URL overrides it, e.g. for a custom domain.
function siteOrigin(req) {
  return (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
}

// The token goes after # so browsers never send it to the server or log it.
const personalLink = (req, group, p) => `${siteOrigin(req)}/g/${group.id}#me=${p.token}`;

// After the draw, entries are locked, except for people who joined while the
// organizer reopened the group and who haven't been added to the draw yet.
function isLocked(group, p) {
  return Boolean(group.drawnAt) && (!group.reopenedAt || Boolean(p.assignedTo));
}

const NOT_FOUND = 'Group not found. Check the ID and try again.';

// Loads a snapshot of the group for reads and permission checks.
async function withGroup(req, res, next) {
  const group = await store.get(req.params.id);
  if (!group) return res.status(404).json({ error: NOT_FOUND });
  req.group = group;
  next();
}

function requireAdmin(req, res, next) {
  if (!safeEqual(req.get('x-admin-key'), req.group.adminKey)) {
    return res.status(403).json({ error: 'Only the group creator can do that.' });
  }
  next();
}

// Change a group under a lock. fn may throw HttpError to reject the change.
async function mutate(req, fn) {
  const result = await store.update(req.params.id, fn);
  if (result === undefined) throw new HttpError(404, NOT_FOUND);
  return result;
}

function findByToken(group, t) {
  return group.participants.find((p) => safeEqual(p.token, t)) || null;
}

function requireMe(group, req) {
  const me = findByToken(group, req.get('x-participant-token'));
  if (!me) throw new HttpError(404, 'Not found.');
  return me;
}

function requireValid(body) {
  const data = validateParticipant(body);
  if (data.error) throw new HttpError(400, data.error);
  return data;
}

// ---------- API ----------

// Create a group
app.post('/api/groups', async (req, res) => {
  const group = {
    id: await newGroupId(),
    name: cleanText(req.body?.name, 100) || 'Secret Santa',
    budget: cleanText(req.body?.budget, MAX_BUDGET_LEN),
    exclusionsEnabled: false,
    adminKey: token(),
    createdAt: new Date().toISOString(),
    drawnAt: null,
    participants: [],
  };
  await store.create(group);
  res.status(201).json({ ...publicGroup(group), adminKey: group.adminKey });
});

// Look up a group (used by "join" and the group page's member list).
// Names only: emails and gift ideas stay private.
app.get('/api/groups/:id', withGroup, (req, res) => {
  res.json({
    ...publicGroup(req.group),
    members: req.group.participants.map((p) => ({
      id: p.id,
      name: p.name,
      avatar: p.avatar || null,
      avatarColor: p.avatarColor || DEFAULT_AVATAR_COLOR,
    })),
  });
});

// Join a group
app.post('/api/groups/:id/participants', async (req, res) => {
  const { exclusions, ...data } = requireValid(req.body || {});
  const participant = await mutate(req, (group) => {
    if (group.drawnAt && !group.reopenedAt) throw new HttpError(409, 'Names have already been drawn for this group.');
    if (group.participants.some((p) => p.email === data.email)) {
      throw new HttpError(409, 'That email has already joined this group. Use "Email me my link" to get back to your entry.');
    }
    const p = {
      id: crypto.randomUUID(),
      token: token(),
      ...data,
      exclusions: group.exclusionsEnabled ? cleanExclusions(group, null, exclusions || []) : [],
      joinedAt: new Date().toISOString(),
      assignedTo: null,
      emailSent: false,
    };
    group.participants.push(p);
    return p;
  });
  res.status(201).json({ participant: ownView(participant), token: participant.token });
});

// Email someone their personal link. Used both by people who have joined ("email it
// to me") and by people on a new device who only know their email. The link only
// ever goes to the address on the entry, and the reply is the same whether or not
// that email is in the group, so this can't be used to find out who has joined.
const LINK_COOLDOWN_MS = 60 * 1000;
const lastLinkSent = new Map(); // participant id -> time
app.post('/api/groups/:id/send-link', withGroup, async (req, res) => {
  const email = cleanText(req.body?.email, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Please enter a valid email address.');
  const p = req.group.participants.find((x) => x.email === email);
  if (p && Date.now() - (lastLinkSent.get(p.id) || 0) > LINK_COOLDOWN_MS) {
    lastLinkSent.set(p.id, Date.now());
    try {
      await sendPersonalLink({ group: req.group, participant: p, link: personalLink(req, req.group, p) });
    } catch (err) {
      lastLinkSent.delete(p.id);
      console.error(`Failed to email link to ${p.email}:`, err.message);
      throw new HttpError(502, "We couldn't send the email just now. Please try again in a minute.");
    }
  }
  res.json({ ok: true });
});

app.get('/api/avatars', async (req, res) => {
  res.json({ avatars: await avatarFiles(), defaultColor: DEFAULT_AVATAR_COLOR });
});

// Change my avatar. avatar is a file name from /api/avatars, or null for initials.
// Allowed after the draw too: it's only a picture.
app.put('/api/groups/:id/me/avatar', async (req, res) => {
  const { avatar = null, color } = req.body || {};
  if (avatar !== null && !(await avatarFiles()).includes(avatar)) throw new HttpError(400, 'Please pick one of the avatars shown.');
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new HttpError(400, 'Please pick a background color.');
  const me = await mutate(req, (group) => {
    const me = requireMe(group, req);
    me.avatar = avatar;
    me.avatarColor = color.toLowerCase();
    return me;
  });
  res.json({ avatar: me.avatar, avatarColor: me.avatarColor });
});

// Get my own entry (identified by the token saved in the browser)
app.get('/api/groups/:id/me', withGroup, (req, res) => {
  res.json({ participant: ownView(requireMe(req.group, req)) });
});

// Update my own entry
app.put('/api/groups/:id/me', async (req, res) => {
  const { exclusions, ...data } = requireValid(req.body || {});
  const me = await mutate(req, (group) => {
    const me = requireMe(group, req);
    if (isLocked(group, me)) throw new HttpError(409, 'Names have already been drawn — entries are locked.');
    if (group.participants.some((p) => p !== me && p.email === data.email)) {
      throw new HttpError(409, 'Someone else in this group already uses that email.');
    }
    if (group.exclusionsEnabled && exclusions) me.exclusions = cleanExclusions(group, me.id, exclusions);
    return Object.assign(me, data);
  });
  res.json({ participant: ownView(me) });
});

// Leave the group
app.delete('/api/groups/:id/me', async (req, res) => {
  await mutate(req, (group) => {
    const me = requireMe(group, req);
    if (isLocked(group, me)) throw new HttpError(409, 'Names have already been drawn — you can no longer leave.');
    removeParticipant(group, me.id);
    return true;
  });
  res.status(204).end();
});

// ----- organizer -----

app.get('/api/groups/:id/admin', withGroup, requireAdmin, (req, res) => {
  const g = req.group;
  res.json({
    ...publicGroup(g),
    drawnAt: g.drawnAt,
    reopenedAt: g.reopenedAt || null,
    emailConfigured: emailMode !== 'console',
    // Deliberately excludes who drew whom, so the organizer can play too.
    participants: g.participants.map((p) => ({
      id: p.id,
      name: p.name,
      email: p.email,
      itemCount: p.wishlist.length,
      // A count only: who someone excluded stays private, even from the organizer.
      exclusionCount: (p.exclusions || []).length,
      emailSent: p.emailSent,
      // Joined while the group was reopened, not yet added to the draw.
      pending: Boolean(g.drawnAt) && !p.assignedTo,
    })),
  });
});

// Set or clear the gift budget (free text, e.g. "$25" or "£20–30"). Allowed after
// the draw too, so a corrected budget goes out with "Resend all emails".
app.put('/api/groups/:id/budget', withGroup, requireAdmin, async (req, res) => {
  const budget = cleanText(req.body?.budget, MAX_BUDGET_LEN);
  await mutate(req, (g) => {
    g.budget = budget;
    return true;
  });
  res.json({ budget });
});

// Turn drawing exclusions on or off. Turning them off keeps everyone's choices, so
// turning them back on restores them; while off, the draw ignores them.
app.put('/api/groups/:id/exclusions', withGroup, requireAdmin, async (req, res) => {
  if (typeof req.body?.enabled !== 'boolean') throw new HttpError(400, 'Send { enabled: true } or { enabled: false }.');
  const enabled = req.body.enabled;
  await mutate(req, (g) => {
    if (g.drawnAt) throw new HttpError(409, 'Names have already been drawn.');
    g.exclusionsEnabled = enabled;
    return true;
  });
  res.json({ exclusionsEnabled: enabled });
});

app.delete('/api/groups/:id/participants/:pid', withGroup, requireAdmin, async (req, res) => {
  await mutate(req, (g) => {
    const target = g.participants.find((p) => p.id === req.params.pid);
    if (!target) throw new HttpError(404, 'Participant not found.');
    if (isLocked(g, target)) throw new HttpError(409, 'Names have already been drawn.');
    removeParticipant(g, req.params.pid);
    return true;
  });
  res.status(204).end();
});

// Emails everyone who hasn't been emailed yet. Sending happens outside the
// database lock; each success is recorded straight away so a retry never double-sends.
const sending = new Set();
async function sendPending(groupId) {
  if (sending.has(groupId)) throw new HttpError(409, 'Emails are already being sent for this group.');
  sending.add(groupId);
  try {
    const group = await store.get(groupId);
    const byId = new Map(group.participants.map((p) => [p.id, p]));
    const failed = [];
    let sent = 0;
    for (const giver of group.participants) {
      if (giver.emailSent || !giver.assignedTo) continue; // unassigned: joined while reopened
      try {
        await sendAssignment({ group, giver, receiver: byId.get(giver.assignedTo), changed: Boolean(giver.matchChanged) });
        await store.update(groupId, (g) => {
          const p = g.participants.find((x) => x.id === giver.id);
          if (p) {
            p.emailSent = true;
            delete p.matchChanged;
          }
          return true;
        });
        sent++;
      } catch (err) {
        console.error(`Failed to email ${giver.email}:`, err.message);
        failed.push(giver.name);
      }
    }
    return { sent, failed };
  } finally {
    sending.delete(groupId);
  }
}

app.post('/api/groups/:id/draw', withGroup, requireAdmin, async (req, res) => {
  // The row lock makes a double-click safe: the second request sees drawnAt and stops.
  await mutate(req, (g) => {
    if (g.drawnAt) throw new HttpError(409, 'Names have already been drawn for this group.');
    if (g.participants.length < 2) throw new HttpError(400, 'You need at least 2 participants to draw names.');
    let pairs;
    try {
      pairs = drawNames(g.participants.map((p) => p.id), exclusionMap(g));
    } catch (err) {
      if (!(err instanceof ImpossibleDrawError)) throw err;
      throw new HttpError(400, "The exclusions people chose make a fair draw impossible: there's no way to give everyone someone to buy for. Ask people to loosen their exclusions, or turn exclusions off.");
    }
    for (const p of g.participants) {
      p.assignedTo = pairs.get(p.id);
      p.emailSent = false;
    }
    g.drawnAt = new Date().toISOString();
    return true;
  });
  const { sent, failed } = await sendPending(req.group.id);
  res.json({ ok: true, sent, failed });
});

const exclusionMap = (g) =>
  new Map(g.exclusionsEnabled ? g.participants.map((p) => [p.id, new Set(p.exclusions || [])]) : []);

// Let more people join after the draw. Existing matches are kept and locked.
app.post('/api/groups/:id/reopen', withGroup, requireAdmin, async (req, res) => {
  await mutate(req, (g) => {
    if (!g.drawnAt) throw new HttpError(400, 'Names have not been drawn yet, so the group is still open.');
    if (g.reopenedAt) throw new HttpError(409, 'The group is already open.');
    g.reopenedAt = new Date().toISOString();
    return true;
  });
  res.json({ ok: true });
});

// Close the group again, slotting anyone who joined into the existing draw. Each
// newcomer takes over one existing match (A -> B becomes A -> new -> B), so only
// the newcomers and the people whose match changed are emailed.
app.post('/api/groups/:id/close', withGroup, requireAdmin, async (req, res) => {
  const added = await mutate(req, (g) => {
    if (!g.reopenedAt) throw new HttpError(409, "The group isn't open.");
    const newcomers = g.participants.filter((p) => !p.assignedTo);
    if (newcomers.length) {
      const current = new Map(g.participants.filter((p) => p.assignedTo).map((p) => [p.id, p.assignedTo]));
      let result;
      try {
        result = addToDraw(current, newcomers.map((p) => p.id), exclusionMap(g));
      } catch (err) {
        if (!(err instanceof ImpossibleDrawError)) throw err;
        throw new HttpError(400, "The new people's exclusions leave nowhere to fit them into the draw. Ask them to loosen their exclusions, or remove them.");
      }
      for (const p of g.participants) {
        const to = result.pairs.get(p.id);
        if (to === p.assignedTo) continue;
        p.assignedTo = to;
        p.emailSent = false;
        if (result.changed.has(p.id)) p.matchChanged = true;
      }
    }
    g.reopenedAt = null;
    return newcomers.length;
  });
  const { sent, failed } = await sendPending(req.group.id);
  res.json({ ok: true, added, sent, failed });
});

// Retry emails that failed during the draw.
// With { all: true }, re-send everyone's existing match (names are NOT redrawn).
app.post('/api/groups/:id/resend', withGroup, requireAdmin, async (req, res) => {
  if (!req.group.drawnAt) throw new HttpError(400, 'Names have not been drawn yet.');
  if (req.body?.all === true) {
    if (sending.has(req.group.id)) throw new HttpError(409, 'Emails are already being sent for this group.');
    await mutate(req, (g) => {
      for (const p of g.participants) p.emailSent = false;
      return true;
    });
  }
  const { sent, failed } = await sendPending(req.group.id);
  res.json({ ok: true, sent, failed });
});

// ---------- pages ----------

app.get('/g/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'group.html')));
app.get('/g/:id/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

// Health check for the host (also confirms the database is reachable).
app.get('/healthz', async (req, res) => {
  await store.init();
  res.json({ ok: true });
});

// Errors: HttpError -> its status; anything else -> 500 without leaking details.
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  store.init()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`Secret Santa running at http://localhost:${PORT}`);
        console.log(`Storage: ${store.kind === 'postgres' ? 'Postgres (DATABASE_URL)' : 'local JSON file'} · Email: ${emailMode}`);
        if (emailMode === 'console') console.log('No email provider configured: emails will be printed to this console instead of sent.');
      });
    })
    .catch((err) => {
      console.error('Could not connect to the database:', err.message);
      process.exit(1);
    });
}

module.exports = app;
