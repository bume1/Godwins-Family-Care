# The app faxes an order's requisition through RingRx

**Date:** 2026-12-04 · **Owner direction:** 2026-11-30 (RingRx replaces Doximity, and the app should send rather than only record that someone sent)

## What changed

- `ringrx.js` is the one module that talks to RingRx. It is **inert until three settings are in the server environment** (`/opt/gfc/app.env`):
  - `RINGRX_BASE_URL`, the GFC portal host, which must be https.
  - `RINGRX_API_TOKEN`
  - `RINGRX_API_SECRET`. This goes straight into the env file, never into chat, email or docs.
  - `status()` names every missing setting and never a value. The boot log prints it, and `/api/clinical/status` serves `ringrxFax {configured, reason}` without the secret.
- Auth is `POST /auth/token` with `{token, secret}`. `expires_in` is an **absolute Unix time in seconds**, not a duration; the token lasts 5 minutes and is asked for again 30 seconds early. A 401 on a call drops the token and tries once more.
- The fax itself is `POST /voicemails/fax`, multipart, with:
  - `faxfiles[]`
  - `called_number` (`1` plus ten digits)
  - `cover=true`
  - the cover-page fields
- **`POST /api/clinical/orders/:orderId/fax`** has the same gate as Mark Faxed: a clinical documenter who can coordinate this order. In order, it:
  1. refuses if RingRx is not connected (503);
  2. refuses a Quest lab (`ORDER_QUEST_NO_FAX`; Quanum prints its own requisition);
  3. refuses an internal referral or a pending agency, through the same `requisitionRefusal` the requisition route uses;
  4. validates the send with the same `applySend` the recorded send uses;
  5. builds the requisition PDF;
  6. faxes it;
  7. **only after RingRx accepts it**, files the chart copy, stamps the requisition and appends the send row with `channel: 'ringrx'`, `sentByApp: true` and RingRx's message id and status.

  A refused or unreachable fax records nothing and says so.
- **The fax goes where the order says.** An order carrying a destination (imaging centre, referral practice, DME supplier) is faxed to that number, and a number in the request body is ignored. To change it, use Update Destination, which keeps its own history. A lab sent to a non-Quest lab has no destination fields, so its lab name and fax number are typed on the form.
- **The cover page carries no PHI.** It has the recipient's name, our name and number, and the subject `GFC order GFC-ORD-…`. The order reference is how a returned result finds its order. A test fails if a client name, date of birth or diagnosis reaches the `sendFax` call.
- **`POST /api/clinical/orders/:orderId/fax-status`** reads the newest app-sent fax back from RingRx (`GET /voicemails/{id}`). It stores the status, retry count and history **as RingRx wrote them**, never mapped to a meaning the app cannot observe.
- On the order, **Send by RingRx** (or **Resend by RingRx**) appears beside Mark Faxed only when the server says RingRx is connected. It never appears for a Quest lab or while the agency is pending. The send row says "sent by the app, RingRx says …" and offers **Check Delivery**. Mark Faxed stays, for a fax sent outside the app or another channel.
- The requisition build was split into `renderOrderRequisition` and `fileAndStampRequisition`, so the faxed document is the same one the requisition route serves and files.

## Not done, and why

- **Inbound faxes.** RingRx can call a webhook when a fax arrives, but an unmatched inbound result needs a patient before it can be filed, so it needs a holding queue for faxes nobody has matched yet. That is its own piece.
- **What only a live test fax settles:** the send response's id field and the status words RingRx uses. Both are read defensively today (`pickId`, `pickStatus`). One test fax on the live account, after the key is in the env file, confirms them.

## Verified

- `test/ringrx_fax.test.js`, 13 tests.
- `scripts/verify_ringrx_fax.js` runs **27/27** over real HTTP against a local RingRx double. It covers the send, delivery check, a refused fax recording nothing, a resend, three refusals before anything is faxed, a typed lab number, the audit trail, the secret never stored, and not connected without the key.
- `scripts/verify_lab_orders_render.js` adds the RingRx screens in Chromium. It covers the form, the send, Check Delivery, the lab form, never for Quest, and absent when not connected. It also now restates the page's palette as a v4 theme, because the local Tailwind copy is v4 and ignores `tailwind.config`. The live page loads v3 and was never affected.
- 12 of 12 break-the-rule mutations caught. Two survived the first pass and the assertions were tightened.
- Three existing guards were repointed at `requisitionRefusal`, not deleted.
- Full suite 4,413 pass, 0 fail.
