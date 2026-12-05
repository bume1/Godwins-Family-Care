#!/usr/bin/env node
/**
 * Draft orders, prescription requests, prepared reconciliation and results
 * shared with the patient, as the care coordinator and a clinician — over
 * real HTTP (owner, 2026-12-03: Dr. Eldeeb, Clinical Care Coordinator).
 *
 * Runs the REAL server and the REAL routes. Stubbed: the KV store and the
 * OpenEMR transport (not reachable from a build sandbox), which records every
 * call so the checks can prove what did and did not reach "OpenEMR". Every
 * assertion reads back what was stored, never a status code alone.
 *
 *   node scripts/verify_draft_orders.js
 */
process.env.PORT = process.env.PORT || '4614';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'draft-orders-render-secret';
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
const SHOTS = process.env.GFC_SHOTS || path.join(os.tmpdir(), 'draft-orders-shots');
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

(async () => {
  STORE.set('users', [ADMIN, NP, NP2, RN, CC, PT, MC, OTHER]);
  STORE.set('clinical_settings', { iprescribeLicenseHolderId: NP.id });
  require(path.join(__dirname, '..', 'server.js'));
  await new Promise(r => setTimeout(r, 3000));
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
  const allErrors = [];
  try {
    // ── A. The coordinator drafts a lab order on the page ──
    console.log('\n── A. The coordinator drafts a lab order ──');
    let { page, errors } = await openPage(browser, CC);
    await openChart(page, 'Orders');
    let body = await bodyText(page);
    check('the Orders tab shows a Draft Orders card', /Draft Orders/.test(body), body.slice(0, 800));
    check('it says nothing is sent until the clinician signs', /Nothing is sent, faxed or filed until they sign/.test(body));
    check('the coordinator is offered no direct "+ New Order"', await page.locator('button:has-text("New Order")').filter({ hasNotText: 'Draft' }).count() === 0);
    await page.locator('button:has-text("+ New Draft Order")').first().click();
    await page.waitForTimeout(300);
    const signerOpts = await page.locator('label:has-text("Clinician To Sign") select option').allInnerTexts().catch(() => []);
    const signerSel = page.locator('label:has-text("Clinician To Sign") select').first();
    check('with two care-team providers, nobody is pre-chosen', await signerSel.inputValue() === '');
    check('the sign-off list names only the clinicians who can order', signerOpts.some(t => /Nina Provider/.test(t)) && signerOpts.some(t => /Cover Provider/.test(t)) && !signerOpts.some(t => /Nurse|Admin/.test(t)), signerOpts);
    await signerSel.selectOption(NP.id);
    await page.locator('label:has-text("Tests / studies") textarea').first().fill('CBC with differential\nCMP');
    await page.locator('button:has-text("+ Add Diagnosis")').first().click();
    await page.waitForTimeout(200);
    await page.locator('input[placeholder^="Search code or description"]').first().fill('I10');
    await page.waitForTimeout(900);
    await page.locator('button:has-text("I10")').last().click();
    await page.waitForTimeout(200);
    await page.locator('label:has-text("Note To The Clinician") input').first().fill('Patient asked on today\'s call');
    await shot(page, 'A1-coordinator-new-draft');
    await page.locator('button:has-text("Save Draft For Signature")').first().click();
    await page.waitForTimeout(1200);
    body = await bodyText(page);
    const drafts = await rowsOf('draft_orders');
    check('the draft is stored, waiting on the chosen clinician', drafts.length === 1 && drafts[0].status === 'awaiting_signature' && drafts[0].signer.id === NP.id, drafts);
    check('it shows on the page as awaiting signature', /Awaiting signature/.test(body) && /Lab: CBC with differential, CMP/.test(body), body.slice(0, 1500));
    check('no order was placed', (await rowsOf('clinical_orders')).length === 0);
    check('the coordinator is not offered Review & Sign', await page.locator('button:has-text("Review & Sign")').count() === 0);
    await shot(page, 'A2-coordinator-draft-waiting');
    allErrors.push(...errors.map(e => `coordinator: ${e}`));
    await page.close();

    // ── B. The clinician returns it, the coordinator resubmits, the clinician signs ──
    console.log('\n── B. The clinician reviews it ──');
    ({ page, errors } = await openPage(browser, NP, '#inbox'));
    await page.waitForTimeout(800);
    body = await bodyText(page);
    check('it is in the clinician\'s inbox', /Lab: CBC with differential, CMP/.test(body), body.slice(0, 1500));
    await shot(page, 'B1-clinician-inbox');
    await openChart(page, 'Orders');
    await page.locator('button:has-text("Review & Sign")').first().click();
    await page.waitForTimeout(200);
    check('Sign Order waits for the attestation', await page.locator('button:has-text("Sign Order")').first().isDisabled());
    await page.locator('button:has-text("Return To Coordinator")').first().click();
    await page.waitForTimeout(200);
    check('Return With Note waits for a reason', await page.locator('button:has-text("Return With Note")').first().isDisabled());
    await page.locator('label:has-text("What needs to change") input').first().fill('Add a lipid panel');
    await shot(page, 'B2-clinician-return');
    await page.locator('button:has-text("Return With Note")').first().click();
    await page.waitForTimeout(1000);
    check('the draft is returned with the note', (await rowsOf('draft_orders'))[0].status === 'returned');
    allErrors.push(...errors.map(e => `clinician: ${e}`));
    await page.close();

    ({ page, errors } = await openPage(browser, CC));
    await openChart(page, 'Orders');
    body = await bodyText(page);
    check('the coordinator sees why it came back', /Returned by Nina Provider/.test(body) && /Add a lipid panel/.test(body), body.slice(0, 1500));
    await page.locator('button:has-text("Edit & Resubmit")').first().click();
    await page.waitForTimeout(300);
    await page.locator('label:has-text("Tests / studies") textarea').first().fill('CBC with differential\nCMP\nLipid panel');
    await page.locator('button:has-text("Resubmit For Signature")').first().click();
    await page.waitForTimeout(1200);
    const resub = (await rowsOf('draft_orders'))[0];
    check('the resubmitted draft waits again, with the lipid panel', resub.status === 'awaiting_signature' && /Lipid panel/.test(resub.summary), resub);
    await shot(page, 'B3-coordinator-resubmitted');
    allErrors.push(...errors.map(e => `coordinator: ${e}`));
    await page.close();

    ({ page, errors } = await openPage(browser, NP));
    await openChart(page, 'Orders');
    await page.locator('button:has-text("Review & Sign")').first().click();
    await page.waitForTimeout(200);
    await page.locator('text=I have reviewed this order and sign it').first().click();
    await shot(page, 'B4-clinician-sign');
    await page.locator('button:has-text("Sign Order")').first().click();
    await page.waitForTimeout(1500);
    const signedDraft = (await rowsOf('draft_orders'))[0];
    const orders = await rowsOf('clinical_orders');
    check('signing places one order under the clinician', signedDraft.status === 'signed' && orders.length === 1 && orders[0].orderingClinician.id === NP.id, { signedDraft: signedDraft.status, orders: orders.length });
    body = await bodyText(page);
    check('the page shows the placed order', new RegExp(orders[0] && orders[0].orderReference || 'GFC-ORD').test(body), body.slice(0, 2000));
    await shot(page, 'B5-clinician-signed');
    allErrors.push(...errors.map(e => `clinician: ${e}`));
    await page.close();

    // ── C. MedRec: prepared by the coordinator, confirmed by the clinician ──
    console.log('\n── C. Medication reconciliation ──');
    ({ page, errors } = await openPage(browser, CC));
    await openChart(page, 'Medications');
    body = await bodyText(page);
    const prepBtn = page.locator('button:has-text("Save For Clinician Review")').first();
    check('the coordinator gets Save For Clinician Review, not Save to OpenEMR', await prepBtn.count() === 1 && await page.locator('button:has-text("Save to OpenEMR")').count() === 0, body.slice(0, 2000));
    await shot(page, 'C1-coordinator-medrec');
    if (await prepBtn.count()) {
      await prepBtn.click();
      await page.waitForTimeout(1200);
    }
    const prepared = ((await rowsOf('users')).find(u => u.id === PT.id) || {}).medRecPrepared;
    check('the prepared reconciliation is stored for review, by him', !!prepared && prepared.preparedBy.id === CC.id && (prepared.decisions || []).length >= 2, prepared);
    check('nothing went to OpenEMR from the coordinator', !EMR.some(c => c.by === CC.id && /^(add|create|post|update)/.test(c.method)), EMR.filter(c => c.by === CC.id).map(c => c.method));
    await shot(page, 'C2-coordinator-medrec-prepared');
    allErrors.push(...errors.map(e => `coordinator: ${e}`));
    await page.close();

    ({ page, errors } = await openPage(browser, NP));
    await openChart(page, 'Medications');
    body = await bodyText(page);
    check('the clinician sees it prepared and confirms it', await page.locator('button:has-text("Confirm And Save To OpenEMR")').count() === 1, body.slice(0, 2000));
    await shot(page, 'C3-clinician-medrec-confirm');
    allErrors.push(...errors.map(e => `clinician: ${e}`));
    await page.close();

    // ── D. A reviewed result is shared by the coordinator ──
    console.log('\n── D. Sharing a reviewed result ──');
    const now = new Date().toISOString();
    STORE.set('clinical_results', [
      { id: 'res-1', clientId: PT.id, orderId: orders[0] && orders[0].id, kind: 'lab', summary: 'CBC with differential', interpretation: 'normal',
        receivedAt: now, filedAt: now, acknowledgedAt: now, acknowledgedBy: { id: NP.id, name: NP.name }, routedTo: { id: NP.id, name: NP.name } },
      { id: 'res-2', clientId: PT.id, kind: 'lab', summary: 'Lipid panel', interpretation: 'abnormal', receivedAt: now, filedAt: now, routedTo: { id: NP.id, name: NP.name } }
    ]);
    ({ page, errors } = await openPage(browser, CC));
    await openChart(page, 'Results');
    body = await bodyText(page);
    check('the Results table has a Shared With Patient column', /Shared with patient/i.test(body), body.slice(0, 2000));
    check('an unreviewed result reads After review, with no button', /After review/.test(body));
    const shareBtn = page.locator('[data-result-share="res-1"]:visible button:has-text("Record Shared")');
    check('a reviewed result offers Record Shared', await shareBtn.count() === 1);
    check('the unreviewed one does not', await page.locator('[data-result-share="res-2"]:visible button').count() === 0);
    if (await shareBtn.count()) {
      await shareBtn.click();
      await page.waitForTimeout(200);
      body = await bodyText(page);
      check('a coordinator sees no disclaimer line (Super Admin only, owner 2026-12-05)', !/No clinical advice/.test(body));
      await page.locator('[data-result-share="res-1"]:visible input').fill('Told her the CBC was normal per Nina');
      await shot(page, 'D1-coordinator-share-result');
      await page.locator('[data-result-share="res-1"]:visible button:has-text("Save")').click();
      await page.waitForTimeout(1000);
    }
    const res1 = (await rowsOf('clinical_results')).find(r => r.id === 'res-1') || {};
    check('the share is recorded with who and how', (res1.sharedWithPatient || []).length === 1 && res1.sharedWithPatient[0].by.id === CC.id && res1.sharedWithPatient[0].method === 'phone', res1.sharedWithPatient);
    body = await bodyText(page);
    check('the row now reads who shared it', /Care Coordinator \(TEST\)/.test(body));
    await shot(page, 'D2-coordinator-shared');
    allErrors.push(...errors.map(e => `coordinator: ${e}`));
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
