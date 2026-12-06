# 2026-12-06 — Two clinical workspace display fixes (TEST Provider walkthrough)

- The footer line "Authorized users only… all access is logged" now shows only to an admin. Owner rule (Dec 5 2026): no disclaimer or instruction text in non-admin views.
- Pre-Visit tab: "No known allergies" showed twice (the key-information line and the allergy strip). The strip is now hidden when the state is `none_known`; it still shows for listed allergies (red) and for "Allergies unknown" (amber), which carry information the key line does not.
