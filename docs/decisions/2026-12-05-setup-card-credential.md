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
