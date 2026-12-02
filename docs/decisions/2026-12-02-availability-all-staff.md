# Availability from every staff member, in one Scheduling area (2026-12-02)

**Owner ask:** availability should come from all W-2 employees, providers and contractors, not only caregivers, in the same availability area. Contractors' planned weekly hours belong in Scheduling, not Payroll.

## What changed
- **Reading your own availability.** `GET /api/scheduling/availability` refused anyone who was not a caregiver or clinician, so a liaison, office W-2 staff member or non-clinical contractor could submit and then saw an empty list. It now admits everyone `mayHaveAvailability` admits (the same set that may submit).
- **The office list carries who each person is:** `staffType` (account type label), `staffGroup` (caregiver, clinician, office) and `employment` (w2, contractor, hybrid). Staff Scheduling → Availability filters by group, by W-2 or contractor, and by in force or every submission.
- **Record a change for a staff member.** The office picker (`/api/scheduling/availability/caregivers`) lists every active staff member who keeps availability, not only caregivers and clinicians. Still an allow-list of fields, never the client roster.
- **My GFC → My Availability is its own section** (it sat inside Hours & Pay). Liaison onboarding item G.3.01 links to `/my#availability`.
- **The form gained an optional note for the office.** The server already stored one; the form never sent it.
- **Planned hours by week moved from Payroll to Scheduling.** Built first in draft PR #384 under Hours & Pay and Payroll → Contractors; that PR is superseded. Contractors (1099 or hybrid, by `employmentType`) see it under their availability form; the office sees a table on the Availability tab. Routes: `GET/PUT /api/scheduling/planned-hours` and `GET /api/scheduling/planned-hours/office`. Collection `planned_hours` (not PHI). No disclaimer text (owner instruction).

## Must not undo
- Pay never reads planned hours; a test fails if a payroll file mentions them.
- A client still has no availability.

## Verified
- `test/availability_all_staff.test.js` (7, route-driven); reverting the read gate or the roster each fails it.
- `scripts/demo/sop_availability_all_staff.js`: 22 checks in Chromium on the real app with test data (liaison, 1099 provider, 1099 coordinator, caregiver, admin).
- Full suite: 3 failures, all in `test/bulk_shift_edit.test.js` (dates that became past), fixed separately in PR #386.

## Follow-up, same day: My Schedule and the Team calendar (owner)

- **My GFC's availability section is now "My Schedule".** The person's own calendar sits on top (the caregiver app's month calendar, with My schedule and Offers tabs) and My Availability sits below it. The section id stays `availability`, so `/my#availability` links still work.
- **One scheduling unit, two sources, no new store.** Caregiver and staff shifts come from the `shifts` collection, as before. A provider's clinical visits come from the OpenEMR calendar through `GET /api/clinical/appointments`, read with the person's own OpenEMR sign-in. The shared component never names a clinical route: the host passes `loadVisits`, so the scheduling-module safety test (no OpenEMR in scheduling code) still holds. A refused read says to sign in to OpenEMR from the Clinical Workspace; it never reads as "no visits".
- **Shifts moved out of Hours & Pay.** Hours & Pay keeps the Time Clock (clock in and time history) only; offered shifts are accepted in My Schedule.
- **Office Team calendar.** Staff Scheduling gains a Team calendar tab: a week grid, one row per person, with assigned/claimed/confirmed/in-progress/completed shifts, each clinician's visits and an "Open, nobody yet" row. Cancelled shifts never show. Visit reads use the viewer's own OpenEMR sign-in, and a refused read is named on screen.
- **Not proven from the sandbox:** a live OpenEMR visit read. The self-test answers that call in the browser with made-up visits and also checks the refused case.
- Office staff with no shifts see an empty calendar above their availability. That is correct, not a fault.
