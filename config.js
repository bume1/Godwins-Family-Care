// ============================================================
// config.js - Centralized Configuration (Single Source of Truth)
// ============================================================
// All configuration values are defined HERE and only here.
// Every module reads from this file. To change any setting,
// update it once here and it propagates everywhere.
//
// Priority: Environment Variable > DB Setting > Default Value
// ============================================================

// ---- Security & Auth ----
const JWT_SECRET = process.env.JWT_SECRET || 'thrive365-secret-change-in-production';
const JWT_EXPIRY = process.env.JWT_EXPIRY || '24h';
const BCRYPT_SALT_ROUNDS = parseInt(process.env.BCRYPT_SALT_ROUNDS || '10', 10);
const MIN_PASSWORD_LENGTH = parseInt(process.env.MIN_PASSWORD_LENGTH || '8', 10);
const PASSWORD_REGEX = /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)/; // uppercase + lowercase + number

// Fail-fast in production if the JWT secret was never overridden. The default
// secret makes every JWT forgeable (defeating the per-request user lookup and
// the client-scoping that guards against IDOR), and it doubles as the salt for
// the ROI / care-plan signer-IP hash. Never blocks dev or tests — only when
// NODE_ENV is explicitly 'production'.
if (process.env.NODE_ENV === 'production' &&
    (!process.env.JWT_SECRET || JWT_SECRET === 'thrive365-secret-change-in-production')) {
  throw new Error('JWT_SECRET must be set to a strong, unique value in production — refusing to boot with the default secret.');
}

// ---- Session 5.3: MFA + session controls ----
// MFA is required for the roles that can reach PHI at scale: admin, clinical
// (role 'user' with hasClinicalAccess, and any 'user' at all), case manager.
// mfa.mfaRequiredFor() adds clinical roles and manager-level access on top.
// Clients, family and caregivers are not gated today (owner decision pending).
// A floor: MFA_REQUIRED_ROLES can add roles but never remove one, so a narrowed
// env var cannot silently drop clinicians and case managers from 2FA.
// A liaison reads client names and enrollment status, which is PHI, so they
// sign in with two-step too.
const MFA_REQUIRED_ROLES_FLOOR = Object.freeze(['admin', 'user', 'caseManager', 'liaison']);
const MFA_REQUIRED_ROLES = Object.freeze([...new Set([
  ...MFA_REQUIRED_ROLES_FLOOR,
  ...String(process.env.MFA_REQUIRED_ROLES || '').split(',').map(s => s.trim()).filter(Boolean)
])]);
// MFA_ENFORCE=false is a DEV convenience for local runs and the probe scripts.
// It is refused in production (below) so it cannot be reached by accident.
const MFA_ENFORCE = String(process.env.MFA_ENFORCE || 'true').toLowerCase() !== 'false';
const MFA_ISSUER = process.env.MFA_ISSUER || 'Godwins Family Care';
// 15-minute inactivity logout (v2 §9). A session whose last request is older
// than this is revoked on its next request; the client-side guard signs the
// user out a few seconds early so they see it happen rather than a 403.
const SESSION_IDLE_MINUTES = parseInt(process.env.SESSION_IDLE_MINUTES || '15', 10);
// Absolute session lifetime — the JWT expiry; idle is the tighter of the two.
if (process.env.NODE_ENV === 'production') {
  if (!MFA_ENFORCE) throw new Error('MFA_ENFORCE=false is not permitted in production — refusing to boot.');
  if (!String(process.env.EMR_TOKEN_ENCRYPTION_KEY || '').trim()) {
    throw new Error('EMR_TOKEN_ENCRYPTION_KEY must be set in production (per-user OpenEMR tokens are encrypted at rest) — refusing to boot.');
  }
}

// ---- Server ----
const PORT = parseInt(process.env.PORT || '3000', 10);
const BODY_PARSER_LIMIT = process.env.BODY_PARSER_LIMIT || '50mb';
// Staff onboarding documents (owner, 2026-11-08): 25 MB, larger than the
// app-wide 10 MB, because a scanned license packet or a photographed welcome
// packet runs large. Every onboarding door reads this one value: clinician,
// nurse, admin and liaison onboarding, caregiver documents, and the welcome
// packet import. Patient and client uploads keep MAX_FILE_SIZE.
const STAFF_DOCUMENT_MAX_SIZE = parseInt(process.env.STAFF_DOCUMENT_MAX_SIZE || String(25 * 1024 * 1024), 10); // 25MB
const MAX_FILE_SIZE = parseInt(process.env.MAX_FILE_SIZE || String(10 * 1024 * 1024), 10); // 10MB
const MAX_CONCURRENT_UPLOADS = parseInt(process.env.MAX_CONCURRENT_UPLOADS || '5', 10);

// ---- Cache & Performance ----
const USERS_CACHE_TTL = parseInt(process.env.USERS_CACHE_TTL || '5000', 10); // ms
const PROJECT_SLUG_CACHE_TTL = parseInt(process.env.PROJECT_SLUG_CACHE_TTL || '30000', 10); // ms

// ---- Business Logic ----
const ACTIVITY_LOG_MAX_ENTRIES = parseInt(process.env.ACTIVITY_LOG_MAX_ENTRIES || '500', 10);
const SERVICE_REPORT_EDIT_WINDOW_MINUTES = parseInt(process.env.SERVICE_REPORT_EDIT_WINDOW_MINUTES || '30', 10);

// ---- HubSpot Integration ----
const HUBSPOT_POLL_INTERVAL_SECONDS = parseInt(process.env.HUBSPOT_POLL_INTERVAL_SECONDS || '60', 10);
const HUBSPOT_POLL_MIN_SECONDS = parseInt(process.env.HUBSPOT_POLL_MIN_SECONDS || '30', 10);
const HUBSPOT_POLL_MAX_SECONDS = parseInt(process.env.HUBSPOT_POLL_MAX_SECONDS || '3600', 10);
const HUBSPOT_TARGET_STAGES = (process.env.HUBSPOT_TARGET_STAGES || 'assigned,vendor escalation').split(',').map(s => s.trim());
const HUBSPOT_STAGE_CACHE_TTL = parseInt(process.env.HUBSPOT_STAGE_CACHE_TTL || '3600000', 10); // 1 hour

// ---- Service Type Mapping (HubSpot category → display name) ----
const SERVICE_TYPE_MAP = {
  'inventory': 'Inventory',
  'inspection': 'Service Inspection',
  'analyzer hardware': 'Analyzer Hardware',
  'analyzer software': 'Analyzer Software',
  'lis': 'LIS/EMR',
  'lis/emr': 'LIS/EMR',
  'emr': 'LIS/EMR',
  'billing & fees': 'Billing & Fees',
  'billing': 'Billing & Fees',
  'compliance': 'Compliance',
  'training': 'Training',
  'validations': 'Validations',
  'validation': 'Validations',
  'other': 'Other'
};

// GFC role model (repurposes the former lab app's 4 roles, adds 2):
//   admin       = Admin (Owner/MD)                         [keep]
//   user        = Clinical (FNP)                           [repurposed from "team member"]
//   vendor      = Caregiver (PCA/CNA/LPN/Sitter)           [repurposed from "external vendor"]
//   client      = Client (private home care)               [keep]
//   caseManager = Case Manager                             [new]
//   family      = Family / Authorized Contact (read-only, ROI-gated)  [new]

// ---- Roles & Permissions ----
const ROLES = Object.freeze({
  ADMIN: 'admin',
  USER: 'user',
  CLIENT: 'client',
  VENDOR: 'vendor',
  CASE_MANAGER: 'caseManager',
  FAMILY: 'family',
  // Community Care Liaison (owner, 2026-11-08). A role of its own so that no
  // existing gate admits it by accident: 'user' is enrollment staff and
  // clinical everywhere. It reaches My GFC and its own assigned clients' enrollment
  // summary, and nothing else.
  LIAISON: 'liaison'
});
const ALL_ROLES = Object.freeze([ROLES.ADMIN, ROLES.USER, ROLES.CLIENT, ROLES.VENDOR, ROLES.CASE_MANAGER, ROLES.FAMILY, ROLES.LIAISON]);

// ---- Project & Task Statuses ----
const PROJECT_STATUSES = Object.freeze(['active', 'paused', 'completed']);
const SUBTASK_STATUSES = Object.freeze(['Pending', 'Complete', 'N/A']);
const SERVICE_REPORT_STATUSES = Object.freeze(['assigned', 'in_progress', 'validation_in_progress', 'signature_needed', 'submitted']);

// ---- Phases ----
const STANDARD_PHASES = Object.freeze({
  'Phase 1': { name: 'Phase 1: Contract & Initial Setup', stages: ['Tasks'] },
  'Phase 2': { name: 'Phase 2: Financials, CLIA & Hiring', stages: ['Tasks'] },
  'Phase 3': { name: 'Phase 3: Tech Infrastructure & LIS Integration', stages: ['Tasks'] },
  'Phase 4': { name: 'Phase 4: Inventory Forecasting & Procurement', stages: ['Tasks'] },
  'Phase 5': { name: 'Phase 5: Supply Orders & Logistics', stages: ['Tasks'] },
  'Phase 6': { name: 'Phase 6: Onboarding & Welcome Calls', stages: ['Tasks'] },
  'Phase 7': { name: 'Phase 7: Virtual Soft Pilot & Prep', stages: ['Tasks'] },
  'Phase 8': { name: 'Phase 8: Training & Full Validation', stages: ['Tasks'] },
  'Phase 9': { name: 'Phase 9: Go-Live', stages: ['Tasks'] },
  'Phase 10': { name: 'Phase 10: Post-Launch Support & Optimization', stages: ['Tasks'] }
});
const PHASE_ORDER = Object.freeze(['Phase 1', 'Phase 2', 'Phase 3', 'Phase 4', 'Phase 5', 'Phase 6', 'Phase 7', 'Phase 8', 'Phase 9', 'Phase 10']);

// ---- Legacy Stage-to-Phase Migration Map ----
// Maps old stage names (pre-phase system) to current phase keys
const LEGACY_STAGE_TO_PHASE = Object.freeze({
  'contract & initial setup': 'Phase 1',
  'billing, clia & hiring': 'Phase 2',
  'tech infrastructure & lis integration': 'Phase 3',
  'tech infrastructure': 'Phase 3',
  'inventory forecasting & procurement': 'Phase 4',
  'inventory forecasting': 'Phase 4',
  'supply orders & logistics': 'Phase 5',
  'supply orders': 'Phase 5',
  'onboarding & welcome calls': 'Phase 6',
  'onboarding': 'Phase 6',
  'virtual soft pilot & prep': 'Phase 7',
  'virtual soft pilot': 'Phase 7',
  'soft pilot': 'Phase 7',
  'training & full validation': 'Phase 8',
  'training & validation': 'Phase 8',
  'training/validation': 'Phase 8',
  'go-live': 'Phase 9',
  'go live': 'Phase 9',
  'golive': 'Phase 9',
  'post-launch support & optimization': 'Phase 10',
  'post-launch': 'Phase 10',
  'post launch': 'Phase 10'
});

// ---- Brand / Display ----
const BRAND = Object.freeze({
  COMPANY_NAME: process.env.BRAND_COMPANY_NAME || 'Godwins Family Care',
  PRIMARY_COLOR: process.env.BRAND_PRIMARY_COLOR || '#033D50',
  ACCENT_COLOR: process.env.BRAND_ACCENT_COLOR || '#F5CD85',
  FONT_FAMILY: process.env.BRAND_FONT_FAMILY || 'DM Sans',
  SUCCESS_COLOR: '#10B981',
  WARNING_COLOR: '#F59E0B',
  DANGER_COLOR: '#EF4444'
});

// ---- Cache Headers ----
const NO_CACHE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
  'Pragma': 'no-cache',
  'Expires': '0',
  'Surrogate-Control': 'no-store'
});

// ---- Notification Queue (Feature 1) ----
const NOTIFICATION_CHECK_INTERVAL_MINUTES = parseInt(process.env.NOTIFICATION_CHECK_INTERVAL_MINUTES || '15', 10);
const NOTIFICATION_LOG_MAX_ENTRIES = parseInt(process.env.NOTIFICATION_LOG_MAX_ENTRIES || '2000', 10);
const NOTIFICATION_MAX_RETRIES = parseInt(process.env.NOTIFICATION_MAX_RETRIES || '3', 10);
const NOTIFICATION_DAILY_SEND_LIMIT = parseInt(process.env.NOTIFICATION_DAILY_SEND_LIMIT || '500', 10);
// ONE address, and it is a monitored one. There is no such thing as a
// "no-reply" that blocks a reply: SMTP has no such mechanism. A no-reply
// address is either not a real mailbox, in which case a reply bounces and the
// person gets a confusing failure notice instead of an answer, or it is a real
// mailbox nobody reads. On Workspace it would also have to be a licensed user,
// because domain-wide delegation impersonates a real account — so the choice
// was to pay for a mailbox whose whole job is to swallow replies.
const EMAIL_FROM_ADDRESS = process.env.EMAIL_FROM_ADDRESS || 'support@godwinsfamilycarellc.com';
const EMAIL_FROM_NAME = process.env.EMAIL_FROM_NAME || BRAND.COMPANY_NAME;
// The address printed in the signature and footer. Normally the SAME mailbox
// the mail is sent from, so no Reply-To header is emitted at all. It stays a
// separate setting for the one case that needs it: if the sending mailbox has
// to be some other account — on Workspace, delegation cannot impersonate a
// Google Group, so a shared support@ inbox may not be usable as the sender —
// then set them differently and a Reply-To appears automatically.
const ORG_SUPPORT_EMAIL = process.env.ORG_SUPPORT_EMAIL || 'support@godwinsfamilycarellc.com';
// The finance inbox (owner, 2026-11-27). Invoice emails print it in the
// signature and footer and set it as Reply-To, so a payer's question about a
// bill reaches finance rather than the general support inbox. Only the
// Reply-To changes; the mail is still SENT from GMAIL_SEND_AS.
const ORG_FINANCE_EMAIL = process.env.ORG_FINANCE_EMAIL || 'finance@godwinsfamilycarellc.com';

// ---- Email transport (BAA boundary) ----
// 'auto' prefers Google Workspace whenever it is configured and falls back to
// Resend; 'gmail' / 'resend' pin one; 'none' switches sending off.
//
// Only Workspace sending is inside the BAA. EMAIL_BAA_DOMAINS is the list of
// domains the BAA actually covers, and it is checked against the SENDING
// address rather than trusting the transport's name — a personal @gmail.com
// mailbox is Google and is not covered, so it must not be able to pass itself
// off as a PHI-capable sender.
const EMAIL_TRANSPORT = String(process.env.EMAIL_TRANSPORT || 'auto').trim().toLowerCase();
const GMAIL_SEND_AS = String(process.env.GMAIL_SEND_AS || '').trim();
const EMAIL_BAA_DOMAINS = Object.freeze(
  String(process.env.EMAIL_BAA_DOMAINS || 'godwinsfamilycarellc.com')
    .split(',').map(d => d.trim().toLowerCase()).filter(Boolean)
);

// ---- Automated Reminders (Feature 2) ----
const NOTIFICATION_SCAN_INTERVAL_MINUTES = parseInt(process.env.NOTIFICATION_SCAN_INTERVAL_MINUTES || '30', 10);
const TASK_DEADLINE_DAYS_BEFORE = (process.env.TASK_DEADLINE_DAYS_BEFORE || '1,3,7').split(',').map(Number);
const TASK_OVERDUE_ESCALATION_DAYS = parseInt(process.env.TASK_OVERDUE_ESCALATION_DAYS || '7', 10);
const SERVICE_REPORT_FOLLOWUP_DAYS = parseInt(process.env.SERVICE_REPORT_FOLLOWUP_DAYS || '3', 10);
const MILESTONE_THRESHOLDS = (process.env.MILESTONE_THRESHOLDS || '25,50,75,100').split(',').map(Number);
const GOLIVE_REMINDER_DAYS_BEFORE = (process.env.GOLIVE_REMINDER_DAYS_BEFORE || '7,14,30').split(',').map(Number);
// Cooldown window (hours) per notification type.
// After a notification of a given type is sent to a recipient for the same entity,
// no further notification of that type will be queued until this window has elapsed.
// This prevents repeat-send storms when the queue drains and the scanner re-runs.
const NOTIFICATION_COOLDOWN_HOURS = Object.freeze({
  task_deadline:              20,   // at most once per day per task
  task_overdue:               20,   // at most once per day per task
  task_overdue_escalation:    20,   // at most once per day per task (admin escalation)
  service_report_signature:   20,   // at most once per day per report
  service_report_review:      20,   // at most once per day per report
  golive_reminder:            20,   // at most once per day per project
  milestone_reached:          9999  // effectively one-time (also guarded by lastMilestoneNotified)
});

// ---- Transfer-of-Care Provider ROI (Session 3.4) ----
// During the transition off the legacy WordPress + Google Apps Script system,
// every consent_event created in the portal ALSO writes to the legacy Google
// Sheet + admin/patient emails (parallel run). Track 0 flips this to false at
// cutover. Default true so nothing breaks during the window.
const PARALLEL_LEGACY_SYNC = (process.env.PARALLEL_LEGACY_SYNC || 'true') === 'true';
// Drive folder the legacy GAS handler wrote provider ROIs to; the portal keeps
// populating it during the parallel run.
const ROI_DRIVE_FOLDER_NAME = process.env.ROI_DRIVE_FOLDER_NAME || 'GFC Provider ROI Uploads';
// PHI documents (ROI PDFs, signed consents, intake attachments, service reports)
// must NOT be world-readable. By default files inherit their (private, BAA-scoped)
// Drive folder's permissions and NO "anyone with link" grant is created. The
// legacy Apps Script used anyone-link sharing; re-enable that ONLY in a non-PHI
// context by setting DRIVE_ALLOW_ANYONE_LINK=true. Never enable with real PHI.
const DRIVE_ALLOW_ANYONE_LINK = (process.env.DRIVE_ALLOW_ANYONE_LINK || 'false') === 'true';
// Admin notification address for received ROIs (matches ROI_NOTIFY_EMAIL in the
// legacy gfc_roi_upload.gs handler). Override per environment.
const ROI_ADMIN_EMAIL = process.env.ROI_ADMIN_EMAIL || 'admin@godwinsfamilycarellc.com';
// Legacy "Assessments & Intakes" spreadsheet the GAS handler logged to. Used by
// the parallel-run sheet writer and the one-time legacy importer. Empty in dev.
const ROI_LEGACY_SHEET_ID = process.env.ROI_LEGACY_SHEET_ID || '';
const ROI_LEGACY_SHEET_TAB = process.env.ROI_LEGACY_SHEET_TAB || 'Assessments & Intakes';
// One-shot careTier enum migration (1/2/3 → A1/A2/A3/A4/B, Session 3.3 Scope C).
// Runs on every boot until this is 'true' — server.js reads process.env directly
// (see migrateCareTierEnum). Set to true in your env once the migration has run.
// const CARE_TIER_MIGRATION_APPLIED = process.env.CARE_TIER_MIGRATION_APPLIED === 'true';

// ---- OpenEMR FHIR integration (Session 4.1) ----
// One patient record lives in OpenEMR; the app is a front end over it.
// Reads via FHIR R4, clinical writes via the standard REST API (approved
// transport deviation — OpenEMR 7.0.4 FHIR is read-only for clinical
// resources). Auth: authorization_code + PKCE per clinician (Session 5.2).
// Credentials come from env/secrets ONLY — never stored anywhere else.
const OPENEMR = Object.freeze({
  BASE_URL: process.env.OPENEMR_BASE_URL || '',
  SITE: process.env.OPENEMR_SITE || 'default',
  CLIENT_ID: process.env.OPENEMR_CLIENT_ID || '',
  CLIENT_SECRET: process.env.OPENEMR_CLIENT_SECRET || '',
  // Session 5.2: authorization_code + PKCE, per user. The redirect URI must
  // match one registered on the OAuth client byte for byte (OpenEMR rejects
  // anything else with invalid_request). Per-user refresh tokens are held in
  // the data store encrypted under TOKEN_ENCRYPTION_KEY (32 bytes, hex or
  // base64) — production refuses to boot without it (below). The dev-window
  // API user variables (username / password) are GONE: nothing
  // reads it, and the password-grant global should be turned off in OpenEMR.
  REDIRECT_URI: process.env.OPENEMR_REDIRECT_URI || '',
  TOKEN_ENCRYPTION_KEY: process.env.EMR_TOKEN_ENCRYPTION_KEY || '',
  // Encounter defaults (verified required by the dev instance's encounter
  // POST). pos_code 12 = Home (home-visit practice). Override per environment
  // once practice/facility setup (§15) is finalized.
  // Two DIFFERENT facilities, deliberately separate even though they default
  // to the same id today.
  //
  // Two DIFFERENT facilities, and NEITHER is a plain global any more:
  //
  //   SERVICE facility — WHERE CARE HAPPENS. Drives the encounter's
  //     facility_id and the POS on the claim. Comes from the PATIENT's facility
  //     assignment (clinicalRepository.resolveEncounterFacility), because each
  //     patient lives somewhere fixed: private residence POS 12, Hickory Log
  //     13, telehealth 10, office 11. There is deliberately no config value for
  //     it — a global here is what puts POS 12 on a Hickory Log claim.
  //   BILLING entity — WHO BILLS. Read from OpenEMR's primary-business-entity
  //     flag (clinicalRepository.resolveBillingFacility). Constant across
  //     patients, but read from the EMR rather than configured so it cannot
  //     drift from what OpenEMR itself believes.
  //
  // Conflating them is a silent billing error: every home visit inherits the
  // office POS, returns 201, looks right in Billing Manager, and surfaces as a
  // denial much later.
  // WHO BILLS. Facility 3, Vinings — the owner's decision, 2026-09-09.
  //
  // This wins over OpenEMR's own primary-business-entity flag, which on this
  // instance points at 4 (Buckhead). The practice decides who bills; OpenEMR's
  // flag is not always maintained to match, and deferring to it would put the
  // wrong address on every claim. The disagreement is REPORTED on every
  // resolution (clinicalRepository.resolveBillingFacility) rather than
  // swallowed, because the durable fix is to mark 3 primary in OpenEMR so the
  // two agree — a warning nobody sees is how they drift apart again.
  //
  // It deliberately does NOT fall back to OPENEMR_FACILITY_ID. It used to, and
  // since the deployment sets only that one variable, the service location and
  // the billing entity came from a single setting and therefore always matched
  // — precisely wrong for a practice whose care happens in patients' homes
  // (owner report, 2026-09-09). The two are independent or they are not split.
  BILLING_FACILITY_ID: process.env.OPENEMR_BILLING_FACILITY_ID || '3',
  // The SERVICE facility is NOT a global. It comes from the patient's facility
  // assignment (clinicalRepository.resolveEncounterFacility) because each
  // patient lives somewhere fixed. A global here is what would silently put
  // POS 12 on Hickory Log claims the day that facility goes live.
  //
  // This is the telehealth facility record only — the one exception, because
  // the same patient can be seen in person one week and by video the next. It
  // carries POS 10 and is selected by the appointment's location, never by a
  // clinician. Leave unset until the record exists in OpenEMR.
  TELEHEALTH_FACILITY_ID: process.env.OPENEMR_TELEHEALTH_FACILITY_ID || '',
  ENCOUNTER_CATEGORY: process.env.OPENEMR_ENCOUNTER_CATEGORY || '5',
  // RETIRED as an encounter default (owner spec 2026-09-08). POS is a property
  // of the FACILITY record, set once, and reaches the encounter through the
  // patient's facility assignment. It is never a global and never a clinician's
  // choice. Kept only as a last-resort seed for instances with no facility data
  // at all; nothing in the encounter path reads it.
  POS_CODE: process.env.OPENEMR_POS_CODE || '12',
  PROVIDER_ID: process.env.OPENEMR_PROVIDER_ID || '1',
  // 8.4 requires `user` and `group` in the encounter PUT body. Without them it
  // answers HTTP 200 with a validationErrors map and writes nothing (verified
  // live 2026-09-06). `group` is OpenEMR's authorisation group name, which is
  // "Default" on a single-facility install.
  ENCOUNTER_GROUP: process.env.OPENEMR_ENCOUNTER_GROUP || 'Default',
  // Last-resort OpenEMR username for the encounter PUT's required `user`
  // field, used only when no real author can be found (openemr.updateEncounter).
  ENCOUNTER_AUTHOR: process.env.OPENEMR_ENCOUNTER_AUTHOR || null,
  // Least-privilege scope set for 4.1/4.2: FHIR reads + Patient.write for the
  // link/create step, standard-API writes for H&P, med-rec, problems, docs,
  // and (4.2) appointments. The registered OAuth client must carry every scope
  // here — OpenEMR cannot widen a client's grant after registration, so adding
  // a scope means registering a successor client and swapping env credentials
  // (done 08/2026 for the appointment scopes: "GFC Care Platform (server) v2").
  SCOPES: process.env.OPENEMR_SCOPES || [
    'openid', 'offline_access', 'api:oemr', 'api:fhir',
    'user/Patient.read', 'user/Patient.write', 'user/Encounter.read', 'user/Condition.read',
    'user/AllergyIntolerance.read', 'user/Medication.read', 'user/MedicationRequest.read',
    'user/CarePlan.read', 'user/DocumentReference.read', 'user/Binary.read', 'user/Observation.read',
    'user/Practitioner.read', 'user/Organization.read', 'user/Coverage.read', 'user/Goal.read',
    'user/Procedure.read', 'user/DiagnosticReport.read', 'user/Appointment.read',
    // More Records tab (owner, 2026-12-05: keep all five sections).
    'user/Immunization.read', 'user/Device.read', 'user/Media.read', 'user/QuestionnaireResponse.read',
    'user/patient.read', 'user/patient.write', 'user/encounter.read', 'user/encounter.write',
    'user/vital.read', 'user/vital.write', 'user/medical_problem.read', 'user/medical_problem.write',
    'user/medication.read', 'user/medication.write', 'user/allergy.read', 'user/allergy.write',
    'user/soap_note.read', 'user/soap_note.write', 'user/document.read', 'user/document.write',
    'user/facility.read', 'user/practitioner.read', 'user/insurance.read',
    'user/appointment.read', 'user/appointment.write',
    // 8.4 additions (Master Setup Guide v4 §9.3) — registered on the v3 client
    // "GFC Care Platform (server) v3 8.4" on 2026-09-05. A client that lacks a
    // requested scope is simply granted the subset it holds (verified on 8.4),
    // so this list is safe to deploy ahead of the credential swap.
    // `user/procedure.write` is NOT defined on 8.4 — the 6B order route must
    // sit under `user/encounter.write` instead.
    'user/prescription.read', 'user/prescription.write', 'user/procedure.read',
    'user/list.read', 'user/ValueSet.read', 'user/drug.read',
    // Phase 6B additions (docs/openemr-patches/8.4.0-p1). OpenEMR derives the
    // required scope from the ROUTE PATH, so `POST .../encounter/{eid}/billing`
    // demands `user/billing.c` — the patched routes are unreachable without
    // these five, no matter which client is deployed. The v4 client
    // "GFC Care Platform (server) v4" carries 54 scopes; a token is granted the
    // INTERSECTION of what is requested here and what the client holds, so the
    // deployed credential swap and this list are BOTH required.
    'user/billing.read', 'user/billing.write',
    'user/order.read', 'user/order.write', 'user/codes.read',
    // B1 (2026-10-13): writing a patient's insurance row and reading OpenEMR's
    // insurance-company list. NOT on the deployed v4 client — they need a
    // successor client and a credential swap. Requesting them first is safe
    // (a token carries the intersection), and until then the write reports
    // EMR_INSURANCE_SCOPE by name and nothing else is affected.
    'user/insurance.write', 'user/insurance_company.read'
  ].join(' ')
});

// ---- Billing provider identity (Session 4.4 — spec §2.5, v2 §13) ----
// The BILLING provider NPI on every coded encounter is the org-level config
// value `gfc_payer_credentialing.billing_npi_used` (currently Bethel Godwins's
// individual NPI; flips to the organizational NPI when GFC's Medicare
// enrollment lands). It lives in the KV `gfc_payer_credentialing` record
// (admin-editable in the clinical workspace); this env value only SEEDS it
// when the record is empty. Never hardcoded anywhere in app code.
const GFC_BILLING_NPI_USED = process.env.GFC_BILLING_NPI_USED || '';
const GFC_BILLING_PROVIDER_NAME = process.env.GFC_BILLING_PROVIDER_NAME || '';

// ---- Default Admin (initial setup only) ----
const DEFAULT_ADMIN = Object.freeze({
  EMAIL: process.env.DEFAULT_ADMIN_EMAIL || 'admin@godwinsfamilycarellc.com',
  NAME: process.env.DEFAULT_ADMIN_NAME || 'GFC Admin',
  PASSWORD: process.env.DEFAULT_ADMIN_PASSWORD || 'gfcforever2026'
});

// ---- API endpoint for frontend config ----
// Returns non-sensitive config values that frontend portals need
function getPublicConfig() {
  return {
    brand: { ...BRAND },
    phases: STANDARD_PHASES,
    phaseOrder: PHASE_ORDER,
    projectStatuses: PROJECT_STATUSES,
    subtaskStatuses: SUBTASK_STATUSES,
    roles: ALL_ROLES,
    serviceTypes: Object.values(SERVICE_TYPE_MAP).filter((v, i, a) => a.indexOf(v) === i)
  };
}

module.exports = {
  MFA_REQUIRED_ROLES, MFA_REQUIRED_ROLES_FLOOR, MFA_ENFORCE, MFA_ISSUER, SESSION_IDLE_MINUTES,
  // Security
  JWT_SECRET,
  JWT_EXPIRY,
  BCRYPT_SALT_ROUNDS,
  MIN_PASSWORD_LENGTH,
  PASSWORD_REGEX,
  // Server
  PORT,
  BODY_PARSER_LIMIT,
  STAFF_DOCUMENT_MAX_SIZE,
  MAX_FILE_SIZE,
  MAX_CONCURRENT_UPLOADS,
  // Cache
  USERS_CACHE_TTL,
  PROJECT_SLUG_CACHE_TTL,
  // Business logic
  ACTIVITY_LOG_MAX_ENTRIES,
  SERVICE_REPORT_EDIT_WINDOW_MINUTES,
  // HubSpot
  HUBSPOT_POLL_INTERVAL_SECONDS,
  HUBSPOT_POLL_MIN_SECONDS,
  HUBSPOT_POLL_MAX_SECONDS,
  HUBSPOT_TARGET_STAGES,
  HUBSPOT_STAGE_CACHE_TTL,
  SERVICE_TYPE_MAP,
  // Roles
  ROLES,
  ALL_ROLES,
  // Statuses
  PROJECT_STATUSES,
  SUBTASK_STATUSES,
  SERVICE_REPORT_STATUSES,
  // Phases
  STANDARD_PHASES,
  PHASE_ORDER,
  LEGACY_STAGE_TO_PHASE,
  // Brand
  BRAND,
  // Headers
  NO_CACHE_HEADERS,
  // Admin
  DEFAULT_ADMIN,
  // Notification Queue (Feature 1)
  NOTIFICATION_CHECK_INTERVAL_MINUTES,
  NOTIFICATION_LOG_MAX_ENTRIES,
  NOTIFICATION_MAX_RETRIES,
  NOTIFICATION_DAILY_SEND_LIMIT,
  EMAIL_FROM_ADDRESS,
  EMAIL_FROM_NAME,
  ORG_SUPPORT_EMAIL,
  ORG_FINANCE_EMAIL,
  EMAIL_TRANSPORT,
  GMAIL_SEND_AS,
  EMAIL_BAA_DOMAINS,
  // Automated Reminders (Feature 2)
  NOTIFICATION_SCAN_INTERVAL_MINUTES,
  TASK_DEADLINE_DAYS_BEFORE,
  TASK_OVERDUE_ESCALATION_DAYS,
  SERVICE_REPORT_FOLLOWUP_DAYS,
  MILESTONE_THRESHOLDS,
  GOLIVE_REMINDER_DAYS_BEFORE,
  NOTIFICATION_COOLDOWN_HOURS,
  // Transfer-of-Care Provider ROI (Session 3.4)
  PARALLEL_LEGACY_SYNC,
  ROI_DRIVE_FOLDER_NAME,
  DRIVE_ALLOW_ANYONE_LINK,
  ROI_ADMIN_EMAIL,
  ROI_LEGACY_SHEET_ID,
  ROI_LEGACY_SHEET_TAB,
  // OpenEMR FHIR integration (Session 4.1)
  OPENEMR,
  // Billing provider identity seed (Session 4.4)
  GFC_BILLING_NPI_USED,
  GFC_BILLING_PROVIDER_NAME,
  // Public config
  getPublicConfig
};
