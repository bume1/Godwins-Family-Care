# The iPrescribe fill check (owner, 2026-12-03)

**Ask.** Dr. Eldeeb (care coordinator) supports medication reconciliation until a
consultant pharmacist joins. He has view access to iPrescribe so he can see what
was sent and confirm it is correct and reached the pharmacy.

**What was built.**
- `rxTransmission.applyFillCheck`: on a prescription marked "Sent in iPrescribe",
  a checker records `correct` or `problem` (a reason from `FILL_PROBLEMS` and a
  required note). The prescriber of record, and only they, records `resolved`
  with a note saying what they did; a resolved one goes back to be checked.
  Every entry is kept in `fillCheckHistory`, stamped with who and when.
- New capability `rxFillCheck` for provider, RN and coordinator. It is not
  prescribing: the coordinator still cannot prescribe.
- `POST /api/clinical/prescriptions/:rxId/fill-check` (care-team scoped,
  `requireClinicalDocumenter`, so a coordinator reaches it).
- Clinical inbox: `rx_to_check` (sent and unchecked, or resolved and awaiting a
  re-check) is shown to care coordinators only, so it is not routine work put in
  front of the prescriber; `rx_fill_problem` waits on the prescriber by name.
- The fill check shows under every sent prescription on the visit and on the
  chart's Medications tab, and opens inline from the inbox with the sent fields.
- Rough spot fixed on the way: an inline panel on an inbox row (Send in
  iPrescribe, Complete Referral, and now the fill check) was squeezed into the
  row on desktop because the row was `sm:flex-nowrap`. The row now wraps while
  a panel is open.

**The app still never reads iPrescribe.** As with "Sent", the check is a person
recording what they saw.

**Verified.** `test/rx_fill_check.test.js` (9). `scripts/demo/sop_iprescribe_fill_check.js`
drives the real app in Chromium as the coordinator and the prescriber: check,
report a problem, refused resolve by the coordinator (403), prescriber resolves,
coordinator re-checks, inbox clears, phone width. 17 of 17. Full suite 4341, 0 failing.
