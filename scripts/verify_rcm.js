#!/usr/bin/env node
/**
 * Claims after release (RCM build, owner, 2026-12-04) — HTTP round trip
 * through the REAL server and routes, then the REAL billing page in Chromium
 * against that same server.
 *
 *   A. A released visit appears on the ledger by itself, with its charge in
 *      cents, its payer and a 12-month filing deadline (Medicare Advantage).
 *   B. Marking it uploaded; a second mark is refused.
 *   C. A 277CA rejection puts it in the work queue; resending needs a note.
 *   D. An 835 pays it: paid, patient share from the ERA, routine adjustments
 *      are not denials; the same file twice changes nothing.
 *   E. A second visit is denied (CO-50); it stays owed and in the queue.
 *   F. A rejected 999 is read as a rejected file; an 837 is refused; a non
 *      billing user is refused every route.
 *   G. The page: Payments and A/R opens, the tiles and aging read from the
 *      server, a file chosen in the browser is read, a claim opens to its
 *      denial in words, and an appeal is saved from the screen.
 *
 * Stubbed: the KV store only. Assertions read stored rows back.
 *   node scripts/verify_rcm.js
 */
process.env.PORT = process.env.PORT || '4631';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'rcm-verification-secret';
process.env.MFA_ENFORCE = 'false';
process.env.DATA_STORE = 'kv';
process.env.AUTO_CHANGELOG = 'false';
// The Availity mailbox points at a real SFTP server this script runs on
// localhost. Off at boot, so the scheduled run cannot race the checks below.
process.env.AVAILITY_SFTP_HOST = '127.0.0.1';
process.env.AVAILITY_SFTP_PORT = process.env.AVAILITY_SFTP_PORT || '4632';
process.env.AVAILITY_SFTP_USER = 'gfc-test';
process.env.AVAILITY_SFTP_PASSWORD = 'mailbox-test-pass';
process.env.AVAILITY_SFTP_ENABLED = 'false';

const path = require('path'); const fs = require('fs'); const os = require('os');
const { execFileSync } = require('child_process');
const Module = require('module');
const STORE = new Map();
class MemDb {
  async get(k) { return STORE.has(k) ? JSON.parse(JSON.stringify(STORE.get(k))) : null; }
  async set(k, v) { STORE.set(k, JSON.parse(JSON.stringify(v))); return true; }
  async delete(k) { STORE.delete(k); return true; }
  async list(p) { return [...STORE.keys()].filter(k => !p || k.startsWith(p)); }
  async empty() { STORE.clear(); return true; }
}
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (r, ...rest) {
  if (r === '@replit/database') return '__memdb__';
  return realResolve.call(this, r, ...rest);
};
require.cache['__memdb__'] = { id: '__memdb__', filename: '__memdb__', loaded: true, exports: MemDb };
const rows = (k) => STORE.get(k) || [];

const jwt = require('jsonwebtoken');
const config = require(path.join(__dirname, '..', 'config.js'));
const BASE = `http://127.0.0.1:${process.env.PORT}`;
let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n}${d !== undefined ? ` — ${typeof d === 'string' ? d : JSON.stringify(d).slice(0, 600)}` : ''}`); } };
const tok = (u) => {
  const sid = `sess_${u.id}`; const at = new Date().toISOString();
  STORE.set(`auth_session:${sid}`, { id: sid, userId: u.id, role: u.role, createdAt: at, lastSeenAt: at, absoluteExpiresAt: null, revokedAt: null, revokedReason: null, ipHash: null, userAgent: null, mfaVerified: true, surface: null });
  return jwt.sign({ id: u.id, email: u.email, name: u.name, role: u.role, sid }, process.env.JWT_SECRET, { expiresIn: '1h' });
};
const call = async (m, u, t, b) => {
  const r = await fetch(`${BASE}${u}`, { method: m, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` }, body: b ? JSON.stringify(b) : undefined });
  let j = null; try { j = await r.json(); } catch (_) {}
  return { status: r.status, body: j };
};

const isa = () => 'ISA*00*          *00*          *ZZ*AVAILITY       *ZZ*GODWINSFC      *261203*1200*^*00501*000000001*0*P*:~';
const wrap = (st, body) => `${isa()}\nGS*HP*AVAILITY*GFC*20261203*1200*1*X*005010X221A1~\nST*${st}*0001~\n${body}\nSE*10*0001~\nGE*1*1~\nIEA*1*000000001~`;
const ACK_277 = wrap('277', ['HL*1**20*1~', 'NM1*PR*2*UNITEDHEALTHCARE~', 'HL*4*3*PT~', 'TRN*2*41-901~', 'STC*A7:164*20261202*U*150.00~'].join('\n'));
const ERA = wrap('835', [
  'BPR*I*86.12*C*ACH*CCP*01*061000104*DA*1*1**01*061000104*DA*9*20261203~', 'TRN*1*EFT0001*1~',
  'N1*PR*UNITEDHEALTHCARE~', 'N1*PE*GODWINS FAMILY CARE LLC*XX*1538078357~', 'LX*1~',
  'CLP*41-901*1*150.00*86.12*21.53*MB*PC1*12*1~', 'CAS*CO*45*42.35~',
  'SVC*HC:99349*150.00*86.12**1~', 'CAS*PR*2*21.53~', 'AMT*B6*107.65~',
  'CLP*41-902*4*200.00*0*0*MB*PC2*12*1~', 'CAS*CO*50*200.00~', 'SVC*HC:99350*200.00*0**1~', 'LQ*HE*N130~'
].join('\n'));
const REJ_999 = wrap('999', ['AK1*HC*1*005010X222A1~', 'AK2*837*0001~', 'IK5*R*5~', 'AK9*R*1*1*0~'].join('\n'));
const CLAIM_837 = wrap('837', 'BHT*0019*00*1*20261203*1200*CH~');

const ADMIN = { id: 'adm', name: 'Office Admin', email: 'adm@example.test', role: config.ROLES.ADMIN, accountStatus: 'active' };
const RN = { id: 'rn', name: 'Nurse', email: 'rn@example.test', role: 'user', clinicalRole: 'rn', clinicalRoleConfirmed: true, hasClinicalAccess: true, accountStatus: 'active' };
const PATIENT = { id: 'c_1', role: config.ROLES.CLIENT, email: 'c1@example.test', name: 'Juanita Guess', slug: 'jg', enrollmentStatus: 'enrolled',
  intake: { medicare: { id: '1EG4TE5MK72', advantagePlan: 'UHC Medicare Advantage', advMemberId: 'UHC123' } } };
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const record = (id, eid, code, fee, date) => ({ id, clientId: PATIENT.id, puuid: 'p-1', encounterUuid: `enc-${eid}`, encounterEid: String(eid), date,
  renderingProvider: { id: 'fnp', name: 'Bethel Godwins', npi: '1902310568' }, services: [{ code, modifiers: [], units: 1 }],
  claimRelease: { at: `${date}T20:00:00.000Z`, by: { name: 'Biller' }, lines: [{ code, modifiers: [], units: 1, fee }] } });

(async () => {
  STORE.set('users', [ADMIN, RN, PATIENT]);
  STORE.set('encounter_billing', [record('b1', 901, '99349', '150.00', daysAgo(20)), record('b2', 902, '99350', '200.00', daysAgo(40)),
    { id: 'b3', clientId: PATIENT.id, encounterUuid: 'enc-903', encounterEid: '903', date: today }]);
  require(path.join(__dirname, '..', 'server.js'));
  await new Promise(r => setTimeout(r, 3000));
  const T = { admin: tok(ADMIN), rn: tok(RN) };

  console.log('\n── A. Released visits appear on the ledger ──');
  let r = await call('GET', '/api/gfc/admin/rcm', T.admin);
  check('the ledger reads', r.status === 200, r);
  const v = r.body;
  check('two released visits, the unreleased one left off', v.claims.length === 2 && rows('rcm_claims').length === 2, v.claims.map(c => c.encounterUuid));
  const c1 = v.claims.find(c => c.encounterEid === '901');
  check('charge in cents, payer from intake, 12-month deadline', c1.chargeCents === 15000 && c1.payerKind === 'medicare_advantage' && c1.filingLimitDays === 365 && c1.status === 'released', c1);
  check('A/R starts at the full charges', v.summary.insuranceOpenCents === 35000, v.summary);
  r = await call('GET', '/api/gfc/admin/rcm', T.admin);
  check('reading again creates no second row', rows('rcm_claims').length === 2);

  console.log('\n── B. Marked uploaded ──');
  const ids = v.claims.map(c => c.id);
  r = await call('POST', '/api/gfc/admin/rcm/submissions', T.admin, { claimIds: ids, batchLabel: 'batch-1.txt' });
  check('both marked uploaded', r.status === 200 && r.body.view.claims.every(c => c.status === 'submitted'), r.body);
  r = await call('POST', '/api/gfc/admin/rcm/submissions', T.admin, { claimIds: [ids[0]] });
  check('a second mark is refused', r.status === 400 && r.body.code === 'RCM_ALREADY_SUBMITTED', r.body);

  console.log('\n── C. A 277CA rejection ──');
  r = await call('POST', '/api/gfc/admin/rcm/files', T.admin, { fileName: 'ack.277', text: ACK_277 });
  check('read and matched', r.status === 200 && r.body.type === '277CA' && r.body.matched === 1, r.body);
  let cr = r.body.view.claims.find(c => c.encounterEid === '901');
  check('the claim is rejected and needs work', cr.status === 'rejected' && cr.needsWork && cr.rejection[0].category === 'A7', cr);
  r = await call('POST', `/api/gfc/admin/rcm/claims/${cr.id}/work`, T.admin, { action: 'resubmit' });
  check('resending without a note is refused', r.status === 400 && r.body.code === 'RCM_NOTE_REQUIRED', r.body);
  r = await call('POST', `/api/gfc/admin/rcm/claims/${cr.id}/work`, T.admin, { action: 'resubmit', note: 'Corrected member ID and resent' });
  check('resent with a note', r.status === 200 && r.body.view.claims.find(c => c.id === cr.id).status === 'submitted', r.body);
  const stored = rows('rcm_claims').find(c => c.id === cr.id);
  check('the note is stored on the claim, by name', stored.work[0].note === 'Corrected member ID and resent' && stored.work[0].by.name === 'Office Admin', stored.work);

  console.log('\n── D/E. An 835 pays one claim and denies the other ──');
  r = await call('POST', '/api/gfc/admin/rcm/files', T.admin, { fileName: 'era.835', text: ERA });
  check('read, both matched', r.status === 200 && r.body.matched === 2 && r.body.summary.paymentCents === 8612, r.body);
  const paid = r.body.view.claims.find(c => c.encounterEid === '901');
  const denied = r.body.view.claims.find(c => c.encounterEid === '902');
  check('paid: $86.12, patient share $21.53 from the ERA, no denials', paid.status === 'paid' && paid.paidCents === 8612 && paid.patientRespCents === 2153 && paid.denials.length === 0 && paid.insuranceOpenCents === 0, paid);
  check('denied: CO-50 in words, still owed, needs work', denied.status === 'denied' && denied.denials[0].key === 'CO-50' && /medically necessary/.test(denied.denials[0].text) && denied.insuranceOpenCents === 20000 && denied.needsWork, denied);
  check('summary: collected and owed', r.body.view.summary.paidCents === 8612 && r.body.view.summary.insuranceOpenCents === 20000 && r.body.view.summary.patientRespCents === 2153, r.body.view.summary);
  console.log('\n── D2. The patient share becomes a draft statement ──');
  const shares = rows('patient_invoices').filter(i => i.kind === 'cost_share');
  check('one draft drafted from the ERA, for the paid claim only', shares.length === 1 && shares[0].status === 'draft' && shares[0].claimId === paid.id && shares[0].clientId === PATIENT.id, shares);
  check('its line is the coinsurance, $21.53, dated the visit', shares[0] && shares[0].totalCents === 2153 && shares[0].lines.length === 1 && shares[0].lines[0].description === 'Coinsurance' && shares[0].lines[0].date === paid.serviceDate, shares[0]);
  check('the file message says a statement was drafted', /1 patient statement drafted for review/.test(r.body.message) && r.body.patientStatements.drafted === 1, r.body.message);
  check('the claim shows its statement', paid.patientStatement && paid.patientStatement.status === 'draft' && paid.patientStatement.totalCents === 2153, paid.patientStatement);
  const T_PT = tok(PATIENT);
  let pb = await call('GET', '/api/gfc/billing', T_PT);
  check('the patient does not see a draft', pb.status === 200 && pb.body.invoices.length === 0, pb.body);
  r = await call('POST', `/api/gfc/admin/billing/invoices/${shares[0].id}/send`, T.admin, {});
  check('billing sends it', r.status === 200 && r.body.invoice.status === 'open', r.body);
  pb = await call('GET', '/api/gfc/billing', T_PT);
  check('the patient now sees it with its parts', pb.status === 200 && pb.body.invoices.length === 1 && pb.body.invoices[0].kind === 'cost_share' && pb.body.balanceCents === 2153 && pb.body.invoices[0].lines[0].description === 'Coinsurance', pb.body);
  check('the statement record holds no payer or claim text for Stripe', !('payerName' in shares[0]));
  r = await call('POST', '/api/gfc/admin/rcm/files', T.admin, { fileName: 'era-again.835', text: ERA });
  check('the same file again changes nothing', r.status === 409 && r.body.code === 'RCM_FILE_ALREADY_READ' && rows('rcm_files').length === 2 && rows('patient_invoices').filter(i => i.kind === 'cost_share').length === 1, r.body);
  const file = rows('rcm_files').find(f => f.type === '835');
  check('the file is kept whole with its hash', file.text === ERA && /^[0-9a-f]{64}$/.test(file.sha256));
  const audit = rows('activity_log').concat(rows('activity_logs')).filter(a => /rcm_/.test(JSON.stringify(a)));
  check('the activity log holds counts, never the remittance', !JSON.stringify(audit).includes('Juanita') && !JSON.stringify(audit).includes('86.12'));

  console.log('\n── F. Refusals ──');
  r = await call('POST', '/api/gfc/admin/rcm/files', T.admin, { fileName: 'bad.999', text: REJ_999 });
  check('a rejected 999 is read as a rejected file', r.status === 200 && r.body.summary.rejected === true && /REJECTED/.test(r.body.message), r.body);
  let vv = (await call('GET', '/api/gfc/admin/rcm', T.admin)).body;
  check('a rejected file stands as its own alert', vv.rejectedFiles.length === 1 && vv.rejectedFiles[0].fileName === 'bad.999', vv.rejectedFiles);
  r = await call('POST', `/api/gfc/admin/rcm/files/${vv.rejectedFiles[0].id}/handled`, T.admin, { note: '' });
  check('marking it handled needs a note', r.status === 400 && r.body.code === 'RCM_NOTE_REQUIRED', r.body);
  r = await call('POST', `/api/gfc/admin/rcm/files/${vv.rejectedFiles[0].id}/handled`, T.rn, { note: 'x' });
  check('a nurse cannot mark it handled', r.status === 403, r.status);
  r = await call('POST', `/api/gfc/admin/rcm/files/${vv.rejectedFiles[0].id}/handled`, T.admin, { note: 'Fixed the subscriber loop and resent' });
  check('handled with a note clears the alert and is stored', r.status === 200 && r.body.view.rejectedFiles.length === 0 && rows('rcm_files').find(f => f.fileName === 'bad.999').handled.note === 'Fixed the subscriber loop and resent', r.body);
  r = await call('POST', '/api/gfc/admin/rcm/files', T.admin, { fileName: 'claims.837', text: CLAIM_837 });
  check('an 837 is refused', r.status === 400 && r.body.code === 'X12_IS_837', r.body);
  r = await call('POST', '/api/gfc/admin/rcm/files', T.admin, { text: 'not a file' });
  check('a non-X12 file is refused', r.status === 400 && r.body.code === 'X12_NO_ISA', r.body);
  for (const [m, u, b] of [['GET', '/api/gfc/admin/rcm'], ['POST', '/api/gfc/admin/rcm/files', { text: ERA }], ['POST', '/api/gfc/admin/rcm/submissions', { claimIds: ids }], ['POST', `/api/gfc/admin/rcm/claims/${ids[0]}/work`, { action: 'close' }]]) {
    r = await call(m, u, T.rn, b);
    check(`a nurse is refused ${m} ${u.replace(ids[0], ':id')}`, r.status === 403, r.status);
  }

  console.log('\n── G. The page, in Chromium, against this server ──');
  let chromium;
  try { ({ chromium } = require('playwright')); } catch (e) { console.log('  SKIP: Playwright not installed'); await mailboxSection(T); return done(); }
  const CDN = path.join(os.tmpdir(), 'gfc-clinical-render-cdn');
  fs.mkdirSync(CDN, { recursive: true });
  const CDN_FILES = [['react.js', 'https://unpkg.com/react@18/umd/react.production.min.js', /unpkg\.com\/react@18/],
    ['react-dom.js', 'https://unpkg.com/react-dom@18/umd/react-dom.production.min.js', /unpkg\.com\/react-dom@18/],
    ['babel.js', 'https://unpkg.com/@babel/standalone@7/babel.min.js', /unpkg\.com\/@babel\/standalone/],
    ['tailwind.js', 'https://cdn.tailwindcss.com', /cdn\.tailwindcss\.com/]];
  for (const [f, url] of CDN_FILES) { const p = path.join(CDN, f); if (!fs.existsSync(p) || fs.statSync(p).size < 1000) execFileSync('curl', ['-sSL', '-m', '90', '-o', p, url]); }
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.route(/^https:\/\/(unpkg\.com|cdn\.tailwindcss\.com)\//, async (route) => {
    const hit = CDN_FILES.find(([, , re]) => re.test(route.request().url()));
    if (hit) return route.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(path.join(CDN, hit[0])) });
    return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  });
  await page.route(/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr/, r => r.fulfill({ status: 200, body: '' }));
  // The offline Tailwind stand-in has no `tailwind` global for the page's config line.
  await page.addInitScript(() => { window.tailwind = window.tailwind || {}; });
  await page.addInitScript(([t, u]) => { localStorage.setItem('admin_token', t); localStorage.setItem('admin_user', JSON.stringify(u)); }, [T.admin, ADMIN]);
  await page.goto(`${BASE}/billing#ar`);
  await page.waitForSelector('text=Owed by Insurance', { timeout: 30000 }).catch(() => {});
  const body = await page.textContent('body');
  check('the tab opens on Payments and A/R', /Owed by Insurance/.test(body), body.slice(0, 400));
  check('tiles read the server: $200.00 owed, $86.12 collected, $21.53 patient share', body.includes('$200.00') && body.includes('$86.12') && body.includes('$21.53'));
  check('aging shows the denied claim in its bucket', /31–60 days/.test(body));
  const shown = (iso) => { const [y, m, d] = iso.split('-'); return `${Number(m)}/${Number(d)}/${y}`; };
  check('a service date is shown as stored, not a day early', body.includes(shown(daysAgo(40))), shown(daysAgo(40)));
  await page.screenshot({ path: path.join(os.tmpdir(), 'rcm-ar.png'), fullPage: true });
  // A second visit released, a 277CA for it chosen in the browser.
  const recs = rows('encounter_billing'); recs.push(record('b4', 904, '99349', '150.00', daysAgo(5))); STORE.set('encounter_billing', recs);
  await page.reload(); await page.waitForSelector('text=Released, Not Uploaded', { timeout: 20000 }).catch(() => {});
  check('a newly released visit waits to be marked uploaded', (await page.textContent('body')).includes('Released, Not Uploaded'));
  const tmp = path.join(os.tmpdir(), 'rcm-ack.277');
  fs.writeFileSync(tmp, ACK_277.replace('41-901', '41-904').replace('A7:164', 'A2:20'));
  await page.setInputFiles('input[type=file]', tmp);
  await page.waitForSelector('text=/Read a 277CA/', { timeout: 15000 }).catch(() => {});
  check('a file chosen in the browser is read', /Read a 277CA\. 1 claim updated/.test(await page.textContent('body')));
  check('…and its event reached the stored claim', (rows('rcm_claims').find(c => c.encounterEid === '904') || { events: [] }).events.length === 1);
  await page.click('button:has-text("Needs Work")');
  await page.click('button:has-text("Juanita Guess")');
  await page.waitForSelector('text=CO-50', { timeout: 10000 }).catch(() => {});
  const detail = await page.textContent('body');
  check('the denied claim opens to its reason in words and the next step', detail.includes('CO-50') && /medically necessary/.test(detail) && /appeal or write off/i.test(detail));
  await page.selectOption('select', 'appeal');
  await page.fill('input[maxlength="1000"]', 'Redetermination filed with the signed note');
  await page.click('button:has-text("Save")');
  await page.waitForTimeout(1500);
  const appealed = rows('rcm_claims').find(c => c.encounterEid === '902');
  check('an appeal saved from the screen is stored with its note', appealed.work.some(w => w.action === 'appeal' && /Redetermination/.test(w.note)), appealed.work);
  await page.click('button:has-text("Open")');
  check('the appealed claim reads "Appeal filed"', (await page.textContent('body')).includes('Appeal filed'));
  await page.setViewportSize({ width: 390, height: 900 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('no sideways scroll at phone width', overflow <= 1, overflow);
  await page.screenshot({ path: path.join(os.tmpdir(), 'rcm-ar-phone.png'), fullPage: true });
  check('no page errors', errors.length === 0, errors);
  await browser.close();
  await mailboxSection(T, chromium);
  done();
})().catch(e => { console.error(e); process.exit(1); });

// ── H. The Availity mailbox, against a real SFTP server ────────────────────
// ssh2's own server, holding files in memory. Nothing in the app is stubbed
// between the SFTP wire and the stored claim.
function startSftp(files, password) {
  const { Server, utils: { generateKeyPairSync, sftp: { STATUS_CODE, OPEN_MODE } } } = require('ssh2');
  const hostKey = generateKeyPairSync('ed25519').private;
  const log = { deletes: 0, writes: 0 };
  const attrs = (size, dir) => ({ mode: (dir ? 0o040755 : 0o100644), uid: 0, gid: 0, size, atime: 1764700000, mtime: 1764700000 });
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    client.on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === 'gfc-test' && ctx.password === password.value ? ctx.accept() : ctx.reject(['password'])));
    client.on('ready', () => client.on('session', (accept) => {
      const session = accept();
      session.on('sftp', (acc) => {
        const sftp = acc(); const handles = new Map(); let next = 0;
        const norm = (p) => String(p).replace(/^\.?\/*/, '').replace(/\/+$/, '');
        const isDir = (p) => norm(p) === '' || norm(p) === 'ReceiveFiles';
        const fileOf = (p) => { const n = norm(p); return n.startsWith('ReceiveFiles/') ? files.get(n.slice('ReceiveFiles/'.length)) : undefined; };
        const h = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(next); handles.set(next++, v); return b; };
        sftp.on('REALPATH', (id, p) => sftp.name(id, [{ filename: '/' + norm(p), longname: '/' + norm(p), attrs: attrs(0, true) }]));
        const st = (id, p) => { if (isDir(p)) return sftp.attrs(id, attrs(0, true)); const f = fileOf(p); return f ? sftp.attrs(id, attrs(f.length, false)) : sftp.status(id, STATUS_CODE.NO_SUCH_FILE); };
        sftp.on('STAT', st); sftp.on('LSTAT', st);
        sftp.on('OPENDIR', (id, p) => isDir(p) ? sftp.handle(id, h({ dir: norm(p), done: false })) : sftp.status(id, STATUS_CODE.NO_SUCH_FILE));
        sftp.on('READDIR', (id, hb) => {
          const o = handles.get(hb.readUInt32BE(0)); if (!o || o.done) return sftp.status(id, STATUS_CODE.EOF);
          o.done = true;
          const list = o.dir === 'ReceiveFiles' ? [...files.entries()].map(([n, b]) => ({ filename: n, longname: `-rw-r--r-- 1 0 0 ${b.length} Dec 3 12:00 ${n}`, attrs: attrs(b.length, false) })) : [{ filename: 'ReceiveFiles', longname: 'drwxr-xr-x 1 0 0 0 Dec 3 12:00 ReceiveFiles', attrs: attrs(0, true) }];
          sftp.name(id, list);
        });
        sftp.on('OPEN', (id, p, flags) => {
          if (flags & (OPEN_MODE.WRITE | OPEN_MODE.CREAT | OPEN_MODE.APPEND)) { log.writes++; return sftp.status(id, STATUS_CODE.PERMISSION_DENIED); }
          const f = fileOf(p); return f ? sftp.handle(id, h({ file: f })) : sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
        });
        sftp.on('FSTAT', (id, hb) => { const o = handles.get(hb.readUInt32BE(0)); return o && o.file ? sftp.attrs(id, attrs(o.file.length, false)) : sftp.status(id, STATUS_CODE.FAILURE); });
        sftp.on('READ', (id, hb, offset, len) => {
          const o = handles.get(hb.readUInt32BE(0)); if (!o || !o.file) return sftp.status(id, STATUS_CODE.FAILURE);
          if (offset >= o.file.length) return sftp.status(id, STATUS_CODE.EOF);
          sftp.data(id, o.file.subarray(offset, Math.min(o.file.length, offset + len)));
        });
        sftp.on('CLOSE', (id, hb) => { handles.delete(hb.readUInt32BE(0)); sftp.status(id, STATUS_CODE.OK); });
        sftp.on('REMOVE', (id) => { log.deletes++; sftp.status(id, STATUS_CODE.PERMISSION_DENIED); });
        sftp.on('RENAME', (id) => { log.deletes++; sftp.status(id, STATUS_CODE.PERMISSION_DENIED); });
      });
    }));
    client.on('error', () => {});
  });
  return new Promise(res => server.listen(Number(process.env.AVAILITY_SFTP_PORT), '127.0.0.1', () => res({ server, log })));
}

async function mailboxSection(T, chromium) {
  console.log('\n── H. The Availity mailbox, over real SFTP ──');
  let r = await call('POST', '/api/gfc/admin/rcm/mailbox/check', T.admin);
  check('switched off: a check is refused and says so', r.status === 409 && r.body.code === 'RCM_MAILBOX_NOT_SET_UP' && /switched off/.test(r.body.error), r.body);
  const files = new Map();
  const password = { value: 'mailbox-test-pass' };
  const { server, log } = await startSftp(files, password);
  process.env.AVAILITY_SFTP_ENABLED = 'true';
  const recs = rows('encounter_billing'); recs.push(record('b5', 905, '99349', '150.00', daysAgo(3))); STORE.set('encounter_billing', recs);
  await call('GET', '/api/gfc/admin/rcm', T.admin);
  const ack905 = ACK_277.replace('41-901', '41-905').replace('A7:164', 'A2:20').replace('000000001*0*P', '000000905*0*P');
  const era905 = ERA.replace(/41-901/g, '41-905').replace('EFT0001', 'EFT0905').replace(/CLP\*41-902[\s\S]*?LQ\*HE\*N130~\n?/, '');
  files.set('905-ack.277', Buffer.from(ack905));
  files.set('905-era.835', Buffer.from(era905));
  files.set('ERA-already-uploaded.835', Buffer.from(ERA));
  files.set('availity-report.txt', Buffer.from('Availity daily summary: 2 files received.'));
  r = await call('POST', '/api/gfc/admin/rcm/mailbox/check', T.admin);
  check('a check reads the two new response files', r.status === 200 && r.body.run.counts.read === 2 && r.body.run.counts.duplicate === 1 && r.body.run.counts.skipped === 1, r.body.run || r.body);
  const c905 = rows('rcm_claims').find(c => c.encounterEid === '905');
  const d905 = r.body.view && r.body.view.claims.find(c => c.encounterEid === '905');
  check('the claim moved on by itself: accepted, then paid', c905 && c905.events.length === 2 && d905 && d905.status === 'paid' && d905.paidCents === 8612, d905);
  const pulled = rows('rcm_files').filter(f => f.source === 'availity_mailbox');
  check('files read by the mailbox are stored whole and marked as collected', pulled.length === 2 && pulled.every(f => f.text && f.by.id === 'system:availity-mailbox'), pulled.map(f => f.fileName));
  check('the report file is remembered as not a response file', r.body.run.files.some(f => f.name === 'availity-report.txt' && f.outcome === 'not_response'));
  const notes1 = rows('pending_notifications').filter(n => n.type === 'rcm_mailbox_attention');
  check('nothing new to fix, so nobody was emailed', notes1.length === 0, notes1.length);
  check('nothing was deleted, renamed or written on the mailbox', log.deletes === 0 && log.writes === 0 && files.size === 4, log);
  const filesBefore = rows('rcm_files').length;
  r = await call('POST', '/api/gfc/admin/rcm/mailbox/check', T.admin);
  check('a second check finds nothing new and reads nothing twice', r.status === 200 && r.body.run.counts.new === 0 && rows('rcm_files').length === filesBefore, r.body.run);
  check('the screen data carries the last run, never the password', r.body.view.mailbox.lastRun && !JSON.stringify(r.body).includes('mailbox-test-pass'));
  password.value = 'rotated-on-availity';
  r = await call('POST', '/api/gfc/admin/rcm/mailbox/check', T.admin);
  check('a refused sign-in says what to fix and hides the password', r.status === 502 && /refused the sign-in/.test(r.body.message) && !JSON.stringify(r.body).includes('mailbox-test-pass'), r.body);
  let failNotes = rows('pending_notifications').filter(n => n.type === 'rcm_mailbox_attention' && /check failed/i.test(JSON.stringify(n)));
  const billers = new Set(failNotes.map(n => n.recipientUserId)); check('billing is emailed once each that the mailbox stopped working, with no PHI', failNotes.length >= 1 && failNotes.length === billers.size && billers.has('adm') && !/Juanita|86\.12|mailbox-test-pass/.test(JSON.stringify(failNotes)), failNotes.map(n => n.templateData));
  await call('POST', '/api/gfc/admin/rcm/mailbox/check', T.admin);
  failNotes = rows('pending_notifications').filter(n => n.type === 'rcm_mailbox_attention' && /check failed/i.test(JSON.stringify(n)));
  check('a second failed check does not email again', failNotes.length === billers.size, failNotes.length);
  const stateRow = STORE.get('rcm_mailbox');
  check('the last good check is kept after a failure', stateRow.lastSuccessAt && stateRow.lastRun.ok === false);
  r = await call('POST', '/api/gfc/admin/rcm/mailbox/check', T.rn);
  check('a nurse cannot run the check', r.status === 403, r.status);
  const audit = rows('activity_log').concat(rows('activity_logs')).filter(a => /rcm_mailbox_checked/.test(JSON.stringify(a)));
  check('each check is in the activity log', audit.length >= 3, audit.length);
  if (chromium) {
    password.value = 'mailbox-test-pass';
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    const CDN = path.join(os.tmpdir(), 'gfc-clinical-render-cdn');
    const map = [['react.js', /unpkg\.com\/react@18/], ['react-dom.js', /unpkg\.com\/react-dom@18/], ['babel.js', /unpkg\.com\/@babel\/standalone/], ['tailwind.js', /cdn\.tailwindcss\.com/]];
    await page.route(/^https:\/\/(unpkg\.com|cdn\.tailwindcss\.com)\//, async (route) => { const hit = map.find(([, re]) => re.test(route.request().url())); return hit ? route.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(path.join(CDN, hit[0])) }) : route.fulfill({ status: 200, body: '' }); });
    await page.route(/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr/, rr => rr.fulfill({ status: 200, body: '' }));
    await page.addInitScript(() => { window.tailwind = window.tailwind || {}; });
    await page.addInitScript(([t, u]) => { localStorage.setItem('admin_token', t); localStorage.setItem('admin_user', JSON.stringify(u)); }, [T.admin, ADMIN]);
    await page.goto(`${BASE}/billing#ar`);
    await page.waitForSelector('text=Availity Mailbox', { timeout: 30000 }).catch(() => {});
    let body = await page.textContent('body');
    check('the card shows the failed check and what to fix', /Last Check Failed/.test(body) && /refused the sign-in/.test(body), body.slice(body.indexOf('Availity Mailbox'), body.indexOf('Availity Mailbox') + 400));
    files.set('later.999', Buffer.from(REJ_999.replace('000000001*0*P', '000000777*0*P')));
    await page.click('button:has-text("Check Now")');
    await page.waitForSelector('text=/Read 1 new file/', { timeout: 20000 }).catch(() => {});
    body = await page.textContent('body');
    check('Check Now from the screen reads the new file and the card turns green', /Read 1 new file from Availity/.test(body) && /Automatic/.test(body), body.slice(body.indexOf('Availity Mailbox'), body.indexOf('Availity Mailbox') + 400));
    check('files read list says which were collected automatically', /Collected automatically/.test(body));
    check('the rejected file collected automatically shows as an alert', /Availity rejected a claim file \(later\.999\)/.test(body));
    const att = rows('pending_notifications').filter(n => n.type === 'rcm_mailbox_attention' && /rejected by Availity/.test(JSON.stringify(n)));
    check('billing is emailed that a claim file was rejected, counts only', att.length >= 1 && !/Juanita|later\.999/.test(JSON.stringify(att)), att.map(n => n.templateData));
    await page.fill('.card.border-red-300 input', 'Resent after fixing the payer ID');
    await page.click('button:has-text("Mark Handled")');
    await page.waitForTimeout(1500);
    check('Mark Handled from the screen clears the alert', (await page.locator('.card.border-red-300').count()) === 0 && rows('rcm_files').find(f => f.fileName === 'later.999').handled);
    await page.screenshot({ path: path.join(os.tmpdir(), 'rcm-mailbox.png'), fullPage: true });
    check('no page errors on the mailbox card', errors.length === 0, errors);
    await browser.close();
  }
  await savedSignInSection(T, chromium, password);
  server.close();
}

// ── I. The sign-in saved on the billing screen, not on the server ──────────
async function savedSignInSection(T, chromium, password) {
  console.log('\n── I. The mailbox sign-in saved from the billing screen ──');
  delete process.env.AVAILITY_SFTP_USER; delete process.env.AVAILITY_SFTP_PASSWORD;
  const NEW_PASS = 'Screen-Saved-Pass1!';
  let r = await call('GET', '/api/gfc/admin/rcm', T.admin);
  check('with no server sign-in, the card says what is missing in words', r.body.mailbox.settings.configured === false && r.body.mailbox.settings.missing.join(' ') === 'the mailbox username the mailbox password', r.body.mailbox.settings);
  r = await call('PUT', '/api/gfc/admin/rcm/mailbox/credentials', T.rn, { username: 'gfc-test', password: NEW_PASS });
  check('a nurse cannot save the mailbox sign-in', r.status === 403 && !STORE.get('rcm_mailbox_credentials'), r.status);
  r = await call('PUT', '/api/gfc/admin/rcm/mailbox/credentials', T.admin, { username: 'gfc-test', password: 'short' });
  check('a password that breaks Availity\'s rules is refused before saving', r.status === 400 && r.body.code === 'RCM_MAILBOX_CREDENTIALS_INVALID' && !STORE.get('rcm_mailbox_credentials'), r.body);
  password.value = 'not-what-was-typed';
  r = await call('PUT', '/api/gfc/admin/rcm/mailbox/credentials', T.admin, { username: 'gfc-test', password: NEW_PASS });
  check('a mistyped password is saved but the check says Availity refused it', r.status === 502 && /refused the sign-in/.test(r.body.message), r.body.message);
  password.value = NEW_PASS;
  r = await call('PUT', '/api/gfc/admin/rcm/mailbox/credentials', T.admin, { username: 'gfc-test', password: NEW_PASS });
  check('the right password connects at once', r.status === 200 && /Saved and connected/.test(r.body.message), r.body.message);
  const row = STORE.get('rcm_mailbox_credentials');
  check('the stored row is sealed: no password in the clear anywhere in the store', row && row.passwordSealed && !JSON.stringify([...STORE.entries()]).includes(NEW_PASS), row && Object.keys(row));
  check('the response never carries the password', !JSON.stringify(r.body).includes(NEW_PASS));
  const st = r.body.view.mailbox.settings;
  check('the screen says the sign-in came from the billing screen, expiring in 90 days', st.source === 'saved' && st.username === 'gfc-test' && st.passwordExpiry && st.passwordExpiry.daysLeft === 90 && !st.passwordExpiry.warn, st);
  const logRows = rows('activity_log').concat(rows('activity_logs')).filter(a => /rcm_mailbox_(connected|password_changed)/.test(JSON.stringify(a)));
  check('saving is in the activity log, without the password', logRows.length >= 2 && !JSON.stringify(logRows).includes(NEW_PASS), logRows.length);
  // 80 days later: billing is warned once.
  STORE.set('rcm_mailbox_credentials', { ...row, passwordSetAt: new Date(Date.now() - 80 * 86400000).toISOString() });
  r = await call('POST', '/api/gfc/admin/rcm/mailbox/check', T.admin);
  let warn = rows('pending_notifications').filter(n => n.type === 'rcm_mailbox_attention' && /expires soon/.test(JSON.stringify(n)));
  const warned = new Set(warn.map(n => n.recipientUserId));
  check('80 days in, billing is told the password expires soon', r.status === 200 && warn.length >= 1 && warn.length === warned.size && /expires in 10 days/.test(JSON.stringify(warn[0])), warn.map(n => n.templateData));
  await call('POST', '/api/gfc/admin/rcm/mailbox/check', T.admin);
  warn = rows('pending_notifications').filter(n => n.type === 'rcm_mailbox_attention' && /expires soon/.test(JSON.stringify(n)));
  check('the expiry warning is sent once, not every check', warn.length === warned.size, warn.length);
  if (chromium) {
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    const CDN = path.join(os.tmpdir(), 'gfc-clinical-render-cdn');
    const map = [['react.js', /unpkg\.com\/react@18/], ['react-dom.js', /unpkg\.com\/react-dom@18/], ['babel.js', /unpkg\.com\/@babel\/standalone/], ['tailwind.js', /cdn\.tailwindcss\.com/]];
    await page.route(/^https:\/\/(unpkg\.com|cdn\.tailwindcss\.com)\//, async (route) => { const hit = map.find(([, re]) => re.test(route.request().url())); return hit ? route.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(path.join(CDN, hit[0])) }) : route.fulfill({ status: 200, body: '' }); });
    await page.route(/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr/, rr => rr.fulfill({ status: 200, body: '' }));
    await page.addInitScript(() => { window.tailwind = window.tailwind || {}; });
    await page.addInitScript(([t, u]) => { localStorage.setItem('admin_token', t); localStorage.setItem('admin_user', JSON.stringify(u)); }, [T.admin, ADMIN]);
    await page.goto(`${BASE}/billing#ar`);
    await page.waitForSelector('text=Availity Mailbox', { timeout: 30000 }).catch(() => {});
    let body = await page.textContent('body');
    check('the card shows the user and the expiry warning in red', /Mailbox user gfc-test/.test(body) && /Password expires .* \(10 days\)/.test(body), body.slice(body.indexOf('Availity Mailbox'), body.indexOf('Availity Mailbox') + 500));
    await page.click('button:has-text("Update Password")');
    const ROTATED = 'Rotated-On-Screen2#';
    password.value = ROTATED;
    await page.fill('input[type=password]', ROTATED);
    await page.click('button:has-text("Save and Check")');
    await page.waitForSelector('text=/Saved and connected/', { timeout: 20000 }).catch(() => {});
    body = await page.textContent('body');
    check('Update Password from the screen saves, connects, and resets the 90 days', /Saved and connected/.test(body) && /\(90 days\)/.test(body), body.slice(body.indexOf('Availity Mailbox'), body.indexOf('Availity Mailbox') + 500));
    check('the new password is sealed, not stored in the clear', !JSON.stringify([...STORE.entries()]).includes(ROTATED));
    await page.screenshot({ path: path.join(os.tmpdir(), 'rcm-mailbox-signin.png'), fullPage: true });
    // A biller who is not the Super Admin sees no sign-in button.
    check('no page errors on the sign-in form', errors.length === 0, errors);
    await browser.close();
  }
  process.env.AVAILITY_SFTP_USER = 'gfc-test'; process.env.AVAILITY_SFTP_PASSWORD = 'mailbox-test-pass';
}

function done() {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
