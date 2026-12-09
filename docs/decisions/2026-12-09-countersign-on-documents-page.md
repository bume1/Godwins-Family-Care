# Countersign offers from Documents to Sign (2026-12-09)

Owner, 2026-12-09: "it doesnt work appropriately. look at this list. I dont
have option to countersign here, I have to countersign in onboarding."

## What was wrong

- Admin Hub > Documents to Sign listed each offer agreement as "1 of 1 done"
  the moment the hire signed, even though GFC had not countersigned. It read as
  finished when it was not.
- The "Waiting for GFC to countersign" queue skipped offer agreements on
  purpose (`countersignOwed` left out any send with `offer: true`), so the only
  place to countersign an offer was the offer card in Staff Onboarding.
- An offer sent to a person who is no longer on staff (a removed test account)
  still listed, as "0 of 0 done", with nobody able to act on it.

## What changed

- `GET /api/my/admin/countersign` also returns `offers`: each person whose
  offer is fully signed and still has agreements with GFC lines waiting. The
  queue shows one row per offer ("<name>: offer and agreements", the agreement
  titles, who GFC's lines are for) with a Countersign button. It posts to the
  offer's own route, `POST /api/onboarding/admin/people/:userId/offer/countersign`,
  so the Documents page and the offer card cannot disagree and the offer record
  (`offer.docs[].countersignedAt`) is updated the same way.
- Each send in the office list now carries `offer`, `gfcSigns` and
  `countersignedAt`. An offer agreement the hire has signed but GFC has not
  reads "Signed · GFC to countersign"; once countersigned it reads
  "Fully executed <date>".
- A one-person send whose person is no longer on staff is not listed. The send
  row and any signed copy stay in the store.
- After a countersign from the queue, the list below reloads so the pills
  change at once.

Release of access stays on the offer card in Staff Onboarding; the success
message says so.

## Verified

- `scripts/verify_offer_flow.js` 115/115 (8 new checks). Three mutations each
  caught: offers dropped from the queue, the orphan filter removed, and the
  `offer` flag dropped from the send view.
- `scripts/verify_countersign_queue_render.js` (new) drives Admin Hub in a real
  browser on test data: 11/11, desktop and phone, including drawing the
  signature and the pills changing to "Fully executed".
- `scripts/verify_signing_lines.js` 27/27; full suite 4892 pass, 0 fail.
