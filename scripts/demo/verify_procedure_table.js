// End-to-end check: ONE table decides who trains on and who reads each
// procedure (owner, 2026-12-06). Boots the REAL app on an in-memory store with
// made-up people, edits a row through the Admin Hub screen, and reads every
// person's checklist, Library and SOPs back. TEST DATA ONLY.
// Run: node scripts/demo/verify_procedure_table.js <outDir>
const fs = require('fs'); const path = require('path');
const env = require('./demo_env');
const { open } = require('./browser');
const OUT = process.argv[2] || path.join(__dirname, 'out');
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
  const mk = async (name, email, body) => {
    const r = await call('POST', '/api/users', a.token, Object.assign({ name, email, password: PW, sendWelcomeEmail: false }, body));
    if (r.status >= 300) throw new Error(`${email}: ${JSON.stringify(r.body)}`);
  };
  await mk('Riley Brooks', 'riley.brooks@example.com', { accountTypes: ['coordinator'] });
  await mk('Bree Lowe', 'bree.lowe@example.com', { accountTypes: ['billing'] });
  await mk('Tasha Reed', 'tasha.reed@example.com', { accountType: 'caregiver', licenseLevel: 'cna' });
  env.settleUsers();
  const users = STORE.get('users'); users.forEach(u => { u.welcomeDone = true; }); STORE.set('users', users);
  const idOf = (email) => STORE.get('users').find(u => u.email === email).id;
  STORE.set('welcome_packets', [{ id: 'wp-t', caregiver_id: idOf('tasha.reed@example.com'), status: 'submitted', submitted_at: new Date().toISOString(), data: {} }]);
  const PEOPLE = ['riley.brooks@example.com', 'bree.lowe@example.com', 'tasha.reed@example.com'];
  for (const email of PEOPLE) await call('PUT', `/api/onboarding/admin/people/${idOf(email)}/inputs`, a.token, {});
  const tok = {}; for (const e of PEOPLE) tok[e] = (await login(e, PW)).token;
  const trainings = async (e) => (await call('GET', '/api/onboarding/me', tok[e])).body.track.modules.map(x => x.id).sort();
  const codes = async (e) => (await call('GET', '/api/onboarding/sops', tok[e])).body.groups.map(g => g.code);
  const myLib = async (e) => (await call('GET', '/api/onboarding/library', tok[e])).body.modules.filter(x => x.forMyRoles).map(x => x.id);
  const before = {}; for (const e of PEOPLE) before[e] = await trainings(e);

  // The table, as the office sees it.
  const adm = (await call('GET', '/api/onboarding/admin/sops', a.token)).body;
  const row = adm.procedures.find(p => p.id === 'SOP-ORD-03');
  ok(row && row.train.join() === 'coordinator' && !row.edited, `ORD-03 defaults to today's rule (${row && row.train})`);
  ok(row && row.trainings.some(t => t.id === 'TRN-701'), 'ORD-03 lists TRN-701');
  ok(adm.unlinkedTrainings.some(t => t.id === 'TRN-001'), `trainings with no SOP are listed (${adm.unlinkedTrainings.length})`);
  const sys = adm.procedures.find(p => p.id === 'SOP-SYS-01');
  ok(sys && sys.readRoles.includes('caregiver') && sys.readRoles.includes('billing'), 'SYS-01 can be read by everyone who trains on it');
  ok((await codes('tasha.reed@example.com')).includes('SYS'), 'the caregiver can now open SOP-SYS-01 (TRN-005)');
  ok(!(await codes('bree.lowe@example.com')).includes('ORD'), 'billing cannot read ORD before the edit');

  // Edit through the Admin Hub screen.
  const { browser, context, page } = await open({ width: 1280, height: 900 });
  await context.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
  await context.route(/^https:\/\//, route => { const f = localFor(route.request().url());
    if (f && fs.existsSync(f)) return route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream' });
    return route.abort(); });
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.goto(BASE + '/login'); await page.fill('input[autocomplete=username]', 'admin@godwinsfamilycarellc.com'); await page.fill('input[type=password]', 'gfcforever2026'); await page.click('button[type=submit]'); await page.waitForTimeout(2500);
  await page.goto(BASE + '/admin'); await page.waitForTimeout(3000);
  await page.locator('text=Policy & SOP Files').first().click(); await page.waitForSelector('[data-proc-table]', { timeout: 15000 });
  await page.fill('[data-proc-search]', 'ORD-0'); await page.waitForTimeout(300);
  await page.click('[data-proc="SOP-ORD-03"] >> text=Edit');
  await page.check('[data-proc-form] label:has-text("Billing") input');
  await page.click('[data-proc-form] >> text=Save'); await page.waitForTimeout(1500);
  await page.locator('[data-proc-table]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, 'proc_table_edited.png'), fullPage: false });
  await page.locator('[data-proc-table]').screenshot({ path: path.join(OUT, 'proc_table_rows.png') });

  ok((await trainings('bree.lowe@example.com')).includes('TRN-701'), 'billing now has TRN-701 on her checklist');
  ok((await myLib('bree.lowe@example.com')).includes('TRN-701'), 'and in her Library under My Roles');
  ok((await codes('bree.lowe@example.com')).includes('ORD'), 'and can read the ORD SOP');
  ok((await trainings('riley.brooks@example.com')).includes('TRN-701'), 'the coordinator keeps it');
  const holders = (await call('GET', '/api/onboarding/admin/library', a.token)).body.modules.find(m => m.id === 'TRN-701');
  ok(holders && holders.forTypes.join() === 'coordinator,billing', `office Library agrees (${holders && holders.forTypes})`);

  // Take the coordinator off: the row decides for every rule.
  const off = await call('PUT', '/api/onboarding/admin/sops/procedures/SOP-ORD-03', a.token, { train: ['billing'] });
  ok(off.status === 200 && off.body.procedures.find(p => p.id === 'SOP-ORD-03').edited, 'saved as an edit');
  ok(!(await trainings('riley.brooks@example.com')).includes('TRN-701'), 'the coordinator no longer has TRN-701');
  ok((await codes('riley.brooks@example.com')).includes('ORD'), 'the document list still lets the coordinator read ORD');
  const staffPut = await call('PUT', '/api/onboarding/admin/sops/procedures/SOP-ORD-03', tok['riley.brooks@example.com'], { train: ['rn'] });
  ok(staffPut.status === 403, `only the Super Admin edits the table (${staffPut.status})`);
  ok((await call('PUT', '/api/onboarding/admin/sops/procedures/SOP-ZZZ-01', a.token, { train: ['rn'] })).status === 404, 'an unknown procedure is refused');

  // Back to default: nobody's checklist differs from the start.
  ok((await call('PUT', '/api/onboarding/admin/sops/procedures/SOP-ORD-03', a.token, { reset: true })).status === 200, 'reset');
  for (const e of PEOPLE) ok(JSON.stringify(await trainings(e)) === JSON.stringify(before[e]), `${e}: same trainings as before any edit`);
  const log = (STORE.get('activity_log') || []).filter(x => /procedure_train/.test(x.action || x.type || ''));
  ok(log.length >= 3, `every change is in the activity log (${log.length})`);

  ok(errs.length === 0, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
