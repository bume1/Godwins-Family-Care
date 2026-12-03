# Deactivated accounts are hidden from staff; the Super Admin sees them apart (2026-12-03)

Owner: "When an account is deactivated for a patient or client, it should hide them from the view of all staff except admin. For admin only, the clients or staff that are deactivated or leave are in a collapsible list at the bottom of the patient list, client list or user/staff list."

## The rule (`deactivated.js`)
- Deactivated means `accountStatus === 'inactive'`, for staff, patients and family contacts alike.
- Only an active Super Admin or Manager (owner chose "Super Admin and Managers", Dec 3 2026; a care coordinator does not count) (`role: 'admin'`) is sent deactivated people, and only on the three lists below, where the page shows them in a collapsed "Deactivated" section at the bottom.
- Every picker, directory and search leaves them out, for the Super Admin too.

## Lists
- `GET /api/users` → `deactivated.visibleTo`; User Management splits them into "Deactivated staff (N)", the Users tab count is active people only. Family & Contacts tab splits "Deactivated family contacts (N)".
- `GET /api/clinical/patients` → `patients` is active only for everyone; the Super Admin also gets `deactivatedPatients`. Clinical Patients page shows "Deactivated patients (N)".
- `GET /api/gfc/admin/enrollment/list` → `clients` and the chip counts are active only; the Super Admin also gets `deactivated`. Clients page shows "Deactivated clients (N)".

## Pickers and search closed
Emergency access search, My Day nearby, `/api/team-members`, `/api/client-portals` members, sign-up and assessment matches (non-admin), messaging client picker, scheduling caregiver/client pickers and planned hours, the caregiver's own client list, the liaison's client list, My GFC bios and folder people, the onboarding board, the welcome packet queue, and the client-side care team, family link, caregiver assignment and announcement pickers.
A deactivated person still named on a care team stays in that picker marked "(deactivated)" so the office can replace them.

## Deliberately NOT hidden
Work already done or still owed: signed notes, the clinical inbox, billing, payroll, audit history and direct links. A visit can still be billed and a former employee paid. The Super Admin can still open a deactivated record.

## Verified
`test/deactivated_hidden.test.js` (9, mutation-checked), two existing guards repointed (`case_manager_scope`, `clients_area`), full suite 4394 with 0 failing after the repoint; `scripts/demo/verify_deactivated_lists.js` 26/26 in Chromium as Super Admin, manager and provider.
