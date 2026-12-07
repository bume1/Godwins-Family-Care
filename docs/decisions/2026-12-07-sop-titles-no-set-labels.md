# No set labels in SOP titles (2026-12-07)

Owner: "Admin Set" / "Clinical Set" is jargon to staff. A title is the SOP code
and the subject; set names stay only in version history.

- Register titles (onboarding/sopRegister.js) drop "(Administrative Set N)" and
  "(Clinical Set 1)". Source titles (onboarding/sources.js) read
  "SOP-PAY-03 · Your Pay Stub" etc. Internal keys (ADMIN_SOPS_SET1…) and the
  document numbers (GFC-ADMIN-SOP-S1…) are unchanged: they are ids, not titles.
- The clinical SOP link pointed at v1.4, which is in Superseded; it now opens v1.5.
- All nine Drive filenames were renamed in place (same file ids, links intact).
- Test: training_library_catalog "no SOP title … carries a set label".
- A Super Admin title edit stored in the live register still wins over these
  defaults; check Admin Hub → Policy & SOP Files after deploy.
