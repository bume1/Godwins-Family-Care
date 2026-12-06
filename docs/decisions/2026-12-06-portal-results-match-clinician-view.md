# Patient results match the clinician Results view (2026-12-06)

Owner asked that results given to patients line up with the clinician Results view, and chose "Values, ranges, High/Low" on the decision card.

- The portal shows the ordered test name (e.g. "Comprehensive metabolic panel") instead of the generic "Lab results".
- Each lab value shows with its unit, the reference range, and High or Low. The flag is the one computed from the range (PR 449), never typed. A critical value reads High or Low like any other.
- Still clinician-only: the overall Normal/Abnormal/Critical call, the summary, the follow-up note, the requisition number, and the raw `values` rows (range source, catalog keys).
- Release timing was already the same on both sides: `releasedToPatientAt` drives both the clinician "Shared with Patient" column and the portal.

This changes the earlier rule that lab values never reach the patient. The patient-facing field is `labValues`, built by `patientPublish.labValuesForPatient`.

Tests: `test/portal_results_alignment.test.js` (4; removing labValues fails 3), the pinned result field list in `patient_publish` updated, portal render probe gained a values check and passes in Chromium.
