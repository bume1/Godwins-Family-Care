# Caregiver job applications land in the app (Recruiting module)

Date: 2026-12-03. Owner-directed (phase 1 of recruiting: caregivers).

## What changed
- The website application (`/careers/apply`) posts to `/api/website/apply` instead of Apps Script. A failed send is shown to the applicant (no `no-cors`).
- Every website page gets an Apply now pill (`website.withApplyButton`), except the application itself. The PCA pages link to `/careers/apply?role=caregiver` and `?role=caregiver_student`. Roles not yet in the app keep their own email link.
- New `Recruiting` module (`/recruiting`): queue, resume viewer, owner, notes, stage history, screening call booking (Google Calendar + Meet), call outcome, close with a required reason and optional decline email. Office roles hold it by default; grantable to anyone.
- Each application syncs to the Caregivers tab of the GFC Recruiting Pipeline sheet.

## Must not undo
- The application never asks for SSN, date of birth, driver license number or citizenship. Those, and the fingerprint check, are collected in Staff Onboarding after an offer. A test fails if the form asks for them or the server stores them.
- ADA: the only ability question is "with or without reasonable accommodation".
- Review flags never close an application. Closing needs a written reason.
- A resume is typed by its bytes, not its name.
- Applications are kept, not deleted (29 CFR 1602.14, one year).
- `/api/recruiting` is in the audit log's PHI prefixes: applicant data is not patient data but carries an address, criminal-history answers and a resume.

## Open
- Sheet sync needs edit access for the app's Google identity; screening invites need `GOOGLE_RECRUITING_CALENDAR_ID` (falls back to no invite, said on screen).
- Phase 2: NP, PMHNP, LPN, collaborating MD and liaison roles.
- SOP: GFC_SOP-REC-01_Reviewing_Job_Applications_v1.0.
