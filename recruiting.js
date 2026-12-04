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
// ONBOARDING IDENTITY, CAREGIVERS ONLY (owner, 2026-12-04: "add back DOB,
// last 4 of SSN at least and DL and citizenship, as these matter for
// onboarding"). Phase one left these off the form; the owner put them back for
// caregiver applicants. They live in `row.identity`, apart from the answers,
// and they are (a) never copied to the pipeline sheet or any email, (b) never
// read by reviewFlags, so they cannot steer who gets a call, and (c) shown
// only on the application itself, to people who hold Recruiting. Citizenship
// is asked in the I-9 Section 1 categories; it is for the I-9 at hire and must
// not be used to screen anyone out (8 U.S.C. 1324b).
// ============================================================================

'use strict';

// Roles a person can apply for (phase two, owner 2026-12-04: "then you can
// build the rest"). Every careers page now applies here. `family` decides
// which questions the form asks and which the server requires:
//   caregiver  - positions and a CNA/HHA/PCA certification;
//   clinical   - LPN and nurse practitioners: a licence, BLS, home visits;
//   physician  - the collaborating (delegating) physician under a Georgia NPA;
//   liaison    - the remote Community Care Liaison: referral experience.
// `transport` is whether the job means driving to clients; the liaison works
// remotely and the physician is reached by phone, so neither is asked.
// `sheetTab` is where the Recruiting Pipeline sheet keeps the candidate: the
// office already tracks LPNs on the Caregivers tab.
const ROLES = Object.freeze([
  { id: 'caregiver', label: 'Caregiver (PCA / HHA / CNA)', title: 'Caregiver Application', family: 'caregiver', open: true, page: '/careers/pca-experienced', transport: true, sheetTab: 'Caregivers' },
  { id: 'caregiver_student', label: 'Student Caregiver', title: 'Student Caregiver Application', family: 'caregiver', open: true, page: '/careers/pca-student', transport: true, sheetTab: 'Caregivers' },
  { id: 'lpn', label: 'Licensed Practical Nurse (LPN)', title: 'LPN Application', family: 'clinical', open: true, page: '/careers/lpn', transport: true, licenseTypes: Object.freeze(['LPN']), compact: true, sheetTab: 'Caregivers' },
  { id: 'np_primary', label: 'Nurse Practitioner, Primary Care', title: 'Nurse Practitioner Application', family: 'clinical', open: true, page: '/careers/nurse-practitioner', transport: true, prescriber: true, contractOk: true, cpExams: true, minYears: 2, licenseTypes: Object.freeze(['FNP', 'AGPCNP', 'AGACNP', 'Other NP']), sheetTab: 'Clinical & Liaison' },
  { id: 'pmhnp', label: 'Psychiatric Mental Health NP (PMHNP)', title: 'PMHNP Application', family: 'clinical', open: true, page: '/careers/nurse-practitioner-behavioral', transport: true, prescriber: true, contractOk: true, cpExams: true, minYears: 2, licenseTypes: Object.freeze(['PMHNP', 'Other NP']), sheetTab: 'Clinical & Liaison' },
  { id: 'collaborating_physician', label: 'Collaborating Physician', title: 'Collaborating Physician Application', family: 'physician', open: true, page: '/careers/collaborating-physician', transport: false, prescriber: true, cpExams: true, licenseTypes: Object.freeze(['MD', 'DO']), sheetTab: 'Clinical & Liaison' },
  { id: 'liaison', label: 'Community Care Liaison', title: 'Community Care Liaison Application', family: 'liaison', open: true, page: '/careers/community-care-liaison', transport: false, sheetTab: 'Clinical & Liaison' }
].map(Object.freeze));
const roleOf = (id) => ROLES.find(r => r.id === id) || null;
const isLicensed = (role) => !!(role && role.licenseTypes);
const familyOf = (id) => (roleOf(id) || {}).family || 'caregiver';
const sheetTabFor = (id) => (roleOf(id) || {}).sheetTab || 'Caregivers';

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
// The four I-9 Section 1 categories, worded as the form words them.
const CITIZENSHIP = Object.freeze(['U.S. citizen', 'Noncitizen national of the U.S.', 'Lawful permanent resident', 'Noncitizen authorized to work']);
const SCREEN_METHODS = Object.freeze([{ id: 'phone', label: 'Phone call' }, { id: 'video', label: 'Video call (Google Meet)' }]);
const OUTCOMES = Object.freeze([
  { id: 'advance', label: 'Move to interview', stage: 'interview' },
  { id: 'offer', label: 'Ready for an offer', stage: 'offer' },
  { id: 'not_a_fit', label: 'Not a fit', stage: 'not_a_fit' },
  { id: 'no_show', label: 'Did not answer / no-show', stage: null }
].map(Object.freeze));
// Licensed and liaison roles.
const YEARS = Object.freeze(['Less than 1 year', '1 year', '2 years', '3 to 5 years', '6 to 10 years', 'More than 10 years']);
const EMPLOYMENT_TYPES = Object.freeze(['Full-time', 'Part-time', 'PRN / as needed']);
const PAY_PREFERENCES = Object.freeze(['W-2 employee', '1099 contractor', 'Either']);
const DEA_STATUS = Object.freeze(['Yes, active', 'Applied', 'No']);
const PARTNER_TYPES = Object.freeze(['Personal care homes', 'Skilled nursing', 'Hospital discharge or case management', 'Assisted or independent living', 'Adult day programs', 'Continuing care communities', 'Physician practices']);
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

// An NPI carries a Luhn check digit computed with the 80840 prefix (CMS NPI
// standard), so a mistyped number is caught before anyone looks it up.
function npiValid(npi) {
  const d = String(npi || '');
  if (!/^\d{10}$/.test(d)) return false;
  const digitsAll = ('80840' + d).split('').map(Number);
  let sum = 0;
  for (let i = digitsAll.length - 1, alt = false; i >= 0; i--, alt = !alt) {
    let n = digitsAll[i];
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}

// Normalise and check one application. Returns { value } or { error, code,
// missingFields }. `today` is Georgia's date (YYYY-MM-DD).
function normalizeApplication(b, { today } = {}) {
  b = b || {};
  const role = roleOf(String(b.role || 'caregiver'));
  if (!role || !role.open) return { error: 'That role is not taking applications here yet. Please call the office.', code: 'APPLY_ROLE_CLOSED' };
  const student = role.id === 'caregiver_student';
  const fam = role.family;
  const careFam = fam === 'caregiver';
  const a = {
    firstName: clip(b.firstName, 60), middleName: clip(b.middleName, 60), lastName: clip(b.lastName, 60),
    email: clip(b.email, 200).toLowerCase(), cell: clip(b.cell, 30), phone: clip(b.phone, 30),
    streetAddress: clip(b.streetAddress, 200), city: clip(b.city, 80), state: clip(b.state, 30) || 'GA', zip: clip(b.zip, 10),
    prevAddress: clip(b.prevAddress, 200),
    smsOk: bool(b.smsOk)
  };
  const q = {
    adult: pick(b.adult, YES_NO), workEligible: pick(b.workEligible, YES_NO),
    essentialFunctions: pick(b.essentialFunctions, YES_NO), reliableTransport: role.transport ? pick(b.reliableTransport, YES_NO) : '',
    daysAvailable: listOf(b.daysAvailable).filter(d => DAYS.includes(d)),
    hoursFrom: hhmm(b.hoursFrom), hoursTo: hhmm(b.hoursTo), startDate: ymd(b.startDate),
    positions: careFam ? listOf(b.positions).filter(p => POSITIONS.includes(p)) : [],
    certType: careFam ? pick(b.certType, CERT_TYPES) : '', certNumber: careFam ? clip(b.certNumber, 60) : '', certExpiration: careFam ? ymd(b.certExpiration) : '',
    otherLicenses: longText(b.otherLicenses, 1000),
    source: pick(b.source, SOURCES), sourceOther: clip(b.sourceOther, 120),
    school: student ? clip(b.studentSchool, 120) : '', program: student ? clip(b.studentProgram, 120) : '', expectedGraduation: student ? clip(b.expectedGraduation, 20) : '',
    crimeExplain: longText(b.crimeExplain, 1500),
    bgConsent: bool(b.bgConsent), certAck: bool(b.certAck), sigName: clip(b.sigName, 120), sigDate: ymd(b.sigDate) || today || ''
  };
  for (const c of CRIME_QUESTIONS) q[c.key] = pick(b[c.key], YES_NO);
  // Role answers are kept only for the role applied for, so an answer the
  // applicant typed under another role and then switched away from is not
  // stored against this one.
  if (isLicensed(role)) {
    Object.assign(q, {
      licenseType: pick(b.licenseType, role.licenseTypes),
      licenseState: String(b.licenseState || 'GA').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2),
      licenseNumber: clip(b.licenseNumber, 40), licenseExpiration: ymd(b.licenseExpiration),
      otherStates: clip(b.otherStates, 200), boardCert: clip(b.boardCert, 150),
      yearsExperience: pick(b.yearsExperience, YEARS),
      licenseAction: pick(b.licenseAction, YES_NO), licenseActionExplain: longText(b.licenseActionExplain, 1500)
    });
    if (fam !== 'clinical' || role.prescriber) q.npi = digits(b.npi).slice(0, 10);
    if (role.prescriber) q.dea = pick(b.dea, DEA_STATUS);
    if (role.cpExams) q.cpExams = pick(b.cpExams, YES_NO);
  }
  if (fam === 'clinical') {
    q.bls = pick(b.bls, YES_NO);
    q.homeVisits = pick(b.homeVisits, YES_NO);
    q.serviceArea = clip(b.serviceArea, 300);
    if (role.id === 'lpn') q.privateDuty = pick(b.privateDuty, YES_NO);
  }
  if (fam === 'clinical' || fam === 'liaison') {
    q.employmentTypes = listOf(b.employmentTypes).filter(t => EMPLOYMENT_TYPES.includes(t));
    q.weeklyHours = clip(b.weeklyHours, 20);
  }
  if (role.contractOk) q.payPreference = pick(b.payPreference, PAY_PREFERENCES);
  if (fam === 'physician') {
    q.specialty = clip(b.specialty, 100);
    q.npaExperience = pick(b.npaExperience, YES_NO);
    q.npaCount = clip(b.npaCount, 40);
  }
  if (fam === 'liaison') {
    q.referralExperience = pick(b.referralExperience, YES_NO);
    q.partnerTypes = listOf(b.partnerTypes).filter(t => PARTNER_TYPES.includes(t));
    q.crmTools = clip(b.crmTools, 200);
    q.outreachSummary = longText(b.outreachSummary, 1500);
  }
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

  // Onboarding identity, caregiver roles only (see the header).
  let identity = null;
  if (careFam) {
    const hasDl = pick(b.hasDriversLicense, YES_NO);
    identity = {
      dob: ymd(b.dob), ssnLast4: digits(b.ssnLast4).slice(0, 4), citizenship: pick(b.citizenship, CITIZENSHIP),
      hasDriversLicense: hasDl,
      dlNumber: hasDl === 'Yes' ? clip(b.dlNumber, 30).toUpperCase() : '',
      dlState: hasDl === 'Yes' ? String(b.dlState || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2) : '',
      dlExpiration: hasDl === 'Yes' ? ymd(b.dlExpiration) : ''
    };
  }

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
  if (role.transport && !q.reliableTransport) missing.push('the transportation question');
  if (student && !q.school) missing.push('your school');
  if (isLicensed(role)) {
    if (!q.licenseType) missing.push('your license type');
    if (!q.licenseState) missing.push('the state that issued your license');
    if (!q.licenseNumber) missing.push('your license number');
    if (!q.yearsExperience) missing.push('your years of experience');
    if (!q.licenseAction) missing.push('the license history question');
  }
  if (fam === 'physician' && !q.specialty) missing.push('your specialty');
  if (identity) {
    if (!identity.dob) missing.push('your date of birth');
    if (!identity.ssnLast4) missing.push('the last 4 of your SSN');
    if (!identity.citizenship) missing.push('your citizenship or work status');
    if (!identity.hasDriversLicense) missing.push('whether you have a driver\'s license');
    if (identity.hasDriversLicense === 'Yes') {
      if (!identity.dlNumber) missing.push('your driver\'s license number');
      if (!identity.dlState) missing.push('the state that issued your driver\'s license');
    }
  }
  for (const c of CRIME_QUESTIONS) if (!q[c.key]) { missing.push('the criminal history questions'); break; }
  if (!q.bgConsent) missing.push('the background check authorization');
  if (!q.certAck) missing.push('the certification statement');
  if (!q.sigName) missing.push('your typed signature');
  if (missing.length) return { error: `Please complete: ${missing.join(', ')}.`, code: 'APPLY_INCOMPLETE', missingFields: missing };
  if (!isEmail(a.email)) return { error: 'That email address does not look right.', code: 'APPLY_BAD_EMAIL' };
  if (digits(a.cell).length < 10) return { error: 'Please enter a 10-digit cell phone number.', code: 'APPLY_BAD_PHONE' };
  if (identity) {
    if (identity.ssnLast4.length !== 4) return { error: 'Please enter the last 4 digits of your Social Security number.', code: 'APPLY_BAD_SSN4' };
    const age = ageOn(identity.dob, today);
    if (age === null || age > 110) return { error: 'Please check your date of birth.', code: 'APPLY_BAD_DOB' };
    if (age < 18) return { error: 'You must be 18 or older to apply for this role.', code: 'APPLY_UNDER_18' };
  }
  if (q.npi && !npiValid(q.npi)) return { error: 'That NPI does not look right. It is 10 digits; leave it blank if you are not sure.', code: 'APPLY_BAD_NPI' };
  // The signature must be the applicant's own name, or it is not a signature.
  const norm = (s) => s.toLowerCase().replace(/[^a-z]/g, '');
  if (!norm(q.sigName).includes(norm(a.firstName)) || !norm(q.sigName).includes(norm(a.lastName))) {
    return { error: 'Please type your full legal name as your signature (first and last name).', code: 'APPLY_SIGNATURE_NAME' };
  }
  return { value: { role: role.id, applicant: a, answers: q, identity } };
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

// Whole years between a YYYY-MM-DD birth date and today, or null.
function ageOn(dob, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob || '')) return null;
  const t = /^\d{4}-\d{2}-\d{2}$/.test(today || '') ? today : new Date().toISOString().slice(0, 10);
  if (dob > t) return null;
  const [y1, m1, d1] = dob.split('-').map(Number), [y2, m2, d2] = t.split('-').map(Number);
  return y2 - y1 - ((m2 < m1 || (m2 === m1 && d2 < d1)) ? 1 : 0);
}

function buildRow({ id, ref, value, at, ipHash }) {
  return {
    id, ref, role: value.role, stage: 'new', submittedAt: at, updatedAt: at,
    applicant: value.applicant, answers: value.answers, identity: value.identity || null,
    resume: null, ownerId: null, ownerName: null,
    notes: [], history: [{ at, by: null, byName: 'Website', from: null, to: 'new', reason: 'Applied on the website' }],
    screening: null, sheet: null, ipHash: ipHash || null, source: 'website'
  };
}

// A candidate the office adds by hand: someone who applied on Indeed or
// ZipRecruiter, by email, by phone or in person before the website form
// existed (owner, 2026-12-04: "transition candidates already who have
// applied"). Only what the office actually knows is asked. No signature,
// attestation or identity field is taken, because the candidate did not give
// them here; the application link goes to them before an offer.
// How an office-added candidate's application reached us (owner,
// 2026-12-04: candidates imported by hand who HAD applied were showing as
// "application not submitted"). Only `gfc_form` is our own signed
// application: the earlier caregiver form (Jul to Nov 2026) took the same
// attestations, background check authorization, work history and references
// the website form takes. The rest are applications, but not ours.
const APPLIED_VIA = Object.freeze([
  { id: 'gfc_form', label: 'Our earlier GFC application form', ours: true },
  { id: 'email', label: 'By email' },
  { id: 'job_board', label: 'On a job board (Indeed, ZipRecruiter)' },
  { id: 'career_fair', label: 'Career fair sign-up form' },
  { id: 'other', label: 'Another way' }
]);
const appliedViaOf = (id) => APPLIED_VIA.find(x => x.id === id) || null;

// The office's record of an application received outside the website.
// Returns { value } or { error, code }. `value` is null when nothing was
// given, so a blank form leaves an existing record alone.
function normalizeAppliedElsewhere(b) {
  b = b || {};
  const via = String(b.appliedVia || '').trim();
  const on = String(b.appliedOn || '').trim();
  if (!via && !on) return { value: null };
  if (!appliedViaOf(via)) return { error: 'Choose how they applied from the list.', code: 'APPLIED_VIA_UNKNOWN' };
  const date = ymd(on);
  if (on && !date) return { error: 'The date they applied is not a date.', code: 'APPLIED_ON_BAD' };
  const today = new Date().toISOString().slice(0, 10);
  if (date && date > today) return { error: 'The date they applied cannot be in the future.', code: 'APPLIED_ON_FUTURE' };
  return { value: { via, on: date || '' } };
}

// A Google Drive file id out of whatever the office pastes: a share link
// (/file/d/<id>/, /document/d/<id>/, ?id=<id>) or the bare id.
function driveIdFrom(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const m = t.match(/\/d\/([A-Za-z0-9_-]{20,})/) || t.match(/[?&]id=([A-Za-z0-9_-]{20,})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{20,}$/.test(t) ? t : null;
}

// "Applied on our earlier GFC application form, Sep 6, 2026" for flags and
// the sheet.
function appliedElsewhereText(a) {
  if (!a) return '';
  const v = appliedViaOf(a.via) || { label: 'Another way' };
  const d = ymd(a.on) ? new Date(a.on + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }) : '';
  const how = v.id === 'gfc_form' ? 'Applied on our earlier GFC application form' : v.id === 'email' ? 'Applied by email' : v.id === 'job_board' ? 'Applied on a job board' : v.id === 'career_fair' ? 'Signed up on a career fair form' : 'Applied another way';
  return d ? `${how}, ${d}` : how;
}

const OFFICE_STAGES = Object.freeze(['new', 'reviewing', 'interview', 'offer', 'hired', 'not_now', 'not_a_fit', 'withdrawn']);
function normalizeOfficeCandidate(b) {
  b = b || {};
  const firstName = clip(b.firstName, 60), lastName = clip(b.lastName, 60);
  const role = roleOf(String(b.role || ''));
  const missing = [];
  if (!firstName) missing.push('first name');
  if (!lastName) missing.push('last name');
  if (!role) missing.push('role');
  if (missing.length) return { error: `Please enter the ${missing.join(', ')}.`, code: 'CANDIDATE_INCOMPLETE' };
  const email = clip(b.email, 120).toLowerCase();
  if (email && !isEmail(email)) return { error: 'That email address does not look right.', code: 'CANDIDATE_EMAIL' };
  const cellDigits = digits(b.cell).replace(/^1(?=\d{10}$)/, '');
  if (b.cell && cellDigits.length !== 10) return { error: 'Enter a 10-digit phone number, or leave it blank.', code: 'CANDIDATE_PHONE' };
  const stage = String(b.stage || 'new');
  if (!OFFICE_STAGES.includes(stage)) return { error: SET_BY_ACTION[stage] || 'Choose a stage from the list.', code: 'CANDIDATE_STAGE' };
  const reason = clip(b.reason, 500);
  if (NEEDS_REASON.includes(stage) && !reason) return { error: 'Please give a reason for a closed stage. It is kept with the candidate.', code: 'CANDIDATE_REASON_REQUIRED' };
  const nextText = clip(b.nextStep, 160), nextDate = ymd(b.nextStepDate);
  if (b.nextStepDate && !nextDate) return { error: 'The next step date is not a date.', code: 'CANDIDATE_NEXT_DATE' };
  const cell = cellDigits ? `(${cellDigits.slice(0, 3)}) ${cellDigits.slice(3, 6)}-${cellDigits.slice(6)}` : '';
  const applied = normalizeAppliedElsewhere(b);
  if (applied.error) return applied;
  return { value: {
    appliedElsewhere: applied.value,
    role: role.id, stage, reason,
    applicant: { firstName, lastName, email, cell, city: clip(b.city, 80), state: clip(b.state, 2).toUpperCase() },
    answers: { source: clip(b.source, 120), credentials: clip(b.credentials, 200), firstContact: ymd(b.firstContact) },
    note: longText(b.note, 2000),
    followUp: (nextText || nextDate) ? { stage, text: nextText, date: nextDate } : null
  } };
}

function buildOfficeRow({ id, ref, value, at, by }) {
  const who = by || { id: null, name: 'Staff' };
  const history = [{ at, by: who.id, byName: who.name, from: null, to: 'new', reason: 'Added by the office' }];
  if (value.stage !== 'new') history.push({ at, by: who.id, byName: who.name, from: 'new', to: value.stage, reason: value.reason || 'Where the candidate stood when added' });
  return {
    id, ref, role: value.role, stage: value.stage, submittedAt: at, updatedAt: at,
    applicant: value.applicant, answers: value.answers, identity: null,
    resume: null, ownerId: who.id, ownerName: who.id ? who.name : null,
    notes: value.note ? [{ at, by: who.id, byName: who.name, text: value.note }] : [],
    history, screening: null, sheet: null, ipHash: null, source: 'office', followUp: value.followUp || null,
    appliedElsewhere: value.appliedElsewhere ? { ...value.appliedElsewhere, file: null, at, by: who.id, byName: who.name } : null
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
  if (row && row.source === 'office') {
    // Nothing here was answered by the candidate on our form, so none of the
    // form's checks can be read. One reminder instead.
    const ae = row.appliedElsewhere;
    const ours = ae && (appliedViaOf(ae.via) || {}).ours;
    if (ours) {
      // They did fill in our application, on the earlier form. Its signed
      // attestations count; the office reads them on the attached copy.
      f.push({ level: 'info', text: `${appliedElsewhereText(ae)}. ${ae.file ? 'The signed application is attached below.' : 'Attach the signed application from Drive so it is on file here.'}` });
      if (!ae.file) f.push({ level: 'look', text: 'Their signed application is not attached yet.' });
    } else {
      f.push({ level: 'look', text: `${ae ? appliedElsewhereText(ae) + '. ' : 'Added by the office. '}They have not filled in our application form, so we do not have their signed attestations, work history or onboarding details. Send them the application link before an offer.` });
    }
    if (!(row.applicant || {}).email && !(row.applicant || {}).cell) f.push({ level: 'look', text: 'No email or phone on file.' });
    if (!row.resume) f.push({ level: 'info', text: 'No resume on file.' });
    return f;
  }
  if (q.adult === 'No') f.push({ level: 'stop', text: 'Says they are under 18.' });
  if (q.workEligible === 'No') f.push({ level: 'stop', text: 'Says they are not authorized to work in the U.S.' });
  if (q.essentialFunctions === 'No') f.push({ level: 'look', text: 'Says they cannot perform the essential functions even with reasonable accommodation. Talk with them about what the job involves before deciding; do not close on this answer alone.' });
  if (q.reliableTransport === 'No') f.push({ level: 'look', text: 'No reliable transportation.' });
  if (CRIME_QUESTIONS.some(c => q[c.key] === 'Yes')) f.push({ level: 'look', text: 'Answered Yes to a criminal history question. Read the explanation; the fingerprint check at onboarding decides eligibility.' });
  const today = new Date().toISOString().slice(0, 10);
  const role = roleOf(row && row.role) || {};
  const wantsCert = (q.positions || []).some(p => /CNA|HHA/.test(p));
  if (wantsCert && (!q.certType || q.certType === 'None')) f.push({ level: 'look', text: 'Applied for a CNA or HHA position with no certification listed.' });
  if (q.certExpiration && q.certExpiration < today) f.push({ level: 'look', text: 'Certification has expired.' });
  if (isLicensed(role)) {
    const inGa = q.licenseState === 'GA' || /\bGA\b|georgia/i.test(q.otherStates || '');
    if (!inGa) f.push({ level: 'look', text: role.compact
      ? 'No Georgia license listed. Georgia is in the Nurse Licensure Compact, so a multistate LPN license from another compact state also works. Ask which they hold.'
      : 'No Georgia license listed. This role needs an active Georgia license; ask whether one is issued or in progress.' });
    if (q.licenseExpiration && q.licenseExpiration < today) f.push({ level: 'look', text: 'License has expired.' });
    if (q.licenseAction === 'Yes') f.push({ level: 'look', text: 'Reported a license action or a Medicare/Medicaid exclusion. Read the explanation, then check the licensing board and the OIG exclusion list before going further.' });
    if (role.minYears && YEARS.indexOf(q.yearsExperience) >= 0 && YEARS.indexOf(q.yearsExperience) < 2) f.push({ level: 'look', text: `The role asks for at least ${role.minYears} years of post-licensure experience; they report ${q.yearsExperience.toLowerCase()}.` });
    if (role.prescriber && q.dea === 'No') f.push({ level: 'info', text: 'No DEA registration yet.' });
  }
  if (q.bls === 'No') f.push({ level: 'look', text: 'No current BLS. The role requires it; it can be completed before the start date.' });
  if (role.family === 'liaison' && q.referralExperience === 'No') f.push({ level: 'info', text: 'Has not built referral relationships with care facilities before.' });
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
    city: (row.applicant || {}).city || '', certType: q.certType || '', licenseType: q.licenseType || '', positions: q.positions || [],
    family: familyOf(row.role), source: row.source || 'website', credentials: q.credentials || '',
    hasResume: !!row.resume, ownerName: row.ownerName || null,
    // "On form": the candidate has filled in our application, on the website
    // or on the earlier GFC form the office attached.
    applicationOnFile: row.source !== 'office' || !!(row.appliedElsewhere && (appliedViaOf(row.appliedElsewhere.via) || {}).ours),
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
    family: familyOf(row.role),
    screenQuestions: screenQuestionsFor(row.role),
    stageLabel: (stageOf(row.stage) || {}).label || row.stage,
    resume: row.resume ? { fileName: row.resume.fileName, size: row.resume.size, mime: row.resume.mime, at: row.resume.at, byName: row.resume.byName || '' } : null,
    resumeError: row.resumeError || null,
    appliedElsewhere: row.appliedElsewhere ? {
      via: row.appliedElsewhere.via, viaLabel: (appliedViaOf(row.appliedElsewhere.via) || {}).label || '', ours: !!(appliedViaOf(row.appliedElsewhere.via) || {}).ours,
      on: row.appliedElsewhere.on || '', byName: row.appliedElsewhere.byName || '', at: row.appliedElsewhere.at || '',
      file: row.appliedElsewhere.file ? { fileName: row.appliedElsewhere.file.fileName, size: row.appliedElsewhere.file.size, mime: row.appliedElsewhere.file.mime, at: row.appliedElsewhere.file.at } : null
    } : null,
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
// with the answers. The same short list for every candidate in a family, so
// candidates for one role are compared on the same things.
const SCREEN_QUESTIONS_BY_FAMILY = Object.freeze({
  caregiver: [
    { key: 'interest', label: 'Why home care, and why GFC?' },
    { key: 'experience', label: 'Hands-on experience: bathing, toileting, transfers, dementia care' },
    { key: 'availability', label: 'Confirm days, hours, start date and travel area' },
    { key: 'certification', label: 'Certification and registry status (if CNA or HHA)' },
    { key: 'scenario', label: 'Scenario: a client refuses a bath and becomes upset. What do you do?' },
    { key: 'questions', label: 'Their questions for us; pay range explained' }
  ],
  clinical: [
    { key: 'interest', label: 'Why GFC, and which settings interest them (home visits, clinic, C&P exams)?' },
    { key: 'experience', label: 'Clinical background: settings, patient population, home-based or exam experience' },
    { key: 'license', label: 'Confirm license and state, BLS, and for NPs: DEA, NPI, board certification, other states' },
    { key: 'availability', label: 'Days, hours, start date, counties they can cover, W-2 or 1099' },
    { key: 'scenario', label: 'Scenario: a home-visit patient is newly confused and the family is worried. Walk through the first steps and when to escalate.' },
    { key: 'questions', label: 'Their questions for us; pay and supervision or NPA framework explained' }
  ],
  physician: [
    { key: 'interest', label: 'Why this role, and what drew them to GFC' },
    { key: 'license', label: 'Confirm Georgia license, DEA, board certification and specialty' },
    { key: 'npa', label: 'Delegating physician experience and current NPA commitments' },
    { key: 'availability', label: 'How the APRN reaches them, and turnaround for chart review' },
    { key: 'questions', label: 'Their questions; retainer and review schedule explained' }
  ],
  liaison: [
    { key: 'interest', label: 'Why this role, and why home care' },
    { key: 'experience', label: 'Referral relationships built: which facility types, and what came of them' },
    { key: 'approach', label: 'Scenario: how would you earn a first meeting with a skilled nursing discharge planner?' },
    { key: 'availability', label: 'Hours per week, remote setup and CRM tools used' },
    { key: 'questions', label: 'Their questions; hourly pay and commission explained' }
  ]
});
for (const k of Object.keys(SCREEN_QUESTIONS_BY_FAMILY)) { SCREEN_QUESTIONS_BY_FAMILY[k].forEach(Object.freeze); Object.freeze(SCREEN_QUESTIONS_BY_FAMILY[k]); }
const SCREEN_QUESTIONS = SCREEN_QUESTIONS_BY_FAMILY.caregiver;
const screenQuestionsFor = (roleId) => SCREEN_QUESTIONS_BY_FAMILY[familyOf(roleId)] || SCREEN_QUESTIONS;

function normalizeOutcome(b, roleId) {
  b = b || {};
  const outcome = OUTCOMES.find(o => o.id === b.outcome);
  if (!outcome) return { error: 'Choose how the call went.', code: 'OUTCOME_REQUIRED' };
  const answers = {};
  for (const sq of screenQuestionsFor(roleId)) answers[sq.key] = longText(b.answers && b.answers[sq.key], 1000);
  const notes = longText(b.notes, 2000);
  if (outcome.id === 'not_a_fit' && !notes) return { error: 'Please say why in the notes. It is kept with the application.', code: 'OUTCOME_REASON_REQUIRED' };
  const rating = parseInt(b.rating, 10);
  return { value: { outcome: outcome.id, stage: outcome.stage, answers, notes, rating: rating >= 1 && rating <= 5 ? rating : null } };
}

// The row the Recruiting Pipeline sheet gets (Caregivers tab, or Clinical &
// Liaison for NPs, the physician and the liaison; see sheetTabFor), in the
// Caregivers tab's own column order: Name, Start Readiness, Credentials, Role / Track, Email,
// Phone, Location, Source, Status / Disposition, Notes, Resume / application,
// Stage, Next step, Next step date, Owner.
function sheetRow(row, appUrl) {
  const q = row.answers || {};
  const a = row.applicant || {};
  const st = stageOf(row.stage) || {};
  const cred = q.credentials ? q.credentials : q.licenseType
    ? [q.licenseType, q.licenseState].filter(Boolean).join(' ') + (q.licenseNumber ? ` #${q.licenseNumber}` : '') + (q.npi ? `, NPI ${q.npi}` : '')
    : (q.certType && q.certType !== 'None' ? q.certType + (q.certNumber ? ` #${q.certNumber}` : '') : '');
  const next = nextStep(row);
  return [
    fullName(row), '', cred, (roleOf(row.role) || {}).label || row.role, a.email || '', a.cell || '',
    [a.city, a.state].filter(Boolean).join(', '), row.source === 'office' ? (q.source || 'Added by the office') : `Website application${q.source ? ` (heard via ${q.source})` : ''}`,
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
  // A next step the office typed in holds only while the candidate stays at
  // the stage it was written for; any move goes back to the standard one.
  const fu = row.followUp;
  if (fu && fu.stage === row.stage && (fu.text || fu.date)) return { text: fu.text || (nextStepStandard(row).text), date: fu.date || '' };
  return nextStepStandard(row);
}

function nextStepStandard(row) {
  const s = row.screening;
  switch (row.stage) {
    case 'new': return { text: 'Review the application', date: '' };
    case 'reviewing': return { text: 'Book a screening call or close', date: '' };
    case 'screen_scheduled': return { text: `${s && s.method === 'video' ? 'Video' : 'Phone'} screening call`, date: s ? s.date : '', time: s ? s.time : '' };
    case 'screened': return { text: 'Decide: interview, offer or close', date: '' };
    case 'interview': {
      const fam = familyOf(row.role);
      return { text: fam === 'caregiver' ? 'In-person interview and skills check' : fam === 'liaison' ? 'Interview with leadership' : 'Interview with the clinical lead', date: '' };
    }
    case 'offer': return { text: familyOf(row.role) === 'physician' ? 'Send the collaboration agreement from Staff Onboarding' : 'Send the offer from Staff Onboarding', date: '' };
    default: return { text: '', date: '' };
  }
}

module.exports = {
  ROLES, roleOf, familyOf, isLicensed, sheetTabFor, STAGES, STAGE_IDS, stageOf, NEEDS_REASON, SET_BY_ACTION,
  DAYS, POSITIONS, CERT_TYPES, SOURCES, YES_NO, SCREEN_METHODS, OUTCOMES, CRIME_QUESTIONS, SCREEN_QUESTIONS,
  SCREEN_QUESTIONS_BY_FAMILY, screenQuestionsFor, YEARS, EMPLOYMENT_TYPES, PAY_PREFERENCES, DEA_STATUS, PARTNER_TYPES, npiValid,
  RESUME_MAX_BYTES, normalizeApplication, checkResume, makeRef, fullName, buildRow, reviewFlags, summary, detail,
  checkStageChange, normalizeScreening, normalizeOutcome, sheetRow, nextStep, callLabel, CITIZENSHIP, ageOn,
  OFFICE_STAGES, normalizeOfficeCandidate, buildOfficeRow,
  APPLIED_VIA, appliedViaOf, normalizeAppliedElsewhere, driveIdFrom, appliedElsewhereText
};
