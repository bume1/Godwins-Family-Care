// ============================================================================
// SOPS BY CODE (owner, 2026-12-04): "how can we organize these SOPs so they
// are available to the right staff members? and organized by ... SOP-XXX"
// ============================================================================
// Every SOP document GFC has issued, grouped by the domain code in its
// procedure ids (SOP-ORD-03 is in ORD, SOP-REC-01 in REC), and tagged with the
// staff account types that need it. Staff see the SOPs for their own role in
// the Training Library; the office sees all of them, with who each is for.
//
// WHAT IS A DEFAULT HERE AND WHAT THE OFFICE CHANGES. The entries below are the
// register as it stood on 2026-12-04. The Super Admin edits it in the Admin Hub
// (Policy & SOP Files): who an SOP is for, its title and procedures, the file
// it opens, retiring it, adding a new SOP, and each code's name, scope and
// owner. Those choices live in `sop_register` and sit on top of these defaults,
// so nothing here needs a code change when a new SOP is issued (owner rule,
// 2026-11-30: training content and links are managed in the app, not
// hard-coded).
//
// THE FILE. An SOP that is also an onboarding source document (sources.js)
// follows that source, so one Policy & SOP Files change moves both. Any other
// SOP carries its own default file id here and its own stored override.
//
// A DOCUMENT CAN SIT IN SEVERAL CODES. The older sets hold more than one
// domain (Clinical Set 1 holds SYS, ESC, VIS, DOC, ORD, RX and EXM), so a
// document is listed under every code its procedures carry. Codes are derived
// from the procedure ids, never typed separately, so the two cannot disagree.
//
// An identifier used by two documents is reported to the office (owner rule:
// a procedure id is assigned once and never reused).
//
// Pure: no I/O.
// ============================================================================

'use strict';

const S = require('./sources');

const COLLECTION = 'sop_register';

const STAFF_TYPES = Object.freeze(['admin', 'manager', 'coordinator', 'billing', 'provider', 'rn', 'lcsw', 'lmsw', 'caregiver', 'liaison']);
const ALL = STAFF_TYPES;
const OFFICE = Object.freeze(['admin', 'manager', 'coordinator']);
const PAYROLL_OFFICE = Object.freeze(['admin', 'manager']);
const CLINICAL = Object.freeze(['provider', 'rn', 'lcsw', 'lmsw', 'coordinator']);

const PROCEDURE_ID = /^SOP-([A-Z]{2,4})-(\d{2})$/;
const CODE_RE = /^[A-Z]{2,4}$/;

// The code index: what each code covers and who owns it. Administrative codes
// first, then clinical, in the order a new hire meets them.
const DEFAULT_CODES = Object.freeze([
  ['ACC', 'Accounts and Sign-In', 'Signing in to the GFC app, two-step sign-in and account recovery.', 'Chief Executive Officer', 'admin'],
  ['ONB', 'Staff Onboarding and Training', 'Your own onboarding checklist and training, and the office running onboarding and the Training Library.', 'Chief Executive Officer', 'admin'],
  ['SIG', 'Documents to Sign', 'Sending, signing and acknowledging documents in the app.', 'Chief Executive Officer', 'admin'],
  ['PAY', 'Pay, Payroll and Contractor Payment', 'Pay stubs, running payroll, contractor time and invoices, and sending pay.', 'Chief Executive Officer', 'admin'],
  ['SCH', 'Scheduling and Availability', 'Your schedule and shifts, submitting availability, and the office team calendar.', 'Chief Executive Officer', 'admin'],
  ['INT', 'Client Intake', 'First inquiry, the free assessment, coverage conversations and enrollment handoff.', 'Chief Executive Officer', 'admin'],
  ['DSC', 'Client Discharge', 'Ending services: reason, notice, the discharge checklist, the discharge summary and readmission.', 'Chief Executive Officer', 'admin'],
  ['REC', 'Recruiting and Hiring', 'Reviewing job applications, screening calls and handoff to onboarding.', 'Founder', 'admin'],
  ['RPT', 'Mandatory Reporting', 'Suspected abuse, neglect or exploitation, and other reports GFC must make outside the organization.', 'Clinical Director, with the Chief Executive Officer', 'shared'],
  ['INC', 'Incidents and Near Misses', 'Recognizing, reporting and reviewing clinical, home care, privacy and staff safety incidents.', 'Clinical Director, with the Chief Executive Officer', 'shared'],
  ['SYS', 'Clinical Systems of Record', 'Which system holds which clinical record and how clinicians use them.', 'Clinical Director', 'clinical'],
  ['ESC', 'Clinical Escalation', 'When and how a clinical concern is escalated.', 'Clinical Director', 'clinical'],
  ['VIS', 'Visit Execution', 'Running a home or telehealth visit, infection prevention and field safety.', 'Clinical Director', 'clinical'],
  ['DOC', 'Clinical Documentation', 'Writing, signing and correcting clinical notes.', 'Clinical Director', 'clinical'],
  ['ORD', 'Orders, Imaging and Results', 'Placing and working orders, imaging, referrals and results, including care coordination.', 'Clinical Director', 'clinical'],
  ['RX', 'Prescriptions', 'Prescribing, iPrescribe and checking that prescriptions were filled.', 'Clinical Director', 'clinical'],
  ['CPL', 'Care Plans', 'Writing, signing and reviewing a client\'s plan of care.', 'Clinical Director', 'clinical'],
  ['EXM', 'Independent Medical Examinations', 'Running and documenting independent medical examinations.', 'Clinical Director', 'clinical'],
  // Added 2026-12-04 with the standalone SOPs written to back the training map.
  ['PRV', 'Privacy and Security', 'Handling client information in GFC systems, devices and messages.', 'Chief Executive Officer', 'admin'],
  ['OPS', 'Office Operations', 'Working the Mia Desk request queue and other day-to-day office work.', 'Chief Executive Officer', 'admin'],
  ['MSG', 'Messaging', 'Choosing who reads a message in the app: Care Update for the patient and chosen family, Care Team for staff only.', 'Clinical Director', 'clinical'],
  ['SAL', 'Sales and Partner Outreach', 'The Sales Portal, partner visits and referral source follow-up.', 'Chief Executive Officer', 'admin'],
  ['PAT', 'Patient Acceptance and First Visit', 'Referral review, intake, consents and the first-visit standard.', 'Clinical Director', 'clinical'],
  ['EMR', 'Emergencies and Change in Condition', 'Medical emergencies in the residence and a change in a client\'s condition.', 'Clinical Director', 'clinical'],
  ['TH', 'Telehealth', 'Video visits in the app and audio-only visits.', 'Clinical Director', 'clinical'],
  ['TOC', 'Transitions of Care', 'Follow-up after a hospital or facility discharge and medication reconciliation.', 'Clinical Director', 'clinical'],
  ['BH', 'Behavioral Health', 'Psychiatric risk assessment, safety planning, crisis response and psychiatric visits.', 'Medical Director, with the Clinical Director', 'clinical'],
  ['CM', 'Care Management Programs', 'Program consent, assigned responsibilities and time logging.', 'Clinical Director', 'clinical'],
  ['BIL', 'Clinician Coding and Billing', 'What a clinician codes and documents so a claim is accurate.', 'Clinical Director, with the Chief Executive Officer', 'billing'],
  ['HCS', 'Home Care Services', 'The caregiver visit from clock-in to clock-out, and the RN supervisory visit.', 'Clinical Director', 'shared'],
  // Reserved 2026-12-04 for the in-house claims and billing SOPs being written.
  ['RCM', 'Billing and Revenue Cycle', 'Claims, Availity submission, remittances, denials and patient statements.', 'Chief Executive Officer', 'billing']
].map(([code, name, covers, owner, area], i) => Object.freeze({ code, name, covers, owner, area, order: i })));

const P = (id, title) => Object.freeze({ id, title });
const doc = (o) => Object.freeze(Object.assign({}, o, { roles: Object.freeze(o.roles.slice()), procedures: Object.freeze(o.procedures) }));

// The register as issued on 2026-12-04, read from each document's own
// procedure index in Drive (01 Company / Policies & Procedures / Current).
const DEFAULT_DOCS = Object.freeze([
  // One code group per document (owner, 2026-12-07): SOP-ACC-01 left the
  // onboarding set for its own file.
  doc({ key: 'SOP_ACC_01', source: 'SOP_ACC_01', title: 'Signing In, Two-Step Sign-In and Account Recovery', roles: ALL, procedures: [
    P('SOP-ACC-01', 'Signing in, two-step sign-in, and account recovery')] }),
  doc({ key: 'ADMIN_SOPS_SET1', source: 'ADMIN_SOPS_SET1', title: 'Onboarding, Training and Enrollment', roles: ALL, procedures: [
    P('SOP-ONB-01', 'Welcome packet, pay setup, and onboarding checklist'),
    P('SOP-ONB-02', 'Client and family enrollment in the application'),
    P('SOP-ONB-03', 'Completing your training and using the Training Library, by role'),
    P('SOP-ONB-04', 'Managing the Training Library and policy files, and signing off training')] }),
  doc({ key: 'ADMIN_SOPS_SET7', source: 'ADMIN_SOPS_SET7', title: 'Running Staff Onboarding', roles: OFFICE, procedures: [
    P('SOP-ONB-05', 'Starting and working a person\'s onboarding checklist'),
    P('SOP-ONB-06', 'Clinician onboarding: employed, contracted and hybrid'),
    P('SOP-ONB-07', 'Private Home Care staff onboarding: caregivers and home care nurses')] }),
  doc({ key: 'ADMIN_SOPS_SET2', source: 'ADMIN_SOPS_SET2', title: 'Documents to Sign', roles: ALL, procedures: [
    P('SOP-SIG-01', 'Sending a document to sign or acknowledge'),
    P('SOP-SIG-02', 'Signing or acknowledging a document')] }),
  doc({ key: 'ADMIN_SOPS_SET4', source: 'ADMIN_SOPS_SET4', title: 'Your Pay Stub', roles: ALL, procedures: [
    P('SOP-PAY-03', 'Viewing and downloading your pay stub')] }),
  doc({ key: 'ADMIN_SOPS_SET5', source: 'ADMIN_SOPS_SET5', title: 'Issuing Pay Stubs', roles: PAYROLL_OFFICE, procedures: [
    P('SOP-PAY-04', 'Issuing pay stubs when each payment is marked paid, and finding an employee\'s stub')] }),
  doc({ key: 'ADMIN_SOPS_SET6', source: 'ADMIN_SOPS_SET6', title: 'Running Payroll', roles: PAYROLL_OFFICE, procedures: [
    P('SOP-PAY-05', 'Setting up the payroll system'),
    P('SOP-PAY-06', 'Running each pay period')] }),
  doc({ key: 'SOP_PAY_07', fileId: '1IQgzi_sOlNbkGCK7BqxYm4phS2MOMJsr', title: 'Contractor Time and Pay', roles: ['admin', 'manager', 'coordinator', 'provider', 'rn', 'lcsw', 'lmsw'], procedures: [
    P('SOP-PAY-07', 'Contractor time and pay')] }),
  doc({ key: 'ADMIN_SOPS_SET8', fileId: '14kUHiFEoIR-F7_RyK_dKTzNNAv1z2NS9', title: 'Contractor Time and Payment, Office', roles: PAYROLL_OFFICE, procedures: [
    P('SOP-PAY-08', 'Running the Apploye account and checking contractor time'),
    P('SOP-PAY-09', 'Paying contractors')] }),
  doc({ key: 'ADMIN_SOPS_SET10', fileId: '1vc56o6YyfHNKgO4-qWxc0t6ETRzzjdy_', title: 'Sending Pay Through PNC PINACLE', roles: PAYROLL_OFFICE, procedures: [
    P('SOP-PAY-11', 'Getting into PINACLE: login, PINACLE Pass token and payment permissions'),
    P('SOP-PAY-10', 'Sending pay through PINACLE and recording it in the GFC app')] }),
  doc({ key: 'SOP_SCH_01', fileId: '19SyYCZ5KOGd5MhbRRp5CQ4eXyLFlSPt5', title: 'Staff Schedule and Availability', roles: ALL, procedures: [
    P('SOP-SCH-01', 'Read your schedule and accept shifts; submit availability; contractors\' planned hours; office team calendar')] }),
  doc({ key: 'SOP_INT_01', fileId: '1AO8U98wcRRTdtPQlcLHL3o8TcDVe96_gqJY45DVz2P8', title: 'Inquiries and Free Assessment Queue', roles: OFFICE, procedures: [
    P('SOP-INT-01', 'Receiving an inquiry and working the free assessment queue')] }),
  doc({ key: 'SOP_INT_02', fileId: '15OUWyRPVHuD3qpQ89k7ggXju7nrztdbB12E4UHsWZqA', title: 'Intake Callback and Assessment Booking', roles: OFFICE, procedures: [
    P('SOP-INT-02', 'The intake callback and booking the free in-home assessment')] }),
  doc({ key: 'SOP_INT_03', fileId: '16BrkMHqzVu1nuCVv_B2X93BsPYZWjXLj4fxhVHe1JpI', title: 'Coverage and Funding Conversation', roles: OFFICE, procedures: [
    P('SOP-INT-03', 'Coverage and funding conversation')] }),
  doc({ key: 'SOP_INT_04', fileId: '1QCNdL6Kzk-wOdn0gQhzD2IHErOaj3rjqLN6LoctTgoU', title: 'Lead to Enrolled Client and Clinical Handoff', roles: OFFICE, procedures: [
    P('SOP-INT-04', 'From lead to enrolled client and the clinical handoff')] }),
  doc({ key: 'SOP_DSC_01', fileId: '1AT-zcpOCj945zjjOoIAM4i4tezGorYwL', title: 'Discharging a Client', roles: OFFICE.concat(['provider', 'rn', 'lcsw']), procedures: [
    P('SOP-DSC-01', 'Discharging and readmitting a client')] }),
  doc({ key: 'SOP_REC_01', fileId: '1js-qGA6MSBLnf1I7VEviye4WsdAGcGWu', title: 'Reviewing Job Applications and Booking Screening Calls', roles: OFFICE, procedures: [
    P('SOP-REC-01', 'Reviewing job applications, screening calls and handoff to onboarding')] }),
  doc({ key: 'SOP_RPT_01', fileId: '1HN3l8a_ISz0RoSt2YhA2zKp7tXhpwzNk', title: 'Mandatory Reporting', roles: ALL, procedures: [
    P('SOP-RPT-01', 'Recognize, report and document suspected abuse, neglect or exploitation; route other required reports')] }),
  doc({ key: 'SOP_INC_01', fileId: '1lHasMLmH323bbmHZagSGCpIGKjzHY--6', title: 'Incidents and Near Misses', roles: ALL, procedures: [
    P('SOP-INC-01', 'Recognize, report, document and review incidents and near misses')] }),
  // Clinical Set 1 split into one file per code group (owner, 2026-12-07).
  doc({ key: 'SOP_SYS_01', source: 'SOP_SYS_01', title: 'Clinical Systems of Record', roles: CLINICAL, procedures: [
    P('SOP-SYS-01', 'Clinical systems of record')] }),
  doc({ key: 'SOP_ESC_01', source: 'SOP_ESC_01', title: 'Clinical Escalation', roles: CLINICAL, procedures: [
    P('SOP-ESC-01', 'Clinical escalation')] }),
  doc({ key: 'SOP_VIS_01', source: 'SOP_VIS_01', title: 'Visit Execution, Infection Prevention and Field Safety', roles: CLINICAL, procedures: [
    P('SOP-VIS-01', 'Visit execution, infection prevention and field safety')] }),
  doc({ key: 'SOP_DOC_01', source: 'SOP_DOC_01', title: 'Clinical Documentation', roles: CLINICAL, procedures: [
    P('SOP-DOC-01', 'Clinical documentation')] }),
  doc({ key: 'SOP_ORD_01_02', source: 'SOP_ORD_01_02', title: 'Orders and Results', roles: CLINICAL, procedures: [
    P('SOP-ORD-01', 'Orders and results'),
    P('SOP-ORD-02', 'Orders and results, continued')] }),
  doc({ key: 'SOP_RX_01', source: 'SOP_RX_01', title: 'Prescribing', roles: CLINICAL, procedures: [
    P('SOP-RX-01', 'Prescribing')] }),
  doc({ key: 'SOP_EXM_01', source: 'SOP_EXM_01', title: 'Independent Medical Examinations', roles: CLINICAL, procedures: [
    P('SOP-EXM-01', 'Independent medical examinations')] }),
  doc({ key: 'SOP_ORD_03', fileId: '11hMeaDuo91JELRBOZgmyG2fYLFDn3HyK', title: 'Care Coordination of Orders, Imaging and Refill Requests', roles: ['coordinator', 'provider', 'rn'], procedures: [
    P('SOP-ORD-03', 'Care coordination of orders, imaging and refill requests')] }),
  doc({ key: 'SOP_RX_IPRESCRIBE', fileId: '1eBSIcFBZ-4NL2_oqw_IABH6Dc5q0R3NQ', title: 'Prescriptions in iPrescribe and the Fill Check', roles: ['provider', 'coordinator', 'rn'], procedures: [
    P('SOP-RX-02', 'Prescriptions in iPrescribe and the fill check')] }),
  doc({ key: 'SOP_ACC_02', fileId: '1zme4GsvAjAdPUEvqv7jCoM5LIiJ_LQT8', title: 'OpenEMR Accounts', roles: ['admin', 'manager', 'coordinator', 'provider', 'rn', 'lcsw', 'lmsw'], procedures: [
    P('SOP-ACC-02', 'OpenEMR accounts')] }),
  doc({ key: 'SOP_ACC_03', fileId: '19DFUhVY3lWuS6wzc82WRHPGUd1mOIfAI', title: 'GFC Email for Clinicians', roles: ['coordinator', 'provider', 'rn', 'lcsw', 'lmsw'], procedures: [
    P('SOP-ACC-03', 'GFC email for clinicians')] }),
  doc({ key: 'SOP_ACC_04', fileId: '1mLY0mYvcHwzpWlYGTTV1MxtWVDFXV8HE', title: 'RingRx for Clinicians', roles: ['coordinator', 'provider', 'rn', 'lcsw', 'lmsw'], procedures: [
    P('SOP-ACC-04', 'RingRx for clinicians')] }),
  doc({ key: 'SOP_CPL_01', fileId: '1gjtW9qN90JW3QT1EcohJB3BGDdvrX1Gc', title: 'Care Plan Review', roles: ['provider', 'rn', 'lcsw', 'coordinator', 'lmsw'], procedures: [
    P('SOP-CPL-01', 'Care plan review')] }),
  // The standalone SOPs written 2026-12-04 to back the onboarding training map.
  doc({ key: 'SOP_PAT_01', fileId: '1_qwh-a62Hc0i3kX5BTkSSS3lu306vEgX', title: 'Referral to First Visit', roles: ['admin', 'manager', 'coordinator', 'provider', 'rn', 'lcsw', 'lmsw'], procedures: [
    P('SOP-PAT-01', 'Referral to first visit: acceptance, intake, consents and the first-visit standard')] }),
  doc({ key: 'SOP_EMR_01', fileId: '1bv0nDyqEMuzwqtZZyKwJzVXe2yVkkH8g', title: 'Medical Emergencies and Change in Condition', roles: ['provider', 'rn', 'lcsw', 'lmsw'], procedures: [
    P('SOP-EMR-01', 'Medical emergencies and change in condition')] }),
  doc({ key: 'SOP_TH_01', fileId: '1RbdIu1OoWUfhV3JurX8PDgo7umaTgrcS', title: 'Telehealth: Video and Audio-Only Visits', roles: ['provider', 'rn', 'lcsw', 'lmsw'], procedures: [
    P('SOP-TH-01', 'Telehealth: video and audio-only visits')] }),
  doc({ key: 'SOP_TOC_01', fileId: '1Ni_U1TOKwGhef8Kd1cka1moBMwRurTeg', title: 'Transitions of Care After Discharge', roles: ['provider', 'rn', 'lcsw', 'lmsw', 'coordinator'], procedures: [
    P('SOP-TOC-01', 'Transitions of care after discharge')] }),
  doc({ key: 'SOP_BH_01', fileId: '1rvxQTWIH6edysTFMlXkFBmpg1ouHXxfI', title: 'Suicide and Violence Risk, Safety Planning and Crisis Response', roles: ['provider', 'lcsw', 'lmsw'], procedures: [
    P('SOP-BH-01', 'Suicide and violence risk, safety planning and crisis response')] }),
  doc({ key: 'SOP_BH_02', fileId: '1Vn8wId-pWhV5DqHtF_0CMZcoihrudi_q', title: 'Psychiatric Visits and Medication Management', roles: ['provider'], procedures: [
    P('SOP-BH-02', 'Psychiatric visits and medication management')] }),
  doc({ key: 'SOP_CM_01', fileId: '1kAQhcH00v4y7aScVNKPtfavw97ZsH98b', title: 'Care Management Programs', roles: ['manager', 'coordinator', 'provider', 'rn', 'lcsw', 'lmsw'], procedures: [
    P('SOP-CM-01', 'Care management programs')] }),
  doc({ key: 'SOP_BIL_01', fileId: '1GSgkUJE5WcxSutdZUekh3N0Pd0K7P8Uz', title: 'Clinician Coding and Billing Integrity', roles: ['admin', 'manager', 'provider', 'lcsw'], procedures: [
    P('SOP-BIL-01', 'Clinician coding and billing integrity')] }),
  doc({ key: 'SOP_DOC_02', fileId: '1GxEvj2fRE1HcR6WC1GzVuewSfMKICWVK', title: 'Social Work Notes', roles: ['provider', 'lcsw', 'lmsw'], procedures: [
    P('SOP-DOC-02', 'Social work notes and referrals')] }),
  doc({ key: 'SOP_HCS_01', fileId: '1o9ltNK-qBr7K4D33107hKAAJ7eKz-1Ku', title: 'Caregiver Visit from Clock-In to Clock-Out', roles: ['admin', 'manager', 'coordinator', 'rn', 'caregiver'], procedures: [
    P('SOP-HCS-01', 'Caregiver visit from clock-in to clock-out')] }),
  doc({ key: 'SOP_HCS_02', fileId: '1Xt5ufWCIptg4Q8BMuYeSBvQh_EVfHjx9', title: 'RN Supervisory Visit and Annual Competency Observation', roles: ['admin', 'manager', 'rn'], procedures: [
    P('SOP-HCS-02', 'RN supervisory visit and annual competency observation')] }),
  doc({ key: 'SOP_PRV_01', fileId: '13DfLs0LWq0l44cjGG8ABPhpr7DC-dMaV', title: 'Office Privacy and Security in GFC Systems', roles: ['admin', 'manager', 'coordinator', 'liaison'], procedures: [
    P('SOP-PRV-01', 'Office privacy and security in GFC systems')] }),
  doc({ key: 'SOP_OPS_01', fileId: '1u-3fir6PoED3F_ZGDZLMXdE2CUwmwqmR', title: 'Mia Desk Requests', roles: OFFICE, procedures: [
    P('SOP-OPS-01', 'Working Mia Desk requests')] }),
  doc({ key: 'SOP_OPS_02', fileId: '1NRmpZAfvdatlJt_ziOaU5wae-Le9K7mA', title: 'Patient Calls and Texts on the Chart', roles: ['admin', 'manager'], procedures: [
    P('SOP-OPS-02', 'Filing patient calls and texts to the chart on all three lines, connecting Quo and RingRx, adding numbers and filing past calls and texts')] }),
  doc({ key: 'SOP_OPS_03', fileId: '1TPh1k6iUwvDHT3KvJniy0Q9tWj57wLJc', title: 'Patient and Family Feedback', roles: OFFICE, procedures: [
    P('SOP-OPS-03', 'Sending the feedback form, reading responses and recording the follow-up')] }),
  doc({ key: 'SOP_MSG_01', fileId: '1dFx6R8X_B8I7HOJ9L4dLTcvn-Ricz_Fv', title: 'Messaging in the App: Care Update and Care Team', roles: ['admin', 'manager', 'coordinator', 'provider', 'rn', 'lcsw', 'lmsw', 'caregiver'], procedures: [
    P('SOP-MSG-01', 'Choosing the message type, sending a Care Update or a Care Team message, and choosing which family receive an update')] }),
  doc({ key: 'SOP_SAL_01', fileId: '16-Qz0kvSgBWqMThVui4dRBoL1WeJNEFU', title: 'Sales Portal and Partner Outreach', roles: ['admin', 'manager', 'liaison'], procedures: [
    P('SOP-SAL-01', 'The Sales Portal and partner outreach')] }),
  doc({ key: 'SOP_CPL_02', fileId: '10uR-uYdrNPExWIciziZBlKHjgLwRDgg2', title: 'Writing and Signing a Care Plan', roles: ['provider', 'rn', 'lcsw', 'coordinator', 'lmsw'], procedures: [
    P('SOP-CPL-02', 'Writing and signing a care plan, and writing a new version')] }),
  doc({ key: 'SOP_RCM_01', fileId: '1OpPXUb6WowmaNgQz2bCCr7Lk0A3KYYKn', title: 'Claims and Revenue Cycle', roles: OFFICE, procedures: [
    P('SOP-RCM-01', 'Claims and revenue cycle')] })
]);

const clean = (v, n) => String(v === undefined || v === null ? '' : v).trim().slice(0, n);
const codeOf = (procId) => { const m = PROCEDURE_ID.exec(String(procId || '')); return m ? m[1] : null; };
const viewUrl = (id) => (id ? `https://drive.google.com/file/d/${id}/view` : null);

/** The codes a document's procedures carry, in first-seen order. */
function codesOf(procedures) {
  const out = [];
  (procedures || []).forEach(p => { const c = codeOf(p && p.id); if (c && !out.includes(c)) out.push(c); });
  return out;
}

/**
 * The SOP code a training sits under in the office Library (owner, 2026-12-04:
 * "module map should be organized by codes"). The module's own SOP first,
 * then the SOPs it was written from, then the procedures it cites, then a
 * policy line that names a procedure. A training with none of these returns
 * null and is listed under "No SOP yet".
 */
const LEADING_PROC = /^(SOP-[A-Z]{2,4}-\d{2})\b/;
function codeForModule(m, policy) {
  const x = m || {};
  const tries = [x.sop].concat(x.writtenSops || [], x.sopRefs || []);
  const doc = String((policy && policy.document) || '').trim();
  const lead = LEADING_PROC.exec(doc);
  if (lead) tries.push(lead[1]);
  for (const t of tries) { const c = codeOf(t); if (c) return c; }
  return null;
}

/**
 * The register as it stands: the defaults with the office's changes on top.
 * → { codes: [...], docs: [...] }. Retired documents are included with
 * `retired: true`; callers decide whether to show them.
 */
function build(stored) {
  const st = stored || {};
  const codeEdits = st.codes || {};
  const docEdits = st.docs || {};
  const codes = DEFAULT_CODES.map(c => Object.assign({}, c, pick(codeEdits[c.code], ['name', 'covers', 'owner'])));
  Object.keys(codeEdits).filter(k => !DEFAULT_CODES.some(c => c.code === k)).sort().forEach((k, i) => {
    const e = codeEdits[k] || {};
    codes.push({ code: k, name: e.name || k, covers: e.covers || '', owner: e.owner || '', area: 'added', order: 100 + i, addedByOffice: true });
  });
  const defaults = DEFAULT_DOCS.map(d => Object.assign({}, d, { addedByOffice: false }));
  const added = Object.keys(docEdits).filter(k => !DEFAULT_DOCS.some(d => d.key === k) && docEdits[k] && docEdits[k].addedAt)
    .map(k => ({ key: k, title: docEdits[k].title, roles: docEdits[k].roles || [], procedures: docEdits[k].procedures || [], fileId: docEdits[k].fileId || null, addedByOffice: true }));
  const docs = defaults.concat(added).map(d => {
    const e = docEdits[d.key] || {};
    const out = Object.assign({}, d, pick(e, ['title', 'roles', 'procedures']));
    const src = d.source ? S.SOURCES[d.source] : null;
    // The file: a source follows Policy & SOP Files; otherwise this row's own.
    const fileId = src ? src.driveFileId : (e.fileId || d.fileId || null);
    out.fileId = fileId;
    out.url = viewUrl(fileId);
    out.linkChanged = src ? !!S.overrideFor('source:' + d.source) : !!(e.fileId && !d.addedByOffice && e.fileId !== d.fileId);
    out.docNumber = src ? (src.docNumber || null) : null;
    out.codes = codesOf(out.procedures);
    out.retired = !!e.retiredAt;
    out.retiredAt = e.retiredAt || null;
    out.changedByName = e.byName || null;
    out.changedAt = e.at || null;
    return out;
  });
  return { codes, docs };
}
function pick(o, keys) {
  const out = {};
  if (!o) return out;
  keys.forEach(k => { if (o[k] !== undefined && o[k] !== null && !(typeof o[k] === 'string' && !o[k])) out[k] = o[k]; });
  return out;
}

/** Procedure ids that two or more live documents claim. */
function collisions(reg) {
  const seen = {};
  reg.docs.filter(d => !d.retired).forEach(d => (d.procedures || []).forEach(p => { (seen[p.id] = seen[p.id] || []).push(d.title); }));
  return Object.keys(seen).filter(id => seen[id].length > 1).sort().map(id => ({ id, documents: seen[id] }));
}

/**
 * What one viewer sees. `type` is the viewer's account type; `everyone` shows
 * every role's SOPs (the office's view). Codes with nothing to show are left
 * out, and each code lists its documents with the procedures in that code.
 */
function view(reg, { type, types, everyone } = {}) {
  // Every role the viewer holds (owner, 2026-12-04: a person can hold several
  // roles, and what they see is the union of them). `type` alone still works.
  const mine = (Array.isArray(types) ? types : []).concat(type ? [type] : []);
  const docs = reg.docs.filter(d => !d.retired && (everyone || (d.roles || []).some(r => mine.includes(r))));
  const groups = reg.codes.slice().sort((a, b) => a.order - b.order).map(c => ({
    code: c.code, name: c.name, covers: c.covers, owner: c.owner, area: c.area,
    documents: docs.filter(d => d.codes.includes(c.code)).map(d => ({
      key: d.key, title: d.title, url: d.url, roles: d.roles.slice(), docNumber: d.docNumber,
      procedures: d.procedures.filter(p => codeOf(p.id) === c.code),
      otherCodes: d.codes.filter(x => x !== c.code)
    }))
  })).filter(g => g.documents.length);
  // A document whose procedures carry a code the register does not know still
  // shows, under its own code, rather than vanishing.
  const known = new Set(reg.codes.map(c => c.code));
  const stray = {};
  docs.forEach(d => d.codes.filter(c => !known.has(c)).forEach(c => { (stray[c] = stray[c] || []).push(d); }));
  Object.keys(stray).sort().forEach(c => groups.push({ code: c, name: c, covers: '', owner: '', area: 'added',
    documents: stray[c].map(d => ({ key: d.key, title: d.title, url: d.url, roles: d.roles.slice(), docNumber: d.docNumber,
      procedures: d.procedures.filter(p => codeOf(p.id) === c), otherCodes: d.codes.filter(x => x !== c) })) }));
  return groups;
}

// ---- validation for the Super Admin's edits ---------------------------------

function parseProcedures(input) {
  // Accepts an array of { id, title } or text, one "SOP-XXX-NN Title" per line.
  const rows = Array.isArray(input) ? input
    : String(input || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
      const m = /^(SOP-[A-Za-z]{2,4}-\d{2})\s*[·:\-–]?\s*(.*)$/.exec(l);
      return m ? { id: m[1], title: m[2] } : { id: l, title: '' };
    });
  const out = []; const bad = [];
  rows.forEach(r => {
    const id = clean(r && r.id, 20).toUpperCase();
    if (!PROCEDURE_ID.test(id)) { bad.push(id || '(blank)'); return; }
    if (out.some(x => x.id === id)) return;
    out.push({ id, title: clean(r.title, 200) });
  });
  return { procedures: out, bad };
}

function parseRoles(input) {
  const roles = Array.isArray(input) ? [...new Set(input.map(String))] : [];
  return { roles: STAFF_TYPES.filter(t => roles.includes(t)), bad: roles.filter(t => !STAFF_TYPES.includes(t)) };
}

/**
 * A change to one document. → { ok, patch } | { ok: false, code, error }.
 * `isNew` requires a title, procedures, roles and a file.
 */
function validateDoc(body, { isNew, parseDriveId, hasSource } = {}) {
  const b = body || {};
  const patch = {};
  if (b.title !== undefined || isNew) {
    const title = clean(b.title, 200);
    if (!title) return { ok: false, code: 'SOP_TITLE_REQUIRED', error: 'Give the SOP a title.' };
    patch.title = title;
  }
  if (b.procedures !== undefined || isNew) {
    const { procedures, bad } = parseProcedures(b.procedures);
    if (bad.length) return { ok: false, code: 'SOP_PROCEDURE_ID_INVALID', error: `Procedure ids look like SOP-ORD-03. Not understood: ${bad.join(', ')}.` };
    if (!procedures.length) return { ok: false, code: 'SOP_PROCEDURES_REQUIRED', error: 'List at least one procedure, such as SOP-ORD-03 Care coordination of orders.' };
    patch.procedures = procedures;
  }
  if (b.roles !== undefined || isNew) {
    const { roles, bad } = parseRoles(b.roles);
    if (bad.length) return { ok: false, code: 'SOP_ROLE_UNKNOWN', error: `Not a staff role: ${bad.join(', ')}.` };
    if (!roles.length) return { ok: false, code: 'SOP_ROLES_REQUIRED', error: 'Choose at least one role this SOP is for.' };
    patch.roles = roles;
  }
  if (b.link !== undefined || isNew) {
    if (hasSource) return { ok: false, code: 'SOP_LINK_FOLLOWS_SOURCE', error: 'This SOP opens the file set in the Policy & SOP Files list below. Change it there.' };
    const fileId = parseDriveId ? parseDriveId(b.link) : null;
    if (!fileId) return { ok: false, code: 'SOP_LINK_INVALID', error: 'Paste a Google Drive link to the file, such as https://drive.google.com/file/d/…/view.' };
    patch.fileId = fileId;
  }
  if (b.retired !== undefined && !isNew) patch.retired = !!b.retired;
  return { ok: true, patch };
}

function validateCode(code, body) {
  const c = clean(code, 4).toUpperCase();
  if (!CODE_RE.test(c)) return { ok: false, code: 'SOP_CODE_INVALID', error: 'A code is two to four capital letters, such as ORD.' };
  const b = body || {};
  const name = clean(b.name, 80);
  if (!name) return { ok: false, code: 'SOP_CODE_NAME_REQUIRED', error: 'Give the code a name, such as Orders, Imaging and Results.' };
  return { ok: true, code: c, patch: { name, covers: clean(b.covers, 300), owner: clean(b.owner, 120) } };
}

/** A key for an SOP the office adds, from its first procedure id. */
function newKey(procedures, existing) {
  const base = 'OFFICE_' + String((procedures[0] || {}).id || 'SOP').replace(/-/g, '_');
  let k = base, n = 2;
  while ((existing || []).includes(k)) k = `${base}_${n++}`;
  return k;
}

const TYPE_LABELS = Object.freeze({
  admin: 'Super Admin', manager: 'Manager', coordinator: 'Care Coordinator', provider: 'Provider (NP, MD, PA)',
  rn: 'Registered Nurse', lcsw: 'LCSW', lmsw: 'LMSW / Case Manager', caregiver: 'Caregiver', liaison: 'Community Care Liaison', billing: 'Billing'
});

module.exports = {
  COLLECTION, STAFF_TYPES, TYPE_LABELS, DEFAULT_CODES, DEFAULT_DOCS,
  codeOf, codesOf, codeForModule, build, view, collisions, validateDoc, validateCode, parseProcedures, newKey
};
