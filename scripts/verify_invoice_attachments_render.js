#!/usr/bin/env node
// Render probe: the Attach Files flow on Billing → Invoice runs, in a real
// browser, desktop and phone, against the real app with TEST data. CDN
// scripts are fetched once with curl and served locally. Start the server as
// for verify_invoice_attachments.js (PROBE_DRIVE=1), then run this.
// Screenshots go to /tmp/gfc-attach-*.png. If cdn.tailwindcss.com is blocked, put
// npm's @tailwindcss/browser dist/index.global.js at $TMPDIR/gfc-clinical-render-cdn/tailwind.js.
// Original probe header follows.
// Live probe: other documents go with a client's home care invoices
// (owner, 2026-12-09: "an option to attach documents. Not just visit logs").
// Run against a server started with the probe harness and its Drive stand-in:
//   PORT=3199 DATA_STORE=memory MFA_ENFORCE=false PROBE_SIDE_PORT=3198 PROBE_DRIVE=1 \
//     node -r ./scripts/probe/capture_preload.js server.js
// TEST DATA only. Every assertion reads a stored value, a real route's answer,
// or the email the app actually built (attachments opened and read).

const BASE = process.env.PROBE_BASE || 'http://localhost:3199';
const SIDE = process.env.PROBE_SIDE || 'http://127.0.0.1:3198';
const ADMIN_EMAIL = process.env.PROBE_ADMIN_EMAIL || 'admin@godwinsfamilycarellc.com';
const ADMIN_PASSWORD = process.env.PROBE_ADMIN_PASSWORD || 'gfcforever2026';
const { PDFDocument } = require('pdf-lib');
let v0;
const path = require('path');

let pass = 0, fail = 0;
const ok = (label, cond, detail) => {
  if (cond) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}${detail !== undefined ? `\n         ${JSON.stringify(detail).slice(0, 900)}` : ''}`); }
};
const call = async (method, path, token, body) => {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const type = r.headers.get('content-type') || '';
  if (type.includes('application/pdf')) return { status: r.status, pdf: Buffer.from(await r.arrayBuffer()), disposition: r.headers.get('content-disposition') };
  let j = null; try { j = await r.json(); } catch (_) {}
  return { status: r.status, body: j };
};
const side = async (method, path, body) => (await fetch(SIDE + path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
const pdfText = async (buf) => {
  // Text a reader sees: pdfkit writes it as hex strings in the content streams.
  const zlib = require('zlib');
  const raw = buf.toString('latin1');
  let out = '';
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g; let m;
  while ((m = re.exec(raw))) {
    let s; try { s = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch (_) { continue; }
    for (const h of s.matchAll(/<([0-9a-fA-F]+)>/g)) out += Buffer.from(h[1], 'hex').toString('latin1');
    for (const t of s.matchAll(/\(([^)]*)\)\s*Tj/g)) out += t[1];
    out += '\n';
  }
  return out;
};
const STAMP = Date.now();
const at = (ymd, hh, mm = 0) => new Date(Date.parse(`${ymd}T${String(hh + 5).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`)).toISOString();


const upload = async (path, token, buf, name, label) => {
  const fd = new FormData(); fd.append('file', new Blob([buf]), name); if (label) fd.append('label', label);
  const r = await fetch(BASE + path, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
  let j = null; try { j = await r.json(); } catch (_) {}
  return { status: r.status, body: j };
};
const fakePdf = (tag) => Buffer.from(`%PDF-1.4\n% ${tag} (TEST DATA)\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`);
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a6a40000000049454e44ae426082', 'hex');

(async () => {
  const admin = ((await call('POST', '/api/auth/login', null, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD })).body || {}).token;
  if (!admin) { console.log('LOGIN FAILED — is the app running with MFA_ENFORCE=false?'); process.exit(1); }
  if (!(await side('GET', '/mail').catch(() => null))) { console.log('PROBE HARNESS NOT LOADED'); process.exit(1); }
  const before = (await side('GET', '/mail')).sent.length;

  console.log('\n--- 1. a carrier client and a family client (TEST DATA) ---');
  const carrier = (await call('POST', '/api/gfc/admin/billing-payers', admin, { name: `Probe LTC R ${STAMP}`, attn: 'Claims', addressLines: 'PO Box 1\nAtlanta, GA 30301', claimsEmail: 'claims3@example.test', invoiceMode: 'period' })).body.payer;
  const mk = async (name, extra) => {
    const r = await call('POST', '/api/users', admin, { email: `probe.iar.${name.split(' ')[1].toLowerCase()}.${STAMP}@example.test`, password: 'Probe12345!', name, sendWelcomeEmail: false, ...extra });
    return { id: r.body && r.body.id, name };
  };
  const cg = await mk(`Probe Cora ${STAMP}`, { accountType: 'caregiver', licenseLevel: 'pca', payRate: 18 });
  const ada = await mk(`TEST Abe ${STAMP}`, { role: 'client', accountType: 'client', practiceName: 'Probe practice' });
  const fam = await mk(`TEST Flo ${STAMP}`, { role: 'client', accountType: 'client', practiceName: 'Probe practice' });
  ok('the people exist', cg.id && ada.id && fam.id);
  for (const c of [ada, fam]) await call('PUT', `/api/gfc/admin/enrollment/${c.id}/rate`, admin, { hourlyRate: 30, dailyMinimumHours: 4 });
  await call('PUT', `/api/gfc/admin/billing/${ada.id}/bill-to`, admin, { type: 'carrier', payerId: carrier.id, insuredName: 'TEST Abe', policyNumber: 'P-2' });
  await call('PUT', `/api/gfc/admin/billing/${fam.id}/bill-to`, admin, { type: 'family', name: 'TEST Flo family', addressLines: '1 Main St', claimsEmail: 'family3@example.test' });
  const days = ['2026-11-12', '2026-11-13'];
  for (const c of [ada, fam]) for (const d of days) await call('POST', '/api/scheduling/time-logs', admin, { caregiverId: cg.id, clientId: c.id, clockInAt: at(d, 9), clockOutAt: at(d, 13, 30), reason: 'Probe hours (TEST DATA)' });
  const period = (await call('GET', `/api/payroll/admin/timesheets?schedule=caregivers&date=${days[0]}`, admin)).body.period;
  await call('POST', '/api/payroll/admin/timesheets/decide', admin, { schedule: 'caregivers', periodStart: period.start, periodEnd: period.end, userId: cg.id, decision: 'approve' });
  const run0 = await call('POST', '/api/gfc/admin/billing-runs', admin, { source: 'app', from: days[0], to: days[1] });
  const runId = run0.body.run.id;
  const base = `/api/gfc/admin/billing-runs/${runId}/clients`;
  const early = await call('GET', `${base}/${ada.id}/attachments`, admin);
  ok('files cannot be attached before the run is approved', early.status === 409 && early.body.code === 'RUN_NOT_APPROVED', early.body);
  const ap = await call('POST', `/api/gfc/admin/billing-runs/${runId}/approve`, admin);
  ok('the run is approved', ap.status === 200, ap.body);
  // Logs are not the point here: turn them off for the carrier.
  await call('POST', `/api/gfc/admin/billing-runs/${runId}/visit-logs`, admin, { clientId: ada.id, attach: false });
  const planOf = (v, c) => (v.send || []).find(p => p.clientId === c.id) || {};

  console.log('\n--- 2. documents on the client\'s file ---');
  const put = await side('POST', '/drive/put', { base64: fakePdf('care plan').toString('base64') });
  const put2 = await side('POST', '/drive/put', { base64: fakePdf('rejected').toString('base64') });
  const put3 = await side('POST', '/drive/put', { base64: fakePdf('other client').toString('base64') });
  await side('POST', '/seed', { key: 'client_document_uploads', rows: [
    { id: `probe-doc-${STAMP}-1`, clientId: ada.id, kind: 'physicianOrder', fileName: 'care_plan.pdf', mimeType: 'application/pdf', size: 120, driveFileId: put.fileId, status: 'accepted', uploadedAt: '2026-11-01T12:00:00Z', source: 'staff' },
    { id: `probe-doc-${STAMP}-2`, clientId: ada.id, kind: 'insuranceCard', fileName: 'blurry.pdf', mimeType: 'application/pdf', size: 90, driveFileId: put2.fileId, status: 'rejected', uploadedAt: '2026-11-02T12:00:00Z', source: 'client' },
    { id: `probe-doc-${STAMP}-3`, clientId: fam.id, kind: 'otherDocument', fileName: 'flo_plan.pdf', mimeType: 'application/pdf', size: 100, driveFileId: put3.fileId, status: 'accepted', uploadedAt: '2026-11-03T12:00:00Z', source: 'staff' }
  ] });
  let l = await call('GET', `${base}/${ada.id}/attachments`, admin);
  ok('the list shows Abe\'s accepted document', l.status === 200 && l.body.onFile.length === 1 && l.body.onFile[0].fileName === 'care_plan.pdf', l.body);
  ok('  and leaves off his rejected one and Flo\'s', l.body && !l.body.onFile.some(d => /blurry|flo_plan/.test(d.fileName)));
  ok('  it never hands the browser a Drive id', !JSON.stringify(l.body).includes('probe-drive-'));
  let a = await call('POST', `${base}/${ada.id}/attachments`, admin, { documentId: `probe-doc-${STAMP}-1` });
  ok('attaching it is saved on the run', a.status === 200 && planOf(a.body, ada).attachments.length === 1 && planOf(a.body, ada).attachments[0].source === 'on_file', a.body);
  ok('  the view carries no Drive id', !JSON.stringify(a.body).includes('probe-drive-'));
  a = await call('POST', `${base}/${ada.id}/attachments`, admin, { documentId: `probe-doc-${STAMP}-1` });
  ok('attaching it twice is refused', a.status === 409 && a.body.code === 'RUN_ATTACH_DUPLICATE', a.body);
  a = await call('POST', `${base}/${ada.id}/attachments`, admin, { documentId: `probe-doc-${STAMP}-2` });
  ok('a rejected document cannot be attached', a.status === 404, a.body);
  a = await call('POST', `${base}/${ada.id}/attachments`, admin, { documentId: `probe-doc-${STAMP}-3` });
  ok('another client\'s document cannot be attached', a.status === 404, a.body);
  l = await call('GET', `${base}/${ada.id}/attachments`, admin);
  ok('the list now marks it attached', l.body.onFile[0].attached === true, l.body);


  // Start the screen with nothing attached, so the browser does the attaching.
  v0 = await call('GET', `/api/gfc/admin/billing-runs/${runId}`, admin);
  for (const x of planOf(v0.body, ada).attachments) await call('DELETE', `${base}/${ada.id}/attachments/${x.id}`, admin);

  console.log('\n--- 3. the screen, in a browser ---');
  const fs = require('fs'); const os = require('os'); const { execFileSync } = require('child_process');
  let chromium; try { ({ chromium } = require('playwright')); } catch (e) { console.log('SKIP: no Playwright'); process.exit(0); }
  const CDN = path.join(os.tmpdir(), 'gfc-clinical-render-cdn'); fs.mkdirSync(CDN, { recursive: true });
  const CDN_FILES = [
    ['react.js', 'https://unpkg.com/react@18/umd/react.production.min.js', /^https:\/\/unpkg\.com\/react@18/],
    ['react-dom.js', 'https://unpkg.com/react-dom@18/umd/react-dom.production.min.js', /^https:\/\/unpkg\.com\/react-dom@18/],
    ['babel.js', 'https://unpkg.com/@babel/standalone@7/babel.min.js', /^https:\/\/unpkg\.com\/@babel/],
    ['tailwind.js', 'https://cdn.tailwindcss.com', /^https:\/\/cdn\.tailwindcss\.com/]
  ];
  for (const [file, url] of CDN_FILES) { const f = path.join(CDN, file); if (!fs.existsSync(f) || fs.statSync(f).size < 1000) execFileSync('curl', ['-sSL', '-m', '90', '-o', f, url]); }
  const browser = await chromium.launch();
  const shoot = async (label, viewport, isMobile) => {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, isMobile, hasTouch: isMobile });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    await page.route(/^https:\/\/(unpkg\.com|cdn\.tailwindcss\.com|cdn\.jsdelivr\.net|fonts\.)/, async (route) => {
      const u = route.request().url();
      const hit = CDN_FILES.find(([, , re]) => re.test(u));
      if (hit) return route.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(path.join(CDN, hit[0])) });
      return route.fulfill({ status: 200, contentType: u.includes('.css') || u.includes('fonts') ? 'text/css' : 'application/javascript', body: '' });
    });
    await page.addInitScript((t) => { localStorage.setItem('admin_token', t); window.tailwind = window.tailwind || { config: {} }; }, admin);
    await page.goto(`${BASE}/billing#new`, { waitUntil: 'networkidle' });
    await page.getByText('Invoice Runs').first().waitFor({ timeout: 20000 });
    await page.locator('button.cw-row', { hasText: 'APPROVED' }).first().click();
    await page.getByText('Attach Files', { exact: true }).first().waitFor({ timeout: 15000 });
    ok(`${label}: Attach Files shows on both clients' rows`, (await page.getByText('Attach Files', { exact: true }).count()) === 2);
    // Abe's row: open the picker.
    const abeRow = page.locator('div.flex.flex-wrap.justify-between', { hasText: 'TEST Abe' }).first();
    await abeRow.getByText('Attach Files', { exact: true }).click();
    await abeRow.getByText(/· care_plan\.pdf ·/).waitFor({ timeout: 10000 });
    ok(`${label}: the picker lists the document on file`, await abeRow.getByText(/· care_plan\.pdf ·/).isVisible());
    ok(`${label}:   and not the rejected one`, (await abeRow.getByText('blurry.pdf').count()) === 0);
    await page.screenshot({ path: `/tmp/gfc-attach-${label}-picker.png`, fullPage: true });
    if (label === 'desktop') {
      await abeRow.getByRole('button', { name: 'Attach', exact: true }).click();
      await abeRow.getByText(/^Attached: /).first().waitFor({ timeout: 10000 });
      ok(`${label}: Attach adds it to the list`, (await abeRow.getByText(/^Attached: /).count()) === 1);
      await abeRow.locator('input[type=file]').setInputFiles({ name: 'signed sheet.png', mimeType: 'image/png', buffer: PNG });
      await abeRow.getByPlaceholder(/Name it/).fill('Signed Timesheet');
      await abeRow.getByRole('button', { name: 'Upload and Attach' }).click();
      await abeRow.getByText('Signed Timesheet').first().waitFor({ timeout: 10000 });
      ok(`${label}: an upload attaches with its name`, (await abeRow.getByText(/^Attached: /).count()) === 2);
      ok(`${label}:   the label box clears after upload`, (await abeRow.getByPlaceholder(/Name it/).inputValue()) === '');
    } else {
      ok(`${label}: both attached files show`, (await abeRow.getByText(/^Attached: /).count()) === 2);
    }
    await page.screenshot({ path: `/tmp/gfc-attach-${label}-attached.png`, fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(`${label}: nothing runs off the side of the screen`, overflow <= 1, `${overflow}px`);
    ok(`${label}: no page errors`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  };
  await shoot('desktop', { width: 1440, height: 1000 }, false);
  await shoot('phone', { width: 390, height: 844 }, true);
  await browser.close();

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
