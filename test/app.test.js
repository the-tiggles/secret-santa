const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ss-')), 'db.json');
delete process.env.SMTP_HOST;
delete process.env.BREVO_API_KEY;

const { drawNames, addToDraw, ImpossibleDrawError } = require('../src/draw');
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

test('draw respects exclusions', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  // a won't draw b, b won't draw a, c won't draw d or e
  const ex = new Map([['a', new Set(['b'])], ['b', new Set(['a'])], ['c', new Set(['d', 'e'])]]);
  for (let run = 0; run < 500; run++) {
    const pairs = drawNames(ids, ex);
    assert.strictEqual(pairs.size, ids.length);
    assert.strictEqual(new Set(pairs.values()).size, ids.length);
    for (const [giver, receiver] of pairs) {
      assert.notStrictEqual(giver, receiver);
      assert.ok(!ex.get(giver)?.has(receiver), `${giver} drew excluded ${receiver}`);
    }
  }
});

test('draw reports when exclusions make it impossible', () => {
  // With 2 people, either one excluding the other leaves no valid draw.
  assert.throws(() => drawNames(['a', 'b'], new Map([['a', new Set(['b'])]])), ImpossibleDrawError);
  // c and d both exclude everyone but a: a can only be drawn by one of them.
  const ex = new Map([['c', new Set(['b', 'd'])], ['d', new Set(['b', 'c'])]]);
  assert.throws(() => drawNames(['a', 'b', 'c', 'd'], ex), ImpossibleDrawError);
});

test('exclusions through the API', async (t) => {
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, headers = {}) => {
    const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  t.mock.method(console, 'log', () => {});

  const g = (await call('POST', '/api/groups', { name: 'Ex' })).body;
  const admin = { 'x-admin-key': g.adminKey };
  assert.strictEqual(g.exclusionsEnabled, false);

  const join = async (name, exclusions) =>
    (await call('POST', `/api/groups/${g.id}/participants`, { name, email: `${name}@x.com`, exclusions })).body;
  const ann = await join('Ann');
  const bob = await join('Bob', [ann.participant.id]);
  assert.deepStrictEqual(bob.participant.exclusions, [], 'exclusions are ignored while the feature is off');

  assert.strictEqual((await call('PUT', `/api/groups/${g.id}/exclusions`, { enabled: true })).status, 403);
  assert.strictEqual((await call('PUT', `/api/groups/${g.id}/exclusions`, { enabled: 'yes' }, admin)).status, 400);
  assert.deepStrictEqual((await call('PUT', `/api/groups/${g.id}/exclusions`, { enabled: true }, admin)).body, { exclusionsEnabled: true });
  assert.strictEqual((await call('GET', `/api/groups/${g.id}`)).body.exclusionsEnabled, true);

  const cat = await join('Cat');
  const me = (who) => ({ 'x-participant-token': who.token });
  const upd = await call('PUT', `/api/groups/${g.id}/me`,
    { name: 'Bob', email: 'bob@x.com', exclusions: [ann.participant.id, bob.participant.id] }, me(bob));
  assert.deepStrictEqual(upd.body.participant.exclusions, [ann.participant.id], 'self is dropped');
  const unknown = await call('PUT', `/api/groups/${g.id}/me`, { name: 'Bob', email: 'bob@x.com', exclusions: [ann.participant.id, 'nobody'] }, me(bob));
  assert.deepStrictEqual(unknown.body.participant.exclusions, [ann.participant.id], 'unknown ids are dropped');
  const tooMany = await call('PUT', `/api/groups/${g.id}/me`,
    { name: 'Bob', email: 'bob@x.com', exclusions: [ann.participant.id, cat.participant.id, 'x'] }, me(bob));
  assert.strictEqual(tooMany.status, 400, 'at most 2 exclusions');
  assert.match(tooMany.body.error, /at most 2/);

  // An update that doesn't send exclusions keeps them.
  const keep = await call('PUT', `/api/groups/${g.id}/me`, { name: 'Bob', email: 'bob@x.com' }, me(bob));
  assert.deepStrictEqual(keep.body.participant.exclusions, [ann.participant.id]);

  const dash = (await call('GET', `/api/groups/${g.id}/admin`, null, admin)).body;
  assert.strictEqual(dash.participants.find((p) => p.name === 'Bob').exclusionCount, 1);
  assert.ok(dash.participants.every((p) => !('exclusions' in p)), 'organizer sees counts, not who');

  // Ann excludes Cat: Bob must give to Cat, Cat to Ann, Ann to Bob. Still possible.
  await call('PUT', `/api/groups/${g.id}/me`, { name: 'Ann', email: 'ann@x.com', exclusions: [cat.participant.id] }, me(ann));
  // Cat excluding Ann as well leaves no valid draw.
  await call('PUT', `/api/groups/${g.id}/me`, { name: 'Cat', email: 'cat@x.com', exclusions: [ann.participant.id] }, me(cat));
  const bad = await call('POST', `/api/groups/${g.id}/draw`, null, admin);
  assert.strictEqual(bad.status, 400);
  assert.match(bad.body.error, /exclusions/);
  assert.strictEqual((await call('GET', `/api/groups/${g.id}`)).body.drawn, false, 'a failed draw changes nothing');

  // Removing someone also removes them from everyone's exclusions.
  const dan = await join('Dan');
  await call('PUT', `/api/groups/${g.id}/me`, { name: 'Cat', email: 'cat@x.com', exclusions: [ann.participant.id, dan.participant.id] }, me(cat));
  assert.strictEqual((await call('DELETE', `/api/groups/${g.id}/participants/${dan.participant.id}`, null, admin)).status, 204);
  const catNow = (await call('GET', `/api/groups/${g.id}/me`, null, me(cat))).body.participant;
  assert.deepStrictEqual(catNow.exclusions, [ann.participant.id]);

  // Turning exclusions off lets the draw go ahead, ignoring them.
  await call('PUT', `/api/groups/${g.id}/exclusions`, { enabled: false }, admin);
  const ok = await call('POST', `/api/groups/${g.id}/draw`, null, admin);
  assert.deepStrictEqual(ok.body, { ok: true, sent: 3, failed: [] });
  assert.strictEqual((await call('PUT', `/api/groups/${g.id}/exclusions`, { enabled: true }, admin)).status, 409);
});

test('addToDraw slots newcomers in, changing one existing match each', () => {
  for (let run = 0; run < 200; run++) {
    const before = drawNames(['a', 'b', 'c', 'd']);
    const ex = new Map([['x', new Set(['a'])]]);
    const { pairs, changed } = addToDraw(before, ['x', 'y'], ex);
    assert.strictEqual(pairs.size, 6);
    assert.strictEqual(new Set(pairs.values()).size, 6, 'everyone receives exactly once');
    for (const [g, r] of pairs) {
      assert.notStrictEqual(g, r);
      assert.ok(!ex.get(g)?.has(r));
    }
    const moved = [...before].filter(([g, r]) => pairs.get(g) !== r).map(([g]) => g);
    assert.deepStrictEqual(moved.sort(), [...changed].sort(), 'only reported givers changed');
    assert.ok(changed.size >= 1 && changed.size <= 2);
  }
  // Newcomer excludes everyone who could be their receiver: impossible.
  assert.throws(() => addToDraw(new Map([['a', 'b'], ['b', 'a']]), ['x'], new Map([['x', new Set(['a', 'b'])]])), ImpossibleDrawError);
});

test('reopening a drawn group for late joiners', async (t) => {
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, headers = {}) => {
    const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  const log = t.mock.method(console, 'log', () => {});
  const mailsSince = (n) => log.mock.calls.slice(n).map((c) => c.arguments[0]).filter((m) => m.startsWith('[dev mail]'));

  const g = (await call('POST', '/api/groups', { name: 'Late' })).body;
  const admin = { 'x-admin-key': g.adminKey };
  const join = async (name) => (await call('POST', `/api/groups/${g.id}/participants`, { name, email: `${name}@x.com` })).body;
  const ann = await join('Ann');
  await join('Bob');
  await join('Cat');
  assert.strictEqual((await call('POST', `/api/groups/${g.id}/reopen`, null, admin)).status, 400, 'not drawn yet');
  await call('POST', `/api/groups/${g.id}/draw`, null, admin);
  assert.strictEqual((await call('POST', `/api/groups/${g.id}/participants`, { name: 'Dan', email: 'dan@x.com' })).status, 409);

  assert.strictEqual((await call('POST', `/api/groups/${g.id}/reopen`)).status, 403);
  assert.strictEqual((await call('POST', `/api/groups/${g.id}/reopen`, null, admin)).status, 200);
  assert.strictEqual((await call('GET', `/api/groups/${g.id}`)).body.reopened, true);

  const dan = await join('Dan');
  assert.strictEqual(dan.participant.inDraw, false);
  // Existing members stay locked; the newcomer can edit.
  assert.strictEqual((await call('PUT', `/api/groups/${g.id}/me`, { name: 'Ann', email: 'ann@x.com' }, { 'x-participant-token': ann.token })).status, 409);
  assert.strictEqual((await call('PUT', `/api/groups/${g.id}/me`, { name: 'Dan', email: 'dan@x.com', wishlist: ['jam'] }, { 'x-participant-token': dan.token })).status, 200);
  // Retrying emails while reopened must not try to email the unassigned newcomer.
  assert.deepStrictEqual((await call('POST', `/api/groups/${g.id}/resend`, null, admin)).body, { ok: true, sent: 0, failed: [] });

  const dash = (await call('GET', `/api/groups/${g.id}/admin`, null, admin)).body;
  assert.deepStrictEqual(dash.participants.map((p) => p.pending), [false, false, false, true]);
  const eve = await join('Eve');
  assert.strictEqual((await call('DELETE', `/api/groups/${g.id}/participants/${eve.participant.id}`, null, admin)).status, 204, 'newcomers can be removed');
  assert.strictEqual((await call('DELETE', `/api/groups/${g.id}/participants/${ann.participant.id}`, null, admin)).status, 409, 'matched people cannot');

  const before = log.mock.calls.length;
  const closed = await call('POST', `/api/groups/${g.id}/close`, null, admin);
  assert.deepStrictEqual(closed.body, { ok: true, added: 1, sent: 2, failed: [] });
  const mails = mailsSince(before);
  assert.strictEqual(mails.length, 2, 'only the newcomer and the person whose match changed');
  assert.ok(mails.some((m) => m.includes('To: dan@x.com') && m.includes('You are the Secret Santa for:')));
  assert.ok(mails.some((m) => !m.includes('To: dan@x.com') && m.includes('You are now the Secret Santa for: Dan') && m.includes('Change of plans')));
  assert.strictEqual((await call('GET', `/api/groups/${g.id}`)).body.reopened, false);
  assert.strictEqual((await call('GET', `/api/groups/${g.id}/me`, null, { 'x-participant-token': dan.token })).body.participant.inDraw, true);
  assert.strictEqual((await call('POST', `/api/groups/${g.id}/participants`, { name: 'Fay', email: 'fay@x.com' })).status, 409, 'closed again');

  // Reopen and close with nobody new: nothing changes, nobody emailed.
  await call('POST', `/api/groups/${g.id}/reopen`, null, admin);
  const quiet = await call('POST', `/api/groups/${g.id}/close`, null, admin);
  assert.deepStrictEqual(quiet.body, { ok: true, added: 0, sent: 0, failed: [] });

  // A later "resend all" sends normal emails, not "changed" ones.
  const before2 = log.mock.calls.length;
  await call('POST', `/api/groups/${g.id}/resend`, { all: true }, admin);
  assert.ok(mailsSince(before2).every((m) => !m.includes('Change of plans')));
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

  // Personal link: emailed only to someone in the group, and the reply never says who is.
  const before0 = log.mock.calls.length;
  const sendLink = (email) => call('POST', `/api/groups/${g.id}/send-link`, { email });
  assert.deepStrictEqual((await sendLink('BOB@x.com')).body, { ok: true });
  assert.deepStrictEqual((await sendLink('stranger@x.com')).body, { ok: true });
  assert.strictEqual((await sendLink('nope')).status, 400);
  await sendLink('bob@x.com'); // within the cooldown: not sent again
  const linkMails = log.mock.calls.slice(before0).map((c) => c.arguments[0]).filter((m) => m.startsWith('[dev mail]'));
  assert.strictEqual(linkMails.length, 1);
  assert.match(linkMails[0], /To: bob@x\.com/);
  assert.ok(linkMails[0].includes(`/g/${g.id}#me=${tokens[1]}`), 'email holds Bob\'s own link');
  assert.strictEqual((await call('GET', `/api/groups/${g.id}/me`, null, { 'x-participant-token': tokens[1] })).body.participant.name, 'Bob');

  // Avatars: pick from the folder, any hex color, visible to the group.
  const { avatars, defaultColor } = (await call('GET', '/api/avatars')).body;
  assert.ok(avatars.length > 0 && avatars.every((f) => /\.(svg|png|jpe?g|gif|webp)$/i.test(f)));
  assert.strictEqual(pub.members[0].avatar, null);
  assert.strictEqual(pub.members[0].avatarColor, defaultColor);
  const setAvatar = (body, tok = tokens[2]) => call('PUT', `/api/groups/${g.id}/me/avatar`, body, { 'x-participant-token': tok });
  assert.deepStrictEqual((await setAvatar({ avatar: avatars[0], color: '#AA3366' })).body, { avatar: avatars[0], avatarColor: '#aa3366' });
  assert.strictEqual((await setAvatar({ avatar: '../../server.js', color: '#aa3366' })).status, 400);
  assert.strictEqual((await setAvatar({ avatar: avatars[0], color: 'red' })).status, 400);
  assert.strictEqual((await setAvatar({ avatar: avatars[0], color: '#aa3366' }, 'wrong')).status, 404);
  const catPub = (await call('GET', `/api/groups/${g.id}`)).body.members.find((m) => m.name === 'Cat');
  assert.deepStrictEqual([catPub.avatar, catPub.avatarColor], [avatars[0], '#aa3366']);
  assert.deepStrictEqual((await setAvatar({ avatar: null, color: '#123456' })).body, { avatar: null, avatarColor: '#123456' }, 'back to initials');

  const edit = await call('PUT', `/api/groups/${g.id}/me`, { name: 'Ann', email: 'ann@x.com', wishlist: ['a', 'b'], message: '  Thank you!\r\nLove, Ann ' }, { 'x-participant-token': tokens[0] });
  assert.deepStrictEqual(edit.body.participant.wishlist, ['a', 'b']);
  assert.strictEqual(edit.body.participant.message, 'Thank you!\nLove, Ann');
  const long = await call('PUT', `/api/groups/${g.id}/me`, { name: 'Ann', email: 'ann@x.com', message: 'x'.repeat(251) }, { 'x-participant-token': tokens[0] });
  assert.strictEqual(long.status, 400);
  assert.strictEqual((await call('PUT', `/api/groups/${g.id}/me`, { name: 'Ann', email: 'ann@x.com', wishlist: ['a', 'b'], message: 'Thank you!\nLove, Ann' }, { 'x-participant-token': tokens[0] })).status, 200);

  assert.strictEqual((await call('POST', `/api/groups/${g.id}/draw`)).status, 403);
  assert.strictEqual((await call('POST', `/api/groups/${g.id}/draw`, null, { 'x-admin-key': 'wrong' })).status, 403);

  const admin = { 'x-admin-key': g.adminKey };
  const dash = (await call('GET', `/api/groups/${g.id}/admin`, null, admin)).body;
  assert.strictEqual(dash.participants.length, 3);
  assert.ok(!JSON.stringify(dash).includes('assignedTo'), 'organizer must not see matches');

  assert.strictEqual((await call('PUT', `/api/groups/${g.id}/budget`, { budget: '$25' })).status, 403);
  assert.deepStrictEqual((await call('PUT', `/api/groups/${g.id}/budget`, { budget: '  $25 ' }, admin)).body, { budget: '$25' });
  assert.strictEqual((await call('GET', `/api/groups/${g.id}`)).body.budget, '$25');

  const beforeDraw = log.mock.calls.length;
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
  const firstRound = log.mock.calls.slice(beforeDraw, before).map((c) => c.arguments[0]).filter((m) => m.startsWith('[dev mail]'));
  assert.deepStrictEqual(resent.slice().sort(), firstRound.slice().sort(), 'resend must not redraw names');
  assert.strictEqual((await call('POST', `/api/groups/${g.id}/resend`, { all: true })).status, 403);

  const mails = firstRound;
  assert.strictEqual(mails.length, 3);
  assert.ok(mails.every((m) => m.includes('Gift budget: $25')), 'emails must include the budget');
  const toAnnsSanta = mails.find((m) => m.includes('Secret Santa for: Ann\n'));
  assert.ok(toAnnsSanta.includes('A message from Ann:\n  Thank you!\n  Love, Ann'), "Ann's Secret Santa gets her message");
  assert.strictEqual(mails.filter((m) => m.includes('A message from')).length, 1, 'only people who wrote one have a message');
  for (const name of people) {
    const mine = mails.find((m) => m.includes(`To: ${name.toLowerCase()}@x.com`));
    assert.ok(!mine.includes(`Secret Santa for: ${name}\n`), `${name} drew themselves`);
  }
});
