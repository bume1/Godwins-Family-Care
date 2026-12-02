'use strict';
const { STATE_NAMES } = require('./payrollTaxTables');
// ============================================================================
// payrollProfiles.js — one payroll record per person (spec v2 §2 items 7, 13).
//
// PEOPLE ARE THE APP'S EXISTING USER RECORDS. This adds what payroll needs
// beside each one, in its own collection (`payroll_profiles`), so the users
// blob read on every request never carries a bank number.
//
// WHAT MOVES IN FROM GUSTO (owner, 2026-11-08): W-4, G-4, I-9, direct
// deposit, offer letter and handbook acknowledgement, and consent to receive
// W-2s and 1099s electronically. A contractor gives a W-9 (or a W-8BEN when
// paid abroad through Wise).
//
// PURE. No store, no clock, no network: callers pass `at` and the sealer.
// Secret values (SSN, TIN, routing, account) arrive here in the clear and
// leave sealed; only the last four are kept readable.
// ============================================================================

const WORKER_TYPES = Object.freeze({ W2: 'W2', C1099: '1099', HYBRID: 'HYBRID' });
const PAY_TYPES = Object.freeze(['hourly', 'salary', 'per_visit']);
const PAY_METHODS = Object.freeze(['direct_deposit', 'check', 'remitly', 'wise', 'intl_wire']);
// For a contractor living outside the U.S. (owner, 2026-11-13). Which of these
// are offered is a payroll setting (Settings → Overseas contractors).
// Remitly is the standard way GFC pays contractors abroad (owner, 2026-12-02);
// it is always offered, and Wise and a wire are the office's extra options.
const OVERSEAS_PAY_METHODS = Object.freeze({ remitly: 'Remitly', wise: 'Wise', intl_wire: 'International wire' });
const REMITLY_DELIVERY = Object.freeze({ bank: 'Bank deposit', mobile_wallet: 'Mobile wallet', cash_pickup: 'Cash pickup' });
// A $Cashtag: a letter, then letters, numbers or underscores (Cash App rules).
// Used for GFC's own P2P sending account (Payroll → Settings), never chosen
// by an employee: how a payroll is sent is the office's choice per run.
const normalizeCashtag = (v) => { const t = String(v || '').trim().replace(/^\$/, ''); return /^[A-Za-z][A-Za-z0-9_]{0,19}$/.test(t) ? `$${t}` : null; };
const WAGE_ACCOUNTS = Object.freeze(['home_care', 'clinical']);
const W4_FILING = Object.freeze({ single: 'Single or Married filing separately', mfj: 'Married filing jointly', hoh: 'Head of household' });
// Georgia Form G-4 (rev. 06/03/26), line 3.
const G4_FILING = Object.freeze({
  A: 'Single', B: 'Married filing separate, or married filing joint with both spouses working',
  C: 'Married filing joint, one spouse working', D: 'Head of household'
});
const I9_STATUS = Object.freeze({
  citizen: 'A citizen of the United States', noncitizen_national: 'A noncitizen national of the United States',
  lpr: 'A lawful permanent resident', authorized: 'A noncitizen authorized to work'
});
const W9_CLASS = Object.freeze({
  individual: 'Individual / sole proprietor', llc_single: 'Single-member LLC', llc_c: 'LLC taxed as C corp', llc_s: 'LLC taxed as S corp',
  llc_p: 'LLC taxed as partnership', c_corp: 'C corporation', s_corp: 'S corporation', partnership: 'Partnership'
});

const str = (v, n = 200) => (v === null || v === undefined ? '' : String(v)).trim().slice(0, n);
const money = (v) => {
  if (v === '' || v === null || v === undefined) return 0;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) && n >= 0 && n < 10000000 ? Math.round(n * 100) : null;
};
const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(Date.parse(`${s}T12:00:00Z`));

// ---- Identifiers -------------------------------------------------------------
// An SSN the SSA never issues is refused: area 000, 666 or 900-999, group 00,
// serial 0000.
function checkSsn(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length !== 9) return 'An SSN has 9 digits.';
  const a = d.slice(0, 3), g = d.slice(3, 5), s = d.slice(5);
  if (a === '000' || a === '666' || a[0] === '9' || g === '00' || s === '0000') return 'That is not a valid SSN.';
  return null;
}
const checkEin = (raw) => (String(raw || '').replace(/\D/g, '').length === 9 ? null : 'An EIN has 9 digits.');
// ABA routing number checksum: 3, 7, 1 weights.
function checkRouting(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length !== 9) return 'A routing number has 9 digits.';
  const w = [3, 7, 1, 3, 7, 1, 3, 7, 1];
  const sum = d.split('').reduce((a, c, i) => a + Number(c) * w[i], 0);
  return sum % 10 === 0 ? null : 'That routing number does not check out. Copy it again from a check or the bank.';
}
const checkAccount = (raw) => (/^\d{4,17}$/.test(String(raw || '').replace(/[\s-]/g, '')) ? null : 'An account number is 4 to 17 digits.');

// A typed signature: the person's name, the date and time, and that they
// agreed to the statement shown. The same standard as the client consents.
function signature(body, { at, ipHash }) {
  const name = str(body && body.signedName, 120);
  if (!name) return { error: 'Type your full name to sign.', code: 'SIGNATURE_REQUIRED' };
  if (!(body && body.agree === true)) return { error: 'Tick the box to agree to the statement.', code: 'AGREEMENT_REQUIRED' };
  return { value: { signedName: name, signedAt: at, ipHash: ipHash || null } };
}

// ---- Forms ---------------------------------------------------------------------
function normalizeW4(b, ctx) {
  b = b || {};
  if (!W4_FILING[b.filingStatus]) return { error: 'Choose a filing status (Step 1c).', code: 'W4_FILING_STATUS' };
  const dependents = money(b.dependentsAmount), other = money(b.otherIncome), ded = money(b.deductions), extra = money(b.extraWithholding);
  if ([dependents, other, ded, extra].some(v => v === null)) return { error: 'Enter amounts as dollars, or leave them blank.', code: 'W4_AMOUNT' };
  const sig = signature(b, ctx);
  if (sig.error) return sig;
  return {
    value: {
      filingStatus: b.filingStatus, multipleJobs: b.multipleJobs === true,
      dependentsCents: dependents, otherIncomeCents: other, deductionsCents: ded, extraWithholdingCents: extra,
      exempt: b.exempt === true, ...sig.value
    }
  };
}
function normalizeG4(b, ctx) {
  b = b || {};
  if (!G4_FILING[b.filingStatus]) return { error: 'Choose a marital status (line 3).', code: 'G4_FILING_STATUS' };
  const n = (v) => (v === '' || v === undefined || v === null ? 0 : Number(v));
  const dep = n(b.dependentAllowances), add = n(b.additionalAllowances);
  if (![dep, add].every(v => Number.isInteger(v) && v >= 0 && v < 100)) return { error: 'Allowances are whole numbers.', code: 'G4_ALLOWANCES' };
  const extra = money(b.extraWithholding);
  if (extra === null) return { error: 'Enter extra withholding as dollars.', code: 'G4_AMOUNT' };
  const sig = signature(b, ctx);
  if (sig.error) return sig;
  return { value: { filingStatus: b.filingStatus, dependentAllowances: dep, additionalAllowances: add, extraWithholdingCents: extra, exempt: b.exempt === true, ...sig.value } };
}
// The withholding certificate for a state other than Georgia, in the generic
// shape that state's approved table reads (filing status and allowances).
function normalizeStateCert(b, ctx, state) {
  b = b || {};
  if (!['single', 'married'].includes(b.filingStatus)) return { error: 'Choose single or married.', code: 'STATE_CERT_STATUS' };
  const allowances = b.allowances === '' || b.allowances === undefined || b.allowances === null ? 0 : Number(b.allowances);
  if (!(Number.isInteger(allowances) && allowances >= 0 && allowances < 100)) return { error: 'Allowances are a whole number.', code: 'STATE_CERT_ALLOWANCES' };
  const extra = money(b.extraWithholding);
  if (extra === null) return { error: 'Enter extra withholding as dollars.', code: 'STATE_CERT_AMOUNT' };
  const sig = signature(b, ctx);
  if (sig.error) return sig;
  return { value: { state, filingStatus: b.filingStatus, allowances, extraWithholdingCents: extra, exempt: b.exempt === true, ...sig.value } };
}
// Section 1 has everything the official form asks the employee (owner,
// 2026-11-13: the app fills the real I-9). The A-Number, Form I-94 number and
// foreign passport are returned apart as `ids`: the route seals them, and they
// never come back to a browser.
const ALIEN_NO = /^A?\d{7,9}$/i;
function normalizeI9Section1(b, ctx) {
  b = b || {};
  if (!I9_STATUS[b.status]) return { error: 'Choose your citizenship or immigration status.', code: 'I9_STATUS' };
  if (!isYmd(b.dob) || b.dob > (ctx.at || '').slice(0, 10)) return { error: 'Give your date of birth.', code: 'I9_DOB' };
  if (b.status === 'authorized' && b.workAuthExpires && !isYmd(b.workAuthExpires)) return { error: 'Work authorization expiration must be a date.', code: 'I9_EXPIRES' };
  const alien = str(b.alienNumber, 12).replace(/[\s-]/g, '').toUpperCase();
  const i94 = str(b.i94Number, 11).replace(/\s/g, '');
  const passport = str(b.passport, 80);
  if (alien && !ALIEN_NO.test(alien)) return { error: 'An A-Number or USCIS number is 7 to 9 digits.', code: 'I9_ALIEN_NUMBER' };
  if (i94 && !/^[A-Z0-9]{11}$/i.test(i94)) return { error: 'A Form I-94 admission number is 11 characters.', code: 'I9_I94' };
  if (b.status === 'lpr' && !alien) return { error: 'Give your A-Number or USCIS number.', code: 'I9_ALIEN_NUMBER' };
  if (b.status === 'authorized' && !alien && !i94 && !passport) return { error: 'Give one of: A-Number or USCIS number, Form I-94 number, or foreign passport number and country.', code: 'I9_AUTH_NUMBER' };
  const sig = signature(b, ctx);
  if (sig.error) return sig;
  const ids = b.status === 'lpr' ? { alienNumber: alien.replace(/^A/, '') } : b.status === 'authorized' ? { alienNumber: alien.replace(/^A/, '') || null, i94Number: i94 || null, passport: passport || null } : null;
  return {
    value: { status: b.status, workAuthExpires: b.status === 'authorized' ? (b.workAuthExpires || null) : null, dob: b.dob, otherLastNames: str(b.otherLastNames, 80) || null, phone: str(b.phone, 20) || null, idsOnFile: !!ids, ...sig.value },
    ids
  };
}
// Section 2 is the employer's: which documents were examined. Document
// numbers are not stored, only what they were and when they expire.
function normalizeI9Section2(b, { at, by }) {
  b = b || {};
  // The document number is kept for the official form, sealed by the route
  // (returned apart as `numbers`, in the same order as the documents).
  const raw = (Array.isArray(b.documents) ? b.documents : []).map(d => ({ list: str(d && d.list, 1).toUpperCase(), title: str(d && d.title, 120), issuer: str(d && d.issuer, 120) || null, expires: d && isYmd(d.expires) ? d.expires : null, number: str(d && d.number, 40) }))
    .filter(d => d.title && ['A', 'B', 'C'].includes(d.list));
  const numbers = raw.map(d => d.number || null);
  const docs = raw.map(({ number, ...d }) => d);
  const hasA = docs.some(d => d.list === 'A'), hasBC = docs.some(d => d.list === 'B') && docs.some(d => d.list === 'C');
  if (!hasA && !hasBC) return { error: 'Record one List A document, or one List B and one List C document.', code: 'I9_DOCUMENTS' };
  if (!isYmd(b.firstDay)) return { error: 'Give the employee\'s first day of work.', code: 'I9_FIRST_DAY' };
  // Additional Information prints on the form (for a late Section 2, why).
  // The alternative procedure box is for an E-Verify employer examining
  // documents remotely under the DHS procedure.
  return { value: { documents: docs, firstDay: b.firstDay, reviewedAt: at, reviewedBy: by, reviewerTitle: str(b.reviewerTitle, 60) || null, numbersOnFile: numbers.some(Boolean),
    additionalInfo: str(b.additionalInfo, 300) || null, altProcedure: b.altProcedure === true }, numbers };
}
// An I-9 already on file (owner, 2026-11-13). Someone hired before GFC moved
// payroll into the app has a completed Form I-9 from Gusto or on paper. That
// form stays valid: changing payroll provider does not call for a new one.
// The office records that it is on file, and where, instead of asking the
// employee to fill Section 1 again. Required: their first day of work as the
// form shows it, and confirmation the signed copy is filed on their Staff
// Record, so the form itself can always be produced on request.
const I9_ON_FILE_SOURCES = Object.freeze({ gusto: 'Gusto', paper: 'Paper form' });
function normalizeI9OnFile(b, { at, by }) {
  b = b || {};
  if (!isYmd(b.firstDay)) return { error: 'Give the first day of work shown on their I-9.', code: 'I9_FIRST_DAY' };
  if (b.completedOn !== undefined && b.completedOn !== null && b.completedOn !== '' && !isYmd(b.completedOn)) return { error: 'The date Section 2 was completed is not a date.', code: 'I9_COMPLETED_ON' };
  if (b.copyFiled !== true && !b.documentId) return { error: 'File their signed I-9 on their Staff Record (Documents → I-9) first, then tick the box.', code: 'I9_COPY_NOT_FILED' };
  const source = I9_ON_FILE_SOURCES[b.source] ? b.source : 'gusto';
  // The uploaded copy it is on (2026-11-15), when the office names one.
  return { value: { source, firstDay: b.firstDay, completedOn: isYmd(b.completedOn) ? b.completedOn : null, note: str(b.note, 300) || null, recordedAt: at, recordedBy: by,
    documentId: b.documentId ? String(b.documentId) : null } };
}
// A FORM ALREADY SIGNED ON PAPER (owner, 2026-11-15). Paperwork already in a
// person's documents, such as a W-9 the office filed, counts: the office marks
// it on file against that uploaded document and types what the form says,
// because payroll and year end read those values (the W-4's filing status,
// the W-9's taxpayer ID for the 1099). The value is stored where the in-app
// form would be, so every check that reads it (the Pay Setup checklist,
// missingForPay, the tax math) counts it the same, and it carries `onFile`
// naming the document, who confirmed it, and what the two reads found.
// The signature is the one on the paper: its printed name and date.
const ON_FILE_FORMS = Object.freeze({ w4: 'w4', g4: 'g4', 'state-cert': 'stateCert', w9: 'w9', w8ben: 'w8ben' });
// The document kinds a form may be put on file from (routes/caregiver.js).
// An I-9 is put on file only from an I-9 (owner, 2026-11-15): a work permit
// card or other work authorization document is evidence for Section 2, never
// the form itself, so it is not offered as one.
const ON_FILE_KINDS = Object.freeze({ w4: ['w4'], g4: ['g4'], 'state-cert': ['state_cert'], w9: ['w9'], w8ben: ['w8ben'], i9: ['i9'] });
function normalizeFormOnFile(form, b, { at, by, documentId, state, match }) {
  b = b || {};
  if (!ON_FILE_FORMS[form]) return { error: 'That form cannot be put on file.', code: 'ON_FILE_FORM' };
  if (!documentId) return { error: 'Choose the uploaded document this form is on.', code: 'ON_FILE_DOCUMENT' };
  const signedName = str(b.signedName, 120);
  if (!signedName) return { error: 'Give the name signed on the paper form.', code: 'ON_FILE_SIGNED_NAME' };
  if (!isYmd(b.signedOn) || b.signedOn > String(at).slice(0, 10)) return { error: 'Give the date the paper form was signed.', code: 'ON_FILE_SIGNED_ON' };
  const ctx = { at: `${b.signedOn}T12:00:00.000Z`, ipHash: null };
  const body = { ...b, agree: true, signedName };
  let n;
  if (form === 'w4') n = normalizeW4(body, ctx);
  else if (form === 'g4') n = normalizeG4(body, ctx);
  else if (form === 'state-cert') n = normalizeStateCert(body, ctx, state);
  // ONE RULE FOR EVERY PAPER FORM (owner, 2026-11-15): the office copies what
  // is printed and never types a full SSN or TIN. Many paper W-9s show only
  // the last four anyway. The person enters their own taxpayer ID in My GFC
  // (PUT /api/my/pay-setup/tin), so a number sent here is ignored.
  else if (form === 'w9') { const { tin, ...rest } = body; n = normalizeW9(rest, ctx, { withoutTin: true }); }
  else {
    // A W-8BEN on file: the name and country of citizenship are what payroll
    // and year end read (a foreign contractor gets no 1099). The rest stays on
    // the paper.
    const name = str(b.name, 160), citizenship = str(b.citizenship, 60);
    if (!name) return { error: 'Give the name on the W-8BEN.', code: 'W8_NAME' };
    if (!citizenship || isUS(citizenship)) return { error: 'Give the country of citizenship on the W-8BEN.', code: 'W8_CITIZENSHIP' };
    n = { value: { name, citizenship, permanentAddress: null, mailingAddress: null, dob: null, ftinNotRequired: false, foreignTinOnFile: false, usTinOnFile: false, treaty: null, signedName, signedAt: ctx.at, ipHash: null } };
  }
  if (n.error) return n;
  n.value.onFile = { documentId: String(documentId), source: 'paper', signedOn: b.signedOn, recordedAt: at, recordedBy: by, match: match || null };
  return n;
}
const onFileOf = (p, key) => {
  const v = key === 'i9' ? (p && p.i9 && p.i9.onFile) : p && p[ON_FILE_FORMS[key] || key] && p[ON_FILE_FORMS[key] || key].onFile;
  return v || null;
};

// The I-9 is complete when both sections were done in the app, or a completed
// form is on file from before.
const i9Complete = (p) => !!(p && p.i9 && ((p.i9.section1 && p.i9.section2) || p.i9.onFile));
function normalizeW9(b, ctx, { withoutTin = false } = {}) {
  b = b || {};
  const name = str(b.name, 160);
  if (!name) return { error: 'Give the name on your tax return.', code: 'W9_NAME' };
  if (!W9_CLASS[b.taxClass]) return { error: 'Choose a tax classification.', code: 'W9_CLASS' };
  const tinType = b.tinType === 'ein' ? 'ein' : 'ssn';
  if (!withoutTin) {
    const bad = tinType === 'ein' ? checkEin(b.tin) : checkSsn(b.tin);
    if (bad) return { error: bad, code: 'W9_TIN' };
  }
  const sig = signature(b, ctx);
  if (sig.error) return sig;
  const value = { name, businessName: str(b.businessName, 160), taxClass: b.taxClass, tinType, address: str(b.address, 300), ...sig.value };
  return withoutTin ? { value } : { value, tin: String(b.tin).replace(/\D/g, '') };
}
// The taxpayer ID a contractor enters themselves (2026-11-15), for a W-9 the
// office put on file from paper. Same checks as the in-app W-9.
function normalizeTin(b) {
  b = b || {};
  const type = b.tinType === 'ein' ? 'ein' : 'ssn';
  const bad = type === 'ein' ? checkEin(b.tin) : checkSsn(b.tin);
  if (bad) return { error: bad, code: 'TIN_INVALID' };
  return { value: { type, digits: String(b.tin).replace(/\D/g, '') } };
}

// Form W-8BEN (owner, 2026-11-13): a contractor who is not a U.S. person and
// lives outside the U.S. gives this instead of a W-9. Part I identifies them;
// Part II (a tax treaty claim) is optional and rarely needed for work done
// outside the U.S. The U.S. and foreign tax ID numbers are returned apart, for
// the route to seal.
const isUS = (c) => /^(us|usa|u\.s\.a?\.?|united states( of america)?)$/i.test(String(c || '').trim());
function normalizeW8BEN(b, ctx) {
  b = b || {};
  const name = str(b.name, 160);
  if (!name) return { error: 'Give your name as on your passport or national ID.', code: 'W8_NAME' };
  const citizenship = str(b.citizenship, 60);
  if (!citizenship || isUS(citizenship)) return { error: 'Give your country of citizenship. A U.S. citizen gives a W-9 instead.', code: 'W8_CITIZENSHIP' };
  const perm = { line: str(b.permLine, 120), city: str(b.permCity, 120), country: str(b.permCountry, 60) };
  if (!perm.line || !perm.city || !perm.country) return { error: 'Give your permanent home address, city and country.', code: 'W8_ADDRESS' };
  if (isUS(perm.country)) return { error: 'A W-8BEN is for someone living outside the U.S. Give a W-9 instead.', code: 'W8_US_ADDRESS' };
  const mail = { line: str(b.mailLine, 120), city: str(b.mailCity, 120), country: str(b.mailCountry, 60) };
  if (!isYmd(b.dob)) return { error: 'Give your date of birth.', code: 'W8_DOB' };
  const foreignTin = str(b.foreignTin, 40);
  const ftinNotRequired = b.ftinNotRequired === true;
  if (!foreignTin && !ftinNotRequired) return { error: 'Give your tax ID number from your country, or tick that your country does not require one.', code: 'W8_FTIN' };
  const usTin = String(b.usTin || '').replace(/\D/g, '');
  if (usTin && usTin.length !== 9) return { error: 'A U.S. taxpayer ID (SSN or ITIN) has 9 digits. Leave it blank if you have none.', code: 'W8_US_TIN' };
  const treaty = b.treatyCountry ? { country: str(b.treatyCountry, 60), article: str(b.treatyArticle, 30), rate: str(b.treatyRate, 10), incomeType: str(b.treatyIncomeType, 80), conditions: str(b.treatyConditions, 300) } : null;
  const sig = signature(b, ctx);
  if (sig.error) return sig;
  return {
    value: { name, citizenship, permanentAddress: perm, mailingAddress: mail.line ? mail : null, dob: b.dob, ftinNotRequired, foreignTinOnFile: !!foreignTin, usTinOnFile: !!usTin, treaty, ...sig.value },
    foreignTin: foreignTin || null, usTin: usTin || null
  };
}

// The answers so far, for the live preview of the official form (owner,
// 2026-11-14: "people still need to see the full picture of what they are
// filling out"). Lenient where saving is strict: a half-filled form still
// draws, a value that would be refused is left blank, and there is never a
// signature. It builds the same shape the strict normalizers save, so the
// form is filled by the same code either way (a test holds the two together).
// Secret numbers come back apart, last four only, for the preview to mask.
const last4 = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 4 ? d.slice(-4) : ''; };
function previewValue(form, b, { at } = {}) {
  b = b || {};
  const cents = (v) => { const m = money(v); return m === null ? 0 : m; };
  const count = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 0 && n < 100 ? n : 0; };
  const day = (v) => (isYmd(v) && (!at || v <= String(at).slice(0, 10)) ? v : null);
  if (form === 'w4') return { value: { filingStatus: W4_FILING[b.filingStatus] ? b.filingStatus : null, multipleJobs: b.multipleJobs === true,
    dependentsCents: cents(b.dependentsAmount), otherIncomeCents: cents(b.otherIncome), deductionsCents: cents(b.deductions), extraWithholdingCents: cents(b.extraWithholding), exempt: b.exempt === true } };
  if (form === 'g4') return { value: { filingStatus: G4_FILING[b.filingStatus] ? b.filingStatus : null, dependentAllowances: count(b.dependentAllowances), additionalAllowances: count(b.additionalAllowances),
    extraWithholdingCents: cents(b.extraWithholding), exempt: b.exempt === true } };
  if (form === 'state-cert') return { value: { filingStatus: ['single', 'married'].includes(b.filingStatus) ? b.filingStatus : null, allowances: count(b.allowances), extraWithholdingCents: cents(b.extraWithholding), exempt: b.exempt === true } };
  if (form === 'i9') {
    const status = I9_STATUS[b.status] ? b.status : null;
    const alien = str(b.alienNumber, 12).replace(/[\s-]/g, '').toUpperCase().replace(/^A/, '');
    const masked = (v) => (v ? `${'X'.repeat(Math.max(0, String(v).length - 4))}${String(v).slice(-4)}` : null);
    return { value: { status, workAuthExpires: status === 'authorized' && isYmd(b.workAuthExpires) ? b.workAuthExpires : null, dob: day(b.dob), otherLastNames: str(b.otherLastNames, 80) || null, phone: str(b.phone, 20) || null },
      ids: status === 'lpr' ? { alienNumber: masked(alien) } : status === 'authorized' ? { alienNumber: masked(alien), i94Number: masked(str(b.i94Number, 11).replace(/\s/g, '')), passport: str(b.passport, 80) || null } : null };
  }
  if (form === 'w9') return { value: { name: str(b.name, 160), businessName: str(b.businessName, 160), taxClass: W9_CLASS[b.taxClass] ? b.taxClass : null, tinType: b.tinType === 'ein' ? 'ein' : 'ssn', address: str(b.address, 300) }, tinLast4: last4(b.tin) };
  if (form === 'w8ben') {
    const mail = { line: str(b.mailLine, 120), city: str(b.mailCity, 120), country: str(b.mailCountry, 60) };
    return { value: { name: str(b.name, 160), citizenship: str(b.citizenship, 60), permanentAddress: { line: str(b.permLine, 120), city: str(b.permCity, 120), country: str(b.permCountry, 60) },
      mailingAddress: mail.line ? mail : null, dob: isYmd(b.dob) ? b.dob : null, ftinNotRequired: b.ftinNotRequired === true,
      treaty: b.treatyCountry ? { country: str(b.treatyCountry, 60), article: str(b.treatyArticle, 30), rate: str(b.treatyRate, 10), incomeType: str(b.treatyIncomeType, 80), conditions: str(b.treatyConditions, 300) } : null },
      foreignTinLast4: last4(b.foreignTin), usTinLast4: last4(b.usTin) };
  }
  return null;
}

// A Remitly setup saved before the name, address and account number were
// asked for (2026-12-02) is not enough for the office to add them in Remitly.
const remitlyIncomplete = (pm) => !!pm && pm.method === 'remitly'
  && (!pm.remitlyName || !(pm.remitlyAddress && pm.remitlyAddress.line) || (pm.remitlyDelivery === 'bank' && !pm.accountEnc));

// The bank account, or a paper check, or Remitly / Wise for a contractor abroad.
function normalizePayMethod(b) {
  b = b || {};
  const method = b.method;
  if (!PAY_METHODS.includes(method)) return { error: 'Choose how you are paid.', code: 'PAY_METHOD' };
  // Remitly (owner, 2026-12-02): who to send to and how it is delivered. The
  // office adds them as a recipient in Remitly from these details.
  // Remitly asks for the full name as on their ID, their address and, for a
  // bank deposit, the account number (owner, 2026-12-02, reversing the earlier
  // "no account number"). Remitly never asks for a U.S. routing number, and
  // the Philippines uses none, so none is asked. The account number is
  // returned apart for the route to seal, like a wire's.
  if (method === 'remitly') {
    const delivery = b.remitlyDelivery;
    if (!REMITLY_DELIVERY[delivery]) return { error: 'Choose how Remitly delivers it: bank deposit, mobile wallet or cash pickup.', code: 'REMITLY_DELIVERY' };
    const country = str(b.remitlyCountry, 60);
    if (!country) return { error: 'Which country is the money sent to?', code: 'REMITLY_COUNTRY' };
    const name = str(b.remitlyName, 120);
    if (!name) return { error: 'Give your full name exactly as it is on your ID.', code: 'REMITLY_NAME' };
    const address = { line: str(b.remitlyAddressLine, 160), city: str(b.remitlyCity, 120), region: str(b.remitlyRegion, 120), postal: str(b.remitlyPostal, 20) };
    if (!address.line || !address.city) return { error: 'Give your home address and city. Remitly needs them to add you.', code: 'REMITLY_ADDRESS' };
    const provider = str(b.remitlyProvider, 120);
    if (delivery !== 'cash_pickup' && !provider) return { error: delivery === 'bank' ? 'Give the bank name.' : 'Give the wallet name, for example GCash.', code: 'REMITLY_PROVIDER' };
    const phone = str(b.remitlyPhone, 30);
    if (!/^\+?[0-9 ()-]{7,25}$/.test(phone)) return { error: 'Give the mobile number Remitly can reach you on, with the country code.', code: 'REMITLY_PHONE' };
    let account = null;
    if (delivery === 'bank') {
      account = String(b.remitlyAccount || '').replace(/[\s-]/g, '').toUpperCase();
      if (!/^[A-Z0-9]{6,34}$/.test(account)) return { error: 'Give your bank account number (6 to 34 letters or numbers).', code: 'REMITLY_ACCOUNT' };
    }
    return { value: { method, remitlyDelivery: delivery, remitlyCountry: country, remitlyProvider: provider || null, remitlyPhone: phone, remitlyName: name, remitlyAddress: address }, account };
  }
  // An international wire: the bank's SWIFT/BIC and the IBAN or account
  // number. The account is returned apart for the route to seal.
  if (method === 'intl_wire') {
    const swift = str(b.swift, 11).replace(/\s/g, '').toUpperCase();
    const account = str(b.iban, 40).replace(/\s/g, '').toUpperCase();
    if (!/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(swift)) return { error: 'A SWIFT/BIC code is 8 or 11 letters and numbers.', code: 'WIRE_SWIFT' };
    if (!/^[A-Z0-9]{6,34}$/.test(account)) return { error: 'Give the IBAN or account number.', code: 'WIRE_ACCOUNT' };
    if (!str(b.bankName, 120) || !str(b.bankCountry, 60)) return { error: 'Give the bank name and country.', code: 'WIRE_BANK' };
    return { value: { method, bankName: str(b.bankName, 120), bankCountry: str(b.bankCountry, 60), swift, beneficiaryName: str(b.beneficiaryName, 120) || null }, account };
  }
  if (method !== 'direct_deposit') return { value: { method, wiseEmail: method === 'wise' ? str(b.wiseEmail, 200) : null } };
  const r = checkRouting(b.routing), a = checkAccount(b.account);
  if (r) return { error: r, code: 'BANK_ROUTING' };
  if (a) return { error: a, code: 'BANK_ACCOUNT' };
  if (!['checking', 'savings'].includes(b.accountType)) return { error: 'Is it a checking or savings account?', code: 'BANK_TYPE' };
  return {
    value: { method, bankName: str(b.bankName, 120), accountType: b.accountType },
    routing: String(b.routing).replace(/\D/g, ''), account: String(b.account).replace(/[\s-]/g, '')
  };
}

// ---- Pay setup (the owner's) -------------------------------------------------
function normalizePaySetup(b) {
  b = b || {};
  const out = {};
  if (b.workerType !== undefined) {
    if (!Object.values(WORKER_TYPES).includes(b.workerType)) return { error: 'Choose W-2, 1099 or both.', code: 'WORKER_TYPE' };
    out.workerType = b.workerType;
  }
  if (b.payType !== undefined) {
    if (!PAY_TYPES.includes(b.payType)) return { error: 'Choose hourly, salary or per visit.', code: 'PAY_TYPE' };
    out.payType = b.payType;
  }
  for (const [k, ck] of [['hourlyRate', 'hourlyRateCents'], ['salaryAnnual', 'salaryAnnualCents'], ['perVisitRate', 'perVisitRateCents'], ['perExamRate', 'perExamRateCents']]) {
    if (b[k] === undefined) continue;
    const c = b[k] === '' || b[k] === null ? null : money(b[k]);
    if (c === null && b[k] !== '' && b[k] !== null) return { error: `${k} must be a dollar amount.`, code: 'PAY_RATE' };
    out[ck] = c;
  }
  if (b.wageAccount !== undefined) {
    if (!WAGE_ACCOUNTS.includes(b.wageAccount)) return { error: 'Choose home care or clinical wages.', code: 'WAGE_ACCOUNT' };
    out.wageAccount = b.wageAccount;
  }
  if (b.workState !== undefined) {
    // Georgia only today; another state needs its own tables before it can run.
    const st = String(b.workState).toUpperCase();
    if (!STATE_NAMES[st]) return { error: 'Choose the state they work in.', code: 'WORK_STATE' };
    out.workState = st;
  }
  if (b.hireDate !== undefined) {
    if (b.hireDate && !isYmd(b.hireDate)) return { error: 'Hire date must be a date.', code: 'HIRE_DATE' };
    out.hireDate = b.hireDate || null;
  }
  if (b.paySchedule !== undefined) {
    // '' or null puts them back on the default for their role.
    if (b.paySchedule && !PAY_SCHEDULE_KEYS.includes(b.paySchedule)) return { error: 'Choose the caregivers (weekly) or everyone-else schedule.', code: 'PAY_SCHEDULE' };
    out.paySchedule = b.paySchedule || null;
  }
  if (b.status !== undefined) {
    if (!['active', 'inactive'].includes(b.status)) return { error: 'Status is active or inactive.', code: 'STATUS' };
    out.status = b.status;
  }
  return { value: out };
}

// A new record. A caregiver is a home care W-2 by default; other staff take
// the W-2 / 1099 / both answer from clinician onboarding when there is one.
function defaultProfile(user, { relationship } = {}) {
  const isCaregiver = user && (user.role === 'vendor' || !!user.licenseLevel);
  const wt = Object.values(WORKER_TYPES).includes(relationship) ? relationship : WORKER_TYPES.W2;
  return {
    userId: String(user.id), workerType: isCaregiver ? WORKER_TYPES.W2 : wt,
    payType: 'hourly', hourlyRateCents: null, salaryAnnualCents: null, perVisitRateCents: null, perExamRateCents: null,
    wageAccount: isCaregiver ? 'home_care' : 'clinical', workState: 'GA', hireDate: null, status: 'active',
    isCaregiver: !!isCaregiver,
    ssn: null, tin: null, payMethod: null, w4: null, g4: null, i9: null, w9: null,
    offerLetter: null, handbook: null, eDelivery: null, history: []
  };
}

// W-2 / 1099 / both has ONE home: the user record's employmentType, set in
// User Management (main, 2026-11-08), which the staff clock also reads. The
// payroll profile follows it; its own workerType is only the fallback for an
// account nobody has set yet. A caregiver is always W-2.
const EMPLOYMENT_TYPES = Object.freeze(Object.values(WORKER_TYPES));
function withEmploymentType(profile, user) {
  if (!profile) return profile;
  if (profile.isCaregiver) return profile.workerType === WORKER_TYPES.W2 ? profile : { ...profile, workerType: WORKER_TYPES.W2 };
  const et = user && user.employmentType;
  if (!EMPLOYMENT_TYPES.includes(et) || profile.workerType === et) return profile;
  return { ...profile, workerType: et };
}

// Which pay schedule a person is on: what the owner set, else caregivers for
// a caregiver and staff for everyone else.
const PAY_SCHEDULE_KEYS = Object.freeze(['caregivers', 'staff']);
function scheduleFor(p) {
  if (p && PAY_SCHEDULE_KEYS.includes(p.paySchedule)) return p.paySchedule;
  return p && p.isCaregiver ? 'caregivers' : 'staff';
}

const isEmployee = (p) => p && (p.workerType === WORKER_TYPES.W2 || p.workerType === WORKER_TYPES.HYBRID);
const isContractor = (p) => p && (p.workerType === WORKER_TYPES.C1099 || p.workerType === WORKER_TYPES.HYBRID);

// What still stops this person being paid. A run refuses anyone with an item
// here (spec: a run cannot be approved if any worker is missing a W-4, G-4 or
// bank details, unless paid by check).
function missingForPay(p, { asContractor = false, p2p = false } = {}) {
  const out = [];
  if (!p) return ['Payroll record'];
  // Paid P2P on this run (the office's choice, owner 2026-11-13): GFC sends it
  // from its own Cash App, so their bank details are not needed for it.
  if (!p.payMethod && !p2p) out.push('How they are paid (bank details, check, Remitly or Wise)');
  else if (!p2p && remitlyIncomplete(p.payMethod)) out.push('Remitly details (name on ID, address, and account number for a bank deposit)');
  if (asContractor) {
    // Living outside the U.S. (owner, 2026-11-13): a W-8BEN instead of a W-9.
    if (p.taxResidence === 'foreign') { if (!p.w8ben) out.push('W-8BEN'); }
    else if (!p.w9) out.push('W-9');
    // A W-9 on file from paper still needs the full taxpayer ID, which the
    // person enters themselves (2026-11-15).
    else if (!p.tin) out.push('Taxpayer ID (they add it in Pay Setup)');
    return out;
  }
  if (!p.ssn) out.push('SSN');
  if (!p.w4) out.push('W-4');
  if (!p.g4 && (p.workState || 'GA') === 'GA') out.push('G-4');
  // The I-9's two halves are named apart (owner, 2026-11-14), so a missing
  // Section 1 is never hidden behind "I-9".
  if (!i9Complete(p)) {
    if (!(p.i9 && p.i9.section1)) out.push('I-9 Section 1 (theirs)');
    out.push('I-9 Section 2 (the office)');
  }
  if (p.payType === 'hourly' && !p.isCaregiver && !(p.hourlyRateCents > 0)) out.push('Hourly rate');
  if (p.payType === 'salary' && !(p.salaryAnnualCents > 0)) out.push('Salary');
  if (p.payType === 'per_visit' && !(p.perVisitRateCents > 0)) out.push('Per-visit rate');
  return out;
}

// What the office's People list shows (2026-11-11): a W-2 employee owes the
// employee forms, a 1099 contractor owes a W-9 and how they are paid, and a
// hybrid owes both. Listing W-4, G-4 and I-9 against a pure contractor sent
// the office chasing forms that person never files.
function missingForPerson(p) {
  if (!p) return missingForPay(p);
  const out = isEmployee(p) ? missingForPay(p) : [];
  if (isContractor(p)) for (const m of missingForPay(p, { asContractor: true })) if (!out.includes(m)) out.push(m);
  return out;
}

// The paperwork checklist the person sees on My Pay.
function checklist(p, opts = {}) {
  const rows = [];
  const emp = isEmployee(p), con = isContractor(p);
  // PAY AND TAX ONLY (owner, 2026-11-09). The offer letter and handbook are
  // hiring paperwork and live in onboarding; listing them here as well is
  // what made this read as "the list, plus more". Each row names its group.
  // Your legal name and address come first, and for an employee the SSN:
  // every form is filled from them (owner, 2026-11-14), so the signed copy is
  // never missing them.
  rows.push({ key: 'taxaddress', label: 'Legal name and mailing address (for your tax forms)', done: !!p.taxAddress });
  if (emp) rows.push({ key: 'ssn', label: 'Social Security number', done: !!p.ssn });
  if (emp) {
    rows.push({ key: 'w4', label: 'Form W-4 (federal withholding)', done: !!p.w4 });
    // Georgia's G-4 for a Georgia worker; another state's certificate only
    // where that state taxes wages (Texas does not).
    if ((p.workState || 'GA') === 'GA') rows.push({ key: 'g4', label: 'Form G-4 (Georgia withholding)', done: !!p.g4 });
    else if (opts.stateIncomeTax) rows.push({ key: 'statecert', label: `${STATE_NAMES[p.workState] || p.workState} withholding certificate`, done: !!(p.stateCert && p.stateCert.state === p.workState) });
    rows.push({ key: 'i9', label: 'Form I-9, Section 1', done: !!(p.i9 && (p.i9.section1 || p.i9.onFile)), locked: !!(p.i9 && p.i9.onFile && !p.i9.section1),
      note: p.i9 && p.i9.onFile && !p.i9.section1 ? 'Already on file from your earlier hire paperwork. Nothing to do.' : p.i9 && p.i9.section1 && !p.i9.section2 ? 'The office completes Section 2 when they see your documents.' : null });
  }
  if (con && opts.overseasAllowed) rows.push({ key: 'residence', label: 'Where you live for tax', done: !!p.taxResidence, note: p.taxResidence === 'foreign' ? 'Outside the U.S.: you give a W-8BEN, and no 1099 is issued.' : p.taxResidence === 'us' ? 'In the U.S.: you give a W-9.' : null });
  if (con && p.taxResidence === 'foreign') rows.push({ key: 'w8ben', label: 'Form W-8BEN (living outside the U.S.)', done: !!p.w8ben });
  else if (con) {
    rows.push({ key: 'w9', label: 'Form W-9 (for your 1099)', done: !!p.w9 });
    // Their W-9 is on file from paper and the full number is not (2026-11-15):
    // they enter it here. The office never types it.
    if (p.w9 && p.w9.onFile) rows.push({ key: 'tin', label: 'Taxpayer ID for your 1099', done: !!p.tin,
      note: p.tin ? null : 'Your W-9 is on file. Enter your full Social Security number or EIN for your 1099.' });
  }
  rows.push({ key: 'pay', label: 'How you are paid', done: !!p.payMethod && !remitlyIncomplete(p.payMethod) });
  rows.push({ key: 'edelivery', label: 'Get tax forms electronically', done: !!(p.eDelivery && p.eDelivery.consented), optional: true, note: p.eDelivery && p.eDelivery.consented ? null : 'Otherwise they come by mail.' });
  const GROUP = { tin: 'tax', w4: 'tax', g4: 'tax', statecert: 'tax', i9: 'tax', ssn: 'tax', w9: 'tax', residence: 'tax', w8ben: 'tax', pay: 'paid', taxaddress: 'tax', edelivery: 'paid' };
  // A form signed on paper and put on file by the office (2026-11-15) is done,
  // and its own copy is what opens: never a form regenerated from the values.
  const FORM_KEY = { w4: 'w4', g4: 'g4', statecert: 'state-cert', w9: 'w9', w8ben: 'w8ben', i9: 'i9' };
  return rows.map(r => {
    const of = FORM_KEY[r.key] ? onFileOf(p, FORM_KEY[r.key]) : null;
    const paper = of && (r.key !== 'i9' || !(p.i9 && p.i9.section1));
    return { ...r, group: GROUP[r.key], ...(paper ? { onFileDocumentId: of.documentId || null, note: r.note || 'On file: signed on paper and filed by the office.' } : {}) };
  });
}

// What a screen may see. Never a full number: the last four, and whether one
// is on file. `full` is for the owner's audited reveal only.
function publicProfile(p, opts = {}) {
  if (!p) return null;
  const { ssn, tin, payMethod, history, i9Ids, i9DocNumbers, w8benTins, ...rest } = p;
  return {
    ...rest,
    paySchedule: scheduleFor(p), paySchedulePinned: PAY_SCHEDULE_KEYS.includes(p.paySchedule),
    ssnLast4: ssn ? ssn.last4 : null,
    tinLast4: tin ? tin.last4 : null, tinType: tin ? tin.type : null,
    // Who entered it (2026-11-15): the person, or the office (typed, or read
    // off their Social Security card). Never the number itself.
    ssnSource: ssn ? (ssn.source || 'self') : null, tinSource: tin ? (tin.source || 'self') : null,
    payMethod: payMethod ? {
      method: payMethod.method, bankName: payMethod.bankName || null, accountType: payMethod.accountType || null,
      routingLast4: payMethod.routingLast4 || null, accountLast4: payMethod.accountLast4 || null, wiseEmail: payMethod.wiseEmail || null,
      swift: payMethod.swift || null, bankCountry: payMethod.bankCountry || null,
      remitlyDelivery: payMethod.remitlyDelivery || null, remitlyCountry: payMethod.remitlyCountry || null, remitlyProvider: payMethod.remitlyProvider || null, remitlyPhone: payMethod.remitlyPhone || null, remitlyName: payMethod.remitlyName || null, remitlyAddress: payMethod.remitlyAddress || null,
      needsUpdate: remitlyIncomplete(payMethod)
    } : null,
    checklist: checklist(p, opts)
  };
}

module.exports = {
  WORKER_TYPES, PAY_TYPES, PAY_METHODS, WAGE_ACCOUNTS, W4_FILING, G4_FILING, I9_STATUS, W9_CLASS,
  checkSsn, checkEin, checkRouting, checkAccount, signature, normalizeCashtag,
  normalizeW4, normalizeG4, normalizeW8BEN, previewValue, OVERSEAS_PAY_METHODS, REMITLY_DELIVERY, normalizeStateCert, normalizeI9Section1, normalizeI9Section2, normalizeI9OnFile, I9_ON_FILE_SOURCES, ON_FILE_FORMS, ON_FILE_KINDS, normalizeFormOnFile, onFileOf, i9Complete, normalizeW9, normalizeTin, normalizePayMethod, remitlyIncomplete, normalizePaySetup,
  defaultProfile, withEmploymentType, PAY_SCHEDULE_KEYS, scheduleFor, isEmployee, isContractor, missingForPay, missingForPerson, checklist, publicProfile
};
