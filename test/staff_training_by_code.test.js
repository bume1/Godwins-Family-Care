'use strict';

// A person's own training, their onboarding checklist and the staff Training
// Library group by the same SOP codes as the office Library, narrowed to every
// role the person holds (owner, 2026-12-06: "the training via SOP breakdown is
// clear, but the organization doesn't yet reflect across staff trainings in
// their unique training area + onboarding checklist").

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const SR = require('../onboarding/sopRegister');
const VF = require('../onboarding/versionFlags');

// The staff Library lives in staff-library.js (2026-12-07), shared with My GFC.
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'onboarding.html'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, '..', 'public', 'staff-library.js'), 'utf8');

// The page's pure helpers, lifted out and run.
function helpers() {
  const a = page.indexOf('const groupByCode = ');
  const b = page.indexOf('const { CodePill } = ', a);
  assert.ok(a > 0 && b > a, 'helpers sit together before CodePill');
  const ctx = {};
  vm.runInNewContext(page.slice(a, b).replace('const groupByCode =', 'this.groupByCode =').replace('const upNext =', 'this.upNext =').replace('const phaseTag =', 'this.phaseTag ='), ctx);
  return ctx;
}
const CODES = [{ code: 'ACC', name: 'Accounts' }, { code: 'ORD', name: 'Orders' }, { code: 'PAY', name: 'Pay' }];

test('groupByCode: register order, a code the register lacks after it, Other last, empty codes left out', () => {
  const { groupByCode } = helpers();
  const g = groupByCode([{ id: 'x', sopCode: 'PAY' }, { id: 'y', sopCode: null }, { id: 'z', sopCode: 'ACC' }, { id: 'w', sopCode: 'BH' }, { id: 'v', sopCode: 'ACC' }], CODES);
  assert.deepStrictEqual(g.map(s => s.code), ['ACC', 'PAY', 'BH', null]);
  assert.deepStrictEqual(g[0].rows.map(r => r.id), ['z', 'v'], 'order within a code is kept');
  assert.strictEqual(g[3].name, 'Other Trainings');
  assert.deepStrictEqual(groupByCode([], CODES), []);
});

test('upNext: the open trainings of the earliest phase that has any, never one that is done, held or blocked', () => {
  const { upNext, phaseTag } = helpers();
  const t = { phases: [{ id: 'P1', number: 1, label: 'Week One' }, { id: 'P2', number: 2, label: 'Later' }],
    modules: [{ id: 'a', phase: 'P1', complete: true }, { id: 'b', phase: 'P2' }, { id: 'c', phase: 'P1', available: false }, { id: 'd', phase: 'P1', underReview: true }, { id: 'e', phase: 'P2' }, { id: 'f', phase: 'P2' }, { id: 'g', phase: 'P2' }] };
  assert.deepStrictEqual(upNext(t, 3).map(m => m.id), ['b', 'e', 'f']);
  t.modules.push({ id: 'h', phase: 'P1' });
  assert.deepStrictEqual(upNext(t, 3).map(m => m.id), ['h'], 'an earlier phase comes first');
  assert.strictEqual(phaseTag(t, { phase: 'P2' }), 'Phase 2 · Later');
  assert.strictEqual(phaseTag(t, { phase: 'X' }), null);
});

test('every staff training view groups by code: own Training tab, Milestones, the office view of one person, and the Library', () => {
  assert.ok(page.includes('<TrainingByCode t={t} base={base} office={false}'), 'her Training tab');
  assert.ok(page.includes('<TrainingByCode t={t} base={base} office onChanged={load} />'), 'the office view of one person');
  assert.ok(/data-phase-trainings=\{ph\.id\}/.test(page) && page.includes('groupByCode(ph.requiredModules'), 'Milestones list each phase\'s trainings by code');
  assert.ok(!/<h3[^>]*>Phase \{ph\.number\} · \{ph\.label\}<\/h3>\{ms\.map/.test(page), 'the old by-phase Training list is gone');
  assert.ok(!page.includes('data-sops-tab'), 'the Library is one list, not two tabs');
  assert.ok(page.includes("setScope('mine')}>My Roles</button>") && page.includes("setScope('all')}>All of GFC</button>"));
  assert.ok(page.includes('m.forMyRoles || m.assigned'), 'My Roles reads the server\'s answer');
});

// The routes.
async function boot(t, users, viewer) {
  const store = {};
  const db = { get: async (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : null), set: async (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } };
  const app = express(); app.use(express.json());
  app.use(require('../routes/onboarding')({
    db, config: {}, logActivity: async () => {}, getUsers: async () => users,
    authenticateToken: (req, _res, next) => { req.user = Object.assign({}, viewer, { additionalAccountTypes: undefined }); next(); },
    drive: { downloadFileBuffer: async () => Buffer.alloc(0), uploadStaffDocumentFile: async () => ({ fileId: 'F1' }), describeDriveError: (e) => ({ reason: e.message }) },
    detectFileType: () => 'image/png', uuidv4: () => Math.random().toString(36).slice(2),
    sourceLoader: {
      manualState: async () => ({ ok: true, currentVersion: '2.2', changeLog: VF.SEEDED_CHANGES.slice() }),
      checks: async () => ({ ok: true, sops: {}, library: {}, errors: [] }),
      sops: async () => ({ ok: true, version: '1.2', ids: new Set(), sections: {} })
    }
  }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => server.close());
  return (p) => fetch(`http://127.0.0.1:${server.address().port}${p}`).then(async r => ({ status: r.status, body: await r.json() }));
}

test('the SOPs and the Library read every role from the stored account, not the session copy', async (t) => {
  // The session copy carries only the primary role, so the route must read the account.
  const MORGAN = { id: 'm1', name: 'Morgan Hale', role: 'user', accountType: 'manager', additionalAccountTypes: ['coordinator'] };
  const get = await boot(t, [MORGAN], MORGAN);
  const sops = await get('/api/onboarding/sops');
  assert.strictEqual(sops.status, 200);
  assert.deepStrictEqual(sops.body.types, ['manager', 'coordinator']);
  const codes = sops.body.groups.map(g => g.code);
  assert.ok(codes.includes('ORD'), 'the coordinator role adds ORD');
  const lib = await get('/api/onboarding/library');
  assert.strictEqual(lib.status, 200);
  assert.strictEqual(lib.body.roleLabel, 'Manager and Care Coordinator');
  assert.deepStrictEqual(lib.body.sopCodes.map(c => c.code), SR.DEFAULT_CODES.map(c => c.code));
  const m = (id) => lib.body.modules.find(x => x.id === id);
  assert.ok(lib.body.modules.every(x => 'sopCode' in x && 'forMyRoles' in x));
  assert.strictEqual(m('TRN-701').sopCode, 'ORD');
  assert.strictEqual(m('TRN-701').forMyRoles, true, 'coordinator training');
  assert.strictEqual(m('TRN-601').forMyRoles, true, 'office training');
  assert.strictEqual(m('TRN-501').forMyRoles, false, 'not a caregiver training');
});

test('a caregiver\'s My Roles is the caregiver set only', async (t) => {
  const TASHA = { id: 'c1', name: 'Tasha Reed', role: 'vendor', accountType: 'caregiver' };
  const get = await boot(t, [TASHA], TASHA);
  const lib = await get('/api/onboarding/library');
  const mine = lib.body.modules.filter(x => x.forMyRoles).map(x => x.id);
  assert.ok(mine.includes('TRN-501'));
  assert.ok(!mine.includes('TRN-701') && !mine.includes('TRN-601'));
  const sops = await get('/api/onboarding/sops');
  assert.ok(!sops.body.groups.some(g => g.code === 'ORD'));
});

test('SR.view takes every role, and a single type still works', () => {
  const reg = SR.build({});
  const both = SR.view(reg, { types: ['manager', 'coordinator'] }).map(g => g.code);
  const mgr = SR.view(reg, { type: 'manager' }).map(g => g.code);
  const coord = SR.view(reg, { types: ['coordinator'] }).map(g => g.code);
  assert.ok(both.length >= Math.max(mgr.length, coord.length));
  for (const c of mgr.concat(coord)) assert.ok(both.includes(c), `${c} kept in the union`);
  assert.deepStrictEqual(SR.view(reg, {}), [], 'no role, nothing');
});
