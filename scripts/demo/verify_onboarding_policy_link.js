// Self-test: a policy signed in Documents shows as signed on the onboarding
// task, the office sees the policy and the signed copy there, and nobody is
// asked to "attach a document" for a policy (2026-12-08). Real app, in-memory
// store, Drive stubbed. TEST DATA ONLY.
// Run: CDN_PKGS=/tmp/cdnpkgs node scripts/demo/verify_onboarding_policy_link.js <outDir>
const fs = require('fs'); const path = require('path');
const OUT = process.argv[2] || path.join(__dirname, 'out', 'onboarding-policy-link');
fs.mkdirSync(OUT, { recursive: true });
process.env.PORT = process.env.PORT || '4798';
const env = require('./demo_env');
const drive = require('../../googledrive');
const { createZip } = require('../../zipWriter');
const docx = (lines) => createZip([{ name: 'word/document.xml', data: Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="x"><w:body>${lines.map(t => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`) }]);
const files = new Map();
drive.uploadStaffDocumentFile = async (folder, person, name, buf) => { const id = `DEMOFILE${files.size + 1}xxxxxxxx`; files.set(id, buf); return { fileId: id, webViewLink: 'https://drive.google.com/file/d/x/view' }; };
drive.downloadFileBuffer = async (id) => files.get(id) || docx(['TEST POLICY TEXT', 'This is sample policy wording for a self-test.']);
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
const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
(async () => {
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await call('POST', '/api/users', a.token, { name: 'TEST Riley Brooks', email: 'riley.brooks@example.com', password: PW, sendWelcomeEmail: false, accountTypes: ['billing'], employmentType: 'W2' });
  env.settleUsers();
  const users = STORE.get('users'); users.forEach(u => { u.welcomeDone = true; }); STORE.set('users', users);
  const id = STORE.get('users').find(u => u.email === 'riley.brooks@example.com').id;
  const s = await login('riley.brooks@example.com', PW);
  // She signs the Code of Conduct in Documents BEFORE the office starts her onboarding.
  const signed = await call('POST', '/api/my/policy-docs/CODE_OF_CONDUCT/sign', s.token, { printedName: 'TEST Riley Brooks', acknowledged: true, signaturePng: SIG });
  ok(signed.status === 200, `staff signs the Code of Conduct in Documents first (${signed.status} ${JSON.stringify(signed.body).slice(0, 120)})`);
  ok((await call('PUT', `/api/onboarding/admin/people/${id}/inputs`, a.token, { chapter: 'F', startDate: '2026-12-08' })).status === 200, 'office then starts TEST Riley on onboarding');
  const me = await call('GET', '/api/onboarding/me', s.token);
  const item = me.body.track.items.find(i => i.id === 'F.5.05');
  const coc = item && (item.acknowledgments || []).find ? item.acknowledgments.find(x => x.id === 'CODE_OF_CONDUCT') : null;
  ok(!!coc && coc.current && !!coc.documentId, `the onboarding task already shows the Code of Conduct as signed, with its document (${JSON.stringify(coc)})`);
  const browser = await chromium.launch();
  async function page(email, pw) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
    await ctx.route(/^https?:\/\/(?!localhost)/, rt => { const url = rt.request().url();
      if (url.includes('fonts.g')) return rt.fulfill({ status: 200, body: '', contentType: 'text/css' });
      const f = localFor(url); if (!f || !fs.existsSync(f)) return rt.abort();
      rt.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } }); });
    await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    const p = await ctx.newPage(); p.errs = [];
    p.on('pageerror', e => p.errs.push(e.message));
    await p.goto(BASE + '/login'); await p.fill('input[autocomplete=username]', email); await p.fill('input[type=password]', pw); await p.click('button[type=submit]'); await p.waitForTimeout(2500);
    return p;
  }
  async function opensPdf(p, label, text) {
    const [pop] = await Promise.all([p.context().waitForEvent('page', { timeout: 15000 }).catch(() => null), p.locator('button', { hasText: text }).first().click()]);
    ok(!!pop, `${label}: "${text}" opens in a new tab`);
    if (pop) { await pop.close(); }
  }
  // The office.
  {
    const p = await page('admin@godwinsfamilycarellc.com', 'gfcforever2026');
    await p.goto(BASE + `/onboarding?person=${encodeURIComponent(id)}`); await p.waitForTimeout(4000);
    await p.screenshot({ path: path.join(OUT, '00-before.png') }); await p.locator('text=Employment Paperwork').first().click(); await p.waitForTimeout(800); await p.locator('text=Policy acknowledgments').first().click(); await p.waitForTimeout(1500);
    await p.screenshot({ path: path.join(OUT, '01-office-policy-task.png'), fullPage: false });
    ok(await p.locator('text=Upload the Document They Sign').count() === 0, 'office: no "Upload the Document They Sign" button on a policy task');
    ok(await p.locator('button', { hasText: 'Open Policy' }).count() >= 1, 'office: each policy has Open Policy');
    ok(await p.locator('button', { hasText: 'Open Signed Copy' }).count() === 1, 'office: the signed Code of Conduct has Open Signed Copy');
    await opensPdf(p, 'office', 'Open Signed Copy');
    await opensPdf(p, 'office', 'Open Policy');
    const r = await fetch(BASE + '/api/my/admin/policy-docs/CODE_OF_CONDUCT/file', { headers: { Authorization: `Bearer ${a.token}` } });
    ok(r.status === 200 && r.headers.get('content-type') === 'application/pdf', `office policy file is a PDF (${r.status})`);
    await p.keyboard.press('Escape').catch(() => {}); await p.goto(BASE + `/onboarding?person=${encodeURIComponent(id)}`); await p.waitForTimeout(3500);
    await p.locator('.card button', { hasText: /^Documents$/ }).first().click(); await p.waitForTimeout(1500);
    await p.screenshot({ path: path.join(OUT, '04-office-person-documents.png') });
    ok(await p.locator('text=/Code of Conduct/i').count() >= 1, 'office: the signed Code of Conduct is in the Documents tab of her onboarding record');
    ok(p.errs.length === 0, `office: no page errors (${p.errs.join(' | ')})`);
    await p.context().close();
  }
  // Staff.
  {
    const p = await page('riley.brooks@example.com', PW);
    await p.goto(BASE + '/onboarding'); await p.waitForTimeout(3500); await p.locator('.bottom button', { hasText: 'Milestones' }).click(); await p.waitForTimeout(1000); if (await p.locator('text=Employment Paperwork').count()) { await p.locator('text=Employment Paperwork').first().click(); await p.waitForTimeout(800); } await p.screenshot({ path: path.join(OUT, '00-staff-landing.png') });
    await p.screenshot({ path: path.join(OUT, '00-before.png') }); await (async () => { const t = p.locator('text=Policy acknowledgments'); if (!(await t.count())) { const ph = p.locator('text=/F\.5/').first(); if (await ph.count()) await ph.click(); await p.waitForTimeout(800); } await p.locator('text=Policy acknowledgments').first().click(); })(); await p.waitForTimeout(1500);
    await p.screenshot({ path: path.join(OUT, '02-staff-policy-task.png') });
    ok(await p.locator('button', { hasText: 'Open My Copy' }).count() === 1, 'staff: the signed Code of Conduct has Open My Copy');
    ok(await p.locator('button', { hasText: /Sign Here|Read and Sign|Sign/ }).count() >= 1, 'staff: the unsigned policies can be signed from the task');
    await opensPdf(p, 'staff', 'Open My Copy');
    await p.locator('.bottom button', { hasText: 'Documents' }).click().catch(() => {}); await p.waitForTimeout(1000);
    await p.screenshot({ path: path.join(OUT, '03-staff-documents.png') });
    ok(p.errs.length === 0, `staff: no page errors (${p.errs.join(' | ')})`);
    await p.context().close();
  }
  await browser.close();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
