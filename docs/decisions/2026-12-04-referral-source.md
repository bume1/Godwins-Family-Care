# Referral source on leads and clients (2026-12-04)

Owner request: "add referral source".

- One `referral` record on a free-assessment lead and on a client: source code (15 fixed choices in `referralSources.js`), the referrer's name where the source has one, an optional credited GFC team member, and an append-only history of who changed it and when.
- The website question "How did you hear about us?" is optional. A family is never held up by a marketing question. A source the list does not offer is refused by name, never dropped. The public form reads the list from the server and restates none of it.
- Convert to Client carries the referral to the client, and the lead's copy then locks (409 `ASSESSMENT_CONVERTED`), so one person has one record of where they came from.
- Edits are `requireEnrollmentManager` (admin, or the Clients module). Reads and the report are enrollment staff. The credited person is checked on the server as an active team member (`REFERRAL_BAD_STAFF`).
- The Referral Sources report counts each person once, from lead to discharge (a converted lead counts on its client), by source, by referrer (names folded for case and punctuation) and by credited team member, with "Enrolled, private pay" beside each credited person. Counts only, no client names.
- Crediting a team member records outreach. It never sets pay. Per-client commission applies only to private pay under the pay sheet; insured patients are never paid for per patient (Anti-Kickback Statute).
- SOP-INT-01 v1.7 (Drive id 1AO8U98wcRRTdtPQlcLHL3o8TcDVe96_gqJY45DVz2P8) adds the steps with Figures 8 to 12; v1.6 moved to Superseded.
- Verified: `test/referral_sources.test.js` (8), full suite green, `scripts/demo/verify_referrals.js` all checks passed on test data in Chromium.
