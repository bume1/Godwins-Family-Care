# One SOP code group per document

Date: 2026-12-07 · Owner direction (Bianca)

## Rule
A SOP document never mixes code groups. Related procedures in one group may share a file (SOP-ONB-01 to 04, SOP-ORD-01 and 02). SOP-ACC and SOP-ONB never share one.

## What changed
- Drive: the onboarding set (ACC-01 + ONB-01..04, v2.6) split into SOP-ACC-01 v1.0 and SOP-ONB-01 to 04 v3.0. Clinical Set 1 (v1.5) split into SYS-01, ESC-01, VIS-01, DOC-01, ORD-01-02, RX-01 and EXM-01, each v1.0, each in its own code folder. The combined files moved to Superseded.
- `onboarding/sources.js`: one source per file; `CLINICAL_SOP_KEYS` lists the clinical ones. `sourceLoader.sops()` reads them together and maps each SOP id to its source (`fileBySop`), so a module opens the file holding its SOP.
- `sopRegister.js`: one register row per file. A test fails the build if any default row mixes codes.
- `trainingMaterial.js`: TRN-010 opens SOP-ACC-01. A seeded default link now refreshes its label as well as its URL on read, so stored labels such as "Administrative SOPs Set 1" stop showing.

## Must not undo
- Keep the TRN-010 link key `sop-set1`: the link already seeded in live data follows the new file through it.

## Training Library cleanup (same branch, Bianca: "remove stale functions and redundancies")

- Staff view: a training card under an SOP group says "Teaches SOP-XXX-NN, listed above" instead of repeating the SOP title; the per-card "Go to My Training" button is gone (one at the top); a one-procedure SOP row is one line; the SOP code dropdown is gone (search and My Roles / All of GFC remain).
- In My GFC the library renders `embedded`, so the page title is the only "Training Library" heading.
- Office view: the "How a training module is built" explainer and the bottom note are gone; the five count tiles are the filters; only All and Caregivers stay as buttons.
