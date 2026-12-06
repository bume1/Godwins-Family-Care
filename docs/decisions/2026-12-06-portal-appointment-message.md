# Patient portal: quick message about an appointment (2026-12-06)

Owner ask: give patients and family a quick way to message the team about appointments.

- Home (under Upcoming Appointment) and Schedule each have one button, "Message Us About an Appointment".
- It opens Messages straight into a new **Support** message (the office books visits), with "About my appointment: " already typed. The person edits it freely.
- The server still decides whether this login may start a Support thread. If not, the normal message list shows.
- Plain navigation to Messages never prefills anything (`msgStart` resets on every other navigation).
- `gfc-messaging.js` gained an optional `startText` mount option, used only when `startCompose` opens the composer.
- No SOP covers patient-portal use today; flagged to the owner.

Tests: `test/portal_appointment_message.test.js` (4; the prefill line removed fails one). Rendered in Chromium with note-format.js loaded: the composer opens on Support with the words in the editor.
