#!/usr/bin/env node
/**
 * Reorder (owner, 2026-12-07): a provider copies a past order into a new one,
 * and a care coordinator copies it into a draft the provider signs. Runs the
 * REAL server and routes and drives the REAL /clinical page in Chromium.
 * Stubbed: the KV store and the OpenEMR transport. Every check reads back
 * what was stored, never a status code alone.
 *
 *   node scripts/verify_reorder_render.js
 */
process.env.PORT = process.env.PORT || '4615';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'reorder-render-secret';
process.env.MFA_ENFORCE = 'false';

const path = require('path');
const Module = require('module');

const STORE = new Map();
class MemDb {
  async get(k) { return STORE.has(k) ? JSON.parse(JSON.stringify(STORE.get(k))) : null; }
  async set(k, v) { STORE.set(k, JSON.parse(JSON.stringify(v))); return true; }
  async delete(k) { STORE.delete(k); return true; }
  async list(prefix) { return [...STORE.keys()].filter(k => !prefix || k.startsWith(prefix)); }
  async empty() { STORE.clear(); return true; }
}
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === '@replit/database') return '__memdb__';
  return realResolve.call(this, request, ...rest);
};
require.cache['__memdb__'] = { id: '__memdb__', filename: '__memdb__', loaded: true, exports: MemDb };

// OpenEMR: every call recorded, by whose sign-in it ran.
const EMR = [];
let seq = 100;
const encounters = new Map();
const openemr = require(path.join(__dirname, '..', 'openemr.js'));
openemr.isConfigured = () => true;
openemr.forActor = (actor) => new Proxy({}, {
  get(_t, prop) {
    if (prop === 'then') return undefined;
    return async (...args) => {
      const m = String(prop);
      EMR.push({ by: actor && actor.id, method: m, args });
      if (m === 'createEncounter') { const id = ++seq; const e = { euuid: `enc-${id}`, eid: id }; encounters.set(e.euuid, { ...args[1], ...e }); return e; }
      if (m === 'getEncounterRow') { const e = encounters.get(String(args[1])); return e ? { ...e, encounter: e.eid } : null; }
      if (m === 'postOrder') return { procedure_order_id: ++seq };
      if (m === 'addSoapNote') return { sid: ++seq };
      if (/^(get|list|read|search)/.test(m)) return [];
      return {};
    };
  }
});

const jwt = require('jsonwebtoken');
const config = require(path.join(__dirname, '..', 'config.js'));
const BASE = `http://127.0.0.1:${process.env.PORT}`;
let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`); }
};
// A JWT is a pointer to a server-side session row (Session 5.3), so seed one.
const SESSIONS = new Map();
const tok = (u) => {
  let sid = SESSIONS.get(u.id);
  if (!sid) {
    sid = `sess_${u.id}`;
    const at = new Date().toISOString();
    STORE.set(`auth_session:${sid}`, {
      id: sid, userId: u.id, role: u.role, createdAt: at, lastSeenAt: at,
      absoluteExpiresAt: null, revokedAt: null, revokedReason: null,
      ipHash: null, userAgent: null, mfaVerified: true, surface: null
    });
    SESSIONS.set(u.id, sid);
  }
  return jwt.sign({ id: u.id, email: u.email, name: u.name, role: u.role, sid }, process.env.JWT_SECRET, { expiresIn: '1h' });
};
const call = async (method, url, token, body) => {
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: Object.assign({ Authorization: `Bearer ${token}` }, body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined
  });
  const ct = res.headers.get('content-type') || '';
  return { status: res.status, body: ct.includes('json') ? await res.json() : null };
};
const db = new MemDb();
const rowsOf = async (k) => (await db.get(k)) || [];

const ADMIN = { id: 'u_admin', role: config.ROLES.ADMIN, email: 'admin@test', name: 'Office Admin (TEST)', accountStatus: 'active' };
const NP = { id: 'u_np', role: 'user', email: 'np@test', name: 'Nina Provider (TEST)', clinicalRole: 'provider', hasClinicalAccess: true,
  licenseLevel: 'FNP', npi: '1902310568', openEmrProviderId: '7', prescriberCredential: 'NP', protocolNumber: 'TEST-1', accountStatus: 'active',
  medicareEnrollment: { status: 'approved' } };
const NP2 = { id: 'u_np2', role: 'user', email: 'np2@test', name: 'Cover Provider (TEST)', clinicalRole: 'provider', hasClinicalAccess: true,
  licenseLevel: 'FNP', npi: '1234567893', openEmrProviderId: '8', accountStatus: 'active' };
const RN = { id: 'u_rn', role: 'user', email: 'rn@test', name: 'Rita Nurse (TEST)', clinicalRole: 'rn', hasClinicalAccess: true, accountStatus: 'active' };
const CC = { id: 'u_cc', role: 'user', email: 'cc@test', name: 'Care Coordinator (TEST)', clinicalRole: 'coordinator', accountStatus: 'active' };
const team = { assignedFNPs: [NP.id, NP2.id, RN.id], careCoordinators: [CC.id] };
const PT = { id: 'c_pt', role: config.ROLES.CLIENT, email: 'pt@test', name: 'Test PatientOne', serviceLine: 'IHPC', openEmrPatientId: 'p-1',
  careTeam: team, enrollmentStatus: 'enrolled', intake: { dob: '1950-01-01' },
  medications: [{ name: 'Lisinopril', dose: '10 mg', frequency: 'daily' }, { name: 'Metoprolol', dose: '25 mg', frequency: 'BID' }] };
const MC = { id: 'c_mc', role: config.ROLES.CLIENT, email: 'mc@test', name: 'Test MedicarePatient', serviceLine: 'IHPC', openEmrPatientId: 'p-2',
  careTeam: team, enrollmentStatus: 'enrolled', intake: { dob: '1945-01-01', medicare: { id: '1EG4TE5MK73', type: 'Medicare Part B' } } };
const OTHER = { id: 'c_other', role: config.ROLES.CLIENT, email: 'o@test', name: 'Not Their Patient', serviceLine: 'IHPC', openEmrPatientId: 'p-3', careTeam: { assignedFNPs: [NP.id] } };


// ── The browser half ──────────────────────────────────────────────────────
// The real /clinical page, served by the real server, driven in Chromium as
// the coordinator and as the clinician. The page's CDN scripts are served from
// local copies (GFC_CDN_DIR; the same folder verify_coordinator_orders_render.js
// fills), because a build sandbox cannot always reach the CDNs.
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
let chromium;
try { ({ chromium } = require('playwright')); }
catch (e) {
  try { ({ chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'))); }
  catch (e2) { console.log('SKIP: Playwright is not installed.'); process.exit(0); }
}
const CDN = process.env.GFC_CDN_DIR || path.join(os.tmpdir(), 'gfc-clinical-render-cdn');
const CDN_MAP = [
  [/unpkg\.com\/react@18/, 'react.js'], [/unpkg\.com\/react-dom@18/, 'react-dom.js'],
  [/unpkg\.com\/@babel\/standalone/, 'babel.js'], [/cdn\.tailwindcss\.com/, 'tailwind.js']
];
if (CDN_MAP.some(([, f]) => !fs.existsSync(path.join(CDN, f)))) { console.log(`SKIP: local CDN copies missing in ${CDN}`); process.exit(0); }
const SHOTS = process.env.GFC_SHOTS || path.join(os.tmpdir(), 'reorder-shots');
fs.mkdirSync(SHOTS, { recursive: true });

const openPage = async (browser, user, hash) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route(/^https:\/\/(unpkg\.com|cdn\.tailwindcss\.com|cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com)\//, (route) => {
    const u = route.request().url();
    const hit = CDN_MAP.find(([re]) => re.test(u));
    if (!hit) return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(path.join(CDN, hit[1])) });
  });
  const token = tok(user);
  await page.addInitScript(() => { window.tailwind = window.tailwind || {}; });
  await page.addInitScript(([t, u]) => { try { localStorage.setItem('admin_token', t); localStorage.setItem('admin_user', JSON.stringify(u)); } catch (e) { /* empty */ } }, [token, user]);
  await page.goto(`${BASE}/clinical${hash || ''}`, { waitUntil: 'load' });
  await page.waitForSelector('text=CLINICAL WORKSPACE', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);
  return { page, errors };
};
const openChart = async (page, tab) => {
  await page.getByText('Patients', { exact: true }).first().click();
  await page.waitForTimeout(400);
  await page.locator(`text=${PT.name}`).first().click();
  await page.waitForTimeout(800);
  if (tab) { await page.locator(`.tabbtn:text-is("${tab}")`).first().click(); await page.waitForTimeout(800); }
};
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
const bodyText = (page) => page.locator('body').innerText();
const openOrder = async (page, ref) => {
  await page.locator(ref ? `button:has-text("${ref}")` : 'button:has-text("CBC with differential")').first().click();
  await page.waitForTimeout(900);
};

(async () => {
  STORE.set('users', [ADMIN, NP, NP2, RN, CC, PT, MC, OTHER]);
  STORE.set('clinical_settings', { iprescribeLicenseHolderId: NP.id });
  require(path.join(__dirname, '..', 'server.js'));
  await new Promise(r => setTimeout(r, 3000));

  // A past order to copy: drafted by the coordinator, signed by the provider,
  // over the real routes (the same calls the page makes).
  console.log('\n── Setup: one signed lab order ──');
  const d = await call('POST', `/api/clinical/patients/${PT.id}/draft-orders`, tok(CC), {
    signerId: NP.id,
    payload: { orderType: 'lab', priority: 'routine', tests: ['CBC with differential', 'CMP'], fasting: true,
      diagnosisCodes: ['I10'], addDiagnoses: [{ code: 'I10', description: 'Essential (primary) hypertension' }], notes: 'Draw at home' }
  });
  check('the source draft saves', d.status === 200 && d.body.draft, d.body);
  const s = await call('POST', `/api/clinical/draft-orders/${d.body.draft && d.body.draft.id}/sign`, tok(NP), { attest: true });
  const source = (await rowsOf('clinical_orders'))[0];
  check('it is signed into one order', s.status === 200 && !!source, s.body);

  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
  const allErrors = [];
  try {
    // ── A. The provider reorders it ──
    console.log('\n── A. Provider: Reorder places a new order ──');
    let { page, errors } = await openPage(browser, NP);
    await openChart(page, 'Orders');
    await openOrder(page);
    check('the order detail offers Reorder', await page.locator(`[data-reorder="${source.id}"]`).count() === 1);
    await shot(page, 'R1-provider-order-detail');
    await page.locator(`[data-reorder="${source.id}"]`).click();
    await page.waitForTimeout(1200);
    // The source visit is signed, so the panel may need today's orders-only visit.
    const openBtn = page.locator('button:has-text("Open Orders-Only Visit")');
    if (await openBtn.count()) { await openBtn.first().click(); await page.waitForTimeout(1500); }
    let body = await bodyText(page);
    check('the form says what it copies', await page.locator(`[data-reorder-from="${source.id}"]`).count() === 1 && new RegExp(source.orderReference).test(body), body.slice(0, 1500));
    const tests = await page.locator('label:has-text("Tests / studies") textarea').first().inputValue().catch(() => '');
    check('the tests are filled in', /CBC with differential/.test(tests) && /CMP/.test(tests), tests);
    check('the diagnosis comes with it', await page.locator('button.chip:text-matches("^I10")').count() >= 1);
    check('the lab details come with it (fasting)', await page.locator('label:has-text("Patient must fast") input').first().isChecked().catch(() => false));
    await shot(page, 'R2-provider-reorder-form');
    const saveBtn = page.locator('button:has-text("Record Order")').first();
    await saveBtn.click();
    await page.waitForTimeout(1800);
    let orders = await rowsOf('clinical_orders');
    const copy = orders.find(o => o.id !== source.id);
    check('a second order is placed under the provider', orders.length === 2 && copy && copy.orderingClinician.id === NP.id, orders.map(o => o.id));
    check('it records which order it copied', copy && copy.reorderOf && copy.reorderOf.orderId === source.id && copy.reorderOf.orderReference === source.orderReference, copy && copy.reorderOf);
    check('the copy carries the same tests and diagnosis', copy && JSON.stringify(copy.tests) === JSON.stringify(source.tests) && (copy.diagnosisCodes || []).includes('I10'), copy);
    check('the copy is its own order (new reference, no sends)', copy && copy.orderReference !== source.orderReference && !(copy.sends || []).length);
    await page.waitForTimeout(500);
    await page.locator(`button:has-text("${copy ? copy.orderReference : 'zzz'}")`).first().click().catch(() => {});
    await page.waitForTimeout(800);
    check('the new order shows "Reorder of"', await page.locator(`[data-reorder-of="${source.id}"]`).count() === 1);
    await shot(page, 'R3-provider-reorder-placed');
    allErrors.push(...errors.map(e => `provider: ${e}`));
    await page.close();

    // ── B. The coordinator reorders it into a draft ──
    console.log('\n── B. Coordinator: Reorder makes a draft to sign ──');
    ({ page, errors } = await openPage(browser, CC));
    await openChart(page, 'Orders');
    await openOrder(page, source.orderReference);
    check('the coordinator is offered Reorder too', await page.locator(`[data-reorder="${source.id}"]`).count() === 1);
    await page.locator(`[data-reorder="${source.id}"]`).click();
    await page.waitForTimeout(1200);
    body = await bodyText(page);
    check('the draft form opens with the copy', await page.locator(`[data-reorder-from="${source.id}"]`).count() === 1 && /Draft/.test(body), body.slice(0, 1500));
    const ctests = await page.locator('label:has-text("Tests / studies") textarea').first().inputValue().catch(() => '');
    check('the draft form has the tests filled in', /CBC with differential/.test(ctests), ctests);
    const sel = page.locator('label:has-text("Clinician To Sign") select').first();
    if (await sel.count()) await sel.selectOption(NP.id);
    await shot(page, 'R4-coordinator-reorder-draft');
    const before = (await rowsOf('clinical_orders')).length;
    await page.locator('button:has-text("Save Draft For Signature")').first().click();
    await page.waitForTimeout(1500);
    const drafts = await rowsOf('draft_orders');
    const newDraft = drafts.find(x => x.id !== d.body.draft.id);
    check('a draft waits for the provider', newDraft && newDraft.status === 'awaiting_signature' && newDraft.signer.id === NP.id, drafts.map(x => x.status));
    check('the draft remembers the source order', newDraft && newDraft.payload && newDraft.payload.reorderOf === source.id, newDraft && newDraft.payload);
    check('no order was placed by the coordinator', (await rowsOf('clinical_orders')).length === before);
    await shot(page, 'R5-coordinator-draft-saved');
    allErrors.push(...errors.map(e => `coordinator: ${e}`));
    await page.close();

    // ── C. The provider signs it; the order says what it copied ──
    const signed = await call('POST', `/api/clinical/draft-orders/${newDraft && newDraft.id}/sign`, tok(NP), { attest: true });
    orders = await rowsOf('clinical_orders');
    const third = orders[orders.length - 1];
    check('signing the drafted reorder places it with reorderOf', signed.status === 200 && orders.length === before + 1 && third.reorderOf && third.reorderOf.orderId === source.id, third && third.reorderOf);

    // ── D. An RN is not offered Reorder ──
    console.log('\n── D. RN: no Reorder ──');
    ({ page, errors } = await openPage(browser, RN));
    await openChart(page, 'Orders');
    await openOrder(page, source.orderReference);
    check('an RN sees no Reorder button', await page.locator('[data-reorder]').count() === 0);
    const rn = await call('GET', `/api/clinical/orders/${source.id}/as-reorder`, tok(RN));
    check('and the route refuses an RN', rn.status === 403, rn);
    allErrors.push(...errors.map(e => `rn: ${e}`));
    await page.close();
  } catch (e) {
    fail++; console.log(`  ❌ scenario threw: ${e.message.split('\n').slice(0, 3).join(' / ')}`);
    for (const pg of browser.contexts().flatMap(c => c.pages())) {
      await pg.screenshot({ path: path.join(SHOTS, 'ERROR.png'), fullPage: true }).catch(() => {});
      console.log((await pg.locator('body').innerText().catch(() => '')).slice(0, 1500));
    }
  }
  check('no page errors', allErrors.length === 0, allErrors.join(' | '));
  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed. Screenshots: ${SHOTS}`);
  process.exit(fail ? 1 : 0);
})();
