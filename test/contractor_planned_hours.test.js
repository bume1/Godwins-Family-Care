'use strict';
// Contractor planned hours (owner, 2026-12-02): optional, set by the
// contractor, read by the office for planning only. Never a schedule.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const fs = require('fs');
const path = require('path');
const ph = require('../plannedHours');

test('week start is the Monday of the week, for every weekday', () => {
  assert.equal(ph.weekStartOf('2026-12-07'), '2026-12-07'); // Monday
  assert.equal(ph.weekStartOf('2026-12-09'), '2026-12-07');
  assert.equal(ph.weekStartOf('2026-12-13'), '2026-12-07'); // Sunday
  assert.equal(ph.weekStartOf('2026-12-14'), '2026-12-14');
  assert.equal(ph.weekStartOf('2027-01-01'), '2026-12-28'); // across a year
  assert.equal(ph.weekStartOf('not a date'), null);
});

test('only this week and the next three can be noted', () => {
  assert.deepEqual(ph.weeksFrom('2026-12-02'), ['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21']);
  const today = '2026-12-02';
  assert.equal(ph.normalizeEntry({ weekStart: '2026-11-23', hours: 10 }, today).code, 'PH_WEEK', 'a past week');
  assert.equal(ph.normalizeEntry({ weekStart: '2026-12-28', hours: 10 }, today).code, 'PH_WEEK', 'five weeks out');
  assert.equal(ph.normalizeEntry({ weekStart: '2026-12-08', hours: 10 }, today).code, 'PH_WEEK', 'not a Monday');
});

test('hours are 0 to 80, rounded to the quarter hour; blanks clear the week', () => {
  const t = '2026-12-02'; const w = '2026-12-07';
  assert.equal(ph.normalizeEntry({ weekStart: w, hours: 81 }, t).code, 'PH_HOURS');
  assert.equal(ph.normalizeEntry({ weekStart: w, hours: -1 }, t).code, 'PH_HOURS');
  assert.equal(ph.normalizeEntry({ weekStart: w, hours: 'ten' }, t).code, 'PH_HOURS');
  assert.equal(ph.normalizeEntry({ weekStart: w, hours: 10.1 }, t).hours, 10);
  assert.equal(ph.normalizeEntry({ weekStart: w, hours: 0 }, t).hours, 0, 'zero is a real answer');
  assert.equal(ph.normalizeEntry({ weekStart: w, hours: '', note: '' }, t).clear, true);
  assert.equal(ph.normalizeEntry({ weekStart: w, hours: '', note: 'away' }, t).code, 'PH_HOURS');
  assert.equal(ph.normalizeEntry({ weekStart: w, hours: 5, note: 'x'.repeat(301) }, t).code, 'PH_NOTE');
});

function harness() {
  const store = new Map();
  const db = { get: async (k) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null), set: async (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); } };
  const users = [
    { id: 'own', role: 'admin', name: 'Owner', email: 'o@x' },
    { id: 'ana', role: 'user', accountType: 'liaison', name: 'Ana Lima', email: 'a@x', employmentType: '1099' },
    { id: 'wes', role: 'user', accountType: 'liaison', name: 'Wes W2', email: 'w@x', employmentType: 'W2' },
    { id: 'cg1', role: 'vendor', licenseLevel: 'pca', name: 'Pat Care', email: 'p@x' }
  ];
  const log = [];
  const app = (as) => {
    const routes = require('../routes/payroll')({
      db, env: { PAYROLL_ENCRYPTION_KEY: 'a'.repeat(64) }, payrollKey: 'k'.repeat(40), logActivity: async (...a) => { log.push(a); }, getUsers: async () => users,
      authenticateToken: (req, res, next) => { req.user = users.find(u => u.id === as); next(); },
      requireAdmin: (req, res, next) => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'no' })),
      uuidv4: () => 'id', accountTypeOf: (u) => (u.role === 'admin' ? 'admin' : u.accountType || (u.licenseLevel ? 'caregiver' : 'coordinator')),
      localDate: () => '2026-12-02', resolvePayRate: () => ({ rate: 18 }), queueNotification: async () => {}, hashIp: () => 'h',
      pdf: {}, drive: {}, roleFolderFor: () => 'F', personFolderName: (n) => n, getAppBaseUrl: async () => 'https://app', notify: () => null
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
  return { store, call, log };
}

test('a contractor notes, updates and clears a week; the office reads it by name', async () => {
  const h = harness();
  let r = await h.call('ana', 'GET', '/api/my/planned-hours');
  assert.equal(r.body.contractor, true);
  assert.deepEqual(r.body.weeks.map(w => w.weekStart), ['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21']);
  assert.ok(r.body.weeks.every(w => w.hours === null));
  r = await h.call('ana', 'PUT', '/api/my/planned-hours', { weekStart: '2026-12-07', hours: 12, note: 'Mornings' });
  assert.equal(r.status, 200);
  r = await h.call('ana', 'PUT', '/api/my/planned-hours', { weekStart: '2026-12-07', hours: 10 });
  const stored = h.store.get('contractor_planned_hours');
  assert.equal(stored.length, 1, 'one row per week, updated in place');
  assert.equal(stored[0].hours, 10);
  r = await h.call('own', 'GET', '/api/payroll/planned-hours');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.entries.map(e => [e.name, e.weekStart, e.hours]), [['Ana Lima', '2026-12-07', 10]]);
  r = await h.call('ana', 'PUT', '/api/my/planned-hours', { weekStart: '2026-12-07', hours: '', note: '' });
  assert.equal(r.body.cleared, true);
  assert.equal(h.store.get('contractor_planned_hours').length, 0);
  assert.ok(h.log.every(a => JSON.stringify(a[5]) === '{}'), 'the activity log carries no hours or notes');
});

test('a W-2 employee gets no card and cannot write; staff without payroll cannot read the office view', async () => {
  const h = harness();
  let r = await h.call('wes', 'GET', '/api/my/planned-hours');
  assert.equal(r.body.contractor, false);
  r = await h.call('wes', 'PUT', '/api/my/planned-hours', { weekStart: '2026-12-07', hours: 10 });
  assert.equal(r.body.code, 'PH_NOT_CONTRACTOR');
  r = await h.call('ana', 'GET', '/api/payroll/planned-hours');
  assert.equal(r.status, 403);
});

test('wording: optional, GFC does not set hours, pay never reads it', () => {
  const page = fs.readFileSync(path.join(__dirname, '../public/my-pay.js'), 'utf8');
  const body = page.slice(page.indexOf('function PlannedHours('), page.indexOf('function ContractorInvoices('));
  assert.match(body, /Optional\. You set your own hours\./);
  assert.match(body, /not a schedule or a requirement/);
  const routes = fs.readFileSync(path.join(__dirname, '../routes/payroll.js'), 'utf8');
  const runPart = routes.slice(routes.indexOf('// ---- planned hours'));
  assert.equal((routes.match(/PLANNED_HOURS/g) || []).length, (runPart.match(/PLANNED_HOURS/g) || []).length + 1, 'only the planned-hours routes read the collection (plus its declaration)');
  const reg = require('../dataMigration').COLLECTION_REGISTRY || [];
  assert.ok(reg.some(x => x.key === 'contractor_planned_hours'), 'registered for the migration');
});
