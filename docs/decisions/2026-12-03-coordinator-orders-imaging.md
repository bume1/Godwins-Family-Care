# Care coordinators work orders through; imaging goes to an imaging centre

Date: 2026-12-03. Owner-directed (Dr. Eldeeb's coordination role, and coordinators using the clinical workspace).

## What changed
- **A coordinator works an order through and never decides it.** New capability `orderCoordination` (coordinator only). They fax (records the send), schedule, update the destination and file an incoming result. Placing, cancelling, prescribing and reviewing a result stay with the licensed clinician. `canCancelOrder` is its own predicate and the `/status` route asks it, so a coordinator never sees Cancel Order. An internal hand-off is the colleague's to accept and never a coordinator's to work.
- The `/sent`, `/scheduled`, result-filing routes use `requireClinicalDocumenter`; `/status` stays behind `requireClinicalWrite`.
- **Imaging carries its own destination** (`order.imaging`: facility name, fax, phone, `facilityPending`). It can be placed before the centre is known, exactly as a referral can before its agency is known. Nothing can be faxed while it is pending, and "Add Imaging Centre" uses the same destination editor.
- **Imaging has a scheduled state** (`ordered → sent → scheduled → resulted`). Scheduling takes a date and an optional time and can be repeated to reschedule. A re-fax never knocks a scheduled order back to sent. A lab still has no scheduled state.
- **RingRx is the default fax channel** for sends and the default inbound route for results. Doximity text is gone from the clinical page.
- **Ask Prescriber.** Someone who cannot enter a prescription but can manage to-dos (a coordinator) gets an "Ask Prescriber" form on Prescriptions. It creates an `rx_request` to-do assigned to the iPrescribe licence holder and says so when none is set.
- The order detail no longer prints the raw pending flag; fax and phone numbers, dates and times are formatted.

## Verified
- `test/coordinator_orders_imaging.test.js` (10 tests), with mutation checks: cancel opened to coordinators, reschedule blocked, default channel reverted.
- `scripts/verify_coordinator_orders_render.js`: renders the real clinical page in Chromium as a coordinator, an RN and a provider. 19/19 checks, with screenshots.
- Existing order, referral and result tests repointed and passing. Full-suite failures are only in the document and signing files that fail on main too.
