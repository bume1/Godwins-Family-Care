'use strict';

// Nobody signs off their own onboarding (owner, 2026-12-02). A manager or a
// care coordinator holds the office's onboarding view, and before this they
// could start their own record and tick the office's steps on it. Driven
// through the real router over HTTP; every refusal is checked against what
// was stored, not only the status code.

const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const VF = require('../onboarding/versionFlags');

const ADMIN = { id: 'a1', name: 'Super Admin', role: 'admin' };
const MGR = { id: 'm1', name: 'Morgan Manager', role: 'user', accountType: 'manager', isManager: true };
const COORD = { id: 'k1', name: 'Coco Ordinator', role: 'user', accountType: 'coordinator', isManager: true };
const NP = { id: 'n1', name: 'Jordan Ellis', role: 'user', hasClinicalAccess: true };
const USERS = [ADMIN, MGR, COORD, NP];

async function mount(t) {
  const store = {};
  const db = { get: async (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : null), set: async (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } };
  let current = ADMIN;
  const app = express();
  app.use(express.json());
  app.use(require('../routes/onboarding')({
    db, config: {}, logActivity: async () => {}, getUsers: async () => USERS,
    authenticateToken: (req, _res, next) => { req.user = current; next(); },
    drive: { uploadStaffDocumentFile: async () => ({ fileId: 'F' }), downloadFileBuffer: async () => Buffer.alloc(0), describeDriveError: (e) => ({ reason: e.message }) },
    detectFileType: () => 'image/png', uuidv4: () => Math.random().toString(36).slice(2),
    sourceLoader: {
      manualState: async () => ({ ok: true, currentVersion: '2.2', changeLog: VF.SEEDED_CHANGES.slice() }),
      checks: async () => ({ ok: true, sops: {}, library: {}, errors: [] })
    },
    notify: () => ({}), getAppBaseUrl: async () => 'https://app.test.local'
  }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await res.json(); } catch (_) { /* binary */ }
    return { status: res.status, data };
  };
  return { store, call, as: (u) => { current = u; } };
}

const recordOf = (h, id) => (h.store.onboarding_records || []).find(r => String(r.userId) === String(id)) || null;

for (const who of [MGR, COORD]) {
  test(`a ${who.accountType} cannot start their own onboarding record`, async (t) => {
    const h = await mount(t);
    h.as(who);
    const r = await h.call('PUT', `/api/onboarding/admin/people/${who.id}/inputs`, { credentials: [] });
    assert.strictEqual(r.status, 403);
    assert.strictEqual(r.data.code, 'ONBOARDING_SELF_SIGNOFF');
    assert.strictEqual(recordOf(h, who.id), null);
  });

  test(`a ${who.accountType} cannot sign off, return, waive or reopen steps on their own record`, async (t) => {
    const h = await mount(t);
    h.as(ADMIN);
    assert.strictEqual((await h.call('PUT', `/api/onboarding/admin/people/${who.id}/inputs`, {})).status, 200);
    const before = JSON.stringify(recordOf(h, who.id));
    h.as(who);
    const writes = [
      ['POST', 'items/ANY/steps/0', {}],
      ['POST', 'items/ANY/return', { step: 0, reason: 'x' }],
      ['POST', 'items/ANY/not-applicable', { reason: 'x' }],
      ['POST', 'items/ANY/reopen', { reason: 'x' }],
      ['POST', 'items/ANY/notes', { note: 'x' }],
      ['POST', 'modules/ANY/complete', {}],
      ['POST', 'determinations/ANY', {}]
    ];
    for (const [m, p, b] of writes) {
      const r = await h.call(m, `/api/onboarding/admin/people/${who.id}/${p}`, b);
      assert.strictEqual(r.status, 403, `${m} ${p}`);
      assert.strictEqual(r.data.code, 'ONBOARDING_SELF_SIGNOFF', `${m} ${p}`);
    }
    assert.strictEqual(JSON.stringify(recordOf(h, who.id)), before, 'nothing on their record changed');
  });

  test(`a ${who.accountType} cannot add or remove a task on their own onboarding`, async (t) => {
    const h = await mount(t);
    h.as(ADMIN);
    await h.call('PUT', `/api/onboarding/admin/people/${who.id}/inputs`, {});
    const made = await h.call('POST', '/api/onboarding/admin/custom-tasks', { title: 'Office check', scope: { userId: who.id } });
    assert.strictEqual(made.status, 200, JSON.stringify(made.data));
    const taskId = (h.store.onboarding_custom_tasks || []).find(x => x.scope && x.scope.userId === who.id).id;
    h.as(who);
    const add = await h.call('POST', '/api/onboarding/admin/custom-tasks', { title: 'Skip me', scope: { userId: who.id } });
    assert.strictEqual(add.status, 403);
    assert.strictEqual(add.data.code, 'ONBOARDING_SELF_SIGNOFF');
    const del = await h.call('DELETE', `/api/onboarding/admin/custom-tasks/${taskId}`);
    assert.strictEqual(del.status, 403);
    const tasks = h.store.onboarding_custom_tasks.filter(x => x.scope && x.scope.userId === who.id);
    assert.strictEqual(tasks.length, 1, 'no task added');
    assert.ok(!tasks[0].removedAt, 'the office task was not removed');
  });
}

test('a manager still runs onboarding for everyone else', async (t) => {
  const h = await mount(t);
  h.as(MGR);
  const r = await h.call('PUT', `/api/onboarding/admin/people/${NP.id}/inputs`, { serviceLines: ['PRIVATE_PAY'], credentials: ['FNP'] });
  assert.strictEqual(r.status, 200);
  const s = await h.call('POST', `/api/onboarding/admin/people/${NP.id}/items/C.4.05/steps/0`, {});
  assert.notStrictEqual(s.status, 403);
  assert.ok(recordOf(h, NP.id));
});

test('a manager can still read their own record through the office view', async (t) => {
  const h = await mount(t);
  h.as(ADMIN);
  await h.call('PUT', `/api/onboarding/admin/people/${MGR.id}/inputs`, {});
  h.as(MGR);
  assert.strictEqual((await h.call('GET', `/api/onboarding/admin/people/${MGR.id}`)).status, 200);
});

test('the Super Admin can act on their own record', async (t) => {
  const h = await mount(t);
  h.as(ADMIN);
  const r = await h.call('PUT', `/api/onboarding/admin/people/${ADMIN.id}/inputs`, {});
  assert.strictEqual(r.status, 200);
  assert.ok(recordOf(h, ADMIN.id));
});

test('every write under an onboarding person goes through the self check', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../routes/onboarding.js'), 'utf8');
  const writes = src.match(/router\.(?:post|put|delete)\('\/api\/onboarding\/admin\/people\/:userId[^']*'[^\n]*/g) || [];
  assert.ok(writes.length >= 15, 'found the person write routes');
  for (const line of writes) assert.match(line, /requireOffice, notOwnRecord,/, line);
});
