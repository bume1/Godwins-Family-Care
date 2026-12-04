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

## The Availity mailbox is read automatically (owner, 2026-12-04: "the billing piece needs to be automated"; insurance checks stay manual for now)
- **Claims go out from OpenEMR.** OpenEMR 8.4 can upload each 837 to Availity by SFTP from its X12 partner record (`x12_sftp_*` fields, the `auto_sftp_claims_to_x12_partner` global, the X12_SFTP background service). **It cannot read the answers back**: the receive service exists only on OpenEMR's master branch, not 8.4.
- **The app reads the answers.** `rcmMailbox.js` checks Availity's mailbox every 30 minutes (`files.availity.com:22`, folder `ReceiveFiles` unless set) and reads every 999, 277CA and 835 into the ledger through the **same** reader a hand upload uses (`ingestRcmFile` in `server.js`). Writes to the ledger are serialised, so a check and an upload cannot overwrite each other.
- Settings: `AVAILITY_SFTP_USER`, `AVAILITY_SFTP_PASSWORD` (required), `AVAILITY_SFTP_HOST`, `AVAILITY_SFTP_PORT`, `AVAILITY_SFTP_RECEIVE_DIR`, `AVAILITY_SFTP_POLL_MINUTES` (minimum 5), `AVAILITY_SFTP_ENABLED=false` to switch off. Nothing runs until the two required values are set.
- Billing sees a **Availity Mailbox** card (last check, what was read, Check Now) and a red alert for any rejected 999 until someone marks it handled with a note.
- Billing staff (admin and managers) get a **PHI-free email** (counts only) when a file is rejected, when new claims need work, and once when the mailbox stops answering (not on every failed check).

## Rules for the mailbox that must not be undone
- **It never deletes, renames or uploads on Availity.** A build test reads the source for those calls.
- **A file is remembered by name, size and date**, and the ledger also knows it by its contents, so a re-download changes nothing.
- **A file that failed to download is not remembered**, so the next check tries again. A file that is not a response file is remembered with the reason, so it is not fetched forever.
- **The password never appears** in a status, log line, error or screen. Files over 5 MB are never downloaded; at most 200 per check.

## Not in this change (next)
- Availity's paid EDI plan (Plan 250, $35/month) is needed for Medicare and UHC batch claims and ERAs. Owner decision.
- Creating the FTP mailbox in Availity, confirming its receive folder name, and setting the two secrets on the server.
- Setting Availity as the X12 partner in OpenEMR with SFTP and turning on automatic sending.
- ERA enrollment per payer; Palmetto (Medicare Part B) EDI enrollment, which waits on the GFC PTAN.
- Posting to OpenEMR's own ledger, and turning an ERA's patient share into a patient statement.

## Verified
- `test/rcm_ledger.test.js`: 20 tests; 14 mutations each confirmed to fail one.
- `test/rcm_mailbox.test.js`: 10 tests; 9 mutations on `rcmMailbox.js` each confirmed to fail one.
- `scripts/verify_rcm.js`: 64/64 through the real server over HTTP, a real SFTP server standing in for Availity (nothing deleted on it, nothing read twice, a rotated password reported with its fix and emailed once), and the real billing page in Chromium (Check Now, the rejected-file alert, Mark Handled, phone width, no page errors).
- Full suite: 4415 tests, 0 failing. `test/insurance_eligibility.test.js` test 12 was repointed: the probe script is exempt from the "no X12 in the app" scan, and a new check confirms none of the claims code reads 270/271 eligibility files.

## The mailbox sign-in is saved from the billing screen (2026-12-04, later)

Availity's FTP mailbox for GFC exists: user `godwinsfc_edi`, created under Manage Your FTP Mailbox on Plan 250. The password was typed by the owner and never passed through chat. Getting it into the server's environment would mean someone editing `/opt/gfc/app.env` over SSH every 90 days, because **Availity expires mailbox passwords every 90 days**. So:

- **The Super Admin saves the sign-in on Billing, Payments and A/R** (`PUT /api/gfc/admin/rcm/mailbox/credentials`, `requireAdmin`). The password is sealed with the secrets key (the OpenEMR token key), stored in `rcm_mailbox_credentials`, never returned, never logged. The response folder is `ReceiveFiles`, confirmed from Availity's own help pages.
- **Server environment wins** when it carries both a user and a password, so a box set up by hand is never overridden from a screen.
- **Saving runs a check at once**, so a mistyped password shows now. A refused sign-in says the password may have expired.
- **The schedule no longer needs a restart**: the timer always runs and each tick asks whether a sign-in exists.
- **Expiry:** the screen shows the date. Billing is emailed once, 14 days before, keyed to the save date so a new password re-arms it. A password set on the server has no known date, so nothing is claimed about it.
- The same password must also go into OpenEMR's Availity X12 partner, which sends the claims. The warning email says so.

Verified: `test/rcm_mailbox.test.js` 15/15, `scripts/verify_rcm.js` 79/79 against a real SFTP server (section I covers this, plus the form in Chromium), full suite 4419/0.
