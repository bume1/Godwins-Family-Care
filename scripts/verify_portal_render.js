#!/usr/bin/env node
// ============================================================================
// scripts/verify_portal_render.js — render the REAL public/portal.html in a real
// browser (Portal P1, 2026-09-29) and assert what each audience actually sees.
//
// Why a probe and not a unit test: the portal is React-in-the-browser, and the
// failures that matter are the ones no source scan can see — an undefined
// identifier, a section that renders for the wrong audience, a note injected as
// HTML. esbuild compiling the page proves none of that; running it does. (This
// probe's first run found two problems no test had: the visit summary repeating
// the prescription and test lines, and the clinician's raw VITALS shorthand in
// the patient's note.)
//
// The fixtures are built from the REAL publish and filter modules, composed as
// the summary route composes them, so the browser shows what the server sends.
// The API is stubbed; nothing here touches OpenEMR, Drive or a database.
//
// Needs: Playwright (npm i -g playwright, or PLAYWRIGHT_MODULE=/path) and a
// Chromium (PLAYWRIGHT_CHROMIUM=/path/to/chrome, else Playwright's own). The
// three CDN scripts the page loads (react, react-dom, babel) are fetched once
// with curl into $GFC_CDN_DIR (default: the OS temp dir) and served locally, so
// the browser is never asked to trust a proxy CA and certificate checking is
// never switched off. Exit code 0 = every assertion held.
//   node scripts/verify_portal_render.js
// ============================================================================
// Render the REAL portal.html in Chromium with the API stubbed. Fixtures are
// built from the real publish/filter modules, composed as the summary route does.
const http = require('http'); const fs = require('fs'); const path = require('path');
const root = require('path').join(__dirname, '..');
const { execFileSync } = require('child_process'); const os = require('os');
const pwPath = process.env.PLAYWRIGHT_MODULE || 'playwright';
let chromium; try { ({ chromium } = require(pwPath)); } catch (e) { try { ({ chromium } = require(require('path').join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'))); } catch (e2) { console.log('SKIP: Playwright is not installed (npm i -g playwright).'); process.exit(0); } }
const CDN = process.env.GFC_CDN_DIR || require('path').join(os.tmpdir(), 'gfc-portal-render-cdn');
fs.mkdirSync(CDN, { recursive: true });
for (const [file, url] of [['react.js', 'https://unpkg.com/react@18/umd/react.production.min.js'], ['react-dom.js', 'https://unpkg.com/react-dom@18/umd/react-dom.production.min.js'], ['babel.js', 'https://unpkg.com/@babel/standalone@7/babel.min.js']]) {
  const f = require('path').join(CDN, file);
  if (!fs.existsSync(f) || fs.statSync(f).size < 1000) execFileSync('curl', ['-sSL', '-m', '90', '-o', f, url]);
}
const P = require(root + '/patientPublish'); const R = require(root + '/patientReadRepository');

const NOTE = { kind: 'followup', visitDate: '2026-09-28', chiefConcern: 'Blood pressure follow-up',
  subjective: 'Feels **better** this week.\n- less dizzy\n- sleeping well\n<script>window.__pwned=1</script>',
  objective: 'Alert and comfortable.', assessment: 'Blood pressure improving.', plan: '## Plan\n1. Continue the current medicine\n2. Recheck in 4 weeks',
  sections: {}, hp: {}, confirmedFields: [], vitals: { bpSys: '128', bpDia: '78', hr: '72' } };
const ATT = { id: 'a', encounterUuid: 'e1', signedAt: '2026-09-28T15:00:00.000Z', signedBy: { id: 'u', name: 'Bethel Godwins', licenseLevel: 'FNP', npi: '1234567893' }, signedByClinicalRole: 'provider', coSignStatus: 'not_required' };
const REC = { encounterUuid: 'e1', clientId: 'c-1', date: '2026-09-28', reason: 'Blood pressure follow-up', diagnoses: [{ code: 'I10', description: 'Essential hypertension' }],
  patientSummary: 'We checked your blood pressure and it is coming down. We kept your water pill the same.', followUpInstructions: 'We will see you again in 4 weeks. Call us if you feel dizzy.', renderingProvider: { name: 'Bethel Godwins' }, note: NOTE };
const RX = [{ drug: 'Lisinopril', dose: '10 mg', frequency: 'once a day', transmission: 'none' }];
const ORDERS = [{ orderType: 'lab', status: 'ordered', tests: ['A1c'] }];
const chart = P.buildPublishedChart({ clientId: 'c-1', at: '2026-09-28T15:01:00Z', by: { name: 'Bethel Godwins' }, sourceVisitDate: '2026-09-28',
  problems: [{ id: 'p1', code: { text: 'Essential hypertension' }, clinicalStatus: { text: 'active' }, onsetDateTime: '2024-03-01' }],
  allergies: [{ id: 'a1', code: { text: 'Penicillin' }, criticality: 'high' }],
  medications: [{ id: 'm1', medicationCodeableConcept: { text: 'Lisinopril 10 mg' }, status: 'active', dosageInstruction: [{ text: 'once a day' }] }],
  vitals: P.vitalsFromNote(NOTE, '2026-09-28') });
const visit = (hold, over) => P.buildPublishedVisit({ clientId: 'c-1', encounterUuid: 'e1', record: { ...REC, ...(over || {}) }, attestation: ATT, prescriptions: RX, orders: ORDERS,
  addenda: [{ text: 'Reviewed her blood pressure log.', by: { name: 'Bethel Godwins', licenseLevel: 'FNP' }, at: '2026-09-29T10:00:00Z' }], hold, at: '2026-09-28T15:01:00Z' });
const RESULTS = [
  { id: 'r1', orderType: 'lab', testName: 'Comprehensive metabolic panel', values: [{ key: 'k', label: 'Potassium', unit: 'mmol/L', value: 5.9, flag: 'H', refText: '3.5–5.1' }, { key: 'na', label: 'Sodium', unit: 'mmol/L', value: 139, flag: null, refText: '135–145' }], resultDate: '2026-09-27', performedBy: 'Quest Diagnostics', releasedToPatientAt: '2026-09-27T20:00:00Z', patientCopy: { storageRef: 'x' }, acknowledgedAt: null },
  { id: 'r2', orderType: 'imaging', resultDate: '2026-09-20', performedBy: 'Peachtree Imaging', releasedToPatientAt: '2026-09-20T20:00:00Z', patientCopy: { storageRef: 'x' }, acknowledgedAt: '2026-09-21T14:00:00Z', acknowledgedBy: { name: 'Bethel Godwins' }, patientNote: 'Your X-ray looks fine. No changes needed.' }
].map(P.resultForPatient);

// Portal P2: the calendar, dated relative to today in Georgia.
const GT = require(root + '/public/gfc-time');
const TODAY = GT.zonedParts(new Date()).isoDate;
const plus = (n) => new Date(Date.parse(`${TODAY}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const APPTS = P.buildPublishedAppointments({ today: TODAY, providerName: () => 'Bethel Godwins, nurse practitioner', summaries: [
  { eid: '101', date: plus(3), startTime: '10:00', endTime: '10:45', durationMinutes: 45, title: 'Follow-up visit', status: '-', state: 'scheduled', location: 'home', providerId: '7' },
  { eid: '102', date: plus(10), startTime: '14:00', endTime: '14:30', durationMinutes: 30, title: 'Telehealth check-in', status: '-', state: 'scheduled', location: 'telehealth', providerId: '7' },
  { eid: '100', date: plus(-5), startTime: '09:00', endTime: '09:45', durationMinutes: 45, title: 'New patient visit', status: '-', state: 'documented', location: 'home', providerId: '7' }
] });
const SHIFTS = [{ id: 's1', caregiverName: 'Maria Lopez', start: GT.instantFromZoned(plus(1), '09:00'), end: GT.instantFromZoned(plus(1), '13:00'), status: 'confirmed' }];

const payload = (audience, sharing, opts = {}) => {
  const sections = R.sectionsFor(audience, sharing);
  const level = sections.visits;
  const out = { audience, sections, isPoa: audience === 'poa', actingAs: audience === 'poa' ? 'Luka Agent as POA for Juanita Guess' : null, clientName: 'Juanita' };
  if (opts.empty) {
    out.published = { problems: false, allergies: false, medications: false, vitals: false }; out.publishedAt = null; out.visits = level !== 'none' ? [] : undefined;
    // What the app holds, the way the summary route serves it.
    out.fromApp = {};
    if (opts.held) {
      const held = P.appHeldHealth(opts.held);
      for (const [k, kind] of [['medications', 'medication'], ['allergies', 'allergy'], ['problems', 'problem']]) {
        if (!held[k]) continue;
        out[k] = R.filterRows(kind, sections[k], held[k].rows);
        out.fromApp[k] = { source: held[k].source, at: held[k].at || null, by: held[k].by || null };
      }
    }
    return out;
  }
  out.publishedAt = chart.publishedAt; out.publishedFromVisitDate = '2026-09-28';
  out.published = { problems: true, allergies: true, medications: true, vitals: true };
  const want = (k) => sections[k] && sections[k] !== 'none';
  if (want('problems')) out.problems = R.filterRows('problem', sections.problems, chart.problems);
  if (want('allergies')) out.allergies = R.filterRows('allergy', sections.allergies, chart.allergies);
  if (want('medications')) out.medications = R.filterRows('medication', sections.medications, chart.medications);
  if (want('vitals')) out.vitals = R.filterRow('vital', sections.vitals, chart.vitals);
  if (want('visits')) out.visits = [P.visitForAudience(visit(opts.hold), level)];
  if (want('results')) out.results = R.filterRows('result', sections.results, RESULTS);
  out.appointmentsPublished = true;
  if (want('appointments')) out.appointments = R.filterRows('appointment', sections.appointments, APPTS);
  return out;
};

const SCENARIOS = {
  patient:      { user: { id: 'c-1', role: 'client', name: 'Juanita Guess', slug: 'juanita-guess' }, audience: 'patient', sharing: {} },
  held:         { user: { id: 'c-1', role: 'client', name: 'Juanita Guess', slug: 'juanita-guess' }, audience: 'patient', sharing: {}, hold: { reason: 'risk_of_harm' } },
  poa:          { user: { id: 'f-2', role: 'family', name: 'Luka Agent', familyOfClientId: 'c-1', familyIsPoa: true }, audience: 'poa', sharing: {} },
  familySummary:{ user: { id: 'f-1', role: 'family', name: 'Sam Relative', familyOfClientId: 'c-1' }, audience: 'family', sharing: {} },
  unpublished:  { user: { id: 'c-1', role: 'client', name: 'Juanita Guess', slug: 'juanita-guess' }, audience: 'patient', sharing: {}, empty: true },
  appHeld:      { user: { id: 'c-1', role: 'client', name: 'Juanita Guess', slug: 'juanita-guess' }, audience: 'patient', sharing: {}, empty: true,
    held: { medRecLast: { at: '2026-09-20T15:00:00Z', byName: 'Bethel Godwins' }, medications: [{ name: 'Lisinopril', dose: '10 mg', frequency: 'daily' }], intake: { allergies: 'NKDA', conditions: ['Diabetes'] } } },
  // One family login for several patients (owner, 2026-10-20).
  picker:       { user: { id: 'f-3', role: 'family', name: 'Dot Daughter' }, audience: 'poa', sharing: {},
    me: { needsClientChoice: true, activeClientId: null, linkedClients: [{ id: 'c-1', name: 'Juanita', isPoa: true }, { id: 'c-9', name: 'Ray Guess', isPoa: false }] } },
  poaTwo:       { user: { id: 'f-3', role: 'family', name: 'Dot Daughter', familyOfClientId: 'c-1', familyIsPoa: true }, audience: 'poa', sharing: {},
    me: { activeClientId: 'c-1', linkedClients: [{ id: 'c-1', name: 'Juanita', isPoa: true, active: true }, { id: 'c-9', name: 'Ray Guess', isPoa: false }] } },
  // A POA enrolling a patient who has not done intake, with no family release signed (owner, 2026-10-21).
  poaIntake:    { user: { id: 'f-4', role: 'family', name: 'Stephanie Hendricks', familyOfClientId: 'c-1', familyIsPoa: true }, audience: 'poa', sharing: {},
    me: { enrollmentStatus: 'intake_pending', intakeComplete: false, roiFamilySigned: false, activeClientId: 'c-1', linkedClients: [{ id: 'c-1', name: 'Juanita', isPoa: true, active: true }] } },
  blocked:      { user: { id: 'c-1', role: 'client', name: 'Juanita Guess', slug: 'juanita-guess' }, audience: 'patient', sharing: {},
    clinicalRead: { available: false, code: 'CLINICAL_CONSENT_REQUIRED', reason: 'Consent to medical treatment must be on file before clinical information can be shown.' } },
};

const OUT = {};
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const srv = http.createServer((req, res) => {
  let u = req.url.split('?')[0];
  if (u.startsWith('/portal')) u = '/portal.html';
  const f = path.join(root, 'public', u);
  if (fs.existsSync(f) && fs.statSync(f).isFile()) { res.writeHead(200, { 'Content-Type': mime[path.extname(f)] || 'application/octet-stream' }); return res.end(fs.readFileSync(f)); }
  res.writeHead(404); res.end('nf');
});

(async () => {
  await new Promise(r => srv.listen(0, r)); const port = srv.address().port;
  const browser = await chromium.launch({ ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}), args: ['--no-sandbox'] });
  const only = process.argv[2] ? [process.argv[2]] : Object.keys(SCENARIOS);
  let failures = 0;
  for (const name of only) {
    const sc = SCENARIOS[name];
    const ctx = await browser.newContext({ viewport: { width: Number(process.env.VIEWPORT_W) || 430, height: Number(process.env.VIEWPORT_H) || 1500 } });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push('pageerror: ' + e.message)); page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    await page.addInitScript(([t, u]) => { localStorage.setItem('portal_token', t); localStorage.setItem('portal_user', JSON.stringify(u)); }, ['tok', sc.user]);
    const me = { role: sc.user.role, isFamily: sc.user.role === 'family', isPoa: !!sc.user.familyIsPoa, name: sc.user.name, clientName: 'Juanita', clientFullName: 'Juanita Guess', slug: 'juanita-guess',
      clinicalRead: sc.clinicalRead || { available: true, audience: sc.audience, sections: R.sectionsFor(sc.audience, sc.sharing) }, sharing: sc.user.role === 'client' || sc.user.familyIsPoa ? R.normalizeSharing(sc.sharing) : undefined,
      enrollmentStatus: 'enrolled', intakeComplete: true, roiFamilySigned: true, ...(sc.me || {}) };
    const headersSeen = new Set();
    // Third-party assets are served from local copies fetched with curl (which
    // trusts the sandbox proxy CA); certificate checking is left ON.
    await page.route(/^https:\/\/(unpkg\.com|cdn\.tailwindcss\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net)\//, route => {
      const u = route.request().url(); const cdn = CDN + '/';
      const file = /react-dom/.test(u) ? 'react-dom.js' : /unpkg\.com\/react@/.test(u) ? 'react.js' : /babel/.test(u) ? 'babel.js' : null;
      if (file) return route.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(cdn + file) });
      if (/tailwindcss/.test(u)) return route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.tailwind = { config: {} };' });
      return route.fulfill({ status: 200, contentType: /\.css|css2/.test(u) ? 'text/css' : 'application/javascript', body: '' });
    });
    await page.route('**/api/**', route => {
      const u = new URL(route.request().url()).pathname; const j = (b) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
      const hx = route.request().headers()['x-gfc-client']; if (hx) headersSeen.add(hx);
      if (u === '/api/gfc/me') return j(me);
      if (u === '/api/gfc/care-plan') return j({ greetingName: 'Juanita', carePlan: null, careTierLabel: null, upcomingVisits: [], recentVisits: [] });
      if (u === '/api/gfc/clinical/summary') return j(payload(sc.audience, sc.sharing, sc));
      // Documents (10/2026): the two lists overlap on purpose here, the way
      // they do live, so the screen has to show each document once.
      if (u === '/api/gfc/clinical/documents') return j({ documents: [
        { id: 'consent:npp', title: 'Notice of Privacy Practices', openable: true },
        { id: 'upload:u1', title: 'card.jpg', category: 'You sent this', openable: true },
        { id: 'careplan:1', title: 'Plan of care — version 1 (signed)', openable: true, date: '2026-10-01' }] });
      if (u === '/api/gfc/documents') return j({
        signedConsents: [{ key: 'npp', label: 'Notice of Privacy Practices', status: 'signed', signedAt: '2026-10-01', copyUrl: '/api/gfc/consents/npp.pdf' }],
        enrollmentPacket: { url: '/api/gfc/enrollment-packet.pdf' }, consentPacketZip: { url: '/api/gfc/enrollment-packet.zip' },
        checklist: [
          { kind: 'insuranceCard', label: 'Insurance card', status: 'received', required: true,
            files: [{ id: 'u1', fileName: 'card.jpg', status: 'received', source: 'client', url: '/api/gfc/documents/uploads/u1/file', uploadedAt: '2026-10-02' }] },
          { kind: 'photoId', label: 'Photo ID', status: 'missing', required: true, files: [] }],
        documents: [] });
      if (u === '/api/scheduling/my-upcoming-shifts') return j({ shifts: SHIFTS });
      if (u === '/api/gfc/profile') {
        const prof = { name: 'Juanita Guess', preferredName: null, dateOfBirth: '1941-03-02', phone: '404-555-0100', email: 'j@example.test',
          address: '1 Old Rd, Atlanta, GA 30301', primaryContact: null, coverage: [],
          edit: { preferredName: '', phone: '404-555-0100', email: 'j@example.test', address: { line1: '1 Old Rd', line2: '', city: 'Atlanta', state: 'GA', zip: '30301' }, primaryContact: { name: '', relationship: '', phone: '', email: '' } } };
        if (route.request().method() === 'PUT') { const b = JSON.parse(route.request().postData() || '{}'); return j({ changed: ['phone'], consentsNeedingResignature: [], profile: { ...prof, phone: b.phone, edit: { ...prof.edit, phone: b.phone } } }); }
        return j(prof);
      }
      return j({});
    });
    await page.goto(`http://localhost:${port}/portal/juanita-guess`, { waitUntil: 'networkidle' }).catch(() => {});
    await page.waitForFunction(() => !/Loading your care portal/.test(document.body.innerText) && /Good (morning|afternoon|evening)|Welcome|Lab results|My Health/.test(document.body.innerText), null, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(800);
    const S = process.env.SHOTS_DIR || null;
    const out = { name };
    out.homeText = (await page.locator("body").innerText()).slice(0, 1800);
    out.switchCount = await page.locator('.gfc-switch').count();
    if (S) await page.screenshot({ path: `${S}/${name}-home.png`, fullPage: true });
    // go to Health
    // Redesign (10/2026): the bottom menu labels the health area Records.
    const health = page.locator('.gfc-tabs').getByText('Records', { exact: true }).first();
    if (await health.count()) { await health.click(); await page.waitForTimeout(600); }
    // expand the first visit
    const rs = page.getByText(/Read summary/).first();
    if (await rs.count()) { await rs.click(); await page.waitForTimeout(400); }
    out.healthText = (await page.locator('body').innerText()).slice(0, 4000);
    // Redesign (10/2026): Test Results has its own screen, reached from More on a phone.
    const more = page.locator('.gfc-tabs').getByText('More', { exact: true }).first();
    if (await more.count()) { await more.click(); await page.waitForTimeout(400); }
    const tr = page.locator('.gfc-main').getByText('Test Results', { exact: true }).first();
    if (await tr.count()) { await tr.click(); await page.waitForTimeout(500); }
    out.resultsText = (await page.locator('body').innerText()).slice(0, 3000);
    out.pwned = await page.evaluate(() => window.__pwned === undefined ? 'not run (escaped)' : 'EXECUTED');
    out.errors = errors;
    out.headersSeen = [...headersSeen];
    if (S) await page.screenshot({ path: `${S}/${name}-health.png`, fullPage: true });
    // Redesign (10/2026): the bottom menu labels the schedule Appts.
    const sched = page.locator('.gfc-tabs').getByText('Appts', { exact: true }).first();
    if (await sched.count()) { await sched.click(); await page.waitForTimeout(600); }
    out.scheduleText = (await page.locator('body').innerText()).slice(0, 3000);
    if (S) await page.screenshot({ path: `${S}/${name}-schedule.png`, fullPage: true });
    // Documents, reached from More on a phone.
    const more2 = page.locator('.gfc-tabs').getByText('More', { exact: true }).first();
    if (await more2.count()) { await more2.click(); await page.waitForTimeout(400); }
    const dl = page.locator('.gfc-main').getByText('Documents', { exact: true }).first();
    if (await dl.count()) { await dl.click(); await page.waitForTimeout(600); }
    out.docsText = (await page.locator('body').innerText()).slice(0, 3000);
    if (S) await page.screenshot({ path: `${S}/${name}-documents.png`, fullPage: true });
    // Profile: open, edit the phone, save.
    out.profileText = '';
    if (sc.audience === 'patient') {
      const more3 = page.locator('.gfc-tabs').getByText('More', { exact: true }).first();
      if (await more3.count()) { await more3.click(); await page.waitForTimeout(400); }
      const pr = page.locator('.gfc-main').getByText('Profile', { exact: true }).first();
      if (await pr.count()) { await pr.click(); await page.waitForTimeout(500); }
      const ed = page.getByText('Edit my details', { exact: true }).first();
      if (await ed.count()) {
        await ed.click(); await page.waitForTimeout(300);
        const phone = page.locator('.fld').filter({ hasText: 'Phone' }).first().locator('input');
        await phone.fill('404-555-0199');
        out.profileEditText = (await page.locator('body').innerText()).slice(0, 3000);
        if (S) await page.screenshot({ path: `${S}/${name}-profile-edit.png`, fullPage: true });
        await page.getByText('Save', { exact: true }).first().click(); await page.waitForTimeout(500);
      }
      out.profileText = (await page.locator('body').innerText()).slice(0, 3000);
    }
    OUT[name] = out;
    console.log(`\n=== ${name}: errors=${errors.length} pwned=${out.pwned}`); if (errors.length) { failures++; console.log(errors.slice(0, 5).join('\n')); }
    await ctx.close();
  }

  // ---- What each audience must (and must not) see -----------------------------
  const has = (t, r) => r.test(t);
  const expect = (label, ok) => { if (!ok) { failures++; console.log('  FAIL: ' + label); } else console.log('  ok:   ' + label); };
  if (!process.argv[2]) {
    const P = OUT.patient, H = OUT.held, O = OUT.poa, F = OUT.familySummary, U = OUT.unpublished;
    console.log('\nAssertions');
    expect('patient: Home shows the Latest visit card with the note button and Message the care team', has(P.homeText, /your latest visit/i) && has(P.homeText, /read (the full )?summary (and|&) note/i) && has(P.homeText, /message (the )?care team/i));
    expect('patient: the visit overview does not repeat the prescription sentence', !has(P.homeText, /prescription was recorded/i) && !has(P.healthText, /prescription was recorded/i));
    expect('patient: the note is readable, with no raw VITALS shorthand', has(P.healthText, /what you told us/i) && !has(P.healthText, /VITALS —/));
    expect('patient: an unreviewed result says so, a reviewed one names who and shows the patient note', has(P.healthText, /not yet reviewed/i) && has(P.healthText, /reviewed by bethel godwins/i) && has(P.healthText, /your x-ray looks fine/i));
    // A <script> set through innerHTML never EXECUTES in a browser, so "it did not run" proves nothing;
    // what proves the note was escaped is that the tag is on screen as literal text.
    expect('patient: a <script> inside a note is shown as literal text (escaped), not swallowed as markup', has(P.healthText, /<script>window/) && P.pwned.startsWith('not run'));
    expect('patient: medications, allergies, conditions and the sharing card are present', has(P.healthText, /current medications/i) && has(P.healthText, /allergies/i) && has(P.healthText, /what family members can see/i));
    expect('held note: the note body is NOT shown and the held sentence is', !has(H.healthText, /what you told us/i) && has(H.healthText, /available on request/i) && has(H.homeText, /available on request/i));
    expect('held note: the Home button does not promise the note', has(H.homeText, /read (the full )?summary(?! (and|&))/i) && !has(H.homeText, /summary (and|&) note/i));
    expect('POA: reads the note like the patient, and is told who they are acting for', has(O.healthText, /what you told us/i) && has(O.healthText, /acting as luka agent/i));
    expect('family at summary level: date, provider and reason only — no note, no results, no sections, no sharing card', !has(F.healthText, /what you told us/i) && !has(F.healthText, /not yet reviewed/i) && !has(F.healthText, /current medications/i) && !has(F.healthText, /what family members can see/i));
    expect('family at summary level: the Home card does not offer a summary they cannot read', has(F.homeText, /your latest visit/i) && !has(F.homeText, /read (the full )?summary/i));
    expect('nothing published: says the summary is coming, and each section says the care team will add it (never "none recorded")', has(U.healthText, /health summary is coming/i) && (U.healthText.match(/will add this after a visit/gi) || []).length === 4 && !has(U.healthText, /no allergies recorded|no conditions listed|no medications on your record/i));
    expect('documents: each signed form and each upload is listed once, the packet once, and what is still needed on top', (P.docsText.match(/Notice of Privacy Practices/g) || []).length === 1 && (P.docsText.match(/Insurance card/g) || []).length === 1 && (P.docsText.match(/Enrollment packet/g) || []).length === 1 && has(P.docsText, /we still need · 1/i) && has(P.docsText, /Photo ID/) && has(P.docsText, /Plan of care/));
    expect('profile: the patient can edit contact details, and the saved phone shows', has(P.profileEditText || '', /street address/i) && has(P.profileEditText || '', /primary contact/i) && has(P.profileText, /404-555-0199/) && has(P.profileText, /Saved/));
    const A = OUT.appHeld, B = OUT.blocked;
    expect('nothing published but the app holds lists: the reconciled medicines and reported conditions show, labelled; NKDA reads as none', has(A.healthText, /Lisinopril 10 mg/) && has(A.healthText, /Reviewed with Bethel Godwins/) && has(A.healthText, /Diabetes/) && has(A.healthText, /what you told us when you enrolled/i) && has(A.healthText, /no known allergies/i));
    expect('clinical read refused: the Health tab is there and says why', has(B.healthText, /Consent to medical treatment must be on file/));
    expect('nothing published: no Latest visit card on Home', !has(U.homeText, /your latest visit/i));
    expect('schedule: Home lists the clinical visit and the caregiver visit together, labelled', has(P.homeText, /upcoming appointment/i) && has(P.homeText, /Follow-up visit/) && has(P.homeText, /Maria Lopez/) && has(P.homeText, /clinical visit/i) && has(P.homeText, /caregiver/i));
    expect('schedule: the Schedule tab shows the month grid, both kinds of visit and the recent visit', has(P.scheduleText, /appointments/i) && has(P.scheduleText, /(mon|tue|wed|thu|fri|sat|sun), [a-z]{3} \d+/i) && has(P.scheduleText, /Telehealth check-in/) && has(P.scheduleText, /Maria Lopez/) && has(P.scheduleText, /Video( \/ phone)? visit/));
    expect('schedule: family without shared visits sees no clinical visits on the calendar', !has(F.scheduleText, /Telehealth check-in/) || R.sectionsFor('family', {}).appointments !== 'none');
    expect('results: filed under Lab and Imaging, each still saying whether it was reviewed', has(P.resultsText, /All Results/) && has(P.resultsText, /\bLab\b/) && has(P.resultsText, /Imaging/) && has(P.resultsText, /not yet reviewed/i) && has(P.resultsText, /Reviewed by Bethel Godwins/));
    expect('results: the patient sees the test name and each value with its range and High/Low (owner, 2026-12-06)', has(P.resultsText, /Comprehensive metabolic panel/) && has(P.resultsText, /Potassium/) && has(P.resultsText, /5\.9 mmol\/L/) && has(P.resultsText, /High/) && has(P.resultsText, /3\.5–5\.1/) && !has(P.resultsText, /HH|critical/i));
    expect('results: family not sharing results are told so, and see no result', !has(F.resultsText || '', /not yet reviewed/i));
    if (OUT.picker) {
      expect('picker: a family login linked to two patients is asked whose portal to open', /Whose portal would you like to open\?/.test(OUT.picker.homeText) && /Juanita/.test(OUT.picker.homeText) && /Ray Guess/.test(OUT.picker.homeText));
      expect('picker: nothing of either patient is shown before a choice', !/Good (morning|afternoon|evening)|Lab results/.test(OUT.picker.homeText));
    }
    if (OUT.poaIntake) {
      expect('poaIntake: a POA gets the intake gate, not the family lock', /Begin Intake/.test(OUT.poaIntake.homeText) && !/Family access is locked/.test(OUT.poaIntake.homeText));
      expect('poaIntake: it says they are completing it as POA', /as their POA/.test(OUT.poaIntake.homeText) && /Welcome, Stephanie/.test(OUT.poaIntake.homeText));
    }
    if (OUT.poaTwo) {
      expect('poaTwo: the switcher is on the page', OUT.poaTwo.switchCount > 0);
      expect('poaTwo: every API call names the patient on screen', OUT.poaTwo.headersSeen.length === 1 && OUT.poaTwo.headersSeen[0] === 'c-1');
    }
    expect('no page errors on any audience', Object.values(OUT).every(r => r.errors.length === 0));
  }
  await browser.close(); srv.close(); process.exit(failures ? 1 : 0);
})();
