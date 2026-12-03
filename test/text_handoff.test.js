// ============================================================
// Patient texts handed to the right coordinator as they land (owner,
// 2026-12-03): clinical to the Clinical Care Coordinator, clinical operations
// to the Clinical Operations Coordinator, sent at once, with a to-do.
//
// The pure sort is tested on its own; the rest runs the REAL messaging router
// on real Express with Quo's signature, reading stored rows back.
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const express = require('express');
const { v4: uuidv4 } = require('uuid');

const config = require('../config');
const messagingRoutes = require('../routes/messaging');
const th = require('../textHandoff');

const SECRET = Buffer.from('handoff-secret').toString('base64');
process.env.QUO_API_KEY = 'test-key';
process.env.QUO_WEBHOOK_SECRET = SECRET;
delete process.env.QUO_FROM_NUMBER;
const CARE_LINE = '+13462455658';
const MAIN_LINE = '+14049136705';

// ---- The sort -------------------------------------------------------------
test('clinical words go to clinical, with a reason that names no symptom', () => {
  assert.deepEqual(th.classify('Can I get a refill on my lisinopril'), { route: 'clinical', reason: 'Medication question', urgent: false });
  assert.deepEqual(th.classify('her sugar was 300 this morning'), { route: 'clinical', reason: 'Health question', urgent: false });
  assert.deepEqual(th.classify('did the lab results come back?'), { route: 'clinical', reason: 'Test results question', urgent: false });
});
test('urgent words are clinical and urgent, and the reason says call back now', () => {
  for (const m of ['Mom fell in the bathroom', 'he has chest pain', "she can't breathe well", 'should we call 911']) {
    assert.deepEqual(th.classify(m), { route: 'clinical', reason: 'Urgent: call back now', urgent: true }, m);
  }
});
test('operations words go to operations', () => {
  assert.equal(th.classify('Can we reschedule Thursday?').route, 'operations');
  assert.equal(th.classify('Can we reschedule Thursday?').reason, 'Scheduling');
  assert.equal(th.classify('I got a bill, what is this charge').reason, 'Billing or insurance');
  assert.equal(th.classify('I cannot log in to the portal').reason, 'Portal or login');
  assert.equal(th.classify('please fax the records to her cardiologist').reason, 'Paperwork or records');
  assert.equal(th.classify('the caregiver did not show up').reason, 'Caregiver visits');
});
test('any clinical word wins over an operations word', () => {
  assert.equal(th.classify('can you reschedule, my pain is worse').route, 'clinical');
  assert.equal(th.classify('when is my appointment, I need a refill').route, 'clinical');
});
test('a text the sort cannot place goes to clinical', () => {
  assert.deepEqual(th.classify('hello'), { route: 'clinical', reason: 'General message, please read', urgent: false });
  assert.equal(th.classify('').route, 'clinical');
});
test('the handoff text carries name, callback and reason, and none of the message', () => {
  const t = th.handoffText({ patientName: 'Juanita Guess', callback: '+14045550100', reason: 'Medication question', line: 'main', url: 'https://x/clinical#tasks' });
  assert.equal(t, 'GFC patient text on the Main line: Juanita Guess. Call back (404) 555-0100. Reason: Medication question. Open: https://x/clinical#tasks');
  const p = th.handoffText({ patientName: 'Juanita Guess', fromPoa: true, poaName: 'Luka Agent', callback: '+14045550200', reason: 'Scheduling', line: 'care_team' });
  assert.match(p, /346 line: Juanita Guess \(from POA Luka Agent\)\. Call back \(404\) 555-0200\./);
  assert.match(th.handoffText({ patientName: null, callback: '+14045559999', reason: 'Scheduling', line: 'main' }), /a number not on file/);
});

// ---- The webhook ------------------------------------------------------------
const USERS = () => [
  { id: 'admin-1', name: 'GFC Admin', email: 'admin@test.local', role: 'admin' },
  { id: 'fnp-1', name: 'Bethel Godwins', email: 'fnp@test.local', role: 'user', hasClinicalAccess: true },
  { id: 'cc-1', name: 'Clinical Coordinator', email: 'cc@test.local', role: 'user', isManager: true, phone: '470-555-0111' },
  { id: 'ops-1', name: 'Operations Coordinator', email: 'ops@test.local', role: 'user', isManager: true, phone: '470-555-0222' },
  { id: 'nophone-1', name: 'No Phone', email: 'np@test.local', role: 'user', isManager: true },
  { id: 'cg-1', name: 'A Caregiver', email: 'cg@test.local', role: 'caregiver', phone: '470-555-0333' },
  { id: 'client-1', name: 'Juanita Guess', email: 'c1@test.local', role: 'client', intake: { phone: '404-555-0100' }, careTeam: { assignedFNPs: ['fnp-1'] } },
  { id: 'poa-1', name: 'Luka Agent', email: 'poa@test.local', role: 'family', familyOfClientId: 'client-1', familyIsPoa: true, phone: '(404) 555-0200' }
];
const sign = (raw, ts = Date.now()) => {
  const mac = crypto.createHmac('sha256', Buffer.from(SECRET, 'base64')).update(Buffer.concat([Buffer.from(ts + '.'), Buffer.from(raw)])).digest('base64');
  return `hmac;1;${ts};${mac}`;
};
const incoming = (from, body, line = MAIN_LINE, id = 'AC' + uuidv4().slice(0, 8)) => ({ type: 'message.received', createdAt: new Date().toISOString(),
  data: { object: { id, object: 'message', from, to: [line], direction: 'incoming', body, media: [], createdAt: new Date().toISOString() } } });

const boot = async (opts = {}) => {
  const store = new Map([['users', opts.users || USERS()]]);
  if (opts.settings !== null) store.set('text_handoff_settings', opts.settings || { clinicalUserId: 'cc-1', operationsUserId: 'ops-1' });
  if (opts.roster) store.set('veteran_roster', opts.roster);
  const db = { get: async (k) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null), set: async (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); } };
  const texts = []; const activity = [];
  const smsClient = { sendText: async ({ to, content, from }) => { if (opts.quoDown) throw new Error('quo down'); texts.push({ to, content, from }); return { id: 'QM' + texts.length }; } };
  const getUsers = async () => await db.get('users');
  const authenticateToken = async (req, res, next) => {
    const u = (await getUsers()).find(x => x.id === req.headers['x-as']);
    if (!u) return res.status(401).json({ code: 'AUTH_MISSING' });
    req.user = { id: u.id, email: u.email, name: u.name, role: u.role, isManager: !!u.isManager, accountStatus: 'active' };
    next();
  };
  const app = express();
  app.use('/api/webhooks/quo', express.raw({ type: '*/*' }));
  app.use(express.json());
  app.use(messagingRoutes({
    db, config, logActivity: async (...a) => { activity.push(a); },
    queueNotification: async () => ({ queued: true }),
    getUsers, authenticateToken, uuidv4, smsClient, getAppBaseUrl: async () => 'https://app.test.local',
    notify: () => ({ staffMessageWaiting: async () => {} })
  }));
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const hook = async (evt) => {
    const raw = JSON.stringify(evt);
    const res = await fetch(base + '/api/webhooks/quo', { method: 'POST', headers: { 'Content-Type': 'application/json', 'openphone-signature': sign(raw) }, body: raw });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const call = async (as, method, p, json) => {
    const res = await fetch(base + p, { method, headers: { 'x-as': as || '', 'Content-Type': 'application/json' }, body: json ? JSON.stringify(json) : undefined });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  return { store, texts, activity, hook, call, close: () => server.close() };
};
const rows = (h, k) => h.store.get(k) || [];

test('a patient text on the MAIN line is recorded and handed to clinical at once, with a to-do', async () => {
  const h = await boot();
  try {
    const r = await h.hook(incoming('+14045550100', 'Can I get a refill on my metoprolol?'));
    assert.equal(r.status, 200);
    assert.equal(r.data.outcome, 'recorded');
    // In the patient's Care Team thread, as before for the 346 line.
    assert.equal(rows(h, 'messages').length, 1);
    // One text, to the clinical coordinator, naming no medicine.
    assert.equal(h.texts.length, 1);
    assert.equal(h.texts[0].to, '+14705550111');
    assert.equal(h.texts[0].from, CARE_LINE);
    assert.match(h.texts[0].content, /Juanita Guess\. Call back \(404\) 555-0100\. Reason: Medication question\./);
    assert.doesNotMatch(h.texts[0].content, /metoprolol/i);
    // The to-do: assigned to them, about the patient, the message inside.
    const [task] = rows(h, 'clinical_tasks');
    assert.equal(task.assigneeId, 'cc-1');
    assert.equal(task.clientId, 'client-1');
    assert.equal(task.category, 'call');
    assert.match(task.title, /^Text from Juanita Guess: Medication question$/);
    assert.match(task.detail, /metoprolol/);
    const [ho] = rows(h, 'text_handoffs');
    assert.equal(ho.outcome, 'handed_off');
    assert.equal(ho.line, 'main');
    assert.equal(ho.texted, true);
    assert.equal(ho.taskId, task.id);
    // The audit row never carries the message.
    const audit = h.activity.find(a => a[2] === 'text_handed_off');
    assert.ok(audit);
    assert.doesNotMatch(JSON.stringify(audit), /metoprolol/);
  } finally { h.close(); }
});

test('an operations text on the 346 line goes to operations; a POA is named as the POA', async () => {
  const h = await boot();
  try {
    await h.hook(incoming('+14045550200', 'Can we move the Thursday appointment?', CARE_LINE));
    assert.equal(h.texts.length, 1);
    assert.equal(h.texts[0].to, '+14705550222');
    assert.match(h.texts[0].content, /346 line: Juanita Guess \(from POA Luka Agent\)\. Call back \(404\) 555-0200\. Reason: Scheduling\./);
    assert.equal(rows(h, 'clinical_tasks')[0].assigneeId, 'ops-1');
  } finally { h.close(); }
});

test('an urgent text is a priority-urgent to-do', async () => {
  const h = await boot();
  try {
    await h.hook(incoming('+14045550100', 'Mom fell and hit her head'));
    assert.equal(rows(h, 'clinical_tasks')[0].priority, 'urgent');
    assert.match(h.texts[0].content, /Reason: Urgent: call back now\./);
  } finally { h.close(); }
});

test('texts in a row join the open handoff; an urgent one always texts', async () => {
  const h = await boot();
  try {
    await h.hook(incoming('+14045550100', 'question about my meds'));
    await h.hook(incoming('+14045550100', 'the blue pill'));
    assert.equal(h.texts.length, 1, 'the second text does not text the coordinator again');
    assert.equal(rows(h, 'clinical_tasks').length, 1);
    assert.match(rows(h, 'clinical_tasks')[0].detail, /the blue pill/);
    assert.equal(rows(h, 'text_handoffs')[0].followOns, 1);
    await h.hook(incoming('+14045550100', 'now she has chest pain'));
    assert.equal(h.texts.length, 2);
    assert.equal(rows(h, 'clinical_tasks').length, 2);
  } finally { h.close(); }
});

test('a number not on file goes to its coordinator by text, with no to-do', async () => {
  const h = await boot();
  try {
    const r = await h.hook(incoming('+14045559999', 'Hi, I want to set up a visit for my dad'));
    assert.equal(r.data.outcome, 'unknown_number');
    assert.equal(h.texts.length, 1);
    assert.equal(h.texts[0].to, '+14705550222');
    assert.match(h.texts[0].content, /a number not on file\. Call back \(404\) 555-9999\. Reason: Scheduling\./);
    assert.equal(rows(h, 'clinical_tasks').length, 0);
  } finally { h.close(); }
});

test('staff and veterans on the roster never make a handoff', async () => {
  const h = await boot({ roster: [{ id: 'v1', firstName: 'Vet', phone: '404-555-0777' }] });
  try {
    await h.hook(incoming('+14705550111', 'On it, calling her now'));
    await h.hook(incoming('+14705550333', 'Running 10 min late'));
    await h.hook(incoming('+14045550777', 'ok thanks see you then'));
    assert.equal(h.texts.length, 0);
    assert.equal(rows(h, 'text_handoffs').length, 0);
  } finally { h.close(); }
});

test('nobody set to receive: nothing sent, and the row says so', async () => {
  const h = await boot({ settings: null });
  try {
    const r = await h.hook(incoming('+14045550100', 'refill please'));
    assert.equal(r.data.outcome, 'recorded');
    assert.equal(h.texts.length, 0);
    assert.equal(rows(h, 'text_handoffs')[0].outcome, 'no_recipient');
    assert.equal(rows(h, 'messages').length, 1, 'the message still reaches the thread');
  } finally { h.close(); }
});

test('a recipient with no phone gets the to-do; Quo failing never fails the webhook', async () => {
  const h = await boot({ settings: { clinicalUserId: 'nophone-1', operationsUserId: 'ops-1' } });
  try {
    await h.hook(incoming('+14045550100', 'refill please'));
    assert.equal(rows(h, 'clinical_tasks')[0].assigneeId, 'nophone-1');
    const [ho] = rows(h, 'text_handoffs');
    assert.equal(ho.texted, false);
    assert.match(ho.textError, /No US mobile number/);
  } finally { h.close(); }
  const d = await boot({ quoDown: true });
  try {
    const r = await d.hook(incoming('+14045550100', 'appointment time?'));
    assert.equal(r.status, 200);
    assert.equal(rows(d, 'text_handoffs')[0].texted, false);
    assert.equal(rows(d, 'clinical_tasks').length, 1);
  } finally { d.close(); }
});

test('the setting: admin only, and only an active clinical-team member can be chosen', async () => {
  const h = await boot({ settings: null });
  try {
    assert.equal((await h.call('fnp-1', 'GET', '/api/admin/text-handoffs')).status, 403);
    const view = await h.call('admin-1', 'GET', '/api/admin/text-handoffs');
    assert.equal(view.status, 200);
    assert.ok(view.data.eligible.some(u => u.id === 'cc-1' && u.hasPhone));
    assert.ok(!view.data.eligible.some(u => u.id === 'cg-1'), 'a caregiver cannot take a to-do');
    const bad = await h.call('admin-1', 'PUT', '/api/admin/text-handoffs', { clinicalUserId: 'cg-1', operationsUserId: 'ops-1' });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.code, 'HANDOFF_RECIPIENT_INVALID');
    const ok = await h.call('admin-1', 'PUT', '/api/admin/text-handoffs', { clinicalUserId: 'cc-1', operationsUserId: 'ops-1' });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.clinicalUserId, 'cc-1');
    assert.equal(h.store.get('text_handoff_settings').updatedById, 'admin-1');
    await h.hook(incoming('+14045550100', 'refill please'));
    const after = await h.call('admin-1', 'GET', '/api/admin/text-handoffs');
    assert.equal(after.data.recent[0].assigneeName, 'Clinical Coordinator');
    assert.equal(after.data.recent[0].patientName, 'Juanita Guess');
  } finally { h.close(); }
});
