# Reports: screening completion and miles driven are computed

**Date:** 2026-12-06 · **Owner:** "screening completion and routing provider ... in the reports section ... just make sure it works."

Both tiles read "Not available" because neither source existed. Both do now:
scored screening templates (PR #450) and road routing on Amazon Location (PR #455).

## Screening completion
- A visit is DUE a screening when its visit type requires a Cognitive
  Assessment, Depression Screen, Functional/Fall Risk or Screening Scores
  section (today: the Annual Wellness Visit and the psychiatric initial visit).
- It is COMPLETE when a scored screening answers every required one, with the
  same instrument mapping the sign gate uses (Mini-Cog, PHQ-2/PHQ-9, STEADI,
  any screening).
- Only signed, undeleted visits in the eight-week window count. No visits due
  reads as a dash, never 0%.
- A new card lists every screening recorded in the window by instrument, with
  positives, and which screening is most often missing.

## Miles driven
- By road, between visits: each clinician's arrivals on one Georgia date, in
  arrival order, at homes with coordinates. Days with fewer than two such stops
  have no drive to measure.
- Each day is routed once and remembered by its stops, so a reload does not ask
  AWS again. Routing not configured still reads "Not available".
- The drive from home to the first visit is not counted (the app does not know
  where a clinician starts).

Code: `reportMetrics.js` (pure), `milesDrivenSince` in `server.js`, the Reports
view in `public/clinical.html`. Tests: `test/report_metrics.test.js`; the
`clinical_workspace_412` guard was repointed from "always unavailable" to the
rule that still holds.
