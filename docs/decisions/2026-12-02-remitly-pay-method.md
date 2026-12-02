# Remitly is a contractor pay method, and always on for contractors abroad

Date: 2026-12-02. Owner-directed: settings had to match the new Remitly and PNC payout flow.

## What changed
- `remitly` is a pay method a contractor picks in My GFC → Hours & Pay → Pay Setup → "How you are paid". It stores how they receive it (bank deposit, mobile wallet, cash pickup), country, bank or wallet name, mobile number and name on ID. **No account numbers are stored**; those live in Remitly.
- Employees cannot pick Remitly (409 `REMITLY_CONTRACTORS_ONLY`).
- Payroll → Settings → "Contractors outside the U.S." lists Remitly as always on. Wise and International wire stay optional checkboxes. An empty list no longer errors; it saves as Remitly only.
- U.S. contractors choose direct deposit (paid through PNC) or paper check. Wise was removed from the U.S. options.
- The Wise payout path refuses a Remitly payee and says to send in Remitly and record the receipt number.
- Admin screens (pay-to line, payment sheet, method labels) show Remitly and International wire details.

## Must not undo
- No account or wallet number for Remitly is ever stored in the app.
- The pay method is set by the contractor. The office picks Remitly or PNC per invoice when recording the payment.
