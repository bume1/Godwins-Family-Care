// test/results_view.test.js — the lab results view rebuilt to EHR standard
// (owner review, 2026-12-05). Computed flags from reference ranges, a catalog
// that covers LFTs, the full CBC, Mg, Ca and psychiatric monitoring labs, a
// report never filed milder than its own numbers, a test name on every row,
// trends that carry the range and goal, acknowledging from the chart, opening
// the report, and the ordering provider's hold from the patient portal.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const results = require('../clinicalResults');

const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
const provider = { id: 'p1', name: 'Bethel Godwins', role: 'user', clinicalRole: 'provider', hasClinicalAccess: true };
const coordinator = { id: 'c9', name: 'Test Coordinator', role: 'user', clinicalRole: 'coordinator', hasClinicalAccess: true };
const labOrder = (over = {}) => ({ id: 'o1', clientId: 'c1', orderType: 'lab', status: 'ordered', orderReference: 'GFC-ORD-AAAA', tests: ['CMP', 'CBC'], ...over });
const baseInput = (over = {}) => ({ interpretation: 'normal', resultDate: '2026-12-01', performedBy: 'Quest Diagnostics', summary: 'Reviewed', ...over });

test('the catalog covers LFTs, the full CBC, Mg, Ca and psychiatric monitoring labs', () => {
  const keys = results.LAB_VALUE_CATALOG.map(c => c.key);
  ['ast', 'alt', 'alk_phos', 'bilirubin_total', 'albumin', 'wbc', 'rbc', 'hemoglobin', 'hematocrit', 'platelets', 'anc', 'mcv',
    'magnesium', 'calcium', 'lithium', 'valproate', 'clozapine', 'carbamazepine', 'prolactin', 'a1c', 'ldl', 'tsh']
    .forEach(k => assert.ok(keys.includes(k), `${k} is tracked`));
  const panels = results.LAB_PANELS.map(p => p.key);
  results.LAB_VALUE_CATALOG.forEach(c => assert.ok(panels.includes(c.panel), `${c.key} sits in a declared panel`));
  assert.strictEqual(new Set(keys).size, keys.length, 'no key twice');
});

test('flags are computed from the range, never taken from the form', () => {
  const v = results.buildLabValues([{ key: 'ldl', value: 162, flag: 'L' }, { key: 'potassium', value: 4.1, flag: 'H' }]).values;
  assert.strictEqual(v[0].flag, 'H', 'an LDL of 162 is high whatever the form said');
  assert.strictEqual(v[1].flag, null, 'a potassium of 4.1 is in range whatever the form said');
  assert.strictEqual(v[0].refHigh, 99);
  assert.strictEqual(v[0].rangeSource, 'catalog');
});

test('critical limits give HH and LL', () => {
  const v = results.buildLabValues([{ key: 'potassium', value: 6.6 }, { key: 'anc', value: 400 }, { key: 'lithium', value: 2.4 }, { key: 'sodium', value: 131 }]).values;
  assert.deepStrictEqual(v.map(x => x.flag), ['HH', 'LL', 'HH', 'L']);
});

test('the range printed on the report wins over the catalog', () => {
  const v = results.buildLabValues([{ key: 'alt', value: 50, refLow: '0', refHigh: '55' }]).values[0];
  assert.strictEqual(v.flag, null);
  assert.strictEqual(v.rangeSource, 'report');
  assert.strictEqual(v.refText, '0-55');
  assert.strictEqual(results.buildLabValues([{ key: 'alt', value: 50, refLow: 'x' }]).code, 'RESULT_RANGE_NOT_NUMBER');
  assert.strictEqual(results.buildLabValues([{ key: 'alt', value: 50, refLow: 60, refHigh: 10 }]).code, 'RESULT_RANGE_INVERTED');
});

test('sex-specific ranges apply when the chart records sex', () => {
  const f = results.buildLabValues([{ key: 'hemoglobin', value: 12.5 }], { sex: 'female' }).values[0];
  const m = results.buildLabValues([{ key: 'hemoglobin', value: 12.5 }], { sex: 'Male' }).values[0];
  assert.strictEqual(f.flag, null, '12.5 is normal for a woman');
  assert.strictEqual(m.flag, 'L', '12.5 is low for a man');
});

test('a report is never filed milder than its own numbers', () => {
  const below = results.buildResult({ id: 'r', clientId: 'c1', order: labOrder(), actor: provider, file: { fileName: 'q.pdf' },
    input: baseInput({ values: [{ key: 'potassium', value: 6.6 }] }) });
  assert.strictEqual(below.code, 'RESULT_INTERPRETATION_BELOW_VALUES');
  assert.match(below.error, /Potassium 6\.6 \(Critical high\)/);
  const abn = results.buildResult({ id: 'r', clientId: 'c1', order: labOrder(), actor: provider, file: { fileName: 'q.pdf' },
    input: baseInput({ interpretation: 'abnormal', values: [{ key: 'ldl', value: 162 }] }) });
  assert.ok(abn.result, 'abnormal is enough for a high LDL');
  const crit = results.buildResult({ id: 'r', clientId: 'c1', order: labOrder(), actor: provider, file: { fileName: 'q.pdf' },
    input: baseInput({ interpretation: 'critical', values: [{ key: 'ldl', value: 110 }] }) });
  assert.ok(crit.result, 'a clinician may always file more severe than the numbers');
});

test('a result carries a test name: typed, else the order, never the summary', () => {
  const typed = results.buildResult({ id: 'r', clientId: 'c1', order: labOrder(), actor: provider, file: { fileName: 'q.pdf' }, input: baseInput({ testName: 'Comprehensive metabolic panel', summary: 'See note' }) });
  assert.strictEqual(typed.result.testName, 'Comprehensive metabolic panel');
  const fromOrder = results.buildResult({ id: 'r', clientId: 'c1', order: labOrder(), actor: provider, file: { fileName: 'q.pdf' }, input: baseInput({ summary: 'See note' }) });
  assert.strictEqual(fromOrder.result.testName, 'CMP, CBC');
  assert.strictEqual(results.resultTitle({ summary: 'See note', document: { fileName: 'fax.pdf' } }), 'fax.pdf', 'an old row with no test name never shows its summary as a title');
  assert.strictEqual(results.orderTestName({ orderType: 'referral', referral: { specialty: 'Cardiology' } }), 'Consult: Cardiology');
});

test('abnormal values are listed by analyte', () => {
  const v = results.buildLabValues([{ key: 'ldl', value: 162 }, { key: 'hdl', value: 55 }, { key: 'a1c', value: 8.1 }]).values;
  assert.deepStrictEqual(results.abnormalValues(v).map(x => `${x.label} ${x.value} ${x.flag}`), ['LDL cholesterol 162 H', 'Hemoglobin A1c 8.1 H']);
  assert.strictEqual(results.interpretationFloor(v), 'abnormal');
  assert.strictEqual(results.interpretationFloor([{ flag: 'LL' }]), 'critical');
  assert.strictEqual(results.interpretationFloor([]), null);
});

test('trends carry the reference range and the goal line', () => {
  const t = results.buildLabTrends([
    { id: 'r1', resultDate: '2026-06-01', values: results.buildLabValues([{ key: 'a1c', value: 8.4 }]).values },
    { id: 'r2', resultDate: '2026-09-01', values: results.buildLabValues([{ key: 'a1c', value: 7.6 }]).values },
    // A row stored before ranges were recorded: no refLow/refHigh on it.
    { id: 'r0', resultDate: '2026-03-01', values: [{ key: 'ldl', value: 130, flag: 'H' }] }
  ]);
  const a1c = t.find(s => s.key === 'a1c');
  assert.strictEqual(a1c.refHigh, 5.6);
  assert.deepStrictEqual(a1c.goal, { below: 7, label: 'Goal <7%' });
  assert.strictEqual(a1c.panel, 'diabetes');
  const ldl = t.find(s => s.key === 'ldl');
  assert.strictEqual(ldl.refHigh, 99, 'an old row falls back to the catalog range');
  assert.strictEqual(ldl.points[0].flag, 'H', 'an old row keeps the flag it was stored with');
});

test('release: on filing by default, held for unmatched records and a held order', () => {
  const r = { receivedAt: '2026-12-01T10:00:00Z', unmatched: false };
  assert.strictEqual(results.releaseAtFiling({ result: r, order: labOrder() }), r.receivedAt);
  assert.strictEqual(results.releaseAtFiling({ result: { ...r, unmatched: true }, order: null }), null);
  assert.strictEqual(results.releaseAtFiling({ result: r, order: labOrder({ holdResultForReview: { reason: 'New diagnosis' } }) }), null);
});

test('a hold is a provider decision, needs a reason, and ends when the result is filed', () => {
  assert.strictEqual(results.applyResultHold({ order: labOrder(), actor: coordinator, input: { hold: true, reason: 'x' } }).status, 403);
  assert.strictEqual(results.applyResultHold({ order: labOrder(), actor: provider, input: { hold: true } }).code, 'RESULT_HOLD_NO_REASON');
  const set = results.applyResultHold({ order: labOrder(), actor: provider, input: { hold: true, reason: 'Possible new malignancy; tell in person' } });
  assert.strictEqual(set.order.holdResultForReview.reason, 'Possible new malignancy; tell in person');
  assert.strictEqual(set.order.resultHoldHistory.length, 1);
  const off = results.applyResultHold({ order: set.order, actor: provider, input: { hold: false } });
  assert.strictEqual(off.order.holdResultForReview, null);
  assert.strictEqual(off.order.resultHoldHistory.length, 2, 'removing a hold is kept in its history');
  assert.strictEqual(results.applyResultHold({ order: labOrder({ status: 'resulted' }), actor: provider, input: { hold: true, reason: 'x' } }).code, 'RESULT_HOLD_TOO_LATE');
});

// ---- wiring --------------------------------------------------------------
test('filing uses the release rule, and the review releases a held result', () => {
  assert.match(SERVER, /result\.releasedToPatientAt = clinicalResults\.releaseAtFiling\(\{ result, order \}\);/);
  assert.match(SERVER, /result\.heldForReview = !result\.releasedToPatientAt;/);
  assert.match(SERVER, /\(applied\.result\.unmatched \|\| applied\.result\.heldForReview\) && !applied\.result\.releasedToPatientAt/);
  assert.ok(!/result\.releasedToPatientAt = result\.unmatched \? null : result\.receivedAt/.test(SERVER), 'the old unconditional release is gone');
});

test('filing passes the patient\'s sex so the right range is used', () => {
  assert.match(SERVER, /clinicalResults\.buildResult\(\{[\s\S]{0,300}sex: \(client\.intake && client\.intake\.gender\) \|\| client\.gender \|\| null/);
});

test('the report opens through a care-team scoped, audited read', () => {
  const at = SERVER.indexOf("app.get('/api/clinical/results/:resultId/document', authenticateToken, requireClinicalRead,");
  assert.ok(at > 0);
  const body = SERVER.slice(at, SERVER.indexOf('\n});', at));
  assert.match(body, /refuseOutsideCareTeam\(req, res, r\.clientId\)/);
  assert.match(body, /logActivity\([^)]*'result_document_opened'/);
  assert.match(body, /X-Content-Type-Options', 'nosniff'/);
  assert.match(PAGE, /\/api\/clinical\/results\/\$\{encodeURIComponent\(resultId\)\}\/document/);
});

test('the hold route is a clinical write through the care-team loader, and logs no reason', () => {
  const at = SERVER.indexOf("app.post('/api/clinical/orders/:orderId/result-hold', authenticateToken, requireClinicalWrite,");
  assert.ok(at > 0);
  const body = SERVER.slice(at, SERVER.indexOf('\n});', at));
  assert.match(body, /loadOrderForActor\(req\.params\.orderId, res, req\)/);
  assert.match(body, /clinicalResults\.applyResultHold/);
  assert.ok(!/reason/.test(body.slice(body.indexOf('logActivity'), body.indexOf('res.json'))), 'the reason never reaches the audit log');
});

test('the chart\'s Results tab acknowledges with the same form the inbox uses', () => {
  const tab = PAGE.slice(PAGE.indexOf('const ResultsTab = ('), PAGE.indexOf('// ---- D5 TIMELINE'));
  assert.match(tab, /<ResultDetail r=\{r\}/);
  const detail = PAGE.slice(PAGE.indexOf('const ResultDetail = ('), PAGE.indexOf('const LabTrendChart = ('));
  assert.match(detail, /<ResultAckForm r=\{r\}/);
  assert.match(detail, /<ViewReportButton r=\{r\}/);
  const inbox = PAGE.slice(PAGE.indexOf('const ResultsInbox = ('), PAGE.indexOf('// SESSION 4.10 — OVERDUE ORDERS'));
  assert.match(inbox, /<ResultAckForm r=\{r\}/);
  assert.match(inbox, /<ViewReportButton r=\{r\}/);
  // The server answers whether this viewer may acknowledge from the chart.
  assert.match(SERVER, /canAcknowledge: !r\.acknowledgedAt && clinicalResults\.canAcknowledge\(req\.user, r\.interpretation\)/);
});

test('the inbox icon follows the kind of result, never a flask for everything', () => {
  const inbox = PAGE.slice(PAGE.indexOf('const ResultsInbox = ('), PAGE.indexOf('// SESSION 4.10 — OVERDUE ORDERS'));
  assert.ok(!/ti ti-flask text-\[20px\]/.test(inbox), 'no hard-coded flask on a row');
  assert.match(inbox, /resultIcon\(r\)/);
  assert.match(PAGE, /const RESULT_KIND_ICON = \{ lab: 'ti-flask', imaging: 'ti-scan'/);
});

test('the page computes the flag the way the server does, and offers no flag picker', () => {
  const rows = PAGE.slice(PAGE.indexOf('const LabValueRows = ('), PAGE.indexOf('const labValuesPayload = '));
  assert.ok(!/<option value="H">High<\/option>/.test(rows), 'no hand-picked flag');
  assert.match(rows, /labComputeFlag\(v, entry, labRowRange\(entry, r, sex\)\)/);
  assert.ok(!/flag:/.test(PAGE.slice(PAGE.indexOf('const labValuesPayload = '), PAGE.indexOf('const resultFormData = '))), 'no flag is sent');
});

test('the trends card draws a range band and a goal line, with a table view', () => {
  const chart = PAGE.slice(PAGE.indexOf('const LabTrendChart = ('), PAGE.indexOf('const LabTrendsCard = ('));
  assert.match(chart, /<rect x=\{L\} y=\{bandTop\}/);
  assert.match(chart, /strokeDasharray="5 4"/);
  assert.match(PAGE, /data-testid="lab-trends-table"/);
});
