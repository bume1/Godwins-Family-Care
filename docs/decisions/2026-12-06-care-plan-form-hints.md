# Care plan form: guidance behind the "?" Hint

Date: 2026-12-06. Found on the clinician walkthrough as TEST Provider.

The Write Care Plan form showed three standing instruction texts to clinicians:
the save requirements paragraph, the "Evidence behind these suggestions" list,
and "Adds the usual problem, goals... Edit or remove anything before signing."
That breaks the owner rule of 2026-12-05 (no instructional statements in
non-admin views).

All three now sit in the shared `Hint` component: the Super Admin sees the full
text, everyone else a "?" bubble with the same words. Content is unchanged; the
pathway sources still show on each chip's tooltip. Sections still carry their
own "required" marker, so nothing a clinician needs to save is hidden.

Guard: `test/care_plan_catalog.test.js` fails if any of the three returns as a
standing paragraph or control (confirmed to fail on the old form).
