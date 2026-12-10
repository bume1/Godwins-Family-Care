// End-to-end check + screenshots: staff bios on the About page and
// testimonials on the Home page, chosen in the Admin Hub's Website page
// (owner, 2026-12-10). Boots the REAL app on an in-memory store with made-up
// people and a stubbed Drive. TEST DATA ONLY.
// Run: CDN_PKGS=/tmp/cdnpkgs PLAYWRIGHT_MODULE=/tmp/pw/node_modules/playwright \
//      node scripts/demo/verify_website_showcase.js <outDir>
const fs = require('fs'); const path = require('path');
const env = require('./demo_env');
const OUT = process.argv[2] || path.join(__dirname, 'out', 'website-showcase');
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');

// Drive, stubbed in memory: the headshot upload and read-back.
const drive = require('../../googledrive');
const FILES = new Map(); let n = 0;
drive.uploadStaffDocumentFile = async (role, person, name, buf) => { const id = `stub-${++n}`; FILES.set(id, buf); return { fileId: id }; };
drive.downloadFileBuffer = async (id) => { if (!FILES.has(id)) throw new Error('no file'); return FILES.get(id); };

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
  const people = [
    ['Jordan Hale', 'jordan.hale@example.com', 'provider', 'Family Nurse Practitioner, FNP-C', 'TEST Jordan has cared for older adults at home for twelve years, with a focus on heart failure and diabetes.\n\nOutside of work, Jordan volunteers with a local senior center.'],
    ['Riley Moss', 'riley.moss@example.com', 'coordinator', 'Care Coordinator', 'TEST Riley keeps every visit, refill and referral on track for our families.'],
    ['Bethel Godwins', 'bethel.test@example.com', 'provider', 'Clinical Director', 'TEST leadership bio.'],
    ['Casey Ward', 'casey.ward@example.com', 'manager', '', ''],
  ];
  for (const [name, email, accountType] of people) {
    const r = await call('POST', '/api/users', a.token, { name, email, password: PW, accountType, sendWelcomeEmail: false });
    if (r.status >= 300) throw new Error(`${email}: ${JSON.stringify(r.body)}`);
  }
  env.settleUsers();
  const users = STORE.get('users'); for (const u of users) u.welcomeDone = true; STORE.set('users', users);

  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome' });

  // A made-up headshot (initials on a soft background), drawn in the browser.
  const pic = await browser.newPage({ viewport: { width: 400, height: 400 } });
  const headshot = async (initials, bg) => {
    await pic.setContent(`<body style="margin:0"><div style="width:400px;height:400px;background:${bg};display:flex;align-items:center;justify-content:center;font:600 150px Georgia;color:#fff">${initials}</div></body>`);
    return pic.screenshot({ type: 'png' });
  };

  // Staff fill in their bios and photos through the real routes.
  for (const [name, email, , title, bio] of people.filter(p => p[4])) {
    const s = await login(email, PW);
    const r = await call('PUT', '/api/my/bio', s.token, { title, bio });
    expect(r.status === 200, `${name} saves a bio`);
    const fd = new FormData();
    fd.append('file', new Blob([await headshot(name.split(' ').map(w => w[0]).join(''), name.startsWith('Jordan') ? '#4F7C8A' : '#8A6F4F')], { type: 'image/png' }), 'me.png');
    const up = await fetch(BASE + '/api/my/bio/headshot', { method: 'POST', headers: { Authorization: `Bearer ${s.token}` }, body: fd });
    expect(up.status === 200, `${name} uploads a headshot`);
  }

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
  const shot = async (name, loc) => { await pg.waitForTimeout(600); await (loc || pg).screenshot({ path: path.join(OUT, `${name}.png`), ...(loc ? {} : { fullPage: false }) }); console.log('SHOT', name); };
  const signIn = async (email, pw) => {
    await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', email); await pg.fill('input[type=password]', pw);
    await pg.click('button[type=submit]'); await pg.waitForTimeout(2500);
  };

  // ---- the public form: a family member gives signed permission ----
  for (const [label, size] of [['desktop', { width: 1360, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    await fresh(size);
    await pg.goto(BASE + '/site/feedback?src=dec-2026-patients'); await pg.waitForTimeout(1200);
    await pg.check('input[name=who][value=family]');
    await pg.click('label[for=r5]');
    await pg.fill('textarea[name=comments]', label === 'desktop'
      ? 'TEST Our nurse practitioner caught my mother\'s medication problem on the first visit. The whole team treats her like family.'
      : 'TEST Kind, on time, and they explain everything.');
    await pg.fill('input[name=firstName]', label === 'desktop' ? 'Dana' : 'Lee'); await pg.fill('input[name=lastName]', 'Sample');
    await pg.check('input[name=publishOk]');
    await pg.click('button[type=submit]'); await pg.waitForTimeout(1000);
    expect(/full name to sign/.test(await pg.locator('#gfc-msg').innerText()), `${label}: permission without a signature is refused with a plain reason`);
    await pg.fill('input[name=consentName]', label === 'desktop' ? 'Dana Sample' : 'Lee Sample');
    const share = pg.locator('#gfc-share'); await share.scrollIntoViewIfNeeded();
    await shot(`public-01-permission-${label}`, share);
    await pg.click('button[type=submit]'); await pg.waitForTimeout(1200);
    expect(await pg.locator('#gfc-done').isVisible(), `${label}: the thank-you shows`);
    const last = (STORE.get('website_feedback') || []).slice(-1)[0];
    expect(last.publishOk && last.publishConsent && last.publishConsent.version === 2 && /Sample/.test(last.publishConsent.signedName), `${label}: the signed permission is stored with its words and name`);
  }
  // A veteran can give permission, and is told their name is never shown.
  await fresh({ width: 390, height: 844 });
  await pg.goto(BASE + '/site/feedback/veterans'); await pg.waitForTimeout(900);
  expect(await pg.locator('#gfc-share').isVisible(), 'the veteran link offers the share permission');
  await pg.check('input[name=publishOk]'); await pg.waitForTimeout(300);
  expect(!(await pg.locator('#gfc-nameas-choice').isVisible()) && await pg.locator('#gfc-vet-name').isVisible(), 'a veteran gets no name choice, and is told the name is never shown');
  await pg.locator('#gfc-share').scrollIntoViewIfNeeded();
  await shot('public-04-veteran-permission-phone', pg.locator('#gfc-share'));
  // Older responses and a veteran, as they would sit in the live list.
  const rows = STORE.get('website_feedback');
  rows.push({ id: 'old-family', who: 'family', rating: 5, comments: 'TEST Older response on the earlier checkbox.', publishOk: true, displayName: 'Old F.', at: '2026-12-01T12:00:00Z', src: '' });
  rows.push({ id: 'old-seminar', who: 'seminar', rating: 5, comments: 'TEST The Medicare talk finally made sense of Part B for me.', publishOk: true, displayName: 'Sam T.', at: '2026-12-02T12:00:00Z', src: 'sanford-dec-2026' });
  rows.push({ id: 'vet', who: 'veteran', rating: 5, comments: 'TEST veteran comment.', publishOk: true, displayName: 'Vet V.', at: '2026-12-03T12:00:00Z', src: 'ves' });
  STORE.set('website_feedback', rows);

  // ---- the Admin Hub: the Website page ----
  for (const [label, size] of [['desktop', { width: 1360, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    await fresh(size);
    await signIn('admin@godwinsfamilycarellc.com', 'gfcforever2026');
    await pg.goto(BASE + '/admin'); await pg.waitForTimeout(3000);
    // Desktop: the sidebar. Phone: the Dashboard tile (the phone menu fits five).
    const nav = label === 'desktop' ? pg.locator('.mg-side button', { hasText: 'Website' }) : pg.locator('.mg-tile', { hasText: 'Website' });
    expect(await nav.count() === 1, `${label}: the Admin Hub offers Website`);
    await nav.click(); await pg.waitForTimeout(2500);
    const t = await pg.locator('body').innerText();
    expect(/Team Bios on the About Page/.test(t) && /Testimonials on the Home Page/.test(t), `${label}: both lists show`);
    expect(/Jordan Hale/.test(t) && /Riley Moss/.test(t), `${label}: staff with bios are listed`);
    expect(!/Casey Ward/.test(t), `${label}: staff without a bio are not`);
    expect(/In Leadership/.test(t), `${label}: a leadership name is marked`);
    expect(/Shown as Anonymous · Veteran/.test(t), `${label}: the veteran response shows as Anonymous · Veteran`);
    expect(/Shown as Sam T\. · Seminar attendee, in Long-Term Care Seminars/.test(t), `${label}: the seminar response says it goes in the seminar section`);
    expect(/Our Team/i.test(t) && !/Our Care Team/i.test(t), `${label}: the section is called Our Team`);
    expect(/needs the signed permission before/.test(t), `${label}: the older family response says it needs the signed permission`);
    const sideways = await pg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    expect(!sideways, `${label}: nothing scrolls sideways`);
    if (label === 'desktop') {
      await shot('admin-01-website-before');
      const jordan = pg.locator('[data-member-row]', { hasText: 'Jordan Hale' });
      expect(await jordan.locator('button', { hasText: /^Publish$/ }).count() === 1, 'Jordan has Publish');
      const bethel = pg.locator('[data-member-row]', { hasText: 'Bethel Godwins' });
      expect(await bethel.locator('button', { hasText: /^Publish$/ }).count() === 0, 'leadership has no Publish button');
      await jordan.locator('button', { hasText: /^Publish$/ }).click(); await pg.waitForTimeout(1500);
      await pg.locator('[data-member-row]', { hasText: 'Riley Moss' }).locator('button', { hasText: /^Publish$/ }).click(); await pg.waitForTimeout(1500);
      for (const who of ['Dana S.', 'Lee S.', 'Sam T.', 'Anonymous · Veteran']) {
        await pg.locator('[data-testimonial-row]', { hasText: who }).locator('button', { hasText: 'Show on Website' }).click(); await pg.waitForTimeout(1200);
      }
      const t2 = await pg.locator('body').innerText();
      expect((t2.match(/On the website/g) || []).length >= 6, 'two bios and four testimonials read "On the website"');
      await shot('admin-02-website-published');
      await pg.locator('[data-testid=website-testimonials]').scrollIntoViewIfNeeded();
      await shot('admin-03-testimonials');
    } else {
      await shot('admin-04-website-phone');
    }
  }
  // A manager cannot reach the route.
  const casey = await login('casey.ward@example.com', PW);
  expect((await call('GET', '/api/gfc/admin/website', casey.token)).status === 403, 'a manager is refused the Website page');

  // ---- the public pages ----
  for (const [label, size] of [['desktop', { width: 1360, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    await fresh(size);
    await pg.goto(BASE + '/site/about'); await pg.waitForTimeout(1500);
    const team = pg.locator('#our-team');
    expect(await team.count() === 1 && /Our Team/i.test(await team.innerText()) && !/Our Care Team/i.test(await team.innerText()), `${label}: About has Our Team`);
    const tt = await team.innerText();
    expect(/Jordan Hale/.test(tt) && /Riley Moss/.test(tt) && !/Bethel/.test(tt), `${label}: the two published bios, and not leadership`);
    await team.scrollIntoViewIfNeeded(); await pg.waitForTimeout(800);
    const imgOk = await pg.evaluate(() => [...document.querySelectorAll('#our-team img')].every(i => i.complete && i.naturalWidth > 0));
    expect(imgOk, `${label}: the headshots load`);
    // The page header has a pre-existing overflow when its scripts are
    // blocked here, so the check is on the new section itself.
    const fits = await pg.evaluate(() => [...document.querySelectorAll('#our-team *')].every(e => e.getBoundingClientRect().right <= window.innerWidth + 1));
    expect(fits, `${label}: Our Team fits the screen`);
    await team.scrollIntoViewIfNeeded();
    await shot(`public-02-about-team-${label}`, team);
    await pg.goto(BASE + '/site/'); await pg.waitForTimeout(1500);
    const stories = pg.locator('#stories');
    const st = await stories.innerText();
    expect(/Florence/.test(st) && /caught my mother/.test(st), `${label}: Home keeps the existing stories and adds the published ones`);
    expect(/veteran comment/.test(st) && /Anonymous/.test(st) && /Veteran/.test(st) && !/Vet V\./.test(st), `${label}: the veteran quote shows without a name`);
    expect(!/Part B/.test(st), `${label}: seminar feedback is not in the family stories`);
    expect(!/Older response/.test(st), `${label}: nothing ineligible is shown`);
    expect(!/Dana Sample/.test(st), `${label}: the signed full name is never public`);
    expect(/Share your experience/.test(st), `${label}: the footer links to the feedback form`);
    await stories.scrollIntoViewIfNeeded();
    await shot(`public-03-home-stories-${label}`, stories);
    const sem = pg.locator('#ltc-seminars');
    expect(await sem.count() === 1, `${label}: Home has the Long-Term Care Seminars section`);
    const semT = await sem.innerText();
    expect(/Part B/.test(semT) && /Sam T\./.test(semT), `${label}: seminar feedback sits in the seminar section`);
    expect(!/wellness exam/i.test(semT), `${label}: no wellness exam content`);
    await sem.scrollIntoViewIfNeeded(); await pg.waitForTimeout(800);
    expect(await pg.evaluate(() => { const i = document.querySelector('#ltc-seminars img'); return !!i && i.complete && i.naturalWidth > 0; }), `${label}: the flyer image loads`);
    expect(await pg.evaluate(() => [...document.querySelectorAll('#ltc-seminars *')].every(e => e.getBoundingClientRect().right <= window.innerWidth + 1)), `${label}: the seminar section fits the screen`);
    await shot(`public-05-home-seminars-${label}`, sem);
  }

  // ---- a staff edit waits for approval ----
  const j = await login('jordan.hale@example.com', PW);
  await call('PUT', '/api/my/bio', j.token, { title: 'Family Nurse Practitioner, FNP-C', bio: 'TEST An edited bio not yet approved.' });
  await new Promise(r => setTimeout(r, 200));
  const mine = await call('GET', '/api/my/bio', j.token);
  expect(mine.body.onWebsite && mine.body.websiteUpdatePending, 'the staff member sees their update is waiting');
  await fresh();
  await pg.goto(BASE + '/site/about'); await pg.waitForTimeout(1200);
  expect(!/edited bio not yet approved/.test(await pg.locator('#our-team').innerText()), 'the About page keeps the published words until approved');
  await signIn('jordan.hale@example.com', PW);
  await pg.goto(BASE + '/my#account'); await pg.waitForTimeout(3000);
  await pg.locator('.mg-side button', { hasText: 'My Profile' }).click(); await pg.waitForTimeout(2000);
  const chip = pg.locator('[data-bio-status]');
  expect(await chip.count() === 1 && /waiting for approval/.test(await chip.innerText()), 'My GFC shows "Update waiting for approval"');
  await chip.scrollIntoViewIfNeeded(); await shot('staff-01-my-profile-pending');

  await browser.close();
  console.log(problems.length ? `\n${problems.length} PROBLEM(S)` : '\nALL CHECKS PASSED');
  process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
