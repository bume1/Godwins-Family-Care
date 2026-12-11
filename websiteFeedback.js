// ============================================================================
// websiteFeedback.js — the "Share your experience" form on the public website
// (owner, 2026-11-29). Patients, families, partners and veterans seen for a
// VA exam leave feedback here; it is kept in `website_feedback` and the office
// is emailed.
//
// RULES THIS FILE HOLDS:
//   - Google's review policy bans "review gating" (only sending happy people
//     to Google). So the Google link, once configured, is offered to EVERY
//     submitter whatever their rating. normalize() never looks at the rating
//     to decide that, and the test pins it.
//   - We do not ask for health details. A person may still type some, so the
//     stored row is PHI (dataMigration.js) and the office email is marked PHI.
//   - A comment is only quoted on the website when the person ticked the
//     permission box. `publishOk` records that, and `displayName` is how they
//     asked to be named (never more than first name and last initial).
//   - Veterans: an exam is not treatment, and the claim belongs to the VA and
//     the exam vendor. Nothing here is sent to either, and the page says so.
// ============================================================================

const WHO = Object.freeze({
  patient: 'Patient or client',
  family: 'Family member or caregiver',
  veteran: 'Veteran (VA exam)',
  partner: 'Facility or community partner',
  seminar: 'Seminar or event attendee',
  other: 'Other',
});

const LOCATIONS = Object.freeze({
  home: 'In my home or residence',
  atlanta: 'Atlanta (Vinings)',
  buckhead: 'Atlanta (Buckhead)',
  savannah: 'Savannah',
  brunswick: 'Brunswick',
  telehealth: 'Video or phone visit',
  other: 'Other',
});

const NAME_AS = Object.freeze({
  first_initial: 'First name and last initial',
  anonymous: 'Anonymous',
});

const clip = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

// Returns { ok: true, row } or { ok: false, status, error, code, missingFields }.
function normalize(body) {
  const b = body || {};
  const who = Object.prototype.hasOwnProperty.call(WHO, b.who) ? b.who : '';
  const location = Object.prototype.hasOwnProperty.call(LOCATIONS, b.location) ? b.location : '';
  const r = Number.parseInt(b.rating, 10);
  const rating = Number.isInteger(r) && r >= 1 && r <= 5 ? r : null;
  const comments = String(b.comments == null ? '' : b.comments).replace(/\r\n?/g, '\n').trim().slice(0, 3000);
  const firstName = clip(b.firstName, 60);
  const lastName = clip(b.lastName, 60);
  const email = clip(b.email, 200);
  const phone = clip(b.phone, 40);
  const wantsContact = b.wantsContact === true || b.wantsContact === 'true' || b.wantsContact === 'on';
  // A veteran may give permission too (owner, 2026-12-10), but a veteran's
  // name is never shown: the website quotes them as "Veteran", anonymously.
  const publishOk = b.publishOk === true || b.publishOk === 'true' || b.publishOk === 'on';
  const nameAs = who === 'veteran' ? 'anonymous'
    : (Object.prototype.hasOwnProperty.call(NAME_AS, b.nameAs) ? b.nameAs : 'first_initial');
  const src = cleanSource(b.src);
  // The typed name that signs the website permission (owner, 2026-12-10).
  const consentName = publishOk ? clip(b.consentName, 120) : '';

  const missing = [];
  if (!who) missing.push('who you are');
  if (!rating && !comments) missing.push('a rating or a few words');
  if (wantsContact && !email && !phone) missing.push('an email or phone so we can reach you');
  if (publishOk && consentName.length < 2) missing.push('your full name to sign the permission to share');
  if (missing.length) {
    return { ok: false, status: 400, error: `Please add ${missing.join(' and ')}.`, code: 'FEEDBACK_INCOMPLETE', missingFields: missing };
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, status: 400, error: 'That email address does not look right.', code: 'FEEDBACK_BAD_EMAIL' };
  }

  let displayName = 'Anonymous';
  if (nameAs === 'first_initial' && firstName) displayName = firstName + (lastName ? ` ${lastName[0].toUpperCase()}.` : '');

  return {
    ok: true,
    row: {
      who, location, rating, comments, firstName, lastName, email, phone,
      wantsContact, publishOk, nameAs, displayName, src, consentName,
    },
  };
}

// Which send a response came from (?src= on the link, e.g. "dec-2026-patients").
// A short tag only: lower-case letters, digits and dashes, so a link can never
// carry a name or anything else into the record.
function cleanSource(v) {
  const t = String(v == null ? '' : v).toLowerCase().trim().slice(0, 40);
  return /^[a-z0-9][a-z0-9-]*$/.test(t) ? t : '';
}

// ---- The office's follow-up (owner, 2026-12-08) -----------------------------
// Every response starts "new". The office marks it reviewed, or records what
// was done when someone followed up. A response NEEDS follow-up when the
// person asked to be contacted or rated the visit 1 or 2 stars; those are the
// ones the office email flags and the list puts first.
const STATUSES = Object.freeze({
  new: 'New',
  reviewed: 'Reviewed',
  followed_up: 'Followed up',
});

function needsFollowUp(row) {
  if (!row) return false;
  return row.wantsContact === true || (Number.isInteger(row.rating) && row.rating <= 2);
}

function statusOf(row) {
  return row && Object.prototype.hasOwnProperty.call(STATUSES, row.status) ? row.status : 'new';
}

// True while a flagged response has no recorded follow-up.
function awaitingFollowUp(row) {
  return needsFollowUp(row) && statusOf(row) !== 'followed_up';
}

// Returns { ok: true, patch } or { ok: false, status, error, code }.
// Recording a follow-up needs a note saying what was done.
function checkUpdate(body, actor, now = new Date()) {
  const b = body || {};
  const status = Object.prototype.hasOwnProperty.call(STATUSES, b.status) ? b.status : '';
  if (!status) return { ok: false, status: 400, error: 'Choose New, Reviewed or Followed up.', code: 'FEEDBACK_BAD_STATUS' };
  const note = String(b.note == null ? '' : b.note).replace(/\r\n?/g, '\n').trim().slice(0, 2000);
  if (status === 'followed_up' && !note) {
    return { ok: false, status: 400, error: 'Add a note saying how you followed up.', code: 'FEEDBACK_NOTE_REQUIRED' };
  }
  const who = actor ? { id: actor.id || null, name: actor.name || actor.email || 'Staff' } : { id: null, name: 'Staff' };
  return { ok: true, patch: { status, note, updatedBy: who, updatedAt: now.toISOString() } };
}

// Applies a checked patch. History is kept, newest last.
function applyUpdate(row, patch) {
  const history = Array.isArray(row.history) ? row.history.slice() : [];
  history.push({ status: patch.status, note: patch.note, by: patch.updatedBy, at: patch.updatedAt });
  return Object.assign({}, row, {
    status: patch.status,
    followUpNote: patch.note || row.followUpNote || '',
    updatedBy: patch.updatedBy,
    updatedAt: patch.updatedAt,
    history,
  });
}

// What the office list shows for one row, labels resolved.
function staffRow(row) {
  return {
    id: row.id,
    at: row.at,
    who: row.who, whoLabel: WHO[row.who] || row.who || '',
    location: row.location || '', locationLabel: LOCATIONS[row.location] || '',
    rating: row.rating || null,
    comments: row.comments || '',
    name: [row.firstName, row.lastName].filter(Boolean).join(' '),
    email: row.email || '', phone: row.phone || '',
    wantsContact: row.wantsContact === true,
    publishOk: row.publishOk === true, displayName: row.displayName || 'Anonymous',
    onWebsite: !!(row.website && row.website.published),
    src: row.src || '',
    status: statusOf(row), statusLabel: STATUSES[statusOf(row)],
    needsFollowUp: needsFollowUp(row),
    awaitingFollowUp: awaitingFollowUp(row),
    followUpNote: row.followUpNote || '',
    updatedBy: row.updatedBy || null, updatedAt: row.updatedAt || null,
    history: Array.isArray(row.history) ? row.history : [],
  };
}

// Newest first, with anything still awaiting follow-up on top.
function sortForOffice(rows) {
  return rows.slice().sort((a, b) => {
    const fa = awaitingFollowUp(a) ? 0 : 1, fb = awaitingFollowUp(b) ? 0 : 1;
    if (fa !== fb) return fa - fb;
    return String(b.at || '').localeCompare(String(a.at || ''));
  });
}

// Totals for the top of the list: how many, the average rating, how many
// still awaiting follow-up, and the same broken out by send (src).
function summarize(rows) {
  const one = (list) => {
    const rated = list.filter(r => Number.isInteger(r.rating));
    const avg = rated.length ? Math.round((rated.reduce((s, r) => s + r.rating, 0) / rated.length) * 10) / 10 : null;
    return { count: list.length, rated: rated.length, averageRating: avg, awaitingFollowUp: list.filter(awaitingFollowUp).length };
  };
  const bySrc = {};
  for (const r of rows) { const k = r.src || ''; (bySrc[k] = bySrc[k] || []).push(r); }
  return {
    all: one(rows),
    bySource: Object.keys(bySrc).sort().map(k => Object.assign({ src: k }, one(bySrc[k]))),
  };
}

// The Google review link is one setting today (one Business Profile). It is
// offered to everyone who submits; see the rule above.
function googleReviewUrl(env = process.env) {
  const u = String(env.GOOGLE_REVIEW_URL || '').trim();
  return /^https:\/\/[^\s"'<>]+$/.test(u) ? u : '';
}

function officeFields(row) {
  return [
    { label: 'From', value: WHO[row.who] || row.who },
    { label: 'Where', value: LOCATIONS[row.location] || 'Not given' },
    { label: 'Rating', value: row.rating ? `${row.rating} of 5` : 'Not given' },
    { label: 'Name', value: [row.firstName, row.lastName].filter(Boolean).join(' ') || 'Not given' },
    { label: 'Email', value: row.email || '' },
    { label: 'Phone', value: row.phone || '' },
    { label: 'Wants a call back', value: row.wantsContact ? 'Yes' : 'No' },
    { label: 'OK to quote on website', value: row.publishOk ? `Yes, as "${row.displayName}"${row.publishConsent && row.publishConsent.signedName ? `, signed by ${row.publishConsent.signedName}` : ''}` : 'No' },
    { label: 'Needs follow-up', value: needsFollowUp(row) ? 'Yes' : 'No' },
    { label: 'Sent from', value: row.src || 'Direct link' },
  ];
}

module.exports = {
  normalize, googleReviewUrl, officeFields, cleanSource,
  needsFollowUp, awaitingFollowUp, statusOf, checkUpdate, applyUpdate, staffRow, sortForOffice, summarize,
  WHO, LOCATIONS, NAME_AS, STATUSES,
};
