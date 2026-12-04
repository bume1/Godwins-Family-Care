# Save a past order as a template (2026-12-04)

Owner: "How can we use a previous order for home health as a template?" Built on the order templates from earlier the same day (`2026-12-04-order-templates.md`). Kept out of iPrescribe (owner).

## Locked in

- **Save as Template on a placed order.** A referral to an outside provider, a lab or an imaging order shows the button to anyone who manages templates (`canEditOrderDestination`). A referral to someone on the team, a DME order and a prescription do not: a template for an internal referral would send every patient to one colleague.
- **The order is read through the same allow-list a typed template is** (`orderTemplates.fromOrder` → `shapeFields`). The wording, the specialty, the agency and its fax, urgency and the prior-auth flag survive. The patient, diagnoses, visit, order reference, dates, sends, attachments, prior-auth number and signature cannot.
- **Nothing is saved until the person has edited it.** `GET /api/clinical/orders/:orderId/as-template` only reads. The editor opens with the copied words and a warning naming which of this patient's identifiers the text still holds (labels only, never the value).
- **The server refuses the save while the words still carry this patient's name, date of birth, Medicare or member ID, phone or street address** (`patientDetailsIn`, 422 `TEMPLATE_HAS_PATIENT_DETAILS`). It checks the template name and description too. Agency and imaging-centre names are left out of the name check, so a patient called Sample does not block "Sample Home Health". Identifiers held only in the intake (DOB, phone, address) count.
- **The template itself holds no link to the order.** The activity log records which order reference it started from.
- **Rough spot fixed on the way:** an order's clinical summary displayed as one run-on paragraph on the order page; line breaks now show.
- **The starter Home health referral now carries the practice's own wording**, from its first home health order with the patient's details replaced by blanks (`____`). The live template was updated the same way through Settings.

## Verified

- `test/order_templates.test.js` (16 tests). Mutations caught: internal referral allowed, agency names checked for the patient's name, intake DOB ignored, server refusal removed.
- `scripts/demo/verify_order_as_template.js`, 20 checks through the real app in Chromium: a client is refused; the reply holds nothing but wording and agency; the editor warns; the save is refused while the patient is named; a duplicate name is refused; once fixed it saves with no patient data; the picker offers it and fills the form; Settings lists it; no sideways scroll at phone width.
- `scripts/demo/verify_order_templates.js` still passes. Full suite 4632 tests, 0 failing.

## SOP

SOP-ORD-03 gains "Save a past order as a template".
