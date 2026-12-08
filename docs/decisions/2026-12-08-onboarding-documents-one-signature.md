# Onboarding tasks and Documents read the same signatures

**Date:** 2026-12-08 · **Owner-directed:** "make sure the documents area is truly connected to all functions of the onboarding areas ... They should be all interconnected."

## What was wrong
- On a policy task (C.5.04 and the same task in every chapter), the office panel showed **Attach Document to Sign** above the policy list. The task has a new-hire acknowledge step, so the generic attach box appeared. That made a policy look like a blank upload slot.
- The office could not open the policy, or the person's signed copy, from the task.
- A policy signed in My GFC → Documents was written onto onboarding items **at signing time only**. An item added later never showed it: a record started after the signing, a chapter change, or a re-composed checklist.
- A paper copy the office filed recorded the acknowledgment with no link to the file. Documents showed it as done but could not open it.

## What changed
- `policySigning.withSignings(record, signings)`: a read-only overlay. Every office and staff track build reads `staff_policy_signings`, so any satisfying signing shows on every item that asks for that policy, along with its signed copy. It never overrides a satisfying record already on the item, so a paper filing stays as filed.
- No Attach Document on a policy task.
- The policy row on the task gains:
  - **Open Policy** for the office. New route `GET /api/my/admin/policy-docs/:policyId/file`, for the admin team or anyone with the onboarding module. It serves the same PDF the person signs.
  - **Open Signed Copy** for the office, and **Open My Copy** for the person.
- Filing a paper signature links the newest file on the item as that policy's copy. Documents opens it.
- Already connected, confirmed, and left as is:
  - Item uploads land in the person's Documents.
  - A document sent from Documents and attached to a task completes the task when signed.
  - A policy signed from the task is the same signing as Documents.

## Verified
- New `test/onboarding_documents_link.test.js` (6 tests).
- Two route-level tests:
  - A signing that predates the record shows on both the office and the staff view, with its copy.
  - The office policy route returns a PDF, refuses a caregiver, and returns 404 for an unknown policy.
- Mutation check: removing the overlay fails the route test.
- One guard repointed (Attach Document condition).
- Full suite 4890, 0 failing. Page compiles.

## Also: a Documents tab in each person's onboarding record

The office no longer leaves onboarding to see a person's files. The new
Documents tab lists everything in `caregiver_documents` for that person (task
uploads, signed policies, signed requests), the same store My Documents reads.
Self-test: `scripts/demo/verify_onboarding_policy_link.js`, 15 of 15.

Not changed here, owner questions: the Administrative manual is requested at
v2.3 and the Clinical manual at v2.2 while newer versions are published; the
job description has no file attached, so it cannot appear in Documents until
a role-specific file is linked.
