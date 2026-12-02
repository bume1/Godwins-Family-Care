'use strict';
// ============================================================================
// Planned hours by week (owner, 2026-12-02)
// ============================================================================
// A contractor's estimate of how many hours they plan to work in a coming
// week. It lives in Scheduling, beside availability, because it is planning
// information (owner: "it should go into the scheduling area", not payroll).
// The office reads it to plan coverage. Pay never reads it: pay comes from
// the hours tracked in Apploye and the approved invoice.
// ============================================================================

const WEEKS_AHEAD = 4;          // this week plus the next three
const MAX_HOURS = 80;
const NOTE_MAX = 300;

const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
// A bare date is read at midday UTC so the weekday never slips a day.
const dateOf = (ymd) => new Date(`${ymd}T12:00:00Z`);
const ymdOf = (d) => d.toISOString().slice(0, 10);

// The Monday of the week holding this calendar date.
function weekStartOf(ymd) {
  if (!isYmd(ymd)) return null;
  const d = dateOf(ymd);
  if (Number.isNaN(d.getTime())) return null;
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return ymdOf(d);
}

// The weeks a contractor may note, starting with this one (Georgia's date).
function weeksFrom(todayYmd, n = WEEKS_AHEAD) {
  const first = weekStartOf(todayYmd);
  if (!first) return [];
  const out = [];
  for (let i = 0; i < n; i++) { const d = dateOf(first); d.setUTCDate(d.getUTCDate() + 7 * i); out.push(ymdOf(d)); }
  return out;
}

// Validates one entry. A blank hours value with a blank note clears the week.
function normalizeEntry(body, todayYmd) {
  const b = body || {};
  const weekStart = String(b.weekStart || '');
  const allowed = weeksFrom(todayYmd);
  if (!allowed.includes(weekStart)) {
    return { error: 'Pick this week or one of the next three.', code: 'PH_WEEK' };
  }
  const raw = b.hours;
  const note = String(b.note == null ? '' : b.note).replace(/\s+/g, ' ').trim();
  if (note.length > NOTE_MAX) return { error: `Keep the note under ${NOTE_MAX} characters.`, code: 'PH_NOTE' };
  if (raw === '' || raw == null) {
    if (!note) return { weekStart, clear: true };
    return { error: 'Add the hours you plan, or clear the note.', code: 'PH_HOURS' };
  }
  const hours = Number(raw);
  if (!Number.isFinite(hours) || hours < 0 || hours > MAX_HOURS) {
    return { error: `Hours must be between 0 and ${MAX_HOURS}.`, code: 'PH_HOURS' };
  }
  return { weekStart, hours: Math.round(hours * 4) / 4, note: note || null };
}

module.exports = { WEEKS_AHEAD, MAX_HOURS, NOTE_MAX, weekStartOf, weeksFrom, normalizeEntry };
