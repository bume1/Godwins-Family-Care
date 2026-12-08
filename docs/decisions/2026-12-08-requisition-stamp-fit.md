# 2026-12-08 — Requisition stamp line no longer overlaps the order reference

The running identifier line at the top and bottom of every requisition page
shares its strip with the order reference. A long plan name ("<Plan> ID <n>")
ran the line under the reference, so neither read cleanly on a fax.

- `stampRequisitionPages` now fits the line to the room left of the reference:
  full label first, then the plan name dropped from the label ("ID <n>"), then
  tighter separators. It never goes below the 10pt fax floor and never drops
  the member ID itself.
- Test: `order_requisitions` "the stamp line never runs into the order
  reference", mutation-checked against the old stamper.
