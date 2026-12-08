#!/usr/bin/env node
/**
 * New Order from the chart — HTTP round trip (2026-11-09).
 *
 * Owner: "we need to be able to create orders like a standard practice." The
 * chart's Orders tab places an order without opening a visit first: it picks
 * an open draft, or the most recent SIGNED visit, where the order uses only
 * the diagnoses that visit was signed with and is written onto the note as an
 * addendum. Plus: one order per submit key, and OpenEMR failures that say
 * what they are.
 *
 * Drives the REAL server and the REAL routes, and reads the STORED rows back.
 * Stubbed: the KV store and the OpenEMR transport. Encounters are seeded as
 * the app's own records (a draft, two signed visits, a deleted one), because
 * signing one end to end is the note probe's job, not this one's.
 *
 *   node scripts/verify_new_order.js
 */
process.env.PORT = process.env.PORT || '4613';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'new-order-verification-secret';
process.env.MFA_ENFORCE = 'false';
process.env.DATA_STORE = 'kv';

const path = require('path');
const Module = require('module');
const bcrypt = require('bcryptjs');

const STORE = new Map();
class MemDb {
  async get(k) { return STORE.has(k) ? JSON.parse(JSON.stringify(STORE.get(k))) : null; }
  async set(k, v) { STORE.set(k, JSON.parse(JSON.stringify(v))); return true; }
  async delete(k) { STORE.delete(k); return true; }
  async list(p) { return [...STORE.keys()].filter(k => !p || k.startsWith(p)); }
  async empty() { STORE.clear(); return true; }
}
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (r, ...rest) {
  if (r === '@replit/database') return '__memdb__';
  return realResolve.call(this, r, ...rest);
};
require.cache['__memdb__'] = { id: '__memdb__', filename: '__memdb__', loaded: true, exports: MemDb };
const rows = (k) => STORE.get(k) || [];

// ---- a fake OpenEMR ---------------------------------------------------------
const EMR = { seq: 500, orders: [], charges: [], documents: [], soap: new Map(), encounters: [] };
const openemr = require(path.join(__dirname, '..', 'openemr.js'));
openemr.isConfigured = () => true;
openemr.forActor = () => new Proxy({}, {
  get(_t, prop) {
    switch (prop) {
      // An encounter the app has never seen is read from OpenEMR with the
      // clinician's own sign-in. Here that sign-in has lapsed.
      case 'getEncounterRow': return async () => {
        const e = new Error('Sign in to OpenEMR to continue.'); e.code = 'EMR_NOT_CONNECTED'; e.status = 409; throw e;
      };
      // A slow filing, so a double click lands while the first save is running.
      // Opening an encounter. One patient's sign-in has lapsed.
      case 'createEncounter': return async (puuid, fields) => {
        if (puuid === 'uuid-lapsed') { const e = new Error('Sign in to OpenEMR to continue.'); e.code = 'EMR_NOT_CONNECTED'; e.status = 409; throw e; }
        const eid = String(++EMR.seq); EMR.encounters.push({ puuid, eid, euuid: `enc-${eid}`, ...fields }); return { euuid: `enc-${eid}`, eid };
      };
      // A title rewrite lands on the stored encounter, as OpenEMR's PUT would.
      case 'updateEncounter': return async (puuid, euuid, fields) => {
        const e = EMR.encounters.find(x => x.euuid === euuid); if (!e) throw new Error('no such encounter');
        Object.assign(e, fields); return e;
      };
      // The coding queue degrades to the app's own records.
      case 'getAllEncounters': return async () => { throw new Error('FHIR encounter feed not stubbed'); };
      case 'postOrder': return async (puuid, euuid, payload) => { await new Promise(r => setTimeout(r, 300)); const id = String(++EMR.seq); EMR.orders.push({ id, euuid, payload }); return { procedure_order_id: id }; };
      case 'postCharge': return async (puuid, euuid, p) => { EMR.charges.push({ euuid, ...p }); return { id: String(++EMR.seq) }; };
      case 'addSoapNote': return async (puuid, euuid, note) => { const sid = String(++EMR.seq); EMR.soap.set(sid, { id: sid, euuid, ...note }); return { sid }; };
      case 'updateSoapNote': return async (puuid, euuid, sid, note) => { EMR.soap.set(String(sid), { id: String(sid), euuid, ...note }); return {}; };
      case 'getSoapNote': return async (puuid, euuid, sid) => EMR.soap.get(String(sid)) || null;
      case 'uploadPatientDocument': return async (puuid, fileName, buffer) => { EMR.documents.push({ fileName, bytes: buffer.length }); return true; };
      default:
        if (/^get/.test(String(prop))) return async () => [];
        return async () => { throw new Error(`openemr.${String(prop)} not stubbed`); };
    }
  }
});

// ---- the world -------------------------------------------------------------
const config = require(path.join(__dirname, '..', 'config.js'));
const BASE = `http://127.0.0.1:${process.env.PORT}`;
const PW = 'Probe12345!';
let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n}${d !== undefined ? ` — ${typeof d === 'string' ? d : JSON.stringify(d).slice(0, 400)}` : ''}`); } };
const call = async (m, u, t, b) => {
  const r = await fetch(`${BASE}${u}`, { method: m, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: b ? JSON.stringify(b) : undefined });
  let j = null; try { j = await r.json(); } catch (_) {}
  return { status: r.status, body: j };
};
const login = async (email) => { const r = await call('POST', '/api/auth/login', null, { email, password: PW }); return r.body && r.body.token; };

const staff = (id, name, clinicalRole, extra = {}) => ({
  id, name: `${name} (TEST DATA)`, email: `${id}@example.test`, role: 'user', clinicalRole,
  hasClinicalAccess: clinicalRole !== 'readOnly', npi: clinicalRole === 'provider' ? '1234567893' : null,
  openEmrProviderId: clinicalRole === 'provider' ? '7' : null, accountStatus: 'active', ...extra
});
const FNP = staff('fnp_1', 'Bethel Godwins', 'provider', { prescriberCredential: 'NP' });
const FNP2 = staff('fnp_2', 'Second Provider', 'provider');
const RN = staff('rn_1', 'Ruth Nolan', 'rn');
const COORD = staff('coord_1', 'Cora Dent', 'coordinator');
const ADMIN = { id: 'admin_1', name: 'Office Admin (TEST DATA)', email: 'admin_1@example.test', role: 'admin', accountStatus: 'active' };
const VIEW = { id: 'view_1', name: 'Vera Hill (TEST DATA)', email: 'view_1@example.test', role: 'user', isManager: true, hasClinicalAccess: false,
  clinicalRole: 'readOnly', accountType: 'manager', managerClinicalAccess: 'view', accountStatus: 'active' };
const PATIENT = {
  id: 'c_order', role: config.ROLES.CLIENT, email: 'c_order@example.test', name: 'Order Probe Patient (TEST DATA)',
  slug: 'order-probe', serviceLine: 'IHPC', enrollmentStatus: 'enrolled', openEmrPatientId: 'uuid-order-patient',
  openEmrFacilityId: '5', intake: { dob: '1948-03-11' }
};
const BARE = { ...PATIENT, id: 'c_bare', email: 'c_bare@example.test', slug: 'order-bare', openEmrPatientId: 'uuid-bare' };
const RC = { ...PATIENT, id: 'c_rc', email: 'c_rc@example.test', slug: 'order-rc', openEmrPatientId: 'uuid-rc' };
const LAPSED = { ...PATIENT, id: 'c_lapsed', email: 'c_lapsed@example.test', slug: 'order-lapsed', openEmrPatientId: 'uuid-lapsed' };
const TODAY = require(path.join(__dirname, '..', 'public', 'gfc-time.js')).zonedParts(new Date()).isoDate;

const visit = { appointmentType: 'pc_follow_up', modality: 'in_person', location: 'home' };
const billing = (euuid, date, dx, extra = {}) => ({
  id: `b-${euuid}`, clientId: PATIENT.id, puuid: PATIENT.openEmrPatientId, encounterUuid: euuid, encounterEid: euuid.replace(/\D/g, ''),
  reason: `Visit ${euuid}`, date, visit, diagnoses: dx.map(code => ({ code, description: `${code} (TEST)` })),
  services: [{ code: '99349', dxLinks: [dx[0]] }], renderingProvider: { id: FNP.id, name: FNP.name },
  codingStatus: 'coded', narrativeNoteSid: null, structuredNoteSid: null, createdAt: `${date}T15:00:00Z`, updatedAt: `${date}T15:00:00Z`, ...extra
});
const attest = (euuid, signedAt, codes) => ({
  id: `att-${euuid}`, clientId: PATIENT.id, encounterUuid: euuid, signedAt,
  signedBy: { id: FNP.id, name: FNP.name }, diagnosisCodes: codes, serviceCodes: ['99349']
});

(async () => {
  const hash = await bcrypt.hash(PW, 4);
  STORE.set('users', require('./lib/probeCareTeams').withCareTeams([PATIENT, BARE, RC, LAPSED, FNP, FNP2, RN, VIEW, COORD, ADMIN].map(u => ({ ...u, password: hash }))));
  STORE.set('gfc_payer_credentialing', { billing_npi_used: '1234567893', billing_provider_name: 'GFC' });
  STORE.set('encounter_billing', [
    billing('enc-draft', '2026-11-05', ['I10']),
    billing('enc-old', '2026-10-01', ['I10']),
    // Signed with I10 only; E11.9 sits on the record (billing's later view)
    // but was not what the clinician attested to.
    billing('enc-latest', '2026-11-01', ['I10', 'E11.9']),
    billing('enc-deleted', '2026-11-07', ['I10'], { noteStatus: 'voided' })
  ]);
  STORE.set('encounter_attestations', [
    attest('enc-old', '2026-10-01T16:00:00Z', ['I10']),
    attest('enc-latest', '2026-11-01T16:00:00Z', ['I10'])
  ]);

  require(path.join(__dirname, '..', 'server.js'));
  await new Promise(r => setTimeout(r, 3000));
  const tok = {};
  for (const [k, u] of Object.entries({ fnp: FNP, fnp2: FNP2, rn: RN, view: VIEW, coord: COORD, admin: ADMIN })) tok[k] = await login(u.email);
  if (!tok.fnp || !tok.rn || !tok.view || !tok.fnp2) { console.log('LOGIN FAILED', tok); process.exit(1); }
  const P = `/api/clinical/patients/${PATIENT.id}`;
  const lab = (key, extra = {}) => ({ orderType: 'lab', tests: ['CBC'], priority: 'routine', diagnosisCodes: ['I10'], notes: 'Secret clinical note', idempotencyKey: key, ...extra });
  const billingRow = (e) => rows('encounter_billing').find(r => r.encounterUuid === e);

  console.log('\n── 1. The Orders tab is told where an order can go ──');
  let r = await call('GET', `${P}/orders`, tok.fnp);
  const pl = r.body && r.body.placement;
  check('the orders list carries a placement block', r.status === 200 && !!pl, r.body);
  check('a provider may place orders', pl && pl.canPlace === true);
  check('the draft comes first and is the default', pl && pl.targets[0].encounterUuid === 'enc-draft' && pl.defaultEncounterUuid === 'enc-draft', pl && pl.targets);
  check('only the LATEST signed visit is offered, after the drafts', pl && pl.targets.length === 2 && pl.targets[1].encounterUuid === 'enc-latest' && pl.targets[1].afterSigning === true, pl && pl.targets);
  check('a deleted visit is never offered', pl && !pl.targets.some(t => t.encounterUuid === 'enc-deleted'));
  check('the signed visit offers only the diagnoses it was signed with', pl && JSON.stringify(pl.targets[1].diagnoses.map(d => d.code)) === '["I10"]', pl && pl.targets[1]);
  check('the visit is named by its type', pl && pl.targets[0].visitLabel === 'Follow-up', pl && pl.targets[0]);
  r = await call('GET', `${P}/orders`, tok.view);
  check('a view-only manager reads the list and may not place', r.status === 200 && r.body.placement && r.body.placement.canPlace === false, r.body && r.body.placement);
  r = await call('GET', `${P}/orders`, tok.rn);
  check('an RN may place (a referral to the team, or under a protocol)', r.status === 200 && r.body.placement.canPlace === true && r.body.placement.requireStandingOrder === true);
  r = await call('GET', `/api/clinical/patients/${BARE.id}/orders`, tok.fnp);
  check('a patient with no visit says so', r.status === 200 && r.body.placement.targets.length === 0 && r.body.placement.emptyReason === 'NO_VISITS', r.body && r.body.placement);

  console.log('\n── 2. One submit is one order ──');
  r = await call('POST', `${P}/encounters/enc-draft/orders`, tok.fnp, lab('key-1'));
  check('a lab order on the draft visit is recorded', r.status === 200 && r.body.order && r.body.order.orderType === 'lab', r.body);
  const firstId = r.body && r.body.order && r.body.order.id;
  check('the submit key never reaches the browser', r.body && r.body.order && !('idempotencyKey' in r.body.order));
  r = await call('POST', `${P}/encounters/enc-draft/orders`, tok.fnp, lab('key-1'));
  check('the same submit again returns the same order, marked duplicate', r.status === 200 && r.body.duplicate === true && r.body.order.id === firstId, r.body);
  check('only one order is stored and only one was filed in OpenEMR', rows('clinical_orders').filter(o => o.idempotencyKey && o.idempotencyKey.endsWith(':key-1')).length === 1 && EMR.orders.length === 1);
  r = await call('POST', `${P}/encounters/enc-draft/orders`, tok.fnp2, lab('key-1'));
  check('the same key from someone else is their own order', r.status === 200 && !r.body.duplicate && r.body.order.id !== firstId, r.body);
  const [c1, c2] = await Promise.all([
    call('POST', `${P}/encounters/enc-draft/orders`, tok.fnp, lab('key-dbl')),
    call('POST', `${P}/encounters/enc-draft/orders`, tok.fnp, lab('key-dbl'))
  ]);
  const codes = [c1, c2].map(x => x.status === 200 ? 'ok' : (x.body && x.body.code)).sort();
  check('a double click while the first save runs is refused, not saved twice', JSON.stringify(codes) === '["ORDER_IN_FLIGHT","ok"]', [c1.body, c2.body]);
  check('the double click stored one order', rows('clinical_orders').filter(o => o.idempotencyKey && o.idempotencyKey.endsWith(':key-dbl')).length === 1);
  r = await call('GET', `${P}/orders`, tok.fnp);
  check('the list never carries a submit key', r.status === 200 && !JSON.stringify(r.body.orders).includes('idempotencyKey'));

  console.log('\n── 3. An order on a signed visit is an addendum ──');
  const before = JSON.stringify({ dx: billingRow('enc-latest').diagnoses, svc: billingRow('enc-latest').services });
  r = await call('POST', `${P}/encounters/enc-latest/orders`, tok.fnp, lab('key-2'));
  check('without asking for it, a signed visit still refuses', r.status === 409 && r.body.code === 'ENCOUNTER_CLOSED', r.body);
  r = await call('POST', `${P}/encounters/enc-latest/orders`, tok.fnp, lab('key-3', { diagnosisCodes: ['E11.9'], afterSigning: true }));
  check('a diagnosis the visit was not signed with is refused', r.status === 400 && r.body.code === 'ORDER_DX_NOT_SIGNED', r.body);
  r = await call('POST', `${P}/encounters/enc-latest/orders`, tok.fnp, lab('key-4', { afterSigning: true }));
  check('an order on the latest signed visit is recorded', r.status === 200 && /addendum/.test(r.body.message || ''), r.body);
  const after = r.body && r.body.order;
  const ad = rows('encounter_addenda').filter(a => a.encounterUuid === 'enc-latest');
  check('exactly one addendum was written to that note', ad.length === 1, ad);
  check('the addendum names the order and points back at it', ad[0] && ad[0].source && ad[0].source.orderId === after.id && /CBC/.test(ad[0].text) && ad[0].text.includes(after.orderReference));
  check('the addendum carries no clinical note text (it reaches the portal)', ad[0] && !/Secret clinical note/.test(ad[0].text));
  check('the order is linked to its addendum', after && after.afterSigning && after.afterSigning.addendumId === ad[0].id);
  check('the signed visit\'s coding is untouched and nothing was charged', JSON.stringify({ dx: billingRow('enc-latest').diagnoses, svc: billingRow('enc-latest').services }) === before && EMR.charges.length === 0);
  r = await call('POST', `${P}/encounters/enc-latest/orders`, tok.fnp, lab('key-4', { afterSigning: true }));
  check('a retry returns the same order and writes no second addendum', r.status === 200 && r.body.duplicate === true && rows('encounter_addenda').filter(a => a.encounterUuid === 'enc-latest').length === 1, r.body);
  r = await call('POST', `${P}/encounters/enc-old/orders`, tok.fnp, lab('key-5', { afterSigning: true }));
  check('an OLDER signed visit is refused', r.status === 409 && r.body.code === 'ORDER_AFTER_SIGNING_NOT_LATEST', r.body);
  r = await call('POST', `${P}/encounters/enc-draft/orders`, tok.fnp, lab('key-6', { afterSigning: true }));
  check('asking for after-signing on an open draft is refused', r.status === 409 && r.body.code === 'ENCOUNTER_NOT_CLOSED', r.body);
  r = await call('POST', `${P}/encounters/enc-deleted/orders`, tok.fnp, lab('key-7'));
  check('a deleted visit takes no order', r.status === 409 && r.body.code === 'NOTE_VOIDED', r.body);
  check('none of the refusals stored anything', rows('clinical_orders').length === 4, rows('clinical_orders').length);

  console.log('\n── 4. The Addendum button still writes through the same writer ──');
  r = await call('POST', `${P}/encounters/enc-latest/addenda`, tok.fnp, { text: 'Patient called back; no change to the plan.' });
  check('a hand-written addendum is recorded', r.status === 200 && rows('encounter_addenda').filter(a => a.encounterUuid === 'enc-latest').length === 2, r.body);

  console.log('\n── 5. Failures say what they are ──');
  r = await call('POST', `/api/clinical/patients/nobody/encounters/enc-draft/orders`, tok.fnp, lab('key-8'));
  check('a missing patient answers with a code', r.status === 404 && r.body.code === 'CLIENT_NOT_FOUND', r.body);
  r = await call('POST', `${P}/encounters/enc-unknown/orders`, tok.fnp, lab('key-9'));
  check('a lapsed OpenEMR sign-in answers as itself, not as a server error', r.status === 409 && r.body.code === 'EMR_NOT_CONNECTED', r.body);
  r = await call('POST', `${P}/encounters/enc-draft/orders`, tok.fnp, lab('key-10'));
  check('the key is released after a refusal, so the next submit works', r.status === 200 && !r.body.duplicate, r.body);

  console.log('\n── 6. An orders-only visit, like a standard practice (2026-11-22) ──');
  const B = `/api/clinical/patients/${BARE.id}`;
  r = await call('GET', `${B}/orders`, tok.fnp);
  check('a patient with no visit is offered an orders-only visit', r.status === 200 && r.body.placement.canCreateOrdersOnly === true && r.body.placement.todaysOrdersOnly === null, r.body && r.body.placement);
  r = await call('POST', `${B}/encounters/orders-only`, tok.view);
  check('a view-only viewer cannot open one', r.status === 403, r.body);
  r = await call('POST', `${B}/encounters/orders-only`, tok.fnp);
  const oo = r.body && r.body.encounterUuid;
  check('it opens an encounter in OpenEMR for today', r.status === 200 && r.body.reused === false && EMR.encounters.some(e => e.euuid === oo && e.date === TODAY && /^Orders only/.test(e.reason)), r.body);
  const ooRec = () => rows('encounter_billing').find(x => x.encounterUuid === oo);
  check('the app records it as an orders-only visit with no note', ooRec() && ooRec().ordersOnly === true && !ooRec().note && ooRec().date === TODAY, ooRec());
  r = await call('POST', `${B}/encounters/orders-only`, tok.fnp);
  check('asking again the same day reuses it', r.status === 200 && r.body.reused === true && r.body.encounterUuid === oo && rows('encounter_billing').filter(x => x.clientId === BARE.id).length === 1, r.body);
  r = await call('GET', `${B}/orders`, tok.fnp);
  const ooT = r.body && r.body.placement.targets.find(t => t.encounterUuid === oo);
  check('it is offered as "Orders only", and as today\'s', ooT && ooT.visitLabel === 'Orders only' && ooT.ordersOnly === true && r.body.placement.todaysOrdersOnly === oo, r.body && r.body.placement);
  r = await call('POST', `${B}/encounters/${oo}/orders`, tok.fnp, lab('key-oo', { diagnosisCodes: ['R05.9'], addDiagnoses: [{ code: 'R05.9', description: 'Cough, unspecified' }] }));
  check('an order is placed on it with a diagnosis picked in the order form', r.status === 200 && r.body.order && JSON.stringify(r.body.order.diagnosisCodes) === '["R05.9"]', r.body);
  check('the picked diagnosis is now on the visit, as its primary', ooRec().diagnoses.length === 1 && ooRec().diagnoses[0].code === 'R05.9' && ooRec().diagnoses[0].primary === true, ooRec().diagnoses);
  r = await call('GET', '/api/clinical/inbox', tok.fnp);
  check('it never asks to be signed as a note', r.status === 200 && !(r.body.items || []).some(i => i.encounterUuid === oo && i.kind === 'encounter_unsigned'), (r.body.items || []).map(i => [i.kind, i.encounterUuid]));
  check('it asks for its orders to be signed, from the clinician who opened it', (r.body.items || []).some(i => i.encounterUuid === oo && i.kind === 'orders_only_unsigned' && i.actionable === true), (r.body.items || []).map(i => [i.kind, i.encounterUuid]));
  r = await call('GET', '/api/clinical/encounters/queue?state=open', tok.fnp);
  check('it is not in the open coding queue', r.status === 200 && !(r.body.encounters || r.body.rows || []).some(x => x.encounterUuid === oo) && (r.body.encounters || r.body.rows || []).some(x => x.encounterUuid === 'enc-draft'), r.body && Object.keys(r.body));
  r = await call('GET', '/api/clinical/encounters/queue?state=all', tok.fnp);
  check('it still lists under All', r.status === 200 && (r.body.encounters || r.body.rows || []).some(x => x.encounterUuid === oo));
  r = await call('POST', `/api/clinical/patients/${LAPSED.id}/encounters/orders-only`, tok.fnp);
  check('a lapsed OpenEMR sign-in says so', r.status === 409 && r.body.code === 'EMR_NOT_CONNECTED', r.body);

  console.log('\n── 7. A diagnosis added with an order is added, never a replacement ──');
  const draftBefore = JSON.parse(JSON.stringify(billingRow('enc-draft')));
  r = await call('POST', `${P}/encounters/enc-draft/orders`, tok.fnp, lab('key-bad-dx', { diagnosisCodes: ['I10'], addDiagnoses: [{ code: 'NOTACODE' }] }));
  check('a malformed code is refused and nothing changes', r.status === 400 && r.body.code === 'DX_BAD_CODE' && JSON.stringify(billingRow('enc-draft').diagnoses) === JSON.stringify(draftBefore.diagnoses), r.body);
  r = await call('POST', `${P}/encounters/enc-draft/orders`, tok.fnp, lab('key-add-dx', { diagnosisCodes: ['E11.9'], addDiagnoses: [{ code: 'E11.9', description: 'Type 2 diabetes' }] }));
  const after2 = billingRow('enc-draft');
  check('the new code is appended after the existing one', r.status === 200 && JSON.stringify(after2.diagnoses.map(d => d.code)) === '["I10","E11.9"]', after2.diagnoses);
  check('the existing primary and the services are untouched', after2.diagnoses[0].primary === true && after2.diagnoses[1].primary === false && JSON.stringify(after2.services) === JSON.stringify(draftBefore.services));
  check('the rendering clinician is not rewritten', JSON.stringify(after2.renderingProvider) === JSON.stringify(draftBefore.renderingProvider));
  r = await call('POST', `${P}/encounters/enc-latest/orders`, tok.fnp, lab('key-signed-dx', { afterSigning: true, diagnosisCodes: ['I10'], addDiagnoses: [{ code: 'R05.9' }] }));
  check('a signed visit takes no new diagnosis', r.status === 400 && r.body.code === 'ORDER_DX_NOT_SIGNED' && !billingRow('enc-latest').diagnoses.some(d => d.code === 'R05.9'), r.body);

  console.log('\n── 8. Signing an orders-only visit closes it (2026-11-30) ──');
  r = await call('GET', `${B}/orders`, tok.fnp);
  check('the Orders tab says who may sign orders', r.status === 200 && r.body.placement.canSignOrdersOnly === true && JSON.stringify(r.body.placement.ordersOnlySigned) === '[]', r.body && r.body.placement);
  r = await call('POST', `${B}/encounters/${oo}/sign-orders`, tok.coord, { attest: true });
  check('a care coordinator cannot sign orders', r.status === 403 && ['ORDERS_SIGN_NOT_PERMITTED', 'CLINICAL_ONLY'].includes(r.body.code), r.body);
  r = await call('POST', `${B}/encounters/${oo}/sign-orders`, tok.rn, {});
  check('signing needs the statement ticked', r.status === 400 && r.body.code === 'SIGN_NO_ATTEST', r.body);
  r = await call('POST', `${P}/encounters/enc-draft/sign-orders`, tok.fnp, { attest: true });
  check('a normal visit is not signed this way', r.status === 409 && r.body.code === 'ORDERS_ONLY_NOT_APPLICABLE', r.body);
  const chargesBefore = EMR.charges.length;
  r = await call('POST', `${B}/encounters/${oo}/sign-orders`, tok.rn, { attest: true });
  check('an RN signs the orders', r.status === 200 && r.body.state === 'signed' && r.body.billingStatus === 'no_charge', r.body);
  const att = rows('encounter_attestations').find(a => a.encounterUuid === oo);
  check('the signature is stored as an orders-only, non-billable attestation', att && att.ordersOnly === true && att.billable === false && att.signedBy.id === RN.id && att.orderReferences.length === 1, att);
  check('the visit is closed as No Charge and nothing was charged', ooRec().billingStatus === 'no_charge' && ooRec().noteStatus === 'signed' && EMR.charges.length === chargesBefore, ooRec());
  check('OpenEMR carries the signature in the structured note', [...EMR.soap.values()].some(n => n.euuid === oo && /orders only \(not a billing signature\)/.test(JSON.stringify(n))));
  check('nothing was published to the patient portal', !rows('patient_published_visits').some(v => v.encounterUuid === oo));
  r = await call('POST', `${B}/encounters/${oo}/sign-orders`, tok.fnp, { attest: true });
  check('signing twice is refused', r.status === 409 && r.body.code === 'ENCOUNTER_CLOSED', r.body);
  r = await call('GET', '/api/clinical/inbox', tok.fnp);
  check('the inbox stops asking', r.status === 200 && !(r.body.items || []).some(i => i.encounterUuid === oo), (r.body.items || []).map(i => [i.kind, i.encounterUuid]));
  r = await call('GET', '/api/clinical/encounters/queue?state=awaiting_billing', tok.fnp);
  check('it never waits in Awaiting Billing', r.status === 200 && !(r.body.encounters || []).some(x => x.encounterUuid === oo));
  r = await call('POST', `${B}/encounters/${oo}/note/void`, tok.fnp, { reason: 'Mistake' });
  check('a signed orders-only visit cannot be deleted', r.status === 409 && r.body.code === 'ENCOUNTER_CLOSED', r.body);
  r = await call('POST', `${B}/encounters/${oo}/orders`, tok.fnp, lab('key-after-oo', { diagnosisCodes: ['R05.9'] }));
  check('it takes no more orders', r.status === 409 && r.body.code === 'ENCOUNTER_CLOSED', r.body);
  const ooOrder = rows('clinical_orders').find(o => o.encounterUuid === oo);
  r = await call('POST', `/api/clinical/orders/${ooOrder.id}/notes`, tok.fnp, { text: 'Lab called, draw tomorrow.' });
  check('its order still takes a note after signing', r.status === 200, r.body);
  r = await call('GET', `${B}/orders`, tok.fnp);
  check('the Orders tab lists it as signed and offers a fresh orders-only visit today', r.status === 200 && r.body.placement.ordersOnlySigned.some(v => v.encounterUuid === oo && v.signedByName === RN.name) && r.body.placement.todaysOrdersOnly === null && !r.body.placement.targets.some(t => t.encounterUuid === oo), r.body && r.body.placement);
  r = await call('POST', `${B}/encounters/orders-only`, tok.fnp);
  const oo2 = r.body && r.body.encounterUuid;
  check('a second order today opens a second orders-only visit', r.status === 200 && r.body.reused === false && oo2 && oo2 !== oo, r.body);
  r = await call('POST', `${B}/encounters/${oo2}/sign-orders`, tok.fnp, { attest: true });
  check('an empty orders-only visit is not signed (delete it instead)', r.status === 409 && r.body.code === 'ORDERS_ONLY_NOTHING_TO_SIGN', r.body);
  r = await call('GET', '/api/clinical/inbox', tok.fnp);
  check('an empty one waits on nobody', !(r.body.items || []).some(i => i.encounterUuid === oo2));
  // The last REAL signed visit keeps the after-signing slot on a chart that
  // also has a signed orders-only visit.
  STORE.set('encounter_billing', [...rows('encounter_billing'), { ...billing('enc-oo-signed', '2026-11-03', ['I10']), ordersOnly: true, services: [] }]);
  STORE.set('encounter_attestations', [...rows('encounter_attestations'), { ...attest('enc-oo-signed', '2026-11-03T16:00:00Z', ['I10']), ordersOnly: true }]);
  r = await call('GET', `${P}/orders`, tok.fnp);
  const sl = r.body && r.body.placement.targets.filter(t => t.afterSigning);
  check('the latest REAL signed visit keeps the after-signing slot', sl && sl.length === 1 && sl[0].encounterUuid === 'enc-latest', sl);

  console.log('\n── 9. The rendering clinician on an unsigned visit (2026-12-08) ──');
  const RCP = `/api/clinical/patients/${RC.id}`;
  r = await call('POST', `${RCP}/encounters/orders-only`, tok.admin);
  const rc = r.body && r.body.encounterUuid;
  const rcRec = () => rows('encounter_billing').find(x => x.encounterUuid === rc);
  check('the office opens an orders-only visit', r.status === 200 && rc && rcRec().renderingProvider.id === ADMIN.id, r.body);
  const rcTitle = () => (EMR.encounters.find(x => x.euuid === rc) || {}).reason || '';
  check('its OpenEMR title names the office opener at first', /^Orders only — Office Admin/.test(rcTitle()), rcTitle());
  r = await call('POST', `${RCP}/encounters/${rc}/orders`, tok.fnp, lab('key-rc-1', { diagnosisCodes: ['R05.9'], addDiagnoses: [{ code: 'R05.9', description: 'Cough' }] }));
  check('a provider places the orders and becomes the rendering clinician', r.status === 200 && rcRec().renderingProvider.id === FNP.id && rcRec().renderingProvider.npi === FNP.npi, rcRec().renderingProvider);
  check('and the title follows them, with their NPI', rcTitle() === `Orders only — ${FNP.name} (NPI ${FNP.npi})`, rcTitle());
  r = await call('POST', `${RCP}/encounters/${rc}/orders`, tok.fnp2, lab('key-rc-2', { diagnosisCodes: ['R05.9'] }));
  check('a second provider ordering does not take it over', r.status === 200 && rcRec().renderingProvider.id === FNP.id, rcRec().renderingProvider);
  r = await call('GET', `${RCP}/encounters/${rc}`, tok.admin);
  check('the encounter view offers the change, the care team first, licensed only', r.status === 200 && r.body.canChangeRendering === true &&
    r.body.renderingOptions.some(o => o.id === FNP.id) && !r.body.renderingOptions.some(o => o.id === RN.id || o.id === ADMIN.id), r.body && r.body.renderingOptions);
  check('its orders carry their (unsigned) signature, so Send and Mark Faxed stay hidden', (r.body.orders || []).length === 2 && r.body.orders.every(o => o.signature && o.signature.signed === false), (r.body.orders || []).map(o => o.signature));
  r = await call('PUT', `${RCP}/encounters/${rc}/rendering-clinician`, tok.admin, { userId: RN.id });
  check('an RN cannot be named', r.status === 400 && r.body.code === 'RENDERING_NOT_LICENSED' && rcRec().renderingProvider.id === FNP.id, r.body);
  r = await call('PUT', `${RCP}/encounters/${rc}/rendering-clinician`, tok.view, { userId: FNP2.id });
  check('a view-only manager cannot change it', r.status === 403, r.body);
  r = await call('PUT', `${RCP}/encounters/${rc}/rendering-clinician`, tok.admin, { userId: FNP2.id });
  check('the office names another provider, and who chose is kept', r.status === 200 && rcRec().renderingProvider.id === FNP2.id && rcRec().renderingProviderChosen.byId === ADMIN.id, r.body);
  check('the title is rewritten to the chosen provider', r.body.retitled === true && rcTitle().startsWith(`Orders only — ${FNP2.name}`), [r.body, rcTitle()]);
  r = await call('PUT', `${RCP}/encounters/${rc}/rendering-clinician`, tok.admin, { userId: FNP2.id });
  check('saving the same choice again rewrites a stale title', r.status === 200 && r.body.retitled === true, r.body);
  r = await call('POST', `${RCP}/encounters/${rc}/orders`, tok.fnp, lab('key-rc-3', { diagnosisCodes: ['R05.9'] }));
  check('a later order does not undo the choice', r.status === 200 && rcRec().renderingProvider.id === FNP2.id, rcRec().renderingProvider);
  r = await call('PUT', `${RCP}/encounters/${rc}/coding`, tok.admin, { diagnoses: rcRec().diagnoses, services: [] });
  check('coding by the office does not undo it either', r.status === 200 && rcRec().renderingProvider.id === FNP2.id, [r.status, r.body, rcRec().renderingProvider]);
  r = await call('POST', `${RCP}/encounters/${rc}/sign-orders`, tok.rn, { attest: true });
  check('an RN signing the orders leaves the provider as rendering clinician', r.status === 200 && rcRec().renderingProvider.id === FNP2.id, [r.body, rcRec().renderingProvider]);
  check('and leaves the title naming that provider', rcTitle().startsWith(`Orders only — ${FNP2.name}`), rcTitle());
  r = await call('PUT', `${RCP}/encounters/${rc}/rendering-clinician`, tok.admin, { userId: FNP.id });
  check('a signed visit cannot be changed', r.status === 409 && r.body.code === 'ENCOUNTER_CLOSED' && rcRec().renderingProvider.id === FNP2.id, r.body);
  r = await call('GET', `${RCP}/encounters/${rc}`, tok.admin);
  check('and the view stops offering it', r.status === 200 && r.body.canChangeRendering === false && (r.body.renderingOptions || []).length === 0);
  r = await call('POST', `${RCP}/encounters/orders-only`, tok.admin);
  const rc2 = r.body && r.body.encounterUuid;
  await call('POST', `${RCP}/encounters/${rc2}/orders`, tok.fnp, lab('key-rc-4', { diagnosisCodes: ['R05.9'], addDiagnoses: [{ code: 'R05.9' }] }));
  r = await call('POST', `${RCP}/encounters/${rc2}/sign-orders`, tok.fnp, { attest: true });
  const rc2Rec = rows('encounter_billing').find(x => x.encounterUuid === rc2);
  check('a provider who signs the orders is the rendering clinician', r.status === 200 && rc2Rec.renderingProvider.id === FNP.id, rc2Rec.renderingProvider);

  console.log(`\n${pass}/${pass + fail} checks passed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
