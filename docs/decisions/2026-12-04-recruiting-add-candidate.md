# The office can add a candidate who applied somewhere else (2026-12-04)

Owner: "transition candidates already who have applied into here." Recruiting only took website applications, so candidates from Indeed, ZipRecruiter, email, phone and referrals had no way in.

- `POST /api/recruiting/applications` (Recruiting module) and an **Add Candidate** button. Name and role are required; email, cell, city, credentials, where they applied, first contact, a note, the stage now, and an optional next step and date are taken. Screen scheduled and Screened are refused because only booking or recording a call sets them. A closed stage needs a reason.
- **No identity, signature or attestation is taken.** The candidate did not give them to us. The row is `source: 'office'` with `identity: null`. Its one review flag says to send the application link before an offer, and none of the form's checks (license, DEA, criminal history) are read.
- A typed next step only holds while the candidate stays at that stage. Any move goes back to the standard next step.
- **Sheet:** an office-added candidate takes over an existing row with the same name and no app reference on the role's tab, instead of adding a second row. The office's note in column J is kept, with ` | App ref …` added after it.
- A second open record for the same name and role is refused (409 `CANDIDATE_EXISTS`).
- A phone screening for a candidate with no number is refused.
- Verified: 3 tests (unit tests plus the real router with a fake sheet); demo `sop_recruiting.js` 99 checks; full suite passes.
