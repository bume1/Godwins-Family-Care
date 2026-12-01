# Website feedback form for patients, families and veterans (owner, 2026-11-29)

**Ask.** "A feedback form I can have vets submit reviews to, to route to our Google pages", widened the same day to "all patients, with an option specially for the vets". First use: a Savannah veteran.

**What was built.**
- `/feedback` on the public website (`website/pages/feedback.html`), plus `/feedback/veterans`, which opens with "Veteran (VA exam)" chosen. Short links `/review`, `/reviews` and `/veterans/feedback` redirect there.
- `POST /api/website/feedback` stores each submission in `website_feedback` (PHI, registered in `dataMigration.js`) and emails the office, marked PHI with a vague fallback, the same pattern as the contact form. Rules live in `websiteFeedback.js`.
- Fields: who they are (required), where they were seen, a 1 to 5 rating, comments (a rating or comments is required), optional name, an opt-in to be quoted on the website (shown as first name and last initial, or Anonymous), and an opt-in follow-up with email or phone.

**Rules that must not be undone.**
- **No review gating.** Google's policy bans sending only happy reviewers to Google. Once `GOOGLE_REVIEW_URL` is set, the thank-you screen offers the Google link to every submitter, whatever the rating. A test fails if the link is tied to the rating anywhere.
- **No health details asked.** The form asks nothing clinical and tells people to leave medical details out. The veteran note says the form goes only to GFC, not to the VA or the exam vendor, has no effect on the claim, and that exam results cannot be discussed here.
- **Quoting needs permission.** `publishOk` is opt-in; nothing is published automatically.

**Why the Google link is a setting and not live.** GFC's only Google Business Profile (Atlanta, 4300 Paces Ferry) was suspended on 2026-05-16 and the appeal was denied on 2026-07-06. Until it is reinstated there is nowhere for a Google review to go. When it is, set `GOOGLE_REVIEW_URL` to the profile's "Ask for reviews" link and restart; no code change.

**Open for the owner.**
- Nothing on the site links to `/feedback` yet; share the link or a QR code directly.
- There is no staff screen for `website_feedback` yet (the office gets each one by email), the same as the contact form.
- VES and Loyal Source contracts may limit contacting claimants after an exam or using their contact details for marketing. Confirm before texting or emailing veterans the link; handing a QR card at the visit avoids the question.
