// One table for who trains and who reads (owner, 2026-12-06).
// See onboarding/procedureAccess.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const T = require('../onboarding/track');
const LT = require('../onboarding/libraryTrainings');
const SR = require('../onboarding/sopRegister');
const PA = require('../onboarding/procedureAccess');
const { MODULES } = require('../onboarding/modules');

const byProc = PA.trainingsByProc(MODULES);
const who0 = LT.whoGets([], T.chapterBaseIds);
const defaults = PA.defaultTrain(byProc, who0);
const mods = (inputs, accountType, moduleTrain) => T.buildTrack({ inputs, record: { userId: 'x' }, accountType, moduleTrain }).modules.map(m => m.id);
const PEOPLE = [
  [{ chapter: 'A' }, 'caregiver'], [{ chapter: 'B' }, 'rn'], [{ chapter: 'F' }, 'admin'], [{ chapter: 'F' }, 'manager'],
  [{ chapter: 'F', careCoordinator: true }, 'coordinator'], [{ chapter: 'F' }, 'billing'], [{ chapter: 'G' }, 'liaison'],
  [{ chapter: 'C', serviceLines: ['PRIVATE_PAY'], credentials: ['FNP'] }, 'provider'], [{ chapter: 'F', alsoTypes: ['coordinator'] }, 'manager']
];

test('a training is tied to its first SOP reference', () => {
  assert.strictEqual(PA.primaryProc({ sop: 'SOP-ACC-01', sopRefs: ['SOP-SYS-01'] }), 'SOP-ACC-01');
  assert.strictEqual(PA.primaryProc({ sopRefs: ['SOP-SYS-01', 'SOP-ESC-01'] }), 'SOP-SYS-01');
  assert.strictEqual(PA.primaryProc({}, { document: 'SOP-ORD-03 Care coordination' }), 'SOP-ORD-03');
  assert.strictEqual(PA.primaryProc({}, { document: 'Clinical Manual §1.6' }), null);
  assert.deepStrictEqual(byProc['SOP-ORD-03'], ['TRN-701']);
});

test('with no edits nobody\'s trainings change (day one is zero diff)', () => {
  const none = PA.moduleTrain(byProc, PA.overrides({}));
  assert.deepStrictEqual(none, {});
  assert.deepStrictEqual(LT.whoGets([], T.chapterBaseIds, none), who0);
  for (const [i, t] of PEOPLE) assert.deepStrictEqual(mods(i, t, none), mods(i, t), `${t} unchanged`);
});

test('each procedure\'s default Must train is today\'s rule', () => {
  assert.deepStrictEqual(defaults['SOP-ORD-03'], ['coordinator']);
  for (const p of Object.keys(byProc)) {
    const s = new Set(byProc[p].flatMap(id => who0[id] || []));
    assert.deepStrictEqual(new Set(defaults[p]), s, p);
  }
});

test('an edited row moves the training on every rule at once', () => {
  const mt = PA.moduleTrain(byProc, PA.overrides({ procedures: { 'SOP-ORD-03': { train: ['rn'] } } }));
  assert.deepStrictEqual(mt, { 'TRN-701': ['rn'] });
  assert.ok(!mods({ chapter: 'F', careCoordinator: true }, 'coordinator', mt).includes('TRN-701'), 'coordinator loses it');
  assert.ok(mods({ chapter: 'F', careCoordinator: true }, 'coordinator').includes('TRN-701'), 'control: coordinator had it');
  assert.ok(mods({ chapter: 'B' }, 'rn', mt).includes('TRN-701'), 'RN gains it');
  assert.ok(!mods({ chapter: 'B' }, 'rn').includes('TRN-701'), 'control: RN did not have it');
  const w = LT.whoGets([], T.chapterBaseIds, mt);
  assert.deepStrictEqual(w['TRN-701'], ['rn'], 'the Library and office views agree');
  // A base (chapter) module is ruled out too, not only extras.
  const np = [{ chapter: 'C', serviceLines: ['PRIVATE_PAY'], credentials: ['FNP'] }, 'provider'];
  const has = mods(...np);
  const baseMod = T.chapterBaseIds('C').find(id => has.includes(id) && PA.primaryProc(MODULES.find(m => m.id === id) || {}));
  assert.ok(baseMod, 'a chapter module tied to a procedure');
  const proc = PA.primaryProc(MODULES.find(m => m.id === baseMod));
  const mt2 = PA.moduleTrain(byProc, { [proc]: ['caregiver'] });
  assert.ok(!mods(...np, mt2).includes(baseMod), `${baseMod} leaves the provider's chapter list`);
  assert.ok(!(LT.whoGets([], T.chapterBaseIds, mt2)[baseMod] || []).includes('provider'), 'the Library agrees for a chapter module');
  // A second role the person holds keeps a chapter module the table gives that role.
  const both = [Object.assign({}, np[0], { alsoTypes: ['rn'] }), 'provider'];
  const phaseOf = (mt) => T.buildTrack({ inputs: both[0], record: { userId: 'x' }, accountType: 'provider', moduleTrain: mt }).modules.find(m => m.id === baseMod);
  const kept = phaseOf(PA.moduleTrain(byProc, { [proc]: ['rn'] }));
  assert.ok(kept, 'held through the second role');
  assert.strictEqual(kept.phase, phaseOf({}).phase, 'and stays in its chapter phase');
});

test('every role a person holds counts', () => {
  const mt = PA.moduleTrain(byProc, { 'SOP-ORD-03': ['coordinator'] });
  assert.ok(mods({ chapter: 'F', alsoTypes: ['coordinator'] }, 'manager', mt).includes('TRN-701'));
});

test('a person with no role type is never stripped', () => {
  const mt = PA.moduleTrain(byProc, { 'SOP-ORD-03': [] });
  assert.deepStrictEqual(mods({ chapter: 'F', careCoordinator: true }, null, mt), mods({ chapter: 'F', careCoordinator: true }, null));
});

test('a credential-gated training is not handed out by the table', () => {
  const gated = MODULES.find(m => (m.credentials || []).length && PA.primaryProc(m));
  if (!gated) return;
  const mt = PA.moduleTrain(byProc, { [PA.primaryProc(gated)]: ['caregiver'] });
  assert.ok(!mods({ chapter: 'A' }, 'caregiver', mt).includes(gated.id));
});

test('reading follows training, per code and never per document', () => {
  const reg = SR.build({});
  const trainOf = (p) => PA.effectiveTrain(p, defaults, {});
  for (const t of ['caregiver', 'billing', 'liaison', 'admin', 'manager']) {
    assert.ok(!SR.view(reg, { types: [t] }).some(g => g.code === 'SYS'), `${t}: SYS hidden before`);
    assert.ok(PA.viewFor(reg, { types: [t] }, trainOf).some(g => g.code === 'SYS'), `${t} trains on SOP-SYS-01 and can now read it`);
  }
  const cg = PA.viewFor(reg, { types: ['caregiver'] }, trainOf).map(g => g.code);
  for (const c of ['ORD', 'RX', 'EXM']) assert.ok(!cg.includes(c), `the rest of the set stays closed: ${c}`);
  // An edit opens the SOP to the new trainee.
  const rnSees = (over) => PA.viewFor(reg, { types: ['billing'] }, (p) => PA.effectiveTrain(p, defaults, over)).some(g => g.code === 'ORD');
  assert.ok(!rnSees({}));
  assert.ok(rnSees({ 'SOP-ORD-03': ['billing'] }));
  assert.deepStrictEqual(PA.viewFor(reg, { everyone: true }, trainOf), SR.view(reg, { everyone: true }));
});

test('only real staff roles are accepted, and reset is explicit', () => {
  assert.strictEqual(PA.validateTrain({ train: ['rn', 'nurse'] }).code, 'PROCEDURE_ROLE_UNKNOWN');
  assert.strictEqual(PA.validateTrain({}).code, 'PROCEDURE_TRAIN_REQUIRED');
  assert.deepStrictEqual(PA.validateTrain({ train: ['rn', 'admin', 'rn'] }), { ok: true, train: ['admin', 'rn'] });
  assert.deepStrictEqual(PA.validateTrain({ reset: true }), { ok: true, reset: true });
  assert.deepStrictEqual(PA.overrides({ procedures: { 'SOP-ORD-03': { train: ['rn', 'bogus'] }, 'SOP-X': null } }), { 'SOP-ORD-03': ['rn'] });
});

test('every checklist build and both Library views read the same table', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'onboarding.js'), 'utf8');
  const calls = src.split('T.buildTrack(').slice(1).map(c => c.slice(0, c.indexOf('});')));
  assert.ok(calls.length >= 3);
  calls.forEach((c, i) => assert.ok(/moduleTrain:/.test(c), `buildTrack call ${i + 1} passes the table`));
  assert.ok(!/LT\.whoGets\(LT\.live/.test(src), 'no view computes who gets a training without the table');
  const put = src.slice(src.indexOf("router.put('/api/onboarding/admin/sops/procedures/:id'"));
  assert.ok(/if \(!isSuperAdmin\(req\.user\)\) return res\.status\(403\)/.test(put.slice(0, 300)), 'Super Admin only');
  assert.ok(/logActivity\(/.test(put.slice(0, 1500)), 'audited');
});
