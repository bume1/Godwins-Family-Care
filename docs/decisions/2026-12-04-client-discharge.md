# Client discharge workflow (2026-12-04)

Owner: "I had a hidden button be added for inactivated patients, but revise to be comprehensive."

Deactivating an account hid the person and did nothing else. Future caregiver shifts stayed on the board, visit reminders still went out, nobody recorded why the person left, and a GFC-initiated discharge carried no notice period.

## What was built

- `clientDischarge.js` holds the rules (pure): a fixed reason list, who initiated it, the notice periods and the checklist. `server.js` does the writes.
- **Notice periods come from GFC's own signed agreements, not a statute.** Home care: fourteen days written notice, or immediately for caregiver safety, care needs beyond the license, or an account past due after written notice. Primary care: thirty days. The client may end either at any time; a death needs no notice. A GFC-initiated discharge with an end date earlier than the notice allows is refused, and the refusal names the earliest date.
- **Lifecycle:** scheduled, then completed on or after the end date (by the daily sweep or by hand), or cancelled. A completed discharge can be readmitted. A discharge is never deleted; earlier ones move to `dischargeHistory`.
- **Completion** sets `enrollmentStatus: 'discharged'`, deactivates the client and any non-POA family logins, cancels shifts after the end date, voids visit reminders (`discharged`), and tells the care team. A discharged client fails the enrollment gate, so no new shift or visit can be booked.
- **Partial discharge:** a client on both lines can leave one service. Completion moves the service line and deactivates nothing. It calls `commitServiceLine` directly, so it does not go through the manager-approval step a service-line change otherwise takes; the discharge itself is the approved decision.
- **Checklist** is derived, never stored: written notice (GFC-initiated), clinical discharge summary and clinical visits cancelled (primary care), records sent (transfer, hospice, facility), shifts cancelled and keys/equipment returned (home care), open balance reviewed, care team told.
- **Documents:** a notice letter PDF for GFC-initiated discharges, and a clinical discharge summary PDF written by a provider, RN or LCSW from a banner on the clinical chart.
- **Screens:** a Discharge card on `/admin/enrollment` (admin, manager or care coordinator), list badges and a Discharged filter state; the discharge banner on `/clinical`.

## Verified

`test/client_discharge.test.js` (11), two mount guards repointed, full suite green; `scripts/demo/verify_discharge.js` drives the real pages end to end on test data. SOP-DSC-01 v1.0 written with those screenshots and registered under the new DSC code.
