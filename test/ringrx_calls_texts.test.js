// Calls and texts on the RingRx clinical line file to the chart the same way
// Quo's do (owner, 2026-12-07), and Connect Quo makes any Quo webhook the
// check finds missing.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const express = require('express');
const { v4: uuidv4 } = require('uuid');

const config = require('../config');
const messagingRoutes = require('../routes/messaging');
const quoSms = require('../quoSms');
const rc = require('../ringrxComms');

process.env.QUO_API_KEY = 'test-key';
process.env.QUO_WEBHOOK_SECRET = Buffer.from('env-secret').toString('base64');
process.env.RINGRX_WEBHOOK_SECRET = 'ringrx-webhook-secret-long-enough-0123456789';
delete process.env.QUO_FROM_NUMBER;
delete process.env.RINGRX_CLINICAL_NUMBER;
const CLIN = '+17702758990';
const MAIN_LINE = '+14049136705';
const CARE_LINE = '+13462455658';

const USERS = () => [
  { id: 'admin-1', name: 'GFC Admin', email: 'admin@test.local', role: 'admin' },
  { id: 'fnp-1', name: 'Bethel Godwins', email: 'fnp@test.local', role: 'user', hasClinicalAccess: true },
  { id: 'cc-1', name: 'Clinical Coordinator', email: 'cc@test.local', role: 'user', isManager: true, phone: '470-555-0111' },
  { id: 'client-1', name: 'Juanita Guess', email: 'c1@test.local', role: 'client', intake: { phone: '404-555-0100',
    primaryContact: { name: 'Ann One', relationship: 'Daughter', phone: '404-555-0300' } }, careTeam: { assignedFNPs: ['fnp-1'] } }
];

// ---- The adapter -----------------------------------------------------------------
test('a RingRx inbound text on the clinical line reads as a Quo message.received', () => {
  const evt = rc.smsEvent({ uuid: 'u1', from: '(404) 555-0100', to: '7702758990', message: 'Refill please', timestamp: '1765119600000' });
  const ev = quoSms.readEvent(evt);
  assert.equal(ev.direction, 'incoming');
  assert.equal(ev.patientPhone, '+14045550100');
  assert.equal(ev.officePhone, CLIN);
  assert.equal(ev.body, 'Refill please');
  assert.equal(ev.id, 'ringrx:u1');
  assert.equal(ev.at, new Date(1765119600000).toISOString());
});

test('an outgoing RingRx text (from a user email) reads as sent from the clinical line', () => {
  const ev = quoSms.readEvent(rc.smsEvent({ uuid: 'u2', from: 'eldeeb@godwinsfamilycarellc.com', to: '+14045550100', message: 'Done' }));
  assert.equal(ev.direction, 'outgoing');
  assert.equal(ev.officePhone, CLIN);
  assert.equal(ev.patientPhone, '+14045550100');
});

test('a text on another RingRx number, or with no id, is not ours', () => {
  assert.equal(rc.smsEvent({ uuid: 'u3', from: '+14045550100', to: '+17702758000', message: 'x' }), null);
  assert.equal(rc.smsEvent({ from: '+14045550100', to: CLIN, message: 'x' }), null);
});

test('a RingRx CDR becomes call.completed: answered from bill_duration, missed at 0', () => {
  const base = { id: 'cdr1', direction: 'inbound', start_time: '2026-12-07T15:00:00Z', caller_id_number: '4045550100', dialed_digits: '17702758990', called_party: '201' };
  const cc = require('../chartCommunications');
  const answered = cc.readCallEvent(rc.cdrEvent({ ...base, duration: 400, bill_duration: 380 }));
  assert.equal(answered.answered, true);
  assert.equal(answered.durationSec, 380);
  assert.equal(answered.patientPhone, '+14045550100');
  assert.equal(answered.officePhone, CLIN);
  assert.equal(answered.callId, 'ringrx:cdr1');
  const missed = cc.readCallEvent(rc.cdrEvent({ ...base, id: 'cdr2', duration: 30, bill_duration: 0 }));
  assert.equal(missed.answered, false);
  const out = cc.readCallEvent(rc.cdrEvent({ id: 'cdr3', direction: 'outbound', start_time: '2026-12-07T15:00:00Z', calling_party: '201', caller_id_number: '7702758990', dialed_digits: '14045550100', duration: 70, bill_duration: 60 }));
  assert.equal(out.direction, 'outgoing');
  assert.equal(out.patientPhone, '+14045550100');
});

test('internal calls and calls on other RingRx numbers are not ours', () => {
  assert.equal(rc.cdrEvent({ id: 'i1', direction: 'internal', caller_id_number: '201', dialed_digits: '202' }), null);
  assert.equal(rc.cdrEvent({ id: 'i2', direction: 'inbound', caller_id_number: '4045550100', dialed_digits: '17702758000', duration: 10, bill_duration: 5 }), null);
});

test('the body is read as JSON, a form, or raw bytes', () => {
  assert.deepEqual(rc.readBody({ body: Buffer.from('{"uuid":"a"}') }), { uuid: 'a' });
  assert.deepEqual(rc.readBody({ body: Buffer.from('uuid=a&from=%2B14045550100') }), { uuid: 'a', from: '+14045550100' });
  assert.deepEqual(rc.readBody({ body: { uuid: 'b' } }), { uuid: 'b' });
});

// ---- Routes ------------------------------------------------------------------------
const boot = async (opts = {}) => {
  const store = new Map([['users', USERS()], ['text_handoff_settings', { clinicalUserId: 'cc-1' }]]);
  const db = { get: async (k) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null), set: async (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); } };
  const activity = []; const made = [];
  const hooks = opts.hooks || [];
  const smsClient = {
    sendText: async () => ({ id: 'QM1' }),
    listPhoneNumbers: async () => [{ id: 'PN-main', number: MAIN_LINE }, { id: 'PN-346', number: CARE_LINE }],
    listCalls: async () => [], listMessages: async () => [],
    getCallSummary: async () => null, getCallTranscript: async () => null,
    listWebhooks: async () => hooks,
    createWebhook: async (kind, body) => {
      made.push({ kind, ...body });
      const key = Buffer.from(`key-${kind}`).toString('base64');
      hooks.push({ id: 'WH' + made.length, url: body.url, events: body.events, resourceIds: body.resourceIds, status: 'enabled' });
      return { id: 'WH' + made.length, key, events: body.events };
    }
  };
  const ringrxCalls = [];
  const ringrxClient = opts.ringrxClient || {
    status: () => ({ configured: true, reason: null }),
    callsAndTextsStatus: async () => ({ calls: true, texts: true, numberFound: true }),
    connectCallsAndTexts: async (a) => { ringrxCalls.push(a); return { cdrCallbackId: 'c', smsCallbackId: 's', textsBound: true, textsSkipped: null, created: { sms: true, cdr: true } }; }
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
  app.use(['/api/webhooks/ringrx/sms', '/api/webhooks/ringrx/cdr'], express.raw({ type: () => true }));
  app.use(express.json());
  app.use(messagingRoutes({
    db, config, logActivity: async (...a) => { activity.push(a); },
    queueNotification: async () => ({ queued: true }),
    getUsers, authenticateToken, uuidv4, smsClient, ringrxClient, getAppBaseUrl: async () => 'https://app.test.local',
    notify: () => ({ staffMessageWaiting: async () => {} })
  }));
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = 'Basic ' + Buffer.from('ringrx:' + process.env.RINGRX_WEBHOOK_SECRET).toString('base64');
  const ringrxPost = async (kind, body, { headers = { Authorization: auth }, form = false } = {}) => {
    const res = await fetch(`${base}/api/webhooks/ringrx/${kind}`, { method: 'POST',
      headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json', ...headers },
      body: form ? new URLSearchParams(body).toString() : JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const call = async (as, method, p, json) => {
    const res = await fetch(base + p, { method, headers: { 'x-as': as || '', 'Content-Type': 'application/json' }, body: json ? JSON.stringify(json) : undefined });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const quoHook = async (evt, secretB64) => {
    const raw = JSON.stringify(evt); const ts = Date.now();
    const mac = crypto.createHmac('sha256', Buffer.from(secretB64, 'base64')).update(Buffer.concat([Buffer.from(ts + '.'), Buffer.from(raw)])).digest('base64');
    const res = await fetch(base + '/api/webhooks/quo', { method: 'POST', headers: { 'Content-Type': 'application/json', 'openphone-signature': `hmac;1;${ts};${mac}` }, body: raw });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  return { store, activity, made, hooks, ringrxCalls, ringrxPost, call, quoHook, base, close: () => server.close() };
};
const rows = (h, k) => h.store.get(k) || [];
const cdr = (o) => ({ id: 'cdr' + uuidv4().slice(0, 6), direction: 'inbound', start_time: '2026-12-07T15:00:00Z', caller_id_number: '4045550100', dialed_digits: '17702758990', duration: 300, bill_duration: 280, ...o });

test('an answered clinical-line call lands on the chart, waiting to be documented; a replay is not filed twice', async () => {
  const h = await boot();
  try {
    const body = cdr({ id: 'cdrA' });
    const r = await h.ringrxPost('cdr', body);
    assert.equal(r.status, 200);
    assert.equal(r.data.outcome, 'call_waiting');
    const [row] = rows(h, 'phone_calls');
    assert.equal(row.client_id, 'client-1');
    assert.equal(row.status, 'waiting');
    assert.equal(row.duration_sec, 280);
    const again = await h.ringrxPost('cdr', body);
    assert.equal(again.data.outcome, 'duplicate');
    assert.equal(rows(h, 'phone_calls').length, 1);
    assert.ok(h.activity.some(a => a[0] === 'ringrx-webhook' && a[1] === 'RingRx'));
  } finally { h.close(); }
});

test('a missed clinical-line call is on the chart as missed', async () => {
  const h = await boot();
  try {
    const r = await h.ringrxPost('cdr', cdr({ bill_duration: 0, duration: 25 }));
    assert.equal(r.data.outcome, 'call_missed');
    assert.equal(rows(h, 'phone_calls')[0].status, 'missed');
  } finally { h.close(); }
});

test('a clinical-line text from the patient goes into the patient\'s care team thread, even posted as a form', async () => {
  const h = await boot();
  try {
    const r = await h.ringrxPost('sms', { uuid: 'S1', from: '+14045550100', to: '+17702758990', message: 'TEST need a refill', timestamp: String(Date.now()) }, { form: true });
    assert.equal(r.status, 200);
    assert.equal(r.data.outcome, 'recorded');
    const m = rows(h, 'messages').find(x => x.quo_message_id === 'ringrx:S1');
    assert.ok(m, 'the text is in the thread');
    assert.equal(m.client_id, 'client-1');
    assert.equal(m.via, 'sms');
  } finally { h.close(); }
});

test('an unknown caller on the clinical line is kept for the office, labelled RingRx clinical line', async () => {
  const h = await boot();
  try {
    await h.ringrxPost('cdr', cdr({ caller_id_number: '6785550199' }));
    const kept = rows(h, 'quo_unmatched');
    assert.equal(kept.length, 1);
    assert.equal(kept[0].line, 'clinical');
    const v = await h.call('admin-1', 'GET', '/api/admin/quo-unmatched');
    assert.deepEqual(v.data.numbers[0].lines, ['RingRx clinical line']);
    // Assigning it files the kept call to the chart.
    const a = await h.call('admin-1', 'POST', '/api/admin/quo-unmatched/assign', { phone: '+16785550199', clientId: 'client-1' });
    assert.equal(a.status, 200);
    assert.equal(a.data.result.refiled.filed, 1);
    assert.equal(rows(h, 'phone_calls')[0].client_id, 'client-1');
  } finally { h.close(); }
});

test('RingRx posts without the secret are refused and nothing is filed', async () => {
  const h = await boot();
  try {
    const r = await h.ringrxPost('cdr', cdr(), { headers: {} });
    assert.equal(r.status, 401);
    const w = await h.ringrxPost('sms', { uuid: 'x', from: '+14045550100', to: CLIN, message: 'x' }, { headers: { Authorization: 'Basic ' + Buffer.from('ringrx:wrong').toString('base64') } });
    assert.equal(w.status, 401);
    assert.equal(rows(h, 'phone_calls').length, 0);
    assert.equal(rows(h, 'messages').length, 0);
  } finally { h.close(); }
});

test('a RingRx event is filed only for the clinical line, and a Quo event never for it', async () => {
  const h = await boot();
  try {
    // RingRx posting a call on a Quo line is not filed.
    const r = await h.ringrxPost('cdr', cdr({ dialed_digits: '14049136705' }));
    assert.equal(r.data.outcome, 'ignored');
    // A Quo-signed event on the RingRx number is another line to Quo.
    const q = await h.quoHook({ type: 'call.completed', data: { object: { id: 'AC1', direction: 'incoming', from: '+14045550100', to: CLIN, status: 'completed', answeredAt: '2026-12-07T14:00:00Z', completedAt: '2026-12-07T14:05:00Z' } } }, process.env.QUO_WEBHOOK_SECRET);
    assert.equal(q.data.outcome, 'other_line');
    assert.equal(rows(h, 'phone_calls').length, 0);
  } finally { h.close(); }
});

test('Connect Quo makes the missing webhooks for both lines, keeps the keys, and Quo events signed with them are accepted', async () => {
  const h = await boot({ hooks: [] });
  try {
    const before = await h.call('admin-1', 'GET', '/api/admin/quo-unmatched');
    assert.equal(before.data.quoSettings.ok, false);
    const r = await h.call('admin-1', 'POST', '/api/admin/quo-connect', {});
    assert.equal(r.status, 200);
    assert.equal(r.data.result.ok, true);
    assert.deepEqual(h.made.map(m => m.kind).sort(), ['call-summaries', 'call-transcripts', 'calls', 'messages']);
    for (const m of h.made) {
      assert.equal(m.url, 'https://app.test.local/api/webhooks/quo');
      assert.deepEqual(m.resourceIds.sort(), ['PN-346', 'PN-main']);
    }
    assert.ok(h.made.find(m => m.kind === 'messages').events.includes('message.delivered'));
    assert.equal(r.data.quoSettings.ok, true);
    assert.equal(rows(h, 'quo_webhook_keys').length, 4);
    // The view never carries a key.
    assert.doesNotMatch(JSON.stringify(r.data), /key-calls|a2V5LWNhbGxz/);
    // A call signed with the new key files.
    const q = await h.quoHook({ type: 'call.completed', data: { object: { id: 'AC2', direction: 'incoming', from: '+14045550100', to: MAIN_LINE, status: 'completed', answeredAt: '2026-12-07T14:00:00Z', completedAt: '2026-12-07T14:05:00Z' } } }, Buffer.from('key-calls').toString('base64'));
    assert.equal(q.status, 200);
    assert.equal(q.data.outcome, 'call_waiting');
    // Running it again makes nothing.
    const again = await h.call('admin-1', 'POST', '/api/admin/quo-connect', {});
    assert.equal(again.data.result.made.length, 0);
    assert.equal(h.made.length, 4);
  } finally { h.close(); }
});

test('Connect Quo and Connect RingRx are admin only', async () => {
  const h = await boot();
  try {
    assert.equal((await h.call('cc-1', 'POST', '/api/admin/quo-connect', {})).status, 403);
    assert.equal((await h.call('cc-1', 'POST', '/api/admin/ringrx-calls-connect', {})).status, 403);
    assert.equal(h.made.length, 0);
    assert.equal(h.ringrxCalls.length, 0);
  } finally { h.close(); }
});

test('Connect RingRx points the sms and cdr callbacks at the app for the clinical number, with the webhook secret', async () => {
  const h = await boot();
  try {
    const r = await h.call('admin-1', 'POST', '/api/admin/ringrx-calls-connect', {});
    assert.equal(r.status, 200);
    const [a] = h.ringrxCalls;
    assert.equal(a.smsUrl, 'https://app.test.local/api/webhooks/ringrx/sms');
    assert.equal(a.cdrUrl, 'https://app.test.local/api/webhooks/ringrx/cdr');
    assert.equal(a.number, CLIN);
    assert.equal(a.username, 'ringrx');
    assert.equal(a.password, process.env.RINGRX_WEBHOOK_SECRET);
    assert.equal(r.data.ringrxSettings.ok, true);
    assert.doesNotMatch(JSON.stringify(r.data), new RegExp(process.env.RINGRX_WEBHOOK_SECRET));
    const hz = await fetch(h.base + '/healthz/ringrx-calls').then(x => x.json());
    assert.equal(hz.ok, true);
    assert.equal(hz.line, '(770) 275-8990');
  } finally { h.close(); }
});

// ---- The RingRx client ------------------------------------------------------------
test('connectCallsAndTexts makes both callbacks and binds texts, but never takes a number from another callback', async () => {
  const { createRingRx } = require('../ringrx');
  const run = async (numberCallback) => {
    const calls = [];
    const state = { callbacks: [], numbers: [{ phone_number: { id: 9, number: '7702758990', pbx_callback_id: numberCallback } }] };
    const fetchImpl = async (url, init = {}) => {
      const u = new URL(url); const method = init.method || 'GET';
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ path: u.pathname, method, body });
      const json = (o, status = 200) => ({ ok: status < 300, status, headers: { get: () => 'application/json' }, json: async () => o, text: async () => JSON.stringify(o) });
      if (u.pathname.endsWith('/auth/token')) return json({ access_token: 'tok', expires_in: 300 });
      if (u.pathname.endsWith('/pbxcallbacks') && method === 'GET') return json({ pbx_callbacks: state.callbacks });
      if (u.pathname.endsWith('/pbxcallbacks') && method === 'POST') { const cb = { ...body.pbx_callback, id: 100 + state.callbacks.length }; state.callbacks.push(cb); return json({ pbx_callback: cb }); }
      if (u.pathname.endsWith('/phonenumbers') && method === 'GET') return json({ phone_numbers: state.numbers });
      if (u.pathname.endsWith('/phonenumbers') && method === 'PATCH') { state.numbers[0].phone_number.pbx_callback_id = body.phone_number.pbx_callback_id; return json(body); }
      return json({}, 404);
    };
    const client = createRingRx({ fetchImpl, env: { RINGRX_API_TOKEN: 't', RINGRX_API_SECRET: 's', RINGRX_BASE_URL: 'https://api.ringrx.test' } });
    const out = await client.connectCallsAndTexts({ smsUrl: 'https://app.test/api/webhooks/ringrx/sms', cdrUrl: 'https://app.test/api/webhooks/ringrx/cdr', number: CLIN, username: 'ringrx', password: 'pw' });
    return { out, calls, state };
  };
  const fresh = await run(null);
  assert.equal(fresh.out.textsBound, true);
  assert.deepEqual(fresh.state.callbacks.map(c => c.callback_type).sort(), ['cdr', 'sms']);
  assert.ok(fresh.state.callbacks.every(c => c.use_basic_auth && c.auth_password === 'pw'));
  assert.equal(fresh.state.numbers[0].phone_number.pbx_callback_id, fresh.out.smsCallbackId);
  const taken = await run('55');
  assert.equal(taken.out.textsBound, false);
  assert.match(taken.out.textsSkipped, /another callback/);
  assert.equal(taken.state.numbers[0].phone_number.pbx_callback_id, '55');
  assert.ok(!taken.calls.some(c => c.path.endsWith('/phonenumbers') && c.method === 'PATCH'));
});
