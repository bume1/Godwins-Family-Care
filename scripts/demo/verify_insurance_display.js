// Self-test: insurance on the client page, the insurance card Files line, the
// document preview, and the member ID label on the chart header (2026-12-08).
// Real app, in-memory store, Drive stubbed, made-up people. TEST DATA ONLY.
// Run: CDN_PKGS=/tmp/cdnpkgs node scripts/demo/verify_insurance_display.js <outDir>
const fs = require('fs'); const path = require('path');
const OUT = process.argv[2] || path.join(__dirname, 'out-insurance-display');
fs.mkdirSync(OUT, { recursive: true });
process.env.PORT = process.env.PORT || '4796';
const env = require('./demo_env');
const drive = require('../../googledrive');
const files = new Map();
drive.uploadClientDocumentFile = async (clientName, d, buf, mime) => {
  const id = `DEMOFILE${String(files.size + 1).padStart(4, '0')}xx`;
  files.set(id, { buf, mime });
  return { fileId: id, fileName: (d && d.fileName) || 'file', webViewLink: `https://drive.google.com/file/d/${id}/view` };
};
drive.downloadFileBuffer = async (id) => (files.get(id) || {}).buf;
drive.testConnection = async () => ({ connected: true, success: true });
const bcrypt = require(path.join(__dirname, '..', '..', 'node_modules', 'bcryptjs'));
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
async function open(browser, { width, height }) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  await ctx.route(/^https?:\/\/(?!localhost)/, r => {
    const url = r.request().url();
    if (url.includes('fonts.g')) return r.fulfill({ status: 200, body: '', contentType: 'text/css' });
    const f = localFor(url);
    if (!f || !fs.existsSync(f)) return r.abort();
    r.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
  });
  await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
  return ctx.newPage();
}
let pass = 0, fail = 0;
const ok = (c, label) => { if (c) { pass++; console.log('  ok:   ' + label); } else { fail++; console.log('  FAIL: ' + label); } };

(async () => {
  const browser = await chromium.launch();
  // Two made-up card images, rendered here so the bytes are real PNG/JPEG.
  const cardPage = await browser.newPage({ viewport: { width: 640, height: 400 } });
  const card = async (side, type) => {
    await cardPage.setContent(`<div style="width:600px;height:360px;margin:20px;border-radius:18px;background:#1f4e5f;color:#fff;font:600 26px sans-serif;padding:28px;box-sizing:border-box">TEST HEALTH PLAN<br><span style="font-size:18px;font-weight:400">Sample card, ${side}</span><br><br><span style="font-size:20px">Member ID 912345678<br>TEST PATIENT</span></div>`);
    return cardPage.screenshot({ type, ...(type === 'jpeg' ? { quality: 85 } : {}) });
  };
  const front = await card('front', 'png'); const back = await card('back', 'jpeg');

  const pw = await bcrypt.hash('DemoPass!2026', 4);
  const intake = {
    firstName: 'Test', lastName: 'Payerpatient', dob: '1942-05-14', serviceLine: 'BOTH', gender: 'Female',
    insuranceTypes: ['Medicare Advantage', 'Medicaid', 'Long-term care insurance'],
    payerType: 'Combination',
    medicare: { id: '912345678', type: 'Medicare Advantage (Part C)', advantagePlan: 'TEST Health Plan Dual Complete', rank: 'Primary', coverageStart: '2026-01-01' },
    medicaid: { memberId: 'TESTMCD0001', plan: 'TEST Medicaid Care', rank: 'Secondary' },
    commercial: {},
    ltc: { carrier: 'Other', carrierOther: 'TEST LTC Mutual', policyNum: 'LTC-0000-TEST', benefit: '$150 / day', rank: 'Not billed' },
    insuranceIds: [{ carrier: 'TEST Health Plan', memberId: '912345678', group: 'TEST100' }],
    paymentMethod: 'Insurance'
  };
  env.STORE.set('users', [
    { id: 'c_test_payer', role: 'client', name: 'TEST Payerpatient', email: 'test.payerpatient@example.test', password: pw,
      enrollmentStatus: 'intake_complete', serviceLine: 'BOTH', requirePasswordChange: false, intake,
      // The record shape that printed "[object Object]": the payer summary the
      // intake mirror assembles, with nested blocks and the card list.
      payer: { type: 'combination', insuranceTypes: intake.insuranceTypes, medicare: intake.medicare, medicaid: intake.medicaid, commercial: {}, ltc: intake.ltc, insuranceIds: intake.insuranceIds, ssnLast4: null, paymentMethod: 'Insurance', billingContact: null } }
  ]);
  const { call, login, BASE, STORE } = await env.boot();
  const c = await login('test.payerpatient@example.test', 'DemoPass!2026');
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  for (const [name, buf, mime] of [['Insurance card front.png', front, 'image/png'], ['Insurance card back.jpg', back, 'image/jpeg']]) {
    const r = await call('POST', '/api/gfc/documents/upload', c.token, { kind: 'insuranceCard', fileName: name, fileDataB64: `data:${mime};base64,${buf.toString('base64')}` });
    ok(r.status === 200, `client uploads ${name}`);
  }
  // An older row typed by its name: a phone photo with no extension.
  let ups = await STORE.get('client_document_uploads');
  const legacyId = 'DEMOFILE9999xx'; files.set(legacyId, { buf: front, mime: 'application/octet-stream' });
  ups.push({ ...ups[0], id: 'doc_legacy_photo', fileName: 'IMG_0412', storedName: 'IMG_0412', mimeType: 'application/octet-stream', driveFileId: legacyId, kind: 'photoId', status: 'received' });
  await STORE.set('client_document_uploads', ups);
  ups = await STORE.get('client_document_uploads');
  for (const u of ups.filter(x => x.kind === 'insuranceCard')) {
    const r = await call('POST', `/api/gfc/admin/enrollment/c_test_payer/documents/${u.id}/review`, a.token, { decision: 'accepted' });
    ok(r.status === 200, `office accepts ${u.fileName}`);
  }
  // The served type follows the bytes.
  const raw = await fetch(`${BASE}/api/gfc/admin/enrollment/c_test_payer/documents/doc_legacy_photo/file`, { headers: { Authorization: `Bearer ${a.token}` } });
  ok(raw.headers.get('content-type') === 'image/png', `an extensionless photo is served as image/png (got ${raw.headers.get('content-type')})`);
  ok(/^inline/.test(raw.headers.get('content-disposition') || ''), 'served inline');

  const page = await open(browser, { width: 1440, height: 1000 });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE + '/login');
  await page.fill('input[type=email], input[autocomplete=username]', 'admin@godwinsfamilycarellc.com');
  await page.fill('input[type=password]', 'gfcforever2026');
  await page.click('button[type=submit]');
  await page.waitForTimeout(2500);
  await page.goto(BASE + '/clients?client=c_test_payer');
  await page.waitForTimeout(4500);
  const body = await page.innerText('body');
  if (body.includes('[object Object]')) { const i = body.indexOf('[object Object]'); console.log('  context:', JSON.stringify(body.slice(Math.max(0, i - 300), i + 60))); }
  ok(!body.includes('[object Object]'), 'no "[object Object]" anywhere on the client page');
  const panel = page.locator('[data-payer-panel]');
  const ptxt = await panel.textContent().catch(() => '');
  for (const s of ['Medicare', 'Medicare ID / beneficiary number', '912345678', 'Not in MBI format', 'TEST Health Plan Dual Complete', 'Medicaid member ID', 'TESTMCD0001', 'Long-term care insurance', 'TEST LTC Mutual', 'LTC-0000-TEST', 'Insurance cards on file', 'TEST100', 'Medicare Advantage, Medicaid, Long-term care insurance']) {
    ok(ptxt.includes(s), `payer panel shows "${s}"`);
  }
  const payerCard = page.locator('div.card:has(h3:text-is("Payer / insurance"))');
  await payerCard.scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
  await payerCard.screenshot({ path: path.join(OUT, '01-payer-insurance-panel.png') });
  const filesCard = page.locator('div.card:has(h3:text-is("Files"))');
  const ftxt = await filesCard.textContent();
  ok(/Insurance card:\s*Insurance card front\.png, Insurance card back\.jpg/.test(ftxt), 'Files lists both accepted insurance card images');
  await filesCard.scrollIntoViewIfNeeded(); await page.waitForTimeout(300);
  await filesCard.screenshot({ path: path.join(OUT, '02-files-insurance-card.png') });

  // Click a card image: it previews on the page, nothing downloads.
  let downloaded = false; page.on('download', () => { downloaded = true; });
  await filesCard.locator('button:text-is("Insurance card front.png")').click();
  await page.waitForSelector('[data-doc-preview] img', { timeout: 8000 }).catch(() => {});
  ok(await page.locator('[data-doc-preview] img').count() === 1, 'the card image previews in place');
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(OUT, '03-insurance-card-preview.png') });
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  ok(await page.locator('[data-doc-preview]').count() === 0, 'Escape closes the preview');
  // The extensionless older photo previews too.
  const legacyBtn = page.locator('button:text-is("IMG_0412")');
  await legacyBtn.scrollIntoViewIfNeeded(); await legacyBtn.click();
  await page.waitForSelector('[data-doc-preview] img', { timeout: 8000 }).catch(() => {});
  ok(await page.locator('[data-doc-preview] img').count() === 1, 'an extensionless older photo previews in place');
  await page.locator('[data-doc-preview] button:text-is("Close")').click(); await page.waitForTimeout(300);
  ok(!downloaded, 'nothing was downloaded by opening a document');

  // Phone width.
  const phone = await open(browser, { width: 390, height: 844 });
  phone.on('pageerror', e => errors.push('phone: ' + e.message));
  await phone.goto(BASE + '/login');
  await phone.fill('input[type=email], input[autocomplete=username]', 'admin@godwinsfamilycarellc.com');
  await phone.fill('input[type=password]', 'gfcforever2026');
  await phone.click('button[type=submit]'); await phone.waitForTimeout(2500);
  await phone.goto(BASE + '/clients?client=c_test_payer'); await phone.waitForTimeout(4500);
  const pf = phone.locator('div.card:has(h3:text-is("Files"))');
  await pf.scrollIntoViewIfNeeded(); await pf.locator('button:text-is("Insurance card back.jpg")').click();
  await phone.waitForSelector('[data-doc-preview] img', { timeout: 8000 }).catch(() => {});
  ok(await phone.locator('[data-doc-preview] img').count() === 1, 'phone: the card previews in place');
  await phone.waitForTimeout(500);
  await phone.screenshot({ path: path.join(OUT, '04-insurance-card-preview-phone.png') });

  // The chart header: the plan number is not labelled MBI.
  await page.goto(BASE + '/clinical#patient/c_test_payer'); await page.waitForTimeout(5000);
  await page.waitForSelector('text=/Dual Complete ID/', { timeout: 15000 }).catch(() => {});
  const htxt = await page.textContent('body');
  ok(!/MBI 912345678/.test(htxt), 'chart header does not call the plan number an MBI');
  ok(/TEST Health Plan Dual Complete ID 912345678/.test(htxt), 'chart header labels it as the plan member ID');
  await page.screenshot({ path: path.join(OUT, '05-chart-header-member-id.png'), clip: { x: 0, y: 0, width: 1440, height: 320 } });

  ok(!errors.length, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(`\n${pass} passed, ${fail} failed`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
