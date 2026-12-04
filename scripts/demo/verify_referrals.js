// End-to-end check + SOP screenshots: referral source (2026-12-04).
// A family answers "How did you hear about us?" on the website, the office
// corrects it and credits the liaison on the lead, converting carries it onto
// the client, a client added by hand gets one on their record, and the
// Referral Sources tab counts everyone once. Boots the REAL app on an
// in-memory store with made-up people. TEST DATA ONLY.
// Run: CDN_PKGS=/path/with/node_modules node scripts/demo/verify_referrals.js <outDir>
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
  await mk({ name: 'Casey Morgan', email: 'casey.morgan@example.com', accountType: 'liaison' });
  await mk({ name: 'Maya Robinson', email: 'maya.robinson@example.com', accountType: 'coordinator' });
  await mk({ name: 'Cara Giver', email: 'cara.giver@example.com', accountType: 'caregiver', licenseLevel: 'PCA' });
  await mk({ name: 'Ruth Walker', email: 'ruth.walker@example.com', role: 'client', practiceName: 'Ruth Walker' });
  env.settleUsers();
  let users = STORE.get('users');
  const by = (e) => users.find(x => x.email === e);
  const casey = by('casey.morgan@example.com'); const ruth = by('ruth.walker@example.com');
  ruth.enrollmentStatus = 'enrolled'; ruth.serviceLine = 'PHC'; ruth.intake = { dob: '1944-06-01', insuranceTypes: ['Private pay only'], submittedAt: '2026-11-20T12:00:00Z' };
  for (const u of users) u.welcomeDone = true;
  STORE.set('users', users); env.settleUsers();

  // Rules the server enforces.
  const opt = await call('GET', '/api/assessment/options', null);
  expect(Array.isArray(opt.body.referralSources) && opt.body.referralSources.some(s => s.code === 'physician'), 'the public form gets the referral list from the server');
  const bad = await call('POST', '/api/assessment', null, { who: 'client', clientFirst: 'X', clientLast: 'Y', dob: '1940-01-01', addressLine1: '1 A St', city: 'Atlanta', state: 'GA', zip: '30301', phone: '4045550199', careTypes: ['Home care'], coverage: ['Paying privately'], ambulation: 'Independent', twoPersonAssist: 'No', cognitionLevel: 'None', referralSource: 'billboard' });
  expect(bad.status === 400 && bad.body.code === 'REFERRAL_BAD_SOURCE', 'a source the list does not offer is refused by name');
  const cg = await login('cara.giver@example.com', 'DemoPass!2026');
  const cgEdit = await call('PUT', `/api/gfc/admin/enrollment/${ruth.id}/referral`, cg.token, { referralSource: 'online_search' });
  expect(cgEdit.status === 403, 'a caregiver cannot set a referral: ' + cgEdit.status);
  const badCredit = await call('PUT', `/api/gfc/admin/enrollment/${ruth.id}/referral`, a.token, { referralSource: 'friend_family', creditedStaffId: ruth.id });
  expect(badCredit.status === 400 && badCredit.body.code === 'REFERRAL_BAD_STAFF', 'only a team member can be credited');
  const noSrc = await call('PUT', `/api/gfc/admin/enrollment/${ruth.id}/referral`, a.token, {});
  expect(noSrc.status === 400 && noSrc.body.code === 'REFERRAL_SOURCE_REQUIRED', 'staff must choose a source');

  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const mkCtx = async (vp) => {
    const c = await browser.newContext({ viewport: vp || { width: 1440, height: 1100 }, deviceScaleFactor: 2 });
    await c.route(/^https:\/\//, async route => {
      const url = route.request().url();
      if (/fonts\.(googleapis|gstatic)\.com/.test(url)) return route.fulfill({ status: 200, body: '', contentType: 'text/css' });
      const f = localFor(url);
      if (!f || !fs.existsSync(f)) return route.abort();
      route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
    });
    await c.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    return c;
  };

  // 1. A family fills in the website form and answers the referral question.
  const pub = await (await mkCtx({ width: 430, height: 1000 })).newPage();
  pub.on('pageerror', e => { problems.push('PAGEERR pub ' + e.message); console.log('PAGEERR', e.message); });
  await pub.goto(BASE + '/assessment'); await pub.waitForTimeout(3000);
  await pub.locator('label.opt', { hasText: /family/i }).first().click();
  const fieldIn = async (label) => {
    for (const l of await pub.locator('label.fl').all()) if (((await l.textContent()) || '').trim() === label) return l.locator('xpath=..');
    throw new Error('no field ' + label);
  };
  const type = async (label, v) => (await fieldIn(label)).locator('input, select, textarea').first().fill(v);
  const tap = async (label, opt) => (await fieldIn(label)).locator('label.opt', { hasText: opt }).first().click();
  await type('First name', 'Dana'); await type('Last name', 'Brooks'); await type('Date of birth', '1941-02-14');
  await type('Street address', '12 Test Lane'); await type('City', 'Marietta'); await type('ZIP code', '30060');
  await type('Your first name', 'Lynn'); await type('Your last name', 'Brooks');
  await (await fieldIn('How are you related to them?')).locator('label.opt').first().click();
  await type('Your phone', '4045550142');
  await pub.locator('button:has-text("Continue")').click(); await pub.waitForTimeout(800);
  await tap('What kind of care are you interested in? Pick all that apply.', 'Home care');
  await tap('How would care be paid for? Pick all that apply.', 'Paying privately');
  await tap('How do they get around?', 'Uses walker');
  await tap('Does moving them (bed, chair, toilet) take two people?', 'No');
  await tap('Any memory or thinking concerns?', 'Mild');
  await (await fieldIn('How did you hear about us? (optional)')).locator('select').selectOption('physician');
  await pub.waitForTimeout(300);
  expect(await (await fieldIn('Which doctor or office?')).isVisible(), 'choosing a doctor asks which one');
  await type('Which doctor or office?', 'Test Family Medicine');
  const ref = (await fieldIn('How did you hear about us? (optional)')).locator('xpath=..');
  await (await fieldIn('How did you hear about us? (optional)')).scrollIntoViewIfNeeded();
  await pub.waitForTimeout(400);
  const qbox = await (await fieldIn('How did you hear about us? (optional)')).boundingBox();
  const nbox = await (await fieldIn('Which doctor or office?')).boundingBox();
  await pub.screenshot({ path: path.join(OUT, 'REF1_website_question.png'), clip: { x: 0, y: qbox.y - 20, width: 430, height: (nbox.y + nbox.height) - qbox.y + 40 } }); console.log('SHOT REF1');
  void ref;
  await pub.locator('button:has-text("Send")').click(); await pub.waitForTimeout(2500);
  expect(await pub.locator('text=Thank you').first().isVisible().catch(() => false), 'the family sees the thank-you');
  const lead = (STORE.get('assessment_requests') || []).find(r => r.client.lastName === 'Brooks');
  expect(lead && lead.referral && lead.referral.source === 'physician' && lead.referral.name === 'Test Family Medicine', 'the lead stores the referral the family gave');

  // 2. The office sees it on the lead, corrects it and credits the liaison.
  const ctx = await mkCtx(); const pg = await ctx.newPage();
  pg.on('pageerror', e => { problems.push('PAGEERR ' + e.message); console.log('PAGEERR', e.message); });
  const hide = () => pg.evaluate(() => { for (const b of document.querySelectorAll('b')) if (/^OpenEMR is not configured/.test(b.textContent)) { const w = b.closest('div.bg-amber-50'); if (w) w.style.display = 'none'; } });
  const shot = async (name, loc) => { await pg.waitForTimeout(700); await hide(); await (loc || pg).screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', 'maya.robinson@example.com'); await pg.fill('input[type=password]', 'DemoPass!2026'); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  await pg.goto(BASE + '/admin/enrollment?tab=assessments'); await pg.waitForTimeout(3500);
  const leadCard = pg.locator('div.card', { hasText: 'Dana Brooks' }).first();
  expect(await leadCard.locator('text=Doctor or medical office: Test Family Medicine').isVisible().catch(() => false), 'the lead card shows the referral source');
  await shot('REF2_lead_card', leadCard);
  await leadCard.locator('button:has-text("Change")').click(); await pg.waitForTimeout(400);
  await leadCard.locator('select').nth(0).selectOption('physician');
  await leadCard.locator('label:has-text("Which doctor or office?") input').fill('Test Family Medicine, Dr. Hale');
  await leadCard.locator('label:has-text("Credit to a team member") select').selectOption(casey.id);
  await shot('REF3_lead_edit', leadCard);
  await leadCard.locator('button:has-text("Save")').first().click(); await pg.waitForTimeout(2000);
  expect(await leadCard.locator('text=credited to Casey Morgan').isVisible().catch(() => false), 'the lead shows the credited liaison');
  const lead2 = (STORE.get('assessment_requests') || []).find(r => r.id === lead.id);
  expect(lead2.referral.history.length === 2 && lead2.referral.updatedBy && lead2.referral.updatedBy.name === 'Maya Robinson', 'the change is kept with who made it');

  // 3. Converting carries it to the client.
  pg.once('dialog', d => d.accept());
  await leadCard.locator('button:has-text("Convert to Client")').click(); await pg.waitForTimeout(3500);
  expect(await pg.locator('text=Referral source').first().isVisible().catch(() => false), 'the client record has a Referral source section');
  const refCard = pg.locator('div.card', { has: pg.locator('h3:has-text("Referral source"), h2:has-text("Referral source")') }).last();
  expect(await refCard.locator('text=credited to Casey Morgan').isVisible().catch(() => false), 'the converted client carries the referral and credit');
  await shot('REF4_client_card', refCard);
  const relock = await call('PUT', `/api/gfc/admin/assessments/${lead.id}/referral`, a.token, { referralSource: 'online_search' });
  expect(relock.status === 409, 'a converted lead is changed on the client record only');

  // 4. A client added by hand gets one on their record.
  await pg.goto(BASE + '/admin/enrollment'); await pg.waitForTimeout(3000);
  await pg.locator('td', { hasText: 'Ruth Walker' }).first().click(); await pg.waitForTimeout(3000);
  const rc = pg.locator('div.card', { has: pg.locator('h3:has-text("Referral source"), h2:has-text("Referral source")') }).last();
  await rc.locator('button:has-text("Add Referral Source")').click(); await pg.waitForTimeout(400);
  await rc.locator('select').nth(0).selectOption('senior_living');
  await rc.locator('label:has-text("Which community?") input').fill('Test Oaks Senior Living');
  await rc.locator('label:has-text("Credit to a team member") select').selectOption(casey.id);
  await rc.locator('button:has-text("Save")').click(); await pg.waitForTimeout(2000);
  users = STORE.get('users');
  expect(users.find(x => x.id === ruth.id).referral.source === 'senior_living', 'the hand-added client now has a referral');

  // 5. The report counts everyone once.
  await pg.goto(BASE + '/admin/enrollment?tab=referrals'); await pg.waitForTimeout(3500);
  expect(await pg.locator('text=By source').isVisible().catch(() => false), 'the Referral Sources tab loads');
  await shot('REF5_report', pg.locator('main, body').first());
  const rep = (await call('GET', '/api/gfc/admin/referral-sources/report', a.token)).body.report;
  const st = rep.byStaff.find(r => r.staffId === casey.id);
  expect(st && st.total === 2 && st.everEnrolled === 1 && st.privatePayEnrolled === 1, 'Casey is credited with two, one enrolled on private pay: ' + JSON.stringify(st));
  expect(!JSON.stringify(rep).includes('Brooks') && !JSON.stringify(rep).includes('Walker'), 'the report carries no client names');
  const sum = rep.totals.total; expect(sum === 2, 'two people counted once each (the converted lead is not double counted): ' + sum);

  console.log(problems.length ? 'PROBLEMS ' + JSON.stringify(problems) : 'ALL CHECKS PASSED');
  await browser.close(); process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
