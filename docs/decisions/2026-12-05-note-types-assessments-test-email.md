# Note types, assessments and test-patient email (2026-12-05)

Owner-directed on 2026-12-05 ("yes!" to all five note fixes plus the assessment forms, and "I want to see real emails").

## What changed
- **Phone Call / Care Management** now asks who was on the call, the call note, the care management activity done, CCM consent (optional), and minutes. These are separate required fields because a CCM month is billed on them.
- **Nursing Visit (RN)** (`rn_nursing_visit`) is a new type: a nursing SOAP note (reason, subjective, med rec, vitals in person, nursing assessment, interventions, education, coordination, follow-up, minutes). Its template is the whole note (`wholeNote`), so no second chief complaint, exam, assessment or plan is added. The RN signs as author, and nothing bills until a provider adds an addendum.
- **Care Coordination Note** (`cc_coordination`) is a new type. It is phone-only and **never billed**, and its author signs it closed. That includes a care coordinator, the one exception to "a coordinator prepares, a clinician signs". A service code on it is refused (`SIGN_NON_BILLABLE_HAS_CODES`). The sign route now admits `requireClinicalDocumenter`; `evaluateEncounterSignature` decides what each role may sign.
- **Minutes**: a non-blank minutes field must hold a number from 1 to 600 (`SIGN_CONTACT_MINUTES`).
- **AWV** asks an opioid prescription review and SUD screen (required). **New Patient** offers advance care planning.
- **Screenings & Assessments**: Mini-Cog, STEADI, Katz ADL, Lawton IADL, Braden and MNA-SF were added. For lower-is-worse scores (`positiveUpTo`), the page says so. Mini-Cog, PHQ and STEADI satisfy the AWV's matching sections.
- **Call to note**: "Document this call" fills in the participants and the phone system's minutes.

## Test-patient email (supersedes "never emailed")
A TEST patient, or family on one, may be emailed only at a **plus address of an active Super Admin's own email** (`testRecords.testEmailAllowed`), for example `owner+vinings@…`. That mail lands in the admin's inbox, so the loop can be watched and no real person ever receives a test patient's mail. Texts and billing stay blocked.

## Verified
- Full suite passes, with updated guards in appointment_types, billing_submit, care_coordinator, claim_scrub, ncci_bundling, note_lifecycle, social_work, soap_notes, bug_sweep_0929 and test_records.
- `scripts/verify_note_types_1205_render.js` passes 17/17 in Chromium, and `verify_soap_note_render.js` passes 23/23.

## Addendum: test inbox setting
The Super Admin login is on the GFC domain, while the owner's chosen test inbox is her personal Gmail. `TEST_EMAIL_INBOXES` (server env, comma-separated) names extra inboxes whose plus addresses a test patient may be emailed at. It is read from the environment so no personal address sits in the code. The untagged inbox itself is still refused.

## Addendum: disclaimers are Super Admin only (owner, 2026-12-05)
"Not clinical advice" lines and the "Locks the note with your name and the time" footer are shown only to the Super Admin (`AdminOnly` in clinical.html). Owner: too risky in any other view. Any future disclaimer-style line goes inside `AdminOnly`.

## Addendum: one care management note (owner, 2026-12-05)
The separate Care Coordination note type is removed. Calling a home health agency, a pharmacy or family about the plan is CCM work, so it is written on **Phone Call / Care Management** (`pc_phone_ccm`), which an RN, LCSW, LMSW or care coordinator may now document. A coordinator signs it closed and it does not queue to billing as a visit (`apptTypes.signsUnbilled`).
Whether the minutes count toward CCM time is decided by who did the work: `clinicalRoles.ccmMinutesCount` is true for a licensed clinical role or a coordinator, and false for anyone marked **Works from outside the United States** on Edit User (`worksOutsideUs`). CMS CCM FAQ (citing 42 CFR 411.9): CCM cannot be billed when provided by individuals located outside the US. At signing the record stores `ccmMinutes { minutes, counts, reason, byId }`, which the monthly roll-up will read.
