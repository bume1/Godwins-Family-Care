'use strict';
// Reorder (owner, 2026-12-07): providers place a copy of an earlier order, care
// coordinators draft one for a clinician to sign, nobody else sees it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const reorder = require('../orderReorder');

const root = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const page = fs.readFileSync(path.join(root, 'public', 'clinical.html'), 'utf8');

const LAB = {
  id: 'o-1', clientId: 'c-1', orderType: 'lab', orderReference: 'GFC-ORD-ABCDEF', status: 'resulted',
  tests: ['CBC', 'CMP'], priority: 'routine', diagnosisCodes: ['E11.9', 'I10'], notes: 'TEST note',
  lab: { performingLab: 'quest', labName: null, collection: 'in_house', fasting: true, billTo: 'medicare', abn: 'not_needed', specimenNotes: 'SST' },
  sends: [{ at: '2026-12-01' }], statusHistory: [{ status: 'ordered' }], idempotencyKey: 'k', createdAt: '2026-12-01T10:00:00Z'
};

test('who may reorder: provider places, coordinator drafts, others none', () => {
  assert.strictEqual(reorder.reorderModeFor({ id: 'p', role: 'user', clinicalRole: 'provider', hasClinicalAccess: true }), 'place');
  assert.strictEqual(reorder.reorderModeFor({ id: 'c', role: 'user', clinicalRole: 'coordinator', hasClinicalAccess: true }), 'draft');
  for (const cr of ['rn', 'lcsw', 'lmsw', 'readOnly']) {
    assert.strictEqual(reorder.reorderModeFor({ id: 'x', role: 'user', clinicalRole: cr, hasClinicalAccess: true }), null, cr);
  }
  assert.strictEqual(reorder.reorderModeFor(null), null);
});

test('a lab reorder copies the order and none of its history', () => {
  const r = reorder.reorderPayload(LAB, { sourceDiagnoses: [{ code: 'E11.9', description: 'Type 2 diabetes' }] });
  const p = r.payload;
  assert.strictEqual(p.orderType, 'lab');
  assert.strictEqual(p.tests, 'CBC\nCMP');
  assert.deepStrictEqual(p.diagnosisCodes, ['E11.9', 'I10']);
  assert.deepStrictEqual(p.addDiagnoses, [{ code: 'E11.9', description: 'Type 2 diabetes' }, { code: 'I10', description: '' }]);
  assert.strictEqual(p.fasting, true);
  assert.strictEqual(p.collection, 'in_house');
  assert.strictEqual(p.reorderOf, 'o-1');
  for (const k of ['id', 'status', 'sends', 'statusHistory', 'idempotencyKey', 'orderReference', 'createdAt', 'standingOrderId']) {
    assert.ok(!(k in p), `${k} must not be copied`);
  }
});

test('an outside referral keeps where it goes but not its prior-auth number', () => {
  const p = reorder.reorderPayload({
    id: 'o-2', orderType: 'referral', diagnosisCodes: ['M54.5'], priority: 'urgent',
    referral: { destination: 'external', referralProviderId: 'rp-1', specialty: 'Physical therapy', reason: 'Back pain',
      clinicalSummary: 'TEST summary', receivingPractice: 'TEST PT', receivingFax: '4045550123', priorAuthRequired: true, priorAuthNumber: 'PA-123' }
  }).payload;
  assert.strictEqual(p.destination, 'external');
  assert.strictEqual(p.referTo, 'saved:rp-1');
  assert.strictEqual(p.receivingFax, '4045550123');
  assert.strictEqual(p.agencyPending, false);
  assert.strictEqual(p.priorAuthRequired, true);
  assert.ok(!('priorAuthNumber' in p));
  assert.strictEqual(p.saveProvider, false);
});

test('an internal referral goes back to the same colleague', () => {
  const p = reorder.reorderPayload({ id: 'o-3', orderType: 'referral', diagnosisCodes: ['F32.9'],
    referral: { destination: 'internal', assignedTo: { id: 'u-9', name: 'TEST LCSW' }, specialty: 'Counseling', reason: 'Mood', clinicalSummary: 'TEST' } }).payload;
  assert.strictEqual(p.destination, 'internal');
  assert.strictEqual(p.assigneeId, 'u-9');
  assert.strictEqual(p.referTo, 'team:u-9');
});

test('a DME reorder asks for the face-to-face date again', () => {
  const p = reorder.reorderPayload({ id: 'o-4', orderType: 'dme', diagnosisCodes: ['R26.81'],
    dme: { itemDescription: 'Walker', quantity: 1, supplierName: 'TEST DME', supplierFax: '4045550123', lengthOfNeed: '99 months',
      requiresF2F: true, faceToFaceDate: '2026-11-01', orderDate: '2026-11-02', requiresWOPD: false } }).payload;
  assert.strictEqual(p.itemDescription, 'Walker');
  assert.strictEqual(p.quantity, '1');
  assert.strictEqual(p.requiresF2F, true);
  assert.strictEqual(p.faceToFaceDate, '');
  assert.ok(!('orderDate' in p));
});

test('a screening or unknown type is refused', () => {
  assert.strictEqual(reorder.reorderPayload({ id: 'x', orderType: 'screening' }).code, 'REORDER_TYPE');
  assert.strictEqual(reorder.reorderPayload(null).code, 'ORDER_NOT_FOUND');
});

test('the copied-from link only names an order of the same patient', () => {
  const orders = [{ id: 'o-1', clientId: 'c-1', orderReference: 'GFC-ORD-ABCDEF' }, { id: 'o-9', clientId: 'c-2' }];
  assert.deepStrictEqual(reorder.reorderOfFor({ reorderOf: 'o-1' }, orders, 'c-1'), { orderId: 'o-1', orderReference: 'GFC-ORD-ABCDEF' });
  assert.strictEqual(reorder.reorderOfFor({ reorderOf: 'o-9' }, orders, 'c-1'), null);
  assert.strictEqual(reorder.reorderOfFor({ reorderOf: 'o-1"><' }, orders, 'c-1'), null);
});

test('the route refuses anyone who may not reorder, and places nothing', () => {
  const start = server.indexOf("app.get('/api/clinical/orders/:orderId/as-reorder'");
  assert.ok(start > 0);
  const block = server.slice(start, server.indexOf('\napp.', start + 10));
  assert.match(block, /reorderModeFor\(req\.user\)/);
  assert.match(block, /if \(!mode\)[\s\S]*?403/);
  assert.match(block, /loadOrderForActor/);
  assert.doesNotMatch(block, /db\.set\(|placeOrderHandler|buildDraft/);
});

test('the order route records which order a reorder copied', () => {
  const start = server.indexOf('placeOrderHandler = async');
  const block = server.slice(start, start + 20000);
  assert.match(block, /if \(reorderOf\) built\.order\.reorderOf = reorderOf;/);
  assert.match(block, /reorderOfFor\(req\.body, await loadRows\('clinical_orders'\), ctx\.client\.id\)/);
});

test('the page decides nothing: it reads the mode the server serves', () => {
  assert.match(server, /reorderMode: orderReorder\.reorderModeFor\(req\.user\)/);
  assert.match(page, /data\.placement\.reorderMode/);
  assert.doesNotMatch(page, /clinicalRole === 'coordinator'[\s\S]{0,80}[Rr]eorder/);
  assert.match(page, /reorder=\{reorder && reorder\.mode === 'draft'/);
  assert.match(page, /reorder=\{reorder && reorder\.mode === 'place'/);
});
