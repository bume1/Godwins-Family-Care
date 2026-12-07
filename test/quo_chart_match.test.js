// Calls and texts on the Main and 346 lines reach the chart for every patient
// (owner, 2026-12-07). Covers: other numbers on a patient's file, calls with
// family and contacts, missed calls, numbers not on file kept for the office,
// assigning one files what was kept, and reading Quo's history (backfill),
// which notifies nobody.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const express = require('express');
const { v4: uuidv4 } = require('uuid');

const config = require('../config');
const messagingRoutes = require('../routes/messaging');
const quoSms = require('../quoSms');
const cc = require('../chartCommunications');

const SECRET = Buffer.from('chart-match-secret').toString('base64');
process.env.QUO_API_KEY = 'test-key';
process.env.QUO_WEBHOOK_SECRET = SECRET;
delete process.env.QUO_FROM_NUMBER;
const CARE_LINE = '+13462455658';
const MAIN_LINE = '+14049136705';

const USERS = () => [
  { id: 'admin-1', name: 'GFC Admin', email: 'admin@test.local', role: 'admin' },
  { id: 'fnp-1', name: 'Bethel Godwins', email: 'fnp@test.local', role: 'user', hasClinicalAccess: true },
  { id: 'cc-1', name: 'Clinical Coordinator', email: 'cc@test.local', role: 'user', isManager: true, phone: '470-555-0111' },
  { id: 'client-1', name: 'Juanita Guess', email: 'c1@test.local', role: 'client', intake: { phone: '404-555-0100',
    primaryContact: { name: 'Ann Guess', relationship: 'Daughter', phone: '404-555-0300' } }, careTeam: { assignedFNPs: ['fnp-1'] } },
  { id: 'client-2', name: 'Dorothy Moss', email: 'c2@test.local', role: 'client', intake: { phone: '404-555-0400' }, careTeam: { assignedFNPs: ['fnp-1'] } },
  { id: 'fam-1', name: 'Sam Guess', email: 'f1@test.local', role: 'family', familyOfClientId: 'client-1', phone: '404-555-0500' }
];

// ---- Pure matching ------------------------------------------------------------
test('a number the office added to a patient file matches that patient, for texts and calls', () => {
  const users = USERS();
  users[3].alternatePhones = [{ phone: '+16785550199', label: 'Cell' }, '770-555-0101'];
  assert.ok(quoSms.phonesForClient(users[3]).includes('+16785550199'));
  assert.ok(quoSms.phonesForClient(users[3]).includes('+17705550101'), 'a plain string entry works too');
  assert.equal(quoSms.matchPhone('678-555-0199', users)[0].client.id, 'client-1');
  assert.equal(quoSms.matchCallPhone('+17705550101', users)[0].client.id, 'client-1');
});

test('a call with family or a contact on the file matches the patient, marked as a contact; texts do not', () => {
  const users = USERS();
  const fam = quoSms.matchCallPhone('+14045550500', users);
  assert.equal(fam.length, 1);
  assert.equal(fam[0].client.id, 'client-1');
  assert.equal(fam[0].isContact, true);
  assert.equal(fam[0].isPoa, false);
  const contact = quoSms.matchCallPhone('+14045550300', users);
  assert.equal(contact[0].client.id, 'client-1');
  assert.equal(contact[0].user.name, 'Ann Guess');
  assert.equal(contact[0].user.relationship, 'Daughter');
  assert.equal(quoSms.matchPhone('+14045550300', users).length, 0, 'a contact is never a texter in the patient\'s thread');
  assert.equal(quoSms.matchCallPhone('+19995550000', users).length, 0);
});

test('the patient\'s own number wins over a contact match', () => {
  const users = USERS();
  users[4].intake.primaryContact = { name: 'X', phone: '404-555-0100' }; // client-2 lists client-1's number
  const hits = quoSms.matchCallPhone('+14045550100', users);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].client.id, 'client-1');
});

test('a call nobody answered becomes a MISSED row with nothing to write', () => {
  const ev = cc.readCallEvent({ type: 'call.completed', data: { object: { id: 'M1', direction: 'incoming', from: '+14045550100', to: MAIN_LINE, status: 'no-answer', completedAt: '2026-12-01T15:00:00Z' } } });
  assert.equal(ev.answered, false);
  const row = cc.buildCallRow({ id: 'r1', ev, hit: { user: { id: 'client-1', name: 'Juanita Guess' }, client: { id: 'client-1', name: 'Juanita Guess' }, isPoa: false }, at: '2026-12-01T15:00:01Z' });
  assert.equal(row.status, cc.CALL_STATUS ? cc.CALL_STATUS.MISSED || 'missed' : 'missed');
  assert.equal(row.answered, false);
  assert.match(cc.callDetail(row), /^Missed call from/);
});

// ---- Webhook + admin routes ------------------------------------------------------
const sign = (raw, ts = Date.now()) => {
  const mac = crypto.createHmac('sha256', Buffer.from(SECRET, 'base64')).update(Buffer.concat([Buffer.from(ts + '.'), Buffer.from(raw)])).digest('base64');
  return `hmac;1;${ts};${mac}`;
};
const callEvt = (o) => ({ type: 'call.completed', createdAt: new Date().toISOString(), data: { object: { id: 'AC' + uuidv4().slice(0, 8), direction: 'incoming',
  to: MAIN_LINE, status: 'completed', answeredAt: '2026-12-07T14:00:00Z', completedAt: '2026-12-07T14:06:00Z', ...o } } });
const textEvt = (from, body, line = MAIN_LINE, id = 'TX' + uuidv4().slice(0, 8)) => ({ type: 'message.received', createdAt: new Date().toISOString(),
  data: { object: { id, object: 'message', from, to: [line], direction: 'incoming', body, media: [], createdAt: new Date().toISOString() } } });

const boot = async (opts = {}) => {
  const store = new Map([['users', opts.users || USERS()], ['text_handoff_settings', { clinicalUserId: 'cc-1' }]]);
  const db = { get: async (k) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null), set: async (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); } };
  const texts = []; const activity = []; const notified = [];
  const history = opts.history || { calls: [], messages: [], summaries: {}, transcripts: {} };
  const smsClient = {
    sendText: async ({ to, content, from }) => { texts.push({ to, content, from }); return { id: 'QM' + texts.length }; },
    listPhoneNumbers: async () => [{ id: 'PN-main', number: MAIN_LINE }, { id: 'PN-346', number: CARE_LINE }],
    listCalls: async ({ phoneNumberId, participant }) => history.calls.filter(c => c._line === phoneNumberId && c._who === participant),
    listMessages: async ({ phoneNumberId, participant }) => history.messages.filter(m => m._line === phoneNumberId && m._who === participant),
    getCallSummary: async (id) => history.summaries[id] || null,
    getCallTranscript: async (id) => history.transcripts[id] || null
  };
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
    queueNotification: async (...a) => { notified.push(a); return { queued: true }; },
    getUsers, authenticateToken, uuidv4, smsClient, getAppBaseUrl: async () => 'https://app.test.local',
    notify: () => ({ staffMessageWaiting: async (...a) => { notified.push(a); } })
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
  return { store, texts, activity, notified, hook, call, close: () => server.close() };
};
const rows = (h, k) => h.store.get(k) || [];

test('an answered call from family on the file lands on the patient\'s chart, waiting to be documented', async () => {
  const h = await boot();
  try {
    const r = await h.hook(callEvt({ from: '+14045550500' }));
    assert.equal(r.status, 200);
    const [row] = rows(h, 'phone_calls');
    assert.equal(row.client_id, 'client-1');
    assert.equal(row.with_contact, true);
    assert.equal(row.status, 'waiting');
  } finally { h.close(); }
});

test('a call on the 346 line nobody answered is on the chart as missed, not dropped', async () => {
  const h = await boot();
  try {
    await h.hook(callEvt({ from: '+14045550100', to: CARE_LINE, status: 'no-answer', answeredAt: null }));
    const [row] = rows(h, 'phone_calls');
    assert.equal(row.client_id, 'client-1');
    assert.equal(row.status, 'missed');
    assert.equal(rows(h, 'sms_events').slice(-1)[0].outcome, 'call_missed');
  } finally { h.close(); }
});

test('a call and a text from a number on nobody\'s file are kept for the office, then filed when assigned', async () => {
  const h = await boot();
  try {
    const NEW = '+16785550199';
    await h.hook(callEvt({ from: NEW }));
    await h.hook(textEvt(NEW, 'This is Juanita, my new cell'));
    assert.equal(rows(h, 'phone_calls').length, 0);
    assert.equal(rows(h, 'messages').length, 0);
    assert.equal(rows(h, 'quo_unmatched').length, 2);

    const view = await h.call('admin-1', 'GET', '/api/admin/quo-unmatched');
    assert.equal(view.status, 200);
    assert.equal(view.data.numbers.length, 1);
    assert.equal(view.data.numbers[0].phone, NEW);
    assert.equal(view.data.numbers[0].calls, 1);
    assert.equal(view.data.numbers[0].texts, 1);
    assert.ok(view.data.webhook.lastEventAt, 'the card shows when Quo last reached us');

    // Not an admin: refused.
    assert.equal((await h.call('cc-1', 'GET', '/api/admin/quo-unmatched')).status, 403);

    const notifiedBefore = h.notified.length;
    const textsBefore = h.texts.length;
    const a = await h.call('admin-1', 'POST', '/api/admin/quo-unmatched/assign', { phone: NEW, clientId: 'client-1', label: 'Cell' });
    assert.equal(a.status, 200);
    assert.equal(a.data.result.refiled.filed, 2);
    const u = rows(h, 'users').find(x => x.id === 'client-1');
    assert.equal(u.alternatePhones[0].phone, NEW);
    assert.equal(u.alternatePhones[0].addedById, 'admin-1');
    const [callRow] = rows(h, 'phone_calls');
    assert.equal(callRow.client_id, 'client-1');
    const [m] = rows(h, 'messages');
    assert.equal(m.client_id, 'client-1');
    assert.equal(m.filed_late, true);
    assert.equal(h.notified.length, notifiedBefore, 'a text filed late notifies nobody');
    assert.equal(h.texts.length, textsBefore, 'and is handed to nobody');
    assert.equal(a.data.numbers.length, 0, 'the number leaves the list');

    // From now on the live webhook files it straight away.
    await h.hook(textEvt(NEW, 'Thank you'));
    assert.equal(rows(h, 'messages').length, 2);
  } finally { h.close(); }
});

test('a number already on another patient\'s file is never assigned to a second one', async () => {
  const h = await boot();
  try {
    const r = await h.call('admin-1', 'POST', '/api/admin/quo-unmatched/assign', { phone: '404-555-0400', clientId: 'client-1' });
    assert.equal(r.status, 409);
    assert.equal(r.data.code, 'PHONE_ON_OTHER_FILE');
  } finally { h.close(); }
});

test('a staff number is not kept, and "Not a patient" stops keeping a number', async () => {
  const h = await boot();
  try {
    await h.hook(textEvt('+14705550111', 'on my way'));
    assert.equal(rows(h, 'quo_unmatched').length, 0, 'a coordinator texting the line is not a patient');
    await h.hook(callEvt({ from: '+18005550000' }));
    assert.equal(rows(h, 'quo_unmatched').length, 1);
    const r = await h.call('admin-1', 'POST', '/api/admin/quo-unmatched/ignore', { phone: '+18005550000' });
    assert.equal(r.status, 200);
    assert.equal(rows(h, 'quo_unmatched').length, 0);
    await h.hook(callEvt({ from: '+18005550000' }));
    assert.equal(rows(h, 'quo_unmatched').length, 0);
  } finally { h.close(); }
});

test('backfill reads Quo history for each patient number on both lines, files calls with their summary, and notifies nobody', async () => {
  const history = {
    calls: [
      { _line: 'PN-main', _who: '+14045550100', id: 'HC1', direction: 'incoming', status: 'completed', answeredAt: '2026-11-20T15:00:00Z', completedAt: '2026-11-20T15:08:00Z', createdAt: '2026-11-20T15:00:00Z' },
      { _line: 'PN-346', _who: '+14045550400', id: 'HC2', direction: 'outgoing', status: 'no-answer', completedAt: '2026-11-21T15:00:00Z', createdAt: '2026-11-21T15:00:00Z' }
    ],
    messages: [
      { _line: 'PN-main', _who: '+14045550100', id: 'HM1', direction: 'incoming', body: 'Need a refill', createdAt: '2026-11-22T15:00:00Z' },
      { _line: 'PN-main', _who: '+14045550100', id: 'HM2', direction: 'outgoing', body: 'Sent to your pharmacy', createdAt: '2026-11-22T15:30:00Z' }
    ],
    summaries: { HC1: { summary: ['Discussed refill'], nextSteps: ['Send to pharmacy'] } },
    transcripts: {}
  };
  const h = await boot({ history });
  try {
    const r = await h.call('admin-1', 'POST', '/api/admin/quo-backfill', { days: 30 });
    assert.equal(r.status, 200);
    let last;
    for (let i = 0; i < 50; i++) { last = h.store.get('quo_backfill_last'); if (last && last.status !== 'running') break; await new Promise(res => setTimeout(res, 20)); }
    assert.equal(last.status, 'done');
    assert.equal(last.callsCharted, 2);
    assert.equal(last.textsCharted, 2, 'the patient text and the office reply typed in Quo');
    assert.equal(last.summaries, 1);
    const calls = rows(h, 'phone_calls');
    const c1 = calls.find(c => c.quo_call_id === 'HC1');
    assert.equal(c1.client_id, 'client-1');
    assert.deepEqual(c1.summary, ['Discussed refill']);
    assert.equal(calls.find(c => c.quo_call_id === 'HC2').status, 'missed');
    assert.ok(rows(h, 'messages').every(m => m.filed_late === true));
    assert.equal(h.texts.length, 0, 'a backfilled text is handed to nobody');
    assert.equal(h.notified.length, 0);

    // Running it again files nothing twice.
    await h.call('admin-1', 'POST', '/api/admin/quo-backfill', { days: 30 });
    for (let i = 0; i < 50; i++) { last = h.store.get('quo_backfill_last'); if (last && last.status !== 'running') break; await new Promise(res => setTimeout(res, 20)); }
    assert.equal(rows(h, 'phone_calls').length, 2);
    assert.equal(rows(h, 'messages').length, 2);
  } finally { h.close(); }
});

test('webhook coverage names each line\'s missing events, and never the URL or key', () => {
  const q = require('../quoSms');
  const lines = [{ name: 'Main line', number: '+14049136705', id: 'PNmain' }, { name: '346 line', number: '+13462455658', id: 'PN346' }];
  const url = 'https://app.example.com/api/webhooks/quo';
  const all = q.REQUIRED_WEBHOOK_EVENTS;
  const ok = q.webhookCoverage([{ url, status: 'enabled', events: all, resourceIds: ['*'], key: 'SECRETKEY' }], lines);
  assert.strictEqual(ok.ok, true);
  assert.ok(!JSON.stringify(ok).includes('SECRETKEY') && !JSON.stringify(ok).includes(url));
  const gap = q.webhookCoverage([
    { url, status: 'enabled', events: ['message.received', 'call.completed'], resourceIds: ['PNmain', 'PN346'] },
    { url, status: 'enabled', events: ['call.summary.completed', 'call.transcript.completed'], resourceIds: ['PNmain'] },
    { url: 'https://other.example.com/hook', status: 'enabled', events: all, resourceIds: ['*'] }
  ], lines);
  assert.strictEqual(gap.ok, false);
  assert.deepStrictEqual(gap.lines.find(l => l.name === 'Main line').missingEvents, []);
  assert.deepStrictEqual(gap.lines.find(l => l.name === '346 line').missingEvents, ['call.summary.completed', 'call.transcript.completed']);
  const off = q.webhookCoverage([{ url, status: 'disabled', events: all, resourceIds: ['*'] }], lines);
  assert.ok(off.problems.some(p => /turned off/.test(p)));
  const none = q.webhookCoverage([], lines);
  assert.ok(none.problems.some(p => /No Quo webhook/.test(p)));
  const lost = q.webhookCoverage([{ url, status: 'enabled', events: all, resourceIds: ['*'] }], [{ name: '346 line', id: null }]);
  assert.ok(lost.problems.some(p => /not found in Quo/.test(p)));
});
