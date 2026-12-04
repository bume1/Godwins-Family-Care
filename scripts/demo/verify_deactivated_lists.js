// End-to-end check + screenshots: deactivated patients, clients and staff are
// hidden from every non-admin view; the Super Admin sees them in a collapsed
// "Deactivated" list at the bottom of each list (owner, 2026-12-03).
// Boots the REAL app on an in-memory store with made-up people. TEST DATA ONLY.
// Run: CDN_PKGS=/path/with/node_modules node scripts/demo/verify_deactivated_lists.js <outDir>
const fs = require('fs'); const path = require('path');
const env = require('./demo_env');
const OUT = process.argv[2] || path.join(__dirname, 'out');
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');

function localFor(url) {
  const u = new URL(url);
  const map = [
    [/react-dom@18\/umd\/(.*)$/, m => path.join(PK, 'react-dom/umd', m[1])],
    [/react@18\/umd\/(.*)$/, m => path.join(PK, 'react/umd', m[1])],
    [/@babel\/standalone@7\/(.*)$/, m => path.join(PK, '@babel/standalone', m[1])],
    [/@tabler\/icons-webfont@[^/]+\/(.*)$/, m => path.join(PK, '@tabler/icons-webfont', m[1])]
  ];
  if (u.host === 'cdn.tailwindcss.com') return path.join(PK, '@tailwindcss/browser/dist/index.global.js');
  const bare = url.split('?')[0];
  for (const [re, f] of map) { const m = bare.match(re); if (m) return f(m); }
  return null;
}
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const PW = 'DemoPass!2026';
  const staff = [
    ['Jordan Ellis', 'jordan.ellis@example.com', 'provider', true],
    ['Riley Brooks', 'riley.brooks@example.com', 'manager', true],
    ['Tasha Reed', 'tasha.reed@example.com', 'caregiver', true],
    ['Casey Ward', 'casey.ward@example.com', 'coordinator', true],
    ['Sam Porter', 'sam.porter@example.com', 'rn', false],
    ['Morgan Hale', 'morgan.hale@example.com', 'caregiver', false]
  ];
  for (const [name, email, accountType] of staff) {
    const r = await call('POST', '/api/users', a.token, { name, email, password: PW, accountType, sendWelcomeEmail: false,
      ...(accountType === 'caregiver' ? { licenseLevel: 'cna' } : {}) });
    if (r.status >= 300) throw new Error(`${email}: ${JSON.stringify(r.body)}`);
  }
  const clients = [
    ['Pat Sample', 'pat.sample@example.com', 'IHPC', true],
    ['Lee Sample', 'lee.sample@example.com', 'IHPC', false],
    ['Kim Sample', 'kim.sample@example.com', 'PHC', true],
    ['Dana Sample', 'dana.sample@example.com', 'PHC', false]
  ];
  for (const [name, email] of clients) {
    const r = await call('POST', '/api/users', a.token, { name, email, password: PW, role: 'client', practiceName: name, sendWelcomeEmail: false });
    if (r.status >= 300) throw new Error(`${email}: ${JSON.stringify(r.body)}`);
  }
  const fam = await call('POST', '/api/users', a.token, { name: 'Chris Sample', email: 'chris.sample@example.com', password: PW, accountType: 'family', sendWelcomeEmail: false });
  if (fam.status >= 300) throw new Error('family: ' + JSON.stringify(fam.body));
  env.settleUsers();
  let users = STORE.get('users');
  const by = (e) => users.find(u => u.email === e);
  const jordan = by('jordan.ellis@example.com'); const sam = by('sam.porter@example.com');
  for (const [, email, line] of clients) {
    const c = by(email); c.serviceLine = line; c.enrollmentStatus = 'enrolled'; c.submittedAt = new Date().toISOString();
    c.careTeam = { assignedFNPs: [jordan.id], primaryCaregiver: by('tasha.reed@example.com').id };
  }
  // Pat's care team still names the deactivated RN, to check the picker.
  by('pat.sample@example.com').careTeam.assignedFNPs = [jordan.id, sam.id];
  for (const u of users) u.welcomeDone = true;
  STORE.set('users', users);

  // Deactivate through the real route, the way the office does it.
  for (const e of ['sam.porter@example.com', 'morgan.hale@example.com', 'lee.sample@example.com', 'dana.sample@example.com', 'chris.sample@example.com']) {
    const r = await call('PUT', `/api/users/${by(e).id}`, a.token, { accountStatus: 'inactive' });
    if (r.status >= 300) throw new Error(`deactivate ${e}: ${JSON.stringify(r.body)}`);
  }
  users = STORE.get('users');

  const problems = [];
  const expect = (cond, msg) => { if (!cond) { problems.push(msg); console.log('FAIL', msg); } else console.log('OK', msg); };

  // ---- API checks ----
  const riley = await login('riley.brooks@example.com', PW);
  const jl = await login('jordan.ellis@example.com', PW);
  const names = (list) => (list || []).map(x => x.name);
  const au = await call('GET', '/api/users', a.token);
  expect(names(au.body).includes('Sam Porter'), 'Super Admin: user list includes the deactivated RN (page lists them apart)');
  const ru = await call('GET', '/api/users', riley.token);
  expect(ru.status === 200 && names(ru.body).includes('Morgan Hale'), 'Manager: user list includes deactivated people (page lists them apart)');
  const casey = await login('casey.ward@example.com', PW);
  const cu = await call('GET', '/api/users', casey.token);
  expect(cu.status === 200 && !names(cu.body).some(n => ['Sam Porter', 'Morgan Hale', 'Lee Sample', 'Dana Sample', 'Chris Sample'].includes(n)), 'Care coordinator: user list has no deactivated people');
  const ce = await call('GET', '/api/gfc/admin/enrollment/list', casey.token);
  expect(ce.status !== 200 || (!names(ce.body.clients).includes('Dana Sample') && ce.body.deactivated === undefined), 'Care coordinator: client list has no deactivated clients');
  const ap = await call('GET', '/api/clinical/patients', a.token);
  expect(names(ap.body.patients).includes('Pat Sample') && !names(ap.body.patients).includes('Lee Sample'), 'Super Admin: working patient list leaves Lee out');
  expect(names(ap.body.deactivatedPatients).includes('Lee Sample'), 'Super Admin: Lee is in deactivatedPatients');
  const jp = await call('GET', '/api/clinical/patients', jl.token);
  expect(names(jp.body.patients).join() === 'Pat Sample' && jp.body.deactivatedPatients === undefined, 'Provider: sees Pat only, no deactivated list');
  const jpq = await call('GET', '/api/clinical/patients?q=lee', jl.token);
  expect((jpq.body.patients || []).length === 0, 'Provider: searching "lee" finds nothing');
  const ae = await call('GET', '/api/gfc/admin/enrollment/list', a.token);
  expect(!names(ae.body.clients).includes('Dana Sample') && names(ae.body.deactivated).includes('Dana Sample'), 'Super Admin: client list moves Dana to deactivated');
  expect(ae.body.counts.all === 2, 'Super Admin: chip counts leave deactivated clients out');
  const re = await call('GET', '/api/gfc/admin/enrollment/list', riley.token);
  expect(re.status === 200 && !names(re.body.clients).includes('Dana Sample') && names(re.body.deactivated).includes('Dana Sample'), 'Manager: client list moves Dana to deactivated');
  const morgan = by('morgan.hale@example.com');
  const r1 = await call('PUT', `/api/users/${morgan.id}`, riley.token, { accountStatus: 'active' });
  const r2 = await call('PUT', `/api/users/${morgan.id}`, riley.token, { accountStatus: 'inactive' });
  expect(r1.status === 200 && r2.status === 200, 'Manager can reactivate (and deactivate again) a caregiver');
  // Pickers and search
  const gone = ['Sam Porter', 'Morgan Hale', 'Lee Sample', 'Dana Sample', 'Chris Sample'];
  const none = (list) => !names(list).some(n => gone.includes(n));
  const mc = await call('GET', '/api/messaging/clients', riley.token);
  expect(mc.status === 200 && names(mc.body.clients).includes('Pat Sample') && none(mc.body.clients), 'Messaging client picker leaves deactivated clients out');
  const sc = await call('GET', '/api/scheduling/caregivers', a.token);
  expect(sc.status === 200 && names(sc.body.caregivers).includes('Tasha Reed') && none(sc.body.caregivers) && none(sc.body.clients), 'Scheduling caregiver and client pickers leave deactivated people out (Super Admin too)');
  const tm = await call('GET', '/api/team-members', a.token);
  expect(tm.status === 200 && none(Array.isArray(tm.body) ? tm.body : tm.body.members || []), 'Task assignee list leaves deactivated people out');
  const es = await call('GET', '/api/clinical/emergency-access/search?q=sample', jl.token);
  expect(es.status === 200 && !names(es.body.patients).includes('Lee Sample'), 'Emergency access search never finds a deactivated patient');
  const ad = await call('GET', `/api/clinical/patients/${by('lee.sample@example.com').id}/checklist`, a.token);
  expect(ad.status !== 403, 'Super Admin can still open a deactivated patient');

  // ---- Screens ----
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  let ctx = null; let pg = null;
  const fresh = async () => {
    if (ctx) await ctx.close();
    ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2 });
    await ctx.route(/^https:\/\//, async route => {
      const url = route.request().url();
      if (/fonts\.(googleapis|gstatic)\.com/.test(url)) return route.fulfill({ status: 200, body: '', contentType: 'text/css' });
      const f = localFor(url);
      if (!f || !fs.existsSync(f)) return route.abort();
      route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
    });
    await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    await ctx.route(/\/api\/clinical\/(appointments|providers|my-day)/, r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ appointments: [], providers: [] }) }));
    pg = await ctx.newPage();
    pg.on('pageerror', e => { problems.push('PAGEERR ' + e.message); console.log('PAGEERR', e.message); });
  };
  const shot = async (name, full) => { await pg.waitForTimeout(900); await pg.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: !!full }); console.log('SHOT', name); };
  const signIn = async (email, pw) => {
    await fresh();
    await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', email); await pg.fill('input[type=password]', pw); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  };
  const text = async () => pg.locator('body').innerText();

  // Super Admin
  await signIn('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await pg.goto(BASE + '/admin?view=users');
  await pg.waitForSelector('[data-testid=deactivated-users]', { timeout: 10000 }).catch(() => {});
  const t1 = await text();
  expect(/Deactivated staff \(2\)/i.test(t1), 'Super Admin user list shows "Deactivated staff (2)"');
  expect(!/Sam Porter/.test(t1), 'deactivated staff are collapsed by default');
  await shot('01_admin_users_collapsed', true);
  await pg.click('[data-testid=deactivated-users] button'); await pg.waitForTimeout(500);
  expect(/Sam Porter/.test(await text()), 'expanding shows the deactivated staff');
  await shot('02_admin_users_expanded', true);

  await pg.goto(BASE + '/clients'); await pg.waitForTimeout(3000);
  expect(/Deactivated clients \(2\)/.test(await text()), 'Super Admin client list shows "Deactivated clients (2)"');
  await pg.click('[data-testid=deactivated-clients] button'); await pg.waitForTimeout(500);
  await shot('03_admin_clients_expanded', true);

  // Pat's care team: Sam (deactivated) still holds an FNP slot, so he shows
  // marked; Morgan (deactivated caregiver) is not offered.
  await pg.goto(BASE + '/clients?client=' + by('pat.sample@example.com').id); await pg.waitForTimeout(3500);
  const opts = await pg.locator('select option').allInnerTexts();
  expect(opts.includes('Sam Porter (deactivated)'), 'care team picker marks the deactivated RN still on the team');
  expect(!opts.some(o => /Morgan Hale/.test(o)), 'care team picker does not offer the deactivated caregiver');
  const ct = pg.locator('text=Assigned FNPs').first();
  if (await ct.count()) { await ct.scrollIntoViewIfNeeded(); await shot('03b_admin_care_team_picker'); }
  await pg.goto(BASE + '/clients?tab=family'); await pg.waitForTimeout(2500);
  expect((await pg.locator('[data-testid=deactivated-family]').count()) === 1, 'Family & Contacts tab lists the deactivated contact apart');
  await pg.click('[data-testid=deactivated-family] button'); await pg.waitForTimeout(400);
  await shot('03c_admin_family_expanded', true);

  await pg.goto(BASE + '/clinical#charts'); await pg.waitForTimeout(3500);
  const pt = await pg.locator('text=Patients').first(); if (await pt.count()) { try { await pt.click(); } catch (_) {} }
  await pg.waitForTimeout(1500);
  const dp = pg.locator('[data-testid=deactivated-patients] button');
  expect(await dp.count() === 1, 'Super Admin clinical Patients page shows the Deactivated patients section');
  if (await dp.count()) { await dp.click(); await pg.waitForTimeout(500); }
  await shot('04_admin_patients_expanded', true);

  // Manager
  await signIn('riley.brooks@example.com', PW);
  await pg.goto(BASE + '/admin?view=users'); await pg.waitForTimeout(3000);
  await pg.waitForSelector('[data-testid=deactivated-users]', { timeout: 10000 }).catch(() => {});
  const t5 = await text();
  expect(/Deactivated staff \(1\)/.test(t5) && !/Morgan Hale/.test(t5), 'Manager user list shows "Deactivated staff (1)", collapsed');
  await pg.click('[data-testid=deactivated-users] button'); await pg.waitForTimeout(500);
  expect(/Morgan Hale/.test(await text()), 'Manager can expand Deactivated staff');
  await shot('05_manager_users', true);
  await pg.goto(BASE + '/clients'); await pg.waitForTimeout(3000);
  const t6 = await text();
  expect(/Deactivated clients \(2\)/.test(t6) && !/Dana Sample/.test(t6), 'Manager client list shows "Deactivated clients (2)", collapsed');
  await pg.click('[data-testid=deactivated-clients] button'); await pg.waitForTimeout(500);
  await shot('06_manager_clients', true);

  await pg.goto(BASE + '/clients?tab=family'); await pg.waitForTimeout(2500);
  expect((await pg.locator('[data-testid=deactivated-family]').count()) === 1, 'Manager family list lists the deactivated contact apart');

  // Care coordinator
  await signIn('casey.ward@example.com', PW);
  await pg.goto(BASE + '/clients'); await pg.waitForTimeout(3000);
  const t8 = await text();
  expect(!/Deactivated/.test(t8) && !/Dana Sample|Lee Sample/.test(t8), 'Care coordinator client list has no deactivated section or names');
  await shot('08_coordinator_clients', true);

  // Provider
  await signIn('jordan.ellis@example.com', PW);
  await pg.goto(BASE + '/clinical#charts'); await pg.waitForTimeout(3500);
  const pt2 = await pg.locator('text=Patients').first(); if (await pt2.count()) { try { await pt2.click(); } catch (_) {} }
  await pg.waitForTimeout(1500);
  const t7 = await text();
  expect(!/Lee Sample/.test(t7) && !/Deactivated patients/.test(t7), 'Provider Patients page hides Lee and has no deactivated section');
  await shot('07_provider_patients', true);

  await browser.close();
  console.log(problems.length ? `\n${problems.length} PROBLEM(S)` : '\nALL CHECKS PASSED');
  process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
