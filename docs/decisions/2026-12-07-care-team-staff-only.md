# 2026-12-07 — Care Team is staff only; Care Update is the patient channel

Owner report: "care team = private and internal, no patients. care update = patient included, with option to choose who gets it."

## What was wrong
- Care Team carried the patient: the patient and POA were ticked by default, could read and reply, and got each message by text.
- Care Update went to every linked family member with no choice.

## What is locked in
- **Care Team (`care_team`) is staff only** (clinicians, case managers, caregivers). Enforced in `threadVisibility`, `canPostToThread`, `notifyThread` and the create route (400 `CARE_TEAM_STAFF_ONLY` if a client or family id is chosen). It is never patient-facing, and no patient-side email or text is sent from it.
- **Care Update (`care_update`) is the patient channel.** The patient and any designated POA are always on it (locked in the picker). Other family are listed unticked and receive it only if the sender ticks them (`family_chosen_ids`); non-POA family outside that list are refused on read and are not notified.
- **Patient texts (Quo SMS) file to Care Update**, and replies text only the patient or a POA.
- **Migration:** `splitPatientCareTeamThreads()` runs at boot (3 tries, 60s apart). Every Care Team thread that included the patient or family, or that the patient started, moves to Care Update with its messages, participants and choices kept, and `moved_from_care_team` stamped. Idempotent.
- The composer carries no instructional text; the bars read "Patient sees this".
- A staff member with one client in the picker gets that client selected automatically.

## Verified
- Full suite 4794: 4792 pass, 1 fail (`Inbox, Results and the visit checklist open the right chart section`, which already fails on main).
- `scripts/demo/verify_care_update_visibility.js`: Playwright, as provider, patient, POA, non-POA family, caregiver and coordinator. All checks passed.
- Mutations on the read gate, notify gate, create guard and legacy-thread notice each fail a test.

## Open
- No SOP covers in-app messaging. SOP-OPS-02 does not name the thread and needs no change.
