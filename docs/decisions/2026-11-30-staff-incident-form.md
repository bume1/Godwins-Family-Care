# Staff incident form

**Date:** 2026-11-30 · **Owner ask:** "Might as well just make an incident form altogether then." SOP-INC-01 step 3.2 said clinicians and office staff had no in-app form.

## What was built

- `/incident-report` (`public/incident-report.html`): a form for any signed-in staff member. Clients and family are refused (403 `INCIDENT_STAFF_ONLY`).
- `GET /api/incidents/report-form` serves the categories (clinical, home care, privacy or security, staff safety, suspected abuse/neglect/exploitation) with what each asks the reporter to do next. The page names no category itself.
- `POST /api/incidents` asks for the SOP-INC-01 3.3 content: category, near miss, when (required, not in the future), where, patient, who was present, what happened, what you did, who you notified and when (last three required). Missing fields are named in one refusal.
- It writes into the same `incident_reports` store as visit-log incidents, with `source: 'staff'`, `reporter_id`, `near_miss` and the extra fields, plus a `reported` event on `incident_events`. One Incident Log, one close flow.
- **Patient:** admin, clinical, case managers, the home care office and Incident Log holders pick from the client list. Everyone else (a liaison, say) types initials or an app ID (max 40 characters) and cannot post a client id.
- **Notices:** admins and Incident Log holders get a PHI-free email (`staff_incident_filed`) linking to `/incidents#<id>`. The activity log records the category, never the text. Closing a staff report emails the person who filed it, linking to My GFC.
- The Incident Log shows the reporter, when and where, who was present, what they did and who they told, and a "Report an Incident" link. My GFC Home has a "Report an Incident" tile. The caregiver app does not; caregivers keep the visit log's safety section.

## Must not undo

- Staff reports stay in `incident_reports`. A second store means a second log nobody watches.
- The client picker stays limited to people who may read the client list.

## Open

- SOP-INC-01 3.2 should now point at the form (next SOP revision).
