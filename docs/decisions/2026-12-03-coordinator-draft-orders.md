# Clinical Care Coordinator: draft orders, Rx requests, prepared MedRec, results shared

**Date:** 2026-12-03 · **Owner direction:** Dr. Eldeeb is the Clinical Care Coordinator. He places draft orders that a clinician signs, enters prescription orders, supports MedRec in the interim, may share a result with the patient once a clinician has reviewed it, and is assigned clinical tasks through the workspace. He cannot sign a note or give clinical advice. Builds on PR #395 (orders and imaging worked through by a coordinator).

## What was built

- **Draft orders (`draftOrders.js`, collection `draft_orders`, PHI).** A draft is not an order. It lives in its own collection, so the requisition, Mark as Faxed, the overdue list, result matching, OpenEMR's `procedure_order` and the patient portal cannot see it. Lifecycle: `awaiting_signature → signed`, or `returned` (reason required) → edited and resubmitted, or `withdrawn`. Only the preparer edits or withdraws.
- **Signing places it through the same order route a clinician uses** (`placeOrderHandler`, invoked under the signer's own session, idempotency key `draft:<id>`). Every rule that route enforces (visit diagnoses, the CMS written-order elements, the NPI, 42 CFR 424.507, referral scope) is checked against the signer at signing. The signer becomes the ordering clinician of record and the coordinator is recorded as who prepared it. With no visit named, the order goes on an orders-only visit that closes with the signature. The clinician may edit before signing (history reads `edited_and_signed`).
- **Who may sign (`clinicalRoles.canSignDraftOrder`):** someone who could place that same order on their own authority. A provider for a lab, imaging or equipment order; for a referral, whoever `canRefer` allows for that destination. Never under a standing order. The sign-off list on the page also requires a 10-digit NPI, because an ordering clinician without one cannot be named on a requisition. That also keeps office admins (who resolve to provider) off the list.
- **No pre-picked signer when the care team has more than one.** The browser check found the form silently defaulting to whoever sorted first alphabetically, which sent the draft to the covering provider rather than the patient's own. The form now pre-picks only when exactly one care-team clinician can sign; otherwise the coordinator chooses.
- **Prescriptions:** the coordinator enters an Rx only as a request (`rxRequest`) that the prescriber sends in iPrescribe. Both Rx entry routes are `requireClinicalDocumenter` + `requireRxEntry`. "Ask Prescriber" stays available to him as well (`canAsk` now includes the coordinator). `rxTransmission.js` and the per-prescription routes were not touched.
- **MedRec (`medRecPrepare`):** he prepares the reconciliation (`client.medRecPrepared`); nothing is written to OpenEMR until an RN or a provider confirms it with "Confirm And Save To OpenEMR". The inbox shows a prepared reconciliation to the RN or provider, not to him.
- **Results shared with the patient (`resultShare`):** recorded per result (who, when, phone / video / in person / portal message, optional note) only after the result has been acknowledged by a clinician. The form says "No clinical advice: refer questions about their care to their provider." A new Results column shows it.
- **Inbox:** `draft_order_to_sign` (actionable only for the named signer; others see who it waits on), `draft_order_returned` (to the preparer, with the reason). The signer gets a PHI-free email.
- **Impersonation:** `POST /api/clinical/draft-orders/:id/sign` is in `BLOCKED_WHILE_ACTING_AS`.

## Must not undo

- A draft never enters `clinical_orders`. Build-enforced: the sign route contains no `db.set('clinical_orders'` and goes through `invokeHandler(placeOrderHandler, { user: req.user`.
- Authority keys (`idempotencyKey`, `standingOrderId`, `afterSigning`, `enrollmentAcknowledgment`) are stripped from a draft. Who places it and under what authority is decided by the signer.
- The order and orders-only handlers stay inline in their `app.post(...)` registrations; tests slice route bodies by that string.

## Verification

- `test/draft_orders.test.js` (12 tests). Mutations caught: the stripped-keys list, the preparer check, the return reason, already-signed, `edited_and_signed`, the inbox `mine &&`, and the final `can(ORDER_DIRECT)` in `canSignDraftOrder`. **One survived and is a behavioural no-op:** the `LICENSED_CLINICAL_ROLES` check in `canSignDraftOrder`, because `canRefer` and `ORDER_DIRECT` already exclude the coordinator. It stays as defense in depth.
- Existing tests repointed, not deleted: care_coordinator (Rx routes), clinical_redesign (Results headers), clinical_roles (draft routes are not encounter-anchored, by design), coordinator_orders_imaging (canAsk), orders_only_visit (helper extracted).
- `scripts/verify_draft_orders.js` 81/81 over real HTTP; `scripts/verify_draft_orders_render.js` 29/29 driving the real `/clinical` page in Chromium as coordinator and clinician (draft, return, resubmit, sign, MedRec prepare and confirm, result share); `scripts/verify_coordinator_orders_render.js` 25/25. Full suite 4,353 pass, 0 fail.
- Not proven from the sandbox: the live OpenEMR write at signing (stubbed transport, which records that every call ran under the clinician's sign-in).
