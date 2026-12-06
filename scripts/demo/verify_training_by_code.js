// End-to-end check: a person's own training area, onboarding checklist and the
// staff Training Library all group by SOP code, narrowed to every role the
// person holds (owner, 2026-12-06). Boots the REAL app on an in-memory store
// with made-up people. TEST DATA ONLY.
// Run: node scripts/demo/verify_training_by_code.js <outDir>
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
  for (const email of ['morgan.hale@example.com', 'riley.brooks@example.com', 'tasha.reed@example.com']) {
    const put = await call('PUT', `/api/onboarding/admin/people/${idOf(email)}/inputs`, a.token, {});
    if (put.status >= 300) console.log('  inputs', email, put.status, JSON.stringify(put.body).slice(0, 200));
  }

  // API: the track and the library carry codes; roles are the union.
  const m = await login('morgan.hale@example.com', PW);
  const me = (await call('GET', '/api/onboarding/me', m.token)).body;
  const mods = me.track.modules;
  ok(Array.isArray(me.track.sopCodes) && me.track.sopCodes[0].code === 'ACC', 'the track carries the code list in register order');
  ok(mods.every(x => 'sopCode' in x), 'every training on her track carries its SOP code');
  const code = (id) => (mods.find(x => x.id === id) || {}).sopCode;
  ok(code('TRN-010') === 'ACC' && code('TRN-701') === 'ORD' && code('TRN-013') === 'SCH', `codes on the track (TRN-010 ${code('TRN-010')}, TRN-701 ${code('TRN-701')})`);
  const sops = (await call('GET', '/api/onboarding/sops', m.token)).body;
  ok(sops.types.join() === 'manager,coordinator', `SOPs read both roles (${sops.types})`);
  const sopCodes = sops.groups.map(g => g.code);
  ok(sopCodes.includes('ORD') && sopCodes.includes('PAY'), `manager + coordinator sees coordinator SOPs (ORD) and office SOPs (PAY): ${sopCodes.join(',')}`);
  const lib = (await call('GET', '/api/onboarding/library', m.token)).body;
  ok(lib.roleLabel === 'Manager and Care Coordinator', `library names both roles (${lib.roleLabel})`);
  const mine = lib.modules.filter(x => x.forMyRoles).map(x => x.id);
  ok(mine.includes('TRN-701') && mine.includes('TRN-601'), 'library "My Roles" holds coordinator and office trainings');
  ok(!mine.includes('TRN-501'), 'and not caregiver trainings');
  const cgLib = (await call('GET', '/api/onboarding/library', (await login('tasha.reed@example.com', PW)).token)).body;
  const cgMine = cgLib.modules.filter(x => x.forMyRoles).map(x => x.id);
  ok(cgMine.includes('TRN-501') && !cgMine.includes('TRN-701') && !cgMine.includes('TRN-601'), 'caregiver "My Roles" is caregiver trainings only');

  // Browser.
  const { browser, context, page } = await open({ width: 1280, height: 900 });
  await context.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
  await context.route(/^https:\/\//, route => { const f = localFor(route.request().url());
    if (f && fs.existsSync(f)) return route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream' });
    return route.abort(); });
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  const signIn = async (email, pw) => { await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} }).catch(() => {}); await page.goto(BASE + '/login'); await page.fill('input[autocomplete=username]', email); await page.fill('input[type=password]', pw); await page.click('button[type=submit]'); await page.waitForTimeout(2500); };

  // Caregiver on a phone: Training tab.
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn('tasha.reed@example.com', PW);
  await page.goto(BASE + '/onboarding#training'); await page.waitForSelector('[data-training-by-code]', { timeout: 15000 });
  const cgCodes = await page.$$eval('[data-training-code]', els => els.map(e => e.getAttribute('data-training-code')));
  ok(cgCodes.length > 0 && !cgCodes.includes('ORD'), `caregiver training grouped by code: ${cgCodes.join(',')}`);
  ok(!!(await page.$('[data-up-next]')), 'Up Next shows what to do first');
  await page.screenshot({ path: path.join(OUT, '01_caregiver_training_phone.png'), fullPage: true });
  // Up Next jumps to the training and opens its code.
  const first = await page.$eval('[data-up-next-row]', e => e.getAttribute('data-up-next-row'));
  await page.click('[data-up-next-row]'); await page.waitForTimeout(800);
  ok(!!(await page.$(`[data-module-card="${first}"]`)), `Up Next opens ${first} in its code`);
  // Library on a phone.
  await page.click('.bottom >> text=Library'); await page.waitForSelector('[data-staff-library] [data-library-code]', { timeout: 15000 });
  const cgLibCodes = await page.$$eval('[data-library-code]', els => els.map(e => e.getAttribute('data-library-code')));
  ok(!cgLibCodes.includes('ORD') && !cgLibCodes.includes('INT'), `caregiver library codes: ${cgLibCodes.join(',')}`);
  await page.screenshot({ path: path.join(OUT, '02_caregiver_library_phone.png'), fullPage: true });

  // Manager + coordinator on a laptop.
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn('morgan.hale@example.com', PW);
  // An office user lands in the office shell; her own onboarding is "My Onboarding".
  await page.goto(BASE + '/onboarding'); await page.waitForTimeout(2500);
  const myBtn = await page.$('nav >> text=My Onboarding');
  ok(!!myBtn, 'Morgan has My Onboarding in the office shell');
  if (myBtn) await myBtn.click();
  await page.waitForTimeout(1200);
  await page.click('.bottom >> text=Milestones'); await page.waitForTimeout(600);
  await page.click('.acc-h >> nth=0'); await page.waitForTimeout(600);
  let phaseRows = await page.$$('[data-phase-training]');
  if (!phaseRows.length) { const hs = await page.$$('.acc-h'); for (const h of hs.slice(1)) { await h.click(); await page.waitForTimeout(300); phaseRows = await page.$$('[data-phase-training]'); if (phaseRows.length) break; } }
  ok(phaseRows.length > 0, 'Milestones list each phase\'s trainings with their SOP code');
  await page.screenshot({ path: path.join(OUT, '03_milestones_trainings.png'), fullPage: true });
  if (phaseRows.length) {
    const id = await phaseRows[0].getAttribute('data-phase-training');
    await phaseRows[0].click(); await page.waitForTimeout(900);
    ok(!!(await page.$(`[data-training-by-code] [data-module-card="${id}"]`)), `tapping ${id} on Milestones opens it on Training`);
  }
  await page.screenshot({ path: path.join(OUT, '04_training_by_code.png'), fullPage: true });
  const mCodes = await page.$$eval('[data-training-code]', els => els.map(e => e.getAttribute('data-training-code')));
  ok(mCodes.includes('ORD') && mCodes.includes('ACC'), `Morgan's training codes include ORD and ACC: ${mCodes.join(',')}`);
  const order = mCodes.filter(c => c !== 'other');
  const reg = me.track.sopCodes.map(c => c.code);
  ok(order.every((c, i) => i === 0 || reg.indexOf(order[i - 1]) < reg.indexOf(c)), 'codes follow the register order');
  // Library: both roles, search, All of GFC.
  await page.click('.bottom >> text=Library'); await page.waitForSelector('[data-staff-library] [data-library-code]', { timeout: 15000 });
  const label = await page.$eval('[data-library-scope-label]', e => e.textContent);
  ok(/Manager and Care Coordinator/.test(label), `library header: ${label}`);
  await page.click('[data-library-code="ORD"] .acc-h'); await page.waitForTimeout(400);
  ok((await page.$$('[data-library-code="ORD"] [data-library-sop]')).length > 0 && (await page.$$('[data-library-code="ORD"] [data-library-module]')).length > 0, 'ORD holds its SOPs and its trainings together');
  await page.screenshot({ path: path.join(OUT, '05_library_by_code_mine.png'), fullPage: true });
  await page.fill('[data-staff-library] input', 'ORD-03'); await page.waitForTimeout(400);
  const hits = await page.$$eval('[data-library-code]', els => els.map(e => e.getAttribute('data-library-code')));
  ok(hits.includes('ORD') && !hits.includes('PAY'), `search ORD-03 narrows to ${hits.join(',')}`);
  await page.screenshot({ path: path.join(OUT, '06_library_search.png'), fullPage: false });
  await page.fill('[data-staff-library] input', '');
  await page.click('[data-library-scope] >> text=All of GFC'); await page.waitForTimeout(1200);
  const allCodes = await page.$$eval('[data-library-code]', els => els.map(e => e.getAttribute('data-library-code')));
  ok(allCodes.length > hits.length && allCodes.includes('HCS'), `All of GFC widens to ${allCodes.length} codes`);
  await page.screenshot({ path: path.join(OUT, '07_library_all_of_gfc.png'), fullPage: false });

  // Office: one person's Training tab follows the same codes.
  await signIn('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await page.goto(`${BASE}/onboarding?person=${encodeURIComponent(idOf('riley.brooks@example.com'))}`); await page.waitForTimeout(2500);
  await page.locator('.tabs button', { hasText: /^Training$/ }).first().click(); await page.waitForTimeout(800);
  ok(!!(await page.$('[data-training-by-code] [data-training-code="ORD"]')), 'office view of one person is grouped by the same codes');
  await page.screenshot({ path: path.join(OUT, '08_office_person_training.png'), fullPage: false });

  ok(errs.length === 0, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
