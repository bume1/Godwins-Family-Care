'use strict';
// Care coordinators work orders through, and imaging goes to an imaging centre
// (owner, 2026-12-03). A coordinator faxes, schedules and files results; the
// clinical decisions (placing, cancelling, prescribing, reviewing a result)
// stay with the licensed clinician. Imaging carries its own destination and
// can be placed before the centre is known.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const roles = require('../clinicalRoles');
const orderReq = require('../orderRequisitions');
const clinicalRepo = require('../clinicalRepository');
const clinicalTasks = require('../clinicalTasks');
const clinicalResults = require('../clinicalResults');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const CODE = (src) => src.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
const SERVER = CODE(read('server.js'));
const PAGE = read('public/clinical.html');

const PROVIDER = { id: 'p1', name: 'Bethel Godwins', role: 'user', clinicalRole: 'provider', npi: '1234567893' };
const RN = { id: 'rn1', name: 'Rita Nurse', role: 'user', clinicalRole: 'rn' };
const COORD = { id: 'cc1', name: 'Care Coordinator', role: 'user', clinicalRole: 'coordinator' };
const READ_ONLY = { id: 'ro1', name: 'Reader', role: 'caseManager', clinicalRole: 'readOnly' };
const AT = '2026-12-03T15:00:00.000Z';
const DX = [{ code: 'M54.5', description: 'Low back pain' }];

const imaging = (extra = {}) => clinicalRepo.buildOrder({
  id: 'o-img', clientId: 'c1', puuid: 'pu1', encounterUuid: 'e1', actor: PROVIDER, encounterDiagnoses: DX, at: AT,
  input: { orderType: 'imaging', tests: ['X-ray lumbar spine 2 views'], diagnosisCodes: ['M54.5'], priority: 'routine', ...extra }
});

// ── Who may do what ─────────────────────────────────────────────────────────

test('a coordinator works an order through but never cancels it', () => {
  for (const t of ['lab', 'imaging', 'referral', 'dme']) {
    const order = { orderType: t, referral: t === 'referral' ? { destination: 'external' } : undefined };
    assert.equal(roles.canCoordinateOrder(COORD, order), true, `coordinate ${t}`);
    assert.equal(roles.canCancelOrder(COORD, order), false, `cancel ${t} is the clinician's`);
  }
  assert.match(roles.cancelRefusal(COORD, { orderType: 'lab' }).error, /clinical decision/);
  // An internal hand-off is the colleague's to accept, never the coordinator's to work.
  assert.equal(roles.canCoordinateOrder(COORD, { orderType: 'referral', referral: { destination: 'internal' } }), false);
  // The licensed roles are unchanged.
  assert.equal(roles.canCancelOrder(RN, { orderType: 'lab' }), true);
  assert.equal(roles.canCancelOrder(PROVIDER, { orderType: 'imaging' }), true);
  assert.equal(roles.canCoordinateOrder(READ_ONLY, { orderType: 'lab' }), false);
});

test('a coordinator still cannot place, prescribe or review', () => {
  const caps = Object.values(roles.CAPABILITIES);
  for (const cap of ['orderDirect', 'prescribe', 'acknowledgeAbnormalResult', 'orderStatusAdvance']) {
    if (caps.includes(cap)) assert.equal(roles.can(COORD, cap), false, cap);
  }
  assert.equal(roles.can(COORD, roles.CAPABILITIES.ORDER_COORDINATION), true);
  assert.equal(roles.can(RN, roles.CAPABILITIES.ORDER_COORDINATION), false, 'an RN works orders through orderStatusAdvance');
  assert.equal(roles.canEditOrderDestination(COORD), true, 'a coordinator updates the destination');
  assert.equal(roles.canManageTasks(COORD), true, 'and works to-dos');
});

test('the order routes admit a coordinator and then ask the order', () => {
  for (const r of ['sent', 'scheduled', 'result']) {
    const i = SERVER.indexOf(`app.post('/api/clinical/orders/:orderId/${r}'`);
    assert.ok(i > 0, r);
    assert.match(SERVER.slice(i, i + 200), /requireClinicalDocumenter/, `${r} admits a coordinator`);
  }
  const status = SERVER.slice(SERVER.indexOf("app.post('/api/clinical/orders/:orderId/status'"));
  assert.match(status.slice(0, 200), /requireClinicalWrite/, 'cancel stays behind the write gate');
  assert.match(SERVER, /cancel: clinicalRoles\.canCancelOrder\(user, o\)/);
});

// ── Imaging ─────────────────────────────────────────────────────────────────

test('imaging is placed with or without its centre; a typed fax must be real', () => {
  const pending = imaging().order;
  assert.equal(pending.imaging.facilityPending, true);
  assert.equal(orderReq.isAgencyPending(pending), true);
  const known = imaging({ facilityName: 'Northside Imaging', facilityFax: '(404) 555-0100', facilityPhone: '404-555-0101' }).order;
  assert.equal(known.imaging.facilityPending, false);
  assert.equal(known.imaging.facilityFax, '4045550100');
  assert.equal(orderReq.isAgencyPending(known), false);
  assert.equal(imaging({ facilityFax: '12345' }).code, 'IMAGING_BAD_FACILITY_FAX');
});

test('a pending imaging order cannot be faxed, and adding the centre clears it', () => {
  const pending = imaging().order;
  assert.equal(orderReq.applySend({ order: pending, actor: COORD, at: AT, input: {} }).code, 'ORDER_AGENCY_PENDING');
  const edited = orderReq.applyDestinationEdit({ order: pending, actor: COORD, at: AT,
    input: { facilityName: 'Northside Imaging', facilityFax: '4045550100' } });
  assert.ok(!edited.error, edited.error);
  assert.equal(edited.order.imaging.facilityPending, false);
  const sent = orderReq.applySend({ order: edited.order, actor: COORD, at: AT, input: {} });
  assert.ok(!sent.error, sent.error);
  assert.equal(sent.order.status, 'sent');
  assert.equal(sent.order.sends[0].channel, 'ringrx');
  assert.equal(sent.order.sends[0].recipientFax, '4045550100');
});

test('imaging is scheduled with a date and time, rescheduled, and a re-fax keeps it scheduled', () => {
  const order = imaging({ facilityName: 'Northside Imaging', facilityFax: '4045550100' }).order;
  assert.equal(orderReq.applyScheduled({ order, actor: COORD, appointmentDate: '' }).code, 'REFERRAL_NO_APPOINTMENT_DATE');
  assert.equal(orderReq.applyScheduled({ order, actor: COORD, appointmentDate: '2026-12-10', appointmentTime: '25:99' }).code, 'ORDER_BAD_APPOINTMENT_TIME');
  const s1 = orderReq.applyScheduled({ order, actor: COORD, appointmentDate: '2026-12-10', appointmentTime: '09:30', at: AT }).order;
  assert.equal(s1.status, 'scheduled');
  assert.equal(s1.imaging.appointmentDate, '2026-12-10');
  assert.equal(s1.imaging.appointmentTime, '09:30');
  const s2 = orderReq.applyScheduled({ order: s1, actor: COORD, appointmentDate: '2026-12-12', appointmentTime: '14:00', at: AT }).order;
  assert.equal(s2.imaging.appointmentDate, '2026-12-12', 'rescheduling moves the date');
  const resent = orderReq.applySend({ order: s2, actor: COORD, at: AT, input: {} }).order;
  assert.equal(resent.status, 'scheduled', 'a re-fax does not knock a scheduled order back to sent');
  assert.deepEqual(orderReq.IMAGING_TRANSITIONS.scheduled, ['resulted', 'cancelled']);
  assert.equal(clinicalRepo.transitionsFor({ orderType: 'imaging' }), orderReq.IMAGING_TRANSITIONS);
});

test('a lab still has no scheduled state', () => {
  const lab = clinicalRepo.buildOrder({ id: 'o-lab', clientId: 'c1', puuid: 'pu1', encounterUuid: 'e1', actor: PROVIDER, encounterDiagnoses: DX, at: AT,
    input: { orderType: 'lab', tests: ['CBC'], diagnosisCodes: ['M54.5'] } }).order;
  assert.equal(orderReq.applyScheduled({ order: lab, actor: COORD, appointmentDate: '2026-12-10' }).code, 'ORDER_NOT_SCHEDULABLE');
});

// ── RingRx and the asks ─────────────────────────────────────────────────────

test('RingRx is the default fax channel and the default inbound route', () => {
  assert.equal(orderReq.DEFAULT_SEND_CHANNEL, 'ringrx');
  assert.ok(orderReq.FAX_SEND_CHANNELS.includes('ringrx'));
  assert.match(read('clinicalResults.js'), /ringrx_inbox/);
  assert.ok(!/fax it from Doximity/i.test(PAGE), 'the page tells people to fax from RingRx');
});

test('a coordinator asks the prescriber through a to-do, and enters an Rx only as a request', () => {
  assert.ok(clinicalTasks.CATEGORIES.some(c => c.value === 'rx_request'));
  assert.match(PAGE, /const AskPrescriberForm = /);
  assert.match(PAGE, /category: 'rx_request'/);
  assert.match(PAGE, /assigneeId: prescriber\.id/);
  // Offered to someone who cannot enter a prescription, and to the
  // coordinator, who since 2026-12-03 enters one only as a REQUEST the
  // prescriber sends in iPrescribe (rxRequest), so the to-do stays open to him.
  assert.match(PAGE, /const canAsk = !!access\.canManageTasks && \(!canEnterRx \|\| !!access\.isCoordinator\);/);
  // And it says so when nobody is set up to receive it.
  assert.match(PAGE, /No prescriber is set for iPrescribe yet/);
});

test('the result form makes the person choose an interpretation', () => {
  assert.match(PAGE, /Choose…/);
  assert.ok(clinicalResults);
});
