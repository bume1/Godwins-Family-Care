'use strict';
// A pay or tax form that arrives outside Pay Setup (owner, 2026-12-04).
// Tasha's G-4 was sent through a custom onboarding task, uploaded to it and
// the task ticked done, and payroll still read "G-4 missing". A task naming a
// pay form is now refused once with where it is really done, and a pay form
// uploaded to an onboarding item is filed under that form so the office sees
// Use For → Mark On File on it.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const express = require('express');
const VF = require('../onboarding/versionFlags');
const G = require('../payFormGuard');

const G4_TEXT = "Form G-4 State of Georgia Employee's Withholding Allowance Certificate TASHA GREEN";

test('a task naming a pay form is recognised; an ordinary task is not', () => {
  assert.strictEqual(G.taskNamesPayForm('G-4 Form', ''), 'g4');
  assert.strictEqual(G.taskNamesPayForm('Complete your G4', ''), 'g4');
  assert.strictEqual(G.taskNamesPayForm('Tax paperwork', 'Please sign the W-4'), 'w4');
  assert.strictEqual(G.taskNamesPayForm('I-9 documents', ''), 'i9');
  assert.strictEqual(G.taskNamesPayForm('Send your W9', ''), 'w9');
  assert.strictEqual(G.taskNamesPayForm('W-8BEN for 1099', ''), 'w8ben');
  assert.strictEqual(G.taskNamesPayForm('Texas withholding certificate', ''), 'state_cert');
  assert.strictEqual(G.taskNamesPayForm('Shadow Bethel on two home visits', 'Read the referral guide'), null);
  assert.strictEqual(G.taskNamesPayForm('Watch the W40 video', ''), null);
  const r = G.taskRefusal('g4');
  assert.strictEqual(r.code, 'PAY_FORM_TASK');
  assert.match(r.error, /Pay Setup/);
  assert.match(r.error, /Mark On File/);
});

test('refileIfPayForm files a G-4 as a G-4, and leaves anything else alone', async () => {
  const rows = [
    { id: 'd1', kind: 'clinician_onboarding', status: 'received', uploaded_by_office: true, note: 'Onboarding: G-4 Form' },
    { id: 'd2', kind: 'clinician_onboarding', status: 'received', uploaded_by_office: false, note: '' }
  ];
  const textOf = async ({ bytes }) => ({ text: String(bytes), source: 'text' });
  const row = await G.refileIfPayForm({ rows, docId: 'd1', bytes: Buffer.from(G4_TEXT), mimeType: 'application/pdf', textOf, at: '2026-12-04T12:00:00Z' });
  assert.strictEqual(row.kind, 'g4');
  assert.strictEqual(row.status, 'accepted', 'the office filed it, so Use For is offered at once');
  assert.strictEqual(row.match.readsAs, 'g4');
  assert.strictEqual(row.match.filedAsDiffers, false);
  assert.match(row.note, /Reads as Georgia Form G-4/);
  assert.deepStrictEqual(row.kind_history.map(h => [h.from, h.to]), [['clinician_onboarding', 'g4']]);
  // A file she uploaded herself still waits for the office's review.
  const mine = await G.refileIfPayForm({ rows, docId: 'd2', bytes: Buffer.from(G4_TEXT), mimeType: 'application/pdf', textOf, at: 'x' });
  assert.strictEqual(mine.status, 'received');
  // Not a pay form: nothing changes.
  const before = JSON.stringify(rows);
  rows.push({ id: 'd3', kind: 'clinician_onboarding', status: 'received' });
  assert.strictEqual(await G.refileIfPayForm({ rows, docId: 'd3', bytes: Buffer.from('CPR certificate, American Heart Association'), mimeType: 'application/pdf', textOf, at: 'x' }), null);
  assert.strictEqual(rows[2].kind, 'clinician_onboarding');
  assert.ok(before.length > 0);
});

const USERS = {
  admin: { id: 'admin', name: 'Bianca Ume', role: 'admin' },
  li1: { id: 'li1', name: 'Lee Liaison', role: 'user', accountType: 'liaison' }
};
async function mount() {
  const store = {};
  const db = { get: async (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : null), set: async (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } };
  const activity = [];
  const app = express(); app.use(express.json());
  app.use(require('../routes/onboarding')({
    db, config: {}, logActivity: async (...a) => { activity.push(a); }, getUsers: async () => Object.values(USERS),
    authenticateToken: (req, res, next) => { req.user = USERS[req.headers['x-as']]; if (!req.user) return res.status(401).json({}); next(); },
    drive: { uploadStaffDocumentFile: async () => ({ fileId: 'drive-1' }) },
    detectFileType: () => 'application/pdf',
    staffDocTextOf: async ({ bytes }) => ({ text: Buffer.from(bytes).toString('latin1'), source: 'text' }),
    uuidv4: () => Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2),
    sourceLoader: { manualState: async () => ({ ok: true, currentVersion: '2.2', changeLog: VF.SEEDED_CHANGES.slice() }), checks: async () => ({ ok: true, sops: {}, library: {} }) }
  }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (as, m, p, b) => {
    const isForm = b instanceof FormData;
    const r = await fetch(base + p, { method: m, headers: Object.assign({ 'x-as': as }, isForm ? {} : { 'Content-Type': 'application/json' }), body: b ? (isForm ? b : JSON.stringify(b)) : undefined });
    return { status: r.status, body: await r.json() };
  };
  return { store, activity, call, close: () => server.close() };
}
const settle = () => new Promise(r => setTimeout(r, 50));

test('a custom task naming a G-4 is refused once, and created only on purpose', async () => {
  const h = await mount();
  try {
    await h.call('admin', 'PUT', '/api/onboarding/admin/people/li1/inputs', { chapter: 'G' });
    let r = await h.call('admin', 'POST', '/api/onboarding/admin/custom-tasks', { title: 'G-4 Form', askForFile: true, scope: { userId: 'li1' } });
    assert.strictEqual(r.status, 409);
    assert.strictEqual(r.body.code, 'PAY_FORM_TASK');
    assert.strictEqual(r.body.form, 'g4');
    assert.strictEqual(((await h.call('admin', 'GET', '/api/onboarding/admin/custom-tasks')).body.tasks || []).length, 0, 'nothing was created');
    r = await h.call('admin', 'POST', '/api/onboarding/admin/custom-tasks', { title: 'G-4 Form', askForFile: true, scope: { userId: 'li1' }, payFormOk: true });
    assert.strictEqual(r.status, 200);
    const tasks = (await h.call('admin', 'GET', '/api/onboarding/admin/custom-tasks')).body.tasks;
    assert.strictEqual(tasks[0].payForm, 'g4');
    // An ordinary task is untouched.
    assert.strictEqual((await h.call('admin', 'POST', '/api/onboarding/admin/custom-tasks', { title: 'Shadow two visits', scope: { userId: 'li1' } })).status, 200);
  } finally { h.close(); }
});

test('a G-4 uploaded to a task is filed as a G-4 in their Documents; another file is not', async () => {
  const h = await mount();
  try {
    await h.call('admin', 'PUT', '/api/onboarding/admin/people/li1/inputs', { chapter: 'G' });
    await h.call('admin', 'POST', '/api/onboarding/admin/custom-tasks', { title: 'G-4 Form', askForFile: true, scope: { userId: 'li1' }, payFormOk: true });
    await h.call('admin', 'POST', '/api/onboarding/admin/custom-tasks', { title: 'CPR card', askForFile: true, scope: { userId: 'li1' } });
    const track = (await h.call('li1', 'GET', '/api/onboarding/me')).body.track;
    const g4Task = track.items.find(i => i.custom && i.title === 'G-4 Form');
    const cprTask = track.items.find(i => i.custom && i.title === 'CPR card');
    const up = async (item, text, name) => {
      const fd = new FormData();
      fd.append('file', new Blob([Buffer.from(`%PDF-1.4 ${text}`)], { type: 'application/pdf' }), name);
      return h.call('admin', 'POST', `/api/onboarding/admin/people/li1/items/${item.id}/files`, fd);
    };
    assert.strictEqual((await up(g4Task, G4_TEXT, 'TSD_G-4_Signed.pdf')).status, 200);
    assert.strictEqual((await up(cprTask, 'American Heart Association BLS Provider', 'cpr.pdf')).status, 200);
    await settle();
    const docs = h.store.caregiver_documents;
    const g4 = docs.find(d => d.file_name === 'TSD_G-4_Signed.pdf');
    const cpr = docs.find(d => d.file_name === 'cpr.pdf');
    assert.strictEqual(g4.kind, 'g4');
    assert.strictEqual(g4.status, 'accepted');
    assert.strictEqual(g4.match.readsAs, 'g4');
    assert.strictEqual(cpr.kind, 'clinician_onboarding');
    assert.ok(h.activity.some(a => a[2] === 'onboarding_file_is_pay_form'));
    // Nothing is put on file in payroll by the read.
    assert.strictEqual(h.store.payroll_profiles, undefined);
  } finally { h.close(); }
});

test('the guard is wired: Check Documents reads onboarding and signed files, signing reads for a pay form, the form shows the warning', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const cg = read('routes/caregiver.js');
  assert.match(cg, /MATCH_KINDS = new Set\(\[[^\]]*'clinician_onboarding'[^\]]*'signed_document'/);
  const sp = read('routes/staffPortal.js');
  assert.match(sp, /payFormGuard\.refileIfPayForm\(/);
  const ob = read('public/onboarding.html');
  assert.match(ob, /PAY_FORM_TASK/);
  assert.match(ob, /Add Task Anyway/);
  assert.match(ob, /payFormOk/);
});
