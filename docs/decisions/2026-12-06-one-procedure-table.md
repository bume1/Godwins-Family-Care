# One table for who trains and who reads each procedure

**Date:** 2026-12-06 · **PR:** #468 · **Owner direction:** "instead of having two different breakdowns ... we need to just have one unified kind of algorithm." Chose "Build the one table" on the decision card.

## What changed
- Two rules used to decide what a person saw: the training rule (chapter curriculum plus `extrasFor`) and each SOP document's "Shown to" list. They drifted. TRN-005 went to admin, manager, billing, caregiver and liaison, but none of them could open SOP-SYS-01.
- There is now one row per **procedure** (SOP-ORD-03), kept in the SOP register (`sop_register.procedures`). `onboarding/procedureAccess.js` holds the logic.
  - **Must train:** the roles that get every training tied to that procedure. The default is computed from today's training rule, so **no one's checklist changes until the office edits a row.** An edit is stored as `{ train, at, byId, byName }`.
  - **Can read:** the document's own list (renamed from "Shown to") plus everyone who must train on one of its procedures.
- A training is tied to **one** procedure: the first SOP reference among `sop`, `writtenSops`, `sopRefs`, then the effective policy line. Twenty trainings have no SOP. They keep the old rule and the Admin Hub lists them.
- An edited row reaches every view through one module-level map (`moduleTrain`). That map is passed to `buildTrack` (checklist and Training tab), `extrasFor` and `whoGets` (Library "My Roles" and the office Library), so all of them agree.
- Admin Hub, Policy & SOP Files, now has a "Who Trains and Who Reads" table with search and a list of trainings not tied to an SOP. Only the Super Admin can edit a row, with Save or Back to default. Each change is written to the activity log (`procedure_train_changed` or `procedure_train_reset`).

## Must not undo
- **Reading is widened per code, never per document.** Clinical Set 1 holds SYS, ESC, VIS, DOC, ORD and RX. Training on SOP-SYS-01 opens the SYS part of the set, not its ORD or RX parts. Widening the whole document leaked the clinical sets to caregivers. A test guards this.
- **A person with no role type is never stripped**, so an override cannot empty a legacy record.
- **A credential-gated training is never handed out by the table.** It stays with its credential rule (TRN-211).
- The chapter-D rule still applies: a contracted clinician takes no office-observed training.

## Verified
- `test/procedure_table.test.js`: 10 tests. 15 mutations were tried and 14 were caught. The 15th dropped a second role from the chapter-list filter. It changes nothing today, because that module is re-added through the training-phase path and every chapter's training phase equals its module phase. It is recorded here instead of being claimed as a catch.
- `scripts/demo/verify_procedure_table.js`: 23/23 checks through the real app, with the row edited in the Admin Hub screen.
  - Billing gains TRN-701 and the ORD SOP.
  - Taking coordinator off removes TRN-701 from the coordinator.
  - After reset, all three people match their pre-edit lists exactly.
- Full suite: 4,729 pass, 0 fail.

## Open
- Office-added Library trainings tie to a procedure only if their policy line starts with the SOP number.
