# Staff shift form: wider role boxes and a clearer "nobody" note (2026-12-03)

- In Scheduling → Post a shift → Staff Shift, Role and Who works it now sit on their own row, and Date, Start and End on the next row. The old layout cut "Community Care Liaison" off in its box.
- When no one can be scheduled in a role, the note now explains that contractors (1099) are not listed. That was already the rule (`isStaffShiftWorker`), but the old wording only said to set the account type, so a role filled only by contractors read as a data problem.
- `scripts/demo/sop_availability_all_staff.js` now posts a staff shift through the form, checks that it reaches the person as an offer (status `assigned`), and captures the SOP-SCH-01 v1.2 screenshot.
