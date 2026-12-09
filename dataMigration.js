// ============================================================================
// dataMigration.js — KV → Postgres migration core (Session 5.1)
//
// The store is enumerated DYNAMICALLY: every key the source holds is walked,
// and every key must match an explicit handler in COLLECTION_REGISTRY. A key
// nobody has claimed FAILS the migration before a single value is copied.
// Sessions 6, 7 and 9 each added collections after the Session 5 brief was
// written; a hardcoded list would have skipped them and left PHI behind in the
// KV store, discovered only after cutover. Refusing is the safe failure.
//
// Idempotent: a value already present and equal at the target is a no-op, so a
// re-run reports zero writes. A value present and DIFFERENT at the target is a
// conflict — reported and NOT overwritten unless the caller passes
// overwrite:true — because the second run of a migration is exactly when
// someone has started writing to the new store and the old copy is stale.
//
// Audit buckets (`audit_log:YYYY-MM-DD`, Session 5.4) are handled specially:
// each row is appended to the target's audit table rather than copied as a
// blob, and a bucket already fully present is skipped by row count.
// ============================================================================

'use strict';

const { _internal: { AUDIT_PREFIX } } = require('./dataStore');

// phi: true means the collection can carry protected health information and
// MUST land inside the boundary. Everything is migrated regardless; the flag
// drives the report and the go/no-go checklist.
const COLLECTION_REGISTRY = Object.freeze([
  // ---- identity, clients, enrollment (users blob carries every client record) ----
  { key: 'users', phi: true, owner: 'core', note: 'every account incl. client profiles, intake, consents, care plan pointer, MFA + EMR link fields' },
  { key: 'password_reset_requests', phi: false, owner: 'core' },
  { key: 'password_reset_links', phi: false, owner: 'core' },
  // "Choose a new password" links (2026-11-17): a SHA-256 of the token, never the token.
  { key: 'password_set_links', phi: false, owner: 'core' },
  { pattern: /^auth_session:/, phi: false, owner: '5.3', note: 'server-side sessions (per key)' },
  { pattern: /^mfa_pending:/, phi: false, owner: '5.3', note: 'short-lived MFA challenge state' },
  { pattern: /^emr_user_token:/, phi: false, owner: '5.2', note: 'per-user OpenEMR refresh tokens, encrypted at rest' },
  { pattern: /^emr_oauth_state:/, phi: false, owner: '5.2', note: 'authorization_code state + PKCE verifier, short-lived' },
  // ---- activity + audit ----
  { key: 'activity_log', phi: true, owner: 'core', note: 'capped activity trail (500) — the durable audit_log supersedes it' },
  { pattern: new RegExp(`^${AUDIT_PREFIX}`), phi: true, owner: '5.4', special: 'audit', note: 'append-only audit rows, daily buckets on kv/memory' },
  // ---- client portal (Session 3.x) ----
  { key: 'care_plan_versions', phi: true, owner: '4.1' },
  { key: 'emergency_access_grants', phi: true, owner: '2026-12-02', note: 'break-glass grants to a patient outside the care team' },
  { key: 'care_plan_cosign_events', phi: true, owner: '3.x' },
  { key: 'care_plan_goal_status_events', phi: true, owner: 'care-plan-format' },
  { key: 'consent_events', phi: true, owner: '3.4' },
  { key: 'consent_provider_authorizations', phi: true, owner: '3.4' },
  { key: 'consent_records_categories', phi: true, owner: '3.4' },
  { key: 'visit_logs', phi: true, owner: '3.5/6', note: 'portal display rows' },
  { key: 'gfc_messages', phi: true, owner: '3.5', note: 'interim messages; migrated into message_threads/messages by Session 9, source retained' },
  { key: 'client_document_uploads', phi: true, owner: '4.6+' },
  { key: 'document_extractions', phi: true, owner: '4.9' },
  // A Gemini chart review: the manifest of what was read, the findings, and
  // the clinician's noted/dismissed decision on each. PHI throughout — the
  // findings quote the chart.
  //
  // DELIBERATELY NOT PART OF THE MEDICAL RECORD (owner decision 8). It is an
  // AI draft a clinician checked, kept for audit and purged at
  // GFC_AI_REVIEW_RETENTION_DAYS (default 180), which is why it is its own
  // collection rather than anything hanging off an encounter.
  { key: 'ai_reviews', phi: true, owner: 'G1' },
  { key: 'coding_audit_events', phi: true, owner: 'coding', note: 'append-only and NEVER on the 180-day AI purge: what the model proposed for coding (kept and dropped), and later what was confirmed. Google request logging is off, so this is the only record' },
  { key: 'client_document_requests', phi: true, owner: '4.6+' },
  // A patient's request to give a family member portal access: their name,
  // email and relationship to a named client. Approved rows point at the user.
  { key: 'family_invites', phi: true, owner: 'portal redesign 10/2026' },
  // Self sign-ups waiting on staff: a name, date of birth, address and
  // insurance details, plus a password HASH and a verify-token HASH.
  { key: 'signup_requests', phi: true, owner: 'portal redesign 10/2026' },
  { key: 'assessment_requests', phi: true, owner: 'website free assessment 11/2026' },
  { key: 'website_contact_messages', phi: true, owner: 'website move 11/2026' },
  // Feedback from the website form: who they are, a rating, comments, optional
  // name and contact, and whether we may quote them. Someone may type a health detail.
  { key: 'website_feedback', phi: true, owner: 'website feedback form 11/2026' },
  // A veteran signing in at the clinic iPad for an IME / medical disability
  // exam: first and last name and a phone number. Nothing clinical.
  { key: 'veteran_checkins', phi: true, owner: 'veterans check-in 10/2026' },
  // The IME roster: each veteran the vendor sends (name, date of birth, exam
  // date) and the provider they are assigned to.
  { key: 'veteran_roster', phi: true, owner: 'veterans check-in 10/2026' },
  // The IME record analyzer (spec GFC_IME_Record_Analyzer_Spec_v1.md). A case
  // is a contractor's anonymized reference id, the claimed conditions and the
  // assigned examiner; documents are pointers to the claim file in Drive;
  // analyses are the cited AI summaries. All are deleted N days after the
  // exam report (GFC_IME_RETENTION_DAYS), keeping metadata only.
  { key: 'ime_cases', phi: true, owner: 'IME-AI.1 11/2026' },
  { key: 'ime_case_documents', phi: true, owner: 'IME-AI.1 11/2026' },
  { key: 'ime_analyses', phi: true, owner: 'IME-AI.2 11/2026' },
  // Content-free by design (spec §6): who, when, model, invocation ids,
  // document hashes, page and item counts. Still marked PHI because a case id
  // ties it to a veteran's exam.
  { key: 'ime_analysis_audit', phi: true, owner: 'IME-AI.2 11/2026' },
  { key: 'ime_deletion_log', phi: true, owner: 'IME-AI.1 11/2026' },
  // Which Google Calendar event mirrors which OpenEMR appointment eid.
  { key: 'google_calendar_events', phi: true, owner: 'calendar sync 10/2026' },
  { key: 'google_calendar_exam_events', phi: true, owner: 'IME on the clinical calendar 11/2026', note: 'roster row id → the exam event on the clinical calendar' },
  { key: 'google_calendar_invites', phi: true, owner: 'provider invites 11/2026', note: 'eid → the PHI-free invite event sent to a clinician\'s own email' },
  // Patient statements: copays and home care hours. Amounts and dates of
  // service for a named client. Stripe holds only the invoice number.
  { key: 'patient_invoices', phi: true, owner: 'billing 10/2026' },
  // The office's list of LTC carriers it invoices: names, addresses, claims
  // emails. Organization data; the client's policy and claim numbers live on
  // the client record and are copied onto each invoice.
  { key: 'billing_payers', phi: false, owner: 'PHC invoices 11/2026' },
  // Each hours file used to make invoices, kept with the invoices made from
  // it: caregiver and client names with shift times.
  { key: 'invoice_hour_imports', phi: true, owner: 'PHC invoices 11/2026' },
  // Payroll (2026-11-08). Employee data, not patient data, so phi:false — but
  // SSNs, TINs and bank numbers are SEALED in payroll_profiles (payrollCrypto).
  { key: 'payroll_profiles', phi: false, owner: 'payroll 11/2026', note: 'per person: W-4, G-4, I-9, W-9, pay method; secrets sealed, last four readable' },
  { key: 'payroll_settings', phi: false, owner: 'payroll 11/2026' },
  { key: 'payroll_tax_tables', phi: false, owner: 'payroll 11/2026', note: 'staged until the owner approves' },
  { key: 'payroll_runs', phi: false, owner: 'payroll 11/2026', note: 'draft, approved (frozen), paid; liabilities and payment confirmations' },
  { key: 'contractor_invoices', phi: false, owner: 'payroll 11/2026' },
  { key: 'payroll_timesheets', phi: false, owner: 'payroll timesheets 11/2026' },
  { key: 'payroll_deleted_drafts', phi: false, owner: 'payroll 11/2026', note: 'deleted draft runs: who, when, which period; the morning automation skips them' },
  { key: 'payroll_payment_corrections', phi: false, owner: 'payroll 11/2026', note: 'how a Gusto-imported payment was actually sent (Zelle, Cash App), with receipt, reason, who and when; append-only' },
  { key: 'payroll_tax_payments', phi: false, owner: 'payroll 11/2026' },
  { key: 'payroll_filing_confirmations', phi: false, owner: 'payroll 11/2026' },
  { key: 'payroll_year_end', phi: false, owner: 'payroll 11/2026', note: 'year-end W-2 / 1099-NEC figures once released' },
  { key: 'qbo_connection', phi: false, owner: 'quickbooks 11/2026', note: 'company id, sealed tokens, account ids' },
  { key: 'qbo_oauth_states', phi: false, owner: 'quickbooks 11/2026', note: 'single-use sign-in states, ten minutes' },
  { key: 'qbo_sync_log', phi: false, owner: 'quickbooks 11/2026', note: 'one row per event: ok or failed, never a value' },
  { key: 'ime_fee_schedules', phi: false, owner: 'IME billing 11/2026', note: 'rates per contracting entity' },
  { key: 'ime_invoices', phi: true, owner: 'IME billing 11/2026', note: 'exam lines carry the VA claim reference and exam date' },
  // B1: every eligibility result a biller recorded, append-only. The client
  // record holds the CURRENT answer per rank; this is how it got there.
  { key: 'insurance_verification_events', phi: true, owner: 'insurance eligibility 10/2026' },
  // The branded no-login upload link: one live row per client, revoked ones
  // kept as tombstones. The row is a pointer (a client id and a token), not
  // a document — but the token is a standing door onto that client's file,
  // so it moves with the same care as anything else naming a patient.
  { key: 'client_upload_links', phi: true, owner: '4.13' },
  // A Meet room per telehealth visit: a POINTER, deliberately not a ledger.
  //
  // It holds the eid, the client, the space name and the join link, and NO
  // date, time or status — those live on the OpenEMR appointment, which is the
  // one place a visit's schedule is recorded. A second copy here would be a
  // second answer to "when is this visit", and the two would drift the first
  // time somebody rescheduled in OpenEMR's own calendar.
  //
  // PHI because it names a client and the room they will be seen in, even
  // though nothing identifying was ever sent to Google.
  { key: 'appointment_video_links', phi: true, owner: 'T1' },
  { key: 'appointment_attendees', phi: true, owner: 'attendees 11/2026', note: 'eid → the staff user ids on a visit besides its clinician (family meetings)' },
  // One-tap join tokens for the reminder email. Hashed, bound to one eid and
  // one recipient, and dead outside the join window — but a live token is a
  // door onto a patient's video visit, so it moves with the same care.
  { key: 'appointment_join_tokens', phi: true, owner: 'T1' },
  // Video check-in links (avatarCheckins.js, 2026-12-02). Hashed tokens, but
  // each row names a patient and whether they verified, so it is PHI.
  { key: 'avatar_checkins', phi: true, owner: 'avatar-checkin 12/2026' },
  // The Mia Desk (2026-12-02): staff requests to the owner and the office.
  // Free text that may name a patient, so PHI.
  { key: 'mia_desk_requests', phi: true, owner: 'mia-desk 12/2026' },
  // Partner API (2026-12-09): the outside platforms' hashed keys, which patients
  // each may read (PHI: it says who GFC serves), and the per-partner test lock.
  { key: 'partner_api_keys', phi: false, owner: 'partner-api 12/2026' },
  { key: 'partner_patient_sharing', phi: true, owner: 'partner-api 12/2026' },
  { key: 'partner_settings', phi: false, owner: 'partner-api 12/2026' },
  { key: 'mia_desk_digests', phi: false, owner: 'mia-desk 12/2026', note: 'which 7 AM / 5 PM digest slots have gone (date:slot keys only)' },
  { key: 'mia_desk_settings', phi: false, owner: 'mia-desk 12/2026', note: 'the Nuance API key, encrypted, plus its last 4 and who connected it' },
  { key: 'mia_memory', phi: true, owner: 'mia-desk 12/2026', note: "what Mia remembers about each staff member (topics asked, notes on what they learned); patient-looking notes are refused, but held as PHI to be safe" },
  { key: 'caregiver_documents', phi: false, owner: '6+', note: 'employment paperwork (timesheets, certs) — pointers only, bytes in Drive' },
  // The caregiver welcome packet: their profile answers, their signature, and
  // the office's own onboarding checklist. NOT patient PHI — it is employment
  // data about the caregiver — but it carries a date of birth, a home address
  // and a signature image, so it moves with the same care and never leaves the
  // boundary.
  { key: 'welcome_packets', phi: false, owner: 'welcome-packet', note: 'caregiver onboarding: profile answers + signature image + office checklist' },
  // Clinician onboarding, credentialing and privileging. NOT patient PHI — it is
  // employment and credentialing data about the clinician — but it carries an
  // NPDB report, immunization and TB results, a DEA registration, a home
  // address and signatures, so it moves with the same care and never leaves the
  // boundary. One row per clinician: their four inputs plus the state of each
  // item. The checklist itself is never stored; it is derived on every read.
  { key: 'clinician_onboarding', phi: false, owner: 'clinician-onboarding', note: 'four inputs + per-item state + gate events + privilege list' },
  // Append-only. Every gate opening carries who signed it, what had cleared and
  // the approved scope: the playbook calls that the credentialing committee
  // decision, so it is a durable row and never a recomputed view.
  { key: 'clinician_onboarding_events', phi: false, owner: 'clinician-onboarding', note: 'append-only: gate openings, verifications, privilege decisions' },
  { key: 'onboarding_records', phi: false, owner: 'onboarding', note: 'per person: inputs, item steps, acknowledgments at a version, files (pointers), training, readiness determinations' },
  { key: 'onboarding_packet_sync_repair', phi: false, owner: 'onboarding', note: 'marker: the one-time sync of onboarding approvals into the welcome packet has run' },
  { key: 'onboarding_custom_dedupe', phi: false, owner: 'onboarding', note: 'marker: hand-added tasks that copy a built-in one were removed once, with what they held moved over' },
  { key: 'onboarding_events', phi: false, owner: 'onboarding', note: 'append-only: steps, returns, filings on her behalf, sign-offs, determinations' },
  { key: 'staff_portal_folders', phi: false, owner: 'staff-portal', note: 'Drive folders the office assigned to roles or people in My GFC: folder id, label, audience' },
  { key: 'staff_paystubs', phi: false, owner: 'staff-portal', note: 'pay stubs imported from the payroll Apps Script: person, pay date, period, gross, net, hours, Drive pointer' },
  { key: 'staff_profiles', phi: false, owner: 'staff-portal', note: 'per staff member: website title, bio, headshot Drive pointer' },
  { key: 'staff_welcome_packets', phi: false, owner: 'staff-portal', note: 'staff welcome packet (non-caregiver roles): profile answers + signature image' },
  { key: 'onboarding_custom_tasks', phi: false, owner: 'onboarding', note: 'tasks an admin or manager added to one person or to a chapter; removed tasks kept with who and when' },
  { key: 'staff_document_sends', phi: false, owner: 'staff-portal', note: 'documents the office sent staff to acknowledge or sign: title, scope, the stored PDF id and its SHA-256; withdrawn sends kept' },
  { key: 'staff_document_signings', phi: false, owner: 'staff-portal', note: 'one row per person who acknowledged or signed a sent document: printed name, time, hashed IP, the filed copy id' },
  { key: 'staff_policy_signings', phi: false, owner: 'staff-portal', note: 'one row per policy a person signed or acknowledged in the app (Code of Conduct, Handbook, HIPAA, manuals): version, method, printed name, time, hashed IP, the filed copy id (2026-11-15)' },
  // Trainings the office added to the library, scoped to roles (2026-11-10).
  { key: 'onboarding_library_trainings', phi: false, owner: 'Onboarding' },
  // What the office rewrote an item's or a training's instructions to say (2026-11-10).
  { key: 'onboarding_instructions', phi: false, owner: 'Onboarding' },
  { key: 'onboarding_item_overrides', phi: false, owner: 'onboarding', note: 'the office edits to built-in tasks: title, phase, order, hidden' },
  { key: 'onboarding_settings', phi: false, owner: 'onboarding', note: 'office switches: whether staff see training check questions' },
  { key: 'onboarding_module_reviews', phi: false, owner: 'onboarding', note: 'per module: manual version reviewed against, confirmed manual sections' },
  { key: 'sop_register', phi: false, owner: 'onboarding', note: 'SOPs by code: who each SOP is for, its procedures and file, retirements, and each code\'s name and owner; the Super Admin\'s choices over the defaults in onboarding/sopRegister.js' },
  { key: 'document_links', phi: false, owner: 'onboarding', note: 'which Drive file each SOP, manual, policy and guide opens; the Super Admin\'s choices over the defaults in onboarding/sources.js' },
  { key: 'onboarding_training_materials', phi: false, owner: 'onboarding', note: 'per module: links and files the office added as training material (Drive ids stay server-side)' },
  { key: 'onboarding_manual_versions', phi: false, owner: 'onboarding', note: 'per manual version: section fingerprints (hashes, never text) and the computed change from the prior version' },
  // The four forms a caregiver signs IN THE APP rather than printing: the
  // background check authorization, the registry attestation, the physical
  // ability acknowledgement and the mandatory reporter acknowledgement. Its
  // own collection rather than a field on the packet row, because that row is
  // read on nearly every caregiver request and four signature images on it is
  // the care-plan signature mistake repeated. Employment data, not patient
  // PHI — and it still never leaves the boundary.
  { key: 'caregiver_attestations', phi: false, owner: 'welcome-packet', note: 'caregiver-signed onboarding forms: body version, elections, signature image' },
  // ---- clinical (Session 4.x) ----
  { key: 'encounter_billing', phi: true, owner: '4.4' },
  // The claim ledger after release (RCM build, 2026-12-04): one row per
  // released visit, with every payer answer appended as an event.
  { key: 'rcm_claims', phi: true, owner: 'rcm', note: 'one row per released claim: uploads, 277CA/835 events, denials, staff work notes' },
  // The 999 / 277CA / 835 files read from Availity, kept whole for audit. An
  // 835 names patients and what was paid for their care.
  { key: 'rcm_files', phi: true, owner: 'rcm', note: 'clearinghouse response files as read: raw text, sha256, what matched' },
  { key: 'rcm_mailbox_credentials', phi: false, owner: 'rcm', note: 'Availity SFTP mailbox sign-in saved by an admin; the password is sealed (AES-256-GCM, secrets key), never stored in the clear' },
  { key: 'rcm_mailbox', phi: false, owner: 'rcm', note: 'Availity mailbox reader state: file names, sizes and outcomes of each run, no file contents' },
  { key: 'prescriptions', phi: true, owner: '4.4' },
  { key: 'clinical_orders', phi: true, owner: '4.4' },
  { key: 'encounter_attestations', phi: true, owner: '4.4' },
  { key: 'encounter_addenda', phi: true, owner: '4.4' },
  // Scope G. Append-only: a revision is a new row, so escalation within one
  // visit stays readable. PHI of the most sensitive kind this app holds.
  { key: 'encounter_risk_assessments', phi: true, owner: '4.12' },
  { key: 'clinical_screenings', phi: true, owner: 'social-work', note: 'PHQ-2/9, GAD-7, SDOH results per encounter' },
  { key: 'appointment_encounters', phi: true, owner: '4.2', note: 'pointers only' },
  { key: 'clinical_code_usage', phi: false, owner: '4.4', note: 'per-clinician code favorites' },
  { key: 'clinical_settings', phi: false, owner: '4.4' },
  // Signed, versioned, expiring protocols (Session 4.8). PHI-bearing: a
  // named-scope protocol lists the clients it covers, and the indications are
  // diagnoses. Versions are immutable, so this collection only ever grows.
  { key: 'standing_orders', phi: true, owner: '4.8', note: 'versions are immutable — a revision is a new row' },
  { key: 'standing_order_executions', phi: true, owner: '4.8', note: 'the audit trail: who acted under whose authority, under which version' },
  { key: 'clinical_results', phi: true, owner: '4.10', note: 'received results: the interpretation, the chart pointer, and who acknowledged it' },
  // Faxes RingRx delivered that nobody has matched to a patient yet (2026-12-04).
  { key: 'inbound_faxes', phi: true, owner: 'ringrx-inbound', note: 'the holding queue: sender, pages, Drive pointer, suggestion, filed or dismissed with who and when' },
  { key: 'clinical_tasks', phi: true, owner: 'tasks', note: 'patient to-dos; seen only by the assignee and the author' },
  // Orders a care coordinator drafts for a clinician to sign (owner, 2026-12-03).
  // Kept apart from clinical_orders so nothing that sends or files an order can see one.
  { key: 'draft_orders', phi: true, owner: 'draft-orders', note: 'prepared orders awaiting a clinician signature; signing places a real clinical_orders row' },
  // The outside practices GFC refers to (owner, 2026-10-12). An address book of
  // other providers: no client id and nothing about who was referred.
  { key: 'referral_providers', phi: false, owner: 'referrals', note: 'saved outside providers: name, practice, specialty, fax, edit history' },
  { key: 'order_templates', phi: false, owner: 'orders', note: 'saved pre-filled orders with no patient in them (home health referral, common labs); retired, never deleted' },
  // Portal P1: the patient-facing copies the portal reads. Patients never read
  // OpenEMR; these are written when a clinician signs, read by the portal.
  { key: 'patient_published_chart', phi: true, owner: 'portal-p1', note: 'one row per client: problems, allergies, meds, vitals, capped history' },
  { key: 'patient_published_appointments', phi: true, owner: 'portal-p2', note: 'one row per client: upcoming and recent clinical visits, copied when staff touch the calendar' },
  { key: 'patient_published_visits', phi: true, owner: 'portal-p1', note: 'one row per signed encounter: visit summary and the signed note' },
  { key: 'requisition_settings', phi: false, owner: '4.10', note: 'the return fax number and label printed on every requisition — org config, not PHI' },
  { key: 'medication_changes', phi: true, owner: 'avs', note: 'append-only: what was started, changed or stopped at reconciliation, with who, when and (when known) the visit' },
  { key: 'after_visit_summary_disclosures', phi: true, owner: 'avs', note: 'append-only: who an after-visit summary was given to, how and when' },
  { key: 'visit_reminders', phi: true, owner: '4.11', note: 'day-before reminders, captured at booking time — carries the visit date and clinician' },
  { key: 'gfc_payer_credentialing', phi: false, owner: '4.4' },
  // A copy of OpenEMR's facility list (id, name, POS, flags), refreshed every
  // time an admin or manager reads it. Clinicians' own OpenEMR logins cannot
  // read facilities (owner, 2026-09-29), so a visit a clinician creates takes
  // its place of service from this copy. Org config, not PHI.
  { key: 'gfc_billable_codes', phi: false, owner: 'ncci-loader', note: 'codes GFC can bill, mirrored by hand from OpenEMR — the NCCI loader\'s code universe' },
  { key: 'openemr_code_catalog', phi: false, owner: 'code-catalog', note: 'CPT4/HCPCS codes as last read from OpenEMR — the app keeps no catalog of its own' },
  // ICD-10 lookups the claim scrub made through OpenEMR's code search (2026-11-04):
  // a code, whether it exists, its description and its more specific siblings.
  // Codes only, never a patient.
  // Every confirmation of an encounter's facts and the level derived from them
  // (AI coding pipeline Phase 3). Append-only audit. Carries quotes from the
  // note, so it is PHI.
  { key: 'em_derivations', phi: true, owner: 'em-derivation', note: 'extracted and confirmed facts, derived and final E/M level, who and when' },
  { key: 'icd10_code_lookups', phi: false, owner: 'claim-scrub', note: 'ICD-10 codes as last looked up in OpenEMR, 30-day cache for the claim scrub' },
  { key: 'openemr_facility_snapshot', phi: false, owner: 'billing-split', note: 'facility id/name/POS as last read by admin or manager — the POS source for clinician-created visits' },
  // NCCI/MUE sign-time bundling check. CMS reference data only — never a
  // patient's own information — so it is deliberately NOT PHI, the same
  // classification as gfc_payer_credentialing. Filtered to the codes GFC
  // actually bills at load time (scripts/load_ncci_tables.js), not the full
  // ~2.7M-row CMS file.
  { key: 'gfc_ncci_ptp_edits', phi: false, owner: 'ncci-mue', note: 'NCCI procedure-to-procedure bundling pairs, filtered to codes GFC bills' },
  { key: 'gfc_ncci_mue', phi: false, owner: 'ncci-mue', note: 'Medically Unlikely Edit unit caps, keyed by code' },
  { key: 'gfc_ncci_source_version', phi: false, owner: 'ncci-mue', note: 'which CMS quarter is loaded, and when — the sign-time staleness guard reads this' },
  // An H&P still being typed. PHI, and deliberately short-lived: filing the
  // note to the chart deletes the draft, so this collection holds only work in
  // progress and never a second copy of a note that already exists in OpenEMR.
  // Arrival / start / end stamps for a visit (Session 4.12, Scope F2). PHI:
  // it says this patient was seen, when, and for how long. Keyed by the
  // APPOINTMENT, because Arrive is pressed at a front door minutes before any
  // encounter exists.
  { key: 'visit_timings', phi: true, owner: '4.12', note: 'one per appointment; arrival/start/end and the time statement' },
  { key: 'clinical_note_drafts', phi: true, owner: '4.9', note: 'one per clinician per patient; a scratch copy until a note\'s first save moves it onto its encounter' },
  { key: 'clinical_note_revisions', phi: true, owner: '2026-09-27', note: 'one row per save of a shared note: editor, time, WHICH sections changed — never the text' },
  // ---- caregiver app (Session 6) ----
  { key: 'caregiver_visit_logs', phi: true, owner: '6' },
  { key: 'caregiver_visit_log_reviews', phi: true, owner: '6' },
  { key: 'escalation_events', phi: true, owner: '6/9' },
  { key: 'escalation_status_events', phi: true, owner: '6/9' },
  { key: 'incident_reports', phi: true, owner: '6' },
  { key: 'incident_events', phi: true, owner: 'care-records 2026-11-09' },
  { key: 'caregiver_broadcasts', phi: false, owner: '6' },
  // My GFC → Announcements: who reviewed which office post (2026-11-10).
  { key: 'staff_announcement_reads', phi: false, owner: 'MyGFC' },
  // ---- scheduling (Session 7) ----
  { key: 'shifts', phi: true, owner: '7' },
  { key: 'shift_requests', phi: true, owner: '7' },
  // A caregiver's ask to move or hand back a shift. PHI: it names the client
  // the visit is for, and carries the caregiver's reason in free text.
  { key: 'shift_change_requests', phi: true, owner: '7' },
  { key: 'caregiver_availability', phi: false, owner: '7' },
  { key: 'planned_hours', phi: false, owner: 'scheduling 12/2026', note: 'contractors\' weekly planned hours, beside availability; pay never reads it' },
  { key: 'time_logs', phi: true, owner: '7', note: 'GPS clock-in at a client address' },
  { key: 'time_log_edits', phi: true, owner: '7' },
  // Time logs the Super Admin removed (owner, 2026-11-25), kept whole with who,
  // when and why. Out of `time_logs` so no payroll reader can count them.
  { key: 'time_logs_removed', phi: true, owner: '7', note: 'removed time logs, kept whole; never paid, never erased' },
  // A manager's or coordinator's request to correct a time log, decided by the
  // Super Admin (2026-11-03). PHI: it names the client the visit was for.
  { key: 'time_log_adjustment_requests', phi: true, owner: '7' },
  // A manager's or coordinator's request to change a pay or bill rate on a
  // user record, decided by the Super Admin (2026-11-03). Not PHI: pay terms.
  { key: 'user_financial_change_requests', phi: false, owner: 'core' },
  // ---- messaging (Session 9) ----
  { key: 'message_threads', phi: true, owner: '9' },
  { key: 'messages', phi: true, owner: '9' },
  // Messages pulled out of the wrong client's thread by the 2026-09-13
  // cross-client leak repair. Tombstoned, never deleted: they are evidence of a
  // PHI exposure and a breach assessment may need to read them back.
  { key: 'quarantined_messages', phi: true, owner: '9', note: 'misfiled messages removed from view by scripts/repair_cross_client_messages.js; retained for breach assessment' },
  { key: 'sms_outbox', phi: true, owner: '9', note: 'Care Team texts the app sends through Quo: the text, the number, waiting / sent / failed' },
  { key: 'sms_events', phi: true, owner: '9', note: 'one row per Quo webhook handled, by message id, so a retry is never recorded twice; no words' },
  { key: 'phone_calls', phi: true, owner: '9', note: 'calls on the office line with a patient or POA, waiting to be documented as a Phone Call note; who, when, how long, Quo summary (owner, 2026-10-19)' },
  { key: 'quo_unmatched', phi: true, owner: '9', note: 'calls and texts on a GFC line from a number on no patient\'s file, kept with the Quo event so they file to the chart once the office says whose number it is (owner, 2026-12-07)' },
  { key: 'quo_unmatched_ignored', phi: false, owner: '9', note: 'numbers the office marked as not a patient; their calls and texts are not kept' },
  { key: 'quo_backfill_last', phi: false, owner: '9', note: 'the last run reading Quo history into charts: when, by whom, counts; no words' },
  { key: 'message_note_filings', phi: true, owner: '9', note: 'each closed day of a patient-facing conversation filed to OpenEMR as a message note: by whom, when, a hash of what was filed; no words (owner, 2026-10-19)' },
  { key: 'deleted_message_threads', phi: true, owner: '9', note: 'threads the super admin deleted, with their messages, who, when and why; kept, never erased' },
  { key: 'deleted_messages', phi: true, owner: '9', note: 'single messages the super admin deleted, with who, when and why; kept, never erased (owner, 2026-10-16)' },
  // ---- notifications + email ----
  { key: 'pending_notifications', phi: true, owner: 'core', note: 'queued email bodies can name a client' },
  { key: 'notification_log', phi: true, owner: 'core' },
  { key: 'notification_settings', phi: false, owner: 'core' },
  { key: 'reminder_settings', phi: false, owner: 'core' },
  { key: 'email_templates', phi: false, owner: 'core' },
  // The admin's edits to the wording of a notice. Sparse: only the fields
  // somebody changed, so "reset to the built-in" is a delete and a built-in
  // is never copied anywhere it can go stale (2026-11-09).
  { key: 'email_copy_overrides', phi: false, owner: 'core' },
  { key: 'announcements', phi: false, owner: 'core' },
  // ---- lab-era, retained (Session 2 strip list keeps the code dormant) ----
  { key: 'projects', phi: false, owner: 'lab', note: 'deactivated tracker' },
  { pattern: /^tasks_/, phi: false, owner: 'lab', note: 'per-project task lists (deactivated tracker)' },
  { key: 'templates', phi: false, owner: 'lab' },
  { key: 'service_reports', phi: true, owner: 'lab', note: 'service-portal reports; may name a client' },
  { key: 'client_documents', phi: true, owner: 'lab/core', note: 'document pointers' },
  { key: 'portal_tickets', phi: true, owner: 'lab' },
  { key: 'portal_submitted_tickets', phi: true, owner: 'lab' },
  { key: 'portal_settings', phi: false, owner: 'lab' },
  { key: 'client_portal_domain', phi: false, owner: 'lab' },
  { key: 'feedback_requests', phi: false, owner: 'lab' },
  { key: 'ticket_polling_config', phi: false, owner: 'lab/hubspot', note: 'dormant HubSpot connector — do not delete' },
  { key: 'hubspot_ticket_config', phi: false, owner: 'lab/hubspot' },
  { key: 'hubspot_stage_mapping', phi: false, owner: 'lab/hubspot' },
  { key: 'changelog', phi: false, owner: 'lab' },
  { key: 'changelog_last_commit_hash', phi: false, owner: 'lab' },
  { pattern: /^migration_/, phi: false, owner: 'core', note: 'one-shot migration markers' }
]);

const findHandler = (key, registry = COLLECTION_REGISTRY) =>
  registry.find(h => (h.key !== undefined ? h.key === key : h.pattern.test(key))) || null;

// Classify every key in the source. Returns { handled, unhandled } — the
// caller refuses to proceed when unhandled is non-empty.
const classifyKeys = (keys, { registry = COLLECTION_REGISTRY, ignore = [] } = {}) => {
  const handled = []; const unhandled = []; const ignored = [];
  for (const key of keys) {
    if (ignore.includes(key)) { ignored.push(key); continue; }
    const h = findHandler(key, registry);
    if (h) handled.push({ key, handler: h }); else unhandled.push(key);
  }
  return { handled, unhandled, ignored };
};

const deepEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const rowCount = (v) => (Array.isArray(v) ? v.length : (v && typeof v === 'object' ? Object.keys(v).length : 1));

class UnhandledCollectionError extends Error {
  constructor(keys) {
    super(`MIGRATION REFUSED: ${keys.length} collection(s) in the source have no handler in COLLECTION_REGISTRY: ${keys.join(', ')}. ` +
      'Add an explicit handler (dataMigration.js) — or pass them in `ignore` to record a deliberate decision to leave them behind. Nothing was copied.');
    this.name = 'UnhandledCollectionError';
    this.keys = keys;
  }
}

// migrateStore(source, target, opts) → report
//   source/target: stores from dataStore.createStore()
//   opts.dryRun    classify + diff, write nothing
//   opts.overwrite replace a differing target value (default: report conflict, leave target)
//   opts.ignore    keys deliberately left behind (recorded in the report)
const migrateStore = async (source, target, opts = {}) => {
  const { dryRun = false, overwrite = false, ignore = [], registry = COLLECTION_REGISTRY, log = () => {} } = opts;
  const keys = await source.list('');
  const { handled, unhandled, ignored } = classifyKeys(keys, { registry, ignore });
  if (unhandled.length) throw new UnhandledCollectionError(unhandled);

  const report = {
    startedAt: new Date().toISOString(), dryRun, sourceAdapter: source.adapter, targetAdapter: target.adapter,
    totalKeys: keys.length, ignored, collections: [], counts: { copied: 0, unchanged: 0, conflicts: 0, auditRowsAppended: 0, auditRowsSkipped: 0 },
    verify: { checked: 0, mismatches: [] }
  };

  for (const { key, handler } of handled) {
    const value = await source.get(key);
    const entry = { key, phi: !!handler.phi, owner: handler.owner, rows: rowCount(value), action: null };
    if (handler.special === 'audit') {
      // Rows go into the audit table; already-present rows are skipped by
      // (timestamp,id) so a re-run appends nothing.
      const rows = Array.isArray(value) ? value : [];
      const day = key.slice(AUDIT_PREFIX.length);
      const existing = await target.readAudit({ since: `${day}T00:00:00.000Z`, until: `${day}T23:59:59.999Z`, limit: 5000 });
      const have = new Set(existing.map(r => `${r.timestamp}|${r.id}`));
      let appended = 0; let skipped = 0;
      for (const row of rows) {
        if (have.has(`${row.timestamp}|${row.id}`)) { skipped++; continue; }
        if (!dryRun) await target.appendAudit(row);
        appended++;
      }
      report.counts.auditRowsAppended += appended; report.counts.auditRowsSkipped += skipped;
      entry.action = appended ? 'appended' : 'unchanged'; entry.appended = appended; entry.skipped = skipped;
      report.collections.push(entry); log(`${entry.action.padEnd(9)} ${key} (${appended} appended, ${skipped} present)`);
      continue;
    }
    const current = await target.get(key);
    if (current !== null && deepEqual(current, value)) {
      entry.action = 'unchanged'; report.counts.unchanged++;
    } else if (current !== null && !overwrite) {
      entry.action = 'conflict'; report.counts.conflicts++;
      entry.targetRows = rowCount(current);
    } else {
      entry.action = current === null ? 'copied' : 'overwritten';
      if (!dryRun) {
        await target.set(key, value);
        // Verify pass: read back and compare, never trust the write.
        const back = await target.get(key);
        report.verify.checked++;
        if (!deepEqual(back, value)) report.verify.mismatches.push(key);
      }
      report.counts.copied++;
    }
    report.collections.push(entry);
    log(`${entry.action.padEnd(9)} ${key} (${entry.rows} rows${entry.phi ? ', PHI' : ''})`);
  }
  report.finishedAt = new Date().toISOString();
  report.ok = report.verify.mismatches.length === 0 && report.counts.conflicts === 0;
  return report;
};

// Compare source and target key by key without writing. Used by the go/no-go
// step of the runbook: every source key must read back identical from the
// target (audit buckets compare by row count).
const verifyStores = async (source, target, { ignore = [] } = {}) => {
  const keys = (await source.list('')).filter(k => !ignore.includes(k));
  const result = { checked: 0, matched: 0, mismatches: [], missing: [] };
  for (const key of keys) {
    result.checked++;
    const a = await source.get(key);
    if (key.startsWith(AUDIT_PREFIX)) {
      const day = key.slice(AUDIT_PREFIX.length);
      const rows = await target.readAudit({ since: `${day}T00:00:00.000Z`, until: `${day}T23:59:59.999Z`, limit: 5000 });
      const want = new Set((Array.isArray(a) ? a : []).map(r => `${r.timestamp}|${r.id}`));
      const have = new Set(rows.map(r => `${r.timestamp}|${r.id}`));
      const absent = [...want].filter(x => !have.has(x));
      if (absent.length) result.mismatches.push({ key, reason: `${absent.length} audit rows absent at target` }); else result.matched++;
      continue;
    }
    const b = await target.get(key);
    if (b === null && a !== null) { result.missing.push(key); continue; }
    if (deepEqual(a, b)) result.matched++; else result.mismatches.push({ key, reason: 'value differs' });
  }
  result.ok = result.mismatches.length === 0 && result.missing.length === 0;
  return result;
};

module.exports = { COLLECTION_REGISTRY, findHandler, classifyKeys, migrateStore, verifyStores, UnhandledCollectionError };
