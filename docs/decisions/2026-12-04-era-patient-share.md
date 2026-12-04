# Patient share after insurance, drafted from the 835 (2026-12-04)

Owner-directed (Bianca, Dec 4 2026). When a payment report (835) is read, from upload or the Availity mailbox, the app drafts a "Your share after insurance" statement for each matched claim where the patient owes something.

Must not undo:
- The amount is the latest 835's CLP05 (patient responsibility). PR adjustments split it into Deductible / Coinsurance / Copay lines only when they add up to CLP05; otherwise one line. CO/OA/PI adjustments never bill the patient.
- A statement is always a DRAFT. Billing reviews and sends it; nothing reaches the patient or emails them while it is a draft.
- A fixed copay already billed for the same visit (open or paid) is credited, capped at the share. Any copay above the share is reported as overbilled.
- QMB patients are never billed (`cost_share` is a cost-sharing kind for the QMB rule); a QMB draft is voided.
- A reversal (CLP02 22), a zero share or QMB voids a draft. A statement already SENT or PAID is never rewritten; it is flagged `shareChangedAfterSend` for billing.
- Re-reading the same 835 creates no duplicate.

Verified: test/era_patient_share.test.js (16 tests, 8 of 8 mutations caught), verify_rcm 87/87, full suite 4546/0.
