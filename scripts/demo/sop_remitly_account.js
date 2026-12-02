// SOP screenshots for Remitly Pay Setup with name on ID, address and account
// number (SOP-PAY-07 v1.2, Admin SOP Set 8 v2.3). Built from sop_apploye_wise.js.
// Wise is optional and not connected here (owner, 2026-12-02).
// Boots the REAL app on an in-memory store with made-up people; Apploye and
// Wise are answered by fakes at the fetch layer. TEST DATA ONLY.
// Run: node scripts/demo/sop_apploye_wise.js <outDir>
const fs = require('fs'); const path = require('path');
process.env.PAYROLL_ENCRYPTION_KEY = process.env.PAYROLL_ENCRYPTION_KEY || 'b'.repeat(64);
const realFetch = global.fetch;
const st = { wiseState: 'processing' };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
global.fetch = async (url, opts = {}) => {
  const u = new URL(String(url));
  if (u.host === 'api.apploye.com') {
    if (u.pathname === '/v1/organizations/') return json(200, { name: 'Godwins Family Care LLC' });
    if (u.pathname === '/v1/members/') return json(200, { count: 2, next: null, results: [{ user_id: 'apl-1', email: 'jordan.ellis@example.com', first_name: 'Jordan', last_name: 'Ellis' }, { user_id: 'apl-2', email: 'casey.morgan.personal@example.com', first_name: 'Casey', last_name: 'Morgan' }] });
    if (/payment_settings/.test(u.pathname)) return json(200, [{ pay_rate: 32, start: '2026-01-01', end: null, currency: 'USD' }]);
    if (u.pathname === '/v1/time_activity_reports/') return json(200, { count: 1, next: null, results: [{ user: { id: u.searchParams.get('user_id') }, days: [
      { date: '2026-11-23', time_worked: '6h 15m 00s' }, { date: '2026-11-24', time_worked: '7h 30m 00s' }, { date: '2026-11-25', time_worked: '5h 45m 00s' }, { date: '2026-11-27', time_worked: '3h 00m 00s' }] }] });
  }
  if (u.host === 'api.wise.com') {
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (u.pathname === '/v2/profiles') return json(200, [{ id: 77, type: 'BUSINESS', details: { name: 'Godwins Family Care LLC' } }]);
    if (/\/balances/.test(u.pathname)) return json(200, [{ currency: 'USD', amount: { value: 2500 } }]);
    if (/\/quotes$/.test(u.pathname)) return json(200, { id: 'q-1', rate: 1, paymentOptions: [{ payIn: 'BALANCE', payOut: 'BANK_TRANSFER', sourceAmount: body.targetAmount + 0.42, targetAmount: body.targetAmount, fee: { total: 0.42 }, disabled: false }] });
    if (u.pathname === '/v1/accounts') return json(200, { id: 555 });
    if (u.pathname === '/v1/transfers') return json(200, { id: 48211903, status: 'incoming_payment_waiting' });
    if (/\/payments$/.test(u.pathname)) return json(200, { type: 'BALANCE', status: 'COMPLETED' });
    if (/^\/v1\/transfers\/\d+$/.test(u.pathname)) return json(200, { id: 48211903, status: st.wiseState });
  }
  return realFetch(url, opts);
};
const env = require('./demo_env');
const OUT = process.argv[2] || path.join(__dirname, 'out');
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { call, login, BASE, STORE } = await env.boot();
  const pc = require('../../payrollCrypto');
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  for (const [name, email] of [['Jordan Ellis', 'jordan.ellis@example.com'], ['Casey Morgan', 'casey.morgan@example.com']]) {
    const r = await call('POST', '/api/users', a.token, { name, email, password: 'DemoPass!2026', accountType: 'coordinator', sendWelcomeEmail: false });
    if (r.status >= 300) throw new Error(JSON.stringify(r.body));
  }
  env.settleUsers();
  const users = STORE.get('users');
  const profiles = STORE.get('payroll_profiles') || {};
  for (const u of users.filter(x => /example\.com/.test(x.email))) {
    u.employmentType = '1099';
    const [first, last] = u.name.split(' ');
    profiles[String(u.id)] = { userId: String(u.id), workerType: '1099', payType: 'hourly', hourlyRateCents: 3200, payScheduleKey: 'staff',
      w9: u.name === 'Casey Morgan' ? undefined : { name: u.name, taxClass: 'individual', tinType: 'ssn', signedName: u.name, signedAt: '2026-11-17T15:00:00Z' }, tin: { enc: pc.seal('123456789', process.env), last4: '6789', type: 'ssn' },
      taxAddress: { firstName: first, lastName: last, line1: '100 Test St', city: 'Atlanta', state: 'GA', zip: '30339' },
      ...(u.name === 'Casey Morgan' ? { taxResidence: 'foreign', w8ben: { name: 'Casey Ann Morgan', citizenship: 'Philippines', permanentAddress: { line: '12 Mabini St, Brgy San Isidro', city: 'Quezon City', country: 'Philippines' }, dob: '1990-01-01', signedName: 'Casey Ann Morgan', signedAt: '2026-11-17T15:00:00Z' } } : {}),
      payMethod: u.name === 'Casey Morgan' ? undefined : { method: 'direct_deposit', bankName: 'Test Bank', accountType: 'checking', routingEnc: pc.seal('061000104', process.env), routingLast4: '0104', accountEnc: pc.seal('000123456789', process.env), accountLast4: '6789' }, history: [] };
  }
  STORE.set('users', users); STORE.set('payroll_profiles', profiles);

  const { chromium } = require('playwright');
  const crypto = require('crypto');
  const b2 = await chromium.launch();
  const ctx = await b2.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
  // Outside files come only from the local cache (see browser.js); anything
  // not cached is refused, so the browser never reaches the internet.
  // The sandbox proxy refuses the CDNs, so React, Babel, Tailwind and the icon
  // font are served from npm tarballs unpacked under GFC_NPM_CDN (see the SOP
  // skill). Tailwind's v3 play script is not on npm; the v4 browser build
  // stands in, with the page's brand colours given to it as a theme.
  const NPM = process.env.GFC_NPM_CDN || path.join(require('os').tmpdir(), 'gfc-npm-cdn');
  const local = (u) => {
    if (u.startsWith('https://unpkg.com/react@18/')) return [path.join(NPM, 'react-18.3.1/package/umd/react.production.min.js'), 'application/javascript'];
    if (u.startsWith('https://unpkg.com/react-dom@18/')) return [path.join(NPM, 'react-dom-18.3.1/package/umd/react-dom.production.min.js'), 'application/javascript'];
    if (u.startsWith('https://unpkg.com/@babel/standalone@7/')) return [path.join(NPM, 'babel-standalone-7.29.17/package/babel.min.js'), 'application/javascript'];
    if (u.startsWith('https://cdn.tailwindcss.com')) return ['TAILWIND', 'application/javascript'];
    const m = u.match(/^https:\/\/cdn\.jsdelivr\.net\/npm\/@tabler\/icons-webfont@3\.1\.0\/(.*?)(\?.*)?$/);
    if (m) return [path.join(NPM, 'tabler-icons-webfont-3.1.0/package', m[1]), /\.css$/.test(m[1]) ? 'text/css' : 'font/woff2'];
    return null;
  };
  const twFile = fs.readdirSync(path.join(NPM, 'tailwindcss-browser-4.3.5/package/dist')).find(f => /\.js$/.test(f) && !/\.map/.test(f));
  const TW = 'window.tailwind = window.tailwind || {};\n' + fs.readFileSync(path.join(NPM, 'tailwindcss-browser-4.3.5/package/dist', twFile), 'utf8');
  await ctx.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    const st = document.createElement('style'); st.type = 'text/tailwindcss';
    st.textContent = '@theme { --color-primary: #033D50; --color-primary-50: #e8f0f4; --color-primary-700: #022A38; --color-accent: #C9A44A; --color-cream: #FAF7F2; --color-stone-50: #FCFAF6; --color-stone-100: #F1ECE2; --color-stone-200: #E8E0D2; --color-stone-500: #5b6b73; --color-stone-700: #34444c; }';
    document.head.appendChild(st);
  }));
  await ctx.route(/^https:\/\//, async route => {
    const hit = local(route.request().url());
    if (!hit || (hit[0] !== 'TAILWIND' && !fs.existsSync(hit[0]))) return route.abort();
    route.fulfill({ status: 200, body: hit[0] === 'TAILWIND' ? TW : fs.readFileSync(hit[0]), contentType: hit[1], headers: { 'access-control-allow-origin': '*' } });
  });
  const pg = await ctx.newPage();
  pg.on('pageerror', e => console.log('PAGEERR', e.message)); pg.on('console', m => { if (m.type() === 'error') console.log('CONERR', m.text().slice(0, 200)); });
  pg.on('dialog', d => d.accept());
  const shot = async (name, locator) => { await pg.waitForTimeout(700); const el = locator ? pg.locator(locator).first() : pg; await el.screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  const signIn = async (email, pw) => {
    await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', email); await pg.fill('input[type=password]', pw); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  };
  // The contractor abroad fills in Remitly with a bank deposit.
  await signIn('casey.morgan@example.com', 'DemoPass!2026');
  await pg.goto(BASE + '/my'); await pg.waitForTimeout(2500);
  await pg.locator('aside.mg-side button', { hasText: 'Hours & Pay' }).first().click(); await pg.waitForTimeout(3000);
  const item = (label) => pg.locator('.mp-item', { has: pg.locator('b', { hasText: label }) }).first();
  await item('How you are paid').locator('button', { hasText: /Start|Update/ }).click(); await pg.waitForSelector('.mp-open select[name=method]');
  const dlg = pg.locator('.mp-open').first();
  await dlg.locator('select[name=method]').selectOption('remitly');
  await dlg.locator('select[name=remitlyDelivery]').selectOption('bank');
  await dlg.locator('input[name=remitlyRegion]').fill('Metro Manila');
  await dlg.locator('input[name=remitlyPostal]').fill('1100');
  await dlg.locator('input[name=remitlyPhone]').fill('+63 917 555 0101');
  await dlg.locator('input[name=remitlyProvider]').fill('BDO Unibank');
  await dlg.locator('input[name=remitlyAccount]').fill('001234567890');
  await shot('r01_pay_remitly_bank', '.mp-open');
  await dlg.locator('button', { hasText: /^Save/ }).first().click(); await pg.waitForTimeout(2000);
  await shot('r02_pay_setup_done', '.mp-item:has(b:text-is("How you are paid"))');
  // The office: connect Apploye, link Casey, build, approve, and see what Remitly needs.
  await pg.evaluate(() => localStorage.clear());
  await signIn('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await pg.goto(BASE + '/payroll#settings'); await pg.waitForSelector('text=Apploye API key', { timeout: 20000 });
  await pg.locator('div.border:has(b:text-is("Contractors outside the U.S."))').first().locator('input[type=checkbox]').first().check();
  await pg.click('button:has-text("Save Settings")'); await pg.waitForSelector('text=Saved.');
  await pg.fill('input[placeholder="Paste the key from Apploye"]', 'apl-test-key-0000');
  await pg.click('button:has-text("Connect Apploye")'); await pg.waitForSelector('text=Apploye connected.'); await pg.waitForTimeout(1200);
  await pg.locator('[data-apploye-person]').nth(1).locator('select').selectOption('apl-2'); await pg.waitForTimeout(1200);
  await pg.click('button.tabbtn:has-text("Contractors")'); await pg.waitForSelector('[data-apploye-build]', { timeout: 20000 });
  const dates = pg.locator('[data-apploye-build] input[type=date]');
  await dates.nth(0).fill('2026-11-23'); await dates.nth(1).fill('2026-11-29');
  await pg.click('button:has-text("Build From Apploye")'); await pg.waitForSelector('text=invoice(s) built from Apploye hours'); await pg.waitForTimeout(1200);
  const casey = () => pg.locator('div.py-2.border-b', { hasText: 'Casey Morgan' }).first();
  await casey().locator('button:has-text("Approve")').click(); await pg.waitForSelector('[data-remitly-recipient]'); await pg.waitForTimeout(800);
  await shot('r03_remitly_recipient', 'div.py-2.border-b:has-text("Casey Morgan")');
  await casey().locator('[data-remitly-recipient] button:has-text("show")').click(); await pg.waitForTimeout(1000);
  await shot('r04_remitly_account_shown', 'div.py-2.border-b:has-text("Casey Morgan") [data-remitly-pay]');
  await b2.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
