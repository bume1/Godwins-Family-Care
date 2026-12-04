# Imported candidates: how they applied, and their resume and application on file

Date: 2026-12-04. Owner report: candidates the office imported by hand read "application not submitted" and "no resume" even when they had applied and sent a resume.

## What changed
- An office-added candidate now carries `appliedElsewhere` = { via, on, file }. `via` is one of `gfc_form` (our earlier GFC application form, which counts as our application), `email`, `job_board`, `career_fair`, `other` (`recruiting.APPLIED_VIA`, served to the page).
- The "they have not filled in our application form" flag no longer fires for `gfc_form`. It names how they applied otherwise. A `gfc_form` candidate without the signed copy attached gets "Their signed application is not attached yet."
- New routes: `POST /api/recruiting/applications/:id/resume` (attach or replace, any candidate), `POST /api/recruiting/applications/:id/applied-elsewhere` (office rows only), `GET /api/recruiting/applications/:id/application-file`. Each takes an upload or a Drive link.
- A Drive link is accepted only for a file inside the recruiting folders (Applications, Resumes, older Resumes, People/Applications, GFC Job Applications; more via `RECRUITING_IMPORT_FOLDER_IDS`), checked up four parent levels. The file is copied into the candidate's own folder; Drive ids never reach the browser. A Google Doc is exported to PDF.
- The list shows "Application on file" for office candidates who applied on our form. The Add Candidate form takes how and when they applied.

## Must not undo
- A Drive link outside the recruiting folders is refused (`DRIVE_FILE_OUTSIDE`), so this cannot pull any other Drive file into the app.
- Only `gfc_form` counts as our application. A job board or emailed application still needs our form before an offer.

## Verified
22 recruiting tests (2 mutations caught), full suite 4634/0, `scripts/demo/verify_recruiting_applied_elsewhere.js` 17 checks in Chromium.
