# Countersignature record named the countersigner's title as the document

Found 2026-12-02 in an end-to-end test of the document signing flow (send, staff sign, GFC countersign) on a local copy with test data.

The record page added at countersigning printed `Document: ${record.title || record.documentTitle}`. Both callers (`routes/staffPortal.js` and `routes/staffOffers.js`) pass the countersigner's job title as `title` and the document's name as `documentTitle`, so the page read "Document: CEO" whenever a title was typed. This affects every fully executed copy, including offer letters.

Fix: the record names `documentTitle`, and the countersigner's title is its own "Title:" line when one is given. The existing test passed the document's name as `title`, which is why it never caught this; it now passes both and asserts each. Mutation-checked: restoring the old line fails the test.
