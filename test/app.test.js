const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-')), 'db.json');
delete process.env.SMTP_HOST;
delete process.env.BREVO_API_KEY;

const { drawNames } = require('../src/draw');
const app = require('../server');

test('nobody draws themselves, everyone gives and receives exactly once', () => {
  for (let n = 2; n <= 12; n++) {
    const ids = Array.from({ length: n }, (_, i) => `p${i}`);
    for (let run = 0; run < 200; run++) {
      const pairs = drawNames(ids);
      assert.strictEqual(pairs.size, n);
      for (const [giver, receiver] of pairs) assert.notStrictEqual(giver, receiver);
      assert.strictEqual(new Set(pairs.values()).size, n);
    }
  }
});

test('draw needs at least 2 people', () => {
  assert.throws(() => drawNames(['solo']));
});

test('full flow: create, join, edit, draw', async (t) => {
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, headers = {}) => {
    const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  const log = t.mock.method(console, 'log', () => {});

  const g = (await call('POST', '/api/groups', { name: 'Test' })).body;
  assert.match(g.id, /^[A-Z2-9]{6}$/);
  assert.strictEqual((await call('GET', `/api/groups/${g.id.toLowerCase()}`)).status, 200);
  assert.strictEqual((await call('GET', '/api/groups/NOPE99')).status, 404);

  const people = ['Ann', 'Bob', 'Cat'];
  const tokens = [];
  for (const name of people) {
    const r = await call('POST', `/api/groups/${g.id}/participants`, { name, email: `${name}@x.com`, wishlist: [`${name} wants socks`] });
    assert.strictEqual(r.status, 201);
    tokens.push(r.body.token);
  }
  const pub = (await call('GET', `/api/groups/${g.id}`)).body;
  assert.deepStrictEqual(pub.members.map((m) => m.name), people);
  assert.ok(!JSON.stringify(pub).includes('@x.com'), 'public lookup must not expose emails');
  assert.ok(!JSON.stringify(pub).includes('socks'), 'public lookup must not expose wishlists');
  assert.strictEqual((await call('POST', `/api/groups/${g.id}/participants`, { name: 'Dup', email: 'ANN@x.com' })).status, 409);
  assert.strictEqual((await call('POST', `/api/groups/${g.id}/participants`, { name: 'Bad', email: 'nope' })).status, 400);

  const edit = await call('PUT', `/api/groups/${g.id}/me`, { name: 'Ann', email: 'ann@x.com', wishlist: ['a', 'b'] }, { 'x-participant-token': tokens[0] });
  assert.deepStrictEqual(edit.body.participant.wishlist, ['a', 'b']);

  assert.strictEqual((await call('POST', `/api/groups/${g.id}/draw`)).status, 403);
  assert.strictEqual((await call('POST', `/api/groups/${g.id}/draw`, null, { 'x-admin-key': 'wrong' })).status, 403);

  const admin = { 'x-admin-key': g.adminKey };
  const dash = (await call('GET', `/api/groups/${g.id}/admin`, null, admin)).body;
  assert.strictEqual(dash.participants.length, 3);
  assert.ok(!JSON.stringify(dash).includes('assignedTo'), 'organizer must not see matches');

  assert.strictEqual((await call('PUT', `/api/groups/${g.id}/budget`, { budget: '$25' })).status, 403);
  assert.deepStrictEqual((await call('PUT', `/api/groups/${g.id}/budget`, { budget: '  $25 ' }, admin)).body, { budget: '$25' });
  assert.strictEqual((await call('GET', `/api/groups/${g.id}`)).body.budget, '$25');

  const d = await call('POST', `/api/groups/${g.id}/draw`, null, admin);
  assert.deepStrictEqual(d.body, { ok: true, sent: 3, failed: [] });
  assert.strictEqual((await call('POST', `/api/groups/${g.id}/draw`, null, admin)).status, 409);
  assert.strictEqual((await call('POST', `/api/groups/${g.id}/participants`, { name: 'Late', email: 'late@x.com' })).status, 409);

  // Resend all: same matches, everyone emailed again
  const before = log.mock.calls.length;
  const again = await call('POST', `/api/groups/${g.id}/resend`, { all: true }, admin);
  assert.deepStrictEqual(again.body, { ok: true, sent: 3, failed: [] });
  const resent = log.mock.calls.slice(before).map((c) => c.arguments[0]).filter((m) => m.startsWith('[dev mail]'));
  assert.strictEqual(resent.length, 3);
  const firstRound = log.mock.calls.slice(0, before).map((c) => c.arguments[0]).filter((m) => m.startsWith('[dev mail]'));
  assert.deepStrictEqual(resent.slice().sort(), firstRound.slice().sort(), 'resend must not redraw names');
  assert.strictEqual((await call('POST', `/api/groups/${g.id}/resend`, { all: true })).status, 403);

  const mails = firstRound;
  assert.strictEqual(mails.length, 3);
  assert.ok(mails.every((m) => m.includes('Gift budget: $25')), 'emails must include the budget');
  for (const name of people) {
    const mine = mails.find((m) => m.includes(`To: ${name.toLowerCase()}@x.com`));
    assert.ok(!mine.includes(`Secret Santa for: ${name}\n`), `${name} drew themselves`);
  }
});
