# Contractor planned hours (optional)

**Date:** 2026-12-02 · **Owner ask:** an optional place for contractors to note planned weekly hours so the office can plan coverage.

## What it is
- My GFC → Hours & Pay → **My Planned Hours**, shown only to 1099/hybrid contractors (`pp.isContractor`).
- This week plus the next three, Monday week start (Georgia's date). Hours 0–80, quarter-hour, optional note (300 chars). Empty both boxes to clear.
- Office view: Payroll → Contractors, above the invoice list, behind `requireTimesheetViewer`.
- Collection `contractor_planned_hours` (not PHI), registered in `dataMigration.js`.

## Must not undo
- **It is the contractor's own estimate, never a schedule or minimum.** GFC does not set a 1099 contractor's hours (classification risk). The wording on the card says so and a test pins it.
- **Pay never reads it.** Pay comes from Apploye hours and the approved invoice. A test fails if any other route reads the collection.
- The activity log records that a week was set or cleared, never the hours or note.
