# Onboarding: one phase order for every role, and reorder that works on a phone

**Date:** 2026-12-09 · **Owner:** "Not satisfied with the organization of the onboarding phases. For example, welcome packet is in pre-screening." · "I used to be able to reorder onboarding items, what happened?" Approved layout: "This is much better. Build."

## The phase order
Every checklist follows one sequence and skips what does not apply to the role:
1. Before the Offer · 2. Offer and Agreements · 3. Welcome and New-Hire Paperwork · 4. Background and Health Clearance · 5. Credentials and Enrollment · 6. Systems Access · 7. Orientation and Training · 8. Go-Live · 9. First 90 Days.

- `onboarding/phaseLayout.js` holds the layout: each role's phases and which task sits in each, in order. The chapter files keep the Playbook's sections as written; `track.js` shows them through the layout.
- Task ids never change, so progress, files and notes stay with each task.
- Phase ids that keep their meaning keep their id (stored office edits and office-added tasks name them). New phases: `X.PW` paperwork, `X.CL` clearance, `B.CR` credentials, `C.SA`/`D.SA` systems access, `F.GL` go-live, `H.PW`, `R1.AG`. The hybrid exam phase `E.2` is gone; its tasks went to agreements (`E.2.01`) and paperwork (`E.2.02`, `E.2.03`). Anything saved against `E.2` maps to `C.PW` (`LEGACY_PHASE`).
- The welcome packet task opens the paperwork phase (`WELCOME_PHASE`), never the screening before an offer.

## One-time move of stored data (boot, marker `onboarding_phase_layout_2026_12_09`)
- Saved task orders were set inside the old phases, so they are reset and each phase takes the new order. Titles, real moves and hidden tasks are kept.
- Edit Task always sent the phase back, so a title edit pinned a task to its old phase. A saved phase equal to the task's Playbook phase is cleared. Edit Task now sends a phase only when it changed, and the server stores no move when a task is sent back to its own phase.
- An office-added pay or tax task saved in the signing phase (Pay Setup, G-4) moves to paperwork.
- What moved is kept under the marker key.

## Why reorder stopped working
PR for 2026-11-18 replaced the up/down arrows with drag-and-drop at the owner's request. HTML5 drag needs a mouse, so on a phone nothing moved. Moving a task to another phase was only inside each task's Edit Task.
- Reorder mode (now **Reorder or Move**) has up and down arrows, a drag handle on a laptop, and **Move To…** for another phase on every row. Saves as it goes.
- **Checklists** (Staff Onboarding side menu, `/onboarding#checklists`): pick a role and reorder or move its tasks for everyone, with no person open. `GET /api/onboarding/admin/checklists/:chapter`.
- Phone layout: the side menu no longer pushes the page wider than the screen.

## Verified
- `test/onboarding_phase_layout.test.js` (7) and a new route test in `test/onboarding_reorganize.test.js`; 5 existing tests repointed (welcome is no longer the first task; TRN-207 is phase 7). Mutations on the home-phase rule and the legacy mapping each fail a test. Full suite 4901, 0 failing.
- `scripts/demo/verify_onboarding_phase_layout.js`: 90 checks in Chromium, laptop and phone, all nine roles, seeded with the live store's shape before the change.
