# Tax-source email rewritten, Georgia DOL watch moved, email logos served by the app (2026-11-30)

**Owner report:** an email read "Georgia DOL employer tax (GA) changed (https://dol.georgia.gov/employers). Review the new figures and approve a new table before they apply." and the signature logo was a broken image. "What does this message mean?"

## What the email was
The Apps Script `payrollTaxSourceWatch` (scripts/payroll_automations.gs) fetches each watched tax page weekly (daily Dec 1 to Jan 31), fingerprints its visible text, and calls `tax-source-changed` when the fingerprint differs from last time. It cannot tell a rate change from any other edit. The Georgia DOL entry watched `dol.georgia.gov/employers`, the DOL's general employer landing page, whose news and notices change often. So the alert most likely meant "that page's wording changed", not "a rate changed". Nothing in pay changes from this alert; tables change only when the owner stages and approves one.

## What changed
- **Email copy** (`payrollTaxTables.sourceChangeNotice`): says which page changed and what it covers, that a page change does not always mean a rate changed, that nothing in payroll has changed, and three steps. The button opens Payroll → Tax Tables (`/payroll#tables`). An unemployment page also points at Settings for GFC's own rate.
- **Georgia DOL watch** now reads the DOL unemployment-insurance employer FAQ, which states the wage base and the new-employer rate. **The source name changed too**, because the watcher keys its stored fingerprint on the name: reusing the old name on a new URL would send one more false alert on the switch.
- **Email logos** come from `public/brand` on the app host (absolute https, public, committed). The signature logo pointed at `/wp-content/uploads/2026/05/logo-full-color-transparent.png`, which is not in `website/media-manifest.txt`, so it broke as the website moved off WordPress. The header now uses `logo-full-white-trimmed.png`. Both images carry width and height.

## Must not undo
- Never point an email image at the WordPress uploads or a relative path.
- Renaming a watched source is how you move its URL without a false alert.
