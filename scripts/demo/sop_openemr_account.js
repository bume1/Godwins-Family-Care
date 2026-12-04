// End-to-end check + SOP screenshots: each staff member connects their OWN
// OpenEMR sign-in from My GFC → My Profile (owner, 2026-12-04: "we need
// individual trails"), and the admin sees and clears it on the user form.
// Boots the REAL app on an in-memory store with made-up people. OpenEMR is a
// small fake on localhost that answers the OAuth round trip the way OpenEMR
// does (authorize → callback with a code → token → userinfo), so the whole
// flow runs through the shipped routes. TEST DATA ONLY.
// Run: CDN_PKGS=/tmp/cdnpkgs node scripts/demo/sop_openemr_account.js <outDir>
const fs = require('fs'); const path = require('path'); const http = require('http'); const assert = require('assert');
const OUT = process.argv[2] || path.join(__dirname, 'out-openemr-account');
fs.mkdirSync(OUT, { recursive: true });

const EMR_PORT = 4779;
process.env.OPENEMR_BASE_URL = `http://localhost:${EMR_PORT}`;
process.env.OPENEMR_CLIENT_ID = 'demo-client';
process.env.EMR_TOKEN_ENCRYPTION_KEY = require('crypto').randomBytes(32).toString('hex');
process.env.OPENEMR_CLIENT_SECRET = 'demo-secret';
process.env.OPENEMR_REDIRECT_URI = `http://localhost:${process.env.PORT || '4777'}/oauth/callback`;
const env = require('./demo_env');

// ---- the fake OpenEMR ------------------------------------------------------
const emrSeen = [];
http.createServer((req, res) => {
  const u = new URL(req.url, `http://localhost:${EMR_PORT}`);
  emrSeen.push(`${req.method} ${u.pathname}`);
  if (u.pathname === '/oauth2/default/authorize') {
    // A real OpenEMR shows its own sign-in page here. The test person "signs
    // in" at once and is sent back with a code, exactly as OpenEMR does.
    const back = new URL(u.searchParams.get('redirect_uri'));
    back.searchParams.set('code', 'TESTCODE'); back.searchParams.set('state', u.searchParams.get('state'));
    res.writeHead(302, { Location: back.toString() }); return res.end();
  }
  if (u.pathname === '/oauth2/default/token') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ access_token: 'AT-test', refresh_token: 'RT-test', expires_in: 3600, token_type: 'Bearer', scope: 'openid offline_access user/patient.read' }));
  }
  if (u.pathname === '/oauth2/default/userinfo') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ sub: 'emr-riley', preferred_username: 'rbrooks' }));
  }
  res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
}).listen(EMR_PORT);

const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
function localFor(url) {
  const u = new URL(url);
  const map = [
    [/react-dom@18[^/]*\/umd\/(.*)$/, m => path.join(PK, 'react-dom/umd', m[1])],
    [/react@18[^/]*\/umd\/(.*)$/, m => path.join(PK, 'react/umd', m[1])],
    [/@babel\/standalone@7[^/]*\/(.*)$/, m => path.join(PK, '@babel/standalone', m[1])],
    [/@tabler\/icons-webfont@[^/]+\/(.*)$/, m => path.join(PK, '@tabler/icons-webfont', m[1])]
  ];
  if (u.host === 'cdn.tailwindcss.com') return fs.existsSync(path.join(PK, 'tw3/tailwindcss.js')) ? path.join(PK, 'tw3/tailwindcss.js') : path.join(PK, '@tailwindcss/browser/dist/index.global.js');
  const bare = url.split('?')[0];
  for (const [re, f] of map) { const m = bare.match(re); if (m) return f(m); }
  return null;
}

let checks = 0; const ok = (cond, label) => { assert.ok(cond, label); checks++; console.log('  ok', label); };

(async () => {
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const people = [['Riley Brooks', 'riley.brooks@example.com', 'coordinator'], ['Morgan Lee', 'morgan.lee@example.com', 'manager'],
    ['Avery Cole', 'avery.cole@example.com', 'provider'], ['Tasha Reed', 'tasha.reed@example.com', 'caregiver']];
  for (const [name, em, accountType] of people) {
    const r = await call('POST', '/api/users', a.token, { name, email: em, password: 'DemoPass!2026', accountType, sendWelcomeEmail: false, ...(accountType === 'caregiver' ? { licenseLevel: 'cna' } : {}) });
    if (r.status >= 300) throw new Error(`${em}: ${JSON.stringify(r.body)}`);
  }
  env.settleUsers();
  const us = STORE.get('users'); for (const u of us) u.welcomeDone = true; STORE.set('users', us);
  const riley = us.find(u => u.email === 'riley.brooks@example.com');

  console.log('API');
  for (const [, em, type] of people) {
    const t = (await login(em, 'DemoPass!2026')).token;
    const r = await call('GET', '/api/emr/connect?return=account', t);
    if (type === 'caregiver') ok(r.status === 403, 'a caregiver cannot start an OpenEMR sign-in');
    else ok(r.status === 200 && r.body.url.startsWith(`http://localhost:${EMR_PORT}/oauth2/default/authorize?`), `a ${type} can start their own OpenEMR sign-in`);
  }
  const rt = (await login('riley.brooks@example.com', 'DemoPass!2026')).token;
  const st0 = await call('GET', '/api/clinical/status', rt);
  ok(st0.status === 200 && st0.body.configured === true && st0.body.connected === false, 'a coordinator starts not connected');

  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const mk = async (opts) => {
    const ctx = await browser.newContext({ deviceScaleFactor: 2, ...opts });
    await ctx.route(/^https?:\/\/(?!localhost)/, r => {
      const url = r.request().url();
      if (url.includes('fonts.g')) return r.fulfill({ status: 200, body: '', contentType: 'text/css' });
      const f = localFor(url);
      if (!f || !fs.existsSync(f)) return r.abort();
      r.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
    });
    await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    return ctx;
  };
  const shot = async (pg, name, sel) => { await pg.waitForTimeout(600); const el = sel ? pg.locator(sel).first() : pg; await el.screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  const signIn = async (pg, em, pw) => { await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', em); await pg.fill('input[type=password]', pw); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500); };

  console.log('MY PROFILE');
  const ctx = await mk({ viewport: { width: 1280, height: 1000 } });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await signIn(p, 'riley.brooks@example.com', 'DemoPass!2026');
  await p.goto(BASE + '/my#account'); await p.waitForTimeout(2500);
  // A new account opens on the Welcome Packet first; My Profile is one click away.
  await p.locator('nav button:has-text("My Profile"), aside button:has-text("My Profile")').first().click().catch(() => {});
  await p.waitForTimeout(2000);
  const card = p.locator('.gfc-acct .card', { has: p.locator('h2', { hasText: 'Your OpenEMR sign-in' }) });
  if (await card.count() !== 1) { await p.screenshot({ path: path.join(OUT, 'debug.png'), fullPage: true }); console.log('cards:', await card.count(), 'url', p.url()); }
  ok(await card.count() === 1, 'My Profile shows the OpenEMR card to a coordinator');
  ok(await card.locator('button:has-text("Connect OpenEMR")').count() === 1, 'with a Connect OpenEMR button');
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: path.join(OUT, 'acc02-01-profile-not-connected.png') }); console.log('SHOT 01');
  await card.locator('button:has-text("Connect OpenEMR")').click();
  await p.waitForURL(/\/my(\?|#|$)/, { timeout: 15000 }); await p.waitForTimeout(2500);
  ok(emrSeen.some(s => s.endsWith('/authorize')) && emrSeen.some(s => s.endsWith('/token')), 'the button went to OpenEMR and the code was exchanged');
  ok(/\/my#account$/.test(p.url()), `came back to My Profile with the result cleared from the address (${p.url()})`);
  const card2 = p.locator('.gfc-acct .card', { has: p.locator('h2', { hasText: 'Your OpenEMR sign-in' }) });
  ok(await card2.locator('text=Connected. Your OpenEMR sign-in is linked').count() === 1, 'the card says it connected');
  ok(await card2.getByText('rbrooks', { exact: true }).count() === 1, 'and names the OpenEMR username it is linked to');
  await card2.scrollIntoViewIfNeeded();
  await p.waitForTimeout(600); await card2.screenshot({ path: path.join(OUT, 'acc02-02-profile-connected.png') }); console.log('SHOT 02');
  const st1 = await call('GET', '/api/clinical/status', rt);
  ok(st1.body.connected === true, 'the server holds Riley\'s own OpenEMR sign-in');
  const log = (STORE.get('activity_log') || []);
  ok(JSON.stringify(log).includes('emr_connected'), 'the connection is in the activity log under Riley');
  ok(errs.length === 0, `no page errors (${errs.join('; ')})`);

  console.log('ADMIN HUB');
  const actx = await mk({ viewport: { width: 1280, height: 1000 } });
  const ap = await actx.newPage(); const aerrs = []; ap.on('pageerror', e => aerrs.push(e.message));
  await signIn(ap, 'admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await ap.goto(BASE + '/admin?view=users&person=' + riley.id); await ap.waitForTimeout(3500);
  const row = ap.locator('div.mt-3.p-3:has-text("OpenEMR connection")');
  ok(await row.count() === 1, 'the admin sees the OpenEMR connection row for a coordinator');
  ok(await row.locator('text=Connected as rbrooks').count() === 1, 'showing whose OpenEMR sign-in it is');
  await row.scrollIntoViewIfNeeded();
  await shot(ap, 'acc02-03-admin-row-connected', 'div.mt-3.p-3:has-text("OpenEMR connection")');
  ap.once('dialog', d => d.accept());
  await row.locator('button:has-text("Disconnect OpenEMR")').click(); await ap.waitForTimeout(2000);
  ok(await row.locator('text=Not connected').count() === 1, 'Disconnect OpenEMR clears it');
  ok((await call('GET', '/api/clinical/status', rt)).body.connected === false, 'and the server agrees');
  await shot(ap, 'acc02-04-admin-row-disconnected', 'div.mt-3.p-3:has-text("OpenEMR connection")');
  // A caregiver's form has no OpenEMR row.
  const tasha = STORE.get('users').find(u => u.email === 'tasha.reed@example.com');
  await ap.goto(BASE + '/admin?view=users&person=' + tasha.id); await ap.waitForTimeout(3500);
  ok(await ap.locator('text=Tasha Reed').count() > 0, 'the caregiver form opened');
  ok(await ap.locator('div.mt-3.p-3:has-text("OpenEMR connection")').count() === 0, 'a caregiver has no OpenEMR row');
  ok(aerrs.length === 0, `no admin page errors (${aerrs.join('; ')})`);
  await browser.close();
  console.log(`\n${checks} checks passed`);
  process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
