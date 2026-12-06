# Clinical visits on the Scheduling team calendar: providers only (2026-12-05)

Owner: "it only needs to show clinical shifts to providers. no other group should see clinical visits on the provider schedule."

- The Scheduling team calendar read every provider's clinical visits for anyone able to read the clinical calendar (admin, case manager, care coordinator).
- Now the server answers `access.seeClinicalVisits` = Super Admin or a viewer holding the `provider` clinical role. Anyone else gets no clinical fetch and no "Clinical visit" legend.
- A provider still sees only their own visits (resolveProviderScope locks them). Coordinators and case managers keep the clinical workspace calendar, which their booking work needs; this rule is about the Scheduling page.
- Reading assumed: the Super Admin keeps the view. Say if she should not.
