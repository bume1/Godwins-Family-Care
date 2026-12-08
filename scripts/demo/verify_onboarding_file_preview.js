// Self-test: a file on an onboarding task opens ON THE PAGE for the person and
// for the office, on a laptop and a phone (2026-12-08). Before this, the page
// fired a hidden download link, which showed nothing on a phone or in the
// in-app browser. Real app, in-memory store, Drive stubbed. TEST DATA ONLY.
// Run: CDN_PKGS=/tmp/cdnpkgs node scripts/demo/verify_onboarding_file_preview.js <outDir> <sample.pdf>
const fs = require('fs'); const path = require('path');
const OUT = process.argv[2] || path.join(__dirname, 'out', 'onboarding-file-preview');
const PDF = process.argv[3];
fs.mkdirSync(OUT, { recursive: true });
process.env.PORT = process.env.PORT || '4797';
const env = require('./demo_env');
const drive = require('../../googledrive');
const files = new Map();
drive.uploadStaffDocumentFile = async (folder, person, name, buf) => { const id = `DEMOFILE${files.size + 1}xxxxxxxx`; files.set(id, buf); return { fileId: id, webViewLink: 'https://drive.google.com/file/d/x/view' }; };
drive.downloadFileBuffer = async (id) => files.get(id);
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
(async () => {
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await call('POST', '/api/users', a.token, { name: 'TEST Riley Brooks', email: 'riley.brooks@example.com', password: PW, sendWelcomeEmail: false, accountTypes: ['billing'], employmentType: 'W2' });
  env.settleUsers();
  const users = STORE.get('users'); users.forEach(u => { u.welcomeDone = true; }); STORE.set('users', users);
  const id = STORE.get('users').find(u => u.email === 'riley.brooks@example.com').id;
  ok((await call('PUT', `/api/onboarding/admin/people/${id}/inputs`, a.token, { chapter: 'F', startDate: '2026-12-08' })).status === 200, 'office starts TEST Riley on onboarding');
  const s = await login('riley.brooks@example.com', PW);
  const browser = await chromium.launch();
  // A real phone-style photo (JPEG, no file extension) and a real PDF.
  const shot = await browser.newPage({ viewport: { width: 600, height: 380 } });
  await shot.setContent('<div style="width:560px;height:340px;margin:20px;border-radius:16px;background:#1f4e5f;color:#fff;font:600 24px sans-serif;padding:26px;box-sizing:border-box">TEST CPR CARD<br><span style="font-size:17px;font-weight:400">Sample only, not a real card</span><br><br>TEST Riley Brooks<br><span style="font-size:17px">Expires 12/2028</span></div>');
  const photo = await shot.screenshot({ type: 'jpeg', quality: 85 }); await shot.close();
  const pdf = fs.readFileSync(PDF);
  const up = async (tok, url, buf, name) => { const fd = new FormData(); fd.append('file', new Blob([buf]), name); const r = await fetch(BASE + url, { method: 'POST', headers: { Authorization: `Bearer ${tok}` }, body: fd }); return r.status; };
  ok(await up(s.token, '/api/onboarding/me/items/F.4.01/files', pdf, 'TEST interview notes.pdf') === 200, 'staff attaches a PDF to a task');
  ok(await up(s.token, '/api/onboarding/me/items/F.4.01/files', photo, 'IMG_2041') === 200, 'staff attaches a phone photo with no extension');
  const me = await call('GET', '/api/onboarding/me', s.token);
  const item = me.body.track.items.find(i => i.id === 'F.4.01');
  const photoFile = item.files.find(f => f.name === 'IMG_2041');
  const r = await fetch(BASE + `/api/onboarding/me/items/F.4.01/files/${photoFile.id}`, { headers: { Authorization: `Bearer ${s.token}` } });
  ok(r.headers.get('content-type') === 'image/jpeg', `the photo is served as an image (${r.headers.get('content-type')})`);

  async function page(email, pw, w, h) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, acceptDownloads: true });
    await ctx.route(/^https?:\/\/(?!localhost)/, rt => { const url = rt.request().url();
      if (url.includes('fonts.g')) return rt.fulfill({ status: 200, body: '', contentType: 'text/css' });
      const f = localFor(url); if (!f || !fs.existsSync(f)) return rt.abort();
      rt.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } }); });
    await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    const p = await ctx.newPage(); p.errs = []; p.downloads = 0;
    p.on('pageerror', e => p.errs.push(e.message)); p.on('download', () => { p.downloads++; });
    await p.goto(BASE + '/login'); await p.fill('input[autocomplete=username]', email); await p.fill('input[type=password]', pw); await p.click('button[type=submit]'); await p.waitForTimeout(2500);
    return p;
  }
  async function openAndCheck(p, linkText, label, file) {
    await p.locator('a', { hasText: linkText }).first().click();
    await p.waitForSelector('[data-file-preview] img', { timeout: 15000 }).catch(() => null);
    await p.waitForTimeout(1200);
    const n = await p.locator('[data-file-preview] img').count();
    ok(n > 0, `${label}: "${linkText}" opens on the page (${n} image${n === 1 ? '' : 's'})`);
    ok(p.downloads === 0, `${label}: nothing is downloaded behind the scenes`);
    ok(await p.locator('[data-file-preview] a', { hasText: 'Download' }).count() === 1 && await p.locator('[data-file-preview] a', { hasText: 'Open in New Tab' }).count() === 1, `${label}: Open in New Tab and Download sit beside it`);
    await p.screenshot({ path: path.join(OUT, file) });
    await p.locator('[data-file-preview] button', { hasText: 'Close' }).click();
    ok(await p.locator('[data-file-preview]').count() === 0, `${label}: Close puts the page back`);
  }
  // Her side: Documents tab, then the task itself.
  for (const [w, h, tag] of [[1280, 860, 'desktop'], [390, 844, 'phone']]) {
    const p = await page('riley.brooks@example.com', PW, w, h);
    await p.goto(BASE + '/onboarding'); await p.waitForTimeout(3500);
    await p.locator('.bottom button', { hasText: 'Documents' }).click(); await p.waitForTimeout(800);
    if (tag === 'desktop') await p.screenshot({ path: path.join(OUT, '01-staff-documents-tab.png') });
    await openAndCheck(p, 'TEST interview notes.pdf', `staff ${tag}, PDF`, `02-staff-pdf-${tag}.png`);
    await openAndCheck(p, 'IMG_2041', `staff ${tag}, photo`, `03-staff-photo-${tag}.png`);
    ok(p.errs.length === 0, `staff ${tag}: no page errors (${p.errs.join(' | ')})`);
    await p.context().close();
  }
  // The office side: the person's record, the task, the file.
  for (const [w, h, tag] of [[1280, 860, 'desktop'], [390, 844, 'phone']]) {
    const p = await page('admin@godwinsfamilycarellc.com', 'gfcforever2026', w, h);
    await p.goto(BASE + `/onboarding?person=${encodeURIComponent(id)}`); await p.waitForTimeout(4000);
    await p.locator('text=Application and structured interview').first().click(); await p.waitForTimeout(1500);
    if (tag === 'desktop') await p.screenshot({ path: path.join(OUT, '04-office-task-files.png') });
    await openAndCheck(p, 'TEST interview notes.pdf', `office ${tag}, PDF`, `05-office-pdf-${tag}.png`);
    await openAndCheck(p, 'IMG_2041', `office ${tag}, photo`, `06-office-photo-${tag}.png`);
    ok(p.errs.length === 0, `office ${tag}: no page errors (${p.errs.join(' | ')})`);
    await p.context().close();
  }
  await browser.close();
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
