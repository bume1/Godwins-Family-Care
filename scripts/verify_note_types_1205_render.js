#!/usr/bin/env node
// ============================================================================
// scripts/verify_note_types_1205_render.js — render the REAL public/clinical.html
// and look at the note changes of 2026-12-05 (owner):
//   A. Phone Call / Care Management: participants, the call, CCM activity,
//      consent and minutes, and no SOAP parts or vitals.
//   B. Nursing Visit (RN): a nursing SOAP note with vitals in person.
//   C. Care coordination is part of Phone Call / Care Management (no separate type).
//   D. AWV asks the opioid / SUD review; New Patient offers advance care planning.
//   E. A coordinator signing a care coordination note: never billed, no time
//      field, no NPI warning, and the button is offered.
//   F. Screenings & Assessments lists the six new instruments.
// The API is stubbed; catalogs come from the REAL modules. Screenshots go to
// $GFC_SHOTS (default: the OS temp dir).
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

const A = require(path.join(root, 'appointmentTypes.js'));
const N = require(path.join(root, 'clinicalNotes.js'));
const roles = require(path.join(root, 'clinicalRoles.js'));

const S = require(path.join(root, 'screenings.js'));
const SHOTS = process.env.GFC_SHOTS || os.tmpdir();
fs.mkdirSync(SHOTS, { recursive: true });
let pass = 0; const fails = [];
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fails.push(name); console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); } };

const PROVIDER = { id: 'u-np', name: 'TEST Provider', role: 'user', clinicalRole: 'provider', hasClinicalAccess: true, prescriberCredential: 'NP', npi: '1234567893' };
const COORD = { id: 'u-cc', name: 'TEST Coordinator', role: 'user', clinicalRole: 'coordinator', hasClinicalAccess: true, worksOutsideUs: true };
const PATIENT = { id: 'c-1', name: 'TEST Patient Vinings', serviceLine: 'ihpc', openEmrPatientId: 'p-1', initialVisitAt: '2026-09-01' };
const ENC = 'e-cc';
const catalog = (viewerRole) => {
  const noteTemplates = {};
  for (const t of A.APPOINTMENT_TYPES) {
    noteTemplates[t.key] = [];
    for (const m of A.MODALITIES) for (const sec of A.sectionsFor(t.key, { modality: m.key })) noteTemplates[t.key].push({ ...sec, modality: m.key, ownField: N.sectionHasOwnField(sec.key) });
  }
  return {
    canEdit: false, usualLocation: 'home', usualLocationLabel: 'Private Home',
    locations: A.LOCATIONS.map(l => ({ key: l.key, label: l.label })),
    services: A.SERVICES.map(s => ({ key: s.key, label: s.label })),
    modalities: A.MODALITIES.map(m => ({ key: m.key, label: m.label })),
    appointmentTypes: A.APPOINTMENT_TYPES.map(t => ({
      key: t.key, label: t.label, service: t.service, telehealthAllowed: !!t.telehealthAllowed,
      telehealthPayerCaveat: !!t.telehealthPayerCaveat, modalities: A.modalitiesForType(t.key),
      noteShape: t.noteShape || null, noteForm: A.noteFormFor(t.key), layout: A.isSoapLayout(t.key) ? 'soap' : null, wholeNote: A.isWholeNoteType(t.key),
      canDocument: A.canDocumentType(t.key, viewerRole).ok
    })),
    noteTemplates
  };
};
const ccSections = () => catalog('coordinator').noteTemplates.pc_phone_ccm.filter(s => s.modality === 'phone');
const encounterDetail = (viewer) => ({
  encounter: { uuid: ENC, eid: '77', date: '2026-12-05', reason: 'Phone Call / Care Management' },
  record: { diagnoses: [], services: [], noteKind: 'followup', patientSummary: 'We arranged your home health start date.', followUpInstructions: '', renderingProvider: null, visit: { appointmentType: 'pc_phone_ccm', modality: 'phone' } },
  state: 'draft', closed: false, prescriptions: [], orders: [], attestation: null, addenda: [], candidates: [], screenings: [],
  narrativeNotes: [], orderTypes: [], orderPriorities: [], documentOrderTypes: [],
  favorites: { practiceServices: [], services: [], diagnoses: [] }, billingActions: {},
  signReadiness: { ok: true, missing: [], message: '' },
  noteActions: viewer === COORD
    ? { canEdit: true, canSign: true, signsAsAuthor: false, signsNonBillable: true, ccmMinutesCount: false }
    : { canEdit: true, canSign: true, signsAsAuthor: false, ccmMinutesCount: true },
  noteState: { status: 'draft', note: { kind: 'followup', sections: { callParticipants: 'Agency intake nurse and TEST Coordinator', callNote: 'Confirmed home health start of care for Monday.', ccmActivity: 'Home health agency coordination', contactTime: '12' } } },
  noteSections: ccSections(), noteTypeLabel: 'Phone Call / Care Management', me: viewer, access: { canWrite: viewer !== COORD }
});

const session = async (browser, base, viewer, fn) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  const role = roles.resolveClinicalRole(viewer);
  await page.route('**/api/**', async (route) => {
    const req = route.request(); const p = new URL(req.url()).pathname;
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() !== 'GET') return json({ message: 'Saved', encounterUuid: 'e-1', version: 1, warnings: [] });
    if (p === '/api/clinical/status') return json({ configured: true, connected: true, emr: { connected: true },
      access: { canWrite: roles.canClinicalWrite(viewer), canDocument: roles.canDocumentClinically(viewer), isCoordinator: roles.isCoordinator(viewer),
        clinicalRole: role, capabilities: roles.capabilitiesFor(viewer), credentialCeiling: roles.ceilingFor(viewer) } });
    if (p === '/api/clinical/patients') return json({ patients: [PATIENT] });
    if (p.endsWith('/chart')) return json({ banner: { name: PATIENT.name }, intakePrefill: {}, problems: [], medications: [], allergies: [], encounters: [], vitals: [], documents: [] });
    if (p.endsWith('/place-of-service')) return json(catalog(role));
    if (p.endsWith('/encounters')) return json({ linked: true, encounters: [{ id: ENC, date: '2026-12-05', reason: 'Phone Call / Care Management', state: 'draft' }] });
    if (p.endsWith('/appointments')) return json({ linked: true, appointments: [] });
    if (p === '/api/clinical/screenings/catalog') return json({ instruments: S.catalog() });
    if (p.endsWith(`/encounters/${ENC}/note`)) return json({ version: 1, status: 'draft', revisions: [], note: encounterDetail(viewer).noteState.note });
    if (p.endsWith(`/encounters/${ENC}`)) return json(encounterDetail(viewer));
    if (p.endsWith('/my-day')) return json({ date: '2026-12-05', visits: [], totals: { visits: 0, miles: null }, calendar: { ok: true }, unsignedEarlier: [], openTasks: [] });
    return json({});
  });
  await page.addInitScript((u) => { try { localStorage.setItem('admin_token', 'probe'); localStorage.setItem('admin_user', JSON.stringify(u)); } catch (e) { /* empty */ } }, viewer);
  await page.goto(`${base}/clinical`, { waitUntil: 'networkidle' });
  await page.locator('button:has-text("Patients"), a:has-text("Patients")').first().click();
  await page.waitForTimeout(300);
  await page.locator(`text=${PATIENT.name}`).first().click();
  await page.waitForTimeout(400);
  await fn(page);
  ok(`no page errors (${viewer.name})`, errors.length === 0, errors.join(' | '));
  await page.close();
};

(async () => {
  const srv = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url === '/' || url === '/clinical') {
      let html = fs.readFileSync(path.join(root, 'public', 'clinical.html'), 'utf8');
      for (const [file, , re] of CDN_FILES) html = html.replace(re, `/cdn/${file}`);
      html = html.replace('</head>', `<style type="text/tailwindcss">@theme { --color-primary: #033D50; --color-accent: #C9A44A; --color-cream: #FAF7F2; }</style></head>`);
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

  await session(browser, base, PROVIDER, async (page) => {
    await page.locator('button:has-text("New Visit")').first().click();
    await page.waitForSelector('text=Visit Type', { timeout: 15000 });
    const pick = async (label) => {
      await page.locator('select').filter({ has: page.locator(`option:text-is("${label}")`) }).first().selectOption({ label });
      await page.waitForTimeout(350);
    };
    const mode = async (label) => {
      const sel = page.locator('select').filter({ has: page.locator(`option:text-is("${label}")`) }).first();
      if (await sel.count()) { await sel.selectOption({ label }); await page.waitForTimeout(350); }
    };
    const noteCard = page.locator('.card', { hasText: '· Note' }).first();
    const shot = async (name) => { await noteCard.screenshot({ path: path.join(SHOTS, name) }); };
    await pick('Phone Call / Care Management');
    let t = await noteCard.innerText();
    ok('A1 CCM call: participants, the call, CCM activity, consent, minutes', /Who was on the call/i.test(t) && /Care Management Activity/i.test(t) && /minutes/i.test(t), t.slice(0, 400));
    ok('A2 CCM call has no vitals or exam', !/vitals/i.test(t) && !/physical exam/i.test(t));
    await shot('note_ccm_call.png');
    await pick('Nursing Visit (RN)'); await mode('In-Person');
    await page.waitForTimeout(400);
    t = await noteCard.innerText();
    ok('B3 the nursing note adds no second chief complaint, exam, assessment or plan', !/MORE OF THIS NOTE/i.test(t) && !/physical exam/i.test(t), t.slice(-500));
    ok('B1 nursing visit: concern, nursing assessment, interventions, education', /Reason for Nursing Visit/i.test(t) && /Nursing Assessment/i.test(t) && /Interventions/i.test(t) && /Education/i.test(t), t.slice(0, 400));
    ok('B2 nursing visit in person takes vitals', /vitals/i.test(t), t.slice(0, 600));
    await shot('note_nursing_visit.png');
    const typeOpts = await page.locator('select option').allInnerTexts();
    ok('C1 there is no separate Care Coordination note type', !typeOpts.some(o => /Care Coordination Note/.test(o)), typeOpts.join(' | '));
    await pick('Annual Wellness Visit'); await mode('In-Person');
    t = await noteCard.innerText();
    ok('D1 AWV asks the opioid and substance use review', /Opioid Prescription Review/i.test(t));
    const op = page.locator('text=Opioid Prescription Review').first();
    await op.scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, 'note_awv_opioid.png') });
    await pick('New Patient');
    t = await noteCard.innerText();
    ok('D2 New Patient offers advance care planning', /Advance Care Planning/i.test(t));
    const acp = page.locator('text=Advance Care Planning').first();
    await acp.scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, 'note_new_patient_acp.png') });
  });

  await session(browser, base, PROVIDER, async (page) => {
    await page.locator('.tabbtn:text-is("Visits")').first().click();
    await page.waitForTimeout(400);
    await page.locator('div.cursor-pointer', { hasText: 'Phone Call / Care Management' }).first().click();
    await page.locator('button[data-step="visit"]').first().waitFor({ timeout: 15000 });
    await page.locator('button[data-step="visit"]').first().click(); await page.waitForTimeout(400);
    const card = page.locator('.card', { hasText: 'Screenings' }).first();
    await card.waitFor({ timeout: 15000 });
    const open = card.locator('button:has-text("Record Screening or Assessment")');
    ok('F1 the card is Screenings & Assessments with the new button', await open.count() > 0, (await card.innerText()).slice(0, 200));
    if (await open.count()) { await open.first().click(); await page.waitForTimeout(300); }
    const opts = await card.locator('select option').allInnerTexts();
    const want = ['Mini-Cog', 'STEADI', 'Katz', 'Lawton', 'Braden', 'MNA'];
    ok('F2 the six new instruments are offered', want.every(w => opts.some(o => o.includes(w))), opts.join(' | '));
    const sel = card.locator('select').filter({ has: page.locator('option', { hasText: 'Braden' }) }).first();
    const bradenVal = await sel.locator('option', { hasText: 'Braden' }).first().getAttribute('value');
    await sel.selectOption(bradenVal); await page.waitForTimeout(300);
    ok('F3 Braden says a lower score is more concern', /lower is more concern/i.test(await card.innerText()));
    await card.screenshot({ path: path.join(SHOTS, 'screenings_assessments.png') });
  });

  await session(browser, base, COORD, async (page) => {
    await page.locator('.tabbtn:text-is("Visits")').first().click();
    await page.waitForTimeout(400);
    await page.locator('div.cursor-pointer', { hasText: 'Phone Call / Care Management' }).first().click();
    await page.locator('button[data-step="sign"]').first().waitFor({ timeout: 15000 });
    await page.locator('button[data-step="sign"]').first().click(); await page.waitForTimeout(400);
    const card = page.locator('.card', { has: page.locator('h2:text-is("Sign & Submit")') }).first();
    await card.waitFor({ timeout: 15000 });
    const t = await card.innerText();
    ok('E1 the coordinator sees no how-it-works or advice lines', !/never billed|clinical advice|Locks the note/i.test(t), t.slice(0, 300));
    ok('E4 a coordinator marked outside the US is told the minutes are not counted', /recorded, not counted toward CCM/i.test(t), t.slice(0, 300));
    ok('E2 no total-time field and no NPI warning', !/NPI is not on file/.test(t) && !/Total time/i.test(t));
    await card.locator('input[type="checkbox"]').first().check();
    ok('E3 the coordinator can sign it', !(await card.locator('button:has-text("Sign & Submit")').isDisabled()));
    await card.screenshot({ path: path.join(SHOTS, 'sign_ccm_coordinator.png') });
  });

  await browser.close(); srv.close();
  console.log(`\n${pass} passed, ${fails.length} failed`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
