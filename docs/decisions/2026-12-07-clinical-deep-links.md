# Clinical workspace deep links (2026-12-07)

Owner report: "it is hell to navigate back to an area bc the app will take you back to the clinical home."

## What changed
- Every place in `/clinical` has its own address, written with `history.pushState`, so Back, Forward and Refresh return to it:
  - `#myday`, `#charts`, `#queues`, `#messages` and the other main views
  - `#inbox/<tab>` for each Inbox tab
  - `#patient/<clientId>/<tab>` for a chart tab
  - `#patient/<clientId>/orders/<filter>` for a filtered Orders list
  - `#patient/<clientId>/visits/enc/<encounterUuid>` for one open visit note
- `popstate` re-applies the address. One `parseRoute` / `routeHash` pair reads and writes every address, so the two cannot drift.
- Old one-word links still land: `#inbox`, `#queues`, `#results`, `#overdue`, and `#queue`, which still goes to the billing page.
- An address that names nothing real opens My Day. It never renders a place that does not exist.
- The Orders filter rides on the chart open (`openPatient(..., { ordersFilter })`). Setting it separately was undone by the tab reset while the chart loaded asynchronously.

## Must not undo
- Chart access is unchanged. A patient address the viewer cannot open fails exactly as clicking that patient would.
- No PHI goes in the URL beyond the app's own client id and encounter uuid, which already appear in API paths.

## Verified
- `test/clinical_deep_links.test.js`: 4 tests. The route functions are lifted out of the page and run. Mutation-checked.
- Two older guards were repointed to `parseRoute`, not deleted: 412 "My Day is the default landing view" and N19.
- `scripts/verify_clinical_deep_links.js`: 28/28 in Chromium against the real server. Covers Back, Refresh, an old link, an unknown address and the Orders filter.
- Full suite: 4,756 pass. The one failure (`clinical_redesign` "Inbox, Results and the visit checklist…") also fails on main at 3025886.
