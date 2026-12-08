# Visit log PDFs use the layout already sent to insurers

**Date:** 2026-12-08 · **Owner request:** "fix the visit log formatting... needs to look like the ones sent to Ms. Dorothy"

The reference is the visit-log packet sent with the Sept 1 to Oct 4 LTC invoices: one log per page, the navy GFC header band, "Caregiver Visit Log" with client and date, then The visit (client, caregiver, license level, visit type, visit date, **Time in / Time out with "ET"**, **Hours "4.87 hrs (4 hr 52 min)"**, filed, status in lowercase as filed), Care provided as small round bullets under group headings, How the client was, and the "never edited" closing line on every page. No page counter.

What changed:
- `drawVisitLogPage()` in `pdf-generator.js` draws one log this way. The single-log download and every page of the pay-period PDF both call it, so they cannot drift. A test asserts the two produce the same text for the same visit.
- The pay-period PDF no longer has a summary page or "Visit log N of M" / "Page N of M". Totals live in the spreadsheet.
- The single-log download now looks up the shift's clock row, so it prints time in, time out and hours too.
- Check marks became drawn round bullets. A task not done keeps "(not done)" and a red bullet.
- `exportRow` carries `minutes` (not a spreadsheet column) for the "(4 hr 52 min)" text.

Kept on purpose: the fax in the header reads the current `ORG.fax` (770-275-8991); the October copies printed the old 678 number before it was changed.

SOP-HCS-01 v1.3 (Drive 1o9ltNK-qBr7K4D33107hKAAJ7eKz-1Ku) updates H.4 and Figure 10; v1.2 moved to Superseded/HCS. Register points at v1.3.
