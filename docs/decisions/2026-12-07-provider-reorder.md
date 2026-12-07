# Reorder: copy a past order into a new one (2026-12-07)

**Asked by:** the owner, 2026-12-07: "can we copy orders? ... so providers only can resend previous orders", then "that providers and coordinators see!"

## What was built
- A **Reorder** button on an order's detail (lab, imaging, procedure, referral, DME).
- **A provider** (anyone with `orderDirect`) gets the New Order form filled in from the old order, on a visit they choose, and places and signs it as usual.
- **A care coordinator** (`draftOrder`) gets the Draft Orders form filled in the same way. It waits for the clinician they pick to sign it. Nothing is sent until then.
- **Everyone else** (RN, LCSW, LMSW, read-only) gets no button, and `GET /api/clinical/orders/:orderId/as-reorder` answers 403 `REORDER_NOT_PERMITTED`.
- The new order stores `reorderOf: { orderId, orderReference }`, and its detail reads "Reorder of GFC-ORD-…". A coordinator's draft carries it through signing.

## Rules that must not be undone
- **A reorder is a new order, checked like any other.** The route only builds a form body (`orderReorder.reorderPayload`). The copy goes through the same placement or draft route, so diagnosis, scope, SWO and 424.507 checks all run again. No server path creates an order from a copy.
- **What is copied is the request, never its history.** Sends, results, status, requisition numbers, collection, prior-auth numbers, the face-to-face date and the DME order date are left out on purpose. The F2F date and order date belong to the new encounter.
- **Diagnoses come with it** as `addDiagnoses` (code and description from the source visit), so a draft visit without them can add them. On a signed visit they are dropped, because a signed visit can use only the diagnoses it was signed with.
- `reorderOf` is recorded only for an order of **the same patient** with a safe id. Anything else is ignored rather than refused, because it is a label, not a permission.
- It is separate from Save as Template (#447). A template removes the patient; a reorder is the same patient again.

## Verified
- `test/order_reorder.test.js` (10 tests). Four mutations were each confirmed to fail it: the reorderOf stamp disabled, a coordinator given 'place', the F2F date copied, and the served `reorderMode` dropped. One guard passed under mutation at first and was tightened.
- `scripts/verify_reorder_render.js`: **22/22** through the real server and page in Chromium. A provider reorders and places it. A coordinator reorders into a draft and the provider signs it. An RN gets no button and the route refuses.
- Two existing guards were repointed, not removed: the NewOrderPanel signature, and a fax literal in the new test.
- **Pre-existing on main, not this change:** `clinical_redesign.test.js` "Inbox, Results and the visit checklist open the right chart section" fails on `main` at 3025886 too.
