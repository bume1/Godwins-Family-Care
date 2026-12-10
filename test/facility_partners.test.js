// Facility partners (owner, 2026-12-10): rate set per agreement, visit days
// counted from veteran check-ins as DATES only, bank details sealed.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const fp = require('../facilityPartners');

const partner = (over = {}) => ({ id: 'p1', name: 'TEST Room LLC', site: 'savannah', rateType: 'monthly_prorated', rateCents: 150000, invoiceMode: 'auto', startMonth: '2026-10', dayAdjustments: [], ...over });
const localDate = (iso) => new Date(new Date(iso).getTime() - 5 * 3600000).toISOString().slice(0, 10); // EST is enough for these fixtures

test('the monthly rate is divided by the days in that month', () => {
  assert.strictEqual(fp.dayRateCents(partner(), '2026-11'), 5000);
  assert.strictEqual(fp.dayRateCents(partner(), '2026-10'), 4839);
  assert.strictEqual(fp.dayRateCents(partner(), '2027-02'), 5357);
  assert.strictEqual(fp.dayRateCents(partner({ rateType: 'per_day', rateCents: 6000 }), '2026-10'), 6000);
});

test('a statement is one line per visit day and its lines add up to the total', () => {
  const st = fp.monthStatement(partner(), '2026-11', [{ date: '2026-11-05' }, { date: '2026-11-12' }]);
  assert.strictEqual(st.totalCents, 10000);
  assert.strictEqual(st.lines.reduce((a, l) => a + l.amountCents, 0), st.totalCents);
  assert.match(st.rateLabel, /\$1,500\.00 ÷ 30 days = \$50\.00/);
});

test('visit days come from check-ins and arrived/seen roster rows at the site, as dates only', () => {
  const checkins = [
    { site: 'savannah', arrivedAt: '2026-12-23T15:00:00Z', firstName: 'A', lastName: 'B', phone: '1' },
    { site: 'savannah', arrivedAt: '2026-12-23T17:00:00Z', firstName: 'C', lastName: 'D', phone: '2' },
    { site: 'elsewhere', arrivedAt: '2026-12-24T15:00:00Z' }
  ];
  const roster = [
    { site: 'savannah', examDate: '2026-12-26', status: 'seen' },
    { site: 'savannah', examDate: '2026-12-29', status: 'no_show' }
  ];
  const v = fp.visitDays({ partner: partner(), checkins, roster, localDate, month: '2026-12' });
  assert.deepStrictEqual(v.days.map(d => d.date), ['2026-12-23', '2026-12-26']);
  assert.deepStrictEqual(v.possible, ['2026-12-29']);
  // Nothing about a veteran survives: each day is { date, source, note } only.
  for (const d of v.days) assert.deepStrictEqual(Object.keys(d).sort(), ['date', 'note', 'source']);
  assert.ok(!JSON.stringify(v).includes('firstName'));
});

test('office adjustments add and remove days; the latest one for a date wins', () => {
  const p = partner({ site: '', dayAdjustments: [
    { date: '2026-10-29', action: 'add', note: 'before check-in' },
    { date: '2026-11-05', action: 'add', note: 'x' }, { date: '2026-11-12', action: 'add', note: 'x' },
    { date: '2026-11-12', action: 'remove', note: 'cancelled' }, { date: '2026-11-12', action: 'add', note: 'it happened after all' }
  ] });
  assert.deepStrictEqual(fp.visitDays({ partner: p, localDate, month: '2026-10' }).days.map(d => d.date), ['2026-10-29']);
  assert.deepStrictEqual(fp.visitDays({ partner: p, localDate, month: '2026-11' }).days.map(d => d.date), ['2026-11-05', '2026-11-12']);
  const removed = fp.visitDays({ partner: partner({ dayAdjustments: [{ date: '2026-12-23', action: 'remove', note: 'test sign-in' }] }), checkins: [{ site: 'savannah', arrivedAt: '2026-12-23T15:00:00Z' }], localDate, month: '2026-12' });
  assert.deepStrictEqual(removed.days, []);
  assert.deepStrictEqual(removed.removed.map(r => r.date), ['2026-12-23']);
});

test('a day can only be added once it has happened, and needs a reason', () => {
  assert.strictEqual(fp.normalizeDayAdjustment({ date: '2026-12-30', action: 'add', note: 'x' }, { today: '2026-12-10' }).code, 'FP_DAY_FUTURE');
  assert.strictEqual(fp.normalizeDayAdjustment({ date: '2026-12-01', action: 'add' }, { today: '2026-12-10' }).code, 'FP_DAY_NOTE');
  assert.ok(fp.normalizeDayAdjustment({ date: '2026-12-01', action: 'add', note: 'x' }, { today: '2026-12-10' }).value);
});

test('the partner record needs a rate, a mode and a start month; the site must be a real one', () => {
  const sites = { savannah: 'Savannah clinic' };
  const ok = fp.normalizePartner({ name: 'TEST Room LLC', rateType: 'monthly_prorated', rateAmount: '1,500', invoiceMode: 'auto', startMonth: '2026-10', site: 'savannah' }, { sites });
  assert.strictEqual(ok.value.rateCents, 150000);
  assert.strictEqual(fp.normalizePartner({ name: 'x', rateType: 'monthly_prorated', rateAmount: '1500', invoiceMode: 'auto', startMonth: '2026-10', site: 'atlanta' }, { sites }).code, 'FP_SITE');
  assert.strictEqual(fp.normalizePartner({ name: 'x', rateType: 'weekly', rateAmount: '1500', invoiceMode: 'auto', startMonth: '2026-10' }, { sites }).code, 'FP_RATE_TYPE');
  assert.strictEqual(fp.normalizePartner({ name: 'x', rateType: 'per_day', rateAmount: '', invoiceMode: 'auto', startMonth: '2026-10' }, { sites }).code, 'FP_RATE');
});

test('bank numbers are sealed and only the last four stay readable', () => {
  const seal = (v) => `sealed(${v.length})`;
  const n = fp.normalizeBank({ holderName: 'TEST Room LLC', bankName: 'TEST Bank', accountType: 'checking', routing: '061000104', account: '123456789', accountConfirm: '123456789' }, { seal });
  assert.ok(n.value);
  assert.ok(!JSON.stringify(n.value).includes('123456789'));
  assert.ok(!JSON.stringify(n.value).includes('061000104'));
  assert.strictEqual(n.value.accountLast4, '6789');
  assert.strictEqual(fp.normalizeBank({ holderName: 'a', bankName: 'b', accountType: 'checking', routing: '061000105', account: '1234', accountConfirm: '1234' }, { seal }).code, 'FP_BANK_ROUTING');
  assert.strictEqual(fp.normalizeBank({ holderName: 'a', bankName: 'b', accountType: 'checking', routing: '061000104', account: '12345', accountConfirm: '12346' }, { seal }).code, 'FP_BANK_CONFIRM');
  const view = fp.bankView({ ...n.value, updatedAt: 'x' });
  assert.ok(!('routingEnc' in view) && !('accountEnc' in view) && !('fingerprint' in view));
});

test('changing bank numbers already on file holds payment until the office confirms', () => {
  const seal = (v) => v;
  const a = fp.normalizeBank({ holderName: 'a', bankName: 'b', accountType: 'checking', routing: '061000104', account: '11112222', accountConfirm: '11112222' }, { seal }).value;
  const same = fp.normalizeBank({ holderName: 'a', bankName: 'b', accountType: 'checking', routing: '061000104', account: '11112222', accountConfirm: '11112222' }, { seal }).value;
  const b = fp.normalizeBank({ holderName: 'a', bankName: 'b', accountType: 'checking', routing: '061000104', account: '99998888', accountConfirm: '99998888' }, { seal }).value;
  assert.strictEqual(fp.bankChangeNeedsConfirm(null, a), false);
  assert.strictEqual(fp.bankChangeNeedsConfirm(a, same), false);
  assert.strictEqual(fp.bankChangeNeedsConfirm(a, b), true);
  assert.deepStrictEqual(fp.missingForPay({ bank: { ...b, needsConfirm: true } }), ['confirmation of the changed bank details']);
  assert.deepStrictEqual(fp.missingForPay({}), ['direct deposit details']);
});

test('the private link: only its hash is kept, and it stops at expiry or revocation', () => {
  const t = fp.newLinkToken();
  assert.ok(t.length >= 43);
  const link = { hash: fp.hashToken(t), expiresAt: '2027-12-10T00:00:00Z' };
  assert.notStrictEqual(link.hash, t);
  assert.strictEqual(fp.linkLive(link, '2026-12-10T00:00:00Z'), true);
  assert.strictEqual(fp.linkLive(link, '2027-12-11T00:00:00Z'), false);
  assert.strictEqual(fp.linkLive({ ...link, revokedAt: 'x' }, '2026-12-10T00:00:00Z'), false);
});

test('the partner sees their invoice without the office history', () => {
  const v = fp.invoiceForPartner({ id: 'i', month: '2026-11', source: 'auto', totalCents: 10000, status: 'paid', paidAt: 'x', paymentConfirmation: 'PNC123', paidVia: 'pnc', history: [{ by: 'Office' }], reviewedBy: 'Office', lines: [] });
  assert.ok(!('history' in v) && !('reviewedBy' in v));
  assert.strictEqual(v.paymentConfirmation, 'PNC123');
});

test('the partner page and its routes never read a veteran field', () => {
  const route = fs.readFileSync(path.join(__dirname, '..', 'routes', 'facilityPartners.js'), 'utf8');
  const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'facility.html'), 'utf8');
  for (const f of ['firstName', 'lastName', '.dob', 'arrivalPhone', 'arrivalEmail', 'providerUserId']) {
    assert.ok(!route.includes(f), `routes/facilityPartners.js must not touch ${f}`);
    assert.ok(!page.includes(f), `facility.html must not touch ${f}`);
  }
});

test('a check can be sent without bank details; a deposit or wire cannot', () => {
  assert.deepStrictEqual(fp.missingForPay({}, 'check'), []);
  assert.deepStrictEqual(fp.missingForPay({}, 'wire'), ['direct deposit details']);
  assert.deepStrictEqual(fp.missingForPay({ bank: { needsConfirm: true } }, 'check'), []);
});

test('days that change after an invoice is approved or paid are flagged, never silently absorbed', () => {
  const inv = { source: 'auto', status: 'paid', days: ['2026-11-05', '2026-11-12'] };
  assert.strictEqual(fp.daysChangedSince(inv, [{ date: '2026-11-05' }, { date: '2026-11-12' }]), null);
  assert.deepStrictEqual(fp.daysChangedSince(inv, [{ date: '2026-11-05' }, { date: '2026-11-19' }]), { added: ['2026-11-19'], removed: ['2026-11-12'] });
  assert.strictEqual(fp.daysChangedSince({ ...inv, status: 'submitted' }, []), null);
  assert.strictEqual(fp.daysChangedSince(null, []), null);
});
