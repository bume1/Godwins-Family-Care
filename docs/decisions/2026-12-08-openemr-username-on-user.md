# OpenEMR username on the user record (2026-12-08)

Live, OpenEMR 8.4 still refused the orders-only title update: the encounter row, the sign-in token and the practitioner list all carry no username, so nothing could name a valid encounter author.

- Each app user now has an `openEmrUsername` (Admin Hub user form, shown for clinicians and admins). It is trimmed to characters OpenEMR allows.
- `updateEncounter` tries: encounter row, sign-in token, the acting user's recorded username, the username recorded for the encounter's provider id, the practitioner list, then `OPENEMR_ENCOUNTER_AUTHOR`. The refusal lists every step tried.
- The patient-facing provider name map no longer doubles a credential already in the name ("Dinesh Gandhi, MD, MD"); it uses the same `nameWithCredential` rule as the note stamp.

SOP: SOP-ACC-02 (OpenEMR accounts) gains a step to record the OpenEMR username on the app user.
