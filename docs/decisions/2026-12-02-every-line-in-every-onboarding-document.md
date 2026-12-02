# Every line in every onboarding document (2026-12-02)

Owner: the blank-line problem found in Kathryn's agreements is "universal to
the onboarding area because there are some that the document doesn't read all
lines. We need to streamline this to the most updated version."

## Audit (every document that goes through the signer)
Run against the real files in Policies / Current, read through the app's own
policy-to-PDF step:

| Document | Lines found | Before this change |
|---|---|---|
| HIPAA and Confidentiality Acknowledgment | training date, signature, printed name, date | all blank; record page only |
| Employee Handbook + Acknowledgment | version received, signature, printed name, date; 4 "Approved by" lines | all blank |
| Staff Code of Conduct | signature, printed name, date | all blank |
| Field Addendum | Employee block (3) and Supervisor block (3) | all blank; supervisor never signed |
| Clinical, PHC and Admin manuals | "Approved by" signature and date lines only | n/a (not the signer's) |
| Liaison Playbook | none | n/a |
| Any PDF the office sends (Documents to Sign) | whatever it holds | all blank; record page only |

Two reader gaps found on the way: a line with two blanks ("Signature: ____
Date: ____") was read as one line, and a blank "Printed name ____" line was
taken as the name of a signatory.

## What changed
- `agreementFields.js`: every blank on a line is its own line; an "Approved by"
  block is `skip` (the policy owners' adoption, never the signer's); a
  "Supervisor" heading is GFC's; a blank printed-name line names nobody; a
  free-text line is stamped with what was typed, never the signer's name.
- **Policies** (`signerOnlyPlan`): no send step, so the unnamed block is the
  signer's, a "version" line takes the policy's version, a typed line ("Training
  completed on") is asked for on the signing screen and required.
- **Office sends**: lines are read when the PDF is chosen; each needs an owner
  before it can go (`DOC_FIELDS_UNASSIGNED`); a document date is stamped at
  send. A document sent before this change fills the lines plainly theirs.
- **Countersign for any document**: a signed copy with GFC lines (outside the
  offer, which has its own card) waits under "Waiting for GFC to countersign"
  on Documents to Sign and on the Staff Record. The person named on GFC's lines
  signs; where nobody is named, anyone on the admin team except the signer.
  The fully executed copy files beside theirs.
- Welcome packet is untouched: the app draws that form itself, so its lines
  were always filled.

## Open for the owner
- The manuals' own "Approved by" signature lines are blank in Drive. That is
  document control (adopting the policy), not staff signing.

## Verified
`test/signing_lines.test.js` 7 tests, 5 mutations each caught;
`scripts/verify_signing_lines.js` 27/27 (also 27/27 with the real policy files
via POLICY_FIXTURES); `verify_offer_flow.js` 107/107; full suite 4243 pass,
3 failing that fail on main too.
