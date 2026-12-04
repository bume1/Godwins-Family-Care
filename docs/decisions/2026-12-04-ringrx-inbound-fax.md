# Incoming faxes land in a holding queue (RingRx)

Date: 2026-12-04 · Branch: claude/ringrx-inbound-fax (stacked on claude/ringrx-fax)

## What changed
- RingRx posts each received fax (raw PDF) to `POST /api/webhooks/ringrx/fax`. The fax is stored privately in Drive ("GFC Inbound Faxes") and listed under **Inbox → Incoming Faxes** in the clinical workspace.
- The desk files a fax to a patient and order, or dismisses it with a reason. Filing goes through the same `receiveClinicalResult` path an attached result already uses, so the order moves to resulted, the result lands in the Results inbox and the chart filing is unchanged.
- The app reads a GFC order reference or a Quest requisition number out of the PDF text and offers it as a **suggested** match. Nothing is filed automatically.

## Rules that must not be undone
- **Webhook auth is a shared secret.** `RINGRX_WEBHOOK_SECRET` (at least 24 characters) lives only in the server env (`/opt/gfc/app.env`). RingRx sends it as Basic auth (user `ringrx`) or the `X-GFC-Webhook-Secret` header. No secret set → 503, never an open door. Wrong secret → 401. The secret is never stored or logged.
- **Dedupe.** Key is `ringrx:<id>`, else `sha256:<file hash>`. A repeat post answers 200 `duplicate:true` and writes nothing.
- **A storage failure still records the fax**, marked not stored. **Fetch from RingRx** (`ringrx.getFaxPdf`) recovers the PDF later. A missed-callback sweep is **not built**; Fetch is the backstop.
- **Fax desk scope:** anyone who documents clinically and is not roster-scoped. A scoped clinician gets 403 `FAX_DESK_ROSTER_ONLY`, because an unfiled fax has no patient yet and could be anyone's.
- **A reference that belongs to another patient is refused** (`resolveInboundOrder`), never filed quietly.
- **Dismiss needs a reason.** The audit row records that it was dismissed, not the reason text.
- **Connect RingRx** (admin only, on the Incoming Faxes tab) creates or refreshes the fax callback and binds it to the free fax line. A line already bound to some other callback is skipped, never taken over.

## Verified
- `test/inbound_fax.test.js` 17 tests, 13/13 mutations caught.
- `scripts/verify_inbound_fax.js` 41/41 through the real routes (fake RingRx, in-memory Drive).
- `scripts/verify_inbound_fax_render.js` 19/19 in Chromium, phone width included.
- Full suite 4430 pass, 0 fail. Two pinned guards repointed, not deleted (`patient_clinical_read`, `clinical_workspace_412`).

## Still open
- One live test fax, once `RINGRX_API_TOKEN` and `RINGRX_WEBHOOK_SECRET` are on the server and Connect has been pressed. RingRx's exact response shapes are read defensively until that run confirms them.
