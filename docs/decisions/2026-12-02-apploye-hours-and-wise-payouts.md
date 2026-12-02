# Apploye hours become contractor invoices; approved invoices pay through Wise

Date: 2026-12-02 · Owner request: integrate Apploye (upgraded to Elite + API access) with contractor invoicing, and pay contractors by U.S. direct deposit and internationally through an API, Wise vs Remitly.

## What was built
- `apploye.js`: read-only Apploye client (`X-APPLOYE-API-KEY`, `/v1/members/`, `/v1/members/{id}/payment_settings/`, `/v1/time_activity_reports/`). Ranges cut into 31-day windows, 429 honored with Retry-After, reports requested in America/New_York. Nothing writes to Apploye.
- Payroll → Contractors → **Build From Apploye**: one invoice per linked contractor, one line per tracked day, at the hourly rate in the GFC pay setup. Apploye's own rate is shown as a warning when it differs, never paid. Days already on a non-rejected invoice are skipped, so a rebuild cannot double-bill and a sent-back invoice frees its days. The invoice then goes through the existing Approve / Send Back / pay steps.
- Payroll → **Apploye & Wise** tab: connect each service (key or token stored server-side, only the last four shown), link contractors whose Apploye email differs from their GFC email.
- `wisePayouts.js`: Wise Business payouts. **Prepare** builds the quote, recipient and an UNFUNDED transfer and shows the fee; **Send** funds it from the balance after a browser confirm that names amount and payee, with the server re-checking `confirmTotalCents`. `customerTransactionId` is stored before the transfer call, so a retry cannot create a second transfer. Super Admin (or payroll in full) only; no job or automation calls either step (build-enforced in the test).
- U.S. direct deposit pays by ACH through Wise (`aba` recipient, needs legal name and mailing address); contractors abroad are paid to their Wise email. International wire and paper check stay manual with Mark Paid.
- Paid Wise invoices stay on the admin list for 30 days (or while a problem shows) so Check Wise Status still works after Send.

## Why Wise, not Remitly
Remitly has no public payouts API, so the app could only ever record a manual send. Wise Business has one, pays U.S. bank accounts by ACH and accounts abroad, and lets a U.S. business profile fund a transfer from its balance through the API.

## Must not undo
- Two clicks, never one, and never a job. Prepare moves no money.
- The GFC pay-setup rate is the contract rate; Apploye's rate is advisory.
- Nothing is written to Apploye.

## Verified
`test/apploye_wise_payouts.test.js` (11 tests, mutation-checked); `scripts/demo/sop_apploye_wise.js` drives the real pages end to end on test data and produced the SOP screenshots. Not proven from the sandbox: a live Apploye key or Wise token (none issued yet).

## Open for the owner
Generate the Apploye REST key (Apploye → API & MCP) and a Wise API token, paste both in Payroll → Apploye & Wise; remove any Wise payment approval rules that would hold API transfers; keep a USD balance. The two current Apploye members signed up with personal Gmail addresses and need linking unless their GFC emails match.
