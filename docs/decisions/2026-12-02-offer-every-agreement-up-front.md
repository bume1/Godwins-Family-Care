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

## Follow-ups the same day (owner)
- **"Why do employment and NDA get none?"** Because the checklist had nowhere to put them. Now:
  - **An item can carry more than one document.** The offer letter and the employment agreement both go on "Offer letter and employment agreement" (`st.document` plus `st.alsoDocuments`). Each signed copy files to the item, and her step is recorded only when the last one is signed (`completeOnboardingTasks`). The item panel lists every document.
  - **Every W-2 checklist has a signed NDA item** (owner chose all W-2 staff): A.5.05, B.5.04, C.5.08 (E reuses it), F.5.08 (G reuses it), "Confidentiality, non-disclosure and non-solicitation agreement", Executive Director executes, then the new hire signs. Offer role `nda` (`NDA_ITEM_BY_CHAPTER`). Not on D (contractor: confidentiality is in the contractor agreement), R1 or H. **Staff already working now show this item open**; the office attaches their NDA to it with Attach Document.
- The office form guesses each row's item from the file name (employment → offer item, NDA/confidentiality → NDA item, IME/examination → exam contract), and the office can change it.

- **Schedule 1 (legacy patients), only for providers who bring a panel** (owner: "not all providers have legacy patients"). New Setup switch `legacyPatients`, "Brings legacy patients (Schedule 1)", on the clinician (C, E) and contractor (D) setups. When on, item **C.5.09** (C and E) or **D.4.05** (D), "Legacy patient list", appears: the provider downloads the blank spreadsheet (`public/templates/gfc-schedule-1-legacy-patients.xlsx`, no patient data), fills it in, uploads it on the item within fourteen days of the start date, and the Executive Director verifies it. Off, it never shows. Schedule 1 itself stays in the offer's Compensation Addendum. The title avoids "schedule": a D-chapter guard forbids scheduling items for contractors.

## Proof
`scripts/verify_offer_flow.js` (82/82): a hybrid clinician gets one email, opens all four while gated, is held at the gate after each of the first three, reads signed only after the fourth, C.5.01 is not done on the offer alone and is done once the employment agreement is signed, with C.5.01, C.5.08 and E.2.01 all signed and four copies in her Documents, and the office told once. Unit tests in `test/staff_offers.test.js`.
