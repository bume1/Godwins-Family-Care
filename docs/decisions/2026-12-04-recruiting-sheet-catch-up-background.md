# Recruiting: Update Sheet runs in the background (2026-12-04)

**What happened.** On the live app, Update Sheet for 75 candidates ran as one
long request and saved results only at the end. The request outlived the proxy
(502) and the app restarted before the end, so nothing was saved. One row
reached the sheet with no record of it in the app.

**What changed.**
- `POST /api/recruiting/sheet/sync` answers 202 at once and runs the catch-up
  in the background. Each candidate's result is saved as soon as it is known,
  so a stop partway loses nothing.
- Each tab is read once per catch-up (the cache is kept current as rows are
  added or taken over), so 75 candidates stay inside Google's read quota.
- A 3-second pause between candidates keeps writes inside the per-minute
  quota. A quota error waits a minute and tries that candidate once more.
- The list returns `sheetSync` (running, done of total, failed, first error).
  The page shows "Updating the Recruiting Pipeline sheet: n of N done" and
  polls lightly without redrawing the open record.

**Must not undo.** Do not put the catch-up back inside one request, and do not
move the save back to the end of the run.
