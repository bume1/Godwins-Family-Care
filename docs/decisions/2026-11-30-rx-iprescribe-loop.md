# 2026-11-30 — Prescriptions are entered in the app and sent in iPrescribe

Owner-directed (Bianca, 2026-11-30): "prescriptions … via iPrescribe are processed as they should via our app." First of four items from the orders/labs/Rx audit; lab orders for Quest, results matching and RingRx are separate.

## What changed

- **A prescription starts `pending`, not `none`.** Entering one records it and writes nothing to OpenEMR. It reaches OpenEMR, the patient's medication list, `medication_changes`, the after-visit summary and the portal only when the prescriber of record taps **Sent in iPrescribe**. `patientPublish.sentPrescriptions` already hides pending and not-sent rows; the AVS now uses it too.
- **The iPrescribe licence holder is a setting, never a name in code** (`clinical_settings.iprescribeLicenseHolderId`, Clinical workspace → Settings → iPrescribe, admin only; the server refuses anyone without the provider role and a prescriber credential). When set, every non-controlled prescription is written under that person and they are the only one who can mark it. Unset, the person entering it is the prescriber of record, as before.
- **RNs can request, never prescribe** (`rxRequest` capability, RN only, owner answer 2026-11-30). A request is non-controlled only, needs a licence holder set, and lands in the holder's Clinical Inbox as "Prescription to send in iPrescribe" with a PHI-free email.
- **Controlled substances are the licence holder's own.** Another prescriber cannot enter one under the holder (`RX_CONTROLLED_HOLDER_ONLY`), because the PDMP check and DEA registration belong to whoever signs it. The Schedule II, DEA and PDMP checks now run against the prescriber of record, not the person typing.
- **NP and PA need a protocol number on file** (`protocolNumber`, `protocolEffectiveDate` on the user, admin hub → user form). Without one, `evaluatePrescription` refuses with `PROTOCOL_NOT_ON_FILE`. This closes the audit finding that an NP whose nurse protocol is not yet filed could record a prescription. The list of credentials that need one is served; the page restates none of it.
- **Refills and changes no longer need a visit.** `POST /api/clinical/patients/:clientId/prescriptions` (refill or change only; a new prescription still needs an encounter, `RX_NEW_NEEDS_VISIT`). The Medications tab carries the list and the form.
- **The form asks for what iPrescribe asks for:** strength, form, quantity unit, days supply, substitution (allowed by default), pharmacy, and a note to the pharmacist capped at 210 characters.
- **A copy panel** (`GET /api/clinical/prescriptions/:rxId/copy`) lists each field in iPrescribe's order, allergies first, with a Copy button each, so the licence holder copies down the list on their phone. **Not sent** requires a reason from a fixed list, and "other" requires words. Both answers are final.
- Both new writes are on the View As block list.

## Why not an API

iPrescribe has no public API for a practice. The app records the prescription and the licence holder transmits it, the same "the app generates, a person transmits" rule the fax requisitions follow. Rows entered before this change keep `transmission: 'none'` and still show to the patient.

## Verified

`test/rx_transmission.test.js` (28 tests), 8 of 8 mutations caught. Four existing guards repointed: the controlled-substance fresh-read and served-flags guards (now read the prescriber of record), the clinical-roles gate guard (`requireRxEntry`), the impersonation sweep, and the inbox-open and button-label guards in `clinical_redesign` (iPrescribe keeps its own capitalisation). Full suite 4152: the only failures are the two timesheet tests that also fail on `main`. Both edited pages compile.

**Not proven here:** the OpenEMR write at Sent against the live instance, and the screens in a browser.

## Open for the owner

1. Set the licence holder (Clinical workspace → Settings → iPrescribe).
2. Enter Bethel's protocol number on her user record, or she cannot save a prescription after deploy.
3. Rebuild the container on the EC2 box.
4. Confirm the copy panel's field order against iPrescribe's New Rx screen once a screenshot is available.
