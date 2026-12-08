# Encounter updates find a real OpenEMR author (2026-12-08)

OpenEMR 8.4 refuses an encounter PUT unless `user` is a real OpenEMR username. Live, neither the encounter row nor the sign-in token carries one, so the orders-only title heal gave up ("Could not tell who authored this encounter").

`updateEncounter` now looks the author up in order: the encounter row, the signed-in user, the encounter provider's username in OpenEMR's practitioner list (then the acting clinician's provider id), then `OPENEMR_ENCOUNTER_AUTHOR`. A failure names every step it tried, so the next live read says which one is missing. Never a guessed or placeholder name.

Open: if the practitioner list returns no username (or 403s), set `OPENEMR_ENCOUNTER_AUTHOR` in the deployment to a real OpenEMR username.
