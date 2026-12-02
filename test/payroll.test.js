'use strict';
// Payroll inside the app (spec v2, 2026-11-08). The withholding math is
// checked against the official 2026 figures: IRS Pub 15-T's biweekly
// wage-bracket table and the Georgia DOR guide's own worked examples.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const pc = require('../payrollCrypto');
const pp = require('../payrollProfiles');
const tax = require('../payrollTax');
const engine = require('../payrollEngine');
const cal = require('../payrollCalendar');
const T = require('../payrollTaxTables');
const qb = require('../quickbooks');
const ime = require('../imeBilling');

const ROOT = path.join(__dirname, '..');
const strip = (s) => s.replace(/^\s*\/\/.*$/gm, '');
const read = (f) => strip(fs.readFileSync(path.join(ROOT, f), 'utf8'));
const KEY = 'a'.repeat(64);
const ENV = { PAYROLL_ENCRYPTION_KEY: KEY };
const TABLES = { federal: T.FED_2026, GA: T.GA_2026 };

// ── the math, against the official figures ──────────────────────────────────
test('federal withholding matches Pub 15-T 2026 (biweekly wage-bracket row $1,985–$2,005)', () => {
  // The IRS wage-bracket values for that row; the percentage method at the
  // row's midpoint ($1,995) rounds to each.
  for (const [status, box, irs] of [['single', 0, 156], ['mfj', 0, 76], ['hoh', 0, 114], ['single', 1, 269], ['mfj', 1, 156], ['hoh', 1, 200]]) {
    const c = tax.federalWithholding(199500, { filingStatus: status, multipleJobs: !!box }, T.FED_2026, 26);
    assert.equal(Math.round(c / 100), irs, `${status} ${box ? 'Step 2 checked' : 'standard'}`);
  }
  assert.equal(tax.federalWithholding(199500, { filingStatus: 'single' }, T.FED_2026, 26), 15555, 'to the cent: 4,044.40 / 26');
});

test('W-4 Steps 3 and 4 and the exempt box', () => {
  const base = { filingStatus: 'single' };
  assert.equal(tax.federalWithholding(199500, { ...base, dependentsCents: 200000 }, T.FED_2026, 26), 7863, '$2,000 a year of credits is $76.92 a period');
  assert.equal(tax.federalWithholding(199500, { ...base, extraWithholdingCents: 2500 }, T.FED_2026, 26), 18055);
  assert.equal(tax.federalWithholding(199500, { ...base, exempt: true }, T.FED_2026, 26), 0);
  assert.equal(tax.federalWithholding(199500, null, T.FED_2026, 26), 0);
});

test('Georgia matches the 2026 guide\'s own worked examples', () => {
  // Example 1: semimonthly $2,000, married one spouse working, 1 dependent → $27.03
  assert.equal(tax.georgiaWithholding(200000, { filingStatus: 'C', dependentAllowances: 1 }, T.GA_2026, 24), 2703);
  // Example 2: biweekly $935, head of household, 2 dependents → $0
  assert.equal(tax.georgiaWithholding(93500, { filingStatus: 'D', dependentAllowances: 2 }, T.GA_2026, 26), 0);
  assert.equal(T.GA_2026.ratePct, 4.99);
  assert.deepEqual(Object.keys(pp.G4_FILING), ['A', 'B', 'C', 'D'], 'the G-4 rev. 06/03/26 letters');
});

test('Social Security stops at the wage base; Additional Medicare starts over $200,000', () => {
  assert.equal(tax.socialSecurity(500000, 18300000, T.FED_2026), Math.round(150000 * 0.062), 'only the $1,500 left under $184,500');
  assert.equal(tax.socialSecurity(500000, 18450000, T.FED_2026), 0);
  assert.equal(tax.medicare(1000000, 19500000, T.FED_2026), Math.round(1000000 * 0.0145 + 500000 * 0.009));
  const er = tax.employerTaxes(500000, 650000, T.FED_2026, 2.7, T.GA_2026);
  assert.equal(er.futa, Math.round(50000 * 0.006), 'FUTA on the $500 left under $7,000');
  assert.equal(er.gaSuta, Math.round(300000 * 0.027), 'SUTA on the $3,000 left under $9,500');
  assert.equal(tax.employerTaxes(500000, 0, T.FED_2026, null, T.GA_2026).gaSuta, null, 'no rate set is no figure, never a guess');
});

test('overtime: over 40 hours in a Monday-to-Sunday week, at 1.5x the weighted regular rate', () => {
  const day = (d, h, r) => ({ date: d, minutes: h * 60, rateCents: r });
  const h = tax.hourlyEarnings([day('2026-11-02', 10, 2000), day('2026-11-03', 10, 2000), day('2026-11-04', 10, 2000), day('2026-11-05', 15, 2000)]);
  assert.equal(h.straightTimeCents, 90000); assert.equal(h.overtimePremiumCents, 5000); assert.equal(h.overtimeMinutes, 300);
  // Two rates in one week: regular rate is the weighted average (29 CFR 778.115).
  const w = tax.hourlyEarnings([day('2026-11-02', 30, 2000), day('2026-11-03', 20, 3000)]);
  assert.equal(w.straightTimeCents, 120000); assert.equal(w.overtimePremiumCents, Math.round(10 * 2400 * 0.5));
  // 45 hours split across two workweeks is no overtime.
  assert.equal(tax.hourlyEarnings([day('2026-11-08', 25, 2000), day('2026-11-09', 20, 2000)]).overtimeMinutes, 0, 'Sunday 11/8 and Monday 11/9 are different weeks');
});

test('pay periods: weekly Monday–Sunday, biweekly Monday through the second Sunday', () => {
  assert.deepEqual(tax.periodFor('2026-11-11', { frequency: 'weekly', anchor: '2026-01-05' }).start, '2026-11-09');
  assert.deepEqual(tax.periodFor('2026-11-11', { frequency: 'weekly', anchor: '2026-01-05' }).end, '2026-11-15');
  const b = tax.periodFor('2026-11-11', { frequency: 'biweekly', anchor: '2026-01-05' });
  assert.equal(new Date(`${b.start}T12:00:00Z`).getUTCDay(), 1); assert.equal(new Date(`${b.end}T12:00:00Z`).getUTCDay(), 0);
  assert.equal(b.perYear, 26);
  assert.equal(tax.workweekStart('2026-11-15'), '2026-11-09', 'a Sunday belongs to the week that began Monday');
  assert.equal(tax.sendByDate('2026-11-16'), '2026-11-13', 'a Monday payday sends by the Friday before');
  assert.equal(tax.normalizeSettings({ anchor: '2026-11-10' }).code, 'PAY_ANCHOR', 'a period must start on a Monday');
});

// ── the paperwork ────────────────────────────────────────────────────────────
test('identifiers the SSA and the Fed never issue are refused', () => {
  for (const bad of ['000123456', '666123456', '912345678', '123004567', '123450000', '12345']) assert.ok(pp.checkSsn(bad), bad);
  assert.equal(pp.checkSsn('123-45-6789'), null);
  assert.equal(pp.checkRouting('021000021'), null);
  assert.ok(pp.checkRouting('021000022'), 'the ABA checksum fails');
});

test('a form is a signature: typed name and agreement, or nothing saves', () => {
  const ctx = { at: '2026-11-08T12:00:00Z' };
  assert.equal(pp.normalizeW4({ filingStatus: 'single', agree: true }, ctx).code, 'SIGNATURE_REQUIRED');
  assert.equal(pp.normalizeW4({ filingStatus: 'single', signedName: 'A B' }, ctx).code, 'AGREEMENT_REQUIRED');
  assert.equal(pp.normalizeW4({ filingStatus: 'single', signedName: 'A B', agree: true, dependentsAmount: 'lots' }, ctx).code, 'W4_AMOUNT');
  assert.equal(pp.normalizeW4({ filingStatus: 'single', signedName: 'A B', agree: true, dependentsAmount: '2000' }, ctx).value.dependentsCents, 200000);
  assert.equal(pp.normalizeI9Section2({ documents: [{ list: 'B', title: 'License' }], firstDay: '2026-11-09' }, { at: 'x', by: 'y' }).code, 'I9_DOCUMENTS', 'List B alone is not enough');
});

test('who is missing what: a run refuses anyone without W-4, G-4, SSN, I-9 or pay method', () => {
  const p = pp.defaultProfile({ id: 'u', role: 'user' });
  assert.deepEqual(pp.missingForPay(p).slice(0, 6), ['How they are paid (bank details, check, Remitly or Wise)', 'SSN', 'W-4', 'G-4', 'I-9 Section 1 (theirs)', 'I-9 Section 2 (the office)'], 'both halves of the I-9 are named');
  const ready = { ...p, payMethod: { method: 'check' }, ssn: { last4: '6789' }, w4: {}, g4: {}, i9: { section1: {}, section2: {} }, hourlyRateCents: 3000 };
  assert.deepEqual(pp.missingForPay(ready), []);
  assert.deepEqual(pp.missingForPay({ ...ready, i9: { section1: {} } }), ['I-9 Section 2 (the office)']);
  assert.ok(pp.defaultProfile({ id: 'c', role: 'vendor', licenseLevel: 'pca' }).isCaregiver);
  assert.equal(pp.defaultProfile({ id: 'c', role: 'vendor', licenseLevel: 'pca' }).wageAccount, 'home_care');
});

// ── secrets ──────────────────────────────────────────────────────────────────
test('SSNs and bank numbers are sealed; no key, nothing stored', () => {
  const sealed = pc.seal('123456789', ENV);
  assert.ok(!sealed.includes('123456789'));
  assert.equal(pc.open(sealed, ENV), '123456789');
  assert.notEqual(pc.seal('123456789', ENV), sealed, 'a fresh IV each time');
  assert.throws(() => pc.seal('x', {}), e => e.code === 'PAYROLL_KEY_MISSING');
  const pub = pp.publicProfile({ ...pp.defaultProfile({ id: 'u' }), ssn: { enc: sealed, last4: '6789' }, payMethod: { method: 'direct_deposit', routingEnc: 'R', accountEnc: 'A', accountLast4: '4321', routingLast4: '0021' } });
  assert.ok(!JSON.stringify(pub).includes(sealed) && !/"(routingEnc|accountEnc|enc)"/.test(JSON.stringify(pub)), 'no ciphertext reaches a screen either');
  assert.equal(pub.ssnLast4, '6789');
});

// ── the run ───────────────────────────────────────────────────────────────────
const ld = (v) => String(v).slice(0, 10);
const cgUser = { id: 'cg1', name: 'Pat Care', role: 'vendor', licenseLevel: 'pca', payRate: 18 };
const cgProfile = { ...pp.defaultProfile(cgUser), payMethod: { method: 'check' }, ssn: { last4: '1111' }, w4: { filingStatus: 'single' }, g4: { filingStatus: 'A' }, i9: { section1: {}, section2: {} } };
const period = { start: '2026-11-02', end: '2026-11-15', payDate: '2026-11-20' };
const log = (id, d, mins) => ({ id, caregiver_id: 'cg1', client_id: 'c1', shift_id: null, clock_in_at: `${d}T14:00:00Z`, clock_out_at: `${d}T22:00:00Z`, total_minutes: mins });

test('a run pays completed caregiver shifts at their rate, with overtime, and taxes each line', () => {
  const g = engine.gatherItems({ period, users: [cgUser], profilesById: new Map([['cg1', cgProfile]]), timeLogs: [log('a', '2026-11-02', 480), log('b', '2026-11-03', 480), log('c', '2026-11-04', 480), log('d', '2026-11-05', 480), log('e', '2026-11-06', 600)],
    shifts: [], visitTimings: [], imeCases: [], paidRefs: new Set(), localDate: ld, resolvePayRate: (u) => ({ rate: u.payRate, source: 'base' }) });
  const run = engine.buildRun({ period, settings: { frequency: 'biweekly', gaSutaRatePct: 2.7 }, people: [{ user: cgUser, profile: cgProfile }], gathered: g, ytdByUser: new Map(), tables: TABLES });
  const w = run.workers[0];
  assert.equal(w.earnings.find(e => e.code === 'regular').amountCents, 42 * 1800);
  assert.equal(w.earnings.find(e => e.code === 'overtime').amountCents, 2 * 900);
  assert.equal(w.pay.grossCents, 77400);
  assert.equal(w.pay.netCents, w.pay.grossCents - Object.values(w.pay.taxes).reduce((a, v) => a + v, 0));
  assert.equal(run.blocked.length, 0);
  assert.equal(run.totals.cashNeededCents, run.totals.netCents + run.totals.federalCents + run.totals.socialSecurityCents + run.totals.medicareCents + run.totals.georgiaCents + run.totals.employerSocialSecurityCents + run.totals.employerMedicareCents + run.totals.futaCents + run.totals.gaSutaCents);
});

test('hours already paid are never paid twice, and a shift with no rate is named, not paid at zero', () => {
  const g = engine.gatherItems({ period, users: [cgUser], profilesById: new Map(), timeLogs: [log('a', '2026-11-02', 480), log('b', '2026-11-03', 480)], shifts: [], visitTimings: [], imeCases: [],
    paidRefs: new Set(['log:a']), localDate: ld, resolvePayRate: () => ({ rate: null, source: 'unset' }) });
  assert.equal((g.byUser.get('cg1') || []).length, 0);
  assert.equal(g.skipped.length, 1);
  assert.equal(g.skipped[0].ref, 'log:b');
  const runs = [{ status: 'approved', workers: [{ refs: ['log:x'] }] }, { status: 'draft', workers: [{ refs: ['log:y'] }] }];
  assert.deepEqual([...engine.paidRefsFrom(runs)], ['log:x'], 'a draft locks nothing');
});

test('someone missing paperwork is shown and blocked, never quietly paid', () => {
  const p = { ...cgProfile, w4: null };
  const g = { byUser: new Map([['cg1', [{ ref: 'log:a', kind: 'hours', date: '2026-11-02', minutes: 480, rateCents: 1800 }]]]), skipped: [] };
  const run = engine.buildRun({ period, settings: { frequency: 'biweekly', gaSutaRatePct: 2.7 }, people: [{ user: cgUser, profile: p }], gathered: g, ytdByUser: new Map(), tables: TABLES });
  assert.equal(run.workers[0].pay, undefined);
  assert.deepEqual(run.blocked[0].missing, ['W-4']);
  assert.equal(run.totals.grossCents, 0);
});

// ── taxes owed ────────────────────────────────────────────────────────────────
test('deposit due dates follow the IRS rules and skip the weekend', () => {
  assert.equal(cal.fifteenthAfter('2026-11-20'), '2026-12-15');
  assert.equal(cal.semiweeklyDue('2026-11-20'), '2026-11-25', 'a Friday payday deposits by Wednesday');
  assert.equal(cal.semiweeklyDue('2026-11-16'), '2026-11-20', 'a Monday payday deposits by Friday');
  assert.equal(cal.quarterDue('2026-11-20'), '2027-01-31');
  assert.equal(cal.nextBusinessDay('2027-01-31'), '2027-02-01');
  const run = { id: 'r', status: 'approved', period, totals: { federalCents: 100, socialSecurityCents: 62, medicareCents: 15, employerSocialSecurityCents: 62, employerMedicareCents: 15, georgiaCents: 40, futaCents: 6, gaSutaCents: 27 } };
  const l = cal.liabilitiesForRun(run, { federalDepositSchedule: 'monthly', gaWithholdingFrequency: 'monthly' });
  assert.equal(l.find(x => x.type === 'federal_deposit').amountCents, 254);
  assert.equal(l.find(x => x.type === 'federal_deposit').dueDate, '2026-12-15');
  // FUTA under $500 for the year carries to the next quarter.
  const c = cal.calendar([run], [], { federalDepositSchedule: 'monthly', gaWithholdingFrequency: 'monthly' });
  assert.equal(c.find(g => g.type === 'futa').amountCents, 6, 'Q4 always deposits');
});

test('the 941 figures tie to the runs, with Social Security capped at the wage base', () => {
  const w = (uid, gross) => ({ userId: uid, name: uid, pay: { grossCents: gross, taxes: { federal: 1000, socialSecurity: 0, medicare: 0, georgia: 500 }, employer: { socialSecurity: 0, medicare: 0 } } });
  const runs = [{ id: 'q3', status: 'paid', period: { payDate: '2026-09-15' }, workers: [w('a', 18000000)] }, { id: 'q4', status: 'paid', period: { payDate: '2026-10-15' }, workers: [w('a', 1000000)] }];
  const q = cal.quarterSummary(runs, { year: 2026, quarter: 4, fed: T.FED_2026, sutaWageBaseCents: 950000 });
  assert.equal(q.form941.line2_wagesCents, 1000000);
  assert.equal(q.form941.line5a_ssWagesCents, 450000, 'only $4,500 was under the $184,500 base');
  assert.equal(q.formDOL4N.taxableWagesCents, 0, 'already over the $9,500 SUTA base');
  assert.equal(q.formG7.totalWithheldCents, 500);
});

// ── QuickBooks: PHC only ────────────────────────────────────────────────────────
test('QuickBooks takes only private home care, and every journal balances', () => {
  assert.ok(qb.assertPhc({ kind: 'copay' }, { serviceLine: 'PHC' }), 'a copay is clinical');
  assert.ok(qb.assertPhc({ kind: 'home_care' }, { serviceLine: 'IHPC' }));
  assert.equal(qb.assertPhc({ kind: 'home_care' }, { serviceLine: 'BOTH' }), null);
  const ids = Object.fromEntries(Object.keys(qb.ACCOUNTS).map(k => [k, k]));
  const run = { period, workers: [{ wageAccount: 'home_care', pay: { grossCents: 100000, reimbursementsCents: 500 } }],
    totals: { netCents: 81000, federalCents: 9000, socialSecurityCents: 6200, medicareCents: 1450, georgiaCents: 2850, employerSocialSecurityCents: 6200, employerMedicareCents: 1450, futaCents: 600, gaSutaCents: 2700 } };
  const je = qb.journalForRun(run, ids);
  const sum = (t) => je.Line.filter(l => l.JournalEntryLineDetail.PostingType === t).reduce((a, l) => a + Math.round(l.Amount * 100), 0);
  assert.equal(sum('Debit'), sum('Credit'));
  assert.throws(() => qb.journalForRun({ ...run, totals: { ...run.totals, netCents: 80000 } }, ids), /does not balance/, 'an unbalanced journal is never posted');
  assert.equal(qb.requestIdFor('run:1'), qb.requestIdFor('run:1'), 'a retry is the same request to QuickBooks');
  const split = qb.taxSplit({ key: 'federal_deposit:2026-12-15', amountCents: 25401 }, [run]);
  assert.equal(split.reduce((a, s) => a + s.amountCents, 0), 25401, 'the split adds up to the cent');
  assert.equal(qb.accountNumberFor('1a2b-3c4d-5e6f'), 'GFC-1A2B3C4D');
});

test('the server sends QuickBooks invoices only through the PHC door, and never a copay', () => {
  const server = read('server.js');
  assert.match(server, /if \(to === 'open'\) qbo\.invoiceSent\(t\.inv\)/);
  assert.match(read('quickbooks.js'), /const refused = assertPhc\(inv, client\);\n\s+if \(refused\) return \{ skipped: refused \};/);
  assert.doesNotMatch(read('quickbooks.js'), /createCopayInvoice|encounter|diagnos/i);
});

// ── IME ─────────────────────────────────────────────────────────────────────────
test('IME: an entity with no rates bills nothing; an exam bills once; voiding frees it', () => {
  const cases = [{ id: 'k1', status: 'report_submitted', contractingEntity: 'ves', referenceId: 'C-1', examDate: '2026-11-02' }, { id: 'k2', status: 'open', contractingEntity: 'ves' }];
  assert.equal(ime.buildInvoice({ entity: 'ves', picks: [{ caseId: 'k1', code: 'x' }], cases, invoices: [], schedules: {} }).code, 'IME_NO_SCHEDULE');
  const schedules = { ves: ime.normalizeSchedule('ves', { rates: [{ label: 'General medical', rate: '350' }] }).value };
  assert.equal(schedules.ves.rates[0].rateCents, 35000);
  const r = ime.buildInvoice({ entity: 'ves', picks: [{ caseId: 'k1', code: 'general_medical' }], cases, invoices: [], schedules });
  assert.equal(r.value.totalCents, 35000);
  const live = [{ status: 'sent', lines: [{ caseId: 'k1' }] }];
  assert.equal(ime.buildInvoice({ entity: 'ves', picks: [{ caseId: 'k1', code: 'general_medical' }], cases, invoices: live, schedules }).code, 'IME_NOT_BILLABLE');
  assert.equal(ime.unbilled(cases, [{ status: 'void', lines: [{ caseId: 'k1' }] }], schedules).length, 1);
  assert.equal(ime.buildInvoice({ entity: 'lsgs', picks: [{ caseId: 'k1', code: 'general_medical' }], cases, invoices: [], schedules: { ...schedules, lsgs: schedules.ves } }).code, 'IME_WRONG_ENTITY');
  assert.equal(ime.transition({ status: 'sent' }, 'paid', { at: 'x', by: 'y' }).code, 'IME_PAYMENT_REFERENCE');
});

// ── wiring into My GFC, not beside it ────────────────────────────────────────────
test('pay setup lives in My GFC\'s Hours & Pay, and stubs land in the store My GFC already lists', () => {
  const g = read('public/my-gfc.js');
  assert.match(g, /window\.MyPay && <Section id="mg-pay" title="Pay Setup"/);
  assert.match(g, /<window\.MyPay\.ContractorInvoices Section=\{Section\} \/>/);
  for (const page of ['public/my.html', 'public/caregiver.html']) {
    const h = fs.readFileSync(path.join(ROOT, page), 'utf8');
    assert.ok(h.indexOf('src="/my-pay.js"') > 0 && h.indexOf('src="/my-pay.js"') < h.indexOf('src="/my-gfc.js"'), `${page} loads my-pay.js before my-gfc.js`);
  }
  const r = read('routes/payroll.js');
  assert.match(r, /const PAYSTUBS = 'staff_paystubs';/, 'one stub store, shared with routes/staffPortal.js');
  assert.match(r, /req\.get\('X-GFC-Payroll-Key'\)/, 'the Apps Script\'s header');
  assert.match(r, /env\.PAYROLL_INGEST_KEY/, 'and its key: one secret');
  const notice = r.slice(r.indexOf("queueNotification('paystub_ready'"), r.indexOf("relatedEntityType: 'paystub'"));
  assert.ok(notice.length > 50, 'the stub notice was found');
  assert.doesNotMatch(notice, /usd\(|Cents|gross|\.net/, 'the stub email carries no amount');
});

// ── the routes, through a real router ──────────────────────────────────────────
function harness(user, store = new Map(), extraUsers = []) {
  const db = { get: async (k) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null), set: async (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); } };
  const acts = [];
  const users = [{ id: 'own', role: 'admin', name: 'Owner', email: 'o@x' }, { id: 'cg1', role: 'vendor', licenseLevel: 'pca', name: 'Pat Care', email: 'p@x', payRate: 18 },
    { id: 'cg2', role: 'vendor', licenseLevel: 'pca', name: 'Sam Aide', email: 's@x', payRate: 20 },
    { id: 'st1', role: 'user', name: 'Dee Examiner', email: 'd@x', employmentType: '1099' }, ...extraUsers];
  const routes = require('../routes/payroll')({
    db, env: ENV, payrollKey: 'k'.repeat(40), logActivity: async (...a) => acts.push(a), getUsers: async () => users,
    authenticateToken: (req, res, next) => { req.user = users.find(u => u.id === user); next(); },
    requireAdmin: (req, res, next) => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'no' })),
    uuidv4: (() => { let n = 0; return () => `id${++n}`; })(), accountTypeOf: (u) => (u.role === 'admin' ? 'admin' : 'caregiver'), localDate: ld,
    resolvePayRate: (u) => ({ rate: u && u.payRate, source: 'base' }), queueNotification: async () => {}, hashIp: () => 'h',
    pdf: require('../pdf-generator'), drive: { uploadStaffDocumentFile: async () => ({ fileId: 'drv1' }), uploadPayStubFile: async () => ({ fileId: 'drv1' }) }, roleFolderFor: () => 'F', personFolderName: (n) => n, getAppBaseUrl: async () => 'https://app'
  });
  const app = express(); app.use(express.json()); app.use(routes);
  return { app, store, acts };
}
const req = async (app, method, url, body, headers) => {
  const srv = app.listen(0); const port = srv.address().port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(headers || {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  } finally { srv.close(); }
};

test('a person\'s SSN and bank numbers are sealed in the store and never come back', async () => {
  const { app, store } = harness('cg1');
  let r = await req(app, 'PUT', '/api/my/pay-setup/ssn', { ssn: '123-45-6789' });
  assert.equal(r.status, 200); assert.equal(r.body.profile.ssnLast4, '6789');
  r = await req(app, 'PUT', '/api/my/pay-setup/pay-method', { method: 'direct_deposit', routing: '021000021', account: '987654321', accountType: 'checking', bankName: 'PNC' });
  assert.equal(r.status, 200);
  const raw = JSON.stringify(store.get('payroll_profiles'));
  for (const s of ['123456789', '021000021', '987654321']) { assert.ok(!raw.includes(s), `${s} stored in the clear`); assert.ok(!JSON.stringify(r.body).includes(s)); }
  r = await req(app, 'PUT', '/api/my/pay-setup/pay-method', { method: 'direct_deposit', routing: '021000022', account: '1', accountType: 'checking' });
  assert.equal(r.body.code, 'BANK_ROUTING');
});

test('only the owner reveals a number, and every reveal is logged without the value', async () => {
  const { app, store, acts } = harness('cg1');
  await req(app, 'PUT', '/api/my/pay-setup/ssn', { ssn: '123456789' });
  assert.equal((await req(app, 'POST', '/api/payroll/admin/people/cg1/reveal', { field: 'ssn' })).status, 403);
  const own = harness('own', store);
  const r = await req(own.app, 'POST', '/api/payroll/admin/people/cg1/reveal', { field: 'ssn' });
  assert.equal(r.body.value, '123456789');
  const logged = JSON.stringify(own.acts.filter(a => a[2] === 'payroll_secret_revealed'));
  assert.ok(logged.includes('"field":"ssn"') && !logged.includes('123456789'));
  assert.ok(!JSON.stringify(acts).includes('123456789'));
});

test('a draft needs approved tables; approval refuses missing paperwork, then locks hours; each stub is written into My GFC\'s store when its payment is marked paid', async () => {
  const store = new Map();
  const { app } = harness('own', store);
  store.set('time_logs', [log('a', '2026-11-02', 480), { ...log('z', '2026-11-03', 240), caregiver_id: 'cg2' }]);
  store.set('payroll_settings', { frequency: 'biweekly', anchor: '2026-01-05', payDateOffsetDays: 5, gaSutaRatePct: 2.7 });
  let r = await req(app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' });
  assert.equal(r.body.code, 'PAYROLL_NO_TABLES', 'staged tables pay nothing');
  store.set('payroll_tax_tables', T.seedRows([], { uuid: () => Math.random().toString(36), at: 'x' }).map(t => ({ ...t, status: 'active', approvedAt: 'x' })));
  r = await req(app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' });
  assert.equal(r.status, 200);
  const runId = r.body.run.id;
  assert.ok(r.body.run.blocked.find(b => b.userId === 'cg1'));
  r = await req(app, 'POST', `/api/payroll/admin/runs/${runId}/approve`);
  assert.equal(r.body.code, 'RUN_BLOCKED');
  store.set('payroll_profiles', { cg1: cgProfile, cg2: { ...cgProfile, userId: 'cg2' } });
  // Unapproved timesheets warn, and the Super Admin gives a reason to go ahead
  // (owner, 2026-11-13): hours worked are still paid on payday.
  r = await req(app, 'POST', `/api/payroll/admin/runs/${runId}/approve`);
  assert.equal(r.body.code, 'RUN_TIMESHEETS_UNAPPROVED');
  assert.ok(r.body.unapproved.length >= 1);
  r = await req(app, 'POST', `/api/payroll/admin/runs/${runId}/approve`, { timesheetReason: 'Paying as clocked; reviewed by phone.' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.run.timesheetOverride.reason, 'Paying as clocked; reviewed by phone.');
  assert.equal(store.get('time_logs')[0].payroll_run_id, runId, 'the paid hours lock');
  assert.equal((store.get('staff_paystubs') || []).length, 0, 'approval issues no stub: it waits for the payment and its receipt');
  r = await req(app, 'POST', `/api/payroll/admin/runs/${runId}/adjustments`, { userId: 'cg1', type: 'bonus', amount: '50', note: 'x' });
  assert.equal(r.body.code, 'RUN_LOCKED');
  // Paid only when every worker has a confirmation.
  r = await req(app, 'POST', `/api/payroll/admin/runs/${runId}/payments/cg1`, {});
  assert.equal(r.body.code, 'PAYMENT_CONFIRMATION');
  r = await req(app, 'POST', `/api/payroll/admin/runs/${runId}/payments/cg1`, { confirmation: 'PNC-1' });
  assert.equal(r.body.run.status, 'approved', 'one of two confirmed is not paid');
  const stub = store.get('staff_paystubs')[0];
  assert.deepEqual([stub.userId, stub.reference, stub.driveFileId, stub.source, stub.final], ['cg1', `run:${runId}`, 'drv1', 'app', true], 'marking paid issues that person\'s stub');
  assert.equal(store.get('staff_paystubs').length, 1, 'only the person marked paid');
  r = await req(app, 'POST', `/api/payroll/admin/runs/${runId}/payments/cg2`, { confirmation: 'PNC-2' });
  assert.equal(r.body.run.status, 'paid');
});

test('the automations take the Apps Script\'s key and only draft', async () => {
  const { app } = harness('own');
  assert.equal((await req(app, 'POST', '/api/payroll/automation/missing-time', {})).status, 401);
  assert.equal((await req(app, 'POST', '/api/payroll/automation/missing-time', {}, { 'X-GFC-Payroll-Key': 'k'.repeat(40) })).status, 200);
  assert.equal((await req(app, 'POST', '/api/payroll/automation/approve-run', {}, { 'X-GFC-Payroll-Key': 'k'.repeat(40) })).status, 404, 'there is no approve job');
  const src = read('routes/payroll.js');
  const jobs = src.slice(src.indexOf('const automationJobs = {'), src.indexOf('return router;'));
  assert.doesNotMatch(jobs, /status: 'approved'|status = 'active'|'paid'/, 'no job approves, activates or pays');
});

test('a contractor invoice number is never reused, and a non-contractor cannot invoice', async () => {
  const store = new Map();
  const { app } = harness('cg1', store);
  const st = harness('st1', store);
  const body = { invoiceNo: 'A-1', periodStart: '2026-11-01', periodEnd: '2026-11-14', lines: [{ serviceDate: '2026-11-02', description: 'Exam', unit: 'exam', qty: 1, rate: '300' }] };
  assert.equal((await req(app, 'POST', '/api/my/contractor-invoices', body)).body.code, 'CI_NOT_CONTRACTOR');
  // A caregiver stays W-2 even if a stored profile says 1099.
  store.set('payroll_profiles', { cg1: { ...cgProfile, workerType: '1099' } });
  assert.equal((await req(app, 'POST', '/api/my/contractor-invoices', body)).body.code, 'CI_NOT_CONTRACTOR');
  // 1099 comes from the user record (User Management), with no payroll profile saved.
  assert.equal((await req(st.app, 'POST', '/api/my/contractor-invoices', body)).body.invoice.totalCents, 30000);
  assert.equal((await req(st.app, 'POST', '/api/my/contractor-invoices', body)).body.code, 'CI_NUMBER_USED');
});

test('a paid time log is locked against edits', () => {
  assert.match(read('routes/scheduling.js'), /if \(log\.payroll_run_id\) \{\n\s+return \{ error: \{ status: 409,[^\n]*code: 'TIME_LOG_PAYROLL_LOCKED' \} \};/);
});

test('W-2 staff time on the shared clock is paid at their payroll rate; a salaried person\'s is not paid twice', () => {
  const staffLog = (id, uid) => ({ id, caregiver_id: uid, client_id: null, shift_id: null, kind: 'staff', clock_in_at: '2026-11-03T13:00:00Z', clock_out_at: '2026-11-03T21:00:00Z', total_minutes: 480 });
  const profilesById = new Map([['rn1', { userId: 'rn1', workerType: 'W2', payType: 'hourly', hourlyRateCents: 4000 }], ['ad1', { userId: 'ad1', workerType: 'W2', payType: 'salary', salaryAnnualCents: 5200000 }]]);
  const g = engine.gatherItems({ period, users: [{ id: 'rn1' }, { id: 'ad1' }], profilesById, timeLogs: [staffLog('s1', 'rn1'), staffLog('s2', 'ad1')], shifts: [], visitTimings: [], imeCases: [],
    paidRefs: new Set(), localDate: ld, resolvePayRate: () => { throw new Error('a staff row never uses the caregiver rate'); } });
  assert.deepEqual(g.byUser.get('rn1').map(i => [i.ref, i.minutes, i.rateCents, i.source]), [['log:s1', 480, 4000, 'Staff time']]);
  assert.equal(g.byUser.get('ad1'), undefined);
});

test('W-2 or 1099 has one home: the user record wins over the payroll profile, and the payroll page cannot contradict it', async () => {
  assert.equal(pp.withEmploymentType({ workerType: 'W2' }, { employmentType: 'HYBRID' }).workerType, 'HYBRID');
  assert.equal(pp.withEmploymentType({ workerType: '1099' }, {}).workerType, '1099', 'unset on the user: the profile is the fallback');
  assert.equal(pp.withEmploymentType({ workerType: '1099', isCaregiver: true }, { employmentType: '1099' }).workerType, 'W2');
  const { app } = harness('own');
  let r = await req(app, 'PUT', '/api/payroll/admin/people/st1', { workerType: 'W2' });
  assert.equal(r.body.code, 'EMPLOYMENT_TYPE_ON_USER');
  r = await req(app, 'PUT', '/api/payroll/admin/people/st1', { hourlyRate: '50' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.profile.workerType, '1099');
});

test('there is one staff clock (main\'s): payroll adds no clock of its own', () => {
  const src = read('routes/payroll.js') + read('public/my-pay.js') + read('payrollEngine.js');
  assert.doesNotMatch(src, /staff_time_entries|\/api\/my\/clock|staffEntries/);
});

// ---------------------------------------------------------------------------
// TWO PAY SCHEDULES (owner, 2026-11-09): caregivers weekly, everyone else
// every two weeks, each with its own runs.
// ---------------------------------------------------------------------------
test('two pay schedules: caregivers weekly, everyone else every two weeks, and old settings read as the staff schedule', () => {
  const legacy = { frequency: 'biweekly', anchor: '2026-01-05', payDateOffsetDays: 5 };
  assert.deepEqual(tax.scheduleSettings(legacy, 'staff'), { frequency: 'biweekly', anchor: '2026-01-05', payDateOffsetDays: 5 });
  assert.equal(tax.scheduleSettings(legacy, 'caregivers').frequency, 'weekly');
  const cgP = tax.periodFor('2026-11-04', legacy, 'caregivers');
  assert.deepEqual([cgP.start, cgP.end, cgP.perYear, cgP.schedule], ['2026-11-02', '2026-11-08', 52, 'caregivers']);
  const stP = tax.periodFor('2026-11-04', legacy, 'staff');
  assert.deepEqual([stP.start, stP.end, stP.perYear, stP.schedule], ['2026-10-26', '2026-11-08', 26, 'staff']);
  // Each schedule is validated on its own and says which one is wrong.
  const bad = tax.normalizeSettings({ schedules: { caregivers: { anchor: '2026-11-04' } } }, legacy);
  assert.equal(bad.code, 'PAY_ANCHOR'); assert.match(bad.error, /^Caregivers/);
  assert.equal(tax.normalizeSettings({ schedules: { nurses: {} } }, legacy).code, 'PAY_SCHEDULE');
  const ok = tax.normalizeSettings({ schedules: { caregivers: { payDateOffsetDays: 3 } } }, legacy).value;
  assert.equal(ok.schedules.caregivers.payDateOffsetDays, 3);
  assert.equal(ok.schedules.staff.frequency, 'biweekly', 'the untouched schedule keeps its values');
  assert.equal(tax.periodFor('2026-11-04', ok, 'caregivers').payDate, '2026-11-11', 'a saved schedule is the one used');
  // Who is on which: a caregiver weekly, anyone else biweekly, the owner can move a person.
  assert.equal(pp.scheduleFor(pp.defaultProfile(cgUser)), 'caregivers');
  assert.equal(pp.scheduleFor(pp.defaultProfile({ id: 'n1', role: 'user' })), 'staff');
  assert.equal(pp.scheduleFor({ ...pp.defaultProfile(cgUser), paySchedule: 'staff' }), 'staff');
  assert.equal(pp.normalizePaySetup({ paySchedule: 'monthly' }).code, 'PAY_SCHEDULE');
  assert.equal(pp.normalizePaySetup({ paySchedule: '' }).value.paySchedule, null);
});

test('a run pays only the people on its schedule, and the weekly run divides by 52', async () => {
  const store = new Map();
  const { app } = harness('own', store);
  const staffLog = { id: 'sx', caregiver_id: 'nx', client_id: null, shift_id: null, kind: 'staff', clock_in_at: '2026-11-03T13:00:00Z', clock_out_at: '2026-11-03T21:00:00Z', total_minutes: 480 };
  store.set('time_logs', [log('a', '2026-11-02', 480), staffLog]);
  store.set('payroll_settings', { frequency: 'biweekly', anchor: '2026-01-05', payDateOffsetDays: 5, gaSutaRatePct: 2.7 });
  store.set('payroll_tax_tables', T.seedRows([], { uuid: () => Math.random().toString(36), at: 'x' }).map(t => ({ ...t, status: 'active', approvedAt: 'x' })));
  store.set('payroll_profiles', { cg1: cgProfile });
  assert.equal((await req(app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02' })).body.code, 'RUN_SCHEDULE', 'a run names its schedule');
  let r = await req(app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.run.schedule, r.body.run.perYear, r.body.run.period.end], ['caregivers', 52, '2026-11-08']);
  assert.deepEqual(r.body.run.workers.map(w => w.userId), ['cg1']);
  const cgRunId = r.body.run.id;
  // The staff run for the overlapping period is its own run, not the caregiver one rebuilt.
  r = await req(app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'staff' });
  assert.notEqual(r.body.run.id, cgRunId);
  assert.ok(!r.body.run.workers.some(w => w.userId === 'cg1'), 'a caregiver is never in the staff run');
  // Moving the caregiver to the staff schedule moves them.
  store.set('payroll_profiles', { cg1: { ...cgProfile, paySchedule: 'staff' } });
  r = await req(app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'staff' });
  assert.deepEqual([r.body.run.workers.map(w => w.userId), r.body.run.perYear], [['cg1'], 26]);
  // Both schedules can start a period on the same Monday; they are still two runs.
  const a = await req(app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-10-26', schedule: 'caregivers' });
  const b = await req(app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-10-26', schedule: 'staff' });
  assert.equal(a.body.run.period.start, b.body.run.period.start);
  assert.notEqual(a.body.run.id, b.body.run.id, 'same start date, different schedules, different runs');
  const ov = (await req(app, 'GET', '/api/payroll/admin/overview')).body;
  assert.deepEqual(ov.schedules.map(s => [s.key, s.frequency]), [['caregivers', 'weekly'], ['staff', 'biweekly']]);
});

test('period close drafts each schedule on its own and skips one with nobody to pay', async () => {
  const src = read('routes/payroll.js');
  const job = src.slice(src.indexOf("'period-close': async"), src.indexOf("'missing-time': async"));
  assert.match(job, /for \(const schedule of Object\.keys\(tax\.PAY_SCHEDULES\)\)/);
  assert.match(job, /close:\$\{schedule\}:\$\{period\.start\}/, 'one owner notice per schedule and period');
  assert.match(job, /!existing && !d\.run\.workers\.length/);
});

test('Pay Setup lists pay and tax paperwork only, grouped, and hiring paperwork is not repeated there', async () => {
  const rows = pp.checklist({ ...pp.defaultProfile(cgUser) });
  assert.deepEqual(rows.map(r => r.key), ['taxaddress', 'ssn', 'w4', 'g4', 'i9', 'pay', 'edelivery'], 'name, address and SSN first: every form is filled from them');
  assert.ok(rows.every(r => r.group === 'tax' || r.group === 'paid'));
  assert.ok(!rows.some(r => /offer|handbook/i.test(r.key + r.label)), 'the offer letter and handbook belong to onboarding');
  const { app } = harness('cg1');
  assert.equal((await req(app, 'PUT', '/api/my/pay-setup/offer', { signatureName: 'Pat Care', agree: true })).status >= 400, true, 'and the form is gone from Pay Setup');
  const page = read('public/my-pay.js');
  assert.ok(!/offer: 'offer'|handbook: 'handbook'/.test(page));
  assert.match(page, /'Tax forms' : 'Getting paid'/);
});

test('the run register CSV is the run: each line from the run, and its TOTAL row equals the run\'s totals', async () => {
  const store = new Map();
  const { app } = harness('own', store);
  store.set('time_logs', [log('a', '2026-11-02', 480), { ...log('z', '2026-11-03', 600), caregiver_id: 'cg2' }]);
  store.set('payroll_settings', { frequency: 'biweekly', anchor: '2026-01-05', payDateOffsetDays: 5, gaSutaRatePct: 2.7 });
  store.set('payroll_tax_tables', T.seedRows([], { uuid: () => Math.random().toString(36), at: 'x' }).map(t => ({ ...t, status: 'active', approvedAt: 'x' })));
  store.set('payroll_profiles', { cg1: cgProfile, cg2: { ...cgProfile, userId: 'cg2' } });
  const runId = (await req(app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' })).body.run.id;
  await req(app, 'POST', `/api/payroll/admin/runs/${runId}/approve`);
  const run = store.get('payroll_runs').find(r => r.id === runId);
  const srv = app.listen(0);
  let text;
  try { text = await (await fetch(`http://127.0.0.1:${srv.address().port}/api/payroll/admin/runs/${runId}/register.csv`)).text(); } finally { srv.close(); }
  const rowsOut = text.trim().split('\r\n').map(l => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map(c => c.replace(/,$/, '').replace(/^"|"$/g, '')));
  const head = rowsOut[0], body = rowsOut.slice(1, -1), total = rowsOut[rowsOut.length - 1];
  const col = (name) => head.indexOf(name);
  assert.equal(body.length, run.workers.length);
  for (const name of ['Gross', 'Net Pay', 'Federal Income Tax', 'Social Security', 'Medicare', 'State Income Tax']) {
    const sum = body.reduce((t, r) => t + Math.round(Number(r[col(name)]) * 100), 0);
    assert.equal(Math.round(Number(total[col(name)]) * 100), sum, `${name}: the lines add up to the total`);
  }
  assert.equal(total[col('Gross')], (run.totals.grossCents / 100).toFixed(2));
  assert.equal(total[col('Net Pay')], (run.totals.netCents / 100).toFixed(2));
  const pat = body.find(r => r[0] === 'Pat Care');
  assert.equal(pat[col('Regular Hours')], '8.00');
  assert.ok(!/\b\d{9}\b/.test(text), 'no SSN or account number');
});

test('the owner sets each schedule\'s first Monday on Settings, and a non-Monday is refused', async () => {
  const store = new Map();
  const { app } = harness('own', store);
  store.set('payroll_settings', { frequency: 'biweekly', anchor: '2026-01-05', payDateOffsetDays: 5 });
  let r = await req(app, 'PUT', '/api/payroll/admin/settings', { schedules: { staff: { anchor: '2026-01-14' } } });
  assert.equal(r.body.code, 'PAY_ANCHOR');
  r = await req(app, 'PUT', '/api/payroll/admin/settings', { schedules: { staff: { frequency: 'biweekly', anchor: '2026-01-12' } } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(tax.periodFor('2026-11-04', r.body.settings, 'staff').start, '2026-11-02', 'the biweekly weeks moved by one');
  assert.equal(tax.scheduleSettings(r.body.settings, 'caregivers').anchor, '2026-01-05', 'the other schedule is untouched');
  const page = read('public/payroll.html');
  assert.match(page, /First Monday of a pay period<input type="date"/);
  assert.match(page, /v\.anchor && v\.anchor !== was\.anchor \? \{ anchor: v\.anchor \}/, 'an unchanged date is not sent, so a frequency change still starts at the next period');
});

// An I-9 already on file from Gusto or paper (owner, 2026-11-13): the
// employee does not fill it in again, and the copy must be on their record.
test('an I-9 on file from before counts as complete; the copy must be filed first', () => {
  const pp = require('../payrollProfiles');
  const base = { ...pp.defaultProfile({ id: 'x', role: 'user' }), w4: {}, g4: {}, ssn: { last4: '1' }, payMethod: { method: 'check' } };
  assert.ok(pp.missingForPay(base).includes('I-9 Section 1 (theirs)'));
  assert.equal(pp.normalizeI9OnFile({ firstDay: '2025-03-03' }, { at: 'now', by: 'A' }).code, 'I9_COPY_NOT_FILED');
  assert.equal(pp.normalizeI9OnFile({ copyFiled: true }, { at: 'now', by: 'A' }).code, 'I9_FIRST_DAY');
  const n = pp.normalizeI9OnFile({ firstDay: '2025-03-03', copyFiled: true, source: 'gusto' }, { at: 'now', by: 'A' });
  const p = { ...base, i9: { onFile: n.value } };
  assert.ok(!pp.missingForPay(p).some(m => /I-9/.test(m)), 'no I-9 left to do');
  const row = pp.checklist(p).find(r => r.key === 'i9');
  assert.equal(row.done, true); assert.equal(row.locked, true);
  assert.match(row.note, /Already on file/);
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'routes', 'payroll.js'), 'utf8');
  assert.match(src, /router\.put\('\/api\/payroll\/admin\/people\/:userId\/i9-on-file', authenticateToken, requirePayrollRunner,/);
});

// Timesheets before payroll (owner, 2026-11-13): the employee confirms or
// flags, the Super Admin approves or sends back, an approval is tied to the
// hours as they were, and approving payroll with unapproved ones needs a reason.
test('timesheets: confirm or flag, approve or send back, and an approval goes stale when hours change', async (t) => {
  // My timesheets lists this period and the two before it, so pin the clock
  // inside the week these fixtures use; on the real date the week ages out.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-10T15:00:00Z') });
  const store = new Map();
  store.set('time_logs', [log('a', '2026-11-02', 480), log('b', '2026-11-03', 300)]);
  store.set('payroll_settings', { gaSutaRatePct: 2.7, schedules: { caregivers: { frequency: 'weekly', anchor: '2026-11-02', payDateOffsetDays: 5 } } });
  store.set('payroll_profiles', { cg1: cgProfile });
  const me = harness('cg1', store); const own = harness('own', store);
  let r = await req(me.app, 'GET', '/api/my/timesheets');
  assert.equal(r.status, 200); assert.equal(r.body.employee, true);
  const nov2 = r.body.timesheets.find(t => t.period.start === '2026-11-02');
  assert.ok(nov2, 'the week of Nov 2 is listed');
  assert.equal(nov2.totals.minutes, 780); assert.equal(nov2.lines.length, 2);
  assert.equal(nov2.status.office, 'waiting');
  r = await req(me.app, 'POST', '/api/my/timesheets/caregivers/2026-11-02', { status: 'flagged' });
  assert.equal(r.body.code, 'TIMESHEET_NOTE_REQUIRED', 'a flag says what is wrong');
  r = await req(me.app, 'POST', '/api/my/timesheets/caregivers/2026-11-02', { status: 'confirmed' });
  assert.equal(r.status, 200); assert.equal(r.body.timesheet.status.employee, 'confirmed');
  r = await req(me.app, 'POST', '/api/payroll/admin/timesheets/decide', { schedule: 'caregivers', periodStart: '2026-11-02', userId: 'cg1', decision: 'approve' });
  assert.equal(r.status, 403, 'a caregiver does not decide timesheets');
  r = await req(own.app, 'POST', '/api/payroll/admin/timesheets/decide', { schedule: 'caregivers', periodStart: '2026-11-02', userId: 'cg1', decision: 'send_back' });
  assert.equal(r.body.code, 'TIMESHEET_NOTE_REQUIRED', 'a send-back says what to correct');
  r = await req(own.app, 'POST', '/api/payroll/admin/timesheets/decide', { schedule: 'caregivers', periodStart: '2026-11-02', userId: 'cg1', decision: 'approve' });
  assert.equal(r.status, 200); assert.equal(r.body.timesheet.status.office, 'approved');
  r = await req(own.app, 'GET', '/api/payroll/admin/timesheets?schedule=caregivers&date=2026-11-04');
  assert.equal(r.body.timesheets.find(t => t.userId === 'cg1').status.approved, true);
  // A corrected log after approval: the approval no longer matches.
  const logs = store.get('time_logs'); logs[1].total_minutes = 360; store.set('time_logs', logs);
  r = await req(own.app, 'GET', '/api/payroll/admin/timesheets?schedule=caregivers&date=2026-11-04');
  assert.equal(r.body.timesheets.find(t => t.userId === 'cg1').status.office, 'changed');
  // The draft names it; approving then needs a reason.
  store.set('payroll_tax_tables', T.seedRows([], { uuid: () => Math.random().toString(36), at: 'x' }).map(t => ({ ...t, status: 'active', approvedAt: 'x' })));
  r = await req(own.app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' });
  assert.deepEqual(r.body.run.unapprovedTimesheets.map(x => x.userId), ['cg1']);
  // Re-approve the corrected hours: no reason needed.
  await req(own.app, 'POST', '/api/payroll/admin/timesheets/decide', { schedule: 'caregivers', periodStart: '2026-11-02', userId: 'cg1', decision: 'approve' });
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${r.body.run.id}/approve`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.run.timesheetOverride, null);
  r = await req(me.app, 'POST', '/api/my/timesheets/caregivers/2026-11-02', { status: 'confirmed' });
  assert.equal(r.body.code, 'TIMESHEET_PAID', 'a paid period is closed');
});

// P2P (owner, 2026-11-13): the Super Admin picks how a payroll is sent, direct
// deposit or P2P from GFC's Cash App. Employees never pick Cash App.
test('P2P: the Super Admin chooses it per run, it needs no bank details, and the stub says so', async () => {
  assert.ok(!pp.PAY_METHODS.includes('cashapp'), 'an employee cannot choose Cash App');
  const store = new Map();
  store.set('time_logs', [log('a', '2026-11-02', 480)]);
  store.set('payroll_settings', { gaSutaRatePct: 2.7, schedules: { caregivers: { frequency: 'weekly', anchor: '2026-11-02', payDateOffsetDays: 5 } } });
  const noBank = { ...cgProfile }; delete noBank.payMethod;
  store.set('payroll_profiles', { cg1: noBank });
  store.set('payroll_tax_tables', T.seedRows([], { uuid: () => Math.random().toString(36), at: 'x' }).map(t => ({ ...t, status: 'active', approvedAt: 'x' })));
  const me = harness('cg1', store); const own = harness('own', store);
  let r = await req(me.app, 'PUT', '/api/my/pay-setup/pay-method', { method: 'cashapp', cashtag: 'PatCare' });
  assert.equal(r.body.code, 'PAY_METHOD');
  r = await req(own.app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' });
  const id = r.body.run.id;
  assert.ok(r.body.run.workers[0].missing.some(m => /How they are paid/.test(m)), "direct deposit needs a pay method");
  r = await req(me.app, 'PUT', `/api/payroll/admin/runs/${id}/channel`, { default: 'p2p' });
  assert.equal(r.status, 403, 'only the Super Admin chooses');
  r = await req(own.app, 'PUT', `/api/payroll/admin/runs/${id}/channel`, { default: 'zelle' });
  assert.equal(r.status, 400);
  r = await req(own.app, 'PUT', `/api/payroll/admin/runs/${id}/channel`, { default: 'p2p' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const w = r.body.run.workers[0];
  assert.equal(w.channel, 'p2p');
  assert.ok(!w.missing.some(m => /How they are paid/.test(m)), 'P2P needs no bank details');
  r = await req(own.app, 'PUT', '/api/payroll/admin/settings', { p2pAccount: 'bad tag' });
  assert.equal(r.body.code, 'P2P_ACCOUNT');
  const stub = await require('../pdf-generator').generatePayStubPDF({
    run: { period: { start: '2026-11-02', end: '2026-11-08', payDate: '2026-11-13' }, id: 'r1' },
    worker: { userId: 'cg1', name: 'Pat Care', earnings: [{ code: 'regular', label: 'Regular', minutes: 480, rateCents: 1800, amountCents: 14400 }], pay: { grossCents: 14400, netCents: 13000, taxes: { federal: 0, socialSecurity: 893, medicare: 209, georgia: 298 }, deductions: [] } },
    ytd: { grossCents: 14400, netCents: 13000, taxes: {} }, payMethod: 'p2p', p2pAccount: '$GodwinsFamilyCare', workState: 'GA'
  });
  const { execFileSync } = require('child_process');
  const f = require('path').join(require('os').tmpdir(), `stub-${process.pid}.pdf`); require('fs').writeFileSync(f, stub);
  let text = ''; try { text = execFileSync('pdftotext', [f, '-']).toString(); } catch (e) { text = stub.toString('latin1'); }
  assert.match(text, /P2P by Cash App from \$GodwinsFamilyCare/);
});

// Timesheets show each shift's clock times and any change waiting on the Super
// Admin (owner, 2026-11-13). A manager or care coordinator sees Timesheets
// only, edits by request, and reaches no other payroll figure.
test('timesheets: each line carries its times and pending change; managers see timesheets only', async (t) => {
  // My timesheets lists this period and the two before it, so pin the clock
  // inside the week these fixtures use; on the real date the week ages out.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-10T15:00:00Z') });
  const store = new Map();
  store.set('time_logs', [log('a', '2026-11-02', 480), { ...log('b', '2026-11-03', 300), payroll_run_id: null, edited: true, edit_reason: 'Forgot to clock out', edited_by_name: 'Owner' }]);
  store.set('time_log_adjustment_requests', [{ id: 'q1', time_log_id: 'a', status: 'pending', requested_clock_in: '2026-11-02T14:00:00Z', requested_clock_out: '2026-11-02T21:00:00Z', reason: 'Left at 4', requested_by_name: 'Pat Care', requested_by_role: 'self', requested_at: 'x' }]);
  store.set('payroll_settings', { gaSutaRatePct: 2.7, schedules: { caregivers: { frequency: 'weekly', anchor: '2026-11-02', payDateOffsetDays: 5 } } });
  store.set('payroll_profiles', { cg1: cgProfile });
  const MGR = { id: 'mgr', role: 'user', isManager: true, accountType: 'manager', name: 'Mary Manager', email: 'm@x' };
  const own = harness('own', store, [MGR]); const mgr = harness('mgr', store, [MGR]); const me = harness('cg1', store, [MGR]);
  let r = await req(own.app, 'GET', '/api/payroll/admin/timesheets?schedule=caregivers&date=2026-11-04');
  assert.equal(r.body.editHours, 'direct');
  const lines = r.body.timesheets.find(t => t.userId === 'cg1').lines;
  const a = lines.find(l => l.ref === 'log:a'), b = lines.find(l => l.ref === 'log:b');
  assert.equal(a.timeLogId, 'a'); assert.equal(a.clockIn, '2026-11-02T14:00:00Z'); assert.equal(a.editable, true);
  assert.deepEqual([a.pendingChange.id, a.pendingChange.self], ['q1', true]);
  assert.deepEqual([b.edited, b.editReason, b.pendingChange], [true, 'Forgot to clock out', null]);
  r = await req(mgr.app, 'GET', '/api/payroll/admin/timesheets?schedule=caregivers&date=2026-11-04');
  assert.equal(r.status, 200); assert.equal(r.body.editHours, 'request');
  assert.equal(r.body.canDecide, true, 'a manager approves or sends back timesheets');
  r = await req(mgr.app, 'POST', '/api/payroll/admin/timesheets/decide', { schedule: 'caregivers', periodStart: '2026-11-02', userId: 'cg1', decision: 'approve' });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.timesheet.office.by, 'Mary Manager');
  r = await req(mgr.app, 'GET', '/api/payroll/admin/overview');
  assert.equal(r.body.timesheetsOnly, true); assert.equal(r.body.people, undefined, 'no pay figures');
  assert.equal((await req(mgr.app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' })).status, 403);
  assert.equal((await req(me.app, 'GET', '/api/payroll/admin/timesheets?schedule=caregivers')).status, 403, 'a caregiver reads their own only');
  r = await req(me.app, 'GET', '/api/my/timesheets');
  assert.ok(r.body.timesheets.find(t => t.period.start === '2026-11-02').lines.find(l => l.ref === 'log:a').pendingChange, 'they see the same request');
  const page = read('public/payroll.html');
  assert.match(page, /if \(mode === 'direct'\) await put\(`\/api\/scheduling\/time-logs\/\$\{enc\(l\.timeLogId\)\}`/);
  assert.match(page, /await post\(`\/api\/scheduling\/time-logs\/\$\{enc\(l\.timeLogId\)\}\/adjustment-requests`/);
  assert.match(read('public/my-pay.js'), /\/api\/my\/time-logs\/\$\{encodeURIComponent\(l\.timeLogId\)\}\/adjustment-requests/);
});

// Taxes entered by hand (owner, 2026-11-14): pay someone whose W-4 is not in
// yet, P2P, with the office's withholding and a reason. Other missing
// paperwork is listed as still owed, not holding pay. The timesheet warning
// is read live, and adding a line keeps the run's P2P choice.
test('taxes entered by hand: paid without a W-4, owed paperwork listed, banner live, P2P kept', async () => {
  const store = new Map();
  store.set('time_logs', [log('a', '2026-11-02', 480), log('b', '2026-11-03', 300)]);
  store.set('payroll_settings', { gaSutaRatePct: 2.7, schedules: { caregivers: { frequency: 'weekly', anchor: '2026-11-02', payDateOffsetDays: 5 } } });
  store.set('payroll_profiles', { cg1: { ...pp.defaultProfile(cgUser) } });
  store.set('payroll_tax_tables', T.seedRows([], { uuid: () => Math.random().toString(36), at: 'x' }).map(t => ({ ...t, status: 'active', approvedAt: 'x' })));
  const own = harness('own', store), me = harness('cg1', store);
  let r = await req(own.app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' });
  const id = r.body.run.id;
  r = await req(own.app, 'PUT', `/api/payroll/admin/runs/${id}/channel`, { default: 'p2p' });
  let w = r.body.run.workers[0];
  assert.equal(w.pay, undefined, 'not figured without a W-4');
  assert.ok(w.missing.includes('W-4') && w.missing.includes('SSN'));
  assert.equal((await req(me.app, 'PUT', `/api/payroll/admin/runs/${id}/manual-taxes/cg1`, { federal: '10', reason: 'x' })).status, 403, 'the Super Admin only');
  assert.equal((await req(own.app, 'PUT', `/api/payroll/admin/runs/${id}/manual-taxes/cg1`, { federal: '10' })).body.code, 'MANUAL_TAX_REASON');
  assert.equal((await req(own.app, 'PUT', `/api/payroll/admin/runs/${id}/manual-taxes/cg1`, { federal: '9999', reason: 'x' })).body.code, 'MANUAL_TAX_TOO_HIGH');
  r = await req(own.app, 'PUT', `/api/payroll/admin/runs/${id}/manual-taxes/cg1`, { federal: '12.50', socialSecurity: '14.51', medicare: '3.39', stateTax: '6.00', reason: 'W-4 not in yet' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  w = r.body.run.workers[0];
  assert.deepEqual([w.pay.taxes.federal, w.pay.taxes.socialSecurity, w.pay.taxes.medicare, w.pay.taxes.georgia], [1250, 1451, 339, 600]);
  assert.equal(w.pay.netCents, w.pay.grossCents - 1250 - 1451 - 339 - 600);
  assert.ok(w.pay.employer.socialSecurity > 0, 'employer taxes still figured');
  assert.deepEqual(w.missing, [], 'nothing holds pay');
  assert.ok(w.paperworkOwed.includes('SSN') && w.paperworkOwed.some(m => /I-9/.test(m)), 'still owed, listed');
  assert.ok(!w.paperworkOwed.includes('W-4'), 'the W-4 is what the hand entry stands in for');
  assert.equal(w.manualTaxes.reason, 'W-4 not in yet');
  // Adding a line keeps P2P and the hand-entered taxes.
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/adjustments`, { userId: 'cg1', type: 'bonus', amount: '20', note: 'Holiday' });
  assert.equal(r.body.run.workers[0].channel, 'p2p'); assert.ok(r.body.run.workers[0].manualTaxes);
  // The timesheet banner reads live: approve it, and the draft stops listing it.
  assert.equal((await req(own.app, 'GET', `/api/payroll/admin/runs/${id}`)).body.run.unapprovedTimesheets.length, 1);
  await req(own.app, 'POST', '/api/payroll/admin/timesheets/decide', { schedule: 'caregivers', periodStart: '2026-11-02', userId: 'cg1', decision: 'approve' });
  assert.equal((await req(own.app, 'GET', `/api/payroll/admin/runs/${id}`)).body.run.unapprovedTimesheets.length, 0);
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/approve`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.run.workers[0].pay.taxes.federal, 1250, 'the approved run keeps the office\'s withholding');
  // Clearing is refused once approved.
  assert.equal((await req(own.app, 'PUT', `/api/payroll/admin/runs/${id}/manual-taxes/cg1`, { clear: true })).body.code, 'RUN_LOCKED');
});

// Pay periods (owner, 2026-11-14): pick a real pay period or set a custom one,
// and a timesheet approved for a week is what that week's payroll pays. The
// screen says whether payroll exists; a payday is not a payment.
test('pay periods: approved hours flow into that period\'s payroll, the screen says it is not paid yet, and custom periods work', async () => {
  const store = new Map();
  store.set('time_logs', [log('a', '2026-11-02', 480), log('b', '2026-11-03', 300)]);
  store.set('payroll_settings', { gaSutaRatePct: 2.7, schedules: { caregivers: { frequency: 'weekly', anchor: '2026-11-02', payDateOffsetDays: 5 } } });
  store.set('payroll_profiles', { cg1: cgProfile });
  store.set('payroll_tax_tables', T.seedRows([], { uuid: () => Math.random().toString(36), at: 'x' }).map(t => ({ ...t, status: 'active', approvedAt: 'x' })));
  const own = harness('own', store);
  let r = await req(own.app, 'POST', '/api/payroll/admin/timesheets/decide', { schedule: 'caregivers', periodStart: '2026-11-02', periodEnd: '2026-11-08', userId: 'cg1', decision: 'approve' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await req(own.app, 'GET', '/api/payroll/admin/timesheets?schedule=caregivers&start=2026-11-02&end=2026-11-08');
  assert.equal(r.status, 200);
  assert.equal(r.body.run, null, 'approving a timesheet is not a payroll, and nothing reads as paid');
  assert.equal(r.body.timesheets.find(t => t.userId === 'cg1').paid, false);
  // The period list: real Monday-to-Sunday weeks, with the payday.
  r = await req(own.app, 'GET', '/api/payroll/admin/overview');
  const cg = r.body.schedules.find(x => x.key === 'caregivers');
  const nov2 = cg.periods.find(p => p.start === '2026-11-02');
  assert.ok(nov2, 'the week of Nov 2 is offered');
  assert.equal(nov2.end, '2026-11-08'); assert.equal(nov2.payDate, '2026-11-13'); assert.equal(nov2.status, null);
  assert.ok(cg.periods.every(p => p.custom || tax.periodFor(p.start, store.get('payroll_settings'), 'caregivers').start === p.start), 'every standard period starts on the schedule');
  // Drafting that week pays the approved hours, with no unapproved warning.
  r = await req(own.app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const w = r.body.run.workers.find(x => x.userId === 'cg1');
  assert.equal(w.earnings.reduce((a, e) => a + (e.minutes || 0), 0), 780, 'the 13 approved hours are on the payroll');
  assert.deepEqual(r.body.run.unapprovedTimesheets, []);
  r = await req(own.app, 'GET', '/api/payroll/admin/timesheets?schedule=caregivers&start=2026-11-02&end=2026-11-08');
  assert.equal(r.body.run.status, 'draft');
  r = await req(own.app, 'GET', '/api/payroll/admin/overview');
  assert.equal(r.body.schedules.find(x => x.key === 'caregivers').periods.find(p => p.start === '2026-11-02').status, 'draft');
  // A custom period: checked, then listed with its run.
  r = await req(own.app, 'POST', '/api/payroll/admin/runs', { schedule: 'caregivers', custom: { start: '2026-10-20', end: '2026-10-29', payDate: '2026-10-28' } });
  assert.equal(r.body.code, 'CUSTOM_PERIOD_PAYDAY');
  r = await req(own.app, 'POST', '/api/payroll/admin/runs', { schedule: 'caregivers', custom: { start: '2026-10-01', end: '2026-11-05', payDate: '2026-11-06' } });
  assert.equal(r.body.code, 'CUSTOM_PERIOD_LENGTH');
  r = await req(own.app, 'POST', '/api/payroll/admin/runs', { schedule: 'caregivers', custom: { start: '2026-10-20', end: '2026-10-29', payDate: '2026-10-31' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.run.period.custom, true); assert.equal(r.body.run.period.frequency, 'weekly');
  r = await req(own.app, 'GET', '/api/payroll/admin/timesheets?schedule=caregivers&start=2026-10-20&end=2026-10-29');
  assert.equal(r.status, 200); assert.equal(r.body.period.custom, true); assert.equal(r.body.run.status, 'draft');
  r = await req(own.app, 'GET', '/api/payroll/admin/timesheets?schedule=caregivers&start=2026-10-21&end=2026-10-29');
  assert.equal(r.status, 404, 'a made-up period is refused');
  r = await req(own.app, 'GET', '/api/payroll/admin/overview');
  assert.ok(r.body.schedules.find(x => x.key === 'caregivers').periods.some(p => p.custom && p.start === '2026-10-20'));
  // The screen never reads a payday as a payment.
  const page = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'payroll.html'), 'utf8');
  assert.doesNotMatch(page, /A date in the pay period/);
  assert.doesNotMatch(page, /· paid \{day\(/);
  assert.match(page, /no payroll yet/);
  // A week paid in Gusto before the app reads as paid there.
  store.set('payroll_runs', [...store.get('payroll_runs'), { id: 'gusto:2026-10-23:2026-10-12:2026-10-18', status: 'paid', source: 'gusto', period: { start: '2026-10-12', end: '2026-10-18', payDate: '2026-10-23' }, workers: [] }]);
  r = await req(own.app, 'GET', '/api/payroll/admin/overview');
  assert.equal(r.body.schedules.find(x => x.key === 'caregivers').periods.find(p => p.start === '2026-10-12').status, 'gusto');
  r = await req(own.app, 'GET', '/api/payroll/admin/timesheets?schedule=caregivers&start=2026-10-12&end=2026-10-18');
  assert.equal(r.body.run.status, 'gusto');
});

// Deleting a draft (owner, 2026-11-14): the Super Admin's alone, drafts only,
// and the morning automation does not draft that period again until someone
// drafts it by hand.
test('a draft can be deleted by the Super Admin; an approved run cannot; the automation does not bring it back', async () => {
  const store = new Map();
  const settings = { gaSutaRatePct: 2.7, schedules: { caregivers: { frequency: 'weekly', anchor: '2026-11-02', payDateOffsetDays: 5 } } };
  // The last ended caregiver week, whatever today is: the period the morning
  // automation drafts.
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const last = tax.periodFor(tax.addDays(tax.periodFor(today, settings, 'caregivers').start, -1), settings, 'caregivers');
  store.set('time_logs', [log('a', last.start, 480)]);
  store.set('payroll_settings', settings);
  store.set('payroll_profiles', { cg1: cgProfile });
  store.set('payroll_tax_tables', T.seedRows([], { uuid: () => Math.random().toString(36), at: 'x' }).map(t => ({ ...t, status: 'active', approvedAt: 'x' })));
  const own = harness('own', store); const me = harness('cg1', store);
  let r = await req(own.app, 'POST', '/api/payroll/admin/runs', { periodStart: last.start, schedule: 'caregivers' });
  const id = r.body.run.id;
  r = await req(me.app, 'DELETE', `/api/payroll/admin/runs/${id}`);
  assert.equal(r.status, 403, 'only the Super Admin deletes a draft');
  r = await req(own.app, 'DELETE', `/api/payroll/admin/runs/${id}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(store.get('payroll_runs').length, 0, 'the draft is gone');
  assert.ok(own.acts.some(a => a[2] === 'payroll_run_draft_deleted'));
  // The morning automation skips the deleted period.
  r = await req(own.app, 'POST', '/api/payroll/automation/period-close', {}, { 'X-GFC-Payroll-Key': 'k'.repeat(40) });
  assert.equal(r.status, 200);
  assert.match(r.body.summary, /caregivers: draft deleted/);
  assert.equal(store.get('payroll_runs').length, 0, 'not drafted again');
  // Drafting it by hand brings it back, for the automation too.
  r = await req(own.app, 'POST', '/api/payroll/admin/runs', { periodStart: last.start, schedule: 'caregivers' });
  assert.equal(r.status, 200);
  assert.equal((store.get('payroll_deleted_drafts') || []).length, 0);
  // An approved run is never deleted.
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${r.body.run.id}/approve`, { timesheetReason: 'test' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await req(own.app, 'DELETE', `/api/payroll/admin/runs/${r.body.run.id}`);
  assert.equal(r.body.code, 'RUN_LOCKED');
  assert.equal(store.get('payroll_runs').length, 1);
});

// Owner report, 2026-11-20: an employee signed her W-4 in Pay Setup after the
// draft was made, and the draft still read her as missing it. A draft is now
// figured again when it is opened, so it shows what Approve will pay.
test('a draft opened after the W-4 is signed shows the W-4, not the snapshot from before', async () => {
  const store = new Map();
  store.set('time_logs', [log('a', '2026-11-02', 480)]);
  store.set('payroll_settings', { gaSutaRatePct: 2.7, schedules: { caregivers: { frequency: 'weekly', anchor: '2026-11-02', payDateOffsetDays: 5 } } });
  const { w4, ...noW4 } = cgProfile;
  store.set('payroll_profiles', { cg1: { ...noW4, w4: null } });
  store.set('payroll_tax_tables', T.seedRows([], { uuid: () => Math.random().toString(36), at: 'x' }).map(t => ({ ...t, status: 'active', approvedAt: 'x' })));
  const own = harness('own', store);
  let r = await req(own.app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' });
  const id = r.body.run.id;
  let w = r.body.run.workers.find(x => x.userId === 'cg1');
  assert.ok(w.missing.includes('W-4') && !w.pay, 'drafted before her W-4');
  // She signs her W-4 in Pay Setup.
  store.set('payroll_profiles', { cg1: cgProfile });
  r = await req(own.app, 'GET', `/api/payroll/admin/runs/${id}`);
  w = r.body.run.workers.find(x => x.userId === 'cg1');
  assert.ok(!w.missing.includes('W-4'), JSON.stringify(w.missing));
  assert.ok(w.pay && w.pay.taxes, 'her withholding is figured');
  assert.ok(!r.body.run.blocked.some(b => b.userId === 'cg1'));
  assert.ok(!store.get('payroll_runs').find(x => x.id === id).workers.find(x => x.userId === 'cg1').missing.includes('W-4'), 'and the saved draft matches, so the run list agrees');
});

test('an approved run nobody has been paid from can be reopened by the Super Admin, with a reason', async () => {
  const store = new Map();
  store.set('time_logs', [log('a', '2026-11-02', 480)]);
  store.set('payroll_settings', { gaSutaRatePct: 2.7, schedules: { caregivers: { frequency: 'weekly', anchor: '2026-11-02', payDateOffsetDays: 5 } } });
  store.set('payroll_profiles', { cg1: cgProfile });
  store.set('payroll_tax_tables', T.seedRows([], { uuid: () => Math.random().toString(36), at: 'x' }).map(t => ({ ...t, status: 'active', approvedAt: 'x' })));
  const own = harness('own', store); const me = harness('cg1', store);
  let r = await req(own.app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' });
  const id = r.body.run.id;
  const figured = r.body.run.workers.find(x => x.userId === 'cg1').pay.taxes;
  // Taxes typed in by hand, $0 federal and state, then approved: the mistake.
  r = await req(own.app, 'PUT', `/api/payroll/admin/runs/${id}/manual-taxes/cg1`, { federal: '0', socialSecurity: '1', medicare: '1', stateTax: '0', reason: 'typed in' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/approve`, { timesheetReason: 'test' });
  assert.equal(r.body.run && r.body.run.status, 'approved', JSON.stringify(r.body).slice(0, 300)); assert.equal(r.body.run.status, 'approved');
  assert.ok(store.get('time_logs')[0].payroll_run_id, 'approval locked the hours');
  assert.equal((await req(me.app, 'POST', `/api/payroll/admin/runs/${id}/reopen`, { reason: 'x' })).status >= 400, true, 'not anyone but the Super Admin');
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/reopen`, {});
  assert.equal(r.body.code, 'RUN_REOPEN_REASON');
  assert.equal(store.get('payroll_runs').find(x => x.id === id).status, 'approved', 'a refusal changes nothing');
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/reopen`, { reason: 'Taxes entered by hand by mistake' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const stored = store.get('payroll_runs').find(x => x.id === id);
  assert.equal(stored.status, 'draft');
  assert.equal(stored.approvedAt, null);
  assert.equal(stored.reopenHistory.length, 1);
  assert.equal(stored.reopenHistory[0].reason, 'Taxes entered by hand by mistake');
  assert.ok(!store.get('time_logs')[0].payroll_run_id, 'the hours unlock');
  assert.equal(r.body.timeLogsUnlocked, 1);
  // Now fixable: clear the hand-entered taxes and approve again from her W-4.
  r = await req(own.app, 'PUT', `/api/payroll/admin/runs/${id}/manual-taxes/cg1`, { clear: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/approve`, { timesheetReason: 'test' });
  assert.equal(r.body.run && r.body.run.status, 'approved', JSON.stringify(r.body).slice(0, 300)); assert.equal(r.body.run.status, 'approved');
  assert.deepEqual(r.body.run.workers.find(x => x.userId === 'cg1').pay.taxes, figured, 'taxes are figured from the W-4 again');
  assert.ok(store.get('time_logs')[0].payroll_run_id, 'and the hours lock again');
  // Once a payment is marked, it stays approved.
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/payments/cg1`, { confirmation: 'PNC123' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/reopen`, { reason: 'again' });
  assert.ok(['RUN_REOPEN_PAYMENTS', 'RUN_REOPEN_PAID'].includes(r.body.code), JSON.stringify(r.body));
  assert.notEqual(store.get('payroll_runs').find(x => x.id === id).status, 'draft');
});

test('a paid run can be voided with a note: it stays on record, stops counting, and its hours can be paid again', async () => {
  const store = new Map();
  store.set('time_logs', [log('a', '2026-11-02', 480)]);
  store.set('payroll_settings', { gaSutaRatePct: 2.7, schedules: { caregivers: { frequency: 'weekly', anchor: '2026-11-02', payDateOffsetDays: 5 } } });
  store.set('payroll_profiles', { cg1: cgProfile });
  store.set('payroll_tax_tables', T.seedRows([], { uuid: () => Math.random().toString(36), at: 'x' }).map(t => ({ ...t, status: 'active', approvedAt: 'x' })));
  const own = harness('own', store); const me = harness('cg1', store);
  let r = await req(own.app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' });
  const id = r.body.run.id;
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/void`, { reason: 'x' });
  assert.equal(r.body.code, 'RUN_VOID_DRAFT', 'a draft is deleted, not voided');
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/approve`, { timesheetReason: 'test' });
  assert.equal(r.body.run && r.body.run.status, 'approved', JSON.stringify(r.body).slice(0, 300));
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/payments/cg1`, { confirmation: 'PNC123' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(store.get('payroll_runs').find(x => x.id === id).status, 'paid');
  assert.equal(engine.ytdFrom(store.get('payroll_runs'), { year: '2026' }).size, 1, 'counts while paid');
  assert.equal((await req(me.app, 'POST', `/api/payroll/admin/runs/${id}/void`, { reason: 'x' })).status >= 400, true, 'Super Admin only');
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/void`, {});
  assert.equal(r.body.code, 'RUN_VOID_REASON');
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/void`, { reason: 'Withholding was entered as $0 by mistake' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const stored = store.get('payroll_runs').find(x => x.id === id);
  assert.equal(stored.status, 'void');
  assert.equal(stored.statusBeforeVoid, 'paid');
  assert.equal(stored.voidReason, 'Withholding was entered as $0 by mistake');
  assert.ok(stored.voidedBy && stored.voidedAt);
  assert.ok(stored.workers.length && stored.payments.cg1, 'the record is kept whole');
  assert.equal(engine.ytdFrom(store.get('payroll_runs'), { year: '2026' }).size, 0, 'a voided run is not year to date');
  assert.ok(!store.get('time_logs')[0].payroll_run_id, 'the hours unlock');
  assert.ok((await req(own.app, 'GET', '/api/payroll/admin/overview')).body.runs.some(x => x.id === id && x.status === 'void' && x.voidReason), 'still on the list, marked void');
  assert.equal((await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/payments/cg1`, { confirmation: 'again' })).body.code, 'RUN_VOIDED');
  assert.equal((await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/void`, { reason: 'again' })).body.code, 'RUN_VOID_ALREADY');
  // The period can be drafted and paid again, and the hours are on it.
  r = await req(own.app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.notEqual(r.body.run.id, id);
  assert.ok(r.body.run.workers.find(x => x.userId === 'cg1' && x.pay), 'her hours are on the new draft');
});

test('overpaid: the stub records the amount sent, prints on demand, and next run takes it back after tax', async () => {
  const store = new Map();
  store.set('time_logs', [log('a', '2026-11-02', 480)]);
  store.set('payroll_settings', { gaSutaRatePct: 2.7, schedules: { caregivers: { frequency: 'weekly', anchor: '2026-11-02', payDateOffsetDays: 5 } } });
  store.set('payroll_profiles', { cg1: cgProfile });
  store.set('payroll_tax_tables', T.seedRows([], { uuid: () => Math.random().toString(36), at: 'x' }).map(t => ({ ...t, status: 'active', approvedAt: 'x' })));
  const own = harness('own', store); const me = harness('cg1', store);
  let r = await req(own.app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-02', schedule: 'caregivers' });
  const id = r.body.run.id;
  const before = r.body.run.workers.find(x => x.userId === 'cg1').pay;
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/approve`, { timesheetReason: 'test' });
  assert.equal(r.body.run.status, 'approved');
  r = await req(own.app, 'GET', `/api/payroll/admin/runs/${id}/stubs/cg1.pdf`);
  assert.equal(r.status, 200, 'an approved run prints before payment too');
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/payments/cg1`, { confirmation: 'PNC9', sentAmount: 'abc' });
  assert.equal(r.body.code, 'PAYMENT_SENT_AMOUNT');
  const sent = before.netCents + 5000;
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id}/payments/cg1`, { confirmation: 'PNC9', sentAmount: (sent / 100).toFixed(2) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(store.get('payroll_runs').find(x => x.id === id).payments.cg1.sentCents, sent);
  assert.equal((await req(me.app, 'GET', `/api/payroll/admin/runs/${id}/stubs/cg1.pdf`)).status >= 400, true, 'admin only');
  r = await req(own.app, 'GET', `/api/payroll/admin/runs/${id}/stubs/cg1.pdf`);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  // The sent-amount note on the stub itself.
  const pdfGen = require('../pdf-generator');
  const paidRun = store.get('payroll_runs').find(x => x.id === id);
  const pw = paidRun.workers.find(x => x.userId === 'cg1');
  const buf = await pdfGen.generatePayStubPDF({ run: paidRun, worker: { ...pw, pay: { ...pw.pay, deductions: [{ code: 'overpayment', label: 'Overpayment recovered (after tax)', amountCents: 5000, note: '' }], deductionsCents: 5000 } }, ytd: null, payment: { confirmation: 'PNC9', at: '2026-11-20T12:00:00Z', sentCents: sent } });
  assert.ok(Buffer.isBuffer(buf) && buf.length > 500);
  // Next run: an after-tax recovery lowers net only.
  store.set('time_logs', [...store.get('time_logs'), log('b', '2026-11-09', 480)]);
  r = await req(own.app, 'POST', '/api/payroll/admin/runs', { periodStart: '2026-11-09', schedule: 'caregivers' });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const id2 = r.body.run.id;
  const plain = r.body.run.workers.find(x => x.userId === 'cg1').pay;
  r = await req(own.app, 'POST', `/api/payroll/admin/runs/${id2}/adjustments`, { userId: 'cg1', type: 'overpayment', amount: '50', note: 'Overpaid Nov 2' });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const w = r.body.run.workers.find(x => x.userId === 'cg1').pay;
  assert.equal(w.grossCents, plain.grossCents, 'gross unchanged');
  assert.deepEqual(w.taxes, plain.taxes, 'taxes unchanged');
  assert.equal(w.netCents, plain.netCents - 5000, 'net lower by the overpayment');
  assert.equal(w.deductionsCents, 5000);
});
