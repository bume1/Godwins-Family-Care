# Order templates (2026-12-04)

Owner-directed. A template is a saved, pre-filled order with no patient in it. Picking one fills the order form; the person adds the patient's details, links a diagnosis from the visit, and a licensed clinician signs it like any other order.

## Locked in

- **Home health is a referral template, not a new order type** (owner). The starter set is one template, "Home health referral", seeded once by name at boot. An edited or retired copy is never put back.
- **Types: referral, lab, imaging.** What a template may carry is an allow-list per type (`orderTemplates.TEMPLATE_FIELDS`). Anything else is dropped, so a template can never hold a client, a diagnosis or a visit. A fax must be ten digits or blank, and a fax given means the agency is known.
- **Who manages them:** the same people who may edit an order's destination (`clinicalRoles.canEditOrderDestination`). That means admins, managers, case managers, the care coordinator and licensed clinicians, under Settings > Order Templates. Anyone with clinical read can pick one. Patients, family and caregivers get 403.
- **Retired, never deleted.** An order placed from a template keeps `templateId`, and a draft carries it through to the order at signing. Edits keep a history of who changed what.
- **The picker shows only types the user may place**, and it is hidden while a standing order is chosen.

## Verified

- `test/order_templates.test.js` (11 tests, 8 mutations caught). Full suite 4529/0.
- `scripts/demo/verify_order_templates.js` runs through the real app in Chromium. A coordinator adds a lab template, a client is refused, and a draft starts from Home health and saves. The stored draft keeps the template id, the referral fields, the clinical summary scaffold and the chosen signer.
- **Not proven here:** signing that draft into an OpenEMR order, which needs a linked OpenEMR patient. The order route stores `templateId` from the body.

## SOP

SOP-ORD-03 (coordinator orders) gains the template steps.
