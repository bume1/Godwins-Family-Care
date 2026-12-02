// SOP screenshots for Apploye hours and Remitly payouts (Admin SOP Set 8 v2.1).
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
      payMethod: u.name === 'Casey Morgan' ? undefined : { method: 'direct_deposit', bankName: 'Test Bank', accountType: 'checking', routingEnc: pc.seal('061000104', process.env), routingLast4: '0104', accountEnc: pc.seal('000123456789', process.env), accountLast4: '6789' }, history: [] };
  }
  STORE.set('users', users); STORE.set('payroll_profiles', profiles);

  const { chromium } = require('playwright');
  const crypto = require('crypto');
  const CACHE = process.env.GFC_DEMO_CDN || path.join(require('os').tmpdir(), 'gfc-demo-cdn');
  const b2 = await chromium.launch();
  const ctx = await b2.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
  // Outside files come only from the local cache (see browser.js); anything
  // not cached is refused, so the browser never reaches the internet.
  await ctx.route(/^https:\/\//, async route => {
    const f = path.join(CACHE, crypto.createHash('sha1').update(route.request().url()).digest('hex'));
    if (!fs.existsSync(f)) { console.log("MISS", route.request().url()); return route.abort(); }
    let type = 'application/octet-stream'; try { const m = fs.readFileSync(f + '.h', 'utf8').match(/content-type:\s*([^\r\n;]+)/gi); if (m) type = m[m.length - 1].split(':')[1].trim(); } catch (_) {}
    route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: type, headers: { 'access-control-allow-origin': '*' } });
  });
  const pg = await ctx.newPage();
  pg.on('pageerror', e => console.log('PAGEERR', e.message)); pg.on('console', m => { if (m.type() === 'error') console.log('CONERR', m.text().slice(0, 200)); });
  pg.on('dialog', d => d.accept());
  const shot = async (name, locator) => { await pg.waitForTimeout(700); const el = locator ? pg.locator(locator).first() : pg; await el.screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  const signIn = async (email, pw) => {
    await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', email); await pg.fill('input[type=password]', pw); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  };
  await signIn('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  // Connections sits at the bottom of Payroll -> Settings (PR #380).
  const connShot = async (name) => {
    await pg.waitForTimeout(700);
    const box = await pg.evaluate(() => { const h = document.getElementById('connections'); const body = document.querySelector('[data-tab-body]'); const a = h.getBoundingClientRect(), b = body.getBoundingClientRect(); return { x: b.left + window.scrollX, y: a.top + window.scrollY - 8, width: b.width, height: b.bottom - a.top + 8 }; });
    await pg.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true, clip: box }); console.log('SHOT', name);
  };
  await pg.goto(BASE + '/payroll#settings'); await pg.waitForSelector('text=Apploye API key', { timeout: 20000 });
  const abroadBox = pg.locator('div.border:has(b:text-is("Contractors outside the U.S."))').first();
  await abroadBox.locator('input[type=checkbox]').first().check();
  await shot('f00_settings_abroad', 'div.border:has(b:text-is("Contractors outside the U.S."))');
  await pg.click('button:has-text("Save Settings")'); await pg.waitForSelector('text=Saved.');
  await connShot('f01_connections_empty');
  await pg.fill('input[placeholder="Paste the key from Apploye"]', 'apl-test-key-0000');
  await pg.click('button:has-text("Connect Apploye")'); await pg.waitForSelector('text=Apploye connected.');
  await pg.waitForTimeout(1200);
  await connShot('f02_connections_done');
  // Casey's Apploye email differs: link by hand.
  await pg.locator('[data-apploye-person]').nth(1).locator('select').selectOption('apl-2');
  await pg.waitForTimeout(1200);
  await shot('f03_link_member', '[data-apploye-person] >> nth=1');
  await pg.click('button.tabbtn:has-text("Contractors")'); await pg.waitForSelector('[data-apploye-build]', { timeout: 20000 });
  const dates = pg.locator('[data-apploye-build] input[type=date]');
  await dates.nth(0).fill('2026-11-23'); await dates.nth(1).fill('2026-11-29');
  await pg.click('button:has-text("Build From Apploye")'); await pg.waitForSelector('text=invoice(s) built from Apploye hours');
  await pg.waitForTimeout(1200);
  await shot('f04_built', '[data-tab-body]');
  // The contractor checks the invoice built from their hours.
  const asContractor = async (name) => {
    await pg.evaluate(() => localStorage.clear());
    await signIn('jordan.ellis@example.com', 'DemoPass!2026');
    await pg.goto(BASE + '/my'); await pg.waitForTimeout(2500);
    await pg.locator('aside.mg-side button', { hasText: 'Hours & Pay' }).first().click(); await pg.waitForTimeout(3000);
    await pg.getByText('Contractor Invoices', { exact: true }).first().scrollIntoViewIfNeeded();
    await pg.waitForTimeout(800);
    await shot(name, '.mp-form:has-text("Paid to you this year")');
  };
  await asContractor('f05_contractor_review');
  // A contractor abroad picks Remitly in Pay Setup.
  await pg.evaluate(() => localStorage.clear());
  await signIn('casey.morgan@example.com', 'DemoPass!2026');
  await pg.goto(BASE + '/my'); await pg.waitForTimeout(2500);
  await pg.locator('aside.mg-side button', { hasText: 'Hours & Pay' }).first().click(); await pg.waitForTimeout(3000);
  const item = (label) => pg.locator('.mp-item', { has: pg.locator('b', { hasText: label }) }).first();
  await item('Where you live for tax').locator('button', { hasText: /Start|Update/ }).click(); await pg.waitForSelector('.mp-open');
  await pg.locator('.mp-open input[name=res]').nth(1).check(); await pg.waitForTimeout(400);
  await shot('f10_residence', '.mp-open');
  await pg.locator('.mp-open button', { hasText: /^Save/ }).first().click(); await pg.waitForTimeout(2000);
  await item('How you are paid').locator('button', { hasText: /Start|Update/ }).click(); await pg.waitForSelector('.mp-open select[name=method]');
  const dlg = pg.locator('.mp-open').first();
  await dlg.locator('select[name=method]').selectOption('remitly');
  await dlg.locator('input[name=remitlyCountry]').fill('Philippines');
  await dlg.locator('select[name=remitlyDelivery]').selectOption('mobile_wallet');
  await dlg.locator('input[name=remitlyProvider]').fill('GCash');
  await dlg.locator('input[name=remitlyPhone]').fill('+63 917 555 0101');
  await shot('f11_pay_remitly', '.mp-open');
  await dlg.locator('button', { hasText: /^Save/ }).first().click(); await pg.waitForTimeout(2000);
  await shot('f12_pay_setup_done', '.mp-item:has(b:text-is("How you are paid"))');
  await pg.evaluate(() => localStorage.clear());
  await signIn('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await pg.goto(BASE + '/payroll#contractors'); await pg.waitForTimeout(1500);
  await pg.click('button.tabbtn:has-text("Contractors")'); await pg.waitForSelector('text=Jordan Ellis', { timeout: 20000 });
  const jordan = () => pg.locator('div.py-2.border-b', { hasText: 'Jordan Ellis' }).first();
  await jordan().locator('button:has-text("Approve")').click(); await pg.waitForSelector('[data-remitly-pay]');
  await pg.waitForTimeout(800);
  await shot('f06b_direct_deposit', 'div.py-2.border-b:has-text("Jordan Ellis")');
  await jordan().locator('select[aria-label="Paid with"]').selectOption('remitly'); await pg.waitForTimeout(500);
  await shot('f06_approved_remitly', 'div.py-2.border-b:has-text("Jordan Ellis")');
  await jordan().locator('input[aria-label="Receipt number"]').fill('RMT-48213907');
  await shot('f07_receipt_entered', 'div.py-2.border-b:has-text("Jordan Ellis")');
  await jordan().locator('button:has-text("Record Remitly Payment")').click();
  await pg.waitForSelector('text=PAID VIA REMITLY'); await pg.waitForTimeout(1000);
  await shot('f08_paid_remitly', 'div.py-2.border-b:has-text("PAID VIA REMITLY")');
  await asContractor('f09_contractor_paid');
  await b2.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
