# Pay forms that arrive outside Pay Setup (2026-12-04)

**Report (owner):** Tasha's G-4 was "completed" but the app still showed it missing.

**Cause.** On 11/26 the office made a custom onboarding task to send Tasha the G-4. She signed the state's own G-4 PDF, and on 11/27 it was uploaded to that task and the task was marked done. A G-4 counts for payroll only when it is signed in Pay Setup (My GFC → Hours & Pay) or a copy is put on file in Payroll (Use For → Mark On File). The standard onboarding items already refuse pay-form uploads (`PAY_SETUP_ROUTE`); a custom task had no such check, and its file was stored as `clinician_onboarding`, which Check Documents never read. Proof it was never signed in the app: Pay Setup files "Georgia Form G-4 signed <date>.pdf" in the person's Drive folder on every signature, and Tasha's folder has her W-4 copy (11/20) but no G-4 copy.

**Change.**
- `payFormGuard.js` holds the list and the wording.
- Creating a custom task whose title or details name a W-4, G-4, I-9, W-9, W-8BEN or withholding certificate answers `409 PAY_FORM_TASK` with where the form is really done. **Add Task Anyway** creates it on purpose (`payFormOk`), and the task records `payForm`.
- A file uploaded to any non-packet onboarding item, and a document signed through a document send, is read by its printed title (`staffDocMatch`, no AI). When it reads as a pay form it is refiled under that form, so the office sees **Use For → Mark On File** in the person's Documents. An office upload is accepted on sight; the person's own upload still waits for review.
- Check Documents now also reads `clinician_onboarding` and `signed_document` files, so files filed before this change (Tasha's) offer "Change Type to G-4".

**Must not undo.** Nothing here puts a form on file. A person in the office still confirms it in Payroll.

**Verified.** `test/pay_form_guard.test.js` (5 tests); two mutations caught (the upload read removed, the task check removed); 327 onboarding/staff-doc/portal tests and the page-compile suite pass.
