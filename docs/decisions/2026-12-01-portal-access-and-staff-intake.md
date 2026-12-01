# Giving a converted patient a login, and the office finishing intake (2026-12-01)

**Owner:** after the free assessment, the patient should be able to complete the intake and enrollment, and "our coordinators can help them do it on the back end as well."

## What was wrong
- Converting a free assessment creates the client with a placeholder login and sends nothing. On a placeholder the email box on the record is hidden, so the office had no direct way to let the patient start their intake online. The workarounds were turning on phone sign-in and reading out a temporary password, or creating a family account.
- When the office completed everything for a family (details plus paper signatures), the client stayed at Intake pending. Only the client's own Submit moved it to Intake complete.

## What changed
- **Give Portal Access** on the client record (Account & Login), shown only for a patient with no login. The office enters the patient's email or mobile number. `POST /api/gfc/admin/enrollment/:clientId/portal-access` (admin, manager, care coordinator) sets that as the login and sends a 24-hour link to choose a password: an email ("Start your enrollment") or the existing phone welcome text. No password is ever sent or known to the office. Signing in opens the intake, because the client is at Intake pending.
  - Refused if the patient can already sign in (use Account Recovery), if the email belongs to another account (a family member doing the forms is linked as family instead), or if both or neither channel is given.
- **The office can finish intake.** `intakeSubmitBlockers()` is now the one answer to "what is still outstanding", read by the client's Submit and by `completeIntakeIfReady()`. A staff details save or a recorded paper signature that leaves nothing outstanding moves the client to Intake complete (Ready for review) and stamps `intakeCompletedBy: { kind: 'staff', id, name, at }`. Approval stays its own act. No confirmation email is sent on this path; staff are with the family.

## Verified
- `test/portal_access_and_staff_intake.test.js`, 7 tests. The two helpers are lifted out of `server.js` and run. 4 mutations caught.
- 2,097 tests across the enrollment, consent, clients and route suites pass. Full suite: 4,135 pass, 2 fail in `payroll.test.js` timesheets, and those 2 fail the same way on main.

## Open
- Nothing tells the patient their intake is waiting if the office never gives access. That is an SOP step (SOP-INT-04), not code.
