'use strict';
// The patient's share after insurance, read from the latest 835 for a claim.
// The app drafts a statement; a person sends it. These tests pin how the share
// is worked out and what happens when the payer changes its mind.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const billing = require('../patientBilling');

const era = (over = {}) => ({
  source: '835', at: '2026-12-01T10:00:00Z', fileId: 'f1', statusCode: '1',
  patientRespCents: 2153, payerName: 'UHC',
  adjustments: [{ group: 'PR', reason: '2', amountCents: 2153 }, { group: 'CO', reason: '45', amountCents: 5000 }],
  ...over
});
const claim = (events, over = {}) => ({ id: 'c1', encounterUuid: 'e1', serviceDate: '2026-11-20', events, ...over });

test('coinsurance from PR-2 becomes one Coinsurance line; CO adjustments never bill the patient', () => {
  const s = billing.costShareFromClaim(claim([era()]), []);
  assert.strictEqual(s.totalCents, 2153);
  assert.deepStrictEqual(s.lines, [{ date: '2026-11-20', description: 'Coinsurance', amountCents: 2153 }]);
});

test('deductible, coinsurance and copay are separate lines', () => {
  const s = billing.costShareFromClaim(claim([era({ patientRespCents: 6000, adjustments: [
    { group: 'PR', reason: '1', amountCents: 3000 }, { group: 'PR', reason: '2', amountCents: 2000 }, { group: 'PR', reason: '3', amountCents: 1000 }] })]), []);
  assert.deepStrictEqual(s.lines.map(l => [l.description, l.amountCents]), [['Deductible', 3000], ['Coinsurance', 2000], ['Copay', 1000]]);
  assert.strictEqual(s.totalCents, 6000);
});

test('when PR parts do not add up to CLP05, the total wins as one line', () => {
  const s = billing.costShareFromClaim(claim([era({ patientRespCents: 5000, adjustments: [{ group: 'PR', reason: '2', amountCents: 1000 }] })]), []);
  assert.deepStrictEqual(s.lines, [{ date: '2026-11-20', description: 'Your share after insurance', amountCents: 5000 }]);
});

test('the LATEST 835 decides, not the first', () => {
  const s = billing.costShareFromClaim(claim([era({ at: '2026-12-03T00:00:00Z', patientRespCents: 900, adjustments: [{ group: 'PR', reason: '2', amountCents: 900 }] }), era()]), []);
  assert.strictEqual(s.totalCents, 900);
});

test('a reversal (status 22) owes nothing', () => {
  const s = billing.costShareFromClaim(claim([era(), era({ at: '2026-12-02T00:00:00Z', statusCode: '22' })]), []);
  assert.strictEqual(s.reversed, true);
  assert.strictEqual(s.totalCents, 0);
});

test('no 835 means no answer, not zero', () => {
  assert.strictEqual(billing.costShareFromClaim(claim([{ source: '277CA', at: 'x' }]), []), null);
});

test('a copay already billed for the same visit is credited, never billed twice', () => {
  const copay = { kind: 'copay', encounterUuid: 'e1', status: 'paid', totalCents: 2000 };
  const s = billing.costShareFromClaim(claim([era()]), [copay]);
  assert.strictEqual(s.totalCents, 153);
  assert.strictEqual(s.lines[s.lines.length - 1].description, billing.COPAY_CREDIT_LABEL);
  assert.strictEqual(s.overbilledCents, 0);
});

test('a copay larger than the share is capped and the overbilling is reported', () => {
  const copay = { kind: 'copay', encounterUuid: 'e1', status: 'open', totalCents: 3000 };
  const s = billing.costShareFromClaim(claim([era()]), [copay]);
  assert.strictEqual(s.totalCents, 0);
  assert.strictEqual(s.overbilledCents, 847);
});

test('a copay for another visit, or a voided or draft copay, is not credited', () => {
  for (const c of [{ kind: 'copay', encounterUuid: 'e2', status: 'paid', totalCents: 2000 },
    { kind: 'copay', encounterUuid: 'e1', status: 'void', totalCents: 2000 },
    { kind: 'copay', encounterUuid: 'e1', status: 'draft', totalCents: 2000 }]) {
    assert.strictEqual(billing.costShareFromClaim(claim([era()]), [c]).totalCents, 2153);
  }
});

test('plan: create when nothing exists and the patient owes', () => {
  assert.strictEqual(billing.planCostShare({ claim: claim([era()]), invoices: [] }).action, 'create');
});

test('plan: QMB is never billed; a draft for a QMB patient is voided', () => {
  assert.strictEqual(billing.planCostShare({ claim: claim([era()]), invoices: [], qmbBlocked: true }).action, 'blocked');
  const draft = { kind: 'cost_share', claimId: 'c1', status: 'draft', lines: [], totalCents: 2153 };
  assert.strictEqual(billing.planCostShare({ claim: claim([era()]), invoices: [draft], qmbBlocked: true }).action, 'void');
});

test('plan: re-reading the same 835 changes nothing', () => {
  const s = billing.costShareFromClaim(claim([era()]), []);
  const draft = { kind: 'cost_share', claimId: 'c1', status: 'draft', lines: s.lines, totalCents: s.totalCents };
  assert.strictEqual(billing.planCostShare({ claim: claim([era()]), invoices: [draft] }).action, 'none');
});

test('plan: a draft follows a corrected 835, and is voided on a reversal', () => {
  const draft = { kind: 'cost_share', claimId: 'c1', status: 'draft', lines: [{ date: '2026-11-20', description: 'Coinsurance', amountCents: 100 }], totalCents: 100 };
  assert.strictEqual(billing.planCostShare({ claim: claim([era()]), invoices: [draft] }).action, 'update');
  assert.strictEqual(billing.planCostShare({ claim: claim([era({ statusCode: '22' })]), invoices: [draft] }).action, 'void');
});

test('plan: a SENT statement is never rewritten; billing is told it changed', () => {
  const sent = { kind: 'cost_share', claimId: 'c1', status: 'open', lines: [], totalCents: 100 };
  const p = billing.planCostShare({ claim: claim([era()]), invoices: [sent] });
  assert.strictEqual(p.action, 'changed_after_send');
});

test('cost_share is a cost-sharing kind for the QMB rule', () => {
  const ins = require('../insuranceEligibility');
  assert.ok(billing.KINDS.includes('cost_share'));
  const src = fs.readFileSync(path.join(__dirname, '..', 'insuranceEligibility.js'), 'utf8');
  assert.match(src, /COST_SHARE_KINDS[^\n]*'cost_share'/);
  assert.ok(ins);
});

test('the 835 ingest drafts statements and never notifies the patient while drafting', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = src.indexOf('const draftCostShareStatements = async');
  assert.ok(start > 0, 'draftCostShareStatements must exist');
  const end = src.indexOf('\n};\n', start);
  const body = src.slice(start, end).replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(body, /notifyStatement\s*\(/);
  assert.match(body, /status:\s*'draft'/);
  assert.match(src, /parsed\.type === '835' \? await draftCostShareStatements\(/);
});
