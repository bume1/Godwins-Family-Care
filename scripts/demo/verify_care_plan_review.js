// End-to-end check + SOP screenshots: care plan review reminders (2026-12-04).
// A plan past its review date shows in the RN's inbox and on the Care Plan
// tab; "Reviewed, No Changes" records a review beside the signed plan and
// clears the reminder; the plan itself is unchanged.
// Boots the REAL app on an in-memory store with made-up people. TEST DATA ONLY.
// Run: CDN_PKGS=/path/with/node_modules node scripts/demo/verify_care_plan_review.js <outDir>
const fs = require('fs'); const path = require('path');
const env = require('./demo_env');
const OUT = process.argv[2] || path.join(__dirname, 'out');
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');
const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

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
  await mk({ name: 'Pat Sample', email: 'pat.sample@example.com', role: 'client', practiceName: 'Pat Sample' });
  env.settleUsers();
  let users = STORE.get('users');
  const rita = users.find(x => x.email === 'rita.nurse@example.com');
  const pat = users.find(x => x.email === 'pat.sample@example.com');
  rita.welcomeDone = true;
  pat.enrollmentStatus = 'enrolled'; pat.serviceLine = 'PHC'; pat.intake = { dob: '1948-04-12' }; pat.careTeam = { assignedFNPs: [rita.id] };
  STORE.set('users', users); env.settleUsers();

  const rt = await login('rita.nurse@example.com', 'DemoPass!2026');
  const saved = await call('POST', `/api/clinical/patients/${pat.id}/care-plan`, rt.token, {
    problemItems: [{ id: 'p1', text: 'Fall risk' }],
    goalItems: [{ id: 'g1', problemId: 'p1', statement: 'No falls this quarter', measure: 'Falls per month', baseline: '2', target: '0' }],
    interventions: [{ id: 'i1', goalIds: ['g1'], description: 'Remove hallway rug', responsible: 'gfc_caregiver', frequency: 'one_time', type: 'caregiver_task' }],
    eachVisit: ['Walk to the mailbox if steady'], visitFrequency: '3x/week', visitDays: ['Mon', 'Wed', 'Fri'],
    escalation: { callGfcWhen: ['Any fall'], call911When: ['Fall with injury'] },
    review: { cadence: '90_days', nextReviewDate: '2027-01-15' }, rnSignatureImageB64: SIG
  });
  expect(saved.status === 200, 'RN saves a care plan (' + saved.status + ' ' + JSON.stringify(saved.body).slice(0,300) + ')');
  // Age the plan: written in the summer, review date already passed.
  users = STORE.get('users');
  const p = users.find(x => x.id === pat.id);
  p.carePlan.review = { cadence: '90_days', nextReviewDate: '2026-11-20' };
  STORE.set('users', users); env.settleUsers();
  // The server caches the users list; wait it out so the aged plan is read.
  await new Promise(r => setTimeout(r, 6000));

  const inbox1 = await call('GET', '/api/clinical/inbox', rt.token);
  const row1 = (inbox1.body.items || []).find(i => i.kind === 'care_plan_review_due');
  expect(row1 && row1.status === 'overdue' && row1.actionable, 'inbox lists the overdue review for the plan author ' + JSON.stringify(row1||inbox1.body).slice(0,300));
  const g1 = await call('GET', `/api/clinical/patients/${pat.id}/care-plan`, rt.token);
  expect(g1.body.review && g1.body.review.state === 'overdue' && g1.body.review.canMarkReviewed, 'care plan GET reports overdue and offers the review ' + JSON.stringify(g1.body.review));
  const short = await call('POST', `/api/clinical/patients/${pat.id}/care-plan/review`, rt.token, { note: 'ok' });
  expect(short.status === 400 && short.body.code === 'REVIEW_NOTE_REQUIRED', 'a review without a note is refused');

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
  const pg = await ctx.newPage();
  pg.on('pageerror', e => { problems.push('PAGEERR ' + e.message); console.log('PAGEERR', e.message); });
  const hide = () => pg.evaluate(() => { for (const b of document.querySelectorAll('b')) if (/^OpenEMR is not configured/.test(b.textContent)) { const w = b.closest('div.bg-amber-50'); if (w) w.style.display = 'none'; } });
  const shot = async (name, loc) => { await pg.waitForTimeout(700); await hide(); await (loc || pg).screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  const seen = async (t) => pg.locator(`text=${t}`).first().waitFor({ timeout: 15000 }).then(() => true, () => false);

  await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', 'rita.nurse@example.com'); await pg.fill('input[type=password]', 'DemoPass!2026'); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  await pg.goto(BASE + '/clinical#inbox'); await pg.waitForTimeout(3500);
  expect(await seen('Care plan review due'), 'inbox row shows "Care plan review due"');
  const inboxRow = pg.locator('div', { hasText: 'Care plan review due' }).filter({ has: pg.locator('button:has-text("Open Care Plan")') }).last();
  await shot('CPR1_inbox_row', inboxRow);
  await pg.locator('button:has-text("Open Care Plan")').first().click(); await pg.waitForTimeout(3500);
  expect(await seen('The review was due'), 'care plan page shows the overdue banner');
  const reviewCard = pg.locator('div', { has: pg.locator('button:has-text("Reviewed, No Changes")') }).filter({ hasText: 'Cadence' }).last();
  await shot('CPR2_review_overdue', reviewCard);
  await pg.locator('button:has-text("Reviewed, No Changes")').first().click(); await pg.waitForTimeout(500);
  await pg.locator('textarea[placeholder^="What you reviewed"]').fill('Reviewed goals and visit plan with Pat and daughter at the home visit. No changes needed.');
  await shot('CPR3_review_note', pg.locator('div', { has: pg.locator('button:has-text("Record Review")') }).filter({ hasText: 'Cadence' }).last());
  await pg.locator('button:has-text("Record Review")').click(); await pg.waitForTimeout(3000);
  expect(await seen('no changes'), 'page shows Last reviewed ... no changes');
  await shot('CPR4_after_review', pg.locator('div', { hasText: 'Last reviewed' }).filter({ hasText: 'Cadence' }).last());

  users = STORE.get('users');
  const after = users.find(x => x.id === pat.id);
  expect(Array.isArray(after.carePlanReviews) && after.carePlanReviews.length === 1, 'one review row stored beside the plan');
  expect(after.carePlan.review.nextReviewDate === '2026-11-20', 'the signed plan itself is unchanged');
  const inbox2 = await call('GET', '/api/clinical/inbox', rt.token);
  expect(!(inbox2.body.items || []).some(i => i.kind === 'care_plan_review_due'), 'the reminder clears from the inbox');
  const log = (STORE.get('activity_log') || []).find(x => x.action === 'care_plan_reviewed');
  expect(log && !JSON.stringify(log).includes('daughter'), 'activity log records the review without the note text');

  console.log(problems.length ? 'PROBLEMS ' + JSON.stringify(problems) : 'ALL CHECKS PASSED');
  await browser.close(); process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
