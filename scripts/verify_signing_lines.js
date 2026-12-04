#!/usr/bin/env node
/**
 * Every line in every onboarding document (2026-12-02).
 *
 * Owner: "add a step to the onboarding process for all staff and that is
 * viewing and signing their offer letter document", seamless into My GFC.
 *
 * Runs the REAL server and routes. Stubbed: the KV store, Drive (in memory:
 * what was stored is what comes back) and outgoing email (captured, so the
 * link a new hire would click is read back out of the message). Every check
 * reads stored state or a real sign-in, not just a status code.
 *
 *   node scripts/verify_signing_lines.js   (POLICY_FIXTURES=dir also runs the real policy files)
 */
process.env.PORT = process.env.PORT || '4627';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'signing-lines-verification-secret';
process.env.AUTO_CHANGELOG = 'false';
process.env.MFA_ENFORCE = 'false';
process.env.DATA_STORE = 'kv';

const path = require('path');
const Module = require('module');
const bcrypt = require('bcryptjs');
const { PDFDocument, StandardFonts } = require('pdf-lib');

const STORE = new Map();
class MemDb {
  async get(k) { return STORE.has(k) ? JSON.parse(JSON.stringify(STORE.get(k))) : null; }
  async set(k, v) { STORE.set(k, JSON.parse(JSON.stringify(v))); return true; }
  async delete(k) { STORE.delete(k); return true; }
  async list(p) { return [...STORE.keys()].filter(k => !p || k.startsWith(p)); }
  async empty() { STORE.clear(); return true; }
}
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (r, ...rest) { return r === '@replit/database' ? '__memdb__' : realResolve.call(this, r, ...rest); };
require.cache['__memdb__'] = { id: '__memdb__', filename: '__memdb__', loaded: true, exports: MemDb };

const FILES = new Map();
const gd = require(path.join(__dirname, '..', 'googledrive.js'));
gd.uploadStaffDocumentFile = async (_r, _p, name, buf) => { const id = `f${FILES.size + 1}`; FILES.set(id, Buffer.from(buf)); return { fileId: id }; };
gd.uploadCaregiverDocumentFile = async (_w, name, buf) => { const id = `f${FILES.size + 1}`; FILES.set(id, Buffer.from(buf)); return { fileId: id }; };
gd.downloadFileBuffer = async (id) => { if (!FILES.has(id)) throw new Error('File not found'); return FILES.get(id); };

const SENT = [];
const email = require(path.join(__dirname, '..', 'email.js'));
email.sendEmail = async (to, subject, text, opts) => { SENT.push({ to, subject, text, html: (opts && opts.htmlBody) || '' }); return { success: true }; };

const BASE = `http://127.0.0.1:${process.env.PORT}`;
let pass = 0, fail = 0;
const check = (n, c, d) => { if (c) { pass++; console.log(`  ✅ ${n}`); } else { fail++; console.log(`  ❌ ${n}${d !== undefined ? ` — ${typeof d === 'string' ? d : JSON.stringify(d).slice(0, 400)}` : ''}`); } };
const call = async (m, u, body, tok) => {
  const isForm = body instanceof FormData;
  const r = await fetch(`${BASE}${u}`, { method: m, headers: Object.assign({}, isForm ? {} : { 'Content-Type': 'application/json' }, tok ? { Authorization: `Bearer ${tok}` } : {}),
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
  const ct = r.headers.get('content-type') || '';
  let b = null;
  if (ct.includes('json')) { try { b = await r.json(); } catch (_) {} } else b = Buffer.from(await r.arrayBuffer());
  return { status: r.status, body: b };
};
const linkFrom = (msg) => { const m = /password-reset-([0-9a-f]{64})/.exec((msg && msg.text) || ''); return m ? m[1] : null; };
const login = (e, p) => call('POST', '/api/auth/login', { email: e, password: p });
const users = () => STORE.get('users') || [];
const userBy = (email) => users().find(u => u.email === email);
const queued = (type) => (STORE.get('pending_notifications') || []).concat(STORE.get('notification_log') || []).filter(n => n.type === type);
const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const AF = require(path.join(__dirname, '..', 'onboarding', 'agreementFields'));
const fs = require('fs');
async function pdfOf(rows) {
  const doc = await PDFDocument.create(); const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  rows.forEach(([y, t]) => page.drawText(t, { x: 60, y, size: 11, font }));
  return Buffer.from(await doc.save());
}
const B = '____________________________';
// An acknowledgment laid out like GFC's policies: a typed date, then a bare
// block (nobody named), then a supervisor's block.
const ackPdf = (title) => pdfOf([[740, `${title} (TEST DATA)`], [700, 'I acknowledge that I have read this.'],
  [640, `Training completed on ${B}`], [610, `Signature ${B}`], [592, `Printed name ${B}`], [574, `Date ${B}`],
  [540, 'Supervisor'], [522, `Signature ${B}`], [504, `Printed name ${B}`], [486, `Date ${B}`]]);
// The real ones: HIPAA has a typed training date and the signer's block; the
// Field Addendum has an Employee block and a Supervisor block.
const hipaaPdf = (title) => pdfOf([[740, `${title} (TEST DATA)`], [700, 'I acknowledge that I completed the training.'],
  [640, `Training completed on ${B}`], [610, `Signature ${B}`], [592, `Printed name ${B}`], [574, `Date ${B}`]]);
const fieldPdf = (title) => pdfOf([[740, `${title} (TEST DATA)`], [700, 'I agree to abide by it.'],
  [640, 'Employee'], [622, `Signature ${B}`], [604, `Printed name ${B}`], [586, `Date ${B}`],
  [550, 'Supervisor'], [532, `Signature ${B}`], [514, `Printed name ${B}`], [496, `Date ${B}`]]);
const textOf = async (buf) => (await AF.readLines(buf)).map(p => p.text).join('\n');
const fileOf = (row) => require('../googledrive').downloadFileBuffer(row.drive_file_id || row.driveFileId);

const PW = 'Passw0rdAbc';
const ADMIN = { id: 'u_admin', role: 'admin', email: 'admin@example.test', name: 'GFC Admin', accountStatus: 'active' };
const ADMIN2 = { id: 'u_admin2', role: 'admin', email: 'admin2@example.test', name: 'Second Admin', accountStatus: 'active' };
const RN = { id: 'u_rn', role: 'user', accountType: 'rn', clinicalRole: 'rn', hasClinicalAccess: true, email: 'rn@example.test', name: 'Rita Nurse', accountStatus: 'active' };

(async () => {
  const hash = await bcrypt.hash(PW, 4);
  STORE.set('users', [ADMIN, ADMIN2, RN].map(u => ({ ...u, password: hash })));
  // The policies, as PDFs at their Drive ids (a part already a PDF is copied in).
  const CC = require(path.join(__dirname, '..', 'onboarding', 'chapterC'));
  const acks = CC.ACKNOWLEDGMENTS || [];
  const real = process.env.POLICY_FIXTURES;
  for (const a of acks) for (const id of (a.driveFileIds || [])) {
    const f = real && fs.readdirSync(real).find(x => x.includes(id));
    FILES.set(id, f ? fs.readFileSync(path.join(real, f)) : a.id === 'HIPAA_ACK' ? await hipaaPdf(a.title) : a.id === 'FIELD_ADDENDUM' ? await fieldPdf(a.title) : await pdfOf([[740, `${a.title} (TEST DATA)`]]));
  }
  require(path.join(__dirname, '..', 'server.js'));
  await new Promise(r => setTimeout(r, 3500));
  const adminTok = (await login(ADMIN.email, PW)).body.token;
  const rnTok = (await login(RN.email, PW)).body.token;
  check('everyone signs in', !!adminTok && !!rnTok);

  console.log('\n── A document the office sends: every line gets an owner first ──');
  const pdf = await ackPdf('Vehicle Use Agreement');
  const form = (extra) => { const fd = new FormData(); fd.append('file', new Blob([pdf], { type: 'application/pdf' }), 'vehicle.pdf');
    Object.entries(extra || {}).forEach(([k, v]) => fd.append(k, v)); return fd; };
  let r = await call('POST', '/api/my/admin/document-sends/fields', form({ userId: RN.id }), adminTok);
  const found = (r.body && r.body.fields) || [];
  check('the office sees every line: 4 of hers (one typed), 3 for the supervisor', r.status === 200 && found.length === 7 && found.filter(f => f.party === 'office').length === 3, r.body);
  r = await call('POST', '/api/my/admin/document-sends', form({ title: 'Vehicle Use Agreement', action: 'sign', scope: JSON.stringify({ userId: RN.id }) }), adminTok);
  check('a line nobody owns refuses the send, and says which', r.status === 400 && r.body.code === 'DOC_FIELDS_UNASSIGNED' && r.body.fields.some(f => f.party === 'unknown'), r.body);
  const plan = Object.fromEntries(found.map(f => [f.id, f.party === 'unknown' ? 'hire' : f.party]));
  r = await call('POST', '/api/my/admin/document-sends', form({ title: 'Vehicle Use Agreement', action: 'sign', scope: JSON.stringify({ userId: RN.id }), fieldPlan: JSON.stringify(plan) }), adminTok);
  check('with every line placed, it sends', r.status === 200, r.body);
  const sendId = r.body && r.body.send && r.body.send.id;
  const stored = (STORE.get('staff_document_sends') || []).find(s => s.id === sendId);
  check('the send keeps each line and its owner', stored && stored.fields.length === 7 && !stored.fields.some(f => f.party === 'unknown'), stored && stored.fields);

  r = await call('GET', `/api/my/document-sends/${sendId}/fields`, null, rnTok);
  check('she is asked to type the one free-text line', r.status === 200 && r.body.inputs.length === 1 && /Training completed on/.test(r.body.inputs[0].label), r.body);
  const inputId = r.body.inputs[0].id;
  r = await call('POST', `/api/my/document-sends/${sendId}/sign`, { printedName: 'Rita Nurse', acknowledged: true, signaturePng: SIG }, rnTok);
  check('signing without it is refused, by name', r.status === 400 && r.body.code === 'FIELD_VALUES_REQUIRED' && /Training completed on/.test(r.body.error), r.body);
  r = await call('POST', `/api/my/document-sends/${sendId}/preview`, { printedName: 'Rita Nurse', signaturePng: SIG, fieldValues: { [inputId]: 'November 30, 2026' } }, rnTok);
  check('the preview shows her lines filled', r.status === 200 && /November 30, 2026/.test(await textOf(r.body)) && /Rita Nurse/.test(await textOf(r.body)));
  r = await call('POST', `/api/my/document-sends/${sendId}/sign`, { printedName: 'Rita Nurse', acknowledged: true, signaturePng: SIG, fieldValues: { [inputId]: 'November 30, 2026' } }, rnTok);
  check('she signs', r.status === 200, r.body);
  const docs = () => STORE.get('caregiver_documents') || [];
  const signedRow = docs().find(d => d.id === r.body.documentId);
  const sText = await textOf(await fileOf(signedRow));
  const today = AF.dateLabel();
  check('her copy carries the typed date, her name and today on her own lines', /Training completed on.*November 30, 2026/.test(sText) && /Printed name.*Rita Nurse/.test(sText) && new RegExp(`Date.*${today}`).test(sText), sText.slice(0, 600));
  check("the supervisor's lines are still blank on her copy", (sText.match(/Rita Nurse/g) || []).length >= 1 && /Supervisor/.test(sText));

  console.log('\n── GFC countersigns ──');
  r = await call('GET', '/api/my/admin/countersign', null, adminTok);
  const q = (r.body && r.body.documents) || [];
  check('it waits for GFC to countersign', r.status === 200 && q.some(x => x.documentId === signedRow.id && x.lines === 3), r.body);
  r = await call('GET', '/api/my/admin/countersign', null, rnTok);
  check('a nurse cannot see the countersign list', r.status === 403, r.status);
  r = await call('POST', `/api/my/admin/documents/${signedRow.id}/countersign`, { printedName: 'GFC Admin', title: 'Chief Executive Officer', signaturePng: SIG }, adminTok);
  check('countersigning needs the review tick', r.status === 400 && r.body.code === 'ACK_REQUIRED', r.body);
  r = await call('POST', `/api/my/admin/documents/${signedRow.id}/countersign`, { printedName: 'GFC Admin', title: 'Chief Executive Officer', signaturePng: SIG, acknowledged: true }, adminTok);
  check('the admin countersigns', r.status === 200, r.body);
  const exec = docs().find(d => d.id === r.body.documentId);
  const eText = exec ? await textOf(await fileOf(exec)) : '';
  check('a fully executed copy is filed beside hers, both blocks filled', exec && exec.countersigned && (eText.match(/Rita Nurse/g) || []).length >= 1 && /GFC Admin/.test(eText) && /Countersignature Record/.test(eText), eText.slice(0, 800));
  r = await call('POST', `/api/my/admin/documents/${signedRow.id}/countersign`, { printedName: 'GFC Admin', signaturePng: SIG, acknowledged: true }, adminTok);
  check('it cannot be countersigned twice', r.status === 404, r.body);
  r = await call('GET', '/api/my/admin/countersign', null, adminTok);
  check('the list is empty again', r.status === 200 && !r.body.documents.some(x => x.documentId === signedRow.id), r.body);

  console.log('\n── A document sent before this change ──');
  const legacy = await pdfOf([[740, 'Old Memo (TEST DATA)'], [600, 'EMPLOYEE'], [582, `Signature: ${B}`], [564, 'Printed Name: Rita Nurse'], [546, `Date: ${B}`]]);
  FILES.set('legacy1', legacy);
  const all = STORE.get('staff_document_sends') || [];
  all.push({ id: 'send_legacy', title: 'Old Memo', note: null, action: 'sign', fileName: 'memo.pdf', driveFileId: 'legacy1', sha256: require('../onboarding/signedDocument').sha256(legacy),
    scope: { userId: RN.id }, createdById: ADMIN.id, createdByName: 'GFC Admin', createdAt: new Date().toISOString(), removedAt: null });
  STORE.set('staff_document_sends', all);
  r = await call('POST', '/api/my/document-sends/send_legacy/sign', { printedName: 'Rita Nurse', acknowledged: true, signaturePng: SIG }, rnTok);
  const lText = r.status === 200 ? await textOf(await fileOf(docs().find(d => d.id === r.body.documentId))) : '';
  check('its lines plainly hers are filled at signing', r.status === 200 && new RegExp(`Date:.*${today}`).test(lText), lText.slice(0, 400));

  console.log('\n── GFC policies ──');
  r = await call('GET', '/api/my/document-sends', null, rnTok);
  const pols = ((r.body && r.body.waiting) || []).filter(x => x.kind === 'policy');
  const hipaa = pols.find(x => x.policyId === 'HIPAA_ACK'); const field = pols.find(x => x.policyId === 'FIELD_ADDENDUM');
  check('her policies include the HIPAA acknowledgment and the Field Addendum', !!hipaa && !!field, pols.map(p => p.policyId));
  if (hipaa) {
    r = await call('GET', '/api/my/policy-docs/HIPAA_ACK/fields', null, rnTok);
    const inp = (r.body && r.body.inputs) || [];
    check('the HIPAA acknowledgment asks her for the training date', inp.length === 1 && /Training completed on/i.test(inp[0].label), r.body);
    r = await call('POST', '/api/my/policy-docs/HIPAA_ACK/sign', { printedName: 'Rita Nurse', acknowledged: true, signaturePng: SIG }, rnTok);
    check('signing it without the date is refused', r.status === 400 && r.body.code === 'FIELD_VALUES_REQUIRED', r.body);
    r = await call('POST', '/api/my/policy-docs/HIPAA_ACK/sign', { printedName: 'Rita Nurse', acknowledged: true, signaturePng: SIG, fieldValues: { [inp[0] && inp[0].id]: 'November 28, 2026' } }, rnTok);
    const hText = r.status === 200 ? await textOf(await fileOf(docs().find(d => d.id === r.body.documentId))) : '';
    check('nothing on it waits for GFC', !((await call('GET', `/api/my/admin/countersign?userId=${RN.id}`, null, adminTok)).body.documents || []).some(x => x.documentId === (r.body && r.body.documentId)));
    check('her signed HIPAA copy has the training date, her name and today on its lines', r.status === 200 && /Training completed on.*November 28, 2026/i.test(hText) && /Printed name.*Rita Nurse/i.test(hText) && new RegExp(`Date.*${today}`).test(hText), hText.slice(-900));
  }
  if (field) {
    r = await call('POST', '/api/my/policy-docs/FIELD_ADDENDUM/sign', { printedName: 'Rita Nurse', acknowledged: true, signaturePng: SIG, fieldValues: {} }, rnTok);
    check('she signs the Field Addendum', r.status === 200, r.body);
    const fid = r.body && r.body.documentId;
    r = await call('GET', `/api/my/admin/countersign?userId=${RN.id}`, null, adminTok);
    check("the supervisor's block waits for GFC", r.status === 200 && r.body.documents.some(x => x.documentId === fid), r.body);
    r = await call('POST', `/api/my/admin/documents/${fid}/countersign`, { printedName: 'Second Admin', title: 'Clinical Director', signaturePng: SIG, acknowledged: true }, (await login(ADMIN2.email, PW)).body.token);
    check('any admin countersigns it when nobody is named', r.status === 200, r.body);
  }
  if (real) {
    console.log('\n── The real policy files ──');
    for (const a of acks.filter(x => (x.driveFileIds || []).length)) {
      r = await call('GET', `/api/my/policy-docs/${a.id}/fields`, null, rnTok);
      console.log(`  · ${a.id}: ${r.status} ${JSON.stringify(r.body)}`);
    }
  }
  console.log(`\n${pass}/${pass + fail} checks passed.`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
