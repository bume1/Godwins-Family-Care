// ============================================================================
// Messaging routes (Session 9)
// Spec: docs/GFC_Session9_ClaudeCode_Prompt.md — the channel matrix and the
//       visibility rules are normative there.
//
// Mounted from server.js with ONE require + ONE app.use, the same parallel-build
// protocol Sessions 6 and 7 followed. Dependencies are injected, so server.js
// holds no messaging state and this module stays probe-drivable.
//
// KV collections owned here (snake_case rows, id + *_id keys, keyed for the RDS
// migration — the convention roiRepository.js set and Sessions 6 and 7 kept):
//   message_threads   one row per conversation, scoped to ONE client
//   messages          one row per message, pointing at its thread
//
// It also APPENDS to `escalation_events` and `escalation_status_events`, which
// Session 6 owns. That is deliberate and the brief asks for it: a behavioral
// concern raised in a message and one raised from a visit log are the same
// event to the person who has to act on it, and two stores would mean two
// inboxes and one of them going unread. Session 6's shape is used exactly as
// merged, with `source` added to say which door it came through.
//
// NOT A CHAT SERVER. No read receipts beyond a per-user read mark, no typing
// indicators, no realtime push — out of scope by the brief. It rides the
// EXISTING notification queue; there is not a second one.
//
// Owner, 2026-09-29: messages carry FORMATTED TEXT (the six shapes in
// public/note-format.js, stored as `body_format: 'markup'`; an older message has
// no format and is plain) and up to five ATTACHMENTS (PDF, JPEG, PNG, typed by
// their bytes, stored privately in Drive, read back only through the route below
// after the thread's visibility rule, and audited). A Drive failure REFUSES the
// send: a message pointing at a file that does not exist is worse than none.
// ============================================================================

const express = require('express');
const links = require('../appLinks');   // where each person actually goes
const msg = require('../messagingRepository');
const caregiverRepo = require('../caregiverRepository');
const nf = require('../public/note-format.js');   // the message formatting: plain text for escalations and previews
const familyLinks = require('../familyLinks');   // POA is per patient; one family account can cover several
const quoSms = require('../quoSms');   // Care Team messages by text (owner, 2026-10-15)
const phoneLogin = require('../phoneLogin');   // phone sign-in: update notices by text (owner, 2026-11-18)
const chartComms = require('../chartCommunications');
const ringrxComms = require('../ringrxComms');   // the RingRx clinical line's calls and texts (owner, 2026-12-07)
const ringrx = require('../ringrx');
const inboundFax = require('../inboundFax');   // calls into the chart (owner, 2026-10-19)
const textHandoff = require('../textHandoff');   // patient texts handed to the right coordinator (owner, 2026-12-03)
const deactivated = require('../deactivated');   // deactivated clients are never offered (owner, 2026-12-03)
const clinicalRoles = require('../clinicalRoles');
const clinicalTasks = require('../clinicalTasks');

module.exports = function createMessagingRoutes(deps) {
  const { db, config, logActivity, queueNotification, getUsers, authenticateToken, uuidv4,
    upload, uploadLimiter, googledrive, detectFileType, contentDisposition } = deps;
  // Texting: the Quo client is injectable so a probe never reaches Quo.
  const smsClient = deps.smsClient || quoSms.createClient();
  const appBase = async () => {
    try { return String((deps.getAppBaseUrl ? await deps.getAppBaseUrl() : '') || '').replace(/\/+$/, ''); } catch (_) { return ''; }
  };
  // The STAFF message notice goes through the shared notifier, so "how much may
  // this email say" is answered once, by `transportAllowsDetail()`, rather than
  // restated here. A getter because the notifier is built further down
  // server.js than this router is registered; only ever called at request time.
  //
  // A MISSING NOTIFIER IS LOUD, NEVER SILENT. The notice is best-effort and must
  // not fail the send that triggered it, so this does not throw — but a wiring
  // slip that quietly stops telling staff a message is waiting is the exact
  // class of failure this repo keeps paying for.
  const notifier = () => {
    const n = typeof deps.notify === 'function' ? deps.notify() : null;
    if (!n) console.error('[MSG] no notifier injected — staff were NOT told a message is waiting');
    return n;
  };
  const router = express.Router();

  const ROLES = config.ROLES;
  const nowIso = () => new Date().toISOString();
  const readRows = async (key) => (await db.get(key)) || [];

  // ---- Identity ------------------------------------------------------------
  const freshUser = async (id) => (await getUsers()).find(u => u.id === id) || null;

  // The client a request is ABOUT. A client is their own; family resolve
  // through `familyOfClientId`; staff name one explicitly. Staff naming a
  // client they have no relationship to is caught by the visibility rules, not
  // here — this only answers "which client".
  const resolveClient = async (user, explicitClientId) => {
    const users = await getUsers();
    const byId = (id) => users.find(u => u.id === id && u.role === ROLES.CLIENT) || null;
    if (user.role === ROLES.CLIENT) return byId(user.id);
    if (user.role === ROLES.FAMILY) return byId(user.familyOfClientId);
    return explicitClientId ? byId(String(explicitClientId)) : null;
  };

  // A POA acts for the client (4.3). Read from the FRESH user record, never
  // from the token: a POA designation revoked this morning must not still be
  // acting this afternoon on a token minted last week.
  const isActingPoa = async (user, client) => {
    if (!user || user.role !== ROLES.FAMILY || !client) return false;
    const fresh = await freshUser(user.id);
    // POA is per patient (familyLinks.js), so it is asked of THIS client, never
    // read off the stored mirror fields, which describe only the first link.
    return familyLinks.isPoaFor(fresh, client.id);
  };

  // Is this client one the acting user may message about? Session 6 owns the
  // caregiver assignment rule, so it is called here rather than copied.
  const inScope = (user, client) => msg.clientInScope(user, client, {
    caregiverAssigned: caregiverRepo.isAssignedToCaregiver(user, client)
  });

  const requireMessagingRole = (req, res, next) => {
    // A family contact whose own HIPAA release has lapsed reads no care
    // information, and a conversation is care information (owner, 2026-11-18).
    if (req.user && req.user.familyReleaseExpired) {
      return res.status(403).json({ error: 'Your HIPAA release for this patient has expired, so access is paused. Call the office to renew it.', code: 'FAMILY_RELEASE_EXPIRED' });
    }
    if (msg.actorRole(req.user)) return next();
    return res.status(403).json({ error: 'This account cannot use messaging.', code: 'NO_MESSAGING_ROLE' });
  };

  // ---- Thread helpers ------------------------------------------------------
  const loadThread = async (id) => (await readRows('message_threads')).find(t => t && t.id === id) || null;

  const clientById = async (id) => (await getUsers()).find(u => u.id === id && u.role === ROLES.CLIENT) || null;

  // Every read of a single thread goes through this. It answers 404 for a
  // thread that does not exist and 403 for one that does and is not yours —
  // deliberately NOT an empty list, which would say "there is nothing here".
  const openThread = async (req, threadId) => {
    const thread = await loadThread(threadId);
    if (!thread) return { error: { status: 404, body: { error: 'Conversation not found.', code: 'THREAD_NOT_FOUND' } } };
    const client = await clientById(thread.client_id);
    const isPoa = await isActingPoa(req.user, client);
    const seen = msg.threadVisibility(req.user, thread, { client, isPoa });
    if (!seen.visible) {
      return { error: { status: 403, body: { error: seen.reason, code: seen.code } } };
    }
    return { thread, client, isPoa };
  };

  // Who should be on a new thread. Resolved from the client's care team at
  // creation and stored on the row, so a later care-team change does not
  // retroactively remove someone from a conversation they took part in.
  // `staffOnly` leaves out the patient's side (the client, family and POAs).
  const participantsFor = async (channelId, { user, client, staffOnly = false }) => {
    const users = await getUsers();
    const ids = new Set(user ? [user.id] : []);
    const add = (id) => { if (id) ids.add(id); };

    const channel = msg.channelById(channelId);
    const wants = (channel ? channel.participants : [])
      .filter(r => !(staffOnly || (channel && channel.staffOnly)) || (r !== msg.ROLE.CLIENT && r !== msg.ROLE.FAMILY));

    if (wants.includes(msg.ROLE.CLIENT) && client) add(client.id);
    if (wants.includes(msg.ROLE.CAREGIVER)) msg.assignedCaregiverIds(client).forEach(add);
    if (wants.includes(msg.ROLE.CLINICAL)) msg.assignedClinicianIds(client).forEach(add);
    // Every case manager on the care team: the assigned one, supporting case
    // managers and care coordinators (owner, 2026-10-15: "the entire clinical
    // team for that patient").
    if (wants.includes(msg.ROLE.CASE_MANAGER)) msg.caseManagerIds(client).forEach(add);
    if (wants.includes(msg.ROLE.FAMILY) && client) {
      familyLinks.familyFor(users, client.id, { activeOnly: false }).forEach(f => add(f.user.id));
    }
    if (wants.includes(msg.ROLE.ADMIN)) {
      users.filter(u => u.role === ROLES.ADMIN).forEach(u => add(u.id));
    }
    if (wants.includes(msg.ROLE.MANAGER)) {
      users.filter(u => u.isManager === true && (u.accountStatus || 'active') !== 'inactive').forEach(u => add(u.id));
    }
    // A POA is client-equivalent, so on a channel that names the client they are
    // on it too — otherwise they could read it and never be told it existed.
    if (!staffOnly && channel && channel.includesPoa && client) poaIdsFor(users, client).forEach(add);
    return [...ids];
  };

  // The client's designated POAs, from the FRESH user list.
  const poaIdsFor = (users, client) => familyLinks.familyFor(users, client.id, { poaOnly: true, activeOnly: false }).map(f => f.user.id);

  const publicThread = (t, me) => ({
    id: t.id,
    channel: t.channel,
    channelLabel: msg.threadTitle(t),
    withPatient: msg.withPatient(t.channel),
    // The yellow "Patient sees this" badge on the thread list (owner, 2026-10-16).
    patientFacing: msg.isPatientFacing(t),
    clientId: t.client_id,
    clientName: t.client_name,
    subject: t.subject,
    status: t.status,
    responseStatus: t.response_status || null,
    escalationEventId: t.escalation_event_id || null,
    startedByName: t.started_by_name,
    startedByRole: t.started_by_role,
    createdAt: t.created_at,
    lastMessageAt: t.last_message_at,
    lastMessagePreview: t.last_message_preview || '',
    participantCount: (t.participant_ids || []).length,
    unread: typeof me === 'number' ? me : 0
  });

  const publicMessage = (m) => ({
    id: m.id,
    threadId: m.thread_id,
    from: m.display_name,
    fromRole: m.from_role,
    // What the sender IS, stored when it was sent (owner, 2026-10-16); an
    // older message falls back to its coarse messaging role.
    fromRoleLabel: m.from_role_label || msg.ROLE_LABELS[m.from_role] || m.from_role,
    isPoa: m.from_role === 'POA',
    actingFor: m.acting_for || null,
    body: m.body,
    // Absent on a message written before formatting existed: that one is PLAIN
    // TEXT and must never be run through the formatter.
    format: m.body_format === 'markup' ? 'markup' : 'plain',
    attachments: (m.attachments || []).map(a => ({ id: a.id, name: a.name, mime: a.mime, size: a.size })),
    sentAt: m.sent_at,
    // Everyone reading the thread is told a message was changed after it was
    // sent (owner, 2026-10-14). Who changed it and what it said before stay in
    // the office record (`m.edits`), never on the screen.
    edited: !!m.edited_at,
    editedAt: m.edited_at || null,
    // 'sms' when the words arrived or left as a text on the office line.
    via: m.via || null,
    mine: false
  });

  // ---- Attachments ---------------------------------------------------------
  // multer/busboy hands back the filename decoded as latin1 while browsers send
  // UTF-8, so "José" arrives as "JosÃ©". Re-read the bytes; if that is not valid
  // UTF-8 the name really was latin1 and is left as it came.
  const utf8Name = (n) => {
    const raw = String(n || '');
    if (!/[\u0080-\u00ff]/.test(raw)) return raw;
    const fixed = Buffer.from(raw, 'latin1').toString('utf8');
    return fixed.includes('\ufffd') ? raw : fixed;
  };
  // Control characters and bidi/zero-width marks are removed: a right-to-left
  // override makes "fdp.exe" read as "exe.pdf" on a chip.
  const cleanName = (n) => utf8Name(n).replace(/[\\/\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '_').trim().slice(0, 120) || 'attachment';
  // The extension always says what the BYTES are, whatever the sender called it.
  const EXT_FOR_MIME = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png' };
  const nameForMime = (name, mime) => {
    const base = name.replace(/\.[A-Za-z0-9]{1,8}$/, '').slice(0, 110) || 'attachment';
    return base + (EXT_FOR_MIME[mime] || '');
  };
  // Files stored in Drive for a send that then fails AFTER storage (a write, the
  // audit row) would be orphaned: nothing points at them. Removed best-effort.
  const discardStored = async (attachments) => {
    for (const a of attachments || []) { try { await googledrive.deleteFile(a.drive_file_id); } catch (_) { /* best effort */ } }
  };
  const attachmentsEnabled = !!(upload && googledrive && detectFileType);

  // multipart/form-data carries files; a plain JSON post carries none. Multer
  // errors are turned into a sentence about the file, not a 500.
  const parseMessageBody = (req, res, next) => {
    if (!req.is('multipart/form-data')) return next();
    if (!attachmentsEnabled) {
      return res.status(415).json({ error: 'Attachments are not available right now.', code: 'ATTACHMENTS_UNAVAILABLE' });
    }
    const run = () => upload.array('files', msg.MAX_ATTACHMENTS + 1)(req, res, (err) => {
      if (!err) return next();
      const tooBig = err.code === 'LIMIT_FILE_SIZE';
      const tooMany = err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT';
      return res.status(400).json({
        error: tooBig ? `Each attachment is up to ${Math.round(config.MAX_FILE_SIZE / 1048576)} MB.`
          : tooMany ? `A message carries up to ${msg.MAX_ATTACHMENTS} attachments.`
          : 'That attachment could not be read.',
        code: tooBig ? 'ATTACHMENT_TOO_LARGE' : tooMany ? 'TOO_MANY_ATTACHMENTS' : 'ATTACHMENT_UNREADABLE'
      });
    });
    return uploadLimiter ? uploadLimiter(req, res, run) : run();
  };

  // Every file is typed by its BYTES and refused BEFORE any is stored; then each
  // is stored privately. If storage fails part-way the ones already stored are
  // removed and the send is refused — nothing is written pointing at a file that
  // is not there.
  const storeAttachments = async (client, files) => {
    const list = files || [];
    for (const f of list) {
      const mime = detectFileType(f.buffer);
      if (!mime || !msg.ATTACHMENT_MIMES.includes(mime)) {
        return { error: { status: 400, body: { error: `"${cleanName(f.originalname)}" is not a PDF, JPEG or PNG.`, code: 'ATTACHMENT_BAD_TYPE' } } };
      }
      f.__mime = mime;
    }
    const stored = [];
    try {
      for (const f of list) {
        const name = nameForMime(cleanName(f.originalname), f.__mime);
        const up = await googledrive.uploadMessageAttachmentFile((client && client.name) || 'Office', `msg_${Date.now()}_${uuidv4().slice(0, 8)}_${name}`, f.buffer, f.__mime);
        stored.push({ id: uuidv4(), name, mime: f.__mime, size: f.buffer.length, drive_file_id: up.fileId });
      }
    } catch (e) {
      console.error('[MESSAGING] attachment storage failed:', e.message);
      for (const a of stored) { try { await googledrive.deleteFile(a.drive_file_id); } catch (_) { /* best effort */ } }
      return { error: { status: 502, body: { error: 'We could not store that attachment, so the message was not sent. Please try again.', code: 'ATTACHMENT_STORAGE_UNAVAILABLE' } } };
    }
    return { attachments: stored };
  };

  // ==========================================================================
  // Which clients this user may message about — the picker behind every staff
  // screen. Without it a staff member had no way to name a client, so every
  // channel answered NO_CLIENT and the whole surface read as broken.
  // Scoped by the SAME function the routes gate on, so a name that appears here
  // can always be opened and one that cannot be opened never appears.
  // ==========================================================================
  router.get('/api/messaging/clients', authenticateToken, requireMessagingRole, async (req, res) => {
    try {
      const users = await getUsers();
      const clients = users
        .filter(u => u && u.role === ROLES.CLIENT && deactivated.isActive(u) && inScope(req.user, u))
        .map(u => ({ id: u.id, name: u.name || u.email || 'Client' }))
        .sort((a, b) => a.name.localeCompare(b.name));
      res.json({ role: msg.actorRole(req.user), scoped: !msg.isUnrestricted(req.user), clients });
    } catch (error) {
      console.error('Messaging client list error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Channels a user may open, for a given client
  // ==========================================================================
  router.get('/api/messaging/channels', authenticateToken, requireMessagingRole, async (req, res) => {
    try {
      const client = await resolveClient(req.user, req.query.clientId);
      const users = await getUsers();
      const isPoa = await isActingPoa(req.user, client);
      res.json({
        role: msg.actorRole(req.user),
        client: client ? { id: client.id, name: client.name } : null,
        channels: msg.channelsFor({ user: req.user, client, users, isPoa })
      });
    } catch (error) {
      console.error('Messaging channels error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Thread list — FILTERED AT THE QUERY LAYER
  // The same visibility function the single-thread read uses, applied to every
  // row. A list built one way and a read gated another way is how a thread
  // ends up visible in one place and refused in the other.
  // ==========================================================================
  router.get('/api/messaging/threads', authenticateToken, requireMessagingRole, async (req, res) => {
    try {
      const threads = await readRows('message_threads');
      const allMessages = await readRows('messages');
      const users = await getUsers();
      const clientsById = new Map(users.filter(u => u.role === ROLES.CLIENT).map(u => [u.id, u]));

      const own = await resolveClient(req.user, null);
      const poaFor = own && await isActingPoa(req.user, own) ? own.id : null;

      const visible = [];
      for (const t of threads) {
        if (!t) continue;
        const client = clientsById.get(t.client_id) || null;
        const seen = msg.threadVisibility(req.user, t, { client, isPoa: poaFor === t.client_id });
        if (!seen.visible) continue;
        if (req.query.clientId && t.client_id !== String(req.query.clientId)) continue;
        if (req.query.channel && t.channel !== String(req.query.channel)) continue;
        const mine = allMessages.filter(m => m && m.thread_id === t.id);
        visible.push(publicThread(t, msg.unreadCount(mine, req.user.id)));
      }
      visible.sort((a, b) => String(b.lastMessageAt || '').localeCompare(String(a.lastMessageAt || '')));
      // The yellow "Patient sees this" badges are for staff; a patient or
      // their family is the patient side and is not shown them.
      res.json({ threads: visible.slice(0, 200), staffView: !msg.CLIENT_SIDE_ROLES.includes(msg.actorRole(req.user)) });
    } catch (error) {
      console.error('Messaging thread list error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Open a thread — 403 when it is not yours, never an empty list
  // ==========================================================================
  router.get('/api/messaging/threads/:id', authenticateToken, requireMessagingRole, async (req, res) => {
    try {
      const opened = await openThread(req, req.params.id);
      if (opened.error) return res.status(opened.error.status).json(opened.error.body);
      const { thread, client, isPoa } = opened;

      const rows = (await readRows('messages'))
        .filter(m => m && m.thread_id === thread.id)
        .sort((a, b) => String(a.sent_at).localeCompare(String(b.sent_at)));

      // Mark read for THIS user only. Append-only per user: a read mark is
      // never removed and never speaks for anyone else.
      const all = await readRows('messages');
      let changed = false;
      for (const m of all) {
        if (m && m.thread_id === thread.id && m.from_user_id !== req.user.id && !(m.read_by || []).includes(req.user.id)) {
          m.read_by = (m.read_by || []).concat([req.user.id]);
          changed = true;
        }
      }
      if (changed) await db.set('messages', all);

      const responder = thread.channel === 'care_update' ? msg.staffResponder(thread, rows) : null;
      const everyone = await getUsers();
      const post = msg.canPostToThread(req.user, thread, { client, isPoa, responder });

      await logActivity(req.user.id, req.user.name || req.user.email, 'message_thread_read', 'message_thread', thread.id,
        { role: msg.actorRole(req.user), channel: thread.channel, clientId: thread.client_id });

      res.json({
        thread: publicThread(thread, 0),
        // A message sent before labels were stored reads the sender's account
        // now, rather than the coarse messaging role ("Office", "Clinician").
        messages: rows.map(m => {
          const out = { ...publicMessage(m), mine: m.from_user_id === req.user.id };
          if (!m.from_role_label && m.from_role !== 'POA') {
            const u = everyone.find(x => x && x.id === m.from_user_id);
            if (u) out.fromRoleLabel = msg.personLabel(u, thread.client_id);
          }
          return out;
        }),
        canPost: post.allowed,
        cannotPostReason: post.allowed ? null : post.reason,
        cannotPostCode: post.allowed ? null : post.code,
        // The page draws Delete Thread from this answer and decides nothing.
        canDelete: msg.canDeleteThread(req.user),
        // The same for Edit, on every message in the thread.
        canEdit: msg.canEditMessage(req.user),
        // And for deleting a single message (owner, 2026-10-16).
        canDeleteMessage: msg.canDeleteMessage(req.user),
        // WHO IS IN THIS CONVERSATION, from the thread's own participant list
        // (owner, 2026-10-16), so the screen cannot say something the thread
        // does not. Names and what each person is; nothing else.
        people: (thread.participant_ids || []).map(id => {
          const u = everyone.find(x => x && x.id === id);
          return u ? { id: u.id, name: u.name || u.email || 'Unknown', label: msg.personLabel(u, thread.client_id), you: u.id === req.user.id } : null;
        }).filter(Boolean),
        // The yellow "Patient sees this" badge, and on a Care Update who answers.
        patientFacing: msg.isPatientFacing(thread),
        staffResponderName: responder ? responder.name : null
      });
    } catch (error) {
      console.error('Messaging thread read error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Delete a thread — SUPER ADMIN ONLY (owner, 2026-10-14)
  // The thread and its messages leave every screen. They are moved, never
  // erased: a conversation about a patient is a record, so the whole thread is
  // kept in `deleted_message_threads` with who deleted it, when and why — the
  // same rule the cross-client repair follows with `quarantined_messages`.
  // Attachments stay where they are stored. The audit row names the thread,
  // never its words.
  // ==========================================================================
  router.delete('/api/messaging/threads/:id', authenticateToken, requireMessagingRole, async (req, res) => {
    try {
      if (!msg.canDeleteThread(req.user)) {
        return res.status(403).json({ error: 'Only the super admin can delete a message thread.', code: 'DELETE_SUPER_ADMIN_ONLY' });
      }
      const reason = String((req.body && req.body.reason) || '').trim().slice(0, 500);
      if (!reason) return res.status(400).json({ error: 'Say why this thread is being deleted.', code: 'DELETE_REASON_REQUIRED' });
      const threads = await readRows('message_threads');
      const idx = threads.findIndex(t => t && t.id === req.params.id);
      if (idx < 0) return res.status(404).json({ error: 'That conversation was not found.', code: 'THREAD_NOT_FOUND' });
      const thread = threads[idx];
      const all = await readRows('messages');
      const removed = all.filter(m => m && m.thread_id === thread.id);
      const deletedAt = new Date().toISOString();
      const archive = await readRows('deleted_message_threads');
      archive.push({
        id: uuidv4(), thread, messages: removed, deletedAt,
        deletedById: req.user.id, deletedByName: req.user.name || req.user.email || null, reason
      });
      // Archive FIRST, so a failure part-way leaves a copy rather than a gap.
      await db.set('deleted_message_threads', archive);
      await db.set('messages', all.filter(m => !(m && m.thread_id === thread.id)));
      threads.splice(idx, 1);
      await db.set('message_threads', threads);
      await logActivity(req.user.id, req.user.name || req.user.email, 'message_thread_deleted', 'message_thread', thread.id,
        { channel: thread.channel, clientId: thread.client_id, messageCount: removed.length });
      res.json({ deleted: true, threadId: thread.id, messageCount: removed.length });
    } catch (error) {
      console.error('Messaging thread delete error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Delete ONE message — SUPER ADMIN ONLY (owner, 2026-10-16)
  // "Allow for super admin to DELETE individual messages within threads. Keep
  // an internal audit log like everything else." The message leaves every
  // screen; it is moved, never erased: kept in `deleted_messages` with who,
  // when and why, like a deleted thread. The thread's preview and last-message
  // time follow what is left. The audit row names the message, never its words.
  // ==========================================================================
  router.delete('/api/messaging/messages/:messageId', authenticateToken, requireMessagingRole, async (req, res) => {
    try {
      if (!msg.canDeleteMessage(req.user)) {
        return res.status(403).json({ error: 'Only the super admin can delete a message.', code: 'DELETE_SUPER_ADMIN_ONLY' });
      }
      const reason = String((req.body && req.body.reason) || '').trim().slice(0, 500);
      if (!reason) return res.status(400).json({ error: 'Say why this message is being deleted.', code: 'DELETE_REASON_REQUIRED' });
      const all = await readRows('messages');
      const idx = all.findIndex(m => m && m.id === req.params.messageId);
      if (idx < 0) return res.status(404).json({ error: 'That message was not found.', code: 'MESSAGE_NOT_FOUND' });
      const removed = all[idx];
      const deletedAt = new Date().toISOString();
      const archive = await readRows('deleted_messages');
      archive.push({ id: uuidv4(), message: removed, deletedAt, deletedById: req.user.id, deletedByName: req.user.name || req.user.email || null, reason });
      // Archive FIRST, so a failure part-way leaves a copy rather than a gap.
      await db.set('deleted_messages', archive);
      all.splice(idx, 1);
      await db.set('messages', all);
      const threads = await readRows('message_threads');
      const t = threads.find(x => x && x.id === removed.thread_id);
      if (t) {
        const left = all.filter(m => m && m.thread_id === t.id).sort((a, b) => String(a.sent_at).localeCompare(String(b.sent_at)));
        const last = left[left.length - 1];
        t.last_message_at = last ? last.sent_at : t.created_at;
        t.last_message_preview = last ? msg.previewOf(last.body, last.body_format, last.attachments) : '';
        await db.set('message_threads', threads);
      }
      await logActivity(req.user.id, req.user.name || req.user.email, 'message_deleted', 'message', removed.id,
        { threadId: removed.thread_id, channel: t ? t.channel : null, clientId: t ? t.client_id : null });
      res.json({ deleted: true, messageId: removed.id, threadId: removed.thread_id });
    } catch (error) {
      console.error('Messaging message delete error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Edit a sent message — SUPER ADMIN ONLY, at any point (owner, 2026-10-14)
  // The new words replace the old on every screen, and the message is marked
  // Edited for everyone. The earlier words are never thrown away: each edit
  // appends what the message said before, who changed it, when and why, onto
  // the message's own row. A message to a patient is a record. Attachments and
  // the format (plain or formatted) stay as sent. No new email goes out: an
  // edit is a correction, not a new message. The audit row names the message,
  // never its words.
  // ==========================================================================
  router.put('/api/messaging/messages/:messageId', authenticateToken, requireMessagingRole, async (req, res) => {
    try {
      if (!msg.canEditMessage(req.user)) {
        return res.status(403).json({ error: 'Only the super admin can edit a sent message.', code: 'EDIT_SUPER_ADMIN_ONLY' });
      }
      const body = req.body || {};
      const reason = String(body.reason || '').trim().slice(0, 500);
      if (!reason) return res.status(400).json({ error: 'Say why this message is being edited.', code: 'EDIT_REASON_REQUIRED' });
      const all = await readRows('messages');
      const m = all.find(x => x && x.id === req.params.messageId);
      if (!m) return res.status(404).json({ error: 'That message was not found.', code: 'MESSAGE_NOT_FOUND' });
      const format = m.body_format === 'markup' ? 'markup' : 'plain';
      const v = msg.validateMessage({ body: body.body, format }, { attachmentCount: (m.attachments || []).length });
      if (!v.valid) return res.status(400).json({ error: v.errors[0].message, code: v.errors[0].code, errors: v.errors });
      if (v.clean.body === String(m.body || '')) {
        return res.status(400).json({ error: 'That is what the message already says.', code: 'EDIT_NO_CHANGE' });
      }
      const at = new Date().toISOString();
      m.edits = (m.edits || []).concat([{
        at, byId: req.user.id, byName: req.user.name || req.user.email || null, reason,
        previousBody: m.body, previousFormat: format
      }]);
      m.body = v.clean.body;
      m.edited_at = at;
      await db.set('messages', all);

      // The thread list shows the last message's preview; keep it true.
      const threads = await readRows('message_threads');
      const t = threads.find(x => x && x.id === m.thread_id);
      if (t) {
        const last = all.filter(x => x && x.thread_id === t.id).sort((a, b) => String(a.sent_at).localeCompare(String(b.sent_at))).pop();
        if (last && last.id === m.id) {
          t.last_message_preview = msg.previewOf(m.body, format, m.attachments);
          await db.set('message_threads', threads);
        }
      }
      await logActivity(req.user.id, req.user.name || req.user.email, 'message_edited', 'message', m.id,
        { threadId: m.thread_id, channel: t ? t.channel : null, clientId: t ? t.client_id : null, editCount: m.edits.length });
      res.json({ message: { ...publicMessage(m), mine: m.from_user_id === req.user.id } });
    } catch (error) {
      console.error('Messaging message edit error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Start a thread
  // ==========================================================================
  router.post('/api/messaging/threads', authenticateToken, requireMessagingRole, parseMessageBody, async (req, res) => {
    let filed = []; let written = false;
    try {
      const body = req.body || {};
      const channelId = String(body.channel || '');
      const channel = msg.channelById(channelId);
      if (!channel) {
        return res.status(400).json({ error: `"${channelId}" is not a channel.`, code: 'UNKNOWN_CHANNEL', channels: msg.CHANNEL_IDS });
      }

      const client = await resolveClient(req.user, body.clientId);
      // Refused HERE, not only at read time. Without this a case manager could
      // start a thread about a client they are not assigned to and then be
      // unable to see the thread they had just created — a message sent into a
      // room the sender cannot enter.
      if (client && !inScope(req.user, client)) {
        return res.status(403).json({
          error: 'You are not on this client\'s care team.', code: 'CLIENT_NOT_IN_SCOPE'
        });
      }
      const users = await getUsers();
      const isPoa = await isActingPoa(req.user, client);
      const availability = msg.channelAvailability(channelId, { user: req.user, client, users, isPoa });
      if (!availability.available) {
        return res.status(403).json({ error: availability.reason, code: availability.code });
      }

      // WHO IT GOES TO (owner, 2026-10-15). On Care Team the sender chooses
      // from the patient, their POA and the care team; on Support the OFFICE
      // chooses from the patient side and the care team. The list is the one
      // the composer showed (msg.audienceFor); the choice is checked against it
      // before anything is stored. Sent without a choice (an older page), it
      // goes to everyone on the list.
      let chosen = null;
      const audience = msg.audienceFor(channelId, { user: req.user, client, users, isPoa });
      if (audience) {
        let ids = body.recipientIds;
        // No choice sent (an older page): everyone on the list, except Support
        // from the office, which is one-to-one and so goes to the patient it is
        // about, or must be chosen.
        if (ids === undefined || ids === '') ids = channelId === 'support' ? (client ? [client.id] : []) : audience.filter(m => m.defaultOn !== false).map(m => m.id);
        if (typeof ids === 'string') { try { ids = JSON.parse(ids); } catch (e) { ids = null; } }
        if (!Array.isArray(ids)) return res.status(400).json({ error: 'recipientIds must be a list.', code: 'RECIPIENTS_INVALID' });
        const allowed = new Set(audience.map(m => String(m.id)));
        // On a Care Update the patient and their POAs are always on it
        // (owner, 2026-12-07), whatever the page sent.
        const locked = audience.filter(m => m.locked).map(m => String(m.id));
        const wanted = [...new Set(locked.concat(ids.map(String)))];
        if (wanted.some(id => !allowed.has(id))) {
          return res.status(400).json({ error: 'Only people on this patient\'s care team, the patient and their family can be chosen.', code: 'RECIPIENT_NOT_ON_CARE_TEAM' });
        }
        if (!wanted.length) return res.status(400).json({ error: 'Choose at least one person to send this to.', code: 'RECIPIENTS_REQUIRED' });
        // Support from the office is one-to-one: ONE person (owner, 2026-10-15).
        if (channelId === 'support' && wanted.length !== 1) {
          return res.status(400).json({ error: 'A Support message goes to one person. Choose one.', code: 'SUPPORT_ONE_RECIPIENT' });
        }
        chosen = { ids: wanted, partial: channelId === 'support' || wanted.length < audience.length };
        // A Care Update's choice is the PATIENT SIDE only: the care team is on
        // it whoever is ticked, so it never narrows what the team may read.
        if (channel.choosesPatientSide) chosen.partial = false;
      }
      // CARE TEAM NEVER CARRIES THE PATIENT'S SIDE (owner, 2026-12-07). The
      // audience list already leaves them out; this holds even if it ever did not.
      if (channel.staffOnly && client && chosen) {
        const familyIds = familyLinks.familyFor(users, client.id, { activeOnly: false }).map(f => String(f.user.id));
        if (chosen.ids.some(id => id === String(client.id) || familyIds.includes(id))) {
          return res.status(400).json({ error: 'Care Team messages are for staff only.', code: 'CARE_TEAM_STAFF_ONLY' });
        }
      }
      // SUPPORT IS ONE-TO-ONE WITH THE OFFICE (owner, 2026-10-15): anyone who
      // is not the office — a patient, a family member or POA, any team member —
      // and the office (admins and managers). Nobody else is on it.
      const staffToOffice = channelId === 'support' && !chosen;
      const officeIds = users.filter(u => u && (u.accountStatus || 'active') !== 'inactive' &&
        (u.role === ROLES.ADMIN || u.isManager === true)).map(u => u.id);

      const files = req.files || [];
      const { valid, errors, clean } = msg.validateMessage(body, { attachmentCount: files.length });
      if (!valid) return res.status(400).json({ error: errors[0].message, code: errors[0].code, errors });
      // Attachments are stored only once everything else about the send is
      // known to be allowed, and a failure here writes nothing.
      const stored = await storeAttachments(client, files);
      if (stored.error) return res.status(stored.error.status).json(stored.error.body);
      const attachments = stored.attachments;
      filed = attachments;

      const sender = msg.senderIdentity(req.user, { client, isPoa });
      const at = nowIso();
      const threadId = uuidv4();

      const thread = {
        id: threadId,
        channel: channelId,
        client_id: client ? client.id : null,          // null: a team member's Support with no patient
        client_name: client ? client.name : null,
        subject: String(body.subject || channel.label).trim().slice(0, 140),
        participant_ids: chosen
          ? [...new Set([req.user.id, ...chosen.ids, ...(channelId === 'support' ? officeIds : []),
            ...(channel.choosesPatientSide ? await participantsFor(channelId, { user: req.user, client, staffOnly: true }) : [])])]
          : staffToOffice
            ? [...new Set([req.user.id, ...officeIds])]
            // The patient or POA starting a Care Update: the patient, their
            // POAs and the care team. Other family are not added to what the
            // patient writes to their clinicians.
            : channel.choosesPatientSide && client
              ? [...new Set([req.user.id, client.id, ...poaIdsFor(users, client),
                ...await participantsFor(channelId, { user: req.user, client, staffOnly: true })])]
              : await participantsFor(channelId, { user: req.user, client }),
        // True when the sender's choice decides who reads it: then only the
        // people on it do, whatever their scope (threadVisibility). Admin still
        // sees everything.
        audience_chosen: !!((chosen && chosen.partial) || staffToOffice),
        // A Care Update whose patient side the sender chose: only the family
        // members ticked read it (owner, 2026-12-07).
        // `family_chosen_ids` is the family the sender ticked who are NOT POAs;
        // a POA reads as the patient and is never listed here, so a POA whose
        // designation is later revoked stops reading it.
        ...(channel.choosesPatientSide ? {
          patient_side_chosen: true,
          family_chosen_ids: chosen ? chosen.ids.filter(id => (audience || []).some(m => String(m.id) === id && m.what === 'Family')) : []
        } : {}),
        started_by: req.user.id,
        started_by_name: sender.displayName,
        started_by_role: sender.fromRole,
        status: 'open',
        // A clinical escalation is a question waiting for an answer, so it
        // carries a status from the moment it exists. Every other channel has
        // none, rather than a meaningless "n/a".
        // A clinical escalation carries a status because someone is waiting on an
        // answer. When the CLINICIAN opens the conversation there is nobody
        // waiting, so it carries none rather than an 'awaiting_response' that
        // would sit on the clinician's own queue asking them to answer
        // themselves.
        response_status: (channel.tracksResponse && msg.actorRole(req.user) !== msg.ROLE.CLINICAL)
          ? 'awaiting_response' : null,
        escalation_event_id: null,
        created_at: at,
        last_message_at: at,
        last_message_preview: msg.previewOf(clean.body, clean.format, attachments)
      };

      // Is the patient side on it, and who answers them (owner, 2026-10-16)?
      const familyIds = client ? familyLinks.familyFor(users, client.id, { activeOnly: false }).map(f => f.user.id) : [];
      thread.patient_facing = !!client && thread.participant_ids.some(id => id === client.id || familyIds.includes(id));
      const starterRole = msg.actorRole(req.user);
      if (channelId === 'care_update' && !isPoa && starterRole && !msg.CLIENT_SIDE_ROLES.includes(starterRole) && starterRole !== msg.ROLE.ADMIN) {
        thread.staff_responder_id = req.user.id;
        thread.staff_responder_name = sender.displayName;
      }

      const message = {
        id: uuidv4(),
        thread_id: threadId,
        client_id: client ? client.id : null,
        channel: channelId,
        from_user_id: sender.fromUserId,
        from_role: sender.fromRole,
        from_name: sender.fromName,
        display_name: sender.displayName,
        from_role_label: isPoa ? 'POA' : msg.personLabel(users.find(u => u && u.id === req.user.id) || req.user),
        acting_for: sender.actingFor,
        body: clean.body,
        body_format: clean.format,
        attachments,
        sent_at: at,
        read_by: [req.user.id]
      };

      // A behavioral escalation becomes an event in SESSION 6'S store, in
      // Session 6's shape, so the case manager has one inbox rather than two.
      if (channel.raisesEscalation) {
        thread.escalation_event_id = await raiseBehavioralEscalation({
          actor: req.user, sender, client, text: clean.format === 'markup' ? nf.toPlainText(clean.body) : clean.body, threadId, at
        });
      }

      const threads = await readRows('message_threads');
      threads.push(thread);
      await db.set('message_threads', threads);
      const all = await readRows('messages');
      all.push(message);
      await db.set('messages', all);
      written = true;

      await logActivity(req.user.id, req.user.name || req.user.email, 'message_thread_started', 'message_thread', threadId,
        { channel: channelId, clientId: client ? client.id : null, role: sender.fromRole, actingFor: sender.actingFor });

      await notifyThread(thread, message, req.user.id);

      res.json({
        thread: publicThread(thread, 0),
        message: { ...publicMessage(message), mine: true },
        // A caveat that does not block the send still has to be SAID, or the
        // sender believes it reached someone it did not.
        notice: availability.code ? availability.reason : null
      });
    } catch (error) {
      console.error('Messaging thread create error:', error);
      if (!written) await discardStored(filed);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Reply
  // ==========================================================================
  router.post('/api/messaging/threads/:id/messages', authenticateToken, requireMessagingRole, parseMessageBody, async (req, res) => {
    let filed = []; let written = false;
    try {
      const opened = await openThread(req, req.params.id);
      if (opened.error) return res.status(opened.error.status).json(opened.error.body);
      const { thread, client, isPoa } = opened;

      const responder = thread.channel === 'care_update'
        ? msg.staffResponder(thread, (await readRows('messages')).filter(m => m && m.thread_id === thread.id))
        : null;
      const post = msg.canPostToThread(req.user, thread, { client, isPoa, responder });
      if (!post.allowed) return res.status(403).json({ error: post.reason, code: post.code });

      const files = req.files || [];
      const { valid, errors, clean } = msg.validateMessage(req.body, { attachmentCount: files.length });
      if (!valid) return res.status(400).json({ error: errors[0].message, code: errors[0].code, errors });
      const stored = await storeAttachments(client, files);
      if (stored.error) return res.status(stored.error.status).json(stored.error.body);
      const attachments = stored.attachments;
      filed = attachments;

      const sender = msg.senderIdentity(req.user, { client, isPoa });
      const senderRecord = (await freshUser(req.user.id)) || req.user;
      const at = nowIso();
      const message = {
        id: uuidv4(),
        thread_id: thread.id,
        client_id: thread.client_id,
        channel: thread.channel,
        from_user_id: sender.fromUserId,
        from_role: sender.fromRole,
        from_name: sender.fromName,
        display_name: sender.displayName,
        from_role_label: isPoa ? 'POA' : msg.personLabel(senderRecord),
        acting_for: sender.actingFor,
        body: clean.body,
        body_format: clean.format,
        attachments,
        sent_at: at,
        read_by: [req.user.id]
      };

      const all = await readRows('messages');
      all.push(message);
      await db.set('messages', all);
      written = true;

      const threads = await readRows('message_threads');
      const idx = threads.findIndex(t => t && t.id === thread.id);
      threads[idx].last_message_at = at;
      threads[idx].last_message_preview = msg.previewOf(clean.body, clean.format, attachments);
      // A clinician replying to a clinical escalation IS the response. Nobody
      // has to remember to also press a button, because a status that depends
      // on someone remembering is a status that goes stale.
      if (threads[idx].response_status && msg.actorRole(req.user) === msg.ROLE.CLINICAL &&
          msg.canTransitionResponse(threads[idx].response_status, 'responded')) {
        threads[idx].response_status = 'responded';
        threads[idx].responded_at = at;
        threads[idx].responded_by_name = sender.displayName;
      }
      // A participant who was not on the row (an admin stepping in) joins it,
      // so the thread records who actually took part.
      if (!threads[idx].participant_ids.includes(req.user.id)) threads[idx].participant_ids.push(req.user.id);
      // The first staff member to answer the patient becomes the one who
      // answers them on this thread (owner, 2026-10-16). Not the super admin,
      // who may always answer and must not lock out the clinician.
      const role = msg.actorRole(req.user);
      if (thread.channel === 'care_update' && !responder && !threads[idx].staff_responder_id &&
          role && !msg.CLIENT_SIDE_ROLES.includes(role) && role !== msg.ROLE.ADMIN && !isPoa) {
        threads[idx].staff_responder_id = req.user.id;
        threads[idx].staff_responder_name = sender.displayName;
      }
      await db.set('message_threads', threads);

      await logActivity(req.user.id, req.user.name || req.user.email, 'message_sent', 'message', message.id,
        { threadId: thread.id, channel: thread.channel, clientId: thread.client_id, role: sender.fromRole, actingFor: sender.actingFor });

      await notifyThread(threads[idx], message, req.user.id);

      res.json({ message: { ...publicMessage(message), mine: true }, thread: publicThread(threads[idx], 0) });
    } catch (error) {
      console.error('Messaging reply error:', error);
      if (!written) await discardStored(filed);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Clinical escalation response status — clinician or admin, forward-only
  // ==========================================================================
  // ==========================================================================
  // Read one attachment. It goes through the SAME visibility rule as reading the
  // thread (403 when the thread is not yours, 404 when nothing is there), the
  // bytes are served with the type they were SNIFFED to, and every read is
  // audited. Never a Drive link.
  // ==========================================================================
  router.get('/api/messaging/messages/:messageId/attachments/:attachmentId', authenticateToken, requireMessagingRole, async (req, res) => {
    try {
      const m = (await readRows('messages')).find(x => x && x.id === req.params.messageId);
      if (!m) return res.status(404).json({ error: 'Attachment not found.', code: 'ATTACHMENT_NOT_FOUND' });
      const opened = await openThread(req, m.thread_id);
      if (opened.error) return res.status(opened.error.status).json(opened.error.body);
      const a = (m.attachments || []).find(x => x && x.id === req.params.attachmentId);
      if (!a || !a.drive_file_id) return res.status(404).json({ error: 'Attachment not found.', code: 'ATTACHMENT_NOT_FOUND' });
      if (!attachmentsEnabled) return res.status(501).json({ error: 'Attachments are not available right now.', code: 'ATTACHMENTS_UNAVAILABLE' });
      let bytes;
      try { bytes = await googledrive.downloadFileBuffer(a.drive_file_id); }
      catch (e) {
        console.error('[MESSAGING] attachment read failed:', e.message);
        return res.status(502).json({ error: 'That attachment could not be opened right now.', code: 'ATTACHMENT_READ_FAILED' });
      }
      await logActivity(req.user.id, req.user.name || req.user.email, 'message_attachment_read', 'message', m.id,
        { threadId: m.thread_id, attachmentId: a.id, channel: opened.thread.channel, clientId: opened.thread.client_id });
      res.setHeader('Content-Type', a.mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', contentDisposition ? contentDisposition('inline', a.name) : `inline; filename="attachment"`);
      return res.send(bytes);
    } catch (error) {
      console.error('Messaging attachment error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  router.post('/api/messaging/threads/:id/response-status', authenticateToken, requireMessagingRole, async (req, res) => {
    try {
      const opened = await openThread(req, req.params.id);
      if (opened.error) return res.status(opened.error.status).json(opened.error.body);
      const { thread } = opened;

      const role = msg.actorRole(req.user);
      if (role !== msg.ROLE.CLINICAL && role !== msg.ROLE.ADMIN) {
        return res.status(403).json({ error: 'Only a clinician or an administrator moves an escalation along.', code: 'RESPONSE_STATUS_DENIED' });
      }
      if (!thread.response_status) {
        return res.status(409).json({ error: 'That conversation is not a tracked escalation.', code: 'NOT_AN_ESCALATION' });
      }
      const to = String((req.body || {}).status || '');
      const refusal = msg.responseRefusal(thread.response_status, to);
      if (refusal) return res.status(409).json({ ...refusal, error: refusal.message, from: thread.response_status, to });

      const threads = await readRows('message_threads');
      const idx = threads.findIndex(t => t && t.id === thread.id);
      threads[idx].response_status = to;
      threads[idx][`${to}_at`] = nowIso();
      if (to === 'closed') threads[idx].status = 'closed';
      await db.set('message_threads', threads);

      await logActivity(req.user.id, req.user.name || req.user.email, 'escalation_response_status', 'message_thread', thread.id,
        { from: thread.response_status, to, clientId: thread.client_id });

      res.json({ thread: publicThread(threads[idx], 0) });
    } catch (error) {
      console.error('Messaging response status error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Behavioral escalation → SESSION 6'S store, in Session 6's shape
  // ==========================================================================
  async function raiseBehavioralEscalation({ actor, sender, client, text, threadId, at }) {
    const users = await getUsers();
    const caseManagerId = msg.assignedCaseManagerId(client);
    const admins = users.filter(u => u.role === ROLES.ADMIN);
    const cm = caseManagerId ? users.find(u => u.id === caseManagerId) : null;

    // Session 6's rule, kept: when the care team has nobody for the type, it
    // goes to admin AND the sender is told so. An unrouted concern must never
    // read as though it reached the intended person.
    const notified = (cm ? [{ id: cm.id, name: cm.name, role: 'caseManager', reason: 'assigned case manager' }] : [])
      .concat(admins.map(a => ({ id: a.id, name: a.name, role: 'admin', reason: cm ? 'always has visibility' : 'no case manager is assigned' })));

    const id = uuidv4();
    const row = {
      id,
      client_id: client.id,
      client_name: client.name,
      caregiver_id: actor.id,
      caregiver_name: sender.displayName,
      visit_log_id: null,
      concern_type: 'behavioral',
      severity: 'standard',
      channels: ['in_app'],
      description: String(text).slice(0, 2000),
      notified,
      visibility: notified.map(r => r.id),
      fallback_to_admin: !cm,
      status: 'received',
      raised_at: at,
      received_at: at,
      acknowledged_at: null,
      resolved_at: null,
      // The one field Session 6's shape does not have. Additive, so Session 6's
      // readers (which read named fields) are unaffected, and it answers "did
      // this come from a visit log or a message" without inference.
      source: 'message',
      message_thread_id: threadId
    };

    const events = await readRows('escalation_events');
    events.push(row);
    await db.set('escalation_events', events);

    const trail = await readRows('escalation_status_events');
    trail.push(
      { id: uuidv4(), escalation_id: id, status: 'raised', by_user_id: actor.id, by_name: sender.displayName, note: '', at },
      { id: uuidv4(), escalation_id: id, status: 'received', by_user_id: null, by_name: 'system', note: 'Raised from a message.', at }
    );
    await db.set('escalation_status_events', trail);

    await logActivity(actor.id, sender.displayName, 'escalation_raised', 'escalation', id,
      { source: 'message', clientId: client.id, concernType: 'behavioral', threadId });
    return id;
  }

  // ==========================================================================
  // Care Team messages by text, on the office line through Quo (owner,
  // 2026-10-15: "I want the messages bi directional").
  //
  //   Out: a Care Team message goes to the patient and POA as a text, to each
  //        person who turned texts on. 9pm to 8am Eastern it waits for 8am.
  //   In:  a text from the patient's number or a POA's number lands in that
  //        patient's Care Team thread as them.
  //   Quo app: a reply typed in the Quo app on the office line is recorded in
  //        the thread too, as "GFC office (by text)".
  //
  // `sms_outbox` holds every text the app sends (waiting, sent, failed);
  // `sms_events` holds one row per webhook handled, by Quo message id, so a
  // retried webhook is never recorded twice. Neither copies the words twice:
  // the outbox keeps the text it sends, the thread keeps the message.
  // ==========================================================================
  const SMS_MAX_ATTEMPTS = 5;

  async function textMessageTo(u, thread, message) {
    if (!quoSms.textsOn(u)) return null;
    const client = await clientById(thread.client_id);
    const to = quoSms.phoneForUser(u, client);
    if (!to) return null;
    const base = await appBase();
    const content = quoSms.outgoingText({
      senderName: message.display_name,
      body: message.body,
      format: message.body_format,
      attachmentCount: (message.attachments || []).length,
      // A family member linked to several patients lands on this thread's.
      portalUrl: u.role === ROLES.FAMILY && thread.client_id
        ? `${base}${links.PATHS.PORTAL}?for=${encodeURIComponent(thread.client_id)}#messages`
        : `${base}${links.PATHS.PORTAL_MESSAGES}`,
      first: !(u.smsOptIn && u.smsOptIn.firstTextAt)
    });
    const row = {
      id: uuidv4(), to, user_id: u.id, client_id: thread.client_id, thread_id: thread.id, message_id: message.id,
      content, status: 'waiting', send_after: quoSms.quietUntil() || nowIso(), attempts: 0,
      quo_message_id: null, error: null, created_at: nowIso(), sent_at: null
    };
    const box = await readRows('sms_outbox');
    box.push(row);
    await db.set('sms_outbox', box);
    if (row.send_after <= nowIso()) await sendOutboxRow(row.id);
    return row.id;
  }

  // An "you have an update" text for someone who signs in by phone and has no
  // inbox (phoneLogin.js). PHI-free by construction: the caller passes only a
  // link. One waiting notice per person: a second one while the first is held
  // for quiet hours adds nothing the first does not already say.
  async function queueNoticeText({ user: given, portalUrl }) {
    // Read fresh: whether they said STOP, and whether they have had a text yet.
    const user = (given && (await getUsers()).find(x => x && x.id === given.id)) || given;
    if (!phoneLogin.mayTextNotices(user)) return null;
    const box = await readRows('sms_outbox');
    const waiting = box.find(r => r && r.kind === 'notice' && r.user_id === user.id && (r.status === 'waiting' || r.status === 'retry'));
    if (waiting) return waiting.id;
    const row = {
      id: uuidv4(), kind: 'notice', to: user.loginPhone, user_id: user.id, client_id: null, thread_id: null, message_id: null,
      content: phoneLogin.noticeText({ portalUrl, first: !(user.smsOptIn && user.smsOptIn.firstTextAt) }),
      status: 'waiting', send_after: quoSms.quietUntil() || nowIso(), attempts: 0,
      quo_message_id: null, error: null, created_at: nowIso(), sent_at: null
    };
    box.push(row);
    await db.set('sms_outbox', box);
    if (row.send_after <= nowIso()) await sendOutboxRow(row.id);
    return row.id;
  }

  // A text the person asked for just now: a password link, a welcome link, a
  // "your password changed" notice. Sent at once, whatever the hour and
  // whatever the opt-in, because they are standing at the screen waiting.
  //
  // ⚠️ THE WORDS ARE NEVER STORED. A reset text carries a working link, and
  // passwordSetLinks.js promises a copy of the database holds none. The row
  // keeps only a SHA-256 of the text so the webhook for our own send is still
  // recognised as ours (handleQuoEvent) and never recorded into a thread as
  // "a reply typed in the Quo app". It is written BEFORE the send, so a
  // webhook that beats our own write still finds it.
  const sha = (t) => require('crypto').createHash('sha256').update(String(t || '').trim()).digest('hex');
  async function sendAccountText({ user, to, content, kind }) {
    if (!to) return { ok: false, error: 'No phone number to text.' };
    if (!quoSms.status().sending) return { ok: false, error: 'Texting is not set up (QUO_API_KEY).' };
    const box = await readRows('sms_outbox');
    const row = {
      id: uuidv4(), kind: kind || 'account', to, user_id: user ? user.id : null, client_id: null, thread_id: null, message_id: null,
      content: '', content_sha: sha(content), status: 'sending', send_after: nowIso(), attempts: 1,
      quo_message_id: null, error: null, created_at: nowIso(), sent_at: null
    };
    box.push(row);
    await db.set('sms_outbox', box);
    let result;
    try {
      const sent = await smsClient.sendText({ to, content, from: quoSms.careTeamNumber() });
      Object.assign(row, { status: 'sent', sent_at: nowIso(), quo_message_id: sent.id || null });
      result = { ok: true };
    } catch (e) {
      Object.assign(row, { status: 'failed', error: String(e.message || e).slice(0, 300) });
      console.error('[SMS] account text failed:', row.error);
      result = { ok: false, error: row.error };
    }
    const fresh = await readRows('sms_outbox');
    const i = fresh.findIndex(r => r && r.id === row.id);
    if (i === -1) fresh.push(row); else fresh[i] = row;
    await db.set('sms_outbox', fresh);
    await logActivity(null, 'system', result.ok ? 'sms_sent' : 'sms_send_failed', 'user', row.user_id, { kind: row.kind });
    return result;
  }

  async function sendOutboxRow(id) {
    const box = await readRows('sms_outbox');
    const row = box.find(r => r && r.id === id);
    if (!row || (row.status !== 'waiting' && row.status !== 'retry')) return null;
    // Re-read the person: a STOP or a turned-off switch since this was queued
    // means it never goes.
    const u = (await getUsers()).find(x => x && x.id === row.user_id);
    // An update notice follows the phone sign-in rules; a Care Team message
    // follows the opt-in. Either way a STOP since it was queued stops it.
    const mayGo = row.kind === 'notice' ? phoneLogin.mayTextNotices(u) : quoSms.textsOn(u);
    if (!mayGo) {
      row.status = 'cancelled'; row.error = 'Texts were turned off before this went.';
      await db.set('sms_outbox', box);
      return row;
    }
    if (!quoSms.status().sending) {
      row.status = 'failed'; row.error = 'Texting is not set up (QUO_API_KEY).';
      await db.set('sms_outbox', box);
      return row;
    }
    row.attempts += 1;
    try {
      const sent = await smsClient.sendText({ to: row.to, content: row.content, from: quoSms.careTeamNumber() });
      row.status = 'sent'; row.sent_at = nowIso(); row.quo_message_id = sent.id || null; row.error = null;
    } catch (e) {
      row.error = String(e.message || e).slice(0, 300);
      row.status = row.attempts >= SMS_MAX_ATTEMPTS ? 'failed' : 'retry';
      row.send_after = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      console.error('[SMS] send failed:', row.error);
    }
    await db.set('sms_outbox', box);
    if (row.status === 'sent' && u && !(u.smsOptIn && u.smsOptIn.firstTextAt)) {
      const users = await getUsers();
      const fresh = users.find(x => x && x.id === u.id);
      if (fresh) {
        fresh.smsOptIn = { ...(fresh.smsOptIn || {}), firstTextAt: row.sent_at };
        await db.set('users', users);
        if (typeof deps.invalidateUsersCache === 'function') deps.invalidateUsersCache();
      }
    }
    await logActivity(null, 'system', row.status === 'sent' ? 'sms_sent' : 'sms_send_failed', row.kind === 'notice' ? 'user' : 'message', row.kind === 'notice' ? row.user_id : row.message_id,
      { threadId: row.thread_id, clientId: row.client_id, userId: row.user_id, attempts: row.attempts });
    return row;
  }

  // Run every minute from server.js: texts held for quiet hours, and retries.
  async function drainSmsOutbox() {
    const now = nowIso();
    const due = (await readRows('sms_outbox')).filter(r => r && (r.status === 'waiting' || r.status === 'retry') && r.send_after <= now);
    for (const r of due) {
      try { await sendOutboxRow(r.id); } catch (e) { console.error('[SMS] drain failed:', e.message); }
    }
    return due.length;
  }

  // The patient's most recent Care Update this person can read and answer:
  // their conversation with the care team. Care Team itself is staff only
  // (owner, 2026-12-07), so a text never lands there.
  async function careTeamThreadFor(user, client, isPoa) {
    const threads = (await readRows('message_threads'))
      .filter(t => t && t.channel === 'care_update' && t.client_id === client.id)
      .filter(t => user
        ? (msg.threadVisibility(user, t, { client, isPoa }).visible && msg.canPostToThread(user, t, { client, isPoa }).allowed)
        : true)
      .sort((a, b) => String(b.last_message_at || '').localeCompare(String(a.last_message_at || '')));
    return threads[0] || null;
  }

  // A new Care Update when the patient has none: the patient, their POAs and
  // the care team, as when the patient starts one in the portal.
  async function newCareTeamThread({ user, client, isPoa, sender, startedByName, at }) {
    const users = await getUsers();
    if (user) {
      const availability = msg.channelAvailability('care_update', { user, client, users, isPoa });
      if (!availability.available) return { refused: availability.code };
    }
    const staff = await participantsFor('care_update', { user: null, client, staffOnly: true });
    const thread = {
      id: uuidv4(), channel: 'care_update', client_id: client.id, client_name: client.name,
      subject: 'Care Update',
      participant_ids: [...new Set([...(user ? [user.id] : []), client.id, ...poaIdsFor(users, client), ...staff])],
      audience_chosen: false,
      patient_side_chosen: true,
      patient_facing: true,
      started_by: user ? user.id : null,
      started_by_name: startedByName || (sender && sender.displayName) || 'GFC office',
      started_by_role: sender ? sender.fromRole : msg.ROLE.ADMIN,
      status: 'open', response_status: null, escalation_event_id: null,
      created_at: at, last_message_at: at, last_message_preview: '',
      started_by_text: true
    };
    const threads = await readRows('message_threads');
    threads.push(thread);
    await db.set('message_threads', threads);
    return { thread };
  }

  async function appendTextMessage(thread, message) {
    const all = await readRows('messages');
    all.push(message);
    await db.set('messages', all);
    const threads = await readRows('message_threads');
    const t = threads.find(x => x && x.id === thread.id);
    if (t) {
      t.last_message_at = message.sent_at;
      t.last_message_preview = msg.previewOf(message.body, 'plain', []);
      if (message.from_user_id && !t.participant_ids.includes(message.from_user_id)) t.participant_ids.push(message.from_user_id);
      await db.set('message_threads', threads);
    }
    return t || thread;
  }

  const textBody = (ev) => {
    const words = String(ev.body || '').trim().slice(0, msg.MAX_BODY || 4000);
    const pics = ev.mediaCount > 0
      ? (ev.mediaCount === 1 ? '[A picture was sent by text. It is in the office line\'s Quo inbox.]' : `[${ev.mediaCount} pictures were sent by text. They are in the office line's Quo inbox.]`)
      : '';
    return [words, pics].filter(Boolean).join('\n');
  };

  // Which patient a number belongs to. One patient, or nothing: a number two
  // patients share is never guessed between.
  function resolveTexter(phone, users) {
    const hits = quoSms.matchPhone(phone, users);
    if (!hits.length) return { outcome: 'unknown_number' };
    const clientIds = [...new Set(hits.map(h => h.client.id))];
    if (clientIds.length > 1) return { outcome: 'ambiguous_number' };
    // Patient and POA on one number: it is the patient's phone.
    return { hit: hits.find(h => !h.isPoa) || hits[0] };
  }

  // A reply from a POA who is POA for SEVERAL patients (familyLinks.js) names
  // one person and more than one patient. It goes to the patient whose
  // conversation we last texted that person about, within a week: that is the
  // conversation they are answering. With no such text it stays ambiguous and
  // is never guessed. Two DIFFERENT people on one number are never resolved
  // this way.
  const REPLY_CONTEXT_MS = 7 * 24 * 3600 * 1000;
  async function resolveTextReply(phone, users) {
    const who = resolveTexter(phone, users);
    if (who.hit || who.outcome !== 'ambiguous_number') return who;
    const hits = quoSms.matchPhone(phone, users);
    const people = [...new Set(hits.map(h => h.user.id))];
    if (people.length !== 1) return who;
    const since = Date.now() - REPLY_CONTEXT_MS;
    const last = (await readRows('sms_outbox'))
      .filter(r => r && r.user_id === people[0] && r.status === 'sent' && Date.parse(r.sent_at || r.created_at) >= since && hits.some(h => h.client.id === r.client_id))
      .sort((a, b) => String(b.sent_at || b.created_at).localeCompare(String(a.sent_at || a.created_at)))[0];
    if (!last) return who;
    return { hit: hits.find(h => h.client.id === last.client_id) };
  }

  // ==========================================================================
  // Calls on the office line become calls waiting to be documented (owner,
  // 2026-10-19). Only an ANSWERED call with a number that belongs to one
  // patient (theirs, or a designated POA's); a missed call, a voicemail, a
  // number nobody has or two patients share is recorded as handled and goes
  // no further, never guessed. Quo sends the AI summary as a second event; it
  // fills in whichever half arrived first. Nothing reaches OpenEMR from here:
  // a clinician writes and signs the note (chartCommunications.js).
  // ==========================================================================
  // A webhook seen before is normally a retry and is dropped. A REPLAY (the
  // office just put the number on a patient's file, or a backfill from Quo's
  // history) may run it again when it was dropped only because the number was
  // not on file then.
  const REDO_OUTCOMES = new Set(['unknown_number', 'ambiguous_number', 'not_answered', 'summary_waiting', 'transcript_waiting']);
  const seenBefore = (events, key, opts) => events.some(e => e && e.key === key && !(opts && opts.replay && REDO_OUTCOMES.has(e.outcome)));

  // Who a call is with: the patient, a POA, or (calls only) someone else on
  // the patient's file (quoSms.matchCallPhone). One patient or nothing.
  function resolveCaller(phone, users) {
    const hits = quoSms.matchCallPhone(phone, users);
    if (!hits.length) return { outcome: 'unknown_number' };
    if (new Set(hits.map(h => h.client.id)).size > 1) return { outcome: 'ambiguous_number' };
    return { hit: hits.find(h => !h.isPoa && !h.isContact) || hits.find(h => h.isPoa) || hits[0] };
  }

  // Calls and texts on a GFC line from a number on nobody's file (owner,
  // 2026-12-07: they were dropped without a trace). Kept so the office can
  // say whose number it is, and then the call or text files to that chart.
  // Numbers that belong to staff or a veteran on the IME roster are not kept.
  const UNMATCHED = 'quo_unmatched';
  const UNMATCHED_IGNORED = 'quo_unmatched_ignored';
  async function keepUnmatched({ phone, line, kind, direction, at, answered, outcome, evt }) {
    try {
      if (!phone) return;
      if (await isKnownNonPatient(phone, await getUsers())) return;
      const ignored = (await db.get(UNMATCHED_IGNORED)) || [];
      if (ignored.includes(phone)) return;
      const list = await readRows(UNMATCHED);
      const quoId = evt && evt.data && evt.data.object && evt.data.object.id;
      if (quoId && list.some(r => r && r.quo_id === quoId && r.kind === kind)) return;
      list.push({ id: uuidv4(), phone, line, kind, direction, at: at || nowIso(), answered: answered === undefined ? null : !!answered,
        outcome, quo_id: quoId || null, event: evt, status: 'open', created_at: nowIso() });
      await db.set(UNMATCHED, list);
    } catch (e) { console.error('[QUO] could not keep an unmatched event:', e.message); }
  }
  const lineName = (officePhone) => (officePhone === quoSms.careTeamNumber() ? 'care_team'
    : officePhone === ringrxComms.clinicalLine() ? 'clinical' : 'main');
  const LINE_LABELS = { care_team: '346 line', main: 'Main line', clinical: 'RingRx clinical line' };
  // A RingRx event (id `ringrx:`) is filed only for the clinical line; a Quo
  // event only for Quo's two lines. Quo's events are signed by Quo, so no Quo
  // event carries a RingRx id.
  const fromRingRx = (evt) => /^ringrx:/.test(String(evt && evt.data && evt.data.object && evt.data.object.id || ''));
  const linesFor = (evt) => (fromRingRx(evt) ? [ringrxComms.clinicalLine()] : quoSms.gfcLines());
  const sourceName = (evt) => (fromRingRx(evt) ? 'RingRx' : 'Quo');

  // ==========================================================================
  // Calls on a GFC line (Main or 346) go on the patient's chart (owner,
  // 2026-10-19; widened 2026-12-07). An ANSWERED call with the patient, a POA
  // or someone else on the patient's file is a call waiting to be documented;
  // a call nobody answered is on the chart as a MISSED call, nothing to write.
  // A number nobody has, or two patients share, is never guessed: it is kept
  // for the office to assign. Quo sends the summary and transcript as their
  // own events; they fill in whichever half arrived first. Nothing reaches
  // OpenEMR from here: a clinician writes and signs the note
  // (chartCommunications.js).
  // ==========================================================================
  async function handleQuoCall(evt, opts = {}) {
    const ev = chartComms.readCallEvent(evt);
    if (!ev) return { outcome: 'ignored' };
    const key = `call:${ev.type}:${ev.callId}`;
    const events = await readRows('sms_events');
    if (seenBefore(events, key, opts)) return { outcome: 'duplicate' };
    const record = async (outcome, extra = {}) => {
      const list = await readRows('sms_events');
      list.push({ id: uuidv4(), key, quo_call_id: ev.callId, kind: 'call', outcome, at: nowIso(), ...(opts.replay ? { replay: true } : {}), ...extra });
      await db.set('sms_events', list);
      return { outcome, ...extra };
    };
    const calls = await readRows('phone_calls');
    const i = calls.findIndex(c => c && c.quo_call_id === ev.callId);
    // The summary and the transcript come as their own events, before or
    // after the call itself. One that comes first is kept on a placeholder
    // row (`pending_summary`) until the call arrives.
    if (ev.type === 'call.summary.completed' || ev.type === 'call.transcript.completed') {
      const isSummary = ev.type === 'call.summary.completed';
      const merge = (row) => (isSummary ? chartComms.mergeSummary(row, ev) : chartComms.mergeTranscript(row, ev));
      if (i === -1) {
        calls.push(merge({ id: uuidv4(), quo_call_id: ev.callId, pending_summary: true, summary: [], next_steps: [], transcript: [], created_at: nowIso(), updated_at: nowIso() }));
        await db.set('phone_calls', calls);
        return record(isSummary ? 'summary_waiting' : 'transcript_waiting');
      }
      calls[i] = merge(calls[i]);
      await db.set('phone_calls', calls);
      return record(isSummary ? 'summary_added' : 'transcript_added', { callRowId: calls[i].id });
    }
    // A call on either GFC line is a GFC call with the patient.
    if (!linesFor(evt).includes(ev.officePhone)) return record('other_line');
    if (i !== -1 && !calls[i].pending_summary) return record('duplicate_call');
    const who = resolveCaller(ev.patientPhone, await getUsers());
    if (!who.hit) {
      if (i !== -1 && calls[i].pending_summary) { calls.splice(i, 1); await db.set('phone_calls', calls); }
      await keepUnmatched({ phone: ev.patientPhone, line: lineName(ev.officePhone), kind: 'call', direction: ev.direction,
        at: ev.startedAt || ev.completedAt, answered: ev.answered, outcome: who.outcome, evt });
      return record(who.outcome);
    }
    const row = chartComms.buildCallRow({ id: i !== -1 ? calls[i].id : uuidv4(), ev, hit: who.hit, at: nowIso() });
    if (i !== -1) {
      row.summary = calls[i].summary || []; row.next_steps = calls[i].next_steps || []; row.transcript = calls[i].transcript || [];
      calls[i] = row;
    } else {
      calls.push(row);
    }
    await db.set('phone_calls', calls);
    await logActivity(fromRingRx(evt) ? 'ringrx-webhook' : 'quo-webhook', sourceName(evt), ev.answered ? 'phone_call_recorded' : 'phone_call_missed_recorded', 'client', row.client_id,
      { callRowId: row.id, direction: row.direction, withPoa: row.with_poa, withContact: row.with_contact, durationSec: row.duration_sec, replay: !!opts.replay });
    return record(ev.answered ? 'call_waiting' : 'call_missed', { clientId: row.client_id, callRowId: row.id });
  }

  // opts.replay: run again after the number was put on file (see seenBefore).
  // opts.backfill: an old text being filed late, so nobody is notified, no
  // coordinator is handed it, and nobody's text setting changes.
  async function handleQuoEvent(evt, opts = {}) {
    if (evt && /^call\./.test(String(evt.type || ''))) return handleQuoCall(evt, opts);
    const ev = quoSms.readEvent(evt);
    if (!ev || !ev.id) return { outcome: 'ignored' };
    // Both GFC lines (owner, 2026-12-03): a patient who texts the Main line is
    // as much a patient texting us as one on the Care Team line. Replies still
    // go out from the Care Team line.
    if (!linesFor(evt).includes(ev.officePhone)) return { outcome: 'other_line' };

    const events = await readRows('sms_events');
    const key = `${ev.direction}:${ev.id}`;
    if (seenBefore(events, key, opts)) return { outcome: 'duplicate' };
    const record = async (outcome, extra = {}) => {
      const list = await readRows('sms_events');
      list.push({ id: uuidv4(), key, quo_message_id: ev.id, direction: ev.direction, outcome, at: nowIso(), ...(opts.replay ? { replay: true } : {}), ...extra });
      await db.set('sms_events', list);
      return { outcome, ...extra };
    };

    // Filed already (a replay of a text that reached the thread another way).
    if ((await readRows('messages')).some(m => m && m.quo_message_id && m.quo_message_id === ev.id)) return record('duplicate_message');
    const users = await getUsers();
    if (ev.direction === 'incoming') {
      const kw = opts.backfill ? null : quoSms.keyword(ev.body);
      if (kw === 'stop' || kw === 'start') {
        // A POA for two patients matches twice; their opt-out is one setting.
        const hits = quoSms.matchPhone(ev.patientPhone, users).filter((h, i, all) => all.findIndex(x => x.user.id === h.user.id) === i);
        let changed = 0;
        for (const h of hits) {
          const u = users.find(x => x.id === h.user.id);
          if (!u) continue;
          if (kw === 'stop') { u.smsOptIn = { ...(u.smsOptIn || {}), enabled: false, stoppedAt: nowIso(), changedBy: 'text STOP' }; changed++; }
          // START turns texts back on only for someone who had turned them on
          // themselves before; it never opts in a number on its own.
          else if (u.smsOptIn && u.smsOptIn.optedInAt) { u.smsOptIn = { ...u.smsOptIn, enabled: true, stoppedAt: null, changedBy: 'text START' }; changed++; }
        }
        if (changed) {
          await db.set('users', users);
          if (typeof deps.invalidateUsersCache === 'function') deps.invalidateUsersCache();
          for (const h of hits) {
            await logActivity(h.user.id, h.user.name || 'texter', kw === 'stop' ? 'sms_opted_out' : 'sms_opted_in', 'user', h.user.id, { by: 'text', clientId: h.client.id });
          }
        }
        return record(kw === 'stop' ? 'opted_out' : 'opted_in', { changed });
      }
      const who = await resolveTextReply(ev.patientPhone, users);
      if (!who.hit) {
        await keepUnmatched({ phone: ev.patientPhone, line: lineName(ev.officePhone), kind: 'text', direction: 'incoming', at: ev.at, outcome: who.outcome, evt });
        if (opts.backfill) return record(who.outcome);
        const handoff = await handOffPatientText(ev, users, null);
        return record(who.outcome, { handoff: handoff.outcome });
      }
      const { user, client, isPoa } = who.hit;
      // They texted us, so the care team's replies go back by text too, unless
      // they ever turned texts off (quoSms.optInFromIncomingText).
      if (!opts.backfill) {
        const u = users.find(x => x && x.id === user.id);
        const next = u && quoSms.optInFromIncomingText(u.smsOptIn, nowIso());
        if (next) {
          u.smsOptIn = next;
          await db.set('users', users);
          if (typeof deps.invalidateUsersCache === 'function') deps.invalidateUsersCache();
          await logActivity(u.id, u.name || 'texter', 'sms_opted_in', 'user', u.id, { by: 'texted first', clientId: client.id });
        }
      }
      const sender = msg.senderIdentity(user, { client, isPoa });
      let thread = await careTeamThreadFor(user, client, isPoa);
      if (!thread) {
        const made = await newCareTeamThread({ user, client, isPoa, sender, at: ev.at });
        if (made.refused) {
          if (opts.backfill) return record('no_care_team', { clientId: client.id });
          const handoff = await handOffPatientText(ev, users, who.hit);
          return record('no_care_team', { clientId: client.id, handoff: handoff.outcome });
        }
        thread = made.thread;
      }
      const message = {
        id: uuidv4(), thread_id: thread.id, client_id: client.id, channel: 'care_update',
        from_user_id: sender.fromUserId, from_role: sender.fromRole, from_name: sender.fromName,
        display_name: sender.displayName, acting_for: sender.actingFor,
        body: textBody(ev), body_format: 'plain', attachments: [],
        sent_at: ev.at, read_by: [user.id], via: 'sms', quo_message_id: ev.id, ...(opts.backfill ? { filed_late: true } : {})
      };
      const saved = await appendTextMessage(thread, message);
      await logActivity(user.id, sender.fromName, 'message_sent', 'message', message.id,
        { threadId: thread.id, channel: 'care_update', clientId: client.id, role: sender.fromRole, actingFor: sender.actingFor, via: 'sms', filedLate: !!opts.backfill });
      if (opts.backfill) return record('recorded', { clientId: client.id, threadId: thread.id, messageId: message.id, filedLate: true });
      await notifyThread(saved, message, user.id);
      const handoff = await handOffPatientText(ev, users, who.hit);
      return record('recorded', { clientId: client.id, threadId: thread.id, messageId: message.id, handoff: handoff.outcome });
    }

    // Outgoing: one of our own sends, or a reply typed in the Quo app.
    const box = await readRows('sms_outbox');
    // Within ten minutes of when the text went (not of now), so a backfilled
    // copy of our own send is recognised too.
    const sentAt = Date.parse(ev.at) || Date.now();
    const ours = box.some(r => r && ((r.quo_message_id && r.quo_message_id === ev.id) ||
      (r.to === ev.patientPhone && Math.abs(Date.parse(r.sent_at || r.created_at) - sentAt) <= 10 * 60 * 1000 &&
        (r.content_sha ? r.content_sha === sha(ev.body) : String(r.content || '').trim() === ev.body.trim()))));
    if (ours) return record('own_send');
    const who = resolveTexter(ev.patientPhone, users);
    if (!who.hit) {
      await keepUnmatched({ phone: ev.patientPhone, line: lineName(ev.officePhone), kind: 'text', direction: 'outgoing', at: ev.at, outcome: who.outcome, evt });
      return record(who.outcome);
    }
    const { user, client, isPoa } = who.hit;
    let thread = await careTeamThreadFor(user, client, isPoa);
    if (!thread) {
      const made = await newCareTeamThread({ user: null, client, isPoa, sender: null, startedByName: 'GFC office (by text)', at: ev.at });
      thread = made.thread;
    }
    const message = {
      id: uuidv4(), thread_id: thread.id, client_id: client.id, channel: 'care_update',
      from_user_id: null, from_role: msg.ROLE.ADMIN, from_name: 'GFC office',
      display_name: `GFC office (by text to ${user.name || 'the patient'})`, acting_for: null,
      body: textBody(ev), body_format: 'plain', attachments: [],
      sent_at: ev.at, read_by: [], via: 'sms', quo_message_id: ev.id, quo_user_id: ev.quoUserId, ...(opts.backfill ? { filed_late: true } : {})
    };
    const saved = await appendTextMessage(thread, message);
    await logActivity(null, 'GFC office (Quo)', 'message_sent', 'message', message.id,
      { threadId: thread.id, channel: 'care_update', clientId: client.id, via: 'sms', quoUserId: ev.quoUserId, filedLate: !!opts.backfill });
    if (!opts.backfill) await notifyThread(saved, message, null, { skipClientSide: true });
    return record('recorded_office_text', { clientId: client.id, threadId: thread.id, messageId: message.id });
  }

  // ==========================================================================
  // Patient texts handed to the right coordinator, the moment they land
  // (owner, 2026-12-03). The sorting and the wording are textHandoff.js; this
  // is who receives it, the to-do, the text, and the record.
  //
  //  - Who receives each kind is the admin setting `text_handoff_settings`
  //    (Notifications → Settings). Unset, nothing is sent and the row says so.
  //  - A number that belongs to staff or to a veteran on the IME roster is not
  //    a patient texting us: a coordinator replying to a handoff, or a veteran
  //    answering the check-in text, never makes a handoff of its own.
  //  - Texts in a row from one patient join the open handoff (two hours), so
  //    the coordinator gets one text per conversation, not one per message.
  //    An urgent text never joins a routine one: it always texts.
  //  - Best-effort. A failure here never fails the webhook; the message is
  //    already in the patient's thread.
  // ==========================================================================
  const HANDOFF_SETTINGS = 'text_handoff_settings';
  const HANDOFFS = 'text_handoffs';
  const HANDOFF_ACTOR = Object.freeze({ id: 'quo_text_handoff', name: 'Patient text (Quo)' });
  const staffPhone = (u) => quoSms.toE164(u && u.phone) || quoSms.toE164(u && u.loginPhone);
  async function isKnownNonPatient(phone, users) {
    const want = quoSms.toE164(phone);
    if (!want) return false;
    if ((users || []).some(u => u && u.role !== ROLES.CLIENT && u.role !== ROLES.FAMILY && staffPhone(u) === want)) return true;
    const roster = await readRows('veteran_roster');
    return roster.some(r => r && (quoSms.toE164(r.phone) === want || quoSms.toE164(r.arrivalPhone) === want));
  }
  async function handOffPatientText(ev, users, hit) {
    try {
      if (!hit && await isKnownNonPatient(ev.patientPhone, users)) return { outcome: 'not_a_patient' };
      const sort = textHandoff.classify(ev.body);
      const settings = (await db.get(HANDOFF_SETTINGS)) || {};
      const to = textHandoff.recipientFor(sort.route, settings, users, clinicalRoles.canManageTasks);
      const line = lineName(ev.officePhone);
      const client = hit ? hit.client : null;
      const poaName = hit && hit.isPoa ? (hit.user.name || null) : null;
      const at = nowIso();
      const base = { id: uuidv4(), at, quo_message_id: ev.id, clientId: client ? String(client.id) : null,
        phone: ev.patientPhone, line, route: sort.route, reason: sort.reason, urgent: sort.urgent };
      const list = await readRows(HANDOFFS);
      if (!to) {
        list.push({ ...base, outcome: 'no_recipient', assigneeId: null });
        await db.set(HANDOFFS, list);
        console.error(`[HANDOFF] a ${sort.route} text arrived and nobody is set to receive it (Notifications → Settings).`);
        return { outcome: 'no_recipient' };
      }
      const join = sort.urgent ? null : textHandoff.openHandoffToJoin(list.filter(h => h.outcome === 'handed_off'),
        { clientId: client && client.id, phone: ev.patientPhone, assigneeId: to.id });
      if (join) {
        // Add the new message to the open to-do, and text nobody again.
        if (join.taskId) {
          const tasks = await readRows('clinical_tasks');
          const t = tasks.find(x => x && x.id === join.taskId);
          if (t && t.status === 'open') {
            t.detail = `${t.detail || ''}\n\nAnother text, ${at}:\n${String(ev.body || '')}`.slice(0, clinicalTasks.DETAIL_MAX);
            t.updatedAt = at;
            await db.set('clinical_tasks', tasks);
          }
        }
        join.followOns = (join.followOns || 0) + 1;
        await db.set(HANDOFFS, list);
        return { outcome: 'joined' };
      }
      // The to-do. A number not on file has no patient, and a to-do is always
      // about a patient (clinicalTasks rule 2), so that one is a text only.
      let taskId = null;
      if (client) {
        const findUser = (id) => (users || []).find(u => u && String(u.id) === String(id)) || null;
        const fields = textHandoff.taskFields({ patientName: client.name || 'Patient', fromPoa: !!poaName, poaName,
          callback: ev.patientPhone, reason: sort.reason, urgent: sort.urgent, line, body: ev.body, at });
        const task = clinicalTasks.createTask({ input: { ...fields, assigneeId: to.id }, actor: HANDOFF_ACTOR, client, findUser, now: at });
        const tasks = await readRows('clinical_tasks');
        tasks.push(task);
        await db.set('clinical_tasks', tasks);
        taskId = task.id;
      }
      const phone = staffPhone(to);
      const content = textHandoff.handoffText({ patientName: client ? (client.name || 'Patient') : null, fromPoa: !!poaName, poaName,
        callback: ev.patientPhone, reason: sort.reason, line, url: `${await appBase()}${links.tasksFor(to)}` });
      const sent = phone
        ? await sendAccountText({ user: to, to: phone, content, kind: 'text_handoff' })
        : { ok: false, error: 'No US mobile number on their user record.' };
      const fresh = await readRows(HANDOFFS);
      fresh.push({ ...base, outcome: 'handed_off', assigneeId: String(to.id), assigneeName: to.name || null, taskId,
        texted: !!sent.ok, textError: sent.ok ? null : (sent.error || 'The text did not send.') });
      await db.set(HANDOFFS, fresh);
      // The audit says THAT a handoff happened and to whom, never the message.
      await logActivity(null, HANDOFF_ACTOR.name, 'text_handed_off', 'client', client ? client.id : null,
        { route: sort.route, urgent: sort.urgent, assigneeId: to.id, taskId, texted: !!sent.ok, line });
      return { outcome: sent.ok ? 'handed_off' : 'handed_off_untexted' };
    } catch (e) {
      console.error('[HANDOFF] could not hand off a patient text:', e.message);
      return { outcome: 'handoff_failed' };
    }
  }

  // The admin setting and the recent handoffs. Admin only: this decides who
  // is told about every patient text.
  const requireAdminOnly = (req, res, next) => (req.user && req.user.role === ROLES.ADMIN)
    ? next() : res.status(403).json({ error: 'Only an admin can change who receives patient texts.', code: 'ADMIN_ONLY' });
  async function handoffView() {
    const users = await getUsers();
    const settings = (await db.get(HANDOFF_SETTINGS)) || {};
    const eligible = users.filter(u => u && (u.accountStatus || 'active') !== 'inactive' && clinicalRoles.canManageTasks(u))
      .map(u => ({ id: String(u.id), name: u.name || u.email || 'Unnamed', hasPhone: !!staffPhone(u) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const nameOfClient = (id) => { const c = users.find(u => u && String(u.id) === String(id)); return c ? c.name : null; };
    const recent = (await readRows(HANDOFFS)).slice(-25).reverse().map(h => ({
      at: h.at, route: h.route, reason: h.reason, urgent: !!h.urgent, line: h.line, outcome: h.outcome,
      patientName: h.clientId ? nameOfClient(h.clientId) : null,
      callback: textHandoff.prettyPhone(h.phone), assigneeName: h.assigneeName || null,
      texted: !!h.texted, textError: h.textError || null, followOns: h.followOns || 0
    }));
    return {
      clinicalUserId: settings.clinicalUserId || null, operationsUserId: settings.operationsUserId || null,
      updatedAt: settings.updatedAt || null, updatedByName: settings.updatedByName || null,
      texting: quoSms.status().sending, eligible, recent
    };
  }
  router.get('/api/admin/text-handoffs', authenticateToken, requireAdminOnly, async (req, res) => {
    try { res.json(await handoffView()); }
    catch (e) { console.error('[HANDOFF] view error:', e); res.status(500).json({ error: 'Server error' }); }
  });
  router.put('/api/admin/text-handoffs', authenticateToken, requireAdminOnly, async (req, res) => {
    try {
      const users = await getUsers();
      const pick = (v, label) => {
        if (v === null || v === undefined || v === '') return null;
        const u = users.find(x => x && String(x.id) === String(v));
        if (!u || (u.accountStatus || 'active') === 'inactive' || !clinicalRoles.canManageTasks(u)) {
          const err = new Error(`The ${label} recipient must be an active member of the clinical team.`); err.code = 'HANDOFF_RECIPIENT_INVALID'; throw err;
        }
        return String(u.id);
      };
      let next;
      try {
        next = { clinicalUserId: pick(req.body && req.body.clinicalUserId, 'clinical'),
          operationsUserId: pick(req.body && req.body.operationsUserId, 'clinical operations') };
      } catch (e) { return res.status(400).json({ error: e.message, code: e.code }); }
      await db.set(HANDOFF_SETTINGS, { ...next, updatedAt: nowIso(), updatedById: req.user.id, updatedByName: req.user.name || req.user.email || null });
      await logActivity(req.user.id, req.user.name || req.user.email, 'text_handoff_settings_changed', 'settings', HANDOFF_SETTINGS, next);
      res.json(await handoffView());
    } catch (e) { console.error('[HANDOFF] save error:', e); res.status(500).json({ error: 'Server error' }); }
  });

  // ==========================================================================
  // Calls and texts not matched to a patient (owner, 2026-12-07: "calls and
  // texts from patients to the main line or coordinator line are supposed to
  // save to the chart, why isn't this happening for all patients"). Most were
  // from a number not on the patient's file. Admin only: the list names phone
  // numbers, never what was said.
  //
  //  - Putting a number on a patient's file files every call and text kept for
  //    it to that chart at once, then reads Quo's history for it.
  //  - A backfill reads Quo's history (calls, texts, call summaries and
  //    transcripts) for every number on every active patient's file and runs
  //    each one through the same code a live webhook does. A backfilled text
  //    notifies nobody and is handed to nobody: it is filed late, not news.
  //  - "Not a patient" hides the number and stops keeping its calls.
  // ==========================================================================
  const BACKFILL_LAST = 'quo_backfill_last';
  const BACKFILL_DAYS_DEFAULT = 90;
  const BACKFILL_DAYS_MAX = 365;
  const activeClients = (users) => users.filter(u => u && u.role === ROLES.CLIENT && (u.accountStatus || 'active') !== 'inactive' &&
    !require('../testRecords').isTestRecord(u));
  // Every number that reaches a patient's chart: theirs, their POAs', and for
  // calls, family and contacts on their file.
  function numbersForClient(client, users) {
    const nums = new Set(quoSms.phonesForClient(client));
    for (const u of users) {
      if (!u || u.role !== ROLES.FAMILY || (u.accountStatus || 'active') === 'inactive') continue;
      if (!familyLinks.linksOf(u).some(l => String(l.clientId) === String(client.id))) continue;
      [u.phone, u.loginPhone].map(quoSms.toE164).filter(Boolean).forEach(n => nums.add(n));
    }
    const intake = client.intake || {};
    [intake.primaryContact, ...(Array.isArray(intake.emergencyContacts) ? intake.emergencyContacts : [])]
      .map(p => p && quoSms.toE164(p.phone)).filter(Boolean).forEach(n => nums.add(n));
    return [...nums];
  }

  // Does Quo actually send this app every event, on both lines? Read from
  // Quo's own webhook settings with the server's key; cached ten minutes.
  let webhookCheck = { at: 0, value: null };
  async function quoWebhookCheck({ fresh = false } = {}) {
    if (!fresh && webhookCheck.value && Date.now() - webhookCheck.at < 10 * 60 * 1000) return webhookCheck.value;
    let value;
    if (!process.env.QUO_API_KEY || typeof smsClient.listWebhooks !== 'function') {
      value = { ok: false, checked: false, lines: [], problems: ['Quo is not set up for reading its settings (QUO_API_KEY).'] };
    } else {
      try {
        const [hooks, all] = await Promise.all([smsClient.listWebhooks(), smsClient.listPhoneNumbers()]);
        const lines = [{ name: 'Main line', number: quoSms.officeNumber() }, { name: '346 line', number: quoSms.careTeamNumber() }]
          .filter(l => l.number).map(l => ({ ...l, id: (all.find(p => p.number === l.number) || {}).id || null }));
        value = { checked: true, ...quoSms.webhookCoverage(hooks, lines) };
      } catch (e) {
        value = { ok: false, checked: false, lines: [], problems: [`Could not read Quo's webhook settings: ${String(e.message).slice(0, 120)}`] };
      }
    }
    value.at = nowIso();
    webhookCheck = { at: Date.now(), value };
    return value;
  }
  // Names and gaps only (no URL, key or id), so it can sit beside /healthz.
  router.get('/healthz/quo-webhook', async (req, res) => {
    const v = await quoWebhookCheck();
    res.status(v.ok ? 200 : 503).json(v);
  });

  // Signing keys for webhooks this app made itself (Connect Quo below). Kept
  // only on the server, beside QUO_WEBHOOK_SECRET; never shown or logged.
  const QUO_KEYS = 'quo_webhook_keys';
  async function storedQuoKeys() {
    const rows = (await db.get(QUO_KEYS)) || [];
    return rows.map(r => r && r.key).filter(Boolean);
  }

  // Connect Quo: make whatever webhooks the check says are missing, pointed at
  // this app, for exactly the lines missing them. Nothing existing is changed.
  async function connectQuo() {
    const check = await quoWebhookCheck({ fresh: true });
    if (!check.checked) return { ok: false, error: check.problems[0] || 'Could not read Quo.' };
    if (check.ok) return { ok: true, made: [], check };
    const base = await appBase();
    if (!/^https:\/\//i.test(base)) return { ok: false, error: 'The app address is not https, so Quo cannot be pointed at it.' };
    const all = await smsClient.listPhoneNumbers();
    const idOf = (name) => {
      const number = name === 'Main line' ? quoSms.officeNumber() : quoSms.careTeamNumber();
      return (all.find(p => p.number === number) || {}).id || null;
    };
    const byKind = new Map();
    for (const line of check.lines) {
      const id = idOf(line.name);
      if (!id) continue;
      for (const ev of line.missingEvents) {
        const kind = quoSms.WEBHOOK_KIND_FOR_EVENT[ev];
        if (!byKind.has(kind)) byKind.set(kind, { events: new Set(), ids: new Set() });
        byKind.get(kind).events.add(ev);
        if (kind === 'messages') byKind.get(kind).events.add('message.delivered');
        byKind.get(kind).ids.add(id);
      }
    }
    const made = []; const failed = [];
    for (const [kind, want] of byKind) {
      try {
        const w = await smsClient.createWebhook(kind, { url: `${base}/api/webhooks/quo`, events: [...want.events], resourceIds: [...want.ids], label: 'GFC app: calls and texts to chart' });
        if (w.key) {
          const rows = (await db.get(QUO_KEYS)) || [];
          rows.push({ id: w.id, kind, key: w.key, created_at: nowIso() });
          await db.set(QUO_KEYS, rows);
        }
        made.push({ kind, events: [...want.events], keyKept: !!w.key });
      } catch (e) { failed.push({ kind, error: String(e.message).slice(0, 160) }); }
    }
    const after = await quoWebhookCheck({ fresh: true });
    return { ok: !failed.length && after.ok, made, failed, check: after };
  }
  router.post('/api/admin/quo-connect', authenticateToken, requireAdminOnly, async (req, res) => {
    try {
      const out = await connectQuo();
      await logActivity(req.user.id, req.user.name || req.user.email, 'quo_webhooks_connected', 'quo', null,
        { made: (out.made || []).map(m => m.kind), failed: (out.failed || []).length });
      if (out.error) return res.status(502).json({ error: out.error, code: 'QUO_CONNECT_FAILED' });
      res.json({ ...(await unmatchedView()), result: out });
    } catch (e) { console.error('[QUO] connect error:', e); res.status(500).json({ error: 'Server error' }); }
  });

  // ==========================================================================
  // The RingRx clinical line (owner, 2026-12-07). RingRx posts each text and
  // each finished call; ringrxComms turns them into the events the Quo
  // handlers read, so they file to the chart by the same code. Authenticated
  // with the same secret as the fax callback.
  // ==========================================================================
  async function ringrxWebhook(req, res, toEvent) {
    try {
      const check = inboundFax.verifyWebhook(req.headers);
      if (!check.ok) return res.status(check.status).json({ error: check.status === 503 ? 'RingRx is not connected.' : 'Not authorized.', code: check.code });
      const evt = toEvent(ringrxComms.readBody(req));
      // RingRx retries anything that is not 2xx, so an event we do not file
      // (another number, an internal call) is still answered 200.
      if (!evt) return res.json({ received: true, outcome: 'ignored' });
      const out = await handleQuoEvent(evt);
      res.json({ received: true, outcome: out.outcome });
    } catch (e) {
      console.error('[RINGRX] call/text webhook error:', e);
      if (!res.headersSent) res.status(500).json({ error: 'Server error' });
    }
  }
  router.post('/api/webhooks/ringrx/sms', (req, res) => ringrxWebhook(req, res, (b) => ringrxComms.smsEvent(b)));
  router.post('/api/webhooks/ringrx/cdr', (req, res) => ringrxWebhook(req, res, (b) => ringrxComms.cdrEvent(b)));

  const ringrxClient = deps.ringrxClient || ringrx;
  let ringrxCheck = { at: 0, value: null };
  async function ringrxCallsCheck({ fresh = false } = {}) {
    if (!fresh && ringrxCheck.value && Date.now() - ringrxCheck.at < 10 * 60 * 1000) return ringrxCheck.value;
    let value;
    const api = ringrxClient.status();
    const hook = inboundFax.webhookStatus();
    if (!api.configured || !hook.configured) {
      value = { checked: false, ok: false, problems: [api.configured ? hook.reason : api.reason].filter(Boolean) };
    } else {
      try {
        const urls = ringrxComms.callbackUrls(await appBase());
        const st = await ringrxClient.callsAndTextsStatus({ smsUrl: urls.sms, cdrUrl: urls.cdr, number: ringrxComms.clinicalLine() });
        const problems = [];
        if (!st.numberFound) problems.push('The clinical line was not found on the RingRx account.');
        if (!st.calls) problems.push('RingRx is not sending finished calls to this app.');
        if (!st.texts) problems.push('RingRx is not sending the clinical line\'s texts to this app.');
        value = { checked: true, ok: !problems.length, calls: st.calls, texts: st.texts, problems };
      } catch (e) {
        value = { checked: false, ok: false, problems: [`Could not read RingRx's settings: ${String(e.message).slice(0, 120)}`] };
      }
    }
    value.line = quoSms.prettyPhone(ringrxComms.clinicalLine());
    value.at = nowIso();
    ringrxCheck = { at: Date.now(), value };
    return value;
  }
  router.get('/healthz/ringrx-calls', async (req, res) => {
    const v = await ringrxCallsCheck();
    res.status(v.ok ? 200 : 503).json(v);
  });
  router.post('/api/admin/ringrx-calls-connect', authenticateToken, requireAdminOnly, async (req, res) => {
    try {
      const hook = inboundFax.webhookStatus();
      if (!hook.configured) return res.status(503).json({ error: hook.reason, code: 'RINGRX_WEBHOOK_NOT_CONFIGURED' });
      const api = ringrxClient.status();
      if (!api.configured) return res.status(503).json({ error: api.reason, code: 'RINGRX_NOT_CONFIGURED' });
      const urls = ringrxComms.callbackUrls(await appBase());
      let out;
      try {
        out = await ringrxClient.connectCallsAndTexts({ smsUrl: urls.sms, cdrUrl: urls.cdr, number: ringrxComms.clinicalLine(),
          username: inboundFax.BASIC_USERNAME, password: String(process.env.RINGRX_WEBHOOK_SECRET || '').trim() });
      } catch (e) { return res.status(502).json({ error: e.message, code: e.code || 'RINGRX_SETUP_FAILED' }); }
      await logActivity(req.user.id, req.user.name || req.user.email, 'ringrx_calls_texts_connected', 'ringrx', out.cdrCallbackId,
        { textsBound: out.textsBound, created: out.created });
      await ringrxCallsCheck({ fresh: true });
      res.json({ ...(await unmatchedView()), result: out });
    } catch (e) { console.error('[RINGRX] connect error:', e); res.status(500).json({ error: 'Server error' }); }
  });

  async function unmatchedView() {
    const users = await getUsers();
    const rows = await readRows(UNMATCHED);
    const ignored = (await db.get(UNMATCHED_IGNORED)) || [];
    const byPhone = new Map();
    for (const r of rows) {
      if (!r || r.status !== 'open' || ignored.includes(r.phone)) continue;
      const g = byPhone.get(r.phone) || { phone: r.phone, display: quoSms.prettyPhone(r.phone), calls: 0, missedCalls: 0, texts: 0, lines: new Set(), first: r.at, last: r.at };
      if (r.kind === 'call') { g.calls++; if (r.answered === false) g.missedCalls++; } else g.texts++;
      g.lines.add(LINE_LABELS[r.line] || 'Main line');
      if (String(r.at) < String(g.first)) g.first = r.at;
      if (String(r.at) > String(g.last)) g.last = r.at;
      byPhone.set(r.phone, g);
    }
    const numbers = [...byPhone.values()].map(g => ({ ...g, lines: [...g.lines] })).sort((a, b) => String(b.last).localeCompare(String(a.last)));
    const clients = activeClients(users);
    const alternates = [];
    for (const c of clients) {
      for (const a of (Array.isArray(c.alternatePhones) ? c.alternatePhones : [])) {
        const phone = quoSms.toE164(a && typeof a === 'object' ? a.phone : a);
        if (phone) alternates.push({ clientId: String(c.id), clientName: c.name || 'Patient', phone, display: quoSms.prettyPhone(phone),
          label: (a && a.label) || null, addedByName: (a && a.addedByName) || null, addedAt: (a && a.addedAt) || null });
      }
    }
    // Is the webhook reaching us at all? The last event, and the last 30 days by outcome.
    const events = await readRows('sms_events');
    const since = Date.now() - 30 * 24 * 3600 * 1000;
    const recent = events.filter(e => e && Date.parse(e.at) >= since && !e.replay);
    const count = (pred) => recent.filter(pred).length;
    const quoReady = quoSms.status();
    return {
      numbers,
      clients: clients.map(c => ({ id: String(c.id), name: c.name || 'Patient' })).sort((a, b) => a.name.localeCompare(b.name)),
      alternates: alternates.sort((a, b) => a.clientName.localeCompare(b.clientName)),
      webhook: {
        receiving: quoReady.receiving,
        lastEventAt: events.length ? events.filter(e => e && !e.replay).map(e => e.at).sort().slice(-1)[0] || null : null,
        last30: {
          callsCharted: count(e => e.kind === 'call' && (e.outcome === 'call_waiting' || e.outcome === 'call_missed')),
          textsCharted: count(e => e.kind !== 'call' && /^recorded/.test(String(e.outcome))),
          notOnFile: count(e => e.outcome === 'unknown_number' || e.outcome === 'ambiguous_number'),
          otherLine: count(e => e.outcome === 'other_line')
        }
      },
      quoSettings: await quoWebhookCheck(),
      ringrxSettings: await ringrxCallsCheck(),
      backfill: { available: !!process.env.QUO_API_KEY && typeof smsClient.listCalls === 'function', last: (await db.get(BACKFILL_LAST)) || null }
    };
  }

  // Run Quo's history for some numbers through the live handlers.
  async function backfillNumbers(numbers, { days = BACKFILL_DAYS_DEFAULT } = {}) {
    const out = { calls: 0, callsCharted: 0, texts: 0, textsCharted: 0, summaries: 0, transcripts: 0, numbers: numbers.length, errors: [] };
    if (!numbers.length) return out;
    if (!process.env.QUO_API_KEY || typeof smsClient.listCalls !== 'function') { out.errors.push('Quo is not set up for reading history (QUO_API_KEY).'); return out; }
    const createdAfter = new Date(Date.now() - Math.min(Math.max(Number(days) || BACKFILL_DAYS_DEFAULT, 1), BACKFILL_DAYS_MAX) * 24 * 3600 * 1000).toISOString();
    let lines;
    try {
      const all = await smsClient.listPhoneNumbers();
      lines = quoSms.gfcLines().map(n => ({ number: n, id: (all.find(p => p.number === n) || {}).id })).filter(l => l.id);
    } catch (e) { out.errors.push(`Could not list the Quo lines: ${e.message}`); return out; }
    if (!lines.length) { out.errors.push('Neither GFC line was found in Quo.'); return out; }
    for (const participant of numbers) {
      for (const line of lines) {
        try {
          const calls = await smsClient.listCalls({ phoneNumberId: line.id, participant, createdAfter });
          for (const c of calls.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))) {
            out.calls++;
            const evt = quoSms.callEventFromApi(c, { line: line.number, participant });
            const r = await handleQuoCall(evt, { replay: true, backfill: true });
            if (r.outcome === 'call_waiting' || r.outcome === 'call_missed') out.callsCharted++;
            const row = (await readRows('phone_calls')).find(x => x && x.quo_call_id === String(c.id) && !x.pending_summary);
            if (!row) continue;
            if (!(row.summary || []).length) {
              const sum = await smsClient.getCallSummary(c.id).catch(() => null);
              if (sum && (sum.summary || []).length) {
                await handleQuoCall({ type: 'call.summary.completed', data: { object: { ...sum, callId: c.id } } }, { replay: true, backfill: true });
                out.summaries++;
              }
            }
            if (!(row.transcript || []).length) {
              const tr = await smsClient.getCallTranscript(c.id).catch(() => null);
              if (tr && (tr.dialogue || []).length) {
                await handleQuoCall({ type: 'call.transcript.completed', data: { object: { ...tr, callId: c.id } } }, { replay: true, backfill: true });
                out.transcripts++;
              }
            }
          }
          const texts = await smsClient.listMessages({ phoneNumberId: line.id, participant, createdAfter });
          for (const m of texts.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))) {
            out.texts++;
            const r = await handleQuoEvent(quoSms.messageEventFromApi(m, { line: line.number, participant }), { replay: true, backfill: true });
            if (/^recorded/.test(String(r.outcome))) out.textsCharted++;
          }
        } catch (e) {
          out.errors.push(`${quoSms.prettyPhone(participant)} on the ${line.number === quoSms.careTeamNumber() ? '346' : 'Main'} line: ${e.message}`);
        }
      }
    }
    return out;
  }

  // File every kept event for one number again, now that it is on a file.
  async function refileKept(phone) {
    const rows = await readRows(UNMATCHED);
    const mine = rows.filter(r => r && r.status === 'open' && r.phone === phone).sort((a, b) => String(a.at).localeCompare(String(b.at)));
    let filed = 0;
    for (const r of mine) {
      const res = await handleQuoEvent(r.event, { replay: true, backfill: true });
      if (['call_waiting', 'call_missed'].includes(res.outcome) || /^recorded/.test(String(res.outcome))) filed++;
    }
    const fresh = await readRows(UNMATCHED);
    const ids = new Set(mine.map(r => r.id));
    fresh.forEach(r => { if (r && ids.has(r.id)) { r.status = 'filed'; r.filed_at = nowIso(); } });
    await db.set(UNMATCHED, fresh);
    return { kept: mine.length, filed };
  }

  router.get('/api/admin/quo-unmatched', authenticateToken, requireAdminOnly, async (req, res) => {
    try { res.json(await unmatchedView()); }
    catch (e) { console.error('[QUO] unmatched view error:', e); res.status(500).json({ error: 'Server error' }); }
  });

  // "This is <patient>'s number." Adds it to the patient's other numbers,
  // files what was kept, then reads Quo's history for it.
  router.post('/api/admin/quo-unmatched/assign', authenticateToken, requireAdminOnly, async (req, res) => {
    try {
      const phone = quoSms.toE164(req.body && req.body.phone);
      if (!phone) return res.status(400).json({ error: 'That is not a US phone number.', code: 'PHONE_INVALID' });
      if (quoSms.gfcLines().concat(ringrxComms.clinicalLine()).includes(phone)) return res.status(400).json({ error: 'That is a GFC line, not a patient number.', code: 'PHONE_IS_GFC_LINE' });
      const label = String((req.body && req.body.label) || '').trim().slice(0, 60) || null;
      const users = await getUsers();
      const client = activeClients(users).find(u => String(u.id) === String(req.body && req.body.clientId));
      if (!client) return res.status(404).json({ error: 'Choose an active patient.', code: 'CLIENT_NOT_FOUND' });
      const owners = quoSms.matchPhone(phone, users).map(h => h.client).filter(c => String(c.id) !== String(client.id));
      if (owners.length) {
        return res.status(409).json({ error: `That number is already on ${owners[0].name || 'another patient'}'s file. A number on two files is never guessed between.`, code: 'PHONE_ON_OTHER_FILE' });
      }
      if (await isKnownNonPatient(phone, users)) return res.status(409).json({ error: 'That number belongs to a staff member or a veteran on the IME roster.', code: 'PHONE_NOT_PATIENT' });
      const u = users.find(x => x && String(x.id) === String(client.id));
      if (!quoSms.phonesForClient(u).includes(phone)) {
        u.alternatePhones = [...(Array.isArray(u.alternatePhones) ? u.alternatePhones : []),
          { phone, label, addedAt: nowIso(), addedById: req.user.id, addedByName: req.user.name || req.user.email || null }];
        await db.set('users', users);
        if (typeof deps.invalidateUsersCache === 'function') deps.invalidateUsersCache();
      }
      const ignored = (await db.get(UNMATCHED_IGNORED)) || [];
      if (ignored.includes(phone)) await db.set(UNMATCHED_IGNORED, ignored.filter(p => p !== phone));
      await logActivity(req.user.id, req.user.name || req.user.email, 'patient_phone_added', 'client', client.id, { source: 'quo_unmatched', label });
      const refiled = await refileKept(phone);
      const history = await backfillNumbers([phone], { days: req.body && req.body.days });
      await logActivity(req.user.id, req.user.name || req.user.email, 'quo_history_filed', 'client', client.id,
        { callsCharted: history.callsCharted, textsCharted: history.textsCharted, refiled: refiled.filed });
      res.json({ ...(await unmatchedView()), result: { clientName: client.name || 'Patient', refiled, history } });
    } catch (e) { console.error('[QUO] assign error:', e); res.status(500).json({ error: 'Server error' }); }
  });

  router.post('/api/admin/quo-unmatched/ignore', authenticateToken, requireAdminOnly, async (req, res) => {
    try {
      const phone = quoSms.toE164(req.body && req.body.phone);
      if (!phone) return res.status(400).json({ error: 'That is not a US phone number.', code: 'PHONE_INVALID' });
      const ignored = (await db.get(UNMATCHED_IGNORED)) || [];
      if (!ignored.includes(phone)) await db.set(UNMATCHED_IGNORED, ignored.concat([phone]));
      // What was kept for a number that is not a patient is not kept longer.
      const rows = await readRows(UNMATCHED);
      await db.set(UNMATCHED, rows.filter(r => !(r && r.phone === phone && r.status === 'open')));
      await logActivity(req.user.id, req.user.name || req.user.email, 'quo_number_marked_not_patient', 'settings', UNMATCHED, {});
      res.json(await unmatchedView());
    } catch (e) { console.error('[QUO] ignore error:', e); res.status(500).json({ error: 'Server error' }); }
  });

  // Take an added number off a patient's file. Calls already charted stay.
  router.post('/api/admin/quo-unmatched/remove-number', authenticateToken, requireAdminOnly, async (req, res) => {
    try {
      const phone = quoSms.toE164(req.body && req.body.phone);
      const users = await getUsers();
      const u = users.find(x => x && x.role === ROLES.CLIENT && String(x.id) === String(req.body && req.body.clientId));
      if (!u || !phone) return res.status(404).json({ error: 'That number is not on that patient\'s file.', code: 'PHONE_NOT_FOUND' });
      const before = Array.isArray(u.alternatePhones) ? u.alternatePhones : [];
      u.alternatePhones = before.filter(a => quoSms.toE164(a && typeof a === 'object' ? a.phone : a) !== phone);
      if (u.alternatePhones.length === before.length) return res.status(404).json({ error: 'That number is not on that patient\'s file.', code: 'PHONE_NOT_FOUND' });
      await db.set('users', users);
      if (typeof deps.invalidateUsersCache === 'function') deps.invalidateUsersCache();
      await logActivity(req.user.id, req.user.name || req.user.email, 'patient_phone_removed', 'client', u.id, { source: 'quo_unmatched' });
      res.json(await unmatchedView());
    } catch (e) { console.error('[QUO] remove number error:', e); res.status(500).json({ error: 'Server error' }); }
  });

  // Read Quo's history for every active patient's numbers. It runs in the
  // background; the card shows the last run's result.
  let backfillRunning = false;
  router.post('/api/admin/quo-backfill', authenticateToken, requireAdminOnly, async (req, res) => {
    try {
      if (backfillRunning) return res.status(409).json({ error: 'A backfill is already running.', code: 'BACKFILL_RUNNING' });
      if (!process.env.QUO_API_KEY || typeof smsClient.listCalls !== 'function') return res.status(503).json({ error: 'Quo is not set up for reading history (QUO_API_KEY).', code: 'SMS_NOT_CONFIGURED' });
      const days = Math.min(Math.max(Number(req.body && req.body.days) || BACKFILL_DAYS_DEFAULT, 1), BACKFILL_DAYS_MAX);
      const users = await getUsers();
      const numbers = [...new Set(activeClients(users).flatMap(c => numbersForClient(c, users)))];
      backfillRunning = true;
      const startedAt = nowIso();
      await db.set(BACKFILL_LAST, { status: 'running', startedAt, days, byName: req.user.name || req.user.email || null });
      (async () => {
        try {
          const result = await backfillNumbers(numbers, { days });
          await db.set(BACKFILL_LAST, { status: 'done', startedAt, finishedAt: nowIso(), days, byName: req.user.name || req.user.email || null, ...result });
          await logActivity(req.user.id, req.user.name || req.user.email, 'quo_history_backfilled', 'settings', BACKFILL_LAST,
            { days, numbers: result.numbers, callsCharted: result.callsCharted, textsCharted: result.textsCharted, errors: result.errors.length });
        } catch (e) {
          await db.set(BACKFILL_LAST, { status: 'failed', startedAt, finishedAt: nowIso(), days, error: e.message });
        } finally { backfillRunning = false; }
      })();
      res.json({ started: true, numbers: numbers.length, days });
    } catch (e) { backfillRunning = false; console.error('[QUO] backfill error:', e); res.status(500).json({ error: 'Server error' }); }
  });

  // Quo's webhook. The raw body is kept by express.raw() in server.js, because
  // the signature is over the exact bytes Quo sent. Anything unsigned or badly
  // signed is refused and nothing is read from it. Quo is answered 200 for
  // anything it signed, even an event we do not use, so it does not retry.
  router.post('/api/webhooks/quo', async (req, res) => {
    try {
      const secrets = quoSms.webhookSecrets().concat(await storedQuoKeys());
      const header = req.headers['openphone-signature'] || req.headers['quo-signature'];
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));
      if (!secrets.length) return res.status(503).json({ error: 'The Quo webhook is not set up: QUO_WEBHOOK_SECRET is missing on the server.', code: 'SMS_NOT_CONFIGURED' });
      if (!quoSms.verifyAnySignature(raw, header, secrets)) return res.status(401).json({ error: 'bad signature: the signing key does not match QUO_WEBHOOK_SECRET', code: 'QUO_BAD_SIGNATURE' });
      let evt;
      try { evt = JSON.parse(raw.toString('utf8')); } catch (_) { return res.status(400).json({ error: 'bad body' }); }
      const result = await handleQuoEvent(evt);
      res.json({ received: true, outcome: result.outcome });
    } catch (error) {
      console.error('[SMS] webhook error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Notification — the EXISTING queue, never a second one
  // ==========================================================================
  async function notifyThread(thread, message, senderId, opts = {}) {
    const users = await getUsers();
    const label = msg.threadTitle(thread);
    const channel = msg.channelById(thread.channel);
    const recipients = new Set(thread.participant_ids || []);
    // A POA designated AFTER the thread began, or a clinician's own POA
    // recipients, are read fresh: the participant list on the row is a snapshot.
    const threadClient = users.find(x => x && x.id === thread.client_id && x.role === ROLES.CLIENT);
    if (channel && channel.includesPoa && !thread.audience_chosen) {
      if (threadClient) poaIdsFor(users, threadClient).forEach(id => recipients.add(id));
    }
    // A POA stands in for the patient (owner, 2026-10-26): on ANY channel where
    // the patient is told about a message, their designated POAs are told too,
    // read fresh so a POA added later still hears. Without this a patient
    // with no login of their own (placeholder email) had nobody told at all
    // on Direct, Clinical Escalation or Support.
    if (threadClient && recipients.has(threadClient.id)) {
      poaIdsFor(users, threadClient).forEach(id => recipients.add(id));
    }
    for (const id of recipients) {
      if (id === senderId) continue;
      const u = users.find(x => x && x.id === id);
      // A placeholder login (a patient whose POA signs in for them) has no inbox.
      // Someone who signs in by phone hears by text instead (phoneLogin.js).
      if (!u || ((!u.email || familyLinks.isPlaceholderEmail(u.email)) && !phoneLogin.mayTextNotices(u))) continue;
      // Admin sees Direct threads but is not emailed about them (owner, 2026-10-15).
      if (thread.channel === 'direct_care' && u.role === ROLES.ADMIN) continue;
      // A family member who is no longer the client's designated POA was on the
      // row when it began; the gate that hides the thread from them must also
      // stop the email.
      // Care Team is staff only (owner, 2026-12-07): nobody on the patient's
      // side is told about one, whatever an old row lists.
      if (channel && channel.staffOnly && (u.role === ROLES.CLIENT || u.role === ROLES.FAMILY)) continue;
      // On a Care Update a family member is told only while they are still
      // linked to this patient: a POA, or a family member the sender ticked.
      if (thread.channel === 'care_update' && u.role === ROLES.FAMILY) {
        const owner = users.find(x => x && x.id === thread.client_id && x.role === ROLES.CLIENT);
        const linked = owner ? familyLinks.familyFor(users, owner.id).map(f => f.user.id) : [];
        if (!owner || !linked.includes(u.id)) continue;
        const poa = poaIdsFor(users, owner).includes(u.id);
        if (thread.patient_side_chosen && !poa && !(thread.family_chosen_ids || []).includes(u.id)) continue;
      }
      // A PATIENT OR THEIR FAMILY IS TOLD IN A PHI-FREE SENTENCE, ON EVERY
      // CHANNEL. This used to be wired to `care_team` alone, so on the other
      // four channels a client is a participant of — Support, Clinical
      // Escalation, Admin Direct, Care Coordination — the patient received the
      // STAFF notice instead: a subject reading "Clinical Escalation — Ada
      // Bell" and a body telling Ada that somebody "sent you a message about
      // Ada Bell". Three things wrong with that and the channel was only one:
      // it talks about the reader in the third person, it puts their name and
      // the nature of the conversation in a subject line anyone glancing at the
      // inbox can read, and it was not marked as PHI so it would send on a
      // transport outside the BAA.
      //
      // The wording names no channel either. "A clinical escalation about you"
      // is not news to break by email, and the portal is one click away.
      const fromStaff = ![msg.ROLE.CLIENT, msg.ROLE.FAMILY, 'POA'].includes(message.from_role);
      const clientSide = u.role === ROLES.CLIENT || u.role === ROLES.FAMILY;
      // A text typed in the Quo app already reached the patient; it is only
      // being recorded, so the patient side is not told again.
      if (clientSide && opts.skipClientSide) continue;
      if (clientSide) {
        // The patient's conversation with the care team only (Care Update since
        // 2026-12-07; Care Team before): the message itself, by text, to a
        // patient or POA who turned texts on (owner, 2026-10-15). Best-effort:
        // a texting failure never fails the send, and the email below still goes.
        const isPatientOrPoa = u.role === ROLES.CLIENT || (threadClient && poaIdsFor(users, threadClient).includes(u.id));
        if (thread.channel === 'care_update' && isPatientOrPoa) {
          let textedMessage = null;
          try { textedMessage = await textMessageTo(u, thread, message); }
          catch (e) { console.error('[SMS] could not queue a text:', e.message); }
          // They already have the message itself by text; a second text saying
          // "you have an update" would be noise.
          if (textedMessage && !phoneLogin.hasRealEmail(u)) continue;
        }
        await queueNotification('message_received', u.id, u.email, u.name,
          {
            subject: fromStaff ? 'A new message from your care team' : 'A new message in your conversation',
            body: (fromStaff ? 'Your care team has sent you a message.' : 'There is a new message in your conversation.')
              + ' Sign in to your portal to read it. For privacy we do not put messages in email.',
            // A family member may be linked to several patients and opens one
            // at a time (familyLinks.js): their button names which, by record
            // id, so it lands on THIS conversation's patient.
            ctaUrl: u.role === ROLES.FAMILY && thread.client_id
              ? `${links.PATHS.PORTAL}?for=${encodeURIComponent(thread.client_id)}#messages`
              : links.PATHS.PORTAL_MESSAGES,
            ctaLabel: 'Open your messages'
          },
          { relatedEntityId: message.id, relatedEntityType: 'message', createdBy: senderId });
        continue;
      }
      // A STAFF RECIPIENT. The wording, the detail level and the PHI marking
      // are the notifier's; WHO is on the thread stays here, because that is
      // thread visibility and belongs with the matrix. `messagesFor(u)` is
      // resolved per recipient: messaging mounts on four surfaces, and a single
      // `/portal` once sent caregivers, clinicians, case managers and admins to
      // the CLIENT's portal.
      const notice = notifier();
      if (notice) {
        await notice.staffMessageWaiting({
          user: u,
          clientName: thread.client_name || null,
          channelLabel: label || null,
          senderName: message.display_name || null,
          messageId: message.id,
          ctaUrl: links.messagesFor(u),
          actorId: senderId
        });
      }
    }
  }

  // ==========================================================================
  // Migrate Session 3.5's interim store
  // 3.5 shipped a minimal client→admin send into `gfc_messages`. Those rows are
  // real messages real people sent, so they are MIGRATED, not dropped — one
  // Support thread per client, messages in order.
  //
  // Idempotent by marker: a second run is a no-op, because a migration that can
  // double-run will, and duplicated messages are worse than none. The interim
  // send itself is removed in a SEPARATE commit after this path is proven, per
  // the brief — never both at once, or a failure has nothing to fall back to.
  // ==========================================================================
  async function migrateInterimMessages() {
    const legacy = await readRows('gfc_messages');
    if (!legacy.length) return { migrated: 0, skipped: 'no legacy rows' };

    const threads = await readRows('message_threads');
    const all = await readRows('messages');
    const already = new Set(all.filter(m => m && m.migrated_from).map(m => m.migrated_from));

    const users = await getUsers();
    const byClient = new Map();
    let migrated = 0;

    for (const row of legacy.slice().sort((a, b) => String(a.sentAt).localeCompare(String(b.sentAt)))) {
      if (!row || !row.client_id || already.has(row.id)) continue;
      const client = users.find(u => u.id === row.client_id && u.role === ROLES.CLIENT);
      if (!client) continue;

      let thread = byClient.get(client.id)
        || threads.find(t => t && t.client_id === client.id && t.channel === 'support' && t.migrated_from_interim);
      if (!thread) {
        thread = {
          id: uuidv4(), channel: 'support', client_id: client.id, client_name: client.name,
          subject: 'Support', participant_ids: [client.id].concat(users.filter(u => u.role === ROLES.ADMIN).map(u => u.id)),
          started_by: client.id, started_by_name: row.fromName || client.name, started_by_role: 'client',
          status: 'open', response_status: null, escalation_event_id: null,
          created_at: row.sentAt || nowIso(), last_message_at: row.sentAt || nowIso(),
          last_message_preview: String(row.body || '').slice(0, 120),
          migrated_from_interim: true
        };
        threads.push(thread);
      }
      byClient.set(client.id, thread);

      all.push({
        id: uuidv4(), thread_id: thread.id, client_id: client.id, channel: 'support',
        from_user_id: row.fromUserId || client.id,
        from_role: row.fromRole === 'POA' ? 'POA' : (row.direction === 'in' ? 'admin' : 'client'),
        from_name: row.fromName || client.name,
        display_name: row.fromRole === 'POA' && row.fromName
          ? `${row.fromName} as POA for ${client.name}`
          : (row.fromName || client.name),
        acting_for: row.actingFor || null,
        body: String(row.body || ''),
        sent_at: row.sentAt || nowIso(),
        read_by: row.readAt ? [client.id] : [],
        migrated_from: row.id
      });
      thread.last_message_at = row.sentAt || thread.last_message_at;
      thread.last_message_preview = String(row.body || '').slice(0, 120);
      migrated += 1;
    }

    if (migrated) {
      await db.set('message_threads', threads);
      await db.set('messages', all);
    }
    return { migrated, threads: byClient.size };
  }

  // Exposed so the probe and a boot hook can drive it; nothing calls it
  // implicitly on require, because a migration that runs itself on import runs
  // in every test too.
  // ==========================================================================
  // Care Team becomes staff only (owner, 2026-12-07)
  // Until then a Care Team thread could carry the patient and their POA. Each
  // one that does is MOVED to Care Update, the patient's conversation with the
  // care team, so the patient keeps every word they could already read and
  // Care Team holds staff only. Nothing is deleted and nobody is added: the
  // participant list and who-chose-whom stay exactly as they were, and the row
  // records what it was. Staff-only Care Team threads are left alone.
  // Idempotent: a moved thread is no longer Care Team, so a second run moves
  // nothing.
  // ==========================================================================
  async function splitPatientCareTeamThreads() {
    const users = await getUsers();
    const threads = await readRows('message_threads');
    const moved = [];
    for (const t of threads) {
      if (!t || t.channel !== 'care_team' || !t.client_id) continue;
      const familyIds = familyLinks.familyFor(users, t.client_id, { activeOnly: false }).map(f => f.user.id);
      const patientSide = (t.participant_ids || []).some(id => id === t.client_id || familyIds.includes(id));
      const startedByPatientSide = msg.CLIENT_SIDE_ROLES.includes(t.started_by_role);
      if (!patientSide && !startedByPatientSide) continue;
      t.channel = 'care_update';
      t.patient_facing = true;
      t.patient_side_chosen = true;
      t.moved_from_care_team = { at: nowIso(), reason: 'care_team_staff_only' };
      if (t.subject === 'Care Team') t.subject = 'Care Update';
      moved.push(t.id);
    }
    if (!moved.length) return { moved: 0 };
    await db.set('message_threads', threads);
    const ids = new Set(moved);
    const all = await readRows('messages');
    let msgs = 0;
    for (const m of all) {
      if (m && ids.has(m.thread_id) && m.channel === 'care_team') { m.channel = 'care_update'; msgs++; }
    }
    if (msgs) await db.set('messages', all);
    await logActivity(null, 'system', 'care_team_threads_moved_to_care_update', 'message_thread', null, { threads: moved.length, messages: msgs });
    return { moved: moved.length, messages: msgs, threadIds: moved };
  }
  router.splitPatientCareTeamThreads = splitPatientCareTeamThreads;

  router.migrateInterimMessages = migrateInterimMessages;

  router.post('/api/messaging/admin/migrate-interim', authenticateToken, async (req, res) => {
    try {
      if (req.user.role !== ROLES.ADMIN) {
        return res.status(403).json({ error: 'Administrator access required.', code: 'ADMIN_ONLY' });
      }
      const result = await migrateInterimMessages();
      await logActivity(req.user.id, req.user.name || req.user.email, 'interim_messages_migrated', 'message', null, result);
      res.json(result);
    } catch (error) {
      console.error('Interim message migration error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // For server.js (the every-minute outbox sweep) and the probes.
  router.sms = { drainSmsOutbox, handleQuoEvent, sendOutboxRow, queueNoticeText, sendAccountText };
  return router;
};
