# The Training Library is a section of the My GFC menu (2026-12-07)

Owner: "lets bring the library out into the my gfc menu panel."

- `public/staff-library.js` is the ONE copy of the staff Training Library
  (StaffLibrary, LibraryCard, LibrarySopRow, MaterialView, CodePill, the format
  labels). `/onboarding#library` and My GFC → Training Library both load it, so
  the two cannot drift. Its styles are scoped under `.gfc-lib`.
- My GFC: a `library` section in `STAFF_SECTIONS` (not caregivers, who keep it in
  the caregiver app), a Home tile, `/my#library` deep link. Links inside My GFC
  switch to the section in place (`mygfc:go` event); elsewhere they navigate.
- "Go to my training" from a Library card still opens `/onboarding#training`.
- Tests that read Library code out of onboarding.html now read the shared file.
- Verified: `scripts/demo/verify_library_in_my_gfc.js` (real app, test data, 7/7).
