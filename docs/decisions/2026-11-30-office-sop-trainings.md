# Office SOP trainings and the current roles guide (owner, 2026-11-30)

## What changed
- Four new Training Library modules for the office, scoped by account type and
  placed in each person's training phase like any audience-scoped module:
  - TRN-601 Running staff onboarding (Admin SOP Set 7): admin, manager, coordinator
  - TRN-602 Payroll records, Gusto to the app (Set 3): admin, manager
  - TRN-603 Issuing pay stubs (Set 5): admin, manager
  - TRN-604 Running payroll (Set 6): admin, manager
  Each is a READ with a staff attestation, seeded with its SOP set from
  `sources.js`, so a Document Links change moves the training link too.
  They sit in a new library group, "Office operations".
- TEAM_ROLES now points at the GFC Team Directory (Google Doc, v4.1). Team
  Roles v2 and v3 are marked superseded in Drive. TRN-001 and TRN-002 read the
  link through `fromSource`, so the link already seeded on live records is
  re-resolved on read and moves to the Team Directory with no data migration.

## Why
Sets 3, 5, 6 and 7 govern the office's own day-to-day work but were only listed
in Admin Hub, Policy & SOP Files. Nothing put them on an admin's or
coordinator's checklist or tracked that they had read them. The orientation and
role-card trainings pointed every new hire at a superseded roles guide.

## Kept on purpose
- The Gusto records how-to stays on the SOP Set 3 reference row only, never as
  training material (existing guard in how_to_guides_in_library.test.js).
- No caregiver or clinician receives an office module.

## Tests
Three expectations updated to the new state: the module id list, the Chapter F
admin track (general modules plus the office SOPs for that account type), and
the seeded default material (adds 601-604, asserts the Team Directory link and
that Team Roles v2 is linked nowhere). `test/payroll.test.js` fails 2 tests on
main before this change as well; untouched.

## Goes live
After merge and an EC2 container rebuild.
