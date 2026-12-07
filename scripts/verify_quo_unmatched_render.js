#!/usr/bin/env node
// scripts/verify_quo_unmatched_render.js — render the REAL Admin Hub and open
// Notifications → Settings → Calls and Texts Not Matched to a Patient
// (owner, 2026-12-07).
//
// Proves on screen: the webhook tiles read the route, unmatched numbers list
// with counts and lines, Add to File sends exactly {phone, clientId, label},
// Not a Patient sends the phone, Remove sends the client and phone, Run
// Backfill sends the chosen days, and nothing scrolls sideways. The API is
// stubbed in the shape routes/messaging.js unmatchedView() returns.
//   node scripts/verify_quo_unmatched_render.js   (GFC_PROBE_SHOT=/dir for pictures)
const http = require('http'); const fs = require('fs'); const path = require('path');
const os = require('os'); const { execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
const at = require('../accountTypes');
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')); } catch (e) {
  console.log('SKIP: Playwright is not installed.'); process.exit(0);
}
const CDN = process.env.GFC_CDN_DIR || path.join(os.tmpdir(), 'gfc-clinical-render-cdn');
fs.mkdirSync(path.join(CDN, 'fonts'), { recursive: true });
const CDN_FILES = [
  ['react.js', 'https://unpkg.com/react@18/umd/react.production.min.js', /https:\/\/unpkg\.com\/react@18[^"]*/g],
  ['react-dom.js', 'https://unpkg.com/react-dom@18/umd/react-dom.production.min.js', /https:\/\/unpkg\.com\/react-dom@18[^"]*/g],
  ['babel.js', 'https://unpkg.com/@babel/standalone@7/babel.min.js', /https:\/\/unpkg\.com\/@babel[^"]*/g],
  ['tailwind.js', 'https://cdn.tailwindcss.com', /https:\/\/cdn\.tailwindcss\.com[^"]*/g],
  ['tabler.css', 'https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.1.0/dist/tabler-icons.min.css', /https:\/\/cdn\.jsdelivr\.net\/npm\/@tabler[^"]*/g],
  ['fonts/tabler-icons.woff2', 'https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@3.1.0/dist/fonts/tabler-icons.woff2', null]
];
for (const [file, url] of CDN_FILES) {
  const f = path.join(CDN, file);
  if (!fs.existsSync(f) || fs.statSync(f).size < 1000) execFileSync('curl', ['-sSL', '-m', '90', '-o', f, url]);
}
let pass = 0; const fails = [];
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ok  ${name}`); }
  else { fails.push(name); console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const ADMIN = { id: 'u-admin', name: 'Bianca Ume', email: 'admin@example.test', ...at.fieldsFor('admin') };
let CONNECTED = true;
const VIEW = () => ({
  numbers: [
    { phone: '+14045550111', display: '(404) 555-0111', calls: 2, missedCalls: 1, texts: 1, lines: ['346 line', 'Main line'], first: '2026-12-05T14:00:00Z', last: '2026-12-07T15:00:00Z' },
    { phone: '+14045550122', display: '(404) 555-0122', calls: 0, missedCalls: 0, texts: 3, lines: ['Main line'], first: '2026-12-04T14:00:00Z', last: '2026-12-06T15:00:00Z' },
    { phone: '+16785550144', display: '(678) 555-0144', calls: 1, missedCalls: 0, texts: 0, lines: ['RingRx clinical line'], first: '2026-12-07T13:00:00Z', last: '2026-12-07T13:00:00Z' }
  ],
  quoSettings: CONNECTED ? { checked: true, ok: true, problems: [] } : { checked: true, ok: false, problems: ['No webhook sends this app any event for the 346 line.'] },
  ringrxSettings: CONNECTED ? { checked: true, ok: true, line: '(770) 275-8990', problems: [] } : { checked: true, ok: false, line: '(770) 275-8990', problems: ['RingRx is not sending finished calls to this app.'] },
  clients: [{ id: 'c-1', name: 'TEST PatientOne' }, { id: 'c-2', name: 'TEST PatientTwo' }],
  alternates: [{ clientId: 'c-2', clientName: 'TEST PatientTwo', phone: '+14045550133', display: '(404) 555-0133', label: 'Daughter', addedByName: 'Bianca Ume', addedAt: '2026-12-07T13:00:00Z' }],
  webhook: { receiving: true, lastEventAt: '2026-12-07T15:00:00Z', last30: { callsCharted: 12, textsCharted: 30, notOnFile: 4, otherLine: 0 } },
  backfill: { available: true, last: { status: 'done', finishedAt: '2026-12-07T15:05:00Z', byName: 'Bianca Ume', days: 90, callsCharted: 7, textsCharted: 19, numbers: 14, errors: [] } }
});
const posts = [];
const MIME = { '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const json = (res, body, status) => { res.writeHead(status || 200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

(async () => {
  const srv = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url === '/admin') {
      let html = fs.readFileSync(path.join(root, 'public', 'admin-hub.html'), 'utf8');
      for (const [file, , re] of CDN_FILES) if (re) html = html.replace(re, `/cdn/${file}`);
      html = html.replace(/<link[^>]*fonts\.(googleapis|gstatic)[^>]*>/g, '').replace(/<script src="https:\/\/cdn\.sheetjs\.com[^"]*"><\/script>/, '');
      res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(html);
    }
    if (url.startsWith('/cdn/')) {
      const f = path.join(CDN, url.slice(5));
      if (fs.existsSync(f)) { res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); return res.end(fs.readFileSync(f)); }
    }
    if (url === '/api/staff/hub') return json(res, { areas: at.hubAreasFor(ADMIN), landing: at.landingFor(ADMIN) });
    if (url === '/api/admin/quo-unmatched' && req.method === 'GET') return json(res, VIEW());
    if ((url === '/api/admin/quo-connect' || url === '/api/admin/ringrx-calls-connect') && req.method === 'POST') {
      posts.push({ url });
      CONNECTED = true;
      return json(res, { ...VIEW(), result: url.includes('ringrx') ? { textsBound: true } : { ok: true, made: [] } });
    }
    if ((url.startsWith('/api/admin/quo-unmatched/') || url === '/api/admin/quo-backfill') && req.method === 'POST') {
      let b = ''; req.on('data', c => { b += c; });
      return req.on('end', () => {
        posts.push({ url, body: JSON.parse(b) });
        if (url.endsWith('/assign')) return json(res, { ...VIEW(), result: { clientName: 'TEST PatientOne', refiled: { filed: 3 }, history: { callsCharted: 2, textsCharted: 1, errors: [] } } });
        if (url === '/api/admin/quo-backfill') return json(res, { started: true });
        return json(res, VIEW());
      });
    }
    if (url === '/api/admin/text-handoffs') return json(res, { eligible: [], recent: [], texting: true });
    if (url.startsWith('/api/')) return json(res, url.includes('queue') || url.includes('log') || url.includes('templates') || url.includes('users') ? [] : {});
    const f = path.join(root, 'public', url);
    if (f.startsWith(path.join(root, 'public')) && fs.existsSync(f) && fs.statSync(f).isFile()) {
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); return res.end(fs.readFileSync(f));
    }
    res.writeHead(404); res.end('');
  });
  await new Promise(r => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  const shot = process.env.GFC_PROBE_SHOT;
  for (const [label, size] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    posts.length = 0; CONNECTED = true;
    const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: shot ? 2 : 1 });
    await ctx.addInitScript(([u]) => {
      localStorage.setItem('unified_token', 't'); localStorage.setItem('admin_token', 't');
      localStorage.setItem('unified_user', JSON.stringify(u)); localStorage.setItem('admin_user', JSON.stringify(u));
    }, [{ ...ADMIN, hubAreas: at.hubAreasFor(ADMIN), landing: at.landingFor(ADMIN) }]);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(base + '/admin', { waitUntil: 'networkidle' });
    await page.waitForTimeout(600);
    await page.locator('text=Notifications >> visible=true').first().click();
    await page.waitForTimeout(600);
    await page.locator('button', { hasText: /^settings$/i }).first().click();
    await page.waitForTimeout(800);
    const card = page.locator('div', { has: page.locator('h3', { hasText: 'Calls and Texts Not Matched to a Patient' }) }).last();
    ok(`${label}: the card renders`, await card.count() > 0 && await card.isVisible());
    await card.scrollIntoViewIfNeeded();
    const text = await card.innerText();
    ok(`${label}: webhook tiles read the route`, text.includes('Calls charted, 30 days') && /Calls charted, 30 days\s*12/.test(text) && /Texts charted, 30 days\s*30/.test(text) && /Not on any file, 30 days\s*4/.test(text), text.slice(0, 400));
    ok(`${label}: unmatched numbers listed with counts and lines`, text.includes('(404) 555-0111') && text.includes('2 calls (1 missed), 1 text') && text.includes('346 line, Main line') && text.includes('3 texts'));
    ok(`${label}: numbers already added are listed`, text.includes('TEST PatientTwo') && text.includes('(404) 555-0133 (Daughter)'));
    ok(`${label}: last backfill run is summarized`, text.includes('7 calls and 19 texts filed from 14 numbers'));
    ok(`${label}: both phone systems read as connected`, text.includes('Quo sends this app every call and text event on both lines.') && text.includes('RingRx sends this app every call and text on the clinical line, (770) 275-8990.'));
    ok(`${label}: a clinical-line caller is listed under its line`, text.includes('(678) 555-0144') && text.includes('RingRx clinical line'));
    if (shot) await card.screenshot({ path: path.join(shot, `quo-unmatched-${label}.png`) });
    const row = card.locator('div.py-3', { hasText: '(404) 555-0111' }).first();
    ok(`${label}: Add to File waits for a patient`, await row.locator('button', { hasText: 'Add to File' }).isDisabled());
    await row.locator('select').selectOption('c-1');
    await row.locator('input').fill('Son');
    await row.locator('button', { hasText: 'Add to File' }).click();
    await page.waitForTimeout(500);
    const a = posts.find(p => p.url.endsWith('/assign'));
    ok(`${label}: Add to File sends phone, patient and label`, a && a.body.phone === '+14045550111' && a.body.clientId === 'c-1' && a.body.label === 'Son', JSON.stringify(a));
    ok(`${label}: the result is reported`, (await card.innerText()).includes("Added to TEST PatientOne's file. Filed 3 kept call or text, plus 2 calls and 1 text from Quo history."));
    if (shot) await card.screenshot({ path: path.join(shot, `quo-unmatched-added-${label}.png`) });
    await card.locator('div.py-3', { hasText: '(404) 555-0122' }).first().locator('button', { hasText: 'Not a Patient' }).click();
    await page.waitForTimeout(400);
    const ig = posts.find(p => p.url.endsWith('/ignore'));
    ok(`${label}: Not a Patient sends the phone`, ig && ig.body.phone === '+14045550122', JSON.stringify(ig));
    await card.locator('button', { hasText: 'Remove' }).first().click();
    await page.waitForTimeout(400);
    const rm = posts.find(p => p.url.endsWith('/remove-number'));
    ok(`${label}: Remove sends the patient and phone`, rm && rm.body.clientId === 'c-2' && rm.body.phone === '+14045550133', JSON.stringify(rm));
    await card.locator('select').last().selectOption('180');
    await card.locator('button', { hasText: 'Run Backfill' }).click();
    await page.waitForTimeout(500);
    const bf = posts.find(p => p.url === '/api/admin/quo-backfill');
    ok(`${label}: Run Backfill sends the chosen days`, bf && bf.body.days === 180, JSON.stringify(bf));
    CONNECTED = false;
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(600);
    await page.locator('text=Notifications >> visible=true').first().click();
    await page.waitForTimeout(600);
    await page.locator('button', { hasText: /^settings$/i }).first().click();
    await page.waitForTimeout(800);
    const card2 = page.locator('div', { has: page.locator('h3', { hasText: 'Calls and Texts Not Matched to a Patient' }) }).last();
    await card2.locator('button', { hasText: 'Connect Quo' }).click();
    await page.waitForTimeout(500);
    ok(`${label}: Connect Quo posts and reports`, posts.some(p => p.url === '/api/admin/quo-connect') && (await card2.innerText()).includes('Quo now sends this app every call and text event on both lines.'));
    CONNECTED = false;
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(600);
    await page.locator('text=Notifications >> visible=true').first().click();
    await page.waitForTimeout(600);
    await page.locator('button', { hasText: /^settings$/i }).first().click();
    await page.waitForTimeout(800);
    const card3 = page.locator('div', { has: page.locator('h3', { hasText: 'Calls and Texts Not Matched to a Patient' }) }).last();
    await card3.locator('button', { hasText: 'Connect RingRx calls and texts' }).click();
    await page.waitForTimeout(500);
    ok(`${label}: Connect RingRx posts and reports`, posts.some(p => p.url === '/api/admin/ringrx-calls-connect') && (await card3.innerText()).includes("RingRx now sends the clinical line's calls and texts to this app."));
    CONNECTED = true;
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(`${label}: no sideways scroll`, overflow <= 1, String(overflow));
    ok(`${label}: no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  await browser.close(); srv.close();
  console.log(`\n${pass} passed, ${fails.length} failed`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
