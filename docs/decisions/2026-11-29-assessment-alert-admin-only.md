# The free assessment alert goes to the admin account only (2026-11-29)

**Owner:** "there should be no alert for assessment submitted to anyone but admin."

## Why
A live test submission on 2026-11-29 queued the "A new free assessment came in" notice to all seven staff accounts. Four were personal Gmail addresses. On the Workspace transport the notice carries the name of the person who needs care, which is PHI, and personal Gmail is outside the Workspace BAA.

## What changed
- `freeAssessmentReceived` in `notifications.js` sends to `adminRecipients()` (active accounts with role `admin`) instead of `staffRecipients()`.
- Nothing else changed: the wording, the queue, the PHI flag and the family's confirmation email are as before.

## Verification
- New test in `test/free_assessment.test.js` runs the real notifier with an admin, an inactive admin, a team member, a manager, a case manager and a client. Only the active admin is queued.
- Putting `staffRecipients()` back fails it.

## Not changed, worth a look
Other staff-side notices (document uploaded, caregiver packet, sign-ups) still go to every staff account, personal addresses included.
