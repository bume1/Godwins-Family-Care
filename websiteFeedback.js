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
  other: 'Other',
});

const LOCATIONS = Object.freeze({
  home: 'In my home or residence',
  atlanta: 'Atlanta (Vinings)',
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
  const publishOk = b.publishOk === true || b.publishOk === 'true' || b.publishOk === 'on';
  const nameAs = Object.prototype.hasOwnProperty.call(NAME_AS, b.nameAs) ? b.nameAs : 'first_initial';

  const missing = [];
  if (!who) missing.push('who you are');
  if (!rating && !comments) missing.push('a rating or a few words');
  if (wantsContact && !email && !phone) missing.push('an email or phone so we can reach you');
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
      wantsContact, publishOk, nameAs, displayName,
    },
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
    { label: 'OK to quote on website', value: row.publishOk ? `Yes, as "${row.displayName}"` : 'No' },
  ];
}

module.exports = { normalize, googleReviewUrl, officeFields, WHO, LOCATIONS, NAME_AS };
