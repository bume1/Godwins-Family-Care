#!/usr/bin/env node
// VERIFY: the app faxes an order's requisition through RingRx, over real HTTP.
//
// Boots the REAL app on an in-memory store (scripts/demo/demo_env.js) with the
// RingRx settings pointed at a local test double, seeds TEST DATA orders, and
// reads every stored row back. What RingRx itself accepts is NOT proven here:
// that needs the live API key and a test fax (RingRx notes, open item 4).
//
//   node scripts/verify_ringrx_fax.js
const http = require('http');
const path = require('path');

const FAKE_PORT = 4791;
const fake = { auths: 0, faxes: [], statusReads: 0, refuseNext: false, faxStatus: 'delivered' };
const readAll = (req) => new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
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
  if (req.url === '/voicemails/fax' && req.method === 'POST') {
    if (fake.refuseNext) { fake.refuseNext = false; return send(422, { error: 'called_number is invalid' }); }
    const text = body.toString('latin1');
    const field = (n) => { const m = text.match(new RegExp(`name="${n.replace(/[[\]]/g, '\\$&')}"\\r\\n\\r\\n([^\\r]*)`)); return m ? m[1] : null; };
    fake.faxes.push({ called: field('called_number'), calledName: field('called_name'), subject: field('subject'), cover: field('cover'),
      company: field('company_name'), hasPdf: text.includes('%PDF'), contentType: req.headers['content-type'], raw: text });
    return send(200, { id: 5000 + fake.faxes.length, status: 'queued' });
  }
  if (req.url.startsWith('/voicemails/') && req.method === 'GET') {
    fake.statusReads++;
    return send(200, { id: req.url.split('/').pop(), status: fake.faxStatus, retry: 0, history: ['sent 1 of 1 pages'] });
  }
  send(404, { error: 'not found' });
});

let pass = 0; const fails = [];
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fails.push(name); console.log(`FAIL  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`); } };

(async () => {
  await new Promise(r => server.listen(FAKE_PORT, r));
  process.env.PORT = '4792';
  process.env.USERS_CACHE_TTL = '0';   // the probe seeds the store directly
  process.env.RINGRX_BASE_URL = `http://localhost:${FAKE_PORT}`;
  process.env.RINGRX_API_TOKEN = 'probe-token';
  process.env.RINGRX_API_SECRET = 'probe-secret';
  const env = require('./demo/demo_env');
  const { STORE, call, login, boot } = env;
  await boot();
  await new Promise(r => setTimeout(r, 4000));   // let the boot migrations finish writing users
  env.settleUsers();
  const root = path.join(__dirname, '..');
  const clinicalRepo = require(path.join(root, 'clinicalRepository.js'));

  const users = STORE.get('users');
  const admin = users.find(u => u.role === 'admin');
  admin.npi = '1902310568'; admin.licenseLevel = 'FNP';
  const PATIENT = { id: 'c-rx-1', role: 'client', name: 'Test PatientOne', email: 'test.patientone@example.test', serviceLine: 'IHPC', enrollmentStatus: 'enrolled', dob: '1950-01-01' };
  users.push(PATIENT);
  STORE.set('users', users);
  const AT = new Date().toISOString();
  const DX = [{ code: 'M54.5', description: 'Low back pain' }];
  const build = (id, input) => clinicalRepo.buildOrder({ id, clientId: PATIENT.id, puuid: null, encounterUuid: 'e-1', at: AT,
    actor: { id: admin.id, name: admin.name, npi: admin.npi, licenseLevel: 'FNP', clinicalRole: 'provider' }, encounterDiagnoses: DX,
    input: { diagnosisCodes: ['M54.5'], priority: 'routine', ...input } });
  const mk = (id, input) => { const b = build(id, input); if (b.error) throw new Error(`${id}: ${b.error}`); return b.order; };
  STORE.set('clinical_orders', [
    mk('o-img', { orderType: 'imaging', tests: ['MRI lumbar spine w/o contrast'], facilityName: 'Northside Imaging', facilityFax: '4045550100' }),
    mk('o-pend', { orderType: 'imaging', tests: ['X-ray chest 2 views'] }),
    mk('o-quest', { orderType: 'lab', tests: ['Hemoglobin A1c'], lab: { performingLab: 'quest' } }),
    mk('o-lab', { orderType: 'lab', tests: ['Heavy metals panel'], lab: { performingLab: 'other', labName: 'Peachtree Reference Lab' } })
  ]);
  const order = (id) => STORE.get('clinical_orders').find(o => o.id === id);

  const s = await login(admin.email, 'gfcforever2026');
  const T = s.token;

  const st = await call('GET', '/api/clinical/status', T);
  ok('status serves ringrxFax.configured = true', st.body && st.body.ringrxFax && st.body.ringrxFax.configured === true, st.body && st.body.ringrxFax);
  ok('status never carries the secret', !JSON.stringify(st.body).includes('probe-secret'));

  // A. Send an imaging order: faxed, then recorded.
  const a = await call('POST', '/api/clinical/orders/o-img/fax', T, { note: 'Called ahead', recipientFax: '9999999999' });
  ok('A send answers 200', a.status === 200, a.body);
  ok('A RingRx got one fax with the PDF attached', fake.faxes.length === 1 && fake.faxes[0].hasPdf && /multipart\/form-data/.test(fake.faxes[0].contentType));
  ok('A the fax went to the ORDER\'s number, not one in the body', fake.faxes[0] && fake.faxes[0].called === '14045550100', fake.faxes[0] && fake.faxes[0].called);
  ok('A RingRx asked for NO cover of its own (ours is in the PDF), recipient named', fake.faxes[0] && fake.faxes[0].cover === null && fake.faxes[0].subject === null && fake.faxes[0].calledName === 'Northside Imaging');
  // The faxed PDF read back: page 1 is the GFC cover, the requisition follows.
  const faxed = await (async () => {
    const raw = fake.faxes[0] ? fake.faxes[0].raw : '';
    const start = raw.indexOf('%PDF-'); const end = raw.lastIndexOf('%%EOF');
    if (start < 0 || end < 0) return null;
    const lib = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await lib.getDocument({ data: new Uint8Array(Buffer.from(raw.slice(start, end + 5), 'latin1')), disableFontFace: true, isEvalSupported: false, verbosity: 0 }).promise;
    const pageText = async (n) => (await (await doc.getPage(n)).getTextContent()).items.map(i => i.str).join(' ').replace(/\s+/g, ' ');
    const out = { pages: doc.numPages, cover: await pageText(1), second: doc.numPages > 1 ? await pageText(2) : '' };
    await doc.destroy();
    return out;
  })();
  ok('A page 1 is the GFC cover: recipient, GFC, provider, order number, confidentiality notice', faxed && /FAX/.test(faxed.cover) && /Northside Imaging/.test(faxed.cover)
    && /Godwins Family Care/.test(faxed.cover) && /Provider/.test(faxed.cover) && /GFC order GFC-ORD-/.test(faxed.cover) && /CONFIDENTIALITY NOTICE/.test(faxed.cover), faxed && faxed.cover);
  ok('A the cover names no patient', faxed && !/PatientOne/.test(faxed.cover), faxed && faxed.cover);
  ok('A page count on the cover includes the cover, and the requisition follows', faxed && faxed.cover.includes(`${faxed.pages} including this cover`) && faxed.pages >= 2 && faxed.second.length > 0, faxed && faxed.pages);
  const imgRow = order('o-img');
  const sd = imgRow.sends && imgRow.sends[0];
  ok('A stored: status sent, one send by ringrx', imgRow.status === 'sent' && imgRow.sends.length === 1 && sd.channel === 'ringrx');
  ok('A stored: the RingRx message id and status on the send row', sd && sd.sentByApp === true && sd.ringrx && sd.ringrx.messageId === '5001' && sd.ringrx.status === 'queued', sd);
  ok('A stored: the note, the fax number and the requisition stamp', sd && sd.note === 'Called ahead' && sd.recipientFax === '4045550100' && imgRow.requisitionCount === 1 && !!sd.requisitionGeneratedAt);
  ok('A one sign-in', fake.auths === 1);

  // B. Check delivery.
  const b = await call('POST', '/api/clinical/orders/o-img/fax-status', T);
  ok('B status check answers 200 with RingRx\'s word', b.status === 200 && b.body.send && b.body.send.ringrx.status === 'delivered', b.body);
  ok('B stored: status delivered, checked time set', order('o-img').sends[0].ringrx.status === 'delivered' && !!order('o-img').sends[0].ringrx.checkedAt);

  // C. RingRx refuses: nothing recorded.
  fake.refuseNext = true;
  const before = JSON.stringify(order('o-img'));
  const c = await call('POST', '/api/clinical/orders/o-img/fax', T, {});
  ok('C a refused fax answers 502 and says nothing was recorded', c.status === 502 && /Nothing was recorded/.test(c.body.error), c.body);
  ok('C stored: order unchanged', JSON.stringify(order('o-img')) === before);

  // D. Resend: a second send row, re-sent.
  const d = await call('POST', '/api/clinical/orders/o-img/fax', T, {});
  ok('D resend answers 200 and is a resend', d.status === 200 && d.body.resend === true, d.body);
  ok('D stored: two sends, the newest with its own id', order('o-img').sends.length === 2 && order('o-img').sends[1].ringrx.messageId === '5002' && order('o-img').sends[0].ringrx.messageId === '5001');

  // E. Refusals before anything is faxed.
  const faxesBefore = fake.faxes.length;
  const e1 = await call('POST', '/api/clinical/orders/o-pend/fax', T, {});
  ok('E imaging with no centre refused by name', e1.status === 409 && e1.body.code === 'ORDER_AGENCY_PENDING', e1.body);
  const e2 = await call('POST', '/api/clinical/orders/o-quest/fax', T, {});
  ok('E a Quest lab refused by name', e2.status === 409 && e2.body.code === 'ORDER_QUEST_NO_FAX', e2.body);
  const e3 = await call('POST', '/api/clinical/orders/o-lab/fax', T, { recipientName: 'Peachtree Reference Lab', recipientFax: '12' });
  ok('E a non-Quest lab with a bad number refused', e3.status === 400 && e3.body.code === 'SEND_BAD_FAX', e3.body);
  ok('E none of those reached RingRx', fake.faxes.length === faxesBefore);

  // F. A non-Quest lab with a typed number.
  const f = await call('POST', '/api/clinical/orders/o-lab/fax', T, { recipientName: 'Peachtree Reference Lab', recipientFax: '(678) 555-0199' });
  ok('F non-Quest lab faxed to the typed number', f.status === 200 && fake.faxes[fake.faxes.length - 1].called === '16785550199', f.body);
  ok('F stored: send to Peachtree with its id', order('o-lab').sends[0].recipientName === 'Peachtree Reference Lab' && !!order('o-lab').sends[0].ringrx.messageId);

  // G. The audit trail names the send and never the secret.
  const acts = JSON.stringify(STORE.get('activity_log') || []);
  ok('G activity log has order_sent by ringrx and the failed attempt', /"order_sent"/.test(acts) && /order_fax_failed/.test(acts) && /ringrxMessageId/.test(acts));
  ok('G secret never stored', !JSON.stringify([...STORE.values()]).includes('probe-secret'));

  // H. With the settings gone, the route refuses as not connected.
  delete process.env.RINGRX_API_SECRET;
  const h = await call('POST', '/api/clinical/orders/o-img/fax', T, {});
  ok('H without the key: 503 not connected, naming what is missing', h.status === 503 && h.body.code === 'RINGRX_NOT_CONFIGURED' && /secret/.test(h.body.error), h.body);
  const st2 = await call('GET', '/api/clinical/status', T);
  ok('H status says not connected', st2.body.ringrxFax && st2.body.ringrxFax.configured === false);

  console.log(`\n${pass} passed, ${fails.length} failed`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
