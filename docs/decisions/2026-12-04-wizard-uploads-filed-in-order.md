# Every client and patient wizard upload files to one place, in upload order (2026-12-04)

**Owner ask.** "Uploads via ALL app wizards should file to the right location, in order of upload." Builds on the intake-wizard fix in the same PR (`2026-12-04-intake-upload-fix.md`).

**What was wrong.** One client's files were spread over five Drive roots, named kind-first (`insuranceCard_slug_1764862...`), and three wizards still reported success when Drive refused the file:
- Record release scan (portal and no-login link): went to one shared "GFC Provider ROI Uploads" folder holding every client's releases; a Drive failure still marked the release signed. The file never appeared on the client's record.
- Offline onboarding packet: a separate "GFC Offline Intake Packets" folder, best-effort; when Drive was down the client was created and the scans were gone. Only Drive links were kept.
- Paper consent scan: same packet folder, best-effort; the consent was recorded as signed with no copy on file, and the patient's "Paper copy" link pointed at a private Drive file.

**Locked in.**
- `clientDocumentFiling.js` is the one rule: `GFC Client Documents / <client> / <section> / <YYYY-MM-DD HHMMSS> - <what it is> - <original name>`, Eastern time, sections 01 ID and Insurance · 02 Consents and Legal · 03 Medical Records · 04 Results and Orders · 05 Visit Documents · 06 Other. `googledrive.uploadClientDocumentFile` takes a descriptor `{ kind, label, fileName, at }`; a test fails on any raw-name call.
- Every client/patient upload uses it: Documents tab, intake wizard, no-login link, staff "File a scan", clinical scan, order files, result patient copies, release scans, offline packet, paper consent scans.
- Three new filed-record kinds, `scope: 'RECORD'`: `recordRelease`, `signedConsentScan`, `intakePacket`. Never chased, never "missing"; listed on the checklist once a file exists; client upload doors refuse them (staff may file them).
- The release scan, the offline packet and the paper consent scan are stored FIRST. A Drive failure answers 502 and records nothing (no event, no "signed", no client created). Packet scans are typed by their bytes.
- Every file list shows files oldest first, with the time as well as the date on the staff screen.
- Boot migration (`legacyFileMigration.js`, idempotent by `legacyUrl`) puts older packet links and paper-consent scan links on the document list as office-filed records.
- Patient side: the paper-consent "Paper copy" link opens the app copy once the office shares it (never the private Drive link); a scanned release no longer shows twice. A paper signing date entered as a bare date is stored as noon Eastern; it read back as the day before.

**Not changed.** Generated release PDFs (the online form) still also go to the ROI folder for the legacy sync. Caregiver welcome-packet uploads are staff records, not client/patient, and already use their own per-caregiver store. The lab-era `/api/client-documents/:slug/upload` is untouched.

**Verified.** `test/wizard_upload_filing.test.js` (7, two mutations caught), 3 existing tests repointed, `scripts/verify_wizard_uploads.js` 30/30 through the real app, `scripts/verify_intake_upload.js` 14/14, full suite 4531/0. Screens rendered in Chromium (`scripts/demo/sop_wizard_uploads.js`), shots in `docs/sop-screens/wizard-uploads-2026-12-04/`.
