// End-to-end check + SOP screenshots for roles held together (owner,
// 2026-12-04): "billing and rn, coordinator and manager". A Super Admin ticks
// every role a person holds on Edit User; permissions and onboarding follow
// all of them. Boots the REAL app on an in-memory store with made-up people.
// TEST DATA ONLY. Run: node scripts/demo/verify_multiple_roles.js <outDir>
const fs = require('fs'); const path = require('path'); const assert = require('assert');
const env = require('./demo_env');
const OUT = process.argv[2] || path.join(__dirname, 'out', 'roles');
const BASE = env.BASE;
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
function localFor(url) {
  const u = new URL(url);
  const map = [
    [/react-dom@18[^/]*\/umd\/(.*)$/, m => path.join(PK, 'react-dom/umd', m[1])],
    [/react@18[^/]*\/umd\/(.*)$/, m => path.join(PK, 'react/umd', m[1])],
    [/@babel\/standalone@7[^/]*\/(.*)$/, m => path.join(PK, '@babel/standalone', m[1])],
    [/@tabler\/icons-webfont@[^/]+\/(.*)$/, m => path.join(PK, '@tabler/icons-webfont', m[1])]
  ];
  if (u.host === 'cdn.tailwindcss.com') return fs.existsSync(path.join(PK, 'tw3/tailwindcss.js')) ? path.join(PK, 'tw3/tailwindcss.js') : path.join(PK, '@tailwindcss/browser/dist/index.global.js');
  const bare = url.split('?')[0];
  for (const [re, f] of map) { const m = bare.match(re); if (m) return f(m); }
  return null;
}
let checks = 0; const ok = (cond, label) => { assert.ok(cond, label); checks++; console.log('  ok', label); };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { call, login, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const pw = 'DemoPass!2026';
  const mk = async (name, email, body) => {
    const r = await call('POST', '/api/users', a.token, Object.assign({ name, email, password: pw, sendWelcomeEmail: false }, body));
    return r;
  };

  console.log('API');
  let r = await mk('Avery Lane', 'avery.lane@example.com', { accountTypes: ['rn', 'billing'] });
  ok(r.status < 300, `RN + Billing created (${r.status})`);
  r = await mk('Morgan Hale', 'morgan.hale@example.com', { accountTypes: ['manager', 'coordinator'] });
  ok(r.status < 300, 'Manager + Care Coordinator created');
  r = await mk('Casey Moore', 'casey.moore@example.com', { accountTypes: ['manager'] });
  ok(r.status < 300, 'a plain manager still works');
  r = await mk('Blake Rowe', 'blake.rowe@example.com', { accountTypes: ['billing'] });
  ok(r.status < 300, 'Billing on its own');
  r = await mk('Tasha Reed', 'tasha.reed@example.com', { accountType: 'caregiver', licenseLevel: 'cna' });
  ok(r.status < 300, 'a single-role caregiver is unchanged');
  r = await mk('Bad Mix', 'bad.mix@example.com', { accountTypes: ['admin', 'rn'] });
  ok(r.status === 400 && r.body.code === 'ROLES_EXCLUSIVE', `Super Admin plus another role is refused by name (${r.body && r.body.error})`);
  r = await mk('Two Licences', 'two.lic@example.com', { accountTypes: ['rn', 'lcsw'] });
  ok(r.status === 400 && r.body.code === 'ROLES_ONE_LICENCE', 'two licences are refused');
  env.settleUsers();
  const users = STORE.get('users'); users.forEach(u => { u.welcomeDone = true; }); STORE.set('users', users);
  const rec = (email) => STORE.get('users').find(u => u.email === email);
  const avery = rec('avery.lane@example.com'), morgan = rec('morgan.hale@example.com');
  ok(avery.accountType === 'rn' && avery.additionalAccountTypes.join() === 'billing' && avery.clinicalRole === 'rn', 'Avery is stored as RN with Billing added');
  ok(morgan.accountType === 'manager' && morgan.additionalAccountTypes.join() === 'coordinator' && morgan.clinicalRole === 'coordinator' && morgan.managerClinicalAccess === 'edit', 'Morgan is the manager who edits charts');

  const list = await call('GET', '/api/users', a.token);
  const row = (email) => list.body.find(u => u.email === email);
  ok(row('avery.lane@example.com').accountTypeLabel === 'RN + Billing', 'the user list labels Avery "RN + Billing"');
  ok(row('morgan.hale@example.com').accountTypeLabel === 'Manager + Care Coordinator', 'and Morgan "Manager + Care Coordinator"');

  const av = await login('avery.lane@example.com', pw);
  const avUser = av.user || av;
  console.log('    Avery lands on:', avUser.landing);
  ok(avUser.accountTypeLabel === 'RN + Billing' && avUser.landing !== '/clinical', 'someone with two roles is not sent to one role\'s page');
  const areas = (avUser.hubAreas || []).map(x => x.id);
  ok(areas.includes('clinical') && areas.includes('billing'), `the hub offers both the clinical and the billing areas (${areas})`);
  const st = await call('GET', '/api/clinical/status', av.token);
  ok(st.status === 200, 'Avery reaches the clinical workspace as an RN');

  // Onboarding follows every role held.
  const modsFor = async (email) => {
    const id = rec(email).id;
    await call('PUT', `/api/onboarding/admin/people/${id}/inputs`, a.token, email === 'avery.lane@example.com' ? { serviceLines: ['PRIVATE_PAY'], credentials: ['RN'] } : {});
    const l = await login(email, pw);
    const me = await call('GET', '/api/onboarding/me', l.token);
    return ((me.body && me.body.track && me.body.track.modules) || []).map(m => m.id);
  };
  const mMorgan = await modsFor('morgan.hale@example.com'); const mCasey = await modsFor('casey.moore@example.com');
  ok(mMorgan.includes('TRN-701') && mMorgan.includes('TRN-601'), 'Manager + Care Coordinator gets the office modules and the coordinator modules');
  ok(!mCasey.includes('TRN-701') && mCasey.includes('TRN-601'), 'a plain manager does not get the coordinator modules');
  const mAvery = await modsFor('avery.lane@example.com');
  ok(mAvery.includes('TRN-201'), 'RN + Billing keeps the RN modules');

  // Unticking in the form removes the second role.
  r = await call('PUT', `/api/users/${avery.id}`, a.token, { name: 'Avery Lane', email: 'avery.lane@example.com', accountTypes: ['rn'], accountType: 'rn' });
  ok(r.status < 300 && (rec('avery.lane@example.com').additionalAccountTypes || []).length === 0, 'unticking Billing removes it');
  r = await call('PUT', `/api/users/${avery.id}`, a.token, { name: 'Avery Lane', email: 'avery.lane@example.com', accountTypes: ['rn', 'billing'], accountType: 'rn' });
  ok(rec('avery.lane@example.com').additionalAccountTypes.join() === 'billing', 'and ticking it again puts it back');
  // A manager cannot give anyone a second role.
  const cm = await login('casey.moore@example.com', pw);
  r = await call('POST', '/api/users', cm.token, { name: 'X Y', email: 'x.y@example.com', password: pw, accountTypes: ['caregiver', 'billing'], sendWelcomeEmail: false });
  ok(r.status === 403 || r.status === 400, `a manager cannot set more than one role (${r.status})`);
  const log = JSON.stringify(STORE.get('activity_log') || []);
  ok(/rn.*billing|billing.*rn/i.test(log), 'role changes are in the activity log');

  console.log('BROWSER');
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 1280, height: 1000 } });
  await ctx.route(/^https?:\/\/(?!localhost)/, rt => {
    const url = rt.request().url();
    if (url.includes('fonts.g')) return rt.fulfill({ status: 200, body: '', contentType: 'text/css' });
    const f = localFor(url);
    if (!f || !fs.existsSync(f)) return rt.abort();
    rt.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
  });
  await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto(BASE + '/login'); await p.fill('input[autocomplete=username]', 'admin@godwinsfamilycarellc.com'); await p.fill('input[type=password]', 'gfcforever2026'); await p.click('button[type=submit]'); await p.waitForTimeout(2500);

  // 1. The user list shows the joined role labels.
  await p.goto(BASE + '/admin?view=users'); await p.waitForTimeout(3500);
  const badge = p.locator('span', { hasText: 'RN + Billing' }).first();
  ok(await badge.count() === 1, 'the user list shows "RN + Billing"');
  const listRow = p.locator('div', { has: p.locator('span', { hasText: 'RN + Billing' }) }).filter({ hasText: 'Avery Lane' }).last();
  await listRow.scrollIntoViewIfNeeded(); await p.waitForTimeout(500);
  await listRow.screenshot({ path: path.join(OUT, 'roles-01-list-label.png') }); console.log('SHOT 01');

  // 2. Avery's form: RN and Billing ticked.
  await p.goto(BASE + '/admin?view=users&person=' + avery.id); await p.waitForTimeout(3500);
  const box = p.locator('#sr-roles');
  ok(await box.count() === 1, 'Edit User shows the role checkboxes');
  const ticked = async () => box.locator('label').evaluateAll(ls => ls.filter(l => l.querySelector('input').checked).map(l => l.textContent.trim()));
  ok(JSON.stringify(await ticked()) === JSON.stringify(['RN', 'Billing']), `Avery's form has RN and Billing ticked (${await ticked()})`);
  const section = p.locator('div', { has: p.locator('#sr-roles') }).last();
  await section.scrollIntoViewIfNeeded(); await p.waitForTimeout(400);
  await section.screenshot({ path: path.join(OUT, 'roles-02-rn-billing.png') }); console.log('SHOT 02');

  // 3. Ticking Super Admin clears the rest; ticking LCSW replaces RN.
  await box.locator('label', { hasText: 'LCSW' }).first().click(); await p.waitForTimeout(300);
  const afterLcsw = await ticked();
  ok(!afterLcsw.includes('RN') && afterLcsw.some(t => /LCSW/.test(t)) && afterLcsw.includes('Billing'), `a second licence replaces the first (${afterLcsw})`);
  await box.locator('label', { hasText: 'Super Admin' }).first().click(); await p.waitForTimeout(300);
  ok(JSON.stringify(await ticked()) === JSON.stringify(['Super Admin']), 'Super Admin stands alone');

  // 4. Morgan: Manager and Care Coordinator ticked, no chart-editing dropdown.
  await p.goto(BASE + '/admin?view=users&person=' + morgan.id); await p.waitForTimeout(3500);
  const mt = await p.locator('#sr-roles label').evaluateAll(ls => ls.filter(l => l.querySelector('input').checked).map(l => l.textContent.trim()));
  ok(JSON.stringify(mt) === JSON.stringify(['Manager', 'Care Coordinator']), `Morgan's form has Manager and Care Coordinator ticked (${mt})`);
  ok(await p.locator('text=Clinical Workspace access').count() === 0, 'with no separate chart-editing setting');
  const msec = p.locator('div', { has: p.locator('#sr-roles') }).last();
  await msec.scrollIntoViewIfNeeded(); await msec.screenshot({ path: path.join(OUT, 'roles-03-manager-coordinator.png') }); console.log('SHOT 03');

  // 5. Untick Care Coordinator: the manager's View only / No access setting comes back. Save.
  await p.locator('#sr-roles label', { hasText: 'Care Coordinator' }).first().click(); await p.waitForTimeout(400);
  ok(await p.locator('text=Clinical Workspace access').count() === 1, 'a plain manager gets the View only / No access setting');
  const opts = await p.locator('select:near(:text("Clinical Workspace access"))').first().locator('option').allTextContents();
  ok(!opts.includes('View and edit charts'), `chart editing is no longer a manager option (${opts})`);
  const cws = p.locator('#sr-credentials');
  await cws.scrollIntoViewIfNeeded(); await cws.screenshot({ path: path.join(OUT, 'roles-04-manager-only-access.png') }); console.log('SHOT 04');
  await p.locator('#sr-roles label', { hasText: 'Care Coordinator' }).first().click(); await p.waitForTimeout(300);

  // 6. A new staff member with RN + Billing, through the form, saved.
  await p.goto(BASE + '/admin?view=users'); await p.waitForTimeout(3000);
  await p.locator('button', { hasText: /Add (User|Staff)/ }).first().click(); await p.waitForTimeout(1200);
  await p.locator('label:has-text("Name *") + input, label:has-text("Name *") ~ input').first().fill('Jamie Fox');
  await p.locator('input[type=email]').first().fill('jamie.fox@example.com');
  const pwBox = p.locator('input[type=password]'); if (await pwBox.count()) await pwBox.first().fill(pw);
  await p.locator('#sr-roles label', { hasText: 'RN' }).first().click();
  await p.locator('#sr-roles label', { hasText: 'Billing' }).first().click(); await p.waitForTimeout(300);
  const nsec = p.locator('div', { has: p.locator('#sr-roles') }).last();
  await nsec.scrollIntoViewIfNeeded(); await nsec.screenshot({ path: path.join(OUT, 'roles-05-new-user.png') }); console.log('SHOT 05');
  await p.locator('form button[type=submit]').last().click(); await p.waitForTimeout(3000);
  if (!rec('jamie.fox@example.com')) { await p.screenshot({ path: path.join(OUT, 'debug-save.png'), fullPage: true }); console.log('  msg:', await p.locator('text=/Error|required|Please/i').allTextContents()); }
  const jamie = rec('jamie.fox@example.com');
  ok(jamie && jamie.accountType === 'rn' && (jamie.additionalAccountTypes || []).join() === 'billing', `the form saved Jamie as RN + Billing (${jamie && jamie.accountType} ${jamie && jamie.additionalAccountTypes})`);
  ok(errs.length === 0, `no page errors (${errs.join('; ')})`);
  await browser.close();
  console.log(`\n${checks} checks passed`);
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
