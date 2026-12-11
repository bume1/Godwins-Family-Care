# Staff bios on About, testimonials on Home (2026-12-10)

Owner: "How do we get the bios and headshots submitted to the app from staff members onto our About page? Same for feedback given thus far we can highlight on website while getting [the] Google review page up."

## What was built
- **Admin Hub → Website** (Super Admin only; sidebar on desktop, Dashboard tile on a phone). Two lists:
  - **Team Bios on the About Page**: every active staff member with a bio or photo from My GFC → My Profile. Publish / Publish Update / Remove / Order. Published bios appear under "Our Team" (owner rename, Dec 10) after the hand-written Leadership section.
  - **Testimonials on the Home Page**: feedback responses where the person gave permission. Show on Website / Hide. Up to 6 at a time, next to the three stories already on the page.
- `websiteShowcase.js` holds every rule; `routes/websiteShowcase.js` the routes; `website.setSectionLoader` adds the sections as the page is served (a failed load serves the page as written).

## Rules that must not be undone
- **A bio is a snapshot.** Publishing copies title, bio and photo. A later edit in My GFC is not public until the Super Admin presses Publish Update. Admin shows "Updated since published"; My GFC shows "Update waiting for approval".
- **The public headshot URL uses a random `publicId`, never a user id**, and answers only for a published snapshot.
- **Leadership is not offered** (names read from the page's `ab-founder-name` headings) so nobody shows twice.
- **A testimonial is never edited.** Escaped, paragraphs kept, word for word. Only name-as-chosen, a short role label and the stars leave the server; the signed name, email and phone never do.
- **A veteran's words can be shown, but never their name** (owner, Dec 10 round 2, reversing the first build's full exclusion). Any row with `who === 'veteran'` or an exam-program link tag is shown as "Anonymous · Veteran" whatever was chosen; the form hides the name choice for veterans and the server forces `nameAs: 'anonymous'`. Veterans still sign the permission. Bianca was told this sits close to the VES / Loyal Source marketing limits.
- **Seminar feedback goes in the Home page's Long-Term Care Seminars section**, not the family stories. That section (`#ltc-seminars`, in `home.html`) carries the two Sanford Estates flyers (`wp-content/gfc-seminars/ltc-seminar-flyers.webp`, speaker caption corrected to "Dr. Bianca G. C. Ume, MBA, MS / Chief Executive Officer") and primary-care copy. No wellness exam content (owner).
- **Patients and family members need the signed permission (consent version 2)**: the form states what is posted, where, that care does not depend on it, how to withdraw, that it ends in three years, and that public posts can be re-shared; the person types their full name. Stored with the exact words in `publishConsent`. Responses on the older one-line checkbox can still be shown for partners, seminar guests and others, not for patients or families. Expired permission hides automatically.
- The Home page's old "Google Reviews" link (the profile is suspended) now points to `/feedback`.

## Verified
- `test/website_showcase.test.js` (11 tests) plus the existing website and orphan-route guards; full suite run.
- `scripts/demo/verify_website_showcase.js`: real app, in-memory store, stubbed Drive, Chrome at desktop and phone, 71 checks, screenshots.
