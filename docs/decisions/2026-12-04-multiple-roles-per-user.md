# A person can hold more than one role

Date: 2026-12-04. Owner-directed: "I don't want users to have unique permissions... users [should] be multiple roles (billing and rn, coordinator and manager, etc)", then "Roles, keep the grid too".

## What changed

- Edit User replaces the single Account type dropdown with a **Roles** checkbox grid. The first role (in a fixed order, licence first) is stored as `accountType`; the others as `additionalAccountTypes`.
- **Super Admin, Caregiver, Client and Family stand alone.** At most one licensed role (Provider, RN, LCSW, LMSW). Refusals are named: `ROLES_REQUIRED`, `ROLES_UNKNOWN`, `ROLES_EXCLUSIVE`, `ROLES_ONE_LICENCE`.
- **Billing is a new staff role**: no clinical role, default modules My GFC, Clients and Billing.
- **Manager + Care Coordinator** is stored exactly as a manager with chart editing, so existing managers who edit charts read as both roles with no data change; a one-time migration records `['coordinator']` on them. Ticking Manager alone offers No access or View only.
- Module defaults are the union of every role held. The per-person module grid stays for one-off changes.
- Clinical capabilities add up across roles (`clinicalRolesOf`). A licence is never widened: an RN who is also a coordinator drafts orders and still never prescribes.
- Anyone with more than one role opens on the hub.
- Onboarding reads every role on the account (`alsoTypes`), never a value typed in Setup, so RN + Care Coordinator also gets the coordinator order training.
- Only a Super Admin gives anyone a second role.
- A plain save that sends only the primary role keeps the others; only an explicit list clears them.

## Verified

- `test/multiple_roles.test.js` (8 tests); four source-shape tests repointed, not deleted. Full suite 4627, 0 failing.
- `scripts/demo/verify_multiple_roles.js` 32/32 against the real app with test data, including the browser form, with screenshots.

## Open

- Billing has no role-specific training modules yet.

## SOPs updated in the same piece of work

- SOP-ORD-03 v2.7 (training module is TRN-701; applies to anyone holding the Care Coordinator role).
- Administrative Set 7 v1.2 (SOP-ONB-05 step 1: tick every role under Roles, with the combination rules and two figures).
- Administrative Set 1 v2.3 (SOP-ONB-03 role table by role, multi-role rule; SOP-ONB-04 Library steps for Group by SOP Code / Role (Staff View)).
- `onboarding/sources.js` and `onboarding/sopRegister.js` point at the new Drive files; the old versions are in Superseded.
