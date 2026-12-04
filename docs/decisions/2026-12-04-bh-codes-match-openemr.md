# Behavioural-health code list matches OpenEMR (2026-12-04)

After the 2026-12-04 rebuild, `/healthz/code-catalog` failed on five codes in
`BEHAVIORAL_HEALTH_SERVICE_CODES` (`clinicalRoles.js`): 90849 is inactive in
OpenEMR, and H0031, H0032, H0034 and H0038 are not in its catalog at all. The
2026-11-04 NCCI decision left this open ("enter them in OpenEMR or tell us to
drop them").

Decision: drop them from the app list. OpenEMR is the source of truth for code
sets, so a code that is not active there cannot be billed anyway. The H codes
are Medicaid/commercial behavioural-health codes that Medicare does not pay, and
GFC's payers today are Medicare, Medicare Advantage, TRICARE and the VA.

The list is a permission boundary, so dropping a code only narrows what an LCSW
may select. To bring one back, activate it in OpenEMR first, refresh the code
catalog, then add it here.

`test/code_catalog.test.js` was repointed from H0031 to 96127 (the one code that
is only on this list), so the "missing code is named by file" check still runs.
