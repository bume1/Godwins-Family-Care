# Recruiting: the pipeline sheet can catch up (2026-12-04)

- The pipeline sheet copy failed for every candidate until the Sheets scope was added to the service account's domain-wide delegation and the Sheets API was enabled (owner approved, 2026-12-04). A copy only ran when a candidate changed, so the rows that failed never caught up.
- `POST /api/recruiting/sheet/sync` (recruiters) sends every candidate whose sheet copy is missing or failed, one at a time, and stores each outcome. `GET /api/recruiting/applications` returns `sheetBehind`, and the Recruiting page shows "N candidates are not in the Recruiting Pipeline sheet yet" with an **Update Sheet** button.
- An office-added NP or PMHNP whose name is already on the hand-kept **NP Priority** tab is left there: nothing is written to NP Priority (its columns differ and the office keeps it) and no second row is added to Clinical & Liaison. The record carries `sheet.handKept = 'NP Priority'`.
- Identity fields still never reach the sheet; the route test asserts it.
- Verified: recruiting unit tests 19/19 (mutation: dropping the NP Priority check fails the new test), full suite 4519/0, `scripts/demo/sop_recruiting.js` 106/106 including the Update Sheet flow in a real browser.
