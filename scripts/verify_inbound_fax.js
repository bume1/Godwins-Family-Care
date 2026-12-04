#!/usr/bin/env node
// VERIFY: incoming faxes from RingRx land in a holding queue and are filed to
// a patient or dismissed, over real HTTP.
//
// Boots the REAL app on an in-memory store (scripts/demo/demo_env.js), points
// RingRx at a local test double, and stubs Google Drive in memory. Every check
// reads the stored rows back. What RingRx itself posts is NOT proven here:
// one live test fax after the webhook secret is set confirms it.
//
//   node scripts/verify_inbound_fax.js
const http = require('http');
const path = require('path');
const bcrypt = require('bcryptjs');
const PDFDocument = require('pdfkit');

const FAKE_PORT = 4793;
const SECRET = 'probe-webhook-secret-0123456789abcdef';
const fake = { auths: 0, pdfReads: 0, callbacks: [], faxServices: null, patches: [] };
const readAll = (req) => new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });

const makePdf = (lines) => new Promise((resolve) => {
  const doc = new PDFDocument({ size: 'LETTER' });
  const chunks = [];
  doc.on('data', c => chunks.push(c));
  doc.on('end', () => resolve(Buffer.concat(chunks)));
  for (const l of lines) doc.fontSize(12).text(l);
  doc.end();
});
let fetchPdf = null;

const server = http.createServer(async (req, res) => {
  const body = await readAll(req);
  const send = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
  if (req.url === '/auth/token' && req.method === 'POST') {
    fake.auths++;
    const j = JSON.parse(body.toString() || '{}');
    if (j.token !== 'probe-token' || j.secret !== 'probe-secret') return send(401, { error: 'Invalid API token or secret' });
    return send(200, { token_type: 'bearer', access_token: 'AT-probe', expires_in: Math.floor(Date.now() / 1000) + 300 });
  }
  if (req.headers.authorization !== 'Bearer AT-probe') return send(401, { error: 'Not Authenticated' });
  const m = req.url.match(/^\/voicemails\/([^/]+)\/fax_payload_pdf$/);
  if (m && req.method === 'GET') {
    fake.pdfReads++;
    if (m[1] !== '9002') return send(404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': 'application/pdf' });
    return res.end(fetchPdf);
  }
  if (req.url === '/pbxcallbacks') {
    if (req.method === 'GET') return send(200, fake.callbacks.map(c => ({ pbx_callback: c })));
    const j = JSON.parse(body.toString() || '{}').pbx_callback;
    if (req.method === 'POST') { const c = { ...j, id: 77 }; fake.callbacks.push(c); return send(201, { pbx_callback: c }); }
    if (req.method === 'PATCH') { const i = fake.callbacks.findIndex(c => c.id === j.id); fake.callbacks[i] = j; return send(200, { pbx_callback: j }); }
  }
  if (req.url === '/pbxfaxes') {
    if (req.method === 'GET') return send(200, fake.faxServices.map(f => ({ pbx_fax: f })));
    if (req.method === 'PATCH') {
      const j = JSON.parse(body.toString() || '{}').pbx_fax;
      fake.patches.push(j);
      const i = fake.faxServices.findIndex(f => f.id === j.id); fake.faxServices[i] = j;
      return send(200, { pbx_fax: j });
    }
  }
  send(404, { error: 'not found' });
});

let pass = 0; const fails = [];
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fails.push(name); console.log(`FAIL  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`); } };

(async () => {
  await new Promise(r => server.listen(FAKE_PORT, r));
  process.env.PORT = '4794';
  process.env.USERS_CACHE_TTL = '0';
  process.env.RINGRX_BASE_URL = `http://localhost:${FAKE_PORT}`;
  process.env.RINGRX_API_TOKEN = 'probe-token';
  process.env.RINGRX_API_SECRET = 'probe-secret';
  process.env.RINGRX_WEBHOOK_SECRET = SECRET;

  // demo_env first: it sets MFA_ENFORCE and the store before config loads.
  const env = require('./demo/demo_env');
  const { STORE, call, login, boot, BASE } = env;
  // Drive in memory. Uploads fail on demand, to test the Fetch backstop.
  const root = path.join(__dirname, '..');
  const drive = require(path.join(root, 'googledrive.js'));
  const FILES = new Map(); let nextFile = 1; let failUploads = false;
  const put = async (...args) => {
    const buf = args.find(a => Buffer.isBuffer(a));
    if (failUploads) throw new Error('Drive is down (probe)');
    const id = `drv-${nextFile++}`; FILES.set(id, Buffer.from(buf)); return { fileId: id };
  };
  drive.uploadInboundFaxFile = put;
  drive.uploadClientDocumentFile = put;
  drive.downloadFileBuffer = async (id) => { if (!FILES.has(id)) throw new Error('File not found'); return FILES.get(id); };

  await boot();
  await new Promise(r => setTimeout(r, 4000));
  env.settleUsers();
  const clinicalRepo = require(path.join(root, 'clinicalRepository.js'));

  const PW = 'Probe-pass-2026!';
  const hash = await bcrypt.hash(PW, 4);
  const users = STORE.get('users');
  const admin = users.find(u => u.role === 'admin');
  admin.npi = '1902310568'; admin.licenseLevel = 'FNP';
  const P1 = { id: 'c-fax-1', role: 'client', name: 'Test PatientOne', email: 'fax.p1@example.test', serviceLine: 'IHPC', enrollmentStatus: 'enrolled', dob: '1950-01-01' };
  const P2 = { id: 'c-fax-2', role: 'client', name: 'Test PatientTwo', email: 'fax.p2@example.test', serviceLine: 'IHPC', enrollmentStatus: 'enrolled', dob: '1951-02-02' };
  const SCOPED = { id: 'u-scoped', role: 'user', name: 'Scoped Clinician', email: 'scoped.np@example.test', password: hash,
    hasClinicalAccess: true, clinicalRole: 'provider', licenseLevel: 'FNP', npi: '1234567893', requirePasswordChange: false };
  users.push(P1, P2, SCOPED);
  STORE.set('users', users);
  const AT = new Date().toISOString();
  const order = clinicalRepo.buildOrder({ id: 'o-fax-1', clientId: P1.id, puuid: null, encounterUuid: 'e-1', at: AT,
    actor: { id: admin.id, name: admin.name, npi: admin.npi, licenseLevel: 'FNP', clinicalRole: 'provider' },
    encounterDiagnoses: [{ code: 'M54.5', description: 'Low back pain' }],
    input: { orderType: 'imaging', tests: ['MRI lumbar spine'], diagnosisCodes: ['M54.5'], priority: 'routine', facilityName: 'Northside Imaging', facilityFax: '4045550100' } });
  if (order.error) throw new Error(order.error);
  const o1 = { ...order.order, status: 'sent' };
  STORE.set('clinical_orders', [o1]);
  const REF = o1.orderReference;
  const faxes = () => STORE.get('inbound_faxes') || [];
  const faxBy = (rid) => faxes().find(f => f.ringrxId === rid);

  const T = (await login(admin.email, 'gfcforever2026')).token;
  const TS = (await login(SCOPED.email, PW)).token;

  const pdfA = await makePdf(['Northside Imaging - MRI report', `Re: ${REF}`, 'Impression: no acute findings.']);
  const pdfB = await makePdf(['Discharge summary', 'No reference on this one.']);
  fetchPdf = await makePdf(['Outside records, refetched']);
  const post = (qs, bytes, headers) => fetch(`${BASE}/api/webhooks/ringrx/fax?${qs}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf', ...headers }, body: bytes })
    .then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  const basic = (pw) => ({ Authorization: `Basic ${Buffer.from(`ringrx:${pw}`).toString('base64')}` });
  const settle = () => new Promise(r => setTimeout(r, 600));

  // A. The webhook.
  const a1 = await post('id=9001&caller=14045550100&pages=1', pdfA, {});
  ok('A no secret: 401, nothing stored', a1.status === 401 && faxes().length === 0, a1);
  const a2 = await post('id=9001&caller=14045550100&pages=1', pdfA, basic('wrong-secret-wrong-secret-wrong'));
  ok('A wrong secret: 401, nothing stored', a2.status === 401 && faxes().length === 0, a2);
  const a3 = await post('id=9001&caller=14045550100&called=14049136705&pages=1&filename=fax9001.pdf', pdfA, basic(SECRET));
  ok('A right secret: 202', a3.status === 202, a3);
  await settle();
  const f1 = faxBy('9001');
  ok('A stored: received, with from, to, pages and file name', f1 && f1.fromNumber === '14045550100' && f1.toNumber === '14049136705' && Number(f1.pages) === 1 && f1.fileName === 'fax9001.pdf', f1);
  ok('A stored in Drive, status Waiting to File', f1 && f1.storage && FILES.has(f1.storage.storageRef) && f1.status === 'stored', f1 && { status: f1.status, storage: f1.storage });
  ok('A suggestion read the order reference off the fax', f1 && f1.suggestion && f1.suggestion.orderId === 'o-fax-1' && f1.suggestion.clientId === P1.id, f1 && f1.suggestion);
  const a4 = await post('id=9001&caller=14045550100&pages=1', pdfA, basic(SECRET));
  ok('A a repeat post is a duplicate, not a second row', a4.status === 200 && a4.body.duplicate === true && faxes().length === 1, a4);
  const a5 = await post('id=9003', pdfB, { 'X-GFC-Webhook-Secret': SECRET });
  ok('A the secret header also works', a5.status === 202, a5);
  await settle();

  // B. Who may work the queue.
  const b1 = await call('GET', '/api/clinical/inbound-faxes', TS);
  ok('B a care-team-scoped clinician is refused by name', b1.status === 403 && b1.body.code === 'FAX_DESK_ROSTER_ONLY', b1.body);
  const b2 = await call('GET', '/api/clinical/inbound-faxes', T);
  ok('B admin sees both open faxes, oldest first', b2.status === 200 && b2.body.faxes.length === 2 && b2.body.faxes[0].ringrxId === '9001', b2.body);
  ok('B the list carries the suggested patient\'s name', b2.body.faxes[0].suggestion && b2.body.faxes[0].suggestion.clientName === 'Test PatientOne');
  ok('B the list never carries the storage ref or the secret', !JSON.stringify(b2.body).includes('drv-') && !JSON.stringify(b2.body).includes(SECRET));
  ok('B setup says the webhook and API are connected', b2.body.setup.webhook.configured === true && b2.body.setup.api.configured === true, b2.body.setup);
  const st = await call('GET', '/api/clinical/status', T);
  ok('B status tells the page this user is on the fax desk', st.body.access && st.body.access.inboundFaxDesk === true);

  // C. Open a fax: through the app, audited.
  const c1 = await fetch(`${BASE}/api/clinical/inbound-faxes/${f1.id}/document`, { headers: { Authorization: `Bearer ${T}` } });
  const cBytes = Buffer.from(await c1.arrayBuffer());
  ok('C open answers the PDF bytes', c1.status === 200 && cBytes.equals(pdfA));
  ok('C the open is in the activity log', JSON.stringify(STORE.get('activity_log') || []).includes('inbound_fax_opened'));

  // D. Filing: wrong patient refused, right one files and closes.
  const d1 = await call('POST', `/api/clinical/inbound-faxes/${f1.id}/file`, T, { clientId: P2.id, orderReference: REF, interpretation: 'normal', performedBy: 'Northside Imaging', summary: 'MRI read' });
  ok('D a reference on another patient\'s order is refused', d1.status === 409 && d1.body.code === 'ORDER_REFERENCE_WRONG_PATIENT', d1.body);
  ok('D the refused fax is still open, no result written', faxBy('9001').status === 'stored' && (STORE.get('clinical_results') || []).length === 0);
  const d2 = await call('POST', `/api/clinical/inbound-faxes/${f1.id}/file`, T, { orderReference: REF });
  ok('D no patient chosen: refused', d2.status === 400 && d2.body.code === 'INBOUND_FAX_PATIENT_REQUIRED', d2.body);
  const d3 = await call('POST', `/api/clinical/inbound-faxes/${f1.id}/file`, T, { clientId: P1.id, orderReference: REF, interpretation: 'normal', resultDate: AT.slice(0, 10), performedBy: 'Northside Imaging', summary: 'MRI read, no acute findings' });
  ok('D filing to the right patient succeeds and moves the order', (d3.status === 200 || d3.status === 201) && d3.body.order && d3.body.order.status === 'resulted', d3.body);
  const results = STORE.get('clinical_results') || [];
  const r1 = results.find(r => r.inboundFaxId === f1.id);
  ok('D a result row carries the fax id, the patient and the order', r1 && r1.clientId === P1.id && r1.orderId === 'o-fax-1', r1);
  ok('D the order moved to resulted', (STORE.get('clinical_orders') || [])[0].status !== 'sent');
  const f1b = faxBy('9001');
  ok('D the fax closed as filed, naming the result and who filed it', f1b.status === 'filed' && f1b.filed && f1b.filed.resultId === (r1 && r1.id) && f1b.filed.byId === admin.id, f1b);
  const d4 = await call('POST', `/api/clinical/inbound-faxes/${f1.id}/file`, T, { clientId: P1.id });
  ok('D a filed fax cannot be filed twice', d4.status === 409 && d4.body.code === 'INBOUND_FAX_CLOSED', d4.body);

  // E. Dismiss.
  const f3 = faxBy('9003');
  const e1 = await call('POST', `/api/clinical/inbound-faxes/${f3.id}/dismiss`, T, {});
  ok('E dismiss without a reason is refused', e1.status === 400, e1.body);
  const e2 = await call('POST', `/api/clinical/inbound-faxes/${f3.id}/dismiss`, T, { reason: 'Junk fax, a marketing flyer' });
  ok('E dismiss with a reason closes it', e2.status === 200 && faxBy('9003').status === 'dismissed' && faxBy('9003').dismissed.reason === 'Junk fax, a marketing flyer', e2.body);
  ok('E the audit row does not carry the reason', !JSON.stringify(STORE.get('activity_log') || []).includes('marketing flyer'));
  const e3 = await call('GET', '/api/clinical/inbound-faxes', T);
  ok('E the queue is empty and both are under Recently Closed', e3.body.faxes.length === 0 && e3.body.recent.length === 2, e3.body);

  // F. Storage fails, then Fetch from RingRx recovers it.
  failUploads = true;
  const f2r = await post('id=9002&pages=2', await makePdf(['first copy']), basic(SECRET));
  ok('F RingRx still gets its 202 when storage fails', f2r.status === 202);
  await settle();
  ok('F the row is kept and says it was not stored', faxBy('9002') && faxBy('9002').status === 'storage_failed' && !faxBy('9002').storage, faxBy('9002'));
  failUploads = false;
  const fOpen = await call('GET', `/api/clinical/inbound-faxes/${faxBy('9002').id}/document`, T);
  ok('F opening an unstored fax says to fetch it', fOpen.status === 409 && fOpen.body.code === 'INBOUND_FAX_NOT_STORED');
  const fF = await call('POST', `/api/clinical/inbound-faxes/${faxBy('9002').id}/fetch`, T);
  ok('F Fetch from RingRx answers 200', fF.status === 200, fF.body);
  ok('F stored now, from RingRx\'s copy', faxBy('9002').status === 'stored' && FILES.get(faxBy('9002').storage.storageRef).equals(fetchPdf) && fake.pdfReads === 1);

  // G. Connect RingRx: binds the free fax line, leaves a foreign one alone.
  fake.faxServices = [{ id: 1, name: 'Main fax', pbx_callback_id: null }, { id: 2, name: 'Billing fax', pbx_callback_id: 55 }];
  const gS = await call('POST', '/api/clinical/inbound-faxes/connect', TS);
  ok('G a non-admin cannot connect', gS.status === 403);
  const g1 = await call('POST', '/api/clinical/inbound-faxes/connect', T);
  ok('G connect answers 200 and names the bound line', g1.status === 200 && /Main fax/.test(g1.body.message) && /Billing fax/.test(g1.body.message), g1.body);
  ok('G the callback is fax type, basic auth, our webhook URL', fake.callbacks.length === 1 && fake.callbacks[0].callback_type === 'fax' && fake.callbacks[0].use_basic_auth === true
    && fake.callbacks[0].auth_username === 'ringrx' && /\/api\/webhooks\/ringrx\/fax\?/.test(fake.callbacks[0].url), fake.callbacks[0]);
  ok('G only the free line was patched', fake.patches.length === 1 && fake.patches[0].id === 1 && String(fake.patches[0].pbx_callback_id) === '77', fake.patches);
  ok('G the answer never carries the secret', !JSON.stringify(g1.body).includes(SECRET));
  const g2 = await call('POST', '/api/clinical/inbound-faxes/connect', T);
  ok('G a second connect reuses the callback and patches nothing new', g2.status === 200 && fake.callbacks.length === 1 && fake.patches.length === 1, g2.body);

  // H. Without the webhook secret, the webhook is closed.
  delete process.env.RINGRX_WEBHOOK_SECRET;
  const h1 = await post('id=9009', pdfB, basic(SECRET));
  ok('H no secret on the server: 503, nothing stored', h1.status === 503 && !faxBy('9009'), h1);

  ok('Z the secret is never stored anywhere', !JSON.stringify([...STORE.values()]).includes(SECRET));
  console.log(`\n${pass} passed, ${fails.length} failed`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
