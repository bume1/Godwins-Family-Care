// End-to-end check: SOPs by code in the Training Library (each role sees its
// own) and the register in Admin Hub > Policy & SOP Files (owner, 2026-12-04).
// Boots the REAL app on an in-memory store with made-up people. TEST DATA ONLY.
// Run: node scripts/demo/verify_sops_by_code.js <outDir>
const fs = require('fs'); const path = require('path');
const env = require('./demo_env');
const { open } = require('./browser');
const OUT = process.argv[2] || path.join(__dirname, 'out');
// Outside files come from local npm copies (CDN_PKGS), so nothing reaches the internet.
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');
function localFor(url) {
  const u = new URL(url); const bare = url.split('?')[0];
  if (u.host === 'cdn.tailwindcss.com') return path.join(PK, '@tailwindcss/browser/dist/index.global.js');
  const map = [[/react-dom@18\/umd\/(.*)$/, 'react-dom/umd'], [/react@18\/umd\/(.*)$/, 'react/umd'], [/@babel\/standalone@7\/(.*)$/, '@babel/standalone'], [/@tabler\/icons-webfont@[^/]+\/(.*)$/, '@tabler/icons-webfont']];
  for (const [re, dir] of map) { const m = bare.match(re); if (m) return path.join(PK, dir, m[1]); }
  return null;
}
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('ok -', m); };
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const people = [['Tasha Reed', 'tasha.reed@example.com', 'caregiver'], ['Jordan Ellis', 'jordan.ellis@example.com', 'provider'], ['Riley Brooks', 'riley.brooks@example.com', 'coordinator']];
  for (const [name, email, accountType] of people) {
    const r = await call('POST', '/api/users', a.token, { name, email, password: 'DemoPass!2026', accountType, sendWelcomeEmail: false, ...(accountType === 'caregiver' ? { licenseLevel: 'cna' } : {}) });
    if (r.status >= 300) throw new Error(`${email}: ${JSON.stringify(r.body)}`);
  }
  env.settleUsers();
  const users = STORE.get('users'); users.forEach(u => { u.welcomeDone = true; }); STORE.set('users', users);
  const tasha = users.find(x => x.email === 'tasha.reed@example.com');
  STORE.set('welcome_packets', [{ id: 'wp-t', caregiver_id: tasha.id, status: 'submitted', submitted_at: new Date().toISOString(), data: {} }]);

  // API: each role's view.
  const codesFor = async (email) => { const l = await login(email, 'DemoPass!2026'); const r = await call('GET', '/api/onboarding/sops', l.token); return r.body.groups.map(g => g.code); };
  const cg = await codesFor('tasha.reed@example.com'); ok(cg.includes('PAY') && !cg.includes('ORD') && !cg.includes('INT'), `caregiver sees ${cg.join(',')}`);
  const np = await codesFor('jordan.ellis@example.com'); ok(np.includes('ORD') && np.includes('RX') && !np.includes('REC'), `provider sees ${np.join(',')}`);
  const co = await codesFor('riley.brooks@example.com'); ok(co.includes('REC') && co.includes('ORD') && co.includes('INT'), `coordinator sees ${co.join(',')}`);
  const adm = await call('GET', '/api/onboarding/admin/sops', a.token); ok(adm.body.canEdit && adm.body.collisions.length === 0, 'admin register, no procedure number used twice');
  ok(adm.body.codes.some(c => c.code === 'RCM'), 'RCM reserved in the index');

  const { browser, context, page } = await open({ width: 1280, height: 900 });
  await context.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
  await context.route(/^https:\/\//, route => { const f = localFor(route.request().url());
    if (f && fs.existsSync(f)) return route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream' });
    return route.abort(); });
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  const signIn = async (email, pw) => { await page.goto(BASE + '/login'); await page.fill('input[autocomplete=username]', email); await page.fill('input[type=password]', pw); await page.click('button[type=submit]'); await page.waitForTimeout(2500); };
  // Caregiver, on a phone.
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn('tasha.reed@example.com', 'DemoPass!2026');
  await page.goto(BASE + '/onboarding#library'); await page.waitForTimeout(3000);
  await page.click('[data-sops-tab]'); await page.waitForSelector('[data-sop-group]', { timeout: 15000 });
  const cgGroups = await page.$$eval('[data-sop-group]', els => els.map(e => e.getAttribute('data-sop-group')));
  ok(!cgGroups.includes('ORD') && cgGroups.includes('PAY'), `caregiver page shows ${cgGroups.join(',')}`);
  await page.screenshot({ path: path.join(OUT, '1_caregiver_sops.png'), fullPage: true });
  // Coordinator, desktop, with Show Every Role.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => localStorage.clear());
  await signIn('riley.brooks@example.com', 'DemoPass!2026');
  await page.goto(BASE + '/onboarding#library'); await page.waitForTimeout(3000);
  await page.click('[data-sops-tab]'); await page.waitForSelector('[data-sop-group]', { timeout: 15000 });
  await page.fill('[data-sops-by-code] input', 'ORD-03'); await page.waitForTimeout(400);
  const hits = await page.$$eval('[data-sop-group]', els => els.map(e => e.getAttribute('data-sop-group')));
  ok(hits.length === 1 && hits[0] === 'ORD', 'search ORD-03 narrows to ORD');
  await page.screenshot({ path: path.join(OUT, '2_coordinator_search.png'), fullPage: true });
  // Admin Hub.
  await page.evaluate(() => localStorage.clear());
  await signIn('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await page.goto(BASE + '/admin'); await page.waitForTimeout(3000);
  await page.locator('text=Policy & SOP Files').first().click(); await page.waitForSelector('[data-sop-index]', { timeout: 15000 });
  ok(!(await page.$('[data-sop-collisions]')), 'no collision warning once renumbered');
  await page.screenshot({ path: path.join(OUT, '3_admin_index.png'), fullPage: false });
  // Retarget REC-01 to caregivers through the screen.
  await page.click('[data-sop-doc="SOP_REC_01"] >> text=Edit');
  await page.check('[data-sop-form] label:has-text("Caregiver") input');
  await page.click('[data-sop-form] >> text=Save'); await page.waitForTimeout(1200);
  await page.locator('[data-sop-doc="SOP_REC_01"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, '4_admin_after_edit.png'), fullPage: false });
  const cg2 = await codesFor('tasha.reed@example.com'); ok(cg2.includes('REC'), 'after the edit the caregiver sees REC');
  ok(errs.length === 0, 'no page errors ' + errs.join(' | '));
  await browser.close();
  console.log('ALL OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
