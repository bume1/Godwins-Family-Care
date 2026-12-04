# Care plan review reminders (2026-12-04)

Owner ask: "add reminders" for care plans that are due for review.

## What was built
- `carePlanReview.js` (pure): a plan's next review date is the plan's own
  `review.nextReviewDate`, then the latest "Reviewed, No Changes" for the
  current version, then effective date plus cadence. Overdue past the date,
  due soon within 14 days. Discharged or inactive clients are not tracked.
- Clinical Inbox item `care_plan_review_due`, and the My Day digest
  ("Care plan review overdue" is pending; due soon is upcoming).
- Care Plan tab card: the state, "Plan written" or "Last reviewed", and a
  **Reviewed, No Changes** action that needs a note.
- `POST /api/clinical/patients/:clientId/care-plan/review`.

## Must not undo
- **A review is recorded BESIDE the signed plan (`carePlanReviews`), never
  written into it.** The signed plan and its signatures stay unchanged. A
  change to the plan is a new version, which restarts the review clock.
- **Only someone who may SIGN a care plan records a review**
  (`CARE_PLAN_SIGN`: provider, RN, LCSW). A coordinator or LMSW may author a
  plan that waits for co-sign, so letting them record "no changes" would
  bypass the clinician. They see the reminder and cannot act on it.
- A plan waiting on provider co-sign is not reviewable and is not listed.
- The activity log records the review, never the note text.

## SOP
SOP-CPL-01 Care Plan Review v1.0, new code CPL (Care Plans), registered in
`onboarding/sopRegister.js`. No SOP yet covers authoring a care plan.

## Verified
`test/care_plan_review.test.js` (10), `scripts/demo/verify_care_plan_review.js`
end to end in Chromium on test data.
