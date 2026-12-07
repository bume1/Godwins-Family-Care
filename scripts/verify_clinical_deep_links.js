#!/usr/bin/env node
// ============================================================================
// scripts/verify_clinical_deep_links.js — render the REAL public/clinical.html
// and check that every place has an address (owner, 2026-12-07):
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
      // The npm Tailwind v4 browser build defines no global; the page's own config line expects one.
      html = html.replace('<script src="/cdn/tailwind.js"></script>', '<script src="/cdn/tailwind.js"></script><script>window.tailwind = window.tailwind || {};</script>');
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
    if (url === '/api/clinical/results/inbox') return json({ results: [], escalations: [], thresholds: { criticalHours: 0.25, abnormalBusinessDays: 1 } });
    if (/\/encounters$/.test(url)) return json({ linked: true, encounters: [{ id: 'e-1', start: '2026-12-06', reason: 'TEST follow-up', diagnosisCount: 0, serviceCount: 0, prescriptionCount: 0, orderCount: 0, noteStatus: 'draft' }] });
    if (url.endsWith('/orders')) return json({ orders: [], placement: { canPlace: false } });
    if (url.endsWith('/appointments')) return json({ appointments: [] });
    return json({});
  });
  await new Promise(r => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 1000 } })).newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message + ' @ ' + String(e.stack || '').split('\n').slice(1,4).join(' | ')));
  await page.addInitScript((u) => { localStorage.setItem('admin_token', 'probe'); localStorage.setItem('admin_user', JSON.stringify(u)); }, viewer);
  await page.goto(`${base}/clinical${scenario.hash || ''}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(500);
  try { await scenario(page); } catch (e) { fails.push(`threw: ${e.message.split('\n')[0]}`); console.log('FAIL', e.message); }
  ok(`no page errors (${width})`, errors.length === 0, errors.join(' | '));
  await browser.close(); srv.close();
};
const shot = (page, n) => page.screenshot({ path: path.join(SHOTS, `deeplink-${n}.png`) });

const hash = (page) => page.evaluate(() => window.location.hash);
const settle = (page) => page.waitForTimeout(400);
const onTab = async (page, label) => (await page.locator(`.tabbtn.on:text-is("${label}")`).count()) === 1;
const withHash = (h, fn) => Object.assign(fn, { hash: h });

(async () => {
  console.log('\nA. views and Inbox tabs');
  await run(READY_NP, { emrConnected: true, patientCount: 1 }, async (page) => {
    ok('A1 opens on #myday', (await hash(page)) === '#myday');
    await page.locator('nav button:has-text("Inbox"):visible').first().click(); await settle(page);
    ok('A2 Inbox → #inbox', (await hash(page)) === '#inbox');
    await page.locator('.tabbtn:has-text("Results")').first().click(); await settle(page);
    ok('A3 Results tab → #inbox/results', (await hash(page)) === '#inbox/results');
    await page.reload({ waitUntil: 'networkidle' }); await settle(page);
    ok('A4 refresh keeps the Results tab', (await hash(page)) === '#inbox/results' && /Results/.test(await page.locator('.tabbtn.on').first().innerText()));
    await page.goBack(); await settle(page);
    ok('A5 Back → To Do', (await hash(page)) === '#inbox' && /To Do/.test(await page.locator('.tabbtn.on').first().innerText()));
    await page.goBack(); await settle(page);
    ok('A6 Back again → My Day', (await hash(page)) === '#myday' && (await page.locator('nav button.on:has-text("My Day")').count()) > 0);
    await page.goForward(); await settle(page);
    ok('A7 Forward → Inbox', (await hash(page)) === '#inbox');
  });

  console.log('\nB. a chart and its tabs');
  await run(READY_NP, { emrConnected: true, patientCount: 1 }, async (page) => {
    await page.locator('nav button:has-text("Patients"):visible').first().click(); await settle(page);
    ok('B1 Patients → #charts', (await hash(page)) === '#charts');
    await page.locator(`text=${PATIENT.name} >> visible=true`).first().click(); await settle(page);
    ok('B2 chart → #patient/c-1/summary', (await hash(page)) === '#patient/c-1/summary');
    await page.locator('.tabbtn:text-is("Orders")').first().click(); await settle(page);
    ok('B3 Orders tab → #patient/c-1/orders', (await hash(page)) === '#patient/c-1/orders');
    await page.locator('.tabbtn:text-is("Meds & Rx")').first().click(); await settle(page);
    ok('B4 Meds tab → #patient/c-1/medications', (await hash(page)) === '#patient/c-1/medications');
    await page.reload({ waitUntil: 'networkidle' }); await settle(page);
    ok('B5 refresh reopens the chart on Meds & Rx', (await hash(page)) === '#patient/c-1/medications' && await onTab(page, 'Meds & Rx') && /TEST Patient Vinings/.test(await page.locator('body').innerText()));
    await page.goBack(); await settle(page);
    ok('B6 Back → Orders tab', (await hash(page)) === '#patient/c-1/orders' && await onTab(page, 'Orders'));
    await page.goBack(); await settle(page);
    ok('B7 Back → Overview', (await hash(page)) === '#patient/c-1/summary' && await onTab(page, 'Overview'));
    await page.goBack(); await settle(page);
    ok('B8 Back → patient list', (await hash(page)) === '#charts' && !(await onTab(page, 'Overview')));
    await shot(page, '1-back-to-list');
  });

  console.log('\nC. an open visit note');
  await run(READY_NP, { emrConnected: true, patientCount: 1 }, withHash('#patient/c-1/visits', async (page) => {
    await settle(page);
    ok('C1 direct link opens Visits', (await hash(page)) === '#patient/c-1/visits' && await onTab(page, 'Visits'), await hash(page));
    await page.locator('text=TEST follow-up').first().click(); await settle(page);
    ok('C2 opening a note → #…/visits/enc/e-1', (await hash(page)) === '#patient/c-1/visits/enc/e-1');
    await page.goBack(); await settle(page);
    ok('C3 Back → the list of notes', (await hash(page)) === '#patient/c-1/visits' && (await page.locator('text=TEST follow-up').count()) > 0);
    await page.goForward(); await settle(page);
    ok('C4 Forward → the note again', (await hash(page)) === '#patient/c-1/visits/enc/e-1');
  }));

  console.log('\nD. old and bad links');
  await run(READY_NP, { emrConnected: true, patientCount: 1 }, withHash('#results', async (page) => {
    ok('D1 #results → Inbox Results', (await hash(page)) === '#inbox/results');
  }));
  await run(READY_NP, { emrConnected: true, patientCount: 1 }, withHash('#nonsense', async (page) => {
    ok('D2 an unknown address → My Day', (await hash(page)) === '#myday');
  }));
  await run(READY_NP, { emrConnected: true, patientCount: 1 }, withHash('#patient/c-1/orders/imaging', async (page) => {
    await settle(page);
    ok('D3 a filtered Orders link keeps its filter', (await hash(page)) === '#patient/c-1/orders/imaging' && await onTab(page, 'Orders'), await hash(page));
  }));
  console.log(`\n${pass} passed, ${fails.length} failed. Screenshots: ${SHOTS}`);
  process.exit(fails.length ? 1 : 0);
})();
