#!/usr/bin/env node
/**
 * Documents to Sign: an offer waiting for GFC is countersigned right there
 * (owner, 2026-12-09: "I dont have option to countersign here, I have to
 * countersign in onboarding").
 *
 * Boots the REAL app on an in-memory store (TEST DATA ONLY), sends a hybrid
 * clinician four agreements, has her sign all four, then drives Admin Hub >
 * Documents to Sign in a real browser: the offer waits for GFC, each agreement
 * reads "Signed · GFC to countersign" (never "1 of 1 done"), the office
 * countersigns from the page with a drawn signature, and the agreements read
 * fully executed. Screenshots go to $SHOTS (default /tmp/countersign-shots).
 *
 *   node scripts/verify_countersign_queue_render.js
 */
process.env.PORT = process.env.PORT || '4781';
const path = require('path'); const fs = require('fs');
const bcrypt = require('bcryptjs');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const env = require('./demo/demo_env');
const { STORE } = env;
const FILES = new Map();
const gd = require(path.join(__dirname, '..', 'googledrive.js'));
gd.uploadStaffDocumentFile = async (_r, _p, name, buf) => { const id = `f${FILES.size + 1}`; FILES.set(id, Buffer.from(buf)); return { fileId: id }; };
gd.downloadFileBuffer = async (id) => { if (!FILES.has(id)) throw new Error('File not found'); return FILES.get(id); };
const email = require(path.join(__dirname, '..', 'email.js'));
const SENT = [];
email.sendEmail = async (to, subject, text) => { SENT.push({ to, subject, text }); return { success: true }; };

// Outside files (React, Babel, icons) fetched once with curl and served
// locally, the same way scripts/demo/browser.js does.
const os = require('os'); const crypto = require('crypto'); const { execFileSync } = require('child_process');
const CDN = process.env.GFC_DEMO_CDN || path.join(os.tmpdir(), 'gfc-demo-cdn'); fs.mkdirSync(CDN, { recursive: true });
// CDNs the sandbox cannot reach are served from `npm pack` copies in
// $GFC_CDN_PKGS (default /tmp/cdnpkgs): react, react-dom, @babel/standalone,
// @tailwindcss/browser, @tabler/icons-webfont.
const PKGS = process.env.GFC_CDN_PKGS || '/tmp/cdnpkgs';
const pkgDir = (prefix) => { try { const d = fs.readdirSync(PKGS).find(x => x.startsWith(prefix) && !x.endsWith('.tgz')); return d ? path.join(PKGS, d, 'package') : null; } catch (_) { return null; } };
function local(url) {
  const u = new URL(url);
  const map = [
    [/unpkg\.com\/react@18/, 'react-18', 'umd/react.production.min.js', 'application/javascript'],
    [/unpkg\.com\/react-dom@18/, 'react-dom-18', 'umd/react-dom.production.min.js', 'application/javascript'],
    [/@babel\/standalone/, 'babel-standalone', 'babel.min.js', 'application/javascript'],
    [/cdn\.tailwindcss\.com/, 'tailwindcss-browser', 'dist/index.global.js', 'application/javascript']
  ];
  for (const [re, pre, file, type] of map) if (re.test(url)) { const d = pkgDir(pre); if (d) return { body: fs.readFileSync(path.join(d, file)), contentType: type }; }
  if (/@tabler\/icons-webfont/.test(url)) {
    const d = pkgDir('tabler-icons-webfont'); if (!d) return null;
    const rel = u.pathname.replace(/^.*?\/dist\//, 'dist/');
    const f = path.join(d, rel); if (!fs.existsSync(f)) return null;
    return { body: fs.readFileSync(f), contentType: f.endsWith('.css') ? 'text/css' : f.endsWith('.woff2') ? 'font/woff2' : 'application/octet-stream' };
  }
  return null;
}
function cached(url) {
  const hit = local(url); if (hit) return hit;
  if (/fonts\.g|sheetjs/.test(url)) return { body: Buffer.from(''), contentType: /css/.test(url) ? 'text/css' : 'application/javascript' };
  const f = path.join(CDN, crypto.createHash('sha1').update(url).digest('hex'));
  if (!fs.existsSync(f)) { try { execFileSync('curl', ['-sSL', '-m', '60', '-A', 'Mozilla/5.0 Chrome/120', '-D', f + '.h', '-o', f, url]); } catch (_) { return null; } }
  let type = 'application/octet-stream';
  try { const m = fs.readFileSync(f + '.h', 'utf8').match(/content-type:\s*([^\r\n;]+)/gi); if (m) type = m[m.length - 1].split(':')[1].trim(); } catch (_) {}
  return { body: fs.readFileSync(f), contentType: type };
}
const SHOTS = process.env.SHOTS || '/tmp/countersign-shots'; fs.mkdirSync(SHOTS, { recursive: true });
let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n}${d !== undefined ? ` — ${JSON.stringify(d).slice(0, 300)}` : ''}`); } };
const BASE = env.BASE;
const call = async (m, u, body, tok) => {
  const isForm = body instanceof FormData;
  const r = await fetch(BASE + u, { method: m, headers: Object.assign({}, isForm ? {} : { 'Content-Type': 'application/json' }, tok ? { Authorization: `Bearer ${tok}` } : {}), body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
  let b = null; try { b = await r.json(); } catch (_) {}
  return { status: r.status, body: b };
};
async function agreementPdf(title, hire) {
  const doc = await PDFDocument.create(); const page = doc.addPage([612, 792]); const font = await doc.embedFont(StandardFonts.Helvetica);
  [[740, `${title} (TEST DATA)`], [700, 'Date: ____________________'], [680, hire], [600, 'IN WITNESS WHEREOF, the Parties have signed.'],
    [570, 'GODWINS FAMILY CARE LLC'], [554, 'Signature: _______________________________'], [538, 'Printed Name: GFC Admin'], [522, 'Title: Chief Executive Officer'], [506, 'Date: _______________________________'],
    [480, 'CLINICIAN'], [464, 'Signature: _______________________________'], [448, `Printed Name: ${hire}`], [432, 'Date: _______________________________']]
    .forEach(([y, t]) => page.drawText(t, { x: 60, y, size: 11, font }));
  return Buffer.from(await doc.save());
}
const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PW = 'Passw0rdAbc';

(async () => {
  const hash = await bcrypt.hash(PW, 4);
  STORE.set('users', [{ id: 'u_admin', role: 'admin', email: 'admin@example.test', name: 'GFC Admin', accountStatus: 'active', password: hash }]);
  await env.boot();
  const adminTok = (await call('POST', '/api/auth/login', { email: 'admin@example.test', password: PW })).body.token;
  await call('POST', '/api/users', { name: 'Kara Stone', email: 'kara@example.test', password: 'Gf1abcdef0123456789Z', accountType: 'provider', sendWelcomeEmail: false, employmentType: 'HYBRID' }, adminTok);
  const kara = (STORE.get('users') || []).find(u => u.email === 'kara@example.test');
  const parts = [['TEST Offer of Engagement', 'offer'], ['TEST Clinician Employment Agreement', 'offer'], ['TEST Confidentiality NDA', 'nda'], ['TEST IME Services Agreement', 'contract']];
  const fd = new FormData();
  for (const [t] of parts) fd.append('files', new Blob([await agreementPdf(t, 'Kara Stone, FNP-C')], { type: 'application/pdf' }), `${t}.pdf`);
  fd.append('titles', JSON.stringify(parts.map(p => p[0]))); fd.append('roles', JSON.stringify(parts.map(p => p[1]))); fd.append('title', 'TEST Offer and Agreements');
  check('the offer is sent', (await call('POST', `/api/onboarding/admin/people/${kara.id}/offer`, fd, adminTok)).status === 200);
  const link = /password-reset-([0-9a-f]{64})/.exec(SENT.filter(m => m.to === 'kara@example.test').pop().text)[1];
  const kTok = (await call('POST', '/api/auth/reset-password', { token: link, newPassword: 'Kara1Passw0rd' })).body.signIn.token;
  const docs = (await call('GET', '/api/my/offer', null, kTok)).body.docs;
  for (const d of docs) await call('POST', `/api/my/document-sends/${d.id}/sign`, { printedName: 'Kara Stone', acknowledged: true, signaturePng: SIG }, kTok);
  check('she signs all four', ((STORE.get('users') || []).find(u => u.id === kara.id).offer || {}).status === 'signed');
  env.settleUsers();

  const { chromium } = require('playwright');
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
  const shoot = async (w, h, tag) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    await ctx.route(/^https:\/\//, async route => {
      const got = cached(route.request().url());
      if (!got) return route.abort();
      route.fulfill({ status: 200, body: got.body, contentType: got.contentType, headers: { 'access-control-allow-origin': '*' } });
    });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/admin`);
    await page.waitForTimeout(2500);
    if (await page.locator('input[type=password]').isVisible().catch(() => false)) {
      await page.locator('input[type=email], input[type=text]').first().fill('admin@example.test');
      await page.locator('input[type=password]').fill(PW);
      await page.getByRole('button', { name: /Sign In/i }).click();
      await page.waitForTimeout(3000);
    }
    const nav = w < 700 ? page.getByText('Sign', { exact: true }).last() : page.getByText('Documents to Sign', { exact: true }).first();
    if (await nav.isVisible().catch(() => false)) { await nav.click(); await page.waitForTimeout(2500); }
    return { ctx, page };
  };
  // Desktop
  let { ctx, page } = await shoot(1440, 900, 'desktop');
  await page.getByText('Waiting for GFC to countersign').waitFor({ timeout: 15000 }).catch(() => {});
  const body = await page.locator('main, body').first().innerText();
  check('the page lists her offer as waiting for GFC', /Waiting for GFC to countersign/.test(body) && /Kara Stone: offer and agreements/.test(body), body.slice(0, 600));
  check('each agreement reads "Signed · GFC to countersign", never "1 of 1 done"', (body.match(/Signed · GFC to countersign/g) || []).length === 4 && !/TEST Offer of Engagement[\s\S]{0,120}1 of 1 done/.test(body));
  await page.screenshot({ path: `${SHOTS}/01-waiting-desktop.png`, fullPage: false });
  {
    const ph = await shoot(390, 844, 'phone');
    const t = await ph.page.locator('body').innerText();
    check('on a phone, the offer and its Countersign button show too', /Kara Stone: offer and agreements/.test(t) && await ph.page.getByRole('button', { name: 'Countersign' }).first().isVisible());
    await ph.page.screenshot({ path: `${SHOTS}/01-waiting-phone.png`, fullPage: false });
    await ph.ctx.close();
  }
  await page.getByRole('button', { name: 'Countersign' }).first().click({ timeout: 15000 });
  await page.waitForTimeout(500);
  const submit = page.locator('.ds-box button', { hasText: 'Countersign' });
  check('Countersign stays off until every field is done', await submit.isDisabled());
  await page.locator('.ds-box input[type=checkbox]').check();
  const inputs = page.locator('.ds-box input[type=text]');
  await inputs.nth(0).fill('GFC Admin'); await inputs.nth(1).fill('Chief Executive Officer');
  const pad = page.locator('.ds-box canvas').first();
  const bb = await pad.boundingBox();
  await page.mouse.move(bb.x + 20, bb.y + bb.height / 2); await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(bb.x + 20 + i * 15, bb.y + bb.height / 2 + (i % 2 ? -12 : 12));
  await page.mouse.up(); await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/02-countersign-form-desktop.png`, fullPage: false });
  check('Countersign turns on once signed', !(await submit.isDisabled()));
  await submit.click();
  await page.getByText(/Countersigned 4 agreements for Kara Stone/).waitFor({ timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const after = await page.locator('main, body').first().innerText();
  check('the page confirms all four countersigned', /Countersigned 4 agreements for Kara Stone/.test(after), after.slice(0, 400));
  check('each agreement now reads fully executed', (after.match(/Fully executed/g) || []).length >= 4 && !/Signed · GFC to countersign/.test(after));
  await page.screenshot({ path: `${SHOTS}/03-fully-executed-desktop.png`, fullPage: false });
  const executed = (STORE.get('caregiver_documents') || []).filter(d => d.countersigned && String(d.caregiver_id || d.owner_id || '').includes(kara.id) || (d.countersigned && JSON.stringify(d).includes(kara.id)));
  check('four fully executed copies are filed to her Documents', executed.length === 4, executed.length);
  check('her offer reads countersigned on the offer card too', ((STORE.get('users') || []).find(u => u.id === kara.id).offer.docs || []).every(d => d.countersignedAt));
  await ctx.close();
  await browser.close();
  console.log(`\n${pass}/${pass + fail} checks passed.`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
