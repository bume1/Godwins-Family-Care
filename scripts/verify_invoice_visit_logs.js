#!/usr/bin/env node
// Live probe: home care invoices go out WITH the client's visit logs
// (owner, 2026-12-09: "what is sent to LTC companies is the invoices and the
// associated visit logs"). Run against a server started with the probe harness,
// which captures email instead of sending it and lets the probe seed visit logs:
//   PORT=3199 DATA_STORE=memory MFA_ENFORCE=false PROBE_SIDE_PORT=3198 \
//     node -r ./scripts/probe/capture_preload.js server.js
// TEST DATA only. Every assertion reads a stored value, a real route's answer,
// or the email the app actually built (attachments opened and read).

const BASE = process.env.PROBE_BASE || 'http://localhost:3199';
const SIDE = process.env.PROBE_SIDE || 'http://127.0.0.1:3198';
const ADMIN_EMAIL = process.env.PROBE_ADMIN_EMAIL || 'admin@godwinsfamilycarellc.com';
const ADMIN_PASSWORD = process.env.PROBE_ADMIN_PASSWORD || 'gfcforever2026';
const { PDFDocument } = require('pdf-lib');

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

(async () => {
  const admin = ((await call('POST', '/api/auth/login', null, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD })).body || {}).token;
  if (!admin) { console.log('LOGIN FAILED — is the app running with MFA_ENFORCE=false?'); process.exit(1); }
  if (!(await side('GET', '/mail').catch(() => null))) { console.log('PROBE HARNESS NOT LOADED — start the server with -r ./scripts/probe/capture_preload.js'); process.exit(1); }

  console.log('\n--- 1. a carrier client and a family client (TEST DATA) ---');
  const carrier = (await call('POST', '/api/gfc/admin/billing-payers', admin, { name: `Probe LTC ${STAMP}`, attn: 'Claims', addressLines: 'PO Box 1\nAtlanta, GA 30301', claimsEmail: 'claims@example.test', invoiceMode: 'period' })).body.payer;
  const mk = async (name, extra) => {
    const r = await call('POST', '/api/users', admin, { email: `probe.ivl.${name.split(' ')[1].toLowerCase()}.${STAMP}@example.test`, password: 'Probe12345!', name, sendWelcomeEmail: false, ...extra });
    return { id: r.body && r.body.id, name };
  };
  const cg = await mk(`Probe Carla ${STAMP}`, { accountType: 'caregiver', licenseLevel: 'pca', payRate: 18 });
  const ada = await mk(`TEST Ada ${STAMP}`, { role: 'client', accountType: 'client', practiceName: 'Probe practice' });
  const fam = await mk(`TEST Fay ${STAMP}`, { role: 'client', accountType: 'client', practiceName: 'Probe practice' });
  ok('the people exist', cg.id && ada.id && fam.id);
  for (const c of [ada, fam]) await call('PUT', `/api/gfc/admin/enrollment/${c.id}/rate`, admin, { hourlyRate: 30, dailyMinimumHours: 4 });
  ok('Ada bills to the carrier', (await call('PUT', `/api/gfc/admin/billing/${ada.id}/bill-to`, admin, { type: 'carrier', payerId: carrier.id, insuredName: 'TEST Ada', policyNumber: 'P-1' })).status === 200);
  const fb = await call('PUT', `/api/gfc/admin/billing/${fam.id}/bill-to`, admin, { type: 'family', name: 'TEST Fay family', addressLines: '1 Main St', claimsEmail: 'family@example.test' });
  ok('Fay bills to her family', fb.status === 200, fb.body);

  const days = ['2026-11-10', '2026-11-11'];
  for (const c of [ada, fam]) for (const d of days) await call('POST', '/api/scheduling/time-logs', admin, { caregiverId: cg.id, clientId: c.id, clockInAt: at(d, 9), clockOutAt: at(d, 13, 30), reason: 'Probe hours (TEST DATA)' });
  const period = (await call('GET', `/api/payroll/admin/timesheets?schedule=caregivers&date=${days[0]}`, admin)).body.period;
  await call('POST', '/api/payroll/admin/timesheets/decide', admin, { schedule: 'caregivers', periodStart: period.start, periodEnd: period.end, userId: cg.id, decision: 'approve' });
  const run0 = await call('POST', '/api/gfc/admin/billing-runs', admin, { source: 'app', from: days[0], to: days[1] });
  ok('a run starts', run0.status === 200, run0.body);
  const runId = run0.body.run.id;
  const ap = await call('POST', `/api/gfc/admin/billing-runs/${runId}/approve`, admin);
  ok('it is approved', ap.status === 200 && ap.body.run.status === 'approved', ap.body);
  const planOf = (v, c) => (v.send || []).find(p => p.clientId === c.id) || {};

  console.log('\n--- 2. the choice, before any logs are filed ---');
  ok('a carrier starts with Attach Visit Logs ticked', planOf(ap.body, ada).attachVisitLogs === true, planOf(ap.body, ada));
  ok('a family starts with it unticked', planOf(ap.body, fam).attachVisitLogs === false, planOf(ap.body, fam));
  ok('no logs are on file yet', planOf(ap.body, ada).visitLogCount === 0);
  let s = await call('POST', `/api/gfc/admin/billing-runs/${runId}/send`, admin, { clientId: ada.id });
  const r0 = (s.body.results || [])[0] || {};
  ok('with logs ticked and none on file, nothing is sent', r0.sent === false && /No visit logs/.test(r0.reason || ''), s.body);
  ok('  and no email was built', (await side('GET', '/mail')).sent.length === 0);
  const noInv = (await call('GET', '/api/gfc/admin/billing-statements', admin)).body.invoices.filter(i => i.runId === runId && i.clientId === ada.id);
  ok('  the invoices are still drafts', noInv.length && noInv.every(i => i.status === 'draft'), noInv.map(i => i.status));

  console.log('\n--- 3. logs filed for both clients, one outside the dates ---');
  const vlog = (id, clientId, date, extra) => ({ id: `probe-${STAMP}-${id}`, client_id: clientId, caregiver_id: cg.id, caregiver_name: cg.name, license_level: 'pca',
    visit_date: date, visit_type: 'Personal care', status: 'submitted', immutable: true, submitted_at: at(date, 14),
    tasks: { bathing: { done: true, note: '' } }, narratives: { visitSummary: `Probe visit ${id} (TEST DATA)` }, ...extra });
  await side('POST', '/seed', { key: 'caregiver_visit_logs', rows: [
    vlog('a1', ada.id, days[0]), vlog('a2', ada.id, days[1]), vlog('a3', ada.id, '2026-11-20'), vlog('f1', fam.id, days[0])
  ] });
  let v = await call('GET', `/api/gfc/admin/billing-runs/${runId}`, admin);
  ok('Ada shows the two logs in the invoice dates, not the one after', planOf(v.body, ada).visitLogCount === 2, planOf(v.body, ada));
  ok('Fay shows her one', planOf(v.body, fam).visitLogCount === 1, planOf(v.body, fam));
  const lp = await call('GET', `/api/gfc/admin/billing-runs/${runId}/clients/${ada.id}/visit-logs.pdf`, admin);
  ok('View Visit Logs opens a PDF', lp.status === 200 && lp.pdf && lp.pdf.slice(0, 5).toString() === '%PDF-', lp.status);
  ok('  one page per log', lp.pdf && (await PDFDocument.load(lp.pdf)).getPageCount() === 2);
  ok('  named for the client and dates', /GFC_visit_logs_TEST_Ada_\d+_2026-11-10_to_2026-11-11\.pdf/.test(lp.disposition || ''), lp.disposition);
  const nolog = await call('GET', `/api/gfc/admin/billing-runs/${runId}/clients/nobody/visit-logs.pdf`, admin);
  ok('a client not in the run is refused', nolog.status === 404, nolog.body);

  console.log('\n--- 4. send the carrier: invoices AND visit logs ---');
  s = await call('POST', `/api/gfc/admin/billing-runs/${runId}/send`, admin, { clientId: ada.id });
  const r1 = (s.body.results || [])[0] || {};
  ok('it sends, with two logs', r1.sent === true && r1.visitLogs === 2, s.body);
  let mail = (await side('GET', '/mail')).sent;
  const m1 = mail.find(m => (m.to || []).includes('claims@example.test'));
  ok('one email went to the claims address', !!m1, mail.map(m => m.to));
  ok('  carrying two PDFs: the invoices, then the visit logs', m1 && m1.attachments.length === 2 && /^GFC_Invoices-/.test(m1.attachments[0].filename) && /^GFC_visit_logs_/.test(m1.attachments[1].filename), m1 && m1.attachments.map(a => a.filename));
  ok('  the email says the visit logs are attached', m1 && /visit logs for the same dates \(2\) are attached/.test(m1.text), m1 && m1.text);
  const att = m1 && Buffer.from(m1.attachments[1].base64, 'base64');
  ok('  the visit-log PDF has the two logs, one per page', att && (await PDFDocument.load(att)).getPageCount() === 2);
  const txt = att ? await pdfText(att) : '';
  ok('  it holds Ada\'s visits and not the one after the dates', /Probe visit a1/.test(txt) && /Probe visit a2/.test(txt) && !/Probe visit a3/.test(txt), txt.slice(0, 400));
  ok('  and not another client\'s', !/Probe visit f1/.test(txt));
  v = await call('GET', `/api/gfc/admin/billing-runs/${runId}`, admin);
  ok('the run records how many logs went', planOf(v.body, ada).sent && planOf(v.body, ada).visitLogsSent === 2, planOf(v.body, ada));
  const ch = await call('POST', `/api/gfc/admin/billing-runs/${runId}/visit-logs`, admin, { clientId: ada.id, attach: false });
  ok('the choice cannot change after sending', ch.status === 409 && ch.body.code === 'RUN_CLIENT_SENT', ch.body);

  console.log('\n--- 5. the family: off by default, then ticked ---');
  const bad = await call('POST', `/api/gfc/admin/billing-runs/${runId}/visit-logs`, admin, { clientId: fam.id });
  ok('the choice must be yes or no', bad.status === 400 && bad.body.code === 'VISIT_LOG_CHOICE_REQUIRED', bad.body);
  const tick = await call('POST', `/api/gfc/admin/billing-runs/${runId}/visit-logs`, admin, { clientId: fam.id, attach: true });
  ok('ticking it is saved', tick.status === 200 && planOf(tick.body, fam).attachVisitLogs === true, tick.body);
  s = await call('POST', `/api/gfc/admin/billing-runs/${runId}/send`, admin, { clientId: fam.id });
  ok('it sends with one log', ((s.body.results || [])[0] || {}).visitLogs === 1, s.body);
  mail = (await side('GET', '/mail')).sent;
  const m2 = mail.find(m => (m.to || []).includes('family@example.test'));
  ok('  the family email carries both PDFs', m2 && m2.attachments.length === 2, m2 && m2.attachments.map(a => a.filename));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
