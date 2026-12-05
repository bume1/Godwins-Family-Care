#!/usr/bin/env node
// ============================================================================
// scripts/verify_clinician_nav_render.js — render the REAL public/clinical.html
// and check the clinician navigation (owner, 2026-12-05):
//   A. Calendar is in the main list and on the phone bar.
//   B. My Day shows "Your account is not fully set up" with each missing item,
//      and shows nothing once every item is done.
//   C. Every chart has quick actions, and each one opens its tab.
//   D. A TEST patient's banner carries the Test Patient pill.
//   E. Phone width: no sideways scroll, Calendar on the bottom bar.
// The API is stubbed; mySetup is built by the REAL clinicianSetup module.
// Screenshots go to $GFC_SHOTS (default: the OS temp dir).
// ============================================================================
const http = require('http'); const fs = require('fs'); const path = require('path');
const os = require('os'); const { execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')); } catch (e) {
  try { ({ chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'))); }
  catch (e2) { console.log('SKIP: Playwright is not installed.'); process.exit(0); }
}
const CDN = process.env.GFC_CDN_DIR || path.join(os.tmpdir(), 'gfc-clinical-render-cdn');
fs.mkdirSync(CDN, { recursive: true });
const CDN_FILES = [
  ['react.js', 'https://unpkg.com/react@18/umd/react.production.min.js', /https:\/\/unpkg\.com\/react@18[^"]*/],
  ['react-dom.js', 'https://unpkg.com/react-dom@18/umd/react-dom.production.min.js', /https:\/\/unpkg\.com\/react-dom@18[^"]*/],
  ['babel.js', 'https://unpkg.com/@babel/standalone@7/babel.min.js', /https:\/\/unpkg\.com\/@babel[^"]*/],
  ['tailwind.js', 'https://cdn.tailwindcss.com', /https:\/\/cdn\.tailwindcss\.com/]
];
for (const [file, url] of CDN_FILES) {
  const f = path.join(CDN, file);
  if (!fs.existsSync(f) || fs.statSync(f).size < 1000) execFileSync('curl', ['-sSL', '-m', '90', '-o', f, url]);
}
const SHOTS = process.env.GFC_SHOTS || os.tmpdir();
fs.mkdirSync(SHOTS, { recursive: true });
const roles = require(path.join(root, 'clinicalRoles.js'));
const { setupChecks } = require(path.join(root, 'clinicianSetup.js'));

let pass = 0; const fails = [];
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fails.push(name); console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); } };

const NEW_NP = { id: 'u-np', name: 'TEST Provider', role: 'user', clinicalRole: 'provider', hasClinicalAccess: true, prescriberCredential: 'NP' };
const READY_NP = { ...NEW_NP, npi: '1234567893', protocolNumber: '000000', openEmrProviderId: '9' };
const PATIENT = { id: 'c-1', name: 'TEST Patient Vinings', serviceLine: 'primary_care', openEmrPatientId: 'p-1' };

const run = async (viewer, { emrConnected, patientCount, width = 1440 }, scenario) => {
  const srv = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    const json = (b, s = 200) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (url === '/' || url === '/clinical') {
      let html = fs.readFileSync(path.join(root, 'public', 'clinical.html'), 'utf8');
      for (const [file, , re] of CDN_FILES) html = html.replace(re, `/cdn/${file}`);
      html = html.replace('</head>', `<style type="text/tailwindcss">@theme { --color-primary: #033D50; --color-accent: #C9A44A; --color-cream: #FAF7F2;
        --color-stone-100: #F1ECE2; --color-stone-200: #E8E0D2; --color-stone-500: #5b6b73; --color-stone-600: #4a5a62; --color-stone-700: #34444c; --color-stone-800: #1a2a32; }</style></head>`);
      res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); return;
    }
    if (url.startsWith('/cdn/')) { res.writeHead(200, { 'Content-Type': 'application/javascript' }); res.end(fs.readFileSync(path.join(CDN, path.basename(url)))); return; }
    const pub = path.join(root, 'public', url);
    if (pub.startsWith(path.join(root, 'public')) && fs.existsSync(pub) && fs.statSync(pub).isFile()) {
      res.writeHead(200, { 'Content-Type': url.endsWith('.js') ? 'application/javascript' : 'application/octet-stream' }); res.end(fs.readFileSync(pub)); return;
    }
    if (url === '/api/clinical/status') return json({ configured: true, connected: emrConnected,
      mySetup: setupChecks(viewer, { emr: { connected: emrConnected }, patientCount }),
      access: { canWrite: roles.canClinicalWrite(viewer), canDocument: roles.canDocumentClinically(viewer), isCoordinator: roles.isCoordinator(viewer),
        clinicalRole: roles.resolveClinicalRole(viewer), capabilities: roles.capabilitiesFor(viewer), credentialCeiling: roles.ceilingFor(viewer) } });
    if (url === '/api/clinical/patients') return json({ patients: [PATIENT] });
    if (url.endsWith('/chart')) return json({ banner: { name: PATIENT.name, dob: '1950-01-01', age: 76 }, intakePrefill: {}, problems: [], medications: [], allergies: [], encounters: [], vitals: [], documents: [] });
    if (url.endsWith('/my-day')) return json({ date: '2026-12-05', visits: [], totals: { visits: 0, miles: null }, calendar: { ok: true }, unsignedEarlier: [], openTasks: [] });
    if (url === '/api/clinical/inbox') return json({ items: [], counts: { total: 0, actionable: 0, overdue: 0 } });
    if (url.endsWith('/medrec')) return json({ view: { matched: [], familyOnly: [], emrOnly: [] } });
    if (url.endsWith('/prescriptions')) return json({ prescriptions: [], prescriber: { id: viewer.id, name: viewer.name, isMe: true } });
    if (url.endsWith('/results')) return json({ results: [], trends: [] });
    if (url.endsWith('/orders')) return json({ orders: [], placement: { canPlace: false } });
    return json({});
  });
  await new Promise(r => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 1000 } })).newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript((u) => { localStorage.setItem('admin_token', 'probe'); localStorage.setItem('admin_user', JSON.stringify(u)); }, viewer);
  await page.goto(`${base}/clinical`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  try { await scenario(page); } catch (e) { fails.push(`threw: ${e.message.split('\n')[0]}`); console.log('FAIL', e.message); }
  ok(`no page errors (${width})`, errors.length === 0, errors.join(' | '));
  await browser.close(); srv.close();
};
const shot = (page, n) => page.screenshot({ path: path.join(SHOTS, `nav-${n}.png`) });
const text = (page) => page.locator('body').innerText();

(async () => {
  console.log('\nA–D. a new NP, laptop');
  await run(NEW_NP, { emrConnected: false, patientCount: 0 }, async (page) => {
    const side = await page.locator('nav').first().innerText();
    ok('A1 Calendar is in the sidebar', /Calendar/.test(side));
    const t = await text(page);
    ok('B1 My Day shows the setup card', /Your account is not fully set up yet/.test(t));
    for (const re of [/NPI on file/, /Protocol \(NPA\) number on file/, /Linked to your OpenEMR provider/, /Your own OpenEMR sign-in connected/, /Connect OpenEMR/]) ok(`B2 lists ${re}`, re.test(t));
    await shot(page, '1-myday-setup');
    await page.locator('button:has-text("Patients"):visible').first().click();
    await page.locator(`text=${PATIENT.name} >> visible=true`).first().click();
    await page.waitForTimeout(500);
    ok('D1 Test Patient pill on the banner', await page.locator('text=Test Patient >> visible=true').count() > 0);
    await shot(page, '2-chart-quick-actions');
    for (const [btn, tab] of [['Order Lab or Imaging', 'Orders'], ['Refer', 'Orders'], ['Prescribe or Refill', 'Meds & Rx'], ['Results', 'Results']]) {
      await page.locator(`[data-quick-actions] button:has-text("${btn}")`).first().click();
      await page.waitForTimeout(250);
      ok(`C ${btn} opens ${tab}`, await page.locator(`.tabbtn.on:text-is("${tab}")`).count() === 1);
    }
  });
  console.log('\nB3. a ready NP');
  await run(READY_NP, { emrConnected: true, patientCount: 4 }, async (page) => {
    ok('B3 no setup card once ready', !/Your account is not fully set up yet/.test(await text(page)));
  });
  console.log('\nE. phone');
  await run(NEW_NP, { emrConnected: false, patientCount: 0, width: 390 }, async (page) => {
    const bar = await page.locator('nav.cw-bottom').innerText();
    ok('E1 Calendar on the phone bar', /Calendar/.test(bar));
    ok('E2 no sideways scroll', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await shot(page, '3-phone-myday');
  });
  console.log(`\n${pass} passed, ${fails.length} failed. Screenshots: ${SHOTS}`);
  process.exit(fails.length ? 1 : 0);
})();
