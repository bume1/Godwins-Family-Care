# Every agreement signed up front, in the offer (2026-12-02)

**Owner:** "we need all agreements shown for signatures upfront before they ever get into training area ... The 4 agreements need to be presented and the app offer document signer revised to reflect."

## The gap
The offer flow (2026-11-19) carried ONE PDF. A clinician with an offer letter, an employment agreement, an NDA and (hybrid) an exam contract either got one bundled PDF, which completed only the offer item and left the exam contract item (E.2.01) open, or got the rest later as ordinary documents, after the gate had opened onto onboarding and training.

## What changed
- **An offer is one or more documents.** `user.offer.docs = [{ sendId, itemId, title, signedAt }]`, in signing order. `sendId`/`itemId` stay the offer item's document, so an offer sent before this change (no `docs`) reads exactly as before (`SO.docsOf`).
- **The gate holds until the last one is signed.** `signedState` marks one document; the offer turns `signed` only when every document is. `pathAllowedWhilePending` opens every document of the offer and nothing else. The office is told once, at the end. Signing any but the last returns `next: '/offer'`.
- **Each document says which checklist item it completes:** `offer` (the chapter's offer item), `contract` (a hybrid clinician's E.2.01, `CONTRACT_ITEM_BY_CHAPTER`), or none (signed with the offer and filed to their Documents). Refused: two documents on one item, no offer-item document, a `contract` document for a chapter without one.
- **The office form** (New Hire and Send New Version) takes several PDFs, each with its title and checklist item, reordered by drag (the house rule: no arrows on every row). The route still accepts the original single `file`.
- **The offer page** lists every document with its own Review and Sign, marks each as signed, and opens the welcome packet only after the last. Decline is offered only before any document is signed.
- A new version withdraws every unsigned document of the old one; a decline withdraws every unsigned document.

## Proof
`scripts/verify_offer_flow.js` (81/81): a hybrid clinician gets one email, opens all four while gated, is held at the gate after each of the first three, reads signed only after the fourth, with C.5.01 and E.2.01 both signed and four copies in her Documents, and the office told once. Unit tests in `test/staff_offers.test.js`.
