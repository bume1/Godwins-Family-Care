# Remitly Pay Setup asks for what Remitly needs: name on ID, address, account number

Date: 2026-12-02. Owner-directed: "fix this discrepancy for contractors". Remitly needs the recipient's full name as on their ID, their address and their account number. The Philippines uses no routing number. Pay Setup skipped the account number on purpose, so the office could not add a contractor in Remitly from the app. **This reverses the "no account number is ever stored" rule in `2026-12-02-remitly-pay-method.md`.**

## What changed
- My GFC → Hours & Pay → Pay Setup → How you are paid → Remitly now asks for: full name exactly as on ID (required), home address and city (required; province and postal code optional), and for a **bank deposit** the account number. No routing number is asked for Remitly in any country. A mobile wallet still goes by the mobile number; cash pickup needs no account.
- The account number is sealed with the payroll key like every other bank number (`accountEnc`), only the last four readable. It is never sent back to the contractor's screen.
- The form opens with the saved Remitly details, and a new setup starts from the name and address on their W-8BEN. The account number is never prefilled; it is typed again to change the setup.
- Payroll → Contractor Invoices → Record Remitly Payment shows the recipient details Remitly asks for, each with Copy, and the account number through the existing logged reveal (`POST /api/payroll/admin/people/:userId/reveal`, field `account`, Super Admin only).
- A Remitly setup saved before this change is flagged `needsUpdate`: the My Pay checklist shows How You Are Paid as not done, the admin sees a warning, and approving their invoice names "Remitly details" as missing (`CI_MISSING_PAPERWORK`).

## Must not undo
- No routing number for Remitly.
- The full Remitly account number is stored sealed and shown only through the logged reveal.

## Verified
`test/contractors_abroad.test.js` 7/7 (two Remitly tests rewritten). Full suite 4272 pass, 0 fail.
