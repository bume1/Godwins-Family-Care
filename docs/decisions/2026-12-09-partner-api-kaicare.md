# Partner API: KaiCare reads only the patients we switch on (2026-12-09)

**Owner decision (Dec 9 2026):** KaiCare gets no OpenEMR login. OpenEMR limits a login by kind of data, not by patient, so any OpenEMR account would see every chart. The app now serves a read-only partner API instead.

## What is locked in
- **Off by default.** A patient reaches a partner only after the Super Admin shares them (Admin Hub > Partner Sharing). Turning sharing off keeps the history of when it was on.
- **Test lock.** While on (the default), only patients whose name starts "TEST " can be shared, and the server refuses others (`PARTNER_TEST_ONLY`). Lifting it is a separate, logged action.
- **One key per partner, shown once.** Only its SHA-256 is stored. Replace stops the old key immediately; Revoke ends access.
- **A patient not shared answers 404**, exactly like one that does not exist, so a partner never learns who else GFC serves.
- **Minimum necessary.** Identity, coverage (MBI, member ids), coded diagnoses from SIGNED visits, problems, medications, allergies, vitals, visit dates and upcoming visits. Never notes, documents, SSN digits, rates or OpenEMR ids (`partnerApi.NEVER_SENT`, test-enforced).
- **Reads only what the app holds** (published chart copies, app-held health, encounter records). Nothing calls OpenEMR; no system login was added (Session 5.2 rule).
- `/api/partner` is a PHI prefix: every call is in the durable audit log, plus `partner_*` activity rows. 120 requests a minute per partner.

## Routes
- Partner (API key, `Authorization: Bearer gfcp_...`), HL7 FHIR R4 (`application/fhir+json`, `partnerFhir.js`): `GET /api/partner/fhir/R4/metadata` (CapabilityStatement, no key), `GET .../Patient[?_id=]`, `GET .../Patient/:id`, `GET .../Patient/:id/$everything`, and `GET .../{Coverage|Condition|MedicationStatement|AllergyIntolerance|Observation|Encounter|Appointment}?patient=:id`.
- Super Admin: `GET /api/admin/partners`, `POST|DELETE /api/admin/partners/:partnerId/key`, `PUT /api/admin/partners/:partnerId/settings`, `PUT /api/admin/partners/:partnerId/patients/:clientId`

## Verified
`test/partner_api.test.js` (7 tests, 5 mutations each caught), full suite 4900/0, `scripts/demo/verify_partner_sharing.js` 15/15 in Chromium.

## Update, same day: KaiCare logins, managed from CCM (owner)

- **Management moved to CCM > Partner Access** (Super Admin only). The Admin Hub page was removed so there is one place: the key, the patients KaiCare supports, the test lock, KaiCare's logins, and an activity log (who read which patient, through the key or a login).
- **A partner login is its own account type** (`role: 'partner'`, `partnerId`). It lands on `/partner` and sees the same shared list and the same record the API key sees, built by the same function. Two-step sign-in is required.
- **An allow-list in `authenticateToken` refuses every other route** for a partner login (`partnerApi.PARTNER_LOGIN_ROUTES`), so it has no clinical workspace, no patient search and no emergency access, and every refusal is logged. It is deliberately not a case manager or clinician login: those can search the whole roster through emergency access.
- Turning a login off signs it out at once. No OpenEMR account is ever issued to a partner.
- Verified: `test/partner_api.test.js` 12/12, full suite 4904/0, `scripts/demo/verify_partner_sharing.js` 26/26 in Chromium with TEST data.
- Open: emergency access becoming approval-only (an admin, manager or care coordinator grants it) is a separate change.

## FHIR R4 (Bianca, same day)

The key API answers in standard HL7 FHIR R4, so KaiCare can read it with any FHIR client.
- Patient (US Core profile), Coverage (MBI under `http://hl7.org/fhir/sid/us-mbi`, payer type on SOPT), Condition (ICD-10-CM from signed visits as encounter diagnoses, the problem list as problem-list items), MedicationStatement, AllergyIntolerance, Observation (vital signs on LOINC), Encounter, Appointment.
- Results are `searchset` Bundles with a `fullUrl` per entry. Errors are OperationOutcome: 401 without a valid key, 404 for a patient that is not shared (identical to one that does not exist). A type search naming an unshared patient returns an empty Bundle.
- The partner login page still reads the same record through `/api/partner-portal`, so the key and the login cannot disagree about who or what is shared.
- Read-only. Writing CCM visit results back waits on KaiCare's spec (fields, format, frequency).
