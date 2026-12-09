#!/usr/bin/env node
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
  const carrier = (await call('POST', '/api/gfc/admin/billing-payers', admin, { name: `Probe LTC ${STAMP}`, attn: 'Claims', addressLines: 'PO Box 1\nAtlanta, GA 30301', claimsEmail: 'claims2@example.test', invoiceMode: 'period' })).body.payer;
  const mk = async (name, extra) => {
    const r = await call('POST', '/api/users', admin, { email: `probe.iat.${name.split(' ')[1].toLowerCase()}.${STAMP}@example.test`, password: 'Probe12345!', name, sendWelcomeEmail: false, ...extra });
    return { id: r.body && r.body.id, name };
  };
  const cg = await mk(`Probe Cora ${STAMP}`, { accountType: 'caregiver', licenseLevel: 'pca', payRate: 18 });
  const ada = await mk(`TEST Abe ${STAMP}`, { role: 'client', accountType: 'client', practiceName: 'Probe practice' });
  const fam = await mk(`TEST Flo ${STAMP}`, { role: 'client', accountType: 'client', practiceName: 'Probe practice' });
  ok('the people exist', cg.id && ada.id && fam.id);
  for (const c of [ada, fam]) await call('PUT', `/api/gfc/admin/enrollment/${c.id}/rate`, admin, { hourlyRate: 30, dailyMinimumHours: 4 });
  await call('PUT', `/api/gfc/admin/billing/${ada.id}/bill-to`, admin, { type: 'carrier', payerId: carrier.id, insuredName: 'TEST Abe', policyNumber: 'P-2' });
  await call('PUT', `/api/gfc/admin/billing/${fam.id}/bill-to`, admin, { type: 'family', name: 'TEST Flo family', addressLines: '1 Main St', claimsEmail: 'family2@example.test' });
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

  console.log('\n--- 3. a file uploaded for this send ---');
  let u = await upload(`${base}/${ada.id}/attachments/upload`, admin, Buffer.from('MZ not a pdf'), 'run.exe', '');
  ok('a file that is not a PDF, JPG or PNG is refused', u.status === 400 && u.body.code === 'RUN_ATTACH_BAD_TYPE', u.body);
  u = await upload(`${base}/${ada.id}/attachments/upload`, admin, PNG, 'signed sheet.png', 'Signed Timesheet');
  ok('a PNG uploads and attaches', u.status === 200 && planOf(u.body, ada).attachments.length === 2, u.body);
  const up = u.body && planOf(u.body, ada).attachments.find(x => x.source === 'upload');
  ok('  with its name kept', up && up.label === 'Signed Timesheet' && up.fileName === 'signed sheet.png', up);
  const onFile = (await call('GET', `${base}/${ada.id}/attachments`, admin)).body.onFile;
  ok('  and it is not added to the client\'s file', onFile.length === 1 && !onFile.some(d => d.fileName === 'signed sheet.png'), onFile);
  const opened = await fetch(`${BASE}${base}/${ada.id}/attachments/${up.id}`, { headers: { Authorization: `Bearer ${admin}` } });
  const ob = Buffer.from(await opened.arrayBuffer());
  ok('Open returns the stored bytes', opened.status === 200 && ob.equals(PNG) && opened.headers.get('content-type') === 'image/png', opened.status);
  // Fill to the file cap, then one more.
  for (let i = 0; i < 8; i++) await upload(`${base}/${ada.id}/attachments/upload`, admin, fakePdf(`extra ${i}`), `extra${i}.pdf`, '');
  u = await upload(`${base}/${ada.id}/attachments/upload`, admin, fakePdf('eleventh'), 'eleventh.pdf', '');
  ok('an eleventh file is refused', u.status === 400 && u.body.code === 'RUN_ATTACH_TOO_MANY', u.body);
  let v = await call('GET', `/api/gfc/admin/billing-runs/${runId}`, admin);
  for (const x of planOf(v.body, ada).attachments.filter(x => /^extra/.test(x.fileName))) await call('DELETE', `${base}/${ada.id}/attachments/${x.id}`, admin);
  v = await call('GET', `/api/gfc/admin/billing-runs/${runId}`, admin);
  ok('Remove takes them off', planOf(v.body, ada).attachments.length === 2, planOf(v.body, ada).attachments);
  const gone = await call('DELETE', `${base}/${ada.id}/attachments/nope`, admin);
  ok('removing a file that is not attached is a 404', gone.status === 404);

  console.log('\n--- 4. send the carrier: invoices plus both files ---');
  let s = await call('POST', `/api/gfc/admin/billing-runs/${runId}/send`, admin, { clientId: ada.id });
  const r1 = (s.body.results || [])[0] || {};
  ok('it sends', r1.sent === true, s.body);
  let mail = (await side('GET', '/mail')).sent.slice(before);
  const m1 = mail.find(m => (m.to || []).includes('claims2@example.test'));
  ok('one email to the claims address', !!m1, mail.map(m => m.to));
  ok('  carrying the invoices, then the two files', m1 && m1.attachments.length === 3 && /^GFC_Invoices-/.test(m1.attachments[0].filename)
    && m1.attachments[1].filename === 'care_plan.pdf' && m1.attachments[2].filename === 'signed sheet.png', m1 && m1.attachments.map(a => a.filename));
  ok('  the files are the stored bytes', m1 && Buffer.from(m1.attachments[2].base64, 'base64').equals(PNG) && m1.attachments[2].contentType === 'image/png');
  ok('  the email names what else is attached', m1 && /Also attached: .*Signed Timesheet/.test(m1.text), m1 && m1.text);
  v = await call('GET', `/api/gfc/admin/billing-runs/${runId}`, admin);
  ok('the run records what went', JSON.stringify(planOf(v.body, ada).attachmentsSent) === JSON.stringify(['care_plan.pdf', 'signed sheet.png']), planOf(v.body, ada));
  const late = await upload(`${base}/${ada.id}/attachments/upload`, admin, PNG, 'late.png', '');
  ok('nothing can be added after sending', late.status === 409 && late.body.code === 'RUN_CLIENT_SENT', late.body);
  const lateDel = await call('DELETE', `${base}/${ada.id}/attachments/${up.id}`, admin);
  ok('  or removed', lateDel.status === 409);

  console.log('\n--- 5. the family: a file that will not read stops the send ---');
  a = await call('POST', `${base}/${fam.id}/attachments`, admin, { documentId: `probe-doc-${STAMP}-3` });
  ok('Flo\'s care plan attaches', a.status === 200 && planOf(a.body, fam).attachments.length === 1, a.body);
  await side('POST', '/drive/fail', { fileId: put3.fileId });
  s = await call('POST', `/api/gfc/admin/billing-runs/${runId}/send`, admin, { clientId: fam.id });
  const r2 = (s.body.results || [])[0] || {};
  ok('the send is stopped and says which file', r2.sent === false && /flo_plan\.pdf could not be read/.test(r2.reason || ''), s.body);
  mail = (await side('GET', '/mail')).sent.slice(before);
  ok('  no email went to the family', !mail.some(m => (m.to || []).includes('family2@example.test')));
  v = await call('GET', `/api/gfc/admin/billing-runs/${runId}`, admin);
  ok('  the family is still unsent', !planOf(v.body, fam).sent);
  const fa = planOf(v.body, fam).attachments[0];
  await call('DELETE', `${base}/${fam.id}/attachments/${fa.id}`, admin);
  u = await upload(`${base}/${fam.id}/attachments/upload`, admin, fakePdf('family letter'), 'letter.pdf', 'Cover Letter');
  ok('a fresh upload replaces it', u.status === 200, u.body);
  s = await call('POST', `/api/gfc/admin/billing-runs/${runId}/send`, admin, { clientId: fam.id });
  ok('now it sends', ((s.body.results || [])[0] || {}).sent === true, s.body);
  mail = (await side('GET', '/mail')).sent.slice(before);
  const m2 = mail.find(m => (m.to || []).includes('family2@example.test'));
  ok('  the family email carries the invoices and the letter', m2 && m2.attachments.length === 2 && m2.attachments[1].filename === 'letter.pdf', m2 && m2.attachments.map(a => a.filename));
  const acts = ((await call('GET', '/api/admin/activity-log?limit=500', admin)).body || []);
  const actList = Array.isArray(acts) ? acts : (acts.activities || acts.items || []);
  ok('adding, removing and opening are in the activity log', ['billing_run_attachment_added', 'billing_run_attachment_removed', 'billing_run_attachment_opened'].every(t => JSON.stringify(actList).includes(t)), actList.length);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
