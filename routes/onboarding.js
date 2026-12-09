// ============================================================================
// STAFF ONBOARDING ROUTES — the wizard she works through and the office's
// command center, over the Playbook v3.0 catalog (onboarding/)
// ============================================================================
// TWO DOORS, ONE STORE. `/me` is hers and resolves her FROM THE SESSION; no
// `/me` route takes a userId, so nobody reads or writes another person's
// onboarding through it. `/admin` is the office's and names the person.
//
// COLLABORATIVE (owner, 2026-11-08). She completes her own steps; the office
// completes or verifies the rest, and may complete any step, filing hers on
// her behalf. The rules live in onboarding/track.js; this file only loads the
// record, calls them and saves.
//
// Replaces #260's /api/clinician-onboarding routes. #260's records are read,
// never written, and shown as evidence (onboarding/legacy260.js).
// ============================================================================

'use strict';

const express = require('express');
const deactivated = require('../deactivated');   // deactivated people are hidden (owner, 2026-12-03)
const multer = require('multer');
const packetSync = require('../onboarding/packetSync');
const T = require('../onboarding/track');
const RN = require('../onboarding/renewals');
const accountTypes = require('../accountTypes');
const practiceTime = require('../public/gfc-time');  // Georgia's clock, never the container's
const links = require('../appLinks');            // the ONE place that answers "where does this person go?"
const N = require('../onboarding/notices');      // who is told, when, and what goes in one envelope
const payFormGuard = require('../payFormGuard');  // a pay form arriving outside Pay Setup (2026-12-04)
const staffDocMatch = require('../staffDocMatch');

// Who is onboarded on which chapter. Clinicians on C; the admin team on F;
// the liaison on G, which carries F's screening and paperwork (owner, 2026-11-08). The office can change it in Setup.
const ONBOARDED_TYPES = Object.freeze(['admin', 'manager', 'coordinator', 'billing', 'provider', 'rn', 'lcsw', 'lmsw', 'liaison', 'caregiver']);
const defaultChapterFor = (u) => {
  const t = accountTypes.accountTypeOf(u);
  if (t === 'rn') return 'B';   // the registered nurse chapter (owner, 2026-11-08)
  if (t === 'liaison') return 'G';
  // Caregivers: Chapter A, read through their welcome packet.
  if (t === 'caregiver') return 'A';
  // A contracted NP or PA (1099) is Chapter D, never C: running a contractor
  // through the employee chapter is what D.2 warns converts the classification.
  // A physician (MD or DO) is the delegating physician: Reference R1, Georgia.
  if (t === 'provider' && u && ['MD', 'DO'].includes(u.prescriberCredential)) return 'R1';
  if (t === 'provider' && u && u.employmentType === '1099') return 'D';
  // Employed AND contracted: the full W-2 chapter plus the exam contract (E).
  if (t === 'provider' && u && u.employmentType === 'HYBRID') return 'E';
  return (['provider', 'lcsw', 'lmsw'].includes(t) || (u && u.hasClinicalAccess && !u.isManager)) ? 'C' : 'F';
};
const CHAPTER_CHOICES = Object.freeze([
  { id: 'A', label: 'Caregiver, employed (companion, PCA or licensed nursing)' },
  { id: 'B', label: 'Registered nurse, employed (private home care)' },
  { id: 'C', label: 'Clinician (NP, MD, PA), employed' },
  { id: 'D', label: 'Clinician (NP, PA), contracted only (1099)' },
  { id: 'E', label: 'Clinician, hybrid: employed (W-2) and contracted for exams (1099)' },
  { id: 'F', label: 'Admin team and non-clinical staff (office, clinical operations, care coordination)' },
  { id: 'G', label: 'Community Care Liaison (remote business development)' },
  { id: 'H', label: 'Student or extern on an educational placement (unpaid)' },
  { id: 'R1', label: 'Supervising (delegating) physician, Georgia' }
]);
const C = require('../onboarding/chapterC');
const wpRepo = require('../welcomePacketRepository');
const welcomePacketPdf = require('../welcomePacketPdf');
const attestations = require('../caregiverAttestations');
const CC = require('../onboarding/caregiverCourses');
const { MODULES, findModule: findCatalogModule } = require('../onboarding/modules');
const LT = require('../onboarding/libraryTrainings');
const LC = require('../onboarding/libraryCatalog');
const VF = require('../onboarding/versionFlags');
const P = require('../onboarding/sourceParsers');
const { driveViewUrl } = require('../onboarding/sources');
const staffFolders = require('../onboarding/staffFolders');
const { createSourceLoader } = require('../onboarding/sourceLoader');
const { contentDisposition } = require('../contentDisposition');
const staffDocs = require('../staffDocuments');
const TM = require('../onboarding/trainingMaterial');
const DL = require('../onboarding/documentLinks');
const SR = require('../onboarding/sopRegister');
const PA = require('../onboarding/procedureAccess');  // one table for who trains and who reads (2026-12-06)
const INV = require('../onboarding/inventorySheet');

const RECORDS = 'onboarding_records';
const EVENTS = 'onboarding_events';
const REVIEWS = 'onboarding_module_reviews';
const LEGACY = 'clinician_onboarding';
const MATERIALS = TM.COLLECTION;
// The Drive folder the office's training material lands in, one subfolder per module.
const TRAINING_FOLDER = 'GFC Training Material';
// Fallback only; the live ceiling is config.STAFF_DOCUMENT_MAX_SIZE (25 MB).
const MAX_BYTES = 25 * 1024 * 1024;

module.exports = function createOnboardingRoutes(deps) {
  const { db, config, logActivity, getUsers, authenticateToken, drive, detectFileType, uuidv4 } = deps;
  const router = express.Router();
  const STAFF_MAX = (config && config.STAFF_DOCUMENT_MAX_SIZE) || MAX_BYTES;
  const multerUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: STAFF_MAX } });
  // An oversized file is refused with the limit named, never a bare 500.
  const upload = { single: (field) => (req, res, next) => multerUpload.single(field)(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: `File exceeds the ${Math.round(STAFF_MAX / (1024 * 1024))} MB limit.`, code: 'DOC_TOO_LARGE' });
    return next(err);
  }) };
  const loader = deps.sourceLoader || createSourceLoader({ drive, db });
  // The stored document links take effect from boot, not only after the list is opened.
  Promise.resolve().then(() => db.get(DL.COLLECTION)).then(DL.apply).catch(() => {});
  const nowIso = () => new Date().toISOString();
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const trim = (v, n = 2000) => String(v === undefined || v === null ? '' : v).trim().slice(0, n);

  // ---- who ----------------------------------------------------------------
  // The office is an admin or a manager: a provider must never verify her own
  // licence or sign her own service line open.
  // Whoever holds Staff Onboarding in the Modules grid (owner, 2026-11-13).
  const isOffice = (u) => !!u && (u.role === 'admin' || accountTypes.hasModule(u, 'onboarding'));
  const requireOffice = (req, res, next) => (isOffice(req.user) ? next()
    : res.status(403).json({ error: 'This is the office\'s onboarding view.', code: 'ONBOARDING_OFFICE_ONLY' }));
  const requireStaff = (req, res, next) => (req.user && (req.user.hasClinicalAccess || isOffice(req.user) || ONBOARDED_TYPES.includes(accountTypes.accountTypeOf(req.user))) ? next()
    : res.status(403).json({ error: 'Onboarding is for GFC staff.', code: 'ONBOARDING_NOT_STAFF' }));
  // Nobody signs off their own onboarding (owner, 2026-12-02). A manager or
  // coordinator holds the office's view, and without this they could start
  // their own record and tick the office's steps on it: their own interview,
  // their own licence check. Only the Super Admin is exempt, because someone
  // has to be able to act on the owner's record. Reading your own record
  // through the office view is still allowed; only writes are refused.
  const isSuperAdmin = (u) => !!u && u.role === 'admin';
  const isOwnRecord = (req, userId) => !!req.user && String(userId) === String(req.user.id);
  const SELF_SIGNOFF_ERROR = { error: 'You cannot act on your own onboarding. Someone else in the office has to do this.', code: 'ONBOARDING_SELF_SIGNOFF' };
  const notOwnRecord = (req, res, next) => ((isOwnRecord(req, req.params.userId) && !isSuperAdmin(req.user))
    ? res.status(403).json(SELF_SIGNOFF_ERROR) : next());
  const actorOf = (req) => ({ id: req.user.id, name: req.user.name || req.user.email, isOffice: false });
  const officeActorOf = (req) => ({ id: req.user.id, name: req.user.name || req.user.email, isOffice: true });

  // ---- store --------------------------------------------------------------
  const all = async () => (await db.get(RECORDS)) || [];
  const find = (rows, userId) => rows.find(r => String(r.userId) === String(userId)) || null;
  async function save(rec) {
    const rows = await all();
    const i = rows.findIndex(r => String(r.userId) === String(rec.userId));
    rec.updatedAt = nowIso();
    if (i === -1) rows.push(rec); else rows[i] = rec;
    await db.set(RECORDS, rows);
  }
  async function event(row) {
    const rows = (await db.get(EVENTS)) || [];
    rows.push(Object.assign({ id: uuidv4(), at: nowIso() }, row));
    await db.set(EVENTS, rows);
  }
  async function legacyFor(userId) {
    const rows = (await db.get(LEGACY)) || [];
    const r = rows.find(x => String(x.userId) === String(userId));
    if (!r || !r.items) return null;
    let titles = {};
    try { titles = Object.fromEntries(require('../clinicianItems').ITEM_LIBRARY.map(i => [i.id, i.title])); } catch (_) { /* titles are cosmetic */ }
    return { items: r.items, titles };
  }
  async function reviews() { return (await db.get(REVIEWS)) || {}; }

  // Tasks an admin or manager added (owner, 2026-11-09): to one person, or to
  // everyone onboarding under a chapter. Looked up per person, so a task that
  // is not theirs is unknown to their doors.
  const CUSTOM = 'onboarding_custom_tasks';
  const customTasks = async () => (await db.get(CUSTOM)) || [];
  async function itemFor(rec, id) {
    return T.findItem(id) || T.customItemsFor(await customTasks(), rec.inputs, rec.userId).find(it => it.id === String(id)) || null;
  }

  // The manual version and change log, read from Drive. A Drive failure never
  // blocks onboarding: the version flag falls back to the seeded change list
  // and the office is told the manual could not be read.
  async function manual() {
    try { return await loader.manualState(); } catch (e) { return { ok: false, reason: e.message, changeLog: VF.SEEDED_CHANGES.slice() }; }
  }

  // Chapter A reads the caregiver's welcome packet checklist, derived the
  // same way the caregiver app and the scheduling gate derive it. Never
  // stored here: a stored copy goes stale the moment a document is accepted.
  const isPaySetupItem = (item) => ((item && item.packet) || []).some(k => String(k).startsWith('payform:'));
  const isChapterA = (rec) => !!(rec && rec.inputs && rec.inputs.chapter === 'A');

  const CARE_CERTIFICATES = ['pca', 'cna', 'hha', 'lpn', 'rn'];
  // The Pay Setup forms as evidence rows (owner, 2026-11-15): an onboarding
  // item that names `payform:w9` reads whether the W-9 is done in Pay Setup,
  // signed there or put on file from paper by the office ('office').
  const PAYFORM_TITLES = { w4: 'Form W-4', i9: 'Form I-9', w9: 'Form W-9', pay: 'How they are paid' };
  async function payFormRows(userId) {
    const p = (((await db.get('payroll_profiles')) || {})[String(userId)]) || {};
    const i9Done = !!(p.i9 && (p.i9.section1 || p.i9.onFile));
    const state = { w4: [!!p.w4, !!(p.w4 && p.w4.onFile)], i9: [i9Done, !!(p.i9 && p.i9.onFile && !p.i9.section1)],
      // A W-9 on file from paper is done once they have entered their full
      // taxpayer ID too (2026-11-15): the office never types it.
      w9: [!!(p.w8ben || (p.w9 && p.tin)), !!((p.w9 && p.w9.onFile) || (p.w8ben && p.w8ben.onFile))], pay: [!!p.payMethod, false] };
    return Object.entries(state).map(([k, [done, office]]) => ({ kind: `payform:${k}`, item: 'PAY', title: PAYFORM_TITLES[k], required: true,
      source: office ? 'office' : 'caregiver', status: done ? 'complete' : 'missing' }));
  }
  async function packetFor(rec) {
    if (!rec) return { rows: undefined, certified: false, licenseLevel: null };
    const pk = await packetForBase(rec);
    if (Array.isArray(pk.rows)) pk.rows = [...pk.rows, ...await payFormRows(rec.userId)];
    return pk;
  }
  async function packetForBase(rec) {
    // Every other chapter opens with the staff welcome packet (owner,
    // 2026-11-09): one row, read from the packet My GFC writes. Signed is
    // complete; anything else is still hers to do.
    if (!rec.inputs || rec.inputs.chapter !== 'A') {
      const sp = ((await db.get('staff_welcome_packets')) || []).find(r => r && String(r.user_id) === String(rec.userId)) || null;
      const signed = !!(sp && sp.status === 'submitted');
      // A care coordinator gets the clinical scope items (owner, 2026-11-09):
      // read from their account, like a caregiver's license level.
      const who = ((await getUsers()) || []).find(x => String(x.id) === String(rec.userId)) || {};
      // Every role they hold (owner, 2026-12-04: a person can be a manager
      // AND the care coordinator, or an RN AND Billing). Read from the roles
      // themselves, so a held module or a narrowed grant cannot hide one.
      const careCoordinator = accountTypes.hasType(who, 'coordinator');
      const alsoTypes = accountTypes.rolesOf(who).slice(1);
      // A 1099 contractor (owner, 2026-12-07): read from the account's W-2 /
      // 1099 setting, the one the staff clock and payroll also read.
      const contractor = who.employmentType === '1099';
      return { careCoordinator, alsoTypes, contractor, rows: [{ kind: 'staff_welcome', item: 'WELCOME', title: 'Welcome packet', required: true, source: 'gfc_sign',
        status: signed ? 'complete' : 'missing', signedAt: signed ? (sp.signed_at || null) : null }],
        certified: false, licenseLevel: null };
    }
    const id = String(rec.userId);
    const packet = ((await db.get('welcome_packets')) || []).find(r => r && String(r.caregiver_id) === id) || null;
    const docs = ((await db.get('caregiver_documents')) || []).filter(r => r && String(r.caregiver_id) === id);
    const atts = ((await db.get('caregiver_attestations')) || []).filter(r => r && String(r.caregiver_id) === id);
    const held = ((packet || {}).data || {}).certifications;
    const user = ((await getUsers()) || []).find(x => String(x.id) === id) || {};
    return {
      licenseLevel: user.licenseLevel || null, docs, atts, user,
      rows: wpRepo.buildChecklist((packet || {}).data, docs, (packet || {}).office, atts),
      certified: Array.isArray(held) && held.some(c => CARE_CERTIFICATES.includes(c))
    };
  }
  // The welcome-wizard files behind one Chapter A item: her uploads of the
  // item's packet kinds (a rejected one is not evidence) and the forms she
  // signed. Ids are ours ('packet:<row>', 'form:<kind>'), never a Drive id.
  function welcomeFilesFor(item, pk) {
    const kinds = (item && item.packet) || [];
    if (!kinds.length || !pk || !pk.docs) return [];
    const uploads = pk.docs.filter(d => kinds.includes(d.kind) && !d.deleted_at && d.status !== 'rejected')
      .map(d => ({ id: `packet:${d.id}`, name: d.file_name || 'Document', uploadedAt: d.uploaded_at,
        uploadedByName: d.uploaded_by_name || null, filedBy: d.uploaded_by_office ? 'OFFICE_ON_BEHALF' : 'SELF',
        fromWelcomePacket: true, status: d.status, documentId: d.id }));
    const forms = (pk.atts || []).filter(a => kinds.includes(a.kind) && a.signed_at)
      .map(a => ({ id: `form:${a.kind}`, name: `${attestations.titleFor(a.kind) || a.kind} (signed)`, uploadedAt: a.signed_at,
        filedBy: 'SELF', fromWelcomePacket: true, status: 'signed' }));
    return uploads.concat(forms);
  }

  // Her inputs with what the packet says about her certificates.
  // Her license level is read from her account, like her certificates from
  // her packet: facts about her, never typed into Setup.
  const withPacketFacts = (inputs, pk) => Object.assign({}, inputs || {}, { holdsCareCertificate: !!(pk && pk.certified), licenseLevel: (pk && pk.licenseLevel) || null, careCoordinator: !!(pk && pk.careCoordinator), alsoTypes: (pk && pk.alsoTypes) || [], contractor: !!(pk && pk.contractor) });

  // ---- the whole team's library (owner, 2026-11-10) -------------------------
  // Trainings the office added, scoped to account types. Read fresh on every
  // request that needs them; `libCache` lets the synchronous lookups below
  // (material, completion) resolve an office-added id from the same read.
  let libCache = [];
  const libraryRows = async () => { libCache = (await db.get(LT.COLLECTION)) || []; return libCache; };
  const findModule = (id) => LT.findAny(id, libCache);
  // Every role the signed-in person holds, read from their stored account
  // (the session copy carries only the primary role). Primary first.
  const rolesOfViewer = async (req) => {
    const u = ((await getUsers()) || []).find(x => String(x.id) === String(req.user.id));
    return accountTypes.rolesOf(u || req.user);
  };
  const typeOfRec = async (rec) => {
    const u = ((await getUsers()) || []).find(x => String(x.id) === String(rec.userId));
    return u ? accountTypes.accountTypeOf(u) : null;
  };

  // ---- training material (owner, 2026-11-09) --------------------------------
  // What each module teaches from: a written SOP read live from Drive, or
  // material the office added. A module with neither is greyed out for staff.
  const materials = async () => (await db.get(MATERIALS)) || {};
  // Which policy line a training shows (2026-11-10): the office's own edit,
  // else what an office-added training was given, else the catalog's.
  const effectivePolicy = (id, mod, matRow) => TM.policyOverride(matRow) || (mod && mod.policy) || LC.policyFor(id);
  // One table for who trains and who reads (owner, 2026-12-06). Each
  // procedure's Must-train roles default to today's training rule; the
  // office's edits live in the SOP register. `moduleTrain` is what every
  // checklist build reads, so the Training tab, the Library and the office
  // views all follow the same row. See onboarding/procedureAccess.js.
  async function procTable() {
    const stored = (await db.get(SR.COLLECTION)) || {};
    const rows = LT.live(await libraryRows());
    const mats = await materials();
    const pool = MODULES.concat(rows.map(LT.toModule));
    const byProc = PA.trainingsByProc(pool, (x) => effectivePolicy(x.id, x, mats[x.id]));
    const over = PA.overrides(stored);
    const who0 = LT.whoGets(rows, T.chapterBaseIds);
    // Retroactive (owner, 2026-12-06): every current employee's checklist
    // follows the table, whatever chapter they were first set up in.
    const mt = PA.alignedTrain(byProc, who0, over, pool);
    const defaults = PA.defaultTrain(byProc, who0);
    return { stored, rows, pool, byProc, over, mt, mtEdits: PA.moduleTrain(byProc, over), defaults, who: LT.whoGets(rows, T.chapterBaseIds, mt),
      trainOf: (p) => PA.effectiveTrain(p, defaults, over) };
  }
  async function sopState() {
    if (!loader.sops) return { ok: false, ids: null, sections: {}, reason: 'SOP reader unavailable' };
    try { return await loader.sops(); } catch (e) { return { ok: false, ids: null, sections: {}, reason: e.message }; }
  }
  async function materialMap(moduleIds) {
    const [mats, sops] = await Promise.all([materials(), sopState()]);
    const out = {};
    moduleIds.forEach(id => { out[id] = TM.materialFor(findModule(id), mats[id] || null, sops.ids); });
    return { byModule: out, sops };
  }
  // The Library's next step for a module: the office's choice, else the
  // tracker's (an "attach" with something attached reads as covered).
  function nextStepFor(id, mats, mat, addedByOffice) {
    const entry = LC.entryFor(id) || {};
    return ((mats[id] || {}).office || {}).nextStep
      || ((entry.next === 'attach' && mat && mat.ready) ? 'done' : null)
      || entry.next || (addedByOffice ? 'write' : null);
  }
  // Greyed out ONLY while it waits on an SOP still to be written (owner,
  // 2026-11-10). An outside course, a document to sign, or one needing no
  // material stays open, so onboarding agrees with the Library.
  const WAITING = ['write', 'gap'];
  function waitingOnSop(id, mats, mat) {
    const mod = findModule(id);
    return !mat.ready && WAITING.includes(nextStepFor(id, mats, mat, !!(mod && mod.addedByOffice)));
  }
  // Whether a module can be worked now, for the checklist's phase completion.
  async function readyCheck() {
    const [mats, sops] = await Promise.all([materials(), sopState()]);
    return (id) => { const mod = findModule(id); if (!mod) return false; return !waitingOnSop(id, mats, TM.materialFor(mod, mats[id] || null, sops.ids)); };
  }
  // Instructions the office wrote for an item or a training (2026-11-10).
  const INSTRUCTIONS = 'onboarding_instructions';
  const instructions = async () => (await db.get(INSTRUCTIONS)) || {};

  // The office's edits to built-in tasks (owner, 2026-11-18): title, phase,
  // order, hidden. Applied inside buildTrack, so every view agrees.
  const OVERRIDES = 'onboarding_item_overrides';
  const itemOverrides = async () => (await db.get(OVERRIDES)) || {};

  // A policy signed in My GFC → Documents shows on every item that asks for
  // it, whenever the item was added (owner, 2026-12-08). Read only.
  const PSIGN = require('../onboarding/policySigning');
  const policySignings = async () => (await db.get('staff_policy_signings')) || [];
  async function buildFor(rec, audience) {
    const m = await manual();
    const pk = await packetFor(rec);
    const track = T.buildTrack({
      inputs: withPacketFacts(rec.inputs, pk), record: PSIGN.withSignings(rec, await policySignings()), today: today(), audience,
      manualVersion: m.ok ? m.currentVersion : '2.2',
      moduleReviews: await reviews(),
      legacy: await legacyFor(rec.userId),
      packetRows: pk.rows,
      customTasks: await customTasks(),
      libraryTrainings: await libraryRows(),
      accountType: await typeOfRec(rec),
      materialReady: await readyCheck(),
      itemOverrides: await itemOverrides(),
      ...(await procTable().then(p => ({ moduleTrain: p.mt, editedTrain: p.mtEdits })))
    });
    // Acknowledged documents link their canonical Drive copy.
    track.items.forEach(it => {
      (it.acknowledgments || []).forEach(a => {
        const doc = T.ALL_ACKS.find(d => d.id === a.id);
        a.links = (doc.driveFileIds || []).map(id => `https://drive.google.com/file/d/${id}/view`);
      });
      // Files: our own ids only. A Drive id never leaves the server.
      const st = (rec.items || {})[it.id] || {};
      it.files = (st.files || []).filter(f => !f.removedAt).map(f => ({ id: f.id, name: f.name, uploadedAt: f.uploadedAt, uploadedByName: f.uploadedByName, filedBy: f.filedBy }));
      // Chapter A: what she sent or signed in the welcome wizard shows on the
      // item it belongs to (owner, 2026-11-09), read from the stores the
      // welcome packet writes, never copied. Opened through doDownload.
      if (pk.docs) {
        // A file uploaded here is also a packet row now: list it once, with
        // its review status, so the office can accept it right here.
        it.files = (st.files || []).filter(f => !f.removedAt).map(f => {
          const row = f.documentId ? pk.docs.find(d => d.id === f.documentId && !d.deleted_at) : null;
          const out = { id: f.id, name: f.name, uploadedAt: f.uploadedAt, uploadedByName: f.uploadedByName, filedBy: f.filedBy };
          if (row && row.kind !== 'clinician_onboarding') { out.status = row.status; out.documentId = row.id; }
          return out;
        });
        const own = new Set((st.files || []).map(f => f.documentId).filter(Boolean));
        it.files = it.files.concat(welcomeFilesFor(T.findItem(it.id), pk).filter(f => !own.has(f.id.replace(/^packet:/, ''))));
      }
      it.notes = st.notes || [];
      // Which packet document a file uploaded here can be (a choice when several).
      if (isChapterA(rec)) it.uploadKinds = packetSync.uploadKindsOf(T.findItem(it.id)).map(k => ({ kind: k, title: (pk.rows || []).find(r => r.kind === k)?.title || k }));
      // The Playbook is the office's working document (owner, 2026-11-09):
      // its link goes to admins and managers only, never to the person onboarding.
      it.sourceUrl = audience === 'office' && it.ref && it.ref.source ? driveViewUrl(it.ref.source) : null;
    });
    // Material per module. Staff see only ready / not ready; a module with no
    // material is not available to them, whoever's turn it would otherwise be.
    const mm = await materialMap(track.modules.map(x => x.id));
    const mats = await materials();
    const ins = await instructions();
    track.items.forEach(it => { if (ins[it.id] && ins[it.id].text) it.description = ins[it.id].text; if (audience === 'office') it.instructionsEditedBy = (ins[it.id] || {}).byName || null; });
    track.modules.forEach(x => {
      const mat = mm.byModule[x.id];
      const fmt = TM.shownFormat(x.format, mat); x.shownFormat = fmt.format; x.formatPlanned = fmt.planned;
      x.material = audience === 'office' ? mat : TM.forStaff(mat);
      // Why it matters (2026-11-10): the policy it ties to, for staff and office alike.
      // The office's own edit wins; then the chapter's own line; then the default.
      const mod = findModule(x.id);
      x.policy = TM.policyOverride(mats[x.id]) || (x.policyOverride !== undefined ? x.policyOverride : ((mod && mod.policy) || LC.policyFor(x.id)));
      delete x.policyOverride;
      // The SOP code it sits under, the same answer the office Library gives
      // (owner, 2026-12-06: staff training follows the SOP-code structure).
      x.sopCode = SR.codeForModule(mod || x, x.policy);
      x.waitingOnSop = !x.complete && waitingOnSop(x.id, mats, mat);
      if (x.waitingOnSop) x.available = false;
      if (ins[x.id] && ins[x.id].text) x.description = ins[x.id].text;
      if (audience === 'office') x.instructionsEditedBy = (ins[x.id] || {}).byName || null;
    });
    track.sopCodes = (await sopRegister()).reg.codes.slice().sort((a, b) => a.order - b.order).map(c => ({ code: c.code, name: c.name, covers: c.covers }));
    track.person = { userId: rec.userId, name: rec.userName, startDate: rec.inputs && rec.inputs.startDate || null };
    track.manual = { ok: !!m.ok, version: m.ok ? m.currentVersion : null, reason: m.ok ? null : (m.reason || null) };
    return track;
  }

  // CHECK QUESTIONS ARE OFF FOR STAFF until the office switches them on
  // (owner, 2026-11-08: the SOPs behind them are still being written). Off
  // means the server never sends them, not that the page hides them.
  const SETTINGS = 'onboarding_settings';
  const settings = async () => Object.assign({ checkQuestionsForStaff: false }, (await db.get(SETTINGS)) || {});

  // Check questions for the modules she can take now, read live from Drive.
  async function checksFor(track) {
    try {
      const c = await loader.checks();
      const out = {};
      track.modules.filter(m => m.available || m.complete).forEach(m => {
        out[m.id] = P.checksForModule(findModule(m.id), { library: c.library || {}, sops: c.sops || {} });
      });
      return { ok: c.ok, byModule: out, errors: c.errors || [] };
    } catch (e) {
      return { ok: false, byModule: {}, errors: [{ reason: e.message }] };
    }
  }

  // ---- renewals, recurring duties, re-checks (one implementation, two doors) ----
  async function doExpiry(req, res, rec, actor) {
    const item = await itemFor(rec, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Unknown item.', code: 'ITEM_UNKNOWN' });
    try {
      rec.items = rec.items || {};
      rec.items[item.id] = RN.setExpiry(item.id, rec.items[item.id], String((req.body || {}).expiresOn || ''), actor, nowIso());
      await save(rec);
      await event({ userId: rec.userId, type: 'expiry_set', itemId: item.id, expiresOn: rec.items[item.id].expiresOn, byId: actor.id, byName: actor.name });
      return res.json({ ok: true });
    } catch (e) { return send(res, e); }
  }
  async function doRenew(req, res, rec, actor) {
    const item = await itemFor(rec, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Unknown item.', code: 'ITEM_UNKNOWN' });
    try {
      rec.items = rec.items || {};
      rec.items[item.id] = RN.startRenewal(item.id, rec.items[item.id], actor, nowIso());
      await save(rec);
      await event({ userId: rec.userId, type: 'renewal_started', itemId: item.id, byId: actor.id, byName: actor.name });
      return res.json({ ok: true });
    } catch (e) { return send(res, e); }
  }
  async function doRecheck(req, res, rec, actor) {
    await libraryRows();
    const m = findModule(req.params.moduleId);
    if (!m) return res.status(404).json({ error: 'Unknown module.', code: 'MODULE_UNKNOWN' });
    try {
      rec.training = rec.training || {};
      rec.training[m.id] = RN.recordRecheck(m, rec.training[m.id], (req.body || {}).day, actor, nowIso(), new Date());
      await save(rec);
      await event({ userId: rec.userId, type: 'recheck', moduleId: m.id, day: Number((req.body || {}).day), byId: actor.id, byName: actor.name });
      return res.json({ ok: true });
    } catch (e) { return send(res, e); }
  }

  // ---- shared write paths (one implementation, two doors) ----------------
  function send(res, err) {
    const status = /NOT_YOURS|OFFICE_ONLY/.test(err.code || '') ? 403 : (err.code ? 409 : 500);
    return res.status(status).json({ error: err.message, code: err.code || 'ONBOARDING_ERROR', outstanding: err.outstanding, missing: err.missing });
  }

  // ---- email (2026-11-09) --------------------------------------------------
  //
  // Owner: "make sure email notifications updates accordingly. Esp for new
  // employees who need onboarding or credentialing reminders." Everything
  // below was computed and shown on a screen and emailed to nobody.
  //
  // THE NOTIFIER IS READ LAZILY. It is built far below where this router is
  // registered in server.js, so taking it by value here would read the
  // temporal dead zone. A MISSING NOTIFIER IS LOUD, never a silent skip:
  // "nothing was emailed" and "nobody needed emailing" are different facts.
  const notifier = () => {
    const n = typeof deps.notify === 'function' ? deps.notify() : deps.notify;
    if (!n) console.error('[ONB] no notifier injected — staff were NOT emailed');
    return n || null;
  };
  const baseUrl = () => (typeof deps.getAppBaseUrl === 'function' ? deps.getAppBaseUrl() : Promise.resolve(''));
  const myCta = async () => `${await baseUrl()}${links.myOnboardingFor()}`;
  const officeCta = async () => `${await baseUrl()}${links.staffOnboardingFor()}`;
  // The office is an admin or a manager — the same `isOffice` the gate uses,
  // so a role narrowed there narrows who is emailed on the next send.
  const officeRecipients = async () => (await getUsers()).filter(u =>
    u && u.email && isOffice(u) && u.accountStatus !== 'inactive');
  const userById = async (userId) => (await getUsers()).find(u => String(u.id) === String(userId)) || null;

  // She submitted a step and the item now waits on the office.
  async function maybeNotifySubmitted(rec, item, actor) {
    try {
      if (actor.isOffice) return;                 // the office does not notify itself
      const n = notifier(); if (!n) return;
      const track = await buildFor(rec, 'office');
      const row = (track.items || []).find(i => i.id === item.id);
      if (!row || row.status !== T.STATUS.SUBMITTED) return;
      const cta = await officeCta();
      for (const u of await officeRecipients()) {
        await n.staffItemSubmitted({ user: u, staffName: rec.userName || 'A staff member', itemTitle: row.title, ctaUrl: cta, actorId: actor.id });
      }
    } catch (e) { console.error('[ONB] submitted notice failed (non-fatal):', e.message); }
  }

  // The office sent a step back. THE REASON IS WHY THIS EXISTS: the route
  // requires one and was storing it where only a screen could show it.
  async function notifyReturned(rec, item, reason, byName) {
    try {
      const n = notifier(); if (!n) return;
      const her = await userById(rec.userId);
      if (!her || !her.email) return;
      await n.staffOnboardingReturned({ user: her, itemTitle: item.title, reason: reason || null, returnedByName: byName || null, ctaUrl: await myCta() });
    } catch (e) { console.error('[ONB] return notice failed (non-fatal):', e.message); }
  }

  // Her track has just been opened.
  async function notifyStarted(rec) {
    try {
      const n = notifier(); if (!n) return;
      const her = await userById(rec.userId);
      if (!her || !her.email) return;
      const track = await buildFor(rec, 'new_hire');
      const ch = (track.chapter && track.chapter.label) || null;
      await n.staffOnboardingStarted({ user: her, chapterLabel: ch, waitingCount: (track.counts || {}).waitingOnHer || 0, ctaUrl: await myCta() });
    } catch (e) { console.error('[ONB] start notice failed (non-fatal):', e.message); }
  }

  async function doStep(req, res, rec, actor) {
    const item = await itemFor(rec, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Unknown item.', code: 'ITEM_UNKNOWN' });
    // A document attached to her item is done by signing it, never by Mark Done.
    const linked = ((rec.items || {})[item.id] || {}).document;
    const idx = Number(req.params.index);
    if (linked && item.steps[idx] && item.steps[idx].actor === 'NEW_HIRE' && idx === item.steps.findIndex(s => s.actor === 'NEW_HIRE')) {
      return res.status(409).json({ error: 'This step is done by signing the attached document.', code: 'DOCUMENT_SIGN_ROUTE' });
    }
    // Pay and tax forms are done in Pay Setup, which ticks her step (owner,
    // 2026-11-18). A "Mark Sent" here would tick it while payroll still has nothing.
    const pIdx = Number(req.params.index);
    if (isPaySetupItem(item) && item.steps[pIdx] && item.steps[pIdx].actor === 'NEW_HIRE' && item.steps[pIdx].action === 'SUBMIT') {
      return res.status(409).json({ error: 'Fill these in Hours & Pay → Pay Setup. This step ticks itself when you do.', code: 'PAY_SETUP_ROUTE' });
    }
    try {
      rec.items = rec.items || {};
      rec.items[item.id] = Object.assign(rec.items[item.id] || {},
        T.recordStep(item, rec.items[item.id], req.params.index, actor, req.body || {}, nowIso()));
      await save(rec);
      // The office's approval reaches her welcome packet, which her clearance
      // list and her own checklist read (owner, 2026-11-13). Only the office's
      // own step: marking her step done for her is not an approval (no Chapter
      // A item pairs her step with an upload today, so this is defensive).
      if (actor.isOffice && isChapterA(rec) && item.steps[Number(req.params.index)].actor !== 'NEW_HIRE') {
        try { await packetSync.syncApproval(db, { item, caregiverId: rec.userId, by: actor, now: nowIso() }); }
        catch (e) { console.error('[ONB] packet sync failed (non-fatal):', e.message); }
      }
      await event({ userId: rec.userId, type: 'step', itemId: item.id, step: Number(req.params.index), byId: actor.id, byName: actor.name, onBehalf: actor.isOffice && item.steps[Number(req.params.index)].actor === 'NEW_HIRE' });
      await logActivity(req.user.id, req.user.name, 'onboarding_step', 'onboarding', rec.userId, { itemId: item.id, step: Number(req.params.index) });
      await maybeNotifySubmitted(rec, item, actor);
      return res.json({ ok: true });
    } catch (e) { return send(res, e); }
  }

  async function doAck(req, res, rec, actor, version, extra) {
    const item = await itemFor(rec, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Unknown item.', code: 'ITEM_UNKNOWN' });
    try {
      rec.items = rec.items || {};
      rec.items[item.id] = Object.assign(rec.items[item.id] || {},
        T.recordAcknowledgment(item, rec.items[item.id], req.params.ackId, version, actor, nowIso(), extra));
      await save(rec);
      await event({ userId: rec.userId, type: 'acknowledgment', itemId: item.id, ackId: req.params.ackId, version, byId: actor.id, byName: actor.name, onBehalf: actor.isOffice });
      return res.json({ ok: true });
    } catch (e) { return send(res, e); }
  }

  async function doFile(req, res, rec, actor) {
    const item = await itemFor(rec, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Unknown item.', code: 'ITEM_UNKNOWN' });
    if (isPaySetupItem(item) && !packetSync.uploadKindsOf(item).length) {
      return res.status(409).json({ error: 'Pay and tax forms go in Hours & Pay → Pay Setup. The office files a paper copy from the staff record.', code: 'PAY_SETUP_ROUTE' });
    }
    if (!req.file) return res.status(400).json({ error: 'Choose a file.', code: 'NO_FILE' });
    const prepared = staffDocs.prepareStaffDocument({
      buffer: req.file.buffer, fileName: req.file.originalname, detectFileType,
      maxBytes: STAFF_MAX, keyPrefix: item.id
    });
    if (!prepared.ok) return res.status(prepared.status).json({ error: prepared.error, code: prepared.code });
    // A caregiver's file is filed under the welcome packet item it answers,
    // so it ticks that item on her clearance list. One the office uploads is
    // already reviewed. Anything else stays an onboarding file.
    const kinds = isChapterA(rec) ? packetSync.uploadKindsOf(item) : [];
    let kind = 'clinician_onboarding';
    if (kinds.length === 1) kind = kinds[0];
    else if (kinds.length > 1) {
      const asked = String((req.body || {}).kind || '');
      if (!kinds.includes(asked)) return res.status(400).json({ error: 'Choose which document this is.', code: 'PACKET_KIND_REQUIRED', kinds });
      kind = asked;
    }
    const packetFile = kind !== 'clinician_onboarding';
    let stored;
    try {
      stored = await drive.uploadStaffDocumentFile(staffFolders.folderForChapter((rec.inputs && rec.inputs.chapter) || 'C'),
        staffFolders.personFolderName(rec.userName, rec.userId), prepared.safeName, req.file.buffer, prepared.mime);
    } catch (err) {
      // A storage failure REFUSES the upload: a row pointing at nothing would
      // read as sent.
      return res.status(502).json({ error: 'We could not store that file. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE',
        detail: drive.describeDriveError ? drive.describeDriveError(err).reason : null });
    }
    // The same shared row User Management already reads, so one person's
    // paperwork sits in one place whichever door it came through.
    const docId = `cgdoc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const docRows = (await db.get('caregiver_documents')) || [];
    docRows.push(staffDocs.buildStaffDocumentRow({
      id: docId, ownerId: rec.userId, ownerName: rec.userName, kind,
      fileName: req.file.originalname || prepared.safeName, storedName: prepared.safeName, mime: prepared.mime,
      sizeBytes: req.file.buffer.length, driveFileId: stored.fileId || stored.id || null, driveUrl: stored.webViewLink || null,
      note: `Onboarding: ${item.title}`, status: packetFile && actor.isOffice ? 'accepted' : 'received',
      uploadedById: req.user.id, uploadedByName: req.user.name || req.user.email, uploadedByOffice: actor.isOffice,
      extra: { onboarding_item_id: item.id }
    }));
    await db.set('caregiver_documents', docRows);

    rec.items = rec.items || {};
    let st = rec.items[item.id] || {};
    st.files = (st.files || []).concat([{
      id: uuidv4(), name: trim(req.file.originalname || prepared.safeName, 200),
      driveFileId: stored.fileId || stored.id || null, documentId: docId, mime: prepared.mime,
      uploadedAt: nowIso(), uploadedById: req.user.id, uploadedByName: req.user.name || req.user.email,
      filedBy: actor.isOffice ? 'OFFICE_ON_BEHALF' : 'SELF'
    }]);
    // A file answers her first open SUBMIT step, so sending the document IS
    // doing the step. Anything after it (a verification) stays open.
    const idx = item.steps.findIndex((s, i) => s.actor === 'NEW_HIRE' && s.action === 'SUBMIT' && !(st.steps || {})[i]);
    if (idx !== -1) {
      try { st = Object.assign(st, T.recordStep(item, st, idx, actor, {}, nowIso())); } catch (_) { /* the file is kept either way */ }
    }
    rec.items[item.id] = st;
    await save(rec);
    await event({ userId: rec.userId, type: 'file', itemId: item.id, byId: actor.id, byName: actor.name, onBehalf: actor.isOffice });
    // A pay form uploaded here (2026-12-04, Tasha's G-4 on a custom task) is
    // read and, when it is one, filed under that form so it shows in their
    // Documents with Use For → Mark On File. It does not count until then.
    // Read after the answer: an OCR read can take a while, and a failed read
    // leaves the file exactly as it was.
    if (!packetFile) {
      const bytes = req.file.buffer, mimeType = prepared.mime;
      setImmediate(() => readForPayForm(rec, item, docId, bytes, mimeType, req.user)
        .catch(e => console.error('Onboarding file pay-form read (non-fatal):', e.message)));
    }
    return res.json({ ok: true });
  }
  async function readForPayForm(rec, item, docId, bytes, mimeType, user) {
    const rows = (await db.get('caregiver_documents')) || [];
    const at = nowIso();
    const row = await payFormGuard.refileIfPayForm({ rows, docId, bytes, mimeType, at,
      textOf: deps.staffDocTextOf || staffDocMatch.textOf, aiRead: null });
    if (!row) return null;
    await db.set('caregiver_documents', rows);
    await logActivity(user.id, user.name || user.email, 'onboarding_file_is_pay_form', 'caregiver_document', docId,
      { userId: rec.userId, itemId: item.id, form: row.kind });
    return row;
  }

  // ---- Care Courses certificates (Chapter A, owner 2026-11-09) --------------
  // One certificate per course, stored like every other onboarding file. The
  // cycle is 'initial' for the 40-hour program, the calendar year for the
  // annual training. A certificate is evidence on upload; the office can send
  // one back with a reason, which reopens that course.
  function courseOf(req, res, rec) {
    if (!rec.inputs || rec.inputs.chapter !== 'A') { res.status(409).json({ error: 'Care Courses training is part of caregiver onboarding.', code: 'COURSES_NOT_ON_TRACK' }); return null; }
    const course = CC.findCourse(req.params.collectionId, req.params.courseId);
    if (!course) { res.status(404).json({ error: 'Unknown course.', code: 'COURSE_UNKNOWN' }); return null; }
    const cycle = CC.cycleFor(req.params.collectionId, today());
    return { course, cycle, col: CC.COLLECTIONS[req.params.collectionId] };
  }
  async function doCourseCert(req, res, rec, actor) {
    const c = courseOf(req, res, rec); if (!c) return;
    if (!req.file) return res.status(400).json({ error: 'Choose the certificate file.', code: 'NO_FILE' });
    const prepared = staffDocs.prepareStaffDocument({ buffer: req.file.buffer, fileName: req.file.originalname, detectFileType, maxBytes: STAFF_MAX, keyPrefix: c.course.id });
    if (!prepared.ok) return res.status(prepared.status).json({ error: prepared.error, code: prepared.code });
    let stored;
    try {
      stored = await drive.uploadStaffDocumentFile(staffFolders.folderForChapter('A'),
        staffFolders.personFolderName(rec.userName, rec.userId), prepared.safeName, req.file.buffer, prepared.mime);
    } catch (err) {
      return res.status(502).json({ error: 'We could not store that file. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE',
        detail: drive.describeDriveError ? drive.describeDriveError(err).reason : null });
    }
    const docId = `cgdoc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const docRows = (await db.get('caregiver_documents')) || [];
    docRows.push(staffDocs.buildStaffDocumentRow({
      id: docId, ownerId: rec.userId, ownerName: rec.userName, kind: 'training_certificate',
      fileName: req.file.originalname || prepared.safeName, storedName: prepared.safeName, mime: prepared.mime,
      sizeBytes: req.file.buffer.length, driveFileId: stored.fileId || stored.id || null, driveUrl: stored.webViewLink || null,
      note: `Certificate: ${c.course.title} (${c.col.title}, ${c.cycle})`, status: 'received',
      uploadedById: req.user.id, uploadedByName: req.user.name || req.user.email, uploadedByOffice: actor.isOffice,
      extra: { course_collection: c.col.id, course_id: c.course.id, course_cycle: c.cycle }
    }));
    await db.set('caregiver_documents', docRows);
    rec.courseCerts = rec.courseCerts || {};
    rec.courseCerts[c.col.id] = rec.courseCerts[c.col.id] || {};
    rec.courseCerts[c.col.id][c.cycle] = rec.courseCerts[c.col.id][c.cycle] || {};
    const prev = rec.courseCerts[c.col.id][c.cycle][c.course.id] || {};
    rec.courseCerts[c.col.id][c.cycle][c.course.id] = {
      at: nowIso(), returned: null, history: prev.returned ? (prev.history || []).concat([prev.returned]) : (prev.history || []),
      files: (prev.files || []).concat([{
        id: uuidv4(), name: trim(req.file.originalname || prepared.safeName, 200), driveFileId: stored.fileId || stored.id || null,
        documentId: docId, mime: prepared.mime, uploadedAt: nowIso(), uploadedById: req.user.id,
        uploadedByName: req.user.name || req.user.email, filedBy: actor.isOffice ? 'OFFICE_ON_BEHALF' : 'SELF'
      }])
    };
    await save(rec);
    await event({ userId: rec.userId, type: 'course_certificate', collection: c.col.id, courseId: c.course.id, cycle: c.cycle, byId: actor.id, byName: actor.name, onBehalf: actor.isOffice });
    return res.json({ ok: true });
  }
  // A stored file is typed by its BYTES first. Older rows were typed by file
  // name, and a phone photo with no extension stored as octet-stream, which
  // the page cannot preview (same rule as serveStoredDocument, #486).
  const typeOf = (buf, stored) => {
    let t = null;
    try { t = detectFileType ? detectFileType(buf) : null; } catch (_) { t = null; }
    return t || stored || 'application/octet-stream';
  };
  async function doCourseDownload(req, res, rec) {
    const byCycle = ((rec.courseCerts || {})[req.params.collectionId]) || {};
    const f = [].concat(...Object.values(byCycle).map(cy => ((cy[req.params.courseId] || {}).files || []))).find(x => x.id === req.params.fileId);
    if (!f) return res.status(404).json({ error: 'No such file.', code: 'FILE_UNKNOWN' });
    try {
      const buf = await drive.downloadFileBuffer(f.driveFileId);
      await logActivity(req.user.id, req.user.name, 'onboarding_file_read', 'onboarding', rec.userId, { courseId: req.params.courseId, fileId: f.id });
      res.setHeader('Content-Type', typeOf(buf, f.mime));
      res.setHeader('Content-Disposition', contentDisposition('inline', f.name));
      return res.send(buf);
    } catch (e) {
      return res.status(502).json({ error: 'That file could not be opened.', code: 'FILE_UNREADABLE',
        detail: drive.describeDriveError ? drive.describeDriveError(e).reason : null });
    }
  }

  async function doDownload(req, res, rec) {
    // A welcome-wizard file on a Chapter A item: only one of HER files, of a
    // kind that item names, and nothing else, can be reached this way.
    if (/^(packet|form):/.test(String(req.params.fileId || ''))) {
      const item = await itemFor(rec, req.params.itemId);
      const pk = await packetFor(rec);
      const f = welcomeFilesFor(item, pk).find(x => x.id === req.params.fileId);
      if (!f) return res.status(404).json({ error: 'No such file.', code: 'FILE_UNKNOWN' });
      try {
        let buf; let mime; let name = f.name;
        if (f.id.startsWith('packet:')) {
          const row = pk.docs.find(d => `packet:${d.id}` === f.id);
          if (!row.drive_file_id) return res.status(404).json({ error: 'No stored file is attached to that record.', code: 'DOC_FILE_MISSING' });
          buf = await drive.downloadFileBuffer(row.drive_file_id);
          mime = row.mime_type || 'application/octet-stream';
        } else {
          const kind = f.id.slice('form:'.length);
          const record = pk.atts.find(a => a.kind === kind && a.signed_at);
          buf = await welcomePacketPdf.generateSignedAttestationPDF(record, pk.user);
          mime = 'application/pdf'; name = `${name}.pdf`;
        }
        await logActivity(req.user.id, req.user.name, 'onboarding_file_read', 'onboarding', rec.userId, { itemId: req.params.itemId, fileId: f.id });
        res.setHeader('Content-Type', typeOf(buf, mime));
        res.setHeader('Content-Disposition', contentDisposition('inline', name));
        return res.send(buf);
      } catch (e) {
        return res.status(502).json({ error: 'That file could not be opened.', code: 'FILE_UNREADABLE',
          detail: drive.describeDriveError ? drive.describeDriveError(e).reason : null });
      }
    }
    const st = (rec.items || {})[req.params.itemId] || {};
    const f = (st.files || []).find(x => x.id === req.params.fileId && !x.removedAt);
    if (!f) return res.status(404).json({ error: 'No such file.', code: 'FILE_UNKNOWN' });
    try {
      // A signed copy points at her Documents row, where the Drive file is.
      let driveId = f.driveFileId; let mime = f.mime;
      if (!driveId && f.documentId) {
        const row = ((await db.get('caregiver_documents')) || []).find(d => d.id === f.documentId && String(d.caregiver_id) === String(rec.userId));
        driveId = row && row.drive_file_id; mime = mime || (row && row.mime_type) || 'application/pdf';
      }
      if (!driveId) return res.status(404).json({ error: 'No stored file is attached to that record.', code: 'DOC_FILE_MISSING' });
      const buf = await drive.downloadFileBuffer(driveId);
      await logActivity(req.user.id, req.user.name, 'onboarding_file_read', 'onboarding', rec.userId, { itemId: req.params.itemId, fileId: f.id });
      res.setHeader('Content-Type', typeOf(buf, mime));
      res.setHeader('Content-Disposition', contentDisposition('inline', f.name));
      return res.send(buf);
    } catch (e) {
      return res.status(502).json({ error: 'That file could not be opened.', code: 'FILE_UNREADABLE',
        detail: drive.describeDriveError ? drive.describeDriveError(e).reason : null });
    }
  }

  async function doNote(req, res, rec) {
    const item = await itemFor(rec, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Unknown item.', code: 'ITEM_UNKNOWN' });
    const text = trim(req.body && req.body.text, 2000);
    if (!text) return res.status(400).json({ error: 'Write a note first.', code: 'NOTE_EMPTY' });
    rec.items = rec.items || {};
    const st = rec.items[item.id] || {};
    st.notes = (st.notes || []).concat([{ id: uuidv4(), at: nowIso(), byName: req.user.name || req.user.email, office: isOffice(req.user), text }]);
    rec.items[item.id] = st;
    await save(rec);
    return res.json({ ok: true });
  }

  // ---- HER DOOR ---------------------------------------------------------------
  async function myRecord(req, res) {
    const rec = find(await all(), req.user.id);
    if (!rec) {
      res.status(404).json({ error: 'The office has not started your onboarding yet.', code: 'ONBOARDING_NOT_STARTED' });
      return null;
    }
    return rec;
  }

  router.get('/api/onboarding/me', authenticateToken, requireStaff, async (req, res) => {
    // WHO IS ASKING, answered by the server: the page draws the office view or
    // her view from this, never from the role stored in the browser.
    const viewer = { id: req.user.id, name: req.user.name || req.user.email, isOffice: isOffice(req.user) };
    const rec = find(await all(), req.user.id);
    if (!rec) return res.json({ viewer, started: false });
    const track = await buildFor(rec, 'new_hire');
    track.checks = (await settings()).checkQuestionsForStaff ? await checksFor(track) : { ok: true, byModule: {}, off: true, errors: [] };
    return res.json({ viewer, started: true, track });
  });
  router.post('/api/onboarding/me/items/:itemId/steps/:index', authenticateToken, requireStaff, async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    return doStep(req, res, rec, actorOf(req));
  });
  // She acknowledges at the version the SERVER states, never one the page
  // posts: a page that could choose its version could stamp a signature on
  // text nobody showed her.
  router.post('/api/onboarding/me/items/:itemId/acknowledgments/:ackId', authenticateToken, requireStaff, async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    const doc = T.ALL_ACKS.find(d => d.id === req.params.ackId);
    if (!doc) return res.status(404).json({ error: 'Unknown document.', code: 'ACK_UNKNOWN' });
    // A document with a file opens on the signing screen (POST
    // /api/my/policy-docs/:ackId/sign); a tick here would skip reading it. One
    // with no file to open (the job description the office files) is
    // acknowledged here, unless it must be signed.
    const noFile = !(doc.driveFileIds || []).length;
    return doAck(req, res, rec, actorOf(req), doc.version, noFile && T.ackAction(doc) === 'acknowledge' ? { method: 'acknowledged' } : null);
  });
  router.post('/api/onboarding/me/items/:itemId/files', authenticateToken, requireStaff, upload.single('file'), async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    return doFile(req, res, rec, actorOf(req));
  });
  router.get('/api/onboarding/me/items/:itemId/files/:fileId', authenticateToken, requireStaff, async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    return doDownload(req, res, rec);
  });
  router.post('/api/onboarding/me/courses/:collectionId/:courseId/certificate', authenticateToken, requireStaff, upload.single('file'), async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    return doCourseCert(req, res, rec, actorOf(req));
  });
  router.get('/api/onboarding/me/courses/:collectionId/:courseId/certificate/:fileId', authenticateToken, requireStaff, async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    return doCourseDownload(req, res, rec);
  });
  router.post('/api/onboarding/me/items/:itemId/notes', authenticateToken, requireStaff, async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    return doNote(req, res, rec);
  });
  // A module she attests to herself. Countersigned, observed and certificate
  // modules are signed off by the office.
  router.post('/api/onboarding/me/modules/:moduleId/complete', authenticateToken, requireStaff, async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    await libraryRows();
    const m = findModule(req.params.moduleId);
    if (!m) return res.status(404).json({ error: 'Unknown module.', code: 'MODULE_UNKNOWN' });
    if (!['ATTEST', 'NONE'].includes(m.signoff)) return res.status(403).json({ error: 'The office signs this module off.', code: 'MODULE_OFFICE_SIGNOFF' });
    const track = await buildFor(rec, 'new_hire');
    const row = track.modules.find(x => x.id === m.id);
    if (!row) return res.status(409).json({ error: 'This module is not part of your onboarding.', code: 'MODULE_NOT_APPLICABLE' });
    if (row.underReview) return res.status(409).json({ error: 'This module is being updated. It opens again once it is reviewed.', code: 'MODULE_UNDER_REVIEW' });
    if (row.available === false) return res.status(409).json({ error: 'The training material for this module has not been added yet.', code: 'MODULE_NO_MATERIAL' });
    const blocked = m.unlocksAfter.filter(id => !(track.modules.find(x => x.id === id) || {}).complete);
    if (blocked.length) return res.status(409).json({ error: 'Finish the modules before this one first.', code: 'MODULE_LOCKED', outstanding: blocked });
    rec.training = rec.training || {};
    rec.training[m.id] = { completedAt: nowIso(), version: m.version, byName: req.user.name || req.user.email, attested: true };
    await save(rec);
    await event({ userId: rec.userId, type: 'module_complete', moduleId: m.id, byId: req.user.id });
    return res.json({ ok: true });
  });
  // She records her own document's expiration date, starts its renewal, and
  // does her own spaced re-checks (Training Library TRN-406).
  router.put('/api/onboarding/me/items/:itemId/expiry', authenticateToken, requireStaff, async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    return doExpiry(req, res, rec, actorOf(req));
  });
  router.post('/api/onboarding/me/items/:itemId/renew', authenticateToken, requireStaff, async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    return doRenew(req, res, rec, actorOf(req));
  });
  router.post('/api/onboarding/me/modules/:moduleId/recheck', authenticateToken, requireStaff, async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    return doRecheck(req, res, rec, actorOf(req));
  });

  // Her module's material: the SOP text read live from Drive, plus whatever
  // the office added. Only for a module on her track that has material.
  router.get('/api/onboarding/me/modules/:moduleId/material', authenticateToken, requireStaff, async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    const track = await buildFor(rec, 'new_hire');
    const row = track.modules.find(x => x.id === req.params.moduleId);
    if (!row) return res.status(404).json({ error: 'This module is not part of your onboarding.', code: 'MODULE_NOT_APPLICABLE' });
    if (!row.material.ready) return res.status(409).json({ error: 'This training has no material to open.', code: 'MODULE_NO_MATERIAL' });
    await logActivity(req.user.id, req.user.name, 'onboarding_material_read', 'onboarding', rec.userId, { moduleId: row.id });
    return res.json(await materialBody(row.id, row.material));
  });
  router.get('/api/onboarding/me/modules/:moduleId/material/files/:fileId', authenticateToken, requireStaff, async (req, res) => {
    const rec = await myRecord(req, res); if (!rec) return;
    const track = await buildFor(rec, 'new_hire');
    const row = track.modules.find(x => x.id === req.params.moduleId);
    if (!row || !row.material.ready) return res.status(404).json({ error: 'No such file.', code: 'FILE_UNKNOWN' });
    return sendMaterialFile(req, res, row.id);
  });

  // ---- the Training Library, for every staff member (owner, 2026-11-16) ----
  // "Opening training library to employees where they can see all trainings,
  // with those greyed out that are pending training material." Read only: every
  // training in the library, whether or not it is on her own onboarding, with
  // the policy or SOP it ties to as a direct link. Nothing here records a
  // completion; that stays on her own Training tab. Works before the office has
  // started her onboarding.
  async function libraryPool() {
    const added = LT.live(await libraryRows()).map(LT.toModule);
    return MODULES.concat(added);
  }
  router.get('/api/onboarding/library', authenticateToken, requireStaff, async (req, res) => {
    const pool = await libraryPool();
    const [mm, mats, ins] = await Promise.all([materialMap(pool.map(x => x.id)), materials(), instructions()]);
    const rec = find(await all(), req.user.id);
    let mine = new Set();
    if (rec) { try { mine = new Set((await buildFor(rec, 'new_hire')).modules.map(x => x.id)); } catch (e) { mine = new Set(); } }
    // Grouped by SOP code, like the office Library, and narrowed to the roles
    // this person holds (owner, 2026-12-06). Who gets a training comes from
    // the same rule the checklist uses.
    const roles = await rolesOfViewer(req);
    const who = (await procTable()).who;
    const { reg } = await sopRegister();
    return res.json({
      groups: LC.GROUPS.concat(['Added by GFC']),
      onboardingStarted: !!rec,
      roles, roleLabel: roles.map(t => SR.TYPE_LABELS[t] || LT.TYPE_LABELS[t]).filter(Boolean).join(' and ') || null,
      sopCodes: reg.codes.slice().sort((a, b) => a.order - b.order).map(c => ({ code: c.code, name: c.name, covers: c.covers })),
      modules: pool.map(x => {
        const mat = mm.byModule[x.id];
        const ready = !!(mat && mat.ready);
        const policy = effectivePolicy(x.id, x, mats[x.id]) || null;
        return {
          sopCode: SR.codeForModule(x, policy),
          forMyRoles: mine.has(x.id) || (who[x.id] || []).some(t => roles.includes(t)),
          id: x.id, title: x.title, group: (LC.entryFor(x.id) || {}).group || 'Added by GFC',
          audience: LT.audienceLabel(x), format: x.format, shownFormat: TM.shownFormat(x.format, mat).format, formatPlanned: TM.shownFormat(x.format, mat).planned,
          minutes: x.minutes || null, host: x.host, signoff: x.signoff,
          description: (ins[x.id] && ins[x.id].text) || x.description || null,
          policy,
          ready, comingSoon: !ready && waitingOnSop(x.id, mats, mat),
          assigned: mine.has(x.id)
        };
      })
    });
  });
  async function libraryModule(req, res) {
    const id = req.params.moduleId;
    const x = (await libraryPool()).find(m => m.id === id);
    if (!x) { res.status(404).json({ error: 'No such training.', code: 'MODULE_UNKNOWN' }); return null; }
    const mat = (await materialMap([id])).byModule[id];
    if (!mat || !mat.ready) { res.status(409).json({ error: 'This training has no material to open yet.', code: 'MODULE_NO_MATERIAL' }); return null; }
    return { id, mat };
  }
  router.get('/api/onboarding/library/:moduleId/material', authenticateToken, requireStaff, async (req, res) => {
    const m = await libraryModule(req, res); if (!m) return;
    await logActivity(req.user.id, req.user.name, 'onboarding_library_read', 'onboarding', req.user.id, { moduleId: m.id });
    return res.json(await materialBody(m.id, m.mat));
  });
  router.get('/api/onboarding/library/:moduleId/material/files/:fileId', authenticateToken, requireStaff, async (req, res) => {
    const m = await libraryModule(req, res); if (!m) return;
    return sendMaterialFile(req, res, m.id);
  });

  // The SOP sections a module teaches, in the catalog's order, plus the
  // office's links and files. A section that could not be read says so.
  // The clinical SOPs are one file per code group (2026-12-07): a module opens
  // the file holding its first SOP section.
  function sopFileKey(sops, ids) {
    const id = (ids || []).find(x => sops.fileBySop && sops.fileBySop[x]);
    return id ? sops.fileBySop[id] : null;
  }
  function sopFileUrl(sops, ids) { return driveViewUrl(sopFileKey(sops, ids) || 'SOP_SYS_01'); }
  function sopFileVersion(sops, ids) { const k = sopFileKey(sops, ids); return (k && sops.versions && sops.versions[k]) || null; }
  async function materialBody(moduleId, mat) {
    const sops = await sopState();
    return {
      moduleId,
      sops: (mat.sops || []).map(id => {
        const sec = sops.sections && sops.sections[id];
        return sec ? { id, title: sec.title, lines: sec.lines } : { id, title: null, lines: null, unreadable: true };
      }),
      sopDocument: { version: sopFileVersion(sops, mat.sops), url: sopFileUrl(sops, mat.sops), readError: sops.ok ? null : (sops.reason || 'The SOP document could not be read.') },
      links: mat.links || [], files: mat.files || [], note: mat.note || ''
    };
  }
  async function sendMaterialFile(req, res, moduleId) {
    const f = TM.findFile((await materials())[moduleId], req.params.fileId);
    if (!f) return res.status(404).json({ error: 'No such file.', code: 'FILE_UNKNOWN' });
    try {
      const buf = await drive.downloadFileBuffer(f.driveFileId);
      await logActivity(req.user.id, req.user.name, 'onboarding_material_file_read', 'onboarding', moduleId, { fileId: f.id });
      res.setHeader('Content-Type', typeOf(buf, f.mime));
      res.setHeader('Content-Disposition', contentDisposition('inline', f.name));
      return res.send(buf);
    } catch (e) {
      return res.status(502).json({ error: 'That file could not be opened.', code: 'FILE_UNREADABLE',
        detail: drive.describeDriveError ? drive.describeDriveError(e).reason : null });
    }
  }

  // Who has each training on their checklist, and whether they finished it
  // (owner, 2026-11-18): the office library links each name to that person.
  async function trainingHolders() {
    const rows = await all(); const users = await getUsers(); const m = await manual();
    const [revs, custom, lib, ready, ovr, pt, sigs] = await Promise.all([reviews(), customTasks(), libraryRows(), readyCheck(), itemOverrides(), procTable(), policySignings()]);
    const out = {};
    for (const rec of rows) {
      const u = users.find(x => String(x.id) === String(rec.userId)) || {};
      if (u.accountStatus === 'inactive') continue;
      const pk = await packetFor(rec);
      const t = T.buildTrack({ inputs: withPacketFacts(rec.inputs, pk), record: PSIGN.withSignings(rec, sigs), today: today(), audience: 'office', manualVersion: m.ok ? m.currentVersion : '2.2', moduleReviews: revs, packetRows: pk.rows, customTasks: custom,
        libraryTrainings: lib, accountType: u.id ? accountTypes.accountTypeOf(u) : null, materialReady: ready, itemOverrides: ovr, moduleTrain: pt.mt, editedTrain: pt.mtEdits });
      for (const mod of t.modules || []) (out[mod.id] = out[mod.id] || []).push({ userId: String(rec.userId), name: rec.userName || u.name || 'Staff member', complete: !!mod.complete });
    }
    return out;
  }

  // ---- THE OFFICE ------------------------------------------------------------
  router.get('/api/onboarding/admin/overview', authenticateToken, requireOffice, async (req, res) => {
    const rows = await all();
    const users = await getUsers();
    const m = await manual();
    const revs = await reviews();
    const packets = {};
    for (const rec of rows) packets[rec.userId] = await packetFor(rec);
    const custom = await customTasks();
    const lib = await libraryRows();
    const ready = await readyCheck();
    const ovr = await itemOverrides();
    const pt = await procTable();
    const sigs = await policySignings();
    // Someone deactivated leaves the onboarding board (owner, 2026-12-03); the record is kept.
    const people = rows.filter(rec => !deactivated.isDeactivated(users.find(x => String(x.id) === String(rec.userId)))).map(rec => {
      const u = users.find(x => String(x.id) === String(rec.userId)) || {};
      const t = T.buildTrack({ inputs: withPacketFacts(rec.inputs, packets[rec.userId]), record: PSIGN.withSignings(rec, sigs), today: today(), audience: 'office', manualVersion: m.ok ? m.currentVersion : '2.2', moduleReviews: revs, packetRows: packets[rec.userId].rows, customTasks: custom,
        libraryTrainings: lib, accountType: u.id ? accountTypes.accountTypeOf(u) : null, materialReady: ready, itemOverrides: ovr, moduleTrain: pt.mt, editedTrain: pt.mtEdits });
      const current = t.phases.find(p => !p.complete) || null;
      const next = t.items.find(i => i.status !== T.STATUS.COMPLETE && i.status !== T.STATUS.NOT_APPLICABLE && i.next) || null;
      return {
        userId: rec.userId, name: rec.userName || u.name, credential: u.prescriberCredential || u.licenseLevel || null,
        relationship: t.chapter.relationship === '1099' ? '1099' : (rec.inputs.relationship || ((T.CHAPTERS[rec.inputs.chapter] || {}).CHAPTER || {}).relationship || 'W2'), chapter: (rec.inputs && rec.inputs.chapter) || 'C', startDate: rec.inputs.startDate || null,
        progress: t.counts.items ? Math.round((t.counts.complete / t.counts.items) * 100) : 0,
        currentPhase: current ? { number: current.number, label: current.label } : null,
        next: next ? { title: next.title, waitingOnHer: next.next.hers, actorLabel: next.next.actorLabel } : null,
        waitingOnHer: t.counts.waitingOnHer, returned: t.counts.returned,
        waitingOnOffice: t.items.filter(i => i.next && !i.next.hers && i.status !== T.STATUS.COMPLETE && i.status !== T.STATUS.NOT_APPLICABLE).length,
        expired: t.items.filter(i => i.status === T.STATUS.EXPIRED).length,
        renewalsDue: t.counts.renewalsDue, recurringDue: t.counts.recurringDue, rechecksDue: t.counts.rechecksDue,
        updatedAt: rec.updatedAt
      };
    });
    // Clinicians with no onboarding record yet, so nobody is invisible.
    // Everyone onboarded here with no record yet, so nobody is invisible:
    // clinicians, the admin team and liaisons.
    const notStarted = users.filter(u => (u.hasClinicalAccess || ONBOARDED_TYPES.includes(accountTypes.accountTypeOf(u))) && u.accountStatus !== 'inactive' && !rows.some(r => String(r.userId) === String(u.id)))
      .map(u => ({ userId: u.id, name: u.name || u.email, chapter: defaultChapterFor(u) }));
    const flags = VF.evaluateAll(MODULES, { currentVersion: m.ok ? m.currentVersion : '2.2', reviews: revs, changeLog: m.changeLog });
    return res.json({
      people, notStarted,
      counts: {
        active: people.length,
        waitingOnOffice: people.reduce((n, p) => n + p.waitingOnOffice, 0),
        waitingOnStaff: people.reduce((n, p) => n + p.waitingOnHer, 0),
        returned: people.reduce((n, p) => n + p.returned, 0),
        expired: people.reduce((n, p) => n + p.expired, 0),
        renewalsDue: people.reduce((n, p) => n + p.renewalsDue, 0),
        recurringDue: people.reduce((n, p) => n + p.recurringDue, 0),
        modulesFlagged: flags.filter(f => f.status === VF.STATUS.FLAGGED).length
      },
      manual: { ok: !!m.ok, version: m.ok ? m.currentVersion : null, reason: m.ok ? null : m.reason },
      chapters: CHAPTER_CHOICES,
      serviceLines: C.SERVICE_LINES, determinations: C.DETERMINATIONS.map(d => ({ id: d.id, label: d.label, serviceLine: d.serviceLine }))
    });
  });

  // ---- tasks the office adds (owner, 2026-11-09) ---------------------------
  const scopeLabel = (t, users) => (t.scope.userId
    ? `Only ${((users.find(u => String(u.id) === String(t.scope.userId)) || {}).name) || 'one person'}`
    : `Everyone onboarding as ${((CHAPTER_CHOICES.find(c => c.id === t.scope.chapter) || {}).label) || t.scope.chapter}`);
  router.get('/api/onboarding/admin/custom-tasks', authenticateToken, requireOffice, async (req, res) => {
    const users = await getUsers();
    const tasks = (await customTasks()).filter(t => !t.removedAt)
      .map(t => Object.assign({}, t, { scopeLabel: scopeLabel(t, users) }));
    // The phases of each chapter, so the office picks where a task sits.
    const phases = Object.fromEntries(CHAPTER_CHOICES.map(c => [c.id, ((T.CHAPTERS[c.id] || {}).PHASES || []).map(p => ({ id: p.id, number: p.number, label: p.label }))]));
    return res.json({ tasks, chapters: CHAPTER_CHOICES, phases });
  });
  router.post('/api/onboarding/admin/custom-tasks', authenticateToken, requireOffice, async (req, res) => {
    const b = req.body || {};
    const title = trim(b.title, 200);
    if (!title) return res.status(400).json({ error: 'Give the task a name.', code: 'TASK_TITLE_REQUIRED' });
    // A pay or tax form is never done through a task (2026-12-04, Tasha's
    // G-4): it is signed in Pay Setup or put on file in Payroll. Refused once,
    // with where it is done; `payFormOk` creates it anyway, on purpose.
    const payForm = payFormGuard.taskNamesPayForm(title, b.details);
    if (payForm && b.payFormOk !== true) return res.status(409).json(payFormGuard.taskRefusal(payForm));
    const sc = b.scope || {};
    let scope;
    if (sc.userId) {
      const u = (await getUsers()).find(x => String(x.id) === String(sc.userId));
      const rows = await all();
      if (!u || !(u.hasClinicalAccess || isOffice(u) || ONBOARDED_TYPES.includes(accountTypes.accountTypeOf(u)) || find(rows, u.id))) {
        return res.status(400).json({ error: 'That person is not on staff onboarding.', code: 'TASK_PERSON_UNKNOWN' });
      }
      if (isOwnRecord(req, u.id) && !isSuperAdmin(req.user)) return res.status(403).json(SELF_SIGNOFF_ERROR);
      scope = { userId: String(u.id) };
    } else if (CHAPTER_CHOICES.some(c => c.id === sc.chapter)) {
      scope = { chapter: sc.chapter };
    } else {
      return res.status(400).json({ error: 'Choose who gets this task: one person, or everyone of a type.', code: 'TASK_SCOPE_REQUIRED' });
    }
    // A task can carry a document the office already sent (owner, 2026-11-09).
    let send = null;
    if (b.documentSendId) {
      send = ((await db.get('staff_document_sends')) || []).find(x => x.id === String(b.documentSendId) && !x.removedAt);
      if (!send) return res.status(400).json({ error: 'That document was not found. Send it again.', code: 'TASK_DOCUMENT_UNKNOWN' });
    }
    // Which phase it sits in, on that chapter's own checklist (2026-11-10).
    let chapterId = scope.chapter;
    if (scope.userId) { const r = find(await all(), scope.userId); chapterId = (r && r.inputs && r.inputs.chapter) || 'C'; }
    const phaseIds = ((T.CHAPTERS[chapterId] || {}).PHASES || []).map(p => p.id);
    const phase = b.phase ? String(b.phase) : null;
    if (phase && !phaseIds.includes(phase)) return res.status(400).json({ error: 'That phase is not on this checklist.', code: 'TASK_PHASE_UNKNOWN' });
    const task = { id: `GFC-${uuidv4().replace(/-/g, '').slice(0, 8)}`, title, details: trim(b.details, 2000) || null, scope, phase,
      documentSendId: send ? send.id : null, documentAction: send ? send.action : null,
      review: !!b.review, askForFile: !!b.askForFile, payForm: payForm || null, createdById: String(req.user.id), createdByName: req.user.name || req.user.email,
      createdAt: nowIso(), removedAt: null };
    const rows = await customTasks(); rows.push(task); await db.set(CUSTOM, rows);
    await event({ userId: scope.userId || null, type: 'custom_task_added', taskId: task.id, scope, byId: req.user.id, byName: req.user.name });
    await logActivity(req.user.id, req.user.name, 'onboarding_task_added', 'onboarding', scope.userId || scope.chapter, { taskId: task.id });
    return res.json({ ok: true, task });
  });
  // Removing takes it off every checklist; the row and what anyone recorded stay.
  router.delete('/api/onboarding/admin/custom-tasks/:taskId', authenticateToken, requireOffice, async (req, res) => {
    const rows = await customTasks();
    const t = rows.find(x => x.id === req.params.taskId && !x.removedAt);
    if (!t) return res.status(404).json({ error: 'No such task.', code: 'TASK_UNKNOWN' });
    if (t.scope && t.scope.userId && isOwnRecord(req, t.scope.userId) && !isSuperAdmin(req.user)) return res.status(403).json(SELF_SIGNOFF_ERROR);
    t.removedAt = nowIso(); t.removedById = String(req.user.id); t.removedByName = req.user.name || req.user.email;
    await db.set(CUSTOM, rows);
    await event({ userId: t.scope.userId || null, type: 'custom_task_removed', taskId: t.id, byId: req.user.id, byName: req.user.name });
    await logActivity(req.user.id, req.user.name, 'onboarding_task_removed', 'onboarding', t.scope.userId || t.scope.chapter, { taskId: t.id });
    return res.json({ ok: true });
  });

  async function personRecord(req, res, { create = false } = {}) {
    const rows = await all();
    let rec = find(rows, req.params.userId);
    if (!rec && create) {
      const u = (await getUsers()).find(x => String(x.id) === String(req.params.userId));
      if (!u) { res.status(404).json({ error: 'No such person.', code: 'PERSON_UNKNOWN' }); return null; }
      rec = { id: uuidv4(), userId: String(u.id), userName: u.name || u.email, createdAt: nowIso(), inputs: T.normalizeInputs({ chapter: defaultChapterFor(u) }), items: {}, training: {}, determinations: {} };
    }
    if (!rec) { res.status(404).json({ error: 'Onboarding has not been started for this person.', code: 'ONBOARDING_NOT_STARTED' }); return null; }
    return rec;
  }

  router.get('/api/onboarding/admin/people/:userId', authenticateToken, requireOffice, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    const track = await buildFor(rec, 'office');
    const events = ((await db.get(EVENTS)) || []).filter(e => String(e.userId) === String(rec.userId)).slice(-100).reverse();
    return res.json({ track, events });
  });
  // Starts onboarding (creates the record) or changes what she will cover.
  router.put('/api/onboarding/admin/people/:userId/inputs', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res, { create: true }); if (!rec) return;
    // `save` stamps updatedAt, so its absence means this record is being
    // created right now — i.e. her onboarding is being opened for the first
    // time, which is the one moment the welcome email belongs.
    const isNew = !rec.updatedAt;
    const before = rec.inputs;
    // The chapter: what the office chose, else what the record already has,
    // else what the person's account type implies.
    const u = (await getUsers()).find(x => String(x.id) === String(rec.userId));
    const chapter = (req.body && req.body.chapter) || (before && before.chapter) || defaultChapterFor(u);
    rec.inputs = Object.assign(T.normalizeInputs(Object.assign({}, req.body || {}, { chapter, holdsCareCertificate: false, licenseLevel: null, careCoordinator: false, alsoTypes: [], contractor: false })), { relationship: (T.CHAPTERS[chapter] && T.CHAPTERS[chapter].CHAPTER.relationship) || 'W2' });
    await save(rec);
    await event({ userId: rec.userId, type: 'inputs', byId: req.user.id, byName: req.user.name, before, after: rec.inputs });
    if (isNew) await notifyStarted(rec);
    return res.json({ ok: true });
  });
  // Attach a document the office sent this person to one of her items
  // (owner, 2026-11-10). She signs it from the item; signing completes her
  // step and files the signed copy. documentSendId null detaches it.
  router.put('/api/onboarding/admin/people/:userId/items/:itemId/document', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    const item = await itemFor(rec, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Unknown item.', code: 'ITEM_UNKNOWN' });
    if (!item.steps.some(s => s.actor === 'NEW_HIRE')) return res.status(409).json({ error: 'This item has no step for her to sign.', code: 'ITEM_NOT_HERS' });
    rec.items = rec.items || {};
    const st = rec.items[item.id] = rec.items[item.id] || {};
    const sendId = (req.body || {}).documentSendId;
    if (!sendId) { delete st.document; await save(rec); return res.json({ ok: true }); }
    const s = ((await db.get('staff_document_sends')) || []).find(x => x.id === String(sendId) && !x.removedAt);
    if (!s) return res.status(400).json({ error: 'That document was not found. Send it again.', code: 'ITEM_DOCUMENT_UNKNOWN' });
    if (!s.scope || String(s.scope.userId) !== String(rec.userId)) return res.status(400).json({ error: 'That document was not sent to this person.', code: 'ITEM_DOCUMENT_NOT_THEIRS' });
    // Attaching it is the office issuing it: any office step before hers
    // (e.g. "Chief Executive Officer issues" the offer letter) is recorded now.
    // One function, shared with the offer route (routes/staffOffers.js).
    require('./staffOffers').attachToItem(rec, item, s, officeActorOf(req), nowIso());
    await save(rec);
    await event({ userId: rec.userId, type: 'document_attached', itemId: item.id, sendId: s.id, byId: req.user.id, byName: req.user.name });
    return res.json({ ok: true });
  });
  router.post('/api/onboarding/admin/people/:userId/items/:itemId/steps/:index', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    return doStep(req, res, rec, officeActorOf(req));
  });
  router.post('/api/onboarding/admin/people/:userId/items/:itemId/return', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    const item = await itemFor(rec, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Unknown item.', code: 'ITEM_UNKNOWN' });
    try {
      rec.items[item.id] = Object.assign(rec.items[item.id] || {},
        T.returnStep(item, rec.items[item.id], (req.body || {}).step, officeActorOf(req), (req.body || {}).reason, nowIso()));
      await save(rec);
      await event({ userId: rec.userId, type: 'returned', itemId: item.id, byId: req.user.id, byName: req.user.name });
      await notifyReturned(rec, item, (req.body || {}).reason, req.user.name || req.user.email);
      return res.json({ ok: true });
    } catch (e) { return send(res, e); }
  });
  router.put('/api/onboarding/admin/people/:userId/items/:itemId/expiry', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    return doExpiry(req, res, rec, officeActorOf(req));
  });
  router.post('/api/onboarding/admin/people/:userId/items/:itemId/renew', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    return doRenew(req, res, rec, officeActorOf(req));
  });
  router.post('/api/onboarding/admin/people/:userId/modules/:moduleId/recheck', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    return doRecheck(req, res, rec, officeActorOf(req));
  });
  // The C.9 recurring duties are the office's to record (credentialing owner,
  // delegating physician, Clinical Director).
  router.post('/api/onboarding/admin/people/:userId/recurring/:recurringId', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    try {
      const next = RN.recordRecurring(req.params.recurringId, rec, String((req.body || {}).doneOn || ''), officeActorOf(req), nowIso());
      rec.recurring = next.recurring;
      await save(rec);
      await event({ userId: rec.userId, type: 'recurring_done', recurringId: req.params.recurringId, doneOn: req.body.doneOn, byId: req.user.id, byName: req.user.name });
      return res.json({ ok: true });
    } catch (e) { return send(res, e); }
  });
  router.post('/api/onboarding/admin/people/:userId/items/:itemId/not-applicable', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    const item = await itemFor(rec, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Unknown item.', code: 'ITEM_UNKNOWN' });
    const reason = trim(req.body && req.body.reason, 1000);
    if (!reason) return res.status(400).json({ error: 'Say why this does not apply.', code: 'NA_REASON_REQUIRED' });
    rec.items[item.id] = Object.assign(rec.items[item.id] || {}, { notApplicable: { at: nowIso(), byName: req.user.name || req.user.email, reason } });
    await save(rec);
    await event({ userId: rec.userId, type: 'not_applicable', itemId: item.id, byId: req.user.id, reason });
    return res.json({ ok: true });
  });
  // Reopen a finished task (owner, 2026-11-18: "these tasks should be able to
  // be reopened if closed too"). What was recorded moves to the item's
  // history, never deleted; files stay. A reason is required.
  router.post('/api/onboarding/admin/people/:userId/items/:itemId/reopen', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    const item = await itemFor(rec, req.params.itemId);
    if (!item) return res.status(404).json({ error: 'Unknown item.', code: 'ITEM_UNKNOWN' });
    const reason = trim(req.body && req.body.reason, 1000);
    if (!reason) return res.status(400).json({ error: 'Say why it is being reopened.', code: 'REOPEN_REASON_REQUIRED' });
    const st = rec.items[item.id] || {};
    const had = { steps: st.steps || {}, acknowledgments: st.acknowledgments || {}, notApplicable: st.notApplicable || null, returned: st.returned || null };
    if (!Object.keys(had.steps).length && !Object.keys(had.acknowledgments).length && !had.notApplicable) {
      return res.status(409).json({ error: 'Nothing has been recorded on this task yet.', code: 'NOTHING_TO_REOPEN' });
    }
    rec.items[item.id] = Object.assign(st, { steps: {}, acknowledgments: {}, notApplicable: null, returned: null,
      reopened: (st.reopened || []).concat([Object.assign({ at: nowIso(), byName: req.user.name || req.user.email, reason }, had)]) });
    await save(rec);
    await event({ userId: rec.userId, type: 'reopened', itemId: item.id, byId: req.user.id, byName: req.user.name, reason });
    await logActivity(req.user.id, req.user.name, 'onboarding_item_reopened', 'onboarding', rec.userId, { itemId: item.id });
    return res.json({ ok: true });
  });
  // Filed on her behalf: a copy she signed elsewhere (in Gusto, say) at the
  // version printed on it. An older version reads stale, never complete.
  router.post('/api/onboarding/admin/people/:userId/items/:itemId/acknowledgments/:ackId', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    const doc = T.ALL_ACKS.find(d => d.id === req.params.ackId);
    if (!doc) return res.status(404).json({ error: 'Unknown document.', code: 'ACK_UNKNOWN' });
    // A paper copy filed here is the copy their Documents open for this
    // policy (owner, 2026-12-08): the newest file on the item.
    const st = (rec.items || {})[req.params.itemId] || {};
    const paper = (st.files || []).filter(f => !f.removedAt && f.documentId).slice(-1)[0] || null;
    return doAck(req, res, rec, officeActorOf(req), trim((req.body || {}).version, 20) || doc.version, paper ? { documentId: paper.documentId } : null);
  });
  router.post('/api/onboarding/admin/people/:userId/items/:itemId/files', authenticateToken, requireOffice, notOwnRecord, upload.single('file'), async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    return doFile(req, res, rec, officeActorOf(req));
  });
  // The office edits the files on a task (owner, 2026-11-18: admins and
  // managers): rename one, or remove it from the task. The record keeps who
  // removed it, and her Staff Record Documents keep the copy.
  router.put('/api/onboarding/admin/people/:userId/items/:itemId/files/:fileId', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    const st = (rec.items || {})[req.params.itemId] || {};
    const f = (st.files || []).find(x => x.id === req.params.fileId && !x.removedAt);
    if (!f) return res.status(404).json({ error: 'No such file.', code: 'FILE_UNKNOWN' });
    const name = trim((req.body || {}).name, 200);
    if (!name) return res.status(400).json({ error: 'Give the file a name.', code: 'FILE_NAME_REQUIRED' });
    f.name = name;
    if (f.documentId) {
      const rows = (await db.get('caregiver_documents')) || [];
      const row = rows.find(d => d.id === f.documentId && String(d.caregiver_id) === String(rec.userId));
      if (row) { row.file_name = name; await db.set('caregiver_documents', rows); }
    }
    await save(rec);
    await logActivity(req.user.id, req.user.name, 'onboarding_file_renamed', 'onboarding', rec.userId, { itemId: req.params.itemId, fileId: f.id });
    return res.json({ ok: true });
  });
  router.delete('/api/onboarding/admin/people/:userId/items/:itemId/files/:fileId', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    const st = (rec.items || {})[req.params.itemId] || {};
    const f = (st.files || []).find(x => x.id === req.params.fileId && !x.removedAt);
    if (!f) return res.status(404).json({ error: 'No such file.', code: 'FILE_UNKNOWN' });
    // Off the task only. Her Staff Record Documents keep the copy; deleting it
    // outright stays the Super Admin's, from there.
    Object.assign(f, { removedAt: nowIso(), removedByName: req.user.name || req.user.email });
    await save(rec);
    await event({ userId: rec.userId, type: 'file_removed', itemId: req.params.itemId, byId: req.user.id, byName: req.user.name });
    await logActivity(req.user.id, req.user.name, 'onboarding_file_removed', 'onboarding', rec.userId, { itemId: req.params.itemId, fileId: f.id });
    return res.json({ ok: true });
  });
  router.get('/api/onboarding/admin/people/:userId/items/:itemId/files/:fileId', authenticateToken, requireOffice, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    return doDownload(req, res, rec);
  });
  router.post('/api/onboarding/admin/people/:userId/courses/:collectionId/:courseId/certificate', authenticateToken, requireOffice, notOwnRecord, upload.single('file'), async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    return doCourseCert(req, res, rec, officeActorOf(req));
  });
  router.get('/api/onboarding/admin/people/:userId/courses/:collectionId/:courseId/certificate/:fileId', authenticateToken, requireOffice, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    return doCourseDownload(req, res, rec);
  });
  // Send a certificate back (wrong course, unreadable): the course reopens.
  router.post('/api/onboarding/admin/people/:userId/courses/:collectionId/:courseId/return', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    const c = courseOf(req, res, rec); if (!c) return;
    const reason = trim((req.body || {}).reason, 500);
    if (!reason) return res.status(400).json({ error: 'Say why it is being sent back.', code: 'RETURN_REASON_REQUIRED' });
    const row = ((((rec.courseCerts || {})[c.col.id] || {})[c.cycle]) || {})[c.course.id];
    if (!row || !(row.files || []).length) return res.status(404).json({ error: 'No certificate on file for this course.', code: 'CERT_NONE' });
    row.returned = { at: nowIso(), byName: req.user.name || req.user.email, reason };
    await save(rec);
    await event({ userId: rec.userId, type: 'course_certificate_returned', collection: c.col.id, courseId: c.course.id, cycle: c.cycle, byId: req.user.id, byName: req.user.name, reason });
    // The reason is required here too, and until the 2026-11-09 audit only the
    // ITEM return branch told anybody. Same notice, one branch wired and one
    // not — so this reuses notifyReturned rather than growing a second one.
    await notifyReturned(rec, { title: `${c.course.title} certificate` }, reason, req.user.name || req.user.email);
    return res.json({ ok: true });
  });
  router.post('/api/onboarding/admin/people/:userId/items/:itemId/notes', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    return doNote(req, res, rec);
  });
  // The office signs a module off (countersign, observed, certificate) or
  // records it for her.
  router.post('/api/onboarding/admin/people/:userId/modules/:moduleId/complete', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    await libraryRows();
    const m = findModule(req.params.moduleId);
    if (!m) return res.status(404).json({ error: 'Unknown module.', code: 'MODULE_UNKNOWN' });
    // Only a training on this person's own checklist (2026-11-10).
    const onTrack = (await buildFor(rec, 'office')).modules.some(x => x.id === m.id);
    if (!onTrack) return res.status(409).json({ error: "That training isn't on this person's onboarding.", code: 'MODULE_NOT_ON_TRACK' });
    rec.training = rec.training || {};
    rec.training[m.id] = { completedAt: nowIso(), version: m.version, byName: req.user.name || req.user.email, signedOffByOffice: true, note: trim((req.body || {}).note, 500) || null };
    await save(rec);
    await event({ userId: rec.userId, type: 'module_signoff', moduleId: m.id, byId: req.user.id, byName: req.user.name });
    return res.json({ ok: true });
  });
  router.post('/api/onboarding/admin/people/:userId/determinations/:detId', authenticateToken, requireOffice, notOwnRecord, async (req, res) => {
    const rec = await personRecord(req, res); if (!rec) return;
    try {
      const m = await manual();
      const flags = Object.fromEntries(VF.evaluateAll(MODULES, { currentVersion: m.ok ? m.currentVersion : '2.2', reviews: await reviews(), changeLog: m.changeLog }).map(f => [f.moduleId, f]));
      const opened = T.openDetermination(req.params.detId, rec.inputs, rec, req.body || {}, officeActorOf(req), flags, nowIso());
      rec.determinations = rec.determinations || {};
      const key = opened.payer ? `${req.params.detId}:${opened.payer}` : req.params.detId;
      rec.determinations[key] = opened;
      await save(rec);
      await event({ userId: rec.userId, type: 'determination', detId: req.params.detId, payer: opened.payer, byId: req.user.id, byName: req.user.name });
      await logActivity(req.user.id, req.user.name, 'onboarding_determination', 'onboarding', rec.userId, { detId: req.params.detId, payer: opened.payer });
      return res.json({ ok: true, opened });
    } catch (e) { return send(res, e); }
  });

  // ---- the training library (office) --------------------------------------
  router.get('/api/onboarding/admin/library', authenticateToken, requireOffice, async (req, res) => {
    const body = await officeLibrary();
    body.inventorySheet = await inventorySheetState();
    return res.json(body);
  });
  // The office's library view, shared by the page and the inventory sheet sync.
  async function officeLibrary() {
    const m = await manual();
    const revs = await reviews();
    const added = LT.live(await libraryRows()).map(LT.toModule);
    const pool = MODULES.concat(added);
    const who = (await procTable()).who;
    const mm = await materialMap(pool.map(x => x.id));
    const mats = await materials();
    const flags = Object.fromEntries(VF.evaluateAll(MODULES, { currentVersion: m.ok ? m.currentVersion : '2.2', reviews: revs, changeLog: m.changeLog }).map(f => [f.moduleId, f]));
    const holders = await trainingHolders();
    return {
      settings: await settings(),
      manual: { ok: !!m.ok, version: m.ok ? m.currentVersion : null, reason: m.ok ? null : m.reason },
      roles: LT.STAFF_TYPES.map(t => ({ value: t, label: LT.TYPE_LABELS[t] })),
      modules: pool.map(x => ({
        // Who it is for (2026-11-10): Clinicians, Everyone, or the roles the
        // office chose. An office-added training carries no manual flag.
        audience: LT.audienceLabel(x), addedByOffice: !!x.addedByOffice, types: x.types || null, description: x.description || null,
        forTypes: who[x.id] || [],
        id: x.id, title: x.title, phase: x.phase, phaseLabel: (x.addedByOffice || x.audience || LT.SHARED_MODULE_IDS.includes(x.id)) ? 'Training phase of each role' : (T.CHAPTERS.C.PHASES.find(p => p.id === x.phase) || {}).label, phaseNumber: (T.CHAPTERS.C.PHASES.find(p => p.id === x.phase) || {}).number,
        format: x.format, shownFormat: TM.shownFormat(x.format, mm.byModule[x.id]).format, formatPlanned: TM.shownFormat(x.format, mm.byModule[x.id]).planned,
        minutes: x.minutes, host: x.host, signoff: x.signoff,
        manualRefs: x.manualRefs, proposedManualRefs: x.proposedManualRefs, proposedBasis: x.proposedBasis,
        plannedSop: x.plannedSop, flag: flags[x.id] || { status: 'CURRENT', hits: [] }, review: revs[x.id] || null,
        sopRefs: x.sopRefs, material: mm.byModule[x.id],
        // The tracker's fields (2026-11-10). Status is the material above, never typed.
        group: (LC.entryFor(x.id) || {}).group || 'Added by GFC',
        // Grouped by SOP code in the office Library (owner, 2026-12-04).
        sopCode: SR.codeForModule(x, effectivePolicy(x.id, x, mats[x.id])),
        policy: effectivePolicy(x.id, x, mats[x.id]),
        policyEdited: !!TM.policyOverride(mats[x.id]),
        catalogPolicy: x.policy || LC.policyFor(x.id),
        // The office's own choice wins. Otherwise the catalog's, except that an
        // "attach" once something is attached reads as covered.
        nextStep: nextStepFor(x.id, mats, mm.byModule[x.id], !!x.addedByOffice),
        officeNote: ((mats[x.id] || {}).office || {}).note != null ? mats[x.id].office.note : ((LC.entryFor(x.id) || {}).note || ''),
        officeEditedBy: ((mats[x.id] || {}).office || {}).byName || null,
        people: holders[x.id] || []
      })),
      groups: LC.GROUPS.concat(['Added by GFC']), nextSteps: LC.NEXT,
      sopCodes: SR.DEFAULT_CODES.map(c => ({ code: c.code, name: c.name, covers: c.covers, area: c.area, order: c.order })),
      referenceRows: LC.referenceRows(),
      sopDocument: { ok: !!mm.sops.ok, version: mm.sops.version || null, reason: mm.sops.ok ? null : (mm.sops.reason || null), url: driveViewUrl('SOP_SYS_01') }
    };
  }

  // ---- the training inventory sheet (owner, 2026-11-30) ---------------------
  // "A living version ... in the app ... and a spreadsheet version that powers
  // that." The office connects a Google Sheet; a sync applies the office's
  // edits from the sheet, then rewrites the sheet from the app. The link lives
  // in the store, never in code. See onboarding/inventorySheet.js.
  const INVENTORY = 'training_inventory_sheet';
  const sheetsClient = deps.getSheetsClient || (drive && drive.getSheetsClient ? () => drive.getSheetsClient() : null);
  async function inventorySheetState() {
    const st = (await db.get(INVENTORY)) || {};
    return { sheetId: st.sheetId || null, url: st.sheetId ? `https://docs.google.com/spreadsheets/d/${st.sheetId}/edit` : null,
      connectedByName: st.connectedByName || null, lastSync: st.lastSync || null };
  }
  router.put('/api/onboarding/admin/library/inventory-sheet', authenticateToken, requireOffice, async (req, res) => {
    const raw = trim((req.body || {}).link, 500);
    const st = (await db.get(INVENTORY)) || {};
    if (!raw) {
      await db.set(INVENTORY, Object.assign(st, { sheetId: null, connectedByName: req.user.name || req.user.email, connectedAt: nowIso() }));
      await logActivity(req.user.id, req.user.name, 'training_inventory_sheet_disconnected', 'onboarding_settings', null, {});
      return res.json(await inventorySheetState());
    }
    const id = DL.parseDriveId(raw);
    if (!id) return res.status(400).json({ error: 'Paste the Google Sheet link, or its id.', code: 'INVENTORY_SHEET_LINK_INVALID' });
    await db.set(INVENTORY, Object.assign(st, { sheetId: id, connectedByName: req.user.name || req.user.email, connectedAt: nowIso() }));
    await logActivity(req.user.id, req.user.name, 'training_inventory_sheet_connected', 'onboarding_settings', null, { sheetId: id });
    return res.json(await inventorySheetState());
  });
  async function syncInventory(actor) {
    const st = (await db.get(INVENTORY)) || {};
    if (!st.sheetId) { const e = new Error('No inventory sheet is connected yet.'); e.code = 'INVENTORY_SHEET_NOT_SET'; e.status = 409; throw e; }
    if (!sheetsClient) { const e = new Error('Google Sheets is not available on this server.'); e.code = 'INVENTORY_SHEETS_UNAVAILABLE'; e.status = 503; throw e; }
    const sheets = await sheetsClient();
    const sid = st.sheetId;
    // The tab is the app's: create it when missing.
    const meta = await sheets.spreadsheets.get({ spreadsheetId: sid, fields: 'sheets.properties' });
    const tabs = ((meta.data || {}).sheets || []).map(x => x.properties || {});
    let created = false;
    if (!tabs.some(t => t.title === INV.TAB)) {
      await sheets.spreadsheets.batchUpdate({ spreadsheetId: sid, requestBody: { requests: [{ addSheet: { properties: { title: INV.TAB, index: 0, gridProperties: { frozenRowCount: 1, frozenColumnCount: 2 } } } }] } });
      created = true;
    }
    // 1) The office's edits in the sheet reach the app.
    let lib = await officeLibrary();
    const current = created ? [] : (((await sheets.spreadsheets.values.get({ spreadsheetId: sid, range: INV.range() })).data || {}).values || []);
    const read = INV.readEdits(current, lib.modules, lib.nextSteps);
    if (current.length && !read.headerOk) {
      const e = new Error(`The "${INV.TAB}" tab's first row is not the app's header, so nothing was read or written. Restore the header row or delete the tab and sync again.`);
      e.code = 'INVENTORY_SHEET_HEADER_CHANGED'; e.status = 409; throw e;
    }
    const applied = [], refused = [];
    const mats = await materials();
    for (const ed of read.edits) {
      try { mats[ed.id] = TM.setOffice(mats[ed.id] || null, ed.body, actor, nowIso()); applied.push(ed.id); }
      catch (err) { refused.push({ id: ed.id, error: err.message }); }
    }
    if (applied.length) { await db.set(MATERIALS, mats); lib = await officeLibrary(); }
    // 2) The app's state goes back to the sheet, whole.
    const at = nowIso();
    const labels = Object.fromEntries(LT.STAFF_TYPES.map(t => [t, LT.TYPE_LABELS[t]]));
    const rows = INV.buildRows(lib.modules, lib.nextSteps, at, labels);
    await sheets.spreadsheets.values.clear({ spreadsheetId: sid, range: INV.range() });
    await sheets.spreadsheets.values.update({ spreadsheetId: sid, range: INV.range(), valueInputOption: 'RAW', requestBody: { values: rows } });
    const result = { at, byName: actor.name, applied, refused, unknownIds: read.unknownIds, badNextSteps: read.badNextSteps, rowsWritten: rows.length - 1, createdTab: created };
    await db.set(INVENTORY, Object.assign((await db.get(INVENTORY)) || {}, { lastSync: result }));
    return result;
  }
  router.post('/api/onboarding/admin/library/inventory-sheet/sync', authenticateToken, requireOffice, async (req, res) => {
    try {
      const result = await syncInventory(officeActor(req));
      await logActivity(req.user.id, req.user.name, 'training_inventory_sheet_synced', 'onboarding_settings', null,
        { applied: result.applied.length, rowsWritten: result.rowsWritten });
      return res.json(result);
    } catch (e) {
      const status = e.status || 502;
      const reason = e.code ? e.message : `Google Sheets refused the sync: ${e.message}`;
      return res.status(status).json({ error: reason, code: e.code || 'INVENTORY_SHEET_SYNC_FAILED',
        hint: e.code ? null : 'Check that the sheet is shared with the app\'s Google account and that the Sheets scope is on its delegation.' });
    }
  });
  // The office adds a training to the library for chosen roles (owner,
  // 2026-11-10). It is required in the onboarding of everyone of those roles,
  // in their chapter's training phase. Its material is added the same way as
  // any module's (Manage Material). Removing keeps the row and every
  // completion anyone recorded.
  router.post('/api/onboarding/admin/library/trainings', authenticateToken, requireOffice, async (req, res) => {
    const v = LT.validate(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error, code: v.code });
    const rows = await libraryRows();
    const row = Object.assign({ id: `LIB-${uuidv4().replace(/-/g, '').slice(0, 8)}`, version: '1',
      createdAt: nowIso(), createdById: String(req.user.id), createdByName: req.user.name || req.user.email, removedAt: null }, v.row);
    rows.push(row);
    await db.set(LT.COLLECTION, rows);
    libCache = rows;
    await logActivity(req.user.id, req.user.name, 'onboarding_training_added', 'onboarding', row.id, { types: row.types });
    return res.json({ ok: true, training: row });
  });
  router.delete('/api/onboarding/admin/library/trainings/:trainingId', authenticateToken, requireOffice, async (req, res) => {
    const rows = await libraryRows();
    const row = rows.find(r => r && r.id === req.params.trainingId && !r.removedAt);
    if (!row) return res.status(404).json({ error: 'No such training.', code: 'TRAINING_UNKNOWN' });
    row.removedAt = nowIso(); row.removedById = String(req.user.id); row.removedByName = req.user.name || req.user.email;
    await db.set(LT.COLLECTION, rows);
    libCache = rows;
    await logActivity(req.user.id, req.user.name, 'onboarding_training_removed', 'onboarding', row.id, {});
    return res.json({ ok: true });
  });
  router.put('/api/onboarding/admin/settings', authenticateToken, requireOffice, async (req, res) => {
    const next = Object.assign(await settings(), { checkQuestionsForStaff: req.body && req.body.checkQuestionsForStaff === true,
      updatedAt: nowIso(), updatedByName: req.user.name || req.user.email });
    await db.set(SETTINGS, next);
    await logActivity(req.user.id, req.user.name, 'onboarding_settings_changed', 'onboarding_settings', null, { checkQuestionsForStaff: next.checkQuestionsForStaff });
    return res.json(next);
  });
  // ---- document links (owner, 2026-11-16) ----------------------------------
  // Which Drive file each SOP, manual, policy and guide opens. The office sees
  // the list; only the Super Admin changes it, because a policy's file is what
  // staff sign. Changing a link never edits a signed copy already filed.
  router.get('/api/onboarding/admin/document-links', authenticateToken, requireOffice, async (req, res) => {
    const stored = (await db.get(DL.COLLECTION)) || {};
    DL.apply(stored);
    return res.json({ canEdit: req.user.role === 'admin', rows: DL.catalog(T.ALL_ACKS, stored) });
  });
  // Who can open each linked file (2026-11-18). Separate from the list so a
  // slow Drive never holds the list up. Drive not set up answers 503 rather
  // than calling every file "open".
  router.get('/api/onboarding/admin/document-links/sharing', authenticateToken, requireOffice, async (req, res) => {
    if (!drive || typeof drive.getLinkSharing !== 'function') return res.status(503).json({ error: 'Drive is not connected, so sharing cannot be checked.', code: 'DOC_LINK_SHARING_UNAVAILABLE' });
    const stored = (await db.get(DL.COLLECTION)) || {};
    DL.apply(stored);
    const rows = await DL.checkSharing(DL.catalog(T.ALL_ACKS, stored), (id) => drive.getLinkSharing(id));
    return res.json({ rows });
  });
  router.put('/api/onboarding/admin/document-links/:key', authenticateToken, requireOffice, async (req, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only the Super Admin changes document links.', code: 'DOC_LINK_SUPER_ADMIN' });
    const key = String(req.params.key || '');
    const stored = (await db.get(DL.COLLECTION)) || {};
    if (!DL.catalog(T.ALL_ACKS, stored).some(r => r.key === key)) return res.status(404).json({ error: 'Unknown document.', code: 'DOC_LINK_UNKNOWN' });
    const overrides = Object.assign({}, stored.overrides || {});
    const before = overrides[key] ? overrides[key].fileId : null;
    if (req.body && req.body.reset === true) delete overrides[key];
    else {
      const fileId = DL.parseDriveId(req.body && req.body.link);
      if (!fileId) return res.status(400).json({ error: 'Paste a Google Drive link to the file, such as https://drive.google.com/file/d/…/view.', code: 'DOC_LINK_INVALID' });
      overrides[key] = { fileId, at: nowIso(), byId: req.user.id, byName: req.user.name || req.user.email };
    }
    const next = Object.assign({}, stored, { overrides });
    await db.set(DL.COLLECTION, next);
    DL.apply(next);
    await logActivity(req.user.id, req.user.name, 'document_link_changed', 'document_links', key,
      { before, after: overrides[key] ? overrides[key].fileId : null });
    return res.json({ canEdit: true, rows: DL.catalog(T.ALL_ACKS, next) });
  });
  // ---- SOPs by code (owner, 2026-12-04) --------------------------------------
  // Every SOP grouped by its domain code (SOP-ORD-03 sits in ORD) and shown to
  // the roles it is for. Staff see their own role's; the office can see every
  // role's. Only the Super Admin changes who an SOP is for, adds one, or
  // retires one, as with document links. See onboarding/sopRegister.js.
  async function sopRegister() {
    const stored = (await db.get(SR.COLLECTION)) || {};
    DL.apply((await db.get(DL.COLLECTION)) || {});
    return { stored, reg: SR.build(stored) };
  }
  router.get('/api/onboarding/sops', authenticateToken, requireStaff, async (req, res) => {
    const { reg } = await sopRegister();
    const canSeeAll = isOffice(req.user);
    const everyone = canSeeAll && String(req.query.all || '') === '1';
    const type = accountTypes.accountTypeOf(req.user);
    // Every role they hold, not only the first (owner, 2026-12-04).
    const types = await rolesOfViewer(req);
    // Reading follows training (owner, 2026-12-06): a role that must train on
    // a procedure can always open its SOP.
    const pt = await procTable();
    return res.json({ type, types, typeLabel: types.map(t => SR.TYPE_LABELS[t]).filter(Boolean).join(' and ') || null, canSeeAll, everyone,
      groups: PA.viewFor(reg, { types, everyone }, pt.trainOf) });
  });
  // The one table (owner, 2026-12-06): a row per procedure with who must
  // train on it and who can read it, and the trainings tied to it.
  function procedureRows(reg, pt) {
    const titleOf = new Map(pt.pool.map(m => [m.id, m.title]));
    const rows = [];
    reg.docs.filter(d => !d.retired).forEach(d => d.procedures.forEach(p => {
      if (rows.some(r => r.id === p.id)) return;
      const train = pt.trainOf(p.id);
      const read = new Set((d.roles || []).concat(train));
      rows.push({ id: p.id, title: p.title, code: SR.codeOf(p.id), docKey: d.key, docTitle: d.title,
        train, trainDefault: pt.defaults[p.id] || [], edited: !!pt.over[p.id],
        editedBy: pt.over[p.id] ? ((pt.stored.procedures || {})[p.id] || {}).byName || null : null,
        readRoles: SR.STAFF_TYPES.filter(t => read.has(t)), docRoles: (d.roles || []).slice(),
        trainings: (pt.byProc[p.id] || []).map(id => ({ id, title: titleOf.get(id) || id })) });
    }));
    const tied = new Set(Object.keys(pt.byProc).flatMap(p => pt.byProc[p]));
    const unlinked = pt.pool.filter(m => !tied.has(m.id)).map(m => ({ id: m.id, title: m.title, forTypes: pt.who[m.id] || [] }));
    return { procedures: rows, unlinkedTrainings: unlinked };
  }
  const sopAdminPayload = (reg, user, pt) => Object.assign({
    canEdit: isSuperAdmin(user), roles: SR.STAFF_TYPES.map(t => ({ value: t, label: SR.TYPE_LABELS[t] })),
    codes: reg.codes.slice().sort((a, b) => a.order - b.order), docs: reg.docs,
    groups: SR.view(reg, { everyone: true }), collisions: SR.collisions(reg)
  }, pt ? procedureRows(reg, pt) : {});
  router.get('/api/onboarding/admin/sops', authenticateToken, requireOffice, async (req, res) => {
    const { reg } = await sopRegister();
    return res.json(sopAdminPayload(reg, req.user, await procTable()));
  });
  // Who must train on a procedure. Super Admin only; {reset:true} goes back to
  // today's rule. Everyone's checklist follows on their next load.
  router.put('/api/onboarding/admin/sops/procedures/:id', authenticateToken, requireOffice, async (req, res) => {
    if (!isSuperAdmin(req.user)) return res.status(403).json(SOP_SUPER_ADMIN);
    const id = String(req.params.id || '').toUpperCase();
    const { stored, reg } = await sopRegister();
    if (!reg.docs.some(d => !d.retired && d.procedures.some(p => p.id === id))) return res.status(404).json({ error: 'No SOP in the register has that procedure.', code: 'PROCEDURE_UNKNOWN' });
    const v = PA.validateTrain(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error, code: v.code });
    const procedures = Object.assign({}, stored.procedures || {});
    if (v.reset) delete procedures[id];
    else procedures[id] = { train: v.train, at: nowIso(), byId: req.user.id, byName: req.user.name || req.user.email };
    const next = Object.assign({}, stored, { procedures });
    await db.set(SR.COLLECTION, next);
    await logActivity(req.user.id, req.user.name, v.reset ? 'procedure_train_reset' : 'procedure_train_changed', 'sop_register', id, { train: v.reset ? null : v.train });
    return res.json(sopAdminPayload(SR.build(next), req.user, await procTable()));
  });
  const SOP_SUPER_ADMIN = { error: 'Only the Super Admin changes the SOP register.', code: 'SOP_SUPER_ADMIN' };
  router.post('/api/onboarding/admin/sops/docs', authenticateToken, requireOffice, async (req, res) => {
    if (!isSuperAdmin(req.user)) return res.status(403).json(SOP_SUPER_ADMIN);
    const v = SR.validateDoc(req.body, { isNew: true, parseDriveId: DL.parseDriveId });
    if (!v.ok) return res.status(400).json({ error: v.error, code: v.code });
    const { stored, reg } = await sopRegister();
    const key = SR.newKey(v.patch.procedures, reg.docs.map(d => d.key));
    const docs = Object.assign({}, stored.docs || {});
    docs[key] = Object.assign({}, v.patch, { addedAt: nowIso(), at: nowIso(), byId: req.user.id, byName: req.user.name || req.user.email });
    const next = Object.assign({}, stored, { docs });
    await db.set(SR.COLLECTION, next);
    await logActivity(req.user.id, req.user.name, 'sop_added', 'sop_register', key, { procedures: v.patch.procedures.map(p => p.id), roles: v.patch.roles });
    return res.status(201).json(Object.assign({ key }, sopAdminPayload(SR.build(next), req.user, await procTable())));
  });
  router.put('/api/onboarding/admin/sops/docs/:key', authenticateToken, requireOffice, async (req, res) => {
    if (!isSuperAdmin(req.user)) return res.status(403).json(SOP_SUPER_ADMIN);
    const key = String(req.params.key || '');
    const { stored, reg } = await sopRegister();
    const doc = reg.docs.find(d => d.key === key);
    if (!doc) return res.status(404).json({ error: 'Unknown SOP.', code: 'SOP_UNKNOWN' });
    const v = SR.validateDoc(req.body, { parseDriveId: DL.parseDriveId, hasSource: !!doc.source });
    if (!v.ok) return res.status(400).json({ error: v.error, code: v.code });
    const docs = Object.assign({}, stored.docs || {});
    const entry = Object.assign({}, docs[key] || {});
    const { retired, ...rest } = v.patch;
    Object.assign(entry, rest);
    if (retired === true) entry.retiredAt = entry.retiredAt || nowIso();
    if (retired === false) delete entry.retiredAt;
    Object.assign(entry, { at: nowIso(), byId: req.user.id, byName: req.user.name || req.user.email });
    docs[key] = entry;
    const next = Object.assign({}, stored, { docs });
    await db.set(SR.COLLECTION, next);
    await logActivity(req.user.id, req.user.name, 'sop_changed', 'sop_register', key, { fields: Object.keys(v.patch) });
    return res.json(sopAdminPayload(SR.build(next), req.user, await procTable()));
  });
  router.put('/api/onboarding/admin/sops/codes/:code', authenticateToken, requireOffice, async (req, res) => {
    if (!isSuperAdmin(req.user)) return res.status(403).json(SOP_SUPER_ADMIN);
    const v = SR.validateCode(req.params.code, req.body);
    if (!v.ok) return res.status(400).json({ error: v.error, code: v.code });
    const { stored } = await sopRegister();
    const codes = Object.assign({}, stored.codes || {});
    codes[v.code] = Object.assign({}, v.patch, { at: nowIso(), byId: req.user.id, byName: req.user.name || req.user.email });
    const next = Object.assign({}, stored, { codes });
    await db.set(SR.COLLECTION, next);
    await logActivity(req.user.id, req.user.name, 'sop_code_changed', 'sop_register', v.code, {});
    return res.json(sopAdminPayload(SR.build(next), req.user, await procTable()));
  });
  // The Clinical Director records a review against the current manual, which
  // clears a flag; or confirms a module's drafted manual sections, which makes
  // them drive the flag from then on.
  router.post('/api/onboarding/admin/library/:moduleId/review', authenticateToken, requireOffice, async (req, res) => {
    await libraryRows();
    const m = findModule(req.params.moduleId);
    if (!m) return res.status(404).json({ error: 'Unknown module.', code: 'MODULE_UNKNOWN' });
    const man = await manual();
    if (!man.ok) return res.status(409).json({ error: 'The manual could not be read from Drive, so its version is unknown.', code: 'MANUAL_UNREADABLE' });
    const revs = await reviews();
    const body = req.body || {};
    const entry = Object.assign({}, revs[m.id] || {}, { reviewedAgainst: man.currentVersion, reviewedAt: nowIso(), reviewedByName: req.user.name || req.user.email });
    if (Array.isArray(body.confirmedManualRefs)) {
      const refs = body.confirmedManualRefs.map(String).filter(Boolean);
      try { refs.forEach(r => VF.refCovers(r, '1')); } catch (e) { return res.status(400).json({ error: e.message, code: 'REF_INVALID' }); }
      entry.confirmedManualRefs = refs;
    }
    revs[m.id] = entry;
    await db.set(REVIEWS, revs);
    await logActivity(req.user.id, req.user.name, 'onboarding_module_review', 'onboarding', m.id, { reviewedAgainst: man.currentVersion });
    return res.json({ ok: true, review: entry });
  });

  // ---- training material (office) -----------------------------------------
  // The office adds what a module teaches from when no written SOP covers it,
  // or alongside one. Every change is stamped with who and when, and removing
  // keeps the row, so what someone learned from stays on record.
  const moduleOr404 = async (req, res) => {
    await libraryRows();
    const m = findModule(req.params.moduleId);
    if (!m) res.status(404).json({ error: 'Unknown module.', code: 'MODULE_UNKNOWN' });
    return m;
  };
  async function saveMaterial(req, res, m, change, detail) {
    const all = await materials();
    try {
      all[m.id] = change(all[m.id] || null);
    } catch (e) { return res.status(e.status || 400).json({ error: e.message, code: e.code }); }
    await db.set(MATERIALS, all);
    await logActivity(req.user.id, req.user.name, 'onboarding_material_changed', 'onboarding', m.id, detail);
    const sops = await sopState();
    return res.json({ ok: true, material: TM.materialFor(m, all[m.id], sops.ids) });
  }
  const officeActor = (req) => ({ id: req.user.id, name: req.user.name || req.user.email });
  // The office edits what an item or a training tells the person to do.
  // Blank goes back to the default wording.
  // ---- Edit and reorganize built-in tasks (owner, 2026-11-18) -------------
  const knownItem = async (id) => T.findItem(id) || (await customTasks()).find(t => t.id === id && !t.removedAt) || null;
  router.put('/api/onboarding/admin/items/:id', authenticateToken, requireOffice, async (req, res) => {
    const id = String(req.params.id);
    if (!(await knownItem(id))) return res.status(404).json({ error: 'No such task.', code: 'ITEM_UNKNOWN' });
    const b = req.body || {};
    const all = await itemOverrides();
    const cur = Object.assign({}, all[id] || {});
    if ('title' in b) { const t = trim(b.title, 200); if (t) cur.title = t; else delete cur.title; }
    if ('phase' in b) {
      if (b.phase) {
        const ch = T.CHAPTERS[String(b.chapter || '')];
        if (!ch || !ch.PHASES.some(p => p.id === b.phase)) return res.status(400).json({ error: 'Choose a phase of this checklist.', code: 'PHASE_UNKNOWN' });
        // Its own phase is not a move (2026-12-09): saving a title never pins
        // a task, so a later change to the standard order still reaches it.
        const own = ch.ITEMS.find(x => x.id === id) || (await customTasks()).find(t => t.id === id) || {};
        const home = own.phase ? (T.CHAPTERS[String(b.chapter)].PHASES.some(p => p.id === own.phase) ? own.phase : (ch.LEGACY_PHASE || {})[own.phase]) : null;
        if (String(b.phase) === home) delete cur.phase; else cur.phase = String(b.phase);
      } else delete cur.phase;
    }
    if ('hidden' in b) { if (b.hidden) cur.hidden = true; else delete cur.hidden; }
    const keys = Object.keys(cur).filter(k => !['byName', 'at'].includes(k));
    if (keys.length) all[id] = Object.assign(cur, { byName: req.user.name || req.user.email, at: nowIso() }); else delete all[id];
    await db.set(OVERRIDES, all);
    await logActivity(req.user.id, req.user.name, 'onboarding_item_edited', 'onboarding', id, { fields: Object.keys(b) });
    return res.json({ ok: true, override: all[id] || null });
  });
  // ONE ROLE'S CHECKLIST, WITH NO PERSON OPEN (owner, 2026-12-09): the
  // office reorders tasks and moves them between phases for everyone of a
  // type. Every task the role can carry is listed, with when it applies.
  router.get('/api/onboarding/admin/checklists/:chapter', authenticateToken, requireOffice, async (req, res) => {
    const chId = String(req.params.chapter);
    const ch = T.CHAPTERS[chId];
    if (!ch) return res.status(404).json({ error: 'No such checklist.', code: 'CHAPTER_UNKNOWN' });
    const all = await itemOverrides();
    const custom = T.customItemsFor(await customTasks(), { chapter: chId }, null);
    const base = (chId !== 'A' ? [Object.assign({}, { id: T.STAFF_WELCOME_ITEM_ID, phase: ch.WELCOME_PHASE || ch.PHASES[0].id, title: 'Welcome packet signed' })] : []).concat(ch.ITEMS);
    const items = T.applyItemOverrides(base.concat(custom), all, ch.PHASES, ch.LEGACY_PHASE).map(it => ({
      id: it.id, title: it.title, phase: it.phase, edited: !!it.edited, custom: !!it.custom, conditional: !!it.when, fixed: it.id === T.STAFF_WELCOME_ITEM_ID
    }));
    const hidden = (ch.ITEMS.concat(custom)).filter(it => all[it.id] && all[it.id].hidden).map(it => ({ id: it.id, title: (all[it.id] && all[it.id].title) || it.title, phase: it.phase }));
    return res.json({ chapter: { id: chId, label: (CHAPTER_CHOICES.find(c => c.id === chId) || {}).label || chId },
      phases: ch.PHASES.map(p => ({ id: p.id, number: p.number, label: p.label, plainWhen: p.plainWhen })), items, hidden, chapters: CHAPTER_CHOICES });
  });
  // Drag-and-drop reorder (owner, 2026-11-18: "more user friendly and
  // modern"): the whole phase's new order in one save.
  router.put('/api/onboarding/admin/phases/:phaseId/order', authenticateToken, requireOffice, async (req, res) => {
    const b = req.body || {};
    const ch = T.CHAPTERS[String(b.chapter || '')];
    if (!ch || !ch.PHASES.some(p => p.id === req.params.phaseId)) return res.status(400).json({ error: 'Choose a phase of this checklist.', code: 'PHASE_UNKNOWN' });
    const order = Array.isArray(b.ids) ? b.ids.map(String) : [];
    const all = await itemOverrides();
    const custom = T.customItemsFor(await customTasks(), { chapter: String(b.chapter) }, b.userId ? String(b.userId) : null);
    const inPhase = T.applyItemOverrides(ch.ITEMS.concat(custom), all, ch.PHASES, ch.LEGACY_PHASE).filter(x => x.phase === req.params.phaseId).map(x => x.id);
    if (order.some(id => !inPhase.includes(id))) return res.status(400).json({ error: 'That list has a task from another phase.', code: 'ORDER_MISMATCH' });
    // Anything not sent keeps its place after the ones that were.
    const full = order.concat(inPhase.filter(id => !order.includes(id)));
    const who = { byName: req.user.name || req.user.email, at: nowIso() };
    full.forEach((id, k) => { all[id] = Object.assign({}, all[id] || {}, { order: (k + 1) * 10 }, who); });
    await db.set(OVERRIDES, all);
    await logActivity(req.user.id, req.user.name, 'onboarding_phase_reordered', 'onboarding', req.params.phaseId, { count: order.length });
    return res.json({ ok: true });
  });
  router.delete('/api/onboarding/admin/items/:id/override', authenticateToken, requireOffice, async (req, res) => {
    const id = String(req.params.id);
    const all = await itemOverrides();
    delete all[id];
    await db.set(OVERRIDES, all);
    await logActivity(req.user.id, req.user.name, 'onboarding_item_restored', 'onboarding', id, {});
    return res.json({ ok: true });
  });

  router.put('/api/onboarding/admin/instructions/:id', authenticateToken, requireOffice, async (req, res) => {
    const id = String(req.params.id);
    if (!T.findItem(id) && !findModule(id) && !(await customTasks()).some(t => t.id === id)) return res.status(404).json({ error: 'No such item or training.', code: 'INSTRUCTIONS_UNKNOWN' });
    const text = trim((req.body || {}).text, 2000);
    const all = await instructions();
    if (text) all[id] = { text, byName: req.user.name || req.user.email, at: nowIso() }; else delete all[id];
    await db.set(INSTRUCTIONS, all);
    await logActivity(req.user.id, req.user.name, 'onboarding_instructions_edited', 'onboarding', id, {});
    return res.json({ ok: true });
  });
  // The office's next step, note and policy line for a training (2026-11-10).
  router.put('/api/onboarding/admin/library/:moduleId/office', authenticateToken, requireOffice, async (req, res) => {
    const m = await moduleOr404(req, res); if (!m) return;
    return saveMaterial(req, res, m, (e) => TM.setOffice(e, req.body, officeActor(req), nowIso()), { action: 'office_fields_set' });
  });
  router.get('/api/onboarding/admin/library/:moduleId/material', authenticateToken, requireOffice, async (req, res) => {
    const m = await moduleOr404(req, res); if (!m) return;
    const sops = await sopState();
    return res.json(await materialBody(m.id, TM.materialFor(m, (await materials())[m.id] || null, sops.ids)));
  });
  router.get('/api/onboarding/admin/library/:moduleId/material/files/:fileId', authenticateToken, requireOffice, async (req, res) => {
    const m = await moduleOr404(req, res); if (!m) return;
    return sendMaterialFile(req, res, m.id);
  });
  router.post('/api/onboarding/admin/library/:moduleId/material/links', authenticateToken, requireOffice, async (req, res) => {
    const m = await moduleOr404(req, res); if (!m) return;
    return saveMaterial(req, res, m, (e) => TM.addLink(e, req.body, officeActor(req), nowIso(), uuidv4()), { action: 'link_added' });
  });
  router.delete('/api/onboarding/admin/library/:moduleId/material/links/:linkId', authenticateToken, requireOffice, async (req, res) => {
    const m = await moduleOr404(req, res); if (!m) return;
    return saveMaterial(req, res, m, (e) => TM.remove(e, 'links', req.params.linkId, officeActor(req), nowIso()), { action: 'link_removed' });
  });
  router.put('/api/onboarding/admin/library/:moduleId/material/note', authenticateToken, requireOffice, async (req, res) => {
    const m = await moduleOr404(req, res); if (!m) return;
    return saveMaterial(req, res, m, (e) => TM.setNote(e, (req.body || {}).note, officeActor(req), nowIso()), { action: 'note_set' });
  });
  router.post('/api/onboarding/admin/library/:moduleId/material/files', authenticateToken, requireOffice, upload.single('file'), async (req, res) => {
    const m = await moduleOr404(req, res); if (!m) return;
    if (!req.file) return res.status(400).json({ error: 'Choose a file.', code: 'NO_FILE' });
    const prepared = staffDocs.prepareStaffDocument({ buffer: req.file.buffer, fileName: req.file.originalname, detectFileType, maxBytes: STAFF_MAX, keyPrefix: m.id });
    if (!prepared.ok) return res.status(prepared.status).json({ error: prepared.error, code: prepared.code });
    let stored;
    try {
      stored = await drive.uploadStaffDocumentFile(TRAINING_FOLDER, `${m.id} ${m.title}`.slice(0, 120), prepared.safeName, req.file.buffer, prepared.mime);
    } catch (err) {
      // A storage failure REFUSES the upload: a row pointing at nothing would
      // read as material staff could open.
      return res.status(502).json({ error: 'We could not store that file. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE',
        detail: drive.describeDriveError ? drive.describeDriveError(err).reason : null });
    }
    const file = { id: uuidv4(), name: trim(req.file.originalname || prepared.safeName, 200), mime: prepared.mime, driveFileId: stored.fileId || stored.id || null };
    return saveMaterial(req, res, m, (e) => TM.addFile(e, file, officeActor(req), nowIso()), { action: 'file_added' });
  });
  router.delete('/api/onboarding/admin/library/:moduleId/material/files/:fileId', authenticateToken, requireOffice, async (req, res) => {
    const m = await moduleOr404(req, res); if (!m) return;
    return saveMaterial(req, res, m, (e) => TM.remove(e, 'files', req.params.fileId, officeActor(req), nowIso()), { action: 'file_removed' });
  });

  // ---- the daily and weekly sweep (2026-11-09) -----------------------------
  //
  // It rides the notification scanner that already runs rather than a timer of
  // its own. That is the opposite call to the to-do reminders, and the reason
  // is the precision each one needs: a to-do names its own MINUTE, so a
  // 30-minute scan is a broken promise there. Onboarding is a morning digest
  // and a Monday roll-up, so the scanner's cadence is finer than the promise
  // and the keys below hold each notice to one.
  //
  // Judged on GEORGIA'S date and hour, never the container's: UTC is already
  // tomorrow for four hours of every evening, so a 9am send would fire at 4am
  // and a Monday roll-up would go out on Sunday night.
  // Takes the date and the hour so a caller can state them, the same shape
  // `renewals` and `notices` have. Defaults to GEORGIA'S clock, which is what
  // the scanner uses; a test that had to run at 9am Eastern to mean anything
  // would be a test that mostly means nothing.
  async function sweepOnboardingNotices({ today: todayIn, hourEt: hourIn } = {}) {
    try {
      const n = notifier(); if (!n) return { sent: 0, reason: 'no notifier' };
      const parts = practiceTime.zonedParts(new Date());
      const todayYmd = todayIn || (parts && parts.isoDate) || null;
      const hourEt = Number.isFinite(hourIn) ? hourIn : (parts ? parts.hour : null);
      if (!todayYmd || !N.sendHourReached(hourEt)) return { sent: 0, reason: 'before the send hour' };

      const rows = await all();
      const users = await getUsers();
      const office = await officeRecipients();
      const myUrl = await myCta();
      const officeUrl = await officeCta();
      let sent = 0;

      // ---- 1. HER daily digest, and the office's credential milestones ----
      const overview = [];
      for (const rec of rows) {
        const her = users.find(u => String(u.id) === String(rec.userId)) || null;
        let track;
        try { track = await buildFor(rec, 'office'); } catch (e) { console.error('[ONB] track failed for', rec.userId, e.message); continue; }
        const digest = N.digestFor(track);

        // ONE EMAIL A DAY, and never an empty one: a daily email that says
        // "nothing to do" is how a daily email stops being read.
        // NOT WHILE HER ACCESS IS HELD (2026-12-02, found walking Kathryn's
        // offer end to end). Until she signs every agreement and the office
        // releases My GFC, the link in this email opens a page she cannot
        // reach, and the list leads with the agreements she is signing right
        // now. The offer email and the access-ready email are what she hears
        // in that window; the digest starts the morning after release.
        const held = her && require('../staffOffers').accessHeld(her);
        if (her && her.email && digest.total > 0 && !held) {
          const out = await n.staffOnboardingDigest({
            user: her, digest, ctaUrl: myUrl, dedupeId: N.digestKey(rec.userId, todayYmd)
          });
          sent += out.notified || 0;
        }

        // The office hears about each credential at its own milestones, so a
        // licence 30 days out is announced once at 30 and again at 14 rather
        // than every morning in between.
        for (const cred of digest.expiring) {
          const milestone = N.officeMilestone(cred.daysLeft);
          if (milestone === null) continue;
          // Once lapsed the key carries the DATE as well, so a stop-work
          // condition is repeated daily instead of announced once.
          const key = N.expiryKey(rec.userId, cred.id, milestone === 0 ? `0:${todayYmd}` : milestone);
          for (const u of office) {
            const out = await n.staffCredentialExpiring({
              user: u, staffName: rec.userName || (her && her.name) || 'A staff member', staffUserId: rec.userId,
              credential: cred, milestone, ctaUrl: officeUrl, dedupeId: key
            });
            sent += out.notified || 0;
          }
        }

        overview.push({
          userId: rec.userId, name: rec.userName || (her && her.name) || null,
          startDate: (rec.inputs || {}).startDate || null,
          waitingOnHer: (track.counts || {}).waitingOnHer || 0,
          waitingOnOffice: (track.items || []).filter(i => i.next && !i.next.hers && i.status !== T.STATUS.COMPLETE && i.status !== T.STATUS.NOT_APPLICABLE).length,
          renewalsDue: (track.counts || {}).renewalsDue || 0,
          expired: (track.items || []).filter(i => i.status === T.STATUS.EXPIRED).length
        });
      }

      // ---- 2. the office's weekly roll-up ---------------------------------
      if (N.isWeeklyDay(todayYmd) && office.length) {
        const notStarted = users.filter(u => (u.hasClinicalAccess || ONBOARDED_TYPES.includes(accountTypes.accountTypeOf(u)))
          && u.accountStatus !== 'inactive' && !rows.some(r => String(r.userId) === String(u.id)))
          .map(u => ({ userId: u.id, name: u.name || u.email }));
        const rollup = N.weeklyFor(overview, todayYmd, notStarted);
        if (rollup.total > 0) {
          for (const u of office) {
            const out = await n.staffOnboardingWeekly({ user: u, rollup, ctaUrl: officeUrl, dedupeId: N.weeklyKey(u.id, todayYmd) });
            sent += out.notified || 0;
          }
        }
      }

      if (sent) console.log(`[ONB] Queued ${sent} onboarding/credentialing notice(s) for ${todayYmd}.`);
      return { sent };
    } catch (err) {
      console.error('[ONB] onboarding notice sweep failed (non-fatal):', err.message);
      return { sent: 0, reason: err.message };
    }
  }

  // Exposed for the scanner, the way messaging exposes its SMS drain.
  router.notices = { sweepOnboardingNotices };

  return router;
};

module.exports.COLLECTIONS = { RECORDS, EVENTS, REVIEWS, MATERIALS, DOCUMENT_LINKS: DL.COLLECTION };
module.exports.defaultChapterFor = defaultChapterFor;
