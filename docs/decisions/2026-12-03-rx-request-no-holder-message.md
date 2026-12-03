# Refill request form: name the missing licence holder (2026-12-03)

**Found while capturing SOP-ORD-03 screenshots.** With no iPrescribe licence
holder set, a care coordinator opening + Refill Request was told "Your
prescriber credential (MD, DO, NP or PA) is not on file". A coordinator has no
credential and needs none; the real gap is the missing licence holder, which
is the person the request goes to.

**Fix.** On a request (`requestOnly`) with no licence holder, the form says
"No prescriber is set for iPrescribe yet, so there is nobody to send this
request to" and points at Coding Queue, Billing Settings (the same words Ask
Prescriber already uses). Send Request stays disabled. The own-credential
message still shows to a prescriber writing their own.

**Verified.** `test/rx_request_form.test.js` (3, fail on main);
`scripts/demo/verify_rx_request_holder.js` drives the real app in Chromium:
no holder (message, disabled), holder set (Written under, request stored as a
request under the holder). 10 of 10. Full suite 4369, 0 failing.
