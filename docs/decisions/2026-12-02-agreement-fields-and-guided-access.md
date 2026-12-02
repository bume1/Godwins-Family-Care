# Agreement fields, countersignature, and guided access (2026-12-02)

Owner-directed (Bianca, 2026-12-02), after the up-front offer signer (#374).

## What the audit found
The signer only appended a signature record page. Every line inside the
agreements stayed blank: the hire's own Signature and Date lines, GFC's
countersignature lines, the offer letter's top date, and the Schedule 1
acknowledgment.

## What changed
- `onboarding/agreementFields.js` reads each PDF (pdfjs-dist 4.10.38, pinned)
  and finds every signature, name, title and date line, then assigns an owner:
  `hire`, `office`, `send` (dated when sent), `later` (Schedule 1 acknowledgment,
  done with checklist item C.5.09), `skip`, or `unknown`.
- **The send is refused while any line is `unknown`** (`OFFER_FIELDS_UNASSIGNED`).
  The New Hire form shows "Check Lines" per file so the office can set an owner.
- `send` lines are stamped before upload, so the sha256 covers the dated copy.
- The hire's signature, printed name and date go onto their own lines in the
  signed copy, and the record page lists which lines were filled.
- **Countersign**: only the named office signatory (name match) can countersign.
  It stamps GFC's lines on the hire's signed copy, adds a Countersignature Record
  page, and files a "Fully executed" copy beside the signed one.
- **Guided access**: signing no longer opens the app. On final signature the
  offer gets `releasePending` and `heldModules`; `accessHeld()` gates login and
  `hasModule()` returns false for held modules. An admin, manager or coordinator
  (never the person themself) releases all or some modules; the first release
  emails "Your Godwins Family Care access is ready". People already signed before
  this change are unaffected.
- The offer email is formal ("Dear", "Sincerely,"): it formally offers the
  agreements, asks for a thorough review, invites questions, and explains that
  My GFC opens once the office releases access.

## Verified
12 new tests; `scripts/verify_offer_flow.js` 107/107; full suite 4209 pass,
3 failing that fail on main too (caregiver/client batch email tests).
Detection checked on Kathryn Strickland's four real agreements.
