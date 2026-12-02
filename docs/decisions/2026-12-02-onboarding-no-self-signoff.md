# Nobody signs off their own onboarding (owner, 2026-12-02)

Found on 2026-11-11 by signing in as a test manager: a manager or care coordinator could start their own onboarding record and sign off the office's steps on it (their own interview, their own licence check). A code comment already said nobody verifies their own credentials; nothing enforced it. Owner: "might as well fix."

- **Every write under `/api/onboarding/admin/people/:userId` runs `notOwnRecord` after `requireOffice`** (19 routes: inputs/start, steps, return, expiry, renew, recheck, recurring, not-applicable, reopen, acknowledgments, files, course return, notes, module complete, determinations, item document). Acting on your own record answers **403 `ONBOARDING_SELF_SIGNOFF`** and writes nothing.
- **A custom task scoped to yourself** can be neither added nor removed by you, so a task cannot be used to route around a step.
- **Reads are not blocked.** Opening your own record through the office view is fine; only writes are refused.
- **The Super Admin (`role === 'admin'`) is exempt**, because somebody has to be able to act on the owner's record.
- **Must not undo:** a new write route under `people/:userId` must carry `notOwnRecord`. `test/onboarding_no_self_signoff.test.js` fails the build if one does not.
- **Verified:** 10 tests through the real router over HTTP, reading the stored record back. 3 mutations caught (guard disabled, guard dropped from one route, custom-task check disabled). All 59 onboarding-related test files pass (837 tests).
- **Open for the owner:** the page still shows the office buttons on your own record; pressing one shows the refusal message. Hiding them is a small follow-up if wanted.
