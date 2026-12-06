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
