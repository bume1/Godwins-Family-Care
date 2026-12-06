#!/usr/bin/env node
// scripts/verify_team_calendar_render.js — render the REAL public/scheduling.html
// and open the Team calendar tab with shifts this week. A source scan cannot
// prove the tab renders: removing the clinical visits (owner, 2026-12-05) once
// deleted the `days` list the shift rows read, and only a browser shows that.
// The API is stubbed; nothing here touches a database. CDN scripts are fetched
// once with curl and served locally.
//   node scripts/verify_team_calendar_render.js [screenshot.png]
const http = require('http'); const fs = require('fs'); const path = require('path');
const os = require('os'); const { execFileSync } = require('child_process');
const root = path.join(__dirname, '..');
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')); } catch (e) {
  try { ({ chromium } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'playwright'))); }
  catch (e2) { console.log('SKIP: Playwright is not installed.'); process.exit(0); }
}
const CDN = process.env.GFC_CDN_DIR || path.join(os.tmpdir(), 'gfc-sched-render-cdn');
fs.mkdirSync(CDN, { recursive: true });
for (const [file, url] of [
  ['react.js', 'https://unpkg.com/react@18/umd/react.production.min.js'],
  ['react-dom.js', 'https://unpkg.com/react-dom@18/umd/react-dom.production.min.js'],
  ['babel.js', 'https://unpkg.com/@babel/standalone@7/babel.min.js']
]) {
  const f = path.join(CDN, file);
  if (!fs.existsSync(f) || fs.statSync(f).size < 1000) execFileSync('curl', ['-sSL', '-m', '90', '-o', f, url]);
}
const T = require(path.join(root, 'public', 'gfc-time.js'));
let pass = 0; const fails = [];
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fails.push(name); console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); } };

// This week's Monday and Wednesday, in Georgia.
const today = T.zonedParts(new Date().toISOString()).isoDate;
const d0 = new Date(`${today}T12:00:00Z`); d0.setUTCDate(d0.getUTCDate() - d0.getUTCDay());
const dayKey = (n) => { const d = new Date(d0); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const mk = (id, n, status, who, client, a, b, extra) => ({ id, status, clientName: client, caregiverName: who,
  start: T.instantFromZoned(dayKey(n), a), end: T.instantFromZoned(dayKey(n), b), requiredLicenseLevel: null,
  levelRequirementLabel: 'Open to all license levels', poolVisibility: 'all_eligible', ...(extra || {}) });
const SHIFTS = [
  mk('s1', 1, 'confirmed', 'Danielle Carter', 'Margaret Whitfield', '09:00', '13:00'),
  mk('s2', 3, 'confirmed', 'Danielle Carter', 'Margaret Whitfield', '09:00', '13:00'),
  mk('s3', 2, 'assigned', 'Rae Nurse', null, '08:30', '16:30', { staffRole: 'rn', staffRoleLabel: 'RN' }),
  mk('s4', 4, 'open', null, 'Harold Benson', '14:00', '18:00')
];

(async () => {
  const srv = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    const serve = (file, type) => { res.writeHead(200, { 'Content-Type': type }); res.end(fs.readFileSync(file)); };
    if (url === '/' || url === '/scheduling') {
      const html = fs.readFileSync(path.join(root, 'public', 'scheduling.html'), 'utf8')
        .replace(/https:\/\/unpkg\.com\/react@18[^"]*/, '/cdn/react.js')
        .replace(/https:\/\/unpkg\.com\/react-dom@18[^"]*/, '/cdn/react-dom.js')
        .replace(/https:\/\/unpkg\.com\/@babel[^"]*/, '/cdn/babel.js');
      res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(html); return;
    }
    if (url.startsWith('/cdn/')) return serve(path.join(CDN, path.basename(url)), 'application/javascript');
    if (url === '/gfc-time.js') return serve(path.join(root, 'public', 'gfc-time.js'), 'application/javascript');
    if (url.startsWith('/css/') && /^[a-z0-9-]+\.css$/.test(path.basename(url))) return serve(path.join(root, 'public', 'css', path.basename(url)), 'text/css');
    if (url === '/session-guard.js') { res.writeHead(200, { 'Content-Type': 'application/javascript' }); res.end('// stubbed'); return; }
    res.writeHead(404); res.end('');
  });
  await new Promise(r => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
  const pageErrors = []; page.on('pageerror', e => pageErrors.push(String(e)));
  const clinicalCalls = [];
  await page.route('**/api/**', async (route) => {
    const u = new URL(route.request().url()).pathname;
    if (u.startsWith('/api/clinical/')) clinicalCalls.push(u);
    let body = {};
    if (u.endsWith('/caregivers')) body = { caregivers: [], clients: [{ id: 'c1', name: 'Margaret Whitfield', hasCoordinates: true }],
      staff: [], staffRoles: [], access: { manageSchedule: true, managePay: true, manageLocations: true } };
    else if (u.endsWith('/shifts')) body = { shifts: SHIFTS };
    else if (u.endsWith('/shift-requests')) body = { shiftRequests: [] };
    else if (u.endsWith('/availability')) body = { availability: [] };
    else if (u.includes('time-logs')) body = { timeLogs: [], totalHours: 0 };
    else if (u.endsWith('/change-requests')) body = { requests: [] };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.addInitScript(() => { try { localStorage.setItem('admin_token', 'probe'); } catch (e) { /* empty */ } });
  await page.goto(`${base}/scheduling`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.calhdr', { timeout: 15000 });
  await page.click('button:has-text("Team calendar")');
  await page.waitForTimeout(300);
  const cal = page.locator('[data-team-calendar]');
  ok('the Team calendar renders', await cal.count() === 1, pageErrors.join(' | '));
  ok('no page errors', pageErrors.length === 0, pageErrors.join(' | '));
  const text = (await cal.count()) ? await cal.innerText() : '';
  ok('a caregiver row with her shifts', /Danielle Carter/.test(text) && /Margaret Whitfield/.test(text));
  ok('a staff shift by role', /Rae Nurse/.test(text) && /RN/.test(text));
  ok('open shifts get their own row', /Open, nobody yet/.test(text));
  ok('no clinical visits or legend', !/Clinical visit/i.test(text));
  ok('no clinical read', clinicalCalls.length === 0, clinicalCalls.join(', '));
  if (process.argv[2] && await cal.count()) await cal.screenshot({ path: process.argv[2] });
  await browser.close(); srv.close();
  console.log(`\n${pass} passed, ${fails.length} failed`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
