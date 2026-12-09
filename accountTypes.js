// ============================================================================
// accountTypes.js — WHAT KIND OF ACCOUNT THIS IS, decided in one place.
//
// OWNER, 2026-10-15: "before we even choose who gets what message, let us get
// our user account types and permission straight."
//
// An account used to be set up with TWO pickers that could disagree: a Role
// dropdown ("Clinical (FNP)", "Case Manager", "Manager" ...) and a separate
// Clinical role dropdown, plus three lab-era checkboxes. Different parts of
// the app read different ones. An LMSW set up as "Clinical (FNP)" messaged
// like a provider; the same LMSW set up as "Case Manager" messaged like a case
// manager. A care coordinator was quietly stored as a case manager.
//
// Now there is ONE choice, the account type, and it sets every stored field
// the rest of the app reads (role, isManager, clinicalRole, hasClinicalAccess).
// Those fields stay, because hundreds of readers depend on them; what changes
// is that nothing sets them independently any more.
//
// The ten types, and what each is (owner, 2026-10-15):
//   admin        Super Admin. Everything.
//   manager      Runs scheduling, billing and patient account management.
//                Clinical workspace: View only by default; an admin can turn
//                it off or grant chart editing on the user form.
//   provider     FNP / MD / PA.
//   rn           Registered nurse.
//   lcsw         Licensed clinical social worker.
//   lmsw         LMSW / Case Manager. Every case manager is an LMSW.
//   coordinator  Care Coordinator: a manager's permissions plus clinical chart
//                writing and editing. Does not sign (no clinical licence).
//   caregiver    Private home care caregiver (plus a licence level).
//   client       The patient.
//   family       Family / authorized contact (plus the POA checkbox).
//
// Pure: no I/O. server.js, the boot migration and the tests all call these.
// ============================================================================

const TYPES = Object.freeze({
  ADMIN: 'admin',
  MANAGER: 'manager',
  PROVIDER: 'provider',
  RN: 'rn',
  LCSW: 'lcsw',
  LMSW: 'lmsw',
  COORDINATOR: 'coordinator',
  BILLING: 'billing',
  CAREGIVER: 'caregiver',
  LIAISON: 'liaison',
  CLIENT: 'client',
  FAMILY: 'family'
});

// The order the user form lists them in.
const ACCOUNT_TYPES = Object.freeze([
  { value: TYPES.ADMIN, label: 'Super Admin', staff: true },
  { value: TYPES.MANAGER, label: 'Manager', staff: true },
  { value: TYPES.PROVIDER, label: 'Provider (FNP / MD / PA)', staff: true },
  { value: TYPES.RN, label: 'RN', staff: true },
  { value: TYPES.LCSW, label: 'LCSW', staff: true },
  { value: TYPES.LMSW, label: 'LMSW / Case Manager', staff: true },
  { value: TYPES.COORDINATOR, label: 'Care Coordinator', staff: true },
  { value: TYPES.BILLING, label: 'Billing', staff: true },
  { value: TYPES.CAREGIVER, label: 'Caregiver', staff: true },
  { value: TYPES.LIAISON, label: 'Community Care Liaison', staff: true },
  { value: TYPES.CLIENT, label: 'Client', staff: false },
  { value: TYPES.FAMILY, label: 'Family / Authorized Contact', staff: false }
].map(Object.freeze));
const ALL_TYPES = Object.freeze(ACCOUNT_TYPES.map(t => t.value));
const isValidType = (v) => ALL_TYPES.includes(String(v || ''));

// A manager's clinical workspace access. Stored as the manager's clinicalRole,
// so every existing clinical gate already answers correctly:
//   none → no clinical role (no chart access, no Clinical Workspace tile)
//   view → readOnly (reads charts, writes nothing)        ← the default
//   edit → coordinator (writes and edits notes and charts; never signs)
// "Keep the view only designation just in case" (owner, 2026-10-15) is the
// `view` level here.
const MANAGER_CLINICAL_ACCESS = Object.freeze([
  { value: 'none', label: 'No access', clinicalRole: null },
  { value: 'view', label: 'View only', clinicalRole: 'readOnly' },
  { value: 'edit', label: 'View and edit charts', clinicalRole: 'coordinator' }
].map(Object.freeze));
const DEFAULT_MANAGER_CLINICAL_ACCESS = 'view';
const isValidManagerAccess = (v) => MANAGER_CLINICAL_ACCESS.some(a => a.value === v);

// The licensed clinical types — the ones that land straight in /clinical.
const CLINICIAN_TYPES = Object.freeze([TYPES.PROVIDER, TYPES.RN, TYPES.LCSW, TYPES.LMSW]);

// ---- The stored fields each type sets --------------------------------------
// The one mapping. `role` and `isManager` are the legacy account fields,
// `clinicalRole` is clinicalRoles.js's authority, and hasClinicalAccess is
// derived from it (licensed roles only) exactly as clinicalRoles does.
const LICENSED = ['provider', 'rn', 'lcsw', 'lmsw'];
function fieldsFor(type, { managerClinicalAccess } = {}) {
  const t = String(type || '');
  const base = (role, isManager, clinicalRole) => ({
    accountType: t, role, isManager, clinicalRole,
    hasClinicalAccess: LICENSED.includes(clinicalRole)
  });
  switch (t) {
    case TYPES.ADMIN: return base('admin', false, null);
    case TYPES.MANAGER: {
      const level = isValidManagerAccess(managerClinicalAccess) ? managerClinicalAccess : DEFAULT_MANAGER_CLINICAL_ACCESS;
      const access = MANAGER_CLINICAL_ACCESS.find(a => a.value === level);
      return { ...base('user', true, access.clinicalRole), managerClinicalAccess: level };
    }
    case TYPES.PROVIDER: return base('user', false, 'provider');
    case TYPES.RN: return base('user', false, 'rn');
    case TYPES.LCSW: return base('user', false, 'lcsw');
    // Every case manager is an LMSW (owner, 2026-10-15), so this type is the
    // case-manager account: role caseManager, clinical role lmsw.
    case TYPES.LMSW: return base('caseManager', false, 'lmsw');
    // A coordinator is a manager plus chart editing (owner, 2026-10-15). They
    // are stored as a manager so every manager gate (scheduling, billing,
    // caregiver management) admits them with no second rule to keep in step.
    case TYPES.COORDINATOR: return base('user', true, 'coordinator');
    // Billing (owner, 2026-12-04): works claims, statements and payments.
    // No clinical role and not a manager; the Billing module is the door.
    case TYPES.BILLING: return base('user', false, null);
    case TYPES.CAREGIVER: return base('vendor', false, null);
    // Community Care Liaison (owner, 2026-11-08): My GFC and the enrollment
    // summary of the clients assigned to them. No clinical role, no hub.
    case TYPES.LIAISON: return base('liaison', false, null);
    case TYPES.CLIENT: return base('client', false, null);
    case TYPES.FAMILY: return base('family', false, null);
    default: return null;
  }
}

// ---- More than one role (owner, 2026-12-04) --------------------------------
// "Users should not have unique permissions... provisions for users to be
// multiple roles (billing and RN, coordinator and manager)." A person holds a
// PRIMARY type (`accountType`) plus any extra roles in `additionalAccountTypes`,
// and gets everything each of those roles includes. The per-person module
// grid stays on top for a one-off change.
//
// Rules, each refused by name:
//   - Super Admin, Caregiver, Client and Family stand alone.
//   - At most one licensed clinical role (Provider, RN, LCSW, LMSW): one
//     licence decides what a person signs, and two would be a guess.
// The primary is whichever role comes first in ROLE_ORDER, so the stored
// account fields (role, clinical role) always follow the same rule.
const ROLE_ORDER = Object.freeze([TYPES.ADMIN, TYPES.PROVIDER, TYPES.RN, TYPES.LCSW, TYPES.LMSW,
  TYPES.MANAGER, TYPES.COORDINATOR, TYPES.BILLING, TYPES.LIAISON, TYPES.CAREGIVER, TYPES.CLIENT, TYPES.FAMILY]);
const STANDALONE_TYPES = Object.freeze([TYPES.ADMIN, TYPES.CAREGIVER, TYPES.CLIENT, TYPES.FAMILY]);
// The roles that can sit together on one account, for the Edit User checkboxes.
const COMBINABLE_TYPES = Object.freeze(ROLE_ORDER.filter(t => !STANDALONE_TYPES.includes(t)));
const ROLE_ERRORS = Object.freeze({
  ROLES_REQUIRED: 'Choose at least one role.',
  ROLES_UNKNOWN: 'One of the roles chosen is not a role this app has.',
  ROLES_EXCLUSIVE: 'Super Admin, Caregiver, Client and Family / Authorized Contact cannot be combined with another role.',
  ROLES_ONE_LICENCE: 'Choose one licensed clinical role at most (Provider, RN, LCSW or LMSW). The licence decides what the person signs.'
});
function normalizeRoles(list) {
  const raw = (Array.isArray(list) ? list : [list]).map(v => String(v || '').trim()).filter(Boolean);
  const uniq = [...new Set(raw)];
  if (!uniq.length) return { ok: false, code: 'ROLES_REQUIRED', error: ROLE_ERRORS.ROLES_REQUIRED };
  if (uniq.some(t => !isValidType(t))) return { ok: false, code: 'ROLES_UNKNOWN', error: ROLE_ERRORS.ROLES_UNKNOWN };
  if (uniq.length > 1 && uniq.some(t => STANDALONE_TYPES.includes(t))) {
    return { ok: false, code: 'ROLES_EXCLUSIVE', error: ROLE_ERRORS.ROLES_EXCLUSIVE };
  }
  if (uniq.filter(t => LICENSED.includes(t)).length > 1) {
    return { ok: false, code: 'ROLES_ONE_LICENCE', error: ROLE_ERRORS.ROLES_ONE_LICENCE };
  }
  const ordered = ROLE_ORDER.filter(t => uniq.includes(t));
  return { ok: true, roles: ordered, primary: ordered[0], extras: ordered.slice(1) };
}

// The stored fields for a set of roles. The primary's fields, with the
// manager flag on when ANY role carries it and the strongest clinical role
// any of them carries (a licence, then coordinator, then read-only).
// A manager who is also a care coordinator is exactly the manager with
// "View and edit charts" access, so the two are stored the same way.
const CLINICAL_RANK = (cr) => LICENSED.includes(cr) ? 3 : cr === 'coordinator' ? 2 : cr === 'readOnly' ? 1 : 0;
function fieldsForRoles(list, { managerClinicalAccess } = {}) {
  const n = normalizeRoles(list);
  if (!n.ok) return null;
  const roles = n.roles;
  const holdsManager = roles.includes(TYPES.MANAGER);
  const level = holdsManager && roles.includes(TYPES.COORDINATOR) ? 'edit' : managerClinicalAccess;
  const each = roles.map(t => fieldsFor(t, { managerClinicalAccess: level }));
  const primary = each[0];
  let clinicalRole = null;
  for (const f of each) if (CLINICAL_RANK(f.clinicalRole) > CLINICAL_RANK(clinicalRole)) clinicalRole = f.clinicalRole;
  const out = {
    ...primary,
    isManager: each.some(f => f.isManager),
    clinicalRole,
    hasClinicalAccess: LICENSED.includes(clinicalRole),
    additionalAccountTypes: n.extras
  };
  const mgr = each.find(f => f.managerClinicalAccess);
  if (mgr) out.managerClinicalAccess = mgr.managerClinicalAccess; else delete out.managerClinicalAccess;
  return out;
}

// What a user save asks for, read from the body, as the stored fields.
// `accountTypes` (the Edit User checkboxes) is the list of roles. An older
// caller sending only `accountType` keeps the person's other roles where they
// still combine. Returns { typed } (null when the body names no type) or
// { error, code, status }.
function typedFromBody(body, existing) {
  const b = body || {};
  const level = b.managerClinicalAccess;
  if (level !== undefined && level !== null && level !== '' && !isValidManagerAccess(level)) {
    return { status: 400, code: 'MANAGER_ACCESS_INVALID', error: `managerClinicalAccess must be one of ${MANAGER_CLINICAL_ACCESS.map(a => a.value).join(', ')}` };
  }
  let list = null;
  let explicit = false;
  if (Array.isArray(b.accountTypes) && b.accountTypes.length) { list = b.accountTypes.map(String); explicit = true; }
  else if (b.accountType !== undefined && b.accountType !== null && b.accountType !== '') {
    if (!isValidType(b.accountType)) return { status: 400, code: 'ACCOUNT_TYPE_INVALID', error: `accountType must be one of ${ALL_TYPES.join(', ')}` };
    list = [String(b.accountType)];
    const kept = existing && Array.isArray(existing.additionalAccountTypes) ? existing.additionalAccountTypes : [];
    if (kept.length && normalizeRoles([...list, ...kept]).ok) list = [...list, ...kept];
  }
  if (!list) return { typed: null };
  let lvl = level;
  if (list.includes(TYPES.MANAGER)) {
    // "View and edit charts" IS the care coordinator role. Ticking the role
    // sets it; a checkbox list without the role means the box was unticked.
    if (lvl === 'edit' && !list.includes(TYPES.COORDINATOR)) {
      if (explicit) lvl = 'view'; else list.push(TYPES.COORDINATOR);
    }
  }
  const n = normalizeRoles(list);
  if (!n.ok) return { status: 400, code: n.code, error: n.error };
  return { typed: fieldsForRoles(n.roles, { managerClinicalAccess: lvl }) };
}

// ---- Reading a record back -------------------------------------------------
// The stored `accountType` wins when it agrees with the fields it set. When it
// is absent (a record written before this change) the type is derived from
// the fields, and `null` means the record does not map cleanly onto any type
// and needs an admin to choose one.
function deriveType(u) {
  if (!u) return null;
  const role = u.role;
  const cr = u.clinicalRole || null;
  if (role === 'admin') return TYPES.ADMIN;
  if (role === 'client') return TYPES.CLIENT;
  if (role === 'family') return TYPES.FAMILY;
  if (role === 'vendor') return TYPES.CAREGIVER;
  if (role === 'liaison') return TYPES.LIAISON;
  // A care coordinator used to be stored as a case manager.
  if (cr === 'coordinator') return u.isManager && u.accountType === TYPES.MANAGER ? TYPES.MANAGER : TYPES.COORDINATOR;
  // A case manager is an LMSW. One an admin deliberately set to read-only (or
  // anything else) is NOT widened here: that is flagged for an admin to choose.
  if (role === 'caseManager') return (!cr || cr === 'lmsw') ? TYPES.LMSW : null;
  if (u.isManager) return TYPES.MANAGER;
  if (role === 'user') {
    if (cr === 'provider' || cr === 'rn' || cr === 'lcsw' || cr === 'lmsw') return cr;
    // A clinical account from before Session 4.8 with no stored role reads as
    // a provider everywhere else in the app (clinicalRoles.resolveClinicalRole).
    if (!cr && u.hasClinicalAccess) return TYPES.PROVIDER;
  }
  return null;
}

function managerAccessOf(u) {
  if (!u) return null;
  if (isValidManagerAccess(u.managerClinicalAccess)) return u.managerClinicalAccess;
  const cr = u.clinicalRole || null;
  const hit = MANAGER_CLINICAL_ACCESS.find(a => a.clinicalRole === cr);
  return hit ? hit.value : null;
}

function accountTypeOf(u) {
  if (!u) return null;
  if (isValidType(u.accountType)) return u.accountType;
  return deriveType(u);
}

// Every role this account holds, primary first. Extra roles that do not
// combine with the primary under the rules above are ignored, never trusted.
// A manager stored with "View and edit charts" access holds the care
// coordinator role too: that is what the access level means.
function rolesOf(u) {
  const primary = accountTypeOf(u);
  if (!primary) return [];
  const extras = Array.isArray(u.additionalAccountTypes) ? u.additionalAccountTypes : [];
  const list = [primary, ...extras];
  if (primary === TYPES.MANAGER && managerAccessOf(u) === 'edit') list.push(TYPES.COORDINATOR);
  const n = normalizeRoles(list);
  if (!n.ok) return [primary];
  // Keep the stored primary first even if the order would pick another.
  return [primary, ...n.roles.filter(t => t !== primary)];
}
const hasType = (u, type) => rolesOf(u).includes(type);

// The name of this account's role as people see it (the Portal Hub badge and
// its account card). Read from the ONE account type, so the hub can never call
// a provider a "Team Member" or a caregiver a "Vendor" again (owner,
// 2026-11-09: "make sure roles on the portal hub match their actual roles").
// A caregiver carries their licence level; an account with no type says so
// rather than guessing, since that one needs an admin to choose.
const CAREGIVER_LEVEL_LABELS = Object.freeze({ sitter: 'Sitter', pca: 'PCA', cna: 'CNA', lpn: 'LPN' });
function accountTypeLabel(u) {
  const type = accountTypeOf(u);
  if (!type) return 'Account type not set';
  const roles = rolesOf(u);
  if (roles.length > 1) return roles.map(t => ACCOUNT_TYPES.find(d => d.value === t).label).join(' + ');
  const def = ACCOUNT_TYPES.find(t => t.value === type);
  if (type === TYPES.CAREGIVER) {
    const lvl = CAREGIVER_LEVEL_LABELS[String((u && u.licenseLevel) || '').toLowerCase()];
    return lvl ? `Caregiver (${lvl})` : 'Caregiver';
  }
  return def.label;
}

// Does a stored record already carry exactly what its type sets?
function isConsistent(u) {
  const type = accountTypeOf(u);
  if (!type) return false;
  const want = fieldsForRoles(rolesOf(u), { managerClinicalAccess: managerAccessOf(u) });
  return u.role === want.role && !!u.isManager === want.isManager &&
    (u.clinicalRole || null) === want.clinicalRole;
}

// ---- Where each type lands on sign-in --------------------------------------
// `null` means the Portal Hub. Owner, 2026-11-09: the hub is the front door
// for ALL internal staff, clinicians included, so every staff type lands
// there. Clients, family, caregivers and liaisons keep their own landing.
function landingFor(u) {
  // A partner login (KaiCare, 2026-12-09) has one page: the partner portal.
  if (u && u.role === 'partner') return '/partner';
  const type = accountTypeOf(u);
  // A record waiting on an admin to choose its type keeps the clinical
  // landing it had, rather than losing its way in on sign-in.
  if (!type) return (u && (u.clinicalRole || u.role === 'caseManager')) ? '/clinical' : null;
  // Someone holding more than one role works across areas: the hub.
  if (rolesOf(u).length > 1) return null;
  if (type === TYPES.CLIENT) return u.slug ? `/portal/${u.slug}` : '/portal';
  if (type === TYPES.FAMILY) return '/portal';
  // A caregiver or liaison the Super Admin granted a module lands on the hub,
  // where that module's tile is (owner, 2026-11-13).
  if ((type === TYPES.CAREGIVER || type === TYPES.LIAISON) && moduleAccessOf(u).granted.length) return null;
  // A liaison with the Sales Portal (their default, owner 2026-11-23) lands
  // on the hub too, where My GFC and the Sales Portal sit side by side.
  if (type === TYPES.LIAISON && hasModule(u, 'sales')) return null;
  if (type === TYPES.CAREGIVER) return u.licenseLevel ? '/caregiver' : null;
  // A liaison lands straight in My GFC (owner, 2026-11-08).
  if (type === TYPES.LIAISON) return '/my';
  return null;   // admin, manager, coordinator and every clinician → the hub
}

// ---- The hub, by area (owner, 2026-11-09) ------------------------------------
// The Portal Hub is grouped by AREA, declared once here and read by the hub
// (login.html) and by the shared staff bar (staff-nav.js), so neither page
// decides who sees what. An area with no link for this account is left out.
//   My GFC   — your own portal, and Messages for the office
//   People   — our team: staff accounts, onboarding, and (for now) caregiver
//              management and scheduling
//   Clients  — who we serve: enrollment, client and family accounts
//   Clinical, Billing
//   Admin & Compliance — the Super Admin's settings and the older tools
// Only a Super Admin sees the Admin Hub, the Service Portal and the Client
// Portal Admin (owner, 2026-10-15).
const link = (id, name, path, description) => Object.freeze({ id, name, path, description });
const MY_GFC = link('myGfc', 'My GFC', '/my', 'Your onboarding, documents, policies and shared folders');
const MESSAGES = link('messages', 'Messages', '/messages', 'Support conversations and admin broadcasts');
const STAFF_ONBOARDING = link('onboarding', 'Staff Onboarding', '/onboarding', 'Who is onboarding, whose turn it is, credentialing and readiness');
// Caregiver Management became Home Care Oversight (owner, 2026-11-09): only
// what is waiting on the office, each row opening the record it belongs to.
// Recruiting (owner, 2026-12-03): applications from the website, resumes,
// screening calls and where each candidate stands.
const RECRUITING = link('recruiting', 'Recruiting', '/recruiting', 'Job applications from the website: review resumes, book screening calls, track each candidate');
const CAREGIVER_MANAGEMENT = link('caregiverManagement', 'Home Care Oversight', '/caregivers',
  'What is waiting on the office: concerns, visit logs to review, incidents, documents and clearance');
const CAREGIVER_SCHEDULING = link('caregiverScheduling', 'Staff Scheduling', '/scheduling',
  'Shifts for caregivers and staff (providers are on the EHR calendar), availability, time logs and client locations');
// ONE CLIENTS AREA (owner, 2026-11-09): the enrollment view and the client
// half of User Management became one standalone page, named Clients &
// Patients: each client's whole record, account and care history included.
const CLIENTS = link('clients', 'Clients & Patients', '/clients', 'Each client\'s record: account, care team, family, intake, consents, documents, care plan and care history');
const CLINICAL = link('clinical', 'Clinical Workspace', '/clinical', 'Charts, visits, orders and the clinical inbox');
// Owner, 2026-11-09: Independent Medical Examinations get their own place
// under Clinical: the exam-day list (moved out of the Admin Hub) and the AI
// case review of claim files. Each half is gated by its own route.
const IME = link('ime', 'Independent Medical Examinations', '/ime', 'Exam-day veterans list and the AI case review of claim files');
// The Sales Portal (owner, 2026-11-23): growth work moved off the public
// website, which was down for most of November. Prospecting, partner and
// facility outreach, follow-ups and sales scripts. The Community Care Liaison
// is its main user; the Super Admin and managers have it as well.
const SALES = link('sales', 'Sales Portal', '/sales', 'Prospecting, partner and facility outreach, follow-ups and sales scripts');
// The Care Management Program (owner, 2026-12-03): how GFC runs CCM, APCM,
// RPM and BHI, the code and claim rules, and KaiCare. A reference page for
// the office (Super Admin, managers, care coordinators); a Super Admin can
// grant it to a clinician who makes care management calls. It will change as
// the KaiCare integration lands.
const CCM = link('ccm', 'Care Management Program', '/ccm', 'CCM, APCM, RPM and BHI: enrollment, monthly cycle, code and claim rules, KaiCare');
const BILLING = link('billing', 'Billing', '/billing', 'Claims waiting on billing, patient statements, copays and home care hours');
// Payroll is the Super Admin's alone (its routes are requireAdmin). It had no
// tile, so the only way in was typing /payroll (owner report, 2026-11-13).
const PAYROLL = link('payroll', 'Payroll', '/payroll', 'Pay runs, pay stubs, payroll taxes, contractors and year-end forms');
const ADMIN_HUB = link('admin', 'Admin Hub', '/admin', 'Settings, inbox, notifications and setup checks');
// Falls and abuse/neglect, with a follow-up note and any state report.
const INCIDENT_LOG = link('incidents', 'Incident Log', '/incidents', 'Falls and abuse or neglect reports, follow-up and state reports');
const AUDIT_LOG = link('audit', 'Audit Log', '/audit', 'Who opened which record, and when');
const SERVICE_PORTAL = link('service', 'Service Portal', '/service-portal', 'Submit and track service reports');
const CLIENT_PORTAL_ADMIN = link('clientPortalAdmin', 'Client Portal Admin', '/portal', 'Client portal content, settings and communications');

const OFFICE_TYPES = [TYPES.ADMIN, TYPES.MANAGER, TYPES.COORDINATOR];

// ---- Modules, and the per-person grid (owner, 2026-11-13) ------------------
// Each account type comes with a set of modules (its DEFAULTS, below). A Super
// Admin can add a module a person's type does not include (a GRANT) or take
// away one it does (a REMOVAL), from the Modules grid on Edit User. Both are
// stored on the user as `moduleAccess: { granted: [], removed: [] }` and read
// fresh on every request, so a change applies on the person's next click.
//
// hasModule() is the ONE answer. The hub, the staff bar and every module's
// route gate read it, so a tile and the screen behind it cannot disagree.
//
// Locked rows cannot be changed per person:
//   My GFC and Messages — everyone on the team has them.
//   Admin Hub — it holds User Management and this grid, so whoever could open
//     it could give themselves any other module.
//   Service Portal, Client Portal Admin — lab-era screens, Super Admin only.
// Two grants are narrower than the module itself, and the grid says so:
//   Clinical Workspace — view only; writing follows the clinical licence.
//   Payroll — prepare only; approving a run and full bank numbers stay with
//     the Super Admin. UNLESS the Super Admin also turns on "Run payroll in
//     full" for that person (owner, 2026-11-27, for a future financial
//     manager): then they hold every payroll power the Super Admin holds.
//     Stored as `moduleAccess.payrollFull: true`, read by hasFullPayroll().
const AREA_NAMES = Object.freeze({ myGfc: 'My GFC', people: 'People', clients: 'Clients', growth: 'Growth', clinical: 'Clinical', billing: 'Billing', adminCompliance: 'Admin & Compliance' });
const MODULES = Object.freeze([
  { id: 'myGfc', area: 'myGfc', link: MY_GFC, locked: 'Everyone on the team has My GFC.' },
  { id: 'messages', area: 'myGfc', link: MESSAGES, locked: 'Messages follow the person\'s role.' },
  { id: 'users', area: 'people', link: link('users', 'User Management', '/admin?view=users&group=staff', 'Add and edit caregiver accounts') },
  { id: 'recruiting', area: 'people', link: RECRUITING },
  { id: 'onboarding', area: 'people', link: STAFF_ONBOARDING },
  { id: 'caregiverManagement', area: 'people', link: CAREGIVER_MANAGEMENT },
  { id: 'caregiverScheduling', area: 'people', link: CAREGIVER_SCHEDULING },
  { id: 'clients', area: 'clients', link: CLIENTS },
  { id: 'sales', area: 'growth', link: SALES },
  { id: 'clinical', area: 'clinical', link: CLINICAL, grantNote: 'View only. Writing notes, orders and prescriptions follows their clinical license.' },
  { id: 'ime', area: 'clinical', link: IME, grantNote: 'The exam-day list. The AI case review stays with examiners.' },
  { id: 'ccm', area: 'clinical', link: CCM, grantNote: 'Read only. The program reference for anyone making care management calls.' },
  { id: 'billing', area: 'billing', link: BILLING },
  { id: 'payroll', area: 'billing', link: PAYROLL, grantNote: 'Prepare only. Approving a run and full bank numbers stay with the Super Admin.' },
  { id: 'admin', area: 'adminCompliance', link: ADMIN_HUB, locked: 'Super Admin only. It holds User Management and this grid.' },
  { id: 'audit', area: 'adminCompliance', link: AUDIT_LOG },
  { id: 'incidents', area: 'adminCompliance', link: INCIDENT_LOG },
  { id: 'service', area: 'adminCompliance', link: SERVICE_PORTAL, locked: 'Super Admin only (lab-era screen).' },
  { id: 'clientPortalAdmin', area: 'adminCompliance', link: CLIENT_PORTAL_ADMIN, locked: 'Super Admin only (lab-era screen).' }
]);
const MODULE_IDS = Object.freeze(MODULES.map(m => m.id));
const GRANTABLE_MODULES = Object.freeze(MODULES.filter(m => !m.locked).map(m => m.id));
// Who the grid applies to: anyone on the team. Clients and family have none.
const isTeamType = (type) => !!type && type !== TYPES.CLIENT && type !== TYPES.FAMILY;

// What the person's account type includes. This is the hub as it stood before
// the grid, unchanged, so nobody gained or lost anything when it shipped.
// With more than one role, a module is included when ANY role includes it.
function moduleDefault(u, id) {
  const roles = rolesOf(u);
  if (roles.length <= 1) return typeModuleDefault(u, accountTypeOf(u), id);
  return roles.some(t => typeModuleDefault(u, t, id));
}
function typeModuleDefault(u, type, id) {
  const isAdmin = type === TYPES.ADMIN;
  const office = OFFICE_TYPES.includes(type);
  const clinician = CLINICIAN_TYPES.includes(type);
  // The Super Admin has every module but Messages, which the office uses to
  // reach the Super Admin (unchanged from the hub before the grid).
  if (isAdmin) return id !== 'messages';
  switch (id) {
    case 'myGfc': return type === TYPES.CAREGIVER ? !!(u && u.licenseLevel) : (type === TYPES.LIAISON || type === TYPES.BILLING || clinician || office);
    case 'messages': return office;
    case 'users': case 'caregiverManagement': case 'caregiverScheduling': case 'incidents': return office;
    // Billing (owner, 2026-12-04) works claims and statements, which need
    // the client record.
    case 'clients': case 'billing': return office || type === TYPES.BILLING;
    case 'onboarding': return office && !!u && u.isManager === true;
    case 'clinical': return clinician || type === TYPES.COORDINATOR ||
      (type === TYPES.MANAGER && managerAccessOf(u) !== 'none' && !!u.clinicalRole);
    // A billing person reads the encounter they bill from the billing screen,
    // not the Clinical Workspace; a grant adds it.
    case 'ime': return office || clinician;
    // Managers, care coordinators and above (owner, 2026-12-03).
    case 'ccm': return office;
    // The office works applications (owner, 2026-12-03); anyone else, such
    // as a clinician who screens nurse candidates, gets it as a grant.
    case 'recruiting': return office;
    // Admin (above), managers and the Community Care Liaison (owner,
    // 2026-11-23). A care coordinator or anyone else gets it as a grant.
    case 'sales': return type === TYPES.MANAGER || type === TYPES.LIAISON;
    default: return false;   // payroll, admin, audit, service, clientPortalAdmin
  }
}

// The stored overrides, cleaned: only real, grantable module ids, each list
// de-duplicated. Anything else on the record is ignored, never trusted.
function moduleAccessOf(u) {
  const ma = (u && u.moduleAccess && typeof u.moduleAccess === 'object') ? u.moduleAccess : {};
  const clean = (v) => [...new Set((Array.isArray(v) ? v : []).map(String))].filter(id => GRANTABLE_MODULES.includes(id));
  const out = { granted: clean(ma.granted), removed: clean(ma.removed) };
  // Only a literal true counts, and only alongside a Payroll grant, so a
  // stray value on the record can never widen anyone.
  if (ma.payrollFull === true && out.granted.includes('payroll')) out.payrollFull = true;
  return out;
}

function hasModule(u, id) {
  if (!u || !MODULE_IDS.includes(id)) return false;
  const type = accountTypeOf(u);
  const def = moduleDefault(u, id);
  if (type === TYPES.ADMIN) return def;
  // GUIDED ACCESS (owner, 2026-12-02): a module a new hire signed for but the
  // office has not released yet (staffOffers.js `heldModules`) stays shut.
  if (u.offer && Array.isArray(u.offer.heldModules) && u.offer.heldModules.map(String).includes(id)) return false;
  // Belt and braces: moduleAccessOf already drops locked ids, so a locked
  // row cannot move even without this line (a mutation removing it survives).
  if (!isTeamType(type) || !GRANTABLE_MODULES.includes(id)) return def;
  const ma = moduleAccessOf(u);
  return def ? !ma.removed.includes(id) : ma.granted.includes(id);
}

// The ids this person can open, in hub order.
function modulesFor(u) { return MODULE_IDS.filter(id => hasModule(u, id)); }

// Payroll in full (owner, 2026-11-27): the Super Admin, or a team member the
// Super Admin granted Payroll AND turned on "Run payroll in full" for. That
// person approves, pays, reads bank numbers, changes settings and releases
// year-end forms exactly as the Super Admin does. Every routes/payroll.js
// gate that was the Super Admin's alone reads this one answer.
function hasFullPayroll(u) {
  if (!u || u.accountStatus === 'inactive') return false;
  const type = accountTypeOf(u);
  if (type === TYPES.ADMIN) return true;
  if (!isTeamType(type) || !hasModule(u, 'payroll')) return false;
  return moduleAccessOf(u).payrollFull === true;
}

// What a save stores: a grant only where the type does NOT include the module,
// a removal only where it DOES. Unknown and locked ids are dropped, so a body
// can never widen the Admin Hub. `checked` is the grid's ticks: an array of
// module ids the person should have.
// `opts.payrollFull` is the "Run payroll in full" switch; it is kept only
// when Payroll itself is granted, so unticking Payroll turns it off too.
function moduleAccessFromChecks(u, checked, opts = {}) {
  const want = new Set((Array.isArray(checked) ? checked : []).map(String));
  const granted = [], removed = [];
  for (const id of GRANTABLE_MODULES) {
    const def = moduleDefault(u, id);
    if (def && !want.has(id)) removed.push(id);
    if (!def && want.has(id)) granted.push(id);
  }
  const out = { granted, removed };
  if (opts && opts.payrollFull === true && granted.includes('payroll')) out.payrollFull = true;
  return out;
}

const FULL_PAYROLL_DESCRIPTION = 'Same payroll access as a Super Admin: approve and pay runs, see full bank numbers, change payroll settings and tax tables, and release year-end forms.';
const FULL_PAYROLL_NOTE = 'Runs payroll in full, the same as a Super Admin.';

// The grid for one person, for the Edit User form.
function moduleGridFor(u) {
  const type = accountTypeOf(u);
  if (!isTeamType(type)) return [];
  const isAdmin = type === TYPES.ADMIN;
  return MODULES.map(m => {
    const byRole = moduleDefault(u, m.id);
    const has = hasModule(u, m.id);
    return {
      id: m.id, name: m.link.name, area: AREA_NAMES[m.area], description: m.link.description,
      byRole, has,
      locked: isAdmin ? 'A Super Admin has every module.' : (m.locked || null),
      note: (m.id === 'payroll' && !isAdmin && hasFullPayroll(u)) ? FULL_PAYROLL_NOTE : ((!byRole && m.grantNote) || null),
      // The Payroll row carries the "Run payroll in full" switch.
      ...(m.id === 'payroll' && !isAdmin ? { fullRun: { on: hasFullPayroll(u), label: 'Run payroll in full', description: FULL_PAYROLL_DESCRIPTION } } : {}),
      state: byRole ? (has ? 'role' : 'removed') : (has ? 'granted' : 'off')
    };
  });
}

function hubAreasFor(u) {
  const type = accountTypeOf(u);
  const isAdmin = type === TYPES.ADMIN;
  const areas = [];
  for (const m of MODULES) {
    if (!hasModule(u, m.id)) continue;
    let l = m.link;
    // A caregiver's My GFC is the caregiver app.
    if (m.id === 'myGfc' && type === TYPES.CAREGIVER) l = Object.assign({}, MY_GFC, { path: '/caregiver' });
    if (m.id === 'users' && isAdmin) l = Object.assign({}, l, { description: 'Add and edit staff, clinicians and caregivers' });
    let area = areas.find(a => a.id === m.area);
    if (!area) { area = { id: m.area, name: AREA_NAMES[m.area], links: [] }; areas.push(area); }
    area.links.push(l);
  }
  return areas;
}

// What this account can open, in a few words, for the ROLE / PORTAL ACCESS
// column of User Management (owner, 2026-11-09). It used to show a lab-era
// "Client" badge on every row. Read from the same landing and hub areas the
// person actually gets, so the list cannot drift from what they see.
const LANDING_NAMES = Object.freeze({ '/portal': 'Patient portal', '/caregiver': 'Caregiver app', '/my': 'My GFC' });
function accessSummaryFor(u) {
  const landing = landingFor(u);
  if (landing) return [LANDING_NAMES[landing.replace(/^\/portal\/.*/, '/portal')] || landing];
  const areas = hubAreasFor(u).map(a => a.name);
  if (areas.length) return ['Portal Hub'].concat(areas.filter(n => n !== 'My GFC'));
  return [];
}

// Does the 2026 clinical-role migration's guess still need an admin? Only for
// a clinician account whose type nobody has chosen. A Super Admin, manager or
// coordinator gets their access from the account type, so a guessed clinical
// role on their record decides nothing and is not worth a banner; nor is one
// on an account whose type an admin has saved.
function clinicalRoleNeedsConfirming(u) {
  return !!(u && u.clinicalRoleAutoAssigned && !isValidType(u.accountType) &&
    CLINICIAN_TYPES.includes(accountTypeOf(u)));
}

// Every link the hub offers this account, flat, in area order.
function hubTilesFor(u) {
  return hubAreasFor(u).reduce((all, a) => all.concat(a.links), []);
}

// ---- Who runs private home care day to day -------------------------------
// Owner decision, 2026-11-03: managers and care coordinators run private home
// care, alongside the Super Admin. One predicate, read by account type, so a
// route never has to guess from `role` and `isManager`. An LMSW is NOT in it:
// case management is clinical work, not the scheduling and caregiver office.
const HOME_CARE_OFFICE_TYPES = Object.freeze([TYPES.ADMIN, TYPES.MANAGER, TYPES.COORDINATOR]);
const isHomeCareOffice = (u) => rolesOf(u).some(t => HOME_CARE_OFFICE_TYPES.includes(t));

// ---- Who may create and edit which accounts ------------------------------
// Owner decision, 2026-11-03: managers and care coordinators take over
// onboarding, so they create and edit the people they manage. That must never
// become a way to raise anyone's access, their own included.
//
// E1: a manager or coordinator manages CAREGIVER, CLIENT and FAMILY accounts
//     and nothing else. Clinician accounts stay with the Super Admin: they
//     carry NPI, DEA and credentialing that feed billing.
// E2: they never create or edit a staff account, never change an account to
//     a staff type, never change their own account, and never set the access
//     fields (role, isManager, clinicalRole, hasClinicalAccess, accountType)
//     to anything outside E1.
//
// This is the ONE predicate every route that writes a user calls. Anybody it
// does not recognise is refused, so a route added later fails closed.
const OFFICE_MANAGEABLE_TYPES = Object.freeze([TYPES.CAREGIVER, TYPES.CLIENT, TYPES.FAMILY]);
const OFFICE_MANAGEABLE_ROLES = Object.freeze(['vendor', 'client', 'family']);

function canManageAccountType(actor, targetType) {
  const a = accountTypeOf(actor);
  if (a === TYPES.ADMIN) return true;
  // User Management in the Modules grid (owner, 2026-11-13): whoever holds it
  // and is not the Super Admin manages caregiver, client and family accounts
  // (E1), never staff. The office has it by default; a grant adds it.
  if (hasModule(actor, 'users')) return OFFICE_MANAGEABLE_TYPES.includes(String(targetType || ''));
  return false;
}

// The access fields a body may carry, and the staff-only credential fields
// that mean nothing on a caregiver, client or family record.
const ACCESS_FIELDS = Object.freeze(['role', 'isManager', 'clinicalRole', 'hasClinicalAccess', 'accountType', 'managerClinicalAccess', 'moduleAccess', 'modules', 'additionalAccountTypes', 'accountTypes']);
const CREDENTIAL_FIELDS = Object.freeze(['npi', 'prescriberCredential', 'deaNumber', 'deaSchedules', 'deaExpiresAt',
  'medicareEnrollment', 'openEmrProviderId', 'hasImplementationsAccess']);
const blank = (v) => v === undefined || v === null || v === '' || v === false ||
  (Array.isArray(v) && v.length === 0) ||
  (v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(blank));

const SUPER_ADMIN_MANAGES = 'A Super Admin manages staff and clinical accounts. A manager or care coordinator can add and edit caregivers, clients and family contacts.';

// Decide one user write. `existing` is the stored record (null on create).
// Returns { ok: true, body } with the body cleaned of empty staff-only keys,
// or { ok: false, status, code, error } naming the reason.
function checkUserWrite(actor, { existing, body }) {
  const b = { ...(body || {}) };
  const a = accountTypeOf(actor);
  if (a === TYPES.ADMIN) return { ok: true, body: b };
  if (!hasModule(actor, 'users')) {
    return { ok: false, status: 403, code: 'USER_ADMIN_FORBIDDEN', error: 'Only a Super Admin, a manager or a care coordinator manages accounts.' };
  }
  if (existing && actor && String(existing.id) === String(actor.id)) {
    return { ok: false, status: 403, code: 'USER_SELF_EDIT_FORBIDDEN',
      error: 'You cannot change your own account type, status or permissions. Ask a Super Admin.' };
  }
  if (existing && !canManageAccountType(actor, accountTypeOf(existing))) {
    return { ok: false, status: 403, code: 'USER_TYPE_NOT_MANAGEABLE', error: SUPER_ADMIN_MANAGES };
  }
  // What the body asks the account to BE.
  if (!blank(b.accountType) && !canManageAccountType(actor, b.accountType)) {
    return { ok: false, status: 403, code: 'USER_TYPE_NOT_MANAGEABLE', error: SUPER_ADMIN_MANAGES };
  }
  if (!blank(b.role) && !OFFICE_MANAGEABLE_ROLES.includes(String(b.role))) {
    return { ok: false, status: 403, code: 'USER_TYPE_NOT_MANAGEABLE', error: SUPER_ADMIN_MANAGES };
  }
  // More than one role is a staff account, which only a Super Admin sets.
  if (Array.isArray(b.accountTypes) && b.accountTypes.length > 1) {
    return { ok: false, status: 403, code: 'USER_TYPE_NOT_MANAGEABLE', error: SUPER_ADMIN_MANAGES };
  }
  if (Array.isArray(b.accountTypes) && b.accountTypes.length === 1 && !canManageAccountType(actor, b.accountTypes[0])) {
    return { ok: false, status: 403, code: 'USER_TYPE_NOT_MANAGEABLE', error: SUPER_ADMIN_MANAGES };
  }
  for (const f of ['isManager', 'clinicalRole', 'hasClinicalAccess', 'managerClinicalAccess', 'additionalAccountTypes']) {
    if (!blank(b[f])) {
      return { ok: false, status: 403, code: 'USER_ACCESS_FIELD_FORBIDDEN',
        error: `${SUPER_ADMIN_MANAGES} (${f} cannot be set here.)` };
    }
  }
  for (const f of CREDENTIAL_FIELDS) {
    if (!blank(b[f])) {
      return { ok: false, status: 403, code: 'USER_CREDENTIAL_FIELD_FORBIDDEN',
        error: `${SUPER_ADMIN_MANAGES} (${f} is a clinical credential.)` };
    }
  }
  // On create, an account with no type of its own is refused rather than left
  // to default to a staff role.
  if (Array.isArray(b.accountTypes) && b.accountTypes.length === 1 && blank(b.accountType)) b.accountType = b.accountTypes[0];
  if (!existing && blank(b.accountType) && blank(b.role)) {
    return { ok: false, status: 400, code: 'ACCOUNT_TYPE_REQUIRED', error: 'Choose Caregiver, Client or Family / Authorized Contact.' };
  }
  // Empty staff-only keys are dropped, so a form that always sends them cannot
  // clear anything on the record by sending a blank.
  for (const f of [...ACCESS_FIELDS, ...CREDENTIAL_FIELDS]) {
    if (f === 'accountType' || f === 'role') { if (blank(b[f])) delete b[f]; continue; }
    delete b[f];
  }
  return { ok: true, body: b };
}

// ---- The boot migration ----------------------------------------------------
// Once per record, and idempotent: a record already consistent is left alone.
//   1. The three lab-era access checkboxes are cleared on everyone. They no
//      longer open anything, and a stale `true` would read as access.
//   2. A care coordinator stored as a case manager moves to the coordinator
//      type (role user + manager flag), so manager gates admit them.
//   3. An LMSW set up as a clinical account moves to the LMSW / Case Manager
//      type, so the same job always gets the same account.
//   4. `accountType` is written where it can be derived. Where it cannot, the
//      record is flagged for an admin to choose, never guessed.
const LEGACY_FLAGS = Object.freeze(['hasAdminHubAccess', 'hasClientPortalAdminAccess', 'hasServicePortalAccess']);
function applyAccountTypeMigration(users) {
  const changed = [];
  const needsReview = [];
  const next = (Array.isArray(users) ? users : []).map(u => {
    if (!u) return u;
    const out = { ...u };
    const notes = [];
    for (const f of LEGACY_FLAGS) {
      if (out[f]) { out[f] = false; notes.push(`cleared ${f}`); }
    }
    const type = isValidType(out.accountType) ? out.accountType : deriveType(out);
    if (!type) {
      if (!out.accountTypeNeedsReview) {
        out.accountTypeNeedsReview = true;
        notes.push('account type needs an admin to choose it');
      }
      needsReview.push({ id: out.id, name: out.name || out.email || out.id });
    } else {
      // A manager with "View and edit charts" is a manager AND a care
      // coordinator (owner, 2026-12-04), so the second role is written out.
      const roles = rolesOf({ ...out, accountType: type });
      const want = fieldsForRoles(roles, { managerClinicalAccess: managerAccessOf(out) });
      const extras = want.additionalAccountTypes;
      const have = Array.isArray(out.additionalAccountTypes) ? out.additionalAccountTypes : [];
      if (extras.length || have.length) {
        if (have.join(',') !== extras.join(',')) {
          notes.push(`roles ${[type, ...extras].join(' + ')}`);
          out.additionalAccountTypes = extras;
        }
      }
      if (out.role !== want.role) { notes.push(`role ${out.role} → ${want.role}`); out.role = want.role; }
      if (!!out.isManager !== want.isManager) { notes.push(`manager flag → ${want.isManager}`); out.isManager = want.isManager; }
      if ((out.clinicalRole || null) !== want.clinicalRole) {
        notes.push(`clinical role ${out.clinicalRole || 'none'} → ${want.clinicalRole || 'none'}`);
        out.clinicalRole = want.clinicalRole;
      }
      if (!!out.hasClinicalAccess !== want.hasClinicalAccess) out.hasClinicalAccess = want.hasClinicalAccess;
      if (want.managerClinicalAccess && out.managerClinicalAccess !== want.managerClinicalAccess) {
        out.managerClinicalAccess = want.managerClinicalAccess;
      }
      if (out.accountType !== type) { out.accountType = type; notes.push(`account type ${type}`); }
      if (out.accountTypeNeedsReview) { out.accountTypeNeedsReview = false; }
    }
    if (notes.length) changed.push({ id: out.id, name: out.name || out.email || out.id, notes });
    return out;
  });
  return { users: next, changed, needsReview };
}

module.exports = {
  TYPES, ACCOUNT_TYPES, ALL_TYPES, isValidType,
  MANAGER_CLINICAL_ACCESS, DEFAULT_MANAGER_CLINICAL_ACCESS, isValidManagerAccess,
  CLINICIAN_TYPES, LEGACY_FLAGS,
  ROLE_ORDER, STANDALONE_TYPES, COMBINABLE_TYPES, ROLE_ERRORS, normalizeRoles, fieldsForRoles, typedFromBody, rolesOf, hasType,
  fieldsFor, deriveType, accountTypeOf, accountTypeLabel, accessSummaryFor, clinicalRoleNeedsConfirming, managerAccessOf, isConsistent,
  landingFor, hubAreasFor, hubTilesFor, applyAccountTypeMigration,
  MODULES, MODULE_IDS, GRANTABLE_MODULES, moduleDefault, moduleAccessOf, hasModule, modulesFor, moduleAccessFromChecks, moduleGridFor, hasFullPayroll,
  HOME_CARE_OFFICE_TYPES, isHomeCareOffice,
  OFFICE_MANAGEABLE_TYPES, canManageAccountType, checkUserWrite
};
