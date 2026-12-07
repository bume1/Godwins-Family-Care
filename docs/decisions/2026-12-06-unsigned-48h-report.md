# Unsigned notes past 48 hours, by clinician (2026-12-06)

The Clinical P&P manual (9.2) says unsigned notes past forty-eight hours are reported to the Clinical Director weekly. The app had an "Unsigned Notes" count with the oldest age, but no 48-hour line and no names, so the report the manual describes could not be produced.

- `reportMetrics.unsignedPastStandard` counts notes unsigned at or past 48 hours from when the encounter was opened, grouped by the documenting clinician (rendering provider), oldest first within a count tie.
- Not counted: signed notes, deleted (voided) encounters, and orders-only visits with no note.
- Served on `GET /api/clinical/analytics` as `unsignedPastStandard`; Reports shows an "Unsigned Past 48 Hours" card, saying so plainly when every note is signed in time.
- The Clinical Director reviews this card weekly. No automatic email was added.

## Document links

This PR first linked Clinical P&P v2.4 and Clinical SOPs Set 1 v1.5. Main has since moved on: it now links P&P v2.5 and splits the SOP set into one file per code (PR #474 and #479). The merge keeps main's links; this PR adds only the report.
