// ============================================================================
// carePlanReview.js — when a care plan is due for review, and the record of a
// review that changed nothing (owner, 2026-12-04).
//
// A plan carries `review.nextReviewDate` and a cadence (90 days by default).
// Nothing ever looked at it, so a plan written in September sat unreviewed into
// the new year with no one told. This module answers two questions in one
// place, so the inbox, My Day and the Care Plan tab cannot disagree:
//
//   1. When is this client's plan next due? The latest "reviewed, no changes"
//      record for the CURRENT version wins; then the plan's own date; then, for
//      a plan written before the date existed, its effective date plus the
//      cadence. A plan never lacks a due date.
//   2. Is it due? Past the date is overdue. Within REVIEW_WINDOW_DAYS is due
//      soon, so the clinician can book the visit before it lapses.
//
// A review that changes nothing is recorded beside the plan, never written
// into it: the signed plan is a document, and changing its printed date
// without a new signature would change what was signed. A review that changes
// something is a new version, which sets its own next date.
//
// Pure: no I/O. Dates are bare YYYY-MM-DD in Georgia's calendar.
// ============================================================================
'use strict';

const REVIEW_WINDOW_DAYS = 14;
const DEFAULT_CADENCE = '90_days';
const CADENCE_DAYS = Object.freeze({ '30_days': 30, '60_days': 60, '90_days': 90, '6_months': 182, '12_months': 365 });
const NOTE_MIN = 5;
const NOTE_MAX = 1000;
const KEEP_REVIEWS = 50;

const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

// Calendar arithmetic at midday UTC, so no zone moves the day.
const addDays = (ymd, days) => {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (fromYmd, toYmd) =>
  Math.round((Date.parse(`${toYmd}T12:00:00Z`) - Date.parse(`${fromYmd}T12:00:00Z`)) / 86400000);

const cadenceDays = (cadence) => CADENCE_DAYS[cadence] || CADENCE_DAYS[DEFAULT_CADENCE];

// The plan's start, as a bare date: effective date, else when it was written.
const planStart = (plan) => {
  if (!plan) return null;
  if (isYmd(plan.effectiveDate)) return plan.effectiveDate;
  const at = plan.authoredAt || plan.updatedAt || plan.createdAt;
  return at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString().slice(0, 10) : null;
};

// The newest no-changes review recorded against this version of the plan.
const latestReviewFor = (client) => {
  const plan = client && client.carePlan;
  if (!plan) return null;
  const v = Number(plan.version || 1);
  const rows = (Array.isArray(client.carePlanReviews) ? client.carePlanReviews : [])
    .filter(r => r && Number(r.version) === v && isYmd(r.nextReviewDate));
  return rows.sort((a, b) => String(b.reviewedAt).localeCompare(String(a.reviewedAt)))[0] || null;
};

// When the current plan is next due, and why that date.
const dueFor = (client) => {
  const plan = client && client.carePlan;
  if (!plan) return null;
  const cadence = (plan.review && plan.review.cadence) || DEFAULT_CADENCE;
  const last = latestReviewFor(client);
  if (last) return { dueDate: last.nextReviewDate, cadence, source: 'review', lastReview: last };
  if (plan.review && isYmd(plan.review.nextReviewDate)) return { dueDate: plan.review.nextReviewDate, cadence, source: 'plan', lastReview: null };
  const start = planStart(plan);
  if (!start) return null;
  return { dueDate: addDays(start, cadenceDays(cadence)), cadence, source: 'cadence', lastReview: null };
};

// 'overdue' | 'due_soon' | null
const stateFor = (dueDate, today) => {
  if (!isYmd(dueDate) || !isYmd(today)) return null;
  const d = daysBetween(today, dueDate);
  if (d < 0) return 'overdue';
  if (d <= REVIEW_WINDOW_DAYS) return 'due_soon';
  return null;
};

// A client whose plan no longer needs reviewing: no plan, an inactive
// account, or a client discharged from the practice.
const isTracked = (client) => !!(client && client.carePlan
  && client.accountStatus !== 'inactive'
  && client.enrollmentStatus !== 'discharged');

const describe = (due, today) => {
  const d = daysBetween(today, due.dueDate);
  const when = d < 0 ? `was due ${-d} day${d === -1 ? '' : 's'} ago` : d === 0 ? 'is due today' : `is due in ${d} day${d === 1 ? '' : 's'}`;
  const last = due.lastReview ? ` Last reviewed ${due.lastReview.reviewedAt.slice(0, 10)} by ${due.lastReview.byName || 'a clinician'}.` : '';
  return `The care plan review ${when} (${due.dueDate}).${last}`;
};

// A "reviewed, no changes" record. The note says what was reviewed and with
// whom; the next date follows the plan's cadence from today.
const buildReview = ({ client, by, note, today, now }) => {
  const plan = client && client.carePlan;
  if (!plan) return { error: 'This client has no care plan to review.', code: 'NO_CARE_PLAN' };
  if (plan.providerCoSignStatus === 'pending') return { error: 'This version is still waiting on a co-signature. Complete it before recording a review.', code: 'CARE_PLAN_PENDING_COSIGN' };
  const text = typeof note === 'string' ? note.trim() : '';
  if (text.length < NOTE_MIN) return { error: 'Say what you reviewed and with whom (for example, "Reviewed goals with patient and daughter, no changes").', code: 'REVIEW_NOTE_REQUIRED' };
  if (text.length > NOTE_MAX) return { error: `Keep the note under ${NOTE_MAX} characters.`, code: 'REVIEW_NOTE_TOO_LONG' };
  if (!isYmd(today)) return { error: 'Today could not be read.', code: 'BAD_DATE' };
  const cadence = (plan.review && plan.review.cadence) || DEFAULT_CADENCE;
  return {
    review: {
      version: Number(plan.version || 1),
      outcome: 'no_changes',
      reviewedAt: now || new Date().toISOString(),
      reviewedOn: today,
      byId: by && by.id != null ? String(by.id) : null,
      byName: (by && (by.name || by.email)) || null,
      note: text,
      cadence,
      nextReviewDate: addDays(today, cadenceDays(cadence))
    }
  };
};

const appendReview = (client, review) =>
  [...(Array.isArray(client.carePlanReviews) ? client.carePlanReviews : []), review].slice(-KEEP_REVIEWS);

// The next review date a NEW version should start with: today plus its
// cadence. A revision used to copy the old plan's date, so a plan revised
// because it was overdue was still overdue the moment it was saved.
const nextDateForNewVersion = (cadence, today) => addDays(today, cadenceDays(cadence || DEFAULT_CADENCE));

module.exports = {
  REVIEW_WINDOW_DAYS, DEFAULT_CADENCE, CADENCE_DAYS, NOTE_MIN, NOTE_MAX,
  addDays, daysBetween, cadenceDays, latestReviewFor, dueFor, stateFor, isTracked, describe,
  buildReview, appendReview, nextDateForNewVersion
};
