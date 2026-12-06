'use strict';
// Owner, 2026-12-06: results given to patients line up with the clinician
// Results view: the ordered test name, and each value with range and High/Low.
const test = require('node:test');
const assert = require('node:assert');
const pub = require('../patientPublish');
const read = require('../patientReadRepository');

const base = { id: 'r1', clientId: 'c1', orderType: 'lab', testName: 'Comprehensive metabolic panel', resultDate: '2026-12-05', releasedToPatientAt: '2026-12-05T15:00:00Z',
  interpretation: 'critical', summary: 'K 6.4 HH call', followUpNote: 'called pt', requisitionNumber: 'AB1',
  values: [
    { key: 'k', label: 'Potassium', unit: 'mmol/L', value: 6.4, flag: 'HH', refText: '3.5–5.1', rangeSource: 'report' },
    { key: 'na', label: 'Sodium', unit: 'mmol/L', value: 139, flag: null, refText: '135–145', rangeSource: 'catalog' },
    { key: 'glu', label: 'Glucose', unit: 'mg/dL', value: 62, flag: 'L', refText: '70–99' }
  ] };

test('the patient sees the test name and each value with range and High/Low', () => {
  const out = read.filterRow('result', 'full', pub.resultForPatient(base));
  assert.strictEqual(out.testName, 'Comprehensive metabolic panel');
  assert.deepStrictEqual(out.labValues, [
    { label: 'Potassium', value: 6.4, unit: 'mmol/L', range: '3.5–5.1', flag: 'High' },
    { label: 'Sodium', value: 139, unit: 'mmol/L', range: '135–145', flag: null },
    { label: 'Glucose', value: 62, unit: 'mg/dL', range: '70–99', flag: 'Low' }
  ]);
});

test('the care team\'s call, notes and internals still never reach the patient', () => {
  const out = read.filterRow('result', 'full', pub.resultForPatient(base));
  for (const k of ['interpretation', 'summary', 'followUpNote', 'requisitionNumber', 'values']) assert.ok(!(k in out), k);
  for (const v of out.labValues) { assert.ok(!('rangeSource' in v)); assert.ok(!('key' in v)); assert.ok(!['HH', 'LL', 'Critical'].includes(v.flag)); }
});

test('a result not released shows nothing; one with no values shows an empty list', () => {
  assert.strictEqual(pub.resultForPatient({ ...base, releasedToPatientAt: null }), null);
  assert.deepStrictEqual(pub.resultForPatient({ ...base, values: undefined }).labValues, []);
});

test('the portal shows the test name and the values table', () => {
  const page = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'portal.html'), 'utf8');
  assert.match(page, /\{r\.testName \|\| r\.label\}/);
  assert.match(page, /r\.labValues\.map\(/);
});
