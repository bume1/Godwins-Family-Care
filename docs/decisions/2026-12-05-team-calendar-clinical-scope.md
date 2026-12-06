# 2026-12-05 — No clinical visits on the Scheduling team calendar

**Owner:** Bianca, 2026-12-05 ("remove the clinical visits and legend").

- The Scheduling team calendar (`/scheduling` → Team calendar) shows caregiver and staff shifts only. It no longer reads `/api/clinical/appointments` or `/api/clinical/providers`, and the "Clinical visit" legend and its styles are gone.
- This supersedes the same day's earlier version that showed visits to providers only. The `seeClinicalVisits` access flag is removed.
- Clinical visits stay on the clinical calendar in the clinical workspace, where a provider sees their own and admin, case managers and coordinators see all (`resolveProviderScope`, unchanged).
- Guard: `test/team_calendar_clinical_scope.test.js` fails if the team calendar reads a clinical route, shows a clinical legend, or the flag returns.

Fix (Dec 6 2026): removing the visit read also removed the week's `days` list the shift rows use, so the tab crashed. Restored, and scripts/verify_team_calendar_render.js now renders the tab with shifts and fails if it breaks.
