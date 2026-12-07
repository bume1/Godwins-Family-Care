# Patient calls and texts on the Main and 346 lines reach the chart for every patient

Owner report, 2026-12-07: "calls and texts from patients to the main line or coordinator line are supposed to save to the chart, why isn't this happening for all patients?"

**Why it was not happening (diagnosed against Quo's own history since Nov 20):**
- A call or text was matched only on the patient's login phone, intake "Home phone", profile phone, and a designated POA's phone. Most patients call from a cell that is on none of those, and family who are not POA were never matched. Those events were dropped.
- A call nobody answered (missed, voicemail) was dropped on purpose (`not_answered`), so it never appeared on the chart at all.
- A number on nobody's file was dropped without a trace. `sms_events` records the outcome but not the phone, so the office could not see which numbers were missing.
- Nothing showed whether Quo was reaching the app.

**What was decided:**
- **A patient file can hold other numbers** (`client.alternatePhones`, `{phone, label, addedAt, addedById, addedByName}`). `quoSms.phonesForClient` reads them, so texts and calls both match.
- **Calls (not texts) also match family on the file and the intake primary/emergency contacts** (`quoSms.matchCallPhone`). The row is marked `with_contact` and the relationship is shown. Texts from a contact are NOT put in the patient's Care Team thread: that thread is the patient's and POA's conversation.
- **The patient's own number, then a POA, always wins over a contact.** A number that matches two patients is still never guessed.
- **A call nobody answered is a MISSED row** on the chart (`status: 'missed'`). It has nothing to document: the document and dismiss routes refuse it.
- **A call or text from a number on nobody's file is kept** in `quo_unmatched` (PHI), except numbers that belong to staff or a veteran on the IME roster.
- **Admin Hub → Notifications → Settings → "Calls and Texts Not on a Chart"** (admin only): webhook health (last event from Quo, last 30 days charted), numbers not on file with a patient picker, the other numbers on patient files (removable), and a backfill. Assigning a number adds it to the file, files everything that was kept for it, and reads Quo's history for it. "Not a patient" stops keeping that number (`quo_unmatched_ignored`).
- **Backfill** reads Quo's REST history (calls, texts, call summaries, transcripts) for every number on every active patient's file on both lines, and runs each through the same handlers the live webhook uses. **A backfilled text notifies nobody, hands off to nobody and never changes anyone's text setting** (`filed_late: true`). Re-running it files nothing twice.

**Must not undo:**
- A contact's text never goes into the patient's thread.
- A number on two files is never guessed between, and the assign route refuses a number already on another patient's file (`PHONE_ON_OTHER_FILE`).
- Backfill never notifies or hands off.

**Verified:** `test/quo_chart_match.test.js` (10 tests through the real router over HTTP, stored rows read back), `test/chart_communications.test.js` repointed (missed calls are no longer dropped). Mutations caught: backfill notifying, backfill skipping the late-file branch, unmatched calls not kept, the other-file refusal removed, staff numbers kept, direct match ignored, missed calls read as answered. One guard is defensive and survives mutation: `duplicate_call` sits behind the webhook dedupe. Full suite: the only 2 failures also fail on `main`.

**Open for the owner:** run the backfill once deployed; assign the numbers the card lists (prospects such as frequent callers who are not clients stay unassigned or are marked "Not a patient"); confirm the Quo webhook covers both lines with `call.completed`, `call.summary.completed`, `call.transcript.completed` and `message.received`.

## SOP and training

- New SOP-OPS-02 "Patient Calls and Texts on the Chart" (TRN-621, office READ for admin and manager), registered in `onboarding/sopRegister.js` and `onboarding/modules.js`.
- SOP-CM-01 moved to v1.2: section C.4 now covers family and contact calls, missed calls and numbers added through SOP-OPS-02.
- Verified: `test/quo_chart_match.test.js`, the repointed `chart_communications` tests, and `scripts/verify_quo_unmatched_render.js` (26/26 at 1440px and 390px). Full suite 4785 pass; the 2 remaining failures fail on main too.
- Quo webhook check: the server reads Quo's own webhook settings (GET /v1/webhooks with its key) and reports, per line, any of the four required events not sent to this app. Shown on the admin card and at public `/healthz/quo-webhook` (names and gaps only, never a URL, key or id; 503 when something is missing; cached 10 minutes).
