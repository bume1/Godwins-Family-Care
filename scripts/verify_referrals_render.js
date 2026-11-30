#!/usr/bin/env node
// ============================================================================
// scripts/verify_referrals_render.js — render the REAL public/clinical.html in
// a real browser and use the referral screens (owner, 2026-10-12: "a dropdown
// for providers ... a running list of providers we have referred externally
// AND other clinical care team members ... an option for 'new' ... a social
// worker would get a notification in their clinical view of a new order").
//
// What it checks:
//   A. /clinical#inbox opens on the inbox; a referral from the team shows with
//      Accept and Mark Complete for the colleague it went to, and completing
//      waits for a note.
//   B. The chart's Referrals tab lists an internal referral by who it went to,
//      an outside referral opens to its consult note and its send record, and
//      Cancel Order waits for a reason and sends it.
//   C. In an encounter, a provider's "Refer to" list groups the care team, the
//      providers referred before, and + New Provider; each choice draws its own
//      fields, and Send Referral posts an internal referral.
//   D. An LMSW sees "+ Record Order" for a referral only, with no outside
//      providers and no New Provider.
//   E. The chart's Orders tab places an order without opening a visit: Add To
//      Visit defaults to the draft, a signed visit offers only its signed
//      diagnoses and asks for after-signing, every form carries one submit
//      key, Referrals opens on a referral, and a view-only viewer gets no
//      button.
//   G. An unsigned orders-only visit shows Sign Orders; the button posts the
//      signature only once ticked; a viewer who may not sign is told who does.
//   F. New Orders-Only Visit is offered and posts; a diagnosis picked in the
//      order form is sent as addDiagnoses; a signed visit offers no picker.
//
// The API is stubbed; orders are built by the REAL orderRequisitions module and
// what each viewer may do comes from the REAL clinicalRoles module, the way the
// server's orderForViewer answers it.
//   node scripts/verify_referrals_render.js
// Exit code 0 = every assertion held.
// ============================================================================
const http = require('http'); const fs = require('fs'); const path = require('path');
const os = require('os'); const { execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')); } catch (e) {
  try { ({ chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'))); }
  catch (e2) { console.log('SKIP: Playwright is not installed (npm i -g playwright).'); process.exit(0); }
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

const roles = require(path.join(root, 'clinicalRoles.js'));
const orderReq = require(path.join(root, 'orderRequisitions.js'));
const clinicalRepo = require(path.join(root, 'clinicalRepository.js'));

let pass = 0; const fails = [];
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fails.push(name); console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};

const PROVIDER = { id: 'u-fnp', name: 'Bethel Godwins', role: 'user', clinicalRole: 'provider', hasClinicalAccess: true, licenseLevel: 'FNP', npi: '1902310568' };
const CASE_MANAGER = { id: 'u-cm', name: 'Courtney Hale', role: 'caseManager', clinicalRole: 'lmsw', hasClinicalAccess: true };
const PATIENT = { id: 'c-1', name: 'Juanita Guess', serviceLine: 'ihpc', openEmrPatientId: 'p-1', initialVisitAt: '2026-09-01' };
const DX = [{ code: 'F32.9', description: 'Depression, unspecified' }];
const AT = '2026-10-12T14:00:00.000Z';

const internal = orderReq.buildReferral({
  id: 'o-int', clientId: PATIENT.id, encounterUuid: 'e-1', actor: PROVIDER, encounterDiagnoses: DX, at: AT,
  assignee: { id: CASE_MANAGER.id, name: CASE_MANAGER.name, clinicalRole: 'lmsw', roleLabel: 'Case management' },
  input: { destination: 'internal', reason: 'Housing instability', clinicalSummary: 'Can you connect her with housing support?', diagnosisCodes: ['F32.9'] }
}).order;
const external = orderReq.applySend({
  order: orderReq.buildReferral({
    id: 'o-ext', clientId: PATIENT.id, encounterUuid: 'e-1', actor: PROVIDER, encounterDiagnoses: DX, at: AT,
    input: { destination: 'external', specialty: 'Psychiatry', receivingPractice: 'Midtown Psychiatry', receivingFax: '4045550123', reason: 'Medication management', clinicalSummary: 'Is an SSRI change needed?', diagnosisCodes: ['F32.9'] }
  }).order,
  actor: PROVIDER, at: AT, input: { channel: 'doximity' }
}).order;
const forViewer = (o, viewer) => {
  const isInt = orderReq.isInternalReferral(o);
  const to = isInt ? o.referral.assignedTo : null;
  return {
    ...o,
    can: {
      coordinate: !isInt && roles.canCoordinateOrder(viewer, o),
      cancel: roles.canCoordinateOrder(viewer, o) && (clinicalRepo.transitionsFor(o)[o.status] || []).includes('cancelled'),
      acceptOrComplete: !!to && String(to.id) === String(viewer.id) && ['ordered', 'accepted'].includes(o.status)
    }
  };
};
const RESULT = {
  id: 'r-1', clientId: PATIENT.id, orderId: 'o-ext', interpretation: 'normal', resultDate: '2026-10-11',
  performedBy: 'Midtown Psychiatry', summary: 'Consult: continue sertraline, follow up in 6 weeks', receivedAt: AT,
  acknowledgedAt: null, document: { fileName: 'consult.pdf', emrFiled: true }
};
const TARGETS = (viewer) => ({
  internal: [
    { userId: CASE_MANAGER.id, name: CASE_MANAGER.name, clinicalRole: 'lmsw', credential: 'LMSW', discipline: 'Case management', onCareTeam: false },
    { userId: 'u-lcsw', name: 'Lee Carter', clinicalRole: 'lcsw', credential: 'LCSW', discipline: 'Clinical social work', onCareTeam: true }
  ].filter(t => t.userId !== viewer.id),
  external: [
    { id: 'sp-1', name: null, practice: 'Midtown Psychiatry', specialty: 'Psychiatry', fax: '4045550123', faxFormatted: '(404) 555-0123', phone: null, label: 'Midtown Psychiatry', useCount: 2 }
  ],
  canReferInternal: roles.canRefer(viewer, 'internal'),
  canReferExternal: roles.canRefer(viewer, 'external'),
  canEditProviders: roles.canEditOrderDestination(viewer)
});
const ENCOUNTER = (viewer) => ({
  record: { encounterUuid: 'e-1', clientId: PATIENT.id, date: '2026-10-12', reason: 'Follow-up', diagnoses: DX.map(d => ({ ...d, primary: true, source: 'manual' })), services: [], codingStatus: 'not_coded', note: {} },
  encounter: { id: 'e-1', start: '2026-10-12T14:00:00Z' },
  state: 'open', closed: false, attestation: null, addenda: [], prescriptions: [],
  orders: [internal, external].map(o => forViewer(o, viewer)),
  narrativeNotes: [], noteSections: [], candidates: [], favorites: { icd10: [], services: [], practiceServices: [] },
  me: { name: viewer.name }, warnings: [], signReadiness: { ready: false, missing: [] }, billingReadiness: {}, addendumReadiness: {},
  billingStatus: null, billingActions: {}, noteState: { status: 'draft', note: {}, revisions: [] }, noteActions: { canEdit: true },
  orderTypes: clinicalRepo.ORDER_TYPES, orderPriorities: clinicalRepo.ORDER_PRIORITIES, orderStatuses: clinicalRepo.ORDER_STATUSES,
  orderTransitions: clinicalRepo.ORDER_TRANSITIONS, referralTransitions: orderReq.REFERRAL_TRANSITIONS,
  documentOrderTypes: orderReq.DOCUMENT_ORDER_TYPES, sendChannels: orderReq.SEND_CHANNELS, sendChannelLabels: orderReq.SEND_CHANNEL_LABELS,
  defaultSendChannel: orderReq.DEFAULT_SEND_CHANNEL, faxSendChannels: orderReq.FAX_SEND_CHANNELS,
  destinationFields: orderReq.destinationFormFields(), destinationEditableStatuses: orderReq.DESTINATION_EDITABLE_STATUSES,
  rxRoutes: [], rxKinds: [], rxKindLabels: {}, rxSchedules: [], rxScheduleLabels: {}, resultInterpretations: ['normal', 'abnormal', 'critical'],
  prescriber: null, billingNpiUsed: null, sectionsOnly: false
});

// New Order from the chart (2026-11-09): where an order can go, as the
// server's orders list answers it. Null leaves the list as it was before.
let PLACEMENT = null;
const placementFor = (viewer, targets) => ({
  canPlace: roles.canClinicalWrite(viewer) && (roles.can(viewer, roles.CAPABILITIES.ORDER_DIRECT) || roles.canRefer(viewer, 'internal')),
  canOrderDirect: roles.can(viewer, roles.CAPABILITIES.ORDER_DIRECT),
  canRefer: roles.canRefer(viewer, 'internal') || roles.canRefer(viewer, 'external'),
  requireStandingOrder: !roles.can(viewer, roles.CAPABILITIES.ORDER_DIRECT), linked: true,
  canCreateOrdersOnly: roles.canClinicalWrite(viewer), canAddDiagnoses: roles.canClinicalWrite(viewer), todaysOrdersOnly: null,
  targets, defaultEncounterUuid: targets.length ? targets[0].encounterUuid : null, emptyReason: targets.length ? null : 'NO_VISITS',
  orderTypes: clinicalRepo.ORDER_TYPES, orderPriorities: clinicalRepo.ORDER_PRIORITIES, documentOrderTypes: orderReq.DOCUMENT_ORDER_TYPES
});
const TWO_VISITS = [
  { encounterUuid: 'e-1', date: '2026-10-12', visitLabel: 'Follow-up', reason: 'Follow-up', signed: false, afterSigning: false, diagnoses: DX },
  { encounterUuid: 'e-2', date: '2026-10-01', visitLabel: 'Acute / Sick', reason: 'Cough', signed: true, afterSigning: true, signedAt: AT, diagnoses: [{ code: 'J20.9', description: 'Acute bronchitis' }] }
];

const run = async (viewer, startPath, scenario) => {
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
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(String(e)));
  page.on('console', m => { if (process.env.GFC_PROBE_DEBUG) console.log('   [console]', m.type(), m.text()); });
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() !== 'GET') {
      try { posted.push({ path: p, method: req.method(), body: JSON.parse(req.postData() || '{}') }); } catch (e) { posted.push({ path: p, method: req.method() }); }
      return json({ message: 'Saved', warnings: [] });
    }
    if (p === '/api/clinical/status') return json({ configured: true, connected: true, emr: { connected: true },
      access: { canWrite: true, clinicalRole: roles.resolveClinicalRole(viewer), capabilities: roles.capabilitiesFor(viewer),
        credentialCeiling: roles.ceilingFor(viewer), canEditOrderDestination: roles.canEditOrderDestination(viewer) } });
    if (p === '/api/clinical/patients') return json({ patients: [PATIENT] });
    if (p.endsWith('/chart')) return json({ banner: { name: PATIENT.name }, intakePrefill: {}, problems: [], medications: [], allergies: [], encounters: [], vitals: [], documents: [] });
    if (p.endsWith('/referral-targets')) return json(TARGETS(viewer));
    if (p === `/api/clinical/patients/${PATIENT.id}/orders`) return json({
      orders: [internal, external].map(o => forViewer(o, viewer)), destinationFields: orderReq.destinationFormFields(),
      destinationEditableStatuses: orderReq.DESTINATION_EDITABLE_STATUSES, noteMax: 2000,
      sendChannels: orderReq.SEND_CHANNELS, sendChannelLabels: orderReq.SEND_CHANNEL_LABELS, defaultSendChannel: orderReq.DEFAULT_SEND_CHANNEL,
      faxSendChannels: orderReq.FAX_SEND_CHANNELS, resultInterpretations: ['normal', 'abnormal', 'critical'],
      ...(PLACEMENT ? { placement: PLACEMENT(viewer) } : {})
    });
    if (p.endsWith('/results')) return json({ results: [RESULT] });
    if (p === '/api/clinical/codes/search') return json({ results: [{ code: 'R05.9', description: 'Cough, unspecified', source: 'openemr' }] });
    if (p.endsWith('/encounters/e-1')) return json(ENCOUNTER(viewer));
    if (p.endsWith('/encounters')) return json({ linked: true, encounters: [{ encounterUuid: 'e-1', date: '2026-10-12', reason: 'Follow-up', state: 'open' }] });
    if (p === '/api/clinical/inbox') return json({
      items: [
        { kind: 'internal_referral', status: 'ordered', label: 'Referral from the team', id: 'o-int', clientId: PATIENT.id, patientName: PATIENT.name,
          encounterUuid: null, at: AT, dueAt: null, overdue: false, actionable: viewer.id === CASE_MANAGER.id,
          waitingOn: viewer.id === CASE_MANAGER.id ? 'you' : CASE_MANAGER.name, detail: 'From Bethel Godwins: Housing instability' },
        { kind: 'encounter_unsigned', label: 'Encounter documented but not signed', id: 'e-1', clientId: PATIENT.id, patientName: PATIENT.name,
          encounterUuid: 'e-1', at: AT, actionable: true, waitingOn: 'you', detail: '1 diagnosis code(s), 0 service code(s) recorded.' }
      ],
      counts: { total: 2, actionable: viewer.id === CASE_MANAGER.id ? 2 : 1, overdue: 0 }
    });
    if (p.endsWith('/my-day')) return json({ date: '2026-10-12', visits: [], totals: { visits: 0, miles: null }, calendar: { ok: true }, unsignedEarlier: [], openTasks: [] });
    return json({});
  });
  await page.addInitScript((u) => {
    try { localStorage.setItem('admin_token', 'probe'); localStorage.setItem('admin_user', JSON.stringify(u)); } catch (e) { /* empty */ }
  }, viewer);
  try {
    await page.goto(`${base}${startPath}`, { waitUntil: 'networkidle' });
    await scenario(page, posted);
  } catch (e) {
    console.log('   body:', (await page.locator('body').innerText().catch(() => '')).slice(0, 2500));
    fails.push(`scenario threw: ${e.message.split('\n')[0]}`);
    console.log(`FAIL  scenario threw: ${e.message}`);
  }
  ok(`no page errors (${viewer.name})`, pageErrors.length === 0, pageErrors.join(' | '));
  await browser.close(); srv.close();
};

(async () => {
  // ── A. The colleague's inbox ─────────────────────────────────────────────
  console.log('\nA. a case manager opens the referral email link');
  await run(CASE_MANAGER, '/clinical#inbox', async (page, posted) => {
    await page.waitForSelector('text=Referral from the team', { timeout: 20000 });
    ok('A1 /clinical#inbox lands on the inbox with the referral in it', true);
    const row = page.locator('div', { has: page.locator('text=Referral from the team') }).filter({ has: page.locator('button:text-is("Accept")') }).last();
    ok('A2 it is waiting on them, with Accept and Mark Complete', await row.locator('button:text-is("Accept")').count() === 1 && await row.locator('button:text-is("Mark Complete")').count() === 1);
    await row.locator('button:text-is("Accept")').click();
    await page.waitForTimeout(300);
    ok('A3 Accept posts to the accept route', posted.some(x => x.path === '/api/clinical/orders/o-int/accept'), JSON.stringify(posted));
    await page.locator('button:text-is("Mark Complete")').first().click();
    const done = page.locator('button:text-is("Complete Referral")').first();
    ok('A4 Complete Referral waits for a note', await done.isDisabled());
    await page.locator('textarea[placeholder^="What did you do?"]').fill('Referred to the county housing program; intake booked.');
    ok('A5 …and enables once there is one', !(await done.isDisabled()));
    await done.click();
    await page.waitForTimeout(300);
    const c = posted.find(x => x.path === '/api/clinical/orders/o-int/complete');
    ok('A6 the note is what gets sent', !!c && /county housing/.test(c.body.note), JSON.stringify(c));
  });

  // ── B. The chart's Referrals tab ──────────────────────────────────────────
  console.log('\nB. a provider reads the Referrals tab');
  await run(PROVIDER, '/clinical', async (page, posted) => {
    await page.locator('button:has-text("Patients"), a:has-text("Patients")').first().click();
    await page.waitForTimeout(300);
    await page.locator(`text=${PATIENT.name}`).first().click();
    await page.waitForTimeout(500);
    // Chart tabs are .tabbtn divs, not buttons. Referrals is a filter on the
    // one Orders place since 2026-11-04.
    await page.locator('.tabbtn:text-is("Orders")').first().click();
    await page.locator('button:text-is("Referrals")').first().click();
    await page.waitForSelector('text=Referred to Courtney Hale inside the team', { timeout: 15000 });
    ok('B1 the internal referral says who it went to', true);
    await page.locator('button', { hasText: 'Psychiatry' }).first().click();
    await page.waitForSelector('text=Consult Notes', { timeout: 10000 });
    const body = await page.locator('body').innerText();
    ok('B2 the outside referral shows its consult note', /continue sertraline/.test(body));
    ok('B3 the Sent card reads the real send record (recipient and fax)', /Doximity fax · Midtown Psychiatry · \(404\) 555-0123 · Bethel Godwins/.test(body), body.match(/Sent[\s\S]{0,160}/) && body.match(/Sent[\s\S]{0,160}/)[0]);
    await page.locator('button:has-text("Cancel Order")').first().click();
    const confirm = page.locator('button:text-is("Confirm Cancel")').first();
    ok('B4 Confirm Cancel waits for a reason', await confirm.isDisabled());
    await page.locator('input[placeholder^="e.g. Done at the hospital"]').fill('Patient chose a different psychiatrist');
    await confirm.click();
    await page.waitForTimeout(300);
    const c = posted.find(x => x.path === '/api/clinical/orders/o-ext/status');
    ok('B5 the cancel sends the reason', !!c && c.body.status === 'cancelled' && c.body.note === 'Patient chose a different psychiatrist', JSON.stringify(c));
  });

  // ── C. A provider's "Refer to" list in an encounter ───────────────────────
  console.log('\nC. a provider refers from an encounter');
  await run(PROVIDER, '/clinical#inbox', async (page, posted) => {
    await page.waitForSelector('text=Encounter documented but not signed', { timeout: 20000 });
    await page.locator('button:has-text("Open Encounter")').first().click();
    // One step at a time (2026-11-04): orders are on the Orders & Rx step.
    await page.locator('button[data-step="actions"]').first().click();
    await page.waitForSelector('button:has-text("+ Record Order")', { timeout: 20000 });
    await page.locator('button:has-text("+ Record Order")').first().click();
    await page.locator('select').filter({ has: page.locator('option[value="referral"]') }).first().selectOption('referral');
    const referTo = page.locator('select').filter({ has: page.locator('option:has-text("Choose who this referral is for")') }).first();
    await page.waitForFunction(() => [...document.querySelectorAll('optgroup')].some(g => g.label === 'Our care team'), null, { timeout: 10000 });
    const groups = await referTo.locator('optgroup').evaluateAll(gs => gs.map(g => g.label));
    ok('C1 the list groups the care team and the providers referred before', JSON.stringify(groups) === JSON.stringify(['Our care team', 'Referred before']), JSON.stringify(groups));
    ok('C2 and ends with + New Provider', await referTo.locator('option[value="new"]').count() === 1);
    await referTo.selectOption(`team:${CASE_MANAGER.id}`);
    let text = await page.locator('body').innerText();
    ok('C3 a colleague: lands in their inbox, nothing faxed, and they join the care team',
      /Lands in Courtney Hale's clinical inbox\. Nothing is faxed\./.test(text) && /They will be added to this patient.s care team/.test(text));
    const send = page.locator('button:text-is("Send Referral")').first();
    ok('C4 Send Referral waits for a reason and a question', await send.isDisabled());
    await page.locator('label:has-text("Reason for referral") input, :text("Reason for referral") + input').first().fill('Housing instability');
    await page.locator('label:has-text("What do you need from them?") textarea, :text("What do you need from them?") + textarea').first().fill('Can you connect her with housing support?');
    ok('C5 …then enables', !(await send.isDisabled()));
    await send.click();
    await page.waitForTimeout(300);
    const placed = posted.find(x => /\/encounters\/e-1\/orders$/.test(x.path));
    ok('C6 it posts an internal referral to that colleague', !!placed && placed.body.destination === 'internal' && placed.body.assigneeId === CASE_MANAGER.id && placed.body.orderType === 'referral', JSON.stringify(placed && placed.body));
    // A saved outside provider fills in its details.
    await page.locator('button:has-text("+ Record Order")').first().click().catch(() => {});
    await page.locator('select').filter({ has: page.locator('option[value="referral"]') }).first().selectOption('referral');
    const referTo2 = page.locator('select').filter({ has: page.locator('option:has-text("Choose who this referral is for")') }).first();
    await referTo2.selectOption('saved:sp-1');
    text = await page.locator('body').innerText();
    ok('C7 a saved provider: its fax is shown and Edit Saved Provider is offered', /Saved fax \(404\) 555-0123/.test(text) && /Edit Saved Provider/.test(text));
    ok('C8 the fax box is filled from it', await page.locator('label:has-text("Receiving fax") input, :text("Receiving fax") + input').first().inputValue() === '4045550123');
    await referTo2.selectOption('new');
    ok('C9 a new provider: Save to the provider list is ticked', await page.locator('text=Save to the provider list').count() === 1);
    await page.locator('label:has-text("Receiving fax") input, :text("Receiving fax") + input').first().fill('(404) 555-0123');
    await page.waitForTimeout(150);
    ok('C10 a fax already on the list offers the saved provider instead', await page.locator('button:text-is("Use Saved Provider")').count() === 1);
  });

  // ── D. An LMSW refers within the team only ───────────────────────────────
  console.log('\nD. an LMSW case manager refers from an encounter');
  await run(CASE_MANAGER, '/clinical#inbox', async (page) => {
    await page.waitForSelector('text=Encounter documented but not signed', { timeout: 20000 });
    await page.locator('button:has-text("Open Encounter")').first().click();
    // One step at a time (2026-11-04): orders are on the Orders & Rx step.
    await page.locator('button[data-step="actions"]').first().click();
    await page.waitForSelector('button:has-text("+ Record Order")', { timeout: 20000 });
    ok('D1 an LMSW is offered + Record Order', true);
    await page.locator('button:has-text("+ Record Order")').first().click();
    const typeSel = page.locator('select').filter({ has: page.locator('option[value="referral"]') }).first();
    const types = await typeSel.locator('option').evaluateAll(os => os.map(o => o.value));
    ok('D2 a referral is the only order type offered', JSON.stringify(types) === JSON.stringify(['referral']), JSON.stringify(types));
    await page.waitForFunction(() => [...document.querySelectorAll('optgroup')].some(g => g.label === 'Our care team'), null, { timeout: 10000 });
    const referTo = page.locator('select').filter({ has: page.locator('option:has-text("Choose who this referral is for")') }).first();
    const groups = await referTo.locator('optgroup').evaluateAll(gs => gs.map(g => g.label));
    ok('D3 only the care team, with no outside providers', JSON.stringify(groups) === JSON.stringify(['Our care team']), JSON.stringify(groups));
    ok('D4 and no + New Provider', await referTo.locator('option[value="new"]').count() === 0);
    ok('D5 they are told who refers out', /You refer within the team\. A provider or an LCSW refers to outside practices\./.test(await page.locator('body').innerText()));
    const vals = await referTo.locator('option').evaluateAll(os => os.map(o => o.value));
    ok('D6 they are not offered themselves', !vals.includes(`team:${CASE_MANAGER.id}`), JSON.stringify(vals));
  });

  // ── E. New Order from the chart's Orders tab (2026-11-09) ────────────────
  console.log('\nE. a provider places an order from the Orders tab');
  const openOrders = async (page) => {
    await page.locator('button:has-text("Patients"), a:has-text("Patients")').first().click();
    await page.waitForTimeout(300);
    await page.locator(`text=${PATIENT.name}`).first().click();
    await page.waitForTimeout(500);
    await page.locator('.tabbtn:text-is("Orders")').first().click();
  };
  PLACEMENT = (viewer) => placementFor(viewer, TWO_VISITS);
  await run(PROVIDER, '/clinical', async (page, posted) => {
    await openOrders(page);
    await page.waitForSelector('button:text-is("+ New Order")', { timeout: 15000 });
    ok('E1 the Orders tab offers + New Order', true);
    await page.locator('button:text-is("+ New Order")').first().click();
    const visitSel = page.locator('select').filter({ has: page.locator('option[value="e-2"]') }).first();
    ok('E2 Add To Visit defaults to the open draft', await visitSel.inputValue() === 'e-1');
    const opts = await visitSel.locator('option').evaluateAll(os => os.map(o => o.textContent));
    ok('E3 each visit is named, with Draft or Signed', /Follow-up · Draft/.test(opts[0]) && /Acute \/ Sick · Signed/.test(opts[1]), JSON.stringify(opts));
    await page.locator('label:has-text("Tests / studies") textarea, :text("Tests / studies") + textarea').first().fill('CBC');
    await page.locator('button:text-is("Record Order")').first().click();
    await page.waitForTimeout(300);
    const first = posted.find(x => /\/encounters\/e-1\/orders$/.test(x.path));
    ok('E4 it posts to the draft visit with a submit key and no after-signing flag', !!first && typeof first.body.idempotencyKey === 'string' && first.body.idempotencyKey.length > 8 && !('afterSigning' in first.body) && JSON.stringify(first.body.tests) === '["CBC"]', JSON.stringify(first && first.body));
    ok('E5 the result is shown and the form closes', /Saved/.test(await page.locator('body').innerText()) && await page.locator('button:text-is("+ New Order")').count() === 1);
    await page.locator('button:text-is("+ New Order")').first().click();
    await page.locator('select').filter({ has: page.locator('option[value="e-2"]') }).first().selectOption('e-2');
    const body = await page.locator('body').innerText();
    ok('E6 a signed visit says the order becomes an addendum', /This visit is signed\. The order is added to the note as an addendum/.test(body));
    ok('E7 only the signed visit\'s diagnoses are offered', await page.locator('button.chip:text-is("J20.9")').count() === 1 && await page.locator('button.chip:text-is("F32.9")').count() === 0);
    await page.locator('label:has-text("Tests / studies") textarea, :text("Tests / studies") + textarea').first().fill('Chest X-ray');
    await page.locator('button:text-is("Record Order")').first().click();
    await page.waitForTimeout(300);
    const second = posted.find(x => /\/encounters\/e-2\/orders$/.test(x.path));
    ok('E8 it posts to the signed visit asking for after-signing, linked to J20.9', !!second && second.body.afterSigning === true && JSON.stringify(second.body.diagnosisCodes) === '["J20.9"]', JSON.stringify(second && second.body));
    ok('E9 a new form carries a new submit key', !!second && second.body.idempotencyKey !== first.body.idempotencyKey);
    await page.locator('button:text-is("Referrals")').first().click();
    await page.waitForSelector('button:text-is("+ New Referral")', { timeout: 10000 });
    await page.locator('button:text-is("+ New Referral")').first().click();
    const typeSel = page.locator('select').filter({ has: page.locator('option[value="referral"]') }).first();
    ok('E10 the Referrals filter opens the form on a referral', await typeSel.inputValue() === 'referral');
  });
  const VIEWER = { id: 'u-view', name: 'Vera Hill', role: 'user', isManager: true, clinicalRole: 'readOnly', hasClinicalAccess: false };
  await run(VIEWER, '/clinical', async (page) => {
    await openOrders(page);
    await page.waitForSelector('text=Referred to Courtney Hale inside the team', { timeout: 15000 });
    ok('E11 a view-only viewer reads the orders and is offered no New Order', await page.locator('button:has-text("New Order")').count() === 0);
  });
  PLACEMENT = (viewer) => ({ ...placementFor(viewer, []), canCreateOrdersOnly: false });
  await run(PROVIDER, '/clinical', async (page) => {
    await openOrders(page);
    await page.locator('button:text-is("+ New Order")').first().click();
    ok('E12 with no visit and no way to open one, it says to start one', /No visit on this chart yet\. An order belongs to a visit/.test(await page.locator('body').innerText()));
  });

  // ── F. An orders-only visit, and a diagnosis picked in the form (2026-11-22)
  console.log('\nF. orders-only visits and picking a diagnosis in the order form');
  PLACEMENT = (viewer) => placementFor(viewer, []);
  await run(PROVIDER, '/clinical', async (page, posted) => {
    await openOrders(page);
    await page.locator('button:text-is("+ New Order")').first().click();
    const sel = page.locator('select').filter({ has: page.locator('option[value="__orders_only__"]') }).first();
    ok('F1 with no visit, New Orders-Only Visit is offered and chosen', await sel.count() === 1 && await sel.inputValue() === '__orders_only__');
    ok('F2 it says what an orders-only visit is', /holds orders only\. There is no note to write\. When the orders are in, sign them/.test(await page.locator('body').innerText()));
    await page.locator('button:text-is("Open Orders-Only Visit")').first().click();
    await page.waitForTimeout(300);
    ok('F3 Open Orders-Only Visit posts to the orders-only route', posted.some(x => x.path === `/api/clinical/patients/${PATIENT.id}/encounters/orders-only` && x.method === 'POST'), JSON.stringify(posted));
  });
  PLACEMENT = (viewer) => placementFor(viewer, TWO_VISITS);
  await run(PROVIDER, '/clinical', async (page, posted) => {
    await openOrders(page);
    await page.locator('button:text-is("+ New Order")').first().click();
    const sel = page.locator('select').filter({ has: page.locator('option[value="e-2"]') }).first();
    ok('F4 the new orders-only option sits beside the visits', await sel.locator('option[value="__orders_only__"]').count() === 1);
    await page.locator('button:text-is("+ Add Diagnosis")').first().click();
    await page.locator('button', { hasText: 'Cough, unspecified' }).first().click();
    ok('F5 a picked diagnosis shows as a new, selected chip', await page.locator('button.chip:text-is("R05.9 · New")').count() === 1);
    await page.locator('label:has-text("Tests / studies") textarea, :text("Tests / studies") + textarea').first().fill('Chest X-ray');
    await page.locator('button:text-is("Record Order")').first().click();
    await page.waitForTimeout(300);
    const o = posted.find(x => /\/encounters\/e-1\/orders$/.test(x.path));
    ok('F6 the order carries it as addDiagnoses and links it', !!o && JSON.stringify((o.body.addDiagnoses || []).map(d => d.code)) === '["R05.9"]' && o.body.diagnosisCodes.includes('R05.9'), JSON.stringify(o && o.body));
    await page.locator('button:text-is("+ New Order")').first().click();
    await page.locator('select').filter({ has: page.locator('option[value="e-2"]') }).first().selectOption('e-2');
    ok('F7 a signed visit offers no diagnosis picker', await page.locator('button:text-is("+ Add Diagnosis")').count() === 0);
  });

  // ── G. Signing an orders-only visit closed (2026-11-30)
  console.log('\nG. signing an orders-only visit closed');
  const OO_TARGET = [{ encounterUuid: 'e-1', date: '2026-11-30', visitLabel: 'Orders only', reason: 'Orders only', signed: false, afterSigning: false, ordersOnly: true, diagnoses: DX }];
  PLACEMENT = (viewer) => ({ ...placementFor(viewer, OO_TARGET), canSignOrdersOnly: roles.canSignOrdersOnly(viewer), ordersOnlySigned: [] });
  await run(PROVIDER, '/clinical', async (page, posted) => {
    await openOrders(page);
    const body = await page.locator('body').innerText();
    ok('G1 the Orders tab shows the orders waiting to be signed', /Orders to sign · Orders-only visit/.test(body));
    const btn = page.locator('button:text-is("Sign Orders")').first();
    ok('G2 Sign Orders waits for the statement to be ticked', await btn.isDisabled());
    await page.locator('label:has-text("I have reviewed and signed the orders") input[type=checkbox]').first().check();
    await btn.click();
    await page.waitForTimeout(300);
    const sg = posted.find(x => x.path === `/api/clinical/patients/${PATIENT.id}/encounters/e-1/sign-orders`);
    ok('G3 it posts the signature to the orders-only route', !!sg && sg.method === 'POST' && sg.body.attest === true, JSON.stringify(posted));
    await page.locator('button:text-is("+ New Order")').first().click();
    const opt = await page.locator('select option[value="e-1"]').first().textContent();
    ok('G4 the visit dropdown names it as waiting to be signed', /Orders only · Orders to sign/.test(opt || ''), opt);
  });
  PLACEMENT = (viewer) => ({ ...placementFor(viewer, OO_TARGET), canSignOrdersOnly: false, ordersOnlySigned: [] });
  await run(PROVIDER, '/clinical', async (page) => {
    await openOrders(page);
    ok('G5 a viewer who may not sign gets no button and is told who signs', await page.locator('button:text-is("Sign Orders")').count() === 0 &&
      /A licensed clinician signs these orders/.test(await page.locator('body').innerText()));
  });
  PLACEMENT = (viewer) => ({ ...placementFor(viewer, TWO_VISITS), canSignOrdersOnly: true, ordersOnlySigned: [{ encounterUuid: 'e-1', signedAt: AT, signedByName: 'Ruth Nolan' }] });
  await run(PROVIDER, '/clinical', async (page) => {
    await openOrders(page);
    ok('G6 orders on a signed orders-only visit read Orders Signed', await page.locator('.chip:text-is("Orders Signed")').count() >= 1);
  });

  console.log(`\n${pass} passed, ${fails.length} failed`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
