# Care team scope: staff see only their assigned patients (2026-12-02)

**Owner:** "We need to put safeguards in the app for care teams to only see patient information they are assigned to."

## The rule (`patientScope.js`)

- **Whole roster:** the Super Admin, and anyone holding the **Clients** or **Billing** module. By default that is the office (managers and care coordinators), who run enrollment, scheduling and billing for everyone. Taking both modules away puts that person on the care-team rule; granting Clients to a clinician gives them the roster.
- **Everyone else on staff** (providers, RNs, LCSWs, LMSW/case managers): only patients whose care team names them in any slot: assigned clinician, case manager, supporting case manager, care coordinator, primary or backup caregiver.
- Caregivers, liaisons, clients and family keep their own existing scopes; this module does not touch them.

## Where it is enforced (server side, never only on screen)

- **Every route with `:clientId`** is checked in `authenticateToken`, so a route added later is covered without remembering to. Refusal: 403 `PATIENT_NOT_ASSIGNED`, logged as `patient_access_refused`. A 403 is not an `AUTH_` code, so nobody is signed out.
- **Routes that reach a patient through another record** call `refuseOutsideCareTeam`: every order route (through `loadOrderForActor`), prescriptions, result acknowledgement, phone calls, AI review decisions, Nearby, ICD-10 search with a patient, and creating a to-do on a patient. A record whose patient cannot be found is refused for a scoped viewer (fail closed).
- **Work lists are narrowed:** Patients, Clinical Inbox, Results inbox, Overdue orders, Work queues, Coding queue, My Day, the digest, the unified calendar (case managers), and the enrollment Clients list.
- **Booked onto a visit = on the care team.** Booking a visit with a clinician, or adding clinicians to a visit, adds them to the patient's care team (`addToCareTeamForVisit`), the same rule an internal referral follows. Nobody already on the team is moved.

## Verified

`test/care_team_patient_scope.test.js` (10 tests; mutations removing the hook, the order check, the result check, the list filter, the roster rule each fail it). `scripts/verify_patient_scope.js` 19/19 over real HTTP on the in-memory store. `test/patient_publish.test.js` harness given a pass-through `refuseOutsideCareTeam`. Full suite: only the 4 `bulk_shift_edit` failures that also fail on main.

## Open for the owner

- Whether care coordinators and managers keep the whole roster (built that way) or are also held to their care team.
- Sign-ups and free-assessment requests (pre-enrollment leads) are still visible to clinicians through the enrollment staff gate; not patients yet, left unchanged.
- Appointment and visit routes keyed by an OpenEMR eid rely on the existing own-calendar rule for clinicians.
- No break-glass (emergency access) path: an unassigned clinician is added to the care team by the office.
