# The living training inventory is a Google Sheet the app syncs both ways

**Owner, 2026-11-30:** "I need a living version ... in the app ... and a spreadsheet version that essentially powers that."

- The office connects a Google Sheet from Training Library (paste the link). The link is stored in `training_inventory_sheet`, never in code.
- **Sync With Sheet** first reads the office columns of the sheet's `Inventory` tab (next step, office note, policy document, sections, link), applies any that differ through the same `TM.setOffice` the library's own editor uses, then rewrites the whole tab from the app. One writer for office fields; the sheet is a second door onto it.
- The app owns every other column (who takes it, format, open to staff, material, people finished). Edits there are overwritten on the next sync, and the header says which columns are editable.
- A blank office cell puts that field back to the library default. An unknown next step or an unknown training id is reported on the card and never applied.
- If the tab's header row has been changed, the sync stops before reading or writing anything (`INVENTORY_SHEET_HEADER_CHANGED`).
- The tab is created on first sync. Other tabs in the spreadsheet are never touched.
- Needs the Sheets scope on the service account's domain-wide delegation (`docs/DRIVE_ACCESS_SETUP.md` step 2). Without it the sync answers Google's own refusal plus a hint.
- Sheet created 2026-11-30: "GFC Training Inventory (Live)" in 06 People/Onboarding/Training.
- Tests: `test/training_inventory_sheet.test.js` (7, fake Sheets client).
