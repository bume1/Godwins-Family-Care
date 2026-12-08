# 2026-12-08 — Files attached to an order travel with its requisition

**Owner rule.** A referral goes out with its face-to-face note. Files attached to an order (Files on the order detail) were stored and filed to the chart but never faxed: the RingRx fax carried only the cover page, the requisition, and chart results chosen at order time.

**Now.** `orderFilePages.collectOrderFiles` reads each order file from Drive in attach order. A PDF goes as it is; a JPEG or PNG becomes one Letter page. They follow the requisition (after any chosen results) and get the same patient identifier strips. The cover's page count includes them. The opened requisition (for a manual fax) carries them too, so both doors send one document.

**A file that cannot be read stops the RingRx send** (409 `ORDER_FILE_UNREADABLE`, naming the file). It is never dropped quietly. The success message names the files that went.

**Verified.** 3 tests, 4 mutations caught; referral, RingRx, destination and requisition suites pass. `scripts/verify_ringrx_fax.js` fails the same way on main (pre-existing).
