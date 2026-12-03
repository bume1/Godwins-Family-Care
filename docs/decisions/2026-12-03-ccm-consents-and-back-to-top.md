# /ccm: Marjorie owns program consents, and a back-to-top button

Owner request, 2026-12-03.

- Marjorie Bajo obtains and records every care management program consent (CCM, APCM, RPM, BHI) using the consent script, and re-confirms it at the annual care plan review. Updated in `ccm-program/program.html`: her role card, enrollment Step 3, the RPM start step, the BHI evaluate step and the consent requirement row. Obtaining consent is not billable time, so her "time does not count" tag is unchanged.
- `/ccm` has a back-to-top button at the bottom right. It appears after 600px of scroll, hides at the top, respects reduced motion, clears the URL hash so a reload does not jump back down, and is hidden when printing.
- `scripts/verify_ccm_program.js` checks both (30/30).
