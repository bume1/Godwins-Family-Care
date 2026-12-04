# Clinical, provider and liaison applications come through the app (2026-12-04)

Owner direction (2026-12-03): build caregivers first (PR #404), then the rest. This is the rest.

## What changed
- **Seven roles in one queue.** `recruiting.js` ROLES now holds caregiver, caregiver_student, lpn, np_primary, pmhnp, collaborating_physician and liaison, each with a family (caregiver, clinical, liaison), its careers page, its sheet tab and the licence types it accepts.
- **One application page, sections by role.** `scripts/build_apply_page.py` rebuilds `/careers/apply`; sections carry `data-roles` and only the chosen role's sections show, are numbered and are checked. Licensed roles get License and credentials (type, state, number, expiry, NPI except LPN, DEA, board certification, BLS, other states, license action with a required explanation). The physician gives a specialty. The liaison gets Outreach experience. Liaison and physician are not asked about transportation.
- **The server keeps only what the role asked.** A field from another role's section is dropped, never stored. A bad NPI is refused (`APPLY_BAD_NPI`); an absent one is allowed.
- **Review flags for licences** point the reviewer at what to check (no Georgia licence listed, expired, a reported action or exclusion, less experience than the role asks for, no DEA for a prescriber, no BLS). As before, a flag never closes an application. An LPN's Georgia flag notes that a multistate Compact licence also works.
- **Screening questions per family**, served with the list, so the call record asks clinical or liaison questions instead of the caregiver set.
- **Every careers page applies through the app.** The Apply button and the in-page links go to `/careers/apply?role=…`; no page asks for an emailed application. `NOT_IN_APP_YET` is gone from `website.js`.
- **Sheet:** clinical, provider and liaison rows go to a new "Clinical & Liaison" tab (same 15 columns as Caregivers); LPNs go to Caregivers. The hand-kept NP Priority tab is untouched.
- **Queue:** a role filter beside the search.
- **At offer** a collaborating physician's next step is "Send the collaboration agreement", not the offer letter.

## Must not undo
- An applicant's licence answers are what they told us, not a verification. The SOP (SOP-REC-01 v1.1, Part G) has the reviewer look up the board and NPPES before the call.
- No SSN, DOB or driver licence on the application, for any role.

## Verified
`npm test` 4423 (0 failing), recruiting tests 14/14 with four new ones; `scripts/demo/sop_recruiting.js` 90 checks through the real pages and routes, including an NP and a liaison applying, the role filter, booking and recording a clinical screening call.
