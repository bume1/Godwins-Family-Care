# 2026-12-03 — The Care Management Program page at /ccm

**Owner ask:** "add this to our app and it should only be available to managers/coordinators and above. page ---> /ccm and we will add to and adjust following kai care integration".

## What landed
- **A new module, `ccm` (Care Management Program), in the Clinical area** of the Portal Hub and the staff bar. Default for the Super Admin, managers and care coordinators (`OFFICE_TYPES`), including a manager with no chart access. Grantable per person from the Modules grid, so a Super Admin can open it to a clinician who makes care management calls (Kelvin RN, the NPs). Read only.
- **`/ccm` is an empty shell.** The program itself lives in `ccm-program/program.html`, outside `public/`, and only `GET /api/ccm/program` (`authenticateToken` + `requireCcmReader`, which reads `accountTypes.hasModule(u, 'ccm')`) serves it. Anyone else gets 403 `CCM_READER_ONLY` and the page says who it is for. The file is not reachable as a static path.
- `/api/ccm` is in `NON_PHI_PREFIXES`: program design and billing rules, no patient records.
- **Updating the program** (after the KaiCare integration) is an edit to `ccm-program/program.html` and a container rebuild. No code change.

## Verified
- `test/ccm_program.test.js` (4) plus the hub and module tests updated for the new tile.
- `scripts/verify_ccm_program.js` boots the real app on an in-memory store: 24/24, covering signed out (401), every account type (Super Admin, manager, coordinator read it; provider, RN, LMSW, caregiver get 403 and no tile), a module grant through `PUT /api/users/:id/modules`, and the page in Chromium at desktop and phone width (sections render, logo loads, staff bar drawn, `#bhi` link lands, no sideways scroll, no page errors).
