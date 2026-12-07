// Screenshots for SOP-ONB-03 / ONB-04 v2.4 (Admin SOPs Set 1): the Training
// tab, Milestones and the Library grouped by SOP code. Boots the REAL app on an
// in-memory store with made-up people. TEST DATA ONLY.
// Run: node scripts/demo/sop_training_by_code.js <outDir>
const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright');
const env = require('./demo_env');
const OUT = process.argv[2] || path.join(__dirname, 'out');
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');
function localFor(url) {
  const u = new URL(url); const bare = url.split('?')[0];
  if (u.host === 'cdn.tailwindcss.com') return path.join(PK, '@tailwindcss/browser/dist/index.global.js');
  const map = [[/react-dom@18\/umd\/(.*)$/, 'react-dom/umd'], [/react@18\/umd\/(.*)$/, 'react/umd'], [/@babel\/standalone@7\/(.*)$/, '@babel/standalone'], [/@tabler\/icons-webfont@[^/]+\/(.*)$/, '@tabler/icons-webfont']];
  for (const [re, dir] of map) { const m = bare.match(re); if (m) return path.join(PK, dir, m[1]); }
  return null;
}
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const PW = 'DemoPass!2026';

// Red box + numbered badge over each element; handles are Playwright locators.
async function mark(page, items) {
  const boxes = [];
  for (const [n, loc] of items) { const b = await loc.first().boundingBox(); if (!b) throw new Error('no box for callout ' + n); boxes.push([n, b]); }
  await page.evaluate((boxes) => {
    document.querySelectorAll('.sop-mark').forEach(e => e.remove());
    const sx = window.scrollX, sy = window.scrollY;
    for (const [n, b] of boxes) {
      const r = document.createElement('div'); r.className = 'sop-mark';
      Object.assign(r.style, { position: 'absolute', left: (b.x + sx - 4) + 'px', top: (b.y + sy - 4) + 'px', width: (b.width + 8) + 'px', height: (b.height + 8) + 'px', border: '3px solid #D32F2F', borderRadius: '4px', zIndex: 99998, pointerEvents: 'none', boxSizing: 'border-box' });
      const c = document.createElement('div'); c.className = 'sop-mark'; c.textContent = n;
      Object.assign(c.style, { position: 'absolute', left: (b.x + sx - 14) + 'px', top: (b.y + sy - 16) + 'px', width: '24px', height: '24px', borderRadius: '12px', background: '#D32F2F', color: '#fff', font: 'bold 14px/24px Arial', textAlign: 'center', zIndex: 99999, pointerEvents: 'none', border: '2px solid #fff' });
      document.body.appendChild(r); document.body.appendChild(c);
    }
  }, boxes);
}
const unmark = (page) => page.evaluate(() => document.querySelectorAll('.sop-mark').forEach(e => e.remove()));

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const mk = async (name, email, body) => {
    const r = await call('POST', '/api/users', a.token, Object.assign({ name, email, password: PW, sendWelcomeEmail: false }, body));
    if (r.status >= 300) throw new Error(`${email}: ${JSON.stringify(r.body)}`);
  };
  await mk('Morgan Hale', 'morgan.hale@example.com', { accountTypes: ['manager', 'coordinator'] });
  await mk('Riley Brooks', 'riley.brooks@example.com', { accountTypes: ['coordinator'] });
  await mk('Tasha Reed', 'tasha.reed@example.com', { accountType: 'caregiver', licenseLevel: 'cna' });
  env.settleUsers();
  const users = STORE.get('users'); users.forEach(u => { u.welcomeDone = true; }); STORE.set('users', users);
  const idOf = (email) => STORE.get('users').find(u => u.email === email).id;
  STORE.set('welcome_packets', [{ id: 'wp-t', caregiver_id: idOf('tasha.reed@example.com'), status: 'submitted', submitted_at: new Date().toISOString(), data: {} }]);
  for (const email of ['morgan.hale@example.com', 'riley.brooks@example.com', 'tasha.reed@example.com'])
    await call('PUT', `/api/onboarding/admin/people/${idOf(email)}/inputs`, a.token, {});

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 800, height: 1100 }, deviceScaleFactor: 2 });
  await context.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
  await context.route(/^https:\/\//, route => { const f = localFor(route.request().url());
    if (f && fs.existsSync(f)) return route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream' });
    return route.abort(); });
  const page = await context.newPage();
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  const signIn = async (email, pw) => { await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} }).catch(() => {}); await page.goto(BASE + '/login'); await page.fill('input[autocomplete=username]', email); await page.fill('input[type=password]', pw); await page.click('button[type=submit]'); await page.waitForTimeout(2500); };
  const shot = (name, clip) => page.screenshot({ path: path.join(OUT, name), clip });

  // Figure: Your Training, grouped by code (Morgan, manager + coordinator, laptop).
  await signIn('morgan.hale@example.com', PW);
  await page.goto(BASE + '/onboarding'); await page.waitForTimeout(2500);
  await page.click('nav >> text=My Onboarding'); await page.waitForTimeout(1200);
  await page.click('.bottom >> text=Training'); await page.waitForSelector('[data-up-next]');
  await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(400);
  const openSec = page.locator('[data-training-code]').filter({ has: page.locator('.acc-b') }).first();
  const card = openSec.locator('[data-module-card]').first();
  await mark(page, [
    ['1', page.locator('nav >> text=My Onboarding')],
    ['2', page.locator('.bottom >> text=Training')],
    ['3', page.locator('[data-up-next]')],
    ['4', openSec.locator('.acc-h')],
    ['5', card.locator('button', { hasText: 'Open Training' })],
    ['6', card.locator('button', { hasText: 'I Completed This' })],
  ]);
  await shot('sop20_train_cards.png', { x: 0, y: 0, width: 800, height: 1100 });
  await unmark(page);

  // Figure: Milestones list each phase's trainings with the code.
  await page.click('.bottom >> text=Milestones'); await page.waitForTimeout(700);
  await page.evaluate(() => window.scrollTo(0, 0));
  let row = page.locator('[data-phase-training]').first();
  if (!(await row.count())) { for (const h of await page.$$('.acc-h')) { await h.click(); await page.waitForTimeout(300); if (await page.locator('[data-phase-training]').count()) break; } row = page.locator('[data-phase-training]').first(); }
  const ph = page.locator('[data-phase-trainings]').first();
  await ph.scrollIntoViewIfNeeded(); await page.evaluate(() => window.scrollBy(0, -260)); await page.waitForTimeout(300);
  await mark(page, [['1', page.locator('.bottom >> text=Milestones')], ['2', ph], ['3', row]]);
  await page.screenshot({ path: path.join(OUT, 'sop20_milestones_trainings.png') });
  await unmark(page);

  // Figures: the Library on a phone (Tasha, caregiver).
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn('tasha.reed@example.com', PW);
  await page.goto(BASE + '/onboarding#training'); await page.waitForSelector('[data-training-by-code]', { timeout: 15000 });
  await page.click('.bottom >> text=Library'); await page.waitForSelector('[data-staff-library] [data-library-code]', { timeout: 15000 });
  const sec = page.locator('[data-library-code]').filter({ hasText: /SOP/ }).filter({ hasText: /training/ }).first();
  await sec.locator('.acc-h').click(); await page.waitForTimeout(400);
  await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(200);
  const libMod = sec.locator('[data-library-module]').filter({ has: page.locator('button', { hasText: 'Open Training' }) }).first();
  const pageH = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: 390, height: Math.min(pageH, 2400) }); await page.waitForTimeout(300);
  const items = [['1', page.locator('.bottom >> text=Library')], ['2', page.locator('[data-library-scope]')], ['3', page.locator('[data-staff-library] input')], ['4', sec.locator('.acc-h')], ['5', sec.locator('[data-library-sop] a', { hasText: 'Open SOP' })]];
  if (await libMod.count()) items.push(['6', libMod.locator('button', { hasText: 'Open Training' })]);
  await mark(page, items);
  const endY = await (await (await libMod.count() ? libMod : sec).boundingBox());
  const h = Math.min(2400, Math.ceil(endY.y + endY.height + 40));
  const tabBox = await page.locator('.bottom').boundingBox();
  await page.screenshot({ path: path.join(OUT, 'sop21_lib_phone.png'), clip: { x: 0, y: 0, width: 390, height: Math.max(h, 700) } });
  await page.screenshot({ path: path.join(OUT, 'sop21_lib_phone_tabbar.png'), clip: { x: 0, y: tabBox.y - 4, width: 390, height: tabBox.height + 8 } });
  await unmark(page);
  console.log('library phone sections; training card in section:', await libMod.count());

  // Coming Soon card, if one is listed.
  const soon = page.locator('[data-library-module][aria-disabled="true"]').first();
  if (!(await soon.count())) { for (const hh of await page.$$('[data-library-code] .acc-h')) { await hh.click(); await page.waitForTimeout(200); } }
  if (await soon.count()) {
    await soon.scrollIntoViewIfNeeded();
    const link = soon.locator('a').first();
    if (await link.count()) await mark(page, [['1', link]]);
    const b = await soon.boundingBox();
    await page.screenshot({ path: path.join(OUT, 'sop21_lib_soon.png'), clip: { x: 0, y: Math.max(0, b.y - 20), width: 390, height: b.height + 40 } });
    await unmark(page);
  } else console.log('no Coming Soon card for a caregiver');

  // Figure: signing off on one person's Training tab (office).
  await page.setViewportSize({ width: 800, height: 1000 });
  await signIn('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await page.goto(`${BASE}/onboarding?person=${encodeURIComponent(idOf('riley.brooks@example.com'))}`); await page.waitForTimeout(2500);
  await page.locator('.tabs button', { hasText: /^Training$/ }).first().click(); await page.waitForTimeout(800);
  // Open code sections one at a time until a Sign Off shows in a real SOP-code group (not "Other").
  const hs = page.locator('[data-training-code]:not([data-training-code="other"]) .acc-h'); const n = await hs.count();
  const goodSo = () => page.locator('[data-training-code]:not([data-training-code="other"]) [data-module-card]').filter({ hasNotText: 'Pending' }).locator('button', { hasText: 'Sign Off' });
  for (let i = 0; i < n && !(await goodSo().count()); i++) { await hs.nth(i).click(); await page.waitForTimeout(300); }
  const so = goodSo().first();
  const ocard = so.locator('xpath=ancestor::*[@data-module-card][1]');
  const osec2 = so.locator('xpath=ancestor::*[@data-training-code][1]');
  await page.setViewportSize({ width: 800, height: 1600 }); await osec2.locator('.acc-h').evaluate(el => el.scrollIntoView({ block: 'start' })); await page.evaluate(() => window.scrollBy(0, -40)); await page.waitForTimeout(300);
  await mark(page, [['1', osec2.locator('.acc-h')], ['2', so]]);
  await page.waitForTimeout(400); const hb = await osec2.locator('.acc-h').boundingBox(); const cb0 = await ocard.boundingBox(); const sb = await so.boundingBox(); const cb = { y: cb0.y, height: Math.max(cb0.y + cb0.height, sb.y + sb.height + 16) - cb0.y };
  await page.screenshot({ path: path.join(OUT, 'sop20_sign_off.png'), clip: { x: Math.max(0, hb.x - 24), y: Math.max(0, hb.y - 24), width: Math.min(800 - Math.max(0, hb.x - 24), hb.width + 48), height: cb.y + cb.height - hb.y + 48 } });

  console.log(errs.length ? 'page errors: ' + errs.join(' | ') : 'no page errors');
  await browser.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
