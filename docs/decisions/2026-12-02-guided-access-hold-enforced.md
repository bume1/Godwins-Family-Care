# Guided access: the hold is enforced, and a held hire hears nothing early (2026-12-02)

Found by walking a hybrid clinician's offer end to end in a test copy (four real agreements, every email and screen).

1. **A held Clinical Workspace was held only in the hub.** `req.user` never carried the offer, so `hasModule` and the clinical role ignored `heldModules`; a released-to-My-GFC hire could call every `/api/clinical` route. The request user now carries `offer.heldModules` (nothing else from the offer), and `resolveClinicalRole` returns no role while `clinical` is held, the same as a module the grid removed. Proven over HTTP: `/api/clinical/inbox` 403 while held, 200 after release.
2. **My GFC offered "Clinical Workspace" while it was held.** The profile now answers `clinicalOpen` from `hasModule`, and the link shows only when it is open.
3. **The daily onboarding digest went to a hire whose access was still held**, linking to My GFC she could not open and listing the agreements she was signing. The sweep skips anyone `accessHeld`; it resumes after release.

Tests: `test/held_clinical_link.test.js` (5) and S7c in `test/staff_onboarding_notices.test.js`, each mutation-checked.

## Lines the signer types (same day, owner: "not just sign at the end… dates or other figures")

4. **A new hire with a pending offer could not load their typed lines.** The offer gate allowed the document's file, preview and sign routes but not `/fields`, so the input boxes never appeared and signing would be refused for lines she had no way to fill. `/fields` is now allowed.
5. **A named date was stamped with today's date.** "License Expiration Date: ____" outside a signature block read as the document's own date and would have printed the send date as the licence expiry. Only a plain Date / Dated / Date signed / Effective date is stamped; any other date line is `entry: true`, the office places it, and the signer picks it from a date picker. It is checked as a real calendar date (never shifted by time zone) and written as "June 30, 2027".

Verified in a browser as the new hire: license number, expiration date (date picker) and NPI typed on the side, filled into the preview and the signed copy. Kathryn's four agreements still read 46 lines, all with the right owner.
