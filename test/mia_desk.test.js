// ============================================================
// The Mia Desk (owner, 2026-12-02): staff requests to Dr. Ume and the office.
// The rules these pin are written at the top of miaDesk.js.
// Run: npm test
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const desk = require('../miaDesk');
const createMiaDeskRoutes = require('../routes/miaDesk');

const ROOT = path.join(__dirname, '..');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

const good = { kind: 'approval', forWhom: 'owner', urgency: 'urgent', subject: 'Approve supply order', details: 'Mrs. Example needs gloves' };

test('validateNew: every choice is from its list and the summary is required', () => {
  assert.equal(desk.validateNew(good).ok, true);
  for (const [k, v] of [['kind', 'gossip'], ['forWhom', 'everyone'], ['urgency', 'yesterday'], ['subject', 'hi']]) {
    const out = desk.validateNew({ ...good, [k]: v });
    assert.equal(out.ok, false, `${k}=${v} must be refused`);
  }
  assert.equal(desk.validateNew({ ...good, subject: 'x'.repeat(desk.SUBJECT_MAX + 1) }).ok, false);
  assert.equal(desk.validateNew({ ...good, details: 'x'.repeat(desk.DETAILS_MAX + 1) }).ok, false);
});

test('the urgent text never carries the words of the request', () => {
  const t = desk.urgentText({ requesterName: 'Marjorie Smith', kind: 'approval', forWhom: 'owner', url: 'https://app/my#desk' });
  assert.match(t, /urgent approval needed from Marjorie/);
  assert.doesNotMatch(t, /Smith/, 'first name only');
  const src = stripComments(fs.readFileSync(path.join(ROOT, 'miaDesk.js'), 'utf8'));
  const body = src.slice(src.indexOf('function urgentText'), src.indexOf('const DIGEST_SLOTS'));
  assert.doesNotMatch(body, /subject|details/, 'urgentText must not read the subject or details');
});

test('applyReply: the office answers, the asker reopens, only the office marks answered', () => {
  const row = desk.newRow({ value: desk.validateNew(good).value, user: { id: 'u1', name: 'Asker' }, id: 'r1', now: 't0' });
  const outsider = desk.applyReply(row, { user: { id: 'u9' }, type: 'rn', text: 'hi', now: 't1' });
  assert.equal(outsider.ok, false);
  assert.equal(outsider.status, 404, 'a stranger cannot even confirm it exists');
  assert.equal(desk.applyReply(row, { user: { id: 'u1' }, type: 'rn', status: 'answered', now: 't1' }).status, 403);
  const ans = desk.applyReply(row, { user: { id: 'a1', name: 'Dr. Ume' }, type: 'admin', text: 'Approved', now: 't1' });
  assert.equal(ans.ok, true);
  assert.equal(ans.row.status, 'answered');
  assert.equal(ans.answered, true);
  assert.equal(ans.row.replies[0].from_office, true);
  assert.equal(row.replies.length, 0, 'the stored row is not mutated in place');
  const back = desk.applyReply(ans.row, { user: { id: 'u1', name: 'Asker' }, type: 'rn', text: 'One more thing', now: 't2' });
  assert.equal(back.row.status, 'open', 'the asker writing back puts it back in the queue');
  const done = desk.applyReply(back.row, { user: { id: 'u1' }, type: 'rn', status: 'done', now: 't3' });
  assert.equal(done.row.status, 'done');
  assert.equal(done.row.done_at, 't3');
  assert.equal(done.row.replies.length, 2, 'done keeps the whole thread');
});

test('inbox: what needs an answer, urgent first, then the one waiting longest', () => {
  const mk = (id, urgency, created_at, status = 'open') => ({ id, urgency, created_at, status, kind: 'question', for_whom: 'owner', replies: [] });
  const out = desk.inbox([mk('a', 'week', '2026-12-01'), mk('b', 'urgent', '2026-12-02'), mk('c', 'today', '2026-11-30'), mk('d', 'urgent', '2026-12-01'), mk('e', 'urgent', '2026-11-01', 'done'), mk('f', 'urgent', '2026-11-02', 'answered')]);
  assert.deepEqual(out.open.map(r => r.id), ['d', 'b', 'c', 'a']);
  assert.deepEqual(out.answered.map(r => r.id), ['f'], 'an answered request waits on the asker, not in the office queue');
  assert.deepEqual(out.done.map(r => r.id), ['e']);
});

test('digestDue: 7 AM and 5 PM Eastern, once per slot, inside the hour', () => {
  assert.equal(desk.digestDue({ isoDate: '2026-12-03', minutesOfDay: 6 * 60 + 59 }, []), null);
  assert.deepEqual(desk.digestDue({ isoDate: '2026-12-03', minutesOfDay: 7 * 60 + 5 }, []), { key: '2026-12-03:am', slot: 'am' });
  assert.equal(desk.digestDue({ isoDate: '2026-12-03', minutesOfDay: 7 * 60 + 5 }, ['2026-12-03:am']), null);
  assert.equal(desk.digestDue({ isoDate: '2026-12-03', minutesOfDay: 8 * 60 + 1 }, []), null, 'a missed hour is not sent late');
  assert.deepEqual(desk.digestDue({ isoDate: '2026-12-03', minutesOfDay: 17 * 60 }, ['2026-12-03:am']), { key: '2026-12-03:pm', slot: 'pm' });
});

test('the store is registered PHI and the routes sit under the PHI-audited /api/my', () => {
  const reg = fs.readFileSync(path.join(ROOT, 'dataMigration.js'), 'utf8');
  assert.match(reg, /key: 'mia_desk_requests', phi: true/);
  const { isPhiPath } = require('../auditLog');
  assert.equal(isPhiPath('/api/my/desk'), true);
});

// ---- The routes, over real HTTP -----------------------------------------------
function harness({ users, texts, notices, env = {} }) {
  const store = new Map();
  const db = { get: async (k) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null), set: async (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); } };
  let n = 0;
  const router = createMiaDeskRoutes({
    db, env, uuidv4: () => `id${++n}`, logActivity: async () => {}, getUsers: async () => users,
    getAppBaseUrl: async () => 'https://app.test',
    authenticateToken: (req, res, next) => { req.user = users.find(u => u.id === req.headers['x-user']); return req.user ? next() : res.status(401).end(); },
    sms: () => ({ sendAccountText: async (a) => { texts.push(a); return { ok: true }; } }),
    notify: () => ({
      miaDeskAnswered: async (a) => { notices.push({ type: 'answered', ...a }); return { notified: 1 }; },
      miaDeskDigest: async (a) => { notices.push({ type: 'digest', ...a }); return { notified: 1 }; }
    })
  });
  const app = express();
  app.use(express.json());
  app.use(router);
  const server = http.createServer(app);
  return new Promise(resolve => server.listen(0, () => {
    const port = server.address().port;
    const req = async (method, p, who, body) => {
      const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'Content-Type': 'application/json', 'x-user': who }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    resolve({ req, router, store, close: () => server.close() });
  }));
}

const USERS = [
  { id: 'owner', name: 'Bianca Ume', role: 'admin', accountType: 'admin', email: 'o@x.test', loginPhone: '(404) 555-0101' },
  { id: 'mgr', name: 'Marjorie Smith', role: 'user', accountType: 'manager', email: 'm@x.test' },
  { id: 'rn', name: 'Nina Nurse', role: 'user', accountType: 'rn', email: 'n@x.test' },
  { id: 'fam', name: 'Family Member', role: 'family', email: 'f@x.test' }
];

test('routes: send, urgent text, answer, email, and who sees what', async () => {
  const accountTypes = require('../accountTypes');
  // The harness must look like production: each user must map to the type we expect.
  assert.equal(accountTypes.accountTypeOf(USERS[0]), 'admin');
  assert.equal(accountTypes.accountTypeOf(USERS[2]), 'rn');
  const texts = []; const notices = [];
  const h = await harness({ users: USERS, texts, notices });
  try {
    assert.equal((await h.req('GET', '/api/my/desk', 'fam')).status, 403, 'family is not staff');
    const bad = await h.req('POST', '/api/my/desk', 'rn', { ...good, kind: 'nope' });
    assert.equal(bad.status, 400);

    const sent = await h.req('POST', '/api/my/desk', 'rn', good);
    assert.equal(sent.status, 201);
    assert.equal(sent.body.alerted, true);
    assert.equal(texts.length, 1);
    assert.equal(texts[0].to, '+14045550101', 'the Super Admin phone on file');
    assert.doesNotMatch(texts[0].content, /supply|gloves|Example/, 'no request words in the text');

    const calm = await h.req('POST', '/api/my/desk', 'rn', { ...good, urgency: 'week', subject: 'Question about PTO' });
    assert.equal(calm.status, 201);
    assert.equal(texts.length, 1, 'only urgent requests text');

    // The RN sees only their own; no queue.
    const mine = await h.req('GET', '/api/my/desk', 'rn');
    assert.equal(mine.body.mine.length, 2);
    assert.equal(mine.body.canAnswer, false);
    assert.equal(mine.body.inbox, undefined);
    // A manager sees the queue, urgent first.
    const q = await h.req('GET', '/api/my/desk', 'mgr');
    assert.equal(q.body.canAnswer, true);
    assert.deepEqual(q.body.inbox.open.map(r => r.subject), ['Approve supply order', 'Question about PTO']);

    const id = sent.body.request.id;
    assert.equal((await h.req('POST', `/api/my/desk/${id}/reply`, 'rn', { status: 'answered' })).status, 403);
    const ans = await h.req('POST', `/api/my/desk/${id}/reply`, 'owner', { text: 'Approved, go ahead.' });
    assert.equal(ans.status, 200);
    assert.equal(ans.body.request.status, 'answered');
    assert.equal(notices.length, 1);
    assert.equal(notices[0].user.id, 'rn');
    assert.equal(notices[0].ctaUrl, 'https://app.test/my#desk');
    assert.ok(!('text' in notices[0]), 'the answer text is not handed to the email');

    const done = await h.req('POST', `/api/my/desk/${id}/reply`, 'rn', { status: 'done' });
    assert.equal(done.body.request.status, 'done');
    const stored = (await h.store.get('mia_desk_requests')).find(r => r.id === id);
    assert.equal(stored.replies.length, 1, 'nothing deleted');
    assert.ok(stored.alerted_at);
  } finally { h.close(); }
});

test('routes: an urgent request with no phone on file is still saved and says so', async () => {
  const texts = []; const notices = [];
  const users = USERS.map(u => (u.id === 'owner' ? { ...u, loginPhone: null } : u));
  const h = await harness({ users, texts, notices });
  try {
    const sent = await h.req('POST', '/api/my/desk', 'rn', good);
    assert.equal(sent.status, 201);
    assert.equal(sent.body.alerted, false);
    assert.match(sent.body.request.alertError, /MIA_DESK_ALERT_PHONE/);
    assert.equal(texts.length, 0);
  } finally { h.close(); }
});

test('routes: MIA_DESK_ALERT_PHONE overrides the account phone', async () => {
  const texts = [];
  const h = await harness({ users: USERS, texts, notices: [], env: { MIA_DESK_ALERT_PHONE: '678-555-0199' } });
  try {
    await h.req('POST', '/api/my/desk', 'mgr', good);
    assert.deepEqual(texts.map(t => t.to), ['+16785550199']);
  } finally { h.close(); }
});

test('digest sweep: sends once per slot, and nothing when the queue is empty', async () => {
  const notices = [];
  const h = await harness({ users: USERS, texts: [], notices });
  try {
    const at7 = new Date('2026-12-03T12:05:00Z'); // 7:05 AM Eastern
    assert.deepEqual(await h.router.sweepDigest(at7), { key: '2026-12-03:am', sent: 0 }, 'empty queue, slot claimed, nothing sent');
    await h.req('POST', '/api/my/desk', 'rn', { ...good, urgency: 'today' });
    const at5 = new Date('2026-12-03T22:10:00Z'); // 5:10 PM Eastern
    const r = await h.router.sweepDigest(at5);
    assert.equal(r.sent, 1);
    assert.equal(notices[0].summary.count, 1);
    assert.equal(notices[0].user.id, 'owner');
    assert.equal(await h.router.sweepDigest(at5), null, 'a second tick in the same slot sends nothing');
  } finally { h.close(); }
});

test('the page calls every desk route, and server.js mounts and sweeps it', () => {
  const page = fs.readFileSync(path.join(ROOT, 'public/my-gfc.js'), 'utf8');
  assert.match(page, /call\('\/api\/my\/desk'\)/);
  assert.match(page, /call\('\/api\/my\/desk', \{ method: 'POST'/);
  assert.match(page, /\/api\/my\/desk\/\$\{r\.id\}\/reply/);
  // Raw source: server.js has a '/*' inside a string that the comment stripper misreads.
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(server, /app\.use\(miaDeskRouter\)/);
  assert.match(server, /miaDeskRouter\.sweepDigest\(\)/);
});

// ---- Mia on video (Nuance Labs) ------------------------------------------------
test('Mia is told she is an AI, to use patient codes only, and to ask before the camera goes on', () => {
  const body = desk.miaTokenBody({ endUserId: 'gfc_abc' });
  const p = body.personality.system_prompt;
  assert.match(p, /AI assistant/);
  assert.match(p, /patient code from the app only/);
  assert.match(p, /Never ask for or repeat patient names, birth dates, addresses, phone numbers, record numbers/);
  assert.match(p, /ask the staff member to turn on their camera/);
  assert.match(p, /no patient or family member is in view/);
  assert.match(p, /do not give medical, legal, or financial advice/i);
  assert.equal(body.interface_setup.video.input.camera, true);
  assert.deepEqual(Object.keys(body.interface_setup).sort(), ['delegation', 'runtime_tools', 'video'], 'Nuance refuses any other interface_setup key');
  assert.equal(body.interface_setup.delegation.type, 'responses');
  assert.equal(body.interface_setup.delegation.responses.model, 'default', 'a responses delegation without a model is refused');
  // Nuance ends a call on a phone number in a prompt, result or backend text.
  const all = JSON.stringify(body);
  assert.doesNotMatch(all, /\d{3}\D?\d{3}\D?\d{4}/, 'no phone numbers anywhere in what Mia is given');
  // The tool has no field that invites patient data, and confirms before sending.
  const tools = body.interface_setup.delegation.responses.tools;
  assert.deepEqual(tools.map(t => t.name).sort(), ['look_up_gfc', 'remember_for_next_time', 'send_to_desk']);
  assert.deepEqual(Object.keys(tools.find(t => t.name === 'look_up_gfc').parameters.properties), ['question']);
  assert.deepEqual(Object.keys(tools.find(t => t.name === 'remember_for_next_time').parameters.properties).sort(), ['note', 'topic']);
  const tool = tools.find(t => t.name === 'send_to_desk');
  assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ['details', 'for_whom', 'kind', 'summary', 'urgency']);
  assert.equal(tool.policy.confirm, true);
  assert.ok(tool.description.length <= 2000 && tool.name.length <= 64);
  assert.ok(body.interface_setup.delegation.responses.instructions.length <= 65536);
});

test('a send_to_desk call becomes an ordinary request marked as from Mia', () => {
  const v = desk.validateNew(desk.fromMiaCall({ kind: 'approval', for_whom: 'owner', urgency: 'today', summary: 'Approve overtime for Saturday' }));
  assert.equal(v.ok, true);
  assert.equal(v.value.source, 'mia');
  assert.equal(desk.validateNew(desk.fromMiaCall({ kind: 'approval', for_whom: 'everyone', urgency: 'today', summary: 'x y z' })).ok, false, 'the same checks as a typed request');
  assert.equal(desk.validateNew({ ...good, source: 'something-else' }).value.source, 'typed');
});

test('routes: Mia session token is minted on the server, hashed user id, key never returned', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 200, json: async () => ({ token: 'st_test', warnings: [] }) }; };
  const store = new Map();
  const db = { get: async (k) => store.get(k) || null, set: async (k, v) => { store.set(k, v); } };
  const mk = (env) => createMiaDeskRoutes({ db, env, fetchImpl, uuidv4: () => 'x', logActivity: async () => {}, getUsers: async () => USERS,
    getAppBaseUrl: async () => '', authenticateToken: (req, res, next) => { req.user = USERS.find(u => u.id === req.headers['x-user']); next(); } });
  const run = async (router, who) => {
    const app = express(); app.use(express.json()); app.use(router);
    const server = http.createServer(app);
    await new Promise(r => server.listen(0, r));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/my/desk/mia/session`, { method: 'POST', headers: { 'x-user': who } });
      const desc = await fetch(`http://127.0.0.1:${server.address().port}/api/my/desk`, { headers: { 'x-user': who } }).then(r => r.json());
      return { status: res.status, body: await res.json(), desk: desc };
    } finally { server.close(); }
  };
  const off = await run(mk({}), 'rn');
  assert.equal(off.status, 503);
  assert.equal(off.body.code, 'MIA_NOT_CONFIGURED');
  assert.equal(off.desk.mia.available, false);
  assert.equal(calls.length, 0);

  const on = await run(mk({ NUANCE_API_KEY: 'nk_secret', JWT_SECRET: 's' }), 'rn');
  assert.equal(on.status, 200);
  assert.deepEqual(on.body, { token: 'st_test' }, 'only the single-use token reaches the page');
  assert.equal(on.desk.mia.available, true);
  assert.equal(calls[0].url, 'https://api.nuancelabs.ai/session-tokens');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer nk_secret');
  const sent = JSON.parse(calls[0].opts.body);
  assert.match(sent.end_user_id, /^gfc_[0-9a-f]{40}$/);
  assert.doesNotMatch(calls[0].opts.body, /Nina|n@x\.test/, 'no name or email goes to Nuance');

  const fam = await run(mk({ NUANCE_API_KEY: 'nk_secret' }), 'fam');
  assert.equal(fam.status, 403, 'staff only');
});

test('routes: Nuance busy or refusing gives the page a plain fallback, never Nuance internals', async () => {
  for (const [status, code] of [[409, 'MIA_BUSY'], [429, 'MIA_BUSY'], [400, 'MIA_REFUSED']]) {
    const fetchImpl = async () => ({ ok: false, status, json: async () => ({ detail: 'internal reason text' }) });
    const router = createMiaDeskRoutes({ db: { get: async () => null, set: async () => {} }, env: { NUANCE_API_KEY: 'nk_x' }, fetchImpl,
      uuidv4: () => 'x', logActivity: async () => {}, getUsers: async () => USERS, getAppBaseUrl: async () => '',
      authenticateToken: (req, res, next) => { req.user = USERS[2]; next(); } });
    const app = express(); app.use(router);
    const server = http.createServer(app);
    await new Promise(r => server.listen(0, r));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/my/desk/mia/session`, { method: 'POST' });
      const body = await res.json();
      assert.equal(body.code, code);
      assert.doesNotMatch(JSON.stringify(body), /internal reason/);
      assert.match(body.error, /Type your request below/);
    } finally { server.close(); }
  }
});

test('routes: a Super Admin connects Mia in the app; the key is checked, stored encrypted, and never shown', async () => {
  const PAYKEY = 'a'.repeat(64);
  let verdict = { ok: true, status: 201, json: async () => ({ token: 'st_ok', warnings: [] }) };
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url, opts }); return verdict; };
  const store = new Map();
  const db = { get: async (k) => store.get(k) || null, set: async (k, v) => { store.set(k, v); } };
  const logs = [];
  const router = createMiaDeskRoutes({ db, env: { PAYROLL_ENCRYPTION_KEY: PAYKEY, JWT_SECRET: 's' }, fetchImpl, uuidv4: () => 'x',
    logActivity: async (...a) => { logs.push(a); }, getUsers: async () => USERS, getAppBaseUrl: async () => '',
    authenticateToken: (req, res, next) => { req.user = USERS.find(u => u.id === req.headers['x-user']); next(); } });
  const app = express(); app.use(express.json()); app.use(router);
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const put = (who, body) => fetch(`${base}/api/my/desk/mia/connection`, { method: 'PUT', headers: { 'x-user': who, 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  const read = (who) => fetch(`${base}/api/my/desk`, { headers: { 'x-user': who } }).then(r => r.json());
  const KEY = 'nk_TestKeyValue1234567890abcdWXYZ';
  try {
    let d = await read('owner');
    assert.equal(d.mia.available, false);
    assert.deepEqual({ connected: d.mia.connection.connected, canSave: d.mia.connection.canSave }, { connected: false, canSave: true });
    assert.equal((await read('mgr')).mia.connection, undefined, 'only a Super Admin sees the connection');

    assert.equal((await put('mgr', { key: KEY })).status, 403, 'a manager cannot connect Mia');
    assert.equal((await put('owner', { key: 'not-a-key' })).body.code, 'MIA_KEY_SHAPE');
    assert.equal(calls.length, 0, 'a malformed key never reaches Nuance');

    verdict = { ok: false, status: 401, json: async () => ({ detail: 'bad key' }) };
    assert.equal((await put('owner', { key: KEY })).body.code, 'MIA_KEY_REFUSED');
    assert.equal(store.get('mia_desk_settings'), undefined, 'a refused key is not saved');

    verdict = { ok: true, status: 201, json: async () => ({ token: 'st_ok', warnings: [] }) };
    const ok = await put('owner', { key: KEY });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.keyLast4, 'WXYZ');
    assert.equal(calls.at(-1).opts.headers.Authorization, `Bearer ${KEY}`, 'checked with Nuance using Mia\'s real setup');
    assert.match(calls.at(-1).opts.body, /You are Mia/);
    const saved = store.get('mia_desk_settings');
    assert.ok(saved.nuanceKeyEnc);
    assert.doesNotMatch(JSON.stringify(saved), new RegExp(KEY), 'stored encrypted, never in the clear');
    assert.doesNotMatch(JSON.stringify(logs), new RegExp(KEY), 'the key never lands in the activity log');

    d = await read('owner');
    assert.equal(d.mia.available, true);
    assert.deepEqual([d.mia.connection.source, d.mia.connection.keyLast4], ['app', 'WXYZ']);
    assert.doesNotMatch(JSON.stringify(d), new RegExp(KEY), 'the key never comes back to the page');
    assert.equal((await read('rn')).mia.available, true, 'staff now see Mia');

    const s = await fetch(`${base}/api/my/desk/mia/session`, { method: 'POST', headers: { 'x-user': 'rn' } });
    assert.equal(s.status, 200);
    assert.equal(calls.at(-1).opts.headers.Authorization, `Bearer ${KEY}`, 'calls use the key saved in the app');

    assert.equal((await put('owner', { disconnect: true })).body.connected, false);
    assert.equal((await read('rn')).mia.available, false);
  } finally { server.close(); }
});

test('routes: without the encryption key the app refuses to store a Nuance key in the clear', async () => {
  const fetchImpl = async () => { throw new Error('must not be called'); };
  const router = createMiaDeskRoutes({ db: { get: async () => null, set: async () => { throw new Error('nothing may be saved'); } }, env: {}, fetchImpl,
    uuidv4: () => 'x', logActivity: async () => {}, getUsers: async () => USERS, getAppBaseUrl: async () => '',
    authenticateToken: (req, res, next) => { req.user = USERS[0]; next(); } });
  const app = express(); app.use(express.json()); app.use(router);
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/my/desk/mia/connection`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: 'nk_TestKeyValue1234567890abcd' }) });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).code, 'MIA_CANNOT_STORE');
  } finally { server.close(); }
});
