# Patient texts handed to the right coordinator as they land (2026-12-03)

**Owner request:** "need us to fix the quo webhook so this happens": patient texts on Main or 346 are flagged and sorted as clinical or clinical operations; clinical goes to Dr. Eldeeb (Clinical Care Coordinator), clinical operations to Marjorie (Clinical Operations Coordinator), as a handoff with the patient's name, callback number and a one-line reason, with no clinical details. This replaces doing it from a tracker that checked the lines 8 times a day.

**Owner decision (decision card, 2026-12-03): send right away.** The tracker had to wait for the owner's yes because a scheduled check cannot send. The webhook can, so each handoff text goes the moment the text arrives.

## What changed

- **The Main line is read.** `handleQuoEvent` used to drop every text that was not on the Care Team (346) line as `other_line`. It now reads both `quoSms.gfcLines()`. A patient text on Main lands in the patient's Care Team thread exactly like one on 346, and a reply typed in the Quo app on Main is recorded the same way. Replies the app sends still leave from the Care Team line only.
- **`textHandoff.js` (pure)** sorts a text and words the handoff:
  - Urgent words (fell, chest pain, can't breathe, 911, suicide, ...) are clinical, priority urgent, reason "Urgent: call back now".
  - Any clinical word wins over any operations word.
  - A text it cannot place goes to clinical ("General message, please read").
  - The reason is always a fixed label from the file, never words from the message. The handoff text reads: `GFC patient text on the Main line: <Name>. Call back (404) 555-0100. Reason: Medication question. Open: <tasks link>`.
- **Each handoff is a text plus a to-do** (`clinical_tasks`, category Call, priority soon or urgent), assigned to the recipient and authored by `Patient text (Quo)`. The to-do holds the full message; only its assignee can see it (clinicalTasks rule 1).
- **Texts in a row join the open handoff** for that patient and recipient within two hours: the message is added to the to-do and nobody is texted again. An urgent text never joins; it always texts.
- **A number not on file** is texted to its recipient as "a number not on file" with no to-do, since a to-do is always about a patient.
- **Never a handoff:** a number on a staff user record (a coordinator replying to a handoff, a caregiver) or on the IME veteran roster (a veteran answering the check-in text). STOP and START are never handed off.
- **Who receives each kind is an admin setting**, `text_handoff_settings`, at Admin hub → Notifications → Settings → Patient Text Handoffs. `GET/PUT /api/admin/text-handoffs`, admin only. Only an active member of the clinical team (anyone `clinicalRoles.canManageTasks` allows) can be chosen. Unset means nothing is sent and the handoff row says `no_recipient`.
- **Every handoff is a row in `text_handoffs`** (outcome, route, reason, recipient, whether the text went and why not). The card shows the last 25. The audit log records that a handoff happened and to whom, never the message.

## Must not undo

- The handoff text names no symptom, medicine or result. The reason comes from the fixed list.
- Unsure goes to clinical.
- A handoff failure never fails the webhook; the message is already in the thread.

## Open for the owner

1. **Set the two recipients** in Admin hub → Notifications → Settings once this is deployed. Until then no handoffs are sent.
2. **Each recipient needs a US mobile number on their user record.** Without one they get the to-do but no text. Dr. Eldeeb is outside the US per the CCM program page; the app only texts US numbers.
3. **The sort is keyword rules**, readable in `textHandoff.js`. If texts land in the wrong queue, the fix is a word in that file.
4. **The Quo webhook must include the Main line and the 346 line**, with `message.received` ticked, or Quo never tells the app about the texts.
5. **A container rebuild on the EC2 box**; `git pull` alone changes nothing.
