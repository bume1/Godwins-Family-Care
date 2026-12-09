// Self-test: KaiCare Partner Access in CCM (2026-12-09). The Super Admin issues KaiCare's key,
// adds a TEST patient and a KaiCare login (the test lock keeps real patients out), and KaiCare's
// key reads that patient and no one else. Real app, in-memory store.
// TEST DATA ONLY. Run: CDN_PKGS=/tmp/cdnpkgs node scripts/demo/verify_partner_sharing.js <outDir>
const fs = require('fs'); const path = require('path');
const OUT = process.argv[2] || path.join(__dirname, 'out', 'partner-sharing');
fs.mkdirSync(OUT, { recursive: true });
process.env.PORT = process.env.PORT || '4799';
const env = require('./demo_env');
const { chromium } = require('playwright');
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
function localFor(url) {
  const u = new URL(url); const bare = url.split('?')[0];
  if (u.host === 'cdn.tailwindcss.com') return path.join(PK, '@tailwindcss/browser/dist/index.global.js');
  const map = [[/react-dom@18[^/]*\/umd\/(.*)$/, 'react-dom/umd'], [/react@18[^/]*\/umd\/(.*)$/, 'react/umd'], [/@babel\/standalone@7[^/]*\/(.*)$/, '@babel/standalone'],
    [/@tabler\/icons-webfont@[^/]+\/(.*)$/, '@tabler/icons-webfont']];
  for (const [re, dir] of map) { const m = bare.match(re); if (m) return path.join(PK, dir, m[1]); }
  return null;
}
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok:   ' + m); } else { fail++; console.log('  FAIL: ' + m); } };
(async () => {
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const mk = async (body) => { const r = await call('POST', '/api/users', a.token, { password: 'DemoPass!2026', sendWelcomeEmail: false, role: 'client', ...body }); if (r.status >= 300) throw new Error(JSON.stringify(r.body)); };
  await mk({ name: 'TEST PatientOne', email: 'test.patientone@example.test', practiceName: 'TEST PatientOne' });
  await mk({ name: 'Sample Realperson', email: 'sample.realperson@example.test', practiceName: 'Sample Realperson' });
  env.settleUsers();
  const users = STORE.get('users');
  const tp = users.find(u => u.email === 'test.patientone@example.test');
  const rp = users.find(u => u.email === 'sample.realperson@example.test');
  tp.intake = { dob: '1941-03-04', medicare: { id: '1EG4TE5MK73', rank: 'primary' }, conditions: ['Hypertension', 'Heart failure'], medications: [{ name: 'Furosemide', dose: '20 mg', frequency: 'daily' }], medicalTeam: { pcpName: 'TEST Dr Primary' } };
  STORE.set('users', users); env.settleUsers();

  const browser = await chromium.launch();
  const mkCtx = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
    await ctx.route(/^https?:\/\/(?!localhost)/, rt => { const url = rt.request().url();
    if (url.includes('fonts.g')) return rt.fulfill({ status: 200, body: '', contentType: 'text/css' });
    const f = localFor(url); if (!f || !fs.existsSync(f)) return rt.abort();
    rt.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } }); });
    await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    return ctx;
  };
  const ctx = await mkCtx();
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  p.on('dialog', d => d.accept());
  await p.goto(BASE + '/login'); await p.fill('input[autocomplete=username]', 'admin@godwinsfamilycarellc.com'); await p.fill('input[type=password]', 'gfcforever2026'); await p.click('button[type=submit]'); await p.waitForTimeout(2500);
  await p.goto(BASE + '/ccm'); await p.waitForTimeout(3000);
  ok(await p.locator('[data-partner-access]').count() === 1, 'Super Admin sees CCM > Partner Access');
  await p.locator('[data-partner-access]').scrollIntoViewIfNeeded();
  ok((await p.locator('[data-key-status]').innerText()).includes('No key issued'), 'KaiCare starts with no key');
  ok((await p.locator('[data-test-lock]').innerText()).includes('Test lock on'), 'the test lock starts on');
  await p.locator('[data-partner-access]').screenshot({ path: path.join(OUT, '01-start.png') });
  const opts = await p.locator('[data-share-pick] option').allInnerTexts();
  ok(opts.includes('TEST PatientOne') && !opts.includes('Sample Realperson'), `test lock: only TEST patients offered (${opts.join(', ')})`);
  await p.locator('[data-partner-access] button', { hasText: 'Issue Key' }).click(); await p.waitForTimeout(1200);
  const key = (await p.locator('[data-new-key] code').innerText()).trim();
  ok(/^gfcp_kaicare_/.test(key), 'issuing the key shows it once');
  await p.locator('[data-new-key] button', { hasText: 'Done' }).click(); await p.waitForTimeout(500);
  await p.locator('[data-share-pick]').selectOption({ label: 'TEST PatientOne' });
  await p.locator('[data-share-add]').click(); await p.waitForTimeout(1200);
  ok((await p.locator('[data-shared-table]').innerText()).includes('TEST PatientOne'), 'TEST PatientOne is added');
  await p.locator('[data-login-name]').fill('TEST Hari Partner');
  await p.locator('[data-login-email]').fill('test.hari@example.test');
  await p.locator('[data-login-add]').click(); await p.waitForTimeout(1500);
  ok((await p.locator('[data-logins-table]').innerText()).includes('test.hari@example.test'), 'a KaiCare login is added from CCM');
  await p.locator('[data-partner-access]').screenshot({ path: path.join(OUT, '02-patient-and-login.png') });

  const api = async (u, k) => { const r = await fetch(BASE + u, { headers: k ? { Authorization: `Bearer ${k}` } : {} }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  const F = '/api/partner/fhir/R4';
  const cap = await api(`${F}/metadata`);
  ok(cap.status === 200 && cap.body.resourceType === 'CapabilityStatement' && cap.body.fhirVersion === '4.0.1', 'the FHIR R4 CapabilityStatement is served');
  const list = await api(`${F}/Patient`, key);
  ok(list.status === 200 && list.body.resourceType === 'Bundle' && list.body.total === 1 && list.body.entry[0].resource.id === tp.id, `KaiCare's key lists only the added patient as a FHIR Bundle (${list.body.total})`);
  const rec = await api(`${F}/Patient/${tp.id}/$everything`, key);
  const res = rec.status === 200 ? rec.body.entry.map(e => e.resource) : [];
  const cov = res.find(r => r.resourceType === 'Coverage');
  ok(cov && cov.identifier[0].value === '1EG4TE5MK73' && res.filter(r => r.resourceType === 'Condition').length >= 2, 'KaiCare reads the FHIR record (Coverage with MBI, Conditions)');
  fs.writeFileSync(path.join(OUT, 'sample-fhir-bundle.json'), JSON.stringify(rec.body, null, 2));
  ok((await api(`${F}/Patient/${rp.id}`, key)).status === 404, 'a patient not added answers 404');
  const missing = await api(`${F}/Patient`);
  ok(missing.status === 401 && missing.body.resourceType === 'OperationOutcome', 'no key, no access (FHIR OperationOutcome)');
  const blocked = await call('PUT', `/api/admin/partners/kaicare/patients/${rp.id}`, a.token, { shared: true });
  ok(blocked.status === 409 && blocked.body.code === 'PARTNER_TEST_ONLY', 'the server refuses a real patient while the test lock is on');

  // The KaiCare login: give it a known TEST password (the welcome email is not sent here).
  const bcrypt = require('bcryptjs');
  const us = STORE.get('users'); const hu = us.find(u => u.email === 'test.hari@example.test');
  ok(hu && hu.role === 'partner' && hu.partnerId === 'kaicare', 'the login is a KaiCare partner login');
  hu.password = await bcrypt.hash('DemoPass!2026', 4); hu.requirePasswordChange = false; STORE.set('users', us); env.settleUsers();
  const ctx2 = await mkCtx();
  await new Promise(r => setTimeout(r, 6000)); // the user list is cached for 5 seconds
  const warm = await call('POST', '/api/auth/login', null, { email: 'test.hari@example.test', password: 'DemoPass!2026' });
  ok(warm.status === 200 && warm.body.user.landing === '/partner', 'the login signs in and is sent to /partner');
  const q = await ctx2.newPage(); q.on('pageerror', e => errs.push('partner: ' + e.message));
  await q.goto(BASE + '/login'); await q.fill('input[autocomplete=username]', 'test.hari@example.test'); await q.fill('input[type=password]', 'DemoPass!2026'); await q.click('button[type=submit]'); await q.waitForTimeout(3000);
  ok(new URL(q.url()).pathname === '/partner', `the login lands on /partner (${q.url()})`);
  const listText = await q.locator('#list').innerText();
  ok(listText.includes('TEST PatientOne') && !listText.includes('Sample Realperson'), 'the login sees only the added patient');
  await q.locator('#list button').first().click(); await q.waitForTimeout(1200);
  const det = await q.locator('#detail').innerText();
  ok(det.includes('1EG4TE5MK73') && det.includes('Furosemide'), 'the record shows coverage and medications');
  await q.screenshot({ path: path.join(OUT, '03-kaicare-login.png') });
  const htok = await q.evaluate(() => localStorage.getItem('portal_token') || localStorage.getItem('admin_token') || localStorage.getItem('unified_token'));
  for (const u of ['/api/clinical/patients', `/api/gfc/admin/enrollment/${tp.id}`, '/api/users']) {
    const r = await call('GET', u, htok);
    ok(r.status === 403, `the login is refused ${u} (${r.status})`);
  }
  await ctx2.close();

  await p.locator('[data-partner-access] button', { hasText: 'Show Activity' }).click(); await p.waitForTimeout(1200);
  const actText = await p.locator('[data-activity-table]').innerText();
  ok(actText.includes('Viewed a patient record') && actText.includes('Login') && actText.includes('API key'), 'Activity shows reads by key and by login');
  await p.locator('[data-partner-access]').screenshot({ path: path.join(OUT, '04-activity.png') });

  await p.locator('[data-logins-table] button', { hasText: 'Turn Off' }).click(); await p.waitForTimeout(1200);
  ok((await call('GET', '/api/partner-portal/patients', htok)).status !== 200, 'Turn Off ends the login at once');
  await p.locator('[data-shared-table] button', { hasText: 'Remove' }).click(); await p.waitForTimeout(1200);
  ok((await api(`${F}/Patient/${tp.id}`, key)).status === 404, 'Remove ends access at once');
  await p.locator('[data-partner-access] button', { hasText: 'Revoke Key' }).click(); await p.waitForTimeout(1200);
  ok((await api(`${F}/Patient`, key)).status === 401, 'Revoke Key ends access at once');
  const audit = (STORE.get('activity_log') || []).map(x => x.action);
  ok(['partner_key_issued', 'partner_patient_shared', 'partner_patient_record_read', 'partner_patient_unshared', 'partner_key_revoked', 'partner_login_created', 'partner_login_turned_off'].every(x => audit.includes(x)), 'every step is in the activity log');
  ok(errs.length === 0, `no page errors (${errs.join(' | ')})`);
  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
