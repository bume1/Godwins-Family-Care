# Intake wizard uploads land in the reviewed document store (2026-12-04)

**Problem.** `POST /api/gfc/intake/upload` wrote to `client.intakeUploads`, a field nothing reads, and answered success even when Drive failed. Staff never saw those files and the client believed they were sent.

**Locked in.**
- The intake route now calls the same handler as `POST /api/gfc/documents/upload` (`handleClientDocumentUpload`), so a wizard file lands in `client_document_uploads` with its kind, `received`, and goes through review, notifications and OpenEMR filing like any other upload. No kind named means `otherDocument`.
- A Drive failure answers 502 and writes nothing. Nothing writes `intakeUploads` any more.
- The wizard asks "What are you sending?" (insurance card, photo ID, advance directive, POA/guardianship, prior records, something else). A sent file is shown as sent, with no remove button.
- Boot migration `migrateIntakeUploads` (idempotent by stored name) carries old rows with a Drive link across as `otherDocument`; a row that never reached Drive opens one request per client ("A file you sent during sign-up") so the client is asked again, once.

**Not done here (handed to the "Fix patient journey handoffs in the app" thread):** the other wizards' uploads, and upload ordering across every client/patient wizard.

**Verified.** `test/intake_upload.test.js` (6), `test/document_exchange.test.js` repointed, `scripts/verify_intake_upload.js` 14/14 through the real app with Drive stubbed, full suite 0 failing.
