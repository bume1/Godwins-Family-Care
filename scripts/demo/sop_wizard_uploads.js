// SOP screenshots: where wizard uploads land (owner, 2026-12-04).
// Real app, in-memory store, Drive stubbed, made-up people. TEST DATA ONLY.
// Run: node scripts/demo/sop_wizard_uploads.js <outDir>
const fs = require('fs'); const path = require('path');
const OUT = process.argv[2] || path.join(__dirname, 'out-wizard-uploads');
fs.mkdirSync(OUT, { recursive: true });
process.env.PORT = process.env.PORT || '4795';
const env = require('./demo_env');
const drive = require('../../googledrive');
const filing = require('../../clientDocumentFiling');
const files = new Map();
drive.uploadClientDocumentFile = async (clientName, d, buf, mime) => {
  const fileName = d && typeof d === 'object' ? filing.driveName({ at: d.at, label: d.label || d.kind, fileName: d.fileName }) : d;
  const id = `DEMOFILE${String(files.size + 1).padStart(4, '0')}xx`;
  files.set(id, { buf, mime, fileName, section: d && d.kind ? filing.sectionFor(d.kind) : null, clientName });
  return { fileId: id, fileName, webViewLink: `https://drive.google.com/file/d/${id}/view` };
};
drive.downloadFileBuffer = async (id) => (files.get(id) || {}).buf;
drive.testConnection = async () => ({ connected: true, success: true });
const bcrypt = require(path.join(__dirname, '..', '..', 'node_modules', 'bcryptjs'));
const { chromium } = require('playwright');
// The pages' CDN scripts, served from local npm copies (CDN_PKGS), so the
// browser never reaches the internet.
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
async function open({ width, height }) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  await ctx.route(/^https?:\/\/(?!localhost)/, r => {
    const url = r.request().url();
    if (url.includes('fonts.g')) return r.fulfill({ status: 200, body: '', contentType: 'text/css' });
    const f = localFor(url);
    if (!f || !fs.existsSync(f)) return r.abort();
    r.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
  });
  await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
  return { browser, page: await ctx.newPage(), ctx };
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const B64 = 'data:application/pdf;base64,' + PDF.toString('base64');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const pw = await bcrypt.hash('DemoPass!2026', 4);
  env.STORE.set('users', [
    { id: 'c_demo_jane', role: 'client', name: 'Jane Testpatient', email: 'jane.testpatient@example.test', password: pw,
      enrollmentStatus: 'intake_complete', serviceLine: 'BOTH', requirePasswordChange: false,
      intake: { firstName: 'Jane', lastName: 'Testpatient', dob: '1944-03-02', serviceLine: 'BOTH' } }
  ]);
  const { call, login, BASE } = await env.boot();
  const c = await login('jane.testpatient@example.test', 'DemoPass!2026');
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  // What the client sends, in this order, a second apart.
  for (const [kind, name] of [['insuranceCard', 'Medicare card front.pdf'], ['insuranceCard', 'Medicare card back.pdf'], ['photoId', 'Drivers license.pdf'], ['advanceDirective', 'Living will.pdf']]) {
    const r = await call('POST', kind === 'advanceDirective' ? '/api/gfc/intake/upload' : '/api/gfc/documents/upload', c.token, { kind, fileName: name, fileDataB64: B64 });
    if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
    await sleep(1100);
  }
  let r = await call('POST', '/api/gfc/transfer-roi/upload', c.token, { fileName: 'Signed release - Dr Patel.pdf', fileDataB64: B64 });
  if (r.status !== 200) throw new Error(`release: ${r.status}`);
  // A paper consent the office records.
  const type = require('../../consentRegistry').consentDefsForServiceLine('BOTH').find(d => !d.inactive).type;
  const fd = new FormData(); fd.append('signedAt', '2026-12-01');
  fd.append('file', new Blob([PDF], { type: 'application/pdf' }), 'Signed privacy notice.pdf');
  const pr = await fetch(`${BASE}/api/gfc/admin/enrollment/c_demo_jane/consent/${type}/offline`, { method: 'POST', headers: { Authorization: `Bearer ${a.token}` }, body: fd });
  if (pr.status !== 200) throw new Error(`paper consent: ${pr.status} ${await pr.text()}`);

  // Drive layout, as text, for the SOP.
  const layout = [...files.values()].map(f => `GFC Client Documents / ${f.clientName} / ${f.section} / ${f.fileName}`).sort();
  fs.writeFileSync(path.join(OUT, 'drive-layout.txt'), layout.join('\n') + '\n');
  console.log(layout.join('\n'));

  const { browser, page } = await open({ width: 1440, height: 1000 });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(BASE + '/login');
  await page.fill('input[type=email], input[autocomplete=username]', 'admin@godwinsfamilycarellc.com');
  await page.fill('input[type=password]', 'gfcforever2026');
  await page.click('button[type=submit]');
  await page.waitForTimeout(2500);
  await page.goto(BASE + '/clients?client=c_demo_jane');
  await page.waitForTimeout(4000);
  const sec = page.locator('text=Documents from the client').first();
  await sec.scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(800);
  const box = page.locator('section:has-text("Documents from the client"), div.card:has-text("Documents from the client")').last();
  try { await box.screenshot({ path: path.join(OUT, '1 Staff - documents in upload order.png') }); }
  catch (_) { await page.screenshot({ path: path.join(OUT, '1 Staff - documents in upload order.png'), fullPage: false }); }
  await page.screenshot({ path: path.join(OUT, '1b Staff - clients page.png'), fullPage: true });

  // The client's own Documents tab.
  const cp = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await cp.context().route(/^https?:\/\/(?!localhost)/, r => { const f = localFor(r.request().url()); if (!f || !fs.existsSync(f)) return r.abort(); r.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream' }); });
  await cp.goto(BASE + '/login');
  await cp.fill('input[type=email], input[autocomplete=username]', 'jane.testpatient@example.test');
  await cp.fill('input[type=password]', 'DemoPass!2026');
  await cp.click('button[type=submit]');
  await cp.waitForTimeout(3000);
  await cp.waitForTimeout(1500);
  await cp.locator('nav >> text=Documents, aside >> text=Documents').first().click().catch(async () => { await cp.getByText('Documents', { exact: true }).first().click(); });
  await cp.waitForTimeout(3000);
  await cp.screenshot({ path: path.join(OUT, '2 Client - documents tab.png'), fullPage: true });
  console.log('page errors:', errors.length ? errors : 'none');
  await browser.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
