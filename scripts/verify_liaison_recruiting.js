#!/usr/bin/env node
// scripts/verify_liaison_recruiting.js — boot the REAL app on an in-memory
// store with made-up people and check the Community Care Liaison role is ready
// to recruit for (owner, 2026-12-03): the public job page and the Careers list,
// and the Sales Portal a new liaison would land in (their name in the map's
// picker and on the task board, the updated playbook). TEST DATA ONLY.
//   node scripts/verify_liaison_recruiting.js [outDir for screenshots]
const fs = require('fs'); const path = require('path');
const env = require('./demo/demo_env');
const OUT = process.argv[2] || null;
let pass = 0; const fails = [];
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fails.push(name); console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); } };

(async () => {
  const { call, login, STORE } = await env.boot();
  const config = require('../config');
  env.settleUsers();
  const a = await login(config.DEFAULT_ADMIN.EMAIL, config.DEFAULT_ADMIN.PASSWORD);
  const people = [
    ['Lia Newhire', 'lia.liaison@example.com', 'liaison'],
    ['Olga Oldhire', 'olga.liaison@example.com', 'liaison'],
    ['Maya Manager', 'maya.manager@example.com', 'manager'],
    ['Pat Provider', 'pat.provider@example.com', 'provider']
  ];
  for (const [name, email, accountType] of people) {
    const r = await call('POST', '/api/users', a.token, { name, email, password: 'DemoPass!2026', accountType, sendWelcomeEmail: false });
    if (r.status >= 300) throw new Error(`create ${email}: ${JSON.stringify(r.body)}`);
  }
  // Olga has left: deactivated accounts drop off the team.
  const users = STORE.get('users');
  users.find(u => u.email === 'olga.liaison@example.com').accountStatus = 'inactive';
  env.settleUsers();

  // ---- The public job page and the Careers list ---------------------------
  const job = await fetch(env.BASE + '/site/careers/community-care-liaison').then(r => r.text());
  ok('the job page is served', /Community Care <em>Liaison/.test(job));
  ok('the title is spelled correctly', /<title>Community Care Liaison \(Remote, Part-Time\)/.test(job) && !/Liason/.test(job));
  ok('no stipend is promised', !/stipend is provided/i.test(job) && /you supply your own phone, computer and reliable internet/.test(job));
  ok('the hours ladder is stated', /each client you place on service adds 2 hours, up to 12/.test(job));
  ok('the commission minimums and the 24-month limit are stated', /\$200 minimum in month one and \$90 a month/.test(job) && /runs for 24 months/.test(job));
  const ld = job.match(/<script type="application\/ld\+json" class="gfc-job-posting">([\s\S]*?)<\/script>/);
  let posting = null; try { posting = JSON.parse(ld[1]); } catch (_) {}
  ok('the job posting data reads for search engines', !!posting && posting['@type'] === 'JobPosting');
  ok('job posting: part-time, remote, $18 an hour', posting && posting.employmentType === 'PART_TIME' && posting.jobLocationType === 'TELECOMMUTE'
    && posting.baseSalary.value.value === 18 && posting.baseSalary.value.unitText === 'HOUR' && !!posting.applicantLocationRequirements);
  ok('the page has a share description', /<meta name="description" content="Remote, part-time W-2 role/.test(job));
  const careers = await fetch(env.BASE + '/site/careers').then(r => r.text());
  ok('the Careers page lists the liaison role', /job-row-title">Community Care Liaison</.test(careers) && /href="\/site\/careers\/community-care-liaison" class="view-button"/.test(careers));
  ok('the site menu says "Community Care Liaison"', /Community Care Liaison<\/a>/.test(careers) && !/Liasons/.test(careers));

  // ---- The Sales Portal as the new liaison --------------------------------
  const lia = await login('lia.liaison@example.com', 'DemoPass!2026');
  const portal = await call('GET', '/api/sales/portal', lia.token);
  ok('the new liaison opens the Sales Portal', portal.status === 200 && !!portal.body.ticket, String(portal.status));
  const T = encodeURIComponent(portal.body.ticket);
  const tasksHtml = await fetch(`${env.BASE}/sales/doc/tasks?ticket=${T}`).then(r => r.text());
  const teamM = tasksHtml.match(/window\.GFC_SALES_TEAM=(\[[^\]]*\])/);
  const team = teamM ? JSON.parse(teamM[1]) : [];
  ok('the task board is told the team', team.length > 0, tasksHtml.slice(0, 200));
  ok('the new liaison is on it, first', team[0] === 'Lia', JSON.stringify(team));
  ok('the manager is on it', team.includes('Maya'), JSON.stringify(team));
  ok('a deactivated liaison is not', !team.includes('Olga'), JSON.stringify(team));
  ok('someone without the Sales Portal is not', !team.includes('Pat'), JSON.stringify(team));
  ok('no old hard-coded owners on the board', !/data-who="Kate"|<option>Kate<\/option>|<option>Jasleen<\/option>/.test(tasksHtml));
  const mapHtml = await fetch(`${env.BASE}/sales/doc/map?ticket=${T}`).then(r => r.text());
  ok('the map is told the team', /window\.GFC_SALES_TEAM=\["Lia"/.test(mapHtml));
  ok('the map is told who is signed in', /window\.GFC_SALES_ME="Lia"/.test(mapHtml));
  const scriptHtml = await fetch(`${env.BASE}/sales/doc/script?ticket=${T}`).then(r => r.text());
  ok('pages that do not need the team are not told it', !/GFC_SALES_TEAM=/.test(scriptHtml));
  const pb = await fetch(`${env.BASE}/sales/doc/playbook?ticket=${T}`).then(r => r.text());
  ok('the playbook names the current office contact', /Marjorie Bajo/.test(pb) && !/Kate/.test(pb));
  ok('the playbook sends hours to the GFC app', /GFC app \(My GFC\)/.test(pb) && !/Rippling|Hubstaff/.test(pb));
  ok('the playbook carries the main line', /\(404\) 913-6705/.test(pb) && !/470-913-6705/.test(pb));
  const ps = await fetch(`${env.BASE}/sales/doc/paysheet?ticket=${T}`).then(r => r.text());
  ok('the pay sheet is not tied to one state', !/Texas/.test(ps));

  // ---- In the browser -------------------------------------------------------
  let browser;
  try {
    const { open } = require('./demo/browser');
    const b = await open({ width: 1366, height: 900 }); browser = b.browser;
    // The board and the map talk to live Apps Script web apps. Never from a test.
    await b.context.route(/script\.google(usercontent)?\.com/, r => r.abort());
    // Leaflet for the map, from a local copy when the CDN is out of reach
    // (GFC_LEAFLET_DIR = an unpacked `npm pack leaflet@1.9.4`, its dist/).
    const LEAF = process.env.GFC_LEAFLET_DIR;
    if (LEAF) await b.context.route(/unpkg\.com\/leaflet@1\.9\.4\/dist\//, r => {
      const f = path.join(LEAF, r.request().url().split('/dist/')[1].split('?')[0]);
      return fs.existsSync(f) ? r.fulfill({ status: 200, path: f, contentType: f.endsWith('.css') ? 'text/css' : f.endsWith('.png') ? 'image/png' : 'application/javascript' }) : r.abort();
    });
    const page = b.page;
    await page.goto(env.BASE + '/login');
    await page.evaluate(t => { localStorage.clear(); localStorage.setItem('unified_token', t); }, lia.token);

    // The task board, full screen, inside the app.
    await page.goto(`${env.BASE}/sales/doc/tasks?ticket=${T}`);
    await page.waitForSelector('#tk-chips .chip[data-who="Lia"]', { timeout: 10000 });
    const chips = await page.$$eval('#tk-chips .chip', cs => cs.map(c => c.textContent));
    ok('board: one chip per teammate after All', chips[0] === 'All' && chips.includes('Lia') && chips.includes('Maya') && !chips.includes('Kate') && !chips.includes('Olga'), JSON.stringify(chips));
    const owners = await page.$$eval('#nt-owner option', os => os.map(o => o.textContent));
    ok('board: a new task can be given to the new liaison', owners[0] === 'Lia' && owners.includes('Maya'), JSON.stringify(owners));
    await page.click('#tk-chips .chip[data-who="Lia"]');
    ok('board: filtering by the new liaison works', await page.$eval('#tk-chips .chip[data-who="Lia"]', c => c.classList.contains('on')));
    if (OUT) await page.screenshot({ path: path.join(OUT, 'liaison-1-task-board.png') });

    // The targeting map: the connector is unreachable here, so it runs on its
    // built-in copy; the name picker must still come from the app.
    await page.goto(`${env.BASE}/sales/doc/map?ticket=${T}`);
    await page.waitForFunction(() => document.querySelectorAll('#rep option').length > 1, null, { timeout: 15000 });
    const reps = await page.$$eval('#rep option', os => os.map(o => o.value).filter(Boolean));
    ok('map: the name picker lists the team', reps[0] === 'Lia' && reps.includes('Maya') && !reps.includes('Kate'), JSON.stringify(reps));
    ok('map: the signed-in liaison is picked, so calls stamp their name', await page.$eval('#rep', s => s.value) === 'Lia');
    if (OUT) await page.screenshot({ path: path.join(OUT, 'liaison-2-map-picker.png') });

    await page.goto(`${env.BASE}/sales/doc/playbook?ticket=${T}`);
    if (OUT) await page.screenshot({ path: path.join(OUT, 'liaison-3-playbook.png') });

    // The public pages, desktop and phone.
    const errs = []; page.on('pageerror', e => errs.push(e.message));
    await page.goto(env.BASE + '/site/careers/community-care-liaison', { waitUntil: 'load' });
    ok('job page: no script errors', errs.length === 0, errs.join(' | '));
    if (OUT) await page.screenshot({ path: path.join(OUT, 'liaison-4-job-page.png'), fullPage: true });
    await page.goto(env.BASE + '/site/careers', { waitUntil: 'load' });
    const row = await page.$('text=Community Care Liaison >> xpath=ancestor::div[contains(@class,"job-row")]');
    ok('careers: the liaison row is on screen', !!row && await row.isVisible());
    if (OUT && row) await row.screenshot({ path: path.join(OUT, 'liaison-5-careers-row.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(env.BASE + '/site/careers/community-care-liaison', { waitUntil: 'load' });
    // The role's own content must fit a phone. (The site header's Elementor
    // styles live in uploads the sandbox cannot fetch, so the header is not
    // judged here; it overflows identically on every page in the sandbox.)
    const over = await page.evaluate(() => { const W = document.documentElement.clientWidth;
      return [...document.querySelectorAll('.cr-liaison *')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > W + 1; }).map(e => e.tagName + '.' + e.className).slice(0, 5); });
    ok('job page on a phone: the role content fits the screen', over.length === 0, JSON.stringify(over));
    if (OUT) await page.screenshot({ path: path.join(OUT, 'liaison-6-job-page-phone.png'), fullPage: true });
  } catch (e) {
    ok('browser checks ran', false, e.message);
  } finally { if (browser) await browser.close(); }

  console.log(`\n${pass} passed, ${fails.length} failed`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
