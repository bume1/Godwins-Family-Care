# Insurance on the client page, and requisitions that wait for a signature (2026-12-08)

Owner-reported from a live patient file. Two groups of fixes in one PR.

## Client page and chart header
- **Payer / insurance panel** printed `[object Object]` for every nested block (Medicare, Medicaid, commercial, LTC) and the card list. It now reads its labels from `public/intake-fields.js`, groups by block, shows the cards on file as a table, and flags a Medicare number that is not in MBI format. The intake is the current answer; the payer summary fills in for an older record.
- **Files panel** read only the old intake link, so "Insurance card: —" showed while accepted cards sat under Documents. The Files lines now read the Documents card's own load (`onState`), list every non-rejected upload of that kind, and fall back to the old link.
- **Opening a document** downloaded it. Two causes: rows carried over from older uploads were typed by file name (an extensionless phone photo was `application/octet-stream`), and the page opened a bare blob URL in a new tab. `serveStoredDocument` now types by the bytes first, and the page previews images and PDFs in place (`DocPreviewHost`), with Open in New Tab and Download beside it.
- **"MBI" is earned.** `insuranceEligibility.patientIdentifiers()` returns the MBI only for a number in CMS's format; anything else is shown under the payer's own name (an Advantage plan number typed into the Medicare box reads "<plan> ID"). Used by the chart header, the requisition stamp and the DME SWO beneficiary line.

## Requisitions
- **An unsigned order prints no e-signature.** `orderReq.orderSignature()` says an order is signed when its visit has a signed attestation (Sign & Submit or Sign Orders), when it was added after signing (the addendum is its signature), or when it was executed under a standing order. Otherwise the sheet reads "NOT SIGNED. Awaiting the signature of …". A caller that passes nothing is treated as unsigned.
- **An unsigned order is not sent.** `POST …/sent` and `POST …/fax` refuse with `ORDER_NOT_SIGNED` (internal referrals excepted, they are never faxed). The chart hides Mark Faxed and Send by RingRx while unsigned and says why on the order.
- **Address.** `client.address || intake.address` picked an empty `{}` and printed a dash. `orderReq.patientAddressLine()` takes the first address with content, then the intake's one-line address, then the chart's FHIR demographics.
- **Payer line.** The MBI row appears only with a real MBI; the primary payer prints with "Member ID …".
- **Editing the sheet while unsigned.** `PUT /api/clinical/orders/:orderId/sheet` lets the ordering clinician change the notes (and a referral's reason and clinical summary) until the order is signed or sent. Each change is kept in `sheetEdits`. The order detail shows the sheet notes, which it never displayed before.

Verified: unit tests (new `test/payer_identifiers_display.test.js`, additions to `test/order_requisitions.test.js`), and two real-app browser runs on TEST data: `scripts/demo/verify_insurance_display.js` (29/29) and `scripts/demo/verify_requisition_signature.js` (21/21). Full suite: one failure, `clinical_redesign` "Inbox, Results and the visit checklist open the right chart section", which fails on main too.
