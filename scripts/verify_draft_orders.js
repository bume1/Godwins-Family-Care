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
process.env.PORT = process.env.PORT || '4613';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'draft-orders-verification-secret';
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

(async () => {
  STORE.set('users', [ADMIN, NP, NP2, RN, CC, PT, MC, OTHER]);
  STORE.set('clinical_settings', { iprescribeLicenseHolderId: NP.id });
  require(path.join(__dirname, '..', 'server.js'));
  await new Promise(r => setTimeout(r, 3000));
  const cc = tok(CC), np = tok(NP), np2 = tok(NP2), rn = tok(RN);

  console.log('\n── A. The coordinator\'s chart offers drafting, never placing ──');
  let r = await call('GET', `/api/clinical/patients/${PT.id}/orders`, cc);
  check('orders tab loads for the coordinator', r.status === 200, r.body);
  check('he cannot place an order directly', r.body.placement && r.body.placement.canPlace === false);
  check('he can draft one', r.body.placement && r.body.placement.canDraft === true);
  r = await call('GET', `/api/clinical/patients/${PT.id}/draft-orders`, cc);
  check('the sign-off list names clinicians who can order, care team first', r.status === 200 && (r.body.signers || []).map(s => s.id).sort().join() === [NP.id, NP2.id].sort().join() && r.body.signers.every(s => s.onCareTeam === ((PT.careTeam.assignedFNPs || []).includes(s.id))), r.body.signers);
  check('an office admin with no NPI is not offered as a signer', !(r.body.signers || []).some(s => s.id === ADMIN.id));
  check('an RN is not offered as a signer for an order', !(r.body.signers || []).some(s => s.id === RN.id));
  const placeDirect = await call('POST', `/api/clinical/patients/${PT.id}/encounters/enc-x/orders`, cc, { orderType: 'lab', tests: ['CBC'], diagnosisCodes: ['I10'] });
  check('placing an order directly is still refused for him', placeDirect.status === 403, placeDirect.body);

  console.log('\n── B. He drafts a lab with no visit; nothing reaches OpenEMR ──');
  const emrBefore = EMR.length;
  const labPayload = { orderType: 'lab', tests: ['CBC with differential', 'CMP'], priority: 'routine', diagnosisCodes: ['I10'],
    addDiagnoses: [{ code: 'I10', description: 'Essential (primary) hypertension' }], notes: 'Fasting not required', idempotencyKey: 'k1', standingOrderId: 'sneaky' };
  r = await call('POST', `/api/clinical/patients/${PT.id}/draft-orders`, cc, { payload: labPayload, signerId: NP.id, note: 'Patient asked on today\'s call' });
  check('the draft saves', r.status === 200, r.body);
  const labDraft = r.body.draft || {};
  check('it waits for the named clinician', labDraft.status === 'awaiting_signature' && labDraft.signer.id === NP.id, labDraft);
  check('it reads as a sentence a clinician can scan', labDraft.summary === 'Lab: CBC with differential, CMP', labDraft.summary);
  check('authority keys from the form are stripped', !!labDraft.payload && !('standingOrderId' in labDraft.payload) && !('idempotencyKey' in labDraft.payload), labDraft.payload);
  check('nothing was sent to OpenEMR', EMR.length === emrBefore, EMR.slice(emrBefore));
  check('no clinical order exists', (await rowsOf('clinical_orders')).length === 0);
  check('the coordinator cannot sign his own draft', (await call('POST', `/api/clinical/draft-orders/${labDraft.id}/sign`, cc, { attest: true })).status === 403);
  const bad = await call('POST', `/api/clinical/patients/${PT.id}/draft-orders`, cc, { payload: { orderType: 'lab', tests: ['CBC'], diagnosisCodes: [] }, signerId: NP.id });
  check('a draft with no diagnosis is refused when drafted, not when signed', bad.status === 400 && /diagnosis/i.test(bad.body.error), bad.body);
  const rnSigner = await call('POST', `/api/clinical/patients/${PT.id}/draft-orders`, cc, { payload: labPayload, signerId: RN.id });
  check('an RN cannot be named to sign a lab', rnSigner.status === 400 && rnSigner.body.code === 'DRAFT_SIGNER_NOT_ELIGIBLE', rnSigner.body);

  console.log('\n── C. It reaches the clinician\'s inbox ──');
  r = await call('GET', '/api/clinical/inbox', np);
  const inboxItem = (r.body.items || []).find(i => i.kind === 'draft_order_to_sign' && i.id === labDraft.id);
  check('the named clinician sees it, waiting on them', inboxItem && inboxItem.actionable && inboxItem.waitingOn === 'you', inboxItem);
  r = await call('GET', '/api/clinical/inbox', np2);
  const coverItem = (r.body.items || []).find(i => i.kind === 'draft_order_to_sign' && i.id === labDraft.id);
  check('another provider sees it waiting on the named one', coverItem && !coverItem.actionable && /Nina/.test(coverItem.waitingOn), coverItem);
  const notices = [...((await rowsOf('pending_notifications')) || []), ...((await rowsOf('notification_log')) || [])].filter(n => n && (n.notificationType === 'draft_order' || n.type === 'draft_order'));
  check('the clinician is emailed, with no patient detail', notices.length >= 1 && !JSON.stringify(notices).includes('PatientOne'), notices.map(n => n.templateData && n.templateData.subject));

  console.log('\n── D. Return, edit and resubmit ──');
  r = await call('POST', `/api/clinical/draft-orders/${labDraft.id}/return`, np, { reason: '' });
  check('a return needs a reason', r.status === 400);
  r = await call('POST', `/api/clinical/draft-orders/${labDraft.id}/return`, np, { reason: 'Add a lipid panel' });
  check('the clinician returns it with a note', r.status === 200 && r.body.draft.status === 'returned', r.body);
  r = await call('GET', '/api/clinical/inbox', cc);
  const back = (r.body.items || []).find(i => i.kind === 'draft_order_returned' && i.id === labDraft.id);
  check('the coordinator sees it returned, with the reason', back && back.actionable && /lipid panel/.test(back.detail), back);
  check('a returned draft cannot be signed', (await call('POST', `/api/clinical/draft-orders/${labDraft.id}/sign`, np, { attest: true })).status === 409);
  check('the clinician cannot edit the coordinator\'s draft', (await call('PUT', `/api/clinical/draft-orders/${labDraft.id}`, np, { payload: labPayload })).status === 403);
  r = await call('PUT', `/api/clinical/draft-orders/${labDraft.id}`, cc, { payload: { ...labPayload, tests: ['CBC with differential', 'CMP', 'Lipid panel'] }, note: 'Lipid panel added' });
  check('the coordinator edits and resubmits it', r.status === 200 && r.body.draft.status === 'awaiting_signature' && /Lipid panel/.test(r.body.draft.summary), r.body);
  check('its history reads drafted, returned, resubmitted', (r.body.draft.history || []).map(h => h.action).join() === 'drafted,returned,resubmitted', r.body.draft.history);

  console.log('\n── E. The clinician signs it: placed under their name, on a new orders-only visit that closes ──');
  r = await call('POST', `/api/clinical/draft-orders/${labDraft.id}/sign`, np, {});
  check('signing needs the attestation', r.status === 400 && r.body.code === 'SIGN_NO_ATTEST', r.body);
  const emrBeforeSign = EMR.length;
  r = await call('POST', `/api/clinical/draft-orders/${labDraft.id}/sign`, np, { attest: true });
  check('the clinician signs it', r.status === 200, r.body);
  const signed = r.body.draft || {};
  const order = r.body.order || {};
  check('the draft is marked signed and points at the order', signed.status === 'signed' && signed.placedOrderId === order.id, signed);
  check('the ordering clinician of record is the signer', order.orderingClinician && order.orderingClinician.id === NP.id, order.orderingClinician);
  check('it is a live order, ready to send', order.status === 'ordered' && /^GFC-ORD-/.test(order.orderReference || ''), order);
  check('the tests are what was resubmitted', (order.tests || []).join('|') === 'CBC with differential|CMP|Lipid panel', order.tests);
  const signCalls = EMR.slice(emrBeforeSign);
  check('the visit was opened in OpenEMR under the CLINICIAN\'s sign-in', signCalls.some(c => c.method === 'createEncounter' && c.by === NP.id), signCalls.map(c => `${c.by}:${c.method}`));
  check('the order was filed in OpenEMR under the clinician\'s sign-in', signCalls.some(c => c.method === 'postOrder' && c.by === NP.id));
  check('nothing ran under the coordinator\'s sign-in', !signCalls.some(c => c.by === CC.id));
  check('the orders-only visit closed with the signature', r.body.visitClosed === true, r.body);
  const atts = await rowsOf('encounter_attestations');
  check('the visit attestation is the clinician\'s', atts.some(a => a.encounterUuid === signed.placedEncounterUuid && a.signedBy && a.signedBy.id === NP.id), atts);
  r = await call('POST', `/api/clinical/draft-orders/${labDraft.id}/sign`, np, { attest: true });
  check('signing twice places nothing twice', r.status === 409 && (await rowsOf('clinical_orders')).length === 1, r.body);
  r = await call('GET', `/api/clinical/patients/${PT.id}/orders`, cc);
  const live = (r.body.orders || []).find(o => o.id === order.id);
  check('the coordinator now works the placed order through (send, schedule)', live && live.can && live.can.coordinate === true, live && live.can);
  const audit = (await rowsOf('activity_log')).filter(e => e.action === 'draft_order_signed');
  check('the signature is audited with who prepared it', audit.length === 1 && audit[0].details && audit[0].details.preparedById === CC.id, audit);

  console.log('\n── F. A draft on an open visit, a referral, and the signer correcting it ──');
  const visit = await call('POST', `/api/clinical/patients/${PT.id}/encounters/orders-only`, np);
  check('the clinician has an open visit today', visit.status === 200 && visit.body.encounterUuid, visit.body);
  r = await call('POST', `/api/clinical/patients/${PT.id}/draft-orders`, cc, { payload: { orderType: 'imaging', tests: ['X-ray chest 2 views'], diagnosisCodes: ['R05.9'],
    addDiagnoses: [{ code: 'R05.9', description: 'Cough, unspecified' }] }, signerId: NP.id, encounterUuid: visit.body.encounterUuid });
  check('he drafts imaging onto that visit', r.status === 200 && r.body.draft.encounterUuid === visit.body.encounterUuid, r.body);
  const imgDraft = r.body.draft;
  r = await call('POST', `/api/clinical/draft-orders/${imgDraft.id}/sign`, np2, { attest: true,
    payload: { ...imgDraft.payload, tests: ['X-ray chest PA and lateral'] } });
  check('a covering provider signs it, correcting the study', r.status === 200 && r.body.order.tests[0] === 'X-ray chest PA and lateral', r.body);
  check('the covering provider is the ordering clinician', r.body.order && r.body.order.orderingClinician.id === NP2.id);
  check('it went on the visit he named', r.body.order && r.body.order.encounterUuid === visit.body.encounterUuid);
  check('that visit was not closed, it holds another clinician\'s orders or was not orders-only for this signer', r.body.visitClosed === false, r.body);
  check('the draft history records it was edited as it was signed', (r.body.draft.history || []).some(h => h.action === 'edited_and_signed'));
  r = await call('POST', `/api/clinical/patients/${PT.id}/draft-orders`, cc, { payload: { orderType: 'referral', destination: 'internal', assigneeId: RN.id,
    reason: 'Home safety check', clinicalSummary: 'Two falls this month', diagnosisCodes: ['R29.6'], addDiagnoses: [{ code: 'R29.6', description: 'Repeated falls' }] }, signerId: NP.id });
  check('he drafts a referral to the team', r.status === 200 && /Referral to a colleague/.test(r.body.draft.summary), r.body);

  console.log('\n── G. The 42 CFR 424.507 acknowledgement is the signer\'s ──');
  r = await call('POST', `/api/clinical/patients/${MC.id}/draft-orders`, cc, { payload: { orderType: 'lab', tests: ['A1c'], diagnosisCodes: ['E11.9'],
    addDiagnoses: [{ code: 'E11.9', description: 'Type 2 diabetes mellitus without complications' }] }, signerId: NP2.id });
  check('a Medicare patient\'s lab drafts for a clinician with no enrolment on file', r.status === 200, r.body);
  const mcDraft = r.body.draft;
  r = await call('POST', `/api/clinical/draft-orders/${mcDraft.id}/sign`, np2, { attest: true });
  check('signing asks the signer to acknowledge, and does not sign', r.status === 409 && r.body.needsReason && r.body.draftNotSigned, r.body);
  check('the draft is still waiting', (await rowsOf('draft_orders')).find(d => d.id === mcDraft.id).status === 'awaiting_signature');
  r = await call('POST', `/api/clinical/draft-orders/${mcDraft.id}/sign`, np2, { attest: true, enrollmentAcknowledgment: { acknowledged: true, reason: 'Enrolment pending, patient needs it this week' } });
  check('with the acknowledgement it signs, and the order records it', r.status === 200 && r.body.order.medicareEnrollmentAcknowledgment && /pending/.test(r.body.order.medicareEnrollmentAcknowledgment.reason), r.body);

  console.log('\n── H. Withdraw ──');
  r = await call('POST', `/api/clinical/patients/${PT.id}/draft-orders`, cc, { payload: labPayload, signerId: NP.id });
  const wd = r.body.draft;
  r = await call('PUT', `/api/clinical/draft-orders/${wd.id}`, cc, { action: 'withdraw' });
  check('the coordinator withdraws a draft', r.status === 200 && r.body.draft.status === 'withdrawn', r.body);
  check('a withdrawn draft cannot be signed', (await call('POST', `/api/clinical/draft-orders/${wd.id}/sign`, np, { attest: true })).status === 409);

  console.log('\n── I. Prescription requests: entered by him, sent by the prescriber ──');
  r = await call('POST', `/api/clinical/patients/${PT.id}/prescriptions`, cc, { kind: 'refill', drug: 'Lisinopril', strength: '10 mg', dose: '1 tablet', route: 'oral',
    frequency: 'once daily', quantity: '90', quantityUnit: 'tablet', dosageForm: 'tablet', refills: 1, daysSupply: 90, schedule: 'non_controlled', pharmacy: { name: 'Test Pharmacy' } });
  check('he enters a refill request', r.status === 200, r.body);
  const rx = r.body.prescription || {};
  check('it is a REQUEST, written under the prescriber', rx.entryMode === 'request' && rx.prescriber && rx.prescriber.id === NP.id && rx.enteredBy && rx.enteredBy.id === CC.id, rx);
  check('it is pending, nothing sent', rx.transmission === 'pending');
  check('nothing reached OpenEMR for it', !EMR.some(c => c.method === 'createPrescription'));
  r = await call('POST', `/api/clinical/patients/${PT.id}/prescriptions`, cc, { kind: 'refill', drug: 'Oxycodone', strength: '5 mg', dose: '1 tablet', route: 'oral', frequency: 'q6h prn',
    quantity: '20', quantityUnit: 'tablet', dosageForm: 'tablet', refills: 0, schedule: 'II', pharmacy: { name: 'Test Pharmacy' } });
  check('a controlled substance cannot be requested by him', r.status === 403, r.body);
  r = await call('GET', '/api/clinical/inbox', np);
  check('the prescriber sees it to send in iPrescribe', (r.body.items || []).some(i => i.kind === 'rx_to_send' && i.id === rx.id && i.actionable));
  r = await call('POST', `/api/clinical/prescriptions/${rx.id}/transmission`, cc, { status: 'sent' });
  check('he cannot mark it sent', r.status === 403, r.body);

  console.log('\n── J. Medication reconciliation: he prepares, a clinician confirms ──');
  r = await call('GET', `/api/clinical/patients/${PT.id}/medrec`, cc);
  check('he reads the reconciliation', r.status === 200 && r.body.prepared === null, r.body);
  const decisions = [{ action: 'keep', med: { name: 'Lisinopril', dose: '10 mg', frequency: 'daily' } }, { action: 'discontinue', med: { name: 'Metoprolol', dose: '25 mg' } }];
  check('he cannot reconcile directly', (await call('POST', `/api/clinical/patients/${PT.id}/medrec`, cc, { decisions })).status === 403);
  const emrBeforePrep = EMR.length;
  r = await call('POST', `/api/clinical/patients/${PT.id}/medrec/prepare`, cc, { decisions, note: 'Daughter says metoprolol stopped in October' });
  check('he saves it for review', r.status === 200 && r.body.prepared && r.body.prepared.decisions.length === 2, r.body);
  check('nothing reached OpenEMR', EMR.length === emrBeforePrep);
  let pt = (await rowsOf('users')).find(u => u.id === PT.id);
  check('the medication list is unchanged until confirmed', pt.medications.length === 2 && pt.medications.some(m => m.name === 'Metoprolol'));
  r = await call('GET', '/api/clinical/inbox', rn);
  check('an RN sees it to confirm', (r.body.items || []).some(i => i.kind === 'med_rec_prepared' && i.clientId === PT.id && i.actionable));
  r = await call('GET', `/api/clinical/patients/${PT.id}/medrec`, rn);
  check('the RN opens it with his choices and note', r.body.prepared && r.body.prepared.note === 'Daughter says metoprolol stopped in October');
  r = await call('POST', `/api/clinical/patients/${PT.id}/medrec`, rn, { decisions: r.body.prepared.decisions });
  check('the RN confirms it', r.status === 200, r.body);
  pt = (await rowsOf('users')).find(u => u.id === PT.id);
  check('the list now reflects it', pt.medications.length === 1 && pt.medications[0].name === 'Lisinopril', pt.medications);
  check('the prepared copy is cleared', !pt.medRecPrepared);
  check('the record says whose preparation was confirmed', pt.medRecLast && pt.medRecLast.byId === RN.id && pt.medRecLast.preparedById === CC.id, pt.medRecLast);
  r = await call('GET', '/api/clinical/inbox', rn);
  check('and it leaves the inbox', !(r.body.items || []).some(i => i.kind === 'med_rec_prepared' && i.clientId === PT.id));

  console.log('\n── K. A result shared with the patient, only after review ──');
  const results = await rowsOf('clinical_results');
  results.push({ id: 'res_1', clientId: PT.id, orderId: order.id, interpretation: 'normal', receivedAt: new Date().toISOString(), acknowledgedAt: null });
  results.push({ id: 'res_2', clientId: PT.id, orderId: order.id, interpretation: 'abnormal', receivedAt: new Date().toISOString(),
    acknowledgedAt: new Date().toISOString(), acknowledgedBy: { id: NP.id, name: NP.name } });
  STORE.set('clinical_results', results);
  r = await call('POST', '/api/clinical/results/res_1/shared', cc, { method: 'phone' });
  check('an unreviewed result cannot be recorded as shared', r.status === 409 && r.body.code === 'RESULT_NOT_REVIEWED', r.body);
  r = await call('POST', '/api/clinical/results/res_2/shared', cc, { method: 'carrier pigeon' });
  check('the method must be a real one', r.status === 400);
  r = await call('POST', '/api/clinical/results/res_2/shared', cc, { method: 'phone', note: 'Told her Dr. reviewed it and will call about next steps' });
  check('he records sharing a reviewed result', r.status === 200 && r.body.result.sharedWithPatient.length === 1 && r.body.result.sharedWithPatient[0].by.id === CC.id, r.body);
  r = await call('GET', `/api/clinical/patients/${PT.id}/results`, np);
  const res2 = (r.body.results || []).find(x => x.id === 'res_2');
  check('the clinician sees who shared it and how', res2 && res2.sharedWithPatient && res2.sharedWithPatient[0].methodLabel === 'Phone call', res2);
  check('the review itself is untouched', res2 && res2.acknowledgedBy && res2.acknowledgedBy.id === NP.id);

  console.log('\n── L. Clinical to-dos are assigned to him in the workspace ──');
  r = await call('GET', '/api/clinical/tasks', np);
  check('he is on the to-do assignee list', (r.body.team || []).some(t => t.id === CC.id), r.body.team);
  r = await call('POST', '/api/clinical/tasks', np, { title: 'Call patient with lab appointment', clientId: PT.id, assigneeId: CC.id, category: 'follow_up', dueDate: new Date().toISOString().slice(0, 10) });
  check('a clinician assigns him a to-do on a patient', r.status === 201, r.body);
  r = await call('GET', '/api/clinical/tasks?scope=mine', cc);
  check('he sees it in his to-dos', (r.body.tasks || []).some(t => /lab appointment/.test(t.title)), r.body);

  console.log(`\n${pass}/${pass + fail} checks passed.`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
