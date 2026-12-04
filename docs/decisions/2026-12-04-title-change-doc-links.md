# Document links follow the Dec 4 2026 title change

The owner changed two titles on Dec 4 2026: Executive Director became Chief Executive Officer, and Clinical Director became Clinical and Medical Director. Every affected policy and SOP was reissued as a new Drive file with a titles-only change row, and the old copies moved to Superseded.

- `onboarding/sources.js`, `onboarding/chapterC.js` and `miaKnowledge.js` now default to the new Drive files, and `transcribedFromVersion` moved to the new version numbers so no false "document changed" flag opens.
- Acknowledgment versions (Handbook 2.0, Code of Conduct 2.0, Field Addendum 1.0, Clinical P&P 2.2) were deliberately NOT raised. Raising them would make every staff member sign again, and only job titles changed.
- A Document Links override saved by a Super Admin still wins over these defaults. Any override pointing at a superseded file has to be changed on that screen.
- SOP register ids (`onboarding/sopRegister.js`) are handled in PR #416.
