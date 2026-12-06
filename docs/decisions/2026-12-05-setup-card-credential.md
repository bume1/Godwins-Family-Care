# Setup card read the credential from the wrong place (2026-12-05)

The clinician "account not fully set up" card on My Day checked `req.user.prescriberCredential`.
`req.user` never carries that field (or `protocolNumber`), so every provider was told their
credential was missing, even with NP or MD on file. The status route now reads both off the
stored user before building the checks. Found while setting up the TEST Provider.

## Also in this PR (found during the recorded walkthrough)
- The clinician calendar no longer shows "OpenEMR provider directory unavailable (EMR ACL, §15 open item)". That was build text; the fallback provider list still works and the API still reports `degraded`.
- A visit under Today's Digest > Coming Up opens the calendar on that visit's own date (`open.date`), not the current week.
- More Records: the "not run against a live OpenEMR" banner (build text) is removed. A 401 on one section while another answered is reported as a missing permission ("The app is not permitted to read this section from OpenEMR"), not "sign-in expired". ACL and not-routed wording made plain. Which sections stay is Bianca's open decision.
- Bianca chose to keep all five More Records sections. The app now requests user/Immunization.read, Device.read, Media.read and QuestionnaireResponse.read (60 scopes). The OAuth client may not hold them; if the status probe shows them missing after re-sign-in, a successor client must be registered and enabled (it can also carry the two B1 insurance scopes already requested ahead).

## Note opened from a booked visit (walkthrough fix, Dec 5 2026)

- Opening Document Visit from a calendar appointment now reads that appointment and pre-fills the note: a telehealth booking sets Mode to Telehealth, any other known location sets Location. The booking wins over the patient's usual location; both stay editable. Visit type is not pre-filled because the booking stores no type key.
- The New Encounter header shows the appointment's date, not today's.
- While a chart is loading, the patient banner says "Loading…" instead of "No identifiers on file" and "Allergies unknown", which are statements about the record it has not yet read.

## Visit dates and the Visits list (walkthrough fix, Dec 6 2026)

- OpenEMR's FHIR encounter date is clinic wall time labelled "+00:00". The app read it as UTC, so a Dec 7 visit showed as Dec 6. `summarizeEncounter` now drops that label so the date reads as written (every chart, timeline and pre-visit read goes through it).
- A future visit stays under Upcoming once its note is started; before, it moved to Past and Upcoming said "Nothing scheduled".
- Removed the build text "Book the next visit — it goes straight onto the OpenEMR calendar."

## Walkthrough text and stepper fixes (Dec 6 2026)

Found while recording the Vinings H&P as the TEST Provider:
- The step rail said "Orders & Rx: done" and "Sign: done" on an unsigned note. Orders & Rx is optional and shows no status; Sign reads "ready" when nothing blocks it and "signed" once signed.
- Build and setup text is admin-only now: the OpenEMR encounter number and billing note in the encounter header, the Quest Quanum instruction on the lab form, the Visit Documents footnote, and the code-search source notice (the server sends it only to an admin). The draft banner reads "Saved."; the risk card reads "None recorded."; the order message drops "(transmission is manual)".
- Record Order was greyed with no reason when no diagnosis chip was picked; it now says "pick one or more".
- A code picked as "I10." shows as I10 straight away (the server already stored it that way).
- "Quest patient service centre" reads "center".

## A TEST patient's prescription stays with TEST staff (Dec 6 2026)

Recording a TEST Rx as the TEST Provider made Bethel Godwins (the practice iPrescribe licence holder) the prescriber of record, under her real NPI, and emailed her that a prescription was waiting. For a TEST patient the prescriber of record is now the TEST staff member entering it, or a Super Admin testing; a real licence holder is never used (`testRecords.testLicenseHolder`, applied to entry and to the Rx form). An NP still needs a protocol number on their user record to prescribe, TEST staff included. Also: the Rx schedule footnote is admin-only, and the Refills box selects its "0" on focus so typing replaces it.

## Signing step text (Dec 6 2026)

Found signing the TEST Vinings note. The signed banner, billing status, addendum label, portal card and sign response no longer explain themselves to clinicians. The AI-drafted banner on Visit Facts shows only until the facts are confirmed, and its instruction line is admin-only. The minutes confirmed in Visit Facts now fill the Sign card's total-time box. A message from one step clears when the clinician moves to another, so a refused fax no longer sits under the Sign card. Lab and imaging rows on the encounter read "Lab · Routine". The prior-authorization tick box lost its commentary.
The RingRx send panel now shows only where the fax goes; Visit Documents reads "None." when nothing is asked; visit and prescription dates read as "Dec 7, 2026".

## Results screens text (Dec 6 2026)
Removed staff-facing instructions from Attach Result, key values, Lab Trends and the results table footer (key-values note kept for admins only). Lab statuses Submitted and Collected now show as words. The patient column reads Discussed with Patient.
