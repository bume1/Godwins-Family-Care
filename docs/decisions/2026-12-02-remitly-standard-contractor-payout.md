# Remitly is the standard contractor payout; Wise stays optional

Date: 2026-12-02 · Owner: "add remitly that simply clicks to the remitly site for login, then we can add a receipt # once paid" and "wise cost too much so not pressed for it for now." Amends `2026-12-02-apploye-hours-and-wise-payouts.md`.

## What changed
- An approved contractor invoice shows **Open Remitly** (new tab, Remitly sign-in page) and a **Remitly receipt #** field. **Record Remitly Payment** marks it paid with `paidVia: 'remitly'` and the receipt in `paymentConfirmation`. The same box records PNC, wire or check (`CONTRACTOR_PAY_METHODS`); any other method is refused (`CI_PAY_METHOD`). Remitly has no API, so the app never moves money for this path.
- Paid invoices of any method stay on the admin list for 30 days, showing method, receipt, date and who recorded it.
- Wise is dormant: its buttons show only once a Wise token is connected (`wiseConnected` on the admin list), and the Wise card says it is optional and not in use. All Wise code and its guards are unchanged.
- The tab is now **Connections**.
- Building invoices from Apploye now emails each contractor (`contractor_invoice_built`, no amounts) to check their days in My GFC before the office approves.

## Must not undo
- A refused pay (no receipt, bad method, not approved) pays nothing and tells nobody.
- An invoice with a live Wise transfer still cannot be marked paid another way.

## Verified
`test/apploye_wise_payouts.test.js` 12/12, including the Remitly path end to end. Full suite: only the three date-dependent `bulk_shift_edit` tests fail, same as main. The Remitly sign-in URL could not be opened from the sandbox (Remitly blocks it); it is one constant, `REMITLY_URL`.
