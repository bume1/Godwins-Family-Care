# 2026-12-04 — Every OpenEMR user connects their own sign-in from My Profile

**Owner direction (Bianca, 2026-12-04):** "we need individual trails." Every person whose app actions reach OpenEMR uses their own OpenEMR account, never a shared one. Coordinators get a limited OpenEMR account so booking, orders and Submit to Billing are recorded under their own name; they still never work inside OpenEMR itself.

## What changed
- **My GFC → My Profile → "Your OpenEMR sign-in" has a Connect OpenEMR button.** It starts the same per-user authorization_code + PKCE sign-in the chart and billing screens use (`GET /api/emr/connect?return=account`), and comes back to `/my#account` with a plain result line. Before this, office staff (manager, billing, coordinator) could only connect by opening a chart, and the card only showed status.
- **The OAuth callback keeps a `#hash` on the return path** (`/my?emr=connected#account`), so the person lands back on the card.
- **Admin Hub's "OpenEMR connection" row now shows for office account types** (admin, manager, coordinator) as well as clinical ones, so an admin can see and disconnect anyone's OpenEMR sign-in, including a coordinator's. Caregivers, liaisons, clients and family still get no row.
- Nothing about who may use the connect route changed: it is still `requireClinicalRead`, so a caregiver is refused.

## Must not undo
- The app never holds an OpenEMR password; it holds each person's own token, encrypted. No shared or system OpenEMR login is added for coordinators.
- The OpenEMR account itself (user, ACL group, MFA, deactivation) is created in OpenEMR by an admin. That procedure is **SOP-ACC-02**, filed with this change.

## Verified
- `test/openemr_connect_account.test.js` (return path, route allow-list, the callback's hash-safe redirect run as a function, the card button, which account types get the admin row). Mutation-checked.
- `scripts/demo/sop_openemr_account.js`: 21/21 through the real routes and a browser against a fake OpenEMR: a coordinator connects from My Profile, the server holds their own sign-in, the activity log names them, an admin sees "Connected as rbrooks", disconnects it, and a caregiver's form has no row. The screenshots are the SOP-ACC-02 figures.
- Not proven here: a live OpenEMR accepting a coordinator's sign-in. That needs their OpenEMR account created first (SOP-ACC-02 §5).
