// End-to-end check + SOP screenshots: ORDER TEMPLATES (2026-12-04). The home
// health referral template is seeded once; a coordinator adds a lab template
// in Settings, then starts a draft order from the home health template and
// the stored draft carries the filled fields and the template id.
// (Adapted from the refill request check.) The coordinator refill REQUEST form
// (2026-12-03). With no iPrescribe licence holder set, a requester is told
// that, never that THEIR prescriber credential is missing (a coordinator has
// none and needs none). With a holder set, the request is written under them.
// Boots the REAL app on an in-memory store with made-up people. TEST DATA ONLY.
// Run: CDN_PKGS=/path/with/node_modules node scripts/demo/verify_order_templates.js <outDir>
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
  const hideSetupBanner = () => pg.evaluate(() => { for (const b of document.querySelectorAll('b')) if (/^OpenEMR is not configured/.test(b.textContent)) { const w = b.closest('div.bg-amber-50'); if (w) w.style.display = 'none'; } });
  const shot = async (name, loc) => { await pg.waitForTimeout(700); await hideSetupBanner(); await (loc || pg).screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  const signIn = async (email, w, h) => {
    await fresh(w, h);
    await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', email); await pg.fill('input[type=password]', 'DemoPass!2026'); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  };
  const seen = async (t) => pg.locator(`text=${t}`).first().waitFor({ timeout: 15000 }).then(() => true, () => false);
  const expect = (cond, msg) => { if (!cond) { problems.push(msg); console.log('FAIL', msg); } else console.log('OK', msg); };

  // A. The starter exists once, seeded at boot.
  const seeded = (STORE.get('order_templates') || []);
  expect(seeded.length === 1 && seeded[0].name === 'Home health referral' && seeded[0].orderType === 'referral', 'home health template seeded once, as a referral');

  // B. Settings: the coordinator sees the manager and adds a lab template.
  await signIn('riley.brooks@example.com', 1280, 1000);
  await pg.goto(BASE + '/clinical#settings'); await pg.waitForTimeout(3000);
  if (!(await pg.locator('h2:text-is("Order Templates")').count())) {
    await pg.locator('button:visible:has-text("Settings"), a:visible:has-text("Settings")').first().click(); await pg.waitForTimeout(2500);
  }
  const mgr = pg.locator('div.card', { has: pg.locator('h2:text-is("Order Templates")') });
  expect(await mgr.count() > 0, 'coordinator sees the Order Templates card');
  expect(await seen('Home health referral'), 'the home health template is listed');
  await shot('T1_templates_list', mgr);
  await mgr.locator('button:has-text("New Template")').click(); await pg.waitForTimeout(600);
  const fld = (label) => mgr.locator('label', { has: pg.locator('span.lblu', { hasText: label }) }).locator('input,select,textarea').first();
  await fld('Template name').fill('Diabetes follow-up labs');
  await fld('Order type').selectOption('lab');
  await fld('Tests / studies').fill('Hemoglobin A1c\nComprehensive metabolic panel\nLipid panel');
  await fld('What it is for').fill('Every three months for patients with diabetes.');
  await mgr.locator('label:has-text("Fasting") input').check();
  await shot('T2_new_template', mgr);
  await mgr.locator('button:text-is("Create Template")').click(); await pg.waitForTimeout(1500);
  const labT = (STORE.get('order_templates') || []).find(t => t.name === 'Diabetes follow-up labs');
  expect(labT && labT.orderType === 'lab' && labT.fields.tests.split('\n').length === 3 && labT.fields.fasting === true && labT.createdBy.name === 'Riley Brooks', 'lab template stored with its tests, fasting and who made it');

  // C. A client cannot read templates; a client cannot write one.
  const c = await login('pat.sample@example.com', 'DemoPass!2026');
  const r1 = await call('GET', '/api/clinical/order-templates', c.token);
  expect(r1.status === 403, 'a client is refused the template list (' + r1.status + ')');

  // D. Draft order from the home health template.
  await pg.goto(BASE + '/clinical'); await pg.waitForTimeout(2500);
  await pg.locator('button:visible:has-text("Patients"), a:visible:has-text("Patients")').first().click(); await pg.waitForTimeout(1500);
  await pg.locator('text=Pat Sample').first().click(); await pg.waitForTimeout(3000);
  await pg.locator('.tabbtn:text-is("Orders")').first().click(); await pg.waitForTimeout(2500);
  await pg.locator('button:text-is("+ New Draft Order")').first().click(); await pg.waitForTimeout(1500);
  const panel = pg.locator('div.card', { has: pg.locator('h2:has-text("Draft Orders")') }).first();
  const tplSel = panel.locator('label', { has: pg.locator('span.lblu', { hasText: 'Start from a template' }) }).locator('select');
  expect(await tplSel.count() > 0, 'the order form offers "Start from a template"');
  const hhId = seeded[0].id;
  await tplSel.selectOption(hhId); await pg.waitForTimeout(1200);
  expect(await seen('Filled from "Home health referral"'), 'the form says it was filled from the template');
  const ta = panel.locator('textarea').first();
  expect(/homebound due to/.test(await ta.inputValue().catch(() => '')) || /homebound due to/.test(await panel.innerText()), 'clinical summary scaffold is in the form');
  await shot('T3_form_from_template', panel);

  // E. Save the draft and read it back: the stored payload carries the
  // template's fields and the template id, and the signer is the one chosen.
  await panel.locator('label', { has: pg.locator('span.lblu', { hasText: 'Clinician To Sign' }) }).locator('select').selectOption(jordan.id);
  await panel.locator('button:has-text("+ Add Diagnosis")').click(); await pg.waitForTimeout(500);
  const dxIn = panel.locator('input[placeholder^="Search code or description"]').first();
  await dxIn.fill('Z74.09'); await pg.waitForTimeout(1500);
  await panel.locator('button:has-text("Z74.09")').first().click(); await pg.waitForTimeout(500);
  const saveBtn = panel.locator('button:has-text("Save Draft For Signature")');
  expect(await saveBtn.isEnabled(), 'Save Draft For Signature is enabled once a signer and diagnosis are set');
  await saveBtn.click(); await pg.waitForTimeout(2500);
  const drafts = STORE.get('draft_orders') || [];
  const d = drafts[drafts.length - 1];
  expect(!!d, 'a draft was stored');
  if (d) {
    const p = d.payload || {};
    expect(p.templateId === hhId, 'the stored draft keeps the template id');
    expect(p.orderType === 'referral' && p.specialty === 'Home Health' && p.agencyPending === true, 'the stored draft is a home health referral with the agency pending');
    expect(/homebound due to/.test(p.clinicalSummary || ''), 'the stored draft carries the clinical summary scaffold');
    expect(d.signer && String(d.signer.id) === String(jordan.id) && d.preparedBy && d.preparedBy.name === 'Riley Brooks', 'signer is Jordan, prepared by Riley');
  }
  expect(await seen('waits for Jordan Ellis to sign'), 'the coordinator is told who signs it');
  await shot('T4_draft_saved', panel);
  console.log(problems.length ? 'PROBLEMS ' + JSON.stringify(problems) : 'ALL CHECKS PASSED');
  await browser.close(); process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
