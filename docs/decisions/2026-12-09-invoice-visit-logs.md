# Home care invoices go out with the client's visit logs (2026-12-09)

Owner: "What is sent to LTC companies, for example, is the invoices and the associated visit logs."

- **On each client's Send row in an approved invoice run there is an Attach Visit Logs tick.** It starts ticked for a carrier and unticked for a family, and it can change until that client is sent (`POST /api/gfc/admin/billing-runs/:id/visit-logs`, `{ clientId, attach }`). It only shows where there is an email to send to.
- **The logs are that client's, for the run's From and To dates**, built by the same builder as the Home Care Oversight period export (`routes/caregiver.js` `buildVisitLogPeriod`, handed to server.js through `exposeVisitLogPeriod`). Same pages, one per log, in the layout sent to LTC insurers.
- **They go as a second PDF in the same email**, after the invoice PDF, and the email says so with the count. View Visit Logs opens that PDF before sending, or for Mark Sent by hand.
- **Ticked with no logs on file stops that client's send** and nothing is marked sent. An insurer told logs are attached and given none denies the claim; untick to send invoices alone.
- The send record and the activity log keep how many logs went (`visitLogs`).
- Verified: `scripts/verify_invoice_visit_logs.js` 30/30 through the real routes, using `scripts/probe/capture_preload.js` (probe-only; captures email with its attachments and seeds TEST visit logs; refuses to load in production). Attachments are opened and read back. 3 mutations caught. `verify_invoice_runs.js` 59/59 (its email-failure check now unticks logs first). Full suite 4891/0.
- **No SOP covers home care invoice runs** (Billing → Invoice runs). Flagged to the owner.
