'use strict';
// Discharging a client or patient (owner, 2026-12-04).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const d = require('../clientDischarge');

const phc = (o = {}) => ({ id: 'c1', role: 'client', serviceLine: 'PHC', ...o });
const both = (o = {}) => phc({ serviceLine: 'BOTH', ...o });
const build = (client, body) => d.buildDischarge({ client, body, actor: { id: 'a1', name: 'Office' }, today: '2026-12-04' });

test('a reason and an end date are required', () => {
  assert.strictEqual(build(phc(), { effectiveDate: '2026-12-20' }).code, 'DISCHARGE_REASON_REQUIRED');
  assert.strictEqual(build(phc(), { reason: 'client_request' }).code, 'DISCHARGE_DATE_REQUIRED');
  assert.strictEqual(build(phc(), { reason: 'other', effectiveDate: '2026-12-20' }).code, 'DISCHARGE_NOTE_REQUIRED');
  const ok = build(phc(), { reason: 'client_request', effectiveDate: '2026-12-20' });
  assert.ok(ok.ok);
  assert.strictEqual(ok.record.status, 'scheduled');
  assert.deepStrictEqual(ok.record.lines, ['PHC']);
});

test('a client leaving for another provider names who takes over', () => {
  assert.strictEqual(build(phc(), { reason: 'hospice', effectiveDate: '2026-12-10' }).code, 'DISCHARGE_DESTINATION_REQUIRED');
  assert.ok(build(phc(), { reason: 'hospice', effectiveDate: '2026-12-10', destination: 'Test Hospice' }).ok);
});

test('GFC-initiated: written notice is recorded and the agreement notice period holds', () => {
  assert.strictEqual(build(phc(), { reason: 'missed_visits', effectiveDate: '2026-12-30' }).code, 'DISCHARGE_NOTICE_REQUIRED');
  assert.strictEqual(build(phc(), { reason: 'missed_visits', effectiveDate: '2026-12-30', noticeDate: '2026-12-04' }).code, 'DISCHARGE_NOTICE_REQUIRED');
  const short = build(phc(), { reason: 'missed_visits', effectiveDate: '2026-12-10', noticeDate: '2026-12-04', noticeChannel: 'mail' });
  assert.strictEqual(short.code, 'DISCHARGE_NOTICE_TOO_SHORT');
  assert.strictEqual(short.earliest, '2026-12-18');
  assert.ok(build(phc(), { reason: 'missed_visits', effectiveDate: '2026-12-18', noticeDate: '2026-12-04', noticeChannel: 'mail' }).ok);
  // Primary care promises thirty days.
  const ihpc = build(phc({ serviceLine: 'IHPC' }), { reason: 'missed_visits', effectiveDate: '2026-12-18', noticeDate: '2026-12-04', noticeChannel: 'mail' });
  assert.strictEqual(ihpc.earliest, '2027-01-03');
});

test('the home care agreement lets GFC end immediately for safety, but primary care still needs thirty days', () => {
  assert.ok(build(phc(), { reason: 'safety', effectiveDate: '2026-12-04', noticeDate: '2026-12-04', noticeChannel: 'hand' }).ok);
  assert.strictEqual(build(both(), { reason: 'safety', effectiveDate: '2026-12-04', noticeDate: '2026-12-04', noticeChannel: 'hand' }).code, 'DISCHARGE_NOTICE_TOO_SHORT');
  assert.ok(build(both(), { reason: 'safety', scope: 'PHC', effectiveDate: '2026-12-04', noticeDate: '2026-12-04', noticeChannel: 'hand' }).ok);
});

test('a client who chooses to leave, or a death, needs no notice', () => {
  const r = build(phc(), { reason: 'client_request', effectiveDate: '2026-12-04' }).record;
  assert.strictEqual(r.noticeDate, null);
  assert.ok(build(both(), { reason: 'deceased', effectiveDate: '2026-12-03' }).ok);
  assert.strictEqual(build(both(), { reason: 'deceased', scope: 'PHC', effectiveDate: '2026-12-03' }).code, 'DISCHARGE_SCOPE_INVALID');
});

test('partial discharge only from a line the client is on, and completion keeps the other line', () => {
  assert.strictEqual(build(phc(), { reason: 'client_request', scope: 'IHPC', effectiveDate: '2026-12-20' }).code, 'DISCHARGE_SCOPE_INVALID');
  const r = build(both(), { reason: 'client_request', scope: 'PHC', effectiveDate: '2026-12-20' }).record;
  assert.deepStrictEqual(d.completionEffect(both(), r), { full: false, nextServiceLine: 'IHPC' });
  const all = build(both(), { reason: 'client_request', effectiveDate: '2026-12-20' }).record;
  assert.deepStrictEqual(d.completionEffect(both(), all), { full: true, nextServiceLine: null });
});

test('one discharge at a time, and a discharged client is readmitted first', () => {
  assert.strictEqual(build(phc({ discharge: { status: 'scheduled' } }), { reason: 'moved', effectiveDate: '2026-12-20' }).code, 'DISCHARGE_ALREADY_SCHEDULED');
  assert.strictEqual(build(phc({ enrollmentStatus: 'discharged' }), { reason: 'moved', effectiveDate: '2026-12-20' }).code, 'ALREADY_DISCHARGED');
});

test('checklist: steps follow the lines and the reason, counts decide the automatic ones', () => {
  const gfc = build(both(), { reason: 'missed_visits', effectiveDate: '2027-01-10', noticeDate: '2026-12-04', noticeChannel: 'mail' }).record;
  const keys = d.checklist(gfc, { futureShifts: 2, futureVisits: 1, openInvoices: 0 }).map(i => i.key);
  assert.deepStrictEqual(keys, ['recorded', 'notice', 'summary', 'clinicalVisits', 'shifts', 'equipment', 'balance', 'careTeam']);
  const items = d.checklist(gfc, { futureShifts: 0, futureVisits: 1 });
  assert.strictEqual(items.find(i => i.key === 'shifts').done, true);
  assert.strictEqual(items.find(i => i.key === 'clinicalVisits').done, false);
  const hospice = build(phc(), { reason: 'hospice', effectiveDate: '2026-12-10', destination: 'Test Hospice' }).record;
  assert.ok(d.checklist(hospice, {}).some(i => i.key === 'recordsSent'));
  assert.ok(!d.checklist(hospice, {}).some(i => i.key === 'notice'));
  for (const k of d.MANUAL_STEPS) assert.ok(['notice', 'recordsSent', 'equipment', 'balance'].includes(k));
});

const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const route = (sig) => {
  const i = src.indexOf(sig);
  assert.ok(i > 0, `route ${sig}`);
  return src.slice(i, src.indexOf('\n});', i));
};

test('the office schedules and completes; a clinician writes the summary', () => {
  assert.ok(route("app.post('/api/gfc/admin/enrollment/:clientId/discharge',").includes('requireEnrollmentManager'));
  assert.ok(route("app.post('/api/gfc/admin/enrollment/:clientId/discharge/complete'").includes('requireEnrollmentManager'));
  assert.ok(route("app.post('/api/gfc/admin/enrollment/:clientId/discharge/readmit'").includes('READMIT_REASON_REQUIRED'));
  assert.ok(route("app.post('/api/gfc/admin/enrollment/:clientId/discharge/cancel'").includes('CANCEL_REASON_REQUIRED'));
  assert.ok(route("app.post('/api/clinical/patients/:clientId/discharge-summary'").includes('CARE_PLAN_SIGN'));
});

test('completion cancels shifts, voids reminders, tells the care team, and the sweep is hooked up', () => {
  const i = src.indexOf('const completeDischarge = async');
  const body = src.slice(i, src.indexOf('\n};', i));
  assert.ok(body.includes('cancelClientShiftsFrom'));
  assert.ok(body.includes('voidVisitReminders'));
  assert.ok(body.includes("'client_discharged'"));
  assert.ok(body.includes("c.accountStatus = 'inactive'"));
  assert.ok(body.includes('commitServiceLine'));
  // The care team notice carries no name.
  const notice = body.slice(body.indexOf("queueNotification('client_discharged'"));
  assert.ok(!/client\.name|c\.name/.test(notice.slice(0, notice.indexOf('});'))));
  assert.ok(/setInterval\(sweepScheduledDischarges/.test(src));
});

test('both screens draw the discharge from the server', () => {
  const enr = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin-enrollment.html'), 'utf8');
  assert.ok(enr.includes('<DischargeCard clientId={clientId}'));
  assert.ok(enr.includes('data.noticeDays[l]'));
  const clin = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  assert.ok(clin.includes('<DischargeBanner patient={sel} />'));
});
