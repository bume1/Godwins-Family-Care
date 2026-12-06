# 2026-12-06 — App aligned to the Clinical P&P manual (IHPPC v2.3)

Owner ask: make the clinical policies and procedures match the app before they go to the Medical Director.

## Locked in
- **Result escalation matches manual §11.6.** A critical result unacknowledged for **15 minutes** escalates (was 4 hours); an abnormal one after **1 business day** (was 2). Still computed at read time and surfaced in the admin inbox; nothing pages anyone. The office phones the Clinical Director, then the supervising physician, per the SOP.
- **NP and PA orders carry the delegating physician (manual §11.4, §12.2; Georgia Rule 360-32-.02).** New `delegatingPhysician {name, address, phone}` on the user record, entered on Edit User under the protocol number. Every lab, imaging, referral and DME requisition by an NP or PA prints it. A requisition is **refused** (409 `REQUISITION_NO_DELEGATING_PHYSICIAN`, naming the missing parts) until all three are on file. An MD or DO order prints no block.
- The clinician setup card adds "Delegating physician on file" for NPs and PAs. `GET /api/users` returns the field so the admin form round-trips it.

## Open for the owner
- Enter Dr. Gandhi's address and phone on Bethel's Edit User, or her requisitions will be refused.
- TEST Provider needs a test protocol number and a test delegating physician for the walkthrough.
