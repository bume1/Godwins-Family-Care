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

## Also: the chief complaint "from intake" badge

The New Patient note marked Chief Complaint "FROM INTAKE — TAP TO CONFIRM"
even when intake supplied nothing, and the badge stayed after the clinician
typed their own text. Now the field is shown plainly when intake gave no
chief concern, and typing in it counts as confirming it. Guard:
`test/hp_prefill_badge.test.js` (fails on the old code).

## Also (walkthrough video 5)
The imaging-centre box on New Order and the referral "Agency not confirmed yet" box printed their how-it-works sentence on screen for clinicians. Both now sit behind the "?" Hint (Super Admin still sees them in full).

## Also (walkthrough video 6, referrals)
- Order detail no longer lists internal record ids (any `*Id` key, e.g. Referral Provider Id) and shows Destination as "Outside provider" / "Our care team" instead of `external` / `internal`.
- The saved-fax line on the referral form keeps the fax number on screen; "a change typed below applies to this referral only" moved behind a Hint.

## Walkthrough video 7, standing orders

- **Named patients can be chosen.** "Named patients only" could never be saved: the server needs `namedClientIds` and the form had no picker. It has one now.
- **Form guidance sits behind Hint**, the executor wording kept for the existing authoring test.
- **A bare expiry date is an Eastern calendar day.** `12/31/2026` was stored as UTC midnight, so the protocol lapsed at 7 PM on Dec 30 and displayed as Dec 30. A bare `expiresAt` is now the last instant of that day in Georgia and a bare `effectiveAt` the first. The expired refusal and the order form's "Expires" line show the Georgia date. Protocols already saved keep their stored instant; revise to correct one.

## Walkthrough video 8, results

- The results inbox said a critical result escalates "after 0.25 hours" and an abnormal one "after 1 business days". It now reads "15 minutes" and "1 business day", and the escalation note and the attach-result interpretation guidance sit behind Hint.
- "Shared with Patient" on the chart's Results table is the clinician's record of telling the patient (phone, video, in person, portal message). It is separate from the portal release, which happens on filing. Not changed; the SOP explains it.
