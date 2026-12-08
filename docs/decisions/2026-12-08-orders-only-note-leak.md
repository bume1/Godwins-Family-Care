# 2026-12-08 — A signed orders-only visit showed another visit's note

**What happened.** After an orders-only visit was signed, its Note panel showed a care-team call note from a different visit. Nothing was written to the orders-only visit. The display read OpenEMR's soap_note LIST for the encounter, and that list can return another encounter's note when form ids collide (`openemr.getSoapNotes`, known since 4.4). Signing added a form row to the encounter, which created the collision. The other note is untouched in its own visit.

**Fix.** `soapListFallbackAllowed(record)`: the list is read only for encounters documented before 4.4, whose record never stated a note sid. An orders-only visit, a record with an app note, or a record that states `narrativeNoteSid` (null included) never reads it. Both readers (encounter detail, sign readiness) go through it, and a test fails if a third reader appears. An orders-only visit now says "Orders only. This visit has no note." instead of the "signing requires one" warning.

**Not affected.** Requisitions never read soap notes.

**Verified.** 4 tests, 4 mutations caught; verify_new_order 92/92; verify_note_lifecycle unchanged from main (260 pass, same 2 pre-existing failures).
