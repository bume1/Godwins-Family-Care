// SOP-PAY-07 screenshots: a contractor uploads their Apploye export as an
// invoice. Real app, in-memory store, made-up people, Drive stubbed. TEST DATA ONLY.
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
process.env.PAYROLL_ENCRYPTION_KEY = process.env.PAYROLL_ENCRYPTION_KEY || 'b'.repeat(64);
const env = require('./demo_env');
process.env.DATA_STORE = 'memory';
const gd = require('../../googledrive');
gd.uploadStaffDocumentFile = async () => ({ fileId: 'demo-file-1' });
const ds = require('../../dataStore'); let MEM = null;
const realCreate = ds.createStore; ds.createStore = (o = {}) => { const st = realCreate({ ...o, adapter: 'memory' }); MEM = st; return st; };
const OUT = process.argv[2] || path.join(__dirname, 'out');
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { call, login, BASE } = await env.boot();
  const STORE = { get: (k) => MEM.get(k), set: (k, v) => MEM.set(k, v) };
  const pc = require('../../payrollCrypto');
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const r = await call('POST', '/api/users', a.token, { name: 'Jordan Ellis', email: 'jordan.ellis@example.com', password: 'DemoPass!2026', accountType: 'coordinator', sendWelcomeEmail: false });
  if (r.status >= 300) throw new Error(JSON.stringify(r.body));
  { const us = await STORE.get('users'); us.forEach(x => x.requirePasswordChange = false); await STORE.set('users', us); }
  const users = await STORE.get('users'); const profiles = (await STORE.get('payroll_profiles')) || {};
  const u = users.find(x => x.email === 'jordan.ellis@example.com'); u.employmentType = '1099';
  profiles[String(u.id)] = { userId: String(u.id), workerType: '1099', payType: 'hourly', hourlyRateCents: 1100, payScheduleKey: 'staff', taxResidence: 'foreign',
    w8ben: { name: 'Jordan Ellis', signedName: 'Jordan Ellis', signedAt: '2026-11-17T15:00:00Z' },
    taxAddress: { firstName: 'Jordan', lastName: 'Ellis', line1: '100 Test St', city: 'Atlanta', state: 'GA', zip: '30339' },
    payMethod: { method: 'remitly', remitlyCountry: 'Egypt', remitlyDelivery: 'mobile_wallet', remitlyProvider: 'Test Wallet', remitlyPhone: '+20 100 555 0101', remitlyName: 'Jordan Ellis', remitlyAddress: { line: '12 Test Rd', city: 'Cairo', region: '', postal: '' } }, history: [] };
  await STORE.set('users', users); await STORE.set('payroll_profiles', profiles);
  const csv = path.join(OUT, 'Apploye_Timesheet_Nov30-Dec6.csv');
  fs.writeFileSync(csv, 'Date,Member,Project,Time Worked\n2026-11-30,Jordan Ellis,Care Coordination,1:30\n2026-12-01,Jordan Ellis,Care Coordination,2:37\n');
  const { chromium } = require('playwright');
  const { execFileSync } = require('child_process');
  const CACHE = path.join(require('os').tmpdir(), 'gfc-demo-cdn'); fs.mkdirSync(CACHE, { recursive: true });
  const br = await chromium.launch();
  const ctx = await br.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const N = '/tmp/npmcdn';
  const MAP = [
    [/unpkg\.com\/react@18\//, N + '/react-18.3.1/package/umd/react.production.min.js', 'application/javascript'],
    [/unpkg\.com\/react-dom@18\//, N + '/react-dom-18.3.1/package/umd/react-dom.production.min.js', 'application/javascript'],
    [/unpkg\.com\/@babel\/standalone/, N + '/babel-standalone-7.29.18/package/babel.min.js', 'application/javascript'],
    [/tabler-icons\.min\.css/, N + '/tabler-icons-webfont-3.1.0/package/dist/tabler-icons.min.css', 'text/css'],
  ];
  const TW = 'window.tailwind = window.tailwind || {};\n' + fs.readFileSync(N + '/tailwindcss-browser-4.3.5/package/dist/index.global.js', 'utf8');
  await ctx.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    const st = document.createElement('style'); st.type = 'text/tailwindcss';
    st.textContent = '@theme { --color-primary: #033D50; --color-accent: #C9A44A; --color-cream: #FAF7F2; --color-stone-100: #F1ECE2; --color-stone-500: #5b6b73; }';
    document.head.appendChild(st);
  }));
  await ctx.route(/^https:\/\//, async route => {
    const url = route.request().url();
    if (url.startsWith('https://cdn.tailwindcss.com')) return route.fulfill({ status: 200, body: TW, contentType: 'application/javascript' });
    const hit = MAP.find(m => m[0].test(url));
    if (hit) return route.fulfill({ status: 200, body: fs.readFileSync(hit[1]), contentType: hit[2], headers: { 'access-control-allow-origin': '*' } });
    const fm = url.match(/tabler-icons-webfont@3\.1\.0\/dist\/(fonts\/[^?#]+)/);
    if (fm) return route.fulfill({ status: 200, body: fs.readFileSync(N + '/tabler-icons-webfont-3.1.0/package/dist/' + fm[1]), headers: { 'access-control-allow-origin': '*' } });
    return route.abort();
  });
  const pg = await ctx.newPage();
  pg.on('pageerror', e => console.log('PAGEERR', e.message));
  pg.on('dialog', d => d.accept());
  const shot = async (name, loc) => { await pg.waitForTimeout(700); await pg.locator(loc).first().screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  const signIn = async (email, pw) => { const l = await login(email, pw); await pg.goto(BASE + '/gfc-time.js'); await pg.evaluate((L) => { localStorage.clear(); localStorage.setItem('unified_token', L.token); localStorage.setItem('admin_token', L.token); localStorage.setItem('unified_user', JSON.stringify(L.user)); localStorage.setItem('user', JSON.stringify(L.user)); }, l); };
  await signIn('jordan.ellis@example.com', 'DemoPass!2026');
  await pg.goto(BASE + '/my'); await pg.waitForTimeout(2500);
  await pg.locator('aside.mg-side button', { hasText: 'Hours & Pay' }).first().click(); await pg.waitForTimeout(3000);
  await pg.getByText('Contractor Invoices', { exact: true }).first().scrollIntoViewIfNeeded();
  await pg.click('button:has-text("Upload Your Invoice")'); await pg.waitForTimeout(500);
  const form = pg.locator('.mp-form .mg-card').first();
  await form.locator('input[type=text]').first().fill('JE-2026-12-06');
  const d = form.locator('input[type=date]'); await d.nth(0).fill('2026-11-30'); await d.nth(1).fill('2026-12-06');
  await form.locator('input[type=file]').setInputFiles(csv);
  await pg.waitForTimeout(600);
  await form.locator('input[type=number]').first().fill('45.28');
  await shot('p01_upload_form', '.mp-form:has-text("Paid to you this year")');
  await pg.click('button:has-text("Submit Invoice")'); await pg.waitForSelector('text=Invoice JE-2026-12-06'); await pg.waitForTimeout(800);
  await shot('p02_submitted', '.mp-form:has-text("Paid to you this year")');
  // Office sends it back with a note, to show what the contractor sees.
  const inv = ((await STORE.get('contractor_invoices')) || []);
  console.log('stored', JSON.stringify(inv.map(x => ({ no: x.invoiceNo, t: x.totalCents, s: x.status, att: !!x.attachment }))));
  // SOP-PAY-08: the office opens the submitted invoice on Payroll → Contractors.
  await signIn('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await pg.goto(BASE + '/payroll#contractors'); await pg.waitForSelector('text=JE-2026-12-06', { timeout: 15000 }); await pg.waitForTimeout(1000);
  await shot('p03_office_review', 'div.py-2.border-b:has-text("JE-2026-12-06")');
  await br.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
