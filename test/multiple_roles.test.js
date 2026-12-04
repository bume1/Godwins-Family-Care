'use strict';
// A person can hold more than one role (owner, 2026-12-04): "billing and rn,
// coordinator and manager". Roles are ticked on Edit User, never a set of
// unique per-person permissions; the module grid stays for one-off changes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const at = require('../accountTypes');
const cr = require('../clinicalRoles');
const T = require('../onboarding/track');

const person = (roles, extra) => {
  const f = at.fieldsForRoles(roles);
  return Object.assign({ id: 'p1', name: 'Test Person' }, f, extra || {});
};

test('roles combine, except the ones that stand alone and a second licence', () => {
  const ok = at.normalizeRoles(['billing', 'rn']);
  assert.deepStrictEqual([ok.ok, ok.primary, ok.extras], [true, 'rn', ['billing']], 'the licence is the primary role');
  assert.strictEqual(at.normalizeRoles(['manager', 'coordinator']).primary, 'manager');
  assert.strictEqual(at.normalizeRoles(['rn', 'lcsw']).code, 'ROLES_ONE_LICENCE');
  for (const solo of ['admin', 'caregiver', 'client', 'family']) {
    assert.strictEqual(at.normalizeRoles([solo, 'manager']).code, 'ROLES_EXCLUSIVE', solo);
    assert.strictEqual(at.normalizeRoles([solo]).ok, true, `${solo} on its own`);
  }
  assert.strictEqual(at.normalizeRoles([]).code, 'ROLES_REQUIRED');
  assert.strictEqual(at.normalizeRoles(['nurse']).code, 'ROLES_UNKNOWN');
  assert.deepStrictEqual(at.normalizeRoles(['rn', 'rn']).roles, ['rn'], 'a repeated tick counts once');
});

test('Billing is a staff role of its own, with the billing module and no clinical access', () => {
  assert.ok(at.ALL_TYPES.includes('billing'));
  const b = person(['billing']);
  assert.deepStrictEqual([b.role, b.isManager, b.clinicalRole, b.hasClinicalAccess], ['user', false, null, false]);
  assert.strictEqual(at.moduleDefault(b, 'billing'), true);
  assert.strictEqual(at.moduleDefault(b, 'clients'), true);
  assert.strictEqual(at.moduleDefault(b, 'clinical'), false);
});

test('RN + Billing keeps the licence and adds the billing module, and lands on the hub', () => {
  const u = person(['rn', 'billing']);
  assert.deepStrictEqual(at.rolesOf(u), ['rn', 'billing']);
  assert.strictEqual(u.clinicalRole, 'rn');
  assert.strictEqual(at.accountTypeLabel(u), 'RN + Billing');
  assert.strictEqual(at.moduleDefault(u, 'billing'), true, 'from the billing role');
  assert.strictEqual(at.moduleDefault(u, 'clinical'), true, 'from the RN role');
  assert.strictEqual(at.landingFor(u), null, 'more than one role opens the hub');
});

test('Manager + Care Coordinator is the manager who views and edits charts', () => {
  const both = person(['manager', 'coordinator']);
  const old = Object.assign({ id: 'p2' }, at.fieldsFor('manager', { managerClinicalAccess: 'edit' }));
  for (const k of ['role', 'isManager', 'clinicalRole', 'hasClinicalAccess', 'managerClinicalAccess']) assert.strictEqual(both[k], old[k], k);
  assert.deepStrictEqual(at.rolesOf(old), ['manager', 'coordinator'], 'an existing manager who edits charts already reads as both');
  assert.strictEqual(at.accountTypeLabel(old), 'Manager + Care Coordinator');
  const mig = at.applyAccountTypeMigration([old]);
  assert.deepStrictEqual(mig.users ? mig.users[0].additionalAccountTypes : mig.next[0].additionalAccountTypes, ['coordinator']);
});

test('the clinical capabilities of every role held add up, and a licence is never widened', () => {
  const u = person(['rn', 'coordinator']);
  assert.deepStrictEqual(cr.clinicalRolesOf(u), ['rn', 'coordinator']);
  assert.strictEqual(cr.can(u, 'draftOrder'), true, 'the coordinator half drafts orders');
  assert.strictEqual(cr.can(u, 'prescribe'), false, 'an RN still never prescribes');
  assert.deepStrictEqual(cr.clinicalRolesOf(person(['rn'])), ['rn']);
});

test('the save reads ticked roles, keeps them on a plain save, and refuses a bad mix by name', () => {
  const t = at.typedFromBody({ accountTypes: ['billing', 'rn'] }, null).typed;
  assert.deepStrictEqual([t.accountType, t.additionalAccountTypes], ['rn', ['billing']]);
  const kept = at.typedFromBody({ accountType: 'rn' }, { accountType: 'rn', additionalAccountTypes: ['billing'] }).typed;
  assert.deepStrictEqual(kept.additionalAccountTypes, ['billing'], 'a form that sends only the primary does not drop the second role');
  const cleared = at.typedFromBody({ accountTypes: ['rn'] }, { accountType: 'rn', additionalAccountTypes: ['billing'] }).typed;
  assert.deepStrictEqual(cleared.additionalAccountTypes, [], 'unticking removes it');
  const bad = at.typedFromBody({ accountTypes: ['admin', 'rn'] }, null);
  assert.deepStrictEqual([bad.status, bad.code], [400, 'ROLES_EXCLUSIVE']);
  const dropped = at.typedFromBody({ accountTypes: ['manager'], managerClinicalAccess: 'edit' }, null).typed;
  assert.strictEqual(dropped.managerClinicalAccess, 'view', 'chart editing now comes from ticking Care Coordinator');
});

test('only a Super Admin gives anyone a second role', () => {
  const mgr = Object.assign({ id: 'm1' }, at.fieldsFor('manager'));
  const r = at.checkUserWrite(mgr, { existing: null, body: { accountTypes: ['rn', 'billing'] } });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'USER_TYPE_NOT_MANAGEABLE');
  const r2 = at.checkUserWrite(mgr, { existing: null, body: { accountType: 'caregiver', additionalAccountTypes: ['billing'] } });
  assert.strictEqual(r2.ok, false);
  const admin = Object.assign({ id: 'a1' }, at.fieldsFor('admin'));
  assert.strictEqual(at.checkUserWrite(admin, { existing: null, body: { accountTypes: ['rn', 'billing'] } }).ok, true);
});

test('onboarding trainings follow every role the person holds', () => {
  const mods = (inputs) => T.buildTrack({ inputs: Object.assign({ chapter: 'F' }, inputs), record: {}, today: '2026-12-04' }).modules.map(m => m.id);
  const rnOnly = mods({ accountType: 'rn' });
  const rnCc = mods({ accountType: 'rn', alsoTypes: ['coordinator'] });
  assert.ok(rnCc.includes('TRN-701') && !rnOnly.includes('TRN-701'), 'RN + Care Coordinator gets the coordinator order training too');
  assert.deepStrictEqual(T.normalizeInputs({ alsoTypes: ['coordinator', 'nope'] }).alsoTypes.includes('coordinator'), true);
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'onboarding.js'), 'utf8');
  assert.match(src, /alsoTypes = accountTypes\.rolesOf\(who\)\.slice\(1\)/, 'read from the account, never from Setup');
});
