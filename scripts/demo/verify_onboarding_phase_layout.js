// Self-test: one phase order for every onboarding checklist, and reorder /
// Move To that work on a phone (owner, 2026-12-09). Real app, in-memory
// store, TEST DATA ONLY. Seeds what the live store held before the change
// (saved orders inside the old phases, a pay task in the signing phase, a
// task in the retired exam phase) and checks the one-time move.
// Run from the repo root: CDN_PKGS=/tmp/cdnpkgs node scripts/demo/verify_onboarding_phase_layout.js <outDir>
const fs = require('fs'); const path = require('path');
const OUT = process.argv[2] || path.join(__dirname, 'out', 'onboarding-phase-layout');
fs.mkdirSync(OUT, { recursive: true });
process.env.PORT = process.env.PORT || '4798';
const env = require('./demo_env');
const { chromium } = require('playwright');
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
function localFor(url) {
  const u = new URL(url); const bare = url.split('?')[0];
  if (u.host === 'cdn.tailwindcss.com') return path.join(PK, '@tailwindcss/browser/dist/index.global.js');
  const map = [[/react-dom@18[^/]*\/umd\/(.*)$/, 'react-dom/umd'], [/react@18[^/]*\/umd\/(.*)$/, 'react/umd'], [/@babel\/standalone@7[^/]*\/(.*)$/, '@babel/standalone'],
    [/@tabler\/icons-webfont@[^/]+\/(.*)$/, '@tabler/icons-webfont'], [/pdf\.js\/3\.11\.174\/(.*)$/, 'pdfjs-dist/build']];
  for (const [re, dir] of map) { const m = bare.match(re); if (m) return path.join(PK, dir, m[1]); }
  return null;
}
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok:   ' + m); } else { fail++; console.log('  FAIL: ' + m); } };
const PW = 'DemoPass!2026';
const ADMIN = ['admin@godwinsfamilycarellc.com', 'gfcforever2026'];
// What the live store held (2026-12-09), in shape.
env.STORE.set('onboarding_item_overrides', {
  'C.5.01': { order: 10, byName: 'Office' }, 'C.5.03': { order: 30, phase: 'C.5', byName: 'Office' }, 'C.5.04': { order: 40 }, 'C.5.02': { order: 50 },
  'C.5.05': { order: 70 }, 'C.5.06': { order: 80 }, 'E.2.02': { order: 10 }
});
env.STORE.set('onboarding_custom_tasks', [
  { id: 'GFC-pay00001', title: 'Complete your Pay Setup in Hours & Pay', scope: { chapter: 'E' }, phase: 'C.5', createdAt: '2026-12-01T00:00:00Z', removedAt: null },
  { id: 'GFC-sign0001', title: 'Sign updated Clinician Offer, Employment and IME Examiner Agreements', scope: { chapter: 'E' }, phase: 'C.5', createdAt: '2026-12-01T00:00:00Z', removedAt: null },
  { id: 'GFC-dea00001', title: 'DEA registration certificate', scope: { chapter: 'E' }, phase: 'C.6', createdAt: '2026-12-01T00:00:00Z', removedAt: null },
  { id: 'GFC-g4000001', title: 'Complete G-4', scope: { chapter: 'A' }, phase: 'A.5', createdAt: '2026-12-01T00:00:00Z', removedAt: null }
]);
(async () => {
  const { call, login, BASE, STORE } = await env.boot();
  const mig = STORE.get('onboarding_phase_layout_2026_12_09');
  ok(mig && mig.orderCleared.length === 7, `one-time move ran: ${mig && mig.orderCleared.length} old orders reset`);
  ok(mig && mig.phasePinCleared.some(x => x.id === 'C.5.03'), 'the old phase pin on Employment and tax documentation is cleared');
  ok(mig && mig.tasksMoved.map(x => x.id).sort().join() === 'GFC-g4000001,GFC-pay00001', 'Pay Setup and G-4 tasks moved to paperwork; the agreements and DEA tasks stay');
  const a = await login(...ADMIN);
  const people = {
    E: ['TEST Kara Hybrid', 'kara.hybrid@example.com', { accountTypes: ['provider'], employmentType: 'HYBRID' }, { chapter: 'E', startDate: '2026-12-21', serviceLines: ['INSURED', 'IME'], credentials: ['FNP'], legacyPatients: true }],
    B: ['TEST Rae Nurse', 'rae.nurse@example.com', { accountTypes: ['rn'] }, { chapter: 'B' }],
    C: ['TEST Cal Clinician', 'cal.clin@example.com', { accountTypes: ['provider'] }, { chapter: 'C', serviceLines: ['PRIVATE_PAY'], credentials: ['FNP'] }],
    D: ['TEST Dana Contract', 'dana.contract@example.com', { accountTypes: ['provider'], employmentType: '1099' }, { chapter: 'D', serviceLines: ['IME'] }],
    F: ['TEST Fay Office', 'fay.office@example.com', { accountTypes: ['coordinator'] }, { chapter: 'F', careCoordinator: true }],
    G: ['TEST Gil Liaison', 'gil.liaison@example.com', { accountTypes: ['liaison'] }, { chapter: 'G' }],
    H: ['TEST Hal Student', 'hal.student@example.com', { accountTypes: ['coordinator'] }, { chapter: 'H' }],
    R1: ['TEST Ray Physician', 'ray.md@example.com', { accountTypes: ['provider'], prescriberCredential: 'MD' }, { chapter: 'R1' }],
    A: ['TEST Ada Caregiver', 'ada.cg@example.com', { accountTypes: ['caregiver'], licenseLevel: 'pca' }, { chapter: 'A' }]
  };
  const ids = {};
  for (const [ch, [name, email, extra, inputs]] of Object.entries(people)) {
    await call('POST', '/api/users', a.token, Object.assign({ name, email, password: PW, sendWelcomeEmail: false }, extra));
    env.settleUsers();
    ids[ch] = STORE.get('users').find(u => u.email === email).id;
    ok((await call('PUT', `/api/onboarding/admin/people/${ids[ch]}/inputs`, a.token, inputs)).status === 200, `office starts ${name} on chapter ${ch}`);
  }
  const users = STORE.get('users'); users.forEach(u => { u.welcomeDone = true; }); STORE.set('users', users);
  // Every role: phases in the standard order, no task lost.
  const STD = ['Before the Offer', 'Offer and Agreements', 'Affiliation Agreement', 'Verification', 'Agreement and Welcome', 'Welcome and New-Hire Paperwork', 'Welcome and Acknowledgments', 'Background and Health Clearance', 'Credentials and Enrollment', 'Credentials', 'Protocol Agreements and Filing', 'Systems Access', 'Orientation and Training', 'Orientation and Supervised Placement', 'App Training', 'Go-Live', 'Go-Live: First Shifts', 'Go-Live: Ready to See Patients', 'First 90 Days'];
  for (const ch of Object.keys(people)) {
    const t = (await call('GET', `/api/onboarding/admin/people/${ids[ch]}`, a.token)).body.track;
    ok(t.phases.every(p => STD.includes(p.label)), `${ch}: ${t.phases.map(p => p.number + ' ' + p.label).join(' · ')}`);
    ok(t.items.every(i => t.phases.some(p => p.id === i.phase)), `${ch}: every task sits in a phase of the checklist`);
    const w = t.items.find(i => i.id === 'WELCOME');
    if (ch !== 'A') ok(w && !/Before|Verification/.test(t.phases.find(p => p.id === w.phase).label), `${ch}: welcome packet sits in "${w && t.phases.find(p => p.id === w.phase).label}"`);
  }
  const kt = (await call('GET', `/api/onboarding/admin/people/${ids.E}`, a.token)).body.track;
  const inP = (id) => kt.items.filter(i => i.phase === id).map(i => i.title);
  ok(inP('C.PW')[0] === 'Welcome packet signed' && inP('C.PW').includes('Complete your Pay Setup in Hours & Pay') && inP('C.PW').includes('Form W-9 and vendor payment setup'), 'hybrid paperwork: welcome packet first, Pay Setup task and W-9 there');
  ok(inP('C.5').includes('Sign updated Clinician Offer, Employment and IME Examiner Agreements') && inP('C.5').includes('Independent contractor agreement for examinations'), 'hybrid agreements: offer, NDA, exam contract, the updated-agreements task');
  ok(inP('C.6').includes('DEA registration certificate'), 'the DEA task stays in credentials');
  ok(inP('C.8').includes('Legacy patient list'), 'legacy patient list is a go-live task');

  const browser = await chromium.launch();
  async function page(email, pw, w, h, touch) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: !!touch, isMobile: !!touch });
    await ctx.route(/^https?:\/\/(?!localhost)/, rt => { const url = rt.request().url();
      if (url.includes('fonts.g')) return rt.fulfill({ status: 200, body: '', contentType: 'text/css' });
      const f = localFor(url); if (!f || !fs.existsSync(f)) return rt.abort();
      rt.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } }); });
    await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    const p = await ctx.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
    p.on('dialog', d => d.accept());
    await p.goto(BASE + '/login'); await p.fill('input[autocomplete=username]', email); await p.fill('input[type=password]', pw); await p.click('button[type=submit]'); await p.waitForTimeout(2500);
    return p;
  }
  const rowTitles = (p) => p.locator('.rl-row').evaluateAll(rs => rs.map(r => (r.querySelector('.rl-title') || r).textContent.replace(/Only when it applies to the person/, '').trim()));
  // Office, desktop and phone: the hybrid clinician's checklist.
  for (const [w, h, tag, touch] of [[1280, 900, 'desktop', false], [390, 844, 'phone', true]]) {
    const p = await page(...ADMIN, w, h, touch);
    await p.goto(BASE + `/onboarding?person=${encodeURIComponent(ids.E)}`); await p.waitForTimeout(4000);
    const labels = await p.locator('.phases .ph b').allTextContents();
    ok(labels.join('|') === 'Before the Offer|Offer and Agreements|Welcome and New-Hire Paperwork|Background and Health Clearance|Credentials and Enrollment|Systems Access|Orientation and Training|Go-Live: Ready to See Patients|First 90 Days', `${tag}: nine phases in order`);
    await p.locator('.phases .ph', { hasText: 'Welcome and New-Hire Paperwork' }).click(); await p.waitForTimeout(600);
    await p.screenshot({ path: path.join(OUT, `01-person-paperwork-${tag}.png`), fullPage: tag === 'desktop' });
    await p.locator('button', { hasText: 'Reorder or Move' }).click(); await p.waitForTimeout(500);
    const wide = await p.evaluate(() => { const W = document.documentElement.clientWidth; return { sw: document.documentElement.scrollWidth, W, culprits: [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > W + 1).slice(0, 6).map(e => e.tagName + '.' + (e.className || '').toString().slice(0, 40) + ' ' + Math.round(e.getBoundingClientRect().right)) }; });
    const rowsFit = await p.evaluate(() => [...document.querySelectorAll('.rl-row')].every(r => [...r.querySelectorAll('*')].every(e => e.getBoundingClientRect().right <= r.getBoundingClientRect().right + 1)));
    ok(rowsFit, `${tag}: arrows and Move To sit inside each row`);
    ok(wide.sw <= wide.W, `${tag}: nothing runs off the side of the screen (${wide.sw} of ${wide.W}) ${wide.sw > wide.W ? JSON.stringify(wide.culprits) : ''}`);
    const before = await rowTitles(p);
    // Down arrow on the first movable row: works by tap on a phone.
    const first = p.locator('.rl-row[data-task]').first();
    const firstTitle = (await first.locator('.rl-title').textContent()).trim();
    if (touch) await first.locator('.rl-arrow').nth(1).tap(); else await first.locator('.rl-arrow').nth(1).click();
    await p.waitForTimeout(1500);
    const after = await rowTitles(p);
    ok(after[2] === firstTitle && after[1] === before[2], `${tag}: the down arrow moves "${firstTitle}" one place down`);
    await p.screenshot({ path: path.join(OUT, `02-reorder-arrows-${tag}.png`) });
    // Saved for real: reload and read it back.
    const t2 = (await call('GET', `/api/onboarding/admin/people/${ids.E}`, a.token)).body.track;
    ok(t2.items.filter(i => i.phase === 'C.PW').map(i => i.title)[2] === firstTitle, `${tag}: the new order is saved`);
    // Move To another phase.
    const row = p.locator('.rl-row[data-task="C.5.06"]');
    ok(await row.count() === 1, `${tag}: Twenty-four hour self-reporting row is in paperwork`);
    await row.locator('select.rl-move').selectOption('C.7'); await p.waitForTimeout(1800);
    const t3 = (await call('GET', `/api/onboarding/admin/people/${ids.E}`, a.token)).body.track;
    ok(t3.items.find(i => i.id === 'C.5.06').phase === 'C.7', `${tag}: Move To sends it to Orientation and Training`);
    ok(await p.locator('.rl-row[data-task="C.5.06"]').count() === 0, `${tag}: it leaves this phase's list`);
    await p.screenshot({ path: path.join(OUT, `03-move-to-${tag}.png`) });
    // Put it back so the next pass starts the same.
    await call('PUT', '/api/onboarding/admin/items/C.5.06', a.token, { chapter: 'E', phase: 'C.PW' });
    await call('PUT', '/api/onboarding/admin/phases/C.PW/order', a.token, { chapter: 'E', userId: ids.E, ids: before.filter(x => x !== 'Welcome packet signed').map(tt => t2.items.find(i => i.title === tt).id) });
    ok(p.errs.length === 0, `${tag}: no page errors (${p.errs.join(' | ')})`);
    await p.context().close();
  }
  // Office, the role view with no person open.
  for (const [w, h, tag, touch] of [[1280, 900, 'desktop', false], [390, 844, 'phone', true]]) {
    const p = await page(...ADMIN, w, h, touch);
    await p.goto(BASE + '/onboarding#checklists'); await p.waitForTimeout(3500);
    ok(await p.locator('h2', { hasText: 'Checklists by Role' }).count() === 1, `${tag}: Checklists opens`);
    await p.locator('select').first().selectOption('F'); await p.waitForTimeout(1500);
    await p.locator('.phases .ph', { hasText: 'Systems Access' }).click(); await p.waitForTimeout(600);
    const rows = await rowTitles(p);
    ok(rows.length === 2, `${tag}: admin team Systems Access lists ${rows.join(', ')}`);
    await p.screenshot({ path: path.join(OUT, `04-checklists-by-role-${tag}.png`), fullPage: tag === 'desktop' });
    const firstTitle = rows[0];
    const r0 = p.locator('.rl-row[data-task]').first();
    if (touch) await r0.locator('.rl-arrow').nth(1).tap(); else await r0.locator('.rl-arrow').nth(1).click();
    await p.waitForTimeout(1500);
    const ft = (await call('GET', `/api/onboarding/admin/people/${ids.F}`, a.token)).body.track;
    ok(ft.items.filter(i => i.phase === 'F.6').map(i => i.title)[1] === firstTitle, `${tag}: reorder in the role view reaches TEST Fay's checklist`);
    await call('PUT', '/api/onboarding/admin/phases/F.6/order', a.token, { chapter: 'F', ids: ['F.7.01', 'F.6.03'] });
    ok(p.errs.length === 0, `${tag}: no page errors (${p.errs.join(' | ')})`);
    await p.context().close();
  }
  // Staff side: the hybrid clinician's own checklist, phone and desktop.
  for (const [w, h, tag, touch] of [[1280, 900, 'desktop', false], [390, 844, 'phone', true]]) {
    const p = await page('kara.hybrid@example.com', PW, w, h, touch);
    await p.goto(BASE + '/onboarding'); await p.waitForTimeout(4000);
    await p.locator('button', { hasText: 'Milestones' }).last().click(); await p.waitForTimeout(1200);
    const txt = await p.locator('body').innerText();
    ok(/Welcome and New-Hire Paperwork/.test(txt) && !/Pre-Hire Screening/.test(txt), `${tag}: her own checklist shows the new phases`);
    ok(!/Reorder or Move|Move To…/.test(txt), `${tag}: no office controls for staff`);
    await p.screenshot({ path: path.join(OUT, `05-staff-own-checklist-${tag}.png`), fullPage: tag === 'desktop' });
    ok(p.errs.length === 0, `${tag}: no page errors (${p.errs.join(' | ')})`);
    await p.context().close();
  }
  // Each other role's office page renders.
  for (const ch of ['A', 'B', 'C', 'D', 'F', 'G', 'H', 'R1']) {
    const p = await page(...ADMIN, 1280, 900, false);
    await p.goto(BASE + `/onboarding?person=${encodeURIComponent(ids[ch])}`); await p.waitForTimeout(3500);
    const labels = await p.locator('.phases .ph b').allTextContents();
    ok(labels.length > 0, `office view ${ch}: ${labels.join(' · ')}`);
    if (['A', 'D', 'F'].includes(ch)) await p.screenshot({ path: path.join(OUT, `06-office-${ch}.png`) });
    ok(p.errs.length === 0, `office view ${ch}: no page errors (${p.errs.join(' | ')})`);
    await p.context().close();
  }
  await browser.close();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
