# RingRx clinical line calls and texts reach the chart; Connect Quo

Date: 2026-12-07 · Owner request: "how can we make sure ring rx # included?"

## What changed
- **The RingRx clinical line, (770) 275-8990, files to patient charts.** RingRx posts each text (`sms` callback) and each finished call (`cdr` callback) to `/api/webhooks/ringrx/sms` and `/cdr`. `ringrxComms.js` turns each into a Quo-shaped event with an id prefixed `ringrx:`, and the existing Quo filing path does the rest: the same matching, the same unmatched-number card, the same dedupe. Missed calls (`bill_duration` 0) chart as missed. Internal extension calls are ignored.
- **Each source files only for its own lines** (`linesFor(evt)`): a RingRx event only for the clinical line, a Quo event only for the Main and 346 lines. A RingRx event claiming a Quo line is ignored, and a Quo event naming the clinical number is `other_line`.
- **Auth** is the same RingRx webhook secret the inbound fax path uses (`inboundFax.verifyWebhook`: Basic user `ringrx`, or the header). Nothing is filed without it.
- **Connect RingRx calls and texts** (admin): creates or updates the `sms` and `cdr` callbacks pointing at the app and binds the `sms` callback to the clinical number. A number already bound to another callback is left alone and reported. `/healthz/ringrx-calls` reports the state (no PHI).
- **Connect Quo** (admin): the live `/healthz/quo-webhook` check found no Quo webhook pointing at the app, which explains calls and texts not saving. `listWebhooks` now reads every Quo user's list, and the button creates any missing webhook per kind for the lines missing it and stores its signing key (`quo_webhook_keys`), which the webhook route accepts alongside the env secrets.
- The admin card shows both connection states, labels clinical-line numbers "RingRx clinical line", and "Last event from Quo" became "Last call or text received".

## Limits
- RingRx exposes no call or text history to the app, so the clinical line files from the time it is connected forward. Quo backfill is unchanged.
- RingRx calls carry no transcript or summary.

## Verified
`test/ringrx_calls_texts.test.js` (16 tests through the real routes); four existing guards repointed to `linesFor(evt)` and the two new webhook routes added to the orphan-route allow-list with a reason; full suite with only the two failures already on main; `scripts/verify_quo_unmatched_render.js` 34/34 in Chromium at desktop and phone. SOP-OPS-02 v1.1.
