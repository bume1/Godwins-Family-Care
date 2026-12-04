# SOPs grouped by code and shown by role (2026-12-04)

Owner request: organize the SOPs so the right staff can reach them, grouped by the middle part of the procedure number (SOP-ORD-03 is in ORD).

## What was built

- `onboarding/sopRegister.js` is the register: each code (ACC, ONB, SIG, PAY, SCH, INT, REC, RPT, INC, SYS, ESC, VIS, DOC, ORD, RX, EXM, plus RCM reserved for billing) with its name, what it covers, its owner and which staff types see it, plus each SOP document with its procedure numbers and roles. A document's codes come from its procedure numbers, so one document can sit in several groups.
- It is stored in the `sop_register` collection (not PHI). The defaults ship in code and the stored copy only holds edits, so a new default code reaches every install without a migration.
- Staff: Training Library has a second tab, **SOPs by Code**, showing only the groups for their role. Office staff can tick "Show every role".
- Admin Hub → Policy & SOP Files now opens with the **Code Index** and the SOP document list. Super Admin can add an SOP, change its roles, procedures or link, retire and restore it, and edit a code's name, scope and owner. Office staff can read it.
- A document that comes from `sources.js` (the Policy & SOP Files list) keeps following that link; its link is changed there, not here, so the two can never disagree.

## Must not undo

- A role sees a group only if the group is open to that role, and a document only if the document is. A caregiver never sees ORD, RX, INT, REC or EXM.
- The card reports any procedure number used by two documents. The two found on 2026-12-04 were renumbered the same day (owner): Set 10's PINACLE login is SOP-PAY-11 (Set 10 v1.2) and the iPrescribe SOP is SOP-RX-02 (v1.1). Never reuse PAY-09 or RX-01 for anything else.
- Titles (owner, 2026-12-04): Executive Director is now Chief Executive Officer, and Clinical Director is now Clinical and Medical Director, in the app's labels and SOP owners.

## Drive

SOP-RCM-01 (Claims and Revenue Cycle, v1.2) and SOP-ACC-02 (OpenEMR Accounts, v1.0) is the first RCM document, open to admin, manager and coordinator.

Every code has a subfolder under Policies & Procedures / Current and a matching one under Superseded. Admin Set 3 (Gusto) moved to Superseded.

## Verified

`test/sops_by_code.test.js` (9 tests) and `scripts/demo/verify_sops_by_code.js`, which drives the real pages in Chromium as a caregiver on a phone, a coordinator and the Super Admin, edits a document's roles on screen and confirms the caregiver then sees it. The run found a real crash (the admin card read `roles` before its data loaded) that is fixed and guarded by a test.
