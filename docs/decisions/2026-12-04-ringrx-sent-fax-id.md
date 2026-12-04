# RingRx: a sent fax is tracked by its `_id`, found by listing its folder

**Date:** 2026-12-04 · **Found by:** the first live test faxes on GFC's RingRx account.

## What was wrong
Sending worked, but the app stored no RingRx id for the send, so **Check Delivery could never work**. The integration had guessed at the reply shape. The live account showed:

- The send reply (`POST /voicemails/fax`) carries the new message's id as **`_id`** (32 hex characters) and no `id`. `pickId` never looked at `_id`.
- **RingRx has no read-by-id route.** `GET /voicemails/{id}` answers 404 "Route not found" for both sent and received messages, so the old `getFax` could never have worked even with the right id.
- A sent fax moves from `message_folder=outbox` to `sent`. `GET /voicemails?message_folder=sent` lists it with that same value as `id`, and its `status` and `history` (submitted, then "fax message downloaded"). The unfiltered list returns the inbox only, and the `folder=` parameter is ignored.

## What changed
- `pickId` reads `_id` after `id`.
- `getFax` lists `outbox`, then `sent`, then `failed`, and matches the id (`id` or `_id`). It never calls the read-by-id route. A fax in none of them is `RINGRX_FAX_NOT_FOUND`; a list RingRx refuses is `RINGRX_STATUS_FAILED`. The status is still stored as RingRx wrote it.

## Must not undo
- Do not go back to `GET /voicemails/{id}`. It does not exist on RingRx.
- Do not drop the folder parameter: without it the list is the inbox and a sent fax is never found.

## Verified
4 new tests using the live reply shapes; both fixes mutation-checked (removing `_id`, or listing only `outbox`, each fails a test); full suite green. The folder lookup was run live against the account and found the test fax with status `sent`.

## Open
Sends made before this change carry no id and cannot be checked. Only the 2026-12-04 test faxes are affected.

## Also: the fax queue refreshes while open
Inbound faxes reached the app on the first live test (webhook bound, PDFs stored and readable), but a queue left open from before they arrived still read "No faxes are waiting" until a reload. `IncomingFaxes` now checks again every 60 seconds and when the window regains focus, and clears both on unmount.
