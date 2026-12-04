#!/usr/bin/env node
// ============================================================================
// scripts/verify_coordinator_orders_render.js — render the REAL
// public/clinical.html in a real browser as a care coordinator, an RN and a
// provider, and work an imaging order and a lab through (owner, 2026-12-03:
// "our prescription, orders and imaging workflow needs to be bullet proof so
// he can work autonomously, and so our coordinators can use the clinical
// workspace without issue").
//
//   A. Coordinator, chart Orders: a pending imaging order says it needs an
//      imaging centre, offers Add Imaging Centre, no requisition, no Cancel.
//   B. Coordinator adds the centre; Mark as Faxed defaults to RingRx and posts
//      to that fax; Mark Scheduled posts a date AND a time.
//   C. Coordinator files a result: File Result waits for an interpretation.
//   D. Coordinator, Medications: no Rx form; Ask Prescriber posts an rx_request
//      to-do to the licence holder.
//   E. RN: sees Cancel Order on the same order.
//   F. Provider: the order form draws the imaging centre fields for imaging.
// API stubbed; orders built by the REAL modules; permissions from the REAL
// clinicalRoles, as the server's orderForViewer answers them.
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
const orderReq = require(path.join(root, 'orderRequisitions.js'));
const clinicalRepo = require(path.join(root, 'clinicalRepository.js'));
const labOrders = require(path.join(root, 'labOrders.js'));
const clinicalResults = require(path.join(root, 'clinicalResults.js'));

let pass = 0; const fails = [];
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fails.push(name); console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};

const PROVIDER = { id: 'u-fnp', name: 'Bethel Godwins', role: 'user', clinicalRole: 'provider', hasClinicalAccess: true, licenseLevel: 'FNP', npi: '1902310568' };
const RN = { id: 'u-rn', name: 'Rita Nurse', role: 'user', clinicalRole: 'rn', hasClinicalAccess: true };
const COORD = { id: 'u-cc', name: 'Test Coordinator', role: 'user', clinicalRole: 'coordinator', hasClinicalAccess: true };
const PATIENT = { id: 'c-1', name: 'Test PatientOne', serviceLine: 'ihpc', openEmrPatientId: 'p-1', initialVisitAt: '2026-09-01' };
const DX = [{ code: 'M54.5', description: 'Low back pain' }];
const AT = '2026-12-03T14:00:00.000Z';

const build = (id, input) => clinicalRepo.buildOrder({ id, clientId: PATIENT.id, puuid: 'p-1', encounterUuid: 'e-1', actor: PROVIDER, encounterDiagnoses: DX, at: AT,
  input: { diagnosisCodes: ['M54.5'], priority: 'routine', ...input } }).order;
const imgPending = build('o-img', { orderType: 'imaging', tests: ['X-ray lumbar spine 2 views'] });
const imgSent = orderReq.applySend({ order: build('o-img2', { orderType: 'imaging', tests: ['MRI lumbar spine w/o contrast'], facilityName: 'Northside Imaging', facilityFax: '4045550100' }), actor: COORD, at: AT, input: {} }).order;
// A lab sent to ANOTHER lab is faxed; a Quest lab is entered in Quanum instead
// (scripts/verify_lab_orders_render.js covers that one).
const lab = build('o-lab', { orderType: 'lab', tests: ['CBC with differential'], lab: { performingLab: 'other', labName: 'Peachtree Reference Lab' } });
const ORDERS = [imgPending, imgSent, lab];

const forViewer = (o, viewer) => ({
  ...o,
  ...(labOrders.isLab(o) ? { labSummary: labOrders.labSummary(o) } : {}),
  can: {
    coordinate: roles.canCoordinateOrder(viewer, o),
    cancel: roles.canCancelOrder(viewer, o) && (clinicalRepo.transitionsFor(o)[o.status] || []).includes('cancelled'),
    acceptOrComplete: false
  }
});

const run = async (viewer, label, scenario, opts = {}) => {
  const posted = [];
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: Number(process.env.GFC_SHOT_SCALE) || 1 });
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e) + (process.env.GFC_PROBE_DEBUG ? e.stack : '')));
  const apis = []; page.on('request', r => { if (r.url().includes('/api/')) apis.push(r.url()); });
  // Tabler icons, when a local copy of the npm package is given (GFC_TABLER_DIR
  // = its dist folder); without one the icons are simply blank.
  if (process.env.GFC_TABLER_DIR) await page.route('**/@tabler/icons-webfont@*/dist/**', (route) => {
    const rel = new URL(route.request().url()).pathname.split('/dist/')[1];
    const f = path.join(process.env.GFC_TABLER_DIR, rel);
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: rel.endsWith('.css') ? 'text/css' : 'font/woff2', body: fs.readFileSync(f) });
  });
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() !== 'GET') {
      try { posted.push({ path: p, method: req.method(), body: JSON.parse(req.postData() || '{}') }); } catch (e) { posted.push({ path: p, method: req.method() }); }
      return json({ message: 'Saved', warnings: [], task: { id: 't1' } });
    }
    if (p === '/api/clinical/status') return json({ configured: true, connected: true, emr: { connected: true },
      labMeta: { options: labOrders.labOptions(), valueCatalog: clinicalResults.LAB_VALUE_CATALOG, valueFlags: clinicalResults.LAB_VALUE_FLAGS },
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
      faxSendChannels: orderReq.FAX_SEND_CHANNELS, resultInterpretations: ['normal', 'abnormal', 'critical'],
      placement: {
        canPlace: roles.canClinicalWrite(viewer) && roles.can(viewer, roles.CAPABILITIES.ORDER_DIRECT), canOrderDirect: roles.can(viewer, roles.CAPABILITIES.ORDER_DIRECT),
        canRefer: false, requireStandingOrder: !roles.can(viewer, roles.CAPABILITIES.ORDER_DIRECT), linked: true,
        canCreateOrdersOnly: roles.canClinicalWrite(viewer), canAddDiagnoses: roles.canClinicalWrite(viewer), todaysOrdersOnly: null,
        targets: [{ encounterUuid: 'e-1', date: '2026-12-03', visitLabel: 'Follow-up', reason: 'Back pain', signed: false, afterSigning: false, diagnoses: DX }],
        defaultEncounterUuid: 'e-1', emptyReason: null,
        orderTypes: clinicalRepo.ORDER_TYPES, orderPriorities: clinicalRepo.ORDER_PRIORITIES, documentOrderTypes: orderReq.DOCUMENT_ORDER_TYPES
      }
    });
    if (p.endsWith('/results')) return json({ results: [] });
    if (p.endsWith('/prescriptions')) return json({ prescriptions: [], transmissionLabels: {}, rxRoutes: [], rxKinds: [], rxKindLabels: {}, rxSchedules: [], rxScheduleLabels: {},
      prescriber: { id: PROVIDER.id, name: PROVIDER.name, isMe: viewer.id === PROVIDER.id, viaLicenseHolder: true } });
    if (p.endsWith('/my-day')) return json({ date: '2026-12-03', visits: [], totals: { visits: 0, miles: null }, calendar: { ok: true }, unsignedEarlier: [], openTasks: [] });
    if (p === '/api/clinical/orders/overdue') return json({
      orders: [{ id: 'o-lab9', clientId: PATIENT.id, clientName: PATIENT.name, orderType: 'lab', orderReference: 'GFC-ORD-K7MWQX', tests: ['CBC', 'CMP'],
        sentAt: '2026-11-20T15:00:00.000Z', recipientName: 'Quest Diagnostics', recipientFax: '4045550177', ageDays: 13, thresholdDays: 7,
        orderingClinician: { name: PROVIDER.name } }],
      agencyPending: [{ id: 'o-img', clientId: PATIENT.id, clientName: PATIENT.name, orderReference: 'GFC-ORD-H4TNRP', orderType: 'imaging',
        specialty: 'Imaging: X-ray lumbar spine 2 views', createdAt: '2026-12-02T14:00:00.000Z', orderingClinician: { name: PROVIDER.name } }],
      thresholds: orderReq.OVERDUE_DAYS });
    if (p === '/api/clinical/inbox') return json({ items: [], counts: { total: 0, actionable: 0, overdue: 0 } });
    if (p === '/api/clinical/digest') return json({ pending: [], upcoming: [], upcomingDays: 7, calendar: { ok: true }, counts: { pending: 0, upcoming: 0, overdue: 0 } });
    return json({});
  });
  await page.addInitScript((u) => { try { localStorage.setItem('admin_token', 'probe'); localStorage.setItem('admin_user', JSON.stringify(u)); } catch (e) { /* empty */ } }, viewer);
  console.log(`\n${label}`);
  try {
    await page.goto(`${base}/clinical${opts.hash || ''}`, { waitUntil: 'networkidle' });
    if (opts.noChart) { await scenario(page, posted); } else {
    await page.locator('button:has-text("Patients"), a:has-text("Patients")').first().click();
    await page.waitForTimeout(300);
    await page.locator(`text=${PATIENT.name}`).first().click();
    await page.waitForTimeout(500);
    await scenario(page, posted);
    }
  } catch (e) {
    console.log('   body:', (await page.locator('body').innerText().catch(() => '')).slice(0, 2500));
    fails.push(`scenario threw (${label}): ${e.message.split('\n')[0]}`);
    console.log(`FAIL  scenario threw: ${e.message}`);
  }
  if (process.env.GFC_PROBE_DEBUG) console.log(apis.join('\n'));
  ok(`no page errors (${viewer.name})`, pageErrors.length === 0, pageErrors.join(' | '));
  await browser.close(); srv.close();
};
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `coord-${name}.png`), fullPage: false });
const openOrder = async (page, title) => {
  await page.locator('.tabbtn:text-is("Orders")').first().click();
  await page.waitForTimeout(300);
  await page.locator('button', { hasText: title }).first().click();
  await page.waitForTimeout(400);
};

(async () => {
  await run(COORD, 'A–C. a care coordinator works the imaging orders', async (page, posted) => {
    await page.locator('.tabbtn:text-is("Orders")').first().click();
    await page.waitForTimeout(400);
    let body = await page.locator('body').innerText();
    ok('A1 the list flags the pending imaging order', /NEEDS IMAGING CENTRE/.test(body));
    await shot(page, '1-orders-list');
    await page.locator('button', { hasText: 'X-ray lumbar spine' }).first().click();
    await page.waitForTimeout(400);
    body = await page.locator('body').innerText();
    ok('A2 it says it needs an imaging centre and offers Add Imaging Centre', /Needs imaging centre/.test(body) && /Add Imaging Centre/.test(body), body.slice(0, 1500));
    ok('A3 no Cancel Order for a coordinator', await page.locator('button:has-text("Cancel Order")').count() === 0);
    ok('A4 no Mark as Faxed until the centre is added', await page.locator('button:has-text("Mark as Faxed")').count() === 0);
    await shot(page, '2-pending-imaging');
    await page.locator('button:has-text("Add Imaging Centre")').first().click();
    await page.waitForTimeout(200);
    const inputs = page.locator('input');
    const labels = await page.locator('label').allInnerTexts();
    const centre = page.locator('label:has-text("Imaging centre") input, :text("Imaging centre") + input').first();
    await centre.fill('Northside Imaging').catch(() => {});
    const fax = page.locator('label:has-text("fax") input, :text-matches("fax", "i") + input').first();
    await fax.fill('404-555-0100').catch(() => {});
    await shot(page, '3-add-centre');
    const save = page.locator('button:has-text("Save")').first();
    await save.click().catch(() => {});
    await page.waitForTimeout(300);
    const d = posted.find(x => x.path === '/api/clinical/orders/o-img/destination');
    ok('B1 adding the centre posts the imaging destination', !!d && /Northside/.test(JSON.stringify(d.body)) && /4045550100|404-555-0100/.test(JSON.stringify(d.body)), JSON.stringify(d || labels.slice(0, 20)));

    // The sent MRI: Mark Scheduled with a time, re-fax defaults to RingRx.
    await page.locator('button:has-text("All Orders")').first().click().catch(() => {});
    await page.waitForTimeout(300);
    await page.locator('button', { hasText: 'MRI lumbar spine' }).first().click();
    await page.waitForTimeout(400);
    body = await page.locator('body').innerText();
    ok('B2 the sent record reads RingRx fax', /RingRx fax/.test(body), (body.match(/Sent[\s\S]{0,160}/) || [''])[0]);
    ok('B3 still no Cancel Order', await page.locator('button:has-text("Cancel Order")').count() === 0);
    await page.locator('button:has-text("Mark Scheduled")').first().click();
    await page.waitForTimeout(200);
    await page.locator('input[type="date"]').last().fill('2026-12-10');
    await page.locator('input[type="time"]').last().fill('09:30');
    await shot(page, '4-schedule');
    await page.locator('button:has-text("Save Appointment")').last().click();
    await page.waitForTimeout(300);
    const s = posted.find(x => x.path === '/api/clinical/orders/o-img2/scheduled');
    ok('B4 scheduling posts a date and a time', !!s && s.body.appointmentDate === '2026-12-10' && s.body.appointmentTime === '09:30', JSON.stringify(s));

    await page.locator('button:has-text("Attach Result")').first().click();
    await page.waitForTimeout(300);
    const file = page.locator('button:has-text("File Result")').first();
    ok('C1 File Result waits for an interpretation', await file.count() === 1 && await file.isDisabled());
    await shot(page, '5-file-result');
  });

  await run(COORD, 'D. a care coordinator asks the prescriber', async (page, posted) => {
    await page.locator('.tabbtn:text-is("Medications")').first().click();
    await page.waitForSelector('text=Prescriptions', { timeout: 15000 });
    // 2026-12-03: he enters a prescription only as a REQUEST the prescriber
    // sends in iPrescribe, and keeps Ask Prescriber for anything else.
    ok('D1 a coordinator enters a refill only as a request', await page.locator('button:has-text("Refill Request")').count() >= 1 &&
      await page.locator('button:has-text("Refill or Change")').count() === 0);
    await page.locator('button:text-is("Ask Prescriber")').first().click();
    const send = page.locator('button:text-is("Send to Prescriber")').first();
    ok('D2 Send waits for a medication and details', await send.isDisabled());
    await page.locator('input[placeholder="e.g. Lisinopril 10 mg"]').fill('Lisinopril 10 mg');
    await page.locator('textarea').last().fill('Daughter called: 3 pills left. CVS on Main St.');
    await shot(page, '6-ask-prescriber');
    await send.click();
    await page.waitForTimeout(300);
    const t = posted.find(x => x.path === '/api/clinical/tasks');
    ok('D3 it posts an rx_request to-do to the licence holder', !!t && t.body.category === 'rx_request' && t.body.assigneeId === PROVIDER.id && /Refill: Lisinopril/.test(t.body.title), JSON.stringify(t));
    ok('D4 and says who it went to', /Sent to Bethel Godwins as a to-do/.test(await page.locator('body').innerText()));
  });

  await run(COORD, 'G. a care coordinator works the overdue list', async (page) => {
    await page.waitForSelector('text=Sent, Never Answered', { timeout: 15000 });
    const body = await page.locator('body').innerText();
    ok('G1 the imaging order waits on a centre, named by its study', /Waiting on an Agency or Imaging Centre \(1\)/.test(body) && /X-ray lumbar spine/.test(body) && /Add Imaging Centre/.test(body));
    ok('G2 the overdue lab names who it went to and the number', /Quest Diagnostics/.test(body) && /\(404\) 555-0177/.test(body));
    await shot(page, '8-overdue');
  }, { hash: '#overdue', noChart: true });

  await run(COORD, 'H. a care coordinator records a fax', async (page, posted) => {
    await openOrder(page, 'CBC with differential');
    await page.locator('button:text-is("Mark Faxed")').first().click();
    await page.waitForTimeout(200);
    const body = await page.locator('body').innerText();
    ok('H1 the form says it records, not sends, and names RingRx', /fax it from RingRx, then record it here/.test(body) && /does not send anything/.test(body));
    await page.locator('label:has-text("Sent to") input, :text("Sent to") + input').first().fill('Peachtree Reference Lab').catch(() => {});
    await page.locator('label:has-text("Fax number it went to") input, :text("Fax number it went to") + input').first().fill('404-555-0177').catch(() => {});
    await shot(page, '9-mark-faxed');
    await page.locator('button:text-is("Record Send")').first().click();
    await page.waitForTimeout(300);
    const r = posted.find(x => x.path === '/api/clinical/orders/o-lab/sent');
    ok('H2 Record Send posts RingRx, the recipient and the fax', !!r && r.body.channel === 'ringrx' && /Peachtree/.test(r.body.recipientName) && /4045550177|404-555-0177/.test(r.body.recipientFax), JSON.stringify(r));
  });

  await run(RN, 'E. an RN on the same order', async (page) => {
    await openOrder(page, 'X-ray lumbar spine');
    ok('E1 an RN may cancel it', await page.locator('button:has-text("Cancel Order")').count() >= 1);
  });

  await run(PROVIDER, 'F. a provider places an imaging order', async (page) => {
    await page.locator('.tabbtn:text-is("Orders")').first().click();
    await page.waitForTimeout(300);
    await page.locator('button:has-text("New Order"), button:has-text("+ Record Order"), button:has-text("Place Order")').first().click();
    await page.waitForTimeout(300);
    await page.locator('select').filter({ has: page.locator('option[value="imaging"]') }).first().selectOption('imaging');
    await page.waitForTimeout(200);
    const body = await page.locator('body').innerText();
    ok('F1 the form asks for the imaging centre, fax optional', /Imaging centre/.test(body) && /Leave the fax blank/.test(body));
    await shot(page, '7-provider-imaging-form');
  });

  console.log(`\n${pass} passed, ${fails.length} failed. Screenshots: ${SHOTS}`);
  process.exit(fails.length ? 1 : 0);
})();
