#!/usr/bin/env node
// scripts/verify_text_handoffs_render.js — render the REAL Admin Hub and open
// Notifications → Settings → Patient Text Handoffs (owner, 2026-12-03).
//
// Proves on screen what the unit tests cannot: the card loads from the route,
// lists the clinical team with a "no mobile number" note where one is
// missing, saves the two recipients with the exact body the route reads, and
// shows recent handoffs with nothing clinical in them. The API is stubbed in
// the shape routes/messaging.js handoffView() returns.
//   node scripts/verify_text_handoffs_render.js   (GFC_PROBE_SHOT=/dir for pictures)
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
const VIEW = {
  clinicalUserId: null, operationsUserId: null, updatedAt: null, updatedByName: null, texting: true,
  eligible: [
    { id: 'u-cc', name: 'Clinical Coordinator', hasPhone: false },
    { id: 'u-ops', name: 'Operations Coordinator', hasPhone: true }
  ],
  recent: [
    { at: '2026-12-03T15:02:00Z', route: 'clinical', reason: 'Urgent: call back now', urgent: true, line: 'main', outcome: 'handed_off',
      patientName: 'Juanita Guess', callback: '(404) 555-0100', assigneeName: 'Clinical Coordinator', texted: false, textError: 'No US mobile number on their user record.', followOns: 0 },
    { at: '2026-12-03T14:40:00Z', route: 'operations', reason: 'Scheduling', urgent: false, line: 'care_team', outcome: 'handed_off',
      patientName: null, callback: '(404) 555-9999', assigneeName: 'Operations Coordinator', texted: true, textError: null, followOns: 2 }
  ]
};
let saved = null;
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
    if (url === '/api/admin/text-handoffs' && req.method === 'GET') return json(res, VIEW);
    if (url === '/api/admin/text-handoffs' && req.method === 'PUT') {
      let b = ''; req.on('data', c => { b += c; });
      return req.on('end', () => {
        saved = JSON.parse(b);
        json(res, { ...VIEW, ...saved, updatedAt: '2026-12-03T15:10:00Z', updatedByName: 'Bianca Ume' });
      });
    }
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
    saved = null;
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
    await page.waitForTimeout(600);
    const card = page.locator('div', { has: page.locator('h3', { hasText: 'Patient Text Handoffs' }) }).last();
    ok(`${label}: the card renders`, await card.count() > 0 && await card.isVisible());
    const text = await card.innerText();
    ok(`${label}: both pickers are there`, /Clinical\b/.test(text) && /Clinical Operations/.test(text));
    ok(`${label}: a person with no mobile is marked`, text.includes('Clinical Coordinator (no mobile number on file)'));
    ok(`${label}: recent handoffs list the patient and the number not on file`, text.includes('Juanita Guess') && text.includes('Number not on file'));
    ok(`${label}: a failed text says why`, text.includes('text failed: No US mobile number'));
    ok(`${label}: follow-on texts are counted`, text.includes('(+2 more)'));
    const selects = card.locator('select');
    await selects.nth(0).selectOption('u-cc');
    await page.waitForTimeout(200);
    ok(`${label}: choosing someone with no mobile warns`, (await card.innerText()).includes('they get the to-do but not the text'));
    await selects.nth(1).selectOption('u-ops');
    await card.locator('button', { hasText: 'Save Recipients' }).click();
    await page.waitForTimeout(500);
    ok(`${label}: Save sends exactly the two ids`, saved && saved.clinicalUserId === 'u-cc' && saved.operationsUserId === 'u-ops', JSON.stringify(saved));
    ok(`${label}: the card says Saved`, (await card.innerText()).includes('Saved.'));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(`${label}: no sideways scroll`, overflow <= 1, String(overflow));
    ok(`${label}: no page errors`, errors.length === 0, errors.join(' | '));
    if (shot) await card.screenshot({ path: path.join(shot, `text-handoffs-${label}.png`) });
    await ctx.close();
  }
  await browser.close(); srv.close();
  console.log(`\n${pass} passed, ${fails.length} failed`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
