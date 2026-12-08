// Self-test: a referral requisition prints no e-signature until the visit is
// signed, prints the address on file and the plan member ID (never as MBI),
// and its sheet stays editable by the ordering clinician while unsigned
// (2026-12-08). Real app, in-memory store, made-up people. TEST DATA ONLY.
// Run: CDN_PKGS=/tmp/cdnpkgs node scripts/demo/verify_requisition_signature.js <outDir>
const fs = require('fs'); const path = require('path');
const OUT = process.argv[2] || path.join(__dirname, 'out-requisition-signature');
fs.mkdirSync(OUT, { recursive: true });
process.env.PORT = process.env.PORT || '4797';
const env = require('./demo_env');
const bcrypt = require(path.join(__dirname, '..', '..', 'node_modules', 'bcryptjs'));
const { PDFDocument } = require(path.join(__dirname, '..', '..', 'node_modules', 'pdf-lib'));
const packetImport = require('../../welcomePacketImport');
const { chromium } = require('playwright');
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
function localFor(url) {
  const u = new URL(url);
  const map = [
    [/react-dom@18[^/]*\/umd\/(.*)$/, m => path.join(PK, 'react-dom/umd', m[1])],
    [/react@18[^/]*\/umd\/(.*)$/, m => path.join(PK, 'react/umd', m[1])],
    [/@babel\/standalone@7[^/]*\/(.*)$/, m => path.join(PK, '@babel/standalone', m[1])],
    [/@tabler\/icons-webfont@[^/]+\/(.*)$/, m => path.join(PK, '@tabler/icons-webfont', m[1])]
  ];
  if (u.host === 'cdn.tailwindcss.com') return path.join(PK, '@tailwindcss/browser/dist/index.global.js');
  const bare = url.split('?')[0];
  for (const [re, f] of map) { const m = bare.match(re); if (m) return f(m); }
  return null;
}
let pass = 0, fail = 0;
const ok = (c, label) => { if (c) { pass++; console.log('  ok:   ' + label); } else { fail++; console.log('  FAIL: ' + label); } };
const pdfText = async (buf) => { const runs = await packetImport.extractRuns(await PDFDocument.load(buf)); return runs.map(r => r.text).join(' '); };

(async () => {
  const pw = await bcrypt.hash('DemoPass!2026', 4);
  const today = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();
  env.STORE.set('users', [
    { id: 'p_test_np', role: 'user', name: 'TEST Clinician', email: 'test.np@example.test', password: pw, requirePasswordChange: false,
      hasClinicalAccess: true, clinicalRole: 'provider', clinicalRoleConfirmedAt: now, licenseLevel: 'FNP-BC', prescriberCredential: 'MD', npi: '1234567893' },
    { id: 'c_test_ref', role: 'client', name: 'TEST Refpatient', email: 'test.refpatient@example.test', password: pw, requirePasswordChange: false,
      enrollmentStatus: 'enrolled', serviceLine: 'BOTH', openEmrPatientId: null, address: {}, careTeam: { assignedFNPs: ['p_test_np'] },
      intake: { firstName: 'TEST', lastName: 'Refpatient', dob: '1941-03-09', gender: 'Female', addressLine1: '118 Test Log Dr, Canton, GA 30114',
        insuranceTypes: ['Medicare Advantage'], medicare: { id: '912345678', advantagePlan: 'TEST Health Plan Dual Complete', rank: 'Primary' } } }
  ]);
  env.STORE.set('encounter_billing', [{ id: 'eb1', clientId: 'c_test_ref', encounterUuid: 'enc-test-1', reason: 'Orders only', date: today, ordersOnly: true, note: null, diagnoses: [{ code: 'I10', description: 'Essential (primary) hypertension' }] }]);
  env.STORE.set('clinical_orders', [{
    id: 'ord-test-1', clientId: 'c_test_ref', puuid: null, encounterUuid: 'enc-test-1', orderType: 'referral', orderReference: 'GFC-ORD-TESTA7',
    tests: ['Home health'], priority: 'routine', diagnosisCodes: ['I10'], notes: 'Skilled nursing 2x/week for 4 weeks.',
    orderingClinician: { id: 'p_test_np', name: 'TEST Clinician', licenseLevel: 'FNP-BC', npi: '1234567893' },
    status: 'ordered', statusHistory: [{ status: 'ordered', at: now }], sends: [], transmission: 'manual', createdAt: now, updatedAt: now,
    referral: { destination: 'external', specialty: 'Home health', receivingPractice: 'TEST Home Health Agency', receivingFax: '4045550100', reason: 'Skilled nursing and PT after a fall', clinicalSummary: 'Gait instability; needs home safety evaluation.', urgency: 'routine', attachments: [] }
  }]);
  const { call, login, BASE, STORE } = await env.boot();
  // The boot migrations may rewrite users; keep the clinician's credentials.
  const np = await login('test.np@example.test', 'DemoPass!2026');
  const getPdf = async () => {
    const r = await fetch(`${BASE}/api/clinical/orders/ord-test-1/requisition.pdf`, { headers: { Authorization: `Bearer ${np.token}` } });
    if (!r.ok) throw new Error(`requisition ${r.status} ${await r.text()}`);
    return Buffer.from(await r.arrayBuffer());
  };
  let buf = await getPdf(); fs.writeFileSync(path.join(OUT, 'TEST_requisition_unsigned.pdf'), buf);
  let text = await pdfText(buf);
  ok(!/Electronically signed/.test(text), 'unsigned: no electronic signature on the requisition');
  ok(/NOT SIGNED\. Awaiting the signature of TEST Clinician, FNP-BC/.test(text), 'unsigned: the sheet says it is not signed');
  ok(/118 Test Log Dr, Canton, GA 30114/.test(text), 'the address on file prints (empty structured address skipped)');
  ok(!/MBI/.test(text), 'no MBI line when no real MBI is on file');
  ok(/Member ID 912345678/.test(text), 'the plan member ID prints under the payer');
  ok(/Skilled nursing 2x\/week for 4 weeks\./.test(text), 'the order notes print on the sheet');

  let r = await call('POST', '/api/clinical/orders/ord-test-1/sent', np.token, { channel: 'doximity', recipientName: 'TEST Home Health Agency', recipientFax: '4045550100' });
  ok(r.status === 409 && r.body.code === 'ORDER_NOT_SIGNED', `an unsigned order cannot be recorded as sent (${r.status} ${r.body && r.body.code})`);
  r = await call('PUT', '/api/clinical/orders/ord-test-1/sheet', np.token, { notes: 'Skilled nursing 2x/week for 4 weeks, then reassess.', clinicalSummary: 'Gait instability after a fall on 12/1; needs home safety evaluation.', reason: 'Skilled nursing and PT after a fall' });
  ok(r.status === 200, `the ordering clinician edits the sheet while unsigned (${r.status} ${r.body && (r.body.error || r.body.message)})`);
  let list = await call('GET', '/api/clinical/patients/c_test_ref/orders', np.token);
  const o1 = (list.body.orders || []).find(o => o.id === 'ord-test-1');
  ok(o1 && o1.signature && o1.signature.signed === false && o1.can.editSheet === true, 'the chart is told: unsigned, sheet editable');

  // Browser: the order detail.
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
  await ctx.route(/^https?:\/\/(?!localhost)/, rr => {
    const url = rr.request().url();
    if (url.includes('fonts.g')) return rr.fulfill({ status: 200, body: '', contentType: 'text/css' });
    const f = localFor(url);
    if (!f || !fs.existsSync(f)) return rr.abort();
    rr.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
  });
  await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE + '/login');
  await page.fill('input[type=email], input[autocomplete=username]', 'test.np@example.test');
  await page.fill('input[type=password]', 'DemoPass!2026');
  await page.click('button[type=submit]'); await page.waitForTimeout(2500);
  await page.goto(BASE + '/clinical#patient/c_test_ref/orders'); await page.waitForTimeout(5000);
  await page.getByText(/GFC-ORD-TESTA7 · routine/).first().click().catch(() => {});
  await page.waitForTimeout(1500);
  if (!(await page.locator('[data-order-unsigned]').count())) {
    await page.locator('text=Home health').first().click().catch(() => {});
    await page.waitForTimeout(1500);
  }
  ok(await page.locator('[data-order-unsigned]').count() === 1, 'order detail says it is not signed yet');
  ok(/Order Sheet Notes/.test(await page.innerText('body')), 'order detail shows the sheet notes');
  ok(await page.locator('button:text-is("Mark Faxed")').count() === 0, 'no Mark Faxed while unsigned');
  await page.screenshot({ path: path.join(OUT, '01-order-unsigned-detail.png'), fullPage: false });
  await page.locator('[data-edit-sheet]').click(); await page.waitForTimeout(500);
  await page.locator('[data-sheet-editor] textarea').last().fill('Skilled nursing 2x/week for 4 weeks, then reassess. Call the daughter before the first visit.');
  await page.screenshot({ path: path.join(OUT, '02-edit-order-sheet.png'), fullPage: false });
  await page.locator('[data-sheet-editor] button:text-is("Save Changes")').click(); await page.waitForTimeout(2000);
  ok(/Call the daughter before the first visit/.test(await page.innerText('body')), 'the edited notes show on the order');

  // The clinician signs the visit (the attestation Sign Orders writes).
  const atts = (await STORE.get('encounter_attestations')) || [];
  const signedAt = new Date().toISOString();
  atts.push({ id: 'att1', clientId: 'c_test_ref', encounterUuid: 'enc-test-1', signedAt, signedBy: { id: 'p_test_np', name: 'TEST Clinician' }, ordersOnly: true, orderIds: ['ord-test-1'] });
  await STORE.set('encounter_attestations', atts);
  buf = await getPdf(); fs.writeFileSync(path.join(OUT, 'TEST_requisition_signed.pdf'), buf);
  text = await pdfText(buf);
  ok(/Electronically signed by TEST Clinician, FNP-BC, NPI 1234567893, on/.test(text), 'signed: the e-signature prints');
  ok(/Call the daughter before the first visit/.test(text), 'signed: the edited notes print');
  r = await call('PUT', '/api/clinical/orders/ord-test-1/sheet', np.token, { notes: 'late change' });
  ok(r.status === 409 && r.body.code === 'ORDER_SHEET_SIGNED', 'once signed the sheet is fixed');
  r = await call('POST', '/api/clinical/orders/ord-test-1/sent', np.token, { channel: 'doximity', recipientName: 'TEST Home Health Agency', recipientFax: '4045550100' });
  ok(r.status === 200, `a signed order is recorded as sent (${r.status} ${r.body && (r.body.error || r.body.message)})`);
  await page.reload(); await page.waitForTimeout(4500);
  await page.getByText(/GFC-ORD-TESTA7 · routine/).first().click().catch(() => {}); await page.waitForTimeout(1500);
  ok(await page.locator('[data-order-signed]').count() === 1, 'order detail shows it is signed');
  ok(await page.locator('[data-edit-sheet]').count() === 0, 'no Edit Order Sheet once signed');
  ok(await page.locator('button:text-is("Record Resend")').count() === 1, 'a signed, sent order offers Record Resend');
  await page.screenshot({ path: path.join(OUT, '03-order-signed-detail.png'), fullPage: false });

  ok(!errors.length, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(`\n${pass} passed, ${fail} failed`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
