# Behavioural-health codes restored (2026-12-04, later the same day)

Reverses `2026-12-04-bh-codes-match-openemr.md`. Bianca: "turn it on and add it
back, we won't use just Medicare." GFC will bill payers beyond Medicare, so
90849 and the HCPCS H0031, H0032, H0034 and H0038 stay on the LCSW list.

They are activated (90849) and added (the four H codes) in OpenEMR's code
catalog, then the app's cached catalog is refreshed from the admin hub, so
`/healthz/code-catalog` passes. Merge this only after OpenEMR has them, or the
health check fails again.
