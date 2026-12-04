# GFC cover page on every app-sent fax (2026-12-04)

Owner: "cover page included" and "it should make sure to include the provider's name".

- `faxCover.js` draws the cover and `withCover()` puts it in front of the faxed PDF. RingRx is sent `ringrxCover: false`, so it adds no second cover and none of its cover fields go out.
- The cover shows: recipient, recipient fax, GFC name/address/phone, return fax (from `requisition_settings`, never a literal), ordering provider of record with credential and NPI, who sent it, Eastern date/time, page count including the cover, and the GFC order number. It ends with a boxed HIPAA confidentiality notice.
- **No patient information on the cover**, even if a caller passes it (the field list is fixed). Fax-safe: black ink only, 10 pt or larger.
- **The chart copy stays the requisition without the cover.** Only the faxed copy carries it.
- An optional `coverNote` in the fax route body prints as a short message.
- Verified: `test/fax_cover.test.js` (7, rendered and read back), `test/ringrx_fax.test.js` (+3), `scripts/verify_ringrx_fax.js` 29/29 reading the faxed PDF's page 1. Five mutations caught; the black-ink test first proved nothing (compressed streams) and now inflates them.
