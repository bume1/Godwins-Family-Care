// SOP screenshots for contractor planned hours (SOP-PAY-07 v1.1, Set 8 v2.2).
// Boots the REAL app on an in-memory store with made-up people. TEST DATA ONLY.
// Run: node scripts/demo/sop_planned_hours.js <outDir>
const fs = require('fs'); const path = require('path');
process.env.PAYROLL_ENCRYPTION_KEY = process.env.PAYROLL_ENCRYPTION_KEY || 'b'.repeat(64);
const env = require('./demo_env');
const OUT = process.argv[2] || path.join(__dirname, 'out');
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  for (const [name, email] of [['Jordan Ellis', 'jordan.ellis@example.com'], ['Casey Morgan', 'casey.morgan@example.com']]) {
    const r = await call('POST', '/api/users', a.token, { name, email, password: 'DemoPass!2026', accountType: 'coordinator', sendWelcomeEmail: false });
    if (r.status >= 300) throw new Error(JSON.stringify(r.body));
  }
  env.settleUsers();
  const users = STORE.get('users'); const profiles = STORE.get('payroll_profiles') || {};
  for (const u of users.filter(x => /example\.com/.test(x.email))) {
    u.employmentType = '1099';
    profiles[String(u.id)] = { userId: String(u.id), workerType: '1099', payType: 'hourly', hourlyRateCents: 3200, payScheduleKey: 'staff', history: [] };
  }
  STORE.set('users', users); STORE.set('payroll_profiles', profiles);
  // Casey has already noted two weeks, so the office table has two people.
  const ph = require('../../plannedHours');
  const weeks = ph.weeksFrom(new Date().toISOString().slice(0, 10));
  const casey = users.find(u => u.name === 'Casey Morgan');
  STORE.set('contractor_planned_hours', [
    { userId: String(casey.id), weekStart: weeks[0], hours: 15, note: null, updatedAt: new Date().toISOString() },
    { userId: String(casey.id), weekStart: weeks[1], hours: 8, note: 'Out Thursday and Friday', updatedAt: new Date().toISOString() }]);

  const { chromium } = require('playwright');
  const crypto = require('crypto');
  const CACHE = process.env.GFC_DEMO_CDN || path.join(require('os').tmpdir(), 'gfc-demo-cdn');
  const b2 = await chromium.launch();
  const ctx = await b2.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
  await ctx.route(/^https:\/\//, async route => {
    const f = path.join(CACHE, crypto.createHash('sha1').update(route.request().url()).digest('hex'));
    if (!fs.existsSync(f)) { console.log('MISS', route.request().url()); return route.abort(); }
    let type = 'application/octet-stream'; try { const m = fs.readFileSync(f + '.h', 'utf8').match(/content-type:\s*([^\r\n;]+)/gi); if (m) type = m[m.length - 1].split(':')[1].trim(); } catch (_) {}
    route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: type, headers: { 'access-control-allow-origin': '*' } });
  });
  const pg = await ctx.newPage();
  pg.on('pageerror', e => console.log('PAGEERR', e.message));
  const shot = async (name, locator) => { await pg.waitForTimeout(700); await pg.locator(locator).first().screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  const signIn = async (email, pw) => {
    await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', email); await pg.fill('input[type=password]', pw); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  };
  await signIn('jordan.ellis@example.com', 'DemoPass!2026');
  await pg.goto(BASE + '/my'); await pg.waitForTimeout(2500);
  await pg.locator('aside.mg-side button', { hasText: 'Hours & Pay' }).first().click(); await pg.waitForTimeout(3000);
  const card = '.mp-form:has-text("not a schedule or a requirement")';
  await pg.locator(card).first().scrollIntoViewIfNeeded();
  const rows = pg.locator(`${card} .mp-item`);
  await rows.nth(1).locator('input[type=number]').fill('12');
  await rows.nth(1).locator('input[type=text]').fill('Mornings, Monday to Wednesday');
  await rows.nth(1).locator('button', { hasText: 'Save' }).click(); await pg.waitForTimeout(1500);
  await shot('ph01_contractor_card', card);
  await pg.evaluate(() => localStorage.clear());
  await signIn('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await pg.goto(BASE + '/payroll#contractors'); await pg.waitForTimeout(1500);
  await pg.click('button.tabbtn:has-text("Contractors")'); await pg.waitForSelector('[data-planned-hours]', { timeout: 20000 });
  await shot('ph02_office_view', '[data-planned-hours]');
  await b2.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
