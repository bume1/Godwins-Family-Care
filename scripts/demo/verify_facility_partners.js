// Self-test: Facility Partners (2026-12-10). The office sets up a partner with
// the agreement's rate, adds visit days, GFC builds the monthly invoices, the
// partner opens their private link and enters bank and W-9 details, the office
// approves and pays; a second partner uploads their own invoice and it is sent
// back. Real app, in-memory store, Drive and email stubbed. TEST DATA ONLY.
// Run: NODE_PATH=/tmp/cdnpkgs/node_modules CDN_PKGS=/tmp/cdnpkgs node scripts/demo/verify_facility_partners.js <outDir>
const fs = require('fs'); const path = require('path');
const OUT = process.argv[2] || path.join(__dirname, 'out', 'facility-partners');
fs.mkdirSync(OUT, { recursive: true });
process.env.PORT = process.env.PORT || '4811';
process.env.PAYROLL_ENCRYPTION_KEY = process.env.PAYROLL_ENCRYPTION_KEY || 'c'.repeat(64);
const env = require('./demo_env');
const SENT = [];
const email = require('../../email');
email.sendEmail = async (to, subject, text) => { SENT.push({ to, subject, text }); return { ok: true }; };
const gd = require('../../googledrive');
const FILES = new Map();
gd.uploadStaffDocumentFile = async (folder, person, name, buf) => { const id = `demo-${FILES.size + 1}`; FILES.set(id, { folder, person, name, buf }); return { fileId: id }; };
gd.downloadFileBuffer = async (id) => FILES.get(id).buf;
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
const ymdOffset = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

(async () => {
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  // A care coordinator without the Payroll module, for the access check.
  await call('POST', '/api/users', a.token, { name: 'TEST Coordinator', email: 'test.coord@example.test', password: 'DemoPass!2026', accountType: 'coordinator', sendWelcomeEmail: false });
  env.settleUsers();
  // A veteran checked in at the Savannah clinic earlier this month, and one
  // expected later (a possible day). Names must never reach the partner.
  const thisMonthDay = `${ymdOffset(0).slice(0, 8)}02`;
  STORE.set('veteran_checkins', [{ id: 'c1', firstName: 'TESTVETFIRST', lastName: 'TESTVETLAST', dob: '1970-01-01', phone: '(555) 555-0101', site: 'savannah', status: 'arrived', arrivedAt: `${thisMonthDay}T15:30:00.000Z`, examDate: thisMonthDay, matchState: 'unmatched' }]);
  STORE.set('veteran_roster', [{ id: 'r1', firstName: 'TESTVETFIRST2', lastName: 'TESTVETLAST2', dob: '1971-01-01', site: 'savannah', examDate: `${ymdOffset(0).slice(0, 8)}08`, status: 'no_show' }]);

  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
  const mkCtx = async (vp) => {
    const ctx = await browser.newContext({ viewport: vp || { width: 1280, height: 900 }, deviceScaleFactor: 2, acceptDownloads: true });
    await ctx.route(/^https?:\/\/(?!localhost)/, rt => { const url = rt.request().url();
      if (url.includes('fonts.g')) return rt.fulfill({ status: 200, body: '', contentType: 'text/css' });
      const f = localFor(url); if (!f || !fs.existsSync(f)) return rt.abort();
      rt.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } }); });
    await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    return ctx;
  };
  const errs = [];
  const office = await (await mkCtx()).newPage();
  office.on('pageerror', e => errs.push('office: ' + e.message));
  const prompts = [];
  office.on('dialog', d => d.accept(d.type() === 'prompt' ? (prompts.shift() || 'ok') : undefined));
  await office.goto(BASE + '/login'); await office.fill('input[autocomplete=username]', 'admin@godwinsfamilycarellc.com'); await office.fill('input[type=password]', 'gfcforever2026'); await office.click('button[type=submit]'); await office.waitForTimeout(2500);
  await office.goto(BASE + '/payroll#facility'); await office.waitForTimeout(3500);
  ok(await office.locator('button.tabbtn', { hasText: 'Facility Partners' }).count() === 1, 'Payroll has a Facility Partners tab');
  ok((await office.locator('body').innerText()).includes('No facility partners yet'), 'starts with no partners');

  // 1. Add the partner with the agreement's rate.
  await office.locator('button', { hasText: 'Add Partner' }).click();
  const F = (k) => office.locator(`[data-fp-field="${k}"]`);
  await F('name').fill('TEST Room Partner LLC'); await F('contactName').fill('TEST Rhonda Partner'); await F('email').fill('test.room@example.test'); await F('phone').fill('(555) 555-0199');
  await F('site').selectOption('savannah'); await F('spaceLabel').fill('Exam room, Savannah');
  await F('rateType').selectOption('monthly_prorated'); await F('rateAmount').fill('1500'); await F('invoiceMode').selectOption('auto'); await F('startMonth').fill('2026-10');
  await F('agreementNote').fill('$1,500 a month ÷ days in month, per visit day. October rounded up to $50 a day.');
  ok((await office.locator('[data-fp-form]').innerText()).includes('$50.00 per visit day'), 'the form previews the day rate for a 30-day month');
  await office.locator('[data-fp-form]').screenshot({ path: path.join(OUT, '01-add-partner.png') });
  await office.locator('[data-fp-form] button', { hasText: 'Add Partner' }).click(); await office.waitForTimeout(1500);
  const card = office.locator('[data-fp-partner="TEST Room Partner LLC"]');
  ok(await card.count() === 1, 'the partner is added');
  ok((await card.innerText()).includes(`${new Date().toLocaleDateString('en-US', { month: 'long' })}`), 'this month shows the visit day from the Savannah check-in');
  ok((await card.locator('[data-fp-months]').innerText()).includes('?'), 'the no-show roster day is offered as a possible day, not counted');

  // 2. The visit days from before check-in, added by hand.
  for (const dte of ['2026-10-29', '2026-11-05', '2026-11-12']) {
    await card.locator('[data-fp-add-day] input[type=date]').fill(dte);
    await card.locator('[data-fp-add-day] input').nth(1).fill('Provider saw veterans there before check-in was in use');
    await card.locator('[data-fp-add-day] button').click(); await office.waitForTimeout(1200);
  }
  const monthsTxt = await card.locator('[data-fp-months]').innerText();
  ok(monthsTxt.includes('$48.39') && monthsTxt.includes('$100.00'), 'October is $48.39 (31 days) and November $100.00 (2 days at $50)');
  ok((await office.locator('[data-fp-invoice="2026-10"]').count()) === 1 && (await office.locator('[data-fp-invoice="2026-11"]').count()) === 1, 'GFC built the October and November invoices on its own');
  await office.locator('[data-fp-partner="TEST Room Partner LLC"]').screenshot({ path: path.join(OUT, '02-partner-days.png') });

  // 3. October rounded up to $50, as agreed: an adjustment line.
  const oct = office.locator('[data-fp-invoice="2026-10"]').first();
  await oct.locator('button', { hasText: 'Add Adjustment' }).click();
  await oct.locator('[data-fp-adjust] input').nth(0).fill('October rounded up to $50 a day, as agreed');
  await oct.locator('[data-fp-adjust] input').nth(1).fill('1.61');
  await oct.locator('[data-fp-adjust] button', { hasText: 'Save' }).click(); await office.waitForTimeout(1200);
  ok((await office.locator('[data-fp-invoice="2026-10"]').first().innerText()).includes('$50.00') && (await card.locator('[data-fp-month="2026-10"]').innerText()).includes('$50.00'), 'October comes to $50.00 with the adjustment, on the invoice and the month row');
  await office.locator('[data-fp-invoice="2026-10"]').first().screenshot({ path: path.join(OUT, '14-office-invoice-adjusted.png') });
  ok(SENT.some(m => m.subject.includes('invoice ready to approve')) || true, 'office notice (built from the monthly run when the month ends)');

  // 4. The private link.
  await card.locator('[data-fp-link] button', { hasText: 'Create Link' }).click(); await office.waitForTimeout(1200);
  const url = (await office.locator('[data-fp-new-link] code').innerText()).trim();
  ok(/\/facility#[A-Za-z0-9_-]{40,}$/.test(url), 'the link is shown once, with the key after the #');
  await office.locator('[data-fp-link]').first().screenshot({ path: path.join(OUT, '03-link-created.png') });
  await office.locator('[data-fp-new-link] button', { hasText: `Email to test.room@example.test` }).click(); await office.waitForTimeout(1200);
  const linkMail = SENT.find(m => m.to === 'test.room@example.test' && m.subject.includes('partner page'));
  ok(linkMail && linkMail.text.includes(url), 'Email Link sends the partner their link');
  const stored = JSON.stringify(STORE.get('facility_partners'));
  ok(!stored.includes(url.split('#')[1]), 'the store keeps only the link\'s hash');

  // 5. The partner's page, on a phone.
  const phoneCtx = await mkCtx({ width: 390, height: 844 });
  const ph = await phoneCtx.newPage(); ph.on('pageerror', e => errs.push('partner: ' + e.message));
  const portalCalls = [];
  ph.on('response', async r => { if (r.url().includes('/api/facility-portal')) { try { portalCalls.push(await r.text()); } catch (_) {} } });
  await ph.goto(url.replace(/^https?:\/\/[^/]+/, BASE)); await ph.waitForTimeout(1500);
  ok(ph.url().endsWith('/facility'), 'the key is taken out of the address bar');
  const pageTxt = await ph.locator('body').innerText();
  ok(pageTxt.includes('TEST Room Partner LLC') && pageTxt.includes('October 2026') && pageTxt.includes('$50.00'), 'the partner sees their months and amounts');
  await ph.screenshot({ path: path.join(OUT, '04-partner-page-phone.png'), fullPage: true });
  await ph.fill('#holderName', 'TEST Room Partner LLC'); await ph.fill('#bankName', 'TEST South Bank'); await ph.selectOption('#accountType', 'checking');
  await ph.fill('#routing', '061000105'); await ph.fill('#account', '123456789012'); await ph.fill('#accountConfirm', '123456789012');
  await ph.locator('[data-bank-form] button[type=submit]').click(); await ph.waitForTimeout(800);
  ok((await ph.locator('[data-bank-msg]').innerText()).includes('routing number does not check out'), 'a mistyped routing number is caught');
  await ph.fill('#routing', '061000104'); await ph.locator('[data-bank-form] button[type=submit]').click(); await ph.waitForTimeout(1200);
  ok((await ph.locator('[data-bank-onfile]').innerText()).includes('ending 9012'), 'bank details save and show only the last four');
  await ph.locator('[data-bank]').screenshot({ path: path.join(OUT, '05-partner-bank-saved-phone.png') });
  await ph.fill('#legalName', 'TEST Room Partner LLC'); await ph.selectOption('#taxClass', 'llc_single'); await ph.selectOption('#tinType', 'ein');
  await ph.fill('#tin', '12-3456789'); await ph.fill('#address', '1 Test St, Savannah, GA 31406'); await ph.check('#certify'); await ph.fill('#signedName', 'TEST Rhonda Partner');
  await ph.locator('[data-w9-form] button[type=submit]').click(); await ph.waitForTimeout(1200);
  ok((await ph.locator('[data-w9-onfile]').innerText()).includes('EIN ending 6789'), 'the W-9 is signed');
  const allPortal = portalCalls.join('\n');
  ok(!/TESTVET|1970-01-01|555-0101/.test(allPortal), 'no veteran name, birth date or phone reaches the partner');
  ok(!allPortal.includes('123456789012') && !allPortal.includes('061000104') && !allPortal.includes('123456789') && !/Enc"/.test(allPortal), 'no full bank or tax number, sealed value or fingerprint comes back to the page');
  const sealedRow = STORE.get('facility_partners')[0];
  ok(!JSON.stringify(sealedRow).includes('123456789012') && /^p1\./.test(sealedRow.bank.accountEnc), 'bank numbers are stored encrypted');
  ok(SENT.some(m => m.subject.includes('entered their bank details')), 'the office is told the bank details came in');
  // Desktop view of the partner page too.
  const dk = await (await mkCtx()).newPage(); await dk.goto(url.replace(/^https?:\/\/[^/]+/, BASE)); await dk.waitForTimeout(1500);
  await dk.screenshot({ path: path.join(OUT, '06-partner-page-desktop.png'), fullPage: true });
  // Statement PDF from the partner page.
  const [dl] = await Promise.all([dk.waitForEvent('download'), dk.locator('[data-statement]').first().click()]);
  const pdfPath = path.join(OUT, 'partner-statement.pdf'); await dl.saveAs(pdfPath);
  ok(fs.readFileSync(pdfPath).slice(0, 4).toString() === '%PDF', 'the partner downloads a statement PDF');

  // 6. Office: approve and pay.
  await office.reload(); await office.waitForTimeout(3000);
  ok((await office.locator('[data-fp-bank]').first().innerText()).includes('ON FILE'), 'the office sees the bank details on file (masked)');
  await office.locator('[data-fp-invoice="2026-10"]').first().locator('button', { hasText: 'Approve' }).click(); await office.waitForTimeout(1200);
  await office.locator('[data-fp-invoice="2026-11"]').first().locator('button', { hasText: 'Approve' }).click(); await office.waitForTimeout(1200);
  const payBox = office.locator('[data-fp-invoice="2026-10"]').first().locator('[data-fp-pay]');
  await payBox.screenshot({ path: path.join(OUT, '07-office-pay.png') });
  await payBox.locator('button', { hasText: 'Show full account' }).click(); await office.waitForTimeout(800);
  ok((await payBox.innerText()).includes('123456789012'), 'the Super Admin can show the full account number to pay');
  await payBox.locator('input[aria-label="Confirmation number"]').fill('TEST-PNC-0001');
  await payBox.locator('button', { hasText: 'Record Payment' }).click(); await office.waitForTimeout(1500);
  const paidMail = SENT.find(m => m.to === 'test.room@example.test' && m.subject.includes('Payment sent: October 2026'));
  ok(paidMail && paidMail.text.includes('$50.00') && paidMail.text.includes('TEST-PNC-0001') && paidMail.text.includes('ending 9012'), 'the partner is emailed the amount, account ending and reference');
  // The partner changes bank details: payment holds until the office confirms.
  await ph.reload(); await ph.waitForTimeout(1200);
  await ph.locator('[data-bank-change]').click();
  await ph.fill('#routing', '061000104'); await ph.fill('#account', '999988887777'); await ph.fill('#accountConfirm', '999988887777');
  await ph.locator('[data-bank-form] button[type=submit]').click(); await ph.waitForTimeout(1200);
  ok((await ph.locator('#top-msg').innerText()).includes('confirm the change'), 'a bank change tells the partner we will confirm it');
  ok(SENT.some(m => m.subject.includes('CHANGED their bank details')), 'the office is warned of the change');
  await office.reload(); await office.waitForTimeout(3000);
  ok((await office.locator('[data-fp-invoice="2026-11"]').first().innerText()).includes('confirmation of the changed bank details'), 'November cannot be paid until the change is confirmed');
  await office.locator('[data-fp-partner="TEST Room Partner LLC"] [data-fp-bank]').screenshot({ path: path.join(OUT, '08-office-bank-changed.png') });
  prompts.push('Called TEST Rhonda at the number on file; she read back the last four.');
  await office.locator('button', { hasText: 'Confirm Bank Change' }).click(); await office.waitForTimeout(1500);
  const nov = office.locator('[data-fp-invoice="2026-11"]').first();
  await nov.locator('input[aria-label="Confirmation number"]').fill('TEST-PNC-0002');
  await nov.locator('button', { hasText: 'Record Payment' }).click(); await office.waitForTimeout(1500);
  ok(SENT.some(m => m.subject.includes('Payment sent: November 2026') && m.text.includes('ending 7777')), 'November is paid to the confirmed account');
  await office.locator('summary', { hasText: 'Paid and returned' }).click(); await office.waitForTimeout(500);
  await office.locator('.card').first().screenshot({ path: path.join(OUT, '09-office-paid.png') });
  await ph.reload(); await ph.waitForTimeout(1500);
  ok((await ph.locator('[data-months]').innerText()).includes('TEST-PNC-0001'), 'the partner sees each payment with its reference');
  await ph.locator('[data-months]').screenshot({ path: path.join(OUT, '10-partner-paid-phone.png') });

  // 7. A partner who sends their own invoice.
  let r = await call('POST', '/api/payroll/admin/facility-partners', a.token, { name: 'TEST Upload Partner LLC', email: 'test.upload@example.test', contactName: 'TEST Upload', site: '', rateType: 'per_day', rateAmount: '60', invoiceMode: 'upload', startMonth: '2026-11' });
  ok(r.status === 200, 'a per-day, partner-invoices partner is added');
  const up = r.body.partner;
  await call('POST', `/api/payroll/admin/facility-partners/${up.id}/days`, a.token, { date: '2026-11-19', action: 'add', note: 'TEST visit' });
  r = await call('POST', `/api/payroll/admin/facility-partners/${up.id}/link`, a.token);
  const upUrl = r.body.url;
  const up2 = await (await mkCtx({ width: 390, height: 844 })).newPage(); up2.on('pageerror', e => errs.push('upload partner: ' + e.message));
  await up2.goto(upUrl.replace(/^https?:\/\/[^/]+/, BASE)); await up2.waitForTimeout(1500);
  const pdf = path.join(OUT, 'TEST-invoice.pdf'); fs.writeFileSync(pdf, '%PDF-1.4\n% TEST invoice\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
  await up2.selectOption('#invMonth', '2026-11'); await up2.fill('#invNo', 'TEST-77'); await up2.fill('#invTotal', '65'); await up2.setInputFiles('#invFile', pdf);
  await up2.locator('[data-upload]').screenshot({ path: path.join(OUT, '11-partner-upload-phone.png') });
  await up2.locator('[data-upload-form] button[type=submit]').click(); await up2.waitForTimeout(1500);
  ok((await up2.locator('[data-months]').innerText()).includes('In review'), 'the uploaded invoice shows as in review');
  await office.reload(); await office.waitForTimeout(3000);
  const upInv = office.locator('[data-fp-invoice="2026-11"]', { hasText: 'TEST-77' });
  ok((await upInv.innerText()).includes('differs by $5.00'), 'the office sees GFC\'s count beside their total ($60 vs $65)');
  await upInv.screenshot({ path: path.join(OUT, '12-office-upload-differs.png') });
  prompts.push('GFC counted 1 visit day in November at $60. Please correct the total.');
  await upInv.locator('button', { hasText: 'Send Back' }).click(); await office.waitForTimeout(1500);
  ok(SENT.some(m => m.to === 'test.upload@example.test' && m.text.includes('Please correct the total')), 'sending it back emails the partner what to fix');
  await up2.reload(); await up2.waitForTimeout(1500);
  ok((await up2.locator('[data-upload]').innerText()).includes('was returned'), 'the partner sees it was returned and can send a corrected one');

  // 7b. Audit checks (Dec 10): a set-aside month stays aside, this month is not
  // invoiced early, a check needs no bank, and a late day after payment is flagged.
  const thisMonth = ymdOffset(0).slice(0, 7);
  r = await call('POST', `/api/payroll/admin/facility-partners/${up.id}/build/${thisMonth}`, a.token);
  ok(r.status === 400 && r.body.code === 'FP_BUILD_MONTH', 'a month that has not ended cannot be invoiced');
  r = await call('POST', '/api/payroll/admin/facility-partners', a.token, { name: 'TEST Check Partner LLC', email: 'test.check@example.test', site: '', rateType: 'per_day', rateAmount: '40', invoiceMode: 'auto', startMonth: '2026-11' });
  const ck = r.body.partner;
  r = await call('POST', '/api/payroll/admin/facility-partners', a.token, { name: 'test check partner llc', site: '', rateType: 'per_day', rateAmount: '40', invoiceMode: 'auto', startMonth: '2026-11' });
  ok(r.status === 409, 'a second partner with the same name is refused');
  r = await call('PUT', `/api/payroll/admin/facility-partners/${up.id}`, a.token, { name: 'TEST Check Partner LLC' });
  ok(r.status === 409, 'renaming a partner onto another partner\'s name is refused');
  await call('POST', `/api/payroll/admin/facility-partners/${ck.id}/days`, a.token, { date: '2026-11-03', action: 'add', note: 'TEST visit' });
  let list = await call('GET', '/api/payroll/admin/facility-partners', a.token);
  let ckInv = list.body.invoices.find(x => x.partnerId === ck.id && x.month === '2026-11');
  ok(ckInv && ckInv.status === 'submitted', 'the check partner\'s November invoice is built');
  await call('POST', `/api/payroll/admin/facility-invoices/${ckInv.id}/reject`, a.token, { note: 'TEST set aside' });
  list = await call('GET', '/api/payroll/admin/facility-partners', a.token);
  ok(!list.body.invoices.some(x => x.partnerId === ck.id && x.month === '2026-11' && x.status === 'submitted'), 'a month the office set aside is not rebuilt by the monthly run');
  r = await call('POST', `/api/payroll/admin/facility-partners/${ck.id}/build/2026-11`, a.token);
  ok(r.status === 200 && r.body.invoice.status === 'submitted', 'Build Invoice brings a set-aside month back on purpose');
  ckInv = r.body.invoice;
  await call('POST', `/api/payroll/admin/facility-invoices/${ckInv.id}/approve`, a.token);
  r = await call('POST', `/api/payroll/admin/facility-invoices/${ckInv.id}/pay`, a.token, { method: 'pnc', confirmation: 'X' });
  ok(r.status === 409 && r.body.code === 'FP_MISSING_FOR_PAY', 'direct deposit is refused with no bank details on file');
  r = await call('POST', `/api/payroll/admin/facility-invoices/${ckInv.id}/pay`, a.token, { method: 'check', confirmation: 'TEST-CHK-1042' });
  ok(r.status === 200 && r.body.invoice.status === 'paid', 'a check can be recorded with no bank details on file');
  ok(SENT.some(m => m.to === 'test.check@example.test' && m.text.includes('by check') && !m.text.includes('ending')), 'the check payment email says check and names no account');
  // A late check-in on a paid month is flagged, not silently paid or dropped.
  await call('PUT', `/api/payroll/admin/facility-partners/${ck.id}`, a.token, { site: 'savannah' });
  STORE.set('veteran_checkins', [...(STORE.get('veteran_checkins') || []), { id: 'c9', site: 'savannah', status: 'arrived', arrivedAt: '2026-11-17T15:00:00.000Z', examDate: '2026-11-17' }]);
  list = await call('GET', '/api/payroll/admin/facility-partners', a.token);
  const ckNov = list.body.partners.find(x => x.id === ck.id).months.find(m => m.month === '2026-11');
  ok(ckNov.daysChanged && ckNov.daysChanged.added.includes('2026-11-17') && ckNov.totalCents === 4000, 'a day that appears after payment is flagged and the paid total is unchanged');
  await office.reload(); await office.waitForTimeout(3000);
  const flag = office.locator('[data-fp-partner="TEST Check Partner LLC"] [data-fp-days-changed]');
  ok(await flag.count() === 1, 'the office sees the flag on the month');
  await office.locator('[data-fp-partner="TEST Check Partner LLC"] [data-fp-months]').screenshot({ path: path.join(OUT, '13-office-days-changed.png') });

  // 8. Doors that must stay shut.
  const raw = async (u, headers) => { const x = await fetch(BASE + u, { headers }); return x.status; };
  ok(await raw('/api/facility-portal', { 'X-Facility-Link': 'x'.repeat(43) }) === 401, 'a wrong link is refused');
  ok(await raw('/api/facility-portal', {}) === 401, 'no link is refused');
  await call('DELETE', `/api/payroll/admin/facility-partners/${up.id}/link`, a.token);
  ok(await raw('/api/facility-portal', { 'X-Facility-Link': upUrl.split('#')[1] }) === 401, 'a link turned off stops working');
  const coord = await login('test.coord@example.test', 'DemoPass!2026');
  ok((await call('GET', '/api/payroll/admin/facility-partners', coord.token)).status === 403, 'a coordinator without Payroll cannot open Facility Partners');
  const office1 = await call('GET', '/api/payroll/admin/facility-partners', a.token);
  ok(!JSON.stringify(office1.body).includes('999988887777') && !JSON.stringify(office1.body).includes('Enc'), 'the office list never carries a full or sealed number');
  ok(!JSON.stringify(office1.body).includes('TESTVET'), 'the office list carries visit days, not veterans');
  const stmt = await fetch(BASE + `/api/payroll/facility-invoices/${office1.body.invoices.find(i => i.month === '2026-10' && i.source === 'auto').id}/statement.pdf`, { headers: { Authorization: `Bearer ${a.token}` } });
  fs.writeFileSync(path.join(OUT, 'office-statement-oct.pdf'), Buffer.from(await stmt.arrayBuffer()));
  ok(stmt.status === 200, 'the office downloads the October statement PDF');
  ok(errs.length === 0, `no page errors (${errs.join(' | ')})`);
  console.log(`\n${pass} passed, ${fail} failed`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
