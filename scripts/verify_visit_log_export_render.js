#!/usr/bin/env node
// scripts/verify_visit_log_export_render.js — Home Care Oversight → Visit logs
// for a pay period, in a real browser against the REAL caregiver router with
// test data (owner, 2026-12-07). Picks a range, narrows to one caregiver, and
// downloads both files; the downloads are checked, not just the buttons.
//   node scripts/verify_visit_log_export_render.js   (GFC_PROBE_SHOT=/dir for pictures and the files)
const fs = require('fs'); const path = require('path'); const os = require('os');
const { execFileSync } = require('child_process');
const express = require('express');
const root = path.join(__dirname, '..');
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

const config = require('../config');
const at = require('../accountTypes');
const MANAGER = { id: 'm1', name: 'TEST Office Manager', email: 'm@example.test', role: 'user', accountType: 'manager', isManager: true };
const CAREGIVERS = [
  { id: 'cg1', name: 'TEST Caregiver Amari', role: 'vendor', accountType: 'caregiver', licenseLevel: 'cna' },
  { id: 'cg2', name: 'TEST Caregiver Brooke', role: 'vendor', accountType: 'caregiver', licenseLevel: 'pca' }
];
const CLIENTS = [{ id: 'c1', name: 'TEST Client Dorothy', role: 'client' }, { id: 'c2', name: 'TEST Client Harold', role: 'client' }];

// A month of test visits, Nov 5 to Dec 4 2026, plus one on each side.
function seed() {
  const logs = []; const timeLogs = [];
  const days = ['2026-11-04', '2026-11-05', '2026-11-07', '2026-11-10', '2026-11-12', '2026-11-14', '2026-11-17', '2026-11-19', '2026-11-21', '2026-11-24', '2026-11-28', '2026-12-01', '2026-12-04', '2026-12-05'];
  days.forEach((d, i) => {
    const cg = CAREGIVERS[i % 2]; const cl = CLIENTS[i % 2];
    const id = `vl${i}`; const shift = `sh${i}`;
    logs.push({
      id, client_id: cl.id, caregiver_id: cg.id, caregiver_name: cg.name, license_level: cg.licenseLevel,
      visit_date: d, visit_type: 'Personal care', shift_id: shift, immutable: true,
      status: i === 7 ? 'pending_review' : 'submitted', submitted_at: `${d}T18:45:00Z`,
      tasks: { presence_confirmed: { done: true, note: '' }, companion: { done: true, note: '' }, walking: i === 4 ? { done: false, note: 'Client declined, tired after appointment' } : { done: true, note: '' } },
      patient_condition: ['alert'], satisfaction: 'satisfied',
      narratives: { recommendedChanges: i === 4 ? 'Shorter walks on appointment days.' : '' }
    });
    // 9:00 AM Eastern start, 4.5 hours.
    timeLogs.push({ id: `tl${i}`, shift_id: shift, caregiver_id: cg.id, client_id: cl.id, clock_in_at: `${d}T14:00:00Z`, clock_out_at: `${d}T18:30:00Z`, total_minutes: 270 });
  });
  return {
    caregiver_visit_logs: logs, time_logs: timeLogs,
    caregiver_visit_log_reviews: [{ id: 'rv1', visit_log_id: 'vl4', note: 'Reviewed. Care plan note added.', by_name: 'TEST RN Reviewer', at: '2026-11-13T15:00:00Z' }]
  };
}

(async () => {
  const store = seed();
  const db = { get: async (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : null), set: async (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } };
  const app = express();
  app.use(express.json());
  app.get('/api/staff/hub', (req, res) => res.json({ areas: at.hubAreasFor(MANAGER), landing: null }));
  app.use(require('../routes/caregiver')({
    db, config, logActivity: async () => {}, queueNotification: async () => {},
    getUsers: async () => [MANAGER, ...CAREGIVERS, ...CLIENTS], invalidateUsersCache: () => {},
    authenticateToken: (req, _res, next) => { req.user = MANAGER; next(); },
    uuidv4: () => 'x', drive: {}, detectFileType: () => null, pdfGenerator: require('../pdf-generator')
  }));
  app.get('/caregivers', (req, res) => {
    let html = fs.readFileSync(path.join(root, 'public', 'caregivers.html'), 'utf8');
    for (const [file, , re] of CDN_FILES) if (re) html = html.replace(re, `/cdn/${file}`);
    html = html.replace(/<link[^>]*fonts\.(googleapis|gstatic)[^>]*>/g, '');
    res.type('html').send(html);
  });
  app.use('/cdn', express.static(CDN));
  app.use('/api', (req, res) => res.json({}));
  app.use(express.static(path.join(root, 'public')));
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;

  const shot = process.env.GFC_PROBE_SHOT;
  const outDir = shot || fs.mkdtempSync(path.join(os.tmpdir(), 'vl-export-'));
  const browser = await chromium.launch();
  for (const [label, size] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: shot ? 2 : 1, acceptDownloads: true });
    await ctx.addInitScript(([u]) => {
      for (const k of ['unified_token', 'admin_token', 'portal_token']) localStorage.setItem(k, 't');
      for (const k of ['unified_user', 'admin_user', 'portal_user']) localStorage.setItem(k, JSON.stringify(u));
    }, [MANAGER]);
    // The CDN is served from the local copies, so the probe runs offline.
    await ctx.route(/^https:\/\/(unpkg\.com|cdn\.jsdelivr\.net)\//, route => {
      const u = route.request().url();
      const hit = CDN_FILES.find(([, url]) => u === url);
      const file = hit ? path.join(CDN, hit[0]) : null;
      if (!file || !fs.existsSync(file)) return route.abort();
      route.fulfill({ body: fs.readFileSync(file), contentType: file.endsWith('.css') ? 'text/css' : file.endsWith('.woff2') ? 'font/woff2' : 'application/javascript' });
    });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, route => route.abort());
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on("console", m => { if (process.env.DBG) console.log("console:", m.text().slice(0, 300)); }); page.on("requestfailed", r => { if (process.env.DBG) console.log("failed:", r.url()); });
    await page.goto(`${base}/caregivers`, { waitUntil: "networkidle" });
    if (process.env.DBG) console.log((await page.content()).slice(0, 0), await page.evaluate(() => document.body.innerText.slice(0, 500)), errors);
    await page.waitForTimeout(800);
    await page.click('button.tab:has-text("Visit logs")');
    await page.waitForTimeout(300);
    let t = await page.evaluate(() => document.body.innerText);
    ok(`${label}: the tab opens as the review queue, no download buttons yet`, /Visit logs/.test(t) && !/Download All as PDF/.test(t));
    if (shot && label === 'desktop') await page.screenshot({ path: path.join(shot, `01-visit-logs-tab-${label}.png`) });

    const dates = await page.$$('input[type="date"]');
    await dates[0].fill('2026-11-05');
    await dates[1].fill('2026-12-04');
    await page.waitForTimeout(700);
    t = await page.evaluate(() => document.body.innerText);
    ok(`${label}: the whole period is listed`, /12 visit logs from 11\/5\/2026 to 12\/4\/2026/.test(t), t.slice(0, 600));
    ok(`${label}: status switched to All for a period`, (await page.$eval('select', s => s.value)) === '');
    ok(`${label}: nothing outside the period`, !/Nov 4, 2026|Dec 5, 2026/.test(t.replace(/filed[^\n]*/g, '')));
    if (shot) await page.screenshot({ path: path.join(shot, `02-period-selected-${label}.png`) });

    // Both downloads, the whole period.
    const [pdf] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Download All as PDF")')]);
    const pdfPath = path.join(outDir, `${label}-${pdf.suggestedFilename()}`);
    await pdf.saveAs(pdfPath);
    ok(`${label}: PDF named for the period`, pdf.suggestedFilename() === 'GFC_visit_logs_2026-11-05_to_2026-12-04.pdf', pdf.suggestedFilename());
    ok(`${label}: PDF is a PDF`, fs.readFileSync(pdfPath).slice(0, 5).toString() === '%PDF-');
    const [xl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Download Spreadsheet")')]);
    const xlPath = path.join(outDir, `${label}-${xl.suggestedFilename()}`);
    await xl.saveAs(xlPath);
    ok(`${label}: spreadsheet named for the period`, xl.suggestedFilename() === 'GFC_visit_logs_2026-11-05_to_2026-12-04.xlsx', xl.suggestedFilename());

    // Narrow to one caregiver.
    const selects = await page.$$('select');
    await selects[1].selectOption('cg1');
    await page.waitForTimeout(300);
    t = await page.evaluate(() => document.body.innerText);
    const rowsShown = await page.$$eval('.row .mu', els => els.map(e => e.innerText).filter(x => /TEST Caregiver/.test(x)));
    ok(`${label}: one caregiver narrows the list`, /6 visit logs from/.test(t) && rowsShown.length === 6 && rowsShown.every(x => x.includes('Amari')), rowsShown.join(' | '));
    if (shot && label === 'desktop') await page.screenshot({ path: path.join(shot, `03-one-caregiver-${label}.png`) });
    const [one] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Download Spreadsheet")')]);
    ok(`${label}: the one-caregiver file says whose it is`, /_TEST_Caregiver_Amari\.xlsx$/.test(one.suggestedFilename()), one.suggestedFilename());

    // A reversed range is named, not silently empty.
    await dates[1].fill('2026-11-01');
    await page.waitForTimeout(400);
    t = await page.evaluate(() => document.body.innerText);
    ok(`${label}: a reversed range says so`, t.includes('The To date is before the From date.') && !/Download All as PDF/.test(t));
    await page.click('button:has-text("Clear Dates")');
    await page.waitForTimeout(400);
    t = await page.evaluate(() => document.body.innerText);
    ok(`${label}: Clear Dates returns to the queue`, !/Download All as PDF/.test(t));
    ok(`${label}: no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // The spreadsheet as Excel would show it, and the PDF's pages, for the SOP.
  if (shot) {
    try {
      execFileSync('pdftoppm', ['-png', '-r', '80', '-f', '1', '-l', '2', path.join(outDir, 'desktop-GFC_visit_logs_2026-11-05_to_2026-12-04.pdf'), path.join(shot, '04-pdf-page')]);
      ok('PDF pages rendered', true);
    } catch (e) { ok('PDF pages rendered', false, e.message); }
  }
  await browser.close(); srv.close();
  console.log(`\n${pass} passed, ${fails.length} failed${shot ? `\nFiles in ${outDir}` : ''}`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
