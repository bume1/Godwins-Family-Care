// End-to-end check + screenshots: Care Team is staff only and Care Update is
// the patient's conversation, with the sender choosing which other family get
// it (owner, 2026-12-07). Driven as each role through the REAL app on an
// in-memory store with made-up people. TEST DATA ONLY.
// Run: CDN_PKGS=/path/with/node_modules node scripts/demo/verify_care_update_visibility.js <outDir>
const fs = require('fs'); const path = require('path');
const env = require('./demo_env');
const OUT = process.argv[2] || path.join(__dirname, 'out', 'care-update-visibility');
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
  const PW = 'DemoPass!2026';
  const mk = async (body) => {
    const r = await call('POST', '/api/users', a.token, { password: PW, sendWelcomeEmail: false, ...body });
    if (r.status >= 300) throw new Error(`${body.email}: ${JSON.stringify(r.body)}`);
  };
  await mk({ name: 'TEST Jordan Ellis', email: 'jordan.ellis@example.com', accountType: 'provider' });
  await mk({ name: 'TEST Casey Ward', email: 'casey.ward@example.com', accountType: 'coordinator' });
  await mk({ name: 'TEST Tasha Reed', email: 'tasha.reed@example.com', accountType: 'caregiver', licenseLevel: 'cna' });
  await mk({ name: 'TEST Pat Sample', email: 'pat.sample@example.com', role: 'client', practiceName: 'TEST Pat Sample' });
  await mk({ name: 'TEST Chris Sample', email: 'chris.sample@example.com', accountType: 'family' });
  await mk({ name: 'TEST Robin Sample', email: 'robin.sample@example.com', accountType: 'family' });
  env.settleUsers();
  let users = STORE.get('users');
  const by = (e) => users.find(u => u.email === e);
  const pat = by('pat.sample@example.com');
  pat.consents = { npp: 'signed', roiFamily: 'signed', serviceAgreement: 'signed', billOfRights: 'signed' };
  pat.serviceLine = 'IHPC'; pat.enrollmentStatus = 'enrolled'; pat.submittedAt = new Date().toISOString();
  pat.careTeam = { assignedFNPs: [by('jordan.ellis@example.com').id], careCoordinators: [by('casey.ward@example.com').id], primaryCaregiver: by('tasha.reed@example.com').id };
  Object.assign(by('chris.sample@example.com'), { familyLinks: [{ clientId: pat.id, isPoa: true, relationship: 'Son', via: 'admin' }], familyOfClientId: pat.id, familyIsPoa: true });
  Object.assign(by('robin.sample@example.com'), { familyLinks: [{ clientId: pat.id, isPoa: false, relationship: 'Niece', via: 'admin' }], familyOfClientId: pat.id, familyIsPoa: false });
  for (const u of users) u.welcomeDone = true;
  STORE.set('users', users);

  const problems = [];
  const expect = (cond, msg) => { if (!cond) { problems.push(msg); console.log('FAIL', msg); } else console.log('OK', msg); };

  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  let ctx = null; let pg = null;
  const fresh = async (mobile) => {
    if (ctx) await ctx.close();
    ctx = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true } : { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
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
  };
  const shot = async (name, full) => { await pg.waitForTimeout(700); await pg.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: !!full }); console.log('SHOT', name); };
  const signIn = async (email, pw, mobile) => {
    await fresh(mobile);
    await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', email); await pg.fill('input[type=password]', pw); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  };
  const text = async () => pg.locator('body').innerText();
  const office = async () => {
    await pg.goto(BASE + '/messages'); await pg.waitForSelector('#gfc-messaging-office .mcard', { timeout: 15000 });
    const pick = pg.locator('[data-client-pick]');
    if (await pick.count()) { await pick.selectOption({ label: 'TEST Pat Sample' }); await pg.waitForTimeout(1200); }
  };
  const typeMsg = async (words) => { const ed = pg.locator('[data-editor], .meditor, textarea.minput').first(); await ed.click(); await pg.keyboard.type(words); };

  // ---- Provider: a Care Update (patient + POA locked, Robin unticked) ----
  await signIn('jordan.ellis@example.com', PW);
  await office();
  await shot('01-provider-start-buttons');
  const startTxt = await text();
  expect(/Care Team[\s\S]{0,80}Staff on the care team only/.test(startTxt), 'Start button: Care Team says staff only');
  expect(/Care Update[\s\S]{0,80}Patient sees this/.test(startTxt), 'Start button: Care Update carries the "Patient sees this" badge');
  await pg.click('[data-compose="care_update"]'); await pg.waitForTimeout(600);
  const boxes = async () => pg.$$eval('[data-recipient]', els => els.map(e => ({ id: e.getAttribute('data-recipient'), on: e.checked, locked: e.disabled, label: e.parentElement.innerText.trim() })));
  let b = await boxes();
  const row = (name) => b.find(x => x.label.includes(name)) || {};
  expect(row('TEST Pat Sample').on && row('TEST Pat Sample').locked, 'Care Update: the patient is ticked and locked');
  expect(row('TEST Chris Sample').on && row('TEST Chris Sample').locked && /POA/.test(row('TEST Chris Sample').label), 'Care Update: the POA is ticked and locked');
  expect(row('TEST Robin Sample').id && !row('TEST Robin Sample').on && !row('TEST Robin Sample').locked, 'Care Update: other family is offered, unticked');
  expect(!b.some(x => /Tasha|Casey/.test(x.label)), 'Care Update: the care team is not a choice');
  expect(!/Untick anyone|Care Team without the patient|Everyone ticked gets it/.test(await text()), 'no instruction text in the composer');
  await typeMsg('Your lab results came back normal. No changes to your medicines.');
  await shot('02-provider-care-update-recipients');
  await pg.click('[data-send]'); await pg.waitForTimeout(1500);
  expect(/Message sent/.test(await text()), 'Care Update sent');

  // ---- Provider: a Care Team note (staff only) ----
  await pg.click('[data-compose="care_team"]'); await pg.waitForTimeout(600);
  b = await boxes();
  expect(b.length === 2 && b.some(x => /TEST Casey Ward/.test(x.label)) && b.some(x => /TEST Tasha Reed/.test(x.label)), 'Care Team: only the care team is offered (coordinator and caregiver)');
  expect(!b.some(x => /Pat Sample|Chris Sample|Robin Sample/.test(x.label)), 'Care Team: nobody on the patient side is offered');
  await typeMsg('Internal: watch her sodium. Recheck BMP Friday.');
  await shot('03-provider-care-team-recipients');
  await pg.click('[data-send]'); await pg.waitForTimeout(1500);
  await shot('04-provider-thread-list');

  // ---- API: who reads what ----
  const tok = {};
  for (const e of ['pat.sample@example.com', 'chris.sample@example.com', 'robin.sample@example.com', 'tasha.reed@example.com', 'casey.ward@example.com', 'jordan.ellis@example.com']) tok[e] = (await login(e, PW)).token;
  const list = async (e) => ((await call('GET', '/api/messaging/threads', tok[e])).body || {}).threads || [];
  const chans = async (e) => (await list(e)).map(t => t.channel).sort();
  expect(JSON.stringify(await chans('pat.sample@example.com')) === '["care_update"]', 'Patient lists the Care Update only');
  expect(JSON.stringify(await chans('chris.sample@example.com')) === '["care_update"]', 'POA lists the Care Update only');
  expect((await chans('robin.sample@example.com')).length === 0, 'Family not ticked lists nothing');
  expect(JSON.stringify(await chans('tasha.reed@example.com')) === '["care_team"]', 'Caregiver lists the Care Team note only');
  expect(JSON.stringify(await chans('casey.ward@example.com')) === '["care_team","care_update"]', 'Coordinator on the care team lists both');
  const teamId = (await list('jordan.ellis@example.com')).find(t => t.channel === 'care_team').id;
  for (const e of ['pat.sample@example.com', 'chris.sample@example.com', 'robin.sample@example.com']) {
    expect((await call('GET', `/api/messaging/threads/${teamId}`, tok[e])).status === 403, `${e.split('.')[0]} is refused the Care Team note by the server (403)`);
  }
  const patCh = ((await call('GET', '/api/messaging/channels', tok['pat.sample@example.com'])).body || {}).channels || [];
  expect(patCh.some(c => c.id === 'care_update') && !patCh.some(c => c.id === 'care_team'), 'Patient may start a Care Update and is never offered Care Team');
  const leak = await call('POST', '/api/messaging/threads', tok['jordan.ellis@example.com'], { channel: 'care_team', clientId: pat.id, body: 'x', recipientIds: [pat.id] });
  expect(leak.status === 400, 'Server refuses a Care Team message addressed to the patient');
  // Email/text notices: none to the patient side for the Care Team note.
  const q = STORE.get('notification_queue') || STORE.get('notifications_queue') || [];
  console.log('queue keys sample', Object.keys(q[0] || {}).join(','));

  // ---- Patient (phone) ----
  await signIn('pat.sample@example.com', PW, true);
  await pg.goto(BASE + '/portal#messages'); await pg.waitForSelector('[data-open]', { timeout: 15000 }).catch(() => {}); await pg.waitForTimeout(500);
  const pt = await text();
  expect(/Care Update/.test(pt) && !/sodium|Internal:/.test(pt), 'Patient portal: the Care Update shows, the internal note does not');
  await shot('05-patient-messages-phone');
  const ask = pg.locator('button', { hasText: 'Ask a Question' });
  if (await ask.count()) { await ask.first().click(); await pg.waitForTimeout(1500); }
  const at = await text();
  expect(/Care Update/.test(at) && !/\bCare Team\b/.test(at.replace(/your care team/gi, '')), 'Patient "Ask a Question": Care Update offered, Care Team not');
  await shot('06-patient-ask-a-question-phone');

  // ---- POA ----
  await signIn('chris.sample@example.com', PW, true);
  await pg.goto(BASE + '/portal#messages'); await pg.waitForSelector('[data-open]', { timeout: 15000 }).catch(() => {}); await pg.waitForTimeout(500);
  const pp = await text();
  expect(/Care Update/.test(pp) && !/sodium|Internal:/.test(pp), 'POA portal: the Care Update shows, the internal note does not');
  await shot('07-poa-messages-phone');

  // ---- Provider ticks Robin on a second Care Update ----
  await signIn('jordan.ellis@example.com', PW);
  await office();
  await pg.click('[data-compose="care_update"]'); await pg.waitForTimeout(600);
  await pg.click('[data-recipient]:not([disabled]) >> nth=0');
  await typeMsg('Pat did well at today\'s visit. Next visit is in two weeks.');
  await shot('08-provider-care-update-family-ticked');
  await pg.click('[data-send]'); await pg.waitForTimeout(1500);
  expect((await chans('robin.sample@example.com')).length === 1, 'Family ticked on the second Care Update now lists it');

  await signIn('robin.sample@example.com', PW, true);
  await pg.goto(BASE + '/portal#messages'); await pg.waitForSelector('[data-open]', { timeout: 15000 }).catch(() => {}); await pg.waitForTimeout(500);
  const rt = await text();
  expect(/Care Update/.test(rt) && !/lab results|sodium/.test(rt), 'Family portal: only the Care Update she was ticked on');
  await shot('09-family-messages-phone');

  // ---- Caregiver ----
  await signIn('tasha.reed@example.com', PW, true);
  await pg.goto(BASE + '/messages'); await pg.waitForTimeout(3000);
  const ct = await text();
  expect(/Care Team/.test(ct) && !/Care Update/.test(ct), 'Caregiver: the Care Team note, no Care Update');
  await shot('10-caregiver-messages-phone');

  // ---- Coordinator opens the Care Team note ----
  await signIn('casey.ward@example.com', PW);
  await office();
  await pg.click(`[data-open="${teamId}"]`); await pg.waitForTimeout(1200);
  const cc = await text();
  expect(/sodium/.test(cc) && !/Patient sees this/.test(cc), 'Coordinator: reads the Care Team note, no patient badge');
  await shot('11-coordinator-care-team-thread');

  await browser.close();
  console.log(problems.length ? `\n${problems.length} PROBLEM(S)` : '\nALL CHECKS PASSED');
  process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
