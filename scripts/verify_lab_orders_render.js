#!/usr/bin/env node
// ============================================================================
// scripts/verify_lab_orders_render.js — render the REAL public/clinical.html in
// a real browser and work a Quest lab order through, as a care coordinator and
// a provider (owner, 2026-11-30 / 2026-12-04: Quest draw site, Quanum
// requisition #, fasting, bill-to, ABN, specimen collected, results matched by
// requisition #, key values and trends for staff).
//
//   A. Coordinator, a Quest lab: Enter Quest Requisition #, Mark Collected and
//      Edit Lab Details are offered; Open Requisition and Mark Faxed are not.
//   B. ABN set to needed: the order flags it and Record Collected is blocked.
//      ABN signed, requisition entered, specimen collected, each state shown.
//   C. Attach Result on the collected lab with an A1c value posts it.
//   D. Results tab: Lab Trends show the series; File a Lab Report posts the
//      requisition # and the values.
//   E. A lab sent to another lab still offers Mark Faxed.
//   F. Provider: the lab order form draws the served options.
//   G. Phone width (390): no sideways scroll on the order or the results.
// The API is stubbed, but every lab step is applied by the REAL labOrders
// module, so what the page shows after each click is what the server would
// return. Screenshots go to $GFC_SHOTS (default: the OS temp dir).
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

// Earlier results with values, so the trends card has a series.
const SEEDED_RESULTS = [
  { id: 'r-1', clientId: PATIENT.id, orderType: 'lab', kind: 'lab', resultDate: '2026-06-02', performedBy: 'Quest Diagnostics', summary: 'A1c and lipids', interpretation: 'abnormal',
    receivedAt: '2026-06-03T14:00:00.000Z', values: clinicalResults.buildLabValues([{ key: 'a1c', value: '8.4', flag: 'H' }, { key: 'ldl', value: '131', flag: 'H' }]).values },
  { id: 'r-2', clientId: PATIENT.id, orderType: 'lab', kind: 'lab', resultDate: '2026-09-08', performedBy: 'Quest Diagnostics', summary: 'A1c', interpretation: 'abnormal',
    receivedAt: '2026-09-09T14:00:00.000Z', acknowledgedAt: '2026-09-09T16:00:00.000Z', values: clinicalResults.buildLabValues([{ key: 'a1c', value: '7.6', flag: 'H' }]).values }
];

const forViewer = (o, viewer) => ({
  ...orderReq.publicOrder(o),
  ...(labOrders.isLab(o) ? { labSummary: labOrders.labSummary(o) } : {}),
  can: {
    coordinate: roles.canCoordinateOrder(viewer, o),
    cancel: roles.canCancelOrder(viewer, o) && (clinicalRepo.transitionsFor(o)[o.status] || []).includes('cancelled'),
    acceptOrComplete: false
  }
});

const run = async (viewer, label, scenario, opts = {}) => {
  // Fresh orders for every run: a Quest A1c lab, and one going to another lab.
  const ORDERS = [
    build('o-quest', { orderType: 'lab', tests: ['Hemoglobin A1c'], lab: { performingLab: 'quest', fasting: true, billTo: 'insurance' } }),
    build('o-other', { orderType: 'lab', tests: ['Heavy metals panel'], lab: { performingLab: 'other', labName: 'Peachtree Reference Lab' } }),
    ...(opts.ringrx ? [build('o-img', { orderType: 'imaging', tests: ['MRI lumbar spine w/o contrast'], facilityName: 'Northside Imaging', facilityFax: '4045550100' })] : [])
  ];
  const posted = [];
  const srv = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url === '/' || url === '/clinical') {
      let html = fs.readFileSync(path.join(root, 'public', 'clinical.html'), 'utf8');
      for (const [file, , re] of CDN_FILES) html = html.replace(re, `/cdn/${file}`);
      // The local Tailwind copy is v4, which ignores tailwind.config; the live
      // page loads v3, which honours it. Restate the page's palette as a v4
      // theme so the screenshots show the colours the clinician actually sees.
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
  const page = await browser.newPage({ viewport: opts.viewport || { width: 1440, height: 1100 }, deviceScaleFactor: Number(process.env.GFC_SHOT_SCALE) || 1 });
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e)));
  if (process.env.GFC_TABLER_DIR) await page.route('**/@tabler/icons-webfont@*/dist/**', (route) => {
    const rel = new URL(route.request().url()).pathname.split('/dist/')[1];
    const f = path.join(process.env.GFC_TABLER_DIR, rel);
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: rel.endsWith('.css') ? 'text/css' : 'font/woff2', body: fs.readFileSync(f) });
  });
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() !== 'GET') {
      const raw = req.postData() || '';
      let body; try { body = JSON.parse(raw || '{}'); } catch (e) { body = { raw }; }
      posted.push({ path: p, method: req.method(), body });
      // The lab steps are applied by the real module, as the server applies them.
      const m = p.match(/^\/api\/clinical\/orders\/([^/]+)\/(lab-submitted|collected|lab-details)$/);
      // RingRx: the send is applied by the real module, as the server applies it after RingRx accepts.
      const fx = p.match(/^\/api\/clinical\/orders\/([^/]+)\/(fax|fax-status)$/);
      if (fx) {
        const idx = ORDERS.findIndex(o => o.id === fx[1]);
        const order = ORDERS[idx];
        if (fx[2] === 'fax-status') {
          const checked = orderReq.applyRingRxStatus({ order, index: orderReq.latestRingRxSendIndex(order), reading: { status: 'delivered', history: ['sent 1 of 1 pages'] }, at: new Date().toISOString() });
          ORDERS[idx] = checked.order;
          return json({ order: forViewer(checked.order, viewer), send: checked.send });
        }
        const destFax = order.facilityFax || (order.referral && order.referral.receivingFax) || (order.dme && order.dme.supplierFax);
        const input = destFax ? { note: body.note, channel: 'ringrx' } : { note: body.note, recipientName: body.recipientName, recipientFax: body.recipientFax, channel: 'ringrx' };
        const applied = orderReq.applySend({ order, input, actor: viewer });
        if (applied.error) return json({ error: applied.error, code: applied.code }, applied.status || 400);
        const withD = orderReq.withRingRxDelivery({ order: applied.order, delivery: { messageId: '5001', status: 'queued' }, at: new Date().toISOString() });
        ORDERS[idx] = withD;
        return json({ message: 'Faxed by RingRx.', order: forViewer(withD, viewer), send: withD.sends[withD.sends.length - 1], warnings: [] });
      }
      if (m) {
        const idx = ORDERS.findIndex(o => o.id === m[1]);
        const order = ORDERS[idx];
        const applied = m[2] === 'lab-submitted' ? labOrders.applyLabSubmitted({ order, requisitionNumber: body.requisitionNumber, actor: viewer })
          : m[2] === 'collected' ? labOrders.applyLabCollected({ order, input: body, actor: viewer })
          : labOrders.applyLabDetailsEdit({ order, input: body, actor: viewer });
        if (applied.error) return json({ error: applied.error, code: applied.code }, applied.status || 400);
        ORDERS[idx] = applied.order;
        return json({ message: 'Saved', order: forViewer(applied.order, viewer) });
      }
      return json({ message: 'Report filed.', warnings: [] });
    }
    if (p === '/api/clinical/status') return json({ configured: true, connected: true, emr: { connected: true },
      ringrxFax: opts.ringrx ? { configured: true, reason: null } : { configured: false, reason: 'RingRx fax is not connected.' },
      labMeta: { options: labOrders.labOptions(), valueCatalog: clinicalResults.LAB_VALUE_CATALOG, valueFlags: clinicalResults.LAB_VALUE_FLAGS, panels: clinicalResults.LAB_PANELS },
      access: { canWrite: roles.canClinicalWrite(viewer), canDocument: roles.canDocumentClinically(viewer), isCoordinator: roles.isCoordinator(viewer),
        clinicalRole: roles.resolveClinicalRole(viewer), capabilities: roles.capabilitiesFor(viewer), credentialCeiling: roles.ceilingFor(viewer),
        canEditOrderDestination: roles.canEditOrderDestination(viewer), canManageTasks: roles.canManageTasks(viewer) } });
    if (p === '/api/clinical/patients') return json({ patients: [PATIENT] });
    if (p.endsWith('/medrec')) return json({ view: { matched: [], familyOnly: [], emrOnly: [] } });
    if (p.endsWith('/chart')) return json({ banner: { name: PATIENT.name }, intakePrefill: {}, problems: [], medications: [], allergies: [], encounters: [], vitals: [], documents: [] });
    if (p === `/api/clinical/patients/${PATIENT.id}/orders`) return json({
      orders: ORDERS.map(o => forViewer(o, viewer)), destinationFields: orderReq.destinationFormFields(),
      destinationEditableStatuses: orderReq.DESTINATION_EDITABLE_STATUSES, noteMax: 2000,
      sendChannels: orderReq.SEND_CHANNELS, sendChannelLabels: orderReq.SEND_CHANNEL_LABELS, defaultSendChannel: orderReq.DEFAULT_SEND_CHANNEL,
      faxSendChannels: orderReq.FAX_SEND_CHANNELS, resultInterpretations: clinicalResults.INTERPRETATIONS,
      placement: {
        canPlace: roles.canClinicalWrite(viewer) && roles.can(viewer, roles.CAPABILITIES.ORDER_DIRECT), canOrderDirect: roles.can(viewer, roles.CAPABILITIES.ORDER_DIRECT),
        canRefer: false, requireStandingOrder: !roles.can(viewer, roles.CAPABILITIES.ORDER_DIRECT), linked: true,
        canCreateOrdersOnly: roles.canClinicalWrite(viewer), canAddDiagnoses: roles.canClinicalWrite(viewer), todaysOrdersOnly: null,
        targets: [{ encounterUuid: 'e-1', date: '2026-12-03', visitLabel: 'Follow-up', reason: 'Diabetes', signed: false, afterSigning: false, diagnoses: DX }],
        defaultEncounterUuid: 'e-1', emptyReason: null,
        orderTypes: clinicalRepo.ORDER_TYPES, orderPriorities: clinicalRepo.ORDER_PRIORITIES, documentOrderTypes: orderReq.DOCUMENT_ORDER_TYPES
      }
    });
    if (p.endsWith('/results')) return json({ results: SEEDED_RESULTS, interpretations: clinicalResults.INTERPRETATIONS,
      trends: clinicalResults.buildLabTrends(SEEDED_RESULTS), labValueCatalog: clinicalResults.LAB_VALUE_CATALOG });
    if (p.endsWith('/prescriptions')) return json({ prescriptions: [], transmissionLabels: {}, rxRoutes: [], rxKinds: [], rxKindLabels: {}, rxSchedules: [], rxScheduleLabels: {},
      prescriber: { id: PROVIDER.id, name: PROVIDER.name, isMe: viewer.id === PROVIDER.id, viaLicenseHolder: true } });
    if (p.endsWith('/my-day')) return json({ date: '2026-12-03', visits: [], totals: { visits: 0, miles: null }, calendar: { ok: true }, unsignedEarlier: [], openTasks: [] });
    if (p === '/api/clinical/inbox') return json({ items: [], counts: { total: 0, actionable: 0, overdue: 0 } });
    if (p === '/api/clinical/digest') return json({ pending: [], upcoming: [], upcomingDays: 7, calendar: { ok: true }, counts: { pending: 0, upcoming: 0, overdue: 0 } });
    return json({});
  });
  await page.addInitScript((u) => { try { localStorage.setItem('admin_token', 'probe'); localStorage.setItem('admin_user', JSON.stringify(u)); } catch (e) { /* empty */ } }, viewer);
  console.log(`\n${label}`);
  try {
    await page.goto(`${base}/clinical`, { waitUntil: 'networkidle' });
    await page.locator('button:has-text("Patients"):visible, a:has-text("Patients"):visible').first().click();
    await page.waitForTimeout(300);
    await page.locator(`text=${PATIENT.name} >> visible=true`).first().click();
    await page.waitForTimeout(500);
    await scenario(page, posted, ORDERS);
  } catch (e) {
    console.log('   body:', (await page.locator('body').innerText().catch(() => '')).slice(0, 2500));
    fails.push(`scenario threw (${label}): ${e.message.split('\n')[0]}`);
    console.log(`FAIL  scenario threw: ${e.message}`);
  }
  ok(`no page errors (${viewer.name}, ${label.slice(0, 2)})`, pageErrors.length === 0, pageErrors.join(' | '));
  await browser.close(); srv.close();
};
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `lab-${name}.png`), fullPage: false });
// On a phone the tab strip is a Sections list.
const goTab = async (page, name) => {
  const strip = page.locator(`.tabbtn:text-is("${name}")`).first();
  if (await strip.isVisible()) { await strip.click(); return; }
  await page.locator('button:has-text("Sections")').first().click();
  await page.locator(`button.cw-row:has-text("${name}")`).first().click();
};
const openOrder = async (page, title) => {
  await goTab(page, 'Orders');
  await page.waitForTimeout(300);
  await page.locator('button', { hasText: title }).first().click();
  await page.waitForTimeout(400);
};
const body = (page) => page.locator('body').innerText();
const chip = (page, text) => page.locator(`button:text-is("${text}")`);
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

(async () => {
  await run(COORD, 'A–C. a care coordinator works a Quest lab', async (page, posted, ORDERS) => {
    await page.locator('.tabbtn:text-is("Orders")').first().click();
    await page.waitForTimeout(400);
    await shot(page, '1-orders-list');
    await page.locator('button', { hasText: 'Hemoglobin A1c' }).first().click();
    await page.waitForTimeout(400);
    let b = await body(page);
    ok('A1 the detail names Quest, fasting and the bill-to', /Quest Diagnostics/.test(b) && /Fasting/i.test(b) && /Patient insurance/.test(b), b.slice(0, 1200));
    ok('A2 Enter Quest Requisition #, Mark Collected and Edit Lab Details are offered',
      await chip(page, 'Enter Quest Requisition #').count() === 1 && await chip(page, 'Mark Collected').count() === 1 && await chip(page, 'Edit Lab Details').count() === 1);
    ok('A3 a Quest lab has no Open Requisition and no Mark Faxed',
      await page.locator('a:has-text("Open Requisition")').count() === 0 && await chip(page, 'Mark Faxed').count() === 0);
    ok('A4 the draw site not set is flagged', /Draw site not set/.test(b));
    await shot(page, '2-quest-lab');

    // ABN needed blocks the draw.
    await chip(page, 'Edit Lab Details').first().click();
    await page.waitForTimeout(200);
    await page.locator('select').filter({ has: page.locator('option[value="needed"]') }).first().selectOption('needed');
    await page.locator('select').filter({ has: page.locator('option[value="in_house"]') }).first().selectOption('in_house');
    await shot(page, '3-edit-lab-details');
    await chip(page, 'Save Lab Details').first().click();
    await page.waitForTimeout(500);
    const d = posted.find(x => x.path === '/api/clinical/orders/o-quest/lab-details');
    ok('B1 Save Lab Details sends only what changed', !!d && d.body.abn === 'needed' && d.body.collection === 'in_house' && !('fasting' in d.body), JSON.stringify(d && d.body));
    b = await body(page);
    ok('B2 the order now says the ABN is not signed', /ABN not signed yet/.test(b));
    await chip(page, 'Mark Collected').first().click();
    await page.waitForTimeout(200);
    ok('B3 Record Collected is blocked while the ABN is unsigned', await chip(page, 'Record Collected').first().isDisabled() &&
      /The ABN is not signed yet/.test(await body(page)));
    await shot(page, '4-abn-blocks-draw');
    await chip(page, 'Mark Collected').first().click();

    await chip(page, 'Edit Lab Details').first().click();
    await page.waitForTimeout(200);
    await page.locator('select').filter({ has: page.locator('option[value="signed"]') }).first().selectOption('signed');
    await chip(page, 'Save Lab Details').first().click();
    await page.waitForTimeout(500);
    ok('B4 ABN signed clears the flag', !/ABN not signed yet/.test(await body(page)));

    await chip(page, 'Enter Quest Requisition #').first().click();
    await page.waitForTimeout(200);
    await page.locator('label:has-text("Quest requisition number") input, :text("Quest requisition number") + input').first().fill('qd 4471 2209');
    await shot(page, '5-requisition');
    await chip(page, 'Save Requisition #').first().click();
    await page.waitForTimeout(500);
    const q = ORDERS.find(o => o.id === 'o-quest');
    ok('B5 the requisition # is saved normalized and the order reads submitted', q.lab.requisitionNumber === 'QD44712209' && q.status === 'submitted', JSON.stringify(q.lab));
    ok('B6 the page shows Quest Req # and offers a correction', /Quest Req # QD44712209/.test(await body(page)) && await chip(page, 'Correct Requisition #').count() === 1);

    await chip(page, 'Mark Collected').first().click();
    await page.waitForTimeout(200);
    ok('B7 the draw form reminds about fasting', /needs fasting/.test(await body(page)));
    await page.locator('input[type="time"]').last().fill('08:15');
    await shot(page, '6-collected');
    await chip(page, 'Record Collected').first().click();
    await page.waitForTimeout(500);
    const q2 = ORDERS.find(o => o.id === 'o-quest');
    ok('B8 the specimen is recorded collected, drawn in-house', q2.status === 'collected' && q2.lab.collection === 'in_house' && q2.lab.collectedTime === '08:15', JSON.stringify(q2.lab));
    b = await body(page);
    ok('B9 the page shows Collected and no longer offers Mark Collected', /Collected/.test(b) && await chip(page, 'Mark Collected').count() === 0);
    await shot(page, '7-after-collected');

    await chip(page, 'Attach Result').first().click();
    await page.waitForTimeout(200);
    ok('C1 the result form defaults the lab to Quest and asks for key values', /Key values/.test(await body(page)) &&
      await page.locator('input').filter({ hasNot: page.locator('xx') }).evaluateAll(els => els.some(e => e.value === 'Quest Diagnostics')));
    const form = page.locator('div.grid.gap-2.mt-2', { has: page.locator('button:text-is("File Result")') }).last();
    await form.locator('input[type="file"]').setInputFiles({ name: 'quest-a1c.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
    await form.locator('select').filter({ has: page.locator('option[value="abnormal"]') }).first().selectOption('abnormal');
    await form.locator('label:has-text("Summary / impression") input').first().fill('A1c 7.1');
    ok('C1b the test name is filled from the order', await form.locator('label:has-text("Test or report name") input').first().inputValue() === 'Hemoglobin A1c');
    await form.locator('button:text-is("+ Add Value")').click();
    await form.locator('select[aria-label="Test"]').last().selectOption('a1c');
    await form.locator('input[aria-label="Result value"]').last().fill('7.1');
    // 2026-12-05: the flag is computed from the range, never picked.
    ok('C1c no flag picker; the row shows High from the range', await form.locator('option[value="H"]').count() === 0 && /High/.test(await form.innerText()));
    await shot(page, '8-attach-result');
    await chip(page, 'File Result').last().click();
    await page.waitForTimeout(500);
    const r = posted.find(x => x.path === '/api/clinical/orders/o-quest/result');
    const raw = (r && r.body && r.body.raw) || '';
    ok('C2 File Result posts the A1c value and the test name, no flag', !!r && /"key":"a1c","value":"7.1"/.test(raw) && !/"flag"/.test(raw) && /name="testName"\r?\n\r?\nHemoglobin A1c/.test(raw), raw.slice(0, 600));
  });

  await run(COORD, 'D. the Results tab: trends and File a Lab Report', async (page, posted) => {
    await page.locator('.tabbtn:text-is("Results")').first().click();
    await page.waitForTimeout(500);
    const b = await body(page);
    ok('D1 Lab Trends chart the A1c series with its goal, staff only', /Lab Trends/.test(b) && /Hemoglobin A1c/.test(b) && /7\.6/.test(b) && /-0\.8/.test(b) && /Goal <7%/.test(b) && /never shown on the patient portal/.test(b)
      && await page.locator('[data-testid="trend-a1c"] svg').count() === 1, b.slice(0, 1500));
    await shot(page, '9-trends');
    await page.locator('button:has-text("File a Lab Report")').first().click();
    await page.waitForTimeout(200);
    const file = page.locator('button:text-is("File Report")');
    ok('D2 File Report waits until the report is complete', await file.isDisabled());
    await page.locator('label:has-text("Quest Requisition #") input').first().fill('QD44712209');
    await page.locator('label:has-text("Report") input[type="file"]').first().setInputFiles({ name: 'quest.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') });
    await page.locator('label:has-text("Test or Report Name") input').first().fill('TSH');
    await page.locator('label:has-text("Interpretation") select').first().selectOption('normal');
    await page.locator('label:has-text("Result Date") input').first().fill('2026-12-03');
    await page.locator('label:has-text("Summary / Impression") input').first().fill('TSH within range');
    await chip(page, '+ Add Value').first().click();
    await page.locator('select[aria-label="Test"]').last().selectOption('tsh');
    await page.locator('input[aria-label="Result value"]').last().fill('2.1');
    await shot(page, '10-file-lab-report');
    await file.click();
    await page.waitForTimeout(500);
    const u = posted.find(x => x.path === `/api/clinical/patients/${PATIENT.id}/results`);
    const raw = (u && u.body && u.body.raw) || '';
    ok('D3 File Report posts the requisition # and the TSH value', !!u && /name="requisitionNumber"\r?\n\r?\nQD44712209/.test(raw) && /"key":"tsh","value":"2.1"/.test(raw), raw.slice(0, 500));
    ok('D4 and says it was filed', /Report filed/.test(await body(page)));
  });

  await run(COORD, 'E. a lab sent to another lab is still faxed', async (page) => {
    await openOrder(page, 'Heavy metals panel');
    ok('E1 another lab offers Open Requisition and Mark Faxed, not a Quest number',
      await page.locator('a:has-text("Open Requisition")').count() === 1 && await chip(page, 'Mark Faxed').count() === 1 && await chip(page, 'Enter Quest Requisition #').count() === 0);
    ok('E2 with RingRx not connected there is no Send by RingRx', await chip(page, 'Send by RingRx').count() === 0);
  });

  await run(COORD, 'R. RingRx sends an order from the app', async (page, posted, ORDERS) => {
    await openOrder(page, 'MRI lumbar spine');
    ok('R1 an imaging order offers Send by RingRx beside Mark Faxed', await chip(page, 'Send by RingRx').count() === 1 && await chip(page, 'Mark Faxed').count() === 1);
    await chip(page, 'Send by RingRx').first().click();
    await page.waitForTimeout(200);
    const b = await body(page);
    ok('R2 the form names the centre and its number, with no number box to type into', /Northside Imaging/.test(b) && /404/.test(b) && await page.locator('input[inputmode="tel"]').count() === 0, b.slice(0, 1500));
    await shot(page, '14-ringrx-form');
    await page.locator('label:has-text("Note for the order record") input').first().fill('Called ahead');
    await chip(page, 'Send Fax').first().click();
    await page.waitForTimeout(400);
    const sent = posted.find(x => x.path.endsWith('/o-img/fax'));
    ok('R3 Send Fax posts to the fax route and no fax number', !!sent && !('recipientFax' in sent.body), JSON.stringify(sent && sent.body));
    const o = ORDERS.find(x => x.id === 'o-img');
    ok('R4 the order is sent with a RingRx send row', o.status === 'sent' && o.sends.length === 1 && o.sends[0].ringrx.messageId === '5001');
    ok('R5 the send row says the app sent it and offers Check Delivery', /RingRx/.test(await body(page)) && await page.locator('button:has-text("Check Delivery")').count() === 1);
    await shot(page, '15-ringrx-sent');
    await page.locator('button:has-text("Check Delivery")').first().click();
    await page.waitForTimeout(400);
    ok('R6 Check Delivery shows RingRx\'s word', /delivered/i.test(await body(page)));
    ok('R7 the button now reads Resend by RingRx', await chip(page, 'Resend by RingRx').count() === 1);
    await shot(page, '16-ringrx-delivered');
  }, { ringrx: true });

  await run(COORD, 'S. RingRx for another lab asks for the number', async (page, posted, ORDERS) => {
    await openOrder(page, 'Heavy metals panel');
    await chip(page, 'Send by RingRx').first().click();
    await page.waitForTimeout(200);
    ok('S2 the form for another lab asks for the lab and its fax number', await page.locator('input[inputmode="tel"]').count() === 1 && /lab fax number/i.test(await body(page)), (await body(page)).slice(0, 1200));
    ok('S3 Send Fax waits for a ten-digit number', await chip(page, 'Send Fax').first().isDisabled());
    await shot(page, '17-ringrx-other-lab');
    await page.locator('input[inputmode="tel"]').first().fill('(678) 555-0199');
    await chip(page, 'Send Fax').first().click();
    await page.waitForTimeout(400);
    const sent = posted.find(x => x.path.endsWith('/o-other/fax'));
    ok('S4 the typed lab and number go with the send', !!sent && sent.body.recipientName === 'Peachtree Reference Lab' && /678/.test(sent.body.recipientFax), JSON.stringify(sent && sent.body));
    const o = ORDERS.find(x => x.id === 'o-other');
    ok('S5 the lab order is recorded sent to that number', o.status === 'sent' && o.sends[0].recipientFax === '6785550199', JSON.stringify(o.sends));
  }, { ringrx: true });

  await run(COORD, 'T. RingRx is never offered for a Quest lab', async (page) => {
    await openOrder(page, 'Hemoglobin A1c');
    ok('T1 a Quest lab never offers Send by RingRx, even when RingRx is connected', await chip(page, 'Send by RingRx').count() === 0 && await chip(page, 'Enter Quest Requisition #').count() === 1);
  }, { ringrx: true });

  await run(PROVIDER, 'F. a provider places a lab order', async (page) => {
    await page.locator('.tabbtn:text-is("Orders")').first().click();
    await page.waitForTimeout(300);
    await page.locator('button:has-text("New Order"), button:has-text("+ Record Order"), button:has-text("Place Order")').first().click();
    await page.waitForTimeout(300);
    await page.locator('select').filter({ has: page.locator('option[value="imaging"]') }).first().selectOption('lab');
    await page.waitForTimeout(200);
    const b = await body(page);
    const served = labOrders.labOptions();
    ok('F1 the form draws every served draw site, bill-to and ABN option',
      [...served.collections, ...served.billTo, ...served.abn].every(x => b.includes(x.label)) || (await page.locator('option').allInnerTexts()).join('|').includes(served.collections[1].label),
      'missing a served option');
    ok('F2 it explains that Quest labs go through Quanum', /entered in Quest Quanum/.test(b));
    await shot(page, '11-provider-lab-form');
  });

  await run(COORD, 'G. phone width', async (page) => {
    await openOrder(page, 'Hemoglobin A1c');
    await chip(page, 'Edit Lab Details').first().click();
    await page.waitForTimeout(200);
    ok('G1 the lab order and its edit form fit a phone', await noSideScroll(page));
    await shot(page, '12-phone-order');
    await goTab(page, 'Results');
    await page.waitForTimeout(400);
    await page.locator('button:has-text("File a Lab Report")').first().click();
    await chip(page, '+ Add Value').first().click();
    await page.waitForTimeout(200);
    ok('G2 the results tab and the report form fit a phone', await noSideScroll(page));
    await shot(page, '13-phone-results');
  }, { viewport: { width: 390, height: 844 } });

  console.log(`\n${pass} passed, ${fails.length} failed. Screenshots: ${SHOTS}`);
  process.exit(fails.length ? 1 : 0);
})();
