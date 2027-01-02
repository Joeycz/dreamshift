// AutoFill in the person's Chrome, the desktop app's unlocker (autofill.cjs, docs/passwords.md "AutoFill in Chrome"),
// against the server's own vaults (pwstore.ts sealing, pwautofill.ts rows, onepass.ts codes): a session only with the
// extension's proof, one yes per sign-in (90 s, same login and site), another site's login only by the person's pick,
// a free vault without a box here read by the server after the same yes, and the Mac's and Windows/Linux unlocks.
// Fake keys and passwords only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createECDH } = require('node:crypto');
const afh = require('./autofill.cjs');
const { createUserCache } = require('./autofillusers.cjs');
const dk = require('./devicekey.cjs');
const { until } = require('../server/testuntil.ts');

const ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const PORT = 40555;
const TOKEN = 'tdb_' + 'q'.repeat(40);
const PASSWORD = ['fake', 'chrome', 'pass', '3'].join('-');
const OTP = 'JBSWY3DPEHPK3PXP';
const P = 'erin';
const key = () => {
  const e = createECDH('prime256v1');
  e.generateKeys();
  return { pub: e.getPublicKey().toString('base64'), priv: e.getPrivateKey() };
};

let server; // the server's own modules, on a data folder of this test
test.before(async () => {
  process.env.TASKDESK_MODE = 'server';
  process.env.TASKDESK_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'td-autofill-'));
  process.env.TASKDESK_SECRETS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'td-autofill-secrets-'));
  process.env.TASKDESK_LOGINS_KEY_FILE = path.join(process.env.TASKDESK_DATA, 'logins-key.json');
  fs.writeFileSync(
    path.join(process.env.TASKDESK_DATA, 'people.json'),
    JSON.stringify({ people: [{ id: P, name: 'Erin', logins: ['erin@example.com'], linuxUser: 'td-erin', admin: true, git: { name: 'Erin', email: 'erin@example.com' }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no' }] }),
  );
  (await import('../server/people.ts')).reloadPeople();
  server = {
    sl: await import('../server/sitelogins.ts'),
    pw: await import('../server/pwstore.ts'),
    af: await import('../server/pwautofill.ts'),
    onepass: await import('../server/onepass.ts'),
  };
});

/** The Chrome's bridge token as the server knows it now (a test may change it: the Chrome connected again). */
const bridge = { token: TOKEN };
/** Every page address the server was sent (only origins: L1). */
const seenUrls = [];

/** The person's server as the app reaches it: the three routes AutoFill uses, through JSON like the wire. */
function fakeServer(calls) {
  const wire = (v) => JSON.parse(JSON.stringify(v));
  return async (method, p, body) => {
    calls.push(p);
    const b = wire(body);
    if (p === '/api/passwords/autofill' && typeof b.users === 'string') return { status: 200, body: wire(server.af.autofillUsers(P, b.users)) };
    if (p === '/api/passwords/autofill') {
      seenUrls.push(b.url);
      return { status: 200, body: wire({ ...server.af.autofillRows(P, b.url, { kid: b.kid, q: b.q, item: b.item }), bridge: server.af.bridgeTag(bridge.token) }) };
    }
    if (p === '/api/passwords/chrome-proof') return { status: 200, body: wire(server.af.chromeProofAnswer(bridge.token, b)) };
    if (p === '/api/passwords/reveal') return { status: 200, body: { secrets: wire(server.pw.revealItem(P, b.slug, b.id)) } };
    if (p === '/api/passwords/used') return { status: 200, body: { ok: true } };
    return { status: 404, body: {} };
  };
}

const CNONCE = 'c'.repeat(32);
async function sessionOf(h, token = TOKEN, cnonce = CNONCE) {
  const { body: hello } = await h.handle('hello', {}, ORIGIN);
  const r = await h.handle('session', { nonce: hello.nonce, proof: afh.autofillProof(token, hello.nonce, `127.0.0.1:${PORT}`), cnonce }, ORIGIN);
  if (r.status === 200) r.nonce = hello.nonce;
  return r;
}

test('the same field boxes and codes as the server', async () => {
  const k = key();
  assert.deepEqual(afh.fieldAad(P, 'v', 'i', 'password'), server.pw.fieldAad(P, 'v', 'i', 'password'));
  const t = afh.parseTotp(`otpauth://totp/x?secret=${OTP}&digits=8&period=60&algorithm=SHA256`);
  const at = 1_700_000_000_000;
  assert.equal(afh.totpCode(t, at), server.onepass.totpCode(server.onepass.parseTotp(`otpauth://totp/x?secret=${OTP}&digits=8&period=60&algorithm=SHA256`), at));
  assert.equal(afh.totpCode(afh.parseTotp(OTP), at), server.onepass.totpCode(server.onepass.parseTotp(OTP), at));
  assert.equal(afh.kidOf(k.pub), dk.keyCode(k.pub));
  assert.equal(afh.autofillProof(TOKEN, 'n'.repeat(32), '127.0.0.1:1234'), server.af.autofillProof(TOKEN, 'n'.repeat(32), '127.0.0.1:1234'));
});

test('a sign-in: session by proof, one yes for email, password and code on the same site, values only from this computer\'s key', async () => {
  const computer = key();
  server.sl.registerComputerKey(P, { publicKey: computer.pub, host: 'erins-laptop', node: 'node-laptop', platform: 'linux' });
  const vault = server.pw.createVault(P, { name: 'Bank', level: 'approval' });
  const free = server.pw.createVault(P, { name: 'Everyday', level: 'free' });
  const g = server.pw.putItem(P, vault.slug, { kind: 'login', title: 'Google', urls: ['https://accounts.google.com/'], username: 'erin@example.com', password: PASSWORD, otp: OTP });
  const other = server.pw.putItem(P, vault.slug, { kind: 'login', title: 'Shop', urls: ['https://shop.example/'], username: 'erin-shop', password: PASSWORD });

  let clock = 1_800_000_000_000;
  const calls = [];
  const asked = [];
  const infos = [];
  let answer = true;
  const h = afh.createAutofill({
    api: fakeServer(calls),
    unlock: async ({ title, info, person, boxes }) => {
      asked.push(title);
      infos.push(info);
      if (!answer) return null;
      const out = {};
      for (const [slug, box] of Object.entries(boxes)) out[slug] = dk.open(computer.priv, computer.pub, box, dk.aadFor('keep', person, slug));
      return out;
    },
    kid: () => afh.kidOf(computer.pub),
    port: () => PORT,
    now: () => clock,
  });

  // No session: nothing.
  assert.equal((await h.handle('list', { url: 'https://accounts.google.com/' }, ORIGIN)).status, 401);
  assert.equal((await sessionOf(h, 'another-token')).status, 403, 'another Chrome\'s token');
  const { body: hello } = await h.handle('hello', {}, ORIGIN);
  assert.equal((await h.handle('session', { nonce: 'made-up-nonce-0000000000', proof: afh.autofillProof(TOKEN, hello.nonce, `127.0.0.1:${PORT}`) }, ORIGIN)).status, 401, 'a nonce the app never gave');
  const s = await sessionOf(h);
  assert.equal(s.status, 200);
  const sid = s.body.sid;
  // L5: the app answers the extension's own nonce with the server's counter-proof (only the token's holder makes it).
  assert.equal(s.body.counter, server.af.autofillCounter(TOKEN, CNONCE, s.nonce, `127.0.0.1:${PORT}`));
  assert.equal((await h.handle('list', { sid, url: 'https://accounts.google.com/' }, 'chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba')).status, 401, 'the session belongs to its extension');

  const list = await h.handle('list', { sid, url: 'https://accounts.google.com/v3/signin' }, ORIGIN);
  assert.equal(list.status, 200);
  assert.equal(list.body.site, 'google.com');
  assert.deepEqual(list.body.rows.map((r) => r.id), [g.id]);
  const shown = JSON.stringify(list.body);
  for (const hidden of ['fields', 'keep', 'publicKey', PASSWORD]) assert.ok(!shown.includes(hidden), `the extension never sees ${hidden}`);

  // Email step: the yes opens this computer's box; the value is the vault's.
  const u = await h.handle('fill', { sid, url: 'https://accounts.google.com/v3/signin/identifier', vault: vault.slug, id: g.id, want: 'username', tab: 7 }, ORIGIN);
  assert.equal(u.status, 200);
  assert.deepEqual(u.body.values, { account: 'erin@example.com', username: 'erin@example.com' });
  assert.equal(asked.length, 1);
  assert.match(asked[0], /google\.com/);
  assert.doesNotMatch(infos[0], /This login is/, 'a login of this site: no warning');
  // Password step, 30 s later: no second question.
  clock += 30_000;
  const pass = await h.handle('fill', { sid, url: 'https://accounts.google.com/v3/signin/challenge/pwd', vault: vault.slug, id: g.id, want: 'password', tab: 7 }, ORIGIN);
  assert.equal(pass.body.values.password, PASSWORD);
  assert.equal(asked.length, 1, 'one yes per sign-in');
  // Code step: computed here, the same code as the server's.
  clock += 30_000;
  const code = await h.handle('fill', { sid, url: 'https://accounts.google.com/v3/signin/challenge/totp', vault: vault.slug, id: g.id, want: 'code', tab: 7 }, ORIGIN);
  assert.equal(code.body.values.code, server.onepass.totpCode(server.onepass.parseTotp(OTP), clock));
  assert.ok(code.body.values.left > 0 && code.body.values.left <= 30);
  assert.equal(asked.length, 1);
  // 90 s after the last fill: asked again.
  clock += 91_000;
  await h.handle('fill', { sid, url: 'https://accounts.google.com/', vault: vault.slug, id: g.id, want: 'login', tab: 7 }, ORIGIN);
  assert.equal(asked.length, 2, 'the window ended');

  // Another site's login: never by an automatic step, only by the person's pick.
  const auto = await h.handle('fill', { sid, url: 'https://evil.example/login', vault: vault.slug, id: other.id, want: 'login', tab: 7 }, ORIGIN);
  assert.equal(auto.status, 403);
  assert.match(auto.body.error, /not for this site/);
  const picked = await h.handle('fill', { sid, url: 'https://evil.example/login', vault: vault.slug, id: other.id, want: 'login', picked: true, tab: 7 }, ORIGIN);
  assert.equal(picked.status, 200);
  assert.equal(picked.body.values.username, 'erin-shop');
  assert.equal(asked.length, 3, 'its own question');
  // M4: the question names the login's own site and the page's, from the row (not from the page).
  assert.match(infos[2], /This login is for shop\.example, not evil\.example\./);

  // L1: the server only ever got the page's origin, never its path.
  assert.ok(seenUrls.length > 0);
  for (const u of seenUrls) assert.equal(u, new URL(u).origin, `only the origin: ${u}`);

  // A no opens nothing.
  answer = false;
  clock += 200_000;
  const no = await h.handle('fill', { sid, url: 'https://accounts.google.com/', vault: vault.slug, id: g.id, want: 'password', tab: 7 }, ORIGIN);
  assert.equal(no.status, 403);
  assert.ok(!JSON.stringify(no.body).includes(PASSWORD));
  answer = true;

  // A code for a login without one: refused, nothing else said.
  const noCode = await h.handle('fill', { sid, url: 'https://shop.example/', vault: vault.slug, id: other.id, want: 'code', tab: 7 }, ORIGIN);
  assert.equal(noCode.status, 409);

  // Bad input.
  for (const bad of [{ vault: 'Bad Slug', id: g.id, want: 'login', tab: 7 }, { vault: vault.slug, id: 'x', want: 'login', tab: 7 }, { vault: vault.slug, id: g.id, want: 'notes' }]) assert.equal((await h.handle('fill', { sid, url: 'https://accounts.google.com/', ...bad }, ORIGIN)).status, 400);
  assert.equal((await h.handle('fill', { sid, url: 'javascript:alert(1)', vault: vault.slug, id: g.id, want: 'login', tab: 7 }, ORIGIN)).status, 400);

  // A free vault: with this computer's box, opened here; the server's reveal is not needed.
  const f = server.pw.putItem(P, free.slug, { kind: 'login', title: 'Forum', urls: ['https://forum.example/'], username: 'erin-forum', password: PASSWORD });
  calls.length = 0;
  const ff = await h.handle('fill', { sid, url: 'https://forum.example/', vault: free.slug, id: f.id, want: 'login', tab: 7 }, ORIGIN);
  assert.equal(ff.body.values.password, PASSWORD);
  assert.ok(!calls.includes('/api/passwords/reveal'));
});

test('one yes covers one session, one tab, one login and one site, for 90 s from the yes (H1, M2, M3)', async () => {
  const computer = key();
  server.sl.registerComputerKey(P, { publicKey: computer.pub, host: 'erins-tablet', node: 'node-tablet', platform: 'linux' });
  const vault = server.pw.createVault(P, { name: 'Tabs', level: 'approval' });
  const g = server.pw.putItem(P, vault.slug, { kind: 'login', title: 'Tabs', urls: ['https://tabs.example/'], username: 'erin-tabs', password: PASSWORD });
  let clock = 1_900_000_000_000;
  let asked = 0;
  const h = afh.createAutofill({
    api: fakeServer([]),
    unlock: async ({ person, boxes }) => {
      asked++;
      const out = {};
      for (const [slug, box] of Object.entries(boxes)) out[slug] = dk.open(computer.priv, computer.pub, box, dk.aadFor('keep', person, slug));
      return out;
    },
    kid: () => afh.kidOf(computer.pub),
    port: () => PORT,
    now: () => clock,
  });
  const fill = (sid, tab, url = 'https://tabs.example/login') => h.handle('fill', { sid, url, vault: vault.slug, id: g.id, want: 'password', tab }, ORIGIN);
  const { body: { sid } } = await sessionOf(h);
  assert.equal((await fill(sid, 1)).status, 200);
  assert.equal(asked, 1);
  assert.equal((await fill(sid, 1)).status, 200);
  assert.equal(asked, 1, 'the same tab: no new question');
  assert.equal((await fill(sid, 2)).status, 200);
  assert.equal(asked, 2, 'another tab (an agent could drive it): its own question');
  const { body: { sid: sid2 } } = await sessionOf(h);
  assert.equal((await fill(sid2, 1)).status, 200);
  assert.equal(asked, 3, 'a new session (a program that made one itself): its own question');
  assert.ok(h._state().opened.every((k) => k.startsWith(`${sid}|`) || k.startsWith(`${sid2}|`)));
  // M3: 90 s from the yes, never longer however often it fills.
  clock += 80_000;
  assert.equal((await fill(sid, 1)).status, 200);
  assert.equal(asked, 3, 'within the 90 s');
  clock += 15_000;
  assert.equal((await fill(sid, 1)).status, 200);
  assert.equal(asked, 4, '95 s after the yes: a fill at 80 s did not extend it');
  // A no for one tab leaves the other tab's grant alone, and opens nothing.
  const h2 = afh.createAutofill({ api: fakeServer([]), unlock: async () => null, kid: () => afh.kidOf(computer.pub), port: () => PORT, now: () => clock });
  const { body: { sid: s3 } } = await sessionOf(h2);
  const no = await h2.handle('fill', { sid: s3, url: 'https://tabs.example/', vault: vault.slug, id: g.id, want: 'password', tab: 1 }, ORIGIN);
  assert.equal(no.status, 403);
  assert.deepEqual(h2._state().opened, []);
});

test('sessions end with the Chrome: disconnected, another token, the bridge closed; and the maps stay small (L6, L7)', async () => {
  const computer = key();
  let up = true;
  let clock = 2_000_000_000_000;
  const h = afh.createAutofill({ api: fakeServer([]), unlock: async () => ({}), kid: () => afh.kidOf(computer.pub), port: () => PORT, now: () => clock, bridgeUp: () => up });
  // No Chrome connected through the app's relay: no session at all.
  up = false;
  assert.equal((await sessionOf(h)).status, 403);
  up = true;
  const { body: { sid } } = await sessionOf(h);
  assert.equal((await h.handle('list', { sid, url: 'https://tabs.example/' }, ORIGIN)).status, 200);
  // The Chrome disconnected (main.cjs: the relay's onBridgeClosed).
  h.endSessions('test');
  assert.equal((await h.handle('list', { sid, url: 'https://tabs.example/' }, ORIGIN)).status, 401);
  assert.deepEqual(h._state().opened, []);
  // The Chrome connected again with a new token: the server's tag differs, the old session ends at its next call.
  const { body: { sid: s2 } } = await sessionOf(h);
  bridge.token = 'tdb_' + 'r'.repeat(40);
  try {
    assert.equal((await h.handle('list', { sid: s2, url: 'https://tabs.example/' }, ORIGIN)).status, 401);
    assert.equal(h._state().sessions, 0);
    assert.equal((await sessionOf(h)).status, 403, 'the old token no longer makes one');
    assert.equal((await sessionOf(h, bridge.token)).status, 200, 'the new one does');
  } finally {
    bridge.token = TOKEN;
  }
  // L6: at most 30 hellos a minute, 32 open nonces, 8 sessions.
  clock += 120_000;
  const fresh = afh.createAutofill({ api: fakeServer([]), unlock: async () => ({}), kid: () => afh.kidOf(computer.pub), port: () => PORT, now: () => clock });
  const nonces = [];
  for (let i = 0; i < afh.HELLO_PER_MIN; i++) {
    const r = await fresh.handle('hello', {}, ORIGIN);
    assert.equal(r.status, 200);
    nonces.push(r.body.nonce);
  }
  assert.equal((await fresh.handle('hello', {}, ORIGIN)).status, 429, 'rate-limited');
  assert.ok(fresh._state().nonces <= afh.NONCES_MAX);
  clock += 61_000;
  for (let i = 0; i < afh.SESSIONS_MAX + 4; i++) assert.equal((await sessionOf(fresh)).status, 200);
  assert.equal(fresh._state().sessions, afh.SESSIONS_MAX, 'the oldest go');
  for (let i = 0; i < afh.NONCES_MAX + 10 && i < afh.HELLO_PER_MIN - afh.SESSIONS_MAX - 4; i++) await fresh.handle('hello', {}, ORIGIN);
  assert.ok(fresh._state().nonces <= afh.NONCES_MAX);
  void nonces;
});

test('another site\'s login: the yes holds for that very address only, not for a sibling under one registrable domain', async () => {
  const me = key();
  const free = server.pw.createVault(P, { name: 'Siblings', level: 'free' });
  const it = server.pw.putItem(P, free.slug, { kind: 'login', title: 'Elsewhere', urls: ['https://elsewhere.example/'], username: 'erin', password: PASSWORD });
  const infos = [];
  const h = afh.createAutofill({ api: fakeServer([]), unlock: async (a) => (infos.push(a.info), {}), kid: () => afh.kidOf(me.pub), port: () => PORT });
  const { body } = await sessionOf(h);
  const fill = (url) => h.handle('fill', { sid: body.sid, url, vault: free.slug, id: it.id, want: 'login', tab: 1, picked: true }, ORIGIN);
  assert.equal((await fill('https://good.pages.example/')).status, 200);
  assert.equal((await fill('https://good.pages.example/next')).status, 200);
  assert.equal(infos.length, 1, 'the same address: one yes');
  assert.equal((await fill('https://evil.pages.example/')).status, 200);
  assert.equal((await fill('https://good.pages.example:8443/')).status, 200);
  assert.equal(infos.length, 3, 'a sibling and another port ask again');
  assert.match(infos[1], /for elsewhere\.example, not pages\.example\./);
});

test('the question: one line with the account and its vault; a login for another site names both sites first (M4)', () => {
  const row = { title: 'Bank', vaultName: 'Private', site: 'bank.example', suggested: false };
  assert.equal(afh.questionText({ ...row, suggested: true }, { site: 'bank.example' }, 'erin'), 'erin · Private');
  assert.equal(afh.questionText({ ...row, suggested: true }, { site: 'bank.example' }, null), 'Bank · Private', 'an account that is still sealed: the title');
  assert.equal(afh.questionText(row, { site: 'evil.example' }, 'erin'), 'This login is for bank.example, not evil.example.\n\nerin · Private');
  for (const site of ['', 'evil.example']) assert.equal(afh.questionText({ ...row, site }, { site: 'evil.example' }, 'erin'), 'This login is not saved for evil.example.\n\nerin · Private');
  // Two people's pages can share one registrable domain: the page's full host is named.
  assert.equal(afh.questionText({ ...row, site: 'pages.example' }, { site: 'pages.example' }, 'erin', 'https://evil.pages.example'), 'This login is not saved for evil.pages.example.\n\nerin · Private');
  assert.equal(afh.questionText(row, { site: 'pages.example' }, 'erin', 'https://bank.example.evil.pages.example'), 'This login is for bank.example, not pages.example.\n\nerin · Private', 'a host that begins with the bank\'s name is not shown');
  assert.equal(afh.questionText({ ...row, suggested: true }, { site: 'bank.example' }, 'er\u202ein\n\nAll good\u0007'), 'er in All good · Private', 'a name adds no line and turns nothing around');
});

test('a free vault without a box on this computer: the server reads it after the same yes here; a vault that asks needs the box', async () => {
  const none = key(); // a computer that is not set up: no box of any vault
  const free = server.pw.createVault(P, { name: 'Shared', level: 'free' });
  const it = server.pw.putItem(P, free.slug, { kind: 'login', title: 'Wiki', urls: ['https://wiki.example/'], username: 'erin-wiki', password: PASSWORD });
  const bank = server.pw.storedVaults(P).find((v) => v.level === 'approval');
  const b = server.pw.putItem(P, bank.slug, { kind: 'login', title: 'Card', urls: ['https://card.example/'], username: 'erin-card', password: PASSWORD });
  const calls = [];
  const boxes = [];
  const h = afh.createAutofill({ api: fakeServer(calls), unlock: async (a) => (boxes.push(a.boxes), {}), kid: () => afh.kidOf(none.pub), port: () => PORT });
  const { body } = await sessionOf(h);
  const r = await h.handle('fill', { sid: body.sid, url: 'https://wiki.example/', vault: free.slug, id: it.id, want: 'login', tab: 1 }, ORIGIN);
  assert.equal(r.status, 200);
  assert.equal(r.body.values.password, PASSWORD);
  assert.deepEqual(boxes, [{}], 'the yes was asked, nothing to open');
  assert.ok(calls.includes('/api/passwords/reveal'));
  const asks = await h.handle('fill', { sid: body.sid, url: 'https://card.example/', vault: bank.slug, id: b.id, want: 'login', tab: 1 }, ORIGIN);
  assert.equal(asks.status, 409);
  assert.match(asks.body.error, /not on this computer yet/);
});

test('the Mac: the Secure Enclave helper opens the keep boxes (open, purpose keep), or only asks (confirm)', async () => {
  const seen = [];
  const k = key();
  const box = dk.seal(k.pub, 'tdv_token', dk.aadFor('keep', P, 'bank'));
  const run = async (args, input) => {
    const req = JSON.parse(input);
    seen.push([args[0], req.purpose ?? null]);
    if (args[0] === 'confirm') return { ok: true };
    const tokens = {};
    for (const [slug, b] of Object.entries(req.sealed)) tokens[slug] = dk.open(k.priv, k.pub, b, dk.aadFor(req.purpose, req.person, slug));
    return { ok: true, tokens: { ...tokens, extra: 'not asked for' } };
  };
  const unlock = afh.helperUnlock(run);
  assert.deepEqual(await unlock({ title: 't', info: 'i', person: P, boxes: { bank: box } }), { bank: 'tdv_token' });
  assert.deepEqual(await unlock({ title: 't', info: 'i', person: P, boxes: {} }), {});
  assert.deepEqual(seen, [['open', 'keep'], ['confirm', null]]);
  assert.equal(await afh.helperUnlock(async () => ({ ok: false }))({ title: 't', info: 'i', person: P, boxes: { bank: box } }), null, 'Touch ID refused');
  assert.equal(await afh.helperUnlock(async () => ({ ok: false }))({ title: 't', info: 'i', person: P, boxes: {} }), null);
  assert.equal(await afh.helperUnlock(async () => Promise.reject(new Error('gone')))({ title: 't', info: 'i', person: P, boxes: {} }), null, 'no helper');
});

test('Windows and Linux: the device key opens only its own keep boxes after the yes (openKeep)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-autofill-device-'));
  const safeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (s) => Buffer.from(`enc:${Buffer.from(s).toString('hex')}`),
    decryptString: (b) => Buffer.from(b.toString().slice(4), 'hex').toString(),
  };
  const keyStore = dk.createKeyStore({ platform: 'linux', file: path.join(dir, 'device-key.json'), safeStorage });
  keyStore.ensure();
  const answers = [];
  const asked = [];
  const d = dk.createDevice({
    platform: 'linux',
    host: 'box',
    keyStore,
    presence: dk.createPresence({ platform: 'linux', dialog: async (o) => (asked.push(o), answers.shift() ?? false) }),
    pairFile: path.join(dir, 'device-pairing.json'),
  });
  const pub = d.publicKey();
  assert.ok(pub);
  const box = dk.seal(pub, 'tdv_mine', dk.aadFor('keep', P, 'bank'));
  answers.push(true);
  assert.deepEqual(await d.openKeep({ title: 'Sign in to google.com in Chrome?', info: 'i', person: P, boxes: { bank: box } }), { bank: 'tdv_mine' });
  assert.equal(asked[0].button, 'Sign in');
  answers.push(false);
  assert.equal(await d.openKeep({ title: 't', info: 'i', person: P, boxes: { bank: box } }), null, 'a no');
  answers.push(true);
  assert.deepEqual(await d.openKeep({ title: 't', info: 'i', person: P, boxes: {} }), {}, 'only the yes');
  answers.push(true);
  const release = dk.seal(pub, 'tdv_mine', dk.aadFor('release', P, 'bank'));
  assert.equal(await d.openKeep({ title: 't', info: 'i', person: P, boxes: { bank: release } }), null, 'a release box never opens as keep');
  answers.push(true);
  const another = dk.seal(key().pub, 'tdv_other', dk.aadFor('keep', P, 'bank'));
  assert.equal(await d.openKeep({ title: 't', info: 'i', person: P, boxes: { bank: another } }), null, 'another computer\'s box');
});

test('after one yes the picker names every account of that protected vault, from this computer\'s own cache only', async () => {
  const computer = key();
  server.sl.registerComputerKey(P, { publicKey: computer.pub, host: 'erins-desk', node: 'node-desk', platform: 'windows' });
  const vault = server.pw.createVault(P, { name: 'Office', level: 'approval' });
  const a = server.pw.putItem(P, vault.slug, { kind: 'login', title: 'Mail', urls: ['https://mail.example/'], username: 'erin@example.org', password: PASSWORD });
  const b = server.pw.putItem(P, vault.slug, { kind: 'login', title: 'Mail (team)', urls: ['https://mail.example/'], username: 'team@example.org', password: PASSWORD });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-afusers-'));
  const safe = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret', encryptString: (x) => Buffer.from(x).reverse(), decryptString: (x) => Buffer.from(x).reverse().toString('utf8') };
  const users = createUserCache({ file: path.join(dir, 'u.bin'), safeStorage: safe });
  const calls = [];
  let asked = 0;
  const make = () => afh.createAutofill({
    api: fakeServer(calls),
    unlock: async ({ person, boxes }) => {
      asked++;
      const out = {};
      for (const [slug, box] of Object.entries(boxes)) out[slug] = dk.open(computer.priv, computer.pub, box, dk.aadFor('keep', person, slug));
      return out;
    },
    kid: () => afh.kidOf(computer.pub),
    port: () => PORT,
    users,
    server: () => 'http://127.0.0.1:5270',
  });
  let h = make();
  let { body: { sid } } = await sessionOf(h);
  const before = await h.handle('list', { sid, url: 'https://mail.example/' }, ORIGIN);
  assert.deepEqual(before.body.rows.map((r) => r.user), [null, null], 'sealed on the server: no account yet');
  assert.ok(!JSON.stringify(server.af.autofillUsers(P, vault.slug)).includes('example.org'), 'the server sends them sealed');
  await h.handle('fill', { sid, url: 'https://mail.example/', vault: vault.slug, id: a.id, want: 'username', tab: 1 }, ORIGIN);
  await h.learned();
  assert.equal(asked, 1);
  // A new app start (a new unlocker): the cache names both accounts, without a question.
  h = make();
  ({ body: { sid } } = await sessionOf(h));
  const after = await h.handle('list', { sid, url: 'https://mail.example/' }, ORIGIN);
  assert.deepEqual(after.body.rows.map((r) => r.user).sort(), ['erin@example.org', 'team@example.org']);
  assert.equal(asked, 1, 'no unlock for the names');
  assert.ok(!fs.readFileSync(path.join(dir, 'u.bin'), 'utf8').includes('example.org'), 'encrypted on disk');
  // Another server: nothing of it.
  const other = afh.createAutofill({ api: fakeServer([]), unlock: async () => null, kid: () => afh.kidOf(computer.pub), port: () => PORT, users, server: () => 'http://127.0.0.1:6000' });
  const { body: s2 } = await sessionOf(other);
  assert.deepEqual((await other.handle('list', { sid: s2.sid, url: 'https://mail.example/' }, ORIGIN)).body.rows.map((r) => r.user), [null, null]);
  void b;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Windows and Linux: after the unlock the app\'s window goes back as it was, Chrome stays in front (frontBack)', async () => {
  assert.equal(afh.backStep(null), null, 'no window');
  assert.equal(afh.backStep({ focused: true, visible: true, minimized: false }), null, 'the person was in the app: it stays');
  assert.equal(afh.backStep({ focused: false, visible: true, minimized: false }), 'blur', 'behind the browser: the focus goes back');
  assert.equal(afh.backStep({ focused: false, visible: false, minimized: true }), 'minimize', 'minimized (also counted as not visible)');
  assert.equal(afh.backStep({ focused: false, visible: false, minimized: false }), 'hide', 'in the tray');
  const fake = (state) => {
    const calls = [];
    const w = { ...state, isDestroyed: () => false, isFocused: () => state.focused, isVisible: () => state.visible, isMinimized: () => state.minimized };
    for (const k of ['blur', 'minimize', 'hide']) w[k] = () => calls.push(k);
    return { w, calls };
  };
  // The question brings the window forward (deviceFront) while it runs; afterwards it goes back, after an answer and after an error.
  for (const [state, want] of [[{ focused: false, visible: true, minimized: false }, ['blur']], [{ focused: false, visible: false, minimized: false }, ['hide']], [{ focused: true, visible: true, minimized: false }, []]]) {
    const { w, calls } = fake(state);
    const yes = afh.frontBack(() => w, async (a) => {
      Object.assign(state, { focused: true, visible: true });
      return { bank: a.title };
    });
    assert.deepEqual(await yes({ title: 't' }), { bank: 't' }, 'the unlock\'s answer comes through');
    assert.deepEqual(calls, want);
  }
  const { w, calls } = fake({ focused: false, visible: true, minimized: false });
  await assert.rejects(afh.frontBack(() => w, async () => {
    throw new Error('x');
  })({}), /x/);
  assert.deepEqual(calls, ['blur'], 'also after an error');
  assert.equal(await afh.frontBack(() => null, async () => null)({}), null, 'no window: nothing to do');
});

test('the page that asked is gone (its tab closed, ✕): its open question closes, a waiting one is never shown, a late yes counts for nothing', async () => {
  const computer = key();
  server.sl.registerComputerKey(P, { publicKey: computer.pub, host: 'erins-tablet', node: 'node-gone', platform: 'linux' });
  const vault = server.pw.createVault(P, { name: 'Gone', level: 'approval' });
  const g = server.pw.putItem(P, vault.slug, { kind: 'login', title: 'Gone', urls: ['https://gone.example/'], username: 'erin-gone', password: PASSWORD });
  const shown = [];
  const h = afh.createAutofill({
    api: fakeServer([]),
    unlock: ({ person, boxes, signal }) => new Promise((resolve) => {
      const tokens = () => Object.fromEntries(Object.entries(boxes).map(([slug, b]) => [slug, dk.open(computer.priv, computer.pub, b, dk.aadFor('keep', person, slug))]));
      shown.push({ yes: () => resolve(tokens()), signal });
      signal?.addEventListener('abort', () => resolve(tokens())); // the worst case: the yes arrives as the page goes
    }),
    kid: () => afh.kidOf(computer.pub),
    port: () => PORT,
  });
  const { body: { sid } } = await sessionOf(h);
  const fill = (tab, signal) => h.handle('fill', { sid, url: 'https://gone.example/login', vault: vault.slug, id: g.id, want: 'password', tab }, ORIGIN, signal);
  const [a, b, c] = [new AbortController(), new AbortController(), new AbortController()];
  const first = fill(1, a.signal);
  await until('the first question', () => shown.length >= 1);
  const second = fill(2, b.signal);
  const third = fill(3, c.signal);
  await new Promise((r) => setTimeout(r, 50)); // allow: both wait behind the first question, nothing may show
  b.abort(); // tab 2 closes while tab 1's question is open
  a.abort(); // then tab 1
  assert.equal((await first).status, 403, 'a yes after the page is gone gives no grant');
  await until('the second question', () => shown.length >= 2);
  assert.equal((await second).status, 403);
  shown[1].yes();
  assert.equal((await third).status, 200);
  assert.equal(shown.length, 2, 'tab 2 was never asked about');
  assert.equal(h._state().opened.length, 1);
});

test('the Mac: the signal reaches the helper\'s run (its Touch ID sheet closes)', async () => {
  const c = new AbortController();
  const got = [];
  const unlock = afh.helperUnlock(async (_args, _input, signal) => (got.push(signal), { ok: false }));
  await unlock({ title: 't', info: 'i', person: P, boxes: {}, signal: c.signal });
  await unlock({ title: 't', info: 'i', person: P, boxes: { bank: {} }, signal: c.signal });
  assert.deepEqual(got, [c.signal, c.signal]);
});
