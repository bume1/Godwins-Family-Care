'use strict';

// One signature, both places (owner, 2026-12-08): "if you sign it in the
// onboarding area ... it also now tells the documents area ... They should
// be all interconnected." A policy signed in My GFC → Documents shows on
// every onboarding item that asks for it, even an item added after the
// signing; the office can open the policy and the signed copy from the task;
// a policy task never asks the office to attach a document.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const T = require('../onboarding/track');
const PS = require('../onboarding/policySigning');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const coc = () => T.ALL_ACKS.find(a => a.id === 'CODE_OF_CONDUCT');
const sign = (over) => Object.assign({ id: 's1', userId: 'n1', policyId: 'CODE_OF_CONDUCT', version: coc().version, action: 'sign', method: 'signed',
  printedName: 'Kathryn Strickland', signedAt: '2026-12-08T15:00:00.000Z', documentId: 'cgdoc_1' }, over || {});
const ackOn = (track, itemId, id) => track.items.find(i => i.id === itemId).acknowledgments.find(a => a.id === id);

test('a policy signed in Documents ticks the onboarding item, with the signed copy', () => {
  const rec = { userId: 'n1', inputs: T.normalizeInputs({ chapter: 'C', serviceLines: ['PRIVATE_PAY'] }), items: {} };
  const before = T.buildTrack({ inputs: rec.inputs, record: rec });
  assert.strictEqual(ackOn(before, 'C.5.04', 'CODE_OF_CONDUCT').current, false);
  const after = T.buildTrack({ inputs: rec.inputs, record: PS.withSignings(rec, [sign()]) });
  const a = ackOn(after, 'C.5.04', 'CODE_OF_CONDUCT');
  assert.strictEqual(a.current, true);
  assert.strictEqual(a.documentId, 'cgdoc_1');
  assert.strictEqual(a.method, 'signed');
  assert.deepStrictEqual(rec.items, {}, 'the stored record is not changed');
});

test('only their own signing, only at a version and method that satisfies it', () => {
  const rec = { userId: 'n1', inputs: T.normalizeInputs({ chapter: 'C', serviceLines: ['PRIVATE_PAY'] }), items: {} };
  const t = (s) => ackOn(T.buildTrack({ inputs: rec.inputs, record: PS.withSignings(rec, s) }), 'C.5.04', 'CODE_OF_CONDUCT').current;
  assert.strictEqual(t([sign({ userId: 'someone-else' })]), false);
  assert.strictEqual(t([sign({ version: '0.1' })]), coc().version === 'Current');
  assert.strictEqual(t([sign({ method: 'acknowledged' })]), false, 'a signed policy is not satisfied by an acknowledgment');
});

test('a paper copy the office filed stays as filed', () => {
  const paper = { version: coc().version, at: '2026-11-01T00:00:00Z', method: 'paper', filedBy: 'OFFICE_ON_BEHALF', documentId: 'cgdoc_paper' };
  const rec = { userId: 'n1', inputs: T.normalizeInputs({ chapter: 'C', serviceLines: ['PRIVATE_PAY'] }), items: { 'C.5.04': { acknowledgments: { CODE_OF_CONDUCT: paper } } } };
  const a = ackOn(T.buildTrack({ inputs: rec.inputs, record: PS.withSignings(rec, [sign()]) }), 'C.5.04', 'CODE_OF_CONDUCT');
  assert.strictEqual(a.method, 'paper');
  assert.strictEqual(a.documentId, 'cgdoc_paper');
});

test('every office track build reads the signings', () => {
  const src = read('routes/onboarding.js');
  const calls = src.split('T.buildTrack({').slice(1).map(c => c.slice(0, 200));
  assert.ok(calls.length >= 3);
  for (const c of calls) assert.ok(/record: PSIGN\.withSignings\(rec,/.test(c), c.slice(0, 120));
});

test('a paper filing points the policy at the copy on the item', () => {
  const src = read('routes/onboarding.js');
  const r = src.slice(src.indexOf("router.post('/api/onboarding/admin/people/:userId/items/:itemId/acknowledgments/:ackId'"));
  assert.ok(/documentId: paper\.documentId/.test(r.slice(0, 1200)));
});

test('the policy task opens the policy and the signed copy, and never asks to attach a document', () => {
  const page = read('public/onboarding.html');
  assert.ok(page.includes('/api/my/admin/policy-docs/${encodeURIComponent(a.id)}/file'));
  assert.ok(page.includes("Open Signed Copy"));
  assert.ok(page.includes("!item.acknowledgments && item.steps.some(s => s.hers)"), 'no Attach Document on a policy task');
  const portal = read('routes/staffPortal.js');
  assert.ok(portal.includes("router.get('/api/my/admin/policy-docs/:policyId/file'"));
});

test('a person\'s onboarding record has a Documents tab that reads the same store as My Documents', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'onboarding.html'), 'utf8');
  assert.match(html, /\['documents', 'Documents'\], \['activity', 'Activity'\]/);
  assert.match(html, /tab === 'documents' && <PersonDocuments userId=\{userId\} \/>/);
  assert.match(html, /\/api\/caregiver\/documents\?caregiverId=\$\{encodeURIComponent\(userId\)\}/);
});

test('a 1099 contractor in chapter F is not asked to sign the W-2 Employee Handbook', () => {
  const T = require('../onboarding/track');
  const PS = require('../onboarding/policySigning');
  const ack = (c) => T.composeChecklist({ chapter: 'F', contractor: c }).find(i => i.id === 'F.5.05').acknowledges;
  assert.ok(ack(false).includes('EMPLOYEE_HANDBOOK'), 'a W-2 employee still signs it');
  assert.ok(!ack(true).includes('EMPLOYEE_HANDBOOK'), 'a contractor does not');
  assert.ok(ack(true).includes('CODE_OF_CONDUCT'));
  assert.ok(!PS.policiesFor({ chapter: 'F', contractor: true }).some(d => d.id === 'EMPLOYEE_HANDBOOK'), 'not in their Documents either');
  const sp = require('fs').readFileSync(require('path').join(__dirname, '..', 'routes', 'staffPortal.js'), 'utf8');
  assert.match(sp, /contractor: fresh\.employmentType === '1099'/);
});
