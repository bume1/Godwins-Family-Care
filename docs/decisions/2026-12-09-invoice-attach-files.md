# 2026-12-09 — Other documents go with a client's home care invoices

**Asked (owner):** "an option to attach documents. Not just visit logs, especially when invoices are sent to clients vs family."

**Built:** on an approved invoice run, each client's Send row has **Attach Files**. Two ways in:
- a document already on the client's file (accepted or awaiting review, never rejected, only that client's), or
- a PDF, JPG or PNG uploaded for this send only. It is stored with the run and is **not** filed on the client's record.

The files go in the same email as the invoices (and visit logs, if ticked), after them, and the email says "Also attached: …". Carriers and families work the same way; nothing is attached by default.

**Rules, each checked by `scripts/verify_invoice_attachments.js` (36/36, run with `PROBE_DRIVE=1`):**
- Only after Approve, and only until that client is sent. After sending, the list is the record of what went (`attachmentsSent`).
- Up to 10 files and 18 MB per client, so the email stays under Gmail's limit with the PDFs.
- Files are typed by their bytes. The browser never sees a Drive id; files open through the app and each open is audited.
- A file that cannot be read at send time **stops that client's send** and names the file. It was meant to go.
- Activity log: `billing_run_attachment_added`, `_removed`, `_opened`; the send entry carries the count.

**Probe harness:** `capture_preload.js` gained an opt-in in-memory Drive (`PROBE_DRIVE=1`, `/drive/put`, `/drive/fail`). Without the flag nothing changes for the other probes.

**Verified:** 7 mutations each failed the probe (read failure ignored, type sniff dropped, file cap dropped, another client's document allowed, duplicate allowed, upload after sent, files left off the email). Full suite 4891 pass, 0 fail. `verify_invoice_visit_logs.js` 30/30, `verify_invoice_runs.js` 59/59.

**Open:** no SOP covers home care invoice runs (Billing → Invoice runs). Flagged to the owner.

**Render check (follow-up PR):** `scripts/verify_invoice_attachments_render.js` drives the real page in Chromium at 1440px and 390px (26/26). It found two rough spots, both fixed: on desktop the Send row's buttons stretched to the height of the open picker, and the file input showed the browser's bare "Choose File No file chosen". The buttons now sit at the top of the row, and the picker uses a Choose File button with the file name beside it.
