# 2026-12-05 — Lab results view brought to EHR standard

**Asked by:** owner, via the coordinator (Dec 5 2026). The Results tab stays in the app. It is not hidden.

## What changed
- **Flags are computed, never hand-picked.** `buildLabValues` works out H/L/HH/LL from the reference range. A range printed on the report wins over the catalog range, and any flag the filer submits is ignored. Each value carries its own flag, so one report no longer gets a single flag for every value.
- **Interpretation floor.** The filer cannot choose a milder interpretation than the values show. A critical value cannot be filed as normal (`RESULT_INTERPRETATION_BELOW_VALUES`).
- **The catalog grew from 15 analytes to about 50, grouped into panels** (CMP, CBC, lipids, A1c, thyroid, renal, liver, coag, urinalysis and others). Each analyte has reference and critical ranges and, where one applies, a goal.
- **Trend graphs.** Lab Trends draws a line per analyte with the reference band, the goal line and flagged points.
- **Results table:** Date, Test (the ordered test name, never the summary), Abnormal Values, Flag, Status, Reviewed by, Shared with Patient. Rows expand into the report detail. Acknowledging works from the Results tab as well as the Inbox. Each kind of result has its own icon.
- **View Report** opens the filed PDF from the Results tab and the Inbox (`GET /api/clinical/results/:resultId/document`, audited).
- **Portal release (owner decision Dec 5: "On filing, with clinician hold").** A matched result is released to the portal when it is filed. A provider can place a per-order hold with a harm reason (`POST /api/clinical/orders/:orderId/result-hold`). Acknowledging releases a held or unmatched result. Unmatched outside records still wait for review.

## Must not undo
- Never trust a submitted flag. The flag is computed from the value and the range.
- A hold needs a harm reason. A hold with no reason is information blocking under the Cures Act.
- The Shared with Patient column is the coordinator's record in SOP-ORD-03 Part I. Do not drop it from the table.

## Verified
- New tests in `test/results_view.test.js` (19 tests), plus updates to the existing tests.
- `scripts/verify_results_view_render.js` passes 45/45 in Chromium, run as provider, RN and coordinator.
- Lab-orders probe 47/47, inbound-fax probe 19/19.

## SOP
SOP-ORD-03 v2.9 (Drive Current, file 1v89ltzaiWrUf_KQryWixwnXrfAVwRUie) documents the finished process with new screenshots. v2.8 moved to Superseded.
