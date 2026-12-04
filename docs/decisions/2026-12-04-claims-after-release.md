# Claims after release: status, remittances, denials and A/R (2026-12-04)

**Owner:** "I want to be able to run claims and the full RCM in house." Clearinghouse: Availity (GFC is already registered; owner, 2026-12-04). OpenEMR keeps writing the 837P (owner agreed 2026-12-04); the app sends and tracks.

## What this adds
- `x12Responses.js` (pure): reads the 999, 277CA and 835 files Availity returns. Delimiters come from the ISA, money is integer cents, an 837 or a non-X12 file is refused with a reason.
- `rcmLedger.js` (pure): one ledger row per released visit (`rcm_claims`), every payer answer appended as an event, the status DERIVED from events and staff actions, never typed in. Work queue (rejections, denials, reversals, line denials, a release not uploaded in 7 days), A/R aging by days since the visit, Medicare/MA 12-month filing deadline (42 CFR 424.44).
- Routes (all `requireBilling`): `GET /api/gfc/admin/rcm`, `POST /api/gfc/admin/rcm/files`, `POST /api/gfc/admin/rcm/submissions`, `POST /api/gfc/admin/rcm/claims/:id/work`.
- Billing page: a **Payments and A/R** tab.

## Rules that must not be undone
- **The join is OpenEMR's CLM01, `<pid>-<encounter>`.** A claim is matched on the encounter number; two ledger rows on one encounter number is reported as unmatched, never guessed.
- **No ERA, no patient balance.** The patient share is CLP05 from the 835 and nothing else (same rule as `patientBilling.js`).
- **Routine adjustments are not denials:** CO-45, CO-253, CO-59, OA-23 and every PR group code. Anything else on a remittance is shown as denied money with its reason in words and the kind of work it needs.
- **An unknown CARC is shown as its number**, with a pointer to the X12 list. No invented wording.
- **No filing limit is invented** for a payer that is not Medicare or MA; the screen says the limit is not on file.
- **A file is recognised by its SHA-256**, so reading it twice changes nothing. Files are kept whole in `rcm_files` (PHI, registered). The activity log holds counts and actions, never amounts, names or note text.
- **Ledger rows are created on read** from `encounter_billing` rows with a `claimRelease`, so visits released before this change are covered and the release route was not touched.
- **Resend, appeal, write off and reopen need a note.** A batch can be marked uploaded once; a resend is recorded on the claim with a note.

## Not in this change (next)
- Automatic pickup from Availity's SFTP mailbox (`files.availity.com:22`) and automatic upload of OpenEMR's 837 — waits on the mailbox being created in Availity, and on confirming how OpenEMR's Billing Manager hands the 837 to the app.
- Posting to OpenEMR's own ledger: OpenEMR's ERA posting still reads the same 835 file.
- Turning an ERA's patient share into a patient statement.
- Palmetto (Medicare Part B) EDI enrollment through Availity waits on the GFC PTAN.

## Verified
- `test/rcm_ledger.test.js`: 20 tests; 14 mutations each confirmed to fail one.
- `scripts/verify_rcm.js`: 38/38 through the real server over HTTP and the real billing page in Chromium (file chosen in the browser, denial opened, appeal saved, phone width with no sideways scroll, no page errors). CDNs are blocked in the sandbox, so React/Babel came from npm and Tailwind from the v4 browser build.
- Full suite before the UI polish: 4405 tests, 0 failing.
