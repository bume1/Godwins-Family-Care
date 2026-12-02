# Video check-in with Mia (2026-12-02)

Owner-directed: give patients a short, personable video call with "Mia" (an AI video persona) as a step up from a Sona phone call or text.

## What was built

- **`avatarCheckins.js`** holds the rules: readiness, the link, the date-of-birth check, what the persona is told, and the text wording.
- **`avatarVendors.js`** is the only module that calls a video persona vendor. Tavus is wired to its public Conversations API. Nuance (Mia) refuses with `AVATAR_ADAPTER_PENDING` until Nuance signs a BAA and its docs can be read.
- **Routes:** `GET /api/clinical/video-checkins/status`, `GET|POST /api/clinical/patients/:clientId/video-checkins`, `GET /c/:token` (the patient page, `public/checkin.html`), `POST /api/checkin/:token/start`.
- **Chart card:** "Video Check-in with Mia" on the clinical Overview. It shows why it is switched off rather than hiding.
- **Store:** `avatar_checkins`, registered PHI. `/c` and `/api/checkin` are PHI-audited prefixes.

## Must not be undone

1. **No patient reaches a vendor without a BAA.** `readiness()` is true only when `AVATAR_VENDOR` names a known vendor, its key is set, and `AVATAR_BAA_ON_FILE` names that same vendor. A plain `true` does not count, so switching vendors cannot carry a BAA across. It is checked when the link is sent and again when the session starts.
2. **The vendor is told a first name and a purpose.** `personaContext({ firstName, purpose })` takes nothing else. The purpose is an enum, never free text.
3. **The date of birth on file must match** before a session starts. Five wrong tries lock the link.
4. **The text is PHI-free** (no name, no purpose) and follows the Care Team texting rules: the patient turned texts on, and nothing goes out 9pm to 8am Eastern.
5. **One live link per patient**, hashed with the app secret, 24-hour expiry. Token mechanics are reused from `videoJoinTokens.js`.

## Status as of 2026-12-02

Ships switched off. Nuance Labs' beta excludes healthcare and offers no BAA; the owner is emailing their enterprise team. Tavus signs BAAs on its Enterprise plan.

## Open for the owner

- Nuance's answer on a BAA and no-training terms. When signed: fill in the `nuance` adapter, set `AVATAR_VENDOR=nuance`, `NUANCE_API_KEY`, `AVATAR_BAA_ON_FILE=nuance`.
- Sona's knowledge base needs a line offering the video check-in once it is live, and the care team (or Claude) presses Text Link after the call.
- Not built: transcripts back into the chart, a patient-started check-in from the portal, sending to a POA. Each needs its own decision.
- Not proven from the sandbox: a live session with either vendor.
