# 2026-12-04 — Clinician-flow probes brought back in line with the app

**Why.** The final clinician audit ran every end-to-end probe. Twenty-one of
them had stopped testing what they were written for, almost all for one
reason: since PR #375 a clinician reaches only the patients whose care team
names them, and probes written before that seeded patients with no care team.
Every clinical call came back `PATIENT_NOT_ASSIGNED`. That is the
minimum-necessary rule working, so the fix is in the fixtures, never a switch
that turns the rule off.

**What changed (scripts only, no app code).**
- `scripts/lib/probeCareTeams.js`: `withCareTeams(users)` for probes that write
  their own store, `assignOverHttp(call, token, { only })` for probes that
  create users through the API. `only` keeps someone deliberately off the team
  (the referral probe needs the case manager added by the referral itself).
- Probes repointed to rules the owner set after they were written: the
  Rx-entry redesign (an RN or coordinator requests for a licence holder; an NP
  needs a protocol number on file), video rooms opened more than 15 minutes
  early not stamping the start, View-as landing where the person's own sign-in
  lands, demotion by account type, case managers defaulting to LMSW (a
  deliberately read-only one carries the migration marker), and paper consents
  requiring a stored scan (Drive stubbed in-memory).
- Two older probes minted tokens with no session row; they now seed one, as the
  newer probes do.

**Checked and NOT a defect.** A demoted admin's View-as does end on the next
request, and a read-only case manager cannot share a document with a patient.
Both looked like failures only because the probe's fixture was stale.

**Result.** Every clinician-flow probe passes on test data; unit suite 4,611
pass, 0 fail. Render probes that download from a CDN still cannot run in the
cloud sandbox (network), which is environment, not app.
