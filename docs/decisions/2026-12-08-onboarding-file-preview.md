# Onboarding task files open on the page (2026-12-08)

Owner report: files attached to onboarding tasks were not opening. The server answered every file correctly (200, inline). The page did not: `openFile` in `onboarding.html`, `staff-library.js` and `my-gfc.js` fetched the file and clicked a hidden `download` link, so a laptop saved it somewhere without showing it and a phone or the in-app browser often did nothing. The client page had the same defect, fixed in #486 with `DocPreviewHost`; the staff side never got it.

- `public/file-preview.js` is the one staff-side preview: a picture shows in place, a PDF is drawn page by page through `/pdf-pages.js` (every page readable on a phone; the browser's own viewer is the fallback), anything else offers Download. Open in New Tab and Download sit beside every preview. The page passes its own `getToken()`; the token travels in the header only.
- Onboarding task files, course certificates, training material (office and staff) and My GFC documents, signed copies and pay stubs all open through it. The My GFC hours spreadsheet stays a download.
- `routes/onboarding.js` types a served file by its bytes first (`typeOf`), so an older row stored as octet-stream (a phone photo with no extension) still previews.
- Verified: `test/onboarding_file_preview.test.js` (5 tests, mutations caught); `scripts/demo/verify_onboarding_file_preview.js` 40/40 in Chromium, staff and office, laptop and phone, PDF and an extensionless phone photo, with no download fired.
- The file row in a task now shows the name over its date, so rows line up whatever the name's length (the dates sat at different positions before).
- SOP-ONB-05 to 07 is v1.5 (Drive 1NkqFt5L4_oe3OgrDuTBnul69gZvqoVIz): Part C says how to open a file on a task, with Figures 3 and 4. v1.4 moved to Superseded/ONB; `onboarding/sources.js` points at the new file.
