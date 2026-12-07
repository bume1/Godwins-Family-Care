# A 1099 contractor on an employed chapter gets contractor rows (2026-12-07)

Owner-directed while readying Dr. Eldeeb (care coordinator, 1099 contractor living outside the U.S.).
Chapter F (Non-Clinical, Employed) assumed W-2, so a contractor coordinator was asked for a Form I-9,
a Form W-4, an exempt / non-exempt classification and the app's time clock. None of those apply.

## What changed
- `contractor` is a track input, read by the server from the account's W-2 / 1099 setting on User
  Management (`employmentType === '1099'`), the same field the staff clock and payroll read. Setup
  cannot set it (it is reset to false there, like `careCoordinator`).
- A row may carry `forContractor`. For a contractor, four Chapter F rows read as their contractor
  version, with the SAME id and steps so anything already recorded stays where it is and the offer
  signer still ticks F.5.01:
  - F.5.01 Independent contractor agreement
  - F.5.02 Contractor classification
  - F.5.03 Tax form and payout details (Pay Setup W-9 slot, which a W-8BEN satisfies, plus how they are paid)
  - F.6.03 Hours in Apploye (links Hours & Pay; SOP-PAY-07)
  Each has its own description (`<id>.contractor` in descriptions.js).
- The track's chapter relationship reads `1099`, so the board and the person's page say
  "Contracted (1099)" rather than "Employed (W-2)".

## Not changed
- Background check (F.5.04), the NDA (F.5.08) and policy acknowledgments stay for contractors.
- Phase titles stay as the Playbook names them.

## Verified
`test/onboarding_contractor_rows.test.js` (6, two mutations each caught), a route test in
`onboarding_routes.test.js`, and `scripts/demo/verify_contractor_checklist.js` driving the real app
in Chromium (board label, Milestones rows, no I-9). Full suite: 1 failure, pre-existing on main
(`clinical_redesign` "Inbox, Results and the visit checklist open the right chart section").
