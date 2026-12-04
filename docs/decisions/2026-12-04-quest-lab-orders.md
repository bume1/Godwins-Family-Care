# Quest lab orders: draw site, Quanum requisition #, collected, values and trends

Date: 2026-12-04 · Owner-directed (2026-11-30 Quest/iPrescribe alignment; 2026-12-04 "complete the prescription, imaging and orders builds")

## What changed

- **A lab order carries a lab block** (`labOrders.js`): performing lab (Quest or another lab, named), draw site (in-house or Quest PSC), fasting, bill-to (insurance, patient, GFC client bill), Medicare ABN (not needed, needed, signed, refused) and specimen notes. All optional at ordering except a name when the lab is not Quest. The options are SERVED (`/api/clinical/status` → `labMeta`); the page names none of its own.
- **A Quest lab is placed in Quest Quanum, not faxed.** It has no requisition of ours and no Mark Faxed. Staff enter the **Quanum requisition #** (`POST …/orders/:id/lab-submitted`), which moves it to `submitted`. A correction keeps the old number in `requisitionHistory`. **One number, one order**: a number already on another order is refused (`LAB_REQUISITION_IN_USE`). A lab sent to another lab is still faxed as before.
- **Specimen collected** (`POST …/orders/:id/collected`): needs the draw site, a date that is not in the future (judged in **Georgia**), optional time and note. **An ABN that is `needed` or `refused` blocks the draw**: drawing first and asking after is exactly the case where the patient cannot be billed. The overdue clock for a lab starts at the draw when there is one.
- **Lab details editable after ordering** (`PUT …/orders/:id/lab-details`): only the lab block, every change kept in `labHistory`, locked once resulted or cancelled; a collected specimen keeps its draw site.
- All three routes: `requireClinicalDocumenter` + `requireOrderCoordinator`, the care-team loader, `refuseUnlessCoordinator`, and an activity row carrying the requisition # (never a value).
- **Results find their order by requisition #.** The unmatched-result route accepts `requisitionNumber`; a number on another patient's order is refused (`LAB_REQUISITION_WRONG_PATIENT`), the same rule the `GFC-ORD` reference follows. New screen: **File a Lab Report** on the Results tab (the route had none).
- **Key lab values, staff only.** A lab result may carry values from a fixed catalog (`LAB_VALUE_CATALOG`: A1c, glucose, lipids, renal, electrolytes, Hgb, TSH, vitamin D, UACR) with fixed units, plausible ranges and an H/L flag. A typo is refused by name rather than stored, because it plots. **Lab Trends** on the Results tab shows each series. `values` and `requisitionNumber` are in `RESULT_CLINICIAN_ONLY_FIELDS`; the patient portal never receives them. The PDF stays the record.
- **The page's "today" is Georgia's** (`todayYmd` now reads `GFC_TIME`). It was the device's date, so a coordinator working from another time zone defaulted a collection date the server read as tomorrow and was refused. Found by the browser probe, which runs in UTC.
- **Phone fixes found by the probe:** the patient banner squeezed the name and identity line to one letter per row (the name block now has a width floor, so the buttons wrap); the lab value row now stacks the test picker above the number on a phone.

## Must not undo

- A Quest lab never offers Mark Faxed or our requisition PDF.
- An unsigned or refused ABN blocks Record Collected, on the server and on the page.
- A requisition # belongs to one order; a report carrying another patient's number is refused, never filed.
- Lab values never reach a patient payload.

## Verified

- `test/lab_orders.test.js` (16 tests), 13 of 13 mutations caught; 5 existing guards repointed (social_work canAdvance count, order_destination requisition link, and three in order_requisitions/clinical_results/care_team_patient_scope), none loosened.
- Full suite 4,400 pass, 0 fail.
- `scripts/verify_lab_orders_render.js` 29/29 in Chromium with the real `labOrders` module applying every step; `scripts/verify_coordinator_orders_render.js` 25/25 (its fax scenario now uses a non-Quest lab).

## Not proven here

- Quest Quanum itself (no API; the number is typed by a person).
- A real report filing into OpenEMR.
