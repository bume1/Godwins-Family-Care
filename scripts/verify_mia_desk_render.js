#!/usr/bin/env node
// scripts/verify_mia_desk_render.js — the Mia Desk end to end in a real
// browser (owner, 2026-12-02).
//
// The REAL My GFC page and the REAL desk routes (routes/miaDesk.js) over HTTP,
// on an in-memory store. Only sign-in and the other My GFC reads are stubbed.
// A nurse sends an urgent request, Dr. Ume answers it from the queue, the
// nurse reads the answer and marks it done. Texts and emails are captured,
// never sent.
//   node scripts/verify_mia_desk_render.js     (GFC_PROBE_SHOT=/dir for pictures)
const http = require('http'); const fs = require('fs'); const path = require('path');
const os = require('os'); const { execFileSync } = require('child_process');
const express = require('express');
const root = path.join(__dirname, '..');
const at = require('../accountTypes');
const createMiaDeskRoutes = require('../routes/miaDesk');
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')); } catch (e) {
  console.log('SKIP: Playwright is not installed.'); process.exit(0);
}
const CDN = process.env.GFC_CDN_DIR || path.join(os.tmpdir(), 'gfc-clinical-render-cdn');
fs.mkdirSync(path.join(CDN, 'fonts'), { recursive: true });
const CDN_FILES = [
  ['react.js', 'https://unpkg.com/react@18/umd/react.production.min.js', /https:\/\/unpkg\.com\/react@18[^"]*/g],
  ['react-dom.js', 'https://unpkg.com/react-dom@18/umd/react-dom.production.min.js', /https:\/\/unpkg\.com\/react-dom@18[^"]*/g],
  ['babel.js', 'https://unpkg.com/@babel/standalone@7/babel.min.js', /https:\/\/unpkg\.com\/@babel[^"]*/g],
  ['tabler.css', 'https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.1.0/dist/tabler-icons.min.css', /https:\/\/cdn\.jsdelivr\.net\/npm\/@tabler[^"]*/g],
  ['fonts/tabler-icons.woff2', 'https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.1.0/dist/fonts/tabler-icons.woff2', null]
];
for (const [file, url] of CDN_FILES) {
  const f = path.join(CDN, file);
  if (!fs.existsSync(f) || fs.statSync(f).size < 1000) execFileSync('curl', ['-sSL', '-m', '90', '-o', f, url]);
}

let pass = 0; const fails = [];
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fails.push(name); console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};

const OWNER = { id: 'u-owner', name: 'Bianca Ume', email: 'owner@example.test', loginPhone: '(404) 555-0101', ...at.fieldsFor('admin') };
const NURSE = { id: 'u-rn', name: 'Test Nurse', email: 'rn@example.test', ...at.fieldsFor('rn') };
const USERS = [OWNER, NURSE];
const texts = []; const notices = [];

const store = new Map();
const db = { get: async (k) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null), set: async (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); } };
let n = 0;
const userFrom = (req) => USERS.find(u => `Bearer ${u.id}` === req.headers.authorization) || null;
// A stand-in for Nuance's token route: the real one needs a live key.
const nuanceCalls = [];
const fetchImpl = async (url, opts) => { nuanceCalls.push({ url, body: JSON.parse(opts.body) }); return { ok: true, status: 200, json: async () => ({ token: 'st_probe', warnings: [] }) }; };
const probeEnv = { NUANCE_API_KEY: 'nk_probe', PAYROLL_ENCRYPTION_KEY: 'b'.repeat(64) };
const desk = createMiaDeskRoutes({
  db, env: probeEnv, fetchImpl, uuidv4: () => `req-${++n}`, logActivity: async () => {}, getUsers: async () => USERS,
  getAppBaseUrl: async () => 'https://app.example.test',
  authenticateToken: (req, res, next) => { req.user = userFrom(req); return req.user ? next() : res.status(401).json({ error: 'no' }); },
  sms: () => ({ sendAccountText: async (a) => { texts.push(a); return { ok: true }; } }),
  notify: () => ({ miaDeskAnswered: async (a) => { notices.push(a); return { notified: 1 }; }, miaDeskDigest: async () => ({ notified: 1 }) })
});

const MIME = { '.js': 'application/javascript', '.jsx': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

const app = express();
app.use(express.json());
app.use(desk);
app.get('/api/my/profile', (req, res) => {
  const u = userFrom(req); if (!u) return res.status(401).json({});
  const type = at.accountTypeOf(u);
  res.json({ id: u.id, name: u.name, email: u.email, type, typeLabel: type === 'admin' ? 'Administrator' : 'Registered Nurse',
    isAdmin: type === 'admin', canPostToClients: type === 'admin', isCaregiver: false, isLiaison: false, employmentType: 'W2', isClinician: type === 'rn', welcomeDone: true });
});
app.get('/api/onboarding/me', (req, res) => res.json({ items: [], chapters: [] }));
app.get('/api/my/documents', (req, res) => res.json({ documents: [], signed: [] }));
app.get('/api/my/policies', (req, res) => res.json({ policies: [] }));
app.get('/api/my/paystubs', (req, res) => res.json({ paystubs: [] }));
app.get('/api/my/folders', (req, res) => res.json({ folders: [] }));
app.get('/api/my/announcements', (req, res) => res.json({ announcements: [] }));
app.get('/api/my/document-sends', (req, res) => res.json({ waiting: [] }));
app.use('/api', (req, res) => res.json({}));
// A stand-in for the Nuance SDK: it asks the page for a token, presents the
// persona, then makes the send_to_desk call Mia would make.
const FAKE_SDK = `window.__sent=[];window.__results=[];window.NuanceSDK={createNuanceConversation(opts){const ch=[],tc=[];const c={avatar:{videoTrack:null,audioTrack:null},user:{enableVideo:async()=>{window.__cam=true},disableVideo:async()=>{window.__cam=false}},
onChange(f){ch.push(f)},onToolCall(f){tc.push(f)},sendInterfaceEvent:async(e)=>{window.__sent.push(e)},sendToolResult:async(id,o)=>{window.__results.push({id,o})},
disconnect:async()=>{ch.forEach(f=>f({type:'session-ended',reason:'close_requested'}))},
connect:async()=>{window.__token=await opts.token();window.__opts=opts;ch.forEach(f=>f({type:'avatar-preparing'}));ch.forEach(f=>f({type:'avatar-presented'}));
setTimeout(()=>tc.forEach(f=>f({name:'send_to_desk',callId:'c1',arguments:{kind:'fyi',for_whom:'office',urgency:'week',summary:'I will be out Friday afternoon'}})),300)}};return c;}};`;
app.get('/vendor/nuance-js-sdk-0.42.0.js', (req, res) => res.type('application/javascript').send(FAKE_SDK));
app.get('/my', (req, res) => {
  let html = fs.readFileSync(path.join(root, 'public', 'my.html'), 'utf8');
  for (const [file, , re] of CDN_FILES) if (re) html = html.replace(re, `/cdn/${file}`);
  html = html.replace(/<link[^>]*fonts\.(googleapis|gstatic)[^>]*>/g, '');
  res.type('html').send(html);
});
app.get('/cdn/*', (req, res) => {
  const f = path.join(CDN, req.path.slice(5));
  if (!fs.existsSync(f)) return res.status(404).end();
  res.type(MIME[path.extname(f)] || 'application/octet-stream').send(fs.readFileSync(f));
});
app.use((req, res) => {
  const f = path.join(root, 'public', req.path);
  if (f.startsWith(path.join(root, 'public')) && fs.existsSync(f) && fs.statSync(f).isFile()) return res.type(MIME[path.extname(f)] || 'application/octet-stream').send(fs.readFileSync(f));
  res.status(404).end();
});

(async () => {
  const srv = http.createServer(app);
  await new Promise(r => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  const shot = process.env.GFC_PROBE_SHOT;

  async function open(user, size) {
    const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: shot ? 2 : 1 });
    await ctx.addInitScript(([id]) => { localStorage.setItem('unified_token', id); localStorage.setItem('admin_token', id); }, [user.id]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`${base}/my#desk`, { waitUntil: 'networkidle' });
    await page.waitForSelector('button:has-text("Send Request")', { timeout: 20000 });
    return { page, ctx, errors };
  }

  for (const [label, size] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    store.clear(); texts.length = 0; notices.length = 0;
    // 1. The nurse sends an urgent approval request.
    let { page, ctx, errors } = await open(NURSE, size);
    ok(`${label}: the nurse sees no office queue`, !(await page.$('text=Waiting on the Office')));
    const selects = await page.$$('select');
    await selects[0].selectOption('approval');
    await selects[2].selectOption('urgent');
    await page.fill('input[placeholder^="For example"]', 'Approve the glove order for Vinings');
    await page.fill('textarea', 'Supplier needs a yes by 3 PM.');
    ok(`${label}: urgent shows what it does`, !!(await page.$('text=Urgent texts Dr. Ume right away')));
    if (shot && label === 'desktop') await page.screenshot({ path: path.join(shot, 'desk-1-nurse-form.png'), fullPage: true });
    await page.click('button:has-text("Send Request")');
    await page.waitForSelector('text=Dr. Ume was texted', { timeout: 10000 });
    ok(`${label}: the request is in My Requests`, !!(await page.$('.mg-row:has-text("Approve the glove order")')));
    ok(`${label}: one text went to Dr. Ume`, texts.length === 1 && texts[0].to === '+14045550101', JSON.stringify(texts));
    ok(`${label}: the text carries no request words`, texts.length === 1 && !/glove|Vinings|Supplier/.test(texts[0].content), texts[0] && texts[0].content);
    ok(`${label}: nurse page has no errors`, errors.length === 0, errors.join(' | '));
    if (shot) await page.screenshot({ path: path.join(shot, `desk-2-nurse-sent-${label}.png`), fullPage: true });
    await ctx.close();

    // 2. Dr. Ume answers from the queue.
    ({ page, ctx, errors } = await open(OWNER, size));
    const head = await page.textContent('text=/Waiting on the Office/');
    ok(`${label}: the owner sees the queue with one waiting`, /\(1\)/.test(head || ''), head);
    await page.click('.mg-row:has-text("Approve the glove order") >> text=Approve the glove order');
    ok(`${label}: the details show when opened`, !!(await page.$('text=Supplier needs a yes by 3 PM.')));
    await page.fill('textarea[placeholder="Your answer"]', 'Approved. Use the Amex.');
    if (shot && label === 'desktop') await page.screenshot({ path: path.join(shot, 'desk-3-owner-answering.png'), fullPage: true });
    await page.click('button:has-text("Send Answer")');
    await page.waitForSelector('text=Nothing is waiting', { timeout: 10000 });
    ok(`${label}: the queue empties once answered`, true);
    ok(`${label}: the nurse was emailed, with no answer text`, notices.length === 1 && notices[0].user.id === NURSE.id && !JSON.stringify(notices[0]).includes('Amex'), JSON.stringify(notices));
    ok(`${label}: owner page has no errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();

    // 3. The nurse reads the answer and marks it done.
    ({ page, ctx, errors } = await open(NURSE, size));
    ok(`${label}: the nurse sees Answered`, !!(await page.$('.mg-row:has-text("Approve the glove order") .mg-pill:has-text("Answered")')));
    await page.click('.mg-row:has-text("Approve the glove order") >> text=Approve the glove order');
    ok(`${label}: the answer is shown with who wrote it`, !!(await page.$('text=Approved. Use the Amex.')) && !!(await page.$('.mg-note b:has-text("Bianca Ume")')));
    if (shot) await page.screenshot({ path: path.join(shot, `desk-4-nurse-answer-${label}.png`), fullPage: true });
    await page.click('button:has-text("Mark Done")');
    await page.waitForSelector('text=You have nothing waiting', { timeout: 10000 });
    const stored = (store.get('mia_desk_requests') || [])[0];
    ok(`${label}: stored as done with the thread kept`, stored && stored.status === 'done' && stored.replies.length === 1);
    ok(`${label}: nurse page has no errors (2)`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // 4. Mia on video: the page gets a token from the server, Mia's call lands
  //    in the desk as a request marked "Via Mia", and the result has no ids.
  {
    store.clear(); texts.length = 0;
    const { page, ctx, errors } = await open(NURSE, { width: 1440, height: 900 });
    ok('mia: the Talk to Mia card shows when a key is set', !!(await page.$('text=Talk to Mia')));
    ok('mia: the video frame shows before anyone taps', !!(await page.$('[data-mia-idle]:has-text("Mia is ready when you are")')));
    const order = await page.evaluate(() => { const t = document.body.innerText; return [t.indexOf('Talk to Mia'), t.indexOf('Or Type a Request')]; });
    ok('mia: Mia comes first, typing is the backup below it', order[0] > -1 && order[1] > order[0], JSON.stringify(order));
    if (shot) await page.screenshot({ path: path.join(shot, 'desk-0-mia-first-desktop.png') });
    ok('mia: the old warning banner is gone', !(await page.$('text=Do not say patient names or health details on this call.')));
    ok('mia: one line says patient codes only', !!(await page.$('text=Refer to a patient by their code in the app only, never by name or health details.')));
    await page.click('button:has-text("Talk to Mia")');
    await page.waitForSelector('.mg-row:has-text("I will be out Friday afternoon")', { timeout: 10000 });
    const w = await page.evaluate(() => ({ token: window.__token, results: window.__results, sent: window.__sent, camera: window.__opts && window.__opts.mediaDevices }));
    ok('mia: the page got the single-use token from the server', w.token === 'st_probe', JSON.stringify(w));
    ok('mia: the camera starts off', w.camera && w.camera.cameraEnabled === false);
    ok('mia: Mia asks for the camera in her greeting', w.sent.length === 1 && /Turn Camera On/.test(w.sent[0].response.instructions));
    await page.click('button:has-text("Turn Camera On")');
    await page.waitForSelector('button:has-text("Turn Camera Off")', { timeout: 5000 });
    ok('mia: Turn Camera On turns the camera on', await page.evaluate(() => window.__cam === true));
    await page.click('button:has-text("Turn Camera Off")');
    await page.waitForSelector('button:has-text("Turn Camera On")', { timeout: 5000 });
    ok('mia: Turn Camera Off turns it off again', await page.evaluate(() => window.__cam === false));
    ok('mia: Mia was asked to open the call', w.sent.length === 1 && w.sent[0].type === 'response.create');
    ok('mia: the tool result says sent, with no ids or numbers', w.results.length === 1 && w.results[0].o.ok === true && !/\d/.test(JSON.stringify(w.results[0].o)), JSON.stringify(w.results));
    ok('mia: the request is marked Via Mia', !!(await page.$('.mg-row:has-text("Via Mia")')));
    const stored = (store.get('mia_desk_requests') || [])[0];
    ok('mia: stored with source mia', stored && stored.source === 'mia' && stored.for_whom === 'office');
    ok('mia: Nuance was sent the prompt and a hashed user id', nuanceCalls.length === 1 && /^gfc_/.test(nuanceCalls[0].body.end_user_id) && !JSON.stringify(nuanceCalls[0].body).includes('Test Nurse'));
    if (shot) await page.screenshot({ path: path.join(shot, 'desk-5-mia-request.png'), fullPage: true });
    await page.click('button:has-text("Hang Up")');
    ok('mia: hang up returns to the start button', !!(await page.waitForSelector('button:has-text("Talk to Mia")', { timeout: 5000 })));
    ok('mia: no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // 5. A Super Admin connects Mia from the page: no key on the server, she
  //    pastes the Nuance key, the app checks it and Mia appears for staff.
  {
    store.clear(); delete probeEnv.NUANCE_API_KEY; nuanceCalls.length = 0;
    let { page, ctx, errors } = await open(OWNER, { width: 390, height: 844 });
    ok('connect: no Talk to Mia before a key', !(await page.$('text=Talk to Mia')));
    ok('connect: the Super Admin sees Connect Mia', !!(await page.$('text=Connect Mia')));
    await page.fill('input[placeholder="nk_…"]', 'nk_ProbeKeyValue1234567890abcdWXYZ');
    if (shot) await page.screenshot({ path: path.join(shot, 'desk-6-connect-mia-phone.png'), fullPage: true });
    await page.click('button:has-text("Connect Mia")');
    await page.waitForSelector('text=Talk to Mia', { timeout: 10000 });
    ok('connect: the key was checked with Nuance', nuanceCalls.length === 1 && nuanceCalls[0].body.end_user_id === 'gfc_connection_check');
    ok('connect: the page says connected with the last four only', !!(await page.$('text=Nuance key ending WXYZ')) && !(await page.content()).includes('nk_ProbeKeyValue'));
    ok('connect: stored encrypted', !JSON.stringify(store.get('mia_desk_settings') || {}).includes('nk_ProbeKeyValue'));
    if (shot) await page.screenshot({ path: path.join(shot, 'desk-7-mia-connected-phone.png'), fullPage: true });
    ok('connect: owner page has no errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
    ({ page, ctx, errors } = await open(NURSE, { width: 390, height: 844 }));
    ok('connect: the nurse now sees Talk to Mia', !!(await page.$('text=Talk to Mia')));
    ok('connect: the nurse never sees the connection', !(await page.$('text=Connect Mia')) && !(await page.$('text=Nuance key ending')));
    ok('connect: nurse page has no errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  await browser.close();
  srv.close();
  console.log(`\n${pass} passed, ${fails.length} failed`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
