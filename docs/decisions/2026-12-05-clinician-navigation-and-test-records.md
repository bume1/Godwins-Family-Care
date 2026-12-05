# Clinician navigation and test records (2026-12-05)

Owner: a new NP's training failed because she could not find her way around the
clinical workspace, and there was no test patient on the live app to record
the care loop with.

## Navigation
- **Calendar** (the `schedule` view) moved from the Work group to the main list,
  third after My Day and Patients, and onto the phone bar. Messages moved off
  the phone bar into More (still in the sidebar on a laptop).
- **Chart tabs follow a visit**: Overview, Visits, Orders, Meds & Rx, Results,
  then Problems, Allergies, Care Plan, Documents, Timeline, Messages, More Records.
  "Medications" is now "Meds & Rx" because prescriptions live there;
  "Rest of Record" is "More Records". Keys are unchanged, so links still land.
- **Quick actions on every chart** under the patient's name: Order Lab or Imaging,
  Refer, Prescribe or Refill, Results (and Draft an Order for a care coordinator).
  Each is drawn from the served capabilities and goes to the one tab that does it.
- Order type, priority and urgency drop-downs read in Title Case.

## Test records (`testRecords.js`)
A record whose name starts with `TEST ` in capitals, or that carries
`isTestRecord: true`, is a test record. A test patient:
- is never emailed (the `recipientMayBeEmailed` choke point, family/POA included)
  or texted (`quoSms.textsOn`, `phoneLogin.mayTextNotices`);
- has orders faxed by RingRx only to GFC's own fax line (the requisition return
  fax, or `RINGRX_OWN_FAX`), refused `TEST_PATIENT_FAX` otherwise, before RingRx
  is called;
- can only be marked No Charge at billing (`TEST_PATIENT_NO_BILLING`).
Everything else works as normal, so the walk-through shows the real screens.
The chart banner shows a "Test Patient" pill.

## "Your account is not fully set up yet" (`clinicianSetup.js`)
`/api/clinical/status` now serves `mySetup`: the clinician's role, NPI (provider,
LCSW), credential and protocol (provider; protocol for NP/PA), OpenEMR provider
link, their own OpenEMR sign-in, and how many patients are on their care team
(scoped viewers only). My Day shows a card listing each item and who fixes it,
only while something is missing. Each check asks the same rule the routes
enforce; nothing new is enforced. Rendered by `scripts/verify_clinician_nav_render.js`.
