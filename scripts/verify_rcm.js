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
const PATIENT = { id: 'c_1', role: config.ROLES.CLIENT, email: 'c1@example.test', name: 'Juanita Guess', slug: 'jg',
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
  r = await call('POST', '/api/gfc/admin/rcm/files', T.admin, { fileName: 'era-again.835', text: ERA });
  check('the same file again changes nothing', r.status === 409 && r.body.code === 'RCM_FILE_ALREADY_READ' && rows('rcm_files').length === 2, r.body);
  const file = rows('rcm_files').find(f => f.type === '835');
  check('the file is kept whole with its hash', file.text === ERA && /^[0-9a-f]{64}$/.test(file.sha256));
  const audit = rows('activity_log').concat(rows('activity_logs')).filter(a => /rcm_/.test(JSON.stringify(a)));
  check('the activity log holds counts, never the remittance', !JSON.stringify(audit).includes('Juanita') && !JSON.stringify(audit).includes('86.12'));

  console.log('\n── F. Refusals ──');
  r = await call('POST', '/api/gfc/admin/rcm/files', T.admin, { fileName: 'bad.999', text: REJ_999 });
  check('a rejected 999 is read as a rejected file', r.status === 200 && r.body.summary.rejected === true && /REJECTED/.test(r.body.message), r.body);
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
  try { ({ chromium } = require('playwright')); } catch (e) { console.log('  SKIP: Playwright not installed'); return done(); }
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
  done();
})().catch(e => { console.error(e); process.exit(1); });

function done() {
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
