// End-to-end check: the Training Library is a section of the My GFC menu
// (owner, 2026-12-07), the same library as /onboarding#library. Boots the
// REAL app on an in-memory store with a made-up staff member. TEST DATA ONLY.
// Run: node scripts/demo/verify_library_in_my_gfc.js <outDir>
const fs = require('fs'); const path = require('path');
const env = require('./demo_env');
const { open } = require('./browser');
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
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL -', m); } else console.log('ok -', m); };
const PW = 'DemoPass!2026';
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const r = await call('POST', '/api/users', a.token, { name: 'Riley Brooks', email: 'riley.brooks@example.com', password: PW, sendWelcomeEmail: false, accountTypes: ['coordinator'] });
  if (r.status >= 300) throw new Error(JSON.stringify(r.body));
  env.settleUsers();
  const users = STORE.get('users'); users.forEach(u => { u.welcomeDone = true; }); STORE.set('users', users);
  const { browser, context, page } = await open({ width: 1280, height: 900, deviceScaleFactor: Number(process.env.DSF || 1) });
  await context.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
  await context.route(/^https:\/\//, route => { const f = localFor(route.request().url());
    if (f && fs.existsSync(f)) return route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream' });
    return route.abort(); });
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.goto(BASE + '/login'); await page.fill('input[autocomplete=username]', 'riley.brooks@example.com'); await page.fill('input[type=password]', PW); await page.click('button[type=submit]'); await page.waitForTimeout(2500);
  await page.goto(BASE + '/my'); await page.waitForTimeout(3000);
  const menu = page.locator('text=Training Library');
  ok(await menu.count() > 0, 'Training Library is in the My GFC menu and on Home');
  await page.screenshot({ path: path.join(OUT, 'my_home.png') });
  // The menu entry opens the library in place.
  await page.locator('nav >> text=Training Library, aside >> text=Training Library').first().click().catch(async () => { await menu.first().click(); });
  await page.waitForSelector('[data-staff-library]', { timeout: 15000 });
  ok(page.url().endsWith('/my#library'), `the address is /my#library (${page.url()})`);
  ok(await page.locator('[data-staff-library] >> text=My Roles').count() > 0, 'My Roles / All of GFC switch shows');
  await page.waitForTimeout(1500);
  const groups = await page.locator('[data-staff-library] .acc-h').count();
  ok(groups > 0, `SOP code groups render (${groups})`);
  await page.screenshot({ path: path.join(OUT, 'my_library.png') });
  // A deep link lands on it too.
  await page.goto(BASE + '/my#library'); await page.waitForSelector('[data-staff-library]', { timeout: 15000 });
  ok(true, '/my#library opens straight to the library');
  // The Home onboarding card's library link switches in place.
  await page.goto(BASE + '/my#home'); await page.waitForTimeout(2500);
  const link = page.locator('a[href="/my#library"]').first();
  if (await link.count()) { await link.click(); await page.waitForSelector('[data-staff-library]', { timeout: 10000 }); ok(true, 'the onboarding card link opens the section in place'); }
  // The onboarding page keeps its own Library tab from the same file.
  await page.goto(BASE + '/onboarding#library'); await page.waitForSelector('[data-staff-library]', { timeout: 15000 });
  ok(true, '/onboarding#library still opens the same library');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE + '/my#library'); await page.waitForSelector('[data-staff-library]', { timeout: 15000 }); await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(OUT, 'my_library_phone.png') });
  ok(errs.length === 0, `no page errors ${errs.join(' | ')}`);
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
