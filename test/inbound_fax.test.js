// Inbound faxes on the RingRx line (2026-12-04). The rules are pure and run
// here directly; the RingRx calls run against a fake fetch so what is asserted
// is what RingRx would receive; the routes are read where they live.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const fax = require('../inboundFax');
const { createRingRx } = require('../ringrx');

const SECRET = 'a-very-long-webhook-secret-value-1234';
const ENV = { RINGRX_WEBHOOK_SECRET: SECRET };
// server.js carries '/*' inside strings (route globs), so a block-comment regex
// would eat real code there; only whole-line comments are stripped.
const stripLineComments = (src) => src.replace(/^\s*\/\/.*$/gm, '');
const stripComments = (src) => stripLineComments(src.replace(/\/\*[\s\S]*?\*\//g, ''));
const SERVER = stripLineComments(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'));
const PAGE = stripComments(fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8'));
const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
const actor = { id: 'u1', name: 'Office Staff' };

test('the webhook is closed until a long enough secret is set, and names the problem, never the value', () => {
  assert.deepStrictEqual(fax.verifyWebhook({ authorization: basic('ringrx', SECRET) }, {}), { ok: false, status: 503, code: 'RINGRX_WEBHOOK_NOT_CONFIGURED' });
  const short = fax.webhookStatus({ RINGRX_WEBHOOK_SECRET: 'short-one' });
  assert.strictEqual(short.configured, false);
  assert.ok(!short.reason.includes('short-one'));
  assert.strictEqual(fax.webhookStatus(ENV).configured, true);
});

test('a post is accepted with the secret as Basic auth or as the header, and refused otherwise', () => {
  assert.deepStrictEqual(fax.verifyWebhook({ authorization: basic('ringrx', SECRET) }, ENV), { ok: true, via: 'basic' });
  assert.deepStrictEqual(fax.verifyWebhook({ 'x-gfc-webhook-secret': SECRET }, ENV), { ok: true, via: 'header' });
  for (const h of [{}, { authorization: basic('ringrx', 'wrong') }, { authorization: basic('ringrx', SECRET + 'x') },
    { 'x-gfc-webhook-secret': SECRET.slice(0, -1) }, { authorization: `Bearer ${SECRET}` }, { authorization: basic(SECRET, '') }]) {
    assert.deepStrictEqual(fax.verifyWebhook(h, ENV), { ok: false, status: 401, code: 'RINGRX_WEBHOOK_UNAUTHORIZED' });
  }
});

test('the callback query is read defensively: digits only for numbers, a safe file name, a clean id', () => {
  const p = fax.parseWebhookQuery({ id: '12345', from: '+1 (404) 555-0100', to: '14049136705', pages: '3', file: '../../etc/passwd<x>.pdf', mailbox: '800' });
  assert.strictEqual(p.ringrxId, '12345');
  assert.strictEqual(p.fromNumber, '14045550100');
  assert.strictEqual(p.pages, 3);
  assert.ok(!/[/<>]/.test(p.fileName));
  assert.strictEqual(fax.parseWebhookQuery({ id: '1; DROP' }).ringrxId, null);
  assert.strictEqual(fax.parseWebhookQuery({ pages: 'many' }).pages, null);
});

test('a RingRx retry of the same fax is a duplicate, by id or, with no id, by the bytes', () => {
  const at = '2026-12-04T15:00:00Z';
  const row = fax.buildInboundFax({ id: 'f1', parsed: fax.parseWebhookQuery({ id: '77' }), hash: fax.sha256(Buffer.from('%PDF-a')), byteLength: 6, at });
  assert.ok(fax.findDuplicate([row], fax.dedupeKey({ ringrxId: '77', hash: 'other' })));
  assert.strictEqual(fax.findDuplicate([row], fax.dedupeKey({ ringrxId: '78', hash: 'other' })), null);
  const noId = fax.buildInboundFax({ id: 'f2', parsed: fax.parseWebhookQuery({}), hash: fax.sha256(Buffer.from('%PDF-b')), byteLength: 6, at });
  assert.ok(fax.findDuplicate([noId], fax.dedupeKey({ ringrxId: null, hash: fax.sha256(Buffer.from('%PDF-b')) })));
  assert.strictEqual(noId.status, 'received');
});

const stored = () => fax.applyStored(fax.buildInboundFax({ id: 'f1', parsed: fax.parseWebhookQuery({ id: '9' }), hash: 'h', byteLength: 10, at: 't0' }),
  { storageRef: 'drive-1', mimeType: 'application/pdf', at: 't1', by: 'RingRx' });

test('filing needs a stored fax, closes it with who and when, and a closed fax cannot be filed or dismissed again', () => {
  const unstored = fax.buildInboundFax({ id: 'f1', parsed: fax.parseWebhookQuery({}), hash: 'h', at: 't0' });
  assert.strictEqual(fax.applyFiled(unstored, { resultId: 'r', clientId: 'c', at: 't', actor }).code, 'INBOUND_FAX_NOT_STORED');
  const filed = fax.applyFiled(stored(), { resultId: 'r1', clientId: 'c1', orderId: null, at: 't2', actor }).row;
  assert.strictEqual(filed.status, 'filed');
  assert.deepStrictEqual([filed.filed.resultId, filed.filed.clientId, filed.filed.byName], ['r1', 'c1', 'Office Staff']);
  assert.strictEqual(filed.history[filed.history.length - 1].event, 'filed');
  assert.strictEqual(fax.applyFiled(filed, { resultId: 'r2', clientId: 'c2', at: 't3', actor }).code, 'INBOUND_FAX_CLOSED');
  assert.strictEqual(fax.applyDismissed(filed, { reason: 'junk fax', at: 't3', actor }).code, 'INBOUND_FAX_CLOSED');
});

test('dismissing needs a reason and keeps it; a failed store never loses an earlier successful one', () => {
  assert.strictEqual(fax.applyDismissed(stored(), { reason: ' ', at: 't', actor }).code, 'INBOUND_FAX_REASON_REQUIRED');
  const d = fax.applyDismissed(stored(), { reason: 'Advert for printer toner', at: 't2', actor }).row;
  assert.strictEqual(d.status, 'dismissed');
  assert.strictEqual(d.dismissed.reason, 'Advert for printer toner');
  assert.strictEqual(fax.applyStorageFailed(stored(), { error: 'x', at: 't', by: 'b' }).status, 'stored');
  const failed = fax.applyStorageFailed(fax.buildInboundFax({ id: 'f', parsed: fax.parseWebhookQuery({}), hash: 'h', at: 't0' }), { error: 'Drive down', at: 't', by: 'b' });
  assert.strictEqual(failed.status, 'storage_failed');
  assert.ok(fax.isOpen(failed));
});

test('a browser never sees the storage pointer or the hash, and the queue is oldest first', () => {
  const p = fax.publicFax(stored());
  assert.strictEqual(p.stored, true);
  for (const k of ['storage', 'sha256', 'dedupeKey']) assert.ok(!(k in p), k);
  const mk = (id, at, status) => ({ id, receivedAt: at, status });
  const q = fax.openQueue([mk('b', '2026-12-04T10:00Z', 'stored'), mk('a', '2026-12-03T10:00Z', 'storage_failed'), mk('c', '2026-12-01T10:00Z', 'filed')]);
  assert.deepStrictEqual(q.map(r => r.id), ['a', 'b']);
});

test('a suggested match comes from a GFC order reference first, then an exact Quest requisition # on one of our lab orders', () => {
  const orders = [
    { id: 'o1', clientId: 'c1', orderType: 'imaging', orderReference: 'GFC-ORD-K7M3QX' },
    { id: 'o2', clientId: 'c2', orderType: 'lab', lab: { requisitionNumber: 'Q12345678' } },
    { id: 'o3', clientId: 'c3', orderType: 'lab', lab: { requisitionNumber: 'AB12' } },
    { id: 'o4', clientId: 'c4', orderType: 'lab', lab: { requisitionNumber: 'WX-778899' } }
  ];
  assert.deepStrictEqual(fax.suggestMatch('Re: order GFC-ORD-K7M3QX results attached', orders), { orderId: 'o1', clientId: 'c1', via: 'order_reference', reference: 'GFC-ORD-K7M3QX' });
  assert.deepStrictEqual(fax.suggestMatch('Requisition: Q12345678 Collected 12/01', orders), { orderId: 'o2', clientId: 'c2', via: 'requisition_number', reference: 'Q12345678' });
  // A hyphenated requisition # is one token, not two.
  assert.strictEqual(fax.suggestMatch('Req WX-778899 final', orders).clientId, 'c4');
  // Part of a longer token, or too short to be safe, is no match.
  assert.strictEqual(fax.suggestMatch('XQ12345678 and AB12', orders), null);
  assert.strictEqual(fax.suggestMatch('', orders), null);
});

test('the callback URL carries RingRx tokens and leaves out {created_at}, which has spaces', () => {
  const u = fax.callbackUrl('https://app.example.test/');
  assert.ok(u.startsWith('https://app.example.test/api/webhooks/ringrx/fax?'));
  for (const t of ['{id}', '{caller}', '{called}', '{pages}', '{filename}']) assert.ok(u.includes(t), t);
  assert.ok(!u.includes('{created_at}'));
});

// ── RingRx calls, against a fake fetch ──
const RENV = { RINGRX_BASE_URL: 'https://portal.example.test', RINGRX_API_TOKEN: 'tok', RINGRX_API_SECRET: 'sec' };
const res = (status, body, raw) => ({
  ok: status >= 200 && status < 300, status,
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
  arrayBuffer: async () => (raw || Buffer.from(JSON.stringify(body || {})))
});
const fakeFetch = (handler) => {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init: init || {} }); return handler(url, init || {}, calls); };
  fn.calls = calls;
  return fn;
};
const auth = (url) => url.endsWith('/auth/token') ? res(200, { access_token: 'AT', expires_in: 9_999_999_999 }) : null;

test('getFaxPdf reads the fax back from the mailbox and refuses anything that is not a PDF', async () => {
  const ok = fakeFetch((url) => auth(url) || res(200, undefined, Buffer.from('%PDF-1.4 fax')));
  const bytes = await createRingRx({ env: RENV, fetchImpl: ok }).getFaxPdf('55');
  assert.strictEqual(bytes.toString(), '%PDF-1.4 fax');
  assert.strictEqual(ok.calls[1].url, 'https://portal.example.test/voicemails/55/fax_payload_pdf');
  const html = fakeFetch((url) => auth(url) || res(200, undefined, Buffer.from('<html>login</html>')));
  await assert.rejects(() => createRingRx({ env: RENV, fetchImpl: html }).getFaxPdf('55'), e => e.code === 'RINGRX_FETCH_NOT_PDF');
  const gone = fakeFetch((url) => auth(url) || res(404, { error: 'not found' }));
  await assert.rejects(() => createRingRx({ env: RENV, fetchImpl: gone }).getFaxPdf('55'), e => e.code === 'RINGRX_FAX_NOT_FOUND');
});

test('connectInboundFax creates the callback with Basic auth, binds free fax lines and leaves another callback alone', async () => {
  const url = 'https://app.example.test/api/webhooks/ringrx/fax?id={id}';
  const f = fakeFetch((u, init) => {
    const a = auth(u); if (a) return a;
    const m = init.method;
    if (u.endsWith('/pbxcallbacks') && m === 'GET') return res(200, []);
    if (u.endsWith('/pbxcallbacks') && m === 'POST') return res(200, { pbx_callback: { id: 31, ...JSON.parse(init.body).pbx_callback } });
    if (u.endsWith('/pbxfaxes') && m === 'GET') return res(200, [
      { pbx_fax: { id: 1, name: 'Main fax', pbx_callback_id: null } },
      { pbx_fax: { id: 2, name: 'Old line', pbx_callback_id: 99 } }]);
    if (u.endsWith('/pbxfaxes') && m === 'PATCH') return res(200, {});
    return res(500, {});
  });
  const out = await createRingRx({ env: RENV, fetchImpl: f }).connectInboundFax({ url, username: 'ringrx', password: SECRET });
  assert.strictEqual(out.callbackId, '31');
  assert.strictEqual(out.created, true);
  assert.deepStrictEqual(out.bound.map(b => b.name), ['Main fax']);
  assert.deepStrictEqual(out.skipped.map(s => s.name), ['Old line']);
  const post = f.calls.find(c => c.init.method === 'POST' && c.url.endsWith('/pbxcallbacks'));
  const sent = JSON.parse(post.init.body).pbx_callback;
  assert.deepStrictEqual([sent.callback_type, sent.use_basic_auth, sent.auth_username, sent.auth_password], ['fax', true, 'ringrx', SECRET]);
  const patches = f.calls.filter(c => c.init.method === 'PATCH' && c.url.endsWith('/pbxfaxes')).map(c => JSON.parse(c.init.body).pbx_fax);
  assert.deepStrictEqual(patches.map(p => [p.id, p.pbx_callback_id]), [[1, '31']]);
  assert.ok(!JSON.stringify(out).includes(SECRET), 'the secret is never returned');
});

test('connectInboundFax refuses a non-https address and a missing secret before calling RingRx', async () => {
  const f = fakeFetch(() => res(200, {}));
  const rx = createRingRx({ env: RENV, fetchImpl: f });
  await assert.rejects(() => rx.connectInboundFax({ url: 'http://x.test/a', username: 'ringrx', password: SECRET }), e => e.code === 'RINGRX_BAD_CALLBACK_URL');
  await assert.rejects(() => rx.connectInboundFax({ url: 'https://x.test/a', username: 'ringrx', password: '' }), e => e.code === 'RINGRX_WEBHOOK_SECRET_MISSING');
  assert.strictEqual(f.calls.length, 0);
});

// ── Where the routes live ──
const slice = (from, to) => {
  const a = SERVER.indexOf(from); const b = SERVER.indexOf(to, a + 1);
  assert.ok(a > 0 && b > a, `${from} is registered`);
  return SERVER.slice(a, b);
};

test('the webhook verifies the secret before it reads or writes anything, and dedupes before it queues', () => {
  const hook = slice("app.post('/api/webhooks/ringrx/fax'", 'const requireFaxDesk');
  const verify = hook.indexOf('inboundFax.verifyWebhook(');
  assert.ok(verify > 0 && verify < hook.indexOf('withInboundFaxes(') && verify < hook.indexOf('storeInboundFax('));
  assert.ok(hook.indexOf('findDuplicate(') < hook.indexOf('rows.push('));
  assert.match(hook, /if \(dup\) return \{ duplicate: dup \};\s*rows\.push\(/);
  assert.match(hook, /if \(out\.duplicate\) return res\.status\(200\)/);
  assert.match(SERVER, /app\.use\('\/api\/webhooks\/ringrx\/fax', express\.raw\(/);
  assert.ok(SERVER.indexOf("app.use('/api/webhooks/ringrx/fax'") < SERVER.indexOf('app.use(bodyParser.json('), 'raw body before the JSON parser');
});

test('every queue route is the fax desk, and connecting RingRx is admin only', () => {
  const routes = SERVER.match(/app\.(get|post)\('\/api\/clinical\/inbound-faxes[^']*'[^\n]*/g) || [];
  assert.ok(routes.length >= 6);
  for (const r of routes) {
    if (r.includes("'/api/clinical/inbound-faxes/connect'")) assert.match(r, /authenticateToken, requireAdmin/);
    else assert.match(r, /authenticateToken, requireFaxDesk/, r);
  }
  assert.match(SERVER, /function isFaxDesk\(user\) \{\s*return clinicalRoles\.canDocumentClinically\(user\) && !patientScope\.isScoped\(user\);/);
  const desk = slice('const requireFaxDesk = (req, res, next) => {', 'const loadInboundFax');
  assert.match(desk, /if \(patientScope\.isScoped\(req\.user\)\) \{\s*return res\.status\(403\)[^]*?FAX_DESK_ROSTER_ONLY/);
});

test('filing goes through the same order match and result route as every other result, and closes the fax only after', () => {
  const file = slice("app.post('/api/clinical/inbound-faxes/:faxId/file'", "app.post('/api/clinical/inbound-faxes/:faxId/dismiss'");
  assert.ok(file.indexOf('refuseOutsideCareTeam(') < file.indexOf('resolveInboundOrder('));
  assert.ok(file.indexOf('resolveInboundOrder(') < file.indexOf('receiveClinicalResult('));
  assert.ok(file.indexOf('afterFiled:') > file.indexOf('receiveClinicalResult('));
  assert.match(file, /afterFiled: async \(result\) => \{[^]*?inboundFax\.applyFiled\(/);
  assert.match(SERVER, /const receiveClinicalResult = async \(req, res, \{ order, rows, idx, client \}, opts = \{\}\)/);
});

test('the dismiss audit row carries no reason text, and the fax is opened through the app with an audit row', () => {
  const dismiss = slice("app.post('/api/clinical/inbound-faxes/:faxId/dismiss'", "app.post('/api/clinical/inbound-faxes/connect'");
  assert.match(dismiss, /'inbound_fax_dismissed', 'inbound_fax', req\.params\.faxId, \{\}\)/);
  const open = slice("app.get('/api/clinical/inbound-faxes/:faxId/document'", "app.post('/api/clinical/inbound-faxes/:faxId/fetch'");
  assert.ok(open.indexOf("'inbound_fax_opened'") < open.indexOf('res.send('));
  assert.match(open, /X-Content-Type-Options', 'nosniff'/);
});

test('the queue is registered as PHI, and the page draws the tab from the server\'s answer', () => {
  const reg = fs.readFileSync(path.join(__dirname, '..', 'dataMigration.js'), 'utf8');
  assert.match(reg, /key: 'inbound_faxes', phi: true/);
  assert.match(PAGE, /INBOX_TABS\.filter\(\(\[k\]\) => k !== 'faxes' \|\| access\.inboundFaxDesk\)/);
  assert.match(PAGE, /inboxTab === 'faxes' && access\.inboundFaxDesk && <IncomingFaxes/);
  assert.match(SERVER, /inboundFaxDesk: isFaxDesk\(req\.user\)/);
});

test('the fax queue checks again while it is open, so a new fax shows without a reload', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  const start = src.indexOf('const IncomingFaxes = (');
  const body = src.slice(start, src.indexOf('if (err) return', start));
  assert.match(body, /setInterval\(load, INBOUND_FAX_REFRESH_MS\)/);
  assert.match(body, /addEventListener\('focus'/);
  assert.match(body, /clearInterval\(t\)/);
  assert.match(src, /const INBOUND_FAX_REFRESH_MS = 60 \* 1000;/);
});
