// End-to-end check + SOP screenshots: the iPrescribe fill check (owner,
// 2026-12-03). The licence holder has marked a prescription "Sent in
// iPrescribe"; the care coordinator looks it up in iPrescribe, reports a
// problem, the prescriber fixes it and marks it resolved, and the coordinator
// confirms it. Boots the REAL app on an in-memory store with made-up people.
// TEST DATA ONLY. Outside files come from local npm copies in CDN_PKGS.
// Run: CDN_PKGS=/path/with/node_modules node scripts/demo/sop_iprescribe_fill_check.js <outDir>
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

  // 1. The coordinator's inbox: the sent prescription is waiting on them.
  await signIn('riley.brooks@example.com');
  await openInbox();
  expect(await seen('Sent prescription to check in iPrescribe'), 'coordinator inbox lists the sent prescription to check');
  await shot('01_coordinator_inbox');
  await pg.locator('button', { hasText: /^\s*Check in iPrescribe\s*$/ }).first().click(); await pg.waitForTimeout(1500);
  expect(await pg.locator('text=Look this up in iPrescribe').count() > 0, 'the check panel shows what was sent');
  expect(await pg.locator('text=Sample Pharmacy').count() > 0, 'panel names the pharmacy');
  await shot('02_check_panel', pg.locator('div.card.overflow-hidden').first());
  // 2. He finds a mismatch and reports it.
  await pg.locator('button:has-text("Report a Problem")').first().click(); await pg.waitForTimeout(500);
  await pg.locator('select').filter({ has: pg.locator('option[value="details_differ"]') }).selectOption('details_differ');
  await pg.locator('textarea[placeholder^="e.g. iPrescribe shows"]').fill('iPrescribe shows 30 tablets with no refills. The app says 90 tablets, 1 refill.');
  await shot('03_report_problem', pg.locator('div.card.overflow-hidden').first());
  await pg.locator('button:has-text("Send to Prescriber")').click(); await pg.waitForTimeout(1500);
  expect(rx().fillCheck && rx().fillCheck.result === 'problem', 'problem stored on the prescription');
  expect(rx().fillCheck.by && rx().fillCheck.by.name === 'Riley Brooks', 'problem stamped with the coordinator');
  await pg.locator('button:has-text("Everything")').first().click().catch(() => {}); await pg.waitForTimeout(800);
  expect(await pg.locator('text=Prescription problem to fix in iPrescribe').count() > 0, 'coordinator sees the problem waiting on the prescriber');
  await shot('04_coordinator_after_report');

  // 3. The coordinator cannot resolve it (no button), and the server agrees.
  const tok = (await login('riley.brooks@example.com', 'DemoPass!2026')).token;
  const refused = await call('POST', '/api/clinical/prescriptions/rx-demo-1/fill-check', tok, { result: 'resolved', note: 'x' });
  expect(refused.status === 403, `coordinator cannot resolve (got ${refused.status})`);
  // ...and cannot mark a prescription sent (only the prescriber sends, in iPrescribe).
  const noSend = await call('POST', '/api/clinical/prescriptions/rx-demo-1/transmission', tok, { status: 'sent' });
  expect(noSend.status === 403, `coordinator cannot mark a prescription sent (got ${noSend.status})`);

  // 4. The prescriber sees it, fixes it in iPrescribe and marks it resolved.
  await signIn('jordan.ellis@example.com');
  await openInbox();
  expect(await seen('Prescription problem to fix in iPrescribe'), 'prescriber inbox lists the problem');
  expect(await pg.locator('text=Sent prescription to check in iPrescribe').count() === 0, 'the routine check is not put in front of the prescriber');
  await shot('05_prescriber_inbox');
  await pg.locator('button', { hasText: /^\s*Fix Problem\s*$/ }).first().click(); await pg.waitForTimeout(1500);
  await pg.locator('button:has-text("Mark Resolved")').first().click(); await pg.waitForTimeout(500);
  await pg.locator('textarea[placeholder^="e.g. Cancelled and resent"]').fill('Cancelled in iPrescribe and resent: 90 tablets, 1 refill. Pharmacy confirmed by phone.');
  await shot('06_prescriber_resolve', pg.locator('div.card.overflow-hidden').first());
  await pg.locator('button:has-text("Mark Resolved")').last().click(); await pg.waitForTimeout(1500);
  expect(rx().fillCheck.result === 'resolved', 'resolved stored');
  expect(rx().fillCheckHistory.length === 2, 'history keeps both entries');

  // 5. Back to the coordinator to confirm the fix.
  await signIn('riley.brooks@example.com');
  await openInbox();
  expect(await seen('Sent prescription to check in iPrescribe'), 'resolved prescription comes back to the coordinator');
  await pg.locator('button', { hasText: /^\s*Check in iPrescribe\s*$/ }).first().click(); await pg.waitForTimeout(1500);
  expect(await pg.locator('text=Fixed: Cancelled in iPrescribe').count() > 0, 'coordinator reads what the prescriber did');
  await shot('07_recheck_panel', pg.locator('div.card.overflow-hidden').first());
  await pg.locator('button:has-text("Checked: Correct")').first().click(); await pg.waitForTimeout(1500);
  expect(rx().fillCheck.result === 'correct', 'correct stored');
  expect(await pg.locator('text=Sent prescription to check in iPrescribe').count() === 0, 'inbox clears once checked');
  await shot('08_inbox_clear');

  // 6. On a phone.
  STORE.set('prescriptions', [{ ...rx(), id: 'rx-demo-2', drug: 'Metformin', strength: '500 mg', fillCheck: undefined, fillCheckHistory: [] }]);
  await signIn('riley.brooks@example.com', 390, 844);
  await openInbox();
  await pg.locator('button', { hasText: /^\s*Check in iPrescribe\s*$/ }).first().click(); await pg.waitForTimeout(1500);
  const overflow = await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
  expect(!overflow, 'no sideways scroll on a phone');
  await shot('09_phone_check_panel', pg.locator('div.card.overflow-hidden').first());

  await browser.close();
  console.log(problems.length ? `\n${problems.length} PROBLEM(S):\n- ${problems.join('\n- ')}` : '\nALL CHECKS PASSED');
  process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
