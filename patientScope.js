// ============================================================================
// patientScope.js — WHICH PATIENTS A STAFF MEMBER MAY SEE (owner, 2026-12-02).
//
// "We need to put safeguards in the app for care teams to only see patient
// information they are assigned to." HIPAA's minimum necessary standard
// (45 CFR 164.502(b), 164.514(d)(2)) asks the practice to limit each
// workforce member's access to the PHI their role needs. Before this, any
// clinician or case manager could open any patient's chart, enrollment file
// and documents.
//
// THE RULE, in one place:
//   * Roster access (every patient): the Super Admin, and anyone holding the
//     Clients or Billing module. By default that is the office: managers and
//     care coordinators, who run enrollment, scheduling and billing for
//     everyone. Taking the Clients and Billing modules away from someone puts
//     them on the care-team rule like anyone else.
//   * Everyone else on staff (providers, RNs, LCSWs, LMSW/case managers):
//     only the patients whose care team names them, in any slot (assigned
//     clinician, case manager, supporting case manager, care coordinator,
//     primary or backup caregiver).
//
// EMERGENCY ACCESS (owner, 2026-12-02: "A & C"). A clinician covering for a
// colleague can open a patient who is not on their care team: they give a
// reason, the grant lasts EMERGENCY_ACCESS_HOURS, and every use is logged and
// listed for the Super Admin. authenticateToken puts the live grants on
// req.user.emergencyClientIds, and isOnCareTeam reads them, so every route and
// list honours a grant the same way it honours the care team.
//
// Caregivers, liaisons, clients and family are NOT decided here: each has its
// own scope already (caregiver shifts, the liaison's assigned clients, the
// client's own record, the family link). isScoped() is false for them so this
// module never widens or narrows them.
//
// Pure: no I/O. server.js and the tests call these.
// ============================================================================

const accountTypes = require('./accountTypes');

// The account roles this rule governs: staff who reach patient records
// through the clinical workspace and the enrollment file.
const SCOPED_ROLES = Object.freeze(['user', 'caseManager']);

// Every care team slot that names a person. One list, so a slot added later
// is added here once and every check follows.
const LIST_SLOTS = Object.freeze(['assignedFNPs', 'supportingCaseManagers', 'careCoordinators']);
const SINGLE_SLOTS = Object.freeze(['assignedCaseManager', 'primaryCaregiver', 'backupCaregiver']);

function careTeamIds(client) {
  const ct = (client && client.careTeam && typeof client.careTeam === 'object') ? client.careTeam : {};
  const ids = [];
  for (const k of LIST_SLOTS) if (Array.isArray(ct[k])) ids.push(...ct[k]);
  for (const k of SINGLE_SLOTS) if (ct[k]) ids.push(ct[k]);
  return [...new Set(ids.filter(Boolean).map(String))];
}

function isOnCareTeam(user, client) {
  if (!user || !user.id || !client) return false;
  if (careTeamIds(client).includes(String(user.id))) return true;
  return hasEmergencyAccess(user, client);
}

// ---- Emergency access ------------------------------------------------------
const EMERGENCY_ACCESS_HOURS = 4;
const EMERGENCY_REASON_MIN = 15;

// A live grant held for this patient, attached by authenticateToken.
function hasEmergencyAccess(user, client) {
  if (!user || !client || !Array.isArray(user.emergencyClientIds)) return false;
  return user.emergencyClientIds.map(String).includes(String(client.id));
}

const grantIsLive = (g, now) => !!g && !g.revokedAt && Date.parse(g.expiresAt) > now;

// The patient ids this user holds a live grant for.
function activeEmergencyClientIds(userId, grants, now = Date.now()) {
  if (!userId) return [];
  return [...new Set((Array.isArray(grants) ? grants : [])
    .filter(g => String(g.userId) === String(userId) && grantIsLive(g, now))
    .map(g => String(g.clientId)))];
}

// A reason is the whole point of the record: it is what the review reads.
function emergencyReasonError(reason) {
  const r = typeof reason === 'string' ? reason.trim() : '';
  if (!r) return 'Say why you need this patient\'s chart (for example, covering a visit for a colleague).';
  if (r.length < EMERGENCY_REASON_MIN) return `Give a little more detail: at least ${EMERGENCY_REASON_MIN} characters.`;
  if (r.length > 500) return 'Keep the reason under 500 characters.';
  return null;
}

// Who may end a grant early (owner, 2026-12-02): the Super Admin and managers.
// A care coordinator is stored with the manager flag but is not a manager for
// this purpose; a clinician never ends someone else's grant.
function canEndEmergencyAccess(user) {
  if (!user || user.accountStatus === 'inactive') return false;
  if (user.role === 'admin') return true;
  return accountTypes.accountTypeOf(user) === accountTypes.TYPES.MANAGER;
}

// Ending a grant stamps it; nothing is deleted, so the review keeps the record.
function endEmergencyGrant(grant, { by, reason, now = Date.now() } = {}) {
  return {
    ...grant,
    revokedAt: new Date(now).toISOString(),
    revokedBy: by ? String(by.id) : null,
    revokedByName: by ? (by.name || by.email || null) : null,
    revokeReason: typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 500) : null
  };
}

function buildEmergencyGrant({ id, user, client, reason, now = Date.now() }) {
  return {
    id, userId: String(user.id), userName: user.name || user.email || null,
    clientId: String(client.id), clientName: client.name || null,
    reason: String(reason).trim(),
    grantedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + EMERGENCY_ACCESS_HOURS * 3600 * 1000).toISOString(),
    revokedAt: null, revokedBy: null
  };
}

// The whole roster: the Super Admin, or whoever holds Clients or Billing.
function hasRosterAccess(user) {
  if (!user || user.accountStatus === 'inactive') return false;
  if (user.role === 'admin') return true;
  return accountTypes.hasModule(user, 'clients') || accountTypes.hasModule(user, 'billing');
}

// Is this viewer limited to their care team's patients?
function isScoped(user) {
  return !!user && SCOPED_ROLES.includes(user.role) && !hasRosterAccess(user);
}

// May this staff member see this patient? Only meaningful for staff; anyone
// isScoped() does not cover answers true here and is held by their own rule.
function canSeePatient(user, client) {
  if (!user || !client) return false;
  if (!isScoped(user)) return true;
  return isOnCareTeam(user, client);
}

// Narrow a list of patients (client user records) to what the viewer may see.
function filterPatients(user, clients) {
  const list = Array.isArray(clients) ? clients : [];
  if (!isScoped(user)) return list;
  return list.filter(c => isOnCareTeam(user, c));
}

// The set of patient ids a scoped viewer may see, for narrowing rows that
// carry only a clientId (orders, results, encounters). Null means "no limit".
function visibleClientIds(user, users) {
  if (!isScoped(user)) return null;
  return new Set((Array.isArray(users) ? users : [])
    .filter(u => u && u.role === 'client' && isOnCareTeam(user, u))
    .map(u => String(u.id)));
}

// Keep a row when its patient is visible. A row with no patient id is kept
// only for an unscoped viewer: a scoped one cannot be shown it is theirs.
function rowVisible(ids, clientId) {
  if (!ids) return true;
  return clientId != null && ids.has(String(clientId));
}

// The refusal, worded for the person who hit it. 403, not 404: they are signed
// in correctly and the patient's office can add them to the care team.
const NOT_ASSIGNED = Object.freeze({
  error: 'This patient is not assigned to you. Ask the office to add you to their care team, or use Emergency access on the Patients page if you are covering for a colleague.',
  code: 'PATIENT_NOT_ASSIGNED'
});

module.exports = {
  SCOPED_ROLES, LIST_SLOTS, SINGLE_SLOTS, NOT_ASSIGNED,
  careTeamIds, isOnCareTeam, hasRosterAccess, isScoped, canSeePatient,
  filterPatients, visibleClientIds, rowVisible,
  EMERGENCY_ACCESS_HOURS, EMERGENCY_REASON_MIN, hasEmergencyAccess, grantIsLive,
  activeEmergencyClientIds, emergencyReasonError, buildEmergencyGrant,
  canEndEmergencyAccess, endEmergencyGrant
};
