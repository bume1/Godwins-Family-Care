// End-to-end check + SOP screenshots: SAVE A PAST ORDER AS A TEMPLATE
// (2026-12-04). A placed home health referral for a made-up patient is opened
// from the chart; Save as Template copies its wording without the patient; the
// save is refused while the summary still names the patient; once removed it
// saves, and the next order offers it in the template picker.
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
  const shot = async (name, loc) => { await pg.waitForTimeout(700); await hideSetupBanner(); await pg.evaluate(() => { for (const el of document.querySelectorAll('header, .sticky')) el.style.position = 'static'; }); await (loc || pg).screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  const signIn = async (email, w, h) => {
    await fresh(w, h);
    await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', email); await pg.fill('input[type=password]', 'DemoPass!2026'); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  };
  const seen = async (t) => pg.locator(`text=${t}`).first().waitFor({ timeout: 15000 }).then(() => true, () => false);
  const expect = (cond, msg) => { if (!cond) { problems.push(msg); console.log('FAIL', msg); } else console.log('OK', msg); };


  // Seed a placed home health referral for Pat Sample (test data). Its summary
  // names the patient and her date of birth on purpose.
  const ORDER_ID = 'ord-hh-demo-1';
  const orders = STORE.get('clinical_orders') || [];
  orders.push({
    id: ORDER_ID, clientId: pat.id, puuid: 'p-demo', encounterUuid: 'enc-demo-1', orderType: 'referral',
    orderReference: 'GFC-ORD-HHDEMO', tests: ['Home health'], priority: 'routine', diagnosisCodes: ['I50.9', 'Z74.09'],
    notes: '', orderingClinician: { id: jordan.id, name: 'Jordan Ellis' }, status: 'sent',
    statusHistory: [{ status: 'ordered', at: '2026-11-20T15:00:00Z', by: { id: jordan.id, name: 'Jordan Ellis' } }],
    sends: [], transmission: 'manual', createdAt: '2026-11-20T15:00:00Z', updatedAt: '2026-11-20T15:00:00Z',
    referral: {
      destination: 'external', referralProviderId: null, specialty: 'Home health',
      receivingPractice: 'Sample Home Health Agency', receivingProvider: 'Intake desk', receivingFax: '4045550100', agencyPending: false, receivingPhone: '4045550101',
      reason: 'Skilled nursing, physical therapy and occupational therapy evaluation and treatment',
      urgency: 'routine',
      clinicalSummary: [
        'Pat Sample (DOB 04/12/1948) is homebound after a recent hospital stay.',
        'Skilled nursing: CHF teaching, daily weights, medication management and reconciliation, vital sign monitoring.',
        'Physical therapy: gait and transfer training, home safety evaluation, fall prevention.',
        'Occupational therapy: ADL retraining and adaptive equipment.',
        'Homebound status: leaving home takes a considerable and taxing effort because of dyspnea on exertion and fall risk.',
        'Face-to-face encounter: completed by the ordering clinician, related to the primary reason for home health.',
        'Please call the office with the start of care date.'
      ].join('\n'),
      attachments: [], priorAuthRequired: true, priorAuthNumber: 'PA-DEMO-1', appointmentDate: null
    }
  });
  STORE.set('clinical_orders', orders);

  // A. The API: a client is refused; the coordinator gets the wording without
  // the patient, and is told the summary still names her.
  const c = await login('pat.sample@example.com', 'DemoPass!2026');
  const rc = await call('GET', `/api/clinical/orders/${ORDER_ID}/as-template`, c.token);
  expect(rc.status === 403, 'a client is refused (' + rc.status + ')');
  const co = await login('riley.brooks@example.com', 'DemoPass!2026');
  const ra = await call('GET', `/api/clinical/orders/${ORDER_ID}/as-template`, co.token);
  const tj = JSON.stringify((ra.body || {}).template || {});
  expect(ra.status === 200 && ra.body.template.fields.specialty === 'Home health', 'coordinator reads the order as a template');
  expect(!/I50\.9|enc-demo|GFC-ORD|PA-DEMO|2026-11-20|Jordan/.test(tj) && !('clientId' in ra.body.template), 'nothing but the wording and agency comes back');
  expect(JSON.stringify(ra.body.patientDetails) === JSON.stringify(['name', 'date of birth']), 'the reply names what is still in the text (' + JSON.stringify(ra.body.patientDetails) + ')');

  // B. The chart: open the order, Save as Template.
  await signIn('riley.brooks@example.com', 1280, 1100);
  await pg.goto(BASE + '/clinical'); await pg.waitForTimeout(2500);
  await pg.locator('button:visible:has-text("Patients"), a:visible:has-text("Patients")').first().click(); await pg.waitForTimeout(1500);
  await pg.locator('text=Pat Sample').first().click(); await pg.waitForTimeout(3000);
  await pg.locator('.tabbtn:text-is("Orders")').first().click(); await pg.waitForTimeout(2500);
  await pg.locator('text=Home health').first().click(); await pg.waitForTimeout(1500);
  const saveAs = pg.locator('button:has-text("Save as Template")');
  expect(await saveAs.count() === 1, 'the order shows Save as Template');
  const card = pg.locator('div.card', { has: saveAs }).first();
  await shot('S1_order_with_save_as_template', card);
  await saveAs.click(); await pg.waitForTimeout(1500);
  const ed = pg.locator('div.card', { has: pg.locator('button:text-is("Create Template")') }).first();
  expect(await seen("When this opened, the text had this patient's name, date of birth"), 'the editor warns what is still in the text');
  const fld = (label) => ed.locator('label', { has: pg.locator('span.lblu', { hasText: label }) }).locator('input,select,textarea').first();
  expect(await fld('Template name').inputValue() === 'Home health referral', 'name suggested from the order');
  expect(await fld('Order type').isDisabled(), 'the order type is locked');
  await shot('S2_editor_with_warning', ed);

  // C. The server refuses while the summary names the patient.
  await ed.locator('button:text-is("Create Template")').click(); await pg.waitForTimeout(1200);
  expect(await seen("Take this patient's name, date of birth out of the template first"), 'the save is refused while the patient is named');
  expect((STORE.get('order_templates') || []).length === 1, 'nothing was saved');
  await shot('S3_refused_patient_named', ed);

  // D. Remove the patient line and save.
  const ta = fld('Clinical summary');
  const txt = await ta.inputValue();
  await ta.fill(txt.replace(/^Pat Sample \(DOB 04\/12\/1948\) is homebound after a recent hospital stay\.\n/, 'Homebound after a recent hospital stay.\n'));
  // The starter template already has this name, so the save says so.
  await ed.locator('button:text-is("Create Template")').click(); await pg.waitForTimeout(1200);
  expect(await seen('already exists'), 'a duplicate name is refused by name');
  await fld('Template name').fill('Home health referral (SN, PT, OT)');
  await fld('What it is for').fill('Skilled nursing, PT and OT after a hospital stay. Check the agency on each order.');
  await shot('S4_summary_edited', ed);
  await ed.locator('button:text-is("Create Template")').click(); await pg.waitForTimeout(1500);
  const saved = (STORE.get('order_templates') || []).find(t => t.name === 'Home health referral (SN, PT, OT)');
  expect(!!saved, 'the template is saved');
  if (saved) {
    const sj = JSON.stringify(saved);
    expect(!/Pat Sample|1948|I50\.9|PA-DEMO|GFC-ORD|enc-demo|clientId/.test(sj), 'the stored template holds no patient, diagnosis, visit or order reference');
    expect(saved.fields.receivingFax === '4045550100' && saved.fields.priorAuthRequired === true && /CHF teaching/.test(saved.fields.clinicalSummary), 'agency, prior-auth flag and wording kept');
    expect(saved.createdBy.name === 'Riley Brooks', 'who made it is recorded');
  }
  expect(await seen('Saved as the template "Home health referral (SN, PT, OT)"'), 'the order page confirms the save');
  await shot('S5_saved_confirmation', card);
  const acts = STORE.get('activity_log') || STORE.get('activities') || [];
  // E. The next order offers it.
  await pg.locator('text=All Orders').first().click(); await pg.waitForTimeout(1500);
  await pg.locator('button:text-is("+ New Draft Order")').first().click(); await pg.waitForTimeout(1500);
  const panel = pg.locator('div.card', { has: pg.locator('h2:has-text("Draft Orders")') }).first();
  const tplSel = panel.locator('label', { has: pg.locator('span.lblu', { hasText: 'Start from a template' }) }).locator('select');
  const opts = await tplSel.locator('option').allInnerTexts();
  expect(opts.includes('Home health referral (SN, PT, OT)'), 'the new template is in the picker (' + opts.join(' | ') + ')');
  await tplSel.selectOption(saved.id); await pg.waitForTimeout(1200);
  expect(/CHF teaching/.test(await panel.innerText()) || /CHF teaching/.test(await panel.locator('textarea').first().inputValue().catch(() => '')), 'picking it fills the wording');
  await shot('S6_picker_filled', panel);

  // F. Settings lists it with the others.
  await pg.goto(BASE + '/clinical#settings'); await pg.waitForTimeout(3000);
  if (!(await pg.locator('h2:text-is("Order Templates")').count())) {
    await pg.locator('button:visible:has-text("Settings"), a:visible:has-text("Settings")').first().click(); await pg.waitForTimeout(2500);
  }
  const mgr = pg.locator('div.card', { has: pg.locator('h2:text-is("Order Templates")') });
  expect(await seen('Home health referral (SN, PT, OT)'), 'Settings lists the saved template');
  await shot('S7_settings_list', mgr);

  // G. Phone width: the button and editor fit.
  await pg.locator('button:visible:has-text("Patients"), a:visible:has-text("Patients")').first().click(); await pg.waitForTimeout(1500);
  await pg.locator('text=Pat Sample').first().click(); await pg.waitForTimeout(3000);
  await pg.locator('.tabbtn:text-is("Orders")').first().click(); await pg.waitForTimeout(2500);
  await pg.locator('text=Home health').first().click(); await pg.waitForTimeout(1500);
  await pg.setViewportSize({ width: 390, height: 844 }); await pg.waitForTimeout(800);
  await pg.locator('button:has-text("Save as Template")').click(); await pg.waitForTimeout(1500);
  const overflow = await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(!overflow, 'no sideways scroll at phone width');
  await shot('S8_phone_editor');

  console.log(problems.length ? 'PROBLEMS ' + JSON.stringify(problems) : 'ALL CHECKS PASSED');
  await browser.close(); process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
