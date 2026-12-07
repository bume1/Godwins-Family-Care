// ============================================================================
// Messaging — pure helpers (Session 9)
// Spec: docs/GFC_Session9_ClaudeCode_Prompt.md (the channel matrix is normative
//       there, not in GFC_App_Build_v2.md — §1I does not exist in that file)
//       docs/GFC_App_Build_v2.md §5.4 (`messages` in the data model)
//       docs/GFC_Client_Care_Profile_Schema_v1.md §6 (careTeam, familyIsPoa)
//
// PURE functions over plain data. No db, no express, no I/O — the same shape as
// caregiverRepository.js, schedulingRepository.js and consentRegistry.js,
// because the rules that matter here (who may read a thread, which channels a
// role may open, whether a channel is available at all) have to be testable
// without standing the app up.
//
// THIS IS STRUCTURED MESSAGING, NOT CHAT.
// Every message carries a sender role, a channel, a thread and a timestamp, and
// every thread is scoped to ONE client. That scoping is not decoration: it is
// what makes visibility computable at all. A message with no client is a
// message nobody can be shown to be a party to.
//
// VISIBILITY IS ENFORCED AT THE QUERY LAYER.
// A user who asks for a thread they are not a party to gets 403, not an empty
// list — an empty list says "there is nothing here", which is a different and
// false statement. Filtering in the UI is styling; the server call is the
// control. Both exist, and they are independent.
// ============================================================================

const nf = require('./public/note-format.js');   // the six-shape message formatting, one source for editor, server and screen
const accountTypes = require('./accountTypes');
const familyLinks = require('./familyLinks');   // POA is per patient; one family account can cover several   // what kind of account someone is, for the label in a chat

const ROLE = Object.freeze({
  CLIENT: 'client',
  FAMILY: 'family',
  CAREGIVER: 'vendor',            // repo role `vendor` IS Caregiver (v2 §4 repurpose)
  CLINICAL: 'clinical',           // a user with hasClinicalAccess, not a role string
  CASE_MANAGER: 'caseManager',
  // A manager or care coordinator (accountTypes.js). The office side, but NOT
  // admin (owner, 2026-10-15): "only admin can see every type. Managers can
  // only see the support messages really and admin broadcasts."
  MANAGER: 'manager',
  ADMIN: 'admin'
});

// The role a MESSAGE is attributed to, which is not always req.user.role: a
// clinician is `user` + hasClinicalAccess, and a POA sends as the client's
// representative. One function decides it so no route has to guess.
function actorRole(user) {
  if (!user) return null;
  if (user.role === 'admin') return ROLE.ADMIN;
  // A manager or care coordinator is the office side, but not admin.
  if (user.isManager) return ROLE.MANAGER;
  if (user.role === 'caseManager') return ROLE.CASE_MANAGER;
  if (user.hasClinicalAccess) return ROLE.CLINICAL;
  if (user.role === 'vendor') return ROLE.CAREGIVER;
  if (user.role === 'client') return ROLE.CLIENT;
  if (user.role === 'family') return ROLE.FAMILY;
  return null;
}

const ROLE_LABELS = Object.freeze({
  client: 'Client', family: 'Family', vendor: 'Caregiver',
  clinical: 'Clinician', caseManager: 'Case manager', manager: 'Office', admin: 'Admin'
});

// ---- The channel matrix ----------------------------------------------------
// The brief's table has eleven FROM→TO rows, but several are the same
// conversation read from either end: Client→Caregiver "Direct" and
// Caregiver→Client "Direct" are one thread, not two. So the matrix is stored as
// CHANNELS — a conversation type with a fixed pair of participant roles — and
// `MATRIX_ROWS` below keeps the brief's own table as the thing tests check
// against, so the collapse can never quietly drop a row.
//
// `initiators` is who may OPEN a thread; `participants` is who may then post in
// it. A Care Update is one-directional on purpose: a clinician pushes it, and
// family replying into a clinical thread is exactly what the visibility rules
// exist to prevent — they reply through Support or the Family Portal.
// THE OWNER'S MATRIX, 2026-10-15 ("to quickly close out this messaging
// workflow"). Admin sees, joins and starts every type (isUnrestricted below);
// a manager and a care coordinator message as the office (actorRole).
//   Direct              client, caregiver, admin.
//   Support             client, family, admin; ANY team member may start one
//                       and is on the thread they start. Houses what
//                       Operations used to.
//   Clinical Escalation client and assigned clinician; the whole clinical team
//                       for that patient (case managers / LMSW / LCSW, care
//                       coordinators) is on it too.
//   Behavioral Esc.     caregiver and case manager.
//   Clinical Oversight  started by a clinician only, to the caregiver.
//   Care Update         started by a clinician, a case manager or a care
//                       coordinator; reaches family and the client.
//   Care Team           the client and their whole clinical care team; anyone
//                       on it may start one.
//   Family Portal, Admin Broadcast  unchanged.
// Operations and Care Coordination are RETIRED: nobody starts a new one, and
// threads already on them stay readable and answerable, because deleting a
// conversation somebody had is not a cleanup.
const CHANNELS = Object.freeze({
  // Admin sees every Direct thread and can join it, but is NOT on it, so is
  // never emailed about one (owner, 2026-10-15).
  direct_care: {
    id: 'direct_care', label: 'Direct',
    participants: [ROLE.CLIENT, ROLE.CAREGIVER],
    initiators: [ROLE.CLIENT, ROLE.CAREGIVER, ROLE.ADMIN],
    requiresAssignedCaregiver: true,
    blurb: 'You and the caregiver working with you. The office can see it.',
    blurbByRole: {
      [ROLE.CAREGIVER]: 'You and the client you are working with. The office can see it.',
      [ROLE.ADMIN]: 'The client and the caregiver working with them.'
    }
  },
  // SUPPORT IS ONE-TO-ONE WITH THE OFFICE (owner, 2026-10-15): "when a
  // clinician submits a support message to the office, no other team member but
  // the admin / managers see it. Same for coordinator. or Caregiver. or
  // Patient." Every Support thread is ONE person and the office (admins and
  // managers), whoever starts it:
  //   anyone but the office → that person and the office; a team member may
  //                           tag a client if it is about one, which adds
  //                           nobody;
  //   admin or manager      → the ONE person they pick (singleRecipient).
  // Every Support thread is marked audience_chosen, so only the people on it
  // read it (managers read all Support, admin reads everything).
  support: {
    id: 'support', label: 'Support',
    participants: [ROLE.CLIENT, ROLE.FAMILY, ROLE.ADMIN, ROLE.MANAGER],
    initiators: [ROLE.CLIENT, ROLE.FAMILY, ROLE.ADMIN, ROLE.MANAGER, ROLE.CLINICAL, ROLE.CASE_MANAGER, ROLE.CAREGIVER],
    officeChoosesRecipients: true,
    blurb: 'Scheduling, billing and anything else for the office.',
    blurbByRole: {
      [ROLE.CLIENT]: 'You and the office (admins and managers). Nobody else sees it.',
      [ROLE.FAMILY]: 'You and the office (admins and managers). Nobody else sees it.',
      [ROLE.CAREGIVER]: 'You and the office (admins and managers). Nobody else sees it. Choose a client if it is about one.',
      [ROLE.CLINICAL]: 'You and the office (admins and managers). Nobody else sees it. Choose a client if it is about one.',
      [ROLE.CASE_MANAGER]: 'You and the office (admins and managers). Nobody else sees it. Choose a client if it is about one.',
      [ROLE.MANAGER]: 'The office and one person you choose. Nobody else sees it.',
      [ROLE.ADMIN]: 'The office and one person you choose. Nobody else sees it.'
    }
  },
  clinical_escalation: {
    id: 'clinical_escalation', label: 'Clinical Escalation',
    // The whole clinical team for the patient sees it (owner, 2026-10-15):
    // the assigned clinicians plus the case managers / social workers and care
    // coordinators on the patient's care team.
    participants: [ROLE.CLIENT, ROLE.CLINICAL, ROLE.CASE_MANAGER],
    initiators: [ROLE.CLIENT, ROLE.CLINICAL],
    tracksResponse: true,
    blurb: 'A clinical concern for your clinical team. Not for emergencies — call 911.',
    blurbByRole: {
      [ROLE.CLINICAL]: 'A clinical concern raised about this client. Not for emergencies.',
      [ROLE.CASE_MANAGER]: 'A clinical concern raised about this client. The whole clinical team sees it.'
    }
  },
  operations: {
    id: 'operations', label: 'Operations',
    participants: [ROLE.CAREGIVER, ROLE.ADMIN],
    initiators: [],
    retired: true,   // owner, 2026-10-15: Support houses this now
    blurb: 'Retired. Use Support for the office.'
  },
  behavioral_escalation: {
    id: 'behavioral_escalation', label: 'Behavioral Escalation',
    participants: [ROLE.CAREGIVER, ROLE.CASE_MANAGER],
    initiators: [ROLE.CAREGIVER, ROLE.CASE_MANAGER],
    raisesEscalation: true,
    blurb: 'A behavioral concern for the case manager.',
    blurbByRole: {
      [ROLE.CASE_MANAGER]: 'A behavioral concern raised by the caregiver on this client.'
    }
  },
  clinical_oversight: {
    id: 'clinical_oversight', label: 'Clinical Oversight',
    participants: [ROLE.CLINICAL, ROLE.CAREGIVER],
    initiators: [ROLE.CLINICAL],
    blurb: 'Direction from the clinician to the caregiver on this client.'
  },
  // CARE UPDATE IS THE PATIENT-FACING CARE TEAM CONVERSATION (owner,
  // 2026-12-07: "care update = patient included, with option to choose who
  // gets it"). The patient is always on it, and so are their designated POAs,
  // who are client-equivalent and read whatever the patient reads. A staff
  // starter CHOOSES which other family members get it (none by default). The
  // patient's care team (clinicians, case managers, care coordinators) is on
  // it too. The patient or POA may start one to reach their care team, and a
  // patient's text on the office line lands here. A caregiver never reads one.
  care_update: {
    id: 'care_update', label: 'Care Update',
    participants: [ROLE.CLINICAL, ROLE.CASE_MANAGER, ROLE.FAMILY, ROLE.CLIENT],
    initiators: [ROLE.CLINICAL, ROLE.CASE_MANAGER, ROLE.CLIENT],
    includesPoa: true,
    choosesPatientSide: true,
    requiresAssignedClinician: true,
    blurb: 'You and your care team.',
    blurbByRole: {
      [ROLE.FAMILY]: 'An update from the care team.',
      [ROLE.CLINICAL]: 'The patient, their POA and any family you choose, with the care team.',
      [ROLE.CASE_MANAGER]: 'The patient, their POA and any family you choose, with the care team.',
      [ROLE.ADMIN]: 'The patient, their POA and any family you choose, with the care team.'
    }
  },
  // CARE TEAM IS STAFF ONLY (owner, 2026-12-07: "care team = private and
  // internal, no patients"). The patient's care team: assigned clinicians,
  // case managers / social workers, care coordinators and caregivers. Never
  // the patient, a POA or family, whatever is sent or stored. Whoever starts
  // one chooses which team members get it. Until 2026-12-07 this channel also
  // carried the patient and POA; those threads were moved to Care Update so
  // nobody lost a conversation (splitPatientCareTeamThreads, routes/messaging.js).
  care_team: {
    id: 'care_team', label: 'Care Team',
    participants: [ROLE.CLINICAL, ROLE.CASE_MANAGER, ROLE.CAREGIVER],
    initiators: [ROLE.CLINICAL, ROLE.CASE_MANAGER, ROLE.CAREGIVER],
    choosesRecipients: true,
    staffOnly: true,
    blurb: "The patient's care team only.",
    blurbByRole: {
      [ROLE.ADMIN]: "The patient's care team only."
    }
  },
  admin_direct: {
    id: 'admin_direct', label: 'Admin Broadcast or Direct',
    participants: [ROLE.ADMIN, ROLE.CLIENT, ROLE.FAMILY, ROLE.CAREGIVER, ROLE.CLINICAL, ROLE.CASE_MANAGER],
    initiators: [ROLE.ADMIN],
    blurb: 'A message from the office.'
  },
  care_coordination: {
    id: 'care_coordination', label: 'Care Coordination',
    participants: [ROLE.CLIENT, ROLE.CASE_MANAGER],
    initiators: [],
    retired: true,   // owner, 2026-10-15: Care Team covers it
    blurb: 'Retired. Use Care Team.'
  },
  family_portal: {
    id: 'family_portal', label: 'Family Portal',
    // The client can read their own family's thread with the caregiver, so
    // they can answer in it too (owner, 2026-10-14). They still do not START
    // one: that stays family's and the caregiver's.
    participants: [ROLE.FAMILY, ROLE.CAREGIVER, ROLE.CLIENT],
    initiators: [ROLE.FAMILY, ROLE.CAREGIVER],
    requiresAssignedCaregiver: true,
    blurb: 'Family and the caregiver working with your relative.',
    blurbByRole: {
      [ROLE.CAREGIVER]: "You and this client's family.",
      [ROLE.ADMIN]: 'The family and the caregiver working with this client.'
    }
  }
});

const CHANNEL_IDS = Object.freeze(Object.keys(CHANNELS));

// WHO SEES IT, in a few words on every Start button (owner, 2026-10-16: "add
// descriptors to the buttons for messages so people know which channel is for
// what"). Clinical staff wrote internal team notes into a patient's thread;
// the button now says plainly whether the patient sees what is written.
// `patientSees`: 'yes' | 'no' | 'choose'.
const CHANNEL_AUDIENCE = Object.freeze({
  direct_care: { patientSees: 'yes', note: 'The patient and their caregiver. The patient sees this.' },
  support: { patientSees: 'no', note: 'Just you and the office (admins and managers).' },
  clinical_escalation: { patientSees: 'yes', note: 'A concern with the patient\'s clinical team. The patient sees this.' },
  behavioral_escalation: { patientSees: 'no', note: 'Caregiver and case manager. Staff only.' },
  clinical_oversight: { patientSees: 'no', note: 'Clinician direction to the caregiver. Staff only.' },
  care_update: { patientSees: 'yes', note: 'The patient, their POA and the family you choose.' },
  care_team: { patientSees: 'no', note: 'Staff on the care team only.' },
  admin_direct: { patientSees: 'choose', note: 'From the office to whoever it picks.' },
  family_portal: { patientSees: 'yes', note: 'Family and the caregiver. The patient and family see this.' },
  operations: { patientSees: 'no', note: 'Retired.' },
  care_coordination: { patientSees: 'yes', note: 'Retired.' }
});

/**
 * The one-line description of a channel, IN THE VIEWER'S OWN VOICE.
 *
 * OWNER REPORT, 2026-09-14: a caregiver opening Direct was told the thread was
 * "You and the caregiver working with you." Every blurb had been written from
 * the client's side, so the other participant was described as somebody who is
 * not in the room — and on the channel whose whole point is that there are
 * exactly two people in it. `blurb` stays the default; `blurbByRole` carries
 * the wording for a participant the default does not address. A channel with
 * one neutral sentence needs no entry, which is why most have none.
 */
function blurbFor(channelId, role) {
  const def = CHANNELS[channelId];
  if (!def) return null;
  const byRole = def.blurbByRole || {};
  return (role && byRole[role]) || def.blurb || null;
}

// THE MATRIX AS DATA (owner, 2026-10-15). Every row must resolve to a live
// channel whose participants cover both ends — build-enforced — so the table
// and the channels cannot disagree. It replaces the Session 9 brief's table and
// its 2026-09-13 / 2026-09-29 amendments, which named Operations and Care
// Coordination.
const MATRIX_ROWS = Object.freeze([
  { from: ROLE.CLIENT, to: ROLE.CAREGIVER, label: 'Direct', channel: 'direct_care' },
  { from: ROLE.CAREGIVER, to: ROLE.CLIENT, label: 'Direct', channel: 'direct_care' },
  { from: ROLE.ADMIN, to: ROLE.CLIENT, label: 'Direct', channel: 'direct_care' },
  { from: ROLE.CLIENT, to: ROLE.ADMIN, label: 'Support', channel: 'support' },
  { from: ROLE.FAMILY, to: ROLE.ADMIN, label: 'Support', channel: 'support' },
  { from: ROLE.CAREGIVER, to: ROLE.ADMIN, label: 'Support', channel: 'support' },
  { from: ROLE.CLINICAL, to: ROLE.ADMIN, label: 'Support', channel: 'support' },
  { from: ROLE.CASE_MANAGER, to: ROLE.ADMIN, label: 'Support', channel: 'support' },
  { from: ROLE.CLIENT, to: ROLE.CLINICAL, label: 'Clinical Escalation', channel: 'clinical_escalation' },
  { from: ROLE.CLINICAL, to: ROLE.CLIENT, label: 'Clinical Escalation', channel: 'clinical_escalation' },
  { from: ROLE.CAREGIVER, to: ROLE.CASE_MANAGER, label: 'Behavioral Escalation', channel: 'behavioral_escalation' },
  { from: ROLE.CASE_MANAGER, to: ROLE.CAREGIVER, label: 'Behavioral Escalation', channel: 'behavioral_escalation' },
  { from: ROLE.CLINICAL, to: ROLE.CAREGIVER, label: 'Clinical Oversight', channel: 'clinical_oversight' },
  { from: ROLE.CLINICAL, to: ROLE.FAMILY, label: 'Care Update', channel: 'care_update' },
  { from: ROLE.CASE_MANAGER, to: ROLE.FAMILY, label: 'Care Update', channel: 'care_update' },
  { from: ROLE.CLINICAL, to: ROLE.CLIENT, label: 'Care Update', channel: 'care_update' },
  { from: ROLE.CASE_MANAGER, to: ROLE.CLIENT, label: 'Care Update', channel: 'care_update' },
  { from: ROLE.CLIENT, to: ROLE.CLINICAL, label: 'Care Update', channel: 'care_update' },
  { from: ROLE.CLINICAL, to: ROLE.CASE_MANAGER, label: 'Care Team', channel: 'care_team' },
  { from: ROLE.CASE_MANAGER, to: ROLE.CLINICAL, label: 'Care Team', channel: 'care_team' },
  { from: ROLE.CAREGIVER, to: ROLE.CLINICAL, label: 'Care Team', channel: 'care_team' },
  { from: ROLE.ADMIN, to: '*', label: 'Admin Broadcast or Direct', channel: 'admin_direct' },
  { from: ROLE.FAMILY, to: ROLE.CAREGIVER, label: 'Family Portal', channel: 'family_portal' }
]);

// The roles that work for the agency. Everything that distinguishes "staff" from
// "the people we serve" keys off this one list rather than each site restating
// it. ADMIN is the unrestricted one; the lab-era `isManager` flag has no GFC
// role of its own and collapses here, which is what "admin / manager" means in
// the owner's instruction.
const STAFF_ROLES = Object.freeze([ROLE.ADMIN, ROLE.MANAGER, ROLE.CLINICAL, ROLE.CASE_MANAGER, ROLE.CAREGIVER]);
const isStaffRole = (role) => STAFF_ROLES.includes(role);
// ONLY admin sees, joins and starts every type (owner, 2026-10-15). A manager
// is the office for Support and reads Admin Broadcasts, and nothing more unless
// they are on a thread.
const isUnrestricted = (user) => actorRole(user) === ROLE.ADMIN;
// The office: admins and managers. Support is the team's line to it.
const isOffice = (user) => { const r = actorRole(user); return r === ROLE.ADMIN || r === ROLE.MANAGER; };

const channelById = (id) => CHANNELS[String(id || '')] || null;

// A designated POA is CLIENT-EQUIVALENT (owner decision 08/2026, spec §4.3). The
// participant and initiator checks used to read the raw role, so a POA — role
// `family` — could READ a client's Clinical Escalation, Direct or Care
// Coordination thread and could neither reply to it nor start one: the matrix
// lists `client`, not `family`. Found 2026-09-29 by running it; the Care Team
// channel would have inherited it. Sender attribution is unchanged: a POA still
// posts as "<POA> as POA for <client>".
const effectiveRole = (user, isPoa) => {
  const role = actorRole(user);
  return (role === ROLE.FAMILY && isPoa) ? ROLE.CLIENT : role;
};
// Every role a person acts as, for checking a channel's lists. A POA is
// client-equivalent AND still a family member, so they keep the family
// channels they already had and gain the client ones.
// A care coordinator on THIS client's care team also acts as part of the
// clinical team for that client (owner, 2026-10-15: coordinators make care
// updates and see clinical escalations), so they hold the case-manager slot's
// channels there. A manager not on the client's care team holds none of them.
const rolesFor = (user, isPoa, client) => {
  const role = actorRole(user);
  if (role === ROLE.FAMILY && isPoa) return [ROLE.CLIENT, ROLE.FAMILY];
  if (role === ROLE.MANAGER && client && user && caseManagerIds(client).includes(String(user.id))) return [ROLE.MANAGER, ROLE.CASE_MANAGER];
  return [role];
};
const anyRole = (list, roles) => roles.some(r => list.includes(r));

// ---- Who is attached to this client ---------------------------------------
// Reused from Session 6 rather than restated where the rule already exists:
// `isAssignedToCaregiver` is caregiverRepository's, and this module takes it as
// an argument rather than requiring that file, so the two cannot drift and this
// one stays pure.
const careTeamOf = (client) => (client && client.careTeam) || {};

function assignedCaregiverIds(client) {
  const ct = careTeamOf(client);
  return [ct.primaryCaregiver, ct.backupCaregiver].filter(Boolean);
}

function assignedClinicianIds(client) {
  const ct = careTeamOf(client);
  return Array.isArray(ct.assignedFNPs) ? ct.assignedFNPs.filter(Boolean) : [];
}

const assignedCaseManagerId = (client) => careTeamOf(client).assignedCaseManager || null;
// Every case manager attached to this client: the assigned one, plus anyone who
// joined as a SUPPORTING case manager because a patient was referred to them
// while the slot was held (owner, 2026-10-12). Used for SCOPE (who may read and
// message about this client) only. Routing a behavioral escalation and the
// "no case manager yet" carve-out stay on the assigned one.
const caseManagerIds = (client) => {
  const ct = careTeamOf(client);
  const extra = Array.isArray(ct.supportingCaseManagers) ? ct.supportingCaseManagers.filter(Boolean) : [];
  // Care coordinators support the case manager on this client and share
  // their scope (owner, 2026-10-14).
  const coordinators = Array.isArray(ct.careCoordinators) ? ct.careCoordinators.filter(Boolean) : [];
  return [ct.assignedCaseManager, ...extra, ...coordinators].filter(Boolean).map(String);
};

// The people on a client's care team a Care Team message can go to (owner,
// 2026-10-15): assigned clinicians, case managers (assigned, supporting) and
// care coordinators, and the primary and backup caregivers. Active accounts
// only, each once, named with what they do. The composer's checklist and the
// route's check read this one list, so the two cannot disagree.
function careTeamMembers(client, users) {
  const list = Array.isArray(users) ? users : [];
  const byId = new Map(list.filter(Boolean).map(u => [String(u.id), u]));
  const ct = careTeamOf(client);
  const coordinators = new Set((Array.isArray(ct.careCoordinators) ? ct.careCoordinators : []).map(String));
  const out = [];
  const seen = new Set();
  const push = (id, what) => {
    const u = byId.get(String(id));
    if (!u || seen.has(u.id) || (u.accountStatus || 'active') === 'inactive') return;
    seen.add(u.id);
    out.push({ id: u.id, name: u.name || u.email || 'Team member', what });
  };
  assignedClinicianIds(client).forEach(id => push(id, 'Clinician'));
  caseManagerIds(client).forEach(id => push(id, coordinators.has(String(id)) ? 'Care coordinator' : 'Case manager'));
  assignedCaregiverIds(client).forEach(id => push(id, 'Caregiver'));
  return out;
}

// WHO A SENDER MAY CHOOSE, for a conversation whose sender chooses. `null`
// means this sender does not choose here: the channel's own people are used.
//   Care Team   — the patient's care team, and nobody on the patient's side
//                 (owner, 2026-12-07: "care team = private and internal").
//   Care Update — a staff starter: the patient and their POAs, who are always
//                 on it (`locked`), and any other family member, off until
//                 ticked (`defaultOn: false`). The care team is on it too and
//                 is not chosen. A patient or POA starting one does not choose.
//   Support     — only when the OFFICE starts it: the patient, their family,
//                 and the care team.
// Never the sender. The composer shows this list and the route checks the
// choice against it, so the two cannot disagree.
function audienceFor(channelId, { user, client, users, isPoa = false } = {}) {
  const ch = CHANNELS[channelId];
  if (!ch) return null;
  const office = isOffice(user);
  const list = Array.isArray(users) ? users : [];
  const notSender = (m) => !user || m.id !== user.id;
  if (ch.choosesPatientSide) {
    if (!client || !user) return null;
    const role = effectiveRole(user, isPoa);
    if (!isStaffRole(role)) return null;
    const family = familyLinks.familyFor(list, client.id);
    return [{ id: client.id, name: client.name || 'Patient', what: 'Patient', locked: true, defaultOn: true }]
      .concat(family.map(f => f.link.isPoa
        ? { id: f.user.id, name: f.user.name || f.user.email || 'POA', what: 'POA', locked: true, defaultOn: true }
        : { id: f.user.id, name: f.user.name || f.user.email || 'Family', what: 'Family', locked: false, defaultOn: false }))
      .filter(notSender);
  }
  if (!ch.choosesRecipients && !(ch.officeChoosesRecipients && office)) return null;
  const active = (u) => u && (u.accountStatus || 'active') !== 'inactive';
  // The office writing to someone with no client chosen: any team member who
  // is not the office (clinicians, case managers, caregivers).
  if (!client) {
    if (!ch.officeChoosesRecipients) return null;
    const what = (u) => u.role === 'caseManager' ? 'Case manager' : u.role === 'vendor' ? 'Caregiver' : 'Clinician';
    return list.filter(u => active(u) && u.id !== (user && user.id) && !u.isManager && u.role !== 'admin' &&
      (u.role === 'caseManager' || (u.role === 'vendor' && u.licenseLevel) || (u.role === 'user' && (u.clinicalRole || u.hasClinicalAccess) && u.clinicalRole !== 'readOnly')))
      .map(u => ({ id: u.id, name: u.name || u.email || 'Team member', what: what(u) }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }
  // Staff only: the care team, never the patient's side.
  if (ch.staffOnly) return careTeamMembers(client, users).filter(notSender);
  const family = familyLinks.familyFor(list, client.id);
  const side = [{ id: client.id, name: client.name || 'Patient', what: 'Patient' }]
    .concat(family.map(f => ({ id: f.user.id, name: f.user.name || f.user.email || 'Family', what: f.link.isPoa ? 'POA' : 'Family' })));
  return side.concat(careTeamMembers(client, users)).filter(notSender);
}

// Is a caregiver actively assigned to this client? The client↔caregiver channel
// turns on and off with this, and the brief is explicit that when it is off the
// channel is DISABLED WITH A REASON, never hidden: a family member who cannot
// find the button assumes the app is broken, while one who reads "no caregiver
// is assigned yet" knows to call the office.
function hasActiveCaregiver(client, users) {
  const ids = assignedCaregiverIds(client);
  if (!ids.length) return false;
  const list = Array.isArray(users) ? users : [];
  return ids.some(id => {
    const u = list.find(x => x && x.id === id);
    return !!u && (u.accountStatus || 'active') !== 'inactive';
  });
}

// ---- Which clients a user may message about --------------------------------
// The owner's scoping rule, in one function, so the client picker and the
// routes cannot disagree about it:
//   admin / manager — every client.
//   clinical        — the clients whose care team they are on.
//   case manager    — the clients they are the case manager for.
//   caregiver       — the clients they are assigned to. Session 6 owns that
//                     rule (id OR name OR care-team slot), so it is passed in
//                     rather than restated here, and the two cannot drift.
//   client / family — their own, and nobody else's.
// A role this does not name reaches nobody, because failing open on "which
// patients may I see" is the defect this file has already had once.
function clientInScope(user, client, { caregiverAssigned = false } = {}) {
  if (!user || !client) return false;
  if (isUnrestricted(user)) return true;
  const role = actorRole(user);
  // The office answers Support about any client.
  if (role === ROLE.MANAGER) return true;
  // A licensed social worker set up as a clinician account (LMSW/LCSW) can be
  // the client's case manager too (owner, 2026-10-14: Courtney could not see
  // Juanita). Either slot puts the client in scope.
  if (role === ROLE.CLINICAL) return assignedClinicianIds(client).includes(user.id) || caseManagerIds(client).includes(String(user.id));
  if (role === ROLE.CASE_MANAGER) return caseManagerIds(client).includes(String(user.id));
  if (role === ROLE.CAREGIVER) return !!caregiverAssigned || assignedCaregiverIds(client).includes(user.id);
  if (role === ROLE.CLIENT || role === ROLE.FAMILY) return ownClientId(user) === client.id;
  return false;
}

// ---- Channel availability, with a reason for every refusal -----------------
// Never a bare false. "Not available" and "not available BECAUSE no caregiver is
// assigned yet" are different answers, and only the second one tells a person
// what to do next.
function channelAvailability(channelId, { user, client, users, isPoa = false }) {
  const channel = channelById(channelId);
  if (!channel) return { available: false, code: 'UNKNOWN_CHANNEL', reason: `"${channelId}" is not a channel.` };

  const role = effectiveRole(user, isPoa);
  if (!role) return { available: false, code: 'UNKNOWN_ROLE', reason: 'This account has no messaging role.' };
  if (channel.retired) {
    return { available: false, code: 'CHANNEL_RETIRED', reason: `${channel.label} is retired. ${channel.blurb.replace(/^Retired\. /, '')}` };
  }

  // Admin starts anything (owner rule 2026-09-13: "admin / manager should be
  // able to message anyone"). Every other role is held to the matrix.
  if (!isUnrestricted(user) && !anyRole(channel.initiators, rolesFor(user, isPoa, client))) {
    return {
      available: false, code: 'CHANNEL_NOT_YOURS',
      reason: `${ROLE_LABELS[role]}s do not start ${channel.label} messages.`
    };
  }
  // SUPPORT NEEDS NO CLIENT for a team member (owner, 2026-10-15: every
  // caregiver can reach the office, assigned to a client or not). A timesheet
  // or a schedule question is not about one patient.
  if (!client && channelId === 'support' && isStaffRole(role)) return { available: true, code: null, reason: null };
  if (!client) {
    return { available: false, code: 'NO_CLIENT', reason: 'This channel is about a specific client, and none is selected.' };
  }
  if (channel.requiresAssignedCaregiver && !hasActiveCaregiver(client, users)) {
    return {
      available: false, code: 'NO_CAREGIVER_ASSIGNED',
      reason: 'No caregiver is assigned yet, so there is nobody on the other end. The office assigns one, and this opens on its own.'
    };
  }
  // Care Team is a conversation with a clinician, so a patient or POA starting
  // one needs somebody on the other end. Shown DISABLED with the reason, never
  // hidden. A clinician or admin starting one is the somebody.
  if (channel.requiresAssignedClinician && (role === ROLE.CLIENT || role === ROLE.FAMILY) &&
      !assignedClinicianIds(client).length && !caseManagerIds(client).length) {
    return {
      available: false, code: 'NO_CLINICIAN_ASSIGNED_YET',
      reason: 'Nobody is on your care team yet, so there is nobody on the other end. The office assigns one, and this opens on its own. For anything urgent, call the office.'
    };
  }
  if (channelId === 'clinical_escalation' && !assignedClinicianIds(client).length) {
    // Still OPEN — an unanswered clinical concern must not be silently
    // impossible to raise — but the sender is told where it actually goes.
    return {
      available: true, code: 'NO_CLINICIAN_ASSIGNED',
      reason: 'No clinician is assigned to this client yet, so this goes to the office.'
    };
  }
  if (channelId === 'behavioral_escalation' && !assignedCaseManagerId(client)) {
    return {
      available: true, code: 'NO_CASE_MANAGER_ASSIGNED',
      reason: 'No case manager is assigned to this client yet, so this goes to the office.'
    };
  }
  return { available: true, code: null, reason: null };
}

// Every channel this user could open for this client, each carrying its own
// availability. The UI renders the unavailable ones disabled with their reason
// rather than omitting them.
// Whether the patient's side (the client, or family) is on this channel at all,
// read from the channel's own participant list. The clinician chart files its
// Messages under "Patient" and "Care Team" by this, so the split is the
// matrix's answer and never a list restated on a page (2026-10-12 redesign).
function withPatient(id) {
  const c = CHANNELS[id];
  return !!c && c.participants.some(r => r === ROLE.CLIENT || r === ROLE.FAMILY);
}

function channelsFor({ user, client, users, isPoa = false }) {
  const role = effectiveRole(user, isPoa);
  return CHANNEL_IDS
    .filter(id => !CHANNELS[id].retired)
    .filter(id => isUnrestricted(user) || anyRole(CHANNELS[id].initiators, rolesFor(user, isPoa, client)))
    .map(id => {
      const a = channelAvailability(id, { user, client, users, isPoa });
      return {
        id, label: CHANNELS[id].label, blurb: blurbFor(id, role),
        available: a.available, code: a.code, reason: a.reason,
        oneWay: !!CHANNELS[id].oneWay,
        withPatient: withPatient(id),
        // Who the starter may send a Care Team message to, never including
        // themselves (owner, 2026-10-15).
        ...(() => { const r = audienceFor(id, { user, client, users, isPoa }); return r ? { recipients: r } : {}; })(),
        // Support from the office goes to ONE person (owner, 2026-10-15).
        singleRecipient: id === 'support' && isOffice(user),
        // Who sees it, for the Start button (owner, 2026-10-16).
        patientSees: (CHANNEL_AUDIENCE[id] || {}).patientSees || null,
        audienceNote: (CHANNEL_AUDIENCE[id] || {}).note || null
      };
    });
}

// ---- Visibility ------------------------------------------------------------
// ONE function decides who may read a thread, and every route goes through it.
// The rules are the brief's, stated as code rather than as a convention:
//
//   Admin          — everything.
//   Caregiver      — only threads they are a party to, on a client they are
//                    assigned to. Never a clinician-to-family or
//                    clinician-to-client thread, even about their own client.
//   Family         — their linked client's caregiver and admin threads, plus a
//                    Care Update a clinician chose to push. Never anything else
//                    clinical.
//   POA family     — client-equivalent: whatever the client themselves may see.
//   Case manager   — every Behavioral Escalation thread. Never clinical notes,
//                    never the family portal.
//   Clinical       — every thread for a client they are assigned to.
//   Client         — their own threads.
//
// `isParty` is deliberately not the whole test. A case manager sees behavioral
// threads they were never named on, and a caregiver is NOT admitted to a
// clinical thread about their own client just because it concerns them.
// WHOSE client record is this viewer attached to? Resolved from the VIEWER,
// never from the thread. The bug this replaces compared the thread's client to
// the thread's own client — a tautology that was always false, so the guard it
// looked like never once fired and every client could read every other
// client's conversations. Fail closed: a viewer whose own client cannot be
// established is attached to none.
//   client  — the client user IS the client record, so their own id.
//   family  — the client they are linked to, POA or not.
// Anyone else has no own-client and is governed by the staff rules above.
function ownClientId(user) {
  if (!user) return null;
  if (user.role === 'client') return user.id || null;
  if (user.role === 'family') return user.familyOfClientId || null;
  return null;
}

function isParty(thread, userId) {
  return (thread.participant_ids || []).includes(userId);
}

function threadVisibility(user, thread, { client, isPoa = false } = {}) {
  const deny = (code, reason) => ({ visible: false, code, reason });
  if (!user || !thread) return deny('THREAD_NOT_VISIBLE', 'That conversation is not yours.');

  const role = actorRole(user);
  const channel = channelById(thread.channel);
  if (!channel) return deny('UNKNOWN_CHANNEL', 'That conversation has no readable channel.');

  if (role === ROLE.ADMIN) return { visible: true, code: null, reason: null };

  // A manager or care coordinator: every Support thread and every Admin
  // Broadcast (the office's own channels), and otherwise only what they are on
  // — a coordinator is put on their patients' clinical threads by the care
  // team (owner, 2026-10-15).
  if (role === ROLE.MANAGER) {
    if (thread.channel === 'support' || thread.channel === 'admin_direct') return { visible: true, code: null, reason: null };
    if (isParty(thread, user.id)) return { visible: true, code: null, reason: null };
    return deny('OFFICE_SCOPE', 'Managers see Support and Admin Broadcasts, and anything they are on.');
  }

  if (role === ROLE.CASE_MANAGER) {
    // Owner rule 2026-09-13: "from case manager permission down, would be
    // scoped to them only seeing patients assigned to them." So the scope is
    // the CLIENT, not the channel — a case manager assigned to this client
    // reads every conversation about them, whether or not anyone remembered to
    // name them on it. That is wider than the brief's behavioral-only rule on
    // their own clients and NARROWER everywhere else, and it is consistent with
    // the 08/2026 owner decision that gave case managers scoped clinical READ.
    // A Care Team message the starter sent to CHOSEN people is read only by
    // them, whoever else is on the care team (owner, 2026-10-15).
    if (thread.audience_chosen && !isParty(thread, user.id)) {
      return deny('NOT_ON_THIS_MESSAGE', 'This message was sent to other members of the care team.');
    }
    if (caseManagerIds(client).includes(String(user.id))) return { visible: true, code: null, reason: null };
    if (isParty(thread, user.id)) return { visible: true, code: null, reason: null };
    // The one carve-out, and it is the reason the brief made behavioral
    // role-based in the first place: a behavioral concern raised about a client
    // who has NO case manager yet is exactly the one somebody needs to read.
    // Scoping it to nobody would leave it unread; admin sees it either way.
    if (thread.channel === 'behavioral_escalation' && !assignedCaseManagerId(client)) {
      return { visible: true, code: 'UNASSIGNED_ESCALATION', reason: null };
    }
    return deny('CASE_MANAGER_SCOPE', 'You are not the case manager for this client.');
  }

  if (role === ROLE.CLINICAL) {
    if (thread.audience_chosen && !isParty(thread, user.id)) {
      return deny('NOT_ON_THIS_MESSAGE', 'This message was sent to other members of the care team.');
    }
    const assigned = client ? (assignedClinicianIds(client).includes(user.id) || caseManagerIds(client).includes(String(user.id))) : false;
    if (assigned || isParty(thread, user.id)) return { visible: true, code: null, reason: null };
    return deny('CLINICAL_NOT_ASSIGNED', 'You are not on this client\'s care team.');
  }

  if (role === ROLE.CAREGIVER) {
    // A caregiver's own threads only. Being assigned to the client is necessary
    // and NOT sufficient: a clinician-to-family thread about their client is
    // still not theirs to read.
    if (!isParty(thread, user.id)) {
      return deny('THREAD_NOT_YOURS', 'That conversation is not one of yours.');
    }
    return { visible: true, code: null, reason: null };
  }

  if (role === ROLE.CLIENT || (role === ROLE.FAMILY && isPoa)) {
    // A POA reads what the client reads — the 4.3 acting gate, applied to
    // messaging rather than restated.
    const mine = ownClientId(user);
    if (!mine || thread.client_id !== mine) {
      return deny('THREAD_NOT_YOURS', 'That conversation belongs to another client.');
    }
    // Care Team is staff only (owner, 2026-12-07), so it is not here whatever
    // the participant list on an old row says.
    const clientChannels = ['direct_care', 'support', 'clinical_escalation', 'care_coordination', 'admin_direct', 'care_update', 'family_portal'];
    if (channel.staffOnly || !clientChannels.includes(thread.channel)) {
      return deny('THREAD_NOT_YOURS', 'That conversation is between staff.');
    }
    // A message its sender sent to chosen people (a team member's Support
    // thread, a Care Team message without the patient) is read only by them.
    // A POA reads it whenever the patient is on it (owner, 2026-10-26).
    const onIt = isParty(thread, user.id) || (role === ROLE.FAMILY && isPoa && isParty(thread, mine));
    if (thread.audience_chosen && !onIt) {
      return deny('NOT_ON_THIS_MESSAGE', 'That conversation is between staff.');
    }
    return { visible: true, code: null, reason: null };
  }

  if (role === ROLE.FAMILY) {
    const mine = ownClientId(user);
    if (!mine || thread.client_id !== mine) {
      return deny('THREAD_NOT_YOURS', 'That conversation belongs to another client.');
    }
    // Family gets caregiver and admin threads, plus a Care Update a clinician
    // pushed to them. `care_update` is the ONLY clinical channel here, and it
    // reaches family only because a clinician deliberately sent it. Since
    // 2026-12-07 the sender ticks which family members get it
    // (`patient_side_chosen`), so only the ones ticked read it. An older Care
    // Update, sent before the choice existed, reads as it always did.
    const familyChannels = ['family_portal', 'support', 'admin_direct', 'care_update'];
    if (channel.staffOnly || !familyChannels.includes(thread.channel)) {
      return deny('FAMILY_SCOPE', 'Family messaging covers the caregiver and the office.');
    }
    if (thread.channel === 'care_update' && thread.patient_side_chosen) {
      if (!(thread.family_chosen_ids || []).includes(user.id)) return deny('THREAD_NOT_YOURS', 'That conversation is not one of yours.');
      return { visible: true, code: null, reason: null };
    }
    if (!isParty(thread, user.id) && (thread.channel !== 'care_update' || thread.audience_chosen)) {
      return deny('THREAD_NOT_YOURS', 'That conversation is not one of yours.');
    }
    return { visible: true, code: null, reason: null };
  }

  return deny('THREAD_NOT_VISIBLE', 'That conversation is not yours.');
}

// May this user POST into a thread they can already see? Reading and writing
// are different questions: a Care Update is readable by family and writable
// only by the clinician who owns it.
function canPostToThread(user, thread, { client, isPoa = false, responder = null } = {}) {
  const seen = threadVisibility(user, thread, { client, isPoa });
  if (!seen.visible) return { allowed: false, code: seen.code, reason: seen.reason };

  const role = effectiveRole(user, isPoa);
  const channel = channelById(thread.channel);
  if (!channel) return { allowed: false, code: 'UNKNOWN_CHANNEL', reason: 'That conversation has no channel.' };

  if (channel.oneWay && !anyRole(channel.initiators, rolesFor(user, isPoa, client)) && !isUnrestricted(user)) {
    return {
      allowed: false, code: 'CHANNEL_READ_ONLY',
      reason: `A ${channel.label} is an update, not a conversation. Reply through Support and the office will route it.`
    };
  }
  // Owner rule 2026-09-13: a staff member who can SEE a conversation may
  // answer it. Visibility is already the control and it is the stricter of the
  // two — a case manager only reaches their own clients, a caregiver only
  // their own threads, and admin reaches everything by design. Holding staff to
  // the participant list on top of that produced the defect this replaces:
  // an administrator could open a Direct thread, read every word, and was told
  // "Admins do not post in Direct" — a conversation they were accountable for
  // and locked out of. The participant list still governs everyone else, which
  // is what keeps family out of a clinical thread.
  if (!isStaffRole(role) && !anyRole(channel.participants, rolesFor(user, isPoa, client))) {
    return { allowed: false, code: 'NOT_A_PARTICIPANT', reason: `${ROLE_LABELS[role]}s do not post in ${channel.label}.` };
  }
  if (thread.status === 'closed') {
    return { allowed: false, code: 'THREAD_CLOSED', reason: 'That conversation has been closed.' };
  }
  // One staff voice to the patient (owner, 2026-10-16). The super admin
  // always may; anyone else on the staff side only if they are the one
  // answering, or nobody is yet.
  if (thread.channel === 'care_update' && isStaffRole(role) && role !== ROLE.ADMIN &&
      responder && responder.id && String(responder.id) !== String(user.id)) {
    return {
      allowed: false, code: 'PATIENT_THREAD_ONE_RESPONDER',
      reason: `${responder.name || 'The staff member who sent it'} answers the patient on this Care Update.`
    };
  }
  return { allowed: true, code: null, reason: null };
}

// ---- One staff voice on a Care Update (owner, 2026-10-16) ------------------
// "Our clinical staff messaged internal team member notes to Ms. Juanita's
// patient chat bubble." On a CARE UPDATE — and only there (owner: "I only want
// this change for the care update thread") — the staff member who started it
// is the one who answers the patient and family; the super admin can always
// answer; every other staff member reads it and is pointed at a team-only
// channel. The patient side replies as before. Every other channel is
// unchanged. `isPatientFacing` also drives the yellow "Patient sees this"
// badge on threads.
const CLIENT_SIDE_ROLES = Object.freeze([ROLE.CLIENT, ROLE.FAMILY, 'POA']);
// Is the patient side on this thread? Stored at creation (`patient_facing`);
// for a thread written before that, worked out from who started it and
// whether its channel carries the patient side.
function isPatientFacing(thread) {
  if (!thread) return false;
  // Staff-only channels never are, whatever an old row says (owner, 2026-12-07).
  if (CHANNELS[thread.channel] && CHANNELS[thread.channel].staffOnly) return false;
  if (typeof thread.patient_facing === 'boolean') return thread.patient_facing;
  if (CLIENT_SIDE_ROLES.includes(thread.started_by_role)) return true;
  if (thread.audience_chosen) return false;
  const ch = CHANNELS[thread.channel];
  return !!ch && thread.channel !== 'support' && ch.participants.some(r => r === ROLE.CLIENT || r === ROLE.FAMILY);
}
// The ONE staff member who answers the patient on this thread, or null when
// nobody has yet (the first to answer takes it). Stored as
// `staff_responder_id`; for an older thread, the staff member who started it,
// else the first staff member who wrote in it. The super admin never takes it,
// so stepping in does not lock out the clinician who should answer.
function staffResponder(thread, messages) {
  if (!thread) return null;
  if (thread.staff_responder_id) return { id: thread.staff_responder_id, name: thread.staff_responder_name || null };
  const isStaffSender = (role) => role && !CLIENT_SIDE_ROLES.includes(role) && role !== ROLE.ADMIN;
  if (isStaffSender(thread.started_by_role)) return { id: thread.started_by, name: thread.started_by_name || null };
  const first = (Array.isArray(messages) ? messages : [])
    .slice().sort((a, b) => String(a.sent_at).localeCompare(String(b.sent_at)))
    .find(m => m && isStaffSender(m.from_role));
  return first ? { id: first.from_user_id, name: first.from_name || first.display_name || null } : null;
}

// Deleting a thread is the super admin's alone (owner, 2026-10-14): role
// `admin`, never a manager, never anyone else. While viewing as another user
// the request carries THAT user, so this is false there too.
function canDeleteThread(user) {
  return !!user && user.role === 'admin' && user.accountStatus !== 'inactive';
}

// Editing a sent message is the super admin's alone too (owner, 2026-10-14),
// at any point after it was sent. Same rule as deleting a thread, so the two
// cannot drift: role `admin`, never a manager, never the sender themselves.
function canEditMessage(user) {
  return canDeleteThread(user);
}

// Deleting ONE message is the super admin's alone too (owner, 2026-10-16), by
// the same rule, so the three cannot drift.
function canDeleteMessage(user) {
  return canDeleteThread(user);
}

// ---- What a person is, in words (owner, 2026-10-16) -----------------------
// "Verify the labels for who is in the chat." The messaging ROLE is coarse (an
// RN, an LCSW and a provider are all `clinical`; a care coordinator messages
// as the office), so a label read off it was wrong for half the team: a
// coordinator's message read "Office", every licensed clinician "Clinician".
// This answers from the account itself, the same account type the user form
// sets (accountTypes.js), and is stored on each message when it is sent.
// It reads the ACCOUNT TYPE (accountTypes.js), so the label in a chat can
// never disagree with what the user form says that person is.
const PERSON_LABELS = Object.freeze({
  admin: 'Admin', manager: 'Manager', provider: 'Provider', rn: 'RN', lcsw: 'LCSW',
  lmsw: 'Case manager (LMSW)', coordinator: 'Care coordinator', caregiver: 'Caregiver',
  client: 'Patient', family: 'Family'
});
// `clientId` names the patient the conversation is about: a family account can
// be POA for one patient and plain family for another (familyLinks.js).
function personLabel(u, clientId = null) {
  if (!u) return 'Unknown';
  const type = accountTypes.accountTypeOf(u);
  if (type === 'family') return (clientId ? familyLinks.isPoaFor(u, clientId) : u.familyIsPoa) ? 'POA' : 'Family';
  if (type && PERSON_LABELS[type]) return PERSON_LABELS[type];
  // A record that maps onto no type yet (an admin still has to choose one).
  if (u.hasClinicalAccess) return 'Clinician';
  return 'Staff';
}

// ---- Sender identity -------------------------------------------------------
// A POA's message is displayed as "<POA name> as POA for <client name>" to
// EVERY recipient — the 4.3 rule, and the reason it matters is the same here as
// on a signature: the client's name must never be presented as the author of
// something the client did not write.
function senderIdentity(user, { client, isPoa = false } = {}) {
  const role = actorRole(user);
  const name = (user && user.name) || (user && user.email) || 'Unknown';
  if (isPoa && client) {
    return {
      fromUserId: user.id,
      fromRole: 'POA',
      fromName: name,
      displayName: `${name} as POA for ${client.name || 'the client'}`,
      actingFor: client.id
    };
  }
  return {
    fromUserId: user ? user.id : null,
    fromRole: role,
    fromName: name,
    displayName: name,
    actingFor: null
  };
}

// ---- Message validation ----------------------------------------------------
const MAX_BODY = 4000;
// Attachments (owner, 2026-09-29). PDF, JPEG and PNG only — typed by their BYTES
// by the route, the same sniff every other upload uses — a few per message.
const MAX_ATTACHMENTS = 5;
const ATTACHMENT_MIMES = Object.freeze(['application/pdf', 'image/jpeg', 'image/png']);

// `format: 'markup'` is the six-shape formatting (public/note-format.js); a
// message without it is PLAIN TEXT and is never run through the formatter — an
// older message that happens to contain `_` or `- ` must not turn into
// underlines and bullets. A message may be attachments alone.
function validateMessage(input, { attachmentCount = 0 } = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const format = src.format === 'markup' ? 'markup' : 'plain';
  // A multipart form (how a message with files travels) carries line breaks as CRLF.
  const body = typeof src.body === 'string' ? src.body.replace(/\r\n?/g, '\n').trim() : '';
  const blank = format === 'markup' ? nf.isBlank(typeof src.body === 'string' ? src.body : '') : !body;
  const errors = [];
  if (blank && !attachmentCount) errors.push({ field: 'body', code: 'BODY_REQUIRED', message: 'Write a message first.' });
  if (body.length > MAX_BODY) {
    errors.push({ field: 'body', code: 'BODY_TOO_LONG', message: `Messages are up to ${MAX_BODY} characters. That one is ${body.length}.` });
  }
  if (attachmentCount > MAX_ATTACHMENTS) {
    errors.push({ field: 'attachments', code: 'TOO_MANY_ATTACHMENTS', message: `A message carries up to ${MAX_ATTACHMENTS} attachments.` });
  }
  return { valid: errors.length === 0, errors, clean: { body: body.slice(0, MAX_BODY), format } };
}

// The one-line preview a thread list and a notice may show: plain text, never
// markup, and a note that a file came with it.
function previewOf(body, format, attachments) {
  const text = format === 'markup' ? nf.toPlainText(body || '') : String(body || '');
  const flat = text.replace(/\s+/g, ' ').trim();
  const n = (attachments || []).length;
  if (flat) return (flat + (n ? ` · ${n} attachment${n > 1 ? 's' : ''}` : '')).slice(0, 120);
  return n ? `${n} attachment${n > 1 ? 's' : ''}: ${attachments[0].name}`.slice(0, 120) : '';
}

// ---- Clinical escalation response status -----------------------------------
// A clinical concern is not a message that has been delivered; it is a question
// waiting for an answer. Forward-only, and `responded` is set by a CLINICIAN
// replying, never by the sender.
const RESPONSE_STATUSES = Object.freeze(['awaiting_response', 'acknowledged', 'responded', 'closed']);
const RESPONSE_TRANSITIONS = Object.freeze({
  awaiting_response: ['acknowledged', 'responded', 'closed'],
  acknowledged: ['responded', 'closed'],
  responded: ['closed'],
  closed: []
});
const canTransitionResponse = (from, to) => (RESPONSE_TRANSITIONS[from] || []).includes(to);

function responseRefusal(from, to) {
  if (!RESPONSE_STATUSES.includes(to)) return { code: 'UNKNOWN_RESPONSE_STATUS', message: `"${to}" is not a response status.` };
  if (canTransitionResponse(from, to)) return null;
  if (from === 'closed') return { code: 'ESCALATION_CLOSED', message: 'That escalation is closed.' };
  return { code: 'INVALID_RESPONSE_TRANSITION', message: `A ${from.replace(/_/g, ' ')} escalation cannot become ${to.replace(/_/g, ' ')}.` };
}

// ---- Thread shaping --------------------------------------------------------
const threadTitle = (thread) => {
  const channel = channelById(thread.channel);
  return channel ? channel.label : 'Conversation';
};

// Unread is per-user and derived, never a stored counter: a counter and the
// messages it counts drift, and the count is the thing people trust.
function unreadCount(messages, userId) {
  return (messages || []).filter(m => m && m.from_user_id !== userId && !(m.read_by || []).includes(userId)).length;
}

module.exports = {
  canEditMessage,
  ROLE, ROLE_LABELS, actorRole,
  CHANNELS, CHANNEL_IDS, MATRIX_ROWS, channelById, blurbFor,
  STAFF_ROLES, isStaffRole, isUnrestricted,
  CHANNEL_AUDIENCE, isPatientFacing, canDeleteMessage, personLabel, staffResponder, CLIENT_SIDE_ROLES,
  careTeamOf, assignedCaregiverIds, assignedClinicianIds, assignedCaseManagerId, caseManagerIds, careTeamMembers, audienceFor, isOffice, hasActiveCaregiver,
  clientInScope, channelAvailability, channelsFor, withPatient,
  isParty, ownClientId, threadVisibility, canPostToThread, canDeleteThread,
  senderIdentity, validateMessage, previewOf, effectiveRole, MAX_BODY, MAX_ATTACHMENTS, ATTACHMENT_MIMES,
  RESPONSE_STATUSES, RESPONSE_TRANSITIONS, canTransitionResponse, responseRefusal,
  threadTitle, unreadCount
};
