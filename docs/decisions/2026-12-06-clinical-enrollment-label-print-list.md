# Clinical workspace: "Enrollment" label and Print List (2026-12-06)

Owner asks:
- Rename "Clients & Patients" to **Enrollment** in the clinical workspace, because it read as a second patient list next to Patients. Only the clinical sidebar and heading changed. The page keeps its name elsewhere in the app (Portal Hub tile, admin pages).
- Let providers print the patients assigned to them, with a button on the patient list.

What was built:
- Patients page header: **Print List**. It prints exactly the rows on screen (All Patients or Recent). For a clinician that list is already scoped to their care team by the server.
- The print window lists Name, DOB (age), care type, track, chart MRN and status, with who printed it and the date.
- Every value is escaped before it is written to the print window.

Tests: `test/clinical_patient_print.test.js` (3). The rename tests in `care_records` and `clinical_workspace_412` were repointed, not dropped.
