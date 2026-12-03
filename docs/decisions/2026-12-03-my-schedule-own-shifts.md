# My Schedule shows only your own shifts (owner, 2026-12-03)

Owner report: the My GFC schedule showed every caregiver's shifts. It must show
only the shifts and times assigned to the signed-in person, for caregivers,
providers and admin alike.

- **Cause 1:** `GET /api/scheduling/shifts` hands a schedule manager (admin or
  anyone with the scheduling module) the whole board. The shared calendar
  component called it unscoped, so an admin's My Schedule was the board.
  **Fix:** `?mine=1` always returns the caller's own non-cancelled shifts, even
  for a manager. Every personal calendar (the component, the caregiver app's
  Home) asks for it. The office board (`/scheduling`) still calls it without.
- **Cause 2:** the calendar mixed in the open pool as "Open, you can claim".
  It no longer does; open work stays on the Open shifts tab.
- **Cause 3:** an admin with clinical access but no OpenEMR provider mapping
  loaded `/api/clinical/appointments` with no provider id, which returns the
  whole practice for an admin. My GFC now loads visits only with the person's
  own provider id (or for a non-admin clinician, whom the route locks to their
  own calendar), and filters rows to that provider id as a second lock.
- Tests: `test/availability_all_staff.test.js`, `test/caregiver_calendar.test.js`;
  self-test `scripts/demo/sop_availability_all_staff.js` checks liaison,
  provider, admin and caregiver calendars.
