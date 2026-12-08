// RingRx fax: the app sends an order's requisition itself (owner, 2026-11-30).
// The client is driven against a fake fetch so what is asserted is the request
// RingRx would actually receive; the route is read where it lives in server.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { createRingRx, pickId, pickStatus } = require('../ringrx');
const orderReq = require('../orderRequisitions');

const ENV = { RINGRX_BASE_URL: 'https://portal.example.test/', RINGRX_API_TOKEN: 'tok', RINGRX_API_SECRET: 'sec' };
const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const res = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
const fakeFetch = (handler) => {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return handler(url, init, calls.length); };
  fn.calls = calls;
  return fn;
};

test('inert until configured, and it names every missing setting, never a value', () => {
  const st = createRingRx({ env: {} }).status();
  assert.strictEqual(st.configured, false);
  assert.deepStrictEqual(st.missing, ['RINGRX_BASE_URL', 'RINGRX_API_TOKEN', 'RINGRX_API_SECRET']);
  const partial = createRingRx({ env: { RINGRX_API_SECRET: 'shh-value' } }).status();
  assert.ok(!JSON.stringify(partial).includes('shh-value'));
  assert.strictEqual(createRingRx({ env: { ...ENV, RINGRX_BASE_URL: 'http://plain.test' } }).status().configured, false);
  assert.strictEqual(createRingRx({ env: ENV }).status().configured, true);
});

test('not configured: sendFax refuses before any network call', async () => {
  const f = fakeFetch(() => res(200, {}));
  const rx = createRingRx({ env: {}, fetchImpl: f });
  await assert.rejects(() => rx.sendFax({ pdf: Buffer.from('%PDF'), toNumber: '4045551234' }), e => e.code === 'RINGRX_NOT_CONFIGURED');
  assert.strictEqual(f.calls.length, 0);
});

test('auth posts {token, secret} as JSON, then the fax is multipart with the number and the PDF', async () => {
  const t0 = 1_800_000_000_000;
  const f = fakeFetch((url) => url.endsWith('/auth/token')
    ? res(200, { token_type: 'bearer', access_token: 'AT1', expires_in: t0 / 1000 + 300 })
    : res(200, { id: 9876, status: 'queued' }));
  const rx = createRingRx({ env: ENV, fetchImpl: f, now: () => t0 });
  const out = await rx.sendFax({ pdf: Buffer.from('%PDF-1.4 x'), fileName: 'req.pdf', toNumber: '(404) 555-1234', toName: 'Peachtree Imaging', subject: 'GFC order GFC-ORD-ABC', companyName: 'Godwins Family Care', contactPhone: '404-913-6705' });
  assert.strictEqual(out.messageId, '9876');
  assert.strictEqual(out.status, 'queued');
  const [auth, fax] = f.calls;
  assert.strictEqual(auth.url, 'https://portal.example.test/auth/token');
  assert.deepStrictEqual(JSON.parse(auth.init.body), { token: 'tok', secret: 'sec' });
  assert.strictEqual(fax.url, 'https://portal.example.test/voicemails/fax');
  assert.strictEqual(fax.init.headers.Authorization, 'Bearer AT1');
  const form = fax.init.body;
  assert.strictEqual(form.get('called_number'), '14045551234');
  assert.strictEqual(form.get('cover'), 'true');
  assert.strictEqual(form.get('called_name'), 'Peachtree Imaging');
  const file = form.get('faxfiles[]');
  assert.strictEqual(file.type, 'application/pdf');
  assert.strictEqual(Buffer.from(await file.arrayBuffer()).toString(), '%PDF-1.4 x');
});

test('expires_in is an ABSOLUTE time: the token is reused inside it and fetched again after', async () => {
  let t = 1_800_000_000_000;
  const f = fakeFetch((url) => url.endsWith('/auth/token')
    ? res(200, { access_token: `AT${f.calls.length}`, expires_in: Math.floor(t / 1000) + 300 })
    : res(200, { id: 1 }));
  const rx = createRingRx({ env: ENV, fetchImpl: f, now: () => t });
  await rx.sendFax({ pdf: Buffer.from('%PDF'), toNumber: '4045551234' });
  await rx.sendFax({ pdf: Buffer.from('%PDF'), toNumber: '4045551234' });
  assert.strictEqual(f.calls.filter(c => c.url.endsWith('/auth/token')).length, 1, 'one sign-in inside five minutes');
  t += 6 * 60 * 1000;
  await rx.sendFax({ pdf: Buffer.from('%PDF'), toNumber: '4045551234' });
  assert.strictEqual(f.calls.filter(c => c.url.endsWith('/auth/token')).length, 2, 'signs in again after expiry');
});

test('a 401 on the send drops the token and tries once more', async () => {
  let faxTries = 0;
  const f = fakeFetch((url) => {
    if (url.endsWith('/auth/token')) return res(200, { access_token: 'AT', expires_in: 9_999_999_999 });
    faxTries += 1;
    return faxTries === 1 ? res(401, { error: 'Not Authenticated' }) : res(200, { id: 'm-2' });
  });
  const out = await createRingRx({ env: ENV, fetchImpl: f }).sendFax({ pdf: Buffer.from('%PDF'), toNumber: '4045551234' });
  assert.strictEqual(out.messageId, 'm-2');
  assert.strictEqual(f.calls.filter(c => c.url.endsWith('/auth/token')).length, 2);
});

test('a refused key and a refused fax are named errors, and a bad number never reaches RingRx', async () => {
  const bad = fakeFetch(() => res(401, { error: 'Invalid API token or secret' }));
  await assert.rejects(() => createRingRx({ env: ENV, fetchImpl: bad }).sendFax({ pdf: Buffer.from('%PDF'), toNumber: '4045551234' }),
    e => e.code === 'RINGRX_AUTH_REFUSED');
  const refuse = fakeFetch((url) => url.endsWith('/auth/token') ? res(200, { access_token: 'A', expires_in: 9_999_999_999 }) : res(422, { error: 'bad file' }));
  await assert.rejects(() => createRingRx({ env: ENV, fetchImpl: refuse }).sendFax({ pdf: Buffer.from('%PDF'), toNumber: '4045551234' }),
    e => e.code === 'RINGRX_SEND_REFUSED' && /bad file/.test(e.message));
  const none = fakeFetch(() => res(200, {}));
  await assert.rejects(() => createRingRx({ env: ENV, fetchImpl: none }).sendFax({ pdf: Buffer.from('%PDF'), toNumber: '555-1234' }), e => e.code === 'RINGRX_BAD_NUMBER');
  assert.strictEqual(none.calls.length, 0);
});

test('the status is read as RingRx wrote it, from the shapes the API may use', async () => {
  assert.strictEqual(pickId({ voicemail: { id: 7 } }), '7');
  assert.strictEqual(pickId({}), null);
  assert.deepStrictEqual(pickStatus({ voicemail: { status: 'delivered', retry: 0, history: ['a'] } }), { status: 'delivered', retry: '0', history: ['a'] });
});

// Shapes copied from the live account's test fax, 2026-12-04 (values changed).
const LIVE_SEND_REPLY = { _id: 'cb71bd79e477d433e6fc7c86249bfcc4', _rev: '1-abc', fax_svc_id: 95296, message_folder: 'outbox', message_type: 'fax', status: 'new', history: [] };

test('the send reply carries its id as _id, and the app keeps it', async () => {
  assert.strictEqual(pickId(LIVE_SEND_REPLY), 'cb71bd79e477d433e6fc7c86249bfcc4');
  assert.strictEqual(pickId({ id: 'x1', _id: 'y2' }), 'x1');
  const f = fakeFetch((url) => url.endsWith('/auth/token') ? res(200, { access_token: 'A', expires_in: 9_999_999_999 }) : res(200, LIVE_SEND_REPLY));
  const out = await createRingRx({ env: ENV, fetchImpl: f }).sendFax({ pdf: Buffer.from('%PDF-1.4'), toNumber: '4045551234' });
  assert.strictEqual(out.messageId, 'cb71bd79e477d433e6fc7c86249bfcc4');
  assert.strictEqual(out.status, 'new');
});

test('a sent fax is found by listing its folder, since RingRx has no read-by-id route', async () => {
  const sentRow = { id: 'cb71bd79e477d433e6fc7c86249bfcc4', message_folder: 'sent', message_type: 'fax', status: 'sent', history: [{ event_body: 'fax message downloaded' }] };
  const f = fakeFetch((url) => {
    if (url.endsWith('/auth/token')) return res(200, { access_token: 'A', expires_in: 9_999_999_999 });
    if (/\/voicemails\/[^?]/.test(url)) return res(404, { errors: ['Route not found'] });
    if (url.includes('message_folder=outbox')) return res(200, []);
    if (url.includes('message_folder=sent')) return res(200, [{ id: 'other', status: 'sent' }, sentRow]);
    return res(200, []);
  });
  const out = await createRingRx({ env: ENV, fetchImpl: f }).getFax('cb71bd79e477d433e6fc7c86249bfcc4');
  assert.strictEqual(out.status, 'sent');
  assert.strictEqual(out.folder, 'sent');
  assert.ok(f.calls.every(c => !/\/voicemails\/cb71/.test(c.url)), 'never asks the read-by-id route');
  assert.ok(f.calls.some(c => c.url === 'https://portal.example.test/voicemails?message_folder=outbox'));
});

test('a fax still in the outbox reads as RingRx wrote it, and a missing one is named', async () => {
  const f = fakeFetch((url) => url.endsWith('/auth/token') ? res(200, { access_token: 'A', expires_in: 9_999_999_999 })
    : url.includes('outbox') ? res(200, [{ id: 'q1', status: 'new', retry: 0 }]) : res(200, []));
  const rr = createRingRx({ env: ENV, fetchImpl: f });
  assert.strictEqual((await rr.getFax('q1')).status, 'new');
  await assert.rejects(() => rr.getFax('nope'), e => e.code === 'RINGRX_FAX_NOT_FOUND');
  await assert.rejects(() => rr.getFax(null), e => e.code === 'RINGRX_NO_MESSAGE_ID');
  const down = fakeFetch((url) => url.endsWith('/auth/token') ? res(200, { access_token: 'A', expires_in: 9_999_999_999 }) : res(500, { errors: ['x'] }));
  await assert.rejects(() => createRingRx({ env: ENV, fetchImpl: down }).getFax('q1'), e => e.code === 'RINGRX_STATUS_FAILED');
});

test('a send the app made carries its RingRx id, and a status check updates only that row', () => {
  const order = { id: 'o1', status: 'sent', sends: [{ channel: 'ringrx', recipientName: 'A', sentAt: '2026-12-04T15:00:00Z' }] };
  const withD = orderReq.withRingRxDelivery({ order, delivery: { messageId: 'm9', status: 'queued' }, at: '2026-12-04T15:00:00Z' });
  assert.strictEqual(withD.sends[0].sentByApp, true);
  assert.strictEqual(withD.sends[0].ringrx.messageId, 'm9');
  assert.strictEqual(orderReq.latestRingRxSendIndex(withD), 0);
  assert.strictEqual(orderReq.latestRingRxSendIndex(order), -1);
  const checked = orderReq.applyRingRxStatus({ order: withD, index: 0, reading: { status: 'delivered' }, at: '2026-12-04T15:05:00Z' });
  assert.strictEqual(checked.order.sends[0].ringrx.status, 'delivered');
  assert.strictEqual(checked.order.sends[0].ringrx.checkedAt, '2026-12-04T15:05:00Z');
  assert.strictEqual(checked.order.sends[0].recipientName, 'A');
  assert.ok(orderReq.applyRingRxStatus({ order, index: 0, reading: {} }).error);
});

const route = (() => {
  const src = stripComments(SERVER);
  const a = src.indexOf("app.post('/api/clinical/orders/:orderId/fax',");
  const b = src.indexOf("app.post('/api/clinical/orders/:orderId/fax-status'");
  assert.ok(a > 0 && b > a, 'both RingRx routes are registered');
  return src.slice(a, b);
})();

test('the route checks configuration first and records the send only AFTER RingRx accepts it', () => {
  const cfg = route.indexOf("if (!st.configured) return res.status(503)");
  assert.ok(cfg > 0 && cfg < route.indexOf('loadOrderForActor'), 'not connected is refused before the order is even read');
  const sendAt = route.indexOf('await ringrx.sendFax(');
  assert.ok(sendAt > 0);
  assert.ok(route.indexOf("db.set('clinical_orders'") > sendAt, 'nothing is written before the fax is accepted');
  assert.ok(route.indexOf('fileAndStampRequisition(') > sendAt, 'the chart copy is filed after the send');
  assert.ok(route.indexOf('orderReq.applySend({ order, input, actor })') < sendAt, 'the destination is validated before faxing');
  assert.match(route, /Nothing was recorded as sent/);
});

test('the fax goes where the order says: a destination fax overrides anything in the body', () => {
  assert.match(route, /destFax\s*\n?\s*\?\s*\{ note: b\.note, channel: 'ringrx' \}/);
  assert.match(route, /performingLab === 'quest'/);
  assert.match(route, /requisitionRefusal\(order\)/);
});

test('the cover page carries no PHI: no client name, date of birth or diagnosis goes to the cover or to sendFax', () => {
  const start = route.indexOf('faxCover.withCover(');
  assert.ok(start > 0, 'the route draws the GFC cover');
  const call = route.slice(start, route.indexOf('} catch (e) {', start));
  assert.ok(call.includes('await ringrx.sendFax('), 'the covered PDF is what is sent');
  assert.doesNotMatch(call, /client\.(name|firstName|lastName|dob|dateOfBirth|mbi)|diagnos|patient/i);
  assert.match(call, /pdf: covered\.pdf/);
  assert.match(call, /ringrxCover: false/, 'RingRx is asked for no second cover');
  assert.match(call, /fax: reqSettings\.returnFax/, 'return fax from settings, never a literal');
  assert.match(call, /provider:/, 'the ordering provider is named on the cover');
});

test('the chart copy is the requisition without the cover', () => {
  assert.match(route, /fileAndStampRequisition\(req, \{ rows, idx, order, client \}, built\)/);
});

test('ringrxCover: false sends no RingRx cover fields at all', async () => {
  const t0 = 1_800_000_000_000;
  const f = fakeFetch((url) => (url.endsWith('/auth/token') ? res(200, { access_token: 'a', expires_in: t0 / 1000 + 300 }) : res(200, { id: 9 })));
  await createRingRx({ env: ENV, fetchImpl: f, now: () => t0 }).sendFax({ pdf: Buffer.from('%PDF-1.4 x'), toNumber: '4045551234', subject: 'S', companyName: 'C', contactPhone: '404', ringrxCover: false });
  const form = f.calls[f.calls.length - 1].init.body;
  for (const k of ['cover', 'subject', 'company_name', 'contact_phone_number']) assert.strictEqual(form.get(k), null, k);
  assert.strictEqual(form.get('called_number'), '14045551234');
});

test('the page offers Send by RingRx only when the server says it is connected, and calls both routes', () => {
  const page = stripComments(PAGE);
  assert.match(page, /\{canAdvance && !unsigned && ringrxFax\.configured && onFax && !agencyPending && !isQuest &&/, 'Send by RingRx only when connected and signed, never pending, never Quest');
  assert.match(page, /\/api\/clinical\/orders\/\$\{orderId\}\/fax`/);
  assert.match(page, /\/api\/clinical\/orders\/\$\{orderId\}\/fax-status`/);
  assert.match(SERVER, /ringrxFax: \(\(\) => \{ const st = ringrx\.status\(\); return \{ configured: st\.configured, reason: st\.reason \}; \}\)\(\)/);
});

test('the secret is never logged or served', () => {
  const src = stripComments(SERVER);
  assert.doesNotMatch(src, /RINGRX_API_SECRET/);
  const mod = stripComments(fs.readFileSync(path.join(__dirname, '..', 'ringrx.js'), 'utf8'));
  assert.doesNotMatch(mod, /console\.(log|warn|error)/);
});
