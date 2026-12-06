# Return fax is the RingRx line, (770) 275-8991

Owner, 2026-12-06: the return fax on orders and their cover pages is the RingRx clinical fax line.

- The live requisition setting still held the original seed, (678) 692-7445, so every requisition and every RingRx cover page printed the old number.
- `ORG.fax` (consent-text.js), the ROI org block (pdf-generator.js) and the portal ROI footer now read 770-275-8991.
- The seed never overwrites a stored value, so `seedReturnFax` now replaces a stored number that is a RETIRED seed (`RETIRED_SEED_FAXES`) when no admin ever saved it (`updatedBy` empty). An admin who saved a number on purpose keeps it. The row records `replacedSeed`.
- The cover page reads the same setting as the requisition, so one boot fixes both.
- Tests: A8 retired-seed case, A6 renders (770) 275-8991, the "number in no source file" guard now watches the new number.
