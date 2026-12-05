#!/usr/bin/env node
// ============================================================================
// scripts/verify_inbound_fax_render.js — render the REAL public/clinical.html
// in a real browser and work the Incoming Faxes tab (RingRx, 2026-12-04).
//
//   A. A coordinator on the fax desk sees the tab with its count, a waiting
//      fax with the suggested patient, and Open / File / Dismiss.
//   B. File to Patient is prefilled from the suggestion and posts the patient,
//      the reference and the result fields.
//   C. Dismiss needs a reason and posts it.
//   D. A fax that could not be stored offers Fetch from RingRx, not Open.
//   E. An admin sees Connect RingRx.
//   F. A clinician held to a care team never sees the tab.
//   G. Phone width (390): no sideways scroll.
// The API is stubbed. Screenshots go to $GFC_SHOTS (default: the OS temp dir).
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
const clinicalResults = require(path.join(root, 'clinicalResults.js'));
const labOrders = require(path.join(root, 'labOrders.js'));

let pass = 0; const fails = [];
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fails.push(name); console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const COORD = { id: 'u-cc', name: 'Test Coordinator', role: 'user', clinicalRole: 'coordinator', hasClinicalAccess: true };
const ADMIN = { id: 'u-adm', name: 'Test Admin', role: 'admin' };
const SCOPED = { id: 'u-np', name: 'Scoped NP', role: 'user', clinicalRole: 'provider', hasClinicalAccess: true, licenseLevel: 'FNP' };
const P1 = { id: 'c-1', name: 'Test PatientOne', serviceLine: 'ihpc', dob: '1950-01-01' };
const P2 = { id: 'c-2', name: 'Test PatientTwo', serviceLine: 'ihpc', dob: '1951-02-02' };
const faxRows = () => ([
  { id: 'f-1', ringrxId: '9001', fromNumber: '14045550100', pages: 2, receivedAt: '2026-12-04T13:10:00.000Z', status: 'stored', stored: true, statusLabel: 'Waiting to file',
    suggestion: { orderId: 'o-1', clientId: 'c-1', via: 'order_reference', reference: 'GFC-ORD-PPVEAK', clientName: 'Test PatientOne' } },
  { id: 'f-2', ringrxId: '9002', fromNumber: null, pages: 1, receivedAt: '2026-12-04T13:20:00.000Z', status: 'storage_failed', stored: false, statusLabel: 'Not stored', storageError: 'Drive is down' }
]);

const run = async (viewer, label, scenario, opts = {}) => {
  const posted = [];
  const deskViewer = roles.canDocumentClinically(viewer) && !(viewer.role === 'user' && viewer.clinicalRole === 'provider');
  const srv = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url === '/' || url === '/clinical') {
      let html = fs.readFileSync(path.join(root, 'public', 'clinical.html'), 'utf8');
      for (const [file, , re] of CDN_FILES) html = html.replace(re, `/cdn/${file}`);
      res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); return;
    }
    if (url.startsWith('/cdn/')) { res.writeHead(200, { 'Content-Type': 'application/javascript' }); res.end(fs.readFileSync(path.join(CDN, path.basename(url)))); return; }
    const pub = path.join(root, 'public', url);
    if (pub.startsWith(path.join(root, 'public')) && fs.existsSync(pub) && fs.statSync(pub).isFile()) {
      res.writeHead(200, { 'Content-Type': url.endsWith('.js') ? 'application/javascript' : 'application/octet-stream' });
      res.end(url === '/session-guard.js' ? '// stubbed' : fs.readFileSync(pub)); return;
    }
    res.writeHead(404); res.end('');
  });
  await new Promise(r => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
  const page = await browser.newPage({ viewport: opts.viewport || { width: 1440, height: 1000 }, deviceScaleFactor: Number(process.env.GFC_SHOT_SCALE) || 1 });
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e)));
  let FAXES = faxRows();
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() !== 'GET') {
      let body; try { body = JSON.parse(req.postData() || '{}'); } catch (e) { body = {}; }
      posted.push({ path: p, body });
      const m = p.match(/^\/api\/clinical\/inbound-faxes\/([^/]+)\/(file|dismiss|fetch)$/);
      if (m) { FAXES = FAXES.filter(f => f.id !== m[1] || m[2] === 'fetch'); return json({ message: m[2] === 'file' ? 'Normal result filed; the order is resulted' : m[2] === 'fetch' ? 'Fax fetched from RingRx and stored.' : 'Fax dismissed.' }); }
      if (p === '/api/clinical/inbound-faxes/connect') return json({ message: 'Inbound fax is connected on Main fax.' });
      return json({ ok: true });
    }
    if (p === '/api/clinical/status') return json({ configured: true, connected: true, emr: { connected: true }, ringrxFax: { configured: true, reason: null },
      labMeta: { options: labOrders.labOptions(), valueCatalog: clinicalResults.LAB_VALUE_CATALOG, valueFlags: clinicalResults.LAB_VALUE_FLAGS },
      access: { canWrite: roles.canClinicalWrite(viewer), canDocument: roles.canDocumentClinically(viewer), isCoordinator: roles.isCoordinator(viewer),
        clinicalRole: roles.resolveClinicalRole(viewer), capabilities: roles.capabilitiesFor(viewer), credentialCeiling: roles.ceilingFor(viewer),
        canEditOrderDestination: roles.canEditOrderDestination(viewer), canManageTasks: roles.canManageTasks(viewer), inboundFaxDesk: deskViewer } });
    if (p === '/api/clinical/inbound-faxes') {
      if (!deskViewer) return json({ error: 'Fax desk only', code: 'FAX_DESK_ROSTER_ONLY' }, 403);
      return json({ faxes: FAXES, recent: [], interpretations: clinicalResults.INTERPRETATIONS, canConnect: viewer.role === 'admin',
        setup: { webhook: { configured: true, reason: null }, api: { configured: true, reason: null }, callbackUrl: 'https://app.example.test/api/webhooks/ringrx/fax' } });
    }
    if (p === '/api/clinical/patients') return json({ patients: [P1, P2] });
    if (p === '/api/clinical/inbox') return json({ items: [], counts: { total: 0, actionable: 0, overdue: 0 } });
    if (p === '/api/clinical/results/inbox') return json({ results: [], escalations: [], interpretations: clinicalResults.INTERPRETATIONS });
    if (p.endsWith('/my-day')) return json({ date: '2026-12-04', visits: [], totals: { visits: 0, miles: null }, calendar: { ok: true }, unsignedEarlier: [], openTasks: [] });
    if (p === '/api/clinical/digest') return json({ pending: [], upcoming: [], upcomingDays: 7, calendar: { ok: true }, counts: { pending: 0, upcoming: 0, overdue: 0 } });
    return json({});
  });
  await page.addInitScript((u) => { try { localStorage.setItem('admin_token', 'probe'); localStorage.setItem('admin_user', JSON.stringify(u)); } catch (e) { /* empty */ } }, viewer);
  console.log(`\n${label}`);
  try {
    await page.goto(`${base}/clinical#inbox`, { waitUntil: 'networkidle' });
    const inboxBtn = page.locator('button:has-text("Inbox"):visible, a:has-text("Inbox"):visible').first();
    if (await inboxBtn.count()) await inboxBtn.click();
    await page.waitForTimeout(500);
    await scenario(page, posted);
  } catch (e) {
    console.log('   body:', (await page.locator('body').innerText().catch(() => '')).slice(0, 2000));
    fails.push(`scenario threw (${label}): ${e.message.split('\n')[0]}`);
    console.log(`FAIL  scenario threw: ${e.message}`);
  }
  ok(`no page errors (${viewer.name}, ${label.slice(0, 2)})`, pageErrors.length === 0, pageErrors.join(' | '));
  await browser.close(); srv.close();
};
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `fax-${name}.png`), fullPage: false });
const body = (page) => page.locator('body').innerText();
const tab = (page) => page.locator('.tabbtn', { hasText: 'Incoming Faxes' });
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

(async () => {
  await run(COORD, 'A–D. a coordinator works the fax queue', async (page, posted) => {
    ok('A1 the Inbox has an Incoming Faxes tab with the count', await tab(page).count() === 1 && /Incoming Faxes \(2\)/.test(await tab(page).first().innerText()));
    await tab(page).first().click();
    await page.waitForTimeout(400);
    const b = await body(page);
    ok('A2 the waiting fax shows who sent it and the suggested patient', /Fax from \(404\) 555-0100/.test(b) && /Looks like Test PatientOne/.test(b));
    ok('A3 a stored fax offers Open Fax and File to Patient', await page.locator('button:text-is("Open Fax")').count() === 1 && await page.locator('button:text-is("File to Patient")').count() === 1);
    ok('D1 an unstored fax offers Fetch from RingRx and says why', await page.locator('button:text-is("Fetch from RingRx")').count() === 1 && /could not be stored \(Drive is down\)/.test(b));
    ok('A4 no Connect RingRx for a coordinator', await page.locator('button:text-is("Connect RingRx")').count() === 0);
    await shot(page, '1-queue');
    await page.locator('button:text-is("File to Patient")').first().click();
    await page.waitForTimeout(300);
    const fileBtn = page.locator('button:text-is("File to Chart")');
    ok('B1 the form is prefilled from the suggestion and waits for the result fields', /Suggested from the fax itself: Test PatientOne/.test(await body(page)) && await fileBtn.isDisabled());
    const card = page.locator('.card', { hasText: 'Suggested from the fax itself' }).first();
    await card.locator('label:has-text("Test or Report Name") input').fill('MRI lumbar spine');
    await card.locator('label:has-text("Interpretation") select').selectOption('normal');
    await card.locator('label:has-text("Result Date") input').fill('2026-12-03');
    await card.locator('label:has-text("Performed By") input').fill('Northside Imaging');
    await card.locator('label:has-text("Summary / Impression") input').fill('MRI, no acute findings');
    await shot(page, '2-file-form');
    await fileBtn.click();
    await page.waitForTimeout(500);
    const fp = posted.find(x => x.path.endsWith('/file'));
    ok('B2 filing posts the patient, the reference and the result', fp && fp.body.clientId === 'c-1' && fp.body.orderReference === 'GFC-ORD-PPVEAK' && fp.body.interpretation === 'normal' && fp.body.resultDate === '2026-12-03' && fp.body.testName === 'MRI lumbar spine');
    ok('B3 the filed fax leaves the queue with a confirmation', /result filed/.test(await body(page)) && await page.locator('button:text-is("File to Patient")').count() === 0);
    await page.locator('button:text-is("Dismiss")').first().click();
    const dis = page.locator('button:text-is("Dismiss Fax")');
    ok('C1 Dismiss needs a reason', await dis.isDisabled());
    await page.locator('input[placeholder^="Junk fax"]').fill('Duplicate of one already filed');
    await dis.click();
    await page.waitForTimeout(400);
    const dp = posted.find(x => x.path.endsWith('/dismiss'));
    ok('C2 the reason is posted', dp && /Duplicate/.test(JSON.stringify(dp.body)));
    ok('C3 the queue is empty and says so', /No faxes are waiting/.test(await body(page)));
    await shot(page, '3-empty');
  });

  await run(ADMIN, 'E. an admin connects RingRx', async (page, posted) => {
    await tab(page).first().click();
    await page.waitForTimeout(400);
    ok('E1 Connect RingRx is offered', await page.locator('button:text-is("Connect RingRx")').count() === 1);
    await page.locator('button:text-is("Connect RingRx")').click();
    await page.waitForTimeout(400);
    ok('E2 it posts and shows the answer', posted.some(x => x.path.endsWith('/connect')) && /connected on Main fax/.test(await body(page)));
    await shot(page, '4-connect');
  });

  await run(SCOPED, 'F. a care-team clinician', async (page) => {
    ok('F1 no Incoming Faxes tab', await tab(page).count() === 0);
  });

  await run(COORD, 'G. phone width', async (page) => {
    const strip = tab(page).first();
    if (await strip.isVisible()) await strip.click();
    await page.waitForTimeout(400);
    await page.locator('button:text-is("File to Patient")').first().click();
    await page.waitForTimeout(300);
    ok('G1 the queue and the file form fit a phone', await noSideScroll(page));
    await shot(page, '5-phone');
  }, { viewport: { width: 390, height: 844 } });

  console.log(`\n${pass} passed, ${fails.length} failed. Screenshots: ${SHOTS}`);
  process.exit(fails.length ? 1 : 0);
})();
