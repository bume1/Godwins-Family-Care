# 2026-12-04 Coverage is filed in OpenEMR by billing, not by coordinators

**Owner rule (Bianca, 2026-12-04):** only the super admin, managers and the billing person use OpenEMR. Care coordinators do not.

**What changed**
- The insurance verification screen (Enrollment > Eligibility) asks the server whether the viewer may file coverage in OpenEMR (`canFileToEmr`). Admins and managers can; anyone else only if their own OpenEMR sign-in is connected in the app.
- A coordinator records the Availity check in the app and sees no OpenEMR company field. The saved check reads "Verified. Waiting on billing to file this coverage in OpenEMR."
- Billing sees **File in OpenEMR** on a verified coverage that is not filed yet, picks the insurance company, and files it. New route `POST /api/clinical/patients/:clientId/insurance-verification/:rank/openemr` (billing gate). It refuses a non-filer (`EMR_FILER_ONLY`), a missing company, and an unverified coverage, and stores the result on the existing verification.
- A non-filer who still sends a company is saved in the app only, with a warning; nothing is written to OpenEMR as them.

**Must not undo:** the server decides who files, not the page. A missing insurance company is added in OpenEMR by billing.

**Verified:** `test/coverage_emr_filer.test.js` (5, two mutations caught), `scripts/verify_coverage_emr_filer.js` 10/10 through the real routes with OpenEMR stubbed. SOP: GFC_SOP-RCM-01 revised to v1.1.
