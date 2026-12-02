'use strict';
// ============================================================================
// apploye.js — contractor hours from Apploye (owner, 2026-12-02)
//
// Contractors keep their own time in Apploye (scheduling.js refuses them the
// staff clock). GFC pays for Apploye's API add-on, so the office no longer
// retypes those hours: the app reads each linked contractor's tracked time and
// builds a contractor invoice from it, which then goes through the SAME review,
// approve and pay steps as an invoice the contractor typed in.
//
// READ ONLY. Apploye's public API cannot write, and nothing here tries to.
//
// THE API (developer.apploye.com, read 2026-12-02):
//   base https://api.apploye.com, paths under /v1/
//   header X-APPLOYE-API-KEY: <organization-scoped key>
//   GET /v1/members/                        user_id, email, first_name, last_name
//   GET /v1/members/{user_id}/payment_settings/   bare array: pay_rate, start, end, currency
//   GET /v1/time_activity_reports/          per user, days[]: date, time_worked "7h 45m 00s"
//     start_date/end_date YYYY-MM-DD, inclusive, at most 31 days; limit max 20
//   30 requests per 60 seconds; a 429 carries Retry-After.
//
// WHAT A DAY IS WORTH IS GFC'S RATE, NOT APPLOYE'S. The rate on the person's
// pay setup in the app is the contract rate. Apploye's pay_rate is shown beside
// it when they differ, so a stale rate in either place is seen, never silently
// paid. A contractor with no hourly rate in the app is skipped and named.
// ============================================================================

const BASE = 'https://api.apploye.com';
const MAX_RANGE_DAYS = 31;

/** "7h 45m 00s", "8h 30m", "102h 15m 30s" → seconds. Anything else → null. */
function parseDuration(s) {
  if (s === null || s === undefined) return null;
  if (typeof s === 'number') return Number.isFinite(s) && s >= 0 ? Math.round(s) : null;
  const t = String(s).trim();
  if (!t) return null;
  const m = t.match(/^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?$/i);
  if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) return null;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

/** Hours to two decimals, as an invoice line carries them. */
const hoursOf = (seconds) => Math.round((seconds / 3600) * 100) / 100;

const addDays = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/** [from, to] cut into Apploye's 31-day windows, inclusive. */
function windows(from, to) {
  const out = [];
  let s = from;
  while (s <= to) {
    const e = addDays(s, MAX_RANGE_DAYS - 1) < to ? addDays(s, MAX_RANGE_DAYS - 1) : to;
    out.push([s, e]); s = addDays(e, 1);
  }
  return out;
}

/** The Apploye pay rate in force on a date, in cents, from payment_settings. */
function apployeRateOn(settings, date) {
  const hit = (Array.isArray(settings) ? settings : []).find(r => r && String(r.start || '').slice(0, 10) <= date && (!r.end || String(r.end).slice(0, 10) >= date));
  if (!hit || hit.pay_rate === null || hit.pay_rate === undefined) return null;
  const n = Number(hit.pay_rate);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

/**
 * One contractor's tracked days → invoice lines (pure).
 * days: [{ date, time_worked }]; skipDates: dates already on an invoice.
 * Returns { lines, seconds, rateMismatch } where each line is one day.
 */
function linesFromDays({ days, rateCents, apployeSettings, skipDates, from, to }) {
  const skip = skipDates instanceof Set ? skipDates : new Set(skipDates || []);
  const lines = []; let seconds = 0; const mismatch = new Set();
  for (const d of (days || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
    if (!d || !isYmd(d.date) || d.date < from || d.date > to || skip.has(d.date)) continue;
    const secs = parseDuration(d.time_worked);
    if (!secs) continue;
    const qty = hoursOf(secs);
    if (!(qty > 0)) continue;
    const theirs = apployeRateOn(apployeSettings, d.date);
    if (theirs !== null && theirs !== rateCents) mismatch.add(theirs);
    seconds += secs;
    lines.push({ serviceDate: d.date, description: 'Hours tracked in Apploye', clientId: null, unit: 'hour', qty, rateCents, amountCents: Math.round(qty * rateCents), apployeSeconds: secs });
  }
  return { lines, seconds, rateMismatchCents: [...mismatch] };
}

/** Which Apploye member is which app user: a saved link first, else the same email. */
function matchMembers(members, users, links) {
  const byEmail = new Map((members || []).filter(m => m && m.email).map(m => [String(m.email).trim().toLowerCase(), m]));
  const byId = new Map((members || []).filter(m => m && m.user_id).map(m => [String(m.user_id), m]));
  const out = {};
  for (const u of users || []) {
    if (!u) continue;
    const linked = links && links[String(u.id)];
    const m = linked ? byId.get(String(linked)) : byEmail.get(String(u.email || '').trim().toLowerCase());
    if (m) out[String(u.id)] = { memberId: String(m.user_id), email: m.email || null, name: [m.first_name, m.last_name].filter(Boolean).join(' ') || null, how: linked ? 'linked' : 'email' };
  }
  return out;
}

// ---- the client ------------------------------------------------------------------
class ApployeError extends Error {
  constructor(message, code, status) { super(message); this.code = code; this.status = status; }
}

function createApploye({ apiKey, fetchImpl, base, sleep } = {}) {
  const f = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const wait = sleep || ((ms) => new Promise(r => setTimeout(r, ms)));
  const root = base || BASE;
  async function get(path, query, attempt = 0) {
    if (!apiKey) throw new ApployeError('Apploye is not connected. Add the API key in Payroll → Connections.', 'APPLOYE_NO_KEY');
    const qs = query ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString()}` : '';
    const r = await f(`${root}${path}${qs}`, { headers: { 'X-APPLOYE-API-KEY': apiKey, Accept: 'application/json' } });
    if ((r.status === 429 || r.status === 503) && attempt < 3) {
      const after = Number(r.headers && r.headers.get ? r.headers.get('Retry-After') : 0);
      await wait(Math.min(60, after > 0 ? after : 5) * 1000);
      return get(path, query, attempt + 1);
    }
    let body = null; try { body = await r.json(); } catch (e) { body = null; }
    if (r.status === 401) throw new ApployeError('Apploye refused the API key. Check it in Payroll → Connections.', 'APPLOYE_KEY_REFUSED', 401);
    if (!r.ok) throw new ApployeError(`Apploye answered ${r.status}${body && (body.code || body.detail) ? ` (${body.code || body.detail})` : ''}.`, 'APPLOYE_ERROR', r.status);
    return body;
  }
  // Offset envelope: walk `page` until `next` is null.
  async function all(path, query, limit) {
    const out = [];
    for (let page = 1; page < 200; page++) {
      const b = await get(path, { ...(query || {}), page, limit });
      if (Array.isArray(b)) return b;
      out.push(...((b && b.results) || []));
      if (!b || !b.next) break;
    }
    return out;
  }
  return {
    organization: () => get('/v1/organizations/'),
    members: () => all('/v1/members/', {}, 100),
    paymentSettings: async (memberId) => { const b = await get(`/v1/members/${encodeURIComponent(memberId)}/payment_settings/`); return Array.isArray(b) ? b : ((b && b.results) || []); },
    /** Every tracked day for one member across [from, to], in GFC's zone. */
    async days(memberId, from, to, timezone = 'America/New_York') {
      const out = [];
      for (const [s, e] of windows(from, to)) {
        const rows = await all('/v1/time_activity_reports/', { start_date: s, end_date: e, timezone, user_id: memberId }, 20);
        for (const row of rows) for (const d of (row && row.days) || []) out.push({ date: d.date, time_worked: d.time_worked });
      }
      return out;
    }
  };
}

module.exports = { createApploye, parseDuration, hoursOf, windows, apployeRateOn, linesFromDays, matchMembers, ApployeError, BASE, MAX_RANGE_DAYS };
