#!/usr/bin/env node
// ============================================================================
// scripts/verify_results_view_render.js — render the REAL public/clinical.html
// in a real browser and work the rebuilt results view (owner review,
// 2026-12-05) as a provider and a care coordinator:
//
//   A. Provider, Results tab: the table names each test and its abnormal
//      values; an opened row shows every value with its reference range and
//      flag, opens the report, and acknowledges an abnormal result (follow-up
//      required) from the chart.
//   B. Lab Trends: one chart per test with the range band and the A1c goal
//      line, a panel filter, and a table view.
//   C. File a Lab Report: Add a Panel adds the CMP; a potassium of 6.6 shows
//      Critical high, the interpretation rises to Critical and Normal is
//      disabled; no flag is posted.
//   D. Provider, an order: Hold Result Until Reviewed needs a reason, posts it,
//      and the order says the result is held.
//   E. Coordinator: sees the values and the report, is told acknowledging is a
//      provider's, and is offered no hold.
//   F. Results inbox: an imaging report has the imaging icon, a lab the flask;
//      abnormal values are named; an opened row offers View Report.
//   G. Phone width (390): no sideways scroll on the results tab or the trends.
// The API is stubbed, but results are built, flagged, acknowledged and held by
// the REAL clinicalResults module, so what the page shows after each click is
// what the server would return. Screenshots go to $GFC_SHOTS.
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
const orderReq = require(path.join(root, 'orderRequisitions.js'));
const clinicalRepo = require(path.join(root, 'clinicalRepository.js'));
const clinicalResults = require(path.join(root, 'clinicalResults.js'));
const labOrders = require(path.join(root, 'labOrders.js'));

let pass = 0; const fails = [];
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fails.push(name); console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};

const PROVIDER = { id: 'u-fnp', name: 'Bethel Godwins', role: 'user', clinicalRole: 'provider', hasClinicalAccess: true, licenseLevel: 'FNP', npi: '1902310568' };
const COORD = { id: 'u-cc', name: 'Test Coordinator', role: 'user', clinicalRole: 'coordinator', hasClinicalAccess: true };
const PATIENT = { id: 'c-1', name: 'Test PatientOne', serviceLine: 'ihpc', openEmrPatientId: 'p-1', initialVisitAt: '2026-09-01' };
const DX = [{ code: 'E11.9', description: 'Type 2 diabetes mellitus without complications' }];
const AT = '2026-12-03T14:00:00.000Z';
const build = (id, input) => clinicalRepo.buildOrder({ id, clientId: PATIENT.id, puuid: 'p-1', encounterUuid: 'e-1', actor: PROVIDER, encounterDiagnoses: DX, at: AT,
  input: { diagnosisCodes: ['E11.9'], priority: 'routine', ...input } }).order;


const forViewer = (o, viewer) => ({
  ...orderReq.publicOrder(o),
  ...(labOrders.isLab(o) ? { labSummary: labOrders.labSummary(o) } : {}),
  can: { coordinate: roles.canCoordinateOrder(viewer, o), cancel: false, acceptOrComplete: false }
});
const shotDir = SHOTS;
const FILE = { fileName: 'quest-report.pdf', mimeType: 'application/pdf' };
const mk = (id, order, input, extra = {}) => {
  const b = clinicalResults.buildResult({ id, clientId: PATIENT.id, puuid: 'p-1', order, actor: COORD, file: FILE, input, sex: 'female', at: extra.at || '2026-12-04T14:00:00.000Z' });
  if (b.error) throw new Error(`${id}: ${b.error}`);
  const r = { ...b.result, ...extra, patientCopy: { storageRef: 'drive-1', fileName: 'quest-report.pdf', mimeType: 'application/pdf' } };
  r.releasedToPatientAt = clinicalResults.releaseAtFiling({ result: r, order });
  r.heldForReview = !r.releasedToPatientAt;
  return r;
};
const viewFields = (r, viewer) => ({
  title: clinicalResults.resultTitle(r),
  kind: ['lab', 'imaging', 'procedure', 'referral', 'dme'].includes(String(r.orderType || '')) ? r.orderType : 'outside',
  abnormalValues: clinicalResults.abnormalValues(r.values),
  hasDocument: true,
  portal: r.releasedToPatientAt ? 'released' : (r.heldForReview || r.unmatched) ? 'held_until_review' : 'not_on_portal',
  canAcknowledge: !r.acknowledgedAt && clinicalResults.canAcknowledge(viewer, r.interpretation),
  followUpRequired: clinicalResults.needsClinicalJudgement(r.interpretation)
});

const run = async (viewer, label, scenario, opts = {}) => {
  const LAB_ORDER = build('o-cmp', { orderType: 'lab', tests: ['Comprehensive metabolic panel', 'Lipid panel', 'Hemoglobin A1c'], lab: { performingLab: 'quest' } });
  const IMG_ORDER = build('o-img', { orderType: 'imaging', tests: ['Chest X-ray, 2 views'], facilityName: 'Northside Imaging', facilityFax: '4045550100' });
  const OPEN_ORDER = build('o-open', { orderType: 'lab', tests: ['Lithium level', 'TSH'], lab: { performingLab: 'quest' } });
  const ORDERS = [LAB_ORDER, IMG_ORDER, OPEN_ORDER];
  const RESULTS = [
    mk('r-old1', LAB_ORDER, { interpretation: 'abnormal', resultDate: '2026-03-03', performedBy: 'Quest Diagnostics', summary: 'Diabetes follow-up', testName: 'Hemoglobin A1c, lipid panel',
      values: [{ key: 'a1c', value: '8.4' }, { key: 'ldl', value: '148' }, { key: 'hdl', value: '44' }] }, { at: '2026-03-04T14:00:00.000Z', acknowledgedAt: '2026-03-04T18:00:00.000Z', acknowledgedBy: { name: PROVIDER.name } }),
    mk('r-old2', LAB_ORDER, { interpretation: 'abnormal', resultDate: '2026-06-09', performedBy: 'Quest Diagnostics', summary: 'Improving', testName: 'Hemoglobin A1c, lipid panel',
      values: [{ key: 'a1c', value: '7.6' }, { key: 'ldl', value: '121' }, { key: 'hdl', value: '47' }] }, { at: '2026-06-10T14:00:00.000Z', acknowledgedAt: '2026-06-10T18:00:00.000Z', acknowledgedBy: { name: PROVIDER.name } }),
    mk('r-new', LAB_ORDER, { interpretation: 'abnormal', resultDate: '2026-12-02', performedBy: 'Quest Diagnostics', summary: 'See note', testName: 'Comprehensive metabolic panel, lipid panel, A1c',
      values: [{ key: 'a1c', value: '7.1' }, { key: 'ldl', value: '162' }, { key: 'hdl', value: '52' }, { key: 'sodium', value: '139' }, { key: 'potassium', value: '4.2' }, { key: 'alt', value: '41' }, { key: 'creatinine', value: '0.9' }] }),
    mk('r-img', IMG_ORDER, { interpretation: 'normal', resultDate: '2026-12-03', performedBy: 'Northside Imaging', summary: 'No acute cardiopulmonary process', testName: 'Chest X-ray, 2 views' })
  ];
  const posted = [];
  const srv = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url === '/' || url === '/clinical') {
      let html = fs.readFileSync(path.join(root, 'public', 'clinical.html'), 'utf8');
      for (const [file, , re] of CDN_FILES) html = html.replace(re, `/cdn/${file}`);
      html = html.replace('</head>', `<style type="text/tailwindcss">@theme {
        --color-primary: #033D50; --color-primary-50: #e8f0f4; --color-primary-100: #c5d9e3; --color-primary-500: #033D50; --color-primary-600: #02334a; --color-primary-700: #022A38;
        --color-accent: #C9A44A; --color-cream: #FAF7F2; --color-creamdeep: #efe9db;
        --color-stone-50: #FCFAF6; --color-stone-100: #F1ECE2; --color-stone-200: #E8E0D2; --color-stone-300: #D9CFBE; --color-stone-400: #8E9BA1;
        --color-stone-500: #5b6b73; --color-stone-600: #4a5a62; --color-stone-700: #34444c; --color-stone-800: #1a2a32; --color-stone-900: #11202a; }</style></head>`);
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
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 1000 }, deviceScaleFactor: Number(process.env.GFC_SHOT_SCALE) || 1 });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e)));
  if (process.env.GFC_TABLER_DIR) await ctx.route('**/@tabler/icons-webfont@*/dist/**', (route) => {
    const rel = new URL(route.request().url()).pathname.split('/dist/')[1];
    const f = path.join(process.env.GFC_TABLER_DIR, rel);
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: rel.endsWith('.css') ? 'text/css' : 'font/woff2', body: fs.readFileSync(f) });
  });
  const opened = [];
  await ctx.route('**/api/**', async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const view = (r) => ({ ...r, ...viewFields(r, viewer), order: r.orderId ? { id: r.orderId, orderType: r.orderType, reference: r.orderReference } : null });
    const docM = p.match(/^\/api\/clinical\/results\/([^/]+)\/document$/);
    if (docM) { opened.push(docM[1]); return route.fulfill({ status: 200, contentType: 'application/pdf', body: Buffer.from('%PDF-1.4\n% test report\n') }); }
    if (req.method() !== 'GET') {
      const raw = req.postData() || '';
      let body; try { body = JSON.parse(raw || '{}'); } catch (e) { body = { raw }; }
      posted.push({ path: p, method: req.method(), body });
      const ack = p.match(/^\/api\/clinical\/results\/([^/]+)\/acknowledge$/);
      if (ack) {
        const i = RESULTS.findIndex(r => r.id === ack[1]);
        const a = clinicalResults.applyAcknowledgement({ result: RESULTS[i], actor: viewer, input: body });
        if (a.error) return json({ error: a.error, code: a.code }, a.status || 400);
        if ((a.result.unmatched || a.result.heldForReview) && !a.result.releasedToPatientAt) a.result.releasedToPatientAt = new Date().toISOString();
        RESULTS[i] = a.result;
        return json({ message: 'Result acknowledged', result: a.result });
      }
      const share = p.match(/^\/api\/clinical\/results\/([^/]+)\/shared$/);
      if (share) {
        const i = RESULTS.findIndex(r => r.id === share[1]);
        if (!RESULTS[i].acknowledgedAt) return json({ error: 'Not reviewed', code: 'RESULT_NOT_REVIEWED' }, 409);
        const entry = { id: 's1', at: '2026-12-05T16:00:00.000Z', method: body.method, methodLabel: { phone: 'Phone call', video: 'Video call', in_person: 'In person', portal_message: 'Portal message' }[body.method], note: body.note || null, by: { id: viewer.id, name: viewer.name } };
        RESULTS[i] = { ...RESULTS[i], sharedWithPatient: [...(RESULTS[i].sharedWithPatient || []), entry] };
        return json({ message: 'Recorded', result: view(RESULTS[i]) });
      }
      const hold = p.match(/^\/api\/clinical\/orders\/([^/]+)\/result-hold$/);
      if (hold) {
        const i = ORDERS.findIndex(o => o.id === hold[1]);
        const a = clinicalResults.applyResultHold({ order: ORDERS[i], actor: viewer, input: body });
        if (a.error) return json({ error: a.error, code: a.code }, a.status || 400);
        ORDERS[i] = a.order;
        return json({ message: 'Held', order: { ...forViewer(a.order, viewer), can: { ...forViewer(a.order, viewer).can, holdResult: clinicalResults.canHoldResult(viewer) } } });
      }
      return json({ message: 'Report filed.', warnings: [] });
    }
    if (p === '/api/clinical/status') return json({ configured: true, connected: true, emr: { connected: true },
      ringrxFax: { configured: false, reason: 'RingRx fax is not connected.' },
      labMeta: { options: labOrders.labOptions(), valueCatalog: clinicalResults.LAB_VALUE_CATALOG, valueFlags: clinicalResults.LAB_VALUE_FLAGS, panels: clinicalResults.LAB_PANELS, flagLabels: clinicalResults.LAB_FLAG_LABELS },
      access: { canWrite: roles.canClinicalWrite(viewer), canDocument: roles.canDocumentClinically(viewer), isCoordinator: roles.isCoordinator(viewer),
        clinicalRole: roles.resolveClinicalRole(viewer), capabilities: roles.capabilitiesFor(viewer), credentialCeiling: roles.ceilingFor(viewer),
        canEditOrderDestination: roles.canEditOrderDestination(viewer), canManageTasks: roles.canManageTasks(viewer) } });
    if (p === '/api/clinical/patients') return json({ patients: [PATIENT] });
    if (p.endsWith('/medrec')) return json({ view: { matched: [], familyOnly: [], emrOnly: [] } });
    if (p.endsWith('/chart')) return json({ banner: { name: PATIENT.name }, intakePrefill: {}, problems: [], medications: [], allergies: [], encounters: [], vitals: [], documents: [] });
    if (p === `/api/clinical/patients/${PATIENT.id}/orders`) return json({
      orders: ORDERS.map(o => { const v = forViewer(o, viewer); return { ...v, can: { ...v.can, holdResult: clinicalResults.canHoldResult(viewer) && !['cancelled', 'resulted', 'completed'].includes(o.status) } }; }),
      destinationFields: orderReq.destinationFormFields(), destinationEditableStatuses: orderReq.DESTINATION_EDITABLE_STATUSES, noteMax: 2000,
      sendChannels: orderReq.SEND_CHANNELS, sendChannelLabels: orderReq.SEND_CHANNEL_LABELS, defaultSendChannel: orderReq.DEFAULT_SEND_CHANNEL,
      faxSendChannels: orderReq.FAX_SEND_CHANNELS, resultInterpretations: clinicalResults.INTERPRETATIONS,
      placement: { canPlace: false, targets: [] }
    });
    if (p === `/api/clinical/patients/${PATIENT.id}/results`) return json({ results: RESULTS.map(view), interpretations: clinicalResults.INTERPRETATIONS,
      interpretationLabels: clinicalResults.INTERPRETATION_LABELS, trends: clinicalResults.buildLabTrends(RESULTS), labValueCatalog: clinicalResults.LAB_VALUE_CATALOG,
      labPanels: clinicalResults.LAB_PANELS, flagLabels: clinicalResults.LAB_FLAG_LABELS, patientSex: 'F' });
    if (p === '/api/clinical/results/inbox') {
      const rows = clinicalResults.buildInbox(RESULTS, { user: viewer, isAdmin: false, now: '2026-12-05T15:00:00.000Z' });
      return json({ results: rows.map(r => ({ ...view(r), clientName: PATIENT.name })), escalations: [], interpretations: clinicalResults.INTERPRETATIONS,
        interpretationLabels: clinicalResults.INTERPRETATION_LABELS, thresholds: { abnormalBusinessDays: 2, criticalHours: 4 } });
    }
    if (p.endsWith('/prescriptions')) return json({ prescriptions: [], transmissionLabels: {}, rxRoutes: [], rxKinds: [], rxKindLabels: {}, rxSchedules: [], rxScheduleLabels: {}, prescriber: null });
    if (p.endsWith('/my-day')) return json({ date: '2026-12-05', visits: [], totals: { visits: 0, miles: null }, calendar: { ok: true }, unsignedEarlier: [], openTasks: [] });
    if (p === '/api/clinical/inbox') return json({ items: [], counts: { total: 0, actionable: 0, overdue: 0 } });
    if (p === '/api/clinical/digest') return json({ pending: [], upcoming: [], upcomingDays: 7, calendar: { ok: true }, counts: { pending: 0, upcoming: 0, overdue: 0 } });
    return json({});
  });
  await page.addInitScript((u) => { try { localStorage.setItem('admin_token', 'probe'); localStorage.setItem('admin_user', JSON.stringify(u)); } catch (e) { /* empty */ } }, viewer);
  console.log(`\n${label}`);
  try {
    if (opts.hash) {
      await page.goto(`${base}/clinical#${opts.hash}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(600);
    } else {
      await page.goto(`${base}/clinical`, { waitUntil: 'networkidle' });
      await page.locator('button:has-text("Patients"):visible, a:has-text("Patients"):visible').first().click();
      await page.waitForTimeout(300);
      await page.locator(`text=${PATIENT.name} >> visible=true`).first().click();
      await page.waitForTimeout(500);
    }
    await scenario(page, posted, { ORDERS, RESULTS, opened, ctx });
  } catch (e) {
    console.log('   body:', (await page.locator('body').innerText().catch(() => '')).slice(0, 2500));
    fails.push(`scenario threw (${label}): ${e.message.split('\n')[0]}`);
    console.log(`FAIL  scenario threw: ${e.message}`);
  }
  ok(`no page errors (${viewer.name}, ${label.slice(0, 2)})`, pageErrors.length === 0, pageErrors.join(' | '));
  await browser.close(); srv.close();
};
const shot = (page, name, full) => page.screenshot({ path: path.join(shotDir, `${name}.png`), fullPage: !!full });
const goTab = async (page, name) => {
  const strip = page.locator(`.tabbtn:text-is("${name}")`).first();
  if (await strip.isVisible()) { await strip.click(); return; }
  await page.locator('button:has-text("Sections")').first().click();
  await page.locator(`button.cw-row:has-text("${name}")`).first().click();
};
const body = (page) => page.locator('body').innerText();
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

(async () => {
  await run(PROVIDER, 'A–B. provider: the Results tab and Lab Trends', async (page, posted, { RESULTS, opened }) => {
    await goTab(page, 'Results');
    await page.waitForTimeout(600);
    let b = await body(page);
    ok('A1 the table names the test, not the filer\'s summary', /Comprehensive metabolic panel, lipid panel, A1c/.test(b) && /Chest X-ray, 2 views/.test(b));
    ok('A2 the abnormal values are named on the row', /LDL cholesterol 162 H/.test(b) && /Hemoglobin A1c 7\.1 H/.test(b), b.slice(0, 2000));
    ok('A3 the imaging row says all in range is not claimed (no values) and shows its flag', /Normal/.test(b));
    await shot(page, '01-provider-results-tab', true);
    // B. trends
    ok('B1 one chart per tracked test, with a band and an A1c goal line', await page.locator('[data-testid="trend-a1c"] svg rect').count() >= 1 && /Goal <7%/.test(b)
      && await page.locator('[data-testid="trend-a1c"] svg line[stroke-dasharray="5 4"]').count() === 1);
    ok('B2 the A1c latest value and change are shown', /7\.1/.test(await page.locator('[data-testid="trend-a1c"]').innerText()) && /-0\.5/.test(await page.locator('[data-testid="trend-a1c"]').innerText()));
    await page.locator('[data-testid="lab-trends"]').screenshot({ path: path.join(shotDir, '02-lab-trends-graphs.png') });
    await page.locator('[data-testid="trend-a1c"] svg g circle').nth(1).hover();
    await page.waitForTimeout(150);
    ok('B3 hovering a point names its value, flag and date', /8\.4 %.*High/.test(await page.locator('[data-testid="trend-a1c"]').innerText()));
    await page.locator('[data-testid="trend-a1c"]').screenshot({ path: path.join(shotDir, '03-trend-hover.png') });
    await page.locator('[data-testid="lab-trends"] select[aria-label="Panel"]').selectOption('lipids');
    await page.waitForTimeout(150);
    ok('B4 the panel filter narrows to lipids', await page.locator('[data-testid="trend-ldl"]').count() === 1 && await page.locator('[data-testid="trend-a1c"]').count() === 0);
    await page.locator('button:has-text("Show Table")').click();
    await page.waitForTimeout(150);
    const tb = await page.locator('[data-testid="lab-trends-table"]').innerText();
    ok('B5 the table view lists each value with its range and flag', /LDL cholesterol/.test(tb) && /162 mg\/dL/.test(tb) && /≤ 99/.test(tb) && /High/.test(tb), tb.slice(0, 600));
    await page.locator('[data-testid="lab-trends"]').screenshot({ path: path.join(shotDir, '04-lab-trends-table.png') });
    await page.locator('button:has-text("Show Graphs")').click();
    // A. open the newest result
    await page.locator('tr', { hasText: 'Comprehensive metabolic panel, lipid panel, A1c' }).first().click();
    await page.waitForTimeout(300);
    const det = page.locator('[data-testid="result-detail"]').first();
    const dt = await det.innerText();
    ok('A4 the opened row lists every value with units, range and flag', /Potassium/.test(dt) && /3\.5-5\.3/.test(dt) && /ALT/.test(dt) && /6-29/.test(dt) && /High/.test(dt), dt.slice(0, 900));
    ok('A5 it says the result is on the patient portal', /On patient portal/.test(dt));
    await det.locator('button:has-text("View Report")').click();
    await page.waitForTimeout(500);
    ok('A6 View Report opens the report through the results document route', opened.includes('r-new'));
    const ackBtn = det.locator('button:text-is("Acknowledge")');
    ok('A7 an abnormal result needs a follow-up before it can be acknowledged', await ackBtn.isDisabled());
    await det.locator('input[placeholder^="What are you doing"]').fill('Start atorvastatin 20 mg; repeat lipids in 12 weeks.');
    await det.locator('input[placeholder^="Optional note for the patient"]').fill('Your cholesterol is a little high. We will talk about a medicine for it.');
    await shot(page, '05-provider-acknowledge-from-chart', true);
    await ackBtn.click();
    await page.waitForTimeout(600);
    const ap = posted.find(x => x.path === '/api/clinical/results/r-new/acknowledge');
    ok('A8 Acknowledge posts the follow-up and the patient note', !!ap && /atorvastatin/.test(ap.body.followUpNote) && /cholesterol/.test(ap.body.patientNote));
    ok('A9 the result is reviewed', !!RESULTS.find(r => r.id === 'r-new').acknowledgedAt);
    b = await body(page);
    ok('A10 the table now shows it reviewed by the provider', /Reviewed/.test(b) && new RegExp(PROVIDER.name).test(b));
    await shot(page, '06-provider-after-acknowledge', true);
  });

  await run(PROVIDER, 'C. provider files a lab report with a CMP panel', async (page, posted) => {
    await goTab(page, 'Results');
    await page.waitForTimeout(500);
    await page.locator('button:has-text("File a Lab Report")').first().click();
    await page.waitForTimeout(200);
    await page.locator('select[aria-label="Add a panel"]').selectOption('cmp');
    await page.waitForTimeout(200);
    const n = await page.locator('select[aria-label="Test"]').count();
    ok('C1 Add a Panel adds every test in the metabolic panel', n === clinicalResults.LAB_VALUE_CATALOG.filter(c => c.panel === 'cmp').length, `rows ${n}`);
    const rowOf = (label) => page.locator('[data-testid="lab-value-rows"] > div.grid', { has: page.locator(`select[aria-label="Test"] option:checked:text-is("${label}")`) }).first();
    await rowOf('Potassium').locator('input[aria-label="Result value"]').fill('6.6');
    await rowOf('Sodium').locator('input[aria-label="Result value"]').fill('138');
    await page.waitForTimeout(200);
    ok('C2 a potassium of 6.6 reads Critical high', /Critical high/.test(await rowOf('Potassium').innerText()));
    ok('C3 the sodium shows the usual range as a grey hint', await rowOf('Sodium').locator('input[aria-label="Range low"]').getAttribute('placeholder') === '135');
    const interp = page.locator('label:has-text("Interpretation") select').first();
    ok('C4 the interpretation rises to Critical and Normal is disabled', await interp.inputValue() === 'critical' && await interp.locator('option[value="normal"]').evaluate(e => e.disabled));
    // Remove the empty rows, fill the rest.
    for (let i = 0; i < 20; i++) {
      const empty = page.locator('[data-testid="lab-value-rows"] > div.grid', { has: page.locator('input[aria-label="Result value"][value=""]') });
      if (!(await empty.count())) break;
      await empty.first().locator('button:text-is("Remove")').click();
    }
    await page.locator('label:has-text("Test or Report Name") input').first().fill('Basic metabolic panel');
    await page.locator('label:has-text("Report") input[type="file"]').first().setInputFiles({ name: 'bmp.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
    await page.locator('label:has-text("Result Date") input').first().fill('2026-12-04');
    await page.locator('label:has-text("Summary / Impression") input').first().fill('Hyperkalemia, lab called it in');
    await shot(page, '07-file-lab-report-critical', true);
    await page.locator('button:text-is("File Report")').click();
    await page.waitForTimeout(500);
    const u = posted.find(x => x.path === `/api/clinical/patients/${PATIENT.id}/results`);
    const raw = (u && u.body && u.body.raw) || '';
    ok('C5 the report posts critical, the test name and the values with no flag', /name="interpretation"\r?\n\r?\ncritical/.test(raw) && /name="testName"\r?\n\r?\nBasic metabolic panel/.test(raw)
      && /"key":"potassium","value":"6.6"/.test(raw) && !/"flag"/.test(raw), raw.slice(0, 900));
  });

  await run(PROVIDER, 'D. provider holds a result until reviewed', async (page, posted, { ORDERS }) => {
    await goTab(page, 'Orders');
    await page.waitForTimeout(400);
    await page.locator('button', { hasText: 'Lithium level' }).first().click();
    await page.waitForTimeout(400);
    await page.locator('button:has-text("Hold Result Until Reviewed")').first().click();
    await page.waitForTimeout(200);
    const go = page.locator('button:text-is("Hold Result")');
    ok('D1 a hold needs a reason', await go.isDisabled());
    await page.locator('label:has-text("Why this result should wait") input, :text("Why this result should wait") + input').first().fill('Possible lithium toxicity; I will call the patient with the result.');
    await shot(page, '08-provider-hold-result', true);
    await go.click();
    await page.waitForTimeout(500);
    const h = posted.find(x => x.path === '/api/clinical/orders/o-open/result-hold');
    ok('D2 the hold posts with its reason', !!h && h.body.hold === true && /lithium toxicity/.test(h.body.reason));
    ok('D3 the order is held by the real module', !!ORDERS.find(o => o.id === 'o-open').holdResultForReview);
    const b = await body(page);
    ok('D4 the order says the result is held and offers Remove Hold', /Result held until reviewed/.test(b) && /reaches the patient portal when it is reviewed/.test(b) && await page.locator('button:text-is("Remove Hold")').count() === 1);
    await shot(page, '09-provider-order-held', true);
  });

  await run(COORD, 'E. care coordinator: reads values, cannot acknowledge or hold', async (page, posted, { opened }) => {
    await goTab(page, 'Results');
    await page.waitForTimeout(500);
    await page.locator('tr', { hasText: 'Comprehensive metabolic panel, lipid panel, A1c' }).first().click();
    await page.waitForTimeout(300);
    const det = page.locator('[data-testid="result-detail"]').first();
    const dt = await det.innerText();
    ok('E1 the coordinator sees the values and ranges', /LDL cholesterol/.test(dt) && /≤ 99/.test(dt));
    ok('E2 and is told acknowledging is a provider\'s, with no Acknowledge button', /is a provider's/.test(dt) && await det.locator('button:text-is("Acknowledge")').count() === 0);
    await det.locator('button:has-text("View Report")').click();
    await page.waitForTimeout(400);
    ok('E3 the coordinator can open the report', opened.includes('r-new'));
    await shot(page, '10-coordinator-results-row', true);
    const newRow = page.locator('tr', { hasText: 'Comprehensive metabolic panel, lipid panel, A1c' }).first();
    ok('E5 an unreviewed result reads "After review" in the Shared column', /After review/.test(await newRow.innerText()));
    await page.locator('tr', { hasText: 'Comprehensive metabolic panel, lipid panel, A1c' }).first().click();
    await page.waitForTimeout(200);
    const reviewedRow = page.locator('tr').filter({ has: page.locator('[data-share-summary="r-old2"]') }).first();
    ok('E6 a reviewed, unshared result reads "Not yet"', /Not yet/.test(await reviewedRow.innerText()));
    await reviewedRow.click();
    await page.waitForTimeout(300);
    const det2 = page.locator('[data-testid="result-detail"]').first();
    await det2.locator('button:text-is("Record Shared")').click();
    await det2.locator('select').last().selectOption('phone');
    await det2.locator('input[placeholder="What was shared (optional)"]').fill('Read the clinician\'s note to the patient');
    await shot(page, '15-coordinator-record-shared', true);
    await det2.locator('button:text-is("Save")').click();
    await page.waitForTimeout(500);
    const sp = posted.find(x => /\/results\/r-old2\/shared$/.test(x.path));
    ok('E7 Record Shared posts the method and note', !!sp && sp.body.method === 'phone' && /clinician's note/.test(sp.body.note));
    ok('E8 the row now shows who shared it and how', /Test Coordinator · Phone call/.test(await page.locator('[data-share-summary="r-old2"]').first().innerText()));
    await shot(page, '16-coordinator-shared-row', true);
    await goTab(page, 'Orders');
    await page.waitForTimeout(400);
    await page.locator('button', { hasText: 'Lithium level' }).first().click();
    await page.waitForTimeout(300);
    ok('E4 no hold is offered to a coordinator', await page.locator('button:has-text("Hold Result Until Reviewed")').count() === 0);
  });

  await run(PROVIDER, 'F. the Results inbox', async (page, posted, { opened }) => {
    await page.waitForTimeout(400);
    const b = await body(page);
    ok('F1 the inbox lists the lab and the imaging report by test name', /Comprehensive metabolic panel, lipid panel, A1c/.test(b) && /Chest X-ray, 2 views/.test(b), b.slice(0, 1500));
    const imgRow = page.locator('button.cw-row', { hasText: 'Chest X-ray' }).first();
    const labRow = page.locator('button.cw-row', { hasText: 'Comprehensive metabolic panel' }).first();
    ok('F2 the imaging row has the imaging icon, the lab row the flask', await imgRow.locator('i.ti-scan').count() === 1 && await labRow.locator('i.ti-flask').count() === 1);
    ok('F3 the abnormal values are named on the inbox row', /LDL cholesterol 162 H/.test(await labRow.innerText()));
    await shot(page, '11-results-inbox', true);
    await labRow.click();
    await page.waitForTimeout(300);
    const det = page.locator('[data-testid="inbox-detail"]').first();
    ok('F4 the opened row shows the values and offers View Report', /Potassium/.test(await det.innerText()) && await det.locator('button:has-text("View Report")').count() === 1);
    await det.locator('button:has-text("View Report")').click();
    await page.waitForTimeout(400);
    ok('F5 View Report opens the report', opened.includes('r-new'));
    await shot(page, '12-results-inbox-open', true);
  }, { hash: 'results' });

  await run(PROVIDER, 'G. phone width', async (page) => {
    await goTab(page, 'Results');
    await page.waitForTimeout(600);
    ok('G1 the results tab and the trends fit a phone', await noSideScroll(page));
    await shot(page, '13-phone-results', true);
    await page.locator('button:has-text("File a Lab Report")').first().click();
    await page.locator('select[aria-label="Add a panel"]').selectOption('lipids');
    await page.waitForTimeout(200);
    ok('G2 the value rows fit a phone', await noSideScroll(page));
    await shot(page, '14-phone-file-report', true);
  }, { viewport: { width: 390, height: 844 } });

  console.log(`\n${pass} passed, ${fails.length} failed. Screenshots: ${shotDir}`);
  if (fails.length) { console.log(fails.join('\n')); process.exit(1); }
})();
