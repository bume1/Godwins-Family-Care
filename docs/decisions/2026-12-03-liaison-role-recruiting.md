# Community Care Liaison: ready to recruit (2026-12-03)

Owner: "update in app our community care liaison role so I can start recruiting for the role."

## What changed

**Public job page (`/careers/community-care-liaison`).**
- Removed the line promising a home office and phone stipend. The agreed terms (liaison
  contract handoff, pay sheet) say no stipends; the liaison supplies phone, computer and internet.
- States the hours ladder (start at 6 approved hours, +2 per client on service, up to 12), the
  commission minimums ($200 month one, $90/month through month twelve), the full private-pay
  invoice basis, and the 24-month per-client limit. "Uncapped commission" became "$18/hour plus
  commission".
- Target list now matches the first lanes (adds adult day and continuing care communities).
- Asks applicants to email a resume (the button is still a mailto to info@).
- Title and menu spelling fixed ("Liasons" and "Practioner", on every site page).
- Added a meta description and a schema.org **JobPosting** block (part-time, telecommute,
  US applicants, $18/hour, valid through 2027-03-31) so the role can appear in Google's job
  listings. Refresh `validThrough` when the role is reposted.

**Careers page (`/careers`).** The liaison role had no row; it was reachable only from the menu.

**Sales Portal.**
- The task board's owners and the map's name picker were hard-coded (Bianca, Jasleen, Kate). A new
  liaison could not pick their own name, so their calls could not stamp attribution. The app now
  injects `window.GFC_SALES_TEAM` (everyone active with the Sales module, by first name, liaisons
  first) and `window.GFC_SALES_ME` (the signed-in person, preselected) into the map and task pages
  only (`salesPortal.salesTeam`, `rewrite(…, { team, me })`). Anyone who still owns a task keeps a
  filter chip. Opened outside the app, the map falls back to the connector's list.
- Playbook v2.6: Marjorie Bajo (Clinical Operations Coordinator) replaces the former office
  contact, the GFC app replaces Rippling for hours and availability, main line corrected to
  (404) 913-6705, v2.5 wording carried in. Pay sheet no longer says "from Texas". The opening line
  of the call script reads "[your name]".

**Onboarding (Chapter G).** The Playbook acknowledgment points at the new v2.6 PDF in the Liaison
Drive folder (`1KyWDI5j…`); the Training Plan, which had no file, now points at v2.0 (`1_lSNnFm…`),
generalised from the one written for the first liaison (GFC app for time instead of Gusto). The
v2.5 PDF stays in Drive; the connector cannot move it.

## Verified
- `test/liaison_recruiting.test.js`: 8 tests; 5 mutations (inactive filter, escaping, stipend
  line, owner rebuild after load, honorific strip) each fail a test.
- `scripts/verify_liaison_recruiting.js`: 32/32 on the real app with made-up people, in Chromium:
  job page and Careers row, the new liaison first on the task board and preselected on the map,
  a deactivated liaison and a non-sales user left off, playbook and pay sheet content. Run with
  `GFC_LEAFLET_DIR` pointing at a local Leaflet 1.9.4 `dist/` when unpkg is out of reach.

## Open
- The live map's connector (Apps Script) still returns its own rep list; the app's list now wins
  inside the app. Task email notices are sent by the Apps Script, which may not know a new
  liaison's address until it is added there.
- Remote applicants from any state means registering payroll in that state on hire.
