// ============================================================================
// MY GFC — the staff portal's own routes
// ============================================================================
// Owner, 2026-11-08: staff get their own portal, the counterpart of the
// patient portal, housing their onboarding, documents (including what they
// signed), shared Drive folders, hours and pay stubs, and their headshot and bio. Onboarding itself is served by
// routes/onboarding.js (`/api/onboarding/me`); this file adds what the portal
// needs beyond it.
//
// SHARED FOLDERS. An admin assigns Google Drive folders to account types (all
// clinicians, the admin team ...) or to named people (Ms. Godwins). A person
// browses only folders assigned to them and what is inside them, and a file
// OPENS IN DRIVE under their own Google sign-in, so Google's own sharing is
// still the gate on every file. The app never streams a shared file's bytes:
// it would make the service account's access everyone's access.
// ============================================================================

'use strict';

const express = require('express');
const deactivated = require('../deactivated');   // deactivated people are hidden (owner, 2026-12-03)
// Posting to CLIENTS is the Super Admin's alone, and this file must compare
// against the same value server.js's requireClientPortalAdmin does.
const config = require('../config');
const accountTypes = require('../accountTypes');
const { contentDisposition } = require('../contentDisposition');
const crypto = require('crypto');
const multer = require('multer');
const { ACKNOWLEDGMENTS, ITEMS } = require('../onboarding/chapterC');
const staffFolders = require('../onboarding/staffFolders');
const { SOURCES } = require('../onboarding/sources');
const attestations = require('../caregiverAttestations');
const wp = require('../welcomePacketRepository');
const welcomePacketPdf = require('../welcomePacketPdf');
const DS = require('../staffDocumentSends');
const signedDocument = require('../onboarding/signedDocument');
const staffDocs = require('../staffDocuments');
const announcements = require('../staffAnnouncements');
const payFormGuard = require('../payFormGuard');  // a pay form signed outside Pay Setup (2026-12-04)
const staffDocMatch = require('../staffDocMatch');

const FOLDERS = 'staff_portal_folders';
const STAFF_TYPES = Object.freeze(['admin', 'manager', 'coordinator', 'billing', 'provider', 'rn', 'lcsw', 'lmsw', 'caregiver', 'liaison']);
const TYPE_LABELS = Object.freeze({
  admin: 'Administrator', manager: 'Manager', coordinator: 'Care Coordinator', provider: 'Clinician',
  rn: 'Registered Nurse', lcsw: 'Clinical Social Worker', lmsw: 'Social Worker', caregiver: 'Caregiver',
  liaison: 'Community Care Liaison'
});
const FOLDER_MIME = 'application/vnd.google-apps.folder';
// A Drive folder link or a bare id. Ids are long base64url strings.
const folderIdFrom = (v) => {
  const s = String(v || '').trim();
  const m = s.match(/\/folders\/([A-Za-z0-9_-]{10,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{10,})/) || s.match(/^([A-Za-z0-9_-]{10,})$/);
  return m ? m[1] : null;
};

function audienceOf(u) {
  const type = accountTypes.accountTypeOf(u);
  return STAFF_TYPES.includes(type) ? type : null;
}

const CLINICIAN_TYPES = Object.freeze(['provider', 'rn', 'lcsw', 'lmsw']);
// The admin team: administrators, managers and care coordinators (owner,
// 2026-11-08). They manage shared folders and read the team's website bios.
const ADMIN_TEAM_TYPES = Object.freeze(['admin', 'manager', 'coordinator']);
const viewUrl = (id) => `https://drive.google.com/file/d/${id}/view`;
const ACK_BY_ID = Object.fromEntries(ACKNOWLEDGMENTS.map(a => [a.id, a]));
const ITEM_BY_ID = Object.fromEntries(ITEMS.map(i => [i.id, i]));

/**
 * The LIVE policy library (owner, 2026-11-08): each policy a person works
 * under, always the canonical copy in Policies / Current, which is the one
 * the office updates in place. Signed copies live in My Documents; this is
 * where the current text is read. Clinicians get the Clinical P&P, the admin
 * team the Administrative P&P, field staff the Field Addendum.
 */
function policiesFor(type) {
  const field = CLINICIAN_TYPES.includes(type) || type === 'caregiver';
  const out = [];
  for (const a of ACKNOWLEDGMENTS) {
    if (!a.driveFileIds.length) continue;
    if (a.id === 'CLINICAL_MANUAL' && !CLINICIAN_TYPES.includes(type)) continue;
    if (a.id === 'FIELD_ADDENDUM' && !field) continue;
    out.push({ id: a.id, title: a.title, version: a.version, fileId: a.driveFileIds[0] });
  }
  // The private home care line works under the PHC P&P: its nurses and
  // caregivers (Playbook B.5).
  if (type === 'rn' || type === 'caregiver') {
    const h = SOURCES.PHC_MANUAL;
    out.push({ id: 'PHC_MANUAL', title: h.title, version: h.transcribedFromVersion, fileId: h.driveFileId });
  }
  if (ADMIN_TEAM_TYPES.includes(type)) {
    const m = SOURCES.ADMIN_MANUAL;
    out.push({ id: 'ADMIN_MANUAL', title: m.title, version: m.transcribedFromVersion, fileId: m.driveFileId });
  }
  return out;
}

// The Drive folder a person's own files (headshot, pay stubs) land in: the
// same per-role folders onboarding uploads already use.
function roleFolderFor(type) {
  if (type === 'caregiver') return staffFolders.folderForChapter('A');
  if (type === 'rn') return staffFolders.folderForChapter('B');
  if (CLINICIAN_TYPES.includes(type)) return staffFolders.folderForChapter('C');
  if (type === 'liaison') return staffFolders.folderForChapter('G');
  return staffFolders.folderForChapter('F');
}

const BIO_MAX = 3000;


const PAYSTUBS = 'staff_paystubs';
const PROFILES = 'staff_profiles';
const isIsoDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));
const money = (v) => (v === undefined || v === null || v === '' ? null : (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : NaN));

/**
 * One pay stub row from the payroll Apps Script, checked. Returns
 * { ok, row } or { ok:false, reason }. The person is matched by EMAIL, the one
 * identifier both the payroll sheet and the app hold.
 */
function validateStub(raw) {
  const r = raw || {};
  const email = String(r.email || '').trim().toLowerCase();
  if (!email) return { ok: false, reason: 'No email on the row.' };
  for (const k of ['payDate', 'periodStart', 'periodEnd']) {
    if (!isIsoDate(r[k])) return { ok: false, reason: `${k} must be YYYY-MM-DD.` };
  }
  if (r.periodEnd < r.periodStart) return { ok: false, reason: 'The period ends before it starts.' };
  const gross = money(r.gross); const net = money(r.net); const hours = money(r.hours);
  if (gross === null || Number.isNaN(gross) || net === null || Number.isNaN(net)) return { ok: false, reason: 'gross and net must be numbers.' };
  if (Number.isNaN(hours)) return { ok: false, reason: 'hours must be a number.' };
  const pdfBase64 = r.pdfBase64 ? String(r.pdfBase64) : null;
  const driveFileId = r.driveFileId ? String(r.driveFileId).trim() : null;
  if (driveFileId && !/^[A-Za-z0-9_-]{10,}$/.test(driveFileId)) return { ok: false, reason: 'driveFileId is not a Drive file id.' };
  return { ok: true, row: {
    email, payDate: r.payDate, periodStart: r.periodStart, periodEnd: r.periodEnd,
    gross, net, hours,
    reference: r.reference ? String(r.reference).trim().slice(0, 80) : null,
    pdfBase64, driveFileId
  } };
}

// May this person see this assigned folder? By account type or by name.
function canSee(folder, u) {
  const type = audienceOf(u);
  if (!type) return false;
  if ((folder.userIds || []).map(String).includes(String(u.id))) return true;
  return (folder.types || []).includes(type);
}

module.exports = function createStaffPortalRoutes(deps) {
  const { db, logActivity, authenticateToken, drive, uuidv4, getUsers, detectFileType, enrollmentSummary, regeneratePayStub } = deps;
  const payrollKey = () => deps.payrollIngestKey !== undefined ? deps.payrollIngestKey : process.env.PAYROLL_INGEST_KEY;
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
  const router = express.Router();
  const nowIso = () => new Date().toISOString();

  const requireStaff = (req, res, next) => (audienceOf(req.user) ? next()
    : res.status(403).json({ error: 'My GFC is the staff portal.', code: 'STAFF_PORTAL_STAFF_ONLY' }));
  const isAdminTeam = (u) => ADMIN_TEAM_TYPES.includes(audienceOf(u));
  const requireAdmin = (req, res, next) => (isAdminTeam(req.user) ? next()
    : res.status(403).json({ error: 'Only the admin team manages this.', code: 'STAFF_PORTAL_ADMIN_ONLY' }));
  const folders = async () => (await db.get(FOLDERS)) || [];

  // ---- the staff welcome packet (owner, 2026-11-09) ---------------------------
  // The caregiver welcome packet's format for every other role: the same
  // sections code, the same sanitizer, the same sign step and the same signed
  // PDF. Its own store, so caregiver code that reads welcome_packets never
  // meets a staff row. Availability is step 3: the shared availability form.
  const STAFF_PACKETS = 'staff_welcome_packets';
  const staffPacketFor = async (userId) => ((await db.get(STAFF_PACKETS)) || []).find(p => p && String(p.user_id) === String(userId)) || null;
  const saveStaffPacket = async (packet) => {
    const rows = (await db.get(STAFF_PACKETS)) || [];
    const i = rows.findIndex(r => r && String(r.user_id) === String(packet.user_id));
    packet.updated_at = nowIso();
    if (i === -1) rows.push(packet); else rows[i] = packet;
    await db.set(STAFF_PACKETS, rows);
  };
  const availabilityFor = async (userId) => {
    const rows = ((await db.get('caregiver_availability')) || []).filter(r => r && String(r.caregiver_id) === String(userId))
      .sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)));
    const cur = rows[0] || null;
    return cur ? { effectiveFrom: cur.effective_from, windows: cur.windows || [], blackoutDates: cur.blackout_dates || [], note: cur.note || null, submittedAt: cur.submitted_at } : null;
  };
  const DAY = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
  const availabilityLines = (a) => (!a ? ['No availability on file.'] : [`From ${a.effectiveFrom}`]
    .concat((a.windows || []).map(x => `${DAY[x.day] || x.day} ${x.start}–${x.end}`))
    .concat(a.note ? [`Note: ${a.note}`] : []));
  const staffPacketPdf = async (packet, user) => welcomePacketPdf.generateSignedWelcomePacketPDF(packet, user, [], {
    sections: wp.STAFF_PACKET_SECTIONS, title: 'COMPLETED STAFF WELCOME PACKET',
    extraSections: [{ number: 3, title: 'Availability', lines: availabilityLines(await availabilityFor(user.id)) }]
  });
  const requireNotCaregiver = (req, res, next) => (audienceOf(req.user) === 'caregiver'
    ? res.status(409).json({ error: 'Caregivers fill in the welcome packet in the caregiver app.', code: 'WELCOME_CAREGIVER_PACKET' }) : next());

  router.get('/api/my/welcome-packet', authenticateToken, requireStaff, requireNotCaregiver, async (req, res) => {
    const p = await staffPacketFor(req.user.id);
    return res.json({
      version: wp.STAFF_PACKET_VERSION, sections: wp.STAFF_PACKET_SECTIONS, signNote: wp.STAFF_SIGN_NOTE,
      status: p ? p.status : 'not_started', data: (p && p.data) || { email: req.user.email || '' },
      signedAt: p ? p.signed_at || null : null, availabilityOnFile: !!(await availabilityFor(req.user.id)),
      missing: wp.missingProfileFields((p && p.data) || {}, wp.STAFF_PACKET_SECTIONS)
    });
  });
  // Saved a step at a time and MERGED, the caregiver packet's rule.
  router.put('/api/my/welcome-packet', authenticateToken, requireStaff, requireNotCaregiver, async (req, res) => {
    const p = (await staffPacketFor(req.user.id)) || { id: uuidv4(), user_id: req.user.id, status: 'in_progress', data: {}, created_at: nowIso() };
    if (p.status === 'submitted') return res.status(409).json({ error: 'Your packet is signed. Contact the office to change anything on it.', code: 'PACKET_SIGNED' });
    const { clean, dropped } = wp.sanitizePacket(req.body && req.body.data, wp.STAFF_PACKET_SECTIONS);
    p.data = Object.assign({}, p.data, clean);
    p.status = 'in_progress';
    await saveStaffPacket(p);
    return res.json({ saved: true, data: p.data, dropped, missing: wp.missingProfileFields(p.data, wp.STAFF_PACKET_SECTIONS) });
  });
  router.post('/api/my/welcome-packet/submit', authenticateToken, requireStaff, requireNotCaregiver, async (req, res) => {
    const p = (await staffPacketFor(req.user.id)) || { id: uuidv4(), user_id: req.user.id, status: 'in_progress', data: {}, created_at: nowIso() };
    if (p.status === 'submitted') return res.status(409).json({ error: 'Your packet is already signed.', code: 'PACKET_SIGNED' });
    const { data, signaturePng, printedName } = req.body || {};
    if (data) p.data = Object.assign({}, p.data, wp.sanitizePacket(data, wp.STAFF_PACKET_SECTIONS).clean);
    const missing = wp.missingProfileFields(p.data, wp.STAFF_PACKET_SECTIONS);
    if (!(await availabilityFor(req.user.id))) missing.push({ id: 'availability', label: 'Your availability', section: 'availability', sectionTitle: 'Availability' });
    if (missing.length) return res.status(400).json({ error: 'Some answers are still needed before you can sign.', code: 'PACKET_INCOMPLETE', missing });
    const sig = String(signaturePng || '');
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig)) return res.status(400).json({ error: 'Please sign in the box before submitting.', code: 'SIGNATURE_REQUIRED' });
    if (sig.length > 400000) return res.status(413).json({ error: 'That signature is too large to store.', code: 'SIGNATURE_TOO_LARGE' });
    const printed = String(printedName || '').trim();
    if (!printed) return res.status(400).json({ error: 'Type your name as it should appear on the packet.', code: 'PRINTED_NAME_REQUIRED' });
    Object.assign(p, { signature_png: sig, printed_name: printed.slice(0, 160), signed_at: nowIso(), status: 'submitted', version: wp.STAFF_PACKET_VERSION });
    await saveStaffPacket(p);
    await logActivity(req.user.id, req.user.name, 'staff_welcome_packet_submitted', 'staff_welcome_packet', p.id, { version: p.version });
    return res.json({ submitted: true, signedAt: p.signed_at });
  });
  router.get('/api/my/welcome-packet/signed.pdf', authenticateToken, requireStaff, requireNotCaregiver, async (req, res) => {
    const p = await staffPacketFor(req.user.id);
    if (!p || p.status !== 'submitted') return res.status(404).json({ error: 'No signed packet is on file.', code: 'PACKET_NOT_SIGNED' });
    const u = (await getUsers()).find(x => String(x.id) === String(req.user.id)) || req.user;
    const buf = await staffPacketPdf(p, u);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition('attachment', `GFC_Welcome_Packet_${u.name || u.id}.pdf`));
    return res.send(buf);
  });

  // ---- the admin team reads anyone's completed welcome packet ------------------
  // Caregivers' and everyone else's, from User Management (owner, 2026-11-09).
  router.get('/api/my/admin/welcome/:userId', authenticateToken, requireAdmin, async (req, res) => {
    const u = (await getUsers()).find(x => String(x.id) === String(req.params.userId) && audienceOf(x));
    if (!u) return res.status(404).json({ error: 'No such staff member.', code: 'STAFF_UNKNOWN' });
    if (audienceOf(u) === 'caregiver') {
      const cp = ((await db.get('welcome_packets')) || []).find(p => p && String(p.caregiver_id) === String(u.id)) || null;
      return res.json({ kind: 'caregiver', status: cp ? cp.status : 'not_started', signedAt: cp ? cp.signed_at || null : null,
        sections: wp.PACKET_SECTIONS, data: (cp && cp.data) || {} });
    }
    const p = await staffPacketFor(u.id);
    return res.json({ kind: 'staff', status: p ? p.status : 'not_started', signedAt: p ? p.signed_at || null : null,
      sections: wp.STAFF_PACKET_SECTIONS, data: (p && p.data) || {}, availability: await availabilityFor(u.id) });
  });
  router.get('/api/my/admin/welcome/:userId/signed.pdf', authenticateToken, requireAdmin, async (req, res) => {
    const u = (await getUsers()).find(x => String(x.id) === String(req.params.userId) && audienceOf(x));
    if (!u) return res.status(404).json({ error: 'No such staff member.', code: 'STAFF_UNKNOWN' });
    let buf;
    if (audienceOf(u) === 'caregiver') {
      const cp = ((await db.get('welcome_packets')) || []).find(p => p && String(p.caregiver_id) === String(u.id));
      if (!cp || cp.status !== 'submitted') return res.status(404).json({ error: 'No signed packet is on file.', code: 'PACKET_NOT_SIGNED' });
      const docs = ((await db.get('caregiver_documents')) || []).filter(r => r && String(r.caregiver_id) === String(u.id));
      const atts = ((await db.get('caregiver_attestations')) || []).filter(r => r && String(r.caregiver_id) === String(u.id));
      buf = await welcomePacketPdf.generateSignedWelcomePacketPDF(cp, u, wp.buildChecklist(cp.data, docs, cp.office, atts));
    } else {
      const p = await staffPacketFor(u.id);
      if (!p || p.status !== 'submitted') return res.status(404).json({ error: 'No signed packet is on file.', code: 'PACKET_NOT_SIGNED' });
      buf = await staffPacketPdf(p, u);
    }
    await logActivity(req.user.id, req.user.name, 'welcome_packet_read', 'welcome_packet', u.id, {});
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition('attachment', `GFC_Welcome_Packet_${u.name || u.id}.pdf`));
    return res.send(buf);
  });

  // ---- who I am ------------------------------------------------------------
  router.get('/api/my/profile', authenticateToken, requireStaff, async (req, res) => {
    const type = audienceOf(req.user);
    return res.json({
      id: req.user.id, name: req.user.name || req.user.email, email: req.user.email || null,
      type, typeLabel: TYPE_LABELS[type],
      isAdmin: isAdminTeam(req.user),
      // Posting an announcement to CLIENTS is the Super Admin's alone
      // (requireClientPortalAdmin in server.js, narrowed 2026-10-15). It is a
      // separate fact from `isAdmin` above, which is the wider admin team: a
      // manager who saw that composer would be refused on submit.
      canPostToClients: req.user.role === config.ROLES.ADMIN,
      isCaregiver: type === 'caregiver',
      isLiaison: type === 'liaison',
      employmentType: req.user.employmentType || null,
      isClinician: ['provider', 'rn', 'lcsw', 'lmsw'].includes(type) || !!req.user.hasClinicalAccess,
      // Whether the Clinical Workspace is open to them NOW. A new hire whose
      // office released My GFC but is still holding the clinical module
      // (guided access, 2026-12-02) is a clinician who cannot open it yet,
      // so My GFC must not offer a link that lands on a refusal.
      clinicalOpen: accountTypes.hasModule(req.user, 'clinical'),
      // My Schedule reads this person's own OpenEMR calendar beside their
      // shifts (owner, 2026-12-02). The provider id names WHOSE calendar, so an
      // admin who is also a provider reads theirs rather than the practice's.
      visitProviderId: req.user.openEmrProviderId ? String(req.user.openEmrProviderId) : null,
      // Caregivers have their welcome packet; everyone else this short form.
      welcomeDone: type === 'caregiver' ? true : ((await staffPacketFor(req.user.id)) || {}).status === 'submitted'
    });
  });


  // ---- a liaison's clients ------------------------------------------------------
  // Owner, 2026-11-08: a Community Care Liaison sees the clients assigned to
  // them when their account is set up, and for each only the enrollment
  // summary: status, how complete, and what is still needed. Never the intake
  // answers, the chart or anything clinical. Assignment is the same
  // `assignedClients` list a caregiver's uses, matched by id or (older rows) name.
  const requireLiaison = (req, res, next) => (audienceOf(req.user) === 'liaison' ? next()
    : res.status(403).json({ error: 'My Clients is for community care liaisons.', code: 'LIAISON_ONLY' }));
  const assignedTo = (u, client) => {
    const list = (u.assignedClients || []).map(String);
    return list.includes(String(client.id)) || (client.name && list.includes(String(client.name)));
  };
  router.get('/api/my/clients', authenticateToken, requireLiaison, async (req, res) => {
    const mine = (await getUsers()).filter(u => u.role === 'client' && deactivated.isActive(u) && assignedTo(req.user, u));
    const clients = mine.map(c => enrollmentSummary(c)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    await logActivity(req.user.id, req.user.name, 'liaison_clients_read', 'client', null, { count: clients.length });
    return res.json({ clients });
  });

  // ---- policies (live) ----------------------------------------------------------
  // Each policy with whether this person has signed the CURRENT version, so a
  // policy update shows as "new version" until they acknowledge it.
  router.get('/api/my/policies', authenticateToken, requireStaff, async (req, res) => {
    const rec = ((await db.get('onboarding_records')) || []).find(r => String(r.userId) === String(req.user.id));
    const acks = {};
    for (const st of Object.values((rec && rec.items) || {})) Object.assign(acks, (st && st.acknowledgments) || {});
    const policies = policiesFor(audienceOf(req.user)).map(p => {
      const a = acks[p.id];
      return { id: p.id, title: p.title, version: p.version,
        url: viewUrl(p.fileId), previewUrl: `https://drive.google.com/file/d/${p.fileId}/preview`,
        signed: a ? { version: a.version, at: a.at, current: String(a.version) === String(p.version) } : null };
    });
    return res.json({ policies });
  });

  // ---- my documents ----------------------------------------------------------
  // Two kinds, one screen (owner, 2026-11-08: what is signed at onboarding
  // must not stay inside onboarding, which is for tracking):
  //   files   — everything filed under this person, by them or the office
  //   signed  — what they signed: policy acknowledgments at a version, and a
  //             caregiver's welcome packet and in-app attestations
  // Our ids only; never a Drive id.
  // Everything on file for one staff member: their uploaded documents and
  // every policy, packet and attestation they signed. ONE function, read by
  // the person's own My GFC and by the office's view of their staff record
  // (owner, 2026-11-09), so the two can never show different files.
  // The official tax forms they signed in Pay Setup (owner, 2026-11-14). Each
  // opens as the filled government form, built from what they entered. On the
  // Staff Record they are listed for the Super Admin only: they carry the SSN.
  const TAX_FORM_TITLES = { w4: 'Form W-4 (federal withholding)', g4: 'Georgia Form G-4', state: 'State withholding certificate', i9: 'Form I-9', w9: 'Form W-9', w8ben: 'Form W-8BEN' };
  const taxFormsFor = async (me) => {
    const p = (((await db.get('payroll_profiles')) || {})[me]) || null;
    if (!p) return [];
    // A form signed on paper and put on file by the office (2026-11-15) is
    // listed too, and opens as the copy the office uploaded.
    const i9Paper = p.i9 && !p.i9.section1 && p.i9.onFile && p.i9.onFile.documentId ? { signedAt: p.i9.onFile.completedOn || p.i9.onFile.recordedAt, onFile: p.i9.onFile } : null;
    const at = { w4: p.w4, g4: p.g4, state: p.stateCert, i9: (p.i9 && p.i9.section1) || i9Paper, w9: p.w9, w8ben: p.w8ben };
    return Object.entries(at).filter(([, v]) => v && v.signedAt)
      .map(([k, v]) => ({ id: `taxform:${k}`, title: v.onFile ? `${TAX_FORM_TITLES[k]}, signed on paper (on file)` : TAX_FORM_TITLES[k], signedAt: v.signedAt, pdf: 'taxform', form: k, onFile: !!v.onFile }));
  };
  const documentsFor = async (person, { taxForms = true } = {}) => {
    const me = String(person.id);
    const files = ((await db.get('caregiver_documents')) || [])
      .filter(r => String(r.caregiver_id) === me && !r.deleted_at)
      .sort((a, b) => String(b.uploaded_at).localeCompare(String(a.uploaded_at)))
      .map(r => ({
        id: r.id, kind: r.kind, fileName: r.file_name, note: r.note || null, status: r.status,
        itemTitle: r.onboarding_item_id && ITEM_BY_ID[r.onboarding_item_id] ? ITEM_BY_ID[r.onboarding_item_id].title : null,
        uploadedAt: r.uploaded_at, filedByOffice: !!r.uploaded_by_office, uploadedByName: r.uploaded_by_name || null,
        reviewNote: r.status === 'rejected' ? (r.review_note || null) : null
      }));

    const signed = [];
    const rec = ((await db.get('onboarding_records')) || []).find(r => String(r.userId) === me);
    for (const st of Object.values((rec && rec.items) || {})) {
      for (const [ackId, a] of Object.entries((st && st.acknowledgments) || {})) {
        const def = ACK_BY_ID[ackId];
        if (!def || !a) continue;
        signed.push({ id: `ack:${ackId}`, title: def.title, version: a.version, signedAt: a.at,
          filedByOffice: a.filedBy === 'OFFICE_ON_BEHALF', filedByName: a.byName || null,
          current: String(a.version) === String(def.version), links: def.driveFileIds.map(viewUrl) });
      }
    }
    if (audienceOf(person) === 'caregiver') {
      const packet = ((await db.get('welcome_packets')) || []).find(p => p && String(p.caregiver_id) === me);
      if (packet && packet.signed_at) {
        signed.push({ id: 'packet', title: 'Caregiver welcome packet', signedAt: packet.signed_at, pdf: 'packet' });
      }
      for (const a of ((await db.get('caregiver_attestations')) || []).filter(x => x && String(x.caregiver_id) === me && x.signed_at)) {
        signed.push({ id: `attestation:${a.kind}`, title: attestations.titleFor(a.kind) || String(a.kind).replace(/_/g, ' '), version: attestations.versionLabel(a.version), signedAt: a.signed_at, pdf: 'attestation', kind: a.kind });
      }
    }
    if (taxForms) signed.push(...await taxFormsFor(me));
    signed.sort((x, y) => String(y.signedAt).localeCompare(String(x.signedAt)));
    return { documents: files, signed };
  };

  router.get('/api/my/documents', authenticateToken, requireStaff, async (req, res) => {
    return res.json(await documentsFor(req.user));
  });

  // The office's read of one staff member's documents, for their record in
  // User Management. The admin team only (admin, manager, care coordinator);
  // a client or family account is not staff and reads as unknown. Files open
  // through GET /api/caregiver/documents/:id/file, which is the office's too.
  router.get('/api/my/admin/people/:userId/documents', authenticateToken, requireAdmin, async (req, res) => {
    const person = (await getUsers()).find(u => String(u.id) === String(req.params.userId) && audienceOf(u));
    if (!person) return res.status(404).json({ error: 'No such staff member.', code: 'STAFF_UNKNOWN' });
    await logActivity(req.user.id, req.user.name || req.user.email, 'staff_record_documents_read', 'user', person.id, {});
    return res.json(await documentsFor(person, { taxForms: req.user.role === 'admin' }));
  });
  router.get('/api/my/documents/:id/file', authenticateToken, requireStaff, async (req, res) => {
    const row = ((await db.get('caregiver_documents')) || []).find(r => r.id === req.params.id);
    // Another person's document reads as absent, never as forbidden: a 403
    // would confirm it exists.
    if (!row || String(row.caregiver_id) !== String(req.user.id) || row.deleted_at) {
      return res.status(404).json({ error: 'No such document.', code: 'DOCUMENT_UNKNOWN' });
    }
    try {
      const buf = await drive.downloadFileBuffer(row.drive_file_id);
      await logActivity(req.user.id, req.user.name, 'staff_portal_document_read', 'caregiver_document', row.id, {});
      res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', contentDisposition('inline', row.file_name || 'document'));
      return res.send(buf);
    } catch (e) {
      return res.status(502).json({ error: 'That document could not be opened.', code: 'DOCUMENT_UNREADABLE',
        detail: drive.describeDriveError ? drive.describeDriveError(e).reason : null });
    }
  });

  // ---- shared folders --------------------------------------------------------
  // ---- announcements (owner, 2026-11-10) ----------------------------------------
  // Office news and upgrade notes for every staff member, read from the same
  // `caregiver_broadcasts` rows the caregiver Feed reads, through the same
  // audience rule (staffAnnouncements.visibleTo). Posting and retiring stay on
  // POST /api/caregiver/broadcasts, so there is one way to post.
  const READS = 'staff_announcement_reads';
  router.get('/api/my/announcements', authenticateToken, requireStaff, async (req, res) => {
    const rows = (await db.get('caregiver_broadcasts')) || [];
    const reads = (await db.get(READS)) || [];
    return res.json({ announcements: announcements.forViewer(rows, reads, req.user, audienceOf(req.user)) });
  });
  // Always the signed-in person's own receipt: there is no user id to pass.
  router.post('/api/my/announcements/:id/reviewed', authenticateToken, requireStaff, async (req, res) => {
    const rows = (await db.get('caregiver_broadcasts')) || [];
    const row = rows.find(r => r && r.id === req.params.id);
    if (!row || !announcements.visibleTo(row, audienceOf(req.user), req.user.id)) {
      return res.status(404).json({ error: 'No such announcement.', code: 'ANNOUNCEMENT_NOT_FOUND' });
    }
    const reads = (await db.get(READS)) || [];
    const had = reads.find(r => r && r.announcement_id === row.id && String(r.user_id) === String(req.user.id));
    if (had) return res.json({ reviewedAt: had.reviewed_at });
    const rec = { id: uuidv4(), announcement_id: row.id, user_id: req.user.id, user_name: req.user.name || req.user.email, reviewed_at: nowIso() };
    reads.push(rec);
    await db.set(READS, reads);
    await logActivity(req.user.id, rec.user_name, 'announcement_reviewed', 'broadcast', row.id, {});
    return res.json({ reviewedAt: rec.reviewed_at });
  });
  router.get('/api/my/admin/announcements', authenticateToken, requireAdmin, async (req, res) => {
    const rows = (await db.get('caregiver_broadcasts')) || [];
    const reads = (await db.get(READS)) || [];
    const people = (await getUsers())
      .filter(u => audienceOf(u) && u.accountStatus !== 'inactive')
      .map(u => ({ id: u.id, name: u.name || u.email, type: audienceOf(u) }));
    return res.json({
      announcements: announcements.report(rows, reads, people),
      roles: announcements.STAFF_TYPES.map(t => ({ value: t, label: TYPE_LABELS[t] })),
      people: people.map(p => ({ id: p.id, name: p.name, typeLabel: TYPE_LABELS[p.type] })).sort((a, b) => String(a.name).localeCompare(String(b.name)))
    });
  });

  router.get('/api/my/folders', authenticateToken, requireStaff, async (req, res) => {
    const mine = (await folders()).filter(f => canSee(f, req.user))
      .map(f => ({ id: f.id, label: f.label, description: f.description || null }));
    return res.json({ folders: mine });
  });

  /**
   * One level of an assigned folder. `path` is the chain of subfolder ids from
   * the assigned folder down; each step is checked to be a child of the one
   * above it, so a person can never browse outside a folder assigned to them
   * by passing an id.
   */
  router.get('/api/my/folders/:id/items', authenticateToken, requireStaff, async (req, res) => {
    const f = (await folders()).find(x => x.id === req.params.id);
    if (!f || !canSee(f, req.user)) return res.status(404).json({ error: 'No such folder.', code: 'FOLDER_UNKNOWN' });
    const path = String(req.query.path || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 12);
    try {
      let current = f.folderId;
      const crumbs = [];
      for (const step of path) {
        const children = await drive.listFolderChildren(current);
        const hit = children.find(c => c.id === step && c.isFolder);
        if (!hit) return res.status(404).json({ error: 'That folder is not inside this shared folder.', code: 'FOLDER_OUTSIDE_SCOPE' });
        crumbs.push({ id: hit.id, name: hit.name });
        current = hit.id;
      }
      const items = await drive.listFolderChildren(current);
      await logActivity(req.user.id, req.user.name, 'staff_portal_folder_read', 'staff_folder', f.id, { depth: path.length });
      return res.json({ folder: { id: f.id, label: f.label }, crumbs,
        items: items.map(i => ({ id: i.id, name: i.name, isFolder: i.isFolder, modifiedTime: i.modifiedTime, url: i.isFolder ? null : i.webViewLink })) });
    } catch (e) {
      return res.status(502).json({ error: 'Drive did not return that folder.', code: 'FOLDER_UNREADABLE',
        detail: drive.describeDriveError ? drive.describeDriveError(e).reason : null });
    }
  });

  // ---- pay stubs ---------------------------------------------------------------
  // The payroll provider runs payroll; the owner's Google Apps Script turns
  // its results into one row per person per pay date and POSTs them here
  // (owner, 2026-11-08). Server to server, so there is no user session: the
  // script proves itself with PAYROLL_INGEST_KEY in a header. Unset key = the
  // door is shut, never open.
  router.post('/api/payroll/paystubs', async (req, res) => {
    const key = payrollKey();
    if (!key) return res.status(503).json({ error: 'Pay stub import is not switched on. Set PAYROLL_INGEST_KEY.', code: 'PAYROLL_INGEST_NOT_CONFIGURED' });
    const given = Buffer.from(String(req.get('X-GFC-Payroll-Key') || ''));
    const want = Buffer.from(String(key));
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      return res.status(401).json({ error: 'Wrong payroll key.', code: 'PAYROLL_KEY_INVALID' });
    }
    const rows = Array.isArray(req.body && req.body.stubs) ? req.body.stubs : null;
    if (!rows || !rows.length) return res.status(400).json({ error: 'Send { stubs: [...] }.', code: 'PAYROLL_NO_STUBS' });
    if (rows.length > 500) return res.status(400).json({ error: 'At most 500 stubs per call.', code: 'PAYROLL_TOO_MANY' });

    const people = (await getUsers()).filter(u => audienceOf(u));
    const byEmail = new Map(people.map(u => [String(u.email || '').trim().toLowerCase(), u]));
    const stubs = (await db.get(PAYSTUBS)) || [];
    const report = { stored: 0, updated: 0, skipped: [] };
    for (let i = 0; i < rows.length; i++) {
      const v = validateStub(rows[i]);
      if (!v.ok) { report.skipped.push({ row: i, email: rows[i] && rows[i].email || null, reason: v.reason }); continue; }
      const r = v.row;
      const person = byEmail.get(r.email);
      if (!person) { report.skipped.push({ row: i, email: r.email, reason: 'No staff account has that email.' }); continue; }
      let pdfFileId = r.driveFileId;
      if (r.pdfBase64) {
        const buf = Buffer.from(r.pdfBase64, 'base64');
        if (!buf.length || buf.slice(0, 5).toString() !== '%PDF-') { report.skipped.push({ row: i, email: r.email, reason: 'pdfBase64 is not a PDF.' }); continue; }
        try {
          const stored = await drive.uploadStaffDocumentFile(roleFolderFor(audienceOf(person)), staffFolders.personFolderName(person.name, person.id),
            `Pay stub ${r.payDate}.pdf`, buf, 'application/pdf');
          pdfFileId = stored.fileId || stored.id || null;
        } catch (e) {
          report.skipped.push({ row: i, email: r.email, reason: 'The PDF could not be stored in Drive.' }); continue;
        }
      }
      // One stub per person per pay date and reference: a re-run of the
      // script replaces, never doubles.
      const keyOf = (x) => `${x.userId}|${x.payDate}|${x.reference || ''}`;
      const row = { id: uuidv4(), userId: String(person.id), payDate: r.payDate, periodStart: r.periodStart, periodEnd: r.periodEnd,
        gross: r.gross, net: r.net, hours: r.hours, reference: r.reference, driveFileId: pdfFileId || null, importedAt: nowIso() };
      const at = stubs.findIndex(x => keyOf(x) === keyOf(row));
      if (at === -1) { stubs.push(row); report.stored++; } else { row.id = stubs[at].id; stubs[at] = row; report.updated++; }
    }
    await db.set(PAYSTUBS, stubs);
    await logActivity(null, 'Payroll import', 'paystubs_imported', 'staff_paystubs', null, { stored: report.stored, updated: report.updated, skipped: report.skipped.length });
    return res.json(Object.assign({ ok: true }, report));
  });

  router.get('/api/my/paystubs', authenticateToken, requireStaff, async (req, res) => {
    const mine = ((await db.get(PAYSTUBS)) || []).filter(x => String(x.userId) === String(req.user.id))
      .sort((a, b) => String(b.payDate).localeCompare(String(a.payDate)))
      .map(x => ({ id: x.id, payDate: x.payDate, periodStart: x.periodStart, periodEnd: x.periodEnd,
        gross: x.gross, net: x.net, hours: x.hours, voidedAt: x.voidedAt || null, hasPdf: !!x.driveFileId || (!!x.runId && !!regeneratePayStub) }));
    return res.json({ paystubs: mine });
  });
  router.get('/api/my/paystubs/:id/file', authenticateToken, requireStaff, async (req, res) => {
    const x = ((await db.get(PAYSTUBS)) || []).find(r => r.id === req.params.id);
    if (!x || String(x.userId) !== String(req.user.id) || (!x.driveFileId && !x.runId)) return res.status(404).json({ error: 'No such pay stub.', code: 'PAYSTUB_UNKNOWN' });
    try {
      // The filed copy first; a stub from an app payroll is drawn again from
      // its run when that copy is missing or cannot be read.
      let buf = null;
      // A stub filed before stubs carried the payment receipt (no `final`)
      // is drawn from its run, which now holds the receipt.
      if (!x.final && x.runId && regeneratePayStub) { try { buf = await regeneratePayStub(x); } catch (e) { buf = null; } }
      if (!buf && x.driveFileId) { try { buf = await drive.downloadFileBuffer(x.driveFileId); } catch (e) { buf = null; } }
      if (!buf && x.runId && regeneratePayStub) buf = await regeneratePayStub(x);
      if (!buf) throw new Error('unreadable');
      await logActivity(req.user.id, req.user.name, 'paystub_read', 'staff_paystubs', x.id, {});
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', contentDisposition('inline', `Pay stub ${x.payDate}.pdf`));
      return res.send(buf);
    } catch (e) {
      return res.status(502).json({ error: 'That pay stub could not be opened.', code: 'PAYSTUB_UNREADABLE' });
    }
  });

  // ---- headshot and website bio ------------------------------------------------
  // Each person keeps their own; the admin team reads them for the website.
  const profiles = async () => (await db.get(PROFILES)) || {};
  // onWebsite / websiteUpdatePending: whether the About page shows this
  // person, and whether an edit since then is waiting on the Super Admin
  // (routes/websiteShowcase.js, 2026-12-10).
  const publicBio = (p) => {
    const w = (p && p.website && p.website.published) ? p.website : null;
    return {
      title: (p && p.title) || '', bio: (p && p.bio) || '', hasHeadshot: !!(p && p.headshotFileId), updatedAt: (p && p.updatedAt) || null,
      onWebsite: !!w,
      websiteUpdatePending: !!(w && ((w.title || '') !== ((p && p.title) || '') || (w.bio || '') !== ((p && p.bio) || '') || (w.headshotFileId || null) !== ((p && p.headshotFileId) || null))),
    };
  };

  router.get('/api/my/bio', authenticateToken, requireStaff, async (req, res) => res.json(publicBio((await profiles())[req.user.id])));
  router.put('/api/my/bio', authenticateToken, requireStaff, async (req, res) => {
    const b = req.body || {};
    const bio = String(b.bio || '').trim();
    if (bio.length > BIO_MAX) return res.status(400).json({ error: `Keep the bio under ${BIO_MAX} characters.`, code: 'BIO_TOO_LONG' });
    const all = await profiles();
    all[req.user.id] = Object.assign({}, all[req.user.id], { title: String(b.title || '').trim().slice(0, 120), bio, updatedAt: nowIso() });
    await db.set(PROFILES, all);
    await logActivity(req.user.id, req.user.name, 'staff_bio_updated', 'staff_profile', req.user.id, {});
    return res.json(publicBio(all[req.user.id]));
  });
  router.post('/api/my/bio/headshot', authenticateToken, requireStaff, upload.single('file'), async (req, res) => {
    if (!req.file || !req.file.buffer.length) return res.status(400).json({ error: 'Choose a photo.', code: 'NO_FILE' });
    const mime = detectFileType ? detectFileType(req.file.buffer) : null;
    if (!['image/jpeg', 'image/png'].includes(mime)) return res.status(400).json({ error: 'Use a JPG or PNG photo.', code: 'HEADSHOT_TYPE' });
    let stored;
    try {
      stored = await drive.uploadStaffDocumentFile(roleFolderFor(audienceOf(req.user)), staffFolders.personFolderName(req.user.name, req.user.id),
        `Headshot.${mime === 'image/png' ? 'png' : 'jpg'}`, req.file.buffer, mime);
    } catch (e) {
      return res.status(502).json({ error: 'We could not store that photo. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE' });
    }
    const all = await profiles();
    all[req.user.id] = Object.assign({}, all[req.user.id], { headshotFileId: stored.fileId || stored.id, headshotMime: mime, updatedAt: nowIso() });
    await db.set(PROFILES, all);
    await logActivity(req.user.id, req.user.name, 'staff_headshot_updated', 'staff_profile', req.user.id, {});
    return res.json(publicBio(all[req.user.id]));
  });
  const sendHeadshot = async (res, p, name) => {
    if (!p || !p.headshotFileId) return res.status(404).json({ error: 'No headshot yet.', code: 'HEADSHOT_NONE' });
    try {
      const buf = await drive.downloadFileBuffer(p.headshotFileId);
      res.setHeader('Content-Type', p.headshotMime || 'image/jpeg');
      res.setHeader('Content-Disposition', contentDisposition('inline', `${name || 'Headshot'}.${p.headshotMime === 'image/png' ? 'png' : 'jpg'}`));
      return res.send(buf);
    } catch (e) {
      return res.status(502).json({ error: 'That photo could not be opened.', code: 'HEADSHOT_UNREADABLE' });
    }
  };
  router.get('/api/my/bio/headshot', authenticateToken, requireStaff, async (req, res) => sendHeadshot(res, (await profiles())[req.user.id], req.user.name));
  router.get('/api/my/admin/bios', authenticateToken, requireAdmin, async (req, res) => {
    const all = await profiles();
    const team = (await getUsers()).filter(u => audienceOf(u) && deactivated.isActive(u)).map(u => Object.assign({ id: u.id, name: u.name || u.email, type: audienceOf(u), typeLabel: TYPE_LABELS[audienceOf(u)] }, publicBio(all[u.id])));
    return res.json({ team });
  });
  // One person's headshot and bio, for their User Management form (admin team).
  router.get('/api/my/admin/bios/:userId', authenticateToken, requireAdmin, async (req, res) => {
    const u = (await getUsers()).find(x => String(x.id) === String(req.params.userId) && audienceOf(x));
    if (!u) return res.status(404).json({ error: 'No such staff member.', code: 'STAFF_UNKNOWN' });
    return res.json(Object.assign({ id: u.id, name: u.name || u.email, typeLabel: TYPE_LABELS[audienceOf(u)] }, publicBio((await profiles())[u.id])));
  });
  router.get('/api/my/admin/bios/:userId/headshot', authenticateToken, requireAdmin, async (req, res) => {
    const u = (await getUsers()).find(x => String(x.id) === String(req.params.userId) && audienceOf(x));
    if (!u) return res.status(404).json({ error: 'No such staff member.', code: 'STAFF_UNKNOWN' });
    return sendHeadshot(res, (await profiles())[u.id], u.name);
  });

  // ---- managing shared folders (admin) ----------------------------------------
  router.get('/api/my/admin/folders', authenticateToken, requireAdmin, async (req, res) => {
    const users = (await getUsers()).filter(u => audienceOf(u) && deactivated.isActive(u)).map(u => ({ id: u.id, name: u.name || u.email, type: audienceOf(u) }));
    return res.json({ folders: await folders(), types: STAFF_TYPES.map(t => ({ id: t, label: TYPE_LABELS[t] })), people: users });
  });
  router.post('/api/my/admin/folders', authenticateToken, requireAdmin, async (req, res) => {
    const b = req.body || {};
    const folderId = folderIdFrom(b.link);
    if (!folderId) return res.status(400).json({ error: 'Paste the Drive folder link.', code: 'FOLDER_LINK_INVALID' });
    const label = String(b.label || '').trim().slice(0, 120);
    if (!label) return res.status(400).json({ error: 'Give the folder a name people will recognize.', code: 'FOLDER_LABEL_REQUIRED' });
    const types = (Array.isArray(b.types) ? b.types : []).filter(t => STAFF_TYPES.includes(t));
    const userIds = (Array.isArray(b.userIds) ? b.userIds : []).map(String).filter(Boolean);
    if (!types.length && !userIds.length) return res.status(400).json({ error: 'Choose who sees it: a role or a person.', code: 'FOLDER_AUDIENCE_REQUIRED' });
    // Check it is a real folder the service account can read, so a typo never
    // becomes a tile that fails for everyone.
    try {
      const fp = await drive.getFileFingerprint(folderId);
      if (fp.mimeType !== FOLDER_MIME) return res.status(400).json({ error: 'That link is a file, not a folder.', code: 'FOLDER_NOT_A_FOLDER' });
    } catch (e) {
      return res.status(400).json({ error: 'The app cannot open that folder. Share it with the GFC admin account first.', code: 'FOLDER_UNREACHABLE',
        detail: drive.describeDriveError ? drive.describeDriveError(e).reason : null });
    }
    const rows = await folders();
    const row = { id: uuidv4(), folderId, label, description: String(b.description || '').trim().slice(0, 300) || null,
      types, userIds, createdAt: nowIso(), createdByName: req.user.name || req.user.email };
    rows.push(row);
    await db.set(FOLDERS, rows);
    await logActivity(req.user.id, req.user.name, 'staff_portal_folder_added', 'staff_folder', row.id, { label, types, people: userIds.length });
    return res.json({ ok: true, folder: row });
  });
  router.delete('/api/my/admin/folders/:id', authenticateToken, requireAdmin, async (req, res) => {
    const rows = await folders();
    const i = rows.findIndex(x => x.id === req.params.id);
    if (i === -1) return res.status(404).json({ error: 'No such folder.', code: 'FOLDER_UNKNOWN' });
    const [gone] = rows.splice(i, 1);
    await db.set(FOLDERS, rows);
    await logActivity(req.user.id, req.user.name, 'staff_portal_folder_removed', 'staff_folder', gone.id, { label: gone.label });
    return res.json({ ok: true });
  });

  // ---- DOCUMENTS TO REVIEW OR SIGN (owner, 2026-11-09) -----------------------
  // The office sends its own PDF to one person or to everyone of a type, at any
  // time. The recipient opens it here and acknowledges or signs it alone. The
  // signed copy is stored in Drive and filed to their Documents, where they and
  // the admin team can open it. An onboarding task can carry one of these.
  const SENDS = 'staff_document_sends';
  const SIGNINGS = 'staff_document_signings';
  const DOC_MAX = (() => { try { return require('../config').STAFF_DOCUMENT_MAX_SIZE || 25 * 1024 * 1024; } catch (_) { return 25 * 1024 * 1024; } })();
  const docUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: DOC_MAX } });
  const sends = async () => (await db.get(SENDS)) || [];
  const signings = async () => (await db.get(SIGNINGS)) || [];
  const hashIp = (req) => crypto.createHash('sha256').update(`gfc-sign:${req.ip || ''}`).digest('hex').slice(0, 24);
  // ---- EVERY LINE IN THE DOCUMENT HAS AN OWNER (owner, 2026-12-02) ----------
  // "Some documents don't read all lines": the signature, name, date and
  // free-text lines inside a document are found and filled, not only the
  // record page added at the end. The offer flow started this; every document
  // the office sends and every GFC policy now goes the same way.
  const AF = require('../onboarding/agreementFields');
  const officeNamesOf = (users) => users.filter(x => x && x.role === 'admin' && x.accountStatus !== 'inactive').map(x => x.name).filter(Boolean);
  const PARTY_WORDS = { hire: 'them', office: 'GFC', send: 'filled when sent', later: 'later', skip: 'left blank', unknown: 'not placed' };
  const publicField = (f) => ({ id: f.id, page: f.page, kind: f.kind, party: f.party, label: f.label, context: f.context || '', partyLabel: PARTY_WORDS[f.party] || f.party });
  const fieldCache = new Map();
  const cached = async (key, make) => {
    if (fieldCache.has(key)) return fieldCache.get(key);
    let out; try { out = await make(); } catch (e) { console.error('[DOCS] reading the lines failed:', e.message); out = []; }
    if (fieldCache.size > 500) fieldCache.clear();
    fieldCache.set(key, out); return out;
  };
  // A sent document's lines: placed when it was sent. One sent before that is
  // read now, and only the lines plainly theirs are filled.
  const sendFields = async (s, original, me) => (Array.isArray(s.fields) ? s.fields
    : cached(`send:${s.id}:${me.userId}`, async () => (await AF.detectFields(original, { hireName: me.name, officeNames: officeNamesOf(await getUsers()) })).filter(f => f.party === 'hire')));
  // A policy's lines: it has no send step, so the signer's block is theirs, a
  // "version" line takes the policy's version, and an approval block is the
  // policy owners', never the signer's.
  const policyFields = (doc, built, me) => cached(`policy:${built.sourceSha256}:${me.userId}`, async () =>
    AF.signerOnlyPlan(await AF.detectFields(built.bytes, { hireName: me.name, officeNames: officeNamesOf(await getUsers()) }), { version: doc.version }));
  const valuesRefusal = (res, missing) => res.status(400).json({ error: `Fill in ${missing.map(m => `"${m}"`).join(' and ')} before you sign.`, code: 'FIELD_VALUES_REQUIRED', missing });
  const dateRefusal = (res, invalid) => res.status(400).json({ error: `Enter a real date for ${invalid.map(m => `"${m}"`).join(' and ')}.`, code: 'FIELD_DATE_INVALID', invalid });
  const chapterOf = async (userId) => {
    const r = ((await db.get('onboarding_records')) || []).find(x => String(x.userId) === String(userId));
    return (r && r.inputs && r.inputs.chapter) || null;
  };
  const personOf = async (u) => ({ userId: String(u.id), name: u.name || u.email, audience: audienceOf(u), chapter: await chapterOf(u.id) });
  const staffPeople = async () => {
    const recs = (await db.get('onboarding_records')) || [];
    return (await getUsers()).filter(u => audienceOf(u) && u.accountStatus !== 'inactive').map(u => {
      const r = recs.find(x => String(x.userId) === String(u.id));
      return { userId: String(u.id), name: u.name || u.email, audience: audienceOf(u), chapter: (r && r.inputs && r.inputs.chapter) || null };
    });
  };
  // An agreement with lines for GFC is not finished when they sign it: it
  // waits on GFC's countersignature (owner, 2026-12-09), so the office list
  // says so instead of reading "done".
  const sendView = (s, people, rows) => ({
    id: s.id, title: s.title, note: s.note || null, action: s.action, fileName: s.fileName, scope: s.scope,
    createdAt: s.createdAt, createdByName: s.createdByName, recipients: DS.recipients(s, people, rows),
    offer: !!s.offer, gfcSigns: (s.fields || []).some(f => f && f.party === 'office'),
    countersignedAt: s.countersignedAt || null, countersignedByName: s.countersignedByName || null
  });

  const notifier = () => (typeof deps.notify === 'function' ? deps.notify() : deps.notify) || null;
  async function emailRecipients(send, recipients, users, actor) {
    const n = notifier();
    if (!n || !n.staffDocumentSent) { console.error('[DOCS] no notifier injected: staff were NOT emailed'); return 0; }
    const links = require('../appLinks');
    const base = deps.getAppBaseUrl ? await deps.getAppBaseUrl() : '';
    let count = 0;
    for (const r of recipients) {
      const u = users.find(x => String(x.id) === String(r.userId));
      if (!u || !u.email || r.done) continue;
      const out = await n.staffDocumentSent({ user: u, title: send.title, action: send.action, sendId: send.id,
        ctaUrl: `${base}${links.documentsFor(u)}`, actorId: actor.id });
      count += (out && out.notified) || 0;
    }
    return count;
  }

  // The office: send, list (with who has and hasn't), withdraw.
  router.post('/api/my/admin/document-sends', authenticateToken, requireAdmin, docUpload.single('file'), async (req, res) => {
    const b = req.body || {};
    const title = String(b.title || '').trim().slice(0, 200);
    if (!title) return res.status(400).json({ error: 'Give the document a name.', code: 'DOC_TITLE_REQUIRED' });
    if (!DS.ACTIONS.includes(b.action)) return res.status(400).json({ error: 'Choose whether they acknowledge it or sign it.', code: 'DOC_ACTION_REQUIRED' });
    if (!req.file) return res.status(400).json({ error: 'Attach the PDF to send.', code: 'NO_FILE' });
    const type = detectFileType ? detectFileType(req.file.buffer) : null;
    if (type !== 'application/pdf' && !String(req.file.buffer.slice(0, 5)).startsWith('%PDF')) {
      return res.status(400).json({ error: 'Send a PDF, so it can be signed and filed as one document.', code: 'DOC_NOT_PDF' });
    }
    let scopeRaw = b.scope; try { if (typeof scopeRaw === 'string') scopeRaw = JSON.parse(scopeRaw); } catch (_) { scopeRaw = null; }
    const users = await getUsers();
    const chapters = Object.keys(require('../onboarding/track').CHAPTERS);
    const scope = DS.scopeFrom(scopeRaw, { staffTypes: STAFF_TYPES, chapters, userExists: (id) => users.some(u => String(u.id) === id && audienceOf(u)) });
    if (!scope) return res.status(400).json({ error: 'Choose who receives it: one staff member, or everyone of a type.', code: 'DOC_SCOPE_REQUIRED' });
    // Every line in it gets an owner before it goes (2026-12-02). One the
    // office has not placed refuses the send and is shown to them.
    let plan = b.fieldPlan; try { if (typeof plan === 'string') plan = JSON.parse(plan); } catch (_) { plan = null; }
    const one = scope.userId ? users.find(u => String(u.id) === String(scope.userId)) : null;
    let fields;
    try { fields = AF.applyPlan(await AF.detectFields(req.file.buffer, { hireName: one ? one.name : '', officeNames: officeNamesOf(users) }), plan); }
    catch (err) { return res.status(400).json({ error: 'That PDF could not be read. Save it as a PDF again and retry.', code: 'DOC_UNREADABLE' }); }
    const open = fields.filter(f => f.party === 'unknown');
    if (open.length) return res.status(400).json({ error: `This document has ${open.length} line${open.length === 1 ? '' : 's'} with no owner (page ${[...new Set(open.map(f => f.page))].join(', ')}). Say who fills ${open.length === 1 ? 'it' : 'each one'} before sending.`, code: 'DOC_FIELDS_UNASSIGNED', fields: fields.map(publicField) });
    // A date "of the document" is filled now, so the copy they sign is dated.
    let buffer = req.file.buffer;
    if (fields.some(f => f.party === 'send')) buffer = await AF.stampFields(buffer, fields, 'send', { dateLabel: AF.dateLabel() });
    const prepared = staffDocs.prepareStaffDocument({ buffer, fileName: req.file.originalname, detectFileType, maxBytes: DOC_MAX, keyPrefix: 'sent' });
    if (!prepared.ok) return res.status(prepared.status).json({ error: prepared.error, code: prepared.code });
    let stored;
    try {
      stored = await drive.uploadStaffDocumentFile('GFC Documents to Sign', 'Sent', prepared.safeName, buffer, 'application/pdf');
    } catch (err) {
      return res.status(502).json({ error: 'We could not store that document. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE',
        detail: drive.describeDriveError ? drive.describeDriveError(err).reason : null });
    }
    const row = { id: `send_${uuidv4().replace(/-/g, '').slice(0, 12)}`, title, note: String(b.note || '').trim().slice(0, 1000) || null,
      action: b.action, fileName: String(req.file.originalname || prepared.safeName).slice(0, 200), driveFileId: stored.fileId || stored.id || null,
      sha256: signedDocument.sha256(buffer), fields, scope, createdById: String(req.user.id), createdByName: req.user.name || req.user.email,
      createdAt: nowIso(), removedAt: null };
    const all = await sends(); all.push(row); await db.set(SENDS, all);
    await logActivity(req.user.id, req.user.name || req.user.email, 'document_sent', 'staff_document', row.id, { scope, action: row.action });
    const people = await staffPeople();
    const view = sendView(row, people, await signings());
    // Each person it reaches today is emailed (owner, 2026-11-13); someone
    // added to a type later sees it on their Home.
    const emailed = await emailRecipients(row, view.recipients, users, req.user);
    return res.json({ ok: true, send: view, emailed });
  });
  // The office's look at a PDF before sending it: every line found and whose
  // it would be. Writes nothing.
  router.post('/api/my/admin/document-sends/fields', authenticateToken, requireAdmin, docUpload.single('file'), async (req, res) => {
    if (!req.file || !String(req.file.buffer.slice(0, 5)).startsWith('%PDF')) return res.status(400).json({ error: 'Attach the PDF to check.', code: 'NO_FILE' });
    const users = await getUsers();
    const one = req.body && req.body.userId ? users.find(u => String(u.id) === String(req.body.userId)) : null;
    try {
      const fields = await AF.detectFields(req.file.buffer, { hireName: one ? one.name : '', officeNames: officeNamesOf(users) });
      return res.json({ fields: fields.map(publicField), summary: AF.summarize(fields) });
    } catch (err) {
      return res.status(400).json({ error: 'That PDF could not be read. Save it as a PDF again and retry.', code: 'DOC_UNREADABLE' });
    }
  });
  router.get('/api/my/admin/document-sends', authenticateToken, requireAdmin, async (req, res) => {
    const people = await staffPeople(); const rows = await signings();
    let list = (await sends()).filter(s => !s.removedAt).map(s => sendView(s, people, rows))
      // Sent to one person who is no longer on staff: nobody can do it, so it
      // is not listed (owner, 2026-12-09). The row and any signed copy stay.
      .filter(s => !(s.scope && s.scope.userId && !s.recipients.length));
    if (req.query.userId) list = list.filter(s => s.recipients.some(r => r.userId === String(req.query.userId)));
    return res.json({ sends: list, types: STAFF_TYPES.map(t => ({ id: t, label: TYPE_LABELS[t] })) });
  });
  router.delete('/api/my/admin/document-sends/:id', authenticateToken, requireAdmin, async (req, res) => {
    const all = await sends(); const s = all.find(x => x.id === req.params.id && !x.removedAt);
    if (!s) return res.status(404).json({ error: 'No such document.', code: 'DOC_UNKNOWN' });
    // Withdrawn from whoever has not done it yet; signed copies stay filed.
    Object.assign(s, { removedAt: nowIso(), removedByName: req.user.name || req.user.email });
    await db.set(SENDS, all);
    await logActivity(req.user.id, req.user.name || req.user.email, 'document_withdrawn', 'staff_document', s.id, {});
    return res.json({ ok: true });
  });

  // The recipient: what is waiting on them, open it, acknowledge or sign it.
  router.get('/api/my/document-sends', authenticateToken, requireStaff, async (req, res) => {
    const out = DS.forPerson(await sends(), await signings(), await personOf(req.user));
    // The policies they sign or acknowledge sit in the same list (owner,
    // 2026-11-15), so Home, the menu count and Waiting on You all see them.
    const pol = await policyStateFor(req.user);
    pol.list.forEach(p => {
      const row = policyRow(p);
      (p.done ? out.done : out.waiting).push(row);
    });
    return res.json(out);
  });
  // The original, for a recipient or the admin team. Through the app, audited.
  router.get('/api/my/document-sends/:id/file', authenticateToken, requireStaff, async (req, res) => {
    const s = (await sends()).find(x => x.id === req.params.id);
    if (!s || (!isAdminTeam(req.user) && !DS.reaches(s, await personOf(req.user)))) return res.status(404).json({ error: 'No such document.', code: 'DOC_UNKNOWN' });
    try {
      const buf = await drive.downloadFileBuffer(s.driveFileId);
      await logActivity(req.user.id, req.user.name || req.user.email, 'document_opened', 'staff_document', s.id, {});
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', contentDisposition('inline', s.fileName || 'document.pdf'));
      return res.send(buf);
    } catch (err) {
      return res.status(502).json({ error: 'That document could not be opened just now.', code: 'FILE_STORAGE_UNAVAILABLE' });
    }
  });
  // The lines they type themselves ("Training completed on"), for the signing screen.
  router.get('/api/my/document-sends/:id/fields', authenticateToken, requireStaff, async (req, res) => {
    const s = (await sends()).find(x => x.id === req.params.id);
    const me = await personOf(req.user);
    if (!s || !DS.reaches(s, me)) return res.status(404).json({ error: 'No such document.', code: 'DOC_UNKNOWN' });
    let original = null;
    if (!Array.isArray(s.fields)) { try { original = await drive.downloadFileBuffer(s.driveFileId); } catch (err) { return res.json({ inputs: [] }); } }
    const fields = await sendFields(s, original, me);
    return res.json({ inputs: s.action === 'sign' ? AF.signerInputs(fields) : [], lines: fields.filter(f => f.party === 'hire').length });
  });
  // The page their signing will add, drawn now and marked PREVIEW (owner,
  // 2026-11-15: sign the way the tax forms are signed, the document beside
  // the fields). Same gate and the same builder as the real signing, so the
  // preview cannot show something the signed copy will not. Writes nothing.
  router.post('/api/my/document-sends/:id/preview', authenticateToken, requireStaff, async (req, res) => {
    const s = (await sends()).find(x => x.id === req.params.id);
    const me = await personOf(req.user);
    if (!s || !DS.reaches(s, me)) return res.status(404).json({ error: 'No such document.', code: 'DOC_UNKNOWN' });
    if (DS.signingFor(await signings(), s.id, me.userId)) return res.status(409).json({ error: s.action === 'sign' ? 'You have already signed this document.' : 'You have already acknowledged this document.', code: 'DOC_ALREADY_DONE' });
    const b = req.body || {};
    const printedName = String(b.printedName || '').trim().slice(0, 160);
    let sig = String(b.signaturePng || '');
    // A preview takes whatever has been drawn so far, or nothing yet.
    if (s.action !== 'sign' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig) || sig.length > 400000) sig = null;
    let original;
    try { original = await drive.downloadFileBuffer(s.driveFileId); } catch (err) {
      return res.status(502).json({ error: 'That document could not be opened just now.', code: 'FILE_STORAGE_UNAVAILABLE' });
    }
    if (s.sha256 && signedDocument.sha256(original) !== s.sha256) return res.status(409).json({ error: 'This document changed after it was sent. Ask the office to send it again.', code: 'DOC_CHANGED' });
    try {
      const fields = await sendFields(s, original, me);
      const built = await signedDocument.buildSignedCopy(original, { action: s.action, title: s.title, printedName, email: req.user.email, signaturePng: sig, preview: true,
        fields, fieldValues: AF.cleanValues(fields, b.fieldValues).values });
      res.setHeader('Content-Type', 'application/pdf');
      // The pages the preview changes: their lines inside the document, then the record page.
      res.setHeader('X-Filled-Pages', (built.filledPages || []).concat([built.recordPage]).filter(Boolean).join(','));
      res.setHeader('Cache-Control', 'no-store');
      return res.send(built.bytes);
    } catch (err) {
      return res.status(500).json({ error: 'The preview could not be drawn.', code: 'PREVIEW_FAILED' });
    }
  });
  router.post('/api/my/document-sends/:id/sign', authenticateToken, requireStaff, async (req, res) => {
    const s = (await sends()).find(x => x.id === req.params.id);
    const me = await personOf(req.user);
    if (!s || !DS.reaches(s, me)) return res.status(404).json({ error: 'No such document.', code: 'DOC_UNKNOWN' });
    const rows = await signings();
    if (DS.signingFor(rows, s.id, me.userId)) return res.status(409).json({ error: s.action === 'sign' ? 'You have already signed this document.' : 'You have already acknowledged this document.', code: 'DOC_ALREADY_DONE' });
    const b = req.body || {};
    const printedName = String(b.printedName || '').trim().slice(0, 160);
    if (!printedName) return res.status(400).json({ error: 'Type your full name.', code: 'NAME_REQUIRED' });
    if (s.action === 'acknowledge' && b.acknowledged !== true) return res.status(400).json({ error: 'Tick the box to confirm you have read it.', code: 'ACK_REQUIRED' });
    const sig = String(b.signaturePng || '');
    if (s.action === 'sign') {
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig)) return res.status(400).json({ error: 'Please sign in the box.', code: 'SIGNATURE_REQUIRED' });
      if (sig.length > 400000) return res.status(413).json({ error: 'That signature is too large to store.', code: 'SIGNATURE_TOO_LARGE' });
    }
    let original;
    try { original = await drive.downloadFileBuffer(s.driveFileId); } catch (err) {
      return res.status(502).json({ error: 'That document could not be opened just now. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE' });
    }
    // The document they were shown must be the one the office sent.
    if (s.sha256 && signedDocument.sha256(original) !== s.sha256) return res.status(409).json({ error: 'This document changed after it was sent. Ask the office to send it again.', code: 'DOC_CHANGED' });
    const fields = await sendFields(s, original, me);
    const typed = AF.cleanValues(fields, b.fieldValues);
    if (s.action === 'sign' && typed.missing.length) return valuesRefusal(res, typed.missing);
    if (s.action === 'sign' && typed.invalid.length) return dateRefusal(res, typed.invalid);
    const signedAt = nowIso();
    const ipHash = hashIp(req);
    const built = await signedDocument.buildSignedCopy(original, {
      action: s.action, title: s.title, printedName, email: req.user.email, signedAt, ipHash, fieldValues: typed.values,
      signedAtLabel: new Date(signedAt).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'long', timeStyle: 'short' }) + ' Eastern',
      signaturePng: s.action === 'sign' ? sig : null,
      // Their own lines inside the document (owner, 2026-12-02).
      fields
    });
    const fileName = `${s.title} - ${s.action === 'sign' ? 'signed' : 'acknowledged'} ${signedAt.slice(0, 10)}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
    let stored;
    try {
      // Stored in Drive with their other staff paperwork.
      stored = await drive.uploadStaffDocumentFile(staffFolders.folderForChapter(me.chapter || 'C'), staffFolders.personFolderName(me.name, me.userId), fileName, built.bytes, 'application/pdf');
    } catch (err) {
      return res.status(502).json({ error: 'We could not file your signed copy. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE' });
    }
    // Filed to their Documents: they and the admin team see it there.
    const documentId = `cgdoc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const docs = (await db.get('caregiver_documents')) || [];
    docs.push(staffDocs.buildStaffDocumentRow({
      // A caregiver's signed offer is filed as their offer letter, so the
      // welcome packet's offer letter item reads as done (owner, 2026-11-19).
      id: documentId, ownerId: me.userId, ownerName: me.name, kind: (s.offer && me.audience === 'caregiver') ? 'offer_letter' : 'signed_document', fileName, storedName: fileName,
      mime: 'application/pdf', sizeBytes: built.bytes.length, driveFileId: stored.fileId || stored.id || null, driveUrl: null,
      note: `${s.action === 'sign' ? 'Signed' : 'Acknowledged'}: ${s.title}`, status: 'accepted',
      uploadedById: req.user.id, uploadedByName: printedName, uploadedByOffice: false,
      // The lines GFC still signs travel with the copy, for the countersignature.
      extra: Object.assign({ document_send_id: s.id }, fields.some(f => f.party === 'office') && !s.offer ? { signing_fields: fields } : {})
    }));
    await db.set('caregiver_documents', docs);
    rows.push({ id: uuidv4(), sendId: s.id, userId: me.userId, action: s.action, printedName, signedAt, ipHash, documentId, originalSha256: built.originalSha256 });
    await db.set(SIGNINGS, rows);
    // A pay form signed here (2026-12-04) is filed as that form, so the
    // office sees Use For → Mark On File on it. Signing it here does not put
    // it on file in payroll. Read after the answer; a failed read changes nothing.
    if (s.action === 'sign') {
      const signedBytes = built.bytes;
      setImmediate(async () => {
        try {
          const all = (await db.get('caregiver_documents')) || [];
          const row = await payFormGuard.refileIfPayForm({ rows: all, docId: documentId, bytes: signedBytes, mimeType: 'application/pdf',
            textOf: deps.staffDocTextOf || staffDocMatch.textOf, aiRead: null, at: nowIso() });
          if (row) {
            await db.set('caregiver_documents', all);
            await logActivity(req.user.id, req.user.name || req.user.email, 'signed_document_is_pay_form', 'caregiver_document', documentId, { form: row.kind });
          }
        } catch (e) { console.error('Signed document pay-form read (non-fatal):', e.message); }
      });
    }
    // An onboarding task that carries this document is done when it is.
    await completeOnboardingTasks(s, me, req.user, signedAt, documentId);
    await logActivity(req.user.id, req.user.name || req.user.email, s.action === 'sign' ? 'document_signed' : 'document_acknowledged', 'staff_document', s.id, { documentId });
    // Their offer letter (owner, 2026-11-19): signing it opens the rest of the
    // app and tells the office. `next` is where they go now.
    let next = null;
    try { next = await require('./staffOffers').settleOfferOnSign(deps, { userId: me.userId, sendId: s.id, actorId: req.user.id }); }
    catch (e) { console.error('[OFFER] settling the offer failed:', e.message); }
    return res.json({ ok: true, documentId, next });
  });

  // ---- POLICIES TO SIGN OR ACKNOWLEDGE (owner, 2026-11-15) -------------------
  // "Documents like offer letters that need to be signed should be shared with
  // staff for signing, versus documents that need to be acknowledged. The Code
  // of Conduct needs to be signed by all staff." Each policy declares sign or
  // acknowledge once (chapterC ACKNOWLEDGMENTS), and is opened on the same
  // signing screen as a document the office sends: the policy on the left, the
  // tick box, name and (to sign) signature on the right, the page their
  // signing adds as a preview. The copy files to their Documents and records
  // the acknowledgment on every onboarding item that asks for it.
  const POLICY_SIGNINGS = 'staff_policy_signings';
  const policySignings = async () => (await db.get(POLICY_SIGNINGS)) || [];
  const PS = require('../onboarding/policySigning');
  const policyPdf = require('../onboarding/policyPdf');
  // `pre` lets the office view pass rows it already loaded for everyone.
  async function policyStateFor(u, pre) {
    const T = require('../onboarding/track');
    const recs = (pre && pre.recs) || (await db.get('onboarding_records')) || [];
    const rec = recs.find(r => String(r.userId) === String(u.id)) || null;
    const users = (pre && pre.users) || await getUsers();
    const fresh = users.find(x => String(x.id) === String(u.id)) || u;
    const base = rec && rec.inputs ? rec.inputs : T.normalizeInputs({ chapter: require('./onboarding').defaultChapterFor(fresh) });
    // A 1099 contractor is read from the account, as the onboarding track does.
    const inputs = Object.assign({}, base, { contractor: fresh.employmentType === '1099' });
    const list = PS.forPerson({ inputs, signings: (pre && pre.signings) || await policySignings(), record: rec, userId: String(u.id) });
    return { rec, recs, inputs, list };
  }
  const policyRow = (p) => ({
    id: `policy:${p.policyId}`, kind: 'policy', policyId: p.policyId, title: p.title, version: p.version,
    action: p.action,
    fileName: `${p.title}.pdf`, sentAt: null, sentByName: null,
    note: p.needsSignature ? `You acknowledged this${p.previousAt ? ` on ${new Date(p.previousAt).toLocaleDateString('en-US', { timeZone: 'America/New_York' })}` : ''}. It now has to be signed.` : null,
    needsSignature: p.needsSignature,
    done: p.done, doneAt: p.doneAt, documentId: p.documentId
  });
  // The policy this person owes, or a refusal.
  async function owedPolicy(req, res) {
    const pol = await policyStateFor(req.user);
    const p = pol.list.find(x => x.policyId === req.params.policyId);
    if (!p) { res.status(404).json({ error: 'That policy is not one of yours.', code: 'POLICY_UNKNOWN' }); return null; }
    return { pol, p, doc: PS.docById(p.policyId) };
  }
  // The policy drawn as a PDF from its file(s) in Policies / Current.
  async function policyPdfFor(doc) {
    const parts = [];
    for (const id of doc.driveFileIds) parts.push({ name: id, buf: await drive.downloadFileBuffer(id) });
    return policyPdf.buildPolicyPdf({ title: doc.title, version: doc.version, parts });
  }
  const policyUnavailable = (res) => res.status(502).json({ error: 'That policy could not be opened just now. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE' });

  // The office: each policy, and where every person who owes it stands
  // (owner, 2026-11-16: who has re-signed the Code of Conduct). With
  // ?userId, one person's policies, for their Staff Record.
  // ---- GFC'S COUNTERSIGNATURE ON ANY SIGNED DOCUMENT (owner, 2026-12-02) ----
  // A document with lines for GFC (a supervisor's block on the Field
  // Addendum, the company's block on an agreement the office sent) waits here
  // after the person signs. The person named on GFC's lines signs them;
  // where nobody is named, anyone on the admin team does. The fully executed
  // copy files beside theirs. An offer's agreements are listed separately
  // (offersOwed below) and signed through the offer's own route, which also
  // tracks the offer.
  const countersignOwed = async (filterUserId) => {
    const docsAll = (await db.get('caregiver_documents')) || [];
    const sendsAll = await sends();
    const users = await getUsers();
    const out = [];
    for (const row of docsAll) {
      if (row.removed_at || row.countersigned_at || !Array.isArray(row.signing_fields)) continue;
      if (filterUserId && String(row.caregiver_id) !== String(filterUserId)) continue;
      const office = row.signing_fields.filter(f => f.party === 'office');
      if (!office.length) continue;
      const send = row.document_send_id ? sendsAll.find(x => x.id === row.document_send_id) : null;
      if (send && send.offer) continue;
      const owner = users.find(u => String(u.id) === String(row.caregiver_id));
      const named = [...new Set(office.map(f => f.context).filter(Boolean))];
      out.push({ documentId: row.id, userId: String(row.caregiver_id), name: (owner && owner.name) || row.caregiver_name || '',
        title: send ? send.title : String(row.note || row.file_name || '').replace(/^(Signed|Acknowledged):\s*/, ''),
        signedAt: row.uploaded_at, lines: office.length, signer: named[0] || null });
    }
    return out;
  };
  // Offers whose agreements are all signed and still wait on GFC (owner,
  // 2026-12-09: "I dont have option to countersign here"). One
  // countersignature covers every agreement in the offer, through the same
  // route the offer card uses, so the two places cannot disagree.
  const SO = require('../staffOffers');
  const offersOwed = async (filterUserId) => {
    const sendsAll = await sends();
    const out = [];
    for (const u of await getUsers()) {
      if (!u.offer || u.accountStatus === 'inactive') continue;
      if (filterUserId && String(u.id) !== String(filterUserId)) continue;
      if (!SO.allSigned(u.offer)) continue;
      const todo = SO.docsOf(u.offer).filter(d => !d.countersignedAt)
        .map(d => sendsAll.find(x => x.id === d.sendId)).filter(x => x && (x.fields || []).some(f => f.party === 'office'));
      if (!todo.length) continue;
      const named = [...new Set(todo.flatMap(x => x.fields.filter(f => f.party === 'office' && f.context).map(f => f.context)))];
      out.push({ userId: String(u.id), name: u.name || u.email, signedAt: u.offer.signedAt || null,
        documents: todo.map(x => x.title), signer: named[0] || null });
    }
    return out;
  };
  router.get('/api/my/admin/countersign', authenticateToken, requireAdmin, async (req, res) => {
    const who = req.query.userId ? String(req.query.userId) : null;
    return res.json({ documents: await countersignOwed(who), offers: await offersOwed(who) });
  });
  router.post('/api/my/admin/documents/:documentId/countersign', authenticateToken, requireAdmin, async (req, res) => {
    const b = req.body || {};
    const printedName = String(b.printedName || '').trim().slice(0, 160);
    const sig = String(b.signaturePng || '');
    if (!printedName) return res.status(400).json({ error: 'Type your full name.', code: 'NAME_REQUIRED' });
    if (b.acknowledged !== true) return res.status(400).json({ error: 'Tick the box to confirm you reviewed it.', code: 'ACK_REQUIRED' });
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig)) return res.status(400).json({ error: 'Please sign in the box.', code: 'SIGNATURE_REQUIRED' });
    if (sig.length > 400000) return res.status(413).json({ error: 'That signature is too large to store.', code: 'SIGNATURE_TOO_LARGE' });
    const owed = (await countersignOwed(null)).find(x => x.documentId === req.params.documentId);
    if (!owed) return res.status(404).json({ error: 'That document has nothing for GFC to sign, or it is already countersigned.', code: 'COUNTERSIGN_NONE' });
    if (String(owed.userId) === String(req.user.id)) return res.status(403).json({ error: 'Someone else on the admin team countersigns your own documents.', code: 'COUNTERSIGN_SELF' });
    if (owed.signer && !AF.mentions(owed.signer, req.user.name || '')) return res.status(403).json({ error: `GFC's lines on this document are for ${owed.signer}. Only they can countersign it.`, code: 'COUNTERSIGN_NOT_SIGNATORY' });
    const docsAll = (await db.get('caregiver_documents')) || [];
    const row = docsAll.find(r => r.id === owed.documentId);
    const fileId = row && (row.drive_file_id || row.driveFileId);
    if (!fileId) return res.status(409).json({ error: 'Their signed copy could not be found.', code: 'SIGNED_COPY_MISSING' });
    let signedPdf;
    try { signedPdf = await drive.downloadFileBuffer(fileId); } catch (err) { return res.status(502).json({ error: 'Their signed copy could not be opened just now. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE' }); }
    const signedAt = nowIso();
    const built = await signedDocument.buildCountersignedCopy(signedPdf, { fields: row.signing_fields, printedName, signaturePng: sig, signedAt,
      signedAtLabel: new Date(signedAt).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'long', timeStyle: 'short' }) + ' Eastern',
      email: req.user.email, ipHash: hashIp(req), title: String(b.title || '').trim().slice(0, 120), documentTitle: owed.title });
    const fileName = `${owed.title} - fully executed ${signedAt.slice(0, 10)}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
    const chapter = (await chapterOf(owed.userId)) || 'C';
    let stored;
    try { stored = await drive.uploadStaffDocumentFile(staffFolders.folderForChapter(chapter), staffFolders.personFolderName(owed.name, owed.userId), fileName, built.bytes, 'application/pdf'); }
    catch (err) { return res.status(502).json({ error: 'We could not file the executed copy. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE' }); }
    const documentId = `cgdoc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    docsAll.push(staffDocs.buildStaffDocumentRow({
      id: documentId, ownerId: owed.userId, ownerName: owed.name, kind: 'signed_document', fileName, storedName: fileName,
      mime: 'application/pdf', sizeBytes: built.bytes.length, driveFileId: stored.fileId || stored.id || null, driveUrl: null,
      note: `Fully executed: ${owed.title}`, status: 'accepted',
      uploadedById: req.user.id, uploadedByName: printedName, uploadedByOffice: true,
      extra: { countersigned: true, countersigns_document_id: row.id }
    }));
    Object.assign(row, { countersigned_at: signedAt, countersigned_by_id: String(req.user.id), countersigned_by_name: printedName, executed_document_id: documentId });
    await db.set('caregiver_documents', docsAll);
    await logActivity(req.user.id, req.user.name || req.user.email, 'document_countersigned', 'staff_document', row.id, { executedDocumentId: documentId });
    return res.json({ ok: true, documentId });
  });

  router.get('/api/my/admin/policy-signatures', authenticateToken, requireAdmin, async (req, res) => {
    const users = await getUsers();
    const pre = { users, recs: (await db.get('onboarding_records')) || [], signings: await policySignings() };
    let staff = users.filter(u => audienceOf(u) && u.accountStatus !== 'inactive');
    if (req.query.userId) staff = staff.filter(u => String(u.id) === String(req.query.userId));
    const byPolicy = new Map();
    for (const u of staff) {
      for (const p of (await policyStateFor(u, pre)).list) {
        if (!byPolicy.has(p.policyId)) byPolicy.set(p.policyId, { policyId: p.policyId, title: p.title, version: p.version, action: p.action, people: [] });
        byPolicy.get(p.policyId).people.push({ userId: String(u.id), name: u.name || u.email, done: p.done, doneAt: p.doneAt,
          documentId: p.documentId, method: p.method, needsSignature: p.needsSignature });
      }
    }
    return res.json({ policies: Array.from(byPolicy.values()) });
  });
  // The office opens the policy itself from a person's onboarding task
  // (owner, 2026-12-08), the same PDF they sign.
  router.get('/api/my/admin/policy-docs/:policyId/file', authenticateToken, async (req, res) => {
    // Whoever works onboarding (admins, and anyone with the onboarding module).
    if (!(isAdminTeam(req.user) || accountTypes.hasModule(req.user, 'onboarding'))) return res.status(403).json({ error: 'Office access required.', code: 'OFFICE_ONLY' });
    const doc = PS.docById(req.params.policyId);
    if (!doc || !(doc.driveFileIds || []).length) return res.status(404).json({ error: 'That policy has no file to open.', code: 'POLICY_UNKNOWN' });
    let built; try { built = await policyPdfFor(doc); } catch (err) { return policyUnavailable(res); }
    await logActivity(req.user.id, req.user.name || req.user.email, 'policy_opened', 'staff_policy', doc.id, { office: true });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition('inline', `${doc.title}.pdf`));
    return res.send(built.bytes);
  });
  router.get('/api/my/policy-docs/:policyId/file', authenticateToken, requireStaff, async (req, res) => {
    const o = await owedPolicy(req, res); if (!o) return;
    let built; try { built = await policyPdfFor(o.doc); } catch (err) { return policyUnavailable(res); }
    await logActivity(req.user.id, req.user.name || req.user.email, 'policy_opened', 'staff_policy', o.doc.id, {});
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', contentDisposition('inline', `${o.doc.title}.pdf`));
    return res.send(built.bytes);
  });
  router.get('/api/my/policy-docs/:policyId/fields', authenticateToken, requireStaff, async (req, res) => {
    const o = await owedPolicy(req, res); if (!o) return;
    let built; try { built = await policyPdfFor(o.doc); } catch (err) { return res.json({ inputs: [] }); }
    const fields = await policyFields(o.doc, built, await personOf(req.user));
    return res.json({ inputs: o.p.action === 'sign' ? AF.signerInputs(fields) : [], lines: fields.filter(f => f.party === 'hire').length });
  });
  // The page their signing adds, marked PREVIEW. Writes nothing.
  router.post('/api/my/policy-docs/:policyId/preview', authenticateToken, requireStaff, async (req, res) => {
    const o = await owedPolicy(req, res); if (!o) return;
    if (o.p.done) return res.status(409).json({ error: o.p.action === 'sign' ? 'You have already signed this.' : 'You have already acknowledged this.', code: 'DOC_ALREADY_DONE' });
    const b = req.body || {};
    let sig = String(b.signaturePng || '');
    if (o.p.action !== 'sign' || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig) || sig.length > 400000) sig = null;
    let built; try { built = await policyPdfFor(o.doc); } catch (err) { return policyUnavailable(res); }
    try {
      const fields = await policyFields(o.doc, built, await personOf(req.user));
      const copy = await signedDocument.buildSignedCopy(built.bytes, { action: o.p.action, title: `${o.doc.title}, version ${o.doc.version}`,
        printedName: String(b.printedName || '').trim().slice(0, 160), email: req.user.email, signaturePng: sig, preview: true,
        fields, fieldValues: AF.cleanValues(fields, b.fieldValues).values });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('X-Filled-Pages', (copy.filledPages || []).concat([copy.recordPage]).filter(Boolean).join(','));
      res.setHeader('Cache-Control', 'no-store');
      return res.send(copy.bytes);
    } catch (err) {
      return res.status(500).json({ error: 'The preview could not be drawn.', code: 'PREVIEW_FAILED' });
    }
  });
  router.post('/api/my/policy-docs/:policyId/sign', authenticateToken, requireStaff, async (req, res) => {
    const o = await owedPolicy(req, res); if (!o) return;
    const { p, doc } = o;
    if (p.done) return res.status(409).json({ error: p.action === 'sign' ? 'You have already signed this.' : 'You have already acknowledged this.', code: 'DOC_ALREADY_DONE' });
    const b = req.body || {};
    const printedName = String(b.printedName || '').trim().slice(0, 160);
    if (!printedName) return res.status(400).json({ error: 'Type your full name.', code: 'NAME_REQUIRED' });
    if (b.acknowledged !== true) return res.status(400).json({ error: 'Tick the box to confirm you have read it.', code: 'ACK_REQUIRED' });
    const sig = String(b.signaturePng || '');
    if (p.action === 'sign') {
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig)) return res.status(400).json({ error: 'Please sign in the box.', code: 'SIGNATURE_REQUIRED' });
      if (sig.length > 400000) return res.status(413).json({ error: 'That signature is too large to store.', code: 'SIGNATURE_TOO_LARGE' });
    }
    let built; try { built = await policyPdfFor(doc); } catch (err) { return policyUnavailable(res); }
    const fields = await policyFields(doc, built, await personOf(req.user));
    const typed = AF.cleanValues(fields, b.fieldValues);
    if (p.action === 'sign' && typed.missing.length) return valuesRefusal(res, typed.missing);
    if (p.action === 'sign' && typed.invalid.length) return dateRefusal(res, typed.invalid);
    const signedAt = nowIso();
    const ipHash = hashIp(req);
    const copy = await signedDocument.buildSignedCopy(built.bytes, {
      action: p.action, title: `${doc.title}, version ${doc.version}`, printedName, email: req.user.email, signedAt, ipHash,
      fields, fieldValues: typed.values,
      signedAtLabel: new Date(signedAt).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'long', timeStyle: 'short' }) + ' Eastern',
      signaturePng: p.action === 'sign' ? sig : null
    });
    const me = await personOf(req.user);
    const fileName = `${doc.title} v${doc.version} - ${p.action === 'sign' ? 'signed' : 'acknowledged'} ${signedAt.slice(0, 10)}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
    let stored;
    try {
      stored = await drive.uploadStaffDocumentFile(staffFolders.folderForChapter(o.pol.inputs.chapter || me.chapter || 'C'), staffFolders.personFolderName(me.name, me.userId), fileName, copy.bytes, 'application/pdf');
    } catch (err) {
      return res.status(502).json({ error: 'We could not file your signed copy. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE' });
    }
    const documentId = `cgdoc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const docs = (await db.get('caregiver_documents')) || [];
    docs.push(staffDocs.buildStaffDocumentRow({
      id: documentId, ownerId: me.userId, ownerName: me.name, kind: 'signed_document', fileName, storedName: fileName,
      mime: 'application/pdf', sizeBytes: copy.bytes.length, driveFileId: stored.fileId || stored.id || null, driveUrl: null,
      note: `${p.action === 'sign' ? 'Signed' : 'Acknowledged'}: ${doc.title}, version ${doc.version}`, status: 'accepted',
      uploadedById: req.user.id, uploadedByName: printedName, uploadedByOffice: false,
      extra: Object.assign({ policy_id: doc.id, policy_version: doc.version }, fields.some(f => f.party === 'office') ? { signing_fields: fields } : {})
    }));
    await db.set('caregiver_documents', docs);
    const method = p.action === 'sign' ? 'signed' : 'acknowledged';
    const rows = await policySignings();
    rows.push({ id: uuidv4(), userId: me.userId, policyId: doc.id, version: doc.version, action: p.action, method,
      printedName, signedAt, ipHash, documentId, sourceSha256: built.sourceSha256 });
    await db.set(POLICY_SIGNINGS, rows);
    // Every onboarding item that asks for this policy records it.
    if (o.pol.rec) {
      const T = require('../onboarding/track');
      const rec = o.pol.recs.find(r => String(r.userId) === me.userId);
      rec.items = rec.items || {};
      for (const item of T.composeChecklist(rec.inputs)) {
        if (!(item.acknowledges || []).includes(doc.id)) continue;
        try {
          rec.items[item.id] = Object.assign(rec.items[item.id] || {}, T.recordAcknowledgment(item, rec.items[item.id], doc.id, doc.version,
            { id: req.user.id, name: req.user.name || req.user.email, isOffice: false }, signedAt, { method, documentId }));
        } catch (_) { /* the signing stands; the item can be recorded by hand */ }
      }
      rec.updatedAt = nowIso();
      await db.set('onboarding_records', o.pol.recs);
    }
    await logActivity(req.user.id, req.user.name || req.user.email, p.action === 'sign' ? 'policy_signed' : 'policy_acknowledged', 'staff_policy', doc.id, { version: doc.version, documentId });
    return res.json({ ok: true, documentId });
  });

  async function completeOnboardingTasks(send, me, user, at, documentId) {
    const tasks = ((await db.get('onboarding_custom_tasks')) || []).filter(t => !t.removedAt && t.documentSendId === send.id);
    const recs = (await db.get('onboarding_records')) || [];
    const rec = recs.find(r => String(r.userId) === me.userId);
    if (!rec) return;
    const T = require('../onboarding/track');
    rec.items = rec.items || {};
    // Any of her own items this document was attached to (2026-11-10): her
    // first step is done, and the signed copy sits on the item.
    // An item can carry more than one document (2026-12-02: the offer letter
    // and the employment agreement): each signed copy files to it, and her
    // step is done when the last of them is signed.
    let signedIds = null;
    for (const [itemId, st] of Object.entries(rec.items)) {
      if (!st || !st.document) continue;
      const onItem = [st.document].concat(st.alsoDocuments || []);
      if (!onItem.some(d => d.sendId === send.id)) continue;
      const def = T.findItem(itemId);
      if (!def) continue;
      st.files = (st.files || []).concat([{ id: uuidv4(), name: `${send.title} (${send.action === 'sign' ? 'signed' : 'acknowledged'})`,
        documentId, uploadedAt: at, uploadedById: user.id, uploadedByName: user.name || user.email, filedBy: 'SELF' }]);
      const idx = def.steps.findIndex(s => s.actor === 'NEW_HIRE');
      if (idx < 0 || (st.steps && st.steps[idx])) continue;
      if (onItem.length > 1) {
        if (!signedIds) signedIds = new Set(((await db.get(SIGNINGS)) || []).filter(r => String(r.userId) === String(me.userId)).map(r => r.sendId).concat([send.id]));
        if (!onItem.every(d => signedIds.has(d.sendId))) continue;
      }
      try {
        Object.assign(st, T.recordStep(def, st, idx, { id: user.id, name: user.name || user.email, isOffice: false }, {}, at, { viaDocument: true }));
      } catch (_) { /* the signing stands; the step can be recorded by hand */ }
    }
    if (!tasks.length) { rec.updatedAt = nowIso(); await db.set('onboarding_records', recs); return; }
    const mine = T.customItemsFor(tasks, rec.inputs, rec.userId);
    for (const item of mine) {
      const st = rec.items[item.id] || {};
      if (st.steps && st.steps[0]) continue;
      try {
        rec.items[item.id] = Object.assign(st, T.recordStep(item, st, 0, { id: user.id, name: user.name || user.email, isOffice: false }, {}, at, { viaDocument: true }));
        rec.items[item.id].files = (rec.items[item.id].files || []).concat([{ id: uuidv4(), name: `${send.title} (${send.action === 'sign' ? 'signed' : 'acknowledged'})`,
          documentId, uploadedAt: at, uploadedById: user.id, uploadedByName: user.name || user.email, filedBy: 'SELF' }]);
      } catch (_) { /* the signing stands; the task can be recorded by hand */ }
    }
    rec.updatedAt = nowIso();
    await db.set('onboarding_records', recs);
  }

  return router;
};

module.exports.canSee = canSee;
module.exports.validateStub = validateStub;
module.exports.policiesFor = policiesFor;
module.exports.roleFolderFor = roleFolderFor;
module.exports.folderIdFrom = folderIdFrom;
module.exports.STAFF_TYPES = STAFF_TYPES;
module.exports.audienceOf = audienceOf;
