'use strict';
// Quest lab orders, results matched by requisition number, and key lab values
// (owner, 2026-11-30 / 2026-12-04). Behaviour first, wiring after.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const lab = require('../labOrders');
const results = require('../clinicalResults');
const orderReq = require('../orderRequisitions');
const repo = require('../clinicalRepository');
const patientRead = require('../patientReadRepository');

const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const SERVER_RAW = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const SERVER = strip(SERVER_RAW);
const PAGE = strip(fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8'));

const actor = { id: 'u1', name: 'Test Nurse' };
const labOrder = (over = {}) => ({ id: 'o1', clientId: 'c1', orderType: 'lab', status: 'ordered', orderReference: 'GFC-ORD-AAAA', tests: ['CMP'],
  lab: lab.buildLabDetails({ collection: 'in_house' }).lab, ...over });

// ---- ordering ----------------------------------------------------------
test('a new lab defaults to Quest with no ABN, and another lab must be named', () => {
  const b = lab.buildLabDetails({});
  assert.equal(b.lab.performingLab, 'quest');
  assert.equal(b.lab.abn, 'not_needed');
  assert.equal(b.lab.collection, null, 'the draw site may be decided later');
  assert.equal(lab.buildLabDetails({ performingLab: 'other' }).code, 'LAB_NO_NAME');
  assert.equal(lab.buildLabDetails({ collection: 'garage' }).code, 'LAB_BAD_COLLECTION');
  assert.equal(lab.buildLabDetails({ abn: 'maybe' }).code, 'LAB_BAD_ABN');
  assert.equal(lab.buildLabDetails({ performingLab: 'quest', labName: 'Labcorp' }).lab.labName, null, 'Quest carries no typed name');
});

test('buildOrder attaches the lab block to a lab and nothing else', () => {
  const mk = (orderType, extra) => repo.buildOrder({ id: 'o', clientId: 'c1', encounterUuid: 'e1', actor,
    encounterDiagnoses: [{ code: 'E11.9' }], input: { orderType, tests: ['CMP'], diagnosisCodes: ['E11.9'], ...extra } });
  const l = mk('lab', { collection: 'psc', fasting: true, billTo: 'insurance' });
  assert.equal(l.order.lab.collection, 'psc');
  assert.equal(l.order.lab.fasting, true);
  assert.equal(mk('lab', { performingLab: 'other' }).code, 'LAB_NO_NAME', 'a bad lab block refuses the order');
  assert.ok(!mk('procedure', { collection: 'psc' }).order.lab, 'a procedure carries no lab block');
});

// ---- requisition number --------------------------------------------------
test('submitted: Quest only, number normalized, ordered moves to submitted', () => {
  const r = lab.applyLabSubmitted({ order: labOrder(), requisitionNumber: ' ab 12-34 ', actor });
  assert.equal(r.order.status, 'submitted');
  assert.equal(r.order.lab.requisitionNumber, 'AB12-34');
  assert.equal(r.order.lab.submittedBy.name, 'Test Nurse');
  const other = labOrder({ lab: { ...labOrder().lab, performingLab: 'other', labName: 'Labcorp' } });
  assert.equal(lab.applyLabSubmitted({ order: other, requisitionNumber: 'AB1234', actor }).code, 'LAB_NOT_QUEST');
  assert.equal(lab.applyLabSubmitted({ order: labOrder(), requisitionNumber: '!!', actor }).code, 'LAB_BAD_REQUISITION');
  assert.equal(lab.applyLabSubmitted({ order: labOrder({ status: 'resulted' }), requisitionNumber: 'AB1234', actor }).code, 'ORDER_BAD_TRANSITION');
});

test('correcting a requisition keeps the old number, and a report carrying it still finds the order', () => {
  const first = lab.applyLabSubmitted({ order: labOrder(), requisitionNumber: 'AB1234', actor }).order;
  const fixed = lab.applyLabSubmitted({ order: first, requisitionNumber: 'AB1243', actor });
  assert.equal(fixed.corrected, true);
  assert.equal(fixed.order.lab.requisitionNumber, 'AB1243');
  assert.deepEqual(fixed.order.requisitionHistory.map(h => h.to), ['AB1234', 'AB1243']);
  const rows = [labOrder({ id: 'x' }), fixed.order];
  assert.equal(lab.findByRequisition(rows, 'ab1243').idx, 1);
  assert.equal(lab.findByRequisition(rows, 'AB1234').idx, 1, 'the old number still traces to the order');
  assert.equal(lab.findByRequisition(rows, 'ZZ9999').idx, -1);
  assert.equal(lab.applyLabSubmitted({ order: fixed.order, requisitionNumber: 'ab1243', actor }).code, 'LAB_REQUISITION_UNCHANGED');
});

// ---- collected -----------------------------------------------------------
test('collected: an ABN still waiting, or declined, stops the draw', () => {
  const needed = labOrder({ lab: { ...labOrder().lab, abn: 'needed' } });
  assert.equal(lab.applyLabCollected({ order: needed, input: {}, actor }).code, 'LAB_ABN_PENDING');
  const refused = labOrder({ lab: { ...labOrder().lab, abn: 'refused' } });
  assert.equal(lab.applyLabCollected({ order: refused, input: {}, actor }).code, 'LAB_ABN_REFUSED');
  const signed = labOrder({ lab: { ...labOrder().lab, abn: 'signed' } });
  assert.equal(lab.applyLabCollected({ order: signed, input: {}, actor }).order.status, 'collected');
});

test('collected: needs a draw site, refuses a future date, defaults to today in Georgia', () => {
  const noSite = labOrder({ lab: { ...labOrder().lab, collection: null } });
  assert.equal(lab.applyLabCollected({ order: noSite, input: {}, actor }).code, 'LAB_NO_COLLECTION');
  assert.equal(lab.applyLabCollected({ order: noSite, input: { collection: 'psc' }, actor }).order.lab.collection, 'psc');
  // 9:30 PM in Georgia on Dec 4 is already Dec 5 in UTC.
  const at = '2026-12-05T02:30:00Z';
  assert.equal(lab.applyLabCollected({ order: labOrder(), input: {}, actor, at }).order.lab.collectedAt, '2026-12-04');
  assert.equal(lab.applyLabCollected({ order: labOrder(), input: { collectedDate: '2026-12-05' }, actor, at }).code, 'LAB_COLLECTED_FUTURE');
  assert.equal(lab.applyLabCollected({ order: labOrder(), input: { collectedTime: '25:00' }, actor, at }).code, 'LAB_BAD_COLLECTED_TIME');
  const done = lab.applyLabCollected({ order: labOrder(), input: {}, actor, at }).order;
  assert.equal(lab.applyLabCollected({ order: done, input: {}, actor, at }).code, 'LAB_ALREADY_COLLECTED');
});

// ---- editing details -----------------------------------------------------
test('lab details: only the lab fields, kept in history, draw site locked once collected', () => {
  assert.equal(lab.applyLabDetailsEdit({ order: labOrder(), input: { tests: ['CBC'] }, actor }).code, 'LAB_DETAILS_FIELD_NOT_EDITABLE');
  const e = lab.applyLabDetailsEdit({ order: labOrder(), input: { fasting: true, abn: 'needed' }, actor });
  assert.equal(e.order.lab.fasting, true);
  assert.deepEqual(e.changes.map(c => c.field).sort(), ['abn', 'fasting']);
  assert.equal(e.order.labHistory.length, 1);
  const done = lab.applyLabCollected({ order: labOrder(), input: {}, actor }).order;
  assert.equal(lab.applyLabDetailsEdit({ order: done, input: { collection: 'psc' }, actor }).code, 'LAB_COLLECTION_LOCKED');
  assert.equal(lab.applyLabDetailsEdit({ order: labOrder({ status: 'resulted' }), input: { fasting: true }, actor }).code, 'LAB_DETAILS_LOCKED');
  assert.equal(lab.applyLabDetailsEdit({ order: labOrder(), input: { fasting: false }, actor }).code, 'LAB_DETAILS_UNCHANGED');
});

test('a lab follows the lab lifecycle and its overdue clock starts at the draw', () => {
  assert.deepEqual(repo.transitionsFor(labOrder()), lab.LAB_TRANSITIONS);
  const done = { ...lab.applyLabCollected({ order: labOrder(), input: { collectedDate: '2026-11-20' }, actor, at: '2026-11-21T15:00:00Z' }).order };
  assert.equal(orderReq.isAwaitingResult(done), true);
  assert.equal(orderReq.isAwaitingResult(labOrder()), false, 'nothing drawn or entered, nothing is late');
  const age = orderReq.overdueAgeDays(done, '2026-11-30T15:00:00Z');
  assert.ok(age >= 9 && age <= 10, `age from the draw, got ${age}`);
});

// ---- lab values ----------------------------------------------------------
test('lab values: catalog keys only, numbers only, in a sane range, no duplicates', () => {
  assert.equal(results.buildLabValues([{ key: 'a1c', value: '7.2' }]).values[0].value, 7.2);
  assert.equal(results.buildLabValues(JSON.stringify([{ key: 'ldl', value: 130, flag: 'H' }])).values[0].flag, 'H');
  assert.ok(results.buildLabValues([{ key: 'zinc', value: 1 }]).error);
  assert.ok(results.buildLabValues([{ key: 'a1c', value: 'high' }]).error);
  assert.ok(results.buildLabValues([{ key: 'a1c', value: 99 }]).error, 'an A1c of 99 is a typo');
  assert.ok(results.buildLabValues([{ key: 'a1c', value: 7 }, { key: 'a1c', value: 8 }]).error);
  assert.deepEqual(results.buildLabValues(undefined).values, []);
});

test('trends: one series per test, oldest first, with the change since last', () => {
  const t = results.buildLabTrends([
    { id: 'r2', resultDate: '2026-11-01', values: [{ key: 'a1c', value: 7.4 }] },
    { id: 'r1', resultDate: '2026-08-01', values: [{ key: 'a1c', value: 8.1 }, { key: 'ldl', value: 120 }] }
  ]);
  const a1c = t.find(s => s.key === 'a1c');
  assert.deepEqual(a1c.points.map(p => p.value), [8.1, 7.4]);
  assert.equal(a1c.latest.value, 7.4);
  assert.equal(a1c.change, -0.7);
  assert.equal(t.find(s => s.key === 'ldl').change, null);
});

test('a result carries values only on a lab, and the requisition from its order', () => {
  const base = { id: 'r', clientId: 'c1', actor, file: { fileName: 'q.pdf' },
    input: { interpretation: 'normal', resultDate: '2026-11-01', performedBy: 'Quest Diagnostics', summary: 'CMP normal', values: [{ key: 'glucose', value: 92 }] } };
  const imaging = base.input && results.buildResult({ ...base, order: { id: 'o9', orderType: 'imaging' } });
  assert.equal(imaging.code, 'RESULT_VALUES_NOT_LAB');
  const ok = results.buildResult({ ...base, order: { ...labOrder(), lab: { ...labOrder().lab, requisitionNumber: 'AB1234' } } });
  assert.equal(ok.result.requisitionNumber, 'AB1234');
  assert.equal(ok.result.values[0].value, 92);
});

test('the patient never gets lab values or the requisition number', () => {
  assert.ok(patientRead.RESULT_CLINICIAN_ONLY_FIELDS.includes('values'));
  assert.ok(patientRead.RESULT_CLINICIAN_ONLY_FIELDS.includes('requisitionNumber'));
});

// ---- wiring --------------------------------------------------------------
test('the three lab routes go through the care-team loader and the coordinator gate', () => {
  const at = SERVER.indexOf('const labStep = ');
  const body = SERVER.slice(at, SERVER.indexOf('\napp.post(', at));
  assert.match(body, /loadOrderForActor\(req\.params\.orderId, res, req\)/);
  assert.match(body, /refuseUnlessCoordinator\(req, res, order\)/);
  ['lab-submitted', 'collected'].forEach(p => assert.match(SERVER, new RegExp(`app\\.post\\('/api/clinical/orders/:orderId/${p}', authenticateToken, requireClinicalDocumenter, requireOrderCoordinator,\\s*labStep\\(`)));
  assert.match(SERVER, /app\.put\('\/api\/clinical\/orders\/:orderId\/lab-details', authenticateToken, requireClinicalDocumenter, requireOrderCoordinator,\s*labStep\(/);
});

test('one requisition number, one order; a report for another patient is refused', () => {
  assert.match(SERVER, /LAB_REQUISITION_IN_USE/);
  // The matching lives in one helper shared by the manual upload and the
  // incoming fax queue; both routes must call it.
  const at = SERVER.indexOf('const resolveInboundOrder = ');
  assert.ok(at > 0, 'the shared inbound matcher must exist');
  const route = SERVER.slice(at, SERVER.indexOf('\n};\n', at));
  assert.match(SERVER.slice(SERVER.indexOf("app.post('/api/clinical/patients/:clientId/results'")), /^[\s\S]{0,800}resolveInboundOrder\(client, req\.body \|\| \{\}\)/);
  assert.match(route, /labOrders\.findByRequisition\(rows, reqRaw\)/);
  assert.match(route, /rows\[hit\.idx\]\.clientId !== client\.id[\s\S]{0,200}LAB_REQUISITION_WRONG_PATIENT/);
});

test('the page names no lab vocabulary of its own and files values through one builder', () => {
  // Defaults name a value; the option LISTS and their labels are the server's.
  assert.ok(!/Drawn in-house|Quest patient service centre|ABN needed, not signed yet|GFC \(client bill\)/.test(PAGE), 'option labels are served, not restated');
  assert.ok(!/<option value="(in_house|psc|needed|signed|refused)"/.test(PAGE), 'no hand-written lab options');
  assert.match(SERVER_RAW, /labMeta: \{ options: labOrders\.labOptions\(\)/);
  assert.equal((PAGE.match(/api\.attachResult\([^)]*resultFormData\(r\)\)/g) || []).length, 2, 'both result forms use resultFormData');
  assert.match(PAGE, /api\.attachUnmatchedResult\(patient\.id, resultFormData\(f\)\)/);
  assert.match(PAGE, /const LabTrendsCard = /);
});

test('the page defaults dates to today in Georgia, not on the device', () => {
  // A coordinator working from another time zone would otherwise default a
  // collection date the server reads as tomorrow, and be refused.
  const page = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  assert.match(page, /const todayYmd = \(\) => GFC_TIME\.zonedParts\(new Date\(\)\)\.isoDate;/);
});
