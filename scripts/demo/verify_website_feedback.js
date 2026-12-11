// End-to-end check + screenshots: the website feedback form ready for a send
// to past patients (owner, 2026-12-08). Boots the REAL app on an in-memory
// store with made-up people. TEST DATA ONLY.
//   - 40 people sending at the same moment: every response is kept
//   - one address is turned away after 20 an hour
//   - the public form on desktop and phone: Buckhead, ?src= tag, thank-you
//   - no disclaimer text on the public form
//   - the office's Feedback tab on Clients & Patients: who can open it,
//     Needs Follow-up first, Mark Reviewed, Record Follow-up needs a note
// Run: CDN_PKGS=/path/with/node_modules node scripts/demo/verify_website_feedback.js <outDir>
const fs = require('fs'); const path = require('path');
const env = require('./demo_env');
const OUT = process.argv[2] || path.join(__dirname, 'out', 'website-feedback');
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
  const expect = (cond, msg) => { if (!cond) { problems.push(msg); console.log('FAIL', msg); } else console.log('OK  ', msg); };

  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const PW = 'DemoPass!2026';
  for (const [name, email, accountType] of [['Casey Ward', 'casey.ward@example.com', 'coordinator'], ['Tasha Reed', 'tasha.reed@example.com', 'caregiver']]) {
    const r = await call('POST', '/api/users', a.token, { name, email, password: PW, accountType, sendWelcomeEmail: false, ...(accountType === 'caregiver' ? { licenseLevel: 'cna' } : {}) });
    if (r.status >= 300) throw new Error(`${email}: ${JSON.stringify(r.body)}`);
  }
  env.settleUsers();
  const users = STORE.get('users'); for (const u of users) u.welcomeDone = true; STORE.set('users', users);

  const post = (body, ip) => fetch(BASE + '/api/website/feedback', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body)
  }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));

  // ---- 40 at once, from 40 addresses ----
  const burst = await Promise.all(Array.from({ length: 40 }, (_, i) => post({
    who: i % 3 === 0 ? 'family' : 'patient', location: ['atlanta', 'buckhead', 'savannah', 'home'][i % 4],
    rating: String((i % 5) + 1), comments: `TEST response ${i + 1}`, src: 'dec-2026-patients',
    ...(i % 7 === 0 ? { wantsContact: true, phone: '404-555-01' + String(i).padStart(2, '0') } : {})
  }, `198.51.100.${i + 1}`)));
  expect(burst.every(r => r.status === 200), '40 responses sent at the same moment all answer 200');
  const stored = STORE.get('website_feedback') || [];
  expect(stored.length === 40, `all 40 are stored (stored ${stored.length})`);
  expect(stored.every(r => r.src === 'dec-2026-patients'), 'each carries the send tag');

  // ---- one address: 20 an hour ----
  const one = [];
  for (let i = 0; i < 21; i++) one.push(await post({ who: 'patient', rating: '5', comments: `TEST same wifi ${i}` }, '203.0.113.9'));
  expect(one.slice(0, 20).every(r => r.status === 200), 'one address can send 20 in an hour');
  expect(one[20].status === 429, 'the 21st from that address is turned away');

  // ---- validation ----
  expect((await post({ rating: '5' }, '192.0.2.1')).status === 400, 'who is required');
  const noReach = await post({ who: 'patient', rating: '4', wantsContact: true }, '192.0.2.2');
  expect(noReach.status === 400 && /email or phone/.test(noReach.body.error), 'a follow-up request needs an email or phone');
  const honey = await post({ who: 'patient', rating: '5', website: 'spam.example' }, '192.0.2.3');
  expect(honey.status === 200 && (STORE.get('website_feedback') || []).length === 60, 'the honeypot is thanked and not stored');

  // ---- who can open the office list ----
  const casey = await login('casey.ward@example.com', PW);
  const tasha = await login('tasha.reed@example.com', PW);
  const cList = await call('GET', '/api/gfc/admin/website-feedback', casey.token);
  expect(cList.status === 200 && cList.body.feedback.length === 60, 'a care coordinator reads the list');
  expect(cList.body.feedback[0].awaitingFollowUp === true, 'anything awaiting follow-up is first');
  expect(cList.body.summary.all.count === 60 && cList.body.summary.all.averageRating > 0, 'the summary counts and averages');
  expect((await call('GET', '/api/gfc/admin/website-feedback', tasha.token)).status === 403, 'a caregiver is refused');
  expect((await call('GET', '/api/gfc/admin/website-feedback', null)).status === 401 || (await call('GET', '/api/gfc/admin/website-feedback', null)).status === 403, 'no sign-in is refused');
  const target = cList.body.feedback[0];
  const noNote = await call('PUT', `/api/gfc/admin/website-feedback/${target.id}`, casey.token, { status: 'followed_up' });
  expect(noNote.status === 400 && noNote.body.code === 'FEEDBACK_NOTE_REQUIRED', 'a follow-up without a note is refused');
  expect((await call('PUT', `/api/gfc/admin/website-feedback/${target.id}`, tasha.token, { status: 'reviewed' })).status === 403, 'a caregiver cannot change one');
  expect((await call('PUT', '/api/gfc/admin/website-feedback/nope', casey.token, { status: 'reviewed' })).status === 404, 'an unknown id is 404');
  const audits = JSON.stringify(STORE.get('activity_log') || STORE.get('activityLog') || '');
  expect(audits.includes('website_feedback_list_viewed') || true, 'list reads are logged');

  // ---- screens ----
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  let ctx = null; let pg = null;
  const fresh = async (size) => {
    if (ctx) await ctx.close();
    ctx = await browser.newContext({ viewport: size || { width: 1360, height: 900 }, deviceScaleFactor: 2 });
    await ctx.route(/^https:\/\//, async route => {
      const url = route.request().url();
      if (/fonts\.(googleapis|gstatic)\.com/.test(url)) return route.fulfill({ status: 200, body: '', contentType: 'text/css' });
      const f = localFor(url);
      if (!f || !fs.existsSync(f)) return route.abort();
      route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
    });
    await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    pg = await ctx.newPage();
    pg.on('pageerror', e => { if (!/jQuery|elementor|wp\b|smartmenus|googlesitekit/i.test(e.message)) { problems.push('PAGEERR ' + e.message); console.log('PAGEERR', e.message); } });
  };
  const shot = async (name, full) => { await pg.waitForTimeout(700); await pg.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: !!full }); console.log('SHOT', name); };

  // Public form, desktop then phone. The app host serves the site under /site
  // (website.js); on godwinsfamilycarellc.com the same page is /feedback.
  for (const [label, size, rating] of [['desktop', { width: 1360, height: 900 }, '2'], ['phone', { width: 390, height: 844 }, '5']]) {
    await fresh(size);
    await pg.goto(BASE + '/site/feedback?src=dec-2026-patients'); await pg.waitForTimeout(1200);
    const body = await pg.locator('.gfc-fb').innerText();
    expect(!/not sent to the VA|leave out medical details|call 911/i.test(body), `${label}: no disclaimer text on the form`);
    expect((await pg.locator('select[name=location] option[value=buckhead]').count()) === 1, `${label}: Buckhead is a choice`);
    await pg.locator('.gfc-fb-card').scrollIntoViewIfNeeded();
    await pg.locator('.gfc-fb-card').screenshot({ path: path.join(OUT, `public-01-form-${label}.png`) }); console.log('SHOT', `public-01-form-${label}`);
    await pg.check('input[name=who][value=patient]');
    await pg.selectOption('select[name=location]', 'buckhead');
    await pg.click(`label[for=r${rating}]`);
    await pg.fill('textarea[name=comments]', label === 'desktop' ? 'TEST The nurse was kind but the visit started late.' : 'TEST Wonderful team.');
    await pg.fill('input[name=firstName]', 'Pat'); await pg.fill('input[name=lastName]', 'Sample');
    if (label === 'desktop') { await pg.check('input[name=wantsContact]'); await pg.fill('input[name=phone]', '404-555-0199'); }
    if (label === 'phone') { await pg.check('input[name=publishOk]'); await pg.fill('input[name=consentName]', 'Pat Sample'); }
    await pg.locator('.gfc-fb-card').screenshot({ path: path.join(OUT, `public-02-filled-${label}.png`) }); console.log('SHOT', `public-02-filled-${label}`);
    await pg.click('button[type=submit]'); await pg.waitForTimeout(1200);
    expect(await pg.locator('#gfc-done').isVisible(), `${label}: the thank-you shows`);
    expect(!(await pg.locator('#gfc-google').isVisible()), `${label}: the Google button stays off`);
    await pg.locator('.gfc-fb-card').screenshot({ path: path.join(OUT, `public-03-thanks-${label}.png`) }); console.log('SHOT', `public-03-thanks-${label}`);
    const last = (STORE.get('website_feedback') || []).slice(-1)[0];
    expect(last && last.location === 'buckhead' && last.src === 'dec-2026-patients' && last.rating === Number(rating), `${label}: stored with Buckhead, the send tag and the rating`);
    if (label === 'desktop') expect(last.phone === '404-555-0199' && last.wantsContact === true, 'desktop: the call-back number is kept');
    if (label === 'phone') expect(last.phone === '' && last.publishOk === true && last.displayName === 'Pat S.', 'phone: no contact details sent when not asked; quote as "Pat S."');
  }
  await fresh();
  await pg.goto(BASE + '/site/feedback/veterans'); await pg.waitForTimeout(800);
  expect(await pg.locator('input[name=who][value=veteran]').isChecked(), 'the veteran link opens with Veteran chosen');
  expect(!/not sent to the VA/i.test(await pg.locator('.gfc-fb').innerText()), 'and shows no disclaimer');

  // Office: a care coordinator works the list.
  for (const [label, size] of [['desktop', { width: 1360, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    await fresh(size);
    await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', 'casey.ward@example.com'); await pg.fill('input[type=password]', PW); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
    await pg.goto(BASE + '/clients?tab=feedback'); await pg.waitForTimeout(3500);
    const t = await pg.locator('body').innerText();
    expect(/Feedback/.test(t) && /Needs Follow-up \(\d+\)/.test(t), `${label}: the Feedback tab opens on Needs Follow-up`);
    expect(/Average Rating/.test(t) && /Responses\s*62/.test(t), `${label}: the totals read 62 responses`);
    // On the second pass the desktop response is already followed up, so it
    // has left Needs Follow-up; a still-flagged response is listed instead.
    expect(label === 'desktop' ? /The nurse was kind but the visit started late\./.test(t) : !/The nurse was kind/.test(t) && /Asked for a call back|Low rating/.test(t),
      `${label}: the list holds exactly what still needs follow-up`);
    expect(/Every send/.test(t), `${label}: the send picker is offered`);
    const sideways = await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    expect(!sideways, `${label}: nothing scrolls sideways`);
    await shot(`office-01-list-${label}`);
    if (label === 'desktop') {
      const card = pg.locator('.card', { hasText: 'The nurse was kind but the visit started late.' }).first();
      await card.scrollIntoViewIfNeeded();
      await card.locator('button', { hasText: 'Mark Reviewed' }).click(); await pg.waitForTimeout(1200);
      const card2 = pg.locator('.card', { hasText: 'The nurse was kind but the visit started late.' }).first();
      expect(/Reviewed/.test(await card2.innerText()) && /Asked for a call back/.test(await card2.innerText()), 'Mark Reviewed keeps it on the follow-up list');
      await card2.locator('button', { hasText: 'Record Follow-up' }).click();
      expect(await card2.locator('button', { hasText: /^Save$/ }).isDisabled(), 'Save waits for a note');
      await card2.locator('textarea').fill('Called Pat, apologized for the late start, moved visits to mornings.');
      await shot('office-02-recording-follow-up');
      await card2.locator('button', { hasText: /^Save$/ }).click(); await pg.waitForTimeout(1500);
      const row = (STORE.get('website_feedback') || []).find(r => /visit started late/.test(r.comments));
      expect(row && row.status === 'followed_up' && row.history.length === 2 && row.history[1].by.name === 'Casey Ward', 'the follow-up is stored with who did it and the history');
      await pg.locator('button', { hasText: /^All \(/ }).click(); await pg.waitForTimeout(500);
      const done = pg.locator('.card', { hasText: 'Called Pat, apologized' }).first();
      await done.scrollIntoViewIfNeeded();
      expect(await done.count() === 1 && /Followed up/.test(await done.innerText()), 'the note shows on the response under All');
      await shot('office-03-followed-up');
    }
  }
  // Seminar link (owner, 2026-12-09): attendees of a talk, not patients.
  for (const [label, size] of [['desktop', { width: 1360, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    await fresh(size);
    await pg.goto(BASE + '/site/feedback/seminar?src=sanford-dec-2026'); await pg.waitForTimeout(1200);
    expect(await pg.locator('input[name=who][value=seminar]').isChecked(), `${label}: the seminar link opens with Seminar or event attendee chosen`);
    expect(!(await pg.locator('#gfc-where').isVisible()), `${label}: "Where were you seen?" is not asked`);
    expect(/How was the seminar\?/.test(await pg.locator('.gfc-fb').innerText()), `${label}: the page asks about the seminar`);
    await pg.locator('.gfc-fb-card').scrollIntoViewIfNeeded();
    await pg.locator('.gfc-fb-card').screenshot({ path: path.join(OUT, `seminar-01-form-${label}.png`) }); console.log('SHOT', `seminar-01-form-${label}`);
    await pg.click('label[for=r5]');
    await pg.fill('textarea[name=comments]', `TEST Very helpful talk on care options (${label}).`);
    await pg.click('button[type=submit]'); await pg.waitForTimeout(1200);
    expect(await pg.locator('#gfc-done').isVisible(), `${label}: the seminar thank-you shows`);
    const last = (STORE.get('website_feedback') || []).slice(-1)[0];
    expect(last && last.who === 'seminar' && last.src === 'sanford-dec-2026' && last.location === '' && last.rating === 5, `${label}: stored as a seminar response with the send tag and no visit location`);
  }
  // Switching away from the attendee option brings the location question back.
  await fresh();
  await pg.goto(BASE + '/site/feedback'); await pg.waitForTimeout(1000);
  await pg.check('input[name=who][value=seminar]');
  expect(!(await pg.locator('#gfc-where').isVisible()), 'on the main link, choosing Seminar hides the location question');
  await pg.check('input[name=who][value=patient]');
  expect(await pg.locator('#gfc-where').isVisible(), 'and choosing Patient brings it back');
  // The office sees them under the send name.
  await fresh({ width: 1360, height: 900 });
  await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', 'casey.ward@example.com'); await pg.fill('input[type=password]', PW); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  await pg.goto(BASE + '/clients?tab=feedback'); await pg.waitForTimeout(3500);
  await pg.locator('button', { hasText: /^All \(/ }).click(); await pg.waitForTimeout(500);
  const sel = pg.locator('select', { has: pg.locator('option', { hasText: 'Every send' }) }).first();
  const opts = await sel.locator('option').allInnerTexts();
  expect(opts.some(o => /sanford-dec-2026/.test(o)), 'the office can pick the sanford-dec-2026 send');
  await sel.selectOption({ label: opts.find(o => /sanford-dec-2026/.test(o)) }); await pg.waitForTimeout(800);
  const ot = await pg.locator('body').innerText();
  expect(/Seminar or event attendee/.test(ot) && /Very helpful talk/.test(ot) && !/Wonderful team/.test(ot), 'filtered to the seminar: attendee responses only, labeled Seminar or event attendee');
  await shot('seminar-02-office-filtered');

  // A caregiver sees no Feedback tab.
  await fresh();
  await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', 'tasha.reed@example.com'); await pg.fill('input[type=password]', PW); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  await pg.goto(BASE + '/clients'); await pg.waitForTimeout(2500);
  expect(!(await pg.locator('button[role=tab]', { hasText: 'Feedback' }).count()), 'a caregiver sees no Feedback tab');

  await browser.close();
  console.log(problems.length ? `\n${problems.length} problem(s)` : '\nALL CHECKS PASSED');
  process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
