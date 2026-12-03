// The fill check (owner, 2026-12-03): after "Sent in iPrescribe" the care
// coordinator checks the prescription in iPrescribe and records what he saw.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const rx = require('../rxTransmission');
const roles = require('../clinicalRoles');
const inbox = require('../clinicalInbox');

const holder = { id: 'u-bethel', name: 'Bethel Godwins' };
const coord = { id: 'u-eldeeb', name: 'Muhamed Eldeeb', clinicalRole: 'coordinator', role: 'staff' };
const sent = { id: 'rx1', clientId: 'c1', drug: 'Lisinopril', dose: '10 mg', transmission: 'sent', prescriber: holder, sentBy: holder, sentAt: '2026-12-03T10:00:00Z', createdAt: '2026-12-03T09:00:00Z' };

test('the coordinator, an RN and a provider may check; LMSW and read-only may not', () => {
  assert.equal(roles.can({ clinicalRole: 'coordinator' }, 'rxFillCheck'), true);
  assert.equal(roles.can({ clinicalRole: 'rn' }, 'rxFillCheck'), true);
  assert.equal(roles.can({ clinicalRole: 'provider' }, 'rxFillCheck'), true);
  assert.equal(roles.can({ clinicalRole: 'lmsw' }, 'rxFillCheck'), false);
  assert.equal(roles.can({ clinicalRole: 'readOnly' }, 'rxFillCheck'), false);
  // The check is not prescribing: the coordinator still cannot prescribe.
  assert.equal(roles.can({ clinicalRole: 'coordinator' }, 'prescribe'), false);
});

test('only a sent prescription can be checked', () => {
  for (const t of ['pending', 'not_sent', 'none']) {
    const r = rx.applyFillCheck({ rx: { ...sent, transmission: t }, result: 'correct', actor: coord, canCheck: true });
    assert.equal(r.code, 'RX_FILL_NOT_SENT');
  }
});

test('correct is stamped with who and when, and kept in history', () => {
  const r = rx.applyFillCheck({ rx: sent, result: 'correct', actor: coord, canCheck: true, at: '2026-12-03T12:00:00Z' });
  assert.equal(r.rx.fillCheck.result, 'correct');
  assert.deepEqual(r.rx.fillCheck.by, { id: 'u-eldeeb', name: 'Muhamed Eldeeb' });
  assert.equal(r.rx.fillCheckHistory.length, 1);
  assert.equal(rx.needsFillCheck(r.rx), false);
});

test('a viewer without the capability is refused', () => {
  const r = rx.applyFillCheck({ rx: sent, result: 'correct', actor: coord, canCheck: false });
  assert.equal(r.code, 'RX_FILL_NOT_PERMITTED');
  assert.equal(r.status, 403);
});

test('a problem needs a reason and a note', () => {
  assert.equal(rx.applyFillCheck({ rx: sent, result: 'problem', actor: coord, canCheck: true, note: 'x' }).code, 'RX_FILL_PROBLEM_REASON');
  assert.equal(rx.applyFillCheck({ rx: sent, result: 'problem', problem: 'details_differ', actor: coord, canCheck: true, note: '  ' }).code, 'RX_FILL_PROBLEM_NOTE');
  const ok = rx.applyFillCheck({ rx: sent, result: 'problem', problem: 'details_differ', actor: coord, canCheck: true, note: 'iPrescribe shows 30, app says 90' });
  assert.equal(ok.rx.fillCheck.problem, 'details_differ');
});

test('only the prescriber of record resolves a problem, with a note, and it goes back to be checked', () => {
  const p = rx.applyFillCheck({ rx: sent, result: 'problem', problem: 'transmission_failed', actor: coord, canCheck: true, note: 'Failed' }).rx;
  assert.equal(rx.applyFillCheck({ rx: p, result: 'resolved', actor: coord, canCheck: true, note: 'x' }).code, 'RX_FILL_NOT_PRESCRIBER');
  assert.equal(rx.applyFillCheck({ rx: p, result: 'resolved', actor: holder, note: '' }).code, 'RX_FILL_RESOLVE_NOTE');
  const fixed = rx.applyFillCheck({ rx: p, result: 'resolved', actor: holder, note: 'Resent' }).rx;
  assert.equal(fixed.fillCheck.result, 'resolved');
  assert.equal(fixed.fillCheckHistory.length, 2);
  assert.equal(rx.needsFillCheck(fixed), true);
  // Nothing to resolve on a prescription with no open problem.
  assert.equal(rx.applyFillCheck({ rx: sent, result: 'resolved', actor: holder, note: 'x' }).code, 'RX_FILL_NO_PROBLEM');
});

test('an unknown result is refused', () => {
  assert.equal(rx.applyFillCheck({ rx: sent, result: 'maybe', actor: coord, canCheck: true }).code, 'RX_FILL_BAD_RESULT');
});

test('inbox: a sent, unchecked prescription waits on the coordinator only', () => {
  const forCoord = inbox.buildInbox({ viewer: coord, prescriptions: [sent], patientNames: new Map([['c1', 'Ada']]) });
  const it = forCoord.items.find(i => i.kind === 'rx_to_check');
  assert.ok(it, 'coordinator sees the check');
  assert.equal(it.actionable, true);
  const forHolder = inbox.buildInbox({ viewer: { ...holder, clinicalRole: 'provider' }, prescriptions: [sent] });
  assert.equal(forHolder.items.some(i => i.kind === 'rx_to_check'), false, 'not put in front of the prescriber');
  const checked = { ...sent, fillCheck: { result: 'correct' } };
  assert.equal(inbox.buildInbox({ viewer: coord, prescriptions: [checked] }).items.length, 0);
});

test('inbox: a problem waits on the prescriber by name', () => {
  const p = { ...sent, fillCheck: { result: 'problem', problem: 'details_differ', note: 'qty differs', by: { name: 'Muhamed Eldeeb' }, at: '2026-12-03T12:00:00Z' } };
  const forHolder = inbox.buildInbox({ viewer: { ...holder, clinicalRole: 'provider' }, prescriptions: [p] });
  const it = forHolder.items.find(i => i.kind === 'rx_fill_problem');
  assert.equal(it.actionable, true);
  assert.equal(it.waitingOn, 'you');
  const forCoord = inbox.buildInbox({ viewer: coord, prescriptions: [p] });
  const c = forCoord.items.find(i => i.kind === 'rx_fill_problem');
  assert.equal(c.actionable, false);
  assert.equal(c.waitingOn, 'Bethel Godwins');
});
