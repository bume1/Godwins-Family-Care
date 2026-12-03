#!/usr/bin/env node
// scripts/verify_ccm_program.js — boot the REAL app on an in-memory store with
// made-up people and open /ccm as each kind of account (owner, 2026-12-03:
// "only available to managers/coordinators and above"). TEST DATA ONLY.
//   node scripts/verify_ccm_program.js [outDir for screenshots]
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
    ['Maya Manager', 'maya.manager@example.com', 'manager', true],
    ['Carla Coordinator', 'carla.coord@example.com', 'coordinator', true],
    ['Pat Provider', 'pat.provider@example.com', 'provider', false],
    ['Rita Nurse', 'rita.rn@example.com', 'rn', false],
    ['Lena Lmsw', 'lena.lmsw@example.com', 'lmsw', false],
    ['Cal Caregiver', 'cal.cg@example.com', 'caregiver', false]
  ];
  for (const [name, email, accountType] of people) {
    const r = await call('POST', '/api/users', a.token, { name, email, password: 'DemoPass!2026', accountType, sendWelcomeEmail: false, ...(accountType === 'caregiver' ? { licenseLevel: 'cna' } : {}) });
    if (r.status >= 300) throw new Error(`create ${email}: ${JSON.stringify(r.body)}`);
  }
  env.settleUsers();

  // Unauthenticated: the shell is served, the program is not.
  const anon = await call('GET', '/api/ccm/program');
  ok('signed out: the program route refuses (401)', anon.status === 401, String(anon.status));
  const shell = await fetch(env.BASE + '/ccm').then(r => r.text());
  ok('the /ccm shell is served and holds no program content', shell.includes('/api/ccm/program') && !shell.includes('99490'));
  const raw = await fetch(env.BASE + '/ccm-program/program.html');
  ok('the program file is not reachable as a static file', raw.status === 404, String(raw.status));

  const tokens = { admin: a.token };
  const adm = await call('GET', '/api/ccm/program', a.token);
  ok('Super Admin reads the program', adm.status === 200 && /Care Management Program/.test(adm.body.html || ''));
  for (const [, email, type, allowed] of people) {
    const s = await login(email, 'DemoPass!2026'); tokens[type] = s.token;
    const r = await call('GET', '/api/ccm/program', s.token);
    if (allowed) ok(`${type} reads the program`, r.status === 200 && /id="codes"/.test(r.body.html || ''), String(r.status));
    else ok(`${type} is refused (403 CCM_READER_ONLY)`, r.status === 403 && r.body.code === 'CCM_READER_ONLY', `${r.status} ${JSON.stringify(r.body)}`);
    const hub = await call('GET', '/api/staff/hub', s.token);
    const has = !!(hub.body && Array.isArray(hub.body.areas) && hub.body.areas.some(ar => ar.links.some(l => l.path === '/ccm')));
    if (type !== 'caregiver') ok(`${type} ${allowed ? 'sees' : 'does not see'} the hub tile`, has === allowed);
  }

  // A Super Admin grants it to the RN through the Modules grid route.
  const rn = STORE.get('users').find(u => u.email === 'rita.rn@example.com');
  const at = require('../accountTypes');
  const put = await call('PUT', `/api/users/${rn.id}/modules`, a.token, { modules: at.modulesFor(rn).concat('ccm') });
  ok('Super Admin grants the module to an RN', put.status === 200, `${put.status} ${JSON.stringify(put.body)}`);
  const granted = await call('GET', '/api/ccm/program', tokens.rn);
  ok('an RN granted the module reads it on the next request', granted.status === 200, String(granted.status));

  // In the browser: a coordinator sees the program, a provider sees the refusal.
  let browser;
  try {
    const { open } = require('./demo/browser');
    const b = await open({ width: 1366, height: 900 }); browser = b.browser;
    const page = b.page; const errs = [];
    page.on('pageerror', e => { if (new URL(page.url()).pathname === '/ccm') errs.push(e.message); });
    await page.goto(env.BASE + '/login');
    const asUser = async (token) => { await page.evaluate(t => { localStorage.clear(); localStorage.setItem('unified_token', t); }, token); };
    await asUser(tokens.coordinator);
    await page.goto(env.BASE + '/ccm#bhi');
    await page.waitForSelector('#codes', { timeout: 15000 });
    ok('coordinator: the page renders every section', await page.$$eval('main section', s => s.length) >= 14);
    ok('coordinator: the logo loads', await page.$eval('.logo img', i => i.complete && i.naturalWidth > 0));
    await page.waitForSelector('.gfc-sn', { timeout: 10000 }).catch(() => {});
    ok('coordinator: the staff bar is drawn', !!(await page.$('.gfc-sn')));
    // The page scrolls smoothly, and each section keeps room for the sticky bar.
    await page.waitForTimeout(2500);
    const y = await page.evaluate(() => document.getElementById('bhi').getBoundingClientRect().top);
    ok('a #bhi link lands on that section', y >= 0 && y < 200, String(y));
    // The page is long, so a back-to-top button appears once you scroll down.
    const shown = await page.$eval('#toTop', b => b.classList.contains('show') && getComputedStyle(b).visibility === 'visible');
    ok('back-to-top button shows once scrolled down', shown);
    const box = await page.$eval('#toTop', b => { const r = b.getBoundingClientRect(); return { r: innerWidth - r.right, b: innerHeight - r.bottom }; });
    ok('back-to-top sits at the bottom right', box.r >= 0 && box.r < 40 && box.b >= 0 && box.b < 40, JSON.stringify(box));
    await page.click('#toTop');
    await page.waitForTimeout(2500);
    ok('back-to-top returns to the top', await page.evaluate(() => window.scrollY) < 5, String(await page.evaluate(() => window.scrollY)));
    ok('at the top the button hides again', !(await page.$eval('#toTop', b => b.classList.contains('show'))));
    const consent = await page.$eval('#ccm', e => e.textContent);
    ok('Marjorie owns program consents', /Obtains and records every program consent/.test(consent) && !/Bethel, Kelvin or Courtney/.test(consent));
    if (OUT) { fs.mkdirSync(OUT, { recursive: true }); await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: path.join(OUT, 'ccm-coordinator.png') }); }
    await asUser(tokens.provider);
    await page.goto(env.BASE + '/ccm');
    await page.waitForSelector('.ccm-state .alert', { timeout: 15000 });
    const msg = await page.$eval('.ccm-state .alert', e => e.textContent);
    ok('provider: the page says who it is for, and shows no program', /managers, care coordinators/.test(msg) && !(await page.$('#codes')), msg);
    if (OUT) await page.screenshot({ path: path.join(OUT, 'ccm-provider-refused.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await asUser(tokens.manager);
    await page.goto(env.BASE + '/ccm');
    await page.waitForSelector('#codes', { timeout: 15000 });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok('phone width: no sideways page scroll', wide <= 1, String(wide));
    await page.evaluate(() => window.scrollTo(0, 4000)); await page.waitForTimeout(400);
    const pbox = await page.$eval('#toTop', b => { const r = b.getBoundingClientRect(); return { show: b.classList.contains('show'), r: innerWidth - r.right, b: innerHeight - r.bottom }; });
    ok('phone width: back-to-top shows at the bottom right', pbox.show && pbox.r >= 0 && pbox.r < 30 && pbox.b >= 0 && pbox.b < 30, JSON.stringify(pbox));
    if (OUT) await page.screenshot({ path: path.join(OUT, 'ccm-manager-phone.png') });
    ok('no page errors', errs.length === 0, errs.join('; '));
  } catch (e) { fails.push('browser'); console.log('FAIL  browser — ' + e.message); }
  finally { if (browser) await browser.close(); }

  console.log(`\n${pass} passed, ${fails.length} failed`);
  process.exit(fails.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
