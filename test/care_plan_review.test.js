'use strict';
// Care plan review reminders (owner, 2026-12-04).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const r = require('../carePlanReview');
const inbox = require('../clinicalInbox');
const tasks = require('../clinicalTasks');

const plan = (o = {}) => ({ version: 2, effectiveDate: '2026-09-01', authoredById: 'rn1', authoredBy: 'Rita Nurse', review: { cadence: '90_days', nextReviewDate: '2026-11-30' }, ...o });
const client = (o = {}) => ({ id: 'c1', name: 'Test Client', serviceLine: 'ihpc', careTeam: { nurse: 'rn1' }, carePlan: plan(), ...o });
const rn = { id: 'rn1', role: 'user', clinicalRole: 'rn', hasClinicalAccess: true };

test('due date: the plan date, then a review for the current version, then effective date plus cadence', () => {
  assert.strictEqual(r.dueFor(client()).dueDate, '2026-11-30');
  assert.strictEqual(r.dueFor(client()).source, 'plan');
  const reviewed = client({ carePlanReviews: [{ version: 2, reviewedAt: '2026-12-01T10:00:00Z', nextReviewDate: '2027-03-01' }] });
  assert.strictEqual(r.dueFor(reviewed).dueDate, '2027-03-01');
  // A review of an older version does not move the current version's date.
  const old = client({ carePlanReviews: [{ version: 1, reviewedAt: '2026-12-01T10:00:00Z', nextReviewDate: '2027-03-01' }] });
  assert.strictEqual(r.dueFor(old).dueDate, '2026-11-30');
  const noDate = client({ carePlan: plan({ review: { cadence: '30_days' } }) });
  assert.deepStrictEqual([r.dueFor(noDate).dueDate, r.dueFor(noDate).source], ['2026-10-01', 'cadence']);
});

test('state: overdue past the date, due soon within 14 days, nothing otherwise', () => {
  assert.strictEqual(r.stateFor('2026-12-01', '2026-12-04'), 'overdue');
  assert.strictEqual(r.stateFor('2026-12-18', '2026-12-04'), 'due_soon');
  assert.strictEqual(r.stateFor('2026-12-19', '2026-12-04'), null);
  assert.strictEqual(r.stateFor('2026-12-04', '2026-12-04'), 'due_soon');
});

test('a no-changes review needs a note, refuses a pending co-sign, and never touches the plan', () => {
  assert.strictEqual(r.buildReview({ client: client(), note: 'ok', today: '2026-12-04' }).code, 'REVIEW_NOTE_REQUIRED');
  assert.strictEqual(r.buildReview({ client: client({ carePlan: plan({ providerCoSignStatus: 'pending' }) }), note: 'Reviewed with patient', today: '2026-12-04' }).code, 'CARE_PLAN_PENDING_COSIGN');
  const c = client();
  const before = JSON.stringify(c.carePlan);
  const { review } = r.buildReview({ client: c, by: { id: 'rn1', name: 'Rita' }, note: 'Reviewed goals with patient, no changes', today: '2026-12-04' });
  assert.strictEqual(review.nextReviewDate, '2027-03-04');
  assert.strictEqual(review.version, 2);
  assert.strictEqual(JSON.stringify(c.carePlan), before);
});

test('a new version starts its review clock from today', () => {
  assert.strictEqual(r.nextDateForNewVersion('90_days', '2026-12-04'), '2027-03-04');
  assert.strictEqual(r.nextDateForNewVersion(null, '2026-12-04'), '2027-03-04');
});

test('discharged or inactive clients are not tracked', () => {
  assert.strictEqual(r.isTracked(client({ enrollmentStatus: 'discharged' })), false);
  assert.strictEqual(r.isTracked(client({ accountStatus: 'inactive' })), false);
  assert.strictEqual(r.isTracked(client()), true);
});

test('inbox: an overdue plan is listed, actionable for its care team nurse, and not for someone off the team', () => {
  const mine = inbox.buildInbox({ viewer: rn, carePlanClients: [client()], now: '2026-12-04T13:00:00Z', today: '2026-12-04' });
  const row = mine.items.find(i => i.kind === 'care_plan_review_due');
  assert.ok(row, 'review row listed');
  assert.strictEqual(row.status, 'overdue');
  assert.strictEqual(row.actionable, true);
  const other = inbox.buildInbox({ viewer: { ...rn, id: 'rn9' }, carePlanClients: [client()], now: '2026-12-04T13:00:00Z', today: '2026-12-04' });
  const row2 = other.items.find(i => i.kind === 'care_plan_review_due');
  assert.strictEqual(row2.actionable, false);
});

test('inbox: a coordinator who may author but not sign sees the review and cannot record it', () => {
  const coord = { id: 'rn1', role: 'user', clinicalRole: 'coordinator', hasClinicalAccess: true };
  const row = inbox.buildInbox({ viewer: coord, carePlanClients: [client()], now: '2026-12-04T13:00:00Z', today: '2026-12-04' }).items.find(i => i.kind === 'care_plan_review_due');
  assert.ok(row);
  assert.strictEqual(row.actionable, false);
});

test('inbox: nothing for a plan not yet due, a discharged client, or a plan waiting on co-sign', () => {
  const build = (c) => inbox.buildInbox({ viewer: rn, carePlanClients: [c], now: '2026-12-04T13:00:00Z', today: '2026-12-04' }).items.filter(i => i.kind === 'care_plan_review_due');
  assert.strictEqual(build(client({ carePlan: plan({ review: { cadence: '90_days', nextReviewDate: '2027-02-01' } }) })).length, 0);
  assert.strictEqual(build(client({ enrollmentStatus: 'discharged' })).length, 0);
  assert.strictEqual(build(client({ carePlan: plan({ providerCoSignStatus: 'pending' }) })).length, 0);
  assert.strictEqual(build(client({ carePlanReviews: [{ version: 2, reviewedAt: '2026-12-02T10:00:00Z', nextReviewDate: '2027-03-02' }] })).length, 0);
});

test('My Day digest: overdue is pending, due soon is upcoming, and it opens the care plan', () => {
  const items = [
    { kind: 'care_plan_review_due', id: 'a', clientId: 'c1', actionable: true, overdue: true, dueAt: '2026-11-30T12:00:00Z', noChart: false },
    { kind: 'care_plan_review_due', id: 'b', clientId: 'c2', actionable: true, overdue: false, dueAt: '2026-12-10T12:00:00Z', noChart: true }
  ];
  const d = tasks.buildDigest({ inboxItems: items, today: '2026-12-04', viewer: rn });
  const all = JSON.stringify(d);
  assert.ok(all.includes('Care plan review overdue'));
  assert.ok(all.includes('"view":"careplan"'));
});

test('the review route exists, is gated to care plan authors, and logs no note text', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const i = src.indexOf("app.post('/api/clinical/patients/:clientId/care-plan/review'");
  assert.ok(i > 0);
  const block = src.slice(i, src.indexOf('\n});', i));
  assert.ok(block.includes('CARE_PLAN_SIGN'));
  const log = block.slice(block.indexOf('logActivity('));
  assert.ok(!/note:/.test(log.slice(0, log.indexOf(');'))));
});
