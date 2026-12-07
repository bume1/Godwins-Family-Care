'use strict';

// SOPs by code (owner, 2026-12-04): "how can we organize these SOPs so they are
// available to the right staff members? and organized by ... SOP-XXX".
// The register module, then the real router over HTTP with a fake store.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const express = require('express');
const VF = require('../onboarding/versionFlags');
const SR = require('../onboarding/sopRegister');
const S = require('../onboarding/sources');

const OFFICE = { id: 'a1', name: 'Office Admin', role: 'admin' };
const NP = { id: 'n1', name: 'Jordan Ellis', role: 'user', hasClinicalAccess: true };
const CAREGIVER = { id: 'c1', name: 'Sam Carter', role: 'vendor', accountType: 'caregiver' };
const CLIENT = { id: 'p1', name: 'Test Client', role: 'client' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const WRITTEN = ['SOP-SYS-01', 'SOP-ESC-01', 'SOP-VIS-01', 'SOP-DOC-01', 'SOP-ORD-01', 'SOP-ORD-02', 'SOP-RX-01', 'SOP-EXM-01'];
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

async function mount(t) {
  const store = {};
  const db = { get: async (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : null), set: async (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } };
  let current = OFFICE; const log = [];
  const sections = Object.fromEntries(WRITTEN.map(id => [id, { id, title: `${id} title`, lines: [`Purpose. ${id} purpose.`] }]));
  const app = express(); app.use(express.json());
  app.use(require('../routes/onboarding')({
    db, config: {}, logActivity: async (...a) => { log.push(a); }, getUsers: async () => [OFFICE, NP, CAREGIVER, CLIENT],
    authenticateToken: (req, _res, next) => { req.user = current; next(); },
    drive: { downloadFileBuffer: async () => PNG, uploadStaffDocumentFile: async () => ({ fileId: 'F1' }), describeDriveError: (e) => ({ reason: e.message }) },
    detectFileType: () => 'image/png', uuidv4: () => Math.random().toString(36).slice(2),
    sourceLoader: {
      manualState: async () => ({ ok: true, currentVersion: '2.2', changeLog: VF.SEEDED_CHANGES.slice() }),
      checks: async () => ({ ok: true, sops: {}, library: {}, errors: [] }),
      sops: async () => ({ ok: true, version: '1.2', ids: new Set(WRITTEN), sections })
    }
  }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await res.json(); } catch (_) { /* binary */ }
    return { status: res.status, data };
  };
  return { log, call, as: (u) => { current = u; } };
}

const MANAGER = { id: 'm1', name: 'Morgan Lee', role: 'user', accountType: 'manager', moduleAccess: { granted: ['onboarding'] } };
const COORD = { id: 'k1', name: 'Riley Park', role: 'user', accountType: 'coordinator' };

test('every default SOP has a real code, a role and a file; codes come from the procedure ids', () => {
  const reg = SR.build({});
  const known = new Set(reg.codes.map(c => c.code));
  for (const d of reg.docs) {
    assert.ok(d.procedures.length, `${d.key} lists its procedures`);
    assert.ok(d.roles.length, `${d.key} is shown to someone`);
    assert.ok(d.roles.every(r => SR.STAFF_TYPES.includes(r)), `${d.key} roles are staff types`);
    assert.ok(d.fileId && d.url, `${d.key} opens a file`);
    d.codes.forEach(c => assert.ok(known.has(c), `${d.key}: ${c} is in the code index`));
    if (d.source) assert.ok(S.SOURCES[d.source], `${d.key} follows a real source`);
  }
  for (const c of reg.codes) assert.ok(c.name && c.covers && c.owner, `${c.code} has a name, scope and owner`);
});

test('no procedure number is used twice, and a reuse is reported rather than hidden', () => {
  // Renumbered 2026-12-04: Set 10's PINACLE login is PAY-11, the iPrescribe SOP is RX-02.
  const reg = SR.build({});
  assert.deepStrictEqual(SR.collisions(reg), []);
  const set10 = reg.docs.find(d => d.key === 'ADMIN_SOPS_SET10');
  assert.ok(set10.procedures.some(p => p.id === 'SOP-PAY-11'));
  assert.ok(reg.docs.find(d => d.key === 'SOP_RX_IPRESCRIBE').procedures.some(p => p.id === 'SOP-RX-02'));
  const reused = { docs: reg.docs.concat([{ title: 'Copy', procedures: [{ id: 'SOP-RX-01' }] }]) };
  assert.deepStrictEqual(SR.collisions(reused).map(c => c.id), ['SOP-RX-01']);
});

test('a caregiver sees only the SOPs for her role; clinical and office codes stay out', () => {
  const codes = SR.view(SR.build({}), { type: 'caregiver' }).map(g => g.code);
  for (const c of ['ACC', 'ONB', 'SIG', 'PAY', 'SCH', 'RPT', 'INC']) assert.ok(codes.includes(c), c);
  for (const c of ['ORD', 'RX', 'INT', 'REC', 'EXM']) assert.ok(!codes.includes(c), `${c} is not a caregiver's`);
});

test('a provider sees each clinical code as its own file (one code group per document, 2026-12-07)', () => {
  const groups = SR.view(SR.build({}), { type: 'provider' });
  const ord = groups.find(g => g.code === 'ORD');
  assert.ok(ord.documents.some(d => d.key === 'SOP_ORD_01_02' && d.procedures.every(p => p.id.startsWith('SOP-ORD-')) && d.otherCodes.length === 0));
  assert.ok(ord.documents.some(d => d.key === 'SOP_ORD_03'));
});

test('a source-backed SOP follows the Policy & SOP Files link', () => {
  const before = SR.build({}).docs.find(d => d.key === 'SOP_SYS_01').fileId;
  assert.strictEqual(before, S.SOURCES.SOP_SYS_01.driveFileId);
});

test('no SOP document mixes code groups (owner, 2026-12-07)', () => {
  for (const d of SR.DEFAULT_DOCS) {
    const codes = new Set(d.procedures.map(p => p.id.split('-')[1]));
    assert.strictEqual(codes.size, 1, `${d.key} mixes ${[...codes].join(', ')}`);
  }
});

async function mount(t) {
  const store = {};
  const db = { get: async (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : null), set: async (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } };
  let current = OFFICE; const log = [];
  const app = express(); app.use(express.json());
  app.use(require('../routes/onboarding')({
    db, config: {}, logActivity: async (...a) => { log.push(a); }, getUsers: async () => [OFFICE, NP, CAREGIVER, CLIENT, MANAGER, COORD],
    authenticateToken: (req, _res, next) => { req.user = current; next(); },
    drive: { downloadFileBuffer: async () => PNG, describeDriveError: (e) => ({ reason: e.message }) },
    detectFileType: () => 'image/png', uuidv4: () => Math.random().toString(36).slice(2),
    sourceLoader: {
      manualState: async () => ({ ok: true, currentVersion: '2.2', changeLog: VF.SEEDED_CHANGES.slice() }),
      checks: async () => ({ ok: true, sops: {}, library: {}, errors: [] }),
      sops: async () => ({ ok: true, version: '1.2', ids: new Set(WRITTEN), sections: {} })
    }
  }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await res.json(); } catch (_) { /* none */ }
    return { status: res.status, data };
  };
  return { store, log, call, as: (u) => { current = u; } };
}

test('staff get their own role; only the office can ask for every role; a client is refused', async (t) => {
  const h = await mount(t);
  h.as(CAREGIVER);
  let r = await h.call('GET', '/api/onboarding/sops');
  assert.strictEqual(r.status, 200); assert.strictEqual(r.data.type, 'caregiver'); assert.strictEqual(r.data.canSeeAll, false);
  assert.ok(!r.data.groups.some(g => g.code === 'ORD'));
  r = await h.call('GET', '/api/onboarding/sops?all=1');
  assert.strictEqual(r.data.everyone, false, 'a caregiver cannot widen her view');
  assert.ok(!r.data.groups.some(g => g.code === 'ORD'));
  h.as(NP);
  r = await h.call('GET', '/api/onboarding/sops');
  assert.ok(r.data.groups.some(g => g.code === 'ORD'));
  h.as(OFFICE);
  r = await h.call('GET', '/api/onboarding/sops?all=1');
  assert.strictEqual(r.data.everyone, true); assert.ok(r.data.groups.length >= 16);
  h.as(CLIENT);
  r = await h.call('GET', '/api/onboarding/sops');
  assert.strictEqual(r.status, 403);
});

test('the Super Admin retargets, adds, retires and renames; a manager reads but cannot change', async (t) => {
  const h = await mount(t);
  h.as(MANAGER);
  let r = await h.call('GET', '/api/onboarding/admin/sops');
  assert.strictEqual(r.status, 200); assert.strictEqual(r.data.canEdit, false);
  assert.strictEqual(r.data.collisions.length, 0);
  r = await h.call('PUT', '/api/onboarding/admin/sops/docs/SOP_REC_01', { roles: ['caregiver'] });
  assert.strictEqual(r.status, 403); assert.strictEqual(r.data.code, 'SOP_SUPER_ADMIN');

  h.as(OFFICE);
  // Retarget REC-01 to caregivers too; the caregiver now sees REC.
  r = await h.call('PUT', '/api/onboarding/admin/sops/docs/SOP_REC_01', { roles: ['admin', 'manager', 'coordinator', 'caregiver'] });
  assert.strictEqual(r.status, 200);
  h.as(CAREGIVER);
  assert.ok((await h.call('GET', '/api/onboarding/sops')).data.groups.some(g => g.code === 'REC'));

  // A source-backed SOP's link is changed in Policy & SOP Files, not here.
  h.as(OFFICE);
  r = await h.call('PUT', '/api/onboarding/admin/sops/docs/SOP_SYS_01', { link: 'https://drive.google.com/file/d/1abcdefghijklmnopqrstuvwxyz12/view' });
  assert.strictEqual(r.status, 400); assert.strictEqual(r.data.code, 'SOP_LINK_FOLLOWS_SOURCE');

  // Add a new SOP under a new code; bad input is refused with a reason.
  r = await h.call('POST', '/api/onboarding/admin/sops/docs', { title: 'X', procedures: 'ORD 3', roles: ['rn'], link: 'https://drive.google.com/file/d/1abcdefghijklmnopqrstuvwxyz12/view' });
  assert.strictEqual(r.data.code, 'SOP_PROCEDURE_ID_INVALID');
  r = await h.call('POST', '/api/onboarding/admin/sops/docs', { title: 'Wound photos', procedures: 'SOP-WND-01 Taking wound photos', roles: ['rn', 'provider'], link: 'https://drive.google.com/file/d/1abcdefghijklmnopqrstuvwxyz12/view' });
  assert.strictEqual(r.status, 201);
  const key = r.data.key;
  assert.ok(r.data.groups.some(g => g.code === 'WND'), 'an unknown code still shows under its own code');
  r = await h.call('PUT', '/api/onboarding/admin/sops/codes/WND', { name: 'Wound Care', covers: 'Wound assessment and photos', owner: 'Clinical Director' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.codes.find(c => c.code === 'WND').name, 'Wound Care');
  h.as(NP);
  let mine = (await h.call('GET', '/api/onboarding/sops')).data.groups;
  assert.strictEqual(mine.find(g => g.code === 'WND').name, 'Wound Care');

  // Retire it: gone from staff, kept for the office; restore brings it back.
  h.as(OFFICE);
  r = await h.call('PUT', `/api/onboarding/admin/sops/docs/${key}`, { retired: true });
  assert.ok(r.data.docs.find(d => d.key === key).retired);
  h.as(NP);
  mine = (await h.call('GET', '/api/onboarding/sops')).data.groups;
  assert.ok(!mine.some(g => g.code === 'WND'));
  h.as(OFFICE);
  r = await h.call('PUT', `/api/onboarding/admin/sops/docs/${key}`, { retired: false });
  assert.ok(!r.data.docs.find(d => d.key === key).retired);
  assert.ok(h.log.some(a => a[2] === 'sop_added') && h.log.some(a => a[2] === 'sop_changed') && h.log.some(a => a[2] === 'sop_code_changed'));
});

test('the register is a registered collection and the pages read it', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.ok(read('dataMigration.js').includes("key: 'sop_register'"));
  assert.ok(read('public/staff-library.js').includes("/api/onboarding/sops"), 'the staff Library (onboarding and My GFC)');
  assert.ok(read('public/admin-hub.html').includes("/api/onboarding/admin/sops"));
});

test('the admin card renders before its data loads (no null read of roles)', () => {
  const hub = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin-hub.html'), 'utf8');
  const start = hub.indexOf('const SopRegisterCard'); const end = hub.indexOf('const PolicyFilesPage', start);
  const body = hub.slice(start, end);
  assert.ok(start > 0 && end > start, 'card found');
  assert.ok(!/[^.\w]d\.roles\.map/.test(body), 'the role list is guarded while d is still null');
});

test('the staff "every role" view and the admin view are built from one register the same way', () => {
  const fs = require('fs');
  const src = fs.readFileSync(require('path').join(__dirname, '..', 'routes', 'onboarding.js'), 'utf8');
  const staff = src.slice(src.indexOf("router.get('/api/onboarding/sops'"), src.indexOf('const sopAdminPayload'));
  const admin = src.slice(src.indexOf('const sopAdminPayload'), src.indexOf("router.get('/api/onboarding/admin/sops'"));
  assert.ok(/await sopRegister\(\)/.test(staff), 'staff view reads the shared register');
  // Every role the person holds, not only the first (owner, 2026-12-06).
  // Reading follows training (owner, 2026-12-06): the same builder, widened by the procedure table.
  assert.ok(/PA\.viewFor\(reg, \{ types, everyone \}, pt\.trainOf\)/.test(staff));
  assert.ok(/await rolesOfViewer\(req\)/.test(staff), 'roles read from the stored account');
  assert.ok(/SR\.view\(reg, \{ everyone: true \}\)/.test(admin), 'admin view is every role, same builder');
  const SR = require('../onboarding/sopRegister');
  const reg = SR.build({});
  assert.deepStrictEqual(SR.view(reg, { type: 'clinician', everyone: true }), SR.view(reg, { everyone: true }));
});

test('the retired Gusto SOP Set 3 and its guide are off the admin file list', () => {
  const sources = require('../onboarding/sources');
  const all = JSON.stringify(sources);
  assert.ok(!all.includes('ADMIN_SOPS_SET3'), 'Set 3 is retired');
  assert.ok(!all.includes('GUSTO_RECORDS_GUIDE'), 'the Gusto records guide is retired');
});
