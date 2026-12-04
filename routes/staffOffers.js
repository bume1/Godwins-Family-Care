// ============================================================================
// THE OFFER LETTER, FIRST (owner, 2026-11-19). staffOffers.js holds the rules;
// this file holds the routes.
//
//   Office (admin, or anyone holding the onboarding module):
//     GET  /api/onboarding/admin/people/:userId/offer              where it stands
//     POST /api/onboarding/admin/people/:userId/offer              send (or a new version)
//     POST /api/onboarding/admin/people/:userId/offer/resend-link  email the link again
//     POST /api/onboarding/admin/offer-fields                       the blanks in each PDF, and whose
//     POST /api/onboarding/admin/people/:userId/offer/countersign  GFC's signatory signs its lines
//     POST /api/onboarding/admin/people/:userId/offer/release      open their access (guided access)
//   The new hire:
//     GET  /api/my/offer                                            their offer
//     POST /api/my/offer/decline                                    decline, with a note
//
// SENDING REUSES WHAT EXISTS. The PDF becomes an ordinary document send to one
// person (staff_document_sends), attached to the chapter's offer item exactly
// as "Upload the Document They Sign" attaches one, so they sign it in the same
// viewer and the signing completes the item and files the signed copy through
// the existing sign route. Nothing here signs anything.
// ============================================================================
'use strict';

const express = require('express');
const multer = require('multer');
const accountTypes = require('../accountTypes');
const T = require('../onboarding/track');
const SO = require('../staffOffers');
const signedDocument = require('../onboarding/signedDocument');
const AF = require('../onboarding/agreementFields');
const staffFolders = require('../onboarding/staffFolders');
const staffDocs = require('../staffDocuments');
const links = require('../appLinks');

const SENDS = 'staff_document_sends';
const RECORDS = 'onboarding_records';
const EVENTS = 'onboarding_events';
const STAFF_TYPES = Object.freeze(['admin', 'manager', 'coordinator', 'billing', 'provider', 'rn', 'lcsw', 'lmsw', 'caregiver', 'liaison']);

// Attaching a document to an item is the office issuing it: the office steps
// before hers are recorded now, the same rule the attach route follows.
// `also` (2026-12-02): a second document on the same item, e.g. the
// employment agreement beside the offer letter on "Offer letter and
// employment agreement". Her step is done only once every one is signed.
function attachToItem(rec, item, send, officeActor, now, also) {
  rec.items = rec.items || {};
  const st = rec.items[item.id] = rec.items[item.id] || {};
  const entry = { sendId: send.id, action: send.action, title: send.title };
  if (also && st.document) { st.alsoDocuments = (st.alsoDocuments || []).concat([entry]); return st; }
  st.document = entry;
  delete st.alsoDocuments;
  const hersAt = item.steps.findIndex(x => x.actor === 'NEW_HIRE');
  for (let i = 0; i < hersAt; i++) {
    if ((st.steps || {})[i]) continue;
    try { Object.assign(st, T.recordStep(item, st, i, officeActor, { source: 'Document sent in the app', verifiedOn: now.slice(0, 10) }, now)); } catch (_) { break; }
  }
  return st;
}

module.exports = function createStaffOfferRoutes(deps) {
  const { db, getUsers, invalidateUsersCache, logActivity, authenticateToken, uuidv4, drive, detectFileType, sessions } = deps;
  const router = express.Router();
  const nowIso = () => new Date().toISOString();
  const MAX = (deps.config && deps.config.STAFF_DOCUMENT_MAX_SIZE) || 25 * 1024 * 1024;
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX } });
  const notifier = () => {
    const n = typeof deps.notify === 'function' ? deps.notify() : deps.notify;
    if (!n) console.error('[OFFER] no notifier injected: the office was NOT emailed');
    return n || null;
  };
  const baseUrl = async () => (deps.getAppBaseUrl ? deps.getAppBaseUrl() : '');
  const isOffice = (u) => !!u && (u.role === 'admin' || accountTypes.hasModule(u, 'onboarding'));
  const requireOffice = (req, res, next) => (isOffice(req.user) ? next()
    : res.status(403).json({ error: 'This is the office\'s onboarding view.', code: 'ONBOARDING_OFFICE_ONLY' }));
  const isStaff = (u) => STAFF_TYPES.includes(accountTypes.accountTypeOf(u));
  // Who may RELEASE a new hire's access (owner, 2026-12-02: "my coordinators
  // or managers or admin"): the office types, or anyone with the onboarding module.
  const canRelease = (u) => !!u && u.accountStatus !== 'inactive' && (isOffice(u) || ['admin', 'manager', 'coordinator'].some(t => accountTypes.hasType(u, t)));
  // The office's signatories, for telling GFC's signature blocks from the
  // new hire's: everyone with the admin role.
  const officeNamesOf = (users) => users.filter(x => x && x.role === 'admin' && x.accountStatus !== 'inactive').map(x => x.name).filter(Boolean);
  const PARTY_WORDS = { hire: 'them', office: 'GFC', send: 'filled when sent', later: 'later (with the schedule)', skip: 'left blank', unknown: 'not placed' };
  // Each document's blanks, with the office's choices applied. `plan` is
  // { fieldId: party }.
  async function fieldsFor(buffer, hireName, officeNames, plan) {
    let found;
    try { found = await AF.detectFields(buffer, { hireName, officeNames }); }
    catch (e) { console.error('[OFFER] reading the PDF\'s lines failed:', e.message); found = []; }
    return AF.applyPlan(found, plan);
  }
  const publicField = (f) => ({ id: f.id, page: f.page, kind: f.kind, party: f.party, label: f.label, context: f.context || '', partyLabel: PARTY_WORDS[f.party] || f.party });

  async function saveUser(userId, mutate) {
    const users = await getUsers();
    const i = users.findIndex(u => String(u.id) === String(userId));
    if (i === -1) return null;
    mutate(users[i]);
    await db.set('users', users);
    if (invalidateUsersCache) invalidateUsersCache();
    return users[i];
  }
  async function event(row) {
    const rows = (await db.get(EVENTS)) || [];
    rows.push(Object.assign({ id: uuidv4(), at: nowIso() }, row));
    await db.set(EVENTS, rows);
  }
  // The office: an admin or an onboarding module holder, and the sender.
  async function tellOffice(kind, user, offer, actorId) {
    try {
      const n = notifier(); if (!n || !n[kind]) return 0;
      const cta = `${await baseUrl()}${links.staffOnboardingFor()}`;
      const all = await getUsers();
      const to = all.filter(u => u && u.email && u.accountStatus !== 'inactive' && (isOffice(u) || String(u.id) === String(offer.sentById)));
      let count = 0;
      for (const u of to) {
        const out = await n[kind]({ user: u, staffName: user.name || user.email, title: offer.title, note: offer.declineNote || null, ctaUrl: cta, actorId });
        count += (out && out.notified) || 0;
      }
      return count;
    } catch (e) { console.error(`[OFFER] ${kind} notice failed (non-fatal):`, e.message); return 0; }
  }

  // ---- the office ----------------------------------------------------------
  router.get('/api/onboarding/admin/people/:userId/offer', authenticateToken, requireOffice, async (req, res) => {
    const u = (await getUsers()).find(x => String(x.id) === String(req.params.userId));
    if (!u) return res.status(404).json({ error: 'No such person.', code: 'PERSON_UNKNOWN' });
    const offer = SO.publicOffer(u.offer);
    if (offer) {
      const sends = (await db.get(SENDS)) || [];
      for (const d of offer.docs) {
        const s = sends.find(x => x.id === d.sendId);
        const fields = (s && s.fields) || [];
        d.fields = AF.summarize(fields);
        d.needsCountersign = fields.some(f => f.party === 'office');
        d.officeSigner = (fields.find(f => f.party === 'office' && f.context) || {}).context || null;
      }
      // The held modules, by name, for the release panel.
      offer.held = offer.heldModules.map(id => { const m = accountTypes.MODULES.find(x => x.id === id); return { id, label: m && m.link ? m.link.name : id }; });
      offer.canRelease = canRelease(req.user);
    }
    return res.json({ offer });
  });

  // THE BLANKS IN EACH DOCUMENT (owner, 2026-12-02), read before sending so
  // the office sees every line and who fills it, and can place any the app
  // could not. Nothing is stored.
  router.post('/api/onboarding/admin/offer-fields', authenticateToken, requireOffice, (req, res, next) => upload.fields([{ name: 'files', maxCount: 8 }])(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: `File exceeds the ${Math.round(MAX / (1024 * 1024))} MB limit.`, code: 'DOC_TOO_LARGE' });
    return next(err);
  }), async (req, res) => {
    const files = (req.files && req.files.files) || [];
    if (!files.length) return res.status(400).json({ error: 'Attach the documents to read.', code: 'NO_FILE' });
    const hireName = String((req.body || {}).hireName || '').slice(0, 160);
    const officeNames = officeNamesOf(await getUsers());
    const out = [];
    for (const f of files) {
      const fields = await fieldsFor(f.buffer, hireName, officeNames, null);
      out.push({ fileName: f.originalname, fields: fields.map(publicField), summary: AF.summarize(fields) });
    }
    return res.json({ documents: out });
  });

  // One offer, one or more documents (owner, 2026-12-02: every agreement
  // signed up front). The form sends `files` (several) with `titles` and
  // `roles` in the same order, or the original single `file`. A role says
  // which checklist item the document is filed on: 'offer', 'contract' (a
  // hybrid clinician's exam contract) or '' (signed with the offer, filed to
  // their Documents). The first document is the offer item's unless told.
  const MAX_DOCS = 8;
  const listField = (v) => {
    if (v === undefined || v === null) return [];
    if (Array.isArray(v)) return v.map(String);
    const t = String(v);
    if (t.trim().startsWith('[')) { try { const a = JSON.parse(t); if (Array.isArray(a)) return a.map(x => String(x == null ? '' : x)); } catch (_) { /* a plain title */ } }
    return [t];
  };
  router.post('/api/onboarding/admin/people/:userId/offer', authenticateToken, requireOffice, (req, res, next) => upload.fields([{ name: 'file', maxCount: 1 }, { name: 'files', maxCount: MAX_DOCS }])(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: `File exceeds the ${Math.round(MAX / (1024 * 1024))} MB limit.`, code: 'DOC_TOO_LARGE' });
    if (err.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ error: `Send at most ${MAX_DOCS} documents with an offer.`, code: 'OFFER_TOO_MANY_DOCS' });
    return next(err);
  }), async (req, res) => {
    try {
      const users = await getUsers();
      const u = users.find(x => String(x.id) === String(req.params.userId));
      if (!u) return res.status(404).json({ error: 'No such person.', code: 'PERSON_UNKNOWN' });
      if (!isStaff(u)) return res.status(400).json({ error: 'Offer letters go to staff accounts.', code: 'OFFER_NOT_STAFF' });
      if (!u.email || /@placeholder\./i.test(u.email)) return res.status(400).json({ error: 'Add their email first: the offer link is emailed.', code: 'OFFER_NO_EMAIL' });
      if (u.offer && u.offer.status === 'signed' && !(req.body && req.body.newVersion === 'true')) {
        return res.status(409).json({ error: 'They have already signed their offer. Send a new version only if the terms changed.', code: 'OFFER_ALREADY_SIGNED' });
      }
      const body = req.body || {};
      const files = ((req.files && req.files.file) || []).concat((req.files && req.files.files) || []);
      if (!files.length) return res.status(400).json({ error: 'Attach the offer letter as a PDF.', code: 'NO_FILE' });
      for (const f of files) {
        const isPdf = (detectFileType ? detectFileType(f.buffer) : null) === 'application/pdf' || String(f.buffer.slice(0, 5)) === '%PDF-';
        if (!isPdf) return res.status(400).json({ error: `Send ${files.length > 1 ? 'every document' : 'the offer'} as a PDF, so it can be signed and filed.`, code: 'DOC_NOT_PDF' });
      }
      const title = String(body.title || '').trim().slice(0, 200) || 'Offer letter';
      const titles = listField(body.titles);
      const roles = listField(body.roles);
      // The office's choices for lines the app could not place, one object per document.
      let fieldPlans = [];
      try { const v = JSON.parse(String(body.fieldPlans || '[]')); if (Array.isArray(v)) fieldPlans = v; } catch (_) { /* none */ }

      // Their checklist: opened now if it was not, without the "your
      // onboarding is ready" email (the offer email is their first contact).
      const recs = (await db.get(RECORDS)) || [];
      let rec = recs.find(r => String(r.userId) === String(u.id));
      const created = !rec;
      if (!rec) {
        rec = { id: uuidv4(), userId: String(u.id), userName: u.name || u.email, createdAt: nowIso(),
          inputs: T.normalizeInputs({ chapter: deps.defaultChapterFor(u) }), items: {}, training: {}, determinations: {} };
        rec.inputs.relationship = (T.CHAPTERS[rec.inputs.chapter] && T.CHAPTERS[rec.inputs.chapter].CHAPTER.relationship) || 'W2';
      }
      const chapter = rec.inputs && rec.inputs.chapter;
      const itemId = SO.offerItemFor(chapter);
      const item = itemId ? T.findItem(itemId) : null;
      if (!item) return res.status(409).json({ error: 'This checklist has no offer letter (a student placement, for example).', code: 'OFFER_NO_ITEM' });

      // Each document's title and checklist item, checked before anything is stored.
      const plan = [];
      for (let n = 0; n < files.length; n++) {
        const role = roles[n] !== undefined ? String(roles[n]) : (n === 0 ? 'offer' : '');
        if (!SO.DOC_ROLES.includes(role)) return res.status(400).json({ error: 'Each document is filed on the offer item, the NDA item, the exam contract item, or no item.', code: 'OFFER_DOC_ROLE_INVALID' });
        const docItemId = SO.itemForRole(role, chapter);
        if (role === 'contract' && !docItemId) return res.status(400).json({ error: 'This checklist has no exam contract item. Only a hybrid clinician (employed and contracted) has one.', code: 'OFFER_NO_CONTRACT_ITEM' });
        if (role === 'nda' && !docItemId) return res.status(400).json({ error: 'This checklist has no NDA item. A contractor\'s confidentiality terms are in their contractor agreement.', code: 'OFFER_NO_NDA_ITEM' });
        const docTitle = String(titles[n] || '').trim().slice(0, 200) || (files.length === 1 ? title : `${title} (${n + 1} of ${files.length})`);
        plan.push({ file: files[n], role, itemId: docItemId, title: docTitle });
      }
      if (!plan.some(p => p.role === 'offer')) return res.status(400).json({ error: 'One document must be the offer letter, filed on the offer item.', code: 'OFFER_NO_OFFER_DOC' });

      // EVERY BLANK HAS AN OWNER (owner, 2026-12-02: "I don't want anything to
      // be missed"). A line nobody was given refuses the send, naming it. The
      // document's own date is filled now, with today's date.
      const officeNames = officeNamesOf(users);
      const nowForDate = nowIso();
      for (let n = 0; n < plan.length; n++) {
        const p = plan[n];
        p.fields = await fieldsFor(p.file.buffer, u.name || '', officeNames, fieldPlans[n] && typeof fieldPlans[n] === 'object' ? fieldPlans[n] : null);
        const open = p.fields.filter(f => f.party === 'unknown');
        if (open.length) {
          return res.status(400).json({ error: `"${p.title}" has ${open.length} line${open.length === 1 ? '' : 's'} with no owner (page ${[...new Set(open.map(f => f.page))].join(', ')}). Say who fills ${open.length === 1 ? 'it' : 'each one'} before sending.`, code: 'OFFER_FIELDS_UNASSIGNED', fileIndex: n, fields: open.map(publicField) });
        }
        if (p.fields.some(f => f.party === 'send')) {
          try { p.file.buffer = await AF.stampFields(p.file.buffer, p.fields, 'send', { dateLabel: AF.dateLabel(nowForDate) }); }
          catch (e) { return res.status(400).json({ error: `"${p.title}" could not be dated. Check it opens as a normal PDF.`, code: 'OFFER_STAMP_FAILED' }); }
        }
      }

      const stored = [];
      for (const p of plan) {
        const prepared = staffDocs.prepareStaffDocument({ buffer: p.file.buffer, fileName: p.file.originalname, detectFileType, maxBytes: MAX, keyPrefix: 'offer' });
        if (!prepared.ok) return res.status(prepared.status).json({ error: prepared.error, code: prepared.code });
        try {
          stored.push({ prepared, out: await drive.uploadStaffDocumentFile('GFC Documents to Sign', 'Sent', prepared.safeName, p.file.buffer, 'application/pdf') });
        } catch (err) {
          return res.status(502).json({ error: 'We could not store that offer. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE' });
        }
      }
      const now = nowIso();
      const sends = (await db.get(SENDS)) || [];
      // A new version replaces the old one: every unsigned document of it is
      // withdrawn, so none can be signed by mistake. Signed copies stay filed.
      if (u.offer && u.offer.status !== 'signed') {
        const oldDocs = SO.docsOf(u.offer);
        for (const d of oldDocs) {
          if (d.signedAt) continue;
          const old = sends.find(s => s.id === d.sendId && !s.removedAt);
          if (old) Object.assign(old, { removedAt: now, removedByName: req.user.name || req.user.email, removedReason: 'new_offer_version' });
        }
      }
      const note = String(body.note || '').trim().slice(0, 1000) || null;
      const made = plan.map((p, n) => {
        const send = { id: `send_${uuidv4().replace(/-/g, '').slice(0, 12)}`, title: p.title, note,
          action: 'sign', fileName: String(p.file.originalname || stored[n].prepared.safeName).slice(0, 200), driveFileId: stored[n].out.fileId || stored[n].out.id || null,
          sha256: signedDocument.sha256(p.file.buffer), scope: { userId: String(u.id) }, offer: true,
          fields: p.fields && p.fields.length ? p.fields : undefined,
          offerPart: plan.length > 1 ? { index: n + 1, of: plan.length } : undefined,
          createdById: String(req.user.id), createdByName: req.user.name || req.user.email, createdAt: now, removedAt: null };
        if (!send.offerPart) delete send.offerPart;
        if (!send.fields) delete send.fields;
        sends.push(send);
        return { send, plan: p };
      });
      await db.set(SENDS, sends);

      const officeActor = { id: req.user.id, name: req.user.name || req.user.email, isOffice: true };
      const reSending = !!(u.offer && u.offer.status !== 'signed');
      const attached = new Set();
      for (const m of made) {
        if (!m.plan.itemId) continue;
        const def = T.findItem(m.plan.itemId);
        if (!def) continue;
        // Several documents may complete one item (the offer letter and the
        // employment agreement): the first is its document, the rest ride along.
        attachToItem(rec, def, m.send, officeActor, now, attached.has(def.id));
        attached.add(def.id);
        // Re-sending clears her step on the item so the new version is what she signs.
        const st = rec.items[def.id];
        const hersAt = def.steps.findIndex(x => x.actor === 'NEW_HIRE');
        if (reSending && st.steps && st.steps[hersAt]) delete st.steps[hersAt];
      }
      rec.updatedAt = now;
      if (created) recs.push(rec);
      await db.set(RECORDS, recs);

      const prevStatus = u.offer ? u.offer.status : null;
      const docs = made.map(m => ({ sendId: m.send.id, itemId: m.plan.itemId, title: m.send.title }));
      const lead = made.find(m => m.plan.role === 'offer');
      const saved = await saveUser(u.id, (x) => {
        x.offer = SO.sentState(x.offer || null, { docs, title, actor: officeActor, now });
        // The offer item's document leads: `sendId`/`itemId` name it.
        x.offer.sendId = lead.send.id; x.offer.itemId = lead.plan.itemId;
        // A declined offer switched the account off; a new version switches it back on.
        if (prevStatus === 'declined') x.accountStatus = 'active';
      });
      await event({ userId: String(u.id), type: prevStatus ? 'offer_new_version' : 'offer_sent', itemId: lead.plan.itemId, sendId: lead.send.id, sendIds: docs.map(d => d.sendId), byId: req.user.id, byName: req.user.name });
      await logActivity(req.user.id, req.user.name || req.user.email, prevStatus ? 'offer_new_version_sent' : 'offer_sent', 'user', String(u.id), { sendId: lead.send.id, itemId: lead.plan.itemId, documents: docs.length });

      // Someone who already signed an offer once (a change of terms) gets it in
      // My Documents like any document; a new hire gets the set-password link.
      let delivered;
      if (SO.offerPending(saved)) {
        delivered = await deps.issueOfferLink(saved);
      } else {
        const n = notifier();
        const out = n && n.staffDocumentSent ? await n.staffDocumentSent({ user: saved, title, action: 'sign', sendId: lead.send.id,
          ctaUrl: `${await baseUrl()}${links.documentsFor(saved)}`, actorId: req.user.id }) : null;
        delivered = { ok: !!(out && out.notified), channel: 'documents' };
      }
      return res.json({ ok: true, offer: SO.publicOffer(saved.offer), emailed: !!(delivered && delivered.ok), channel: delivered ? delivered.channel : null });
    } catch (e) {
      console.error('[OFFER] send failed:', e);
      return res.status(500).json({ error: 'The offer could not be sent. Please try again.', code: 'OFFER_SEND_FAILED' });
    }
  });

  router.post('/api/onboarding/admin/people/:userId/offer/resend-link', authenticateToken, requireOffice, async (req, res) => {
    const u = (await getUsers()).find(x => String(x.id) === String(req.params.userId));
    if (!u || !u.offer) return res.status(404).json({ error: 'No offer has been sent to this person.', code: 'OFFER_NONE' });
    if (!SO.offerPending(u)) return res.status(409).json({ error: 'There is no unsigned offer waiting on them.', code: 'OFFER_NOT_PENDING' });
    const out = await deps.issueOfferLink(u);
    await logActivity(req.user.id, req.user.name || req.user.email, 'offer_link_resent', 'user', String(u.id), {});
    return res.json({ ok: true, emailed: !!(out && out.ok) });
  });

  // ---- GFC's countersignature (owner, 2026-12-02) ----------------------------
  // Once they have signed every agreement, GFC's named signatory signs GFC's
  // lines in the app. Each document's signed copy gets GFC's signature and
  // date on GFC's lines and a countersignature record page, and the fully
  // executed copy files to their Documents beside the copy they signed.
  // Only the person named on GFC's lines may sign them.
  const hashIp = (req) => require('crypto').createHash('sha256').update(`gfc-sign:${req.ip || ''}`).digest('hex').slice(0, 24);
  router.post('/api/onboarding/admin/people/:userId/offer/countersign', authenticateToken, requireOffice, async (req, res) => {
    try {
      const users = await getUsers();
      const u = users.find(x => String(x.id) === String(req.params.userId));
      if (!u || !u.offer) return res.status(404).json({ error: 'No offer has been sent to this person.', code: 'OFFER_NONE' });
      if (!SO.allSigned(u.offer)) return res.status(409).json({ error: 'They have not signed every agreement yet. GFC countersigns after they do.', code: 'OFFER_NOT_SIGNED' });
      const b = req.body || {};
      const printedName = String(b.printedName || '').trim().slice(0, 160);
      const sig = String(b.signaturePng || '');
      if (!printedName) return res.status(400).json({ error: 'Type your full name.', code: 'NAME_REQUIRED' });
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sig)) return res.status(400).json({ error: 'Please sign in the box.', code: 'SIGNATURE_REQUIRED' });
      if (sig.length > 400000) return res.status(413).json({ error: 'That signature is too large to store.', code: 'SIGNATURE_TOO_LARGE' });
      const sends = (await db.get(SENDS)) || [];
      const signings = (await db.get('staff_document_signings')) || [];
      const docsStore = (await db.get('caregiver_documents')) || [];
      const todo = SO.docsOf(u.offer).filter(d => !d.countersignedAt).map(d => ({ d, send: sends.find(x => x.id === d.sendId) }))
        .filter(x => x.send && (x.send.fields || []).some(f => f.party === 'office'));
      if (!todo.length) return res.status(409).json({ error: 'There is nothing left for GFC to countersign.', code: 'OFFER_NOTHING_TO_COUNTERSIGN' });
      // The signatory named on GFC's lines, and nobody else.
      for (const x of todo) {
        const named = [...new Set(x.send.fields.filter(f => f.party === 'office' && f.context).map(f => f.context))];
        if (named.length && !named.some(n => AF.mentions(n, req.user.name || ''))) {
          return res.status(403).json({ error: `"${x.send.title}" is signed for GFC by ${named[0]}. Only they can countersign it.`, code: 'COUNTERSIGN_NOT_SIGNATORY' });
        }
      }
      const recs = (await db.get(RECORDS)) || [];
      const rec = recs.find(r => String(r.userId) === String(u.id));
      const chapter = (rec && rec.inputs && rec.inputs.chapter) || 'C';
      const signedAt = nowIso();
      const label = new Date(signedAt).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'long', timeStyle: 'short' }) + ' Eastern';
      const title = String(b.title || '').trim().slice(0, 120);
      const done = [];
      for (const x of todo) {
        const signing = signings.filter(r => r.sendId === x.send.id && String(r.userId) === String(u.id)).pop();
        const row = signing && docsStore.find(r => r.id === signing.documentId);
        const rowFileId = row && (row.drive_file_id || row.driveFileId);
        if (!rowFileId) return res.status(409).json({ error: `The signed copy of "${x.send.title}" could not be found on their record.`, code: 'SIGNED_COPY_MISSING' });
        let signedPdf;
        try { signedPdf = await drive.downloadFileBuffer(rowFileId); }
        catch (e) { return res.status(502).json({ error: 'Their signed copy could not be opened just now. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE' }); }
        const built = await signedDocument.buildCountersignedCopy(signedPdf, { fields: x.send.fields, printedName, signaturePng: sig, signedAt, signedAtLabel: label,
          email: req.user.email, ipHash: hashIp(req), title, documentTitle: x.send.title });
        const fileName = `${x.send.title} - fully executed ${signedAt.slice(0, 10)}.pdf`.replace(/[\\/:*?"<>|]/g, '-');
        let stored;
        try { stored = await drive.uploadStaffDocumentFile(staffFolders.folderForChapter(chapter), staffFolders.personFolderName(u.name, u.id), fileName, built.bytes, 'application/pdf'); }
        catch (e) { return res.status(502).json({ error: 'We could not file the executed copy. Please try again.', code: 'FILE_STORAGE_UNAVAILABLE' }); }
        const documentId = `cgdoc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        docsStore.push(staffDocs.buildStaffDocumentRow({
          id: documentId, ownerId: String(u.id), ownerName: u.name, kind: 'signed_document', fileName, storedName: fileName,
          mime: 'application/pdf', sizeBytes: built.bytes.length, driveFileId: stored.fileId || stored.id || null, driveUrl: null,
          note: `Fully executed: ${x.send.title}`, status: 'accepted',
          uploadedById: req.user.id, uploadedByName: printedName, uploadedByOffice: true,
          extra: { document_send_id: x.send.id, countersigned: true }
        }));
        Object.assign(x.send, { countersignedAt: signedAt, countersignedById: String(req.user.id), countersignedByName: printedName, executedDocumentId: documentId });
        done.push({ sendId: x.send.id, documentId });
      }
      await db.set('caregiver_documents', docsStore);
      await db.set(SENDS, sends);
      const saved = await saveUser(u.id, (y) => { for (const d of done) y.offer = SO.countersignedState(y.offer, { sendId: d.sendId, actor: { name: printedName }, now: signedAt, documentId: d.documentId }); });
      await event({ userId: String(u.id), type: 'offer_countersigned', sendIds: done.map(d => d.sendId), byId: req.user.id, byName: req.user.name });
      await logActivity(req.user.id, req.user.name || req.user.email, 'offer_countersigned', 'user', String(u.id), { documents: done.length });
      return res.json({ ok: true, countersigned: done.length, offer: SO.publicOffer(saved.offer) });
    } catch (e) {
      console.error('[OFFER] countersign failed:', e);
      return res.status(500).json({ error: 'The countersignature could not be saved. Please try again.', code: 'COUNTERSIGN_FAILED' });
    }
  });

  // ---- GUIDED ACCESS: the office opens it (owner, 2026-12-02) ---------------
  // "There has to be an additional step for my coordinators or managers or
  // admin ... that releases the core modules to them." The first release
  // opens My GFC (the gate lifts); `modules` are any held modules opened
  // with it. Later releases open more.
  router.post('/api/onboarding/admin/people/:userId/offer/release', authenticateToken, async (req, res) => {
    if (!canRelease(req.user)) return res.status(403).json({ error: 'A coordinator, manager or admin releases a new hire\'s access.', code: 'RELEASE_NOT_ALLOWED' });
    const users = await getUsers();
    const u = users.find(x => String(x.id) === String(req.params.userId));
    if (!u || !u.offer) return res.status(404).json({ error: 'No offer has been sent to this person.', code: 'OFFER_NONE' });
    if (String(u.id) === String(req.user.id)) return res.status(403).json({ error: 'Someone else releases your own access.', code: 'RELEASE_SELF' });
    const modules = Array.isArray((req.body || {}).modules) ? req.body.modules.map(String) : [];
    const next = SO.releasedState(u.offer, { modules, actor: { name: req.user.name || req.user.email } });
    if (!next) return res.status(409).json({ error: u.offer.everSigned ? 'Everything they signed for is already open.' : 'They have not signed every agreement yet.', code: 'RELEASE_NOTHING_HELD' });
    const first = !!u.offer.releasePending;
    const saved = await saveUser(u.id, (y) => { y.offer = next; });
    await event({ userId: String(u.id), type: first ? 'access_released' : 'modules_released', modules: modules, byId: req.user.id, byName: req.user.name });
    await logActivity(req.user.id, req.user.name || req.user.email, first ? 'staff_access_released' : 'staff_modules_released', 'user', String(u.id), { modules });
    let emailed = false;
    if (first) {
      try {
        const n = notifier();
        const out = n && n.staffAccessReleased ? await n.staffAccessReleased({ user: saved, ctaUrl: `${await baseUrl()}${SO.nextAfterSigning(accountTypes.accountTypeOf(saved))}`, actorId: req.user.id }) : null;
        emailed = !!(out && out.notified);
      } catch (e) { console.error('[OFFER] access notice failed (non-fatal):', e.message); }
    }
    return res.json({ ok: true, emailed, offer: SO.publicOffer(saved.offer) });
  });

  // ---- the new hire ----------------------------------------------------------
  router.get('/api/my/offer', authenticateToken, async (req, res) => {
    const u = (await getUsers()).find(x => String(x.id) === String(req.user.id));
    const o = u && u.offer;
    if (!o) return res.json({ offer: null, next: SO.nextAfterSigning(accountTypes.accountTypeOf(u)) });
    const all = (await db.get(SENDS)) || [];
    // Every document of the offer, in the order they are signed.
    const docs = SO.docsOf(o).map(d => {
      const send = all.find(s => s.id === d.sendId) || null;
      return send ? { id: send.id, title: send.title, note: send.note || null, action: 'sign', fileName: send.fileName, sentAt: send.createdAt,
        sentByName: send.createdByName || null, signedAt: d.signedAt || null } : null;
    }).filter(Boolean);
    return res.json({
      offer: SO.publicOffer(o),
      awaitingRelease: SO.awaitingRelease(u),
      docs,
      // The first one still to sign (the page before 2026-12-02 read only this).
      doc: docs.find(d => !d.signedAt) || docs[0] || null,
      firstName: String(u.preferredName || u.name || '').split(' ')[0] || null,
      next: SO.nextAfterSigning(accountTypes.accountTypeOf(u))
    });
  });

  router.post('/api/my/offer/decline', authenticateToken, async (req, res) => {
    const u = (await getUsers()).find(x => String(x.id) === String(req.user.id));
    if (!u || !u.offer || u.offer.status !== 'sent') return res.status(409).json({ error: 'There is no offer waiting on you.', code: 'OFFER_NOT_PENDING' });
    if (u.offer.everSigned) return res.status(409).json({ error: 'Talk to the office about a change to your terms.', code: 'OFFER_DECLINE_AFTER_SIGNED' });
    const note = String((req.body || {}).note || '');
    if (note.trim().length > SO.DECLINE_NOTE_MAX) return res.status(400).json({ error: `Keep the note under ${SO.DECLINE_NOTE_MAX} characters.`, code: 'OFFER_NOTE_TOO_LONG' });
    const saved = await saveUser(u.id, (x) => {
      x.offer = SO.declinedState(x.offer, { note });
      // Declining switches the account off. The office can send a new version.
      x.accountStatus = 'inactive';
    });
    // Every unsigned document of the offer is withdrawn so none can be signed after a decline.
    const sends = (await db.get(SENDS)) || [];
    let withdrew = false;
    for (const d of SO.docsOf(saved.offer)) {
      if (d.signedAt) continue;
      const s = sends.find(x => x.id === d.sendId && !x.removedAt);
      if (s) { Object.assign(s, { removedAt: nowIso(), removedByName: saved.name || saved.email, removedReason: 'offer_declined' }); withdrew = true; }
    }
    if (withdrew) await db.set(SENDS, sends);
    await event({ userId: String(u.id), type: 'offer_declined', sendId: saved.offer.sendId, byId: u.id, byName: u.name });
    // The note is theirs to the office: it goes in the email, not the activity log.
    await logActivity(u.id, u.name || u.email, 'offer_declined', 'user', String(u.id), { withNote: !!saved.offer.declineNote });
    await tellOffice('staffOfferDeclined', saved, saved.offer, u.id);
    if (sessions && sessions.revokeAllForUser) await sessions.revokeAllForUser(u.id, 'offer_declined');
    return res.json({ ok: true });
  });

  return router;
};

// Called by the sign route (routes/staffPortal.js) after any signing: settles
// the offer when the signed document is it. Returns where to go next, or null.
module.exports.settleOfferOnSign = async function settleOfferOnSign(deps, { userId, sendId, actorId }) {
  const { db, getUsers, invalidateUsersCache } = deps;
  const users = await getUsers();
  const i = users.findIndex(u => String(u.id) === String(userId));
  if (i === -1 || !users[i].offer) return null;
  // What their account type opens, held until the office releases it.
  const next = SO.signedState(users[i].offer, { sendId, holdModules: accountTypes.modulesFor(Object.assign({}, users[i], { offer: null })) });
  if (!next) return null;
  users[i].offer = next;
  await db.set('users', users);
  if (invalidateUsersCache) invalidateUsersCache();
  const u = users[i];
  // More agreements still to sign: back to the offer page, the gate holds,
  // and the office hears once, when the last one is signed.
  if (!SO.allSigned(next)) return '/offer';
  try {
    const n = typeof deps.notify === 'function' ? deps.notify() : deps.notify;
    if (n && n.staffOfferSigned) {
      const cta = `${deps.getAppBaseUrl ? await deps.getAppBaseUrl() : ''}${links.staffOnboardingFor()}`;
      const isOffice = (x) => !!x && (x.role === 'admin' || accountTypes.hasModule(x, 'onboarding'));
      for (const o of users.filter(x => x && x.email && x.accountStatus !== 'inactive' && (isOffice(x) || String(x.id) === String(next.sentById)))) {
        await n.staffOfferSigned({ user: o, staffName: u.name || u.email, title: next.title, ctaUrl: cta, actorId, awaitingRelease: SO.awaitingRelease(u) });
      }
    }
  } catch (e) { console.error('[OFFER] signed notice failed (non-fatal):', e.message); }
  // Guided access: they stay on the offer page, which tells them the office
  // will open their access.
  if (SO.awaitingRelease(u)) return '/offer';
  return SO.nextAfterSigning(accountTypes.accountTypeOf(u));
};
module.exports.attachToItem = attachToItem;
