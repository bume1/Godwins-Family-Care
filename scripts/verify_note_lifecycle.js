#!/usr/bin/env node
/**
 * The shared clinical note — HTTP round trip (2026-09-27).
 *
 * Drives the REAL server and the REAL routes: two clinicians editing one note,
 * the version conflict, an RN's author signature, the clinician addendum that
 * makes it billable, co-signatures, carry-forward, attaching a note to an
 * appointment booked afterwards, and discarding a draft. Every assertion reads
 * the STORED rows or the chart BACK — never a status code alone, which is the
 * trap that cost this repo the soap_note, encounter-PUT, allergy and both Phase
 * 6B defects.
 *
 * Stubbed, because none is reachable from a build sandbox: the KV store and the
 * OpenEMR transport. The fake EMR is STATEFUL — encounters, narrative notes,
 * vitals rows, charges and documents are kept and read back — so what is
 * asserted is what the chart would hold.
 *
 * NOT proven here, stated plainly: that OpenEMR 8.4 accepts an in-place PUT of
 * the NARRATIVE soap_note (updateSoapNote is proven live on the structured note
 * already), and that the encounter PUT accepts facility_id / pos_code / date.
 * Run against the deployment to close that half.
 *
 *   node scripts/verify_note_lifecycle.js
 */
process.env.PORT = process.env.PORT || '4611';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'note-lifecycle-verification-secret';
process.env.MFA_ENFORCE = 'false';
process.env.DATA_STORE = 'kv';

const path = require('path');
const Module = require('module');
const bcrypt = require('bcryptjs');

// ---- the store --------------------------------------------------------------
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

// ---- a stateful fake OpenEMR --------------------------------------------------
const EMR = { seq: 100, encounters: new Map(), soap: new Map(), vitals: [], charges: [], documents: [], encounterUpdates: [], soapUpdates: 0, insurance: [] };
// OpenEMR's fee schedule, as the 6B controller prices a posted line (2026-10-28).
// 99349 starts with no price, so it posts at $0 — the gap the scrub must catch.
const PRICES = { '99349': 0, '99345': 310 };
// OpenEMR's ICD-10 table, as main_code_set_search answers it.
const ICD10_TABLE = [
  ['I10', 'Essential (primary) hypertension'], ['I95.1', 'Orthostatic hypotension'],
  ['E11.9', 'Type 2 diabetes mellitus without complications'], ['E11.65', 'Type 2 diabetes mellitus with hyperglycemia'],
  ['Z63.6', 'Dependent relative needing care at home']
];
// The billing facility carries the NPI, federal EIN and taxonomy the claim
// scrub checks (2026-11-04), as OpenEMR's facility record does.
const FACILITIES = [
  { id: '3', name: 'Vinings office', pos_code: '11', service_location: '1', billing_location: '1', primary_business_entity: '1', facility_npi: '1538078357', federal_ein: '12-3456789', facility_taxonomy: '363LF0000X' },
  { id: '5', name: 'Private Residence', pos_code: '12', service_location: '1', billing_location: '0', primary_business_entity: '0' }
];
const APPOINTMENTS = {
  'uuid-note-patient': [
    { pc_eid: '900', pc_eventDate: '2026-09-20', pc_startTime: '10:00:00', pc_endTime: '11:00:00', pc_title: 'Home visit', pc_hometext: '[GFC location=home]', pc_apptstatus: '-', pc_aid: '7' },
    { pc_eid: '901', pc_eventDate: '2026-09-21', pc_startTime: '10:00:00', pc_endTime: '11:00:00', pc_title: 'Cancelled', pc_hometext: '', pc_apptstatus: 'x', pc_aid: '7' }
  ],
  'uuid-other-patient': [
    { pc_eid: '950', pc_eventDate: '2026-09-20', pc_startTime: '09:00:00', pc_endTime: '10:00:00', pc_title: 'Someone else', pc_hometext: '', pc_apptstatus: '-', pc_aid: '7' }
  ]
};
const openemr = require(path.join(__dirname, '..', 'openemr.js'));
openemr.isConfigured = () => true;
// A clinician's own OpenEMR login cannot read the facility list (owner,
// 2026-09-29 — the live situation behind "this patient has no facility"); an
// admin's or a manager's can. Toggled so the earlier sections keep their world.
let CLINICIANS_READ_FACILITIES = true;
openemr.forActor = (actor) => new Proxy({}, {
  get(_t, prop) {
    switch (prop) {
      // B1: OpenEMR's insurance-company list and the patient insurance write.
      case 'listInsuranceCompanies': return async () => [{ id: '33', name: 'Medicare Part B (Palmetto GBA)', cmsId: null, inactive: false }];
      case 'writePatientInsurance': return async (puuid, row, uuid) => {
        const saved = { uuid: uuid || `ins-${++EMR.seq}`, puuid, ...row };
        EMR.insurance = EMR.insurance.filter(x => x.uuid !== saved.uuid).concat([saved]);
        return saved;
      };
      case 'createEncounter': return async (puuid, fields) => {
        const eid = String(++EMR.seq); const euuid = `enc-${eid}`;
        EMR.encounters.set(euuid, { puuid, eid, ...fields });
        return { euuid, eid };
      };
      case 'getEncounterRow': return async (puuid, euuid) => {
        const e = EMR.encounters.get(euuid); if (!e) return null;
        const f = FACILITIES.find(x => x.id === String(e.facility_id));
        return { eid: e.eid, date: e.date, reason: e.reason, pos_code: e.pos_code || null, facility_id: e.facility_id || null, facility_name: f ? f.name : null };
      };
      case 'updateEncounter': return async (puuid, euuid, fields) => {
        EMR.encounterUpdates.push({ euuid, fields });
        Object.assign(EMR.encounters.get(euuid), fields);
        return {};
      };
      case 'addSoapNote': return async (puuid, euuid, note) => {
        const sid = String(++EMR.seq); EMR.soap.set(sid, { id: sid, euuid, ...note }); return { sid };
      };
      case 'updateSoapNote': return async (puuid, euuid, sid, note) => {
        if (!EMR.soap.has(String(sid))) throw new Error('no such soap_note');
        EMR.soapUpdates++; EMR.soap.set(String(sid), { id: String(sid), euuid, ...note }); return {};
      };
      case 'getSoapNote': return async (puuid, euuid, sid) => EMR.soap.get(String(sid)) || null;
      case 'getSoapNotes': return async (puuid, euuid) => [...EMR.soap.values()].filter(n => n.euuid === euuid);
      case 'addVitals': return async (puuid, euuid, v) => { EMR.vitals.push({ euuid, ...v }); return {}; };
      case 'postCharge': return async (puuid, euuid, p) => {
        const id = String(++EMR.seq); const fee = (PRICES[p.code] || 0) * (p.units || 1);
        EMR.charges.push({ id, euuid, ...p, fee }); return { id, fee_used: fee, fee_source: PRICES[p.code] ? 'price_level' : 'none' };
      };
      // What OpenEMR's Billing Manager holds for the encounter NOW, the way the
      // 6B GET route returns it: active rows, justify X12-shaped.
      case 'getCharges': return async (puuid, euuid) => EMR.charges.filter(c => c.euuid === euuid && c.activity !== 0).map(c => ({
        id: c.id, code: c.code, code_type: c.code_type, modifier: c.modifier || '', units: c.units || 1, fee: c.fee,
        justify: (c.diagnoses || []).map(d => `ICD10|${d.code}`).join(':') + ':'
      }));
      case 'searchCodes': return async ({ type, search }) => {
        if (String(type).toUpperCase() !== 'ICD10') return [];
        const q = String(search || '').toUpperCase().replace('.', '');
        return ICD10_TABLE.filter(([c]) => c.replace('.', '').startsWith(q)).map(([code, code_text]) => ({ code, code_text }));
      };
      case 'uploadPatientDocument': return async (puuid, fileName, buffer) => { EMR.documents.push({ puuid, fileName, bytes: buffer.length, head: buffer.slice(0, 5).toString() }); return true; };
      case 'getFacilities': return async () => {
        const billing = actor && (actor.role === 'admin' || actor.isManager === true);
        if (!billing && !CLINICIANS_READ_FACILITIES) { const e = new Error('HTTP 403: Organization policy does not have permit access resource'); e.status = 403; throw e; }
        return FACILITIES;
      };
      case 'getPatientAppointmentRows': return async (puuid) => APPOINTMENTS[puuid] || [];
      case 'getEncounters': return async () => { throw new Error('FHIR encounter list not stubbed — the app degrades to its own records'); };
      case 'getAllEncounters': return async () => { throw new Error('FHIR encounter feed not stubbed — the coding queue degrades to the app\'s own records'); };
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
const record = (euuid) => rows('encounter_billing').find(r => r.encounterUuid === euuid);
const narrative = (euuid) => { const r = record(euuid); return r && r.narrativeNoteSid ? EMR.soap.get(String(r.narrativeNoteSid)) : null; };
const narrativeText = (euuid) => { const n = narrative(euuid); return n ? [n.subjective, n.objective, n.assessment, n.plan].join('\n') : ''; };

const staff = (id, name, clinicalRole, licenseLevel, extra = {}) => ({
  id, name: `${name} (TEST DATA)`, email: `${id}@example.test`, role: 'user', clinicalRole, licenseLevel,
  hasClinicalAccess: clinicalRole !== 'readOnly', npi: clinicalRole === 'provider' ? '1234567893' : null,
  openEmrProviderId: clinicalRole === 'provider' ? '7' : null, accountStatus: 'active', ...extra
});
const PATIENT = {
  id: 'c_note', role: config.ROLES.CLIENT, email: 'c_note@example.test', name: 'Note Probe Patient (TEST DATA)',
  slug: 'note-probe', serviceLine: 'IHPC', enrollmentStatus: 'enrolled', openEmrPatientId: 'uuid-note-patient',
  openEmrFacilityId: '5', usualLocation: 'home', intake: { dob: '1948-03-11' }
};
const OTHER = { ...PATIENT, id: 'c_other', email: 'c_other@example.test', name: 'Other Patient (TEST DATA)', slug: 'other', openEmrPatientId: 'uuid-other-patient' };
const RN = staff('rn_1', 'Ruth Nolan', 'rn', 'RN');
const FNP = staff('fnp_1', 'Bethel Godwins', 'provider', 'FNP');
const LCSW = staff('lcsw_1', 'Lena Cole', 'lcsw', 'LCSW');
const LMSW = staff('lmsw_1', 'Mara Shaw', 'lmsw', 'LMSW');
// LMSW / Case Manager (owner, 2026-10-15): every case manager is an LMSW, so
// this is exactly what accountTypes.fieldsFor('lmsw') writes. It is NOT a
// read-only account any more.
const CM = staff('cm_1', 'Casey Reed', 'lmsw', 'LMSW', { role: 'caseManager', accountType: 'lmsw' });
// The read-only account that still exists: a Manager with Clinical Workspace
// set to View only, exactly what accountTypes.fieldsFor('manager', 'view') writes.
const VIEW = { id: 'view_1', name: 'Vera Hill (TEST DATA)', email: 'view_1@example.test', role: 'user', isManager: true, hasClinicalAccess: false,
  clinicalRole: 'readOnly', accountType: 'manager', managerClinicalAccess: 'view', accountStatus: 'active' };
// Billing (owner, 2026-09-29): an admin or a manager. The manager holds no
// clinical role at all.
// Care Coordinator (owner, 2026-10-15): stored as a manager plus clinical
// role coordinator, exactly what accountTypes.fieldsFor('coordinator') writes.
const COORD = { id: 'coord_1', name: 'Cora Lane (TEST DATA)', email: 'coord_1@example.test', role: 'user', isManager: true, hasClinicalAccess: false, clinicalRole: 'coordinator', accountType: 'coordinator', accountStatus: 'active' };
const MGR = { id: 'mgr_1', name: 'Morgan Price (TEST DATA)', email: 'mgr_1@example.test', role: 'user', isManager: true, hasClinicalAccess: false, accountStatus: 'active' };
const PHONEPATIENT = { ...PATIENT, id: 'c_phone', email: 'c_phone@example.test', name: 'Phone Probe Patient (TEST DATA)', slug: 'phone-probe', openEmrPatientId: 'uuid-phone-patient' };
const BILLPATIENT = { ...PATIENT, id: 'c_bill', email: 'c_bill@example.test', name: 'Billing Probe Patient (TEST DATA)', slug: 'bill-probe', openEmrPatientId: 'uuid-bill-patient',
  // B1: Original Medicare on intake, never checked. The billing gate refuses
  // it until billing records an eligibility result.
  intake: { dob: '1948-03-11', clientFirst: 'Billing', clientLast: 'Probe', gender: 'Female', payerType: 'Medicare Part B',
    medicare: { id: '1eg4-te5-mk72', coverageStart: '2025-01-01' },
    address: { line1: '118 Hickory Log Dr', city: 'Canton', state: 'GA', zip: '30114' } },
  payer: { type: 'medicare_b' } };

// Formatted markup, the way the editor stores it.
const HP_NOTE = {
  kind: 'hp', visit: { appointmentType: 'pc_new_patient', modality: 'in_person', location: 'home' },
  chiefConcern: '**Fall** at home', subjective: '## History\n- dizzy for _two days_\n- __no__ head strike',
  assessment: 'Orthostatic hypotension, likely', plan: '1. Hold diuretic\n2. Recheck BP in **48h**',
  vitals: { bpRightSys: '118', bpRightDia: '70', hr: '88' }, hp: { systemsExam: { general: 'Alert, oriented' } }
};

(async () => {
  const hash = await bcrypt.hash(PW, 4);
  STORE.set('users', require('./lib/probeCareTeams').withCareTeams([PATIENT, OTHER, BILLPATIENT, PHONEPATIENT, RN, FNP, LCSW, LMSW, CM, VIEW, MGR, COORD].map(u => ({ ...u, password: hash }))));
  STORE.set('gfc_payer_credentialing', { billing_npi_used: '1234567893', billing_provider_name: 'GFC' });
  const fresh = new Date().toISOString();
  STORE.set('gfc_ncci_source_version', { ptp: { quarter: '2026Q4', loadedAt: fresh }, mue: { quarter: '2026Q4', loadedAt: fresh } });
  // OpenEMR's CPT4/HCPCS catalog as an admin's Refresh Catalog caches it. The
  // live app has one; without it every service code is refused (2026-10-28).
  STORE.set('openemr_code_catalog', { fetchedAt: fresh, inactive: [], codes: ['99345', '99347', '99348', '99349', '99350', '90834', '90837']
    .map(code => ({ code, modifier: '', codeType: 'CPT4', shortLabel: code, longLabel: code })) });

  require(path.join(__dirname, '..', 'server.js'));
  await new Promise(r => setTimeout(r, 3000));
  const tok = {};
  for (const [k, u] of Object.entries({ rn: RN, fnp: FNP, lcsw: LCSW, lmsw: LMSW, cm: CM, view: VIEW, mgr: MGR, coord: COORD })) tok[k] = await login(u.email);
  if (!tok.rn || !tok.fnp || !tok.lmsw || !tok.cm || !tok.view) { console.log('LOGIN FAILED', tok); process.exit(1); }
  const P = `/api/clinical/patients/${PATIENT.id}`;

  console.log('\n── 1. Save draft writes the app AND OpenEMR in one action ──');
  let r = await call('POST', `${P}/notes`, tok.rn, { note: HP_NOTE });
  check('the RN\'s first save creates the note', r.status === 200, r.body);
  const hp = r.body && r.body.encounterUuid;
  check('an encounter now exists in OpenEMR', !!hp && EMR.encounters.has(hp));
  check('the note is stored on its encounter at version 1', record(hp) && record(hp).noteVersion === 1 && record(hp).note.chiefConcern === '**Fall** at home');
  check('the narrative is in OpenEMR', !!narrative(hp));
  // The H&P's "What kind of visit is this?" picker was never sent before this
  // change, so every note's visit type was empty. It must reach the record.
  check('the visit picked at the top of the note is stored', record(hp).note.visit && record(hp).note.visit.appointmentType === 'pc_new_patient' && record(hp).visit && record(hp).visit.appointmentType === 'pc_new_patient', { note: record(hp).note.visit, visit: record(hp).visit });
  const text1 = narrativeText(hp);
  check('OpenEMR text keeps the structure (bullets, capital heading, numbers)', /• dizzy for two days/.test(text1) && /HISTORY/.test(text1) && /1\. Hold diuretic/.test(text1), text1.slice(0, 300));
  check('OpenEMR text carries no formatting markers', !/\*\*|__|_two/.test(text1), text1.slice(0, 300));
  check('the save is stamped with its editor and time', /v1 {2}Ruth Nolan \(TEST DATA\), RN — /.test(text1));
  check('a revision row names the editor, never the text', (() => { const rv = rows('clinical_note_revisions').filter(x => x.encounterUuid === hp); return rv.length === 1 && rv[0].savedBy.id === RN.id && !JSON.stringify(rv[0]).includes('dizzy'); })());
  check('nothing was signed and no vitals row was written yet', !rows('encounter_attestations').length && EMR.vitals.length === 0);

  console.log('\n── 2. A second clinician edits the SAME note ──');
  r = await call('GET', `${P}/encounters/${hp}/note`, tok.fnp);
  check('the FNP reads the RN\'s draft at version 1', r.status === 200 && r.body.version === 1 && r.body.status === 'draft', r.body);
  const sidBefore = record(hp).narrativeNoteSid;
  r = await call('PUT', `${P}/encounters/${hp}/note`, tok.fnp, { note: { ...HP_NOTE, assessment: 'Orthostatic hypotension — **confirmed** on standing' }, baseVersion: 1 });
  check('the FNP\'s save is accepted', r.status === 200, r.body);
  check('the note is now version 2 with the FNP\'s text', record(hp).noteVersion === 2 && /confirmed/.test(record(hp).note.assessment));
  check('OpenEMR\'s narrative was UPDATED IN PLACE, not duplicated', record(hp).narrativeNoteSid === sidBefore && EMR.soapUpdates >= 1 && [...EMR.soap.values()].filter(n => n.euuid === hp && !/^\[GFC STRUCTURED/.test(n.subjective)).length === 1);
  check('the history names both editors', /Ruth Nolan/.test(narrativeText(hp)) && /Bethel Godwins/.test(narrativeText(hp)));
  check('the revision row says which section changed', (() => { const rv = rows('clinical_note_revisions').filter(x => x.encounterUuid === hp); return rv[1] && rv[1].sectionsChanged.includes('assessment') && rv[1].sectionsChanged.length === 1; })());

  console.log('\n── 3. The last save does NOT silently win ──');
  r = await call('PUT', `${P}/encounters/${hp}/note`, tok.rn, { note: { ...HP_NOTE, assessment: 'RN overwrite attempt' }, baseVersion: 1 });
  check('a save made against version 1 is refused', r.status === 409 && r.body.code === 'NOTE_CHANGED', r.body);
  check('the refusal names who saved first', r.body && r.body.lastSavedBy && /Bethel Godwins/.test(r.body.lastSavedBy.name));
  check('the refusal hands back their version', r.body && r.body.note && /confirmed/.test(r.body.note.assessment));
  check('the stored note is untouched', /confirmed/.test(record(hp).note.assessment) && record(hp).noteVersion === 2);

  console.log('\n── 4. An RN signs as AUTHOR — locked, not billable ──');
  r = await call('POST', `${P}/encounters/${hp}/sign`, tok.rn, { attest: true });
  check('an H&P without both arms is refused at SIGN (not at save)', r.status === 409 && r.body.code === 'HP_BP_BOTH_ARMS', r.body);
  r = await call('PUT', `${P}/encounters/${hp}/note`, tok.rn, { note: { ...HP_NOTE, assessment: record(hp).note.assessment, vitals: { ...HP_NOTE.vitals, bpLeftSys: '112', bpLeftDia: '68' } }, baseVersion: 2 });
  check('the RN adds the left-arm BP', r.status === 200 && record(hp).noteVersion === 3, r.body);
  // The section gate read a field nothing wrote, so a New Patient note could
  // never be signed. It is derived from the note now — and it NAMES what is
  // outstanding rather than counting it.
  r = await call('POST', `${P}/encounters/${hp}/sign`, tok.rn, { attest: true });
  check('a New Patient note is refused until its sections are written, and they are named', r.status === 409 && r.body.code === 'SIGN_NOTE_SECTIONS_INCOMPLETE' && /Social History/.test(r.body.error) && !/Chief Complaint|Assessment/.test(r.body.error), r.body);
  const SECTIONS = { pmhSurgical: 'HTN, CKD3', socialHistory: 'Lives alone; daughter visits daily', medReconciliation: 'Reconciled against the bottles', allergies: 'NKDA', followUp: 'Two weeks', mdmOrTime: 'Moderate MDM' };
  r = await call('PUT', `${P}/encounters/${hp}/note`, tok.rn, { note: { ...record(hp).note, sections: SECTIONS }, baseVersion: 3 });
  check('the RN writes the remaining sections', r.status === 200 && record(hp).noteVersion === 4, r.body);
  r = await call('POST', `${P}/encounters/${hp}/sign`, tok.rn, { attest: true });
  check('the RN signs — no codes needed for an author signature', r.status === 200, r.body);
  check('it is held: awaiting clinician addendum, nothing billed', record(hp).coSignStatus === 'pending' && EMR.charges.length === 0);
  check('the vitals row was written ONCE, at signing', EMR.vitals.filter(v => v.euuid === hp).length === 1);
  check('the signature is IN the note, marked author', /ELECTRONICALLY SIGNED/.test(narrativeText(hp)) && /Ruth Nolan \(TEST DATA\), RN — AUTHOR \(not a billing signature\)/.test(narrativeText(hp)), narrativeText(hp).slice(-500));
  check('the formatted signed PDF was filed to OpenEMR Documents', EMR.documents.some(d => /^Clinical_Note_/.test(d.fileName) && d.head === '%PDF-'));
  r = await call('PUT', `${P}/encounters/${hp}/note`, tok.fnp, { note: HP_NOTE, baseVersion: 4 });
  check('the note is locked after signing', r.status === 409 && r.body.code === 'ENCOUNTER_CLOSED', r.body);
  const inbox = await call('GET', '/api/clinical/inbox', tok.fnp);
  const item = inbox.body && (inbox.body.items || []).find(i => i.encounterUuid === hp);
  check('it reaches the FNP\'s inbox as actionable', item && item.actionable === true && /addendum/i.test(item.detail || ''), item);

  console.log('\n── 5. The clinician addendum is the billable signature ──');
  r = await call('PUT', `${P}/encounters/${hp}/coding`, tok.fnp, { diagnoses: [{ code: 'I95.1', description: 'Orthostatic hypotension' }], services: [{ code: '99345', dxLinks: ['I95.1'] }] });
  check('the FNP can still CODE a note awaiting their addendum', r.status === 200, r.body);
  r = await call('PUT', `${P}/encounters/${hp}/coding`, tok.rn, { diagnoses: [{ code: 'I10' }], services: [] });
  check('the author cannot recode a locked note', r.status === 409 || r.status === 403, r.body);
  r = await call('POST', `${P}/encounters/${hp}/co-sign`, tok.rn, { attest: true, text: 'Self review' });
  check('an RN cannot add the billable addendum', r.status === 403 && r.body.code === 'CO_SIGN_CREDENTIAL', r.body);
  r = await call('POST', `${P}/encounters/${hp}/co-sign`, tok.fnp, { attest: true, totalMinutes: '40', text: '' });
  check('the addendum needs text', r.status === 400, r.body);
  r = await call('POST', `${P}/encounters/${hp}/co-sign`, tok.lcsw, { attest: true, totalMinutes: '40', text: 'Reviewed' });
  check('an LCSW cannot bill an E/M note', r.status === 403 && r.body.code === 'CLINICAL_CODE_SET', r.body);
  r = await call('POST', `${P}/encounters/${hp}/co-sign`, tok.fnp, { attest: true, totalMinutes: '40', text: 'Seen with the RN. I agree with the **assessment**; hold the diuretic.' });
  check('the FNP adds the clinician addendum', r.status === 200, r.body);
  check('the FNP is now the rendering clinician', record(hp).renderingProvider && record(hp).renderingProvider.id === FNP.id && record(hp).coSignStatus === 'cleared');
  check('nothing posts on the addendum — it goes to billing', EMR.charges.filter(c => c.euuid === hp).length === 0 && record(hp).billingStatus === 'awaiting_billing');
  check('the addendum is stored as the clinician addendum', rows('encounter_addenda').some(a => a.encounterUuid === hp && a.kind === 'clinician_addendum' && a.by.id === FNP.id));
  check('both signatures are in the note', /Clinician addendum and billing signature: Bethel Godwins \(TEST DATA\), FNP \(NPI 1234567893\)/.test(narrativeText(hp)));
  check('the PDF was re-filed with the addendum', EMR.documents.filter(d => /^Clinical_Note_/.test(d.fileName)).length >= 2);

  console.log('\n── 6. Co-signatures: any licensed clinician, never billing ──');
  r = await call('POST', `${P}/encounters/${hp}/co-signatures`, tok.lmsw, { attest: true });
  check('an LMSW co-signs', r.status === 200, r.body);
  check('the co-signature is in the note', /Co-signed by Mara Shaw \(TEST DATA\), LMSW/.test(narrativeText(hp)));
  check('and it did not change who bills', record(hp).renderingProvider.id === FNP.id && EMR.charges.filter(c => c.euuid === hp).length === 0);
  r = await call('POST', `${P}/encounters/${hp}/co-signatures`, tok.lmsw, { attest: true });
  check('one co-signature per person', r.status === 409 && r.body.code === 'CO_SIGN_DUPLICATE', r.body);
  r = await call('POST', `${P}/encounters/${hp}/co-signatures`, tok.rn, { attest: true });
  check('the signer cannot co-sign their own note', r.status === 409 && r.body.code === 'CO_SIGN_SELF', r.body);
  r = await call('POST', `${P}/encounters/${hp}/co-signatures`, tok.view, { attest: true });
  check('a View-only manager cannot co-sign', r.status === 403, r.body);
  r = await call('POST', `${P}/encounters/${hp}/co-signatures`, tok.lcsw, { attest: true });
  check('a second clinician co-signs too', r.status === 200 && (record(hp).coSignatures || []).length === 2, r.body);

  console.log('\n── 7. Carry forward — the whole note but vitals, held for review ──');
  r = await call('GET', `${P}/notes/carry-forward-sources`, tok.fnp);
  check('the signed H&P is offered as a source', r.status === 200 && r.body.sources.some(s => s.encounterUuid === hp), r.body);
  r = await call('GET', `${P}/encounters/${hp}/note/carry-forward`, tok.fnp);
  const carried = r.body && r.body.content;
  check('the content carries the exam and the assessment', carried && carried.hp.systemsExam && /confirmed/.test(carried.assessment), r.body);
  check('and never the vitals or a signature', carried && !Object.keys(carried.vitals || {}).length && !/ELECTRONICALLY SIGNED|NOTE HISTORY/.test(JSON.stringify(carried)));
  r = await call('POST', `${P}/notes`, tok.fnp, { note: { ...carried, kind: 'followup' }, carryForwardFrom: hp });
  const cf = r.body && r.body.encounterUuid;
  check('a new note is started from it', r.status === 200 && !!cf, r.body);
  check('every carried field is pending review', r.body && r.body.carriedPending.includes('assessment') && r.body.carriedPending.includes('hp.systemsExam'), r.body && r.body.carriedPending);
  r = await call('PUT', `${P}/encounters/${cf}/coding`, tok.fnp, { diagnoses: [{ code: 'I95.1' }], services: [{ code: '99349', dxLinks: ['I95.1'] }] });
  r = await call('POST', `${P}/encounters/${cf}/sign`, tok.fnp, { attest: true, totalMinutes: '40' });
  check('it cannot be signed while carried text is unreviewed', r.status === 409 && r.body.code === 'NOTE_CARRIED_FORWARD_UNREVIEWED', r.body);
  const pendingNow = record(cf).note.carriedForward ? Object.keys(record(cf).note.carriedForward.fields) : [];
  r = await call('PUT', `${P}/encounters/${cf}/note`, tok.fnp, {
    note: { ...record(cf).note, assessment: 'Improving on standing today' }, baseVersion: 1,
    confirmCarried: pendingNow.filter(k => k !== 'assessment')
  });
  check('editing one field and confirming the rest clears the hold', r.status === 200 && r.body.carriedPending.length === 0, r.body && r.body.carriedPending);
  r = await call('POST', `${P}/encounters/${cf}/sign`, tok.fnp, { attest: true, totalMinutes: '40' });
  check('the FNP signs it directly — sent to billing, nothing posted yet', r.status === 200 && record(cf).coSignStatus === 'not_required' && record(cf).billingStatus === 'awaiting_billing' && !EMR.charges.some(c => c.euuid === cf), r.body);

  console.log('\n── 8. Attach a note to an appointment booked afterwards ──');
  r = await call('POST', `${P}/notes`, tok.rn, { note: { kind: 'followup', chiefConcern: 'Unscheduled wound check', subjective: 'Called in' } });
  const un = r.body && r.body.encounterUuid;
  check('an unscheduled note is saved with no appointment', r.status === 200 && !rows('appointment_encounters').some(l => l.encounterUuid === un), r.body);
  r = await call('PUT', `${P}/encounters/${un}/appointment`, tok.rn, { appointmentEid: '950' });
  check('another patient\'s appointment is refused', r.status === 400 && r.body.code === 'APPT_PATIENT_MISMATCH', r.body);
  r = await call('PUT', `${P}/encounters/${un}/appointment`, tok.rn, { appointmentEid: '901' });
  check('a cancelled appointment is refused', r.status === 409 && r.body.code === 'APPT_NOT_ATTACHABLE', r.body);
  r = await call('PUT', `${P}/encounters/${un}/appointment`, tok.rn, { appointmentEid: '900' });
  check('the note attaches to the appointment', r.status === 200, r.body);
  check('the link is stored', rows('appointment_encounters').some(l => l.encounterUuid === un && l.eid === '900'));
  check('the encounter took the appointment\'s date and place of service', EMR.encounters.get(un).date === '2026-09-20' && EMR.encounters.get(un).pos_code === '12' && record(un).date === '2026-09-20');
  r = await call('GET', `${P}/appointments`, tok.rn);
  check('the appointment now reads documented', r.status === 200 && (r.body.appointments || []).some(a => String(a.eid) === '900' && a.encounterUuid === un && a.state === 'documented'), (r.body.appointments || []).map(a => [a.eid, a.state, a.encounterUuid]));
  r = await call('POST', `${P}/notes`, tok.rn, { note: { kind: 'followup', chiefConcern: 'Second note' } });
  const second = r.body.encounterUuid;
  r = await call('PUT', `${P}/encounters/${second}/appointment`, tok.rn, { appointmentEid: '900' });
  check('an appointment cannot take two notes', r.status === 409 && r.body.code === 'APPT_ALREADY_DOCUMENTED', r.body);
  r = await call('PUT', `${P}/encounters/${hp}/appointment`, tok.fnp, { appointmentEid: '900' });
  check('a signed note cannot be attached (owner rule)', r.status === 409 && r.body.code === 'ENCOUNTER_CLOSED', r.body);

  console.log('\n── 9. Discarding a saved draft ──');
  r = await call('POST', `${P}/encounters/${second}/note/void`, tok.rn, { reason: '' });
  check('a discard needs a reason', r.status === 400, r.body);
  r = await call('POST', `${P}/encounters/${second}/note/void`, tok.rn, { reason: 'Started on the wrong patient visit' });
  check('the draft is discarded', r.status === 200 && record(second).noteStatus === 'voided', r.body);
  check('OpenEMR says so in words', /ENTERED IN ERROR — encounter deleted by Ruth Nolan/.test(narrativeText(second)));
  r = await call('POST', `${P}/encounters/${second}/sign`, tok.fnp, { attest: true, totalMinutes: '40' });
  check('a discarded draft cannot be signed', r.status === 409 && r.body.code === 'NOTE_VOIDED', r.body);
  r = await call('GET', '/api/clinical/work-queues', tok.fnp);
  const unsigned = r.body && (r.body.unsignedEncounters || (r.body.queues && r.body.queues.unsignedEncounters));
  check('the work queue loads and lists the open drafts', r.status === 200 && Array.isArray(unsigned) && unsigned.some(q => q.encounterUuid === un), { status: r.status, keys: r.body && Object.keys(r.body) });
  check('and the discarded one waits on nobody', Array.isArray(unsigned) && !unsigned.some(q => q.encounterUuid === second));
  // The queue shows the VISIT date: back-date the stored row's creation and
  // its note's visit date apart, then read the queue again (Dec 8 2026 fix).
  {
    const rows = await new MemDb().get('encounter_billing');
    const row = rows.find(x => x && x.encounterUuid === un);
    row.createdAt = '2026-12-05T21:25:57.000Z';
    if (row.note) row.note.visitDate = '2026-11-04'; else row.date = '2026-11-04';
    await new MemDb().set('encounter_billing', rows);
    const again = await call('GET', '/api/clinical/work-queues', tok.fnp);
    const q = ((again.body && again.body.queues && again.body.queues.unsignedEncounters) || []).find(x => x.encounterUuid === un);
    check('the Unsigned queue dates the draft by its visit, not its creation day', q && q.date === '2026-11-04', q);
  }

  console.log('\n── 10. Who may write a note at all ──');
  // A social worker writes their own note types and must choose one (2026-10-11).
  r = await call('POST', `${P}/notes`, tok.lmsw, { note: { kind: 'followup', chiefConcern: 'Psychosocial check-in' } });
  check('an LMSW with no visit type is asked to choose one', r.status === 400 && r.body.code === 'VISIT_TYPE_REQUIRED', r.body);
  r = await call('POST', `${P}/notes`, tok.lmsw, { note: { kind: 'followup', chiefConcern: 'x', visit: { appointmentType: 'pc_follow_up', modality: 'in_person', location: 'home' } } });
  check('an LMSW is refused a medical note type', r.status === 403 && r.body.code === 'SOCIAL_WORK_TYPE_ONLY', r.body);
  r = await call('POST', `${P}/notes`, tok.lmsw, { note: { kind: 'followup', visit: { appointmentType: 'sw_follow_up', modality: 'phone' },
    sections: { contactPurpose: 'Psychosocial check-in', contactParticipants: 'Client and daughter',
      progressUpdate: 'Settling in at home.', careCoordination: 'Called Medicaid waiver office.',
      swPlan: 'Follow up on waiver application.', followUp: 'One week.', contactTime: '20 minutes' } } });
  check('an LMSW writes a social work follow-up', r.status === 200, r.body);
  const lm = r.body.encounterUuid;
  r = await call('POST', `${P}/encounters/${lm}/sign`, tok.lmsw, { attest: true });
  check('and signs it as author — held for a clinician addendum', r.status === 200 && record(lm).coSignStatus === 'pending', r.body);
  r = await call('POST', `${P}/notes`, tok.view, { note: { kind: 'followup', chiefConcern: 'x' } });
  check('a View-only manager cannot write a note', r.status === 403, r.body);
  // A case manager is an LMSW: they write, but only a social work visit type.
  r = await call('POST', `${P}/notes`, tok.cm, { note: { kind: 'followup', chiefConcern: 'x' } });
  check('a case manager (LMSW) must pick a social work visit type', r.status === 400 && r.body.code === 'VISIT_TYPE_REQUIRED', r.body);
  r = await call('POST', `${P}/notes`, tok.rn, { note: { kind: 'followup', chiefConcern: '<script>alert(1)</script>' } });
  check('typed HTML is stored as text and reaches OpenEMR as text', r.status === 200 && narrativeText(r.body.encounterUuid).includes('<script>alert(1)</script>'));

  console.log('\n── 11. Vitals: an older note opened by another user, and a draft\'s vitals in the chart ──');
  // A note filed with the old buttons: an encounter, an OpenEMR narrative and
  // a billing record with no app copy of the note. Its vitals row was written
  // at filing, the old way.
  const legacyEuuid = 'enc-legacy-1';
  EMR.encounters.set(legacyEuuid, { puuid: PATIENT.openEmrPatientId, eid: '777', date: '2026-09-26', reason: 'Initial visit' });
  EMR.soap.set('7771', { id: '7771', euuid: legacyEuuid,
    subjective: '[GFC CLINICIAN] Ruth Nolan, RN\n\nNew to the practice',
    objective: 'VITALS — BP right arm 132/82; BP left arm 128/80; HR 76; Temp 98.4; RR 16; SpO2 97; Wt 160; Ht 66\n\nSYSTEMS EXAM:\nGeneral: Alert\nLung Sounds: Clear',
    assessment: 'Stable', plan: 'Return in two weeks\nDocumented by Ruth Nolan' });
  STORE.set('encounter_billing', rows('encounter_billing').concat([{
    id: 'bill-legacy', clientId: PATIENT.id, puuid: PATIENT.openEmrPatientId, encounterUuid: legacyEuuid, encounterEid: '777',
    date: '2026-09-26', narrativeNoteSid: '7771', diagnoses: [], services: [], createdAt: '2026-09-26T14:00:00.000Z'
  }]));
  r = await call('GET', `${P}/encounters/${legacyEuuid}/note`, tok.fnp);
  check('another clinician opens the older note and sees its vitals', r.status === 200 && r.body.note && r.body.note.vitals.bpRightSys === '132' && r.body.note.vitals.bpLeftSys === '128' && r.body.note.vitals.hr === '76', r.body && r.body.note);
  check('it opens as an H&P, exam in its box', r.body.note.kind === 'hp' && r.body.note.hp.systemsExam && r.body.note.hp.systemsExam.lungSounds === 'Clear', r.body.note);
  const seededNote = r.body.note;
  r = await call('PUT', `${P}/encounters/${legacyEuuid}/note`, tok.fnp, { note: { ...seededNote, assessment: 'Stable — reviewed' }, baseVersion: 0 });
  check('their save is accepted', r.status === 200, r.body);
  check('the OpenEMR note still carries the vitals after the save', /VITALS — BP right arm 132\/82; BP left arm 128\/80; HR 76/.test(narrativeText(legacyEuuid)), narrativeText(legacyEuuid).slice(0, 300));
  check('the readings filed the old way are remembered', record(legacyEuuid).legacyVitals && record(legacyEuuid).legacyVitals.bpRightSys === '132');

  // Unchanged, those readings are already in OpenEMR's vitals — listing them
  // again as a draft showed every vital twice (owner report, 2026-09-28).
  r = await call('GET', `${P}/chart`, tok.rn);
  let drafts = (r.body && r.body.draftVitals) || [];
  check('the older note\'s unchanged vitals are not listed a second time as a draft', r.status === 200 && !drafts.some(d => d.encounterUuid === legacyEuuid), { status: r.status, drafts });
  check('a signed note\'s vitals are not shown as a draft', !drafts.some(d => d.encounterUuid === hp || d.encounterUuid === cf));
  r = await call('GET', `${P}/pre-visit`, tok.rn);
  let lv = r.body && r.body.packet && r.body.packet.lastVitals;
  check('"Last vitals" does not offer them as a draft either', r.status === 200 && !(lv && lv.draft), { status: r.status, lv });
  // Change one reading: now it IS news, and shows as a draft until signed.
  r = await call('GET', `${P}/encounters/${legacyEuuid}/note`, tok.fnp);
  let cur = r.body;
  r = await call('PUT', `${P}/encounters/${legacyEuuid}/note`, tok.fnp, { note: { ...cur.note, vitals: { ...cur.note.vitals, hr: '88' } }, baseVersion: record(legacyEuuid).noteVersion });
  check('a changed reading saves', r.status === 200, r.body);
  r = await call('GET', `${P}/chart`, tok.rn);
  drafts = (r.body && r.body.draftVitals) || [];
  check('the chart shows the changed readings, marked draft', drafts.some(d => d.encounterUuid === legacyEuuid && d.draft === true && /132\/82/.test(d.value)) && drafts.some(d => d.encounterUuid === legacyEuuid && /88/.test(d.value)), drafts);
  r = await call('GET', `${P}/pre-visit`, tok.rn);
  lv = r.body && r.body.packet && r.body.packet.lastVitals;
  check('"Last vitals" shows the draft readings too', r.status === 200 && lv && lv.draft === true && /Blood pressure right 132\/82/.test(lv.value), { status: r.status, lv });
  // Put it back, so signing below proves the unchanged case writes no row.
  r = await call('GET', `${P}/encounters/${legacyEuuid}/note`, tok.fnp);
  cur = r.body;
  r = await call('PUT', `${P}/encounters/${legacyEuuid}/note`, tok.fnp, { note: { ...cur.note, vitals: { ...cur.note.vitals, hr: '76' } }, baseVersion: record(legacyEuuid).noteVersion });
  check('and back to the original reading', r.status === 200, r.body);

  const vitalsBefore = EMR.vitals.filter(v => v.euuid === legacyEuuid).length;
  r = await call('POST', `${P}/encounters/${legacyEuuid}/sign`, tok.rn, { attest: true });
  check('the older note is signed', r.status === 200, r.body);
  check('its unchanged vitals are NOT sent to OpenEMR a second time', EMR.vitals.filter(v => v.euuid === legacyEuuid).length === vitalsBefore && !!record(legacyEuuid).vitalsWrittenAt);
  r = await call('GET', `${P}/chart`, tok.rn);
  check('once signed, it leaves the draft list', !((r.body && r.body.draftVitals) || []).some(d => d.encounterUuid === legacyEuuid));

  console.log('\n── 12. Deleting a mistaken encounter (unsigned only) ──');
  r = await call('POST', `${P}/encounters/${hp}/note/void`, tok.fnp, { reason: 'Mistake' });
  check('a signed note cannot be deleted', r.status === 409 && r.body.code === 'ENCOUNTER_CLOSED', r.body);
  // An order on the encounter blocks the delete until it is cancelled.
  r = await call('POST', `${P}/notes`, tok.rn, { note: { kind: 'followup', chiefConcern: 'Opened on the wrong patient' } });
  const mistaken = r.body.encounterUuid;
  STORE.set('clinical_orders', rows('clinical_orders').concat([{ id: 'ord-probe', clientId: PATIENT.id, encounterUuid: mistaken, orderType: 'lab', tests: ['CMP'], status: 'sent', createdAt: new Date().toISOString() }]));
  r = await call('POST', `${P}/encounters/${mistaken}/note/void`, tok.rn, { reason: 'Wrong patient' });
  check('a live order blocks the delete, and is named', r.status === 409 && r.body.code === 'ENCOUNTER_HAS_ORDERS' && /CMP/.test(r.body.error), r.body);
  check('nothing was changed by the refusal', record(mistaken).noteStatus === 'draft');
  STORE.set('clinical_orders', rows('clinical_orders').map(o => (o.id === 'ord-probe' ? { ...o, status: 'cancelled' } : o)));
  r = await call('POST', `${P}/encounters/${mistaken}/note/void`, tok.rn, { reason: 'Wrong patient' });
  check('once the order is cancelled it deletes', r.status === 200 && record(mistaken).noteStatus === 'voided', r.body);
  check('who, when and why are kept on record', record(mistaken).voided && record(mistaken).voided.reason === 'Wrong patient' && record(mistaken).voided.by.id === RN.id);
  // A first H&P saved in error counted as the patient's initial visit; deleting it re-opens that step.
  const OP = `/api/clinical/patients/${OTHER.id}`;
  r = await call('POST', `${OP}/notes`, tok.rn, { note: { kind: 'hp', chiefConcern: 'Started on the wrong patient' } });
  const wrongHp = r.body && r.body.encounterUuid;
  check('the first H&P is stamped as that patient\'s initial visit', !!wrongHp && (rows('users').find(u => u.id === OTHER.id).clinicalInitialVisit || {}).encounterUuid === wrongHp, r.body);
  r = await call('POST', `${OP}/encounters/${wrongHp}/note/void`, tok.rn, { reason: 'Wrong patient' });
  check('deleting it re-opens the initial-visit step, and the old stamp is kept on record', r.status === 200 && !rows('users').find(u => u.id === OTHER.id).clinicalInitialVisit && record(wrongHp).voided.clearedInitialVisit.encounterUuid === wrongHp, r.body);
  // A deleted note that documented an appointment releases it.
  r = await call('POST', `${P}/encounters/${un}/note/void`, tok.rn, { reason: 'Documented the wrong visit' });
  check('a note attached to an appointment deletes', r.status === 200, r.body);
  check('the appointment is released', !rows('appointment_encounters').some(l => l.encounterUuid === un) && record(un).voided.releasedAppointments.some(l => String(l.eid) === '900'));
  r = await call('GET', `${P}/appointments`, tok.rn);
  check('the appointment reads "not yet documented" again', r.status === 200 && (r.body.appointments || []).some(a => String(a.eid) === '900' && !a.encounterUuid && a.state !== 'documented'), (r.body.appointments || []).map(a => [a.eid, a.state, a.encounterUuid]));
  r = await call('GET', `${P}/encounters`, tok.rn);
  check('deleted encounters are gone from the list', r.status === 200 && !r.body.encounters.some(e => [un, mistaken, second].includes(e.id)) && r.body.deletedCount >= 3, { n: r.body.deletedCount, ids: (r.body.encounters || []).map(e => e.id) });
  r = await call('GET', `${P}/encounters?includeDeleted=1`, tok.rn);
  const shown = r.body && (r.body.encounters || []).find(e => e.id === mistaken);
  check('"Show deleted" brings them back with who and why', shown && shown.noteStatus === 'voided' && shown.deleted && shown.deleted.reason === 'Wrong patient', shown);
  r = await call('GET', `${P}/chart`, tok.rn);
  check('a deleted note\'s vitals are not shown as a draft', !((r.body && r.body.draftVitals) || []).some(d => [un, mistaken].includes(d.encounterUuid)));


  console.log('\n── 13. Clinician signs with an ICD-10; billing finishes and submits ──');
  // Bethel's report, reproduced: her login cannot read OpenEMR's facility list,
  // and no admin or manager has read it yet, so there is no saved copy either.
  CLINICIANS_READ_FACILITIES = false;
  STORE.delete('openemr_facility_snapshot');
  const B = `/api/clinical/patients/${BILLPATIENT.id}`;
  r = await call('POST', `${B}/notes`, tok.fnp, { note: { kind: 'followup', chiefConcern: 'BP follow-up', subjective: 'Feels well', assessment: 'HTN, controlled', plan: 'Continue' } });
  const bv = r.body && r.body.encounterUuid;
  check('the FNP saves a note although her login cannot read facilities', r.status === 200 && !!bv, r.body);
  check('no place-of-service warning reaches the clinician', !/place of service|facility|POS/i.test(JSON.stringify((r.body && r.body.warnings) || [])), r.body && r.body.warnings);
  check('the reason is kept for billing instead', !!(record(bv) && record(bv).posMissingReason), record(bv) && record(bv).posMissingReason);
  r = await call('POST', `${B}/encounters/${bv}/sign`, tok.fnp, { attest: true, totalMinutes: '40' });
  check('with no ICD-10 the sign is refused, naming ICD-10 only', r.status === 409 && (r.body.codes || [r.body.code]).includes('SIGN_NO_DIAGNOSIS') && /ICD-10/.test(r.body.error) && !/CPT|place of service|POS/i.test(r.body.error), r.body);
  r = await call('PUT', `${B}/encounters/${bv}/coding`, tok.fnp, { diagnoses: [{ code: 'I10', description: 'Essential hypertension' }], services: [] });
  check('she adds the diagnosis', r.status === 200, r.body);
  r = await call('GET', `${B}/encounters/${bv}`, tok.fnp);
  check('her view carries no place of service at all', r.status === 200 && !('posCode' in (r.body.encounter || {})) && !('facilityId' in (r.body.encounter || {})) && r.body.billingReadiness === null, r.body && r.body.encounter);
  check('and she is ready to sign with no CPT', r.body.signReadiness && r.body.signReadiness.ok === true, r.body.signReadiness);
  // The documentation gate (2026-11-04): no total time and no recorded start
  // and end, so the visit cannot go to the coding queue. Prose is not a time.
  r = await call('POST', `${B}/encounters/${bv}/sign`, tok.fnp, { attest: true });
  check('with no total time the sign is refused, naming the time and nothing else', r.status === 409 && r.body.code === 'CODING_QUEUE_GATE' && JSON.stringify(r.body.missing) === '["total_time"]' && /total time in minutes/.test(r.body.error), r.body);
  r = await call('POST', `${B}/encounters/${bv}/sign`, tok.fnp, { attest: true, totalMinutes: 'about forty' });
  check('prose is refused as prose', r.status === 400 && r.body.code === 'TOTAL_TIME_NOT_A_NUMBER', r.body);
  check('and neither refusal signed anything', record(bv).billingStatus !== 'awaiting_billing' && !rows('encounter_attestations').some(a => a.encounterUuid === bv));
  r = await call('POST', `${B}/encounters/${bv}/sign`, tok.fnp, { attest: true, totalMinutes: '40' });
  check('the FNP signs with an ICD-10 and no CPT — THE OWNER REPORT, FIXED', r.status === 200 && record(bv).billingStatus === 'awaiting_billing', r.body);
  check('the total time is stored on the encounter as a number', record(bv).totalMinutes === 40 && record(bv).totalMinutesSource === 'entered', { m: record(bv).totalMinutes, s: record(bv).totalMinutesSource });
  check('nothing is billed yet', !EMR.charges.some(c => c.euuid === bv));
  r = await call('PUT', `${B}/encounters/${bv}/coding`, tok.fnp, { diagnoses: [{ code: 'I10' }], services: [{ code: '99349', dxLinks: ['I10'] }] });
  check('the note is locked to clinicians: she cannot add codes after signing', r.status === 409 && r.body.code === 'ENCOUNTER_WITH_BILLING', r.body);
  r = await call('GET', `${B}/chart`, tok.fnp);
  check('her chart banner carries no facility or POS', r.status === 200 && r.body.banner && !('facility' in r.body.banner), r.body && r.body.banner);
  r = await call('GET', `${B}/place-of-service`, tok.fnp);
  check('the visit-type catalog reaches her without any facility or POS', r.status === 200 && Array.isArray(r.body.appointmentTypes) && !('posCode' in r.body) && !('facilityId' in r.body) && !('facilities' in r.body), Object.keys(r.body || {}));
  r = await call('GET', '/api/clinical/facilities', tok.fnp);
  check('the facility list is billing\'s', r.status === 403 && r.body.code === 'BILLING_ONLY', r.body);
  r = await call('POST', `${B}/encounters/${bv}/billing-submit`, tok.fnp, { attest: true });
  check('a clinician cannot submit to billing', r.status === 403 && r.body.code === 'BILLING_ONLY', r.body);

  r = await call('GET', '/api/clinical/inbox', tok.mgr);
  const billItem = r.body && (r.body.items || []).find(i => i.encounterUuid === bv && i.kind === 'encounter_awaiting_billing');
  check('it reaches the manager\'s inbox as actionable', r.status === 200 && billItem && billItem.actionable === true, r.body);
  r = await call('GET', '/api/clinical/inbox', tok.fnp);
  const fnpItem = r.body && (r.body.items || []).find(i => i.encounterUuid === bv && i.kind === 'encounter_awaiting_billing');
  check('the FNP sees it waiting on billing, not on her', fnpItem && fnpItem.actionable === false && fnpItem.waitingOn === 'billing', fnpItem);
  r = await call('GET', '/api/clinical/encounters/queue?state=awaiting_billing', tok.mgr);
  check('the coding queue lists it under Awaiting billing', r.status === 200 && (r.body.encounters || []).some(e => e.encounterUuid === bv), r.body);
  r = await call('GET', `${B}/encounters/${bv}`, tok.mgr);
  check('billing sees what is missing before submitting', r.status === 200 && r.body.billingReadiness && r.body.billingReadiness.missing.includes('service') && r.body.billingActions.canSubmit === true, r.body && r.body.billingReadiness);
  r = await call('PUT', `${B}/encounters/${bv}/coding`, tok.mgr, { diagnoses: [{ code: 'E11.9' }], services: [{ code: '99349', dxLinks: ['E11.9'] }] });
  check('billing cannot change the diagnoses', r.status === 409 && r.body.code === 'DX_LOCKED_AFTER_SIGN', r.body);
  r = await call('PUT', `${B}/encounters/${bv}/coding`, tok.mgr, { diagnoses: [{ code: 'I10', description: 'Essential hypertension' }], services: [{ code: '99349', dxLinks: ['I10'], modifiers: ['25'] }] });
  check('billing adds the service code and modifier', r.status === 200 && record(bv).services.length === 1 && record(bv).services[0].modifiers.includes('25'), r.body);
  check('the rendering clinician is still the FNP, not the manager', record(bv).renderingProvider && record(bv).renderingProvider.id === FNP.id, record(bv).renderingProvider);
  r = await call('POST', `${B}/encounters/${bv}/billing-submit`, tok.mgr, {});
  check('submitting needs billing\'s attestation', r.status === 400 && r.body.code === 'BILLING_NO_ATTEST', r.body);
  console.log('\n── 13b. B1: the insurance check gates the CLAIM, never the signature ──');
  check('the note was signed with the coverage unverified', record(bv).billingStatus === 'awaiting_billing');
  r = await call('POST', `${B}/encounters/${bv}/billing-submit`, tok.mgr, { attest: true });
  check('an unverified primary payer refuses the claim, by name', r.status === 409 && r.body.code === 'BILLING_INSURANCE_UNVERIFIED' && /Cannot submit to billing: Medicare coverage is unverified\./.test(r.body.error), r.body);
  check('and the refusal wrote nothing', record(bv).billingStatus === 'awaiting_billing' && !EMR.charges.some(c => c.euuid === bv));
  r = await call('POST', `${B}/encounters/${bv}/billing-submit`, tok.mgr, { attest: true, insuranceOverride: { reason: 'Checked by phone' } });
  check('a manager cannot override the insurance check (admin only)', r.status === 403 && r.body.code === 'BILLING_INSURANCE_UNVERIFIED', r.body);
  r = await call('GET', `${B}/insurance`, tok.fnp);
  check('the insurance screen is billing\'s', r.status === 403, r.body);
  r = await call('GET', `${B}/insurance`, tok.mgr);
  const bpay = r.body && (r.body.payers || [])[0];
  check('billing reads one canonical payer: Original Medicare, primary, MBI normalised', r.status === 200 && bpay && bpay.kind === 'medicare_ffs' && bpay.rank === 'primary' && bpay.memberId === '1EG4TE5MK72' && bpay.memberIdValid === true, r.body);
  r = await call('POST', `${B}/insurance-verification`, tok.mgr, { rank: 'primary', status: 'verified', method: 'availity_portal', planTypeAsFound: 'medicare_advantage', payerAsFound: 'Humana Gold Plus HMO' });
  check('verifying an Advantage plan against Original Medicare records a MISMATCH', r.status === 200 && r.body.verification.status === 'mismatch' && r.body.verification.recorded.kind === 'medicare_ffs' && r.body.verification.planTypeAsFound === 'medicare_advantage', r.body);
  r = await call('GET', `${B}/chart`, tok.fnp);
  const bv_ins = r.body && r.body.banner && r.body.banner.insurance;
  check('the clinician\'s banner shows BOTH values of the mismatch', bv_ins && bv_ins.verification.status === 'mismatch' && bv_ins.verification.found.payer === 'Humana Gold Plus HMO' && bv_ins.verification.recorded.planType === 'Original Medicare', bv_ins);
  r = await call('POST', `${B}/encounters/${bv}/billing-submit`, tok.mgr, { attest: true });
  check('a mismatch refuses the claim', r.status === 409 && r.body.code === 'BILLING_INSURANCE_MISMATCH', r.body);
  r = await call('GET', '/api/clinical/insurance-companies', tok.mgr);
  check('billing reads OpenEMR\'s insurance-company list', r.status === 200 && r.body.companies[0].id === '33', r.body);
  r = await call('POST', `${B}/insurance-verification`, tok.mgr, { rank: 'primary', status: 'verified', method: 'availity_portal', planTypeAsFound: 'medicare_ffs', payerAsFound: 'Medicare Part B', openEmrInsuranceCompanyId: '33' });
  check('a verified check is recorded', r.status === 200 && r.body.verification.status === 'verified', r.body);
  const insRow = EMR.insurance.find(x => x.puuid === 'uuid-bill-patient');
  check('and the row reaches OpenEMR as the primary policy, self-subscriber, no SSN', insRow && insRow.type === 'primary' && insRow.provider === '33' && insRow.policy_number === '1EG4TE5MK72' && insRow.subscriber_relationship === 'self' && insRow.date === '2025-01-01' && !('subscriber_ss' in insRow), insRow);
  check('the verification is kept as history', (STORE.get('insurance_verification_events') || []).filter(e => e.clientId === BILLPATIENT.id).length === 2);
  // Phase 4.2: billing put modifier 25 on 99349, so the rendering clinician's
  // reason is required before anything posts.
  r = await call('POST', `${B}/encounters/${bv}/billing-submit`, tok.mgr, { attest: true });
  check('modifier 25 with no clinician reason refuses Submit, naming the line', r.status === 409 && (r.body.findings || []).some(f => f.code === 'MODIFIER_NOT_JUSTIFIED' && /99349/.test(f.fieldLabel)), r.body);
  r = await call('GET', `${B}/encounters/${bv}`, tok.fnp);
  check('the clinician sees the modifier that needs her reason', r.status === 200 && (r.body.modifierJustifications || []).some(x => x.key === '99349-25' && !x.justification), r.body && r.body.modifierJustifications);
  r = await call('POST', `${B}/encounters/${bv}/modifier-justification`, tok.mgr, { code: '99349', modifier: '25', text: 'Billing cannot say this for her.' });
  check('billing cannot record the clinician\'s reason', r.status === 403, r.body);
  r = await call('POST', `${B}/encounters/${bv}/modifier-justification`, tok.fnp, { code: '99349', modifier: '59', text: 'Not on this line at all.' });
  check('a modifier that is not on the visit is refused', r.status === 404 && r.body.code === 'MODIFIER_LINE_NOT_FOUND', r.body);
  r = await call('POST', `${B}/encounters/${bv}/modifier-justification`, tok.fnp, { code: '99349', modifier: '25', text: 'Medication review for worsening dizziness, separate from the BP follow-up.' });
  check('the FNP records why', r.status === 200 && record(bv).modifierJustifications['99349-25'].by.id === FNP.id, r.body);
  check('the activity log carries the line, never the reason', !JSON.stringify(rows('activity_log').filter(a => a.action === 'modifier_justification_recorded')).includes('dizziness'));

  // The claim scrub at Submit (2026-11-04): the billing facility's NPI is gone
  // from its OpenEMR record, so nothing may post.
  FACILITIES[0].facility_npi = '';
  r = await call('POST', `${B}/encounters/${bv}/billing-submit`, tok.mgr, { attest: true });
  check('a scrub blocker refuses Submit, naming the field', r.status === 409 && r.body.code === 'CLAIM_SCRUB_BLOCKED' && (r.body.findings || []).some(f => f.code === 'BILLING_FACILITY_NPI' && /Vinings office/.test(f.fieldLabel)), r.body);
  check('and nothing posted', record(bv).billingStatus === 'awaiting_billing' && !EMR.charges.some(c => c.euuid === bv));
  FACILITIES[0].facility_npi = '1538078357';
  r = await call('POST', `${B}/encounters/${bv}/billing-submit`, tok.mgr, { attest: true });
  check('billing submits', r.status === 200 && record(bv).billingStatus === 'billed' && record(bv).insuranceCheck.status === 'verified', r.body);
  check('the place of service was stamped from the patient\'s facility with billing\'s login', EMR.encounters.get(bv).pos_code === '12' && String(EMR.encounters.get(bv).facility_id) === '5', EMR.encounters.get(bv));
  const posted = EMR.charges.filter(c => c.euuid === bv);
  check('the charge posted once, with the FNP as rendering provider', posted.length === 1 && posted[0].code === '99349' && posted[0].provider_id === 7, posted);
  r = await call('POST', `${B}/encounters/${bv}/billing-submit`, tok.mgr, { attest: true });
  check('it cannot be submitted twice', r.status === 409 && r.body.code === 'BILLING_SUBMITTED', r.body);
  r = await call('PUT', `${B}/encounters/${bv}/coding`, tok.mgr, { diagnoses: [{ code: 'I10' }], services: [] });
  check('codes lock for everyone once submitted', r.status === 409 && r.body.code === 'BILLING_SUBMITTED', r.body);

  console.log('\n── 13c. The hold queue: scrub, a Fee Sheet edit, and a person releases (2026-11-04) ──');
  r = await call('GET', `${B}/encounters/${bv}/claim-scrub`, tok.fnp);
  check('the scrub is billing\'s screen, never a clinician\'s', r.status === 403, r.body);
  r = await call('GET', `${B}/encounters/${bv}/claim-scrub`, tok.mgr);
  const sc = r.body || {};
  check('after submission it checks the lines OpenEMR holds', r.status === 200 && sc.phase === 'final' && sc.holdState === 'held', sc);
  check('the $0 line blocks, naming the line', (sc.findings || []).some(f => f.severity === 'block' && f.code === 'LINE_PRICE_ZERO' && /Line 1 \(99349\)/.test(f.fieldLabel)), sc.findings);
  check('modifier 25 alone is a warning, listed in full', (sc.findings || []).some(f => f.severity === 'warn' && f.code === 'MODIFIER_25_ALONE'), sc.findings);
  check('blockers come first, and every finding names its field', (sc.findings || []).every(f => f.field && f.fieldLabel && f.message) && sc.findings[0].severity === 'block', sc.findings);
  r = await call('GET', '/api/clinical/encounters/queue?state=held', tok.mgr);
  const qrow = r.body && (r.body.encounters || []).find(e => e.encounterUuid === bv);
  check('the hold queue lists it with both counts side by side', r.status === 200 && qrow && qrow.scrub && qrow.scrub.block >= 1 && qrow.scrub.warn >= 1 && qrow.holdState === 'held' && r.body.held.count >= 1, r.body);
  r = await call('GET', '/api/clinical/encounters/queue?state=all', tok.fnp);
  check('a clinician\'s queue carries no scrub at all', r.status === 200 && !(r.body.encounters || []).some(e => e.scrub) && r.body.held === null, r.body && r.body.held);
  r = await call('POST', `${B}/encounters/${bv}/claim-release`, tok.mgr, { warningsReviewed: true });
  check('release is refused while the $0 line is open', r.status === 409 && r.body.code === 'CLAIM_SCRUB_BLOCKED' && /LINE|price|\$0/i.test(r.body.error), r.body);
  check('and nothing was released', !record(bv).claimRelease);
  // Billing Manager: the price is corrected, and then someone edits the Fee
  // Sheet directly, adding a line that may never be billed with 99349.
  EMR.charges.find(c => c.euuid === bv && c.code === '99349').fee = 180;
  STORE.set('gfc_ncci_ptp_edits', [{ column1Code: '99349', column2Code: '99350', modifierIndicator: 0 }]);
  EMR.charges.push({ id: String(++EMR.seq), euuid: bv, code: '99350', code_type: 'CPT4', units: 1, modifier: '', fee: 245, diagnoses: [{ code_type: 'ICD10', code: 'I10' }] });
  r = await call('POST', `${B}/encounters/${bv}/claim-release`, tok.mgr, { warningsReviewed: true });
  check('A FEE SHEET EDIT AFTER SUBMISSION IS CAUGHT AT RELEASE', r.status === 409 && (r.body.findings || []).some(f => f.code === 'NCCI_PTP_BLOCKED') && !(r.body.findings || []).some(f => f.code === 'LINE_PRICE_ZERO'), r.body);
  EMR.charges.find(c => c.euuid === bv && c.code === '99350').activity = 0;
  STORE.set('gfc_ncci_ptp_edits', []);
  r = await call('POST', `${B}/encounters/${bv}/claim-release`, tok.mgr, {});
  check('the warnings must be confirmed as reviewed', r.status === 400 && r.body.code === 'CLAIM_WARNINGS_NOT_REVIEWED', r.body);
  r = await call('POST', `${B}/encounters/${bv}/claim-release`, tok.fnp, { warningsReviewed: true });
  check('a clinician cannot release a claim', r.status === 403, r.body);
  r = await call('POST', `${B}/encounters/${bv}/claim-release`, tok.mgr, { warningsReviewed: true });
  check('a person releases it once it is clean', r.status === 200 && record(bv).claimRelease && record(bv).claimRelease.by.id === MGR.id && record(bv).claimRelease.lines[0].fee === 180, r.body);
  const relLog = rows('activity_log').find(a => a.action === 'claim_released');
  check('the release is logged with codes only, no patient name', relLog && relLog.details.lineCodes.includes('99349') && !JSON.stringify(relLog.details).includes('Probe Patient'), relLog);
  r = await call('POST', `${B}/encounters/${bv}/claim-release`, tok.mgr, { warningsReviewed: true });
  check('it cannot be released twice', r.status === 409 && r.body.code === 'CLAIM_ALREADY_RELEASED', r.body);
  // The billing page (2026-11-04): its history and its OpenEMR connection check.
  r = await call('GET', '/api/clinical/encounters/queue?state=released', tok.mgr);
  check('the billing page lists a released claim under Released', r.status === 200 && (r.body.encounters || []).some(e => e.encounterUuid === bv) && r.body.counts.released >= 1, r.body && r.body.counts);
  r = await call('GET', '/api/clinical/encounters/queue?state=released', tok.fnp);
  check('a clinician\'s Released list is empty: it is billing\'s', r.status === 200 && (r.body.encounters || []).length === 0, r.body && r.body.encounters);
  r = await call('GET', '/api/clinical/billing/connection', tok.mgr);
  const conn = r.body || {};
  check('billing reads the OpenEMR connection check, every link named', r.status === 200 && Array.isArray(conn.checks) &&
    ['emr_signin', 'billing_npi', 'billing_facility', 'code_catalog', 'ncci', 'clearinghouse'].every(k => conn.checks.some(c => c.key === k)), conn);
  check('and the clearinghouse is never green without a mailbox check', (conn.checks || []).find(c => c.key === 'clearinghouse').state !== 'ok', conn.checks);
  r = await call('GET', '/api/clinical/billing/connection', tok.fnp);
  check('a clinician is refused the billing connection check', r.status === 403, r.body);
  console.log('\n── 13d. Clinical fact extraction: the route and its refusals (Phase 2, 2026-11-04) ──');
  r = await call('POST', `${B}/encounters/${bv}/ai/extract-mdm`, tok.mgr, {});
  check('starting an extraction needs clinical write access', r.status === 403, r.body);
  r = await call('POST', `${B}/encounters/no-such-encounter/ai/extract-mdm`, tok.fnp, {});
  check('an unknown encounter is refused by name', r.status === 404 && r.body.code === 'ENCOUNTER_NOT_FOUND', r.body);
  const aiBefore = rows('ai_reviews').length;
  r = await call('POST', `${B}/encounters/${bv}/ai/extract-mdm`, tok.fnp, {});
  check('with Gemini not configured it is refused, naming the blockers', r.status === 503 && r.body.code === 'MODEL_BOUNDARY_REFUSED' && Array.isArray(r.body.blockers) && r.body.blockers.length > 0, r.body);
  check('and the refusal wrote no row and no pointer', rows('ai_reviews').length === aiBefore && !record(bv).latestMdmExtractionId);
  r = await call('POST', `${B}/encounters/${bv}/ai/suggest-diagnoses`, tok.mgr, {});
  check('diagnosis suggestions need clinical write access', r.status === 403, r.body);
  r = await call('POST', `${B}/encounters/${bv}/ai/suggest-diagnoses`, tok.fnp, {});
  check('with Gemini off, suggestions are refused naming the blockers, and nothing is written', r.status === 503 && r.body.code === 'MODEL_BOUNDARY_REFUSED' && rows('ai_reviews').length === aiBefore, r.body);
  console.log('\n── 13e. Phase 3: the clinician confirms facts, rules derive the level (2026-11-04) ──');
  r = await call('POST', `${B}/notes`, tok.fnp, { note: { kind: 'followup', chiefConcern: 'BP recheck', assessment: 'HTN worsening', plan: 'Stop lisinopril. Total time 65 minutes.' } });
  const lvx = r.body && r.body.encounterUuid;
  check('a visit to derive a level for', r.status === 200 && !!lvx, r.body);
  r = await call('PUT', `${B}/encounters/${lvx}/coding`, tok.fnp, { diagnoses: [{ code: 'I10', description: 'Essential hypertension' }], services: [] });
  // A finished extraction, exactly as the Phase 2 job stores it (no Gemini here).
  const exId = 'aimdm_probe_1';
  STORE.set('ai_reviews', rows('ai_reviews').concat([{ id: exId, clientId: BILLPATIENT.id, encounterUuid: lvx, purpose: 'mdm_extraction', status: 'done', at: new Date().toISOString(),
    output: { problemsAddressed: [{ description: 'Hypertension', status: 'worsening', management: 'medication', quote: 'HTN worsening', quoteVerified: true }],
      dataReviewed: [], risk: [{ factor: 'prescription_management', detail: 'Stopped lisinopril', quote: 'Stop lisinopril.', quoteVerified: true }],
      time: { totalMinutes: 65, statementPresent: true, quote: 'Total time 65 minutes.', quoteVerified: true }, unreadable: [] } }]));
  const confirmed = { problemsAddressed: [{ description: 'Hypertension', status: 'worsening', management: 'medication', quote: 'HTN worsening' }],
    dataReviewed: [], risk: [{ factor: 'prescription_management', detail: 'Stopped lisinopril', quote: 'Stop lisinopril.' }], time: { statementPresent: true, totalMinutes: 65 } };
  r = await call('POST', `${B}/encounters/${lvx}/em-derivation`, tok.mgr, { extractionId: exId, facts: confirmed });
  check('confirming facts needs clinical write access', r.status === 403, r.body);
  r = await call('POST', `${B}/encounters/${lvx}/em-derivation`, tok.fnp, { extractionId: 'nope', facts: confirmed });
  check('an extraction from another visit is refused', r.status === 404 && r.body.code === 'EM_NO_EXTRACTION', r.body);
  r = await call('POST', `${B}/encounters/${lvx}/em-derivation`, tok.fnp, { extractionId: exId, facts: confirmed });
  const der = r.body && r.body.emDerivation;
  check('the FNP confirms; the stated 65 minutes support 99350, higher than MDM, so time is the default', r.status === 200 && der && der.finalCode === '99350' && der.defaultCode === '99350' && der.finalBasis === 'time' && der.override === false && /reached from total time: 65 minutes/.test(der.explanation), r.body);
  check('the claim is pre-filled with the derived E/M, marked suggested', (record(lvx).services || []).some(s => s.code === '99350' && s.suggested), record(lvx).services);
  check('both candidates are presented to her', der && der.candidates.map(c => `${c.basis}:${c.code}`).join(',') === 'mdm:99349,time:99350', der && der.candidates);
  check('SHE IS NEVER SHOWN THE FLAG', der && !('flag' in der), der);
  check('but it is on the record, for the coder', record(lvx).emDerivation.flag && record(lvx).emDerivation.flag.code === 'LEVEL_AMBIGUOUS');
  r = await call('POST', `${B}/encounters/${lvx}/em-derivation`, tok.fnp, { extractionId: exId, facts: confirmed, chooseMdm: true });
  check('she may take the MDM level instead, recorded as an override', r.status === 200 && r.body.emDerivation.finalCode === '99349' && r.body.emDerivation.override === true, r.body);
  check('re-confirming replaces the suggested E/M rather than stacking a second one', (record(lvx).services || []).filter(s => /^99\d{3}$/.test(s.code)).map(s => s.code).join(',') === '99349', record(lvx).services);
  r = await call('POST', `${B}/encounters/${lvx}/em-derivation`, tok.fnp, { extractionId: exId, facts: confirmed });
  const evs = rows('em_derivations').filter(e => e.encounterUuid === lvx);
  check('every confirmation is an audit row: extracted, confirmed, derived, final, who, override', evs.length === 3 && evs[1].derivedCode === '99350' && evs[1].finalCode === '99349' && evs[1].override === true && evs[2].finalCode === '99350' && evs[2].by.id === FNP.id && evs[2].extractedFacts && evs[2].confirmedFacts, evs);
  r = await call('GET', `${B}/encounters/${lvx}`, tok.fnp);
  check('her encounter view carries the level and no flag', r.status === 200 && r.body.emDerivation && r.body.emDerivation.finalCode === '99350' && !('flag' in r.body.emDerivation), r.body && r.body.emDerivation);
  r = await call('GET', `${B}/encounters/${lvx}`, tok.mgr);
  check('billing\'s view carries the flag and its absences', r.body.emDerivation && r.body.emDerivation.flag && r.body.emDerivation.flag.candidates.length === 2, r.body && r.body.emDerivation);
  r = await call('GET', '/api/clinical/encounters/queue?state=level_flags', tok.mgr);
  check('the coder\'s Level Review lists it', r.status === 200 && (r.body.encounters || []).some(e => e.encounterUuid === lvx && e.levelFlag), r.body);
  r = await call('POST', `${B}/encounters/${lvx}/em-derivation/flag/resolve`, tok.fnp, { resolution: 'ok' });
  check('a clinician cannot resolve the flag', r.status === 403, r.body);
  r = await call('POST', `${B}/encounters/${lvx}/em-derivation/flag/resolve`, tok.mgr, { resolution: '' });
  check('resolving needs a note', r.status === 400 && r.body.code === 'EM_FLAG_NOTE_REQUIRED', r.body);
  r = await call('POST', `${B}/encounters/${lvx}/em-derivation/flag/resolve`, tok.mgr, { resolution: 'Time statement confirmed against the note.' });
  check('billing resolves it; it stays on the record, resolved', r.status === 200 && record(lvx).emDerivation.flag.resolvedAt && record(lvx).emDerivation.flag.resolvedBy.id === MGR.id);
  r = await call('GET', '/api/clinical/encounters/queue?state=level_flags', tok.mgr);
  check('a resolved flag leaves Level Review', !(r.body.encounters || []).some(e => e.encounterUuid === lvx));
  r = await call('GET', '/api/clinical/reports/em-distribution', tok.fnp);
  check('the distribution report is billing\'s', r.status === 403, r.body);
  r = await call('GET', `/api/clinical/reports/em-distribution?month=${new Date().toISOString().slice(0, 7)}`, tok.mgr);
  check('billing reads it, per clinician, against last month', r.status === 200 && Array.isArray(r.body.clinicians) && !!r.body.priorMonth, r.body);
  const derLog = rows('activity_log').filter(a => a.action === 'em_level_derived');
  check('the activity log carries codes, never a fact or a quote', derLog.length >= 2 && !JSON.stringify(derLog).includes('lisinopril'), derLog);

  console.log('\n── 13f. Phase 3b: service selection (2026-11-04) ──');
  r = await call('GET', '/api/clinical/service-selection/families', tok.fnp);
  check('the code helper is billing\'s', r.status === 403, r.body);
  r = await call('GET', '/api/clinical/service-selection/families', tok.mgr);
  check('billing gets every family with the fields it asks for', r.status === 200 && r.body.families.length === 8 && r.body.families.every(f => Array.isArray(f.fields)), r.body);
  r = await call('POST', '/api/clinical/service-selection', tok.mgr, { family: 'psychotherapy', input: { minutes: 35 } });
  check('35 minutes of psychotherapy is 90832, flagged near 90834', r.status === 200 && r.body.codes[0].code === '90832' && r.body.reviewFlag && r.body.reviewFlag.next === '90834', r.body);
  r = await call('POST', '/api/clinical/service-selection', tok.mgr, { family: 'annual_wellness', clientId: BILLPATIENT.id, input: {} });
  check('an AWV with none on file is G0438, and says another practice\'s claim is not seen', r.status === 200 && r.body.codes[0].code === 'G0438' && /Palmetto eServices/.test(r.body.notes[0]), r.body);
  r = await call('POST', '/api/clinical/service-selection', tok.mgr, { family: 'invented', input: {} });
  check('an unknown family is refused by name', r.status === 400 && r.body.code === 'SERVICE_FAMILY_UNKNOWN', r.body);

  r = await call('GET', '/api/clinical/encounters/queue?state=held', tok.mgr);
  check('a released claim leaves the hold queue', r.status === 200 && !(r.body.encounters || []).some(e => e.encounterUuid === bv), r.body);

  console.log('\n── 14. The saved facility list gives clinicians\' visits their POS ──');
  check('billing\'s read saved a copy of the facility list', ((STORE.get('openemr_facility_snapshot') || {}).facilities || []).some(f => f.id === '5' && f.pos_code === '12'));
  r = await call('POST', `${B}/notes`, tok.fnp, { note: { kind: 'followup', chiefConcern: 'Second visit' } });
  const bv2 = r.body && r.body.encounterUuid;
  check('a new visit the FNP creates now carries POS 12 without her reading facilities', r.status === 200 && EMR.encounters.get(bv2).pos_code === '12' && !record(bv2).posMissingReason, EMR.encounters.get(bv2));
  r = await call('POST', '/api/clinical/facilities/sync', tok.fnp, {});
  check('only billing can sync the facility list', r.status === 403, r.body);
  r = await call('POST', '/api/clinical/facilities/sync', tok.mgr, {});
  check('a manager syncs it', r.status === 200 && /Synced 2/.test(r.body.message), r.body);
  r = await call('PUT', `${B}/encounters/${bv2}/coding`, tok.fnp, { diagnoses: [{ code: 'I10' }], services: [] });
  r = await call('POST', `${B}/encounters/${bv2}/sign`, tok.fnp, { attest: true, totalMinutes: '40' });
  check('signed and sent to billing', r.status === 200 && record(bv2).billingStatus === 'awaiting_billing', r.body);
  r = await call('POST', `${B}/encounters/${bv2}/billing-submit`, tok.mgr, { noCharge: true, reason: '' });
  check('no charge needs a reason', r.status === 400 && r.body.code === 'NO_CHARGE_REASON', r.body);
  r = await call('POST', `${B}/encounters/${bv2}/billing-submit`, tok.mgr, { noCharge: true, reason: 'Courtesy follow-up' });
  check('billing closes it with no charge', r.status === 200 && record(bv2).billingStatus === 'no_charge' && !EMR.charges.some(c => c.euuid === bv2), r.body);
  CLINICIANS_READ_FACILITIES = true;

  console.log('\n── 15. A phone call / care-management note (owner, 2026-10-02) ──');
  // What the note screen sends for the phone type: a follow-up-shaped note,
  // phone modality, no location, no vitals.
  const PH = `/api/clinical/patients/${PHONEPATIENT.id}`;
  const PHONE_NOTE = {
    kind: 'followup', visit: { appointmentType: 'pc_phone_ccm', modality: 'phone', location: '' },
    chiefConcern: '', subjective: '', assessment: '', plan: '',
    sections: { callNote: 'Monthly CCM call with patient and daughter. BP 130s/80s at home.' }, vitals: {}
  };
  r = await call('POST', `${PH}/notes`, tok.fnp, { note: PHONE_NOTE });
  const ph = r.body && r.body.encounterUuid;
  check('the phone note saves', r.status === 200 && !!ph, r.body);
  check('it is stored as a phone call with no location', record(ph).visit && record(ph).visit.appointmentType === 'pc_phone_ccm' && record(ph).visit.modality === 'phone' && !record(ph).visit.location, record(ph).visit);
  check('it does NOT mark the patient\'s initial visit as done', !rows('users').find(u => u.id === PHONEPATIENT.id).clinicalInitialVisit);
  r = await call('PUT', `${PH}/encounters/${ph}/coding`, tok.fnp, { diagnoses: [{ code: 'I10', description: 'Essential hypertension' }], services: [] });
  r = await call('PUT', `${PH}/encounters/${ph}/note`, tok.fnp, { note: { ...PHONE_NOTE, sections: { callNote: PHONE_NOTE.sections.callNote + ' Continue lisinopril; call back in 4 weeks. 22 minutes.' } }, baseVersion: 1 });
  check('the one call note is updated', r.status === 200, r.body);
  check('the call is one section and nothing else', JSON.stringify(Object.keys(record(ph).note.sections || {})) === '["callNote"]' && !record(ph).note.assessment && !record(ph).note.plan, record(ph).note);
  r = await call('POST', `${PH}/encounters/${ph}/sign`, tok.fnp, { attest: true, totalMinutes: '40' });
  check('the phone note signs and goes to billing', r.status === 200 && record(ph).billingStatus === 'awaiting_billing', r.body);
  check('no vitals row was written for a phone call', !EMR.vitals.some(v => v.euuid === ph));
  check('nothing was billed by signing', !EMR.charges.some(c => c.euuid === ph));

  console.log('\n── 16. A social worker\'s visit end to end (owner, 2026-10-11) ──');
  const SWN = (extra) => ({ kind: 'hp', vitals: { hr: '88' },
    visit: { appointmentType: 'sw_psychosocial', modality: 'in_person', location: 'home' },
    sections: { referralReason: 'Referred by PCP for caregiver strain.', livingSituation: 'Lives with daughter.',
      familySupport: 'Daughter, son nearby.', psychosocialHistory: 'Retired teacher.', financialBenefits: 'Medicare + Medicaid.',
      legalPlanning: 'Daughter is POA.', sdohNeeds: 'Transportation to appointments.', strengthsCoping: 'Faith community.',
      swAssessment: 'Moderate caregiver strain; transport barrier.', swPlan: 'Refer to county transport program.',
      followUp: 'Two weeks.', contactTime: '55 minutes', ...extra } });
  r = await call('POST', `${PH}/notes`, tok.lcsw, { note: SWN({}) });
  const sw = r.body && r.body.encounterUuid;
  check('an LCSW saves a psychosocial assessment', r.status === 200 && !!sw, r.body);
  check('it is never an H&P and carries no vitals', record(sw).note.kind === 'followup' && !Object.keys(record(sw).note.vitals || {}).length, record(sw).note);
  r = await call('POST', `${PH}/encounters/${sw}/screenings`, tok.lcsw, { instrument: 'phq9', score: 11 });
  check('a PHQ-9 without item 9 is refused', r.status === 400 && r.body.code === 'SCREENING_ITEM9_REQUIRED', r.body);
  r = await call('POST', `${PH}/encounters/${sw}/screenings`, tok.lcsw, { instrument: 'phq9', score: 11, item9: 1 });
  check('a PHQ-9 is recorded and flags item 9', r.status === 200 && r.body.screening.interpretation === 'Moderate' && (r.body.warnings || []).some(w => /item 9/.test(w)), r.body);
  check('the screening reaches the OpenEMR note', /SCREENINGS RECORDED[\s\S]*PHQ-9 11\/27/.test(narrativeText(sw)));
  r = await call('POST', `${PH}/encounters/${sw}/screenings`, tok.view, { instrument: 'gad7', score: 3 });
  check('a View-only manager cannot record a screening', r.status === 403, r.body);
  r = await call('GET', `${PH}/encounters/${sw}`, tok.lcsw);
  check('the encounter lists the screening and says the note is sections-only', r.status === 200 && (r.body.screenings || []).length === 1 && r.body.sectionsOnly === true, { s: r.body.screenings, so: r.body.sectionsOnly });
  r = await call('PUT', `${PH}/encounters/${sw}/coding`, tok.lcsw, { diagnoses: [{ code: 'Z63.6', description: 'Dependent relative needing care at home' }], services: [] });
  check('the LCSW codes a diagnosis', r.status === 200, r.body);
  r = await call('POST', `${PH}/encounters/${sw}/sign`, tok.lcsw, { attest: true, totalMinutes: '40' });
  check('signing waits for the risk assessment item 9 calls for', r.status === 409 && r.body.code === 'SIGN_SCREENING_NEEDS_RISK', r.body);
  r = await call('POST', `${PH}/encounters/${sw}/risk-assessment`, tok.lcsw, { suicide: 'low', homicide: 'none', selfNeglect: 'none', protectiveFactors: 'Faith, family' });
  check('the LCSW records the risk assessment', r.status === 200, r.body);
  r = await call('POST', `${PH}/encounters/${sw}/sign`, tok.lcsw, { attest: true, totalMinutes: '40' });
  check('the LCSW signs the psychosocial assessment', r.status === 200 && record(sw).billingStatus === 'awaiting_billing', r.body);
  check('no vitals row was written for a social work note', !EMR.vitals.some(v => v.euuid === sw));

  r = await call('POST', `${PH}/notes`, tok.lmsw, { note: { kind: 'followup', visit: { appointmentType: 'sw_therapy', modality: 'telehealth', location: 'home' }, sections: { sessionFocus: 'x' } } });
  check('an LMSW is refused a therapy note', r.status === 403 && r.body.code === 'SOCIAL_WORK_TYPE_ONLY', r.body);
  r = await call('POST', `${PH}/notes`, tok.rn, { note: { kind: 'followup', visit: { appointmentType: 'sw_therapy', modality: 'telehealth', location: 'home' }, sections: { sessionFocus: 'x' } } });
  check('an RN is refused a therapy note', r.status === 403 && r.body.code === 'PSYCHOTHERAPY_NOT_RN', r.body);

  console.log('\n── 17. A follow-up is a SOAP note, never an H&P (owner, 2026-10-12) ──');
  // The reported bug, sent exactly as the Visit tab used to send it: a
  // follow-up by video, posted as kind 'hp', with no blood pressure at all.
  const FU = {
    kind: 'hp', visit: { appointmentType: 'pc_follow_up', modality: 'telehealth', location: 'home' },
    chiefConcern: 'Blood pressure follow-up', subjective: 'Taking lisinopril daily; no dizziness.',
    objective: 'Alert, speaking in full sentences on video.', assessment: 'Hypertension, controlled.',
    plan: 'Continue lisinopril 10 mg.', vitals: {},
    sections: { medReconciliation: 'Reviewed; no changes.', followUp: 'Four weeks.', mdmOrTime: '20 minutes total.' }
  };
  r = await call('POST', `${PH}/notes`, tok.fnp, { note: FU });
  const fu = r.body && r.body.encounterUuid;
  check('a telehealth follow-up sent as an H&P saves', r.status === 200 && !!fu, r.body);
  check('the server stores it as a follow-up, not an H&P', record(fu).note.kind === 'followup', record(fu).note.kind);
  check('it does NOT mark the patient\'s initial visit as done', !rows('users').find(u => u.id === PHONEPATIENT.id).clinicalInitialVisit);
  r = await call('GET', `${PH}/encounters/${fu}`, tok.fnp);
  check('the encounter serves the SOAP template and the type name', r.status === 200 && r.body.noteTypeLabel === 'Follow-up' &&
    JSON.stringify((r.body.noteSections || []).slice(0, 7).map(s => s.key)) === JSON.stringify(['chiefComplaint', 'subjective', 'medReconciliation', 'vitals', 'physicalExam', 'assessment', 'plan']),
    { label: r.body.noteTypeLabel, keys: (r.body.noteSections || []).map(s => s.key) });
  check('by video, vitals and exam are offered, not required', (r.body.noteSections || []).filter(s => ['vitals', 'physicalExam'].includes(s.key)).every(s => s.required === false && s.patientReported === true));
  check('medication reconciliation is in OpenEMR\'s Objective field', /MEDICATION RECONCILIATION/.test((narrative(fu) || {}).objective || '') && !/MEDICATION RECONCILIATION/.test((narrative(fu) || {}).subjective || ''), narrative(fu));
  r = await call('PUT', `${PH}/encounters/${fu}/coding`, tok.fnp, { diagnoses: [{ code: 'I10', description: 'Essential hypertension' }], services: [] });
  r = await call('POST', `${PH}/encounters/${fu}/sign`, tok.fnp, { attest: true, totalMinutes: '40' });
  check('it signs with NO blood pressure in either arm', r.status === 200 && record(fu).billingStatus === 'awaiting_billing', r.body);

  console.log('\n── 18. A Care Coordinator prepares and saves notes; a clinician signs ──');
  {
    const st = await call('GET', '/api/clinical/status', tok.coord);
    check('the coordinator is told they can document, not sign', st.status === 200 && st.body.access && st.body.access.canDocument === true && st.body.access.canWrite === false, st.body && st.body.access);
    r = await call('PUT', `${PH}/visit/draft`, tok.coord, { draft: { chiefConcern: 'Coordinator scratch' } });
    check('the coordinator saves a scratch draft', r.status === 200, r.body);
    const CN = { kind: 'followup', visit: { appointmentType: 'pc_follow_up', modality: 'in_person', location: 'home' },
      chiefConcern: 'Prepared by coordinator', subjective: 'Daughter reports better appetite.', objective: 'Alert, steady gait.', assessment: 'Stable', plan: 'Continue current plan',
      vitals: { bpRightSys: '122', bpRightDia: '76', hr: '72' }, sections: { medReconciliation: 'Bottles checked.', followUp: 'Two weeks.', mdmOrTime: '20 minutes.' } };
    r = await call('POST', `${PH}/notes`, tok.coord, { note: CN });
    const cn = r.body && r.body.encounterUuid;
    check('the coordinator saves a new note', r.status === 200 && !!cn, r.body);
    check('it is stored at version 1 with their text', cn && record(cn) && record(cn).noteVersion === 1 && record(cn).note.chiefConcern === 'Prepared by coordinator');
    check('the save is in OpenEMR under their name', cn && /Cora Lane/.test(narrativeText(cn)));
    r = await call('GET', `${PH}/encounters/${cn}/note`, tok.coord);
    check('the coordinator reopens it and may edit it', r.status === 200 && r.body.canEdit !== false, r.body && { canEdit: r.body.canEdit, canSign: r.body.noteActions && r.body.noteActions.canSign });
    r = await call('PUT', `${PH}/encounters/${cn}/note`, tok.coord, { note: { ...CN, plan: 'Continue current plan; call Friday' }, baseVersion: 1 });
    check('the coordinator saves an edit', r.status === 200 && record(cn).noteVersion === 2 && /Friday/.test(record(cn).note.plan), r.body);
    r = await call('POST', `${PH}/encounters/${cn}/sign`, tok.coord, { attest: true, totalMinutes: '40' });
    check('the coordinator cannot sign', r.status === 403, r.body);
    r = await call('POST', `${PH}/encounters/${cn}/co-signatures`, tok.coord, {});
    check('the coordinator cannot co-sign', r.status === 403, r.body);
    r = await call('POST', `${PH}/encounters/${cn}/prescriptions`, tok.coord, { drug: 'x' });
    // A coordinator may enter a REQUEST for the iPrescribe licence holder to
    // send (PR #395), never a prescription of their own. With no licence
    // holder set there is nobody to send it, so nothing is saved.
    check('the coordinator cannot prescribe on their own', r.status !== 200 && ['RX_NO_LICENSE_HOLDER', 'RX_NOT_PERMITTED'].includes(r.body && r.body.code) &&
      !rows('prescriptions').some(x => x && x.enteredBy && String(x.enteredBy.id) === String(COORD.id)), r.body);
    r = await call('PUT', `${PH}/encounters/${cn}/note`, tok.fnp, { note: { ...record(cn).note, assessment: 'Stable; BP at goal' }, baseVersion: 2 });
    check('the clinician picks up the coordinator\'s draft', r.status === 200 && record(cn).noteVersion === 3, r.body);
    r = await call('PUT', `${PH}/encounters/${cn}/coding`, tok.fnp, { diagnoses: [{ code: 'I10', description: 'Essential hypertension' }], services: [] });
    r = await call('POST', `${PH}/encounters/${cn}/sign`, tok.fnp, { attest: true, totalMinutes: '40' });
    check('the clinician signs it', r.status === 200, r.body);
    check('the coordinator is named as preparer, never as a signer', /Prepared by Cora Lane/.test(narrativeText(cn)) && !/Cora Lane[^\n]*— (AUTHOR|SIGNED)/.test(narrativeText(cn)), narrativeText(cn).slice(-600));
    r = await call('PUT', `${PH}/encounters/${cn}/note`, tok.coord, { note: CN, baseVersion: 3 });
    check('a signed note is locked for the coordinator too', r.status === 409, r.body);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
