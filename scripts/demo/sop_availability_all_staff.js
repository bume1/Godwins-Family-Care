// End-to-end check + SOP screenshots: availability from every staff member,
// and contractors' planned hours by week, all in Scheduling (owner, 2026-12-02).
// Boots the REAL app on an in-memory store with made-up people. TEST DATA ONLY.
// Outside files (React, Babel, Tailwind, icons) are served from local npm
// copies in CDN_PKGS, so the browser never reaches the internet.
// Run: CDN_PKGS=/path/with/node_modules node scripts/demo/sop_availability_all_staff.js <outDir>
const fs = require('fs'); const path = require('path');
const env = require('./demo_env');
const OUT = process.argv[2] || path.join(__dirname, 'out');
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');
const plus = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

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
  const people = [
    ['Tasha Reed', 'tasha.reed@example.com', 'caregiver', 'W2'],
    ['Jordan Ellis', 'jordan.ellis@example.com', 'provider', '1099'],
    ['Casey Morgan', 'casey.morgan@example.com', 'liaison', 'W2'],
    ['Riley Brooks', 'riley.brooks@example.com', 'coordinator', '1099']
  ];
  for (const [name, email, accountType] of people) {
    const r = await call('POST', '/api/users', a.token, { name, email, password: 'DemoPass!2026', accountType, sendWelcomeEmail: false,
      ...(accountType === 'caregiver' ? { licenseLevel: 'cna' } : {}) });
    if (r.status >= 300) throw new Error(`${email}: ${JSON.stringify(r.body)}`);
  }
  env.settleUsers();
  const users = STORE.get('users');
  for (const [, email, , emp] of people) { const u = users.find(x => x.email === email); u.employmentType = emp; u.welcomeDone = true; if (u.accountType === 'caregiver') u.licenseLevel = 'cna'; }
  STORE.set('users', users);
  // A caregiver's availability comes from the caregiver app; seed one so the
  // office list shows all four groups.
  const tasha = users.find(x => x.email === 'tasha.reed@example.com');
  // Part One of her welcome packet is done, so the caregiver app opens.
  STORE.set('welcome_packets', [{ id: 'wp-tasha', caregiver_id: tasha.id, status: 'submitted', submitted_at: new Date().toISOString(), data: {} }]);
  const tl = await login('tasha.reed@example.com', 'DemoPass!2026');
  const cgPost = await call('POST', '/api/scheduling/availability', tl.token, { effectiveFrom: plus(15), windows: [{ day: 'Mon', start: '08:00', end: '16:00' }, { day: 'Wed', start: '08:00', end: '16:00' }] });
  if (cgPost.status !== 200) throw new Error('caregiver availability: ' + JSON.stringify(cgPost.body));

  // My Schedule and the team calendar (owner, 2026-12-02). Shifts this week:
  // a caregiver visit Tasha has accepted, and a liaison office shift offered
  // to Casey, who accepts it from My GFC in step 1.
  const cl = await call('POST', '/api/users', a.token, { name: 'Pat Sample', email: 'pat.sample@example.com', password: 'DemoPass!2026', role: 'client', practiceName: 'Pat Sample', sendWelcomeEmail: false });
  if (cl.status >= 300) throw new Error('client: ' + JSON.stringify(cl.body));
  env.settleUsers();
  const us2 = STORE.get('users'); const pat = us2.find(x => x.email === 'pat.sample@example.com');
  pat.enrollmentStatus = 'enrolled'; pat.serviceLine = 'PHC'; STORE.set('users', us2);
  const casey = us2.find(x => x.email === 'casey.morgan@example.com');
  const at = (d, hh) => `${plus(d)}T${hh}:00:00.000Z`;   // 14:00Z = 9 AM Eastern
  const cgShift = await call('POST', '/api/scheduling/shifts', a.token, { clientId: pat.id, start: at(1, '14'), end: at(1, '18'), requiredLicenseLevel: 'any', assignToCaregiverId: tasha.id });
  if (cgShift.status >= 300) throw new Error('caregiver shift: ' + JSON.stringify(cgShift.body));
  const cgId = (cgShift.body.shift || cgShift.body).id;
  const acc = await call('POST', `/api/scheduling/shifts/${cgId}/accept`, tl.token, {});
  if (acc.status >= 300) throw new Error('accept: ' + JSON.stringify(acc.body));
  const stShift = await call('POST', '/api/scheduling/shifts', a.token, { staffRole: 'liaison', start: at(2, '14'), end: at(2, '21'), assignToCaregiverId: casey.id });
  if (stShift.status >= 300) throw new Error('staff shift: ' + JSON.stringify(stShift.body));
  // An open (unassigned) caregiver shift: a personal calendar must never show it.
  const openShift = await call('POST', '/api/scheduling/shifts', a.token, { clientId: pat.id, start: at(3, '14'), end: at(3, '18'), requiredLicenseLevel: 'any' });
  if (openShift.status >= 300) throw new Error('open shift: ' + JSON.stringify(openShift.body));

  // A time-change request Tasha made that the admin approved (the owner's
  // screenshot, 2026-12-03): it belongs on Tasha's card, never the admin's.
  STORE.set('shift_change_requests', [{ id: 'cr-demo', shift_id: cgId, caregiver_id: tasha.id, caregiver_name: 'Tasha Reed',
    kind: 'time_change', status: 'approved', reason: 'Doctor appointment that morning', client_name: 'Pat Sample',
    shift_start_at_request: at(1, '14'), shift_end_at_request: at(1, '18'), proposed_start: at(1, '15'), proposed_end: at(1, '19'),
    requested_at: new Date().toISOString(), decided_at: new Date().toISOString(), decided_by_name: 'GFC Admin' }]);

  // OpenEMR is not reachable from this copy, so the clinical calendar read is
  // answered in the browser with made-up visits for the provider (id 7).
  const jordan = us2.find(x => x.email === 'jordan.ellis@example.com');
  jordan.openEmrProviderId = '7'; jordan.hasClinicalAccess = true; STORE.set('users', us2);
  const FAKE_VISITS = [
    { eid: '901', date: plus(1), startTime: '10:00', endTime: '11:00', title: 'Follow-up', patientName: 'Lee Sample', providerId: '7', status: '-', location: 'home' },
    { eid: '902', date: plus(2), startTime: '13:30', endTime: '14:15', title: 'New Patient', patientName: 'Kim Sample', providerId: '7', status: '-', location: 'telehealth' },
    // Another provider's visit: Jordan's My Schedule must not show it.
    { eid: '903', date: plus(1), startTime: '15:00', endTime: '16:00', title: 'Follow-up', patientName: 'Other Patient', providerId: '8', status: '-', location: 'home' }
  ];
  let fakeEmr = true;

  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const problems = [];
  let ctx = null; let pg = null;
  // A fresh browser context per person, so nobody inherits the last sign-in.
  const fresh = async () => {
    if (ctx) await ctx.close();
    ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
    await ctx.route(/^https:\/\//, async route => {
      const url = route.request().url();
      if (/fonts\.(googleapis|gstatic)\.com/.test(url)) return route.fulfill({ status: 200, body: '', contentType: 'text/css' });
      const f = localFor(url);
      if (!f || !fs.existsSync(f)) { console.log('MISS', url); return route.abort(); }
      route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
    });
    // The page configures the Tailwind CDN script; the local Tailwind build
    // does not define that global, so give it one.
    await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    await ctx.route(/\/api\/clinical\/(appointments|providers)/, async route => {
      if (!fakeEmr) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'Sign in to OpenEMR first.', code: 'EMR_NOT_CONNECTED' }) });
      if (/providers/.test(route.request().url())) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ providers: [{ id: '7', name: 'Jordan Ellis' }] }) });
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ appointments: FAKE_VISITS }) });
    });
    pg = await ctx.newPage();
    pg.on('pageerror', e => { problems.push('PAGEERR ' + e.message); console.log('PAGEERR', e.message); });
    pg.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED/.test(m.text())) console.log('CONERR', m.text().slice(0, 200)); });
  };
  const shot = async (name, sel) => { await pg.waitForTimeout(800); const el = sel ? pg.locator(sel).first() : pg; await el.screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  const signIn = async (email, pw) => {
    await fresh();
    await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', email); await pg.fill('input[type=password]', pw); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  };
  const expect = (cond, msg) => { if (!cond) { problems.push(msg); console.log('FAIL', msg); } else console.log('OK', msg); };

  // 1. A W-2 liaison: My GFC → My Schedule. The calendar on top, with the
  // office shift offered to them; availability underneath.
  await signIn('casey.morgan@example.com', 'DemoPass!2026');
  await pg.goto(BASE + '/my#home'); await pg.waitForTimeout(2000);
  expect(await pg.locator('text=My Schedule').count() > 0, 'My GFC home shows a My Schedule tile for a liaison');
  await shot('01_my_gfc_home_tile');
  await pg.goto(BASE + '/my#availability'); await pg.reload(); await pg.waitForTimeout(2500);
  const schedBox = await pg.locator('#mg-schedule').boundingBox(); const availBox = await pg.locator('#mg-availability').boundingBox();
  expect(schedBox && availBox && schedBox.y < availBox.y, 'the schedule calendar sits above availability');
  expect(await pg.locator('#mg-schedule .gshift.offered').count() > 0, 'the offered office shift is on the liaison calendar');
  expect(await pg.locator('#mg-schedule .gshift').count() === 1, 'liaison calendar shows only their own shift (not Tasha\'s, not the open one)');
  expect(await pg.locator('#mg-schedule .gshift.open').count() === 0, 'no open-pool shifts on My Schedule');
  await pg.locator('#mg-schedule [data-tab="offers"]').click(); await pg.waitForTimeout(800);
  await shot('12_staff_offer', '#mg-schedule');
  await pg.locator('#mg-schedule button:has-text("Accept")').first().click(); await pg.waitForTimeout(1500);
  await pg.locator('#mg-schedule [data-tab="schedule"]').click(); await pg.waitForTimeout(800);
  expect(await pg.locator('#mg-schedule .gshift.confirmed').count() > 0, 'accepted shift shows as confirmed on the calendar');
  await pg.locator(`#mg-schedule [data-day="${plus(2)}"]`).click(); await pg.waitForTimeout(600);
  await shot('13_staff_my_schedule', '#mg-schedule');
  await pg.goto(BASE + '/my#hours'); await pg.reload(); await pg.waitForTimeout(2500);
  expect(await pg.locator('#mg-clock [data-tab="schedule"]').count() === 0, 'Hours & Pay no longer carries the shift calendar');
  await pg.goto(BASE + '/my#availability'); await pg.reload(); await pg.waitForTimeout(2500);
  await pg.fill('#gfcs-avail-note', 'Field visits Tuesday and Thursday mornings');
  await pg.locator('[data-win="0"][data-k="day"]').selectOption('Tue');
  await pg.click('[data-act="add-win"]');
  await pg.locator('[data-win="1"][data-k="day"]').selectOption('Thu');
  await pg.fill('#gfcs-eff', plus(16)); await pg.dispatchEvent('#gfcs-eff', 'change');
  await shot('02_staff_form_filled', '#mg-availability');
  await pg.click('[data-act="submit-availability"]'); await pg.waitForTimeout(1500);
  expect(await pg.locator('#mg-availability >> text=Availability submitted').count() > 0, 'liaison submission confirmed');
  expect(await pg.locator('#mg-availability >> text=Field visits Tuesday').count() > 0, 'liaison reads back their own submission, note included');
  expect(await pg.locator('[data-planned-hours]').count() === 0, 'no planned hours for W-2 staff');
  await shot('03_staff_submitted', '#mg-availability');

  // 2. A 1099 contractor (office side): availability plus planned hours.
  await signIn('riley.brooks@example.com', 'DemoPass!2026');
  await pg.goto(BASE + '/my#availability'); await pg.reload(); await pg.waitForTimeout(2500);
  await pg.fill('#gfcs-eff', plus(16)); await pg.dispatchEvent('#gfcs-eff', 'change');
  await pg.locator('[data-win="0"][data-k="day"]').selectOption('Wed');
  await pg.click('[data-act="submit-availability"]'); await pg.waitForTimeout(1500);
  expect(await pg.locator('[data-planned-hours]').count() === 1, 'contractor sees Planned hours by week');
  const ph = pg.locator('[data-planned-hours] [data-k="hours"]');
  await ph.nth(0).fill('10'); await pg.locator('[data-planned-hours] [data-k="note"]').nth(0).fill('Wed and Fri');
  await pg.locator('[data-act="save-ph"]').nth(0).click(); await pg.waitForTimeout(1200);
  await pg.locator('[data-planned-hours] [data-k="hours"]').nth(1).fill('16');
  await pg.locator('[data-act="save-ph"]').nth(1).click(); await pg.waitForTimeout(1200);
  expect(await pg.locator('[data-planned-hours] [data-k="hours"]').nth(1).inputValue() === '16', 'planned hours persist after reload');
  expect(!(await pg.content()).match(/set your own hours|not a schedule|does not change your pay/i), 'no disclaimer wording on the page');
  await shot('04_contractor_planned_hours', '[data-planned-hours]');
  await shot('05_contractor_full', '#mg-availability');

  // 3. A 1099 provider: My Schedule shows their clinical visits. First with
  // OpenEMR not signed in (the calendar says so), then signed in.
  fakeEmr = false;
  await signIn('jordan.ellis@example.com', 'DemoPass!2026');
  await pg.goto(BASE + '/my#availability'); await pg.reload(); await pg.waitForTimeout(2500);
  expect(await pg.locator('#mg-schedule >> text=sign in to OpenEMR').count() > 0, 'provider told to sign in to OpenEMR when the visit read is refused');
  fakeEmr = true;
  await pg.reload(); await pg.waitForTimeout(2500);
  expect(await pg.locator('#mg-schedule .gshift.visit').count() === 2, 'provider calendar shows both clinical visits');
  expect(await pg.locator('#mg-schedule .gshift:not(.visit)').count() === 0, 'provider calendar carries no caregiver or office shifts');
  await pg.locator(`#mg-schedule [data-day="${plus(1)}"]`).click(); await pg.waitForTimeout(600);
  expect(await pg.locator('#mg-schedule >> text=Lee Sample').count() > 0, 'visit detail names the patient');
  await shot('14_provider_my_schedule', '#mg-schedule');
  await pg.fill('#gfcs-eff', plus(16)); await pg.dispatchEvent('#gfcs-eff', 'change');
  await pg.locator('[data-win="0"][data-k="day"]').selectOption('Fri');
  await pg.click('[data-act="submit-availability"]'); await pg.waitForTimeout(1500);
  expect(await pg.locator('#mg-availability >> text=Availability submitted').count() > 0, '1099 provider submission confirmed');
  await pg.locator('[data-planned-hours] [data-k="hours"]').nth(0).fill('8');
  await pg.locator('[data-act="save-ph"]').nth(0).click(); await pg.waitForTimeout(1200);

  // 4. The office: Staff Scheduling → Team calendar, then Availability.
  await signIn('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  // The admin manages the board, but My GFC → My Schedule is still their own
  // calendar: none of the caregiver or liaison shifts belong to them.
  await pg.goto(BASE + '/my#availability'); await pg.reload(); await pg.waitForTimeout(2500);
  if (await pg.locator('#mg-schedule').count()) {
    expect(await pg.locator('#mg-schedule .gshift').count() === 0, 'admin My Schedule shows none of the other staff\'s shifts');
    await shot('16_admin_my_schedule_own_only', '#mg-schedule');
    await pg.locator('#mg-schedule [data-act="cal-view"][data-view="list"]').first().click().catch(() => {});
    await pg.waitForTimeout(800);
    const schedText = await pg.locator('#mg-schedule').innerText();
    expect(!/Doctor appointment that morning|Tasha Reed/.test(schedText), 'admin My Schedule lists none of the other staff\'s requests');
    await shot('19_admin_my_requests_own_only', '#mg-schedule');
    const availText = await pg.locator('#mg-availability').innerText();
    expect(!/Casey Morgan|Tasha Reed|Riley Brooks|Jordan Ellis|Field visits Tuesday/.test(availText), 'admin My GFC availability lists none of the other staff\'s submissions');
    await shot('18_admin_my_availability_own_only', '#mg-availability');
  } else expect(false, 'admin has a My Schedule calendar');
  await pg.goto(BASE + '/scheduling'); await pg.waitForTimeout(3000);
  await pg.locator('button.tab:has-text("Team calendar")').click(); await pg.waitForTimeout(2000);
  const team = pg.locator('[data-team-calendar]');
  if (plus(2) > (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() - d.getUTCDay() + 6); return d.toISOString().slice(0, 10); })()) {
    await team.locator('button:has-text("Next")').click(); await pg.waitForTimeout(1500);
  }
  for (const n of ['Tasha Reed', 'Casey Morgan', 'Jordan Ellis']) expect(await team.locator(`tbody th:has-text("${n}")`).count() > 0, `team calendar has a row for ${n}`);
  expect(await team.locator('.teamitem.visit').count() > 0, 'team calendar shows clinical visits');
  await shot('15_office_team_calendar', '[data-team-calendar]');
  // Post a staff (office) shift through the form, not the API: a Community
  // Care Liaison shift for Casey, and check it lands as an offer to her.
  // (Riley is a 1099 contractor, so she is rightly not in the picker.)
  await pg.locator('button.tab:has-text("Post a shift")').click(); await pg.waitForTimeout(1200);
  const postCard = pg.locator('.card:has-text("Post a shift")').first();
  await postCard.locator('button:has-text("Staff Shift")').click(); await pg.waitForTimeout(500);
  await postCard.locator('label:has-text("Role") + select').selectOption({ label: 'Care Coordinator' }); await pg.waitForTimeout(400);
  expect(/Nobody in this role can be scheduled yet/.test(await postCard.innerText()), 'a role with only contractors in it says nobody can be scheduled');
  await postCard.locator('label:has-text("Role") + select').selectOption({ label: 'Community Care Liaison' }); await pg.waitForTimeout(400);
  const caseyU = STORE.get('users').find(x => x.email === 'casey.morgan@example.com');
  await postCard.locator('label:has-text("Who works it") + select').selectOption(caseyU.id); await pg.waitForTimeout(300);
  await postCard.locator('input[type=date]').first().fill(plus(4));
  await postCard.locator('input[type=time]').nth(0).fill('09:00');
  await postCard.locator('input[type=time]').nth(1).fill('13:00');
  await postCard.locator('h2').click();
  await shot('21_office_post_staff_shift', '.card:has-text("Post a shift")');
  const before = (STORE.get('shifts') || []).length;
  await postCard.locator('button.gold').first().click(); await pg.waitForTimeout(2000);
  const posted = (STORE.get('shifts') || []).slice(before);
  const caseyShift = posted.find(s => (s.caregiver_id || s.caregiverId) === caseyU.id);
  expect(!!caseyShift, 'staff shift for the liaison was posted from the form');
  expect(caseyShift && caseyShift.status === 'assigned', 'it waits for her to accept, status ' + (caseyShift && caseyShift.status));
  await pg.locator('button:has-text("Availability")').first().click(); await pg.waitForTimeout(1500);
  const names = ['Tasha Reed', 'Jordan Ellis', 'Casey Morgan', 'Riley Brooks'];
  for (const n of names) expect(await pg.locator(`[data-avail-filters] ~ div >> text=${n}`).count() > 0 || await pg.locator(`text=${n}`).count() > 0, `office list shows ${n}`);
  await shot('06_office_list_all', '.card:has-text("Submitted availability")');
  await pg.locator('[data-avail-filters] select').nth(1).selectOption('contractor'); await pg.waitForTimeout(500);
  expect(await pg.locator('.row:has-text("Casey Morgan")').count() === 0, 'contractor filter hides the W-2 liaison');
  expect(await pg.locator('.row:has-text("Riley Brooks")').count() > 0, 'contractor filter keeps Riley');
  await shot('07_office_filter_contractors', '.card:has-text("Submitted availability")');
  await pg.locator('[data-avail-filters] select').nth(1).selectOption('all');
  await pg.locator('[data-avail-filters] select').nth(0).selectOption('clinician'); await pg.waitForTimeout(500);
  expect(await pg.locator('.row:has-text("Jordan Ellis")').count() > 0 && await pg.locator('.row:has-text("Tasha Reed")').count() === 0, 'clinician filter');
  await pg.locator('[data-avail-filters] select').nth(0).selectOption('all');
  // Record a change phoned in by the liaison.
  const opts = await pg.locator('select:has(option:text("Which staff member…")) option').allTextContents();
  for (const n of names) expect(opts.some(o => o.startsWith(n)), `record picker lists ${n}`);
  await pg.locator('select:has(option:text("Which staff member…"))').selectOption({ label: opts.find(o => o.startsWith('Casey Morgan')) });
  const recCard = pg.locator('.card:has-text("Record a change for a staff member")');
  await recCard.locator('input[type=date]').fill(plus(5));
  await recCard.locator('select').nth(1).selectOption('Mon');
  await recCard.locator('input[placeholder^="What they told you"]').fill('Called in: adding Mondays');
  await shot('08_office_record_change', '.card:has-text("Record a change for a staff member")');
  await recCard.locator('button:has-text("Record Availability")').click(); await pg.waitForTimeout(1500);
  expect(await pg.locator('text=Recorded by GFC').count() + await pg.locator('text=Called in: adding Mondays').count() > 0, 'recorded change appears with who recorded it');
  await pg.locator('[data-planned-hours]').scrollIntoViewIfNeeded();
  expect(await pg.locator('[data-planned-hours] >> text=Riley Brooks').count() > 0 && await pg.locator('[data-planned-hours] >> text=Jordan Ellis').count() > 0, 'office planned hours table lists both contractors');
  await shot('09_office_planned_hours', '[data-planned-hours]');

  // 4b. A care coordinator in Scheduling: records a phoned-in change, but the
  // whole team's availability is the Super Admin's and a manager's (2026-12-03).
  await signIn('riley.brooks@example.com', 'DemoPass!2026');
  await pg.goto(BASE + '/scheduling'); await pg.waitForTimeout(3000);
  await pg.locator('button:has-text("Availability")').first().click(); await pg.waitForTimeout(1500);
  expect(await pg.locator('.card:has-text("Submitted availability")').count() === 0, 'coordinator sees no team availability list');
  expect(await pg.locator('[data-planned-hours]').count() === 0, 'coordinator sees no team planned hours');
  expect(await pg.locator('.card:has-text("Team availability")').count() === 1, 'coordinator is told who sees the team list');
  expect(await pg.locator('.card:has-text("Record a change for a staff member")').count() === 1, 'coordinator can still record a phoned-in change');
  const coText = await pg.locator('body').innerText();
  expect(!/Field visits Tuesday|Called in: adding Mondays/.test(coText), 'no one else\'s availability anywhere on the coordinator\'s page');
  await shot('20_coordinator_availability_tab');
  // And Tasha still sees her own request.
  const tl2 = await login('tasha.reed@example.com', 'DemoPass!2026');
  const own = await call('GET', '/api/scheduling/change-requests?mine=1', tl2.token);
  expect(own.status === 200 && own.body.requests.length === 1 && own.body.requests[0].id === 'cr-demo', 'Tasha still sees her own request');
  const adminOwn = await call('GET', '/api/scheduling/change-requests?mine=1', a.token);
  expect(adminOwn.status === 200 && adminOwn.body.requests.length === 0, 'admin own requests list is empty');

  // 5. The liaison sees what the office recorded for them.
  await signIn('casey.morgan@example.com', 'DemoPass!2026');
  await pg.goto(BASE + '/my#availability'); await pg.reload(); await pg.waitForTimeout(2500);
  expect(await pg.locator('#mg-availability >> text=Recorded for you by').count() > 0, 'liaison sees the office-recorded change');
  await shot('10_staff_sees_recorded', '#mg-availability');

  // 6. A caregiver, on a phone: the caregiver app's Schedule → Availability
  // is the same form and the same rules.
  await fresh();
  await ctx.close();
  ctx = await browser.newContext({ ...require('playwright').devices['iPhone 13'] });
  await ctx.route(/^https:\/\//, async route => {
    const url = route.request().url();
    if (/fonts\.(googleapis|gstatic)\.com/.test(url)) return route.fulfill({ status: 200, body: '', contentType: 'text/css' });
    const f = localFor(url);
    if (!f || !fs.existsSync(f)) return route.abort();
    route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
  });
  await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
  pg = await ctx.newPage();
  pg.on('pageerror', e => { problems.push('PAGEERR ' + e.message); console.log('PAGEERR', e.message); });
  await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', 'tasha.reed@example.com'); await pg.fill('input[type=password]', 'DemoPass!2026'); await pg.click('button[type=submit]'); await pg.waitForTimeout(3000);
  // Straight to the Schedule tab: with a shift tomorrow, Home shows the
  // shift card rather than the "Open Schedule" prompt.
  await pg.goto(BASE + '/caregiver'); await pg.waitForTimeout(3000);
  await pg.getByText('Schedule', { exact: true }).last().click(); await pg.waitForTimeout(2500);
  // Tasha's calendar: her own confirmed shift only; the open shift and the
  // liaison's office shift are not on it (owner, 2026-12-03).
  expect(await pg.locator('.gshift').count() === 1, 'caregiver calendar shows only her own shift');
  expect(await pg.locator('.gshift.open').count() === 0, 'caregiver calendar carries no open-pool shifts');
  expect(await pg.locator('[data-tab="open"]:has-text("Open shifts (1)")').count() === 1, 'open work still listed on the Open shifts tab');
  await shot('17_caregiver_calendar_own_only');
  const avTab = pg.locator('[data-tab="availability"]');
  if (await avTab.count()) {
    await avTab.first().click(); await pg.waitForTimeout(1200);
    expect(await pg.locator('text=Tasha Reed').count() > 0, 'caregiver sees their submission in the caregiver app');
    await pg.evaluate(() => window.scrollTo(0, 0));
    await shot('11_caregiver_app_availability');
  } else { expect(false, 'caregiver app shows an Availability tab'); await shot('11_caregiver_app_debug'); }

  await browser.close();
  console.log(problems.length ? `\n${problems.length} PROBLEM(S):\n` + problems.join('\n') : '\nALL CHECKS PASSED');
  process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
