# Unsigned notes past 48 hours, by clinician (2026-12-06)

The Clinical P&P manual (9.2) says unsigned notes past forty-eight hours are reported to the Clinical Director weekly. The app had an "Unsigned Notes" count with the oldest age, but no 48-hour line and no names, so the report the manual describes could not be produced.

- `reportMetrics.unsignedPastStandard` counts notes unsigned at or past 48 hours from when the encounter was opened, grouped by the documenting clinician (rendering provider), oldest first within a count tie.
- Not counted: signed notes, deleted (voided) encounters, and orders-only visits with no note.
- Served on `GET /api/clinical/analytics` as `unsignedPastStandard`; Reports shows an "Unsigned Past 48 Hours" card, saying so plainly when every note is signed in time.
- The Clinical Director reviews this card weekly. No automatic email was added.

## Clinical P&P v2.4 and Clinical SOPs Set 1 v1.5 linked

The onboarding sources now point at the reissued copies in Drive Current (manual `1B-PViR_yTzy6JyCnBXbPJskNRv5QybKx`, SOP Set 1 `1s1gHQ2HSo7oyhwZ9UkTIA3O2hiV9PNQD`); v2.3 and v1.4 moved to Superseded. The clinician acknowledgment stays at v2.2 until the owner decides whether v2.4 needs a new signature.
