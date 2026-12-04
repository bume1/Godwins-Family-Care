# The clearinghouse row reads the Availity mailbox (2026-12-04)

Owner question: the Billing connection check said "Set up the clearinghouse (Availity) in OpenEMR's X12 partners" after Availity was already set up and the mailbox connected.

- The row was static (`outside`), written before the Availity partner and the mailbox existed. It now reads the mailbox the app owns (`rcmMailboxView()`), the same data the Availity Mailbox card shows.
- Green only after a good mailbox check, with its time. Not connected, an expired password, or a failed last check block; saved but never checked, or switched off on the server, are unknown. A connected row never asks to be set up.
- The 837 still goes from OpenEMR's Billing Manager (Generate X12), which OpenEMR sends to Availity itself. OpenEMR has no API to trigger it, so that one press stays in OpenEMR; the row says so.
- Tests: `test/billing_page.test.js` (every mailbox state, and the route reads the mailbox). Two verify scripts repointed from the old `outside` assertion.
