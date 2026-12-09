// End-to-end check + SOP screenshot: a 1099 contractor on an employed
// chapter (owner, 2026-12-07; Dr. Eldeeb's case) sees the contractor version
// of the paperwork rows, read from W-2 / 1099 on User Management. Boots the
// REAL app on an in-memory store with made-up people. TEST DATA ONLY.
// Run: node scripts/demo/verify_contractor_checklist.js <outDir>
const fs = require('fs'); const path = require('path');
const env = require('./demo_env');
const { open } = require('./browser');
const OUT = process.argv[2] || path.join(__dirname, 'out', 'contractor');
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');
function localFor(url) {
  const u = new URL(url); const bare = url.split('?')[0];
  if (u.host === 'cdn.tailwindcss.com') return path.join(PK, '@tailwindcss/browser/dist/index.global.js');
  const map = [[/react-dom@18\/umd\/(.*)$/, 'react-dom/umd'], [/react@18\/umd\/(.*)$/, 'react/umd'], [/@babel\/standalone@7\/(.*)$/, '@babel/standalone'], [/@tabler\/icons-webfont@[^/]+\/(.*)$/, '@tabler/icons-webfont']];
  for (const [re, dir] of map) { const m = bare.match(re); if (m) return path.join(PK, dir, m[1]); }
  return null;
}
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL -', m); } else console.log('ok -', m); };
const PW = 'DemoPass!2026';
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const mk = async (name, email, extra) => {
    const r = await call('POST', '/api/users', a.token, Object.assign({ name, email, password: PW, sendWelcomeEmail: false, accountTypes: ['coordinator'] }, extra));
    if (r.status >= 300) throw new Error(JSON.stringify(r.body));
    return r.body.user || r.body;
  };
  await mk('Riley Brooks', 'riley.brooks@example.com', { employmentType: '1099', worksOutsideUs: true });
  await mk('Jordan Pike', 'jordan.pike@example.com', { employmentType: 'W2' });
  env.settleUsers();
  const users = STORE.get('users'); users.forEach(u => { u.welcomeDone = true; }); STORE.set('users', users);
  const idOf = (email) => STORE.get('users').find(u => u.email === email).id;
  for (const e of ['riley.brooks@example.com', 'jordan.pike@example.com']) {
    const s = await call('PUT', `/api/onboarding/admin/people/${idOf(e)}/inputs`, a.token, { chapter: 'F', startDate: '2026-12-08' });
    ok(s.status === 200, `office starts ${e} on Chapter F (${s.status})`);
  }
  const titles = async (email) => {
    const l = await login(email, PW);
    const me = await call('GET', '/api/onboarding/me', l.token);
    return Object.fromEntries(((me.body && me.body.track && me.body.track.items) || []).map(i => [i.id, i.title]));
  };
  const con = await titles('riley.brooks@example.com');
  ok(con['F.5.01'] === 'Independent contractor agreement', `contractor F.5.01 reads "${con['F.5.01']}"`);
  ok(con['F.5.02'] === 'Contractor classification', `contractor F.5.02 reads "${con['F.5.02']}"`);
  ok(con['F.5.03'] === 'Tax form and payout details', `contractor F.5.03 reads "${con['F.5.03']}"`);
  ok(con['F.6.03'] === 'Hours in Apploye', `contractor F.6.03 reads "${con['F.6.03']}"`);
  ok(!!con['F.CC.01'], 'contractor still gets the care coordinator scope rows');
  const emp = await titles('jordan.pike@example.com');
  ok(emp['F.5.03'] === 'Employment and tax documentation' && emp['F.6.03'] === 'Time recording', 'a W-2 coordinator keeps the employment rows');
  // The office view reads the same.
  const off = await call('GET', `/api/onboarding/admin/people/${idOf('riley.brooks@example.com')}`, a.token);
  ok(off.body.track.items.find(i => i.id === 'F.5.03').title === 'Tax form and payout details', 'the office sees the contractor rows too');

  const { browser, context, page } = await open({ width: 1280, height: 900 });
  await context.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
  await context.route(/^https:\/\//, route => { const f = localFor(route.request().url());
    if (f && fs.existsSync(f)) return route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream' });
    return route.abort(); });
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.goto(BASE + '/login'); await page.fill('input[autocomplete=username]', 'riley.brooks@example.com'); await page.fill('input[type=password]', PW); await page.click('button[type=submit]'); await page.waitForTimeout(2500);
  await page.goto(BASE + '/onboarding'); await page.waitForTimeout(4000);
  const board = await page.evaluate(() => document.body.innerText);
  ok(/Riley Brooks\s+Admin Team \/ Non-Clinical, Contracted \(1099\)/.test(board), 'the pipeline reads Riley as Contracted (1099)');
  ok(/Jordan Pike\s+Admin Team \/ Non-Clinical, Employed \(W-2\)/.test(board), 'and Jordan as Employed (W-2)');
  await page.screenshot({ path: path.join(OUT, 'pipeline.png') });
  await page.getByRole('button', { name: 'My Onboarding' }).click(); await page.waitForTimeout(2500);
  await page.getByRole('button', { name: 'Milestones' }).click(); await page.waitForTimeout(2000);
  let text = '';
  for (const ph of ['2', '3', '5']) {
    await page.locator(`text=Phase ${ph} ·`).first().click(); await page.waitForTimeout(900);
    text += await page.evaluate(() => document.body.innerText);
    await page.screenshot({ path: path.join(OUT, `contractor_phase${ph}.png`) });
  }
  ok(/Independent contractor agreement/.test(text) && /Tax form and payout details/.test(text) && /Hours in Apploye/.test(text), 'the onboarding page shows the contractor rows');
  ok(!/Form I-9 within three business days/.test(text), 'no I-9 row on the contractor\'s page');
  fs.writeFileSync(path.join(OUT, 'page.txt'), text);
  ok(errs.length === 0, `no page errors (${errs.join(' | ')})`);
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
