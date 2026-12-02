// ============================================================
// Video check-in with an AI persona ("Mia"), owner-directed 2026-12-02.
// The rules these pin are written at the top of avatarCheckins.js.
// Run: npm test
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const av = require('../avatarCheckins');
const { createVendors } = require('../avatarVendors');

const ROOT = path.join(__dirname, '..');
const SALT = 'test-secret';
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

test('readiness: off with no vendor, unknown vendor, no key, or no BAA', () => {
  assert.equal(av.readiness({}).ready, false);
  assert.match(av.readiness({}).reason, /AVATAR_VENDOR/);
  assert.equal(av.readiness({ AVATAR_VENDOR: 'acme', AVATAR_BAA_ON_FILE: 'acme' }).ready, false);
  assert.equal(av.readiness({ AVATAR_VENDOR: 'nuance', AVATAR_BAA_ON_FILE: 'nuance' }).ready, false, 'no key');
  const noBaa = av.readiness({ AVATAR_VENDOR: 'nuance', NUANCE_API_KEY: 'k' });
  assert.equal(noBaa.ready, false);
  assert.match(noBaa.reason, /no signed BAA/);
});

test('readiness: the BAA flag must name the SAME vendor, never just "true"', () => {
  assert.equal(av.readiness({ AVATAR_VENDOR: 'tavus', TAVUS_API_KEY: 'k', AVATAR_BAA_ON_FILE: 'true' }).ready, false);
  assert.equal(av.readiness({ AVATAR_VENDOR: 'nuance', NUANCE_API_KEY: 'k', AVATAR_BAA_ON_FILE: 'tavus' }).ready, false,
    'a BAA with one vendor must not carry over when the vendor is switched');
  const ok = av.readiness({ AVATAR_VENDOR: 'tavus', TAVUS_API_KEY: 'k', AVATAR_BAA_ON_FILE: 'tavus' });
  assert.equal(ok.ready, true);
  assert.equal(ok.reason, null);
});

test('the persona is told a first name and a purpose, and nothing else', () => {
  const src = stripComments(fs.readFileSync(path.join(ROOT, 'avatarCheckins.js'), 'utf8'));
  assert.match(src, /function personaContext\(\{ firstName, purpose \}\)/, 'personaContext takes exactly two named arguments');
  const ctx = av.personaContext({ firstName: 'Ada', purpose: 'visit_prep' });
  assert.match(ctx, /Ada/);
  assert.match(ctx, /AI assistant/);
  assert.match(ctx, /911/);
  assert.match(ctx, /Do not give medical/);
  // An unknown purpose falls back to the general wording, never to raw text.
  assert.doesNotMatch(av.personaContext({ firstName: 'Ada', purpose: 'Stage 4 cancer' }), /cancer/);
  // A name field cannot smuggle instructions or digits through.
  assert.doesNotMatch(av.personaContext({ firstName: 'Ada. DOB 1/2/1940', purpose: 'general' }), /1940/);
});

test('the server builds the vendor context only through personaContext, from the first name', () => {
  const src = stripComments(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8'));
  const start = src.indexOf("app.post('/api/checkin/:token/start'");
  assert.ok(start > 0);
  const body = src.slice(start, src.indexOf('\napp.', start + 10));
  assert.match(body, /avatarCheckins\.personaContext\(\{ firstName, purpose: row\.purpose \}\)/);
  assert.match(body, /startSession\(ready\.vendor, \{ context, greeting \}\)/);
  // Readiness is re-checked at the moment of connecting, not only at send.
  assert.ok(body.indexOf('avatarCheckins.readiness()') < body.indexOf('startSession('));
  // The date of birth is checked before any session starts.
  assert.ok(body.indexOf('checkDob(') < body.indexOf('startSession('));
});

test('sending a link is refused until readiness says so', () => {
  const src = stripComments(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8'));
  const start = src.indexOf("app.post('/api/clinical/patients/:clientId/video-checkins'");
  const body = src.slice(start, src.indexOf('\napp.', start + 10));
  assert.ok(body.indexOf("code: 'AVATAR_NOT_READY'") > 0);
  assert.ok(body.indexOf('readiness()') < body.indexOf('sendText('));
  assert.match(body, /textsOn\(client\)/, 'the patient must have turned texts on');
  assert.match(body, /quietUntil\(/, 'no text between 9pm and 8am');
});

test('the link: hashed, one live per patient, 24-hour expiry, five DOB tries', () => {
  const t0 = new Date('2026-12-02T15:00:00Z');
  const { token, row } = av.buildCheckin({ clientId: 'c1', purpose: 'general', issuedBy: { id: 'u1', name: 'Nia' }, salt: SALT, now: () => t0 });
  assert.equal(JSON.stringify(row).includes(token), false, 'the plaintext token is never stored');
  const rows = [row];
  assert.equal(av.findByToken(rows, token, SALT), row);
  assert.equal(av.findByToken(rows, token, 'other-salt'), null);
  assert.equal(av.linkState(row, t0.getTime()).ok, true);
  assert.equal(av.linkState(row, t0.getTime() + 24 * 3600 * 1000).code, 'CHECKIN_EXPIRED');
  row.dobAttempts = av.MAX_DOB_ATTEMPTS;
  assert.equal(av.linkState(row, t0.getTime()).code, 'CHECKIN_LOCKED');
  row.dobAttempts = 0;
  assert.equal(av.revokeLiveFor(rows, 'c1', 'replaced'), 1);
  assert.equal(av.linkState(row, t0.getTime()).code, 'CHECKIN_REVOKED');
  assert.throws(() => av.buildCheckin({ clientId: 'c1', purpose: 'free text', salt: SALT }), /purpose/);
});

test('date of birth: ISO and US forms match, a blank or wrong one does not', () => {
  assert.equal(av.checkDob('1940-02-01', '1940-02-01').ok, true);
  assert.equal(av.checkDob('02/01/1940', '1940-02-01').ok, true);
  assert.equal(av.checkDob('1940-02-01', '1940-01-02').ok, false);
  assert.equal(av.checkDob('1940-02-01', '').ok, false);
  assert.equal(av.checkDob('', '1940-02-01').code, 'CHECKIN_NO_DOB_ON_FILE');
});

test('the text carries no name, no purpose and no clinical word', () => {
  const t = av.smsText('https://app.example/c/abc');
  assert.match(t, /https:\/\/app\.example\/c\/abc/);
  for (const label of Object.values(av.PURPOSES)) assert.equal(t.includes(label), false);
  assert.doesNotMatch(t, /visit|doctor|nurse|clinic|health/i);
});

test('staff view never carries the token hash', () => {
  const { row } = av.buildCheckin({ clientId: 'c1', purpose: 'general', salt: SALT });
  assert.equal('tokenHash' in av.forStaff(row), false);
});

test('vendors: Mia refuses until built; Tavus reads a conversation url; busy is its own code', async () => {
  await assert.rejects(createVendors({ env: {} }).startSession('nuance', {}), e => e.code === 'AVATAR_ADAPTER_PENDING');
  await assert.rejects(createVendors({ env: {} }).startSession('acme', {}), e => e.code === 'AVATAR_UNKNOWN_VENDOR');
  let sent = null;
  const ok = createVendors({
    env: { TAVUS_API_KEY: 'k', TAVUS_REPLICA_ID: 'r1' },
    fetchImpl: async (url, opts) => { sent = { url, body: JSON.parse(opts.body), key: opts.headers['x-api-key'] };
      return { ok: true, status: 200, json: async () => ({ conversation_url: 'https://tavus.daily.co/x', conversation_id: 'cv1' }) }; }
  });
  const r = await ok.startSession('tavus', { context: 'ctx', greeting: 'hi' });
  assert.equal(r.joinUrl, 'https://tavus.daily.co/x');
  assert.equal(sent.key, 'k');
  assert.equal(sent.body.conversational_context, 'ctx');
  assert.equal(sent.body.properties.enable_recording, false);
  const busy = createVendors({ env: { TAVUS_API_KEY: 'k', TAVUS_REPLICA_ID: 'r1' }, fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }) });
  await assert.rejects(busy.startSession('tavus', { context: 'c' }), e => e.code === 'AVATAR_BUSY');
});

test('the store is registered as PHI', () => {
  const src = fs.readFileSync(path.join(ROOT, 'dataMigration.js'), 'utf8');
  assert.match(src, /key: 'avatar_checkins', phi: true/);
});
