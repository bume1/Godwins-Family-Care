'use strict';
// Draft orders (owner, 2026-12-03): a Clinical Care Coordinator prepares an
// order, a clinician signs it, and only the signature places it. These guard
// the pure rules; scripts/verify_draft_orders.js drives the real routes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const draftOrders = require('../draftOrders');
const clinicalRoles = require('../clinicalRoles');
const clinicalInbox = require('../clinicalInbox');

const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');

const NP = { id: 'np', role: 'user', clinicalRole: 'provider', name: 'Nina NP', accountStatus: 'active' };
const NP2 = { id: 'np2', role: 'user', clinicalRole: 'provider', name: 'Cover NP', accountStatus: 'active' };
const RN = { id: 'rn', role: 'user', clinicalRole: 'rn', name: 'Rae RN', accountStatus: 'active' };
const LCSW = { id: 'lcsw', role: 'user', clinicalRole: 'lcsw', name: 'Lee LCSW', accountStatus: 'active' };
const CC = { id: 'cc', role: 'user', clinicalRole: 'coordinator', name: 'Dr Coordinator', accountStatus: 'active' };

const lab = () => draftOrders.sanitizePayload({ orderType: 'lab', tests: ['CBC', 'CMP'], diagnosisCodes: ['I10'] }).payload;
const draft = (over = {}) => draftOrders.buildDraft({ id: 'd1', clientId: 'c1', payload: lab(), signer: NP, actor: CC, note: 'asked on call', at: '2026-12-03T10:00:00.000Z', ...over });

test('a coordinator may draft, request an Rx, prepare MedRec and share a result, and may not place or sign', () => {
  const C = clinicalRoles.CAPABILITIES;
  for (const c of [C.DRAFT_ORDER, C.RX_REQUEST, C.MED_REC_PREPARE, C.RESULT_SHARE]) assert.ok(clinicalRoles.can(CC, c), c);
  for (const c of [C.ORDER_DIRECT, C.RX_RECORD, C.MED_REC]) assert.ok(!clinicalRoles.can(CC, c), c);
  assert.ok(!clinicalRoles.canClinicalWrite(CC), 'a coordinator signs nothing');
  assert.ok(!clinicalRoles.can(NP, C.DRAFT_ORDER), 'a clinician places directly; drafting is the coordinator\'s');
});

test('only a licensed clinician who could place the order may sign it', () => {
  const d = draft();
  assert.ok(clinicalRoles.canSignDraftOrder(NP, d));
  assert.ok(clinicalRoles.canSignDraftOrder(NP2, d), 'a covering provider may sign');
  assert.ok(!clinicalRoles.canSignDraftOrder(RN, d), 'an RN does not place a lab directly');
  assert.ok(!clinicalRoles.canSignDraftOrder(CC, d), 'the coordinator never signs');
  assert.ok(!clinicalRoles.canSignDraftOrder({ ...NP, accountStatus: 'inactive' }, d));
  const internal = draftOrders.buildDraft({ id: 'd2', clientId: 'c1', payload: { orderType: 'referral', destination: 'internal' }, signer: LCSW, actor: CC });
  assert.ok(clinicalRoles.canSignDraftOrder(LCSW, internal), 'an LCSW refers within the team');
  assert.ok(clinicalRoles.canSignDraftOrder(RN, internal), 'any licensed role refers within the team');
  assert.ok(!clinicalRoles.canSignDraftOrder(CC, internal), 'the coordinator never signs, not even a referral to the team');
  assert.ok(!clinicalRoles.canSignDraftOrder({ ...NP, clinicalRole: 'readOnly' }, internal));
  const external = draftOrders.buildDraft({ id: 'd3', clientId: 'c1', payload: { orderType: 'referral', destination: 'external' }, signer: NP, actor: CC });
  assert.ok(!clinicalRoles.canSignDraftOrder(RN, external), 'an RN does not refer out');
});

test('a draft never carries who places it or under what authority', () => {
  const s = draftOrders.sanitizePayload({ orderType: 'lab', tests: ['CBC'], idempotencyKey: 'k', standingOrderId: 'so', afterSigning: true, enrollmentAcknowledgment: { reason: 'x' } });
  for (const k of ['idempotencyKey', 'standingOrderId', 'afterSigning', 'enrollmentAcknowledgment']) assert.ok(!(k in s.payload), k);
  assert.equal(draftOrders.sanitizePayload({ tests: ['CBC'] }).code, 'DRAFT_NO_TYPE');
  assert.equal(draftOrders.sanitizePayload({ orderType: 'lab', notes: 'x'.repeat(30000) }).code, 'DRAFT_TOO_LARGE');
});

test('a draft reads as one line a clinician can scan', () => {
  assert.equal(draftOrders.summarize(lab()), 'Lab: CBC, CMP');
  assert.equal(draftOrders.summarize({ orderType: 'imaging', tests: 'MRI lumbar\nX-ray chest' }), 'Imaging: MRI lumbar, X-ray chest');
  assert.equal(draftOrders.summarize({ orderType: 'referral', destination: 'internal', reason: 'grief' }), 'Referral to a colleague on the team: grief');
  assert.equal(draftOrders.summarize({ orderType: 'dme', itemDescription: 'Walker', quantity: '1' }), 'Equipment: Walker × 1');
});

test('a new draft waits on its signer and records who prepared it', () => {
  const d = draft();
  assert.equal(d.status, draftOrders.STATUS.AWAITING);
  assert.equal(d.signer.id, 'np');
  assert.equal(d.preparedBy.id, 'cc');
  assert.equal(d.preparedBy.clinicalRole, 'coordinator');
  assert.equal(d.placedOrderId, null);
  assert.deepEqual(d.history.map(h => h.action), ['drafted']);
});

test('only the preparer edits or withdraws; a clinician returns it with a reason', () => {
  const d = draft();
  assert.equal(draftOrders.applyEdit({ draft: d, actor: NP, payload: lab() }).code, 'DRAFT_NOT_PREPARER');
  assert.equal(draftOrders.applyWithdraw({ draft: d, actor: NP }).code, 'DRAFT_NOT_PREPARER');
  assert.equal(draftOrders.applyReturn({ draft: d, actor: NP, reason: '' }).code, 'DRAFT_RETURN_NO_REASON');
  assert.equal(draftOrders.applyReturn({ draft: d, actor: CC, reason: 'x' }).code, 'DRAFT_SIGN_NOT_PERMITTED');
  const ret = draftOrders.applyReturn({ draft: d, actor: NP, reason: 'Add a lipid panel' }).draft;
  assert.equal(ret.status, draftOrders.STATUS.RETURNED);
  assert.equal(ret.returned.reason, 'Add a lipid panel');
  assert.equal(draftOrders.checkSign({ draft: ret, actor: NP }).code, 'DRAFT_NOT_AWAITING', 'a returned draft is not signed');
  const ed = draftOrders.applyEdit({ draft: ret, actor: CC, payload: { ...lab(), tests: ['CBC', 'CMP', 'Lipid panel'] } });
  assert.equal(ed.resubmitted, true);
  assert.equal(ed.draft.status, draftOrders.STATUS.AWAITING);
  assert.deepEqual(ed.draft.history.map(h => h.action), ['drafted', 'returned', 'resubmitted']);
  const wd = draftOrders.applyWithdraw({ draft: ed.draft, actor: CC, reason: 'not needed' }).draft;
  assert.equal(wd.status, draftOrders.STATUS.WITHDRAWN);
  assert.equal(draftOrders.applyEdit({ draft: wd, actor: CC }).code, 'DRAFT_NOT_OPEN');
});

test('signing is checked before placing, and a signed draft cannot be signed again', () => {
  const d = draft();
  assert.equal(draftOrders.checkSign({ draft: d, actor: CC }).code, 'DRAFT_SIGN_NOT_PERMITTED');
  assert.equal(draftOrders.checkSign({ draft: d, actor: RN }).code, 'DRAFT_SIGN_NOT_PERMITTED');
  assert.ok(draftOrders.checkSign({ draft: d, actor: NP }).ok);
  const signed = draftOrders.applySigned({ draft: d, actor: NP, order: { id: 'o1', orderReference: 'GFC-ORD-ABC' }, encounterUuid: 'e1' });
  assert.equal(signed.status, draftOrders.STATUS.SIGNED);
  assert.equal(signed.placedOrderId, 'o1');
  assert.equal(signed.signedBy.id, 'np');
  assert.equal(signed.history.slice(-1)[0].action, 'signed');
  assert.equal(draftOrders.checkSign({ draft: signed, actor: NP }).code, 'DRAFT_ALREADY_SIGNED');
  const edited = draftOrders.applySigned({ draft: d, actor: NP, order: { id: 'o2' }, payload: { ...lab(), tests: ['BMP'] } });
  assert.equal(edited.history.slice(-1)[0].action, 'edited_and_signed', 'a signer correction is on the record');
  assert.equal(edited.summary, 'Lab: BMP');
});

test('the page never offers a button the route refuses', () => {
  const d = draft();
  assert.deepEqual(draftOrders.forViewer(d, CC).can, { sign: false, returnIt: false, edit: true, withdraw: true });
  assert.deepEqual(draftOrders.forViewer(d, NP).can, { sign: true, returnIt: true, edit: false, withdraw: false });
  assert.deepEqual(draftOrders.forViewer(d, RN).can, { sign: false, returnIt: false, edit: false, withdraw: false });
});

test('the inbox puts a draft in front of its named signer, and a returned one in front of the preparer', () => {
  const d = draft();
  const names = new Map([['c1', 'Test Patient']]);
  const forNp = clinicalInbox.buildInbox({ viewer: NP, draftOrders: [d], patientNames: names });
  const item = forNp.items.find(i => i.kind === clinicalInbox.KINDS.DRAFT_ORDER_TO_SIGN);
  assert.ok(item && item.actionable && item.waitingOn === 'you', JSON.stringify(item));
  const forCover = clinicalInbox.buildInbox({ viewer: NP2, draftOrders: [d], patientNames: names })
    .items.find(i => i.kind === clinicalInbox.KINDS.DRAFT_ORDER_TO_SIGN);
  assert.ok(forCover && !forCover.actionable && /Nina/.test(forCover.waitingOn), 'a covering provider sees whose it is');
  const ret = draftOrders.applyReturn({ draft: d, actor: NP, reason: 'Add a lipid panel' }).draft;
  const forCc = clinicalInbox.buildInbox({ viewer: CC, draftOrders: [ret], patientNames: names })
    .items.find(i => i.kind === clinicalInbox.KINDS.DRAFT_ORDER_RETURNED);
  assert.ok(forCc && forCc.actionable && /lipid/.test(JSON.stringify(forCc)), 'the reason travels with it');
  const signed = draftOrders.applySigned({ draft: d, actor: NP, order: { id: 'o1' } });
  assert.ok(!clinicalInbox.buildInbox({ viewer: NP, draftOrders: [signed] }).items.some(i => /draft_order/.test(i.kind)), 'a signed draft leaves the inbox');
});

test('a prepared MedRec waits on a clinician who can reconcile', () => {
  const prepared = [{ clientId: 'c1', preparedAt: '2026-12-03T10:00:00.000Z', preparedBy: { id: 'cc', name: 'Dr Coordinator' }, count: 2 }];
  const forRn = clinicalInbox.buildInbox({ viewer: RN, medRecPrepared: prepared }).items.find(i => i.kind === clinicalInbox.KINDS.MED_REC_PREPARED);
  assert.ok(forRn && forRn.actionable);
  const forCc = clinicalInbox.buildInbox({ viewer: CC, medRecPrepared: prepared }).items.find(i => i.kind === clinicalInbox.KINDS.MED_REC_PREPARED);
  assert.ok(!forCc || !forCc.actionable, 'the preparer does not confirm their own preparation');
});

test('signing places the order through the ONE order handler, under the signer', () => {
  const sign = SERVER.slice(SERVER.indexOf("app.post('/api/clinical/draft-orders/:draftId/sign'"));
  const body = sign.slice(0, sign.indexOf('\n});\n'));
  assert.match(body, /requireClinicalWrite/);
  assert.match(body, /invokeHandler\(placeOrderHandler, \{\s*user: req\.user/);
  assert.match(body, /idempotencyKey: `draft:\$\{/);
  assert.ok(!/db\.set\('clinical_orders'/.test(body), 'a draft never writes an order itself');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'dataMigration.js'), 'utf8'), /key: 'draft_orders', phi: true/);
  // Nothing that reads orders can see a draft: drafts are only read here.
  const readers = (SERVER.match(/loadRows\('draft_orders'\)/g) || []).length;
  assert.ok(readers >= 1);
  assert.ok(!/clinical_orders[^\n]*draft_orders|draft_orders[^\n]*clinical_orders/.test(SERVER.replace(/\/\/[^\n]*/g, '')), 'the two collections are never merged');
});

test('the draft and the share routes are wired to the page', () => {
  for (const s of ['/draft-orders', '/medrec/prepare', '/shared']) assert.ok(PAGE.includes(s), s);
  assert.match(PAGE, /No clinical advice/);
});
