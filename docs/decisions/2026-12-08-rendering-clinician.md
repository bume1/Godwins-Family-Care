# Rendering clinician on an unsigned visit (2026-12-08)

Owner report: the office login showed as rendering clinician on an orders-only
visit whose orders a nurse practitioner placed. Root cause: before signing,
the rendering clinician is whoever opened or coded the visit, and signing an
orders-only visit never updated it. Separately, the encounter view listed
orders without their signature, so Send by RingRx and Mark Faxed showed on
unsigned orders there (the order detail already hid them).

Locked in:
- `clinicalRoles.canRenderVisit`: a provider or LCSW renders a visit; an admin
  only with an NPI on file; never an RN, LMSW or coordinator.
- `PUT …/encounters/:euuid/rendering-clinician` (clinical write): changes it on
  an unsigned, undeleted visit only, to someone who can render. Records
  `renderingProviderChosen` (who, when) and logs `rendering_clinician_changed`.
  The encounter view serves `canChangeRendering` and `renderingOptions` (care
  team first) and draws a Change control from them.
- An orders-only visit follows whoever placed the order, unless the rendering
  clinician was chosen on purpose, or the current one can render and already
  has live orders on it.
- Coding by the office keeps a chosen or orders-only clinician.
- Signing an orders-only visit makes the signer the rendering clinician only
  when the signer can render; an RN signing leaves the provider in place.
- The encounter view passes the visit's attestation to `orderForViewer`, so
  Send and Mark Faxed stay hidden on unsigned orders there.

Verified: test/rendering_clinician.test.js (11 tests, 8 mutations caught);
scripts/verify_new_order.js section 9 over real HTTP (87/87); the encounter
view rendered in Chromium against the real server (Change → Save sets the
clinician; no Send or Mark Faxed on unsigned orders).
