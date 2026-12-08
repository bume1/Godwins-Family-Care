# Website feedback form ready for a send to past patients (owner, 2026-12-08)

**Ask.** "Make sure the form is robust so I can send it out in a blast message" to past patients. The Google button stays off. Add Buckhead.

**What changed.**
- **No lost responses.** The form, and the contact form, stored every response by reading the whole list, adding one row and writing it back. Two people sending at the same moment would lose one. Every write to `website_feedback` and `website_contact_messages` now goes through one in-process chain (`withWebsiteFormLock`). Proven: 40 simultaneous sends, 40 stored.
- **Rate limit 20 an hour per address** (was 5), so a facility or a family on one Wi-Fi is not turned away. The honeypot still catches bots.
- **Buckhead** is a location (`buckhead`, "Atlanta (Buckhead)").
- **Send tag.** A link can carry `?src=dec-2026-patients`; the tag is kept on the response (lower-case letters, digits and dashes only, 40 characters) so results can be read per send.
- **Office list: Clients & Patients → Feedback** (`/clients?tab=feedback`). Anyone with the Clients module (admin, manager, care coordinator by default). Totals (responses, average rating, needs follow-up), filters (Needs Follow-up, New, All), a send picker, and on each response Mark Reviewed and Record Follow-up. A follow-up needs a note; every step is kept with who and when. `GET`/`PUT /api/gfc/admin/website-feedback`, gated `requireFeedbackStaff`, list reads audited.
- **Needs follow-up** = asked for a call back, or 1 to 2 stars (`websiteFeedback.needsFollowUp`). Those sort first, and the office email headline starts "Needs follow-up:" with an Open Feedback button.
- **No disclaimer text on the public form** (owner rule, 2026-12-05): the veteran note, "leave out medical details" and the 911 line are gone. The form still asks nothing clinical.
- Contact details are only sent when the person ticks the follow-up box.

**Rules kept.** No review gating (the Google link, when set, still goes to every submitter). Quoting stays opt-in.

**Not for exam veterans.** The VES Group Management Services Agreement (Exhibit B §7, Exhibit C §5, §8) and the Loyal Source VA Contractor Rules of Behavior limit veteran information to performing the exam contract. Do not text or email VES or MDE exam veterans this link using contact details from those exams.

**Verified.** `test/website_feedback.test.js` (19), full suite 4875 pass / 0 fail, and `scripts/demo/verify_website_feedback.js` on the real app (in-memory store, TEST data): 60 checks, desktop and phone.
