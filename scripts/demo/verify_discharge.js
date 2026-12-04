// End-to-end check + SOP screenshots: discharging a client (2026-12-04).
// The office schedules a discharge with a reason and a last day of service,
// works the checklist, a clinician writes the discharge summary, and
// completing it cancels future shifts, stops reminders, tells the care team
// and moves the client (and a family contact who follows only them) off every
// active list. Readmit reverses it; a partial discharge keeps the other line.
// Boots the REAL app on an in-memory store with made-up people. TEST DATA ONLY.
// Run: CDN_PKGS=/path/with/node_modules node scripts/demo/verify_discharge.js <outDir>
const fs = require('fs'); const path = require('path');
const env = require('./demo_env');
const OUT = process.argv[2] || path.join(__dirname, 'out');
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');

function localFor(url) {
  const u = new URL(url);
  const map = [
    [/react-dom@18\/umd\/(.*)$/, m => path.join(PK, 'react-dom/umd', m[1])],
    [/react@18\/umd\/(.*)$/, m => path.join(PK, 'react/umd', m[1])],
    [/@babel\/standalone@7\/(.*)$/, m => path.join(PK, '@babel/standalone', m[1])],
    [/@tabler\/icons-webfont@[^/]+\/(.*)$/, m => path.join(PK, '@tabler/icons-webfont', m[1])]
  ];
  if (u.host === 'cdn.tailwindcss.com') return path.join(PK, '@tailwindcss/browser/dist/index.global.js');
  const bare = url.split('?')[0];
  for (const [re, f] of map) { const m = bare.match(re); if (m) return f(m); }
  return null;
}
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const ymd = (d) => d.toISOString().slice(0, 10);
const plusDays = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d; };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { call, login, BASE, STORE } = await env.boot();
  const problems = [];
  const expect = (cond, msg) => { if (!cond) { problems.push(msg); console.log('FAIL', msg); } else console.log('OK', msg); };
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const mk = async (body) => { const r = await call('POST', '/api/users', a.token, { password: 'DemoPass!2026', sendWelcomeEmail: false, ...body }); if (r.status >= 300) throw new Error(JSON.stringify(r.body)); };
  await mk({ name: 'Rita Nurse', email: 'rita.nurse@example.com', role: 'user', clinicalRole: 'rn', licenseLevel: 'RN', hasClinicalAccess: true });
  await mk({ name: 'Pat Sample', email: 'pat.sample@example.com', role: 'client', practiceName: 'Pat Sample' });
  await mk({ name: 'Lee Partial', email: 'lee.partial@example.com', role: 'client', practiceName: 'Lee Partial' });
  await mk({ name: 'Fay Sample', email: 'fay.sample@example.com', role: 'family' });
  await mk({ name: 'Cara Giver', email: 'cara.giver@example.com', role: 'vendor', licenseLevel: 'PCA' });
  env.settleUsers();
  let users = STORE.get('users');
  const by = (e) => users.find(x => x.email === e);
  const rita = by('rita.nurse@example.com'); const pat = by('pat.sample@example.com'); const lee = by('lee.partial@example.com');
  const fay = by('fay.sample@example.com'); const cara = by('cara.giver@example.com');
  rita.welcomeDone = true;
  for (const c of [pat, lee]) {
    c.enrollmentStatus = 'enrolled'; c.serviceLine = 'BOTH'; c.intake = { dob: '1948-04-12', submittedAt: '2026-10-01T12:00:00Z' };
    c.careTeam = { assignedFNPs: [rita.id], primaryCaregiver: cara.id };
  }
  fay.familyOfClientId = pat.id; fay.familyLinks = [{ clientId: pat.id, isPoa: false }];
  cara.welcomeDone = true;
  STORE.set('users', users); env.settleUsers();
  // Two confirmed caregiver shifts for Pat after the last day of service.
  const shift = (n) => ({ id: `sh${n}`, client_id: pat.id, client_name: 'Pat Sample', caregiver_id: cara.id, status: 'confirmed',
    start: plusDays(n).toISOString().slice(0, 10) + 'T14:00:00.000Z', end: plusDays(n).toISOString().slice(0, 10) + 'T18:00:00.000Z',
    created_at: new Date().toISOString(), confirmed_at: new Date().toISOString() });
  STORE.set('shifts', [shift(3), shift(5)]);
  await new Promise(r => setTimeout(r, 6000));
  const today = (await call('GET', `/api/gfc/admin/enrollment/${pat.id}/discharge`, a.token)).body.today;
  expect(!!today, 'discharge view loads, today ' + today);

  // Rules the server enforces.
  const tooShort = await call('POST', `/api/gfc/admin/enrollment/${pat.id}/discharge`, a.token,
    { reason: 'missed_visits', effectiveDate: ymd(plusDays(10)), noticeDate: today, noticeChannel: 'mail' });
  expect(tooShort.status === 400 && tooShort.body.code === 'DISCHARGE_NOTICE_TOO_SHORT', 'GFC-initiated with 10 days notice on primary care is refused: ' + (tooShort.body && tooShort.body.error));

  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const mkCtx = async () => {
    const c = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 2 });
    await c.route(/^https:\/\//, async route => {
      const url = route.request().url();
      if (/fonts\.(googleapis|gstatic)\.com/.test(url)) return route.fulfill({ status: 200, body: '', contentType: 'text/css' });
      const f = localFor(url);
      if (!f || !fs.existsSync(f)) return route.abort();
      route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
    });
    await c.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    return c;
  };
  const ctx = await mkCtx();
  const pg = await ctx.newPage();
  pg.on('pageerror', e => { problems.push('PAGEERR ' + e.message); console.log('PAGEERR', e.message); });
  const hide = () => pg.evaluate(() => { for (const b of document.querySelectorAll('b')) if (/^OpenEMR is not configured/.test(b.textContent)) { const w = b.closest('div.bg-amber-50'); if (w) w.style.display = 'none'; } });
  const shot = async (name, loc) => { await pg.waitForTimeout(700); await hide(); await (loc || pg).screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('SHOT', name); };
  const seen = async (t) => pg.locator(`text=${t}`).first().waitFor({ timeout: 15000 }).then(() => true, () => false);
  const signIn = async (email, pw) => { await pg.goto(BASE + '/login'); await pg.fill('input[autocomplete=username]', email); await pg.fill('input[type=password]', pw); await pg.click('button[type=submit]'); await pg.waitForTimeout(2500); };
  const card = () => pg.locator('div.card', { has: pg.locator('h3:has-text("Discharge"), h2:has-text("Discharge")') }).last();

  // 1. The office schedules it.
  await signIn('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await pg.goto(BASE + '/admin/enrollment'); await pg.waitForTimeout(3000);
  await pg.locator('td', { hasText: 'Pat Sample' }).first().click(); await pg.waitForTimeout(3000);
  expect(await seen('No discharge is scheduled'), 'detail shows the Discharge section');
  await pg.locator('button:has-text("Discharge Client")').click(); await pg.waitForTimeout(500);
  const form = pg.locator('[data-testid=discharge-form]');
  await form.locator('select').first().selectOption('missed_visits'); await pg.waitForTimeout(300);
  expect(await seen('promises 30 days written notice'), 'GFC-initiated reason shows the agreement notice period');
  await shot('DIS1_gfc_notice_rule', card());
  await form.locator('select').first().selectOption('transferred'); await pg.waitForTimeout(300);
  await form.locator('input[type=date]').first().fill(today);
  await form.locator('input[placeholder^="Provider"]').fill('Test Primary Care Group');
  await form.locator('textarea').fill('Family moving care closer to daughter.');
  const now = form.locator('input[type=checkbox]');
  if (await now.count()) await now.uncheck();
  await shot('DIS2_schedule_form', card());
  await pg.locator('button:has-text("Schedule Discharge")').click(); await pg.waitForTimeout(2500);
  expect(await seen('Discharge scheduled, last day'), 'scheduled discharge shows with its checklist');
  const chk = await call('GET', `/api/gfc/admin/enrollment/${pat.id}/discharge`, a.token);
  const keys = (chk.body.checklist || []).map(i => i.key);
  expect(keys.includes('recordsSent') && keys.includes('summary') && keys.includes('shifts'), 'checklist covers records, clinical summary and shifts: ' + keys.join(','));
  expect((chk.body.counts || {}).futureShifts === 2, 'two caregiver shifts after the last day are counted: ' + JSON.stringify(chk.body.counts));
  await shot('DIS3_scheduled_checklist', card());
  const letter = await fetch(`${BASE}/api/gfc/admin/enrollment/${pat.id}/discharge/notice.pdf`, { headers: { Authorization: `Bearer ${a.token}` } });
  const lb = Buffer.from(await letter.arrayBuffer());
  expect(letter.status === 200 && lb.slice(0, 5).toString() === '%PDF-', 'confirmation letter downloads as a PDF');
  fs.writeFileSync(path.join(OUT, 'discharge_letter.pdf'), lb);

  // 2. The RN sees the banner and writes the discharge summary.
  const rt = await login('rita.nurse@example.com', 'DemoPass!2026');
  const sumShort = await call('POST', `/api/clinical/patients/${pat.id}/discharge-summary`, rt.token, { text: 'ok' });
  expect(sumShort.status === 400, 'a one-word summary is refused');
  const ctx2 = await mkCtx(); const pg2 = await ctx2.newPage();
  pg2.on('pageerror', e => { problems.push('PAGEERR2 ' + e.message); console.log('PAGEERR2', e.message); });
  await pg2.goto(BASE + '/login'); await pg2.fill('input[autocomplete=username]', 'rita.nurse@example.com'); await pg2.fill('input[type=password]', 'DemoPass!2026'); await pg2.click('button[type=submit]'); await pg2.waitForTimeout(2500);
  await pg2.goto(BASE + '/clinical'); await pg2.waitForTimeout(3500);
  await pg2.locator('button:visible:has-text("Patients"), a:visible:has-text("Patients")').first().click(); await pg2.waitForTimeout(1500);
  const row = pg2.locator('text=Pat Sample').first();
  await row.click(); await pg2.waitForTimeout(3500);
  const banner = pg2.locator('[data-testid=discharge-banner]');
  expect(await banner.isVisible().catch(() => false), 'chart shows the discharge banner');
  await banner.locator('button:has-text("Write Discharge Summary")').click(); await pg2.waitForTimeout(400);
  await banner.locator('textarea').fill('Stable at discharge. Hypertension controlled on current regimen; no falls in 90 days. Medication list reconciled and sent. Care transferring to Test Primary Care Group; first visit within 2 weeks.');
  await pg2.waitForTimeout(500); await hide.call(null).catch(() => {});
  await banner.screenshot({ path: path.join(OUT, 'DIS4_clinical_summary.png') }); console.log('SHOT DIS4_clinical_summary');
  await banner.locator('button:has-text("Save and File to Chart")').click(); await pg2.waitForTimeout(2500);
  expect(await banner.locator('button:has-text("Discharge Summary")').isVisible().catch(() => false), 'summary saved, PDF link shows');
  await banner.screenshot({ path: path.join(OUT, 'DIS5_clinical_banner.png') }); console.log('SHOT DIS5_clinical_banner');
  const spdf = await fetch(`${BASE}/api/clinical/patients/${pat.id}/discharge-summary.pdf`, { headers: { Authorization: `Bearer ${rt.token}` } });
  const sb = Buffer.from(await spdf.arrayBuffer());
  expect(spdf.status === 200 && sb.slice(0, 5).toString() === '%PDF-', 'discharge summary PDF opens');
  fs.writeFileSync(path.join(OUT, 'discharge_summary.pdf'), sb);

  // 3. The office works the checklist and completes.
  await pg.reload(); await pg.waitForTimeout(3000);
  await pg.locator('td', { hasText: 'Pat Sample' }).first().click().catch(() => {}); await pg.waitForTimeout(3000);
  const recRow = pg.locator('[data-testid=discharge-checklist] > div', { hasText: 'Records sent' });
  await recRow.locator('button:has-text("Mark Done")').click(); await pg.waitForTimeout(1500);
  await pg.locator('button:has-text("Complete Discharge")').click(); await pg.waitForTimeout(3000);
  expect(await seen('The client is now inactive'), 'completion message shows');
  await shot('DIS6_completed', card());

  users = STORE.get('users');
  const p2 = users.find(x => x.id === pat.id); const f2 = users.find(x => x.id === fay.id);
  expect(p2.enrollmentStatus === 'discharged' && p2.accountStatus === 'inactive', 'client is discharged and inactive');
  expect(f2.accountStatus === 'inactive' && f2.deactivatedReason === 'client_discharged', 'family contact who follows only this client is deactivated');
  const sh = STORE.get('shifts');
  expect(sh.every(s => s.status === 'cancelled' && /discharged/i.test(s.cancel_reason || '')), 'both future shifts are cancelled with the discharge reason');
  const q = [...(STORE.get('pending_notifications') || []), ...(STORE.get('notification_log') || [])];
  const tn = q.filter(n => n.notificationType === 'client_discharged' || n.type === 'client_discharged');
  expect(tn.length >= 1 && !JSON.stringify(tn).includes('Pat Sample'), 'care team told without the client name: ' + tn.length);

  await pg.goto(BASE + '/admin/enrollment'); await pg.waitForTimeout(3000);
  const dz = pg.locator('[data-testid=deactivated-clients]');
  await dz.locator('button').first().click(); await pg.waitForTimeout(600);
  expect(await dz.locator(`text=Discharged ${today}`).isVisible().catch(() => false), 'Deactivated list labels the client Discharged');
  expect(!(await dz.locator('text=Intake pending').count()), 'a discharged client never reads as Intake pending');
  await shot('DIS7_deactivated_list', dz);

  // 4. Readmit reverses it and brings the family contact back.
  const noWhy = await call('POST', `/api/gfc/admin/enrollment/${pat.id}/discharge/readmit`, a.token, {});
  expect(noWhy.status === 400, 'readmit needs a reason');
  const re = await call('POST', `/api/gfc/admin/enrollment/${pat.id}/discharge/readmit`, a.token, { reason: 'Transfer fell through' });
  users = STORE.get('users');
  expect(re.status === 200 && users.find(x => x.id === pat.id).accountStatus === 'active' && users.find(x => x.id === fay.id).accountStatus === 'active', 'readmit restores the client and the family contact');
  expect((re.body.history || []).some(h => h.status === 'readmitted'), 'the reversed discharge stays in history');

  // 5. Partial: Lee leaves home care and keeps primary care.
  const part = await call('POST', `/api/gfc/admin/enrollment/${lee.id}/discharge`, a.token,
    { reason: 'client_request', scope: 'PHC', effectiveDate: today, completeNow: true });
  users = STORE.get('users');
  const l2 = users.find(x => x.id === lee.id);
  expect(part.status === 200 && String(l2.serviceLine).toUpperCase() === 'IHPC' && l2.accountStatus !== 'inactive', 'partial discharge moves the client to primary care only and keeps them active: ' + (part.body && part.body.message));

  // 6. Cancel a scheduled one.
  const sch = await call('POST', `/api/gfc/admin/enrollment/${pat.id}/discharge`, a.token, { reason: 'moved', effectiveDate: ymd(plusDays(20)) });
  const can = await call('POST', `/api/gfc/admin/enrollment/${pat.id}/discharge/cancel`, a.token, { reason: 'Decided to stay' });
  expect(sch.status === 200 && can.status === 200 && !can.body.discharge, 'a scheduled discharge can be cancelled with a reason');
  const early = await call('POST', `/api/gfc/admin/enrollment/${pat.id}/discharge`, a.token, { reason: 'moved', effectiveDate: ymd(plusDays(20)) });
  const comp = await call('POST', `/api/gfc/admin/enrollment/${pat.id}/discharge/complete`, a.token, {});
  expect(early.status === 200 && comp.status === 409 && comp.body.code === 'DISCHARGE_NOT_YET', 'completing before the last day is refused');

  console.log(problems.length ? 'PROBLEMS ' + JSON.stringify(problems) : 'ALL CHECKS PASSED');
  await browser.close(); process.exit(problems.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
