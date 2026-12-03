# Availability and requests are each person's own (2026-12-03)

Owner report: another staff member's approved time-change request showed on the
Super Admin's own My GFC → My Schedule. "It needs to be unique to the user
account and only super admin / manager / admin able to see all in the
scheduling app."

- `GET /api/scheduling/change-requests?mine=1` returns your own requests even
  for a manager. The shared schedule component always asks with `mine=1`; the
  Scheduling app's office queue asks without it. Same shape as `shifts?mine=1`
  (PR #392).
- Everyone's availability (`availability?scope=all` or `?caregiverId=`) and
  `planned-hours/office` are now the Super Admin's and a manager's only
  (`isAvailabilityViewer`, by account type). A care coordinator asking for all
  gets their own rows; `access.viewAll` tells the page, which shows a short note
  in place of the team list and planned-hours table.
- A care coordinator still records a phoned-in change for somebody
  (`recordForOthers` unchanged) and still runs the shift board.
- Verified: unit tests (both fixes mutation-checked), full suite, and the
  browser self-test as admin, coordinator, caregiver, liaison and provider.
