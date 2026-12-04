// End-to-end check + SOP screenshots: writing and signing a care plan
// (SOP-CPL-02, 2026-12-04). An RN writes and signs a home care plan from a
// pathway; the client co-sign is then waiting. An LMSW writes a clinical
// (IHPC) plan; it waits on a provider, who co-signs it. A new version is
// started from "Write Version 2".
// Boots the REAL app on an in-memory store with made-up people. TEST DATA ONLY.
// Run: CDN_PKGS=/path/with/node_modules node scripts/demo/sop_care_plan_authoring.js <outDir>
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
  const problems = [];
  const expect = (cond, msg) => { if (!cond) { problems.push(msg); console.log('FAIL', msg); } else console.log('OK', msg); };
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const mk = async (body) => { const r = await call('POST', '/api/users', a.token, { password: 'DemoPass!2026', sendWelcomeEmail: false, ...body }); if (r.status >= 300) throw new Error(JSON.stringify(r.body)); };
  await mk({ name: 'Rita Nurse', email: 'rita.nurse@example.com', role: 'user', clinicalRole: 'rn', licenseLevel: 'RN', hasClinicalAccess: true });
  await mk({ name: 'Lena Social', email: 'lena.social@example.com', role: 'user', clinicalRole: 'lmsw', licenseLevel: 'LMSW', hasClinicalAccess: true });
  await mk({ name: 'Dana Provider', email: 'dana.provider@example.com', role: 'user', clinicalRole: 'provider', licenseLevel: 'FNP', hasClinicalAccess: true });
  await mk({ name: 'Pat Sample', email: 'pat.sample@example.com', role: 'client', practiceName: 'Pat Sample' });
  await mk({ name: 'Lee Example', email: 'lee.example@example.com', role: 'client', practiceName: 'Lee Example' });
  env.settleUsers();
  let users = STORE.get('users');
  const by = (e) => users.find(x => x.email === e);
  const rita = by('rita.nurse@example.com'), lena = by('lena.social@example.com'), dana = by('dana.provider@example.com');
  const pat = by('pat.sample@example.com'), lee = by('lee.example@example.com');
  for (const s of [rita, lena, dana]) s.welcomeDone = true;
  pat.enrollmentStatus = 'enrolled'; pat.serviceLine = 'PHC'; pat.intake = { dob: '1948-04-12' }; pat.careTeam = { assignedFNPs: [rita.id] };
  lee.enrollmentStatus = 'enrolled'; lee.serviceLine = 'IHPC'; lee.intake = { dob: '1951-09-03' };
  lee.careTeam = { assignedFNPs: [dana.id], supportingCaseManagers: [lena.id] };
  STORE.set('users', users); env.settleUsers();
  await new Promise(r => setTimeout(r, 6000));

  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 2 });
  await ctx.route(/^https:\/\//, async route => {
    const url = route.request().url();
    if (/fonts\.(googleapis|gstatic)\.com/.test(url)) return route.fulfill({ status: 200, body: '', contentType: 'text/css' });
    const f = localFor(url);
    if (!f || !fs.existsSync(f)) return route.abort();
    route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
  });
  await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
  // The local Tailwind is the v4 browser build, which ignores the page's v3
  // tailwind.config, so the brand colours are added here to match the live app.
  await ctx.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent =
    '.bg-primary{background-color:#033D50!important}.text-primary{color:#033D50}.border-primary{border-color:#033D50}.bg-primary-50{background-color:#e8f0f4}.text-accent{color:#C9A44A}.bg-cream{background-color:#FAF7F2}';
    document.head.appendChild(st); }); });
  let pg;
  const hide = () => pg.evaluate(() => { for (const b of document.querySelectorAll('b')) if (/^OpenEMR is not configured/.test(b.textContent)) { const w = b.closest('div.bg-amber-50'); if (w) w.style.display = 'none'; } });
  const shot = async (name, loc) => { await pg.waitForTimeout(700); await hide(); if (loc) await loc.scrollIntoViewIfNeeded().catch(() => {}); await (loc || pg).screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  const seen = async (t) => pg.locator(`text=${t}`).first().waitFor({ timeout: 15000 }).then(() => true, () => false);
  const section = (title) => pg.locator('div.card div', { has: pg.locator(`text="${title}"`) }).filter({ has: pg.locator('input, textarea, select, button') }).last();
  const signIn = async (email) => {
    pg = await ctx.newPage();
    pg.on('pageerror', e => { problems.push('PAGEERR ' + e.message); console.log('PAGEERR', e.message); });
    await ctx.clearCookies();
    for (let i = 0; i < 6; i++) {
      await pg.goto(BASE + '/login').catch(() => {});
      await pg.waitForTimeout(600);
      await pg.evaluate(() => { localStorage.clear(); sessionStorage.clear(); }).catch(() => {});
      await pg.goto(BASE + '/login').catch(() => {});
      if (await pg.locator('input[autocomplete=username]').first().waitFor({ timeout: 3000 }).then(() => true, () => false)) break;
    }
    await pg.fill('input[autocomplete=username]', email); await pg.fill('input[type=password]', 'DemoPass!2026'); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  };
  const draw = async (canvas) => {
    const b = await canvas.boundingBox();
    await pg.mouse.move(b.x + 30, b.y + 80); await pg.mouse.down();
    for (let i = 0; i <= 20; i++) await pg.mouse.move(b.x + 30 + i * 12, b.y + 80 - Math.sin(i / 2) * 30);
    await pg.mouse.up();
  };

  // ── RN writes a home care plan ──
  await signIn('rita.nurse@example.com');
  await pg.goto(BASE + '/clinical?carePlan=' + encodeURIComponent(pat.id)); await pg.waitForTimeout(4000);
  expect(await seen('Write Care Plan'), 'RN sees Write Care Plan on a client with no plan');
  await shot('CPA1_write_start', pg.locator('div.card', { has: pg.locator('text=Start from a pathway') }).first().locator('div.p-4 > div').first().locator('xpath=..').locator('div.rounded-xl').first());
  const chips = pg.locator('div.rounded-xl:has-text("Start from a pathway") button.chip');
  const nChips = await chips.count();
  expect(nChips > 0, 'pathway chips are offered (' + nChips + ')');
  const chipLabels = await chips.allTextContents();
  console.log('PATHWAYS', JSON.stringify(chipLabels));
  const fall = chips.filter({ hasText: /fall/i }).first();
  await ((await fall.count()) ? fall : chips.first()).click(); await pg.waitForTimeout(600);
  await shot('CPA2_problems_goals', pg.locator('div.card').filter({ hasText: 'Write Care Plan' }).first().locator('div', { has: pg.locator('text=Add Goal') }).filter({ hasText: 'Problems' }).last());
  // Fill the schedule.
  const sched = pg.locator('div', { has: pg.locator('text="Each visit (one task per line)"') }).filter({ hasText: 'Days' }).last();
  await sched.locator('textarea').first().fill('Walk to the mailbox if steady\nCheck that the hallway is clear');
  await pg.fill('input[placeholder="e.g. 2 visits / week"]', '3 visits / week');
  await pg.fill('input[placeholder="e.g. mornings 9–11a"]', 'mornings 9–11a');
  for (const d of ['Mon', 'Wed', 'Fri']) await sched.locator(`button.chip:text-is("${d}")`).click();
  await pg.fill('input[placeholder="e.g. 4 hours"]', '3 hours');
  await shot('CPA3_schedule', sched);
  const esc = pg.locator('div', { has: pg.locator('text="Call GFC when (one per line)"') }).filter({ hasText: 'Hospital preference' }).last();
  await shot('CPA4_escalation', esc);
  const rev = pg.locator('div', { has: pg.locator('option:text("Review cadence")') }).filter({ hasText: 'Review' }).last();
  const sel = pg.locator('select:has(option:text("Review cadence"))').first();
  const cadOpts = await sel.locator('option').allTextContents(); console.log('CADENCES', JSON.stringify(cadOpts));
  await sel.selectOption({ index: Math.min(2, cadOpts.length - 1) });
  // Try saving without a signature first.
  await pg.locator('button:has-text("Sign & Save")').click(); await pg.waitForTimeout(600);
  expect(await seen('Draw your author signature before saving'), 'saving without a drawn signature is refused on screen');
  await draw(pg.locator('canvas').first());
  await shot('CPA5_signature', pg.locator('div', { has: pg.locator('button:has-text("Sign & Save")') }).filter({ hasText: 'Author signature' }).last());
  await pg.locator('button:has-text("Sign & Save")').click(); await pg.waitForTimeout(3500);
  expect(await seen('Awaiting client co-signature'), 'saved home care plan shows Awaiting client co-signature');
  await shot('CPA6_saved_header', pg.locator('div.card', { hasText: 'Awaiting client co-signature' }).first().locator('div.card-h').first());
  const warn = await pg.locator('text=Check caregiver scope').count();
  if (warn) await shot('CPA7_scope_warnings', pg.locator('div.rounded-xl', { hasText: 'Check caregiver scope' }).first());
  console.log('SCOPE WARNINGS SHOWN', warn);
  expect(await seen('Write Version 2'), 'Write Version 2 is offered after saving');
  await shot('CPA8_write_v2', pg.locator('button:has-text("Write Version 2")'));
  await pg.locator('button:has-text("Write Version 2")').click(); await pg.waitForTimeout(800);
  expect(await seen('New Version (v2)'), 'Write Version 2 opens the form prefilled as New Version (v2)');
  await shot('CPA9_new_version', pg.locator('div.card-h', { hasText: 'New Version (v2)' }).first());
  users = STORE.get('users');
  const patNow = users.find(x => x.id === pat.id);
  expect(patNow.carePlan && patNow.carePlan.version === 1 && patNow.carePlan.providerCoSignStatus !== 'pending', 'RN home care plan is v1 and needs no clinician co-sign');
  await pg.close();

  // ── LMSW writes a clinical (IHPC) plan; provider co-signs ──
  await signIn('lena.social@example.com');
  await pg.goto(BASE + '/clinical?carePlan=' + encodeURIComponent(lee.id)); await pg.waitForTimeout(4000);
  expect(await seen('Write Care Plan'), 'LMSW sees Write Care Plan for the IHPC client');
  const req = await pg.locator('text=/To save, this clinical plan needs/').first().textContent().catch(() => '');
  console.log('REQS', req);
  if (req) await shot('CPA10_required_line', pg.locator('text=/To save, this clinical plan needs/').first());
  const chips2 = pg.locator('div.rounded-xl:has-text("Start from a pathway") button.chip');
  await chips2.first().click(); await pg.waitForTimeout(600);
  // Fill whatever the clinical line needs beyond the pathway.
  const sel2 = pg.locator('select:has(option:text("Review cadence"))').first();
  await sel2.selectOption({ index: 2 }).catch(() => {});
  const vf = pg.locator('input[placeholder="e.g. 2 visits / week"]');
  if (await vf.count()) await vf.fill('1 visit / month');
  // Medication management: who manages the medicines day to day.
  const medSel = pg.locator('xpath=//input[@placeholder="Pharmacy"]/preceding-sibling::select[1]').first();
  if (await medSel.count()) await medSel.selectOption({ index: 1 });
  await pg.locator('input[placeholder="Pharmacy"]').first().fill('Test Pharmacy, Marietta').catch(() => {});
  // An outside provider.
  if (!(await pg.locator('input[placeholder="Organization"]').count())) await pg.locator('button:has-text("Add Provider")').click();
  await pg.locator('input[placeholder="Name"]').first().fill('Dr. Sample Cardiology');
  await pg.locator('input[placeholder="Role"]').first().fill('Cardiologist');
  await pg.locator('input[placeholder="Organization"]').first().fill('Test Heart Clinic');
  const reqNow = await pg.locator('text=/To save, this clinical plan needs/').first().textContent().catch(() => '');
  console.log('REQS AFTER FILL', reqNow);
  await shot('CPA10b_outside_team', pg.locator('div.card div', { has: pg.locator('button:has-text("Add Provider")') }).last());
  const pad = pg.locator('canvas').last(); await pad.scrollIntoViewIfNeeded();
  await draw(pad);
  await pg.locator('button:has-text("Sign & Save")').click(); await pg.waitForTimeout(3500);
  const errText = await pg.locator('p.text-red-600').first().textContent().catch(() => null);
  if (errText) console.log('SAVE ERROR', errText);
  expect(await seen('Awaiting clinician co-signature'), 'LMSW clinical plan shows Awaiting clinician co-signature');
  await shot('CPA11_awaiting_clinician', pg.locator('div.card', { hasText: 'Awaiting clinician co-signature' }).first().locator('div.p-4').first().locator('div').first());
  await shot('CPA11b_header', pg.locator('div.card-h', { hasText: 'Awaiting clinician co-signature' }).first());
  await pg.close();

  await signIn('dana.provider@example.com');
  await pg.goto(BASE + '/clinical?carePlan=' + encodeURIComponent(lee.id)); await pg.waitForTimeout(4000);
  expect(await seen('needs your co-signature'), 'provider sees the co-sign box above the plan');
  await draw(pg.locator('div.bg-amber-50 canvas').first());
  await shot('CPA12_provider_cosign', pg.locator('div.rounded-xl.bg-amber-50', { has: pg.locator('button:has-text("Co-Sign Plan")') }).first());
  await pg.locator('button:has-text("Co-Sign Plan")').click(); await pg.waitForTimeout(3500);
  expect(await seen('Awaiting client co-signature'), 'after provider co-sign the plan waits on the client');
  await shot('CPA13_after_provider', pg.locator('div.card-h', { hasText: 'Care Plan' }).first());
  users = STORE.get('users');
  const leeNow = users.find(x => x.id === lee.id);
  expect(leeNow.carePlan && leeNow.carePlan.providerCoSignStatus !== 'pending', 'provider co-sign cleared the pending state ' + (leeNow.carePlan && leeNow.carePlan.providerCoSignStatus));
  const versions = (STORE.get('care_plan_versions') || []).filter(v => v.clientId === lee.id);
  console.log('LEE VERSIONS', versions.length);

  console.log(problems.length ? 'PROBLEMS ' + JSON.stringify(problems) : 'ALL CHECKS PASSED');
  await browser.close(); process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
