// ============================================================================
// facilityPartners.js — facility partners GFC pays for space (owner, 2026-12-10)
//
// A facility partner is a business that lets GFC use a room on visit days
// (first: Rhonda Jones, NP, LLC, the Savannah exam room for veteran exams).
// They are not staff and have no login. They reach one page through a
// private link the office creates, where they give their direct deposit and
// W-9 details, see the visit days GFC counted and the amounts, and (if their
// agreement says they invoice us) upload their own invoice.
//
// Rules this module holds:
//  - THE RATE IS THE AGREEMENT'S, SET IN THE APP. Nothing is hard-coded. Two
//    shapes cover the agreements so far: a monthly amount divided by the days
//    in that month, per visit day ("monthly_prorated"), or a flat amount per
//    visit day ("per_day").
//  - A VISIT DAY IS A DATE, NEVER A PERSON. Days come from the veteran
//    check-ins and roster at the partner's site, plus days the office adds or
//    removes by hand with a note. Nothing about a veteran leaves this module:
//    no name, no count of veterans, no time.
//  - Bank numbers are sealed by the caller (payrollCrypto) before they are
//    stored; only the last four are readable here.
//
// PURE. No store, no clock, no network: callers pass dates and the sealer.
// ============================================================================
'use strict';

const crypto = require('crypto');

const RATE_TYPES = Object.freeze({
  monthly_prorated: 'Monthly amount ÷ days in the month, per visit day',
  per_day: 'Flat amount per visit day'
});
const INVOICE_MODES = Object.freeze({
  auto: 'GFC builds the invoice from visit days',
  upload: 'Partner uploads their own invoice'
});
const PAY_METHODS = Object.freeze({ pnc: 'Direct deposit (PNC)', check: 'Check', wire: 'Wire' });
// How the partner reads it: GFC's bank is the office's business, not theirs.
const PAID_BY = Object.freeze({ pnc: 'direct deposit', check: 'check', wire: 'wire transfer' });
const ACCOUNT_TYPES = Object.freeze({ checking: 'Checking', savings: 'Savings' });
const TAX_CLASSES = Object.freeze({
  individual: 'Individual / sole proprietor', llc_single: 'Single-member LLC', llc_p: 'LLC taxed as partnership',
  llc_s: 'LLC taxed as S corp', llc_c: 'LLC taxed as C corp', s_corp: 'S corporation', c_corp: 'C corporation', partnership: 'Partnership'
});
// A link stays good for a year unless the office replaces or turns it off.
// It can read only dates and amounts, and bank details are write-only, so a
// long life costs little; a change of bank details holds payment until the
// office confirms it (see bankChangeNeedsConfirm).
const LINK_DAYS = 365;

const str = (v, n = 200) => (v === null || v === undefined ? '' : String(v)).replace(/\s+/g, ' ').trim().slice(0, n);
const isYmd = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};
const isMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const daysInMonth = (month) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
const monthOf = (ymd) => String(ymd || '').slice(0, 7);
const nextMonth = (month) => { const y = +month.slice(0, 4), m = +month.slice(5, 7); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };
const monthsBetween = (from, to) => { const out = []; if (!isMonth(from) || !isMonth(to)) return out; for (let m = from; m <= to && out.length < 240; m = nextMonth(m)) out.push(m); return out; };
const monthLabel = (month) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1, 15)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

// Dollars as typed ("1,500", "$50.00") to cents; null when it is not money.
const toCents = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) && n >= 0 && n < 10000000 ? Math.round(n * 100) : null;
};
const toSignedCents = (v) => {
  const s = String(v == null ? '' : v).replace(/[$,\s]/g, '');
  const neg = s.startsWith('-');
  const c = toCents(neg ? s.slice(1) : s);
  return c === null ? null : (neg ? -c : c);
};
const usd = (c) => `${c < 0 ? '-' : ''}$${(Math.abs(Number(c) || 0) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;

// ---- The partner record ------------------------------------------------------
// What the office types. Site is a veteranRoster site key ('' = days by hand
// only). startMonth is the first month GFC owes for.
function normalizePartner(b, { sites = {} } = {}) {
  const name = str(b.name, 120);
  if (!name) return { error: 'Enter the business name.', code: 'FP_NAME' };
  const email = str(b.email, 160).toLowerCase();
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: 'That email address does not look right.', code: 'FP_EMAIL' };
  const site = str(b.site, 40);
  if (site && !sites[site]) return { error: 'Pick a site from the list.', code: 'FP_SITE' };
  const rateType = str(b.rateType, 40);
  if (!RATE_TYPES[rateType]) return { error: 'Pick how the rate works.', code: 'FP_RATE_TYPE' };
  const rateCents = toCents(b.rateAmount);
  if (!rateCents) return { error: rateType === 'per_day' ? 'Enter the amount per visit day.' : 'Enter the monthly amount.', code: 'FP_RATE' };
  const invoiceMode = str(b.invoiceMode, 20);
  if (!INVOICE_MODES[invoiceMode]) return { error: 'Pick who makes the invoice.', code: 'FP_INVOICE_MODE' };
  const startMonth = str(b.startMonth, 7);
  if (!isMonth(startMonth)) return { error: 'Enter the first month GFC owes for.', code: 'FP_START' };
  return {
    value: {
      name, contactName: str(b.contactName, 120), email, phone: str(b.phone, 40),
      site, spaceLabel: str(b.spaceLabel, 120), rateType, rateCents, invoiceMode, startMonth,
      agreementNote: str(b.agreementNote, 500), active: b.active !== false
    }
  };
}

// ---- Rate ----------------------------------------------------------------------
// Each day is rounded to the cent, then summed, so the invoice lines always
// add up to its total. "monthly_prorated": $1,500 in a 30-day month is $50.00
// a day; in a 31-day month $48.39.
function dayRateCents(partner, month) {
  if (!partner || !isMonth(month)) return 0;
  if (partner.rateType === 'per_day') return partner.rateCents;
  return Math.round(partner.rateCents / daysInMonth(month));
}
const rateLabel = (partner, month) => (partner.rateType === 'per_day'
  ? `${usd(partner.rateCents)} per visit day`
  : `${usd(partner.rateCents)} ÷ ${daysInMonth(month)} days = ${usd(dayRateCents(partner, month))} per visit day`);

// ---- Visit days ---------------------------------------------------------------
// A day counts when a veteran signed in at the partner's site that day, or a
// roster row there was marked arrived or seen. A day with only expected or
// no-show rows is offered to the office as a POSSIBLE day, never counted on
// its own. Office adjustments win: 'add' counts a day, 'remove' drops one.
// `localDate` turns an instant into Georgia's date.
function visitDays({ partner, checkins = [], roster = [], localDate, month }) {
  const counted = new Set(); const possible = new Set();
  const inMonth = (d) => isYmd(d) && (!month || monthOf(d) === month);
  if (partner && partner.site) {
    for (const c of checkins) {
      if (!c || c.site !== partner.site) continue;
      const d = c.arrivedAt && localDate ? localDate(c.arrivedAt) : null;
      if (inMonth(d)) counted.add(d);
    }
    for (const r of roster) {
      if (!r || (r.site || 'savannah') !== partner.site || !inMonth(r.examDate)) continue;
      if (r.status === 'arrived' || r.status === 'seen') counted.add(r.examDate);
      else if (r.status === 'expected' || r.status === 'no_show') possible.add(r.examDate);
    }
  }
  const auto = new Set(counted);
  // The latest adjustment for a date decides it.
  const latest = new Map();
  for (const a of (partner && partner.dayAdjustments) || []) { if (a && inMonth(a.date)) latest.set(a.date, a); }
  for (const [d, a] of latest) { if (a.action === 'add') counted.add(d); else if (a.action === 'remove') counted.delete(d); }
  const days = [...counted].sort().map(d => ({ date: d, source: auto.has(d) ? 'check_in' : 'added', note: latest.get(d) && latest.get(d).action === 'add' ? latest.get(d).note : null }));
  const removed = [...latest.values()].filter(a => a.action === 'remove' && auto.has(a.date)).map(a => ({ date: a.date, note: a.note })).sort((x, y) => x.date.localeCompare(y.date));
  return { days, removed, possible: [...possible].filter(d => !counted.has(d) && !(latest.get(d) && latest.get(d).action === 'remove')).sort() };
}

// What a month comes to: one line per visit day at that month's day rate.
function monthStatement(partner, month, days) {
  const rate = dayRateCents(partner, month);
  const lines = days.map(d => ({ date: d.date, description: `Visit day, ${d.date}`, amountCents: rate }));
  return { month, monthLabel: monthLabel(month), rateType: partner.rateType, rateCents: partner.rateCents, dayRateCents: rate, rateLabel: rateLabel(partner, month), dayCount: days.length, lines, totalCents: lines.reduce((a, l) => a + l.amountCents, 0) };
}

// An office adjustment line on an invoice (e.g. "October rounded up to $50 a
// day, as agreed"). Signed: a credit is negative.
function normalizeAdjustment(b) {
  const description = str(b.description, 200);
  if (!description) return { error: 'Say what the adjustment is for.', code: 'FP_ADJ_NOTE' };
  const amountCents = toSignedCents(b.amount);
  if (amountCents === null || amountCents === 0) return { error: 'Enter the adjustment amount, for example 1.61 or -5.00.', code: 'FP_ADJ_AMOUNT' };
  return { value: { description, amountCents } };
}

// A visit day the office adds or removes by hand.
function normalizeDayAdjustment(b, { today }) {
  const date = str(b.date, 10);
  if (!isYmd(date)) return { error: 'Enter the date.', code: 'FP_DAY_DATE' };
  if (today && date > today) return { error: 'A visit day can only be added once it has happened.', code: 'FP_DAY_FUTURE' };
  const action = b.action === 'remove' ? 'remove' : b.action === 'add' ? 'add' : null;
  if (!action) return { error: 'Add or remove?', code: 'FP_DAY_ACTION' };
  const note = str(b.note, 300);
  if (!note) return { error: action === 'add' ? 'Say why this day is added (for example, the provider was there before check-in was in use).' : 'Say why this day does not count.', code: 'FP_DAY_NOTE' };
  return { value: { date, action, note } };
}

// ---- Partner's own entries -----------------------------------------------------
function checkRouting(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length !== 9) return 'A routing number has 9 digits.';
  const w = [3, 7, 1, 3, 7, 1, 3, 7, 1];
  const sum = d.split('').reduce((a, ch, i) => a + Number(ch) * w[i], 0);
  return sum % 10 === 0 ? null : 'That routing number does not check out. Copy it again from a check or your bank.';
}
// Clear numbers in, sealed numbers out. `seal` is payrollCrypto.seal.
function normalizeBank(b, { seal }) {
  const holderName = str(b.holderName, 120);
  if (!holderName) return { error: 'Enter the name on the account.', code: 'FP_BANK_HOLDER' };
  const bankName = str(b.bankName, 120);
  if (!bankName) return { error: 'Enter the bank name.', code: 'FP_BANK_NAME' };
  const accountType = ACCOUNT_TYPES[b.accountType] ? b.accountType : null;
  if (!accountType) return { error: 'Pick checking or savings.', code: 'FP_BANK_TYPE' };
  const rErr = checkRouting(b.routing);
  if (rErr) return { error: rErr, code: 'FP_BANK_ROUTING' };
  const account = String(b.account || '').replace(/[\s-]/g, '');
  if (!/^\d{4,17}$/.test(account)) return { error: 'An account number is 4 to 17 digits.', code: 'FP_BANK_ACCOUNT' };
  if (String(b.accountConfirm || '').replace(/[\s-]/g, '') !== account) return { error: 'The two account numbers do not match.', code: 'FP_BANK_CONFIRM' };
  const routing = String(b.routing).replace(/\D/g, '');
  return {
    value: {
      holderName, bankName, accountType,
      routingEnc: seal(routing), accountEnc: seal(account),
      routingLast4: routing.slice(-4), accountLast4: account.slice(-4),
      // Kept only to tell "same numbers again" from a real change, never shown.
      fingerprint: crypto.createHash('sha256').update(`${routing}:${account}`).digest('hex').slice(0, 16)
    }
  };
}
// A first entry is used as given. A CHANGE to numbers already on file holds
// payment until the office confirms it with the partner by phone: changing
// someone's bank details is the oldest payment fraud there is.
const bankChangeNeedsConfirm = (before, after) => !!(before && before.fingerprint && after && before.fingerprint !== after.fingerprint);

function normalizeW9(b, { seal }) {
  const legalName = str(b.legalName, 120);
  if (!legalName) return { error: 'Enter the legal name, as shown on your tax return.', code: 'FP_W9_NAME' };
  const taxClass = TAX_CLASSES[b.taxClass] ? b.taxClass : null;
  if (!taxClass) return { error: 'Pick the federal tax classification.', code: 'FP_W9_CLASS' };
  const tinType = b.tinType === 'ssn' ? 'ssn' : b.tinType === 'ein' ? 'ein' : null;
  if (!tinType) return { error: 'Is the tax ID an EIN or an SSN?', code: 'FP_W9_TIN_TYPE' };
  const tin = String(b.tin || '').replace(/\D/g, '');
  if (tin.length !== 9) return { error: 'A tax ID has 9 digits.', code: 'FP_W9_TIN' };
  const address = str(b.address, 200);
  if (!address) return { error: 'Enter the mailing address.', code: 'FP_W9_ADDRESS' };
  if (b.certify !== true) return { error: 'Tick the certification to sign.', code: 'FP_W9_CERTIFY' };
  const signedName = str(b.signedName, 120);
  if (!signedName) return { error: 'Type your name to sign.', code: 'FP_W9_SIGN' };
  return { value: { legalName, businessName: str(b.businessName, 120), taxClass, tinType, tinEnc: seal(tin), tinLast4: tin.slice(-4), address, signedName } };
}

// The partner's own invoice upload: which month, their number, the total.
function normalizeUploadedInvoice(b, { today }) {
  const month = str(b.month, 7);
  if (!isMonth(month)) return { error: 'Pick the month this invoice covers.', code: 'FP_INV_MONTH' };
  if (today && month > monthOf(today)) return { error: 'That month has not started yet.', code: 'FP_INV_FUTURE' };
  const invoiceNo = str(b.invoiceNo, 40);
  if (!invoiceNo) return { error: 'Enter your invoice number.', code: 'FP_INV_NUMBER' };
  const totalCents = toCents(b.total);
  if (!totalCents) return { error: 'Enter the invoice total.', code: 'FP_INV_TOTAL' };
  return { value: { month, invoiceNo, totalCents } };
}

// ---- The private link ----------------------------------------------------------
// 256 random bits, shown once. Only its SHA-256 is stored, so the store never
// holds a working link.
const newLinkToken = () => crypto.randomBytes(32).toString('base64url');
const hashToken = (t) => crypto.createHash('sha256').update(String(t || '')).digest('hex');
const linkLive = (link, nowIso) => !!link && !link.revokedAt && (!link.expiresAt || String(nowIso) < link.expiresAt);

// ---- What each side may see ------------------------------------------------------
const bankView = (bank) => (bank ? {
  holderName: bank.holderName, bankName: bank.bankName, accountType: bank.accountType,
  routingLast4: bank.routingLast4, accountLast4: bank.accountLast4, updatedAt: bank.updatedAt || null,
  needsConfirm: !!bank.needsConfirm, confirmedAt: bank.confirmedAt || null, confirmedBy: bank.confirmedBy || null
} : null);
const w9View = (w9) => (w9 ? { legalName: w9.legalName, businessName: w9.businessName, taxClass: w9.taxClass, tinType: w9.tinType, tinLast4: w9.tinLast4, address: w9.address, signedName: w9.signedName, signedAt: w9.signedAt || null } : null);
const STATUS_LABELS = Object.freeze({ submitted: 'Received', approved: 'Approved', paid: 'Paid', rejected: 'Returned' });
// What the partner reads: a statement GFC built is "In review", theirs is "Received".
const PARTNER_STATUS = Object.freeze({ submitted: 'In review', approved: 'Approved for payment', paid: 'Paid', rejected: 'Returned' });
// The partner sees their invoices without the office's internal history.
const invoiceForPartner = (inv) => ({
  id: inv.id, month: inv.month, monthLabel: monthLabel(inv.month), source: inv.source, invoiceNo: inv.invoiceNo || null,
  totalCents: inv.totalCents, status: inv.status, statusLabel: PARTNER_STATUS[inv.status] || inv.status,
  dayCount: inv.dayCount || null, days: inv.days || null, lines: inv.source === 'auto' ? inv.lines : null,
  hasFile: !!inv.attachment, paidAt: inv.paidAt || null, paymentConfirmation: inv.status === 'paid' ? inv.paymentConfirmation : null,
  paidVia: inv.status === 'paid' ? (PAID_BY[inv.paidVia] || null) : null, returnNote: inv.status === 'rejected' ? inv.reviewNote || null : null
});
// What still has to be on file before the office can pay.
// A check needs no bank details, so only a deposit or wire is held for them.
function missingForPay(partner, method = 'pnc') {
  const out = [];
  if (method === 'check') return out;
  if (!partner.bank) out.push('direct deposit details');
  else if (partner.bank.needsConfirm) out.push('confirmation of the changed bank details');
  return out;
}

// Visit days that moved after a month's GFC-built invoice was approved or
// paid (a late check-in, a roster fix). The invoice keeps what was approved;
// the office settles the difference as an adjustment on a later invoice.
function daysChangedSince(inv, liveDays) {
  if (!inv || inv.source !== 'auto' || (inv.status !== 'approved' && inv.status !== 'paid')) return null;
  const was = new Set(inv.days || []), now = new Set((liveDays || []).map(d => (typeof d === 'string' ? d : d.date)));
  const added = [...now].filter(d => !was.has(d)).sort(), removed = [...was].filter(d => !now.has(d)).sort();
  return added.length || removed.length ? { added, removed } : null;
}

module.exports = {
  RATE_TYPES, INVOICE_MODES, PAY_METHODS, PAID_BY, ACCOUNT_TYPES, TAX_CLASSES, LINK_DAYS, STATUS_LABELS,
  isYmd, isMonth, daysInMonth, monthOf, nextMonth, monthsBetween, monthLabel, toCents, usd,
  normalizePartner, dayRateCents, rateLabel, visitDays, monthStatement, normalizeAdjustment, normalizeDayAdjustment,
  checkRouting, normalizeBank, bankChangeNeedsConfirm, normalizeW9, normalizeUploadedInvoice,
  newLinkToken, hashToken, linkLive, bankView, w9View, invoiceForPartner, missingForPay, daysChangedSince
};
