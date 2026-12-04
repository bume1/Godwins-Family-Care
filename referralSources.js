// ============================================================================
// referralSources.js — WHERE A CLIENT CAME FROM (owner, 2026-12-04: "add
// referral source"). Pure rules only; the routes live in server.js.
//
// One record, `referral`, on a free-assessment lead and on a client:
//   source       a code from SOURCES (the family's own words on the website)
//   name         who referred them, when the source has a name to give
//                (the doctor's office, the hospital, the community)
//   creditedStaff the GFC team member who brought the client in, set by the
//                office only. It is how a Community Care Liaison's work is
//                verified. Whether any pay follows is the pay sheet's rule,
//                never this module's: insured patients are never paid for
//                per patient (Anti-Kickback Statute).
//   history      every change, who and when, append-only.
//
// The website asks "How did you hear about us?" and it is OPTIONAL: a family
// in a hurry is never held up by a marketing question. The office fills in or
// corrects it on the lead or on the client record.
//
// A converted lead hands its referral to the new client, so the report counts
// one person once, from first call to discharge.
// ============================================================================

'use strict';

const SOURCES = Object.freeze([
  { code: 'physician', label: 'Doctor or medical office', nameLabel: 'Which doctor or office?' },
  { code: 'hospital', label: 'Hospital or discharge planner', nameLabel: 'Which hospital?' },
  { code: 'senior_living', label: 'Senior living or care community', nameLabel: 'Which community?' },
  { code: 'agency', label: 'Home health or hospice agency', nameLabel: 'Which agency?' },
  { code: 'case_manager', label: 'Case manager or social worker', nameLabel: 'Their name or organization' },
  { code: 'va', label: 'VA (Veterans Affairs)', nameLabel: 'Which VA office or staff member?' },
  { code: 'insurance', label: 'Insurance plan', nameLabel: 'Which plan?' },
  { code: 'gfc_staff', label: 'Someone from Godwins Family Care', nameLabel: 'Their name' },
  { code: 'client', label: 'A current or past client', nameLabel: 'Their name (optional)' },
  { code: 'friend_family', label: 'Friend or family' },
  { code: 'online_search', label: 'Online search (Google, Bing)' },
  { code: 'social_media', label: 'Social media' },
  { code: 'event', label: 'Community event or presentation', nameLabel: 'Which event?' },
  { code: 'print_ad', label: 'Flyer, mailer or ad' },
  { code: 'other', label: 'Other', nameLabel: 'Tell us where', nameRequired: true }
].map(Object.freeze));
const CODES = Object.freeze(SOURCES.map(s => s.code));
const sourceFor = (code) => SOURCES.find(s => s.code === code) || null;
const NOT_RECORDED = 'Not recorded';

const clean = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Check what a form sent. Returns { value: { source, name } }, { value: null }
 * when nothing was given and nothing is required, or { error, code, field }.
 * A source the list does not offer is refused by name, never dropped.
 */
function normalizeReferral(body, { required = false } = {}) {
  const b = body || {};
  const source = clean(b.referralSource != null ? b.referralSource : b.source, 40);
  const name = clean(b.referralName != null ? b.referralName : b.name, 120);
  if (!source) {
    if (required) return { field: 'referralSource', code: 'REFERRAL_SOURCE_REQUIRED', error: 'Choose where the referral came from.' };
    if (name) return { field: 'referralSource', code: 'REFERRAL_SOURCE_REQUIRED', error: 'Choose how they heard about us, then add the name.' };
    return { value: null };
  }
  const s = sourceFor(source);
  if (!s) return { field: 'referralSource', code: 'REFERRAL_BAD_SOURCE', error: 'That answer is not one of the choices for how they heard about us.' };
  if (s.nameRequired && !name) return { field: 'referralName', code: 'REFERRAL_NAME_REQUIRED', error: 'Tell us where you heard about us.' };
  // A name only belongs where the source asks for one.
  return { value: { source: s.code, name: s.nameLabel ? name : '' } };
}

// The record stored on a lead or a client. `prior` is the record being
// replaced; its history carries over and the change is appended.
function buildReferral({ prior, source, name, credited, at, by }) {
  const s = sourceFor(source);
  const history = Array.isArray(prior && prior.history) ? [...prior.history] : [];
  const next = {
    source: s ? s.code : null,
    sourceLabel: s ? s.label : null,
    name: name || '',
    creditedStaffId: credited ? credited.id : null,
    creditedStaffName: credited ? credited.name : null,
    updatedAt: at,
    updatedBy: by || null
  };
  history.push({ at, by: by || null, source: next.source, name: next.name, creditedStaffId: next.creditedStaffId, creditedStaffName: next.creditedStaffName });
  return { ...next, history };
}

// True when an edit changes nothing, so the history does not fill with no-ops.
function sameReferral(a, b) {
  const x = a || {}; const y = b || {};
  return (x.source || null) === (y.source || null) && (x.name || '') === (y.name || '')
    && (x.creditedStaffId || null) === (y.creditedStaffId || null);
}

// Who may be credited: an active member of the GFC team. Checked on the server
// against the user list, never trusted from the form.
function creditableStaff(users, { isTeam, isActive, label }) {
  return (users || []).filter(u => u && isTeam(u) && isActive(u))
    .map(u => ({ id: u.id, name: u.name || u.email, type: label ? label(u) : '' }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

// ---- the report ------------------------------------------------------------
// One row per person referred. A converted lead is counted on its client, so
// nobody is counted twice. Stages, furthest first:
//   discharged  enrolled and later discharged
//   enrolled    enrolled now
//   client      a client record exists, enrollment not finished
//   not_a_fit   a lead the office closed as not a fit
//   open        a lead still being worked
const STAGE_KEYS = Object.freeze(['open', 'not_a_fit', 'client', 'enrolled', 'discharged']);

function clientStage(c) {
  if (c.enrollmentStatus === 'discharged') return 'discharged';
  if (c.enrollmentStatus === 'enrolled') return 'enrolled';
  return 'client';
}
// Private pay, as the intake records it. Shown beside a credited staff
// member's numbers because only private-pay clients can carry a per-client
// commission under the pay sheet.
function isPrivatePayOnly(c) {
  const t = (c.intake && c.intake.insuranceTypes) || [];
  return Array.isArray(t) && t.length > 0 && t.every(x => x === 'Private pay only');
}

function referralItems({ leads, clients }) {
  const items = [];
  const clientIds = new Set();
  for (const c of clients || []) {
    if (!c) continue;
    clientIds.add(c.id);
    items.push({ referral: c.referral || null, at: c.createdAt || null, stage: clientStage(c), privatePay: isPrivatePayOnly(c) });
  }
  for (const l of leads || []) {
    if (!l) continue;
    // Converted: counted on its client, unless that client is gone.
    if (l.status === 'converted' && l.clientId && clientIds.has(l.clientId)) continue;
    const stage = l.status === 'not_a_fit' ? 'not_a_fit' : l.status === 'converted' ? 'client' : 'open';
    items.push({ referral: l.referral || null, at: l.createdAt || null, stage, privatePay: false });
  }
  return items;
}

function emptyCounts() {
  const o = { total: 0, becameClients: 0, everEnrolled: 0, privatePayEnrolled: 0 };
  for (const k of STAGE_KEYS) o[k] = 0;
  return o;
}
function add(counts, it) {
  counts.total += 1;
  counts[it.stage] += 1;
  if (['client', 'enrolled', 'discharged'].includes(it.stage)) counts.becameClients += 1;
  if (['enrolled', 'discharged'].includes(it.stage)) {
    counts.everEnrolled += 1;
    if (it.privatePay) counts.privatePayEnrolled += 1;
  }
}
const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Counts by source, by named referrer and by credited staff member, for the
 * people referred between `from` and `to` (YYYY-MM-DD, inclusive, either
 * optional). Counts only: no client names leave this function.
 */
function buildReport({ leads, clients, from, to }) {
  const inWindow = (at) => {
    const d = String(at || '').slice(0, 10);
    if (from && (!d || d < from)) return false;
    if (to && (!d || d > to)) return false;
    return true;
  };
  const items = referralItems({ leads, clients }).filter(it => inWindow(it.at));
  const bySource = new Map();
  const byReferrer = new Map();
  const byStaff = new Map();
  const totals = emptyCounts();
  for (const it of items) {
    add(totals, it);
    const r = it.referral || {};
    const s = sourceFor(r.source);
    const sKey = s ? s.code : '';
    if (!bySource.has(sKey)) bySource.set(sKey, { source: sKey || null, label: s ? s.label : NOT_RECORDED, ...emptyCounts() });
    add(bySource.get(sKey), it);
    if (s && r.name) {
      const key = `${sKey}|${fold(r.name)}`;
      if (!byReferrer.has(key)) byReferrer.set(key, { source: sKey, sourceLabel: s.label, name: r.name, ...emptyCounts() });
      add(byReferrer.get(key), it);
    }
    if (r.creditedStaffId) {
      if (!byStaff.has(r.creditedStaffId)) byStaff.set(r.creditedStaffId, { staffId: r.creditedStaffId, name: r.creditedStaffName || 'Staff member', ...emptyCounts() });
      add(byStaff.get(r.creditedStaffId), it);
    }
  }
  const order = (a, b) => (b.total - a.total) || String(a.label || a.name).localeCompare(String(b.label || b.name));
  return {
    from: from || null, to: to || null, totals,
    bySource: [...bySource.values()].sort((a, b) => (a.source === null) - (b.source === null) || order(a, b)),
    byReferrer: [...byReferrer.values()].sort(order),
    byStaff: [...byStaff.values()].sort(order)
  };
}

module.exports = {
  SOURCES, CODES, NOT_RECORDED, STAGE_KEYS,
  sourceFor, normalizeReferral, buildReferral, sameReferral, creditableStaff,
  referralItems, buildReport, isPrivatePayOnly
};
