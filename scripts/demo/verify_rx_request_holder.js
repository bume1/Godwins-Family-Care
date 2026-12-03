// End-to-end check + SOP screenshots: the coordinator refill REQUEST form
// (2026-12-03). With no iPrescribe licence holder set, a requester is told
// that, never that THEIR prescriber credential is missing (a coordinator has
// none and needs none). With a holder set, the request is written under them.
// Boots the REAL app on an in-memory store with made-up people. TEST DATA ONLY.
// Run: CDN_PKGS=/path/with/node_modules node scripts/demo/verify_rx_request_holder.js <outDir>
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
  const mk = async (body) => { const r = await call('POST', '/api/users', a.token, { password: 'DemoPass!2026', sendWelcomeEmail: false, ...body }); if (r.status >= 300) throw new Error(JSON.stringify(r.body)); };
  await mk({ name: 'Jordan Ellis', email: 'jordan.ellis@example.com', accountType: 'provider' });
  await mk({ name: 'Riley Brooks', email: 'riley.brooks@example.com', accountType: 'coordinator' });
  await mk({ name: 'Pat Sample', email: 'pat.sample@example.com', role: 'client', practiceName: 'Pat Sample' });
  env.settleUsers();
  const users = STORE.get('users');
  const jordan = users.find(x => x.email === 'jordan.ellis@example.com');
  const riley = users.find(x => x.email === 'riley.brooks@example.com');
  const pat = users.find(x => x.email === 'pat.sample@example.com');
  for (const u of [jordan, riley]) u.welcomeDone = true;
  jordan.prescriberCredential = 'NP'; jordan.npi = '1234567893';
  pat.enrollmentStatus = 'enrolled'; pat.serviceLine = 'IHPC'; pat.intake = { dob: '1948-04-12' };
  pat.careTeam = { assignedFNPs: [jordan.id], careCoordinators: [riley.id] };
  STORE.set('users', users);
  const sentAt = new Date(Date.now() - 3 * 3600000).toISOString();
  STORE.set('prescriptions', [{
    id: 'rx-demo-1', clientId: pat.id, encounterUuid: null, kind: 'refill', date: sentAt.slice(0, 10), createdAt: sentAt,
    drug: 'Lisinopril', strength: '10 mg', dosageForm: 'tablet', dose: '1 tablet', route: 'oral', frequency: 'once daily',
    quantity: 90, quantityUnit: 'tablet', daysSupply: 90, refills: 1, substitutionAllowed: true, schedule: 'non_controlled',
    pharmacy: { name: 'Sample Pharmacy', address: '100 Main St, Atlanta GA', phone: '4045550100', fax: null },
    prescriber: { id: jordan.id, name: 'Jordan Ellis', npi: '1234567893' }, enteredBy: { id: jordan.id, name: 'Jordan Ellis' },
    entryMode: 'prescribe', transmission: 'sent', sentAt, sentBy: { id: jordan.id, name: 'Jordan Ellis' },
    transmissionHistory: [{ status: 'sent', at: sentAt, by: { id: jordan.id, name: 'Jordan Ellis' } }]
  }]);

  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const problems = [];
  let ctx = null; let pg = null;
  const fresh = async (w = 1280, h = 900) => {
    if (ctx) await ctx.close();
    ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
    await ctx.route(/^https:\/\//, async route => {
      const url = route.request().url();
      if (/fonts\.(googleapis|gstatic)\.com/.test(url)) return route.fulfill({ status: 200, body: '', contentType: 'text/css' });
      // Tailwind's Play CDN is not on npm. With TW_CSS set (a stylesheet
      // compiled by the tailwindcss v3 CLI from this page and its config), the
      // script is answered with a stub that installs that stylesheet.
      if (process.env.TW_CSS && new URL(url).host === 'cdn.tailwindcss.com') {
        const css = fs.readFileSync(process.env.TW_CSS, 'utf8');
        const js = `window.tailwind={config:{}};(function(){var s=document.createElement('style');s.setAttribute('data-tw','1');s.textContent=${JSON.stringify('/* --tw- */' + css)};document.head.appendChild(s);})();`;
        return route.fulfill({ status: 200, body: js, contentType: 'application/javascript' });
      }
      const f = localFor(url);
      if (!f || !fs.existsSync(f)) return route.abort();
      route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
    });
    await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    pg = await ctx.newPage();
    pg.on('pageerror', e => { problems.push('PAGEERR ' + e.message); console.log('PAGEERR', e.message); });
    pg.on('dialog', d => d.accept());
  };
  // The demo has no OpenEMR, so hide its setup banner; it is not part of this workflow.
  const hideSetupBanner = () => pg.evaluate(() => { for (const b of document.querySelectorAll('b')) if (/^OpenEMR is not configured/.test(b.textContent)) { const w = b.closest('div.bg-amber-50'); if (w) w.style.display = 'none'; } });
  const shot = async (name, loc) => { await pg.waitForTimeout(700); await hideSetupBanner(); await (loc || pg).screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  const signIn = async (email, w, h) => {
    await fresh(w, h);
    await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', email); await pg.fill('input[type=password]', 'DemoPass!2026'); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  };
  const seen = async (t) => pg.locator(`text=${t}`).first().waitFor({ timeout: 15000 }).then(() => true, () => false);
  const expect = (cond, msg) => { if (!cond) { problems.push(msg); console.log('FAIL', msg); } else console.log('OK', msg); };
  const openInbox = async () => { await pg.goto(BASE + '/clinical#inbox'); await pg.waitForTimeout(3500); };
  const row = (kindText) => pg.locator('div.card >> div', { hasText: kindText }).filter({ has: pg.locator('button') }).last();
  const rx = () => STORE.get('prescriptions')[0];

  const openMeds = async () => {
    await signIn('riley.brooks@example.com', 1440, 1100);
    await pg.goto(BASE + '/clinical'); await pg.waitForTimeout(3000);
    await pg.locator('button:visible:has-text("Patients"), a:visible:has-text("Patients")').first().click(); await pg.waitForTimeout(1500);
    await pg.locator('text=Pat Sample').first().click(); await pg.waitForTimeout(3000);
    await pg.locator('.tabbtn:text-is("Medications")').first().click(); await pg.waitForTimeout(2500);
    await pg.locator('button:text-is("+ Refill Request")').first().click(); await pg.waitForTimeout(1000);
  };
  const card = () => pg.locator('div.card', { has: pg.locator('button:text-is("Send Request")') }).last();
  // A. No licence holder: the form names the missing setting, not the coordinator's credential.
  await openMeds();
  expect(await seen('No prescriber is set for iPrescribe yet'), 'no holder: says no prescriber is set');
  expect(!(await pg.locator('text=Your prescriber credential').count()), 'no holder: no "your credential" message to a coordinator');
  expect(await pg.locator('button:text-is("Send Request")').first().isDisabled(), 'no holder: Send Request disabled');
  await shot('R0_no_holder', card());
  // B. Holder set: the request goes to Jordan.
  STORE.set('clinical_settings', { ...(STORE.get('clinical_settings') || {}), iprescribeLicenseHolderId: jordan.id });
  { const us = STORE.get('users'); us.find(x => x.id === jordan.id).protocolNumber = '000000'; STORE.set('users', us); env.settleUsers && env.settleUsers(); }
  await openMeds();
  expect(await seen('Written under'), 'holder: Written under shown');
  expect(!(await pg.locator('text=No prescriber is set for iPrescribe yet').count()), 'holder: no missing-setting message');
  const fill = async (ph, v) => pg.locator(`input[placeholder="${ph}"]`).first().fill(v);
  const c = card();
  await c.locator('select').first().selectOption('refill');
  await fill('Metformin','Lisinopril'); await fill('500 mg','10 mg'); await fill('1 tablet','1 tablet'); await fill('twice daily','once daily');
  const fieldInput = (label) => c.locator('label', { hasText: new RegExp('^' + label + '$', 'i') }).locator('xpath=..').locator('input,select').first();
  await c.locator('select').nth(1).selectOption({ index: 1 }).catch(()=>{});
  const inputs = c.locator('input[inputmode=numeric]');
  await inputs.nth(0).fill('90'); await inputs.nth(1).fill('90'); await inputs.nth(2).fill('1');
  for (const s of await c.locator('select').all()) {
    const opts = await s.locator('option').allTextContents();
    if (opts.some(o => /not a controlled|non.controlled/i.test(o))) { const v = await s.locator('option', { hasText: /not a controlled|non.controlled/i }).first().getAttribute('value'); await s.selectOption(v); }
    if (opts.includes('tablet') && (await s.inputValue()) === '') await s.selectOption('tablet');
  }
  await pg.waitForTimeout(500);
  expect(!(await pg.locator('button:text-is("Send Request")').first().isDisabled()), 'holder: Send Request enabled once filled');
  await shot('R1_refill_request', c);
  const before = (STORE.get('prescriptions') || []).length;
  await pg.locator('button:text-is("Send Request")').first().click(); await pg.waitForTimeout(2500);
  const rows = STORE.get('prescriptions') || [];
  const mine = rows[rows.length - 1];
  expect(rows.length === before + 1 && mine.entryMode === 'request', 'request stored as a request (' + (mine && mine.entryMode) + ')');
  expect(mine && mine.prescriber && mine.prescriber.id === jordan.id, 'written under the licence holder');
  await shot('R2_after_send');
  console.log(problems.length ? 'PROBLEMS ' + JSON.stringify(problems) : 'ALL CHECKS PASSED');
  await browser.close(); process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
