# Availability: the two-week first-submission floor is for caregivers only (PR #503)

Owner report, 2026-12-08: Dr. Eldeeb (new 1099 Clinical Care Coordinator) could not enter availability, "it doesn't allow except for 14 days ahead".

- **There was never a limit on how far ahead availability reaches.** Availability is a weekly pattern from a start date with no end date. The block was the first-submission FLOOR: a person's first availability had to start at least 14 days out (owner, 2026-10-27), written so the office could build caregiver shifts around it. Since 2026-12-02 every staff member keeps availability, so a new office or clinical hire waited two weeks to say when they work.
- **`availabilityLeadDays({ isChange, isCaregiver })` in `schedulingRepository.js` is the one answer.** Caregivers keep 14 days for a first submission; everyone else, and any change, uses `AVAILABILITY_CHANGE_LEAD_DAYS` (1). Saying nothing is the strict floor.
- **The route reads `isCaregiver` from the SUBJECT's record**, so the office recording for a caregiver still gets 14 days. The GET serves `rules.ownFirstLeadDays` for the viewer and the form uses it; nothing restates the number.
- **The form says the days and times repeat every week until changed**, so the start-date floor is not read as a reach limit again. Its default start date no longer sticks at 14 days out (it was computed at mount before the rules loaded).
- **Not changed:** the caregiver floors, append-only storage, and that availability releases no shift.
- **Open for the owner:** Liaison Playbook G.3 still asks for two weeks' notice as practice; the app no longer enforces it for liaisons. SOP-SCH-01 needs v1.3 with new screenshots once live.
- Verified: 3 new tests in `test/availability_editable.test.js`, one guard repointed; full suite 4,864, 0 failing.
