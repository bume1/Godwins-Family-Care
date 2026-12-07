# The Who Trains and Who Reads table applies to every current employee

Date: 2026-12-06. Owner direction: "we'll need it to be retroactive, so change all employees currently to be in alignment."

## What changed
- Before: a person's base curriculum came from the onboarding chapter stored when they were set up (`rec.inputs.chapter`). Someone set up under the wrong chapter kept that chapter's trainings even after the table said otherwise.
- Now: for employed chapters (A caregiver, B RN, C employed clinician, E hybrid, F non-clinical, G liaison), `track.buildTrack` takes the aligned table, `procedureAccess.alignedTrain`. That is every role's table rows plus the role's own ticks on trainings with no SOP. So each person follows the Must train column for every role they hold, whatever chapter they were set up in.
- Chapters D (contracted clinician), H (student) and R1 (supervising physician) keep their own curriculum plus office edits only (`editedTrain`).
- Trainings the table adds still pass `moduleApplies`, so a lane module (EXAMS, CLINICAL) needs the matching service line. Shared modules are not lane-filtered.
- Credential-gated modules keep their credential rule and are left out of the aligned table.
- Tracks are built at read time, so this reaches every current person the next time their checklist opens. No data migration.

## Verified
- `test/procedure_table.test.js`, 19 pass. Mutating the lane filter or the credential skip fails 2 tests.
- `scripts/demo/verify_table_retroactive.js` boots the real app with an RN set up in chapter C, a provider set up in chapter F and an RN set up in chapter B. All passed.

SOP: Admin SOPs Set 1 v2.5 (Drive 1PhsJgs_IPvIgMEtmenN_sr6QggcWhRi3); v2.4 moved to Superseded/SOP-ONB.
