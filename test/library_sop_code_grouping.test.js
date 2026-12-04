'use strict';

// The office Training Library is grouped by SOP code, with a switch to see it
// by role the way staff meet it (owner, 2026-12-04: "module map should be
// organized by codes ... allow for the admin/office to still toggle to see
// staff view grouped by role").

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const SR = require('../onboarding/sopRegister');
const VF = require('../onboarding/versionFlags');
const { MODULES } = require('../onboarding/modules');

const OFFICE = { id: 'a1', name: 'Office Admin', role: 'admin' };
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'onboarding.html'), 'utf8');

test('a training sits under the code of its own SOP, the SOPs it cites, or a policy naming one', () => {
  const by = Object.fromEntries(MODULES.map(m => [m.id, SR.codeForModule(m, m.policy)]));
  assert.strictEqual(by['TRN-010'], 'ACC');
  assert.strictEqual(by['TRN-013'], 'SCH');
  assert.strictEqual(by['TRN-206'], 'ORD', 'cited procedures count');
  assert.strictEqual(by['TRN-701'], 'ORD');
  assert.strictEqual(by['TRN-212'], 'BH');
  assert.strictEqual(by['TRN-619'], 'RCM');
  assert.strictEqual(by['TRN-001'], null, 'no SOP behind it');
  assert.strictEqual(SR.codeForModule({ id: 'X' }, { document: 'SOP-TOC-01 Transitions of Care' }), 'TOC');
  assert.strictEqual(SR.codeForModule({ id: 'X' }, { document: 'Clinical Policies and Procedures Manual v2.3' }), null, 'a manual is not an SOP');
  for (const m of MODULES) if (m.sop) assert.strictEqual(by[m.id], SR.codeOf(m.sop), `${m.id} sits under its own SOP`);
});

test('the office library serves each training\'s code and the code list in register order', async (t) => {
  const store = {};
  const db = { get: async (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : null), set: async (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } };
  const app = express(); app.use(express.json());
  app.use(require('../routes/onboarding')({
    db, config: {}, logActivity: async () => {}, getUsers: async () => [OFFICE],
    authenticateToken: (req, _res, next) => { req.user = OFFICE; next(); },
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
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/onboarding/admin/library`);
  const d = await res.json();
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(d.sopCodes.map(c => c.code), SR.DEFAULT_CODES.map(c => c.code));
  const mod = (id) => d.modules.find(m => m.id === id);
  assert.strictEqual(mod('TRN-701').sopCode, 'ORD');
  assert.strictEqual(mod('TRN-011').sopCode, 'ONB');
  assert.ok(d.modules.every(m => 'sopCode' in m));
  const known = new Set(d.sopCodes.map(c => c.code));
  assert.ok(d.modules.every(m => m.sopCode === null || known.has(m.sopCode)), 'every code is in the register');
});

// The page's pure section builder, lifted out and run.
function sectionsFn() {
  const a = page.indexOf('const librarySections = ');
  const b = page.indexOf('const Library = () => {', a);
  assert.ok(a > 0 && b > a, 'librarySections sits just before the Library');
  const ctx = {}; vm.runInNewContext(page.slice(a, b).replace('const librarySections =', 'this.librarySections ='), ctx);
  return ctx.librarySections;
}
const D = {
  sopCodes: [{ code: 'ACC', name: 'Accounts', covers: 'Sign-in' }, { code: 'ORD', name: 'Orders', covers: '' }],
  roles: [{ value: 'rn', label: 'Registered Nurse' }, { value: 'coordinator', label: 'Care Coordinator' }],
  referenceRows: [{ id: 'R1', title: 'Outside course' }]
};
const MODS = [
  { id: 'A', sopCode: 'ACC', forTypes: ['rn', 'coordinator'] },
  { id: 'B', sopCode: 'ORD', forTypes: ['coordinator'] },
  { id: 'C', sopCode: null, forTypes: ['rn'] },
  { id: 'D', sopCode: 'BH', forTypes: [] }
];

test('by code: one section per code in register order, unknown codes after, then No SOP yet', () => {
  const s = sectionsFn()(D, MODS, 'code', '', true);
  assert.deepStrictEqual(s.map(x => x.key), ['code:ACC', 'code:ORD', 'code:BH', 'code:none', 'code:elsewhere']);
  assert.deepStrictEqual(s[0].rows.map(m => m.id), ['A']);
  assert.deepStrictEqual(s.find(x => x.key === 'code:none').rows.map(m => m.id), ['C']);
  assert.strictEqual(s.find(x => x.key === 'code:elsewhere').refRows.length, 1);
  assert.ok(!sectionsFn()(D, MODS, 'code', 'rn', false).some(x => x.key === 'code:elsewhere'));
});

test('by role: each role lists what it gets, a training under every role that gets it', () => {
  const s = sectionsFn()(D, MODS, 'role', '', false);
  assert.deepStrictEqual(s.map(x => x.key), ['role:rn', 'role:coordinator', 'role:none']);
  assert.deepStrictEqual(s[0].rows.map(m => m.id), ['A', 'C']);
  assert.deepStrictEqual(s[1].rows.map(m => m.id), ['A', 'B']);
  assert.deepStrictEqual(s[2].rows.map(m => m.id), ['D'], 'credential-only trainings are not lost');
  const one = sectionsFn()(D, MODS, 'role', 'coordinator', false);
  assert.deepStrictEqual(one.map(x => x.key), ['role:coordinator'], 'the role picker narrows to one role');
});

test('the page offers the switch, defaults to code, and remembers it safely', () => {
  assert.ok(page.includes("onClick={() => setGroupBy('code')}>SOP Code</button>"));
  assert.ok(page.includes("onClick={() => setGroupBy('role')}>Role (Staff View)</button>"));
  assert.ok(/getItem\('gfc_library_group'\) === 'role' \? 'role' : 'code'; \} catch \(e\) \{ return 'code'; \}/.test(page), 'defaults to code, survives a blocked storage');
  assert.ok(page.includes('const sections = librarySections(d, shown, groupBy, forRole,'));
});
