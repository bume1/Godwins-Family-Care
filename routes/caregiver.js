// ============================================================================
// Caregiver app routes (Session 6)
// Spec: docs/GFC_Caregiver_Workspace_Spec_v1.md §3 visit log, §4 escalation,
//       §5 RBAC, §6 submission loop, §7 tabs
//
// Mounted from server.js with ONE require + ONE app.use (parallel-build
// protocol — Sessions 7 and 9 each add their own single line to the same two
// places). Everything this module needs is injected, so server.js keeps no
// caregiver-specific state and this file stays unit-testable.
//
// PHCP data is app-side. This module does NOT touch OpenEMR — two scheduling
// and two documentation systems exist by design: clinical → OpenEMR (4.x),
// PHCP → app. Do not couple them.
//
// KV collections owned here (keyed for the RDS migration, same convention as
// roiRepository.js — snake_case rows, id + *_id foreign keys, append-only):
//   caregiver_visit_logs         one immutable row per submitted visit log
//   caregiver_visit_log_reviews  append-only clinician review notes
//   escalation_events            one row per raised concern
//   escalation_status_events     append-only status trail (never mutated)
//   incident_reports             falls / abuse-neglect, separate by design
//   caregiver_broadcasts         admin broadcasts read by the Feed tab
// It also APPENDS a display row to the existing `visit_logs` collection, which
// is what the client portal (and Session 10's family feed) already read —
// spec §6's fan-out, using the plumbing that exists rather than a parallel one.
// ============================================================================

const express = require('express');
const deactivated = require('../deactivated');   // deactivated people are hidden (owner, 2026-12-03)
const links = require('../appLinks');   // where each person actually goes
const cg = require('../caregiverRepository');
const wp = require('../welcomePacketRepository');
const onboardingGate = require('../caregiverOnboardingGate');
// The office contact block. ORG in public/consent-text.js is the single source
// of the practice's own contact details — it is what prints into executed
// consent documents — so the caregiver help card reads it rather than keeping a
// second copy that can drift from the one a client has in writing.
const { ORG } = require('../public/consent-text');
const { contentDisposition } = require('../contentDisposition');
// ONE declaration of what a valid staff document upload is, shared with the
// clinician onboarding proof route.
const staffDocs = require('../staffDocuments');
const visitLogExport = require('../caregiverVisitLogExport');
const gfcTime = require('../public/gfc-time');

const accountTypes = require('../accountTypes');
const announcements = require('../staffAnnouncements');

module.exports = function createCaregiverRoutes(deps) {
  const {
    db, config, logActivity, queueNotification, getUsers, authenticateToken, uuidv4,
    // Document upload (2026-09-13). Injected rather than required here so this
    // module keeps no I/O of its own and the tests can drive a fake Drive.
    drive, detectFileType,
    // The visit-log PDF download (2026-10-03), injected for the same reason.
    pdfGenerator,
    getAppBaseUrl,
    // What a lead caregiver sees of the patient's shared record (2026-11-11).
    // Built in server.js from the same published copies the patient's portal reads.
    sharedForLeadCaregiver, serveSharedDocument,
    // The AI half of reading a staff document (staffDocMatch.js, 2026-11-15):
    // the model engine's invoke, handed in. Absent, the AI check says "not run".
    staffDocAiRead
  } = deps;
  const staffDocMatch = require('../staffDocMatch');
  // An SS card's number is sealed the moment it is read (2026-11-15), with the
  // payroll key, exactly as an SSN typed into Pay Setup is.
  const payrollCrypto = require('../payrollCrypto');
  const cryptoEnv = deps.env || process.env;
  // Which Pay Setup form a filed document can be put on file for (payroll).
  const FORM_FOR_KIND = Object.entries(require('../payrollProfiles').ON_FILE_KINDS)
    .reduce((m, [form, kinds]) => { kinds.forEach(k => { if (!m[k]) m[k] = form; }); return m; }, {});
  // A getter: the notifier is built far below this router's mount in
  // server.js. A missing one is LOUD and never throws, because a notice must
  // not undo a review or a closure that has already been recorded.
  const notifier = () => {
    const n = typeof deps.notify === 'function' ? deps.notify() : deps.notify;
    if (!n) console.error('[CAREGIVER] no notifier injected — the caregiver was NOT emailed');
    return n;
  };
  const caregiverById = async (id) => (await getUsers()).find(u => u && u.id === id) || null;
  const router = express.Router();

  const ROLES = config.ROLES;
  const nowIso = () => new Date().toISOString();
  const readRows = async (key) => (await db.get(key)) || [];

  // ---- Guards -------------------------------------------------------------
  // Enforced at the API layer, never only in the UI (spec §5).

  // A caregiver is the `vendor` role WITH a license level. A lab-era vendor
  // with no licenseLevel is not a caregiver and gets no caregiver surface.
  const requireCaregiver = (req, res, next) => {
    if (cg.isCaregiver(req.user)) return next();
    if (req.user.role === ROLES.VENDOR) {
      return res.status(403).json({
        error: 'No license level is on file for this account. An administrator sets it before the caregiver app opens.',
        code: 'CAREGIVER_NO_LICENSE_LEVEL'
      });
    }
    return res.status(403).json({ error: 'Caregiver access required.', code: 'CAREGIVER_ONLY' });
  };

  // Staff who review caregiver work: admin, clinical (FNP/RN), case manager,
  // and MANAGER (owner decision, 2026-10-03). A manager already runs the
  // scheduling board — posts, edits, assigns, approves and cancels shifts
  // (`isScheduleManager`, 2026-09-20) — so they are the person chasing the
  // caregiver whose visit log is missing or whose escalation is open. Reading
  // the supervision queue is narrower than what they can already do to the
  // rota. It is a READ plus the append-only review note; the three things that
  // stay admin's alone on the board stay admin's here too — the money, the
  // client record and the compliance overrides — because none of them is on
  // this surface at all.
  //
  // The predicate is separate from the guard because some routes serve BOTH
  // audiences off one path (a caregiver sees their own rows, staff see all),
  // and those must not answer a different question than the guard does. Two
  // routes restated it inline and so would NOT have picked this up; they call
  // it now, which is what that sentence was asking for.
  // The office part follows Home Care Oversight in the Modules grid (owner,
  // 2026-11-13); clinicians and case managers review visit logs by licence.
  const isReviewStaff = (u) =>
    !!u && (u.role === ROLES.ADMIN || accountTypes.hasModule(u, 'caregiverManagement') || u.hasClinicalAccess || u.role === ROLES.CASE_MANAGER);

  const requireReviewStaff = (req, res, next) => {
    if (isReviewStaff(req.user)) return next();
    return res.status(403).json({ error: 'Clinical or administrative access required.', code: 'REVIEW_STAFF_ONLY' });
  };

  const requireAdmin = (req, res, next) => {
    if (req.user.role === ROLES.ADMIN) return next();
    return res.status(403).json({ error: 'Administrator access required.', code: 'ADMIN_ONLY' });
  };

  // THE CAREGIVER OFFICE (owner decision, 2026-11-03): the Super Admin, a
  // manager and a care coordinator run caregiver management — documents,
  // competencies, the Feed. Read by ACCOUNT TYPE (accountTypes.js), never by
  // `role`, because a coordinator is stored as `role: 'user'`.
  // Home Care Oversight in the Modules grid (owner, 2026-11-13): the office
  // by default, plus a grant, minus a removal.
  const isCaregiverOffice = (u) => accountTypes.hasModule(u, 'caregiverManagement');
  // An employee of any kind: an account type that is not a client or family.
  const isStaffAccount = (u) => {
    const t = accountTypes.accountTypeOf(u);
    return !!t && t !== 'client' && t !== 'family';
  };

  const requireCaregiverOffice = (req, res, next) => {
    if (isCaregiverOffice(req.user)) return next();
    return res.status(403).json({
      error: 'The Super Admin, a manager or a care coordinator manages caregivers.', code: 'CAREGIVER_OFFICE_ONLY'
    });
  };

  // Caregiver documents serve two audiences from one route: a caregiver reads
  // their OWN rows, the office reads everyone's. This gates the door; which
  // rows you get is decided per row inside, because that needs the row.
  // (Was requireCaregiverOrOffice; renamed when managers and coordinators were
  // added, so the name says who it admits.)
  const requireCaregiverOrOffice = (req, res, next) => {
    if (isCaregiverOffice(req.user) || cg.isCaregiver(req.user)) return next();
    return res.status(403).json({ error: 'Caregiver or caregiver-office access required.', code: 'CAREGIVER_ONLY' });
  };

  // Every document the office opens or lists is audited with who, as what,
  // whose document, and through which route (as case-manager clinical reads are).
  const auditOfficeDocRead = async (req, row, route) => {
    await logActivity(req.user.id, req.user.name || req.user.email, 'caregiver_document_read', 'caregiver_document',
      row ? row.id : null, {
        kind: row ? row.kind : null, owner: row ? row.caregiver_id : (req.query.caregiverId || null),
        role: accountTypes.accountTypeOf(req.user), route
      });
  };

  // ---- THE WELCOME PACKET GATE (2026-09-13) -------------------------------
  // A caregiver who has not completed their welcome packet has no app yet. The
  // packet screen is the whole app until it is signed.
  //
  // WHAT IS DELIBERATELY NOT BEHIND IT, and each for its own reason:
  //   /api/caregiver/me          the shell reads it to know to show the wizard
  //   /api/caregiver/documents*  the uploading happens there, so gating it
  //                              would lock someone out of the screen they
  //                              were sent to
  //   the welcome packet routes  gating the packet on the packet
  //   visit logs                 work already in flight is documented and paid
  //                              whatever the paperwork says
  const requireOnboarded = async (req, res, next) => {
    try {
      const packets = (await db.get('welcome_packets')) || [];
      const packet = packets.find(r => r && r.caregiver_id === req.user.id) || null;
      const access = onboardingGate.appAccessEligibility(packet);
      if (access.allowed) return next();
      return res.status(403).json({ error: access.message, code: access.code, packetStatus: access.status });
    } catch (error) {
      console.error('Welcome packet gate error:', error);
      return res.status(500).json({ error: 'Authorization error' });
    }
  };

  // Resolve the caregiver's FULL user record. req.user is the trimmed token
  // view and does not carry skilledCompetencies, which the tier gate needs.
  const freshCaregiver = async (req) => {
    const users = await getUsers();
    return users.find(u => u.id === req.user.id) || null;
  };

  // The one place a caregiver → client lookup happens. Returns the client
  // record or an error code; never returns a client the caregiver is not
  // assigned to, and does not distinguish "not assigned" from "no such client"
  // in a way that would let a caregiver enumerate the roster.
  const loadAssignedClient = async (caregiver, clientId) => {
    const users = await getUsers();
    const client = users.find(u => u.id === clientId && u.role === ROLES.CLIENT);
    if (!client) return { error: 'CLIENT_NOT_ASSIGNED' };
    if (!cg.isAssignedToCaregiver(caregiver, client)) return { error: 'CLIENT_NOT_ASSIGNED' };
    return { client, users };
  };

  const assignedClientsFor = async (caregiver) => {
    const users = await getUsers();
    // A deactivated client leaves the caregiver's list (owner, 2026-12-03).
    return users.filter(u => u.role === ROLES.CLIENT && deactivated.isActive(u) && cg.isAssignedToCaregiver(caregiver, u));
  };

  // ==========================================================================
  // Page shell. Every /api/caregiver/* route it calls enforces its own access,
  // the same pattern /clinical and /admin/enrollment already use.
  // ==========================================================================
  router.get('/caregiver', (req, res) => {
    res.sendFile(require('path').join(__dirname, '..', 'public', 'caregiver.html'));
  });

  // The STAFF side of the same space: the escalation queue, the visit-log
  // review queue, incidents and caregiver documents. Every route it calls
  // enforces its own access, the same pattern /caregiver and /scheduling use.
  router.get('/caregivers', (req, res) => {
    res.sendFile(require('path').join(__dirname, '..', 'public', 'caregivers.html'));
  });

  // ==========================================================================
  // GET /api/caregiver/me — identity, license level, competencies, and the
  // tier-branched schema. The form renders from exactly this.
  // ==========================================================================
  router.get('/api/caregiver/me', authenticateToken, requireCaregiver, async (req, res) => {
    try {
      const caregiver = await freshCaregiver(req);
      if (!caregiver) return res.status(404).json({ error: 'Account not found.' });
      // The packet gate is read BEFORE the assigned clients, because a
      // caregiver who has not signed their packet has no business being handed
      // a client list even to count.
      const packets = (await db.get('welcome_packets')) || [];
      const packet = packets.find(r => r && r.caregiver_id === caregiver.id) || null;
      const documents = ((await db.get('caregiver_documents')) || [])
        .filter(r => r && r.caregiver_id === caregiver.id);
      // The four signable forms tick their own items. Read here too, or a
      // caregiver who signed them is told on their own Home screen that they
      // are outstanding.
      const attestations = ((await db.get('caregiver_attestations')) || [])
        .filter(r => r && r.caregiver_id === caregiver.id);
      const checklist = wp.buildChecklist((packet || {}).data, documents, (packet || {}).office, attestations);
      const onboarding = onboardingGate.onboardingSummary(caregiver, packet, checklist);

      const clients = onboarding.appAccess ? await assignedClientsFor(caregiver) : [];
      const schema = cg.visitLogSchemaFor(caregiver);
      res.json({
        id: caregiver.id,
        name: caregiver.name,
        // The shell renders the packet and nothing else while this is false.
        // The API refuses those routes too — the screen is the courtesy, the
        // route is the control.
        onboarding,
        checklist,
        licenseLevel: schema.level,
        licenseLabel: schema.levelLabel,
        competencies: schema.competencies,
        competencyLabels: cg.COMPETENCY_LABELS,
        assignedClientCount: clients.length,
        office: { phone: ORG.phone, email: ORG.email },
        schema
      });
    } catch (error) {
      console.error('Caregiver me error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // GET /api/caregiver/clients — assigned patients only (spec §5).
  // ==========================================================================
  router.get('/api/caregiver/clients', authenticateToken, requireCaregiver, requireOnboarded, async (req, res) => {
    try {
      const caregiver = await freshCaregiver(req);
      const clients = await assignedClientsFor(caregiver);
      res.json({ clients: clients.map(cg.caregiverClientView) });
    } catch (error) {
      console.error('Caregiver clients error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/caregiver/clients/:clientId — read-only care plan + behavioral
  // protocols, filtered by the allow-list in caregiverRepository.
  router.get('/api/caregiver/clients/:clientId', authenticateToken, requireCaregiver, requireOnboarded, async (req, res) => {
    try {
      const caregiver = await freshCaregiver(req);
      const { client, error } = await loadAssignedClient(caregiver, req.params.clientId);
      if (error) return res.status(403).json({ error: 'You are not assigned to this client.', code: error });
      await logActivity(caregiver.id, caregiver.name, 'caregiver_client_read', 'client', client.id,
        { role: 'caregiver', licenseLevel: caregiver.licenseLevel, resource: 'care_plan' });
      res.json({
        client: cg.caregiverClientView(client),
        schema: cg.visitLogSchemaFor(caregiver, client),
        // Whether this caregiver may also open what was shared with the patient.
        leadAccess: cg.isLeadCaregiver(caregiver, client)
      });
    } catch (error) {
      console.error('Caregiver client read error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // GET /api/caregiver/clients/:clientId/shared — a LEAD caregiver's view of
  // what was shared with the patient (owner, 2026-11-11): the documents on the
  // patient's portal, medicines and allergies, the patient-facing visit
  // summaries and appointments. Read only. Never clinical notes, results,
  // billing or provider-to-family messages. Every read is logged.
  // ==========================================================================
  const loadLeadClient = async (req, res) => {
    const caregiver = await freshCaregiver(req);
    const { client, error } = await loadAssignedClient(caregiver, req.params.clientId);
    if (error) { res.status(403).json({ error: 'You are not assigned to this client.', code: error }); return null; }
    if (!cg.isLeadCaregiver(caregiver, client)) {
      res.status(403).json({ error: 'Only a lead caregiver for this client can see what was shared with them. The office sets this.', code: 'NOT_LEAD_CAREGIVER' });
      return null;
    }
    return { caregiver, client };
  };
  router.get('/api/caregiver/clients/:clientId/shared', authenticateToken, requireCaregiver, requireOnboarded, async (req, res) => {
    try {
      const ctx = await loadLeadClient(req, res);
      if (!ctx) return;
      const shared = await sharedForLeadCaregiver(ctx.client);
      await logActivity(ctx.caregiver.id, ctx.caregiver.name, 'caregiver_shared_record_read', 'client', ctx.client.id,
        { role: 'caregiver', lead: true, counts: { documents: shared.documents.length, visits: shared.visits.length, medications: shared.medications.rows.length, appointments: shared.appointments.length } });
      res.json(shared);
    } catch (error) {
      console.error('Lead caregiver shared read error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });
  router.get('/api/caregiver/clients/:clientId/shared/documents/:docId/file', authenticateToken, requireCaregiver, requireOnboarded, async (req, res) => {
    try {
      const ctx = await loadLeadClient(req, res);
      if (!ctx) return;
      await serveSharedDocument(res, ctx.client, req.params.docId, ctx.caregiver);
    } catch (error) {
      console.error('Lead caregiver document error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // GET /api/caregiver/visit-log/schema?clientId= — the tier-branched form.
  // Narrowed to the client's authorized care plan when one is on file.
  // ==========================================================================
  router.get('/api/caregiver/visit-log/schema', authenticateToken, requireCaregiver, requireOnboarded, async (req, res) => {
    try {
      const caregiver = await freshCaregiver(req);
      let client = null;
      if (req.query.clientId) {
        const found = await loadAssignedClient(caregiver, String(req.query.clientId));
        if (found.error) return res.status(403).json({ error: 'You are not assigned to this client.', code: found.error });
        client = found.client;
      }
      res.json({ schema: cg.visitLogSchemaFor(caregiver, client) });
    } catch (error) {
      console.error('Caregiver schema error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // POST /api/caregiver/visit-logs — submit. Auto-timestamped, immutable.
  //
  // Idempotent on a per-user key so an offline queue can retry a submission
  // without creating a second visit. Returns the ORIGINAL row on a replay, so
  // a caregiver who reconnects twice sees one log, not two.
  // ==========================================================================
  router.post('/api/caregiver/visit-logs', authenticateToken, requireCaregiver, async (req, res) => {
    try {
      const caregiver = await freshCaregiver(req);
      const body = req.body || {};

      const scopedKey = cg.idempotencyKeyFor(caregiver.id, body.idempotencyKey);
      if (!scopedKey) {
        return res.status(400).json({
          error: 'A submission key is required so an offline retry cannot file the visit twice.',
          code: 'IDEMPOTENCY_KEY_REQUIRED'
        });
      }

      const logs = await readRows('caregiver_visit_logs');
      const replay = logs.find(r => r && r.idempotency_key === scopedKey);
      if (replay) {
        return res.json({ visitLog: publicVisitLog(replay), duplicate: true, message: 'Already filed.' });
      }

      const found = await loadAssignedClient(caregiver, String(body.clientId || ''));
      if (found.error) return res.status(403).json({ error: 'You are not assigned to this client.', code: found.error });
      const { client, users } = found;

      const schema = cg.visitLogSchemaFor(caregiver, client);
      if (!schema.valid) {
        return res.status(403).json({ error: 'No license level is on file for this account.', code: 'CAREGIVER_NO_LICENSE_LEVEL' });
      }

      // A shift id is no longer just a marker — clocking out is refused until a
      // log carrying it exists (Session 7's clock-out gate). So it has to be a
      // real shift, THIS caregiver's, and for the same client the log names;
      // otherwise a log could be attached to someone else's shift and satisfy
      // a gate that was never theirs to satisfy.
      const rawShiftId = body.shiftId ? String(body.shiftId) : '';
      let attachedShiftId = null;
      if (rawShiftId) {
        const shift = (await readRows('shifts')).find(s => s && String(s.id) === rawShiftId);
        if (!shift) {
          return res.status(404).json({ error: 'That shift does not exist.', code: 'SHIFT_NOT_FOUND' });
        }
        if (shift.caregiver_id !== caregiver.id) {
          return res.status(403).json({ error: 'That shift is not yours.', code: 'SHIFT_NOT_YOURS' });
        }
        if (String(shift.client_id) !== String(client.id)) {
          return res.status(409).json({
            error: 'That shift is for a different client than this log names.',
            code: 'SHIFT_CLIENT_MISMATCH'
          });
        }
        attachedShiftId = rawShiftId.slice(0, 120);
      } else {
        // No shift id came with the form. A caregiver who is CLOCKED IN on this
        // client right now is documenting that visit whichever screen they
        // started from, so the shift is attached here rather than left off.
        // Without this, a log filed from anywhere but the clock-out prompt
        // carries no shift and the clock-out gate tells the caregiver to file
        // the log they just filed — which is the kind of dead end that gets a
        // safety control worked around instead of followed.
        const openShift = (await readRows('shifts')).find(s =>
          s && s.status === 'in_progress' &&
          s.caregiver_id === caregiver.id &&
          String(s.client_id) === String(client.id));
        if (openShift) attachedShiftId = String(openShift.id).slice(0, 120);
      }

      // The control: anything the schema did not offer is dropped, not stored.
      const { clean, rejected } = cg.sanitizeVisitLogSubmission(schema, body);

      const visitId = uuidv4();
      const submittedAt = nowIso();
      const row = {
        id: visitId,
        client_id: client.id,
        caregiver_id: caregiver.id,
        caregiver_name: caregiver.name,
        license_level: schema.level,
        idempotency_key: scopedKey,
        // The visit as documented. Auto-timestamped; the legacy form's manual
        // arrival/departure, total-hours and signature blocks are dropped —
        // EVV/GPS check-in/out (Session 7) and this timestamp confirm the
        // visit instead (spec §3a).
        visit_date: normalizeDate(body.visitDate) || submittedAt.slice(0, 10),
        visit_type: clean.visitType,
        tasks: clean.tasks,
        measurements: clean.measurements,
        narratives: clean.narratives,
        standing_instructions_acknowledged: clean.standingInstructionsAcknowledged,
        patient_condition: clean.patientCondition,
        safety_concerns: clean.safetyConcerns,
        satisfaction: clean.satisfaction,
        // Session 7 owns the clock; we record whatever marker it has already
        // written, and never invent one.
        shift_id: attachedShiftId,
        // An LPN's note always goes for review; so does ANY note that records a
        // skilled task, whoever wrote it (owner rule 2026-09-13 — a competency
        // can now be held below LPN, and the clinician's review is the licensed
        // oversight that rule depends on). Read off the SANITIZED payload, so a
        // task the schema dropped cannot trigger it.
        status: (schema.submitStatus === 'pending_review' || cg.skilledContentPresent(clean))
          ? 'pending_review' : 'submitted',
        skilled_note: !!schema.skilledNote || cg.skilledContentPresent(clean),
        submitted_at: submittedAt,
        // Immutability is a property of the data, not a UI state: there is no
        // update route for this collection, and the review trail lives in its
        // own append-only collection.
        immutable: true,
        submitted_offline: body.submittedOffline === true,
        client_submitted_at: normalizeIso(body.clientSubmittedAt)
      };

      logs.push(row);
      await db.set('caregiver_visit_logs', logs);

      // ---- Submission loop (spec §6) — one entry, three audiences ----------

      // 1. Family monitoring feed / client portal. `visit_logs` is the
      //    collection the portal already reads; Session 10 builds the view.
      const displayRows = await readRows('visit_logs');
      displayRows.push({
        id: visitId,
        client_id: client.id,
        source: 'caregiver_visit_log',
        caregiverName: caregiver.name,
        type: clean.visitType,
        date: row.visit_date,
        scheduledAt: submittedAt,
        status: 'completed',
        licenseLevel: schema.level,
        pendingReview: row.status === 'pending_review'
      });
      await db.set('visit_logs', displayRows);

      // 2. Clinician review inbox. An LPN skilled note is Pending Review by
      //    definition; a flagged log needs eyes too.
      const incidents = cg.incidentsFromSubmission(clean);
      const escalation = await maybeRaiseFromVisitLog({ body, caregiver, client, users, visitId });

      // 3. Incident reports — separate records, never a checkbox (spec §3a).
      const incidentRows = [];
      if (incidents.length) {
        const all = await readRows('incident_reports');
        for (const inc of incidents) {
          const incRow = {
            id: uuidv4(),
            visit_log_id: visitId,
            client_id: client.id,
            caregiver_id: caregiver.id,
            caregiver_name: caregiver.name,
            kind: inc.kind,
            label: inc.label,
            detail: (clean.narratives || {}).safetyConcernDetails || '',
            status: 'open',
            reported_at: submittedAt
          };
          all.push(incRow);
          incidentRows.push(incRow);
        }
        await db.set('incident_reports', all);
      }

      await logActivity(caregiver.id, caregiver.name, 'caregiver_visit_log_submitted', 'visit_log', visitId, {
        role: 'caregiver', licenseLevel: schema.level, clientId: client.id,
        status: row.status, incidents: incidentRows.length,
        escalationId: escalation ? escalation.id : null,
        rejectedFields: rejected.length ? rejected : undefined,
        submittedOffline: row.submitted_offline
      });

      // A field the schema did not offer was posted. Not an error to the
      // caregiver (their form could not have shown it), but it is audited —
      // a PCA client posting a skilled task id is worth knowing about.
      if (rejected.length) {
        console.warn(`Visit log ${visitId}: dropped ${rejected.length} out-of-scope field(s):`, rejected.join(', '));
      }

      res.json({
        visitLog: publicVisitLog(row),
        duplicate: false,
        incidents: incidentRows.map(r => ({ id: r.id, kind: r.kind, label: r.label })),
        escalation: escalation ? { id: escalation.id, confirmation: escalation.confirmation, notified: escalation.notified } : null,
        message: row.status === 'pending_review'
          ? 'Filed. Your skilled note is with the clinician for review.'
          : 'Visit log filed.'
      });
    } catch (error) {
      console.error('Caregiver visit-log submit error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/caregiver/visit-logs — a caregiver reads their OWN logs; review
  // staff read the queue. A caregiver never sees another caregiver's notes.
  router.get('/api/caregiver/visit-logs', authenticateToken, async (req, res) => {
    try {
      const u = req.user;
      const staff = isReviewStaff(u);
      if (!staff && !cg.isCaregiver(u)) {
        return res.status(403).json({ error: 'Caregiver access required.', code: 'CAREGIVER_ONLY' });
      }
      const logs = await readRows('caregiver_visit_logs');
      const reviews = await readRows('caregiver_visit_log_reviews');
      let rows = staff ? logs : logs.filter(r => r && r.caregiver_id === u.id);
      if (staff && req.query.status) rows = rows.filter(r => r.status === String(req.query.status));
      if (req.query.clientId) rows = rows.filter(r => r.client_id === String(req.query.clientId));
      // A date range (owner, 2026-12-07): the office reads a whole pay period
      // at once instead of the newest 200. Staff only; a caregiver's own list
      // is unchanged.
      const ranged = staff && (req.query.from || req.query.to);
      if (ranged) {
        const bad = visitLogExport.rangeError(String(req.query.from || ''), String(req.query.to || ''));
        if (bad) return res.status(bad.status).json({ error: bad.error, code: bad.code });
        rows = visitLogExport.inPeriod(rows, { from: String(req.query.from), to: String(req.query.to), caregiverId: req.query.caregiverId ? String(req.query.caregiverId) : '' });
      }
      rows = rows.slice().sort((a, b) => String(b.submitted_at || '').localeCompare(String(a.submitted_at || '')));
      const limit = ranged ? 2000 : 200;
      const page = rows.slice(0, limit);

      // The row stores `client_id` and no name, so the review screen was
      // printing a raw uuid where the client belongs. Resolved here, for the
      // rows being returned only — a name, never the rest of the record.
      const names = new Map();
      if (page.length > 0) {
        const wanted = new Set(page.map(r => String(r.client_id)));
        for (const c of await getUsers()) {
          if (c && wanted.has(String(c.id))) names.set(String(c.id), c.name || '');
        }
      }

      res.json({
        visitLogs: page.map(r => ({
          ...publicVisitLog(r),
          clientName: names.get(String(r.client_id)) || '',
          reviews: reviews.filter(v => v && v.visit_log_id === r.id)
            .map(v => ({ id: v.id, note: v.note, byName: v.by_name, at: v.at }))
        })),
        total: rows.length,
        truncated: rows.length > page.length
      });
    } catch (error) {
      console.error('Caregiver visit-log list error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/caregiver/visit-logs/:id/review-note — the clinician APPENDS.
  // There is deliberately no route that edits a submitted log. Corrections are
  // additive and carry their own author and timestamp, the same rule the
  // clinical encounter addenda follow (4.4 §3).
  router.post('/api/caregiver/visit-logs/:id/review-note', authenticateToken, requireReviewStaff, async (req, res) => {
    try {
      const note = String((req.body || {}).note || '').trim();
      if (!note) return res.status(400).json({ error: 'A review note is required.', code: 'REVIEW_NOTE_REQUIRED' });

      const logs = await readRows('caregiver_visit_logs');
      const idx = logs.findIndex(r => r && r.id === req.params.id);
      if (idx === -1) return res.status(404).json({ error: 'Visit log not found.', code: 'VISIT_LOG_NOT_FOUND' });

      const reviews = await readRows('caregiver_visit_log_reviews');
      const row = {
        id: uuidv4(),
        visit_log_id: req.params.id,
        client_id: logs[idx].client_id,
        note: note.slice(0, 4000),
        by: req.user.id,
        by_name: req.user.name || req.user.email,
        by_role: req.user.role,
        at: nowIso()
      };
      reviews.push(row);
      await db.set('caregiver_visit_log_reviews', reviews);

      // The documented content is untouched; only the review STATE moves.
      if (logs[idx].status === 'pending_review') {
        logs[idx].status = 'reviewed';
        logs[idx].reviewed_at = row.at;
        logs[idx].reviewed_by_name = row.by_name;
        await db.set('caregiver_visit_logs', logs);
      }

      await logActivity(req.user.id, row.by_name, 'caregiver_visit_log_reviewed', 'visit_log', req.params.id,
        { role: req.user.role, clientId: logs[idx].client_id });

      res.json({ review: { id: row.id, note: row.note, byName: row.by_name, at: row.at }, status: logs[idx].status });
    } catch (error) {
      console.error('Caregiver review-note error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/caregiver/visit-logs/:id/note.pdf — the log as a document, to
  // file, hand over or attach (owner, 2026-10-03). There was nothing to
  // download: the office could read a visit on screen and had no copy of it.
  //
  // TWO AUDIENCES, the same pair the list route serves: review staff read any
  // log, a caregiver reads their OWN and nobody else's. Decided per ROW, not
  // at the door, because that needs the row — and a caregiver asking for
  // somebody else's log is answered 404, never a 403 that would confirm the
  // log exists and whose it is.
  router.get('/api/caregiver/visit-logs/:id/note.pdf', authenticateToken, async (req, res) => {
    try {
      const u = req.user;
      const staff = isReviewStaff(u);
      if (!staff && !cg.isCaregiver(u)) {
        return res.status(403).json({ error: 'Caregiver access required.', code: 'CAREGIVER_ONLY' });
      }
      const logs = await readRows('caregiver_visit_logs');
      const row = logs.find(r => r && r.id === req.params.id);
      if (!row) return res.status(404).json({ error: 'That visit log was not found.', code: 'VISIT_LOG_NOT_FOUND' });
      if (!staff && row.caregiver_id !== u.id) {
        return res.status(404).json({ error: 'That visit log was not found.', code: 'VISIT_LOG_NOT_FOUND' });
      }

      const reviews = (await readRows('caregiver_visit_log_reviews'))
        .filter(v => v && v.visit_log_id === row.id)
        .map(v => ({ note: v.note, byName: v.by_name, at: v.at }));

      const client = (await getUsers()).find(c => c && String(c.id) === String(row.client_id));
      // The clock times of the shift the log was filed against, so a single
      // log reads exactly like a page of the period file.
      let clock = null;
      if (row.shift_id) {
        for (const l of await readRows('time_logs')) {
          if (!l || String(l.shift_id) !== String(row.shift_id)) continue;
          if (!clock || (!clock.clock_out_at && l.clock_out_at)) clock = l;
        }
      }
      const base = { ...publicVisitLog(row), clientName: (client && client.name) || '', reviews };
      const flat = visitLogExport.exportRow(base, clock);
      const buffer = await pdfGenerator.generateVisitLogPDF({
        ...base, clockIn: flat.clockIn, clockOut: flat.clockOut, hours: flat.hours, minutes: flat.minutes
      });

      // Every read of a visit log is PHI leaving the building, so it is
      // audited the same way the chart document reads are.
      await logActivity(req.user.id, req.user.name || req.user.email,
        'caregiver_visit_log_downloaded', 'visit_log', row.id,
        { role: req.user.role, clientId: row.client_id });

      const who = String((client && client.name) || 'client').replace(/[^A-Za-z0-9]+/g, '_');
      const filename = `GFC_visit_log_${who}_${row.visit_date || ''}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', contentDisposition('attachment', filename));
      res.send(buffer);
    } catch (error) {
      console.error('Caregiver visit-log PDF error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/caregiver/visit-logs/export.pdf and export.xlsx — every visit
  // log in a date range, as one PDF and as one spreadsheet (owner,
  // 2026-12-07). The office only: review staff, never a caregiver. Optional
  // status and caregiverId narrow it to what the screen is showing. Each log
  // carries the clock times of the shift it was filed against, so the period's
  // documentation reads beside its hours. Audited like the single-log PDF.
  // One builder for the period file, read by this export and by the home care
  // invoice send (server.js), which attaches a client's visit logs for the
  // invoice period (owner, 2026-12-09). Same pages either way.
  const buildVisitLogPeriod = async ({ from, to, status = '', caregiverId = '', clientId = '' } = {}) => {
    from = String(from || ''); to = String(to || '');
    const bad = visitLogExport.rangeError(from, to);
    if (bad) return { bad };
    status = status ? String(status) : '';
    caregiverId = caregiverId ? String(caregiverId) : '';
    clientId = clientId ? String(clientId) : '';
    const rows = visitLogExport.inPeriod(await readRows('caregiver_visit_logs'), { from, to, status, caregiverId, clientId });
    const reviews = await readRows('caregiver_visit_log_reviews');
    const timeLogs = await readRows('time_logs');
    const clockByShift = new Map();
    for (const l of timeLogs) {
      if (!l || !l.shift_id) continue;
      const prev = clockByShift.get(String(l.shift_id));
      // A shift clocked twice keeps the completed row.
      if (!prev || (!prev.clock_out_at && l.clock_out_at)) clockByShift.set(String(l.shift_id), l);
    }
    const users = await getUsers();
    const nameOf = new Map(users.filter(Boolean).map(u => [String(u.id), u.name || '']));
    const entries = rows.map(r => {
      const entry = {
        ...publicVisitLog(r),
        clientName: nameOf.get(String(r.client_id)) || '',
        reviews: reviews.filter(v => v && v.visit_log_id === r.id).map(v => ({ note: v.note, byName: v.by_name, at: v.at }))
      };
      const clock = r.shift_id ? clockByShift.get(String(r.shift_id)) || null : null;
      const flat = visitLogExport.exportRow(entry, clock, { dateTime: v => gfcTime.fmtDateTime(v) });
      return { ...entry, clockIn: flat.clockIn, clockOut: flat.clockOut, hours: flat.hours, minutes: flat.minutes, flat };
    });
    const scopeParts = [];
    if (caregiverId) scopeParts.push(nameOf.get(caregiverId) || 'one caregiver');
    if (status) scopeParts.push(({ pending_review: 'Pending review', submitted: 'Submitted', reviewed: 'Reviewed' })[status] || status);
    if (clientId) scopeParts.unshift(nameOf.get(clientId) || 'one client');
    return { from, to, status, caregiverId, clientId, entries, scope: scopeParts.join(' · ') };
  };
  if (typeof deps.exposeVisitLogPeriod === 'function') deps.exposeVisitLogPeriod(buildVisitLogPeriod);
  const periodExport = (req) => buildVisitLogPeriod({ from: req.query.from, to: req.query.to, status: req.query.status, caregiverId: req.query.caregiverId });
  const periodFileName = (p, ext) => {
    const who = p.caregiverId ? '_' + String(p.scope.split(' · ')[0] || 'caregiver').replace(/[^A-Za-z0-9]+/g, '_') : '';
    return `GFC_visit_logs_${p.from}_to_${p.to}${who}.${ext}`;
  };
  const auditPeriod = (req, p, format) => logActivity(req.user.id, req.user.name || req.user.email,
    'caregiver_visit_logs_exported', 'visit_log', null,
    { role: req.user.role, format, from: p.from, to: p.to, status: p.status || null, caregiverId: p.caregiverId || null, count: p.entries.length });

  router.get('/api/caregiver/visit-logs/export.pdf', authenticateToken, requireReviewStaff, async (req, res) => {
    try {
      const p = await periodExport(req);
      if (p.bad) return res.status(p.bad.status).json({ error: p.bad.error, code: p.bad.code });
      const buffer = await pdfGenerator.generateVisitLogsPeriodPDF(p);
      await auditPeriod(req, p, 'pdf');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', contentDisposition('attachment', periodFileName(p, 'pdf')));
      res.send(buffer);
    } catch (error) {
      console.error('Visit-log period PDF error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  router.get('/api/caregiver/visit-logs/export.xlsx', authenticateToken, requireReviewStaff, async (req, res) => {
    try {
      const p = await periodExport(req);
      if (p.bad) return res.status(p.bad.status).json({ error: p.bad.error, code: p.bad.code });
      const day = (ymd) => gfcTime.fmtDate(`${ymd}T12:00:00Z`);
      const buffer = visitLogExport.toXlsx(visitLogExport.EXPORT_COLUMNS, p.entries.map(e => e.flat), {
        sheetName: 'Visit Logs', sumKeys: ['hours'],
        title: `Godwins Family Care · Caregiver Visit Logs · ${day(p.from)} to ${day(p.to)}${p.scope ? ' · ' + p.scope : ''}`
      });
      await auditPeriod(req, p, 'xlsx');
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', contentDisposition('attachment', periodFileName(p, 'xlsx')));
      res.send(buffer);
    } catch (error) {
      console.error('Visit-log period spreadsheet error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Escalation (spec §4)
  // ==========================================================================

  // Shared by the standalone "Flag a concern" button and the flag field inside
  // a visit log, so both produce the same record and the same routing.
  async function raiseEscalation({ caregiver, client, users, concernType, description, visitLogId }) {
    const routing = cg.routeEscalation({ concernType, client, users });
    if (!routing.valid) return { error: 'INVALID_CONCERN_TYPE' };

    const text = String(description || '').trim();
    // A safety-urgent page with no description is a siren with no address.
    if (routing.requiresDescription && !text) {
      return { error: 'DESCRIPTION_REQUIRED' };
    }

    const at = nowIso();
    const id = uuidv4();
    const row = {
      id,
      client_id: client.id,
      client_name: client.name,
      caregiver_id: caregiver.id,
      caregiver_name: caregiver.name,
      visit_log_id: visitLogId || null,
      concern_type: routing.concernType,
      severity: routing.severity,
      channels: routing.channels,
      description: text.slice(0, 2000),
      notified: routing.notify.map(r => ({ id: r.id, name: r.name, role: r.role, reason: r.reason })),
      visibility: routing.visibility.map(r => r.id),
      fallback_to_admin: routing.fallbackToAdmin,
      status: 'received',   // raised → received is automatic and instant
      raised_at: at,
      received_at: at,
      acknowledged_at: null,
      resolved_at: null
    };

    const events = await readRows('escalation_events');
    events.push(row);
    await db.set('escalation_events', events);

    // The immutable trail lives in its own append-only collection: a status
    // entry is written once and never rewritten, so "who saw this and when"
    // survives any later change to the event row.
    await appendEscalationStatus(id, 'raised', caregiver.id, caregiver.name, '', at);
    await appendEscalationStatus(id, 'received', null, 'system', 'Routed automatically.', at);

    // Rides the existing notification queue + activity log. No new queue.
    for (const r of routing.notify) {
      if (!r.email) continue;
      await queueNotification(
        'caregiver_escalation',
        r.id, r.email, r.name,
        {
          subject: `${routing.label} concern — ${client.name}`,
          body: `${caregiver.name} raised a ${routing.label.toLowerCase()} concern for ${client.name}.\n\n${text || '(no description)'}\n\nStatus: Received. Acknowledge it in the workspace so ${caregiver.name} can see it was seen.`,
          ctaUrl: links.PATHS.CLINICAL,
          ctaLabel: 'Open the workspace'
        },
        { relatedEntityId: id, relatedEntityType: 'escalation', createdBy: caregiver.id }
      );
    }

    await logActivity(caregiver.id, caregiver.name, 'escalation_raised', 'escalation', id, {
      role: 'caregiver', clientId: client.id, concernType: routing.concernType,
      severity: routing.severity, notified: row.notified.map(n => n.name), fallbackToAdmin: routing.fallbackToAdmin
    });

    return { row, confirmation: cg.escalationConfirmation(routing), notified: row.notified, routing };
  }

  async function appendEscalationStatus(escalationId, status, byId, byName, note, at) {
    const rows = await readRows('escalation_status_events');
    rows.push({
      id: uuidv4(),
      escalation_id: escalationId,
      status,
      note: String(note || '').slice(0, 2000),
      by: byId || null,
      by_name: byName || 'system',
      at: at || nowIso()
    });
    await db.set('escalation_status_events', rows);
  }

  // The flag field inside a visit log routes exactly like the button does.
  async function maybeRaiseFromVisitLog({ body, caregiver, client, users, visitId }) {
    const type = cg.normalizeConcernType(body.flagConcernType);
    if (!type) return null;
    const result = await raiseEscalation({
      caregiver, client, users,
      concernType: type,
      description: body.flagDescription,
      visitLogId: visitId
    });
    if (result.error) {
      // The visit log itself stands — a rejected flag never voids documented
      // care. It is reported instead, so the caregiver can re-raise it.
      console.warn(`Visit log ${visitId}: flag not raised (${result.error})`);
      return null;
    }
    return { id: result.row.id, confirmation: result.confirmation, notified: result.notified };
  }

  // POST /api/caregiver/escalations — the persistent "Flag a concern" button.
  router.post('/api/caregiver/escalations', authenticateToken, requireCaregiver, requireOnboarded, async (req, res) => {
    try {
      const caregiver = await freshCaregiver(req);
      const body = req.body || {};
      const found = await loadAssignedClient(caregiver, String(body.clientId || ''));
      if (found.error) return res.status(403).json({ error: 'You are not assigned to this client.', code: found.error });

      const result = await raiseEscalation({
        caregiver, client: found.client, users: found.users,
        concernType: body.concernType, description: body.description, visitLogId: null
      });

      if (result.error === 'INVALID_CONCERN_TYPE') {
        return res.status(400).json({ error: 'Choose a concern type.', code: 'INVALID_CONCERN_TYPE', concernTypes: cg.CONCERN_TYPES });
      }
      if (result.error === 'DESCRIPTION_REQUIRED') {
        return res.status(400).json({
          error: 'An urgent safety concern needs one line describing what is happening.',
          code: 'DESCRIPTION_REQUIRED'
        });
      }

      res.json({
        escalation: publicEscalation(result.row),
        confirmation: result.confirmation,
        notified: result.notified
      });
    } catch (error) {
      console.error('Escalation raise error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/caregiver/escalations — the caregiver sees the ones they raised
  // (so they watch the status move); staff see the ones routed to them.
  router.get('/api/caregiver/escalations', authenticateToken, async (req, res) => {
    try {
      const u = req.user;
      const isStaff = isReviewStaff(u);
      if (!isStaff && !cg.isCaregiver(u)) {
        return res.status(403).json({ error: 'Caregiver access required.', code: 'CAREGIVER_ONLY' });
      }
      const events = await readRows('escalation_events');
      const trail = await readRows('escalation_status_events');
      const mine = events.filter(e => {
        if (!e) return false;
        if (cg.isCaregiver(u) && e.caregiver_id === u.id) return true;
        if (u.role === ROLES.ADMIN) return true;                       // admin always has visibility
        return isStaff && Array.isArray(e.visibility) && e.visibility.includes(u.id);
      });
      mine.sort((a, b) => String(b.raised_at || '').localeCompare(String(a.raised_at || '')));
      res.json({
        escalations: mine.slice(0, 200).map(e => ({
          ...publicEscalation(e),
          trail: trail.filter(t => t && t.escalation_id === e.id)
            .sort((a, b) => String(a.at).localeCompare(String(b.at)))
            .map(t => ({ status: t.status, at: t.at, byName: t.by_name, note: t.note }))
        }))
      });
    } catch (error) {
      console.error('Escalation list error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/caregiver/escalations/:id/status — the recipient advances it.
  // received → acknowledged → action_taken → resolved, forward only, each step
  // timestamped and appended. The caregiver watches it move.
  router.post('/api/caregiver/escalations/:id/status', authenticateToken, requireReviewStaff, async (req, res) => {
    try {
      const to = String((req.body || {}).status || '').trim();
      const note = String((req.body || {}).note || '').trim();

      const events = await readRows('escalation_events');
      const idx = events.findIndex(e => e && e.id === req.params.id);
      if (idx === -1) return res.status(404).json({ error: 'Escalation not found.', code: 'ESCALATION_NOT_FOUND' });
      const event = events[idx];

      // A recipient acts on it, or an admin (who always has visibility).
      const isRecipient = Array.isArray(event.visibility) && event.visibility.includes(req.user.id);
      if (!isRecipient && req.user.role !== ROLES.ADMIN) {
        return res.status(403).json({ error: 'This concern was not routed to you.', code: 'ESCALATION_NOT_ROUTED_TO_YOU' });
      }

      if (!cg.ESCALATION_STATUSES.includes(to)) {
        return res.status(400).json({ error: 'Unknown status.', code: 'INVALID_STATUS', statuses: cg.ESCALATION_STATUSES });
      }
      if (!cg.canAdvanceEscalation(event.status, to)) {
        return res.status(409).json({
          error: `A ${event.status} concern cannot move to ${to}.`,
          code: 'INVALID_STATUS_TRANSITION', from: event.status
        });
      }
      if (cg.ESCALATION_NOTE_REQUIRED.includes(to) && !note) {
        return res.status(400).json({ error: 'Say what was done.', code: 'STATUS_NOTE_REQUIRED' });
      }

      const at = nowIso();
      event.status = to;
      if (to === 'acknowledged') event.acknowledged_at = at;
      if (to === 'action_taken') event.action_taken_at = at;
      if (to === 'resolved') event.resolved_at = at;
      events[idx] = event;
      await db.set('escalation_events', events);

      await appendEscalationStatus(event.id, to, req.user.id, req.user.name || req.user.email, note, at);
      await logActivity(req.user.id, req.user.name || req.user.email, 'escalation_status_changed', 'escalation', event.id,
        { role: req.user.role, clientId: event.client_id, status: to });

      // Tell the caregiver it moved, on the queue that already exists.
      const users = await getUsers();
      const raiser = users.find(u => u.id === event.caregiver_id);
      if (raiser && raiser.email) {
        await queueNotification(
          'caregiver_escalation_update',
          raiser.id, raiser.email, raiser.name,
          {
            subject: `Your concern for ${event.client_name} — ${to.replace(/_/g, ' ')}`,
            body: `${req.user.name || req.user.email} marked your ${event.concern_type.replace(/_/g, ' ')} concern "${to.replace(/_/g, ' ')}".${note ? `\n\n${note}` : ''}`,
            ctaUrl: links.PATHS.CAREGIVER_APP, ctaLabel: 'Open the caregiver app'
          },
          { relatedEntityId: `${event.id}:${to}`, relatedEntityType: 'escalation', createdBy: req.user.id }
        );
      }

      res.json({ escalation: publicEscalation(event) });
    } catch (error) {
      console.error('Escalation status error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // Feed — admin broadcasts + this caregiver's escalation alerts, read-only.
  // ==========================================================================
  router.get('/api/caregiver/feed', authenticateToken, requireCaregiver, requireOnboarded, async (req, res) => {
    try {
      const broadcasts = await readRows('caregiver_broadcasts');
      const events = await readRows('escalation_events');
      const mine = events.filter(e => e && e.caregiver_id === req.user.id);
      const items = broadcasts
        // Caregiver posts and all-staff announcements (2026-11-10), through the
        // same audience rule My GFC → Announcements reads.
        .filter(b => announcements.visibleTo(b, 'caregiver', req.user.id))
        .map(b => ({ id: b.id, kind: 'broadcast', title: b.title, body: b.body, format: announcements.bodyFormatOf(b), link: b.link || null, at: b.posted_at, byName: b.posted_by_name }))
        .concat(mine.map(e => ({
          id: e.id, kind: 'escalation', title: `${e.concern_type.replace(/_/g, ' ')} concern — ${e.client_name}`,
          body: `Status: ${String(e.status).replace(/_/g, ' ')}. ${cg.describeRecipients(e.notified) === 'no one — this concern could not be routed' ? '' : `Sent to ${cg.describeRecipients(e.notified)}.`}`.trim(),
          at: e.raised_at, status: e.status
        })));
      items.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
      res.json({ items: items.slice(0, 100) });
    } catch (error) {
      console.error('Caregiver feed error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/caregiver/broadcasts — the office posts to the Feed (Super
  // Admin, manager or care coordinator, 2026-11-03).
  router.post('/api/caregiver/broadcasts', authenticateToken, requireCaregiverOffice, async (req, res) => {
    try {
      const { title, body } = req.body || {};
      if (!String(title || '').trim()) return res.status(400).json({ error: 'A title is required.', code: 'TITLE_REQUIRED' });
      // Who it is for (2026-11-10). No audience means caregivers, as before.
      const staffIds = (await getUsers()).filter(u => announcements.STAFF_TYPES.includes(accountTypes.accountTypeOf(u)))
        .filter(u => u.accountStatus !== 'inactive').map(u => u.id);
      const aud = announcements.parseAudience((req.body || {}).audience, (req.body || {}).userIds, staffIds);
      if (!aud.ok) return res.status(400).json({ error: aud.error, code: aud.code });
      const lnk = announcements.parseLink((req.body || {}).link);
      if (!lnk.ok) return res.status(400).json({ error: lnk.error, code: lnk.code });
      const rows = await readRows('caregiver_broadcasts');
      const row = {
        id: uuidv4(),
        title: String(title).trim().slice(0, announcements.TITLE_MAX),
        // No length limit on the message (owner, 2026-11-10: it cut one off).
        body: String(body || '').trim(),
        // How it was written (2026-11-15). Only an exact 'markup' opts into the
        // formatter; everything else is plain text and is read literally, so an
        // older announcement containing `_` or `- ` is never reinterpreted.
        body_format: announcements.bodyFormatOf({ body_format: (req.body || {}).format }),
        audience: aud.audience,
        user_ids: aud.userIds,
        link: lnk.link,
        active: true,
        posted_at: nowIso(),
        posted_by: req.user.id,
        posted_by_name: req.user.name || req.user.email
      };
      rows.push(row);
      await db.set('caregiver_broadcasts', rows);
      await logActivity(req.user.id, row.posted_by_name, 'caregiver_broadcast_posted', 'broadcast', row.id, { title: row.title });
      // Everyone it reaches gets it by email too, word for word (owner,
      // 2026-11-10). Through the queue, so an unsubscribe or an inactive
      // account is honoured. A failed send never undoes the post.
      let emailed = 0;
      const recipients = (await getUsers()).filter(u => u && u.email && u.accountStatus !== 'inactive'
        && String(u.id) !== String(req.user.id)
        && announcements.visibleTo(row, accountTypes.accountTypeOf(u), u.id));
      for (const u of recipients) {
        try {
          const q = await queueNotification('staff_announcement', u.id, u.email, u.name || u.email,
            announcements.emailFor(row, links.announcementsFor(u)),
            { relatedEntityId: row.id, relatedEntityType: 'announcement', createdBy: req.user.id });
          if (q && !q.skipped) emailed++;
        } catch (e) { console.error('Announcement email failed:', e.message); }
      }
      res.json({ broadcast: row, emailed });
    } catch (error) {
      console.error('Broadcast error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/caregiver/broadcasts/:id/retire — take a post down. The row is
  // kept (active: false) with who retired it and when, never deleted.
  router.post('/api/caregiver/broadcasts/:id/retire', authenticateToken, requireCaregiverOffice, async (req, res) => {
    try {
      const rows = await readRows('caregiver_broadcasts');
      const row = rows.find(b => b && b.id === req.params.id);
      if (!row) return res.status(404).json({ error: 'No such announcement.', code: 'ANNOUNCEMENT_NOT_FOUND' });
      if (row.active === false) return res.json({ broadcast: row });
      row.active = false;
      row.retired_at = nowIso();
      row.retired_by_name = req.user.name || req.user.email;
      await db.set('caregiver_broadcasts', rows);
      await logActivity(req.user.id, row.retired_by_name, 'caregiver_broadcast_retired', 'broadcast', row.id, { title: row.title });
      res.json({ broadcast: row });
    } catch (error) {
      console.error('Broadcast retire error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // INCIDENTS — falls and abuse/neglect, reportable records with a lifecycle.
  // ==========================================================================
  // Owner, 2026-11-09: incidents get an Incident Log under Admin & Compliance.
  // They were written `status: 'open'` and nothing could ever close one or
  // record what was done, which for a reportable event is the gap that
  // matters. Now: open → closed, closing REQUIRES a follow-up note, a state
  // report can be recorded with it, and every change is appended to
  // `incident_events` (who, when, what) — never edited. A closed incident is
  // final; a correction is a new note on the trail.
  const STATE_REPORT_FIELDS = ['reportedAt', 'agency', 'reference'];
  const clientNames = async (ids) => {
    const wanted = new Set(ids.map(String));
    const names = new Map();
    if (!wanted.size) return names;
    for (const c of await getUsers()) if (c && wanted.has(String(c.id))) names.set(String(c.id), c.name || '');
    return names;
  };
  const publicIncident = (r, names, events) => ({
    ...r,
    client_name: names.get(String(r.client_id)) || '',
    trail: events.filter(e => e && e.incident_id === r.id)
      .sort((a, b) => String(a.at).localeCompare(String(b.at)))
      .map(e => ({ action: e.action, at: e.at, byName: e.by_name, note: e.note, stateReport: e.state_report || null }))
  });

  // GET /api/caregiver/incidents — review staff. ?status=open|closed.
  // The Incident Log follows its own row in the Modules grid (owner,
  // 2026-11-13). Clinicians and case managers still read it by licence.
  const requireIncidentReader = (req, res, next) => {
    const u = req.user;
    if (u && (u.role === ROLES.ADMIN || accountTypes.hasModule(u, 'incidents') || u.hasClinicalAccess || u.role === ROLES.CASE_MANAGER)) return next();
    return res.status(403).json({ error: 'The Incident Log is for the office and clinical staff.', code: 'INCIDENT_READER_ONLY' });
  };
  const requireIncidentOffice = (req, res, next) => {
    if (req.user && (req.user.role === ROLES.ADMIN || accountTypes.hasModule(req.user, 'incidents'))) return next();
    return res.status(403).json({ error: 'The office closes incidents.', code: 'INCIDENT_OFFICE_ONLY' });
  };
  router.get('/api/caregiver/incidents', authenticateToken, requireIncidentReader, async (req, res) => {
    try {
      let rows = await readRows('incident_reports');
      const want = String(req.query.status || '');
      if (want === 'open' || want === 'closed') rows = rows.filter(r => (r.status || 'open') === want);
      rows.sort((a, b) => String(b.reported_at || '').localeCompare(String(a.reported_at || '')));
      const page = rows.slice(0, 200);
      const names = await clientNames(page.map(r => r.client_id));
      const events = await readRows('incident_events');
      res.json({ incidents: page.map(r => publicIncident(r, names, events)) });
    } catch (error) {
      console.error('Incident list error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/caregiver/incidents/:id/close — the caregiver office closes an
  // incident with a follow-up note, and records a state report if one was made.
  router.post('/api/caregiver/incidents/:id/close', authenticateToken, requireIncidentOffice, async (req, res) => {
    try {
      const { note, stateReport } = req.body || {};
      const text = String(note || '').trim();
      if (!text) {
        return res.status(400).json({ error: 'Say what was done before closing the incident.', code: 'INCIDENT_NOTE_REQUIRED' });
      }
      let report = null;
      if (stateReport && typeof stateReport === 'object' && Object.values(stateReport).some(v => String(v || '').trim())) {
        report = {};
        for (const k of STATE_REPORT_FIELDS) report[k] = String(stateReport[k] || '').trim().slice(0, 200) || null;
        if (!report.reportedAt || !report.agency) {
          return res.status(400).json({ error: 'A state report needs the date it was made and the agency it went to.', code: 'STATE_REPORT_INCOMPLETE' });
        }
      }
      const rows = await readRows('incident_reports');
      const i = rows.findIndex(r => r && r.id === req.params.id);
      if (i === -1) return res.status(404).json({ error: 'Incident not found.', code: 'INCIDENT_NOT_FOUND' });
      if ((rows[i].status || 'open') === 'closed') {
        return res.status(409).json({ error: 'This incident is already closed. A closed incident is final.', code: 'INCIDENT_CLOSED' });
      }
      const at = new Date().toISOString();
      rows[i] = { ...rows[i], status: 'closed', closed_at: at, closed_by_id: req.user.id, closed_by_name: req.user.name || req.user.email || null, state_report: report };
      await db.set('incident_reports', rows);
      const events = await readRows('incident_events');
      events.push({ id: uuidv4(), incident_id: rows[i].id, action: 'closed', at, by_id: req.user.id,
        by_name: req.user.name || req.user.email || null, note: text.slice(0, 2000), state_report: report });
      await db.set('incident_events', events);
      // The activity log records THAT it closed and whether it was reported,
      // never the note: an audit trail is not a second copy of the incident.
      await logActivity(req.user.id, req.user.name || req.user.email, 'incident_closed', 'incident_report', rows[i].id,
        { clientId: rows[i].client_id, stateReported: !!report });
      // Closing REQUIRES a follow-up note saying what was done. The caregiver
      // who raised the concern is the person who most needs to know it was
      // dealt with, and was the only one not told (2026-11-09 audit).
      const n = notifier();
      // A staff-filed report (2026-11-30) has no caregiver: its reporter is
      // whoever filed it, and they read the answer in My GFC.
      const staffFiled = rows[i].source === 'staff';
      const reporter = await caregiverById(rows[i].caregiver_id || rows[i].reporter_id);
      if (n && reporter) {
        await n.incidentClosed({
          user: reporter, incidentId: rows[i].id,
          kindLabel: rows[i].label || rows[i].kind,
          occurredAt: rows[i].occurred_at || rows[i].reported_at,
          note: text, closedByName: req.user.name || req.user.email,
          ctaUrl: `${await getAppBaseUrl()}${staffFiled ? links.PATHS.MY_GFC : links.PATHS.CAREGIVER_APP}`,
          actorId: req.user.id
        });
      }
      const names = await clientNames([rows[i].client_id]);
      res.json({ incident: publicIncident(rows[i], names, events) });
    } catch (error) {
      console.error('Incident close error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // STAFF INCIDENT REPORT (owner, 2026-11-30; SOP-INC-01 step 3.2).
  // ==========================================================================
  // Caregivers report falls and abuse on the visit log. Clinicians and office
  // staff had no form at all, so an incident they saw lived in an email or
  // nowhere. This is that form. It writes into the SAME `incident_reports`
  // store, so the office works one Incident Log, closes with the same note,
  // and the reporter is told when it is closed. Near misses are filed the
  // same way (SOP-INC-01 2.1). The categories and what each one asks the
  // reporter to do next are served, never restated in the page.
  const STAFF_INCIDENT_CATEGORIES = Object.freeze([
    { id: 'clinical', label: 'Clinical', hint: 'A medication error, a missed or wrong treatment, a fall or injury during a visit, a change in condition that was missed.' },
    { id: 'home_care', label: 'Home care', hint: 'Something on a home care visit: a missed visit, an injury, property damage, a caregiver concern.' },
    { id: 'privacy', label: 'Privacy or security', hint: 'Patient information sent to the wrong person, a lost device, a shared password, or patient details put into an AI tool GFC has not approved. Tell the Privacy Officer the same day.' },
    { id: 'staff_safety', label: 'Staff safety', hint: 'A threat, an unsafe home, an injury to you or a colleague.' },
    { id: 'abuse_neglect', label: 'Suspected abuse, neglect or exploitation', hint: 'Follow SOP-RPT-01 first: make the required report to Adult Protective Services or law enforcement, then file this.' }
  ]);
  const STAFF_INCIDENT_IDS = new Set(STAFF_INCIDENT_CATEGORIES.map(c => c.id));
  const STAFF_INCIDENT_LIMITS = Object.freeze({ place: 200, present: 500, patientRef: 40, whatHappened: 4000, actionsTaken: 2000, notified: 1000 });
  // Who may file: any signed-in staff member. A client or family member is
  // refused; they have their own ways to raise a concern.
  const requireIncidentFiler = (req, res, next) => {
    const r = req.user && req.user.role;
    if (r && r !== ROLES.CLIENT && r !== ROLES.FAMILY) return next();
    return res.status(403).json({ error: 'Incident reports are filed by GFC staff.', code: 'INCIDENT_STAFF_ONLY' });
  };
  // Who may pick a client from the list. Everyone else types an initials or
  // app ID reference instead (SOP-INC-01 3.3), so the form never hands the
  // client list to someone who is not allowed to read it.
  const canPickClient = (u) => !!(u && (u.role === ROLES.ADMIN || u.hasClinicalAccess || u.role === ROLES.CASE_MANAGER ||
    accountTypes.isHomeCareOffice(u) || accountTypes.hasModule(u, 'incidents')));

  // GET /api/incidents/report-form — what the form shows this viewer.
  router.get('/api/incidents/report-form', authenticateToken, requireIncidentFiler, async (req, res) => {
    try {
      let clients = null;
      if (canPickClient(req.user)) {
        clients = (await getUsers()).filter(u => u && u.role === ROLES.CLIENT && u.accountStatus !== 'inactive')
          .map(u => ({ id: u.id, name: u.name || '' }))
          .sort((a, b) => a.name.localeCompare(b.name));
      }
      res.json({ categories: STAFF_INCIDENT_CATEGORIES, clients, limits: STAFF_INCIDENT_LIMITS });
    } catch (error) {
      console.error('Incident form error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/incidents — file a staff incident report or near miss.
  router.post('/api/incidents', authenticateToken, requireIncidentFiler, async (req, res) => {
    try {
      const b = req.body || {};
      const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
      const category = String(b.category || '');
      if (!STAFF_INCIDENT_IDS.has(category)) {
        return res.status(400).json({ error: 'Pick what kind of incident this is.', code: 'INCIDENT_CATEGORY_REQUIRED' });
      }
      const occurred = new Date(String(b.occurredAt || ''));
      if (!b.occurredAt || isNaN(occurred.getTime())) {
        return res.status(400).json({ error: 'Say when it happened.', code: 'INCIDENT_WHEN_REQUIRED' });
      }
      if (occurred.getTime() > Date.now() + 5 * 60 * 1000) {
        return res.status(400).json({ error: 'The time it happened cannot be in the future.', code: 'INCIDENT_WHEN_FUTURE' });
      }
      const whatHappened = str(b.whatHappened, STAFF_INCIDENT_LIMITS.whatHappened);
      const actionsTaken = str(b.actionsTaken, STAFF_INCIDENT_LIMITS.actionsTaken);
      const notified = str(b.notified, STAFF_INCIDENT_LIMITS.notified);
      const missing = [];
      if (!whatHappened) missing.push('what happened');
      if (!actionsTaken) missing.push('what you did');
      if (!notified) missing.push('who you told and when');
      if (missing.length) {
        return res.status(400).json({ error: `Fill in ${missing.join(', ')}.`, code: 'INCIDENT_FIELDS_REQUIRED', missing });
      }
      // A client picked from the list is checked against the store, and only a
      // viewer allowed the list may pick one. Anyone else gives a reference.
      let clientId = null;
      if (b.clientId) {
        if (!canPickClient(req.user)) {
          return res.status(403).json({ error: 'Give the patient\'s initials or app ID instead.', code: 'INCIDENT_CLIENT_PICK_NOT_ALLOWED' });
        }
        const c = (await getUsers()).find(u => u && String(u.id) === String(b.clientId) && u.role === ROLES.CLIENT);
        if (!c) return res.status(404).json({ error: 'Client not found.', code: 'CLIENT_NOT_FOUND' });
        clientId = c.id;
      }
      const at = new Date().toISOString();
      const nearMiss = b.nearMiss === true || b.nearMiss === 'true';
      const cat = STAFF_INCIDENT_CATEGORIES.find(c => c.id === category);
      const row = {
        id: uuidv4(), source: 'staff', visit_log_id: null,
        client_id: clientId, patient_ref: clientId ? null : (str(b.patientRef, STAFF_INCIDENT_LIMITS.patientRef) || null),
        caregiver_id: null, caregiver_name: null,
        reporter_id: req.user.id, reporter_name: req.user.name || req.user.email || null,
        kind: category, label: nearMiss ? `Near miss: ${cat.label}` : cat.label, near_miss: nearMiss,
        occurred_at: occurred.toISOString(),
        place: str(b.place, STAFF_INCIDENT_LIMITS.place) || null,
        present: str(b.present, STAFF_INCIDENT_LIMITS.present) || null,
        detail: whatHappened, actions_taken: actionsTaken, notified,
        status: 'open', reported_at: at
      };
      const rows = await readRows('incident_reports');
      rows.push(row);
      await db.set('incident_reports', rows);
      const events = await readRows('incident_events');
      events.push({ id: uuidv4(), incident_id: row.id, action: 'reported', at, by_id: req.user.id, by_name: row.reporter_name, note: null, state_report: null });
      await db.set('incident_events', events);
      // The activity log records THAT a report was filed and its category,
      // never what was written in it.
      await logActivity(req.user.id, row.reporter_name, 'incident_reported', 'incident_report', row.id,
        { category, nearMiss, clientId, source: 'staff' });
      const n = notifier();
      if (n) {
        const office = (await getUsers()).filter(u => u && u.accountStatus !== 'inactive' &&
          (u.role === ROLES.ADMIN || accountTypes.hasModule(u, 'incidents')));
        await n.staffIncidentFiled({
          users: office, incidentId: row.id, categoryLabel: cat.label, nearMiss,
          reporterName: row.reporter_name,
          ctaUrl: `${await getAppBaseUrl()}${links.PATHS.INCIDENT_LOG}#${row.id}`,
          actorId: req.user.id
        });
      }
      res.status(201).json({ incident: { id: row.id, label: row.label, status: row.status, reported_at: row.reported_at } });
    } catch (error) {
      console.error('Incident report error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // The report form page. The shell is public; the API decides who may file.
  router.get('/incident-report', (req, res) => {
    res.sendFile(require('path').join(__dirname, '..', 'public', 'incident-report.html'));
  });

  // GET /api/caregiver/clients/:clientId/care-history — everything caregivers
  // filed about ONE client, for the client's record (owner, 2026-11-09):
  // visit logs, concerns (escalations) and incidents. Review staff only.
  // Deliberately ALL of the client's escalations, not only those this viewer
  // was notified on: a client record that hides some of the client's
  // concerns is not a record.
  router.get('/api/caregiver/clients/:clientId/care-history', authenticateToken, requireReviewStaff, async (req, res) => {
    try {
      const clientId = String(req.params.clientId);
      const client = (await getUsers()).find(u => u && String(u.id) === clientId && u.role === ROLES.CLIENT);
      if (!client) return res.status(404).json({ error: 'Client not found.', code: 'CLIENT_NOT_FOUND' });
      const byNewest = (k) => (a, b) => String(b[k] || '').localeCompare(String(a[k] || ''));
      const reviews = await readRows('caregiver_visit_log_reviews');
      const visitLogs = (await readRows('caregiver_visit_logs')).filter(r => r && String(r.client_id) === clientId)
        .sort(byNewest('submitted_at')).slice(0, 200)
        .map(r => ({ ...publicVisitLog(r), clientName: client.name || '',
          reviews: reviews.filter(v => v && v.visit_log_id === r.id).map(v => ({ id: v.id, note: v.note, byName: v.by_name, at: v.at })) }));
      const trail = await readRows('escalation_status_events');
      const escalations = (await readRows('escalation_events')).filter(e => e && String(e.client_id) === clientId)
        .sort(byNewest('raised_at')).slice(0, 200)
        .map(e => ({ ...publicEscalation(e),
          trail: trail.filter(t => t && t.escalation_id === e.id).sort((a, b) => String(a.at).localeCompare(String(b.at)))
            .map(t => ({ status: t.status, at: t.at, byName: t.by_name, note: t.note })) }));
      const names = new Map([[clientId, client.name || '']]);
      const events = await readRows('incident_events');
      const incidents = (await readRows('incident_reports')).filter(r => r && String(r.client_id) === clientId)
        .sort(byNewest('reported_at')).slice(0, 200).map(r => publicIncident(r, names, events));
      res.json({ clientId, visitLogs, escalations, incidents });
    } catch (error) {
      console.error('Care history error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // The Incident Log page. The shell is public; the API decides who sees what.
  router.get('/incidents', (req, res) => {
    res.sendFile(require('path').join(__dirname, '..', 'public', 'incidents.html'));
  });

  // GET /api/caregiver/admin/competencies — the catalog an admin picks from.
  // The vocabulary lives in caregiverRepository.js and is served rather than
  // restated in the browser: a second copy in a page is the thing that drifts,
  // and a drifting competency list decides what a CNA may document.
  router.get('/api/caregiver/admin/competencies', authenticateToken, requireCaregiverOffice, (req, res) => {
    res.json({
      competencies: cg.COMPETENCIES.map(task => ({ task, label: cg.COMPETENCY_LABELS[task] || task }))
    });
  });

  // ==========================================================================
  // PUT /api/caregiver/admin/caregivers/:userId/competencies — admin records a
  // caregiver's verified competencies. Lives here rather than in the admin-hub
  // user form because the parallel-build protocol keeps this session inside its
  // own files; a later wiring session can surface it in the hub UI.
  // ==========================================================================
  router.put('/api/caregiver/admin/caregivers/:userId/competencies', authenticateToken, requireCaregiverOffice, async (req, res) => {
    try {
      const incoming = (req.body || {}).skilledCompetencies;
      if (!Array.isArray(incoming)) {
        return res.status(400).json({ error: 'skilledCompetencies must be an array.', code: 'INVALID_COMPETENCIES' });
      }
      const unknown = incoming.map(e => String((e && e.task) || e || '')).filter(t => !cg.COMPETENCIES.includes(t));
      if (unknown.length) {
        return res.status(400).json({ error: `Unknown competency: ${unknown.join(', ')}`, code: 'UNKNOWN_COMPETENCY', competencies: cg.COMPETENCIES });
      }
      const users = await getUsers();
      const idx = users.findIndex(u => u.id === req.params.userId);
      if (idx === -1) return res.status(404).json({ error: 'User not found.' });
      // A manager or coordinator records competencies on a CAREGIVER only.
      if (req.user.role !== ROLES.ADMIN && accountTypes.accountTypeOf(users[idx]) !== accountTypes.TYPES.CAREGIVER) {
        return res.status(403).json({ error: 'A manager or care coordinator records competencies on caregiver accounts only.', code: 'NOT_A_CAREGIVER' });
      }

      users[idx].skilledCompetencies = incoming.map(e => ({
        task: String(e.task).trim(),
        verified: e.verified === true,
        expiry: e.expiry || null,
        verifiedBy: req.user.id,
        verifiedAt: nowIso()
      }));
      await db.set('users', users);
      if (typeof deps.invalidateUsersCache === 'function') deps.invalidateUsersCache();

      await logActivity(req.user.id, req.user.name || req.user.email, 'caregiver_competencies_set', 'user', req.params.userId,
        { competencies: users[idx].skilledCompetencies.filter(c => c.verified).map(c => c.task) });

      res.json({
        userId: req.params.userId,
        skilledCompetencies: users[idx].skilledCompetencies,
        verified: cg.verifiedCompetencies(users[idx])
      });
    } catch (error) {
      console.error('Competencies error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ---- Shapers ------------------------------------------------------------
  const publicVisitLog = (r) => ({
    id: r.id,
    clientId: r.client_id,
    caregiverId: r.caregiver_id,
    caregiverName: r.caregiver_name,
    licenseLevel: r.license_level,
    visitDate: r.visit_date,
    visitType: r.visit_type,
    tasks: r.tasks,
    measurements: r.measurements,
    narratives: r.narratives,
    standingInstructionsAcknowledged: r.standing_instructions_acknowledged,
    patientCondition: r.patient_condition,
    safetyConcerns: r.safety_concerns,
    satisfaction: r.satisfaction,
    status: r.status,
    skilledNote: r.skilled_note,
    submittedAt: r.submitted_at,
    submittedOffline: r.submitted_offline,
    reviewedAt: r.reviewed_at || null,
    reviewedByName: r.reviewed_by_name || null,
    // The same content as LABELLED SECTIONS, resolved against the catalogs in
    // caregiverRepository.js. The raw id-keyed fields above are kept so no
    // existing reader breaks; this is what a person reads.
    detail: cg.describeVisitLog(r),
    immutable: true
  });

  const publicEscalation = (e) => ({
    id: e.id,
    clientId: e.client_id,
    clientName: e.client_name,
    // Who raised it, so a caregiver's staff record can list their own.
    caregiverId: e.caregiver_id,
    caregiverName: e.caregiver_name,
    visitLogId: e.visit_log_id,
    concernType: e.concern_type,
    severity: e.severity,
    channels: e.channels,
    description: e.description,
    notified: e.notified,
    fallbackToAdmin: e.fallback_to_admin,
    status: e.status,
    raisedAt: e.raised_at,
    receivedAt: e.received_at,
    acknowledgedAt: e.acknowledged_at,
    actionTakenAt: e.action_taken_at || null,
    resolvedAt: e.resolved_at
  });

  const normalizeDate = (v) => {
    if (!v) return null;
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  };
  const normalizeIso = (v) => {
    if (!v) return null;
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d.toISOString();
  };


  // ==========================================================================
  // CAREGIVER DOCUMENTS (2026-09-13, owner request)
  // ==========================================================================
  // "Caregivers need to upload documents (like physical timesheets) when
  // needed." Until now the caregiver app had no upload of any kind, so a paper
  // timesheet had no way into the system and went by text message or not at all.
  //
  // Filed under the CAREGIVER, never a client. A timesheet routinely covers
  // several clients in one week, so filing it against one of them would both
  // file it wrong and put it where that client's care team can read it. Only
  // rows the caregiver sends themselves, plus admin, are readable.
  //
  // POINTERS ONLY in the store. The bytes live in Drive under the BAA, the same
  // rule the client document exchange follows.

  // What a caregiver may send. An open list would let an upload land in a
  // bucket nobody reads; these are the things the office actually chases.
  // `needsPeriod` travels WITH the kind rather than being a list of kind names
  // in the page: the form asks for a pay period only where one means something.
  // Keeping that decision here is the same rule as the catalog itself — a page
  // that names kinds is a page that drifts from the validator that refuses them.
  // `needsPeriod` travels WITH the kind rather than being a list of kind names
  // in the page: the form asks for a pay period only where one means something.
  // Keeping that decision here is the same rule as the catalog itself — a page
  // that names kinds is a page that drifts from the validator that refuses them.
  //
  // `payroll: true` marks the onboarding paperwork (2026-09-13, owner request).
  // These are the office's copies. The pay and tax paperwork itself (W-4, G-4,
  // I-9, W-9, direct deposit) is filled in by the person in My GFC → Hours &
  // Pay (owner, 2026-11-10: Gusto is no longer part of onboarding).
  const BASE_DOC_KINDS = [
    { kind: 'timesheet',     label: 'Timesheet',                 needsPeriod: true,  payroll: false },
    { kind: 'visit_note',    label: 'Signed visit note',         needsPeriod: false, payroll: false },
    { kind: 'mileage',       label: 'Mileage or expense log',    needsPeriod: true,  payroll: false },
    { kind: 'certification', label: 'Certification or licence',  needsPeriod: false, payroll: false },
    { kind: 'id_document',   label: 'Photo ID',                  needsPeriod: false, payroll: true },
    { kind: 'paystub',       label: 'Paystub',                   needsPeriod: true,  payroll: true },
    { kind: 'w9',            label: 'W-9',                       needsPeriod: false, payroll: true },
    // The paper pay and tax forms (owner, 2026-11-15): a form already signed on
    // paper is filed here, read (staffDocMatch.js), and the office marks it on
    // file in Payroll so it fulfils the Pay Setup item instead of being asked
    // for again.
    { kind: 'w4',            label: 'W-4',                       needsPeriod: false, payroll: true },
    { kind: 'g4',            label: 'G-4 (Georgia)',             needsPeriod: false, payroll: true },
    { kind: 'state_cert',    label: 'State withholding certificate', needsPeriod: false, payroll: true },
    { kind: 'i9',            label: 'I-9',                       needsPeriod: false, payroll: true },
    { kind: 'w8ben',         label: 'W-8BEN',                    needsPeriod: false, payroll: true },
    { kind: 'other',         label: 'Something else',            needsPeriod: false, payroll: false },
    // A clinician's onboarding proof, filed from the credentialing wizard
    // (/onboarding) rather than from this form. It joins THIS store on purpose:
    // the office should not have to look in two places for one person's
    // paperwork, and the row carries the checklist item it answers in its note.
    // Office-only on the upload form — she files hers against the item, which
    // is what records WHICH item it answers.
    { kind: 'clinician_onboarding', label: 'Clinician onboarding document',
      needsPeriod: false, payroll: false, clinician: true }
  ];

  // The welcome packet's own document items join this list rather than living
  // on a second one (2026-09-13). One catalog means a kind cannot appear on the
  // onboarding checklist and be refused by the upload route that has to accept
  // it — and the checklist reads the same `kind` values the store holds, so an
  // item ticks itself off the moment the office accepts the file.
  //
  // `id_document` and `certification` ALREADY EXIST above and are deliberately
  // reused rather than duplicated: a photo ID is a photo ID, and two buckets
  // for one document is how the office ends up chasing a file it already has.
  // Kinds only the app files, never chosen on an upload form: a signed copy
  // of a document the office sent comes only from the sign route (2026-11-09).
  const FILED_ONLY_KIND_LABELS = { signed_document: 'Signed or acknowledged document' };
  const CAREGIVER_DOC_KINDS = [
    ...BASE_DOC_KINDS,
    ...wp.PACKET_DOCUMENT_KINDS
      .filter(k => !BASE_DOC_KINDS.some(b => b.kind === k.kind))
      .map(k => ({
        kind: k.kind, label: k.label, needsPeriod: false, payroll: false,
        onboarding: true, item: k.item, group: k.group, source: k.source
      })),
    // The returned packet itself. Not a checklist item — it is the thing the
    // checklist was read out of — but it is kept, because the extraction is a
    // convenience and the document they actually sent is the record.
    { kind: 'welcome_packet', label: 'Completed welcome packet', needsPeriod: false, payroll: false, onboarding: true }
  ];

  router.get('/api/caregiver/documents/kinds', authenticateToken, requireCaregiverOrOffice, (req, res) => {
    // SERVED, not restated in the page — the same rule the competency catalog
    // follows, so the list cannot drift between the form and the validator.
    res.json({ kinds: CAREGIVER_DOC_KINDS });
  });

  router.post('/api/caregiver/documents', authenticateToken, requireCaregiverOrOffice, async (req, res) => {
    try {
      const { kind, fileName, fileDataB64, note, periodStart, periodEnd, shiftId, caregiverId } = req.body || {};
      if (!kind || !fileName || !fileDataB64) {
        return res.status(400).json({ error: 'kind, fileName and fileDataB64 are required', code: 'DOC_FIELDS_REQUIRED' });
      }
      if (!CAREGIVER_DOC_KINDS.some(k => k.kind === kind)) {
        return res.status(400).json({ error: 'Unknown document type', code: 'DOC_KIND_UNKNOWN' });
      }

      let buffer;
      try {
        const b64 = String(fileDataB64).startsWith('data:')
          ? String(fileDataB64).slice(String(fileDataB64).indexOf(',') + 1)
          : String(fileDataB64);
        buffer = Buffer.from(b64, 'base64');
      } catch (e) {
        return res.status(400).json({ error: 'File data is not valid base64.', code: 'DOC_NOT_BASE64' });
      }
      // ONE COPY of "what a valid staff document upload is", shared with the
      // clinician onboarding proof route. The size ceiling, the byte-typing
      // and the safe filename live in staffDocuments.js; this route keeps the
      // judgements that are its own (which kinds it accepts, whose document
      // it is, and whether the office filing it means accepted on sight).
      const prepared = staffDocs.prepareStaffDocument({
        buffer, fileName, detectFileType, maxBytes: config.STAFF_DOCUMENT_MAX_SIZE || config.MAX_FILE_SIZE, keyPrefix: kind
      });
      if (!prepared.ok) {
        return res.status(prepared.status).json({ error: prepared.error, code: prepared.code });
      }
      const sniffedType = prepared.mime;

      // WHOSE document this is. An admin files onboarding paperwork on a
      // caregiver's behalf and must NAME them — inferring it would file a W9
      // against whoever happened to be signed in. A caregiver can only ever
      // file their own: passing someone else's id does not widen anything,
      // the same rule the list route follows.
      const isAdmin = req.user.role === ROLES.ADMIN;
      // The office (admin, manager, coordinator) files FOR a named caregiver;
      // anybody else files their own.
      const isOffice = isCaregiverOffice(req.user);
      let me;
      if (isOffice) {
        if (!caregiverId) {
          return res.status(400).json({ error: 'Say which caregiver this belongs to.', code: 'CAREGIVER_ID_REQUIRED' });
        }
        const users = await getUsers();
        // ANY staff member, not only a caregiver (owner, 2026-11-09): every
        // employee's record in User Management files their documents here,
        // and this store already holds clinicians' onboarding files. A client
        // or family account is never staff and is refused.
        me = users.find(u => u.id === caregiverId && isStaffAccount(u)) || null;
      } else {
        me = await freshCaregiver(req);
      }
      if (!me) return res.status(404).json({ error: isOffice ? 'Staff member not found.' : 'Caregiver record not found.', code: 'CAREGIVER_NOT_FOUND' });

      const safeName = prepared.safeName;
      let stored;
      try {
        stored = await drive.uploadCaregiverDocumentFile(me.name || 'Caregiver', safeName, buffer, sniffedType);
      } catch (e) {
        // A Drive failure FAILS the upload. Recording the row anyway would show
        // the caregiver a filed timesheet pointing at nothing and leave payroll
        // waiting on a file that was never stored — the silent-success trap this
        // codebase has now hit six times in OpenEMR, pointed at someone's pay.
        const d = drive.describeDriveError ? drive.describeDriveError(e) : { reason: e.message, hint: null };
        console.error('[CAREGIVER DOCS] Drive upload failed:', d.reason, '| hint:', d.hint || 'none');
        return res.status(502).json({
          error: isAdmin
            ? `Google refused that upload: ${d.reason}`
            : 'We could not store that file. Please try again, or send it to the office.',
          code: 'DOCUMENT_STORAGE_UNAVAILABLE',
          ...(isAdmin ? { reason: d.reason, hint: d.hint, setup: 'docs/DRIVE_ACCESS_SETUP.md' } : {})
        });
      }

      const rows = (await db.get('caregiver_documents')) || [];
      const row = {
        id: `cgdoc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        caregiver_id: me.id,
        caregiver_name: me.name || null,
        kind,
        file_name: String(fileName).slice(0, 200),
        stored_name: safeName,
        mime_type: sniffedType,
        size_bytes: buffer.length,
        drive_file_id: stored.fileId,
        drive_url: stored.webViewLink || null,
        note: String(note || '').trim().slice(0, 1000),
        // A timesheet is FOR a period, and payroll needs to know which one.
        period_start: normalizeDate(periodStart),
        period_end: normalizeDate(periodEnd),
        shift_id: shiftId ? String(shiftId) : null,
        // ANYTHING THE OFFICE FILES IS ACCEPTED. It did not arrive needing
        // review — the office is the reviewer, and it was looking at the
        // document when it filed it.
        //
        // OWNER, 2026-09-14: this used to check `payroll`, so an office-filed
        // TB test or CPR card landed 'received' and sat reading "With the
        // office" forever, waiting on a review nobody was ever going to do.
        // The checklist item never ticked, so the office chased a caregiver
        // for a document the office had itself uploaded. A safety net with a
        // dead end in it is the shape this repo keeps paying for.
        status: isOffice ? 'accepted' : 'received',
        uploaded_at: new Date().toISOString(),
        // "The caregiver sent this" and "the office filed it for them" are
        // different facts, and for a W9 the difference is the whole point.
        uploaded_by_id: req.user.id,
        uploaded_by_name: req.user.name || req.user.email || null,
        uploaded_by_office: isOffice,
        reviewed_at: null, reviewed_by_name: null, review_note: null
      };
      rows.push(row);
      await db.set('caregiver_documents', rows);
      // Read it (two ways) after answering, so the upload never waits on OCR or
      // the model. What it found is kept on the row for the office.
      if (shouldMatch(kind)) setImmediate(() => matchAndKeep(row.id, buffer, sniffedType, kind, req.user).catch(e => console.error('Staff document read (non-fatal):', e.message)));

      // The activity log records THAT a document arrived, never its contents.
      await logActivity(req.user.id, req.user.name || req.user.email, 'caregiver_document_uploaded', 'caregiver_document', row.id,
        { kind, caregiverId: me.id, filedByOffice: isOffice, role: accountTypes.accountTypeOf(req.user), periodStart: row.period_start, periodEnd: row.period_end });

      res.json({ message: 'Document received', document: publicCaregiverDoc(row) });
    } catch (error) {
      console.error('Caregiver document upload error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // A caregiver reads only their OWN documents. Admin reads everyone's and may
  // filter to one caregiver; the filter is admin-only, so a caregiver cannot
  // widen their view by passing someone else's id.
  router.get('/api/caregiver/documents', authenticateToken, requireCaregiverOrOffice, async (req, res) => {
    try {
      const isOffice = isCaregiverOffice(req.user);
      const rows = (await db.get('caregiver_documents')) || [];
      const wanted = isOffice ? (req.query.caregiverId || null) : req.user.id;
      const mine = rows
        .filter(r => r && (!wanted || r.caregiver_id === wanted))
        .sort((a, b) => String(b.uploaded_at).localeCompare(String(a.uploaded_at)));
      if (isOffice && req.user.role !== ROLES.ADMIN) await auditOfficeDocRead(req, null, 'GET /api/caregiver/documents');
      res.json({ documents: mine.map(publicCaregiverDoc) });
    } catch (error) {
      console.error('Caregiver document list error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // The bytes, read back through the app so every read is audited and no file
  // is ever link-shared. A caregiver may open only their own.
  router.get('/api/caregiver/documents/:id/file', authenticateToken, requireCaregiverOrOffice, async (req, res) => {
    try {
      const isAdmin = req.user.role === ROLES.ADMIN;
      const isOffice = isCaregiverOffice(req.user);
      const rows = (await db.get('caregiver_documents')) || [];
      const row = rows.find(r => r && r.id === req.params.id);
      if (!row) return res.status(404).json({ error: 'Document not found', code: 'DOC_NOT_FOUND' });
      if (!isOffice && row.caregiver_id !== req.user.id) {
        return res.status(403).json({ error: 'That document belongs to someone else.', code: 'DOC_NOT_YOURS' });
      }
      // A row with no stored file is a DIFFERENT fact from Google refusing one,
      // and asking Google about `undefined` answers "File not found", which
      // reads as a storage outage. Say which it is.
      if (!row.drive_file_id) {
        return res.status(404).json({
          error: 'No stored file is attached to that record.', code: 'DOC_FILE_MISSING'
        });
      }

      let buf;
      try {
        buf = await drive.downloadFileBuffer(row.drive_file_id);
      } catch (e) {
        // ONE generic sentence could not distinguish a missing Drive scope from
        // a file in a Shared Drive nobody was added to — which is exactly the
        // state this codebase spent a day guessing at. An ADMIN gets Google's
        // actual reason and the setup step that fixes it; a caregiver does not,
        // because those messages carry file ids and account addresses and there
        // is nothing a caregiver can do with either.
        const d = drive.describeDriveError ? drive.describeDriveError(e) : { reason: e.message, hint: null };
        console.error('[CAREGIVER DOCS] Drive read failed:', d.reason, '| file:', row.drive_file_id, '| hint:', d.hint || 'none');
        return res.status(502).json({
          error: isAdmin
            ? `Google refused that file: ${d.reason}`
            : 'That file could not be retrieved right now. The office has been told.',
          code: 'DOCUMENT_STORAGE_UNAVAILABLE',
          ...(isAdmin ? { reason: d.reason, hint: d.hint, setup: 'docs/DRIVE_ACCESS_SETUP.md' } : {})
        });
      }
      await auditOfficeDocRead(req, row, 'GET /api/caregiver/documents/:id/file');
      res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', contentDisposition('inline', row.file_name));
      res.send(buf);
    } catch (error) {
      console.error('Caregiver document read error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // The office (Super Admin, manager, care coordinator) marks a document
  // reviewed (or sends it back). A rejection REQUIRES a
  // reason and the caregiver is told what it was — a caregiver told only "not
  // accepted" re-sends the same blurry photo, which is the exact failure the
  // client-side document rejection was written to prevent.
  router.post('/api/caregiver/documents/:id/review', authenticateToken, requireCaregiverOffice, async (req, res) => {
    try {
      const { decision, reason } = req.body || {};
      if (!['accepted', 'rejected'].includes(decision)) {
        return res.status(400).json({ error: 'decision must be accepted or rejected', code: 'DECISION_INVALID' });
      }
      if (decision === 'rejected' && !String(reason || '').trim()) {
        return res.status(400).json({ error: 'Say why it is being sent back, so it can be fixed.', code: 'REVIEW_REASON_REQUIRED' });
      }
      const rows = (await db.get('caregiver_documents')) || [];
      const i = rows.findIndex(r => r && r.id === req.params.id);
      if (i === -1) return res.status(404).json({ error: 'Document not found', code: 'DOC_NOT_FOUND' });

      rows[i] = {
        ...rows[i],
        status: decision,
        reviewed_at: new Date().toISOString(),
        reviewed_by_name: req.user.name || req.user.email,
        review_note: String(reason || '').trim().slice(0, 1000) || null
      };
      await db.set('caregiver_documents', rows);
      await logActivity(req.user.id, req.user.name || req.user.email, 'caregiver_document_reviewed', 'caregiver_document', rows[i].id,
        { decision, caregiverId: rows[i].caregiver_id, role: accountTypes.accountTypeOf(req.user) });

      // ⚠️ The comment above this route has always said "the caregiver is told
      // what it was". Until the 2026-11-09 audit they were not: the reason was
      // stored on the row and shown on a screen. A caregiver told only "not
      // accepted" re-sends the same blurry photo, which is the exact failure
      // the client-side version of this notice was written to prevent.
      if (decision === 'rejected') {
        const n = notifier();
        const owner = await caregiverById(rows[i].caregiver_id);
        if (n && owner) {
          await n.caregiverDocumentReturned({
            user: owner,
            // The human label from the served catalog, so the email says
            // "TB test result" rather than `tb_test`.
            documentLabel: rows[i].label
              || (CAREGIVER_DOC_KINDS.find(k => k.kind === rows[i].kind) || {}).label
              || rows[i].kind || rows[i].file_name,
            reason: rows[i].review_note,
            reviewedByName: req.user.name || req.user.email,
            ctaUrl: `${await getAppBaseUrl()}${links.PATHS.CAREGIVER_MORE}`,
            actorId: req.user.id
          });
        }
      }

      res.json({ message: `Document ${decision}`, document: publicCaregiverDoc(rows[i]) });
    } catch (error) {
      console.error('Caregiver document review error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // Remove a document. SUPER ADMIN ONLY, and it stays that way (owner,
  // 2026-11-03): a credential document is evidence of compliance, so removing
  // one should be hard. The Drive file goes with the row — a
  // superseded W9 has no value and a stale copy of someone's photo ID is the
  // worse thing to leave lying around. This is payroll paperwork, not a
  // clinical record, so the append-only rule that governs visit logs does not
  // apply and a real delete is the honest behaviour.
  router.delete('/api/caregiver/documents/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const rows = (await db.get('caregiver_documents')) || [];
      const i = rows.findIndex(r => r && r.id === req.params.id);
      if (i === -1) return res.status(404).json({ error: 'Document not found', code: 'DOC_NOT_FOUND' });
      const row = rows[i];

      // The row goes whatever Drive says. A Drive failure here leaves an
      // orphaned file, which is untidy; keeping the row would leave a listing
      // that opens nothing, which is worse — and the admin already decided it
      // should be gone.
      try {
        if (row.drive_file_id) await drive.deleteFile(row.drive_file_id);
      } catch (e) {
        console.error('[CAREGIVER DOCS] Drive delete failed, removing the row anyway:', e.message);
      }

      rows.splice(i, 1);
      await db.set('caregiver_documents', rows);
      await logActivity(req.user.id, req.user.name || req.user.email, 'caregiver_document_deleted', 'caregiver_document', row.id,
        { kind: row.kind, caregiverId: row.caregiver_id });
      res.json({ message: 'Document removed' });
    } catch (error) {
      console.error('Caregiver document delete error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // The Drive id and stored name never reach a client of this API — they are
  // storage plumbing, and the file is read back through the route above.
  // ---- What a staff document reads as (owner, 2026-11-15) ---------------------
  // Two independent reads, kept on the row: the printed title (smart match) and
  // the AI scan. Neither fulfils anything; the office confirms in Payroll.
  // Onboarding files and signed copies are read too (2026-12-04): a G-4 sent through a custom
  // task was filed as one, and Check Documents is how the office finds it.
  const MATCH_KINDS = new Set([...staffDocMatch.KIND_KEYS, 'other', 'clinician_onboarding', 'signed_document']);
  const shouldMatch = (kind) => MATCH_KINDS.has(kind);
  const matchAndKeep = async (rowId, bytes, mimeType, kind, actor) => {
    const at = new Date().toISOString();
    const { match: m, ssn } = await staffDocMatch.matchDocument({
      bytes, mimeType, filedAs: kind, textOf: staffDocMatch.textOf, at,
      aiRead: typeof staffDocAiRead === 'function' ? (a) => staffDocAiRead({ ...a, actor }) : null
    });
    // SEALED here, before it is stored anywhere. Without the payroll key it is
    // not kept at all (the office types it instead), never kept plain.
    let ssnRead = null;
    if (ssn) {
      try {
        ssnRead = { enc: payrollCrypto.seal(ssn.digits, cryptoEnv), last4: payrollCrypto.last4(ssn.digits),
          reads: ssn.text && ssn.ai ? 'both' : ssn.text ? 'text' : 'ai', agree: ssn.agree, disagree: ssn.disagree, at };
      } catch (e) { ssnRead = { enc: null, last4: null, notKept: 'The payroll encryption key is not set, so the number was not kept.', at }; }
    }
    const rows = (await db.get('caregiver_documents')) || [];
    const i = rows.findIndex(r => r && r.id === rowId);
    if (i === -1) return null;
    const { ssnRead: _old, ...rest } = rows[i];
    rows[i] = { ...rest, match: m, ...(ssnRead ? { ssnRead } : {}) };
    await db.set('caregiver_documents', rows);
    return rows[i];
  };
  const publicMatch = (r) => {
    if (!r.match) return null;
    const m = r.match;
    return {
      verdict: m.verdict, readsAs: m.readsAs, readsAsLabel: m.readsAs ? ((staffDocMatch.KINDS[m.readsAs] || {}).label || m.readsAs) : null,
      filedAsDiffers: !!m.filedAsDiffers, smart: m.smart ? { kind: m.smart.kind, evidence: m.smart.evidence } : null,
      // The printed boxes the scan read (2026-11-15), for the office to check
      // on Mark On File. Never a secret number (staffDocMatch.cleanFields).
      ai: m.ai ? { status: m.ai.status, kind: m.ai.kind || null, confidence: m.ai.confidence ?? null, reason: m.ai.reason || null,
        fields: m.ai.status === 'ok' ? staffDocMatch.cleanFields(m.ai.fields) : {} } : null,
      summary: staffDocMatch.summary(m, r.kind), at: m.at,
      // The Pay Setup form this document can be put on file for, if any.
      form: m.readsAs && !m.filedAsDiffers ? ((staffDocMatch.KINDS[m.readsAs] || {}).form || null) : null
    };
  };
  // Read every document already on someone's record (the ones filed before
  // reading existed, like a W-9 uploaded last month). The office only.
  router.post('/api/caregiver/admin/caregivers/:userId/documents/match', authenticateToken, requireCaregiverOrOffice, async (req, res) => {
    try {
      if (!isCaregiverOffice(req.user)) return res.status(403).json({ error: 'Only the office can check documents.', code: 'OFFICE_ONLY' });
      const mine = ((await db.get('caregiver_documents')) || []).filter(r => r && r.caregiver_id === req.params.userId && !r.deleted_at && shouldMatch(r.kind) && r.drive_file_id && (req.body && req.body.all ? true : !r.match));
      const out = [];
      for (const r of mine) {
        let bytes;
        try { bytes = await drive.downloadFileBuffer(r.drive_file_id); } catch (e) { out.push({ id: r.id, read: false, reason: 'The file could not be read back from storage.' }); continue; }
        const saved = await matchAndKeep(r.id, bytes, r.mime_type, r.kind, req.user);
        out.push({ id: r.id, read: true, match: saved ? publicMatch(saved) : null });
      }
      await logActivity(req.user.id, req.user.name || req.user.email, 'staff_documents_checked', 'user', req.params.userId, { documents: out.length });
      res.json({ checked: out.length, results: out });
    } catch (e) { console.error('Staff document check error:', e); res.status(500).json({ error: 'Server error' }); }
  });

  // File a document under the type it actually reads as (2026-11-15): when
  // the checks say a file uploaded as "Something else" is a W-9, the office
  // changes its type here rather than deleting and uploading it again. The
  // office only, and only to a known type.
  router.put('/api/caregiver/documents/:id/kind', authenticateToken, requireCaregiverOrOffice, async (req, res) => {
    try {
      if (!isCaregiverOffice(req.user)) return res.status(403).json({ error: 'Only the office can change a document\'s type.', code: 'OFFICE_ONLY' });
      const kind = String((req.body || {}).kind || '');
      if (!CAREGIVER_DOC_KINDS.some(k => k.kind === kind)) return res.status(400).json({ error: 'Unknown document type', code: 'DOC_KIND_UNKNOWN' });
      const rows = (await db.get('caregiver_documents')) || [];
      const i = rows.findIndex(r => r && r.id === req.params.id && !r.deleted_at);
      if (i === -1) return res.status(404).json({ error: 'Document not found', code: 'DOC_NOT_FOUND' });
      const was = rows[i].kind;
      if (was === kind) return res.json({ document: publicCaregiverDoc(rows[i]) });
      // A document already put on file in payroll is that form's copy: take it
      // off file first, so a W-4 on file never silently becomes "a TB test".
      const prof = ((await db.get('payroll_profiles')) || {})[String(rows[i].caregiver_id)] || {};
      const usedBy = ['w4', 'g4', 'stateCert', 'w9', 'w8ben'].find(k => prof[k] && prof[k].onFile && prof[k].onFile.documentId === rows[i].id)
        || (prof.i9 && prof.i9.onFile && prof.i9.onFile.documentId === rows[i].id ? 'i9' : null);
      if (usedBy) return res.status(409).json({ error: 'This document is on file in payroll. Take it off file first, then change its type.', code: 'DOC_ON_FILE' });
      const m = rows[i].match ? { ...rows[i].match, ...staffDocMatch.verdict(rows[i].match.smart, rows[i].match.ai, kind) } : null;
      rows[i] = { ...rows[i], kind, match: m, kind_history: [...(rows[i].kind_history || []), { from: was, to: kind, at: new Date().toISOString(), by: req.user.name || req.user.email }] };
      await db.set('caregiver_documents', rows);
      await logActivity(req.user.id, req.user.name || req.user.email, 'caregiver_document_type_changed', 'caregiver_document', rows[i].id, { from: was, to: kind });
      // Never read, or now a Social Security card (its number is read off it):
      // read it now, after answering, exactly as an upload is.
      const row = rows[i];
      if (shouldMatch(kind) && row.drive_file_id && (!row.match || kind === 'ssn_card')) {
        setImmediate(async () => {
          try { const bytes = await drive.downloadFileBuffer(row.drive_file_id); await matchAndKeep(row.id, bytes, row.mime_type, kind, req.user); }
          catch (e) { console.error('Staff document read after type change (non-fatal):', e.message); }
        });
      }
      res.json({ document: publicCaregiverDoc(rows[i]) });
    } catch (e) { console.error('Document type change error:', e); res.status(500).json({ error: 'Server error' }); }
  });

  const publicCaregiverDoc = (r) => ({
    id: r.id,
    caregiverId: r.caregiver_id,
    caregiverName: r.caregiver_name,
    kind: r.kind,
    kindLabel: (CAREGIVER_DOC_KINDS.find(k => k.kind === r.kind) || {}).label || FILED_ONLY_KIND_LABELS[r.kind] || r.kind,
    fileName: r.file_name,
    sizeBytes: r.size_bytes,
    note: r.note || null,
    periodStart: r.period_start, periodEnd: r.period_end,
    shiftId: r.shift_id || null,
    status: r.status,
    uploadedAt: r.uploaded_at,
    uploadedByName: r.uploaded_by_name || null,
    uploadedByOffice: !!r.uploaded_by_office,
    // Onboarding paperwork joins the welcome packet's checklist, so the
    // caregiver's own list can say which item a file ticked off.
    onboarding: !!(CAREGIVER_DOC_KINDS.find(k => k.kind === r.kind) || {}).onboarding
      || !!(CAREGIVER_DOC_KINDS.find(k => k.kind === r.kind) || {}).payroll,
    payroll: !!(CAREGIVER_DOC_KINDS.find(k => k.kind === r.kind) || {}).payroll,
    reviewedAt: r.reviewed_at, reviewedByName: r.reviewed_by_name, reviewNote: r.review_note,
    match: publicMatch(r),
    onFileForm: FORM_FOR_KIND[r.kind] || null,
    // An SS card's number (2026-11-15): the last four only, never the sealed value.
    ssnRead: r.ssnRead ? { last4: r.ssnRead.last4 || null, reads: r.ssnRead.reads || null, agree: !!r.ssnRead.agree, disagree: !!r.ssnRead.disagree, notKept: r.ssnRead.notKept || null } : null
  });

  return router;
};
