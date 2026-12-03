// ============================================================================
// recruiting.js — job applications from the website, and how the office
// works them (owner, 2026-12-03).
//
// OWNER: "build caregivers first, ensure it is functional ... then you can
// build the rest." Until now the caregiver form on /careers/apply posted to a
// Google Apps Script with `mode: 'no-cors'`, so the page said "submitted"
// whether or not anything arrived, and every other role was a mailto link.
// Applications land in the app now, in one queue the office reviews.
//
// THIS FILE IS THE RULES. No I/O. routes/recruiting.js stores, gates, files
// the resume and tells people; this decides what an application is, what the
// stages are, and what a reviewer should look at first.
//
// WHAT AN APPLICATION DOES NOT ASK FOR, ON PURPOSE. The old form required the
// last four of the SSN and a date of birth, and asked for a driver's licence
// number and citizenship. None of that is needed to decide whether to call
// someone. The SSN and licence number are collected at onboarding, when the
// background check is actually run; age is asked as "18 or older?"; and
// citizenship is not asked at all, because the lawful question is whether the
// person is authorised to work in the U.S. (verified on the I-9 at hire), and
// asking citizenship invites a national-origin or citizenship discrimination
// claim. A field that is never collected cannot leak.
// ============================================================================

'use strict';

// Roles a person can apply for. `open: false` roles are listed so phase two
// can switch them on without a data change; the form only offers open roles.
const ROLES = Object.freeze([
  { id: 'caregiver', label: 'Caregiver (PCA / HHA / CNA)', family: 'caregiver', open: true, page: '/careers/pca-experienced' },
  { id: 'caregiver_student', label: 'Student Caregiver', family: 'caregiver', open: true, page: '/careers/pca-student' }
].map(Object.freeze));
const roleOf = (id) => ROLES.find(r => r.id === id) || null;

// The stages. Their labels are the Recruiting Pipeline sheet's own Stage
// dropdown (owner's sheet, 2026-11-28) where one exists, so the two never
// describe the same candidate in different words. `new` is the app's own:
// the sheet calls it "Sourced".
const STAGES = Object.freeze([
  { id: 'new', label: 'New', sheet: 'Sourced', open: true },
  { id: 'reviewing', label: 'Reviewing', sheet: 'Contacted', open: true },
  { id: 'screen_scheduled', label: 'Screen scheduled', sheet: 'Screen scheduled', open: true },
  { id: 'screened', label: 'Screened', sheet: 'Screened', open: true },
  { id: 'interview', label: 'Interview', sheet: 'Interview', open: true },
  { id: 'offer', label: 'Offer', sheet: 'Offer', open: true },
  { id: 'hired', label: 'Hired', sheet: 'Hired', open: false },
  { id: 'not_now', label: 'Not now', sheet: 'Not now', open: false },
  { id: 'not_a_fit', label: 'Not a fit', sheet: 'Not a fit', open: false },
  { id: 'withdrawn', label: 'Withdrawn', sheet: 'Not now', open: false }
].map(Object.freeze));
const STAGE_IDS = Object.freeze(STAGES.map(s => s.id));
const stageOf = (id) => STAGES.find(s => s.id === id) || null;
// Closing an application says why, so a later reader (or an EEOC inquiry) can
// see the reason was about the job.
const NEEDS_REASON = Object.freeze(['not_now', 'not_a_fit', 'withdrawn']);
// `screen_scheduled` is set only by booking a call, so the screen always has
// a date behind it; `screened` only by recording how the call went.
const SET_BY_ACTION = Object.freeze({ screen_scheduled: 'Book the screening call to move to this stage.', screened: 'Record how the screening call went to move to this stage.' });

// The answer lists the form offers, served to the page so it cannot offer a
// choice the server then refuses.
const DAYS = Object.freeze(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
const POSITIONS = Object.freeze(['Companion / Sitter', 'Personal Care Assistant (PCA)', 'Certified Nursing Assistant (CNA)', 'Home Health Aide (HHA)']);
const CERT_TYPES = Object.freeze(['CNA', 'HHA', 'PCA', 'None', 'Other']);
const SOURCES = Object.freeze(['GFC website', 'Indeed', 'ZipRecruiter', 'Facebook or Instagram', 'School or career fair', 'Referred by someone at GFC', 'Other']);
const YES_NO = Object.freeze(['Yes', 'No']);
const SCREEN_METHODS = Object.freeze([{ id: 'phone', label: 'Phone call' }, { id: 'video', label: 'Video call (Google Meet)' }]);
const OUTCOMES = Object.freeze([
  { id: 'advance', label: 'Move to interview', stage: 'interview' },
  { id: 'offer', label: 'Ready for an offer', stage: 'offer' },
  { id: 'not_a_fit', label: 'Not a fit', stage: 'not_a_fit' },
  { id: 'no_show', label: 'Did not answer / no-show', stage: null }
].map(Object.freeze));
const CRIME_QUESTIONS = Object.freeze([
  { key: 'crimeViolence', label: 'Any crime involving violence to another person?' },
  { key: 'crimeDishonesty', label: 'Any crime involving dishonesty, theft, fraud, or embezzlement?' },
  { key: 'crimeSexual', label: 'Any sexual crime, including rape, assault, or involving minors?' },
  { key: 'crimeSubstances', label: 'Any crime involving distribution or intent to distribute controlled substances?' }
].map(Object.freeze));

const RESUME_MAX_BYTES = 5 * 1024 * 1024;
const MAX_JOBS = 5;
const MAX_SCHOOLS = 2;
const MAX_REFS = 2;

const clip = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const longText = (v, n) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').trim().slice(0, n);
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || ''));
const digits = (v) => String(v || '').replace(/\D/g, '');
const pick = (v, list) => (list.includes(String(v || '')) ? String(v) : '');
const bool = (v) => v === true || v === 'true' || v === 'on' || v === '1' || v === 1;
const ymd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
const hhmm = (v) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || '')) ? String(v) : '');
const listOf = (v) => (Array.isArray(v) ? v : String(v == null ? '' : v).split(',')).map(s => String(s).trim()).filter(Boolean);

// The body arrives as JSON or as a multipart form. A multipart form carries
// the repeating blocks as JSON strings; parse them, and treat anything else
// as absent rather than failing the whole application.
function parseMaybeJson(v, fallback) {
  if (v == null || v === '') return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(String(v)); } catch (_) { return fallback; }
}

// Normalise and check one application. Returns { value } or { error, code,
// missingFields }. `today` is Georgia's date (YYYY-MM-DD).
function normalizeApplication(b, { today } = {}) {
  b = b || {};
  const role = roleOf(String(b.role || 'caregiver'));
  if (!role || !role.open) return { error: 'That role is not taking applications here yet. Please call the office.', code: 'APPLY_ROLE_CLOSED' };
  const student = role.id === 'caregiver_student';
  const a = {
    firstName: clip(b.firstName, 60), middleName: clip(b.middleName, 60), lastName: clip(b.lastName, 60),
    email: clip(b.email, 200).toLowerCase(), cell: clip(b.cell, 30), phone: clip(b.phone, 30),
    streetAddress: clip(b.streetAddress, 200), city: clip(b.city, 80), state: clip(b.state, 30) || 'GA', zip: clip(b.zip, 10),
    prevAddress: clip(b.prevAddress, 200),
    smsOk: bool(b.smsOk)
  };
  const q = {
    adult: pick(b.adult, YES_NO), workEligible: pick(b.workEligible, YES_NO),
    essentialFunctions: pick(b.essentialFunctions, YES_NO), reliableTransport: pick(b.reliableTransport, YES_NO),
    daysAvailable: listOf(b.daysAvailable).filter(d => DAYS.includes(d)),
    hoursFrom: hhmm(b.hoursFrom), hoursTo: hhmm(b.hoursTo), startDate: ymd(b.startDate),
    positions: listOf(b.positions).filter(p => POSITIONS.includes(p)),
    certType: pick(b.certType, CERT_TYPES), certNumber: clip(b.certNumber, 60), certExpiration: ymd(b.certExpiration),
    otherLicenses: longText(b.otherLicenses, 1000),
    source: pick(b.source, SOURCES), sourceOther: clip(b.sourceOther, 120),
    school: clip(b.studentSchool, 120), program: clip(b.studentProgram, 120), expectedGraduation: clip(b.expectedGraduation, 20),
    crimeExplain: longText(b.crimeExplain, 1500),
    bgConsent: bool(b.bgConsent), certAck: bool(b.certAck), sigName: clip(b.sigName, 120), sigDate: ymd(b.sigDate) || today || ''
  };
  for (const c of CRIME_QUESTIONS) q[c.key] = pick(b[c.key], YES_NO);
  const jobs = parseMaybeJson(b.workHistory, []);
  q.workHistory = (Array.isArray(jobs) ? jobs : []).slice(0, MAX_JOBS).map(j => ({
    title: clip(j && j.title, 100), employer: clip(j && j.employer, 120), from: clip(j && j.from, 20), to: clip(j && j.to, 20),
    hours: clip(j && j.hours, 10), mayContact: pick(j && j.mayContact, YES_NO), phone: clip(j && j.phone, 30),
    supervisor: clip(j && j.supervisor, 100), duties: longText(j && j.duties, 500), leftBecause: clip(j && j.leftBecause, 200)
  })).filter(j => j.title || j.employer);
  const schools = parseMaybeJson(b.education, []);
  q.education = (Array.isArray(schools) ? schools : []).slice(0, MAX_SCHOOLS).map(s => ({
    school: clip(s && s.school, 120), location: clip(s && s.location, 120), from: clip(s && s.from, 20), to: clip(s && s.to, 20),
    graduated: pick(s && s.graduated, YES_NO), degree: clip(s && s.degree, 120)
  })).filter(s => s.school);
  const refs = parseMaybeJson(b.references, []);
  q.references = (Array.isArray(refs) ? refs : []).slice(0, MAX_REFS).map(r => ({
    name: clip(r && r.name, 100), relationship: clip(r && r.relationship, 100), phone: clip(r && r.phone, 30), email: clip(r && r.email, 200)
  })).filter(r => r.name);

  const missing = [];
  if (!a.firstName) missing.push('first name');
  if (!a.lastName) missing.push('last name');
  if (!a.email) missing.push('email');
  if (!a.cell) missing.push('cell phone');
  if (!a.streetAddress) missing.push('street address');
  if (!a.city) missing.push('city');
  if (!a.zip) missing.push('ZIP code');
  if (!q.adult) missing.push('whether you are 18 or older');
  if (!q.workEligible) missing.push('whether you are authorized to work in the U.S.');
  if (!q.essentialFunctions) missing.push('the essential functions question');
  if (!q.reliableTransport) missing.push('the transportation question');
  if (student && !q.school) missing.push('your school');
  for (const c of CRIME_QUESTIONS) if (!q[c.key]) { missing.push('the criminal history questions'); break; }
  if (!q.bgConsent) missing.push('the background check authorization');
  if (!q.certAck) missing.push('the certification statement');
  if (!q.sigName) missing.push('your typed signature');
  if (missing.length) return { error: `Please complete: ${missing.join(', ')}.`, code: 'APPLY_INCOMPLETE', missingFields: missing };
  if (!isEmail(a.email)) return { error: 'That email address does not look right.', code: 'APPLY_BAD_EMAIL' };
  if (digits(a.cell).length < 10) return { error: 'Please enter a 10-digit cell phone number.', code: 'APPLY_BAD_PHONE' };
  // The signature must be the applicant's own name, or it is not a signature.
  const norm = (s) => s.toLowerCase().replace(/[^a-z]/g, '');
  if (!norm(q.sigName).includes(norm(a.firstName)) || !norm(q.sigName).includes(norm(a.lastName))) {
    return { error: 'Please type your full legal name as your signature (first and last name).', code: 'APPLY_SIGNATURE_NAME' };
  }
  return { value: { role: role.id, applicant: a, answers: q } };
}

// Resume: PDF or Word only, read from the BYTES rather than the name or the
// browser's word for it. Returns { ok, mime, ext } or { ok:false, error }.
function checkResume(buf, originalName) {
  if (!buf || !buf.length) return { ok: false, error: 'The resume file is empty.', code: 'RESUME_EMPTY' };
  if (buf.length > RESUME_MAX_BYTES) return { ok: false, error: 'The resume is over 5 MB. Please upload a smaller file.', code: 'RESUME_TOO_LARGE' };
  const head = buf.slice(0, 8);
  const name = String(originalName || '').toLowerCase();
  if (head.slice(0, 5).toString('latin1') === '%PDF-') return { ok: true, mime: 'application/pdf', ext: 'pdf' };
  // A .docx is a zip; only accept a zip that says it is .docx.
  if (head[0] === 0x50 && head[1] === 0x4b && name.endsWith('.docx')) return { ok: true, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx' };
  if (head.toString('hex') === 'd0cf11e0a1b11ae1' && name.endsWith('.doc')) return { ok: true, mime: 'application/msword', ext: 'doc' };
  return { ok: false, error: 'Please upload your resume as a PDF or Word document.', code: 'RESUME_BAD_TYPE' };
}

// A short reference the applicant and the office can both quote. No 0/O,
// 1/I/L, 2/Z, 5/S, 8/B, the same alphabet the order references use.
const REF_ALPHABET = '34679ACDEFGHJKMNPQRTUVWXY';
function makeRef(randomBytes) {
  const bytes = randomBytes(6);
  let s = '';
  for (let i = 0; i < 6; i++) s += REF_ALPHABET[bytes[i] % REF_ALPHABET.length];
  return `APP-${s}`;
}

function fullName(row) {
  const a = (row && row.applicant) || {};
  return [a.firstName, a.lastName].filter(Boolean).join(' ') || 'Applicant';
}

function buildRow({ id, ref, value, at, ipHash }) {
  return {
    id, ref, role: value.role, stage: 'new', submittedAt: at, updatedAt: at,
    applicant: value.applicant, answers: value.answers,
    resume: null, ownerId: null, ownerName: null,
    notes: [], history: [{ at, by: null, byName: 'Website', from: null, to: 'new', reason: 'Applied on the website' }],
    screening: null, sheet: null, ipHash: ipHash || null, source: 'website'
  };
}

// What a reviewer should look at first. These are flags for a person to
// read, never an automatic rejection: a "Yes" on a criminal history question
// is not by itself disqualifying (EEOC guidance on arrest and conviction
// records, 2012), and the Georgia fingerprint check at onboarding is what
// decides eligibility under the state's rules.
function reviewFlags(row) {
  const q = (row && row.answers) || {};
  const f = [];
  if (q.adult === 'No') f.push({ level: 'stop', text: 'Says they are under 18.' });
  if (q.workEligible === 'No') f.push({ level: 'stop', text: 'Says they are not authorized to work in the U.S.' });
  if (q.essentialFunctions === 'No') f.push({ level: 'look', text: 'Says they cannot perform the essential functions even with reasonable accommodation. Talk with them about what the job involves before deciding; do not close on this answer alone.' });
  if (q.reliableTransport === 'No') f.push({ level: 'look', text: 'No reliable transportation.' });
  if (CRIME_QUESTIONS.some(c => q[c.key] === 'Yes')) f.push({ level: 'look', text: 'Answered Yes to a criminal history question. Read the explanation; the fingerprint check at onboarding decides eligibility.' });
  const wantsCert = (q.positions || []).some(p => /CNA|HHA/.test(p));
  if (wantsCert && (!q.certType || q.certType === 'None')) f.push({ level: 'look', text: 'Applied for a CNA or HHA position with no certification listed.' });
  if (q.certExpiration && q.certExpiration < new Date().toISOString().slice(0, 10)) f.push({ level: 'look', text: 'Certification has expired.' });
  if (!(q.workHistory || []).length) f.push({ level: 'info', text: 'No work history entered.' });
  if (!(row && row.resume)) f.push({ level: 'info', text: 'No resume uploaded.' });
  return f;
}

// One row for the queue list: enough to sort and pick, nothing more.
function summary(row) {
  const q = row.answers || {};
  const st = stageOf(row.stage);
  return {
    id: row.id, ref: row.ref, name: fullName(row), role: row.role, roleLabel: (roleOf(row.role) || {}).label || row.role,
    stage: row.stage, stageLabel: st ? st.label : row.stage, open: st ? st.open : true,
    submittedAt: row.submittedAt, updatedAt: row.updatedAt,
    city: (row.applicant || {}).city || '', certType: q.certType || '', positions: q.positions || [],
    hasResume: !!row.resume, ownerName: row.ownerName || null,
    screening: row.screening && row.screening.status === 'scheduled' ? { date: row.screening.date, time: row.screening.time, method: row.screening.method } : null,
    flags: reviewFlags(row).filter(f => f.level !== 'info').length
  };
}

// The applicant as the office sees them: everything they gave, minus the
// hashed address. Drive ids never leave the server.
function detail(row) {
  const { ipHash, ...rest } = row;
  return {
    ...rest,
    name: fullName(row),
    roleLabel: (roleOf(row.role) || {}).label || row.role,
    stageLabel: (stageOf(row.stage) || {}).label || row.stage,
    resume: row.resume ? { fileName: row.resume.fileName, size: row.resume.size, mime: row.resume.mime, at: row.resume.at } : null,
    resumeError: row.resumeError || null,
    flags: reviewFlags(row)
  };
}

// Moving a stage by hand. Returns { ok } or { ok:false, error, code }.
function checkStageChange(row, to, reason) {
  if (!STAGE_IDS.includes(to)) return { ok: false, error: 'That is not a stage.', code: 'STAGE_UNKNOWN' };
  if (to === row.stage) return { ok: false, error: 'The application is already at that stage.', code: 'STAGE_SAME' };
  if (SET_BY_ACTION[to]) return { ok: false, error: SET_BY_ACTION[to], code: 'STAGE_SET_BY_ACTION' };
  if (NEEDS_REASON.includes(to) && !clip(reason, 500)) return { ok: false, error: 'Please give a reason. It is kept with the application.', code: 'STAGE_REASON_REQUIRED' };
  return { ok: true };
}

// Booking a screening call. `now` is an ISO instant; the call must be in the
// future in Georgia time, which the caller works out (minutes since epoch of
// the Eastern wall time) and passes as `startsInFuture`.
function normalizeScreening(b, { startsInFuture } = {}) {
  b = b || {};
  const date = ymd(b.date); const time = hhmm(b.time);
  const minutes = Math.min(120, Math.max(10, parseInt(b.minutes, 10) || 20));
  const method = SCREEN_METHODS.some(m => m.id === b.method) ? b.method : '';
  const missing = [];
  if (!date) missing.push('date');
  if (!time) missing.push('time');
  if (!method) missing.push('phone or video');
  if (!b.interviewerId) missing.push('who is making the call');
  if (missing.length) return { error: `Please choose the ${missing.join(', ')}.`, code: 'SCREEN_INCOMPLETE' };
  if (startsInFuture === false) return { error: 'That time has already passed. Choose a time in the future.', code: 'SCREEN_IN_PAST' };
  return { value: { date, time, minutes, method, interviewerId: String(b.interviewerId), note: longText(b.note, 500), emailApplicant: b.emailApplicant !== false && b.emailApplicant !== 'false' } };
}

// Questions the screener works through on the call, kept on the application
// with the answers. The same short list every time, so candidates are
// compared on the same things.
const SCREEN_QUESTIONS = Object.freeze([
  { key: 'interest', label: 'Why home care, and why GFC?' },
  { key: 'experience', label: 'Hands-on experience: bathing, toileting, transfers, dementia care' },
  { key: 'availability', label: 'Confirm days, hours, start date and travel area' },
  { key: 'certification', label: 'Certification and registry status (if CNA or HHA)' },
  { key: 'scenario', label: 'Scenario: a client refuses a bath and becomes upset. What do you do?' },
  { key: 'questions', label: 'Their questions for us; pay range explained' }
].map(Object.freeze));

function normalizeOutcome(b) {
  b = b || {};
  const outcome = OUTCOMES.find(o => o.id === b.outcome);
  if (!outcome) return { error: 'Choose how the call went.', code: 'OUTCOME_REQUIRED' };
  const answers = {};
  for (const sq of SCREEN_QUESTIONS) answers[sq.key] = longText(b.answers && b.answers[sq.key], 1000);
  const notes = longText(b.notes, 2000);
  if (outcome.id === 'not_a_fit' && !notes) return { error: 'Please say why in the notes. It is kept with the application.', code: 'OUTCOME_REASON_REQUIRED' };
  const rating = parseInt(b.rating, 10);
  return { value: { outcome: outcome.id, stage: outcome.stage, answers, notes, rating: rating >= 1 && rating <= 5 ? rating : null } };
}

// The row the Recruiting Pipeline sheet's Caregivers tab gets, in its own
// column order: Name, Start Readiness, Credentials, Role / Track, Email,
// Phone, Location, Source, Status / Disposition, Notes, Resume / application,
// Stage, Next step, Next step date, Owner.
function sheetRow(row, appUrl) {
  const q = row.answers || {};
  const a = row.applicant || {};
  const st = stageOf(row.stage) || {};
  const cred = q.certType && q.certType !== 'None' ? q.certType + (q.certNumber ? ` #${q.certNumber}` : '') : '';
  const next = nextStep(row);
  return [
    fullName(row), '', cred, (roleOf(row.role) || {}).label || row.role, a.email || '', a.cell || '',
    [a.city, a.state].filter(Boolean).join(', '), `Website application${q.source ? ` (heard via ${q.source})` : ''}`,
    st.label || row.stage, `App ref ${row.ref}`, appUrl || '', st.sheet || '', next.text, next.date, row.ownerName || ''
  ];
}

// What happens next, for the queue and the sheet.
// "Sat, Dec 5 at 10:30 AM Eastern" from a stored date and time. The date is a
// calendar date with no zone, so it is read at midday UTC and printed in UTC:
// nothing about it moves with the server's clock.
function callLabel(date, time) {
  if (!ymd(date)) return '';
  const d = new Date(date + 'T12:00:00Z');
  const day = d.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  if (!hhmm(time)) return day;
  const [h, m] = time.split(':').map(Number);
  return `${day} at ${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'} Eastern`;
}

function nextStep(row) {
  const s = row.screening;
  switch (row.stage) {
    case 'new': return { text: 'Review the application', date: '' };
    case 'reviewing': return { text: 'Book a screening call or close', date: '' };
    case 'screen_scheduled': return { text: `${s && s.method === 'video' ? 'Video' : 'Phone'} screening call`, date: s ? s.date : '', time: s ? s.time : '' };
    case 'screened': return { text: 'Decide: interview, offer or close', date: '' };
    case 'interview': return { text: 'In-person interview and skills check', date: '' };
    case 'offer': return { text: 'Send the offer from Staff Onboarding', date: '' };
    default: return { text: '', date: '' };
  }
}

module.exports = {
  ROLES, roleOf, STAGES, STAGE_IDS, stageOf, NEEDS_REASON, SET_BY_ACTION,
  DAYS, POSITIONS, CERT_TYPES, SOURCES, YES_NO, SCREEN_METHODS, OUTCOMES, CRIME_QUESTIONS, SCREEN_QUESTIONS,
  RESUME_MAX_BYTES, normalizeApplication, checkResume, makeRef, fullName, buildRow, reviewFlags, summary, detail,
  checkStageChange, normalizeScreening, normalizeOutcome, sheetRow, nextStep, callLabel
};
