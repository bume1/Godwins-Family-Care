# Inbox counts refresh after an action

Found during the Dec 6 2026 clinician how-to recording: after acknowledging a
result, the Inbox "Results (1)" tab label and the sidebar badge kept their old
counts over an empty list until the page was reloaded.

- `ResultsInbox` and `InboxView` take an `onChanged` prop; the shell passes
  `loadBadges`.
- Acknowledging a result, and every reload of the To Do list after an action,
  refreshes the counts.
- Guarded by `test/inbox_badge_refresh.test.js` (mutation-checked).
