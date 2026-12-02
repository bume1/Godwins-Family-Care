'use strict';
// Apploye hours → contractor invoices, and paying them from GFC's Wise
// balance (owner, 2026-12-02). Both services are faked at the fetch layer and
// every assertion reads what was stored or what was sent to the service.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const fs = require('fs');
const path = require('path');
const pp = require('../payrollProfiles');
const pc = require('../payrollCrypto');
const A = require('../apploye');
const W = require('../wisePayouts');

const ENV = { PAYROLL_ENCRYPTION_KEY: 'a'.repeat(64) };
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// ---- pure ------------------------------------------------------------------------
test('durations: Apploye writes "7h 45m 00s"; anything else is not a number of hours', () => {
  assert.equal(A.parseDuration('7h 45m 00s'), 27900);
  assert.equal(A.parseDuration('8h 30m'), 30600);
  assert.equal(A.parseDuration('102h 15m 30s'), 368130);
  assert.equal(A.parseDuration('45m'), 2700);
  assert.equal(A.parseDuration(''), null);
  assert.equal(A.parseDuration('7.5'), null);
  assert.equal(A.hoursOf(27900), 7.75);
});

test('a long period is read in Apploye\'s 31-day windows, inclusive, with no gap or overlap', () => {
  assert.deepEqual(A.windows('2026-11-01', '2026-11-30'), [['2026-11-01', '2026-11-30']]);
  const w = A.windows('2026-10-01', '2026-12-15');
  assert.deepEqual(w[0], ['2026-10-01', '2026-10-31']);
  assert.equal(w[1][0], '2026-11-01');
  assert.equal(w[w.length - 1][1], '2026-12-15');
});

test('lines: one per tracked day at GFC\'s rate; billed days skipped; a different Apploye rate is flagged, never used', () => {
  const r = A.linesFromDays({
    days: [{ date: '2026-11-03', time_worked: '2h 00m 00s' }, { date: '2026-11-02', time_worked: '7h 45m 00s' }, { date: '2026-11-04', time_worked: '0h 00m 00s' }, { date: '2026-11-09', time_worked: '1h' }],
    rateCents: 4000, apployeSettings: [{ pay_rate: 35, start: '2026-01-01', end: null, currency: 'USD' }], skipDates: ['2026-11-03'], from: '2026-11-01', to: '2026-11-07'
  });
  assert.equal(r.lines.length, 1, 'skipped: already billed, zero time, outside the period');
  assert.deepEqual([r.lines[0].serviceDate, r.lines[0].qty, r.lines[0].rateCents, r.lines[0].amountCents, r.lines[0].unit], ['2026-11-02', 7.75, 4000, 31000, 'hour']);
  assert.deepEqual(r.rateMismatchCents, [3500]);
  assert.deepEqual(A.linesFromDays({ days: [{ date: '2026-11-02', time_worked: '1h' }], rateCents: 3500, apployeSettings: [{ pay_rate: 35, start: '2026-01-01' }], from: '2026-11-01', to: '2026-11-07' }).rateMismatchCents, []);
});

test('members match by a saved link first, else by the same email', () => {
  const members = [{ user_id: 'm1', email: 'Dr.E@x.com', first_name: 'M', last_name: 'E' }, { user_id: 'm2', email: 'coord@x.com' }];
  const users = [{ id: 'u1', email: 'dr.e@x.com' }, { id: 'u2', email: 'elsewhere@x.com' }, { id: 'u3', email: 'nobody@x.com' }];
  const m = A.matchMembers(members, users, { u2: 'm2' });
  assert.equal(m.u1.memberId, 'm1'); assert.equal(m.u1.how, 'email');
  assert.equal(m.u2.memberId, 'm2'); assert.equal(m.u2.how, 'linked');
  assert.equal(m.u3, undefined);
});

test('Wise recipient: direct deposit becomes a U.S. ACH (aba) recipient with an address; a wire stays manual', () => {
  const addr = { line1: '1 Main St', line2: 'Apt 2', city: 'Atlanta', state: 'GA', zip: '30339' };
  const r = W.recipientFor({ payMethod: { method: 'direct_deposit', accountType: 'savings' }, holderName: 'Ana Lima', routing: '061000104', account: '1234567', address: addr, profileId: 9 });
  assert.equal(r.value.type, 'aba');
  assert.deepEqual([r.value.details.abartn, r.value.details.accountNumber, r.value.details.accountType, r.value.details.address.firstLine, r.value.profile], ['061000104', '1234567', 'SAVINGS', '1 Main St, Apt 2', 9]);
  assert.equal(W.recipientFor({ payMethod: { method: 'direct_deposit' }, holderName: 'Ana Lima', routing: '1', account: '2', address: {} }).code, 'WISE_ADDRESS');
  assert.equal(W.recipientFor({ payMethod: { method: 'direct_deposit' }, holderName: 'Ana', routing: '1', account: '2', address: addr }).code, 'WISE_NAME');
  assert.equal(W.recipientFor({ payMethod: { method: 'wise', wiseEmail: 'ana@x.com' }, holderName: 'Ana Lima', currency: 'BRL' }).value.type, 'email');
  assert.equal(W.recipientFor({ payMethod: { method: 'intl_wire' }, holderName: 'Ana Lima' }).code, 'WISE_WIRE_MANUAL');
  assert.equal(W.recipientFor({ payMethod: { method: 'check' }, holderName: 'Ana Lima' }).code, 'WISE_CHECK');
});

// ---- the routes, against fake services --------------------------------------------
let seq = 0;
function fakeServices() {
  const sent = []; // every request a service received
  const state = { apployeDays: [{ date: '2026-11-02', time_worked: '7h 45m 00s' }, { date: '2026-11-03', time_worked: '2h 00m 00s' }], fund: 'COMPLETED', transfers: 0, wiseState: 'processing' };
  const json = (status, body, headers = {}) => ({ ok: status < 300, status, headers: { get: (k) => headers[k] || null }, json: async () => body });
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url); const body = opts.body ? JSON.parse(opts.body) : null;
    sent.push({ host: u.host, method: opts.method || 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), body, headers: opts.headers });
    if (u.host === 'api.apploye.com') {
      if (opts.headers['X-APPLOYE-API-KEY'] !== 'apl-good-key-1234') return json(401, { code: 'INVALID_API_KEY' });
      if (u.pathname === '/v1/organizations/') return json(200, { name: 'Godwins Family Care LLC' });
      if (u.pathname === '/v1/members/') return json(200, { count: 1, next: null, results: [{ user_id: 'apl-ana', email: 'A@X', first_name: 'Ana', last_name: 'Lima' }] });
      if (/payment_settings/.test(u.pathname)) return json(200, [{ pay_rate: 40, start: '2026-01-01', end: null, currency: 'USD' }]);
      if (u.pathname === '/v1/time_activity_reports/') return json(200, { count: 1, next: null, results: [{ user: { id: 'apl-ana' }, days: state.apployeDays }] });
    }
    if (u.host === 'api.wise.com') {
      if (opts.headers.Authorization !== 'Bearer wise-good-token-9999') return json(401, { error: 'invalid_token' });
      if (u.pathname === '/v2/profiles') return json(200, [{ id: 11, type: 'PERSONAL' }, { id: 77, type: 'BUSINESS', details: { name: 'Godwins Family Care LLC' } }]);
      if (/\/balances$/.test(u.pathname)) return json(200, [{ currency: 'USD', amount: { value: 1000.5 } }]);
      if (/\/quotes$/.test(u.pathname)) return json(200, { id: 'q-1', rate: 1, paymentOptions: [{ payIn: 'BALANCE', payOut: 'BANK_TRANSFER', sourceAmount: body.targetAmount + 0.5, targetAmount: body.targetAmount, fee: { total: 0.5 }, disabled: false }] });
      if (u.pathname === '/v1/accounts') return json(200, { id: 555 });
      if (u.pathname === '/v1/transfers') { state.transfers++; return json(200, { id: 9001, status: 'incoming_payment_waiting' }); }
      if (/\/payments$/.test(u.pathname)) return json(200, { type: 'BALANCE', status: state.fund, errorCode: state.fund === 'REJECTED' ? 'transfer.insufficient_funds' : null });
      if (/\/cancel$/.test(u.pathname)) return json(200, { id: 9001, status: 'cancelled' });
      if (/^\/v1\/transfers\/\d+$/.test(u.pathname)) return json(200, { id: 9001, status: state.wiseState });
    }
    return json(404, {});
  };
  return { fetchImpl, sent, state };
}

function harness() {
  const store = new Map();
  const db = { get: async (k) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null), set: async (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); } };
  const users = [
    { id: 'own', role: 'admin', name: 'Owner', email: 'o@x' },
    { id: 'mgr', role: 'user', isManager: true, accountType: 'manager', name: 'Mary Manager', email: 'm@x' },
    { id: 'ana', role: 'user', accountType: 'liaison', name: 'Ana Lima', email: 'a@x', employmentType: '1099' }
  ];
  const svc = fakeServices(); const notices = []; const activity = []; const qbo = [];
  store.set('payroll_profiles', { ana: { ...pp.defaultProfile(users[2]), workerType: '1099', payType: 'hourly', hourlyRateCents: 4000,
    w9: { name: 'Ana Lima' }, tin: { enc: pc.seal('123456789', ENV), last4: '6789' },
    taxAddress: { firstName: 'Ana', lastName: 'Lima', line1: '1 Main St', city: 'Atlanta', state: 'GA', zip: '30339' },
    payMethod: { method: 'direct_deposit', bankName: 'PNC', accountType: 'checking', routingEnc: pc.seal('061000104', ENV), routingLast4: '0104', accountEnc: pc.seal('1234567', ENV), accountLast4: '4567' } } });
  const notifier = { contractorInvoiceDecided: async (a) => notices.push(a) };
  const app = (as) => {
    const routes = require('../routes/payroll')({
      db, env: ENV, payrollKey: 'k'.repeat(40), logActivity: async (...a) => activity.push(a), getUsers: async () => users,
      authenticateToken: (req, res, next) => { req.user = users.find(u => u.id === as); next(); },
      requireAdmin: (req, res, next) => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'no' })),
      uuidv4: () => `id${++seq}`, accountTypeOf: (u) => (u.role === 'admin' ? 'admin' : u.accountType), localDate: (v) => String(v).slice(0, 10),
      resolvePayRate: () => ({ rate: 18 }), queueNotification: async () => {}, hashIp: () => 'h', pdf: {}, drive: {},
      roleFolderFor: () => 'F', personFolderName: (n) => n, getAppBaseUrl: async () => 'https://app',
      notify: () => notifier, onContractorPaid: async (inv) => qbo.push(inv.id), fetchImpl: svc.fetchImpl, sleep: async () => {}
    });
    const a = express(); a.use(express.json()); a.use(routes); return a;
  };
  const call = async (as, method, url, body) => {
    const srv = app(as).listen(0);
    try {
      const r = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json() };
    } finally { srv.close(); }
  };
  return { store, call, svc, notices, activity, qbo, users };
}

test('connections: a key is checked before it is saved, stored sealed, and only its last four come back', async () => {
  const h = harness();
  let r = await h.call('own', 'PUT', '/api/payroll/admin/connections', { apployeKey: 'wrong' });
  assert.equal(r.status, 400); assert.equal(r.body.code, 'APPLOYE_KEY_REFUSED');
  assert.equal(h.store.get('payroll_integrations'), undefined, 'a refused key is not saved');
  assert.equal((await h.call('mgr', 'PUT', '/api/payroll/admin/connections', { apployeKey: 'apl-good-key-1234' })).status, 403, 'a manager cannot connect');
  r = await h.call('own', 'PUT', '/api/payroll/admin/connections', { apployeKey: 'apl-good-key-1234', wiseToken: 'wise-good-token-9999' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.apploye.connected, r.body.apploye.keyLast4, r.body.wise.profileId, r.body.wise.sandbox], [true, '1234', 77, false]);
  const raw = JSON.stringify(h.store.get('payroll_integrations'));
  assert.ok(!raw.includes('apl-good-key-1234') && !raw.includes('wise-good-token-9999'), 'neither key is stored in the clear');
  r = await h.call('own', 'GET', '/api/payroll/admin/connections');
  assert.ok(!JSON.stringify(r.body).includes('good-key') && !JSON.stringify(r.body).includes('good-token'));
  assert.equal(r.body.contractors[0].apploye.memberId, 'apl-ana', 'matched by email, case-insensitive');
  assert.deepEqual(r.body.wise.balances, [{ currency: 'USD', amountCents: 100050 }]);
  r = await h.call('own', 'PUT', '/api/payroll/admin/connections', { disconnect: 'apploye' });
  assert.equal(r.body.apploye.connected, false);
});

test('Build From Apploye: one invoice per contractor at the GFC rate, submitted for review; never billed twice', async () => {
  const h = harness();
  assert.equal((await h.call('own', 'POST', '/api/payroll/admin/apploye-invoices', { from: '2026-11-01', to: '2026-11-07' })).body.code, 'APPLOYE_NO_KEY');
  await h.call('own', 'PUT', '/api/payroll/admin/connections', { apployeKey: 'apl-good-key-1234' });
  assert.equal((await h.call('own', 'POST', '/api/payroll/admin/apploye-invoices', { from: '2026-11-01', to: '2999-01-01' })).body.code, 'APPLOYE_FUTURE');
  let r = await h.call('own', 'POST', '/api/payroll/admin/apploye-invoices', { from: '2026-11-01', to: '2026-11-07' });
  assert.equal(r.status, 200); assert.equal(r.body.created, 1); assert.equal(r.body.totalCents, 31000 + 8000);
  const q = h.svc.sent.find(x => x.path === '/v1/time_activity_reports/');
  assert.deepEqual([q.query.start_date, q.query.end_date, q.query.user_id, q.query.timezone], ['2026-11-01', '2026-11-07', 'apl-ana', 'America/New_York']);
  const inv = h.store.get('contractor_invoices')[0];
  assert.deepEqual([inv.status, inv.source, inv.invoiceNo, inv.lines.length, inv.rateMismatchCents], ['submitted', 'apploye', 'APL-2026-11-07', 2, undefined]);
  r = await h.call('own', 'POST', '/api/payroll/admin/apploye-invoices', { from: '2026-11-01', to: '2026-11-07' });
  assert.equal(r.body.created, 0, 'the same days are not billed again');
  assert.match(r.body.skipped[0].reason, /No new tracked time/);
  // A day added later in the same week is billed on its own.
  h.svc.state.apployeDays.push({ date: '2026-11-05', time_worked: '1h 00m 00s' });
  r = await h.call('own', 'POST', '/api/payroll/admin/apploye-invoices', { from: '2026-11-01', to: '2026-11-07' });
  assert.equal(r.body.created, 1); assert.equal(r.body.totalCents, 4000);
  assert.equal(h.store.get('contractor_invoices')[1].invoiceNo, 'APL-2026-11-07-2', 'invoice numbers are never reused');
});

test('Build From Apploye skips a contractor who already sent their own invoice for those dates', async () => {
  const h = harness();
  await h.call('own', 'PUT', '/api/payroll/admin/connections', { apployeKey: 'apl-good-key-1234' });
  h.store.set('contractor_invoices', [{ id: 'own-inv', userId: 'ana', invoiceNo: 'INV-1', periodStart: '2026-11-01', periodEnd: '2026-11-15', lines: [], totalCents: 100, status: 'submitted' }]);
  const r = await h.call('own', 'POST', '/api/payroll/admin/apploye-invoices', { from: '2026-11-01', to: '2026-11-07' });
  assert.equal(r.body.created, 0); assert.match(r.body.skipped[0].reason, /INV-1/);
});

async function approvedInvoice(h) {
  await h.call('own', 'PUT', '/api/payroll/admin/connections', { apployeKey: 'apl-good-key-1234', wiseToken: 'wise-good-token-9999' });
  await h.call('own', 'POST', '/api/payroll/admin/apploye-invoices', { from: '2026-11-01', to: '2026-11-07' });
  const id = h.store.get('contractor_invoices')[0].id;
  assert.equal((await h.call('mgr', 'POST', `/api/payroll/admin/contractor-invoices/${id}/approve`)).status, 200);
  return id;
}

test('Wise: Prepare moves nothing; Send funds it once and marks it paid; the contractor is told', async () => {
  const h = harness();
  const id = await approvedInvoice(h);
  assert.equal((await h.call('mgr', 'POST', `/api/payroll/admin/contractor-invoices/${id}/wise/prepare`)).status, 403, 'only the Super Admin pays');
  let r = await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/wise/prepare`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.invoice.status, r.body.invoice.wise.transferId, r.body.invoice.wise.feeCents, r.body.invoice.wise.recipientType], ['approved', 9001, 50, 'aba']);
  assert.equal(h.svc.sent.filter(x => /\/payments$/.test(x.path)).length, 0, 'prepare never funds');
  const quote = h.svc.sent.find(x => /\/quotes$/.test(x.path));
  assert.deepEqual([quote.path, quote.body.sourceCurrency, quote.body.targetCurrency, quote.body.targetAmount, quote.body.preferredPayIn], ['/v3/profiles/77/quotes', 'USD', 'USD', 390, 'BALANCE']);
  const acct = h.svc.sent.find(x => x.path === '/v1/accounts');
  assert.deepEqual([acct.body.details.abartn, acct.body.details.accountNumber, acct.body.accountHolderName], ['061000104', '1234567', 'Ana Lima'], 'the sealed numbers go to Wise and only to Wise');
  const tr = h.svc.sent.find(x => x.path === '/v1/transfers');
  assert.equal(tr.body.customerTransactionId, h.store.get('contractor_invoices')[0].wise.customerTransactionId, 'the idempotency key is the one stored');
  assert.equal(tr.body.details.reference, 'GFC APL-2026-11-07');
  assert.ok(!JSON.stringify(h.store.get('contractor_invoices')).includes('1234567'), 'no full account number is stored on the invoice');
  // Prepare again: the same transfer, not a second one.
  await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/wise/prepare`);
  assert.equal(h.svc.state.transfers, 1);
  // Mark Paid by hand is refused while a Wise transfer is prepared.
  assert.equal((await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/pay`, { confirmation: 'PNC1' })).body.code, 'CI_WISE_PREPARED');
  // Send must name the amount on screen.
  assert.equal((await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/wise/send`, { confirmTotalCents: 1 })).body.code, 'WISE_CONFIRM_TOTAL');
  r = await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/wise/send`, { confirmTotalCents: 39000 });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.invoice.status, r.body.invoice.paymentConfirmation, r.body.invoice.paidVia], ['paid', 'Wise 9001', 'wise']);
  const fund = h.svc.sent.filter(x => /\/payments$/.test(x.path));
  assert.equal(fund.length, 1); assert.equal(fund[0].path, '/v3/profiles/77/transfers/9001/payments'); assert.deepEqual(fund[0].body, { type: 'BALANCE' });
  assert.deepEqual(h.notices.map(n => n.decision), ['built', 'paid'], 'told the invoice was built, then that it was paid');
  assert.deepEqual(h.qbo, [id], 'QuickBooks hears about it once, as for Mark Paid');
  // A second Send is refused: it is paid.
  assert.equal((await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/wise/send`, { confirmTotalCents: 39000 })).body.code, 'CI_STATE');
  assert.equal(h.svc.sent.filter(x => /\/payments$/.test(x.path)).length, 1);
  // A bounce surfaces as a problem on the paid invoice.
  h.svc.state.wiseState = 'bounced_back';
  r = await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/wise/refresh`);
  assert.match(r.body.invoice.wise.problem, /Bounced/);
  // The sent payment stays on the office's list, so its status can be checked there.
  const list = (await h.call('own', 'GET', '/api/payroll/admin/contractor-invoices')).body.invoices;
  assert.ok(list.some(x => x.id === id && x.status === 'paid'), 'a recent Wise payment stays listed');
});

test('Wise: not enough in the balance leaves it unpaid and says so; cancel works only before funding', async () => {
  const h = harness();
  const id = await approvedInvoice(h);
  await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/wise/prepare`);
  h.svc.state.fund = 'REJECTED';
  let r = await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/wise/send`, { confirmTotalCents: 39000 });
  assert.equal(r.body.code, 'WISE_NOT_FUNDED'); assert.match(r.body.error, /not enough/);
  assert.equal(h.store.get('contractor_invoices')[0].status, 'approved');
  assert.ok(!h.notices.some(n => n.decision === 'paid'), 'nobody is told they were paid');
  r = await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/wise/cancel`);
  assert.equal(r.body.invoice.wise.state, 'cancelled');
  // Cancelled: Mark Paid by hand is open again.
  assert.equal((await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/pay`, { confirmation: 'PNC1' })).status, 200);
});

test('Remitly is the standard way to pay: record the receipt number, the invoice is paid, Wise stays hidden until connected', async () => {
  const h = harness();
  const id = await approvedInvoice(h);
  let list = await h.call('own', 'GET', '/api/payroll/admin/contractor-invoices');
  assert.equal(list.body.wiseConnected, true);
  await h.call('own', 'PUT', '/api/payroll/admin/connections', { disconnect: 'wise' });
  list = await h.call('own', 'GET', '/api/payroll/admin/contractor-invoices');
  assert.equal(list.body.wiseConnected, false, 'Wise is off until someone connects it');
  assert.match(list.body.remitlyUrl, /^https:\/\/www\.remitly\.com\//);
  assert.equal((await h.call('mgr', 'POST', `/api/payroll/admin/contractor-invoices/${id}/pay`, { method: 'remitly', confirmation: 'R1' })).status, 403, 'only the Super Admin pays');
  let r = await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/pay`, { method: 'remitly' });
  assert.equal(r.body.code, 'CI_CONFIRMATION'); assert.match(r.body.error, /Remitly receipt/);
  assert.equal((await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/pay`, { method: 'venmo', confirmation: 'X' })).body.code, 'CI_PAY_METHOD');
  assert.equal(h.store.get('contractor_invoices')[0].status, 'approved', 'a refusal pays nothing');
  const before = h.svc.sent.length;
  r = await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/pay`, { method: 'remitly', confirmation: 'RMT-48213' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.invoice.status, r.body.invoice.paidVia, r.body.invoice.paymentConfirmation], ['paid', 'remitly', 'RMT-48213']);
  assert.deepEqual(h.notices.map(n => n.decision), ['built', 'paid']); assert.deepEqual(h.qbo, [id]);
  assert.equal(h.svc.sent.length, before, 'recording a Remitly payment never calls Wise');
  list = (await h.call('own', 'GET', '/api/payroll/admin/contractor-invoices')).body.invoices;
  assert.ok(list.some(x => x.id === id && x.paidVia === 'remitly'), 'a recent Remitly payment stays listed with its receipt');
  assert.equal((await h.call('own', 'POST', `/api/payroll/admin/contractor-invoices/${id}/pay`, { method: 'remitly', confirmation: 'R2' })).body.code, 'CI_STATE', 'never paid twice');
  const page = read('public/payroll.html');
  assert.match(page, /target="_blank" rel="noopener noreferrer">Open Remitly</);
  assert.match(page, /d\.canPay && \(d\.wiseConnected \|\| \(i\.wise && i\.wise\.transferId\)\) && <WisePay/);
});

test('build-enforced: no automation prepares or sends a Wise payment, and the page asks before money moves', () => {
  const src = read('routes/payroll.js');
  const autos = src.slice(src.indexOf("'qbo-sync'") - 4000, src.indexOf("'qbo-sync'") + 200);
  assert.ok(!/wise|fund\(/i.test(autos), 'the automation jobs never touch Wise');
  assert.match(src, /contractor-invoices\/:id\/wise\/:step', authenticateToken, requirePayrollRunner/);
  const page = read('public/payroll.html');
  assert.match(page, /window\.confirm\(`Send \$\{usd\(inv\.totalCents\)\} to \$\{inv\.name\} from GFC's Wise balance now\? This moves money\.`\)/);
  assert.match(page, /confirmTotalCents: inv\.totalCents/);
  assert.match(page, /type="password"[^>]*value=\{f\.apployeKey\}/);
});
