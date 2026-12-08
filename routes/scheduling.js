// ============================================================================
// PHCP scheduling routes (Session 7)
// Spec: docs/GFC_App_Build_v2.md §5, §5.4 · docs/GFC_Session7_ClaudeCode_Prompt.md
//
// Mounted from server.js with ONE require + ONE app.use (parallel-build
// protocol). Dependencies are injected, so server.js keeps no scheduling state
// and this module stays unit-testable and probe-drivable.
//
// PHCP scheduling lives ENTIRELY in the app store. It does not touch OpenEMR —
// clinical appointments (Session 4.2) stay there. Two scheduling systems by
// design; build-enforced in test/scheduling.test.js.
//
// KV collections owned here (snake_case rows, id + *_id keys, keyed for the
// RDS migration — same convention as roiRepository.js and Session 6):
//   caregiver_availability  one row per submission, append-only history
//   shifts                  the shift and its lifecycle timestamps
//   time_logs               one row per clock-in, closed by the clock-out
//   time_log_edits          append-only before/after trail for admin edits
//   shift_requests          client-initiated requests, Pathway A's entry point
// ============================================================================

const express = require('express');
const links = require('../appLinks');   // where each person actually goes
const deactivated = require('../deactivated');   // deactivated people are never offered (owner, 2026-12-03)
const time = require('../public/gfc-time');   // every time shown is Eastern
const { contentDisposition } = require('../contentDisposition');
const sched = require('../schedulingRepository');
const wpRepo = require('../welcomePacketRepository');
const onboardingGate = require('../caregiverOnboardingGate');
const cg = require('../caregiverRepository');
const gate = require('../enrollmentGate');
const accountTypes = require('../accountTypes');
const invoiceRuns = require('../invoiceRuns');   // which hours are approved for billing (owner, 2026-11-15)
const phcInvoices = require('../phcInvoices');
const ptax = require('../payrollTax');
const pprof = require('../payrollProfiles');
// The office number. ORG in public/consent-text.js is the single source — it is
// what prints into executed consent documents, so a refusal that tells a
// caregiver to call cannot give a different number from the paperwork.
const { ORG } = require('../public/consent-text');

module.exports = function createSchedulingRoutes(deps) {
  const { db, config, logActivity, queueNotification, getUsers, authenticateToken, uuidv4 } = deps;
  // The client-facing visit notices go through the SAME notifier the clinical
  // ones use, so the recipient rules (the client plus a designated POA, never
  // non-POA family), the house template and the transport-detail rule are not
  // restated here. It arrives as a GETTER because the notifier is built further
  // down server.js than this router is registered, and would be in its temporal
  // dead zone at registration; it is only ever called at request time.
  //
  // A MISSING NOTIFIER IS LOUD, NEVER SILENT. These notices are best-effort and
  // must not undo a shift edit, so this does not throw — but a wiring slip that
  // quietly stops telling clients their visit moved is the exact class of
  // failure this repo keeps paying for, so it says so every time.
  const notifier = () => {
    const n = typeof deps.notify === 'function' ? deps.notify() : null;
    if (!n) console.error('[PHCP] no notifier injected — the client was NOT told about this visit change');
    return n;
  };
  const router = express.Router();

  const ROLES = config.ROLES;

  // ---- THE CAREGIVER CLEARANCE GATE (2026-09-13) --------------------------
  // Georgia requires a caregiver to be fully cleared before working in a
  // client's home, so committing one to a shift checks it. The rule lives in
  // caregiverOnboardingGate.js — this is the only place scheduling reads it,
  // and it reads it rather than restating it, for the same reason the client
  // enrollment gate is one module: a gate written twice disagrees with itself.
  //
  // IT GATES COMMITTING A CAREGIVER, never finishing work already in flight.
  // Clock-in and clock-out are deliberately untouched: care that was given gets
  // documented and paid whatever the paperwork says.
  const clearanceStateFor = async (caregiver) => {
    const packets = (await db.get('welcome_packets')) || [];
    const packet = packets.find(r => r && r.caregiver_id === caregiver.id) || null;
    const documents = ((await db.get('caregiver_documents')) || [])
      .filter(r => r && r.caregiver_id === caregiver.id);
    // The signable forms count toward shift clearance like every other item.
    // Omitting them here would refuse a caregiver who is genuinely cleared.
    const attestations = ((await db.get('caregiver_attestations')) || [])
      .filter(r => r && r.caregiver_id === caregiver.id);
    const checklist = wpRepo.buildChecklist((packet || {}).data, documents, (packet || {}).office, attestations);
    return { packet, checklist };
  };

  const checkCaregiverCleared = async (caregiver, req) => {
    const { packet, checklist } = await clearanceStateFor(caregiver);
    return onboardingGate.checkClearanceAllowed(
      caregiver, packet, checklist, req.body || {}, req.user, req.user.role === ROLES.ADMIN);
  };

  const nowIso = () => new Date().toISOString();
  const readRows = async (key) => (await db.get(key)) || [];

  // ---- Guards -------------------------------------------------------------
  const requireAdmin = (req, res, next) => {
    if (req.user.role === ROLES.ADMIN) return next();
    return res.status(403).json({ error: 'Administrator access required.', code: 'ADMIN_ONLY' });
  };

  // WHO RUNS THE BOARD (owner instruction, 2026-09-20): "editable by admin and
  // manager". Scheduling had been admin-only throughout, and the 2026-09-13
  // dashboard entry left the manager question open for the owner precisely
  // here. This is that question answered, so `isManager` now means something on
  // this surface rather than collapsing silently into admin.
  //
  // It covers THE WORK OF SCHEDULING — posting, editing, assigning, approving a
  // claim, cancelling, and reading the board to do any of it. It deliberately
  // does NOT cover three things that are admin's alone:
  //   the money      — payroll and billing FILE exports, manual hours, time-log
  //                    corrections: those are payroll attestations, not shifts.
  //                    Since 2026-11-03 a manager READS payroll and billing
  //                    (JSON views) and REQUESTS a time correction; the Super
  //                    Admin still downloads and approves;
  //   (the client's location and geofence moved to managers and coordinators
  //    on 2026-11-03 — they set up the visits that read it);
  //   the overrides  — scheduling a client who is not enrolled, or a caregiver
  //                    who is not cleared, is a compliance decision, not a
  //                    scheduling one.
  // A manager who tries one is refused by the route, not merely by a hidden
  // button, and every one of those lines is build-enforced.
  // Whoever holds Staff Scheduling in the Modules grid (owner, 2026-11-13):
  // the office by default, plus a grant, minus a removal.
  const isScheduleManager = (u) => !!u && (u.role === ROLES.ADMIN || accountTypes.hasModule(u, 'caregiverScheduling'));

  const requireScheduleManager = (req, res, next) => {
    if (isScheduleManager(req.user)) return next();
    return res.status(403).json({
      error: 'An administrator or a manager schedules shifts.', code: 'SCHEDULE_MANAGER_ONLY'
    });
  };

  // ---- Who may RECORD availability for somebody else ----------------------
  // Owner decision, 2026-10-27: a caregiver rings the office to say their
  // Tuesdays have changed, and the coordinator records it. Until now nobody on
  // staff could touch availability at all — admin, manager and the care
  // coordinator were all refused, and an admin could only mark a submission
  // "reviewed". So a phoned-in change lived in somebody's memory.
  //
  // ⚠️ THE COORDINATOR RECORDS IT; THEY DO NOT BECOME ITS AUTHOR. The row stays
  // the CAREGIVER'S availability — their id, their name, their licence level —
  // and carries who keyed it in beside that. "The caregiver said this" and "the
  // office recorded this on their behalf" are different facts, and the second
  // one is what a caregiver needs to see to correct it if the office misheard.
  //
  // WHO RECORDS IT (owner decision, 2026-11-03, superseding 2026-10-27): the
  // Super Admin, a manager and a care coordinator. Read by ACCOUNT TYPE, never
  // by `role`: a coordinator is stored as `role: 'user'` with the manager flag,
  // and the old check (`role === caseManager`) refused every one of them while
  // handing the permission to LMSWs, who are the caseManager role. An LMSW is
  // deliberately left out: the owner did not ask for it, and case management
  // is clinical work, not the scheduling office.
  const isAvailabilityRecorder = (u) => accountTypes.hasModule(u, 'caregiverScheduling');

  // WHO READS EVERYONE'S AVAILABILITY (owner, 2026-12-03): the Super Admin and
  // a manager, and only in the Scheduling app. A care coordinator still records
  // a phoned-in change for somebody (the recorder rule above) but no longer
  // reads the whole team's list. Read by account type, never by module: the
  // module grid can hand Staff Scheduling to anyone, and this is about whose
  // personal availability a person may see, not which screen they may open.
  const isAvailabilityViewer = (u) => !!u && (u.role === ROLES.ADMIN ||
    ['admin', 'manager'].some(t => accountTypes.hasType(u, t)));
  const requireAvailabilityViewer = (req, res, next) => {
    if (isAvailabilityViewer(req.user)) return next();
    return res.status(403).json({
      error: 'Only the Super Admin or a manager sees the whole team\'s availability.',
      code: 'AVAILABILITY_VIEW_ALL_ONLY'
    });
  };

  // MIDDLEWARE, not a check inside the handler, and that is deliberate. The
  // route sweep in test/scheduling.test.js proves every /api/scheduling route
  // carries a role guard by reading the route's own signature — gating inside
  // the body is invisible to it, and it caught exactly that here. Adding this
  // route to the sweep's exception list would have been the wrong fix: the
  // exception is for READS that branch by audience, and this is a write.
  //
  // Posting your own availability is unchanged (caregivers and clinicians).
  // Posting somebody else's needs the recorder role. `req.body` is already
  // parsed by the time middleware runs, so the two cases can be told apart
  // here rather than later.
  // The office side of availability: admin, manager, or the care coordinator.
  // Middleware for the same reason as the writer below — a role check inside a
  // handler is invisible to the route sweep that proves none is missing.
  const requireAvailabilityOffice = (req, res, next) => {
    if (isAvailabilityRecorder(req.user) || isScheduleManager(req.user)) return next();
    return res.status(403).json({
      error: 'An administrator, a manager or a care coordinator records availability.',
      code: 'AVAILABILITY_RECORDER_ONLY'
    });
  };

  // Every staff member submits availability (owner, 2026-11-09: the staff
  // welcome form asks for it, and it lives in their scheduling area after).
  // A non-caregiver row never makes anyone eligible for a shift.
  const AVAILABILITY_STAFF_TYPES = Object.freeze(['admin', 'manager', 'coordinator', 'billing', 'provider', 'rn', 'lcsw', 'lmsw', 'liaison']);
  const mayHaveAvailability = (u) => isSchedulable(u) || AVAILABILITY_STAFF_TYPES.includes(accountTypes.accountTypeOf(u));
  // Anyone who keeps availability may read their own and keep planned hours
  // (owner, 2026-12-02: availability comes from every W-2 employee, provider
  // and contractor, in one place). Middleware so the route sweep sees it.
  const requireAvailabilityStaff = (req, res, next) => (mayHaveAvailability(req.user) ? next()
    : res.status(403).json({ error: 'Availability is for GFC staff.', code: 'SCHEDULING_STAFF_ONLY' }));
  // A contractor (1099, or the contractor side of a hybrid). Read from the
  // user record's employmentType, the one source payroll also reads.
  const isContractorUser = (u) => !!u && ['1099', 'HYBRID'].includes(u.employmentType);
  // Which group a person sits in on the office's availability list, so the
  // office can filter it. A caregiver, a clinician or the office team; the
  // contractor/W-2 split is its own field because a 1099 provider is both.
  const CLINICAL_GROUP_TYPES = ['provider', 'rn', 'lcsw', 'lmsw'];
  const staffGroupOf = (u) => {
    if (!u) return 'office';
    if (cg.isCaregiver(u)) return 'caregiver';
    if (CLINICAL_GROUP_TYPES.includes(accountTypes.accountTypeOf(u)) || u.hasClinicalAccess) return 'clinician';
    return 'office';
  };
  const employmentOf = (u) => (u && u.employmentType === '1099' ? 'contractor'
    : u && u.employmentType === 'HYBRID' ? 'hybrid' : 'w2');
  async function tickLiaisonAvailability(subject, actor) {
    const T = require('../onboarding/track');
    const recs = (await db.get('onboarding_records')) || [];
    const rec = recs.find(r => r && String(r.userId) === String(subject.id));
    if (!rec || !rec.inputs || rec.inputs.chapter !== 'G') return;
    const item = T.findItem('G.3.01');
    const st = (rec.items || {})['G.3.01'] || {};
    const idx = item.steps.findIndex(x => x.actor === 'NEW_HIRE' && x.action === 'SUBMIT');
    if (idx === -1 || (st.steps || {})[idx]) return;
    try {
      rec.items = rec.items || {};
      rec.items['G.3.01'] = Object.assign({}, st, T.recordStep(item, st, idx, actor, {}, nowIso()));
      rec.updatedAt = nowIso();
      await db.set('onboarding_records', recs);
    } catch (e) { /* the availability is saved either way */ }
  }

  const requireAvailabilityWriter = (req, res, next) => {
    const asked = String((req.body || {}).caregiverId || '').trim();
    if (asked && asked !== req.user.id) {
      if (isAvailabilityRecorder(req.user)) return next();
      return res.status(403).json({
        error: 'An administrator, a manager or a care coordinator records availability for someone else.',
        code: 'AVAILABILITY_RECORDER_ONLY'
      });
    }
    if (mayHaveAvailability(req.user)) return next();
    return requireSchedulable(req, res, next);
  };

  // Who may submit availability and hold a shift: caregivers, and clinicians
  // (the brief says "caregivers and clinicians submit availability").
  const isSchedulable = (u) => cg.isCaregiver(u) || !!(u && u.hasClinicalAccess);

  const requireSchedulable = (req, res, next) => {
    if (isSchedulable(req.user)) return next();
    if (req.user.role === ROLES.VENDOR) {
      return res.status(403).json({
        error: 'No license level is on file for this account. An administrator sets it before scheduling opens.',
        code: 'CAREGIVER_NO_LICENSE_LEVEL'
      });
    }
    return res.status(403).json({ error: 'Caregiver or clinical access required.', code: 'SCHEDULING_STAFF_ONLY' });
  };

  // W-2 STAFF WITHOUT SHIFTS (owner, 2026-11-08: "all W-2 staff clock in via
  // the site", using the clock that already exists). Clinicians, the admin
  // team and liaisons on W-2 clock in on this same clock and write the same
  // time_logs rows, with no shift and no client, so the admin's Time Logs
  // screen, its corrections and the payroll export carry them unchanged.
  // Caregivers keep clocking in on their shifts. 1099 staff do not clock in.
  // A hybrid clocks in for the employed side only; exam cases are paid by case
  // and never on this clock (Playbook E.3, separate time records).
  const isW2Staff = (u) => !!u && ['W2', 'HYBRID'].includes(u.employmentType) && !cg.isCaregiver(u)
    && ![ROLES.CLIENT, ROLES.FAMILY, ROLES.VENDOR].includes(u.role);
  const requireW2Staff = (req, res, next) => (isW2Staff(req.user) ? next()
    : res.status(403).json({ error: req.user && req.user.employmentType === '1099' ? 'Contractors record hours on their own platform, not here.' : 'This clock is for W-2 staff without shifts. Ask the office to set your employment type.', code: 'STAFF_CLOCK_W2_ONLY' }));
  const requireSchedulableOrStaff = (req, res, next) => (isW2Staff(req.user) ? next() : requireSchedulable(req, res, next));

  // ---- Staff shifts (owner, 2026-11-09) ------------------------------------
  // Everyone but providers is scheduled here. A staff shift names a role and
  // is assigned to one person who holds it (their account type). A 1099
  // contractor is never given one: contractors keep their own time.
  const isStaffShiftWorker = (u) => !!u && !!sched.STAFF_SHIFT_ROLES[accountTypes.accountTypeOf(u)]
    && u.accountStatus !== 'inactive' && u.employmentType !== '1099';
  const isShiftWorker = (u) => isSchedulable(u) || isStaffShiftWorker(u);
  const requireShiftWorker = (req, res, next) => (isStaffShiftWorker(req.user) ? next() : requireSchedulable(req, res, next));
  const staffShiftRefusal = (person, shift) => {
    const role = sched.staffRoleOf(shift);
    const label = sched.staffRoleLabel(role);
    if (!person) return 'Pick who works this shift.';
    if (person.accountStatus === 'inactive') return `${person.name} is inactive.`;
    if (!accountTypes.hasType(person, role)) return `${person.name} is not a${/^[AEIOU]/.test(label) ? 'n' : ''} ${label}. A ${label} shift goes to someone in that role.`;
    if (person.employmentType === '1099') return `${person.name} is a contractor (1099). Contractors keep their own time and are not scheduled here.`;
    return null;
  };
  // What a shift is, in words: the client for a visit, the role for office time.
  const shiftWhat = (r) => r.client_name || `${sched.staffRoleLabel(sched.staffRoleOf(r)) || 'staff'} shift`;
  // Playbook F.6, the compensation gate: an out-of-state employee records no
  // hours until payroll can pay lawfully in their work state.
  const compensationGate = async (u) => {
    const rec = ((await db.get('onboarding_records')) || []).find(r => r && String(r.userId) === String(u.id));
    if (!rec || !rec.inputs || !rec.inputs.outOfState) return null;
    const gate = rec.items && rec.items['F.6.02'];
    return gate && gate.steps && gate.steps[0] ? null
      : 'Payroll has not finished setting up your work state yet, so hours cannot be recorded. The office will tell you when it is done.';
  };

  // Admin sees the whole board; a caregiver sees only their own rows. This is
  // the line every read below is measured against.
  const isAdmin = (u) => u.role === ROLES.ADMIN;

  const freshUser = async (id) => {
    const users = await getUsers();
    return users.find(u => u.id === id) || null;
  };

  // The street address as one line, so the location form shows WHICH house the
  // coordinates are meant to match. Read-only here: the address itself is
  // captured at intake and this session does not own it.
  const addressLine = (u) => {
    const a = (u && u.address) || {};
    return [a.line1 || a.street || '', a.city || '', a.state || '', a.zip || '']
      .map(v => String(v).trim()).filter(Boolean).join(', ');
  };

  const loadClient = async (clientId) => {
    const users = await getUsers();
    return users.find(u => u.id === clientId && u.role === ROLES.CLIENT) || null;
  };

  // Nothing may be scheduled against a client who is not enrolled. The rule
  // lives in enrollmentGate.js because clinical appointments enforce the same
  // one from server.js, and two copies would drift.
  //
  // Returns the override stamp (or null) when scheduling may proceed, and
  // `false` after it has already answered the response. A caller that forgets
  // to check gets a thrown response rather than a silent pass — the helper
  // never returns undefined.
  const gateScheduling = (req, res, client) => {
    const verdict = gate.checkSchedulingAllowed(client, req.body || {}, req.user, isAdmin(req.user));
    if (verdict.ok) return verdict.override;
    res.status(verdict.status).json({
      error: verdict.message, code: verdict.code,
      enrollmentStatus: verdict.enrollmentStatus, overridable: verdict.overridable
    });
    return false;
  };

  // ==========================================================================
  // Page shell — admin scheduling UI. Every /api/scheduling route it calls
  // enforces its own access, the same pattern /clinical and /caregiver use.
  // ==========================================================================
  router.get('/scheduling', (req, res) => {
    res.sendFile(require('path').join(__dirname, '..', 'public', 'scheduling.html'));
  });

  // ==========================================================================
  // AVAILABILITY
  // ==========================================================================

  // POST /api/scheduling/availability — the lead-time rule is enforced HERE, so
  // a direct API call is refused exactly as the form is.
  //
  // A caregiver posts their own. A coordinator or admin posts somebody else's
  // by naming `caregiverId` — see `isAvailabilityRecorder`. Availability stays
  // APPEND-ONLY either way: a change is a new row and the newest is the one in
  // force (the GET answers that once, for both screens). What somebody said in
  // August must still be readable in October, which is also what makes a
  // misheard phone call recoverable rather than destructive.
  router.post('/api/scheduling/availability', authenticateToken, requireAvailabilityWriter, async (req, res) => {
    try {
      const body = req.body || {};
      const askedFor = String(body.caregiverId || '').trim();
      const onBehalf = !!askedFor && askedFor !== req.user.id;

      // Whose availability this is. Resolved from the user record, never from
      // the body beyond the id, so the office cannot key a name or a licence
      // level that disagrees with the roster.
      let subject = req.user;
      if (onBehalf) {
        const all = await getUsers();
        subject = all.find(u => u && u.id === askedFor) || null;
        if (!subject) {
          return res.status(404).json({ error: 'That caregiver is not on file.', code: 'CAREGIVER_NOT_FOUND' });
        }
        if (!mayHaveAvailability(subject)) {
          return res.status(400).json({
            error: 'That person is not set up to work shifts, so they have no availability to record.',
            code: 'CAREGIVER_NOT_SCHEDULABLE'
          });
        }
      }

      const rows = await readRows('caregiver_availability');
      // A CHANGE is availability for somebody who already has some on file, and
      // it gets the shorter floor. Asked of the store rather than of the caller,
      // so a body claiming to be a change cannot buy itself a nearer date.
      const isChange = rows.some(r => r && String(r.caregiver_id) === String(subject.id));

      // The two-week first-submission floor is a caregiver rule; read from the
      // SUBJECT's record, so the office recording for a caregiver still gets it.
      const isCaregiver = cg.isCaregiver(subject);
      const { valid, errors, clean } = sched.validateAvailability(body, new Date(), { isChange, isCaregiver });
      if (!valid) {
        const lead = errors.find(e => e.code === 'AVAILABILITY_LEAD_TIME');
        return res.status(400).json({
          error: lead ? lead.message : 'Some of that availability needs correcting.',
          code: lead ? 'AVAILABILITY_LEAD_TIME' : 'AVAILABILITY_INVALID',
          errors
        });
      }

      const row = {
        id: uuidv4(),
        caregiver_id: subject.id,
        caregiver_name: subject.name || subject.email,
        license_level: subject.licenseLevel || null,
        effective_from: clean.effectiveFrom,
        windows: clean.windows,
        blackout_dates: clean.blackoutDates,
        note: clean.note,
        // Append-only: a resubmission is a NEW row, so what someone said in
        // August is still readable in October. `status` marks which one admin
        // schedules from.
        status: 'submitted',
        submitted_at: nowIso(),
        reviewed_at: null,
        reviewed_by_name: null,
        // Who keyed it in. Null when the caregiver posted their own, so the two
        // cases stay distinguishable rather than every row naming somebody.
        entered_by_id: onBehalf ? req.user.id : null,
        entered_by_name: onBehalf ? (req.user.name || req.user.email) : null,
        entered_on_behalf: onBehalf,
        // Why the office is recording it, kept because a caregiver reading back
        // a change they did not type needs to know where it came from.
        entry_note: onBehalf ? String(body.entryNote || '').trim().slice(0, 500) : null
      };
      rows.push(row);
      await db.set('caregiver_availability', rows);

      await logActivity(req.user.id, row.caregiver_name,
        onBehalf ? 'availability_recorded_for_caregiver' : 'availability_submitted',
        'availability', row.id,
        {
          role: req.user.role, effectiveFrom: row.effective_from,
          windows: row.windows.length, isChange, onBehalf,
          caregiverId: onBehalf ? subject.id : undefined
        });

      // A liaison's Playbook G.3 asks for availability submitted at least two
      // weeks ahead: submitting it here is doing her step on that item.
      await tickLiaisonAvailability(subject, onBehalf
        ? { id: req.user.id, name: req.user.name || req.user.email, isOffice: true }
        : { id: req.user.id, name: req.user.name || req.user.email, isOffice: false });

      res.json({ availability: publicAvailability(row) });
    } catch (error) {
      console.error('Availability submit error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/availability — own rows; the office sees everyone's.
  //
  // A care coordinator reads it too (2026-10-27). They may record a change on a
  // caregiver's behalf, and a door that writes but cannot read is half a door:
  // there would be no way to see the availability being corrected, or to check
  // afterwards that what was keyed in is what the caregiver meant.
  router.get('/api/scheduling/availability', authenticateToken, async (req, res) => {
    try {
      const officeWide = isScheduleManager(req.user) || isAvailabilityRecorder(req.user);
      if (!officeWide && !mayHaveAvailability(req.user)) {
        return res.status(403).json({ error: 'Caregiver or clinical access required.', code: 'SCHEDULING_STAFF_ONLY' });
      }
      // OWN ROWS BY DEFAULT, FOR EVERYONE (owner report, 2026-11-09). The same
      // personal Availability card mounts on My GFC for every staff member, and
      // it asked this route with no parameters — so an admin, manager or care
      // coordinator opening their OWN availability saw every caregiver's rows
      // listed under "Submitted", as if they were theirs. Office-wide reading is
      // now asked for by name (`scope=all`, or one `caregiverId`), and only the
      // office may ask; anyone else asking still gets their own rows only.
      const rows = await readRows('caregiver_availability');
      // Everyone else's rows: the Super Admin and a manager only (2026-12-03).
      const wantsAll = isAvailabilityViewer(req.user) && (req.query.scope === 'all' || !!req.query.caregiverId);
      let mine = wantsAll ? rows : rows.filter(r => r && r.caregiver_id === req.user.id);
      if (wantsAll && req.query.caregiverId) {
        mine = mine.filter(r => r.caregiver_id === String(req.query.caregiverId));
      }
      mine = mine.slice().sort((a, b) => String(b.submitted_at || '').localeCompare(String(a.submitted_at || '')));

      // WHICH SUBMISSION IS IN FORCE, answered once, on the server. Availability
      // is append-only — "updating" it is a new row, which is right, because
      // what somebody said in August must still be readable in October. But a
      // caregiver looking at a growing list of identical-looking rows cannot
      // tell whether their change took, and an office reading the same list
      // could schedule from a superseded one. The newest submission per
      // caregiver is the current one; deriving that on each screen separately
      // is how the two start disagreeing about the same roster.
      const newestPerCaregiver = new Map();
      for (const r of mine) {
        const key = String(r.caregiver_id);
        if (!newestPerCaregiver.has(key)) newestPerCaregiver.set(key, r.id);
      }
      // WHO SUBMITTED IT, read fresh from the roster (owner report,
      // 2026-11-20). The row keeps the name as it was at submission, and an
      // older row can carry none at all, which left the office list showing a
      // submission with nobody's name on it. The roster's current name and
      // licence level win; the stored copy is the fallback, then the email.
      let roster = [];
      try { roster = (await getUsers()) || []; } catch (e) { roster = []; }
      const byId = new Map(roster.filter(u => u && u.id).map(u => [String(u.id), u]));
      const withPerson = (r) => {
        const out = publicAvailability(r);
        const u = byId.get(String(r.caregiver_id));
        out.caregiverName = (u && u.name) || r.caregiver_name || (u && u.email) || 'Unknown staff member';
        out.licenseLevel = (u && u.licenseLevel) || r.license_level || null;
        out.role = (u && u.role) || null;
        out.staffType = u ? accountTypes.accountTypeLabel(u) : null;
        out.staffGroup = staffGroupOf(u);
        out.employment = employmentOf(u);
        return out;
      };
      res.json({
        availability: mine.slice(0, 200).map(r => ({
          ...withPerson(r),
          current: newestPerCaregiver.get(String(r.caregiver_id)) === r.id
        })),
        // THE FLOORS ARE SERVED, NOT RESTATED. Both screens printed "at least 30
        // days" as a literal beside a server rule they could not see, and the
        // rule has two values now. A page that names a rule of its own drifts
        // from the validator that enforces it, silently — the lesson the intake
        // field catalog and the competency list already bought here.
        rules: {
          leadDays: sched.AVAILABILITY_LEAD_DAYS,
          changeLeadDays: sched.AVAILABILITY_CHANGE_LEAD_DAYS,
          // The floor for THIS viewer's own first submission: two weeks for a
          // caregiver, short notice for every other staff member.
          ownFirstLeadDays: sched.availabilityLeadDays({ isChange: false, isCaregiver: cg.isCaregiver(req.user) })
        },
        access: { recordForOthers: isAvailabilityRecorder(req.user), viewAll: isAvailabilityViewer(req.user) },
        // Whether this person keeps weekly planned hours beside it (contractors).
        plannedHours: { eligible: isContractorUser(req.user) }
      });
    } catch (error) {
      console.error('Availability list error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/availability/caregivers — just enough to pick somebody.
  //
  // Deliberately NOT `/api/scheduling/caregivers`, which a care coordinator is
  // refused: that one also carries the CLIENT roster with geofence coordinates,
  // and widening it to open an availability screen would hand over client data
  // nobody asked to share. This is an allow-list of three fields — who they
  // are, and what licence sits beside their name — so the screen can exist
  // without the access decision that would come with the wider read.
  router.get('/api/scheduling/availability/caregivers', authenticateToken, requireAvailabilityOffice, async (req, res) => {
    try {
      const users = await getUsers();
      res.json({
        // Every staff member who keeps availability (owner, 2026-12-02), not
        // only caregivers and clinicians: the office team, liaisons and
        // contractors call in changes too. Still an allow-list of fields.
        caregivers: users.filter(u => u && u.accountStatus !== 'inactive' && mayHaveAvailability(u)).map(u => ({
          id: u.id,
          name: u.name || u.email,
          licenseLabel: cg.isCaregiver(u)
            ? (cg.LICENSE_LABELS[cg.normalizeLevel(u.licenseLevel)] || 'Caregiver')
            : (accountTypes.accountTypeLabel(u) || null),
          staffGroup: staffGroupOf(u),
          employment: employmentOf(u)
        })).sort((a, b) => String(a.name).localeCompare(String(b.name)))
      });
    } catch (error) {
      console.error('Availability caregivers error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/scheduling/availability/:id/review — admin marks it reviewed.
  router.post('/api/scheduling/availability/:id/review', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const rows = await readRows('caregiver_availability');
      const idx = rows.findIndex(r => r && r.id === req.params.id);
      if (idx === -1) return res.status(404).json({ error: 'Availability not found.', code: 'AVAILABILITY_NOT_FOUND' });
      rows[idx].status = 'reviewed';
      rows[idx].reviewed_at = nowIso();
      rows[idx].reviewed_by_name = req.user.name || req.user.email;
      await db.set('caregiver_availability', rows);
      await logActivity(req.user.id, rows[idx].reviewed_by_name, 'availability_reviewed', 'availability', req.params.id, {});
      res.json({ availability: publicAvailability(rows[idx]) });
    } catch (error) {
      console.error('Availability review error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // PLANNED HOURS BY WEEK (owner, 2026-12-02)
  // A contractor's estimate of the hours they plan to work this week and the
  // next three. It sits beside availability, in Scheduling, because it is
  // planning information; it was first built under Payroll and moved here on
  // the owner's instruction. Pay never reads it (pay comes from Apploye and
  // the approved invoice), and a test fails if a payroll file reads it.
  // ==========================================================================
  const plannedHours = require('../plannedHours');
  const PLANNED_HOURS = 'planned_hours';
  const todayGa = () => sched.csvLocalDate(nowIso()) || nowIso().slice(0, 10);   // Georgia's date

  router.get('/api/scheduling/planned-hours', authenticateToken, requireAvailabilityStaff, async (req, res) => {
    try {
      if (!isContractorUser(req.user)) return res.json({ eligible: false, weeks: [] });
      const mine = (await readRows(PLANNED_HOURS)).filter(x => String(x.userId) === String(req.user.id));
      const weeks = plannedHours.weeksFrom(todayGa()).map(w => {
        const e = mine.find(x => x.weekStart === w);
        return { weekStart: w, hours: e ? e.hours : null, note: e ? e.note : null, updatedAt: e ? e.updatedAt : null };
      });
      res.json({ eligible: true, weeks, maxHours: plannedHours.MAX_HOURS });
    } catch (error) {
      console.error('Planned hours read error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  router.put('/api/scheduling/planned-hours', authenticateToken, requireAvailabilityStaff, async (req, res) => {
    try {
      if (!isContractorUser(req.user)) {
        return res.status(403).json({ error: 'Planned hours by week are for contractors.', code: 'PH_NOT_CONTRACTOR' });
      }
      const n = plannedHours.normalizeEntry(req.body, todayGa());
      if (n.error) return res.status(400).json(n);
      const all = await readRows(PLANNED_HOURS);
      const keep = all.filter(x => !(String(x.userId) === String(req.user.id) && x.weekStart === n.weekStart));
      if (!n.clear) keep.push({ userId: String(req.user.id), weekStart: n.weekStart, hours: n.hours, note: n.note, updatedAt: nowIso() });
      await db.set(PLANNED_HOURS, keep);
      // Records that a week was set or cleared, never the hours or the note.
      await logActivity(req.user.id, req.user.name || req.user.email, n.clear ? 'planned_hours_cleared' : 'planned_hours_set', 'planned_hours', n.weekStart, {});
      res.json({ ok: true, weekStart: n.weekStart, cleared: !!n.clear });
    } catch (error) {
      console.error('Planned hours save error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // The office's read, on the Availability tab: every contractor with a plan
  // for this week or the next three.
  router.get('/api/scheduling/planned-hours/office', authenticateToken, requireAvailabilityViewer, async (req, res) => {
    try {
      const weeks = plannedHours.weeksFrom(todayGa());
      const users = new Map(((await getUsers()) || []).filter(Boolean).map(u => [String(u.id), u]));
      // Someone deactivated drops off the office's planning view (owner, 2026-12-03).
      const entries = (await readRows(PLANNED_HOURS)).filter(x => weeks.includes(x.weekStart) && !deactivated.isDeactivated(users.get(String(x.userId)))).map(x => {
        const u = users.get(String(x.userId));
        return { userId: x.userId, name: (u && (u.name || u.email)) || 'Former staff', staffType: u ? accountTypes.accountTypeLabel(u) : null,
          weekStart: x.weekStart, hours: x.hours, note: x.note, updatedAt: x.updatedAt };
      }).sort((a, b) => a.name.localeCompare(b.name) || a.weekStart.localeCompare(b.weekStart));
      res.json({ weeks, entries });
    } catch (error) {
      console.error('Planned hours office read error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // SHIFT REQUESTS — a client (or their POA/family) asks for coverage.
  // Pathway A begins here: request → admin posts an open shift → claim.
  // ==========================================================================
  router.post('/api/scheduling/shift-requests', authenticateToken, async (req, res) => {
    try {
      const body = req.body || {};
      // A client requests for themselves; family/POA for their linked client;
      // admin on anyone's behalf. Nobody requests for a stranger.
      let clientId = null;
      if (req.user.role === ROLES.CLIENT) clientId = req.user.id;
      else if (req.user.role === ROLES.FAMILY) clientId = req.user.familyOfClientId || null;
      else if (isScheduleManager(req.user)) clientId = body.clientId || null;
      else return res.status(403).json({ error: 'Only a client, their family, or an administrator can request a shift.', code: 'REQUEST_NOT_PERMITTED' });

      if (!clientId) return res.status(400).json({ error: 'No client on file for this request.', code: 'CLIENT_REQUIRED' });
      const client = await loadClient(clientId);
      if (!client) return res.status(404).json({ error: 'Client not found.', code: 'CLIENT_NOT_FOUND' });

      // DELIBERATELY NOT GATED (owner decision, 2026-09-13). A family calling to
      // ask for care before the paperwork is finished is the normal way this
      // starts, not an edge case — refusing the ask would turn the gate into a
      // reason people phone instead, and then there is no record at all.
      //
      // The gate belongs on COMMITTING care (posting or assigning a shift), which
      // is where an admin decides. So the ask is free and the client's enrollment
      // state rides on the row instead, where whoever works the queue sees it
      // before they act on it rather than discovering it at post time.
      const requestEligibility = gate.schedulingEligibility(client);

      if (!sched.isIsoDate(body.date)) {
        return res.status(400).json({ error: 'Give the date you need care, as YYYY-MM-DD.', code: 'DATE_INVALID' });
      }
      if (!sched.isTime(body.start) || !sched.isTime(body.end)) {
        return res.status(400).json({ error: 'Give a start and end time (HH:MM).', code: 'TIME_INVALID' });
      }

      const rows = await readRows('shift_requests');
      const row = {
        id: uuidv4(),
        client_id: client.id,
        client_name: client.name,
        requested_by: req.user.id,
        requested_by_name: req.user.name || req.user.email,
        requested_by_role: req.user.role,
        date: body.date,
        start: body.start,
        end: body.end,
        care_needs: String(body.careNeeds || '').trim().slice(0, 2000),
        status: 'requested',
        requested_at: nowIso(),
        resolved_at: null,
        shift_id: null,
        // Captured at request time, and kept: what the admin working this queue
        // needs to know is whether enrollment was outstanding when the family
        // asked, which is also the thing that will have moved by the time
        // anybody looks. `client_enrollment_ok` is the answer, not the raw
        // status, so the queue reads one field rather than re-deriving a rule.
        client_enrollment_status: requestEligibility.status,
        client_enrollment_ok: requestEligibility.allowed,
        client_enrollment_note: requestEligibility.allowed ? null : requestEligibility.message
      };
      rows.push(row);
      await db.set('shift_requests', rows);
      await logActivity(req.user.id, row.requested_by_name, 'shift_requested', 'shift_request', row.id,
        { clientId: client.id, date: row.date, enrollmentStatus: row.client_enrollment_status });

      // The admin queue was poll-only, so asking for care depended on
      // somebody opening a screen (audit, 2026-11-09).
      try {
        const notice = notifier();
        if (notice) {
          await notice.coverageRequested({
            client, requestedByName: row.requested_by_name,
            when: `${row.date} ${row.start}–${row.end}`,
            note: row.care_needs || null, requestId: row.id,
            ctaUrl: links.PATHS.SCHEDULING, actorId: req.user.id
          });
        }
      } catch (e) { console.error('[SHIFT] coverage-request notice failed (non-fatal):', e.message); }

      res.json({ shiftRequest: row });
    } catch (error) {
      console.error('Shift request error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/shift-requests — admin sees all; a client sees theirs.
  router.get('/api/scheduling/shift-requests', authenticateToken, async (req, res) => {
    try {
      const rows = await readRows('shift_requests');
      let mine;
      if (isScheduleManager(req.user)) mine = rows;
      else if (req.user.role === ROLES.CLIENT) mine = rows.filter(r => r && r.client_id === req.user.id);
      else if (req.user.role === ROLES.FAMILY) mine = rows.filter(r => r && r.client_id === req.user.familyOfClientId);
      else return res.status(403).json({ error: 'Access denied.', code: 'REQUEST_READ_DENIED' });
      mine = mine.slice().sort((a, b) => String(b.requested_at || '').localeCompare(String(a.requested_at || '')));
      res.json({ shiftRequests: mine.slice(0, 200) });
    } catch (error) {
      console.error('Shift request list error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ==========================================================================
  // SHIFTS
  // ==========================================================================

  // POST /api/scheduling/shifts — admin posts a shift, optionally from a client
  // request (which the post then resolves), and optionally straight to a named
  // caregiver via `assignToCaregiverId`.
  //
  // Posting to one caregiver is Pathway B's entry point in ONE step rather than
  // post-then-assign. It lands the shift at `assigned`, NOT `confirmed`: the
  // caregiver still accepts or declines, and a decline returns it to the open
  // pool. Admin schedules the work; the caregiver still agrees to it.
  //
  // Eligibility and overlap are checked BEFORE anything is written, so a
  // refused direct post leaves no orphan open shift behind.
  router.post('/api/scheduling/shifts', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const { valid, errors, clean } = sched.validateShift(req.body);
      if (!valid) return res.status(400).json({ error: 'Some shift details need correcting.', code: 'SHIFT_INVALID', errors });

      const staffRole = clean.staffRole;
      const client = clean.clientId ? await loadClient(clean.clientId) : null;
      if (clean.clientId && !client) return res.status(404).json({ error: 'Client not found.', code: 'CLIENT_NOT_FOUND' });

      const shiftOverride = client ? gateScheduling(req, res, client) : null;
      if (shiftOverride === false) return;

      const assignToId = String((req.body || {}).assignToCaregiverId || '').trim();
      let assignee = null;
      if (staffRole && !assignToId) {
        return res.status(400).json({ error: `Pick the ${sched.staffRoleLabel(staffRole)} who works this shift.`, code: 'STAFF_SHIFT_NEEDS_PERSON' });
      }
      if (assignToId) {
        assignee = await freshUser(assignToId);
        if (staffRole) {
          const why = staffShiftRefusal(assignee, { staff_role: staffRole });
          if (why) return res.status(400).json({ error: why, code: 'STAFF_SHIFT_WRONG_PERSON' });
        } else if (!assignee || !isSchedulable(assignee)) {
          return res.status(400).json({ error: 'Pick a caregiver with a license level on file.', code: 'CAREGIVER_INVALID' });
        }
      }

      const rows = await readRows('shifts');
      const row = {
        id: uuidv4(),
        client_id: client ? client.id : null,
        client_name: client ? client.name : null,
        staff_role: staffRole || null,
        caregiver_id: null,
        caregiver_name: null,
        start: clean.start,
        end: clean.end,
        required_license_level: clean.requiredLicenseLevel,
        pool_visibility: clean.poolVisibility,
        care_tier: clean.careTier || (client && client.careTier) || null,
        notes: clean.notes,
        // The rate an admin set when RELEASING this shift (owner request,
        // 2026-09-13). Optional: left null, each caregiver's own per-client or
        // base rate applies at payroll time. Set, it overrides both — which is
        // how a hard-to-fill shift gets paid more without editing anyone's
        // standing rate. Normalized through caregiverRepository, so an
        // unusable value lands as null rather than as a shift that pays zero.
        pay_rate: cg.normalizePayRate((req.body || {}).payRate),
        status: 'open',
        created_by: req.user.id,
        created_by_name: req.user.name || req.user.email,
        created_at: nowIso(),
        claimed_at: null, assigned_at: null, confirmed_at: null,
        started_at: null, completed_at: null, cancelled_at: null, reopened_at: null,
        // Present only when an admin scheduled over the enrollment gate. It
        // rides on the shift itself so the override is visible wherever the
        // work is, not only in an activity log nobody opens.
        enrollment_override: shiftOverride
      };

      if (assignee) {
        if (!staffRole && !sched.isEligibleForShift(assignee, row, client)) {
          return res.status(409).json({
            error: `${assignee.name} cannot take that shift.`, code: 'SHIFT_NOT_ELIGIBLE',
            reason: sched.eligibilityReason(assignee, row, client)
          });
        }
        const conflict = sched.findShiftConflict(rows, assignee.id, row);
        if (conflict) {
          return res.status(409).json({
            error: `${assignee.name} already holds an overlapping shift.`, code: 'SHIFT_CONFLICT',
            conflict: { id: conflict.id, start: conflict.start, end: conflict.end, clientName: conflict.client_name }
          });
        }
        row.status = 'assigned';
        row.assigned_at = nowIso();
        row.caregiver_id = assignee.id;
        row.caregiver_name = assignee.name;
      }

      rows.push(row);
      await db.set('shifts', rows);

      // Resolve the originating request, if this post answers one.
      if (req.body.shiftRequestId) {
        const requests = await readRows('shift_requests');
        const ri = requests.findIndex(r => r && r.id === req.body.shiftRequestId);
        if (ri !== -1 && sched.canTransitionRequest(requests[ri].status, 'posted')) {
          requests[ri].status = 'posted';
          requests[ri].resolved_at = nowIso();
          requests[ri].shift_id = row.id;
          await db.set('shift_requests', requests);
        }
      }

      await logActivity(req.user.id, row.created_by_name, 'shift_posted', 'shift', row.id,
        {
          clientId: client ? client.id : null, staffRole: staffRole || null, start: row.start,
          requiredLicenseLevel: row.required_license_level,
          openToAllLevels: sched.isOpenToAllLevels(row),
          assignedTo: assignee ? assignee.id : null,
          enrollmentOverride: shiftOverride
            ? { reason: shiftOverride.reason, enrollmentStatus: shiftOverride.enrollmentStatus }
            : null
        });

      if (assignee) {
        await logActivity(req.user.id, row.created_by_name, 'shift_assigned', 'shift', row.id,
          { clientId: client ? client.id : null, caregiverId: assignee.id, postedDirectly: true });
        if (assignee.email) {
          await queueNotification('shift_assigned', assignee.id, assignee.email, assignee.name,
            {
              subject: `New shift offered — ${shiftWhat(row)}`,
              body: `You have been offered the ${time.fmtDateTime(row.start)} ${row.client_name ? `shift for ${row.client_name}` : shiftWhat(row)}. Accept or decline it in your schedule.`,
              ctaUrl: links.shiftFor(), ctaLabel: 'View the shift'
            },
            { relatedEntityId: row.id, relatedEntityType: 'shift', createdBy: req.user.id });
        }
      }

      res.json({
        shift: publicShift(row),
        message: assignee
          ? (staffRole
            ? `Shift offered to ${assignee.name}. It is theirs once they accept; if they decline, assign someone else.`
            : `Shift offered to ${assignee.name}. It is theirs once they accept; a decline puts it back in the open pool.`)
          : (sched.isOpenToAllLevels(row)
            ? 'Shift posted to the open pool, open to all license levels.'
            : `Shift posted to the open pool — ${sched.shiftLevelLabel(row)}.`)
      });
    } catch (error) {
      console.error('Shift post error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // PUT /api/scheduling/shifts/:id — correct a shift that is already posted.
  //
  // Owner instruction, 2026-09-20: "make the schedules and shifts editable by
  // admin and manager after posting. Previous shifts too when we need to update
  // the time." Until now the only way to move a shift was to cancel it and post
  // another, which throws away the claim, the assignment and the caregiver's
  // acceptance in order to fix a typo — and leaves a cancelled tombstone
  // implying the visit was called off when it was not.
  //
  // A PAST shift is editable on purpose; correcting last Tuesday is the stated
  // reason this exists. What is refused is a shift that was CANCELLED, which
  // did not happen and has nothing on it to correct.
  // ---- ONE writer for a shift's time --------------------------------------
  // Both doors onto changing a shift come through here: an admin or manager
  // typing a correction (PUT below), and a manager APPROVING a caregiver's
  // change request. They are the same act and they must obey the same rules —
  // the holder's eligibility, the overlap check, the time log following the
  // shift, the derived flags being re-derived, and who gets told.
  //
  // Restating any of that in the approve route is how the two start
  // disagreeing about one value, which is the failure this repo keeps paying
  // for. `actor` is whoever made the DECISION, so an approved request emails
  // in the office's name, which is accurate: the office moved the shift.
  //
  // Returns { shift, changes, logsTouched, message } or { error: { status, body } }.
  // `context` lets the caller say WHY the shift is moving, so the one email
  // this function sends can be accurate. It never changes what is written —
  // only the sentence the caregiver reads.
  //
  // `context.deferNotice` holds that email back and returns the facts instead,
  // for ONE caller: the batch editor. Forty shifts edited one at a time would
  // send a caregiver forty separate emails about one decision, which is the
  // "one email for the batch, not forty" rule bulk posting already settled.
  // It changes nothing that is written — the row, the time log, the audit
  // entry and every refusal are identical — so the batch cannot drift from a
  // hand-typed correction on anything that matters. The batch composes its own
  // sentence per caregiver and per case from `notice`.
  async function applyShiftEdit({ shiftId, body, actor, context }) {
    const ERR = (status, errBody) => ({ error: { status, body: errBody } });
    const rows = await readRows('shifts');
    const idx = rows.findIndex(r => r && r.id === shiftId);
    if (idx === -1) return ERR(404, { error: 'Shift not found.', code: 'SHIFT_NOT_FOUND' });
    // A SNAPSHOT, not a reference to the live row. `rows[idx]` is mutated in
    // place a few lines down, so `const before = rows[idx]` aliases it: every
    // "the previous time was …" line would print the NEW time, and the audit
    // log's before/after pair would read identical. A shallow copy is enough
    // — every value compared here is a primitive — but it has to be a copy.
    // Same class as the enrollment editor's shallow before/after (PR #103),
    // and it hid behind a test that asserted the PHRASE rather than the value.
    const before = { ...rows[idx] };

    if (!sched.canEditShift(before)) {
      return ERR(409, {
        error: 'A cancelled shift cannot be edited. Post a new one.',
        code: 'SHIFT_NOT_EDITABLE', status: before.status
      });
    }

    const { valid, errors, clean, changes } = sched.validateShiftEdit(before, body);
    if (!valid) return ERR(400, { error: 'Some shift details need correcting.', code: 'SHIFT_INVALID', errors });
    if (changes.length === 0) {
      return { shift: publicShift(before), changes: [], logsTouched: 0, message: 'Nothing changed.' };
    }

    // The row as it WILL read, built before anything is written, so every
    // re-check below asks about the shift that is about to exist rather than
    // the one that exists now.
    const after = { ...before };
    changes.forEach(k => { after[sched.SHIFT_EDIT_COLUMN[k]] = clean[k]; });

    // Whoever is holding this shift agreed to a particular piece of work. If
    // the edit takes it outside what they may do — a raised licence
    // requirement, or a narrowing to the care team they are not on — the edit
    // is REFUSED rather than quietly releasing them. Releasing somebody from
    // work they accepted is a decision for a person, not a side effect of
    // correcting a time.
    if (after.caregiver_id) {
      const holder = await freshUser(after.caregiver_id);
      const client = await loadClient(after.client_id);
      const holderOk = sched.isStaffShift(after) ? !staffShiftRefusal(holder, after) : sched.isEligibleForShift(holder, after, client);
      if (holder && !holderOk) {
        return ERR(409, {
          error: `${holder.name} could not hold the shift as edited.`,
          code: 'SHIFT_HOLDER_INELIGIBLE',
          reason: sched.eligibilityReason(holder, after, client),
          hint: 'Cancel the shift, or release the caregiver first, then make this change.'
        });
      }
      if (holder && (changes.includes('start') || changes.includes('end'))) {
        const conflict = sched.findShiftConflict(rows, holder.id, after);
        if (conflict) {
          return ERR(409, {
            error: `${holder.name} already holds an overlapping shift at the new time.`,
            code: 'SHIFT_CONFLICT',
            conflict: { id: conflict.id, start: conflict.start, end: conflict.end, clientName: conflict.client_name }
          });
        }
      }
    }

    changes.forEach(k => { rows[idx][sched.SHIFT_EDIT_COLUMN[k]] = clean[k]; });
    rows[idx].edited_at = nowIso();
    rows[idx].edited_by_id = actor.id;
    rows[idx].edited_by_name = actor.name || actor.email;
    rows[idx].edit_count = (Number(rows[idx].edit_count) || 0) + 1;
    await db.set('shifts', rows);

    // THE TIME LOG CARRIES ITS OWN COPY OF THE SCHEDULE, and payroll reads
    // that copy rather than the shift. Leaving it behind means the board and
    // the timesheet disagree about the same visit, which is the failure this
    // repo keeps paying for: two writers, one value. So the log follows —
    // and the flags DERIVED from the schedule are re-derived with it, because
    // a "late clock-in" measured against a time that was wrong is a mark the
    // caregiver did not earn. The geofence verdicts are observations of where
    // somebody stood and are never rewritten. See rederiveScheduleFlags.
    let logsTouched = 0;
    if (changes.includes('start') || changes.includes('end')) {
      const logs = await readRows('time_logs');
      let dirty = false;
      logs.forEach(l => {
        if (!l || String(l.shift_id) !== String(rows[idx].id)) return;
        l.scheduled_start = rows[idx].start;
        l.scheduled_end = rows[idx].end;
        l.flags = sched.rederiveScheduleFlags(l, rows[idx]);
        l.schedule_corrected_at = nowIso();
        l.schedule_corrected_by_name = rows[idx].edited_by_name;
        dirty = true; logsTouched += 1;
      });
      if (dirty) await db.set('time_logs', logs);
    }

    // WHAT changed, never a client's detail. Times and a licence level are
    // operational facts about a shift, so the before/after is recorded; the
    // client is named by id, as every other row in this log names them.
    await logActivity(actor.id, rows[idx].edited_by_name, 'shift_edited', 'shift', rows[idx].id,
      {
        clientId: rows[idx].client_id, fields: changes, status: rows[idx].status,
        before: { start: before.start, end: before.end, requiredLicenseLevel: before.required_license_level },
        after: { start: rows[idx].start, end: rows[idx].end, requiredLicenseLevel: rows[idx].required_license_level },
        timeLogsUpdated: logsTouched, role: actor.role
      });

    // TELLING THE CAREGIVER IS THE POINT OF MOVING A TIME, AND THAT INCLUDES
    // A SHIFT THAT HAS ALREADY HAPPENED (owner instruction, 2026-09-20).
    //
    // An earlier version emailed only about a shift still ahead of us, on the
    // reasoning that a correction to last week is paperwork. That was wrong,
    // and the reason is payroll: the time log's copy of the schedule moves
    // with the shift, so correcting a past visit changes what that
    // caregiver's timesheet says about a day they already worked. Somebody
    // whose pay record changes has to be told it changed.
    //
    // THE TWO CASES NEED DIFFERENT SENTENCES. "Your shift has moved" is an
    // instruction about where to be, and it is nonsense about last Tuesday —
    // a caregiver reading it would think they had missed something. A past
    // shift says the RECORD was corrected and that their clocked hours are
    // untouched, which is the question they will actually have.
    const timeMoved = changes.includes('start') || changes.includes('end');
    const stillAhead = new Date(rows[idx].start).getTime() > Date.now();
    // THREE CASES, THREE SENTENCES, and picking the wrong one is worse than
    // sending nothing. An `assigned` shift is an OFFER the caregiver has not
    // answered — "your shift has moved" tells them they are committed to work
    // they never agreed to, and they would stop looking for the Accept button.
    // A past shift is a record correction, not an instruction about where to
    // be. Only a confirmed future shift has actually moved.
    const isOffer = rows[idx].status === 'assigned';
    // APPROVING A CAREGIVER'S OWN REQUEST IS A DIFFERENT MESSAGE from the
    // office moving a shift unprompted. They asked for this time, so the news
    // is the ANSWER — and when they asked about an offer, asking was their
    // agreement to work it, so the approval confirms it onto their schedule
    // rather than sending it back round for a second acceptance.
    const approvedRequest = !!(context && context.approvedRequest);
    const willConfirm = !!(context && context.willConfirm);
    const deferNotice = !!(context && context.deferNotice);
    let notified = [];
    // The facts a batch needs to write one accurate sentence later: who holds
    // it, which of the three cases it is, and the times either side. Built
    // whether or not the notice is deferred, so the two paths read the same
    // row rather than one of them re-deriving it.
    const notice = timeMoved ? {
      shiftId: rows[idx].id,
      caregiverId: rows[idx].caregiver_id || null,
      clientId: rows[idx].client_id,
      clientName: rows[idx].client_name,
      status: rows[idx].status,
      isOffer, stillAhead, logsTouched,
      before: { start: before.start, end: before.end },
      after: { start: rows[idx].start, end: rows[idx].end },
      editedByName: rows[idx].edited_by_name
    } : null;
    if (timeMoved && !deferNotice) {
      const when = time.fmtDateTime(rows[idx].start);
      const holder = rows[idx].caregiver_id ? await freshUser(rows[idx].caregiver_id) : null;
      if (holder && holder.email) {
        await queueNotification('shift_time_changed', holder.id, holder.email, holder.name,
          {
            subject: approvedRequest
              ? `Your shift change was approved — ${rows[idx].client_name}`
              : (isOffer
                ? `Shift offer updated — still needs your answer`
                : (stillAhead
                  ? `Shift time changed — ${rows[idx].client_name}`
                  : `Shift record corrected — ${rows[idx].client_name}`)),
            body: approvedRequest
              ? `The office approved your request. Your shift for ${rows[idx].client_name} is now ${when}–${time.fmtTime(rows[idx].end)}; it was previously ${time.fmtDateTime(before.start)}–${time.fmtTime(before.end)}.`
                + (willConfirm
                  ? ' It is confirmed and on your schedule — you do not need to accept it again.'
                  : '')
              : (isOffer
              ? `The offer for ${rows[idx].client_name} has been updated to ${when}–${time.fmtTime(rows[idx].end)}; it was previously ${time.fmtDateTime(before.start)}–${time.fmtTime(before.end)}. It is still an offer — accept it or decline it in the app. You are not scheduled for it until you accept.`
              : (stillAhead
                ? `Your shift for ${rows[idx].client_name} has moved. It now starts ${when} and ends ${time.fmtTime(rows[idx].end)}. The previous time was ${time.fmtDateTime(before.start)}.`
                : `The record of your shift for ${rows[idx].client_name} has been corrected by ${rows[idx].edited_by_name}. It now reads ${when} to ${time.fmtTime(rows[idx].end)}; it previously read ${time.fmtDateTime(before.start)} to ${time.fmtTime(before.end)}.`
                  + (logsTouched
                    ? ' Your timesheet for that visit has been updated to match. The hours you clocked have not changed.'
                    : ' The hours you clocked have not changed.'))),
            ctaUrl: links.shiftFor(),
            ctaLabel: approvedRequest
              ? 'View your schedule'
              : (isOffer ? 'Answer the offer' : (stillAhead ? 'View the shift' : 'View your schedule'))
          },
          { relatedEntityId: `${rows[idx].id}:edited:${rows[idx].edit_count}`, relatedEntityType: 'shift', createdBy: actor.id });
        notified.push(holder.name);
      }
      // THE CLIENT IS TOLD ONLY ABOUT A VISIT STILL TO COME, and only one
      // they were already promised. "Your visit has been rescheduled" is
      // false about a visit that already happened, and a client has nothing
      // to do about a correction to our own timesheet.
      if (stillAhead && ['confirmed', 'in_progress'].includes(rows[idx].status)) {
        const client = await loadClient(rows[idx].client_id);
        const notice = notifier();
        if (client && notice) {
          const out = await notice.caregiverVisitMoved({
            clientId: rows[idx].client_id,
            caregiverName: rows[idx].caregiver_name || null,
            from: time.fmtDateTime(before.start),
            to: when,
            shiftId: rows[idx].id,
            editCount: rows[idx].edit_count,
            actorId: actor.id
          });
          if (out && out.notified) notified.push(client.name);
        }
      }
    }

    return {
      shift: publicShift(rows[idx]),
      changes,
      logsTouched,
      notice,
      message: notified.length
        ? `Shift updated. ${notified.join(' and ')} ${notified.length > 1 ? 'have' : 'has'} been told${stillAhead ? ' the time changed' : ' the record was corrected'}.`
        + (logsTouched ? ` ${logsTouched} time log${logsTouched > 1 ? 's' : ''} moved with it.` : '')
        : (timeMoved
          ? `Shift updated.${logsTouched ? ` ${logsTouched} time log${logsTouched > 1 ? 's' : ''} moved with it.` : ''} Nobody was emailed: no caregiver is on this shift.`
          : 'Shift updated.')
    };
  }

  router.put('/api/scheduling/shifts/:id', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const result = await applyShiftEdit({ shiftId: req.params.id, body: req.body, actor: req.user });
      if (result.error) return res.status(result.error.status).json(result.error.body);
      res.json({
        shift: result.shift,
        changed: result.changes,
        timeLogsUpdated: result.logsTouched,
        message: result.message
      });
    } catch (error) {
      console.error('Shift edit error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/scheduling/shifts/bulk — one standing pattern, many shifts.
  //
  // Owner instruction, 2026-09-20. "Mon, Wed and Fri, 9 to 1, through the end
  // of November" is how home care is actually scheduled, and posting it a row
  // at a time is forty identical form fills.
  //
  // THE TEMPLATE IS ALL-OR-NOTHING; THE OCCURRENCES ARE NOT. A bad client or a
  // bad licence level writes nothing at all — the same rule the single post
  // follows, and the reason a refused post leaves no orphan behind. But one
  // date in forty clashing with a shift the caregiver already holds should not
  // refuse the other thirty-nine: those are reported, skipped, and named.
  router.post('/api/scheduling/shifts/bulk', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const body = req.body || {};
      // Staff shifts go to a named person one at a time (owner, 2026-11-09).
      if (body.staffRole) return res.status(400).json({ error: 'Post staff shifts one at a time, each to the person working it.', code: 'STAFF_SHIFT_NOT_BULK' });
      const expanded = sched.expandRecurrence(body);
      if (!expanded.valid) {
        return res.status(400).json({ error: 'Some details need correcting.', code: 'RECURRENCE_INVALID', errors: expanded.errors });
      }

      // The shift fields are validated ONCE, through the same validateShift the
      // single post uses, against the first occurrence. A second copy of "what
      // a valid shift is" is how the two start accepting different things.
      const first = expanded.occurrences[0];
      const template = { ...body, start: first.start, end: first.end };
      const { valid, errors } = sched.validateShift(template);
      if (!valid) return res.status(400).json({ error: 'Some shift details need correcting.', code: 'SHIFT_INVALID', errors });

      const client = await loadClient(body.clientId);
      if (!client) return res.status(404).json({ error: 'Client not found.', code: 'CLIENT_NOT_FOUND' });

      const bulkOverride = gateScheduling(req, res, client);
      if (bulkOverride === false) return;

      const assignToId = String(body.assignToCaregiverId || '').trim();
      let assignee = null;
      if (assignToId) {
        assignee = await freshUser(assignToId);
        if (!assignee || !isSchedulable(assignee)) {
          return res.status(400).json({ error: 'Pick a caregiver with a license level on file.', code: 'CAREGIVER_INVALID' });
        }
      }

      const required = sched.normalizeLicenseRequirement(body.requiredLicenseLevel);
      const visibility = body.poolVisibility || 'all_eligible';
      const payRate = cg.normalizePayRate(body.payRate);
      const notes = String(body.notes || '').trim().slice(0, 2000);
      const careTier = body.careTier ? String(body.careTier).trim().slice(0, 20) : (client.careTier || null);

      const rows = await readRows('shifts');
      const created = [];
      const skipped = [];

      for (const occ of expanded.occurrences) {
        const row = {
          id: uuidv4(),
          client_id: client.id, client_name: client.name,
          caregiver_id: null, caregiver_name: null,
          start: occ.start, end: occ.end,
          required_license_level: required.level,
          pool_visibility: visibility,
          care_tier: careTier,
          notes,
          pay_rate: payRate,
          status: 'open',
          created_by: req.user.id,
          created_by_name: req.user.name || req.user.email,
          created_at: nowIso(),
          // Every row says which batch made it, so a mistaken bulk post can be
          // found and removed as the one thing it was.
          bulk_batch_id: null,
          claimed_at: null, assigned_at: null, confirmed_at: null,
          started_at: null, completed_at: null, cancelled_at: null, reopened_at: null,
          enrollment_override: bulkOverride
        };

        // Clicking Post twice is the commonest way to get two of everything.
        const dup = sched.findDuplicateShift(rows, client.id, row.start, row.end);
        if (dup) { skipped.push({ date: occ.date, start: occ.start, reason: 'A shift already exists for this client at that time.', code: 'DUPLICATE', shiftId: dup.id }); continue; }

        if (assignee) {
          if (!sched.isEligibleForShift(assignee, row, client)) {
            skipped.push({ date: occ.date, start: occ.start, reason: sched.eligibilityReason(assignee, row, client), code: 'NOT_ELIGIBLE' });
            continue;
          }
          const conflict = sched.findShiftConflict(rows, assignee.id, row);
          if (conflict) {
            skipped.push({ date: occ.date, start: occ.start, reason: `${assignee.name} already holds an overlapping shift.`, code: 'CONFLICT' });
            continue;
          }
          row.status = 'assigned';
          row.assigned_at = nowIso();
          row.caregiver_id = assignee.id;
          row.caregiver_name = assignee.name;
        }

        rows.push(row);
        created.push(row);
      }

      if (created.length === 0) {
        return res.status(409).json({
          error: 'None of those shifts could be posted.', code: 'BULK_NOTHING_POSTED',
          created: [], skipped
        });
      }

      const batchId = uuidv4();
      created.forEach(r => { r.bulk_batch_id = batchId; });
      await db.set('shifts', rows);

      await logActivity(req.user.id, req.user.name || req.user.email, 'shifts_bulk_posted', 'shift', batchId,
        {
          clientId: client.id, count: created.length, skipped: skipped.length,
          from: body.startDate, to: body.endDate, days: body.daysOfWeek,
          assignedTo: assignee ? assignee.id : null, role: req.user.role,
          enrollmentOverride: bulkOverride ? { reason: bulkOverride.reason, enrollmentStatus: bulkOverride.enrollmentStatus } : null
        });

      // ONE email for the batch, not forty. A caregiver assigned eighteen
      // shifts does not need eighteen identical messages, and a mailbox full of
      // them is a mailbox nobody reads.
      if (assignee && assignee.email) {
        await queueNotification('shift_assigned', assignee.id, assignee.email, assignee.name,
          {
            subject: `${created.length} new shift${created.length > 1 ? 's' : ''} offered — ${client.name}`,
            body: `You have been offered ${created.length} shift${created.length > 1 ? 's' : ''} for ${client.name}, starting ${time.fmtDateTime(created[0].start)}. Accept or decline each one in your schedule.`,
            ctaUrl: links.shiftFor(), ctaLabel: 'View the shifts'
          },
          { relatedEntityId: batchId, relatedEntityType: 'shift', createdBy: req.user.id });
      }

      res.json({
        batchId,
        created: created.map(publicShift),
        skipped,
        message: `${created.length} shift${created.length > 1 ? 's' : ''} posted${assignee ? ` to ${assignee.name}` : ' to the open pool'}.` +
          (skipped.length ? ` ${skipped.length} skipped — see the list.` : '')
      });
    } catch (error) {
      console.error('Bulk shift post error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/scheduling/shifts/bulk-remove — take several shifts off the board
  // in one go, with a reason.
  //
  // REMOVING IS TWO DIFFERENT ACTS and the route does not make the caller guess
  // which. A shift somebody claimed, accepted, worked or was promised is
  // CANCELLED: it leaves its tombstone and its reason, because care that was
  // promised and called off is a fact. A shift still sitting open that nobody
  // ever held is a typo — most often one row of a bulk post aimed at the wrong
  // week — and it is DELETED, because forty tombstones for a mistake nobody
  // saw buries the cancellations that matter. The whole row is written to the
  // activity log first, so a delete is still recoverable from the record.
  router.post('/api/scheduling/shifts/bulk-remove', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const body = req.body || {};
      const reason = String(body.reason || '').trim();
      if (!reason) return res.status(400).json({ error: 'Say why these shifts are being removed.', code: 'CANCEL_REASON_REQUIRED' });

      const ids = Array.isArray(body.shiftIds) ? body.shiftIds.map(v => String(v)).filter(Boolean) : [];
      if (ids.length === 0) return res.status(400).json({ error: 'Pick at least one shift.', code: 'NO_SHIFTS_SELECTED' });
      if (ids.length > sched.MAX_BULK_OCCURRENCES) {
        return res.status(400).json({
          error: `Remove at most ${sched.MAX_BULK_OCCURRENCES} shifts at a time.`, code: 'TOO_MANY_SHIFTS'
        });
      }

      const rows = await readRows('shifts');
      const timeLogs = await readRows('time_logs');
      const cancelled = [];
      const deleted = [];
      const refused = [];
      const removeIds = new Set();
      const endedInProgress = [];

      for (const id of ids) {
        const row = rows.find(r => r && r.id === id);
        if (!row) { refused.push({ shiftId: id, reason: 'Shift not found.', code: 'SHIFT_NOT_FOUND' }); continue; }

        if (sched.isNeverHeld(row, timeLogs)) {
          removeIds.add(row.id);
          deleted.push({ shiftId: row.id, start: row.start, end: row.end, clientName: row.client_name });
          await logActivity(req.user.id, req.user.name || req.user.email, 'shift_deleted', 'shift', row.id,
            { clientId: row.client_id, reason, role: req.user.role, row });
          continue;
        }

        if (!sched.canTransitionShift(row.status, 'cancelled')) {
          // The state machine's own wording, not a second sentence written
          // here: "that shift is finished" and "it is under way" are different
          // facts and the person reading the list has to be able to tell them
          // apart.
          const refusal = sched.transitionRefusal(row.status, 'cancelled');
          refused.push({
            shiftId: row.id, start: row.start, clientName: row.client_name,
            reason: (refusal && refusal.message) || `A ${row.status} shift cannot be cancelled.`,
            code: (refusal && refusal.code) || 'SHIFT_TRANSITION_INVALID', status: row.status
          });
          continue;
        }

        // A shift under way is cancellable now (owner request, 2026-10-22) and
        // its open clock has to be stopped in the same act — see
        // `endOfficeVisit`. Read before the status is overwritten.
        const wasInProgress = row.status === 'in_progress';

        row.status = 'cancelled';
        row.cancelled_at = nowIso();
        row.cancel_reason = reason.slice(0, 1000);

        let endedLog = null;
        if (wasInProgress) endedLog = await endOfficeVisit({ shift: row, reason, actor: req.user });

        cancelled.push({
          shiftId: row.id, start: row.start, end: row.end, clientName: row.client_name,
          caregiverName: row.caregiver_name,
          endedInProgress: wasInProgress,
          hoursKept: endedLog ? sched.minutesToHours(endedLog.total_minutes) : null
        });
        if (wasInProgress) endedInProgress.push(row.id);
        await logActivity(req.user.id, req.user.name || req.user.email, 'shift_cancelled', 'shift', row.id,
          { clientId: row.client_id, reason, bulk: true, role: req.user.role, endedInProgress: wasInProgress });
      }

      if (cancelled.length === 0 && deleted.length === 0) {
        return res.status(409).json({ error: 'Nothing was removed.', code: 'BULK_NOTHING_REMOVED', cancelled: [], deleted: [], refused });
      }

      const kept = rows.filter(r => !removeIds.has(r.id));
      await db.set('shifts', kept);

      // A caregiver who was holding one of these needs to know, and they need
      // ONE message rather than one per shift. A deleted row had nobody on it
      // by definition, so nothing is sent for those.
      // A visit the office ENDED under way gets its own message instead, because
      // "your clock has been stopped and your hours are kept" is a different
      // thing to say from "these shifts are off your schedule", and the person
      // is standing in the client's home right now.
      for (const shiftId of endedInProgress) {
        const row = rows.find(r => r.id === shiftId);
        if (!row) continue;
        const logs = await readRows('time_logs');
        const log = logs.find(l => l && String(l.shift_id) === String(shiftId) && l.ended_by_office) || null;
        await notifyOfficeEnded(row, log, reason, req.user);
      }

      const byCaregiver = new Map();
      cancelled.forEach(c => {
        const row = rows.find(r => r.id === c.shiftId);
        if (row && row.caregiver_id && !endedInProgress.includes(row.id)) {
          if (!byCaregiver.has(row.caregiver_id)) byCaregiver.set(row.caregiver_id, []);
          byCaregiver.get(row.caregiver_id).push(row);
        }
      });
      for (const [caregiverId, list] of byCaregiver) {
        const holder = await freshUser(caregiverId);
        if (!holder || !holder.email) continue;
        await queueNotification('shift_cancelled', holder.id, holder.email, holder.name,
          {
            subject: `${list.length} shift${list.length > 1 ? 's' : ''} cancelled — ${list[0].client_name}`,
            body: `${list.length} of your shifts for ${list[0].client_name} ${list.length > 1 ? 'have' : 'has'} been cancelled, starting with ${time.fmtDateTime(list[0].start)}. Reason: ${reason}`,
            ctaUrl: links.shiftFor(), ctaLabel: 'View your schedule'
          },
          { relatedEntityId: `${list[0].id}:bulk-cancelled`, relatedEntityType: 'shift', createdBy: req.user.id });
      }

      res.json({
        cancelled, deleted, refused,
        message: [
          cancelled.length ? `${cancelled.length} cancelled` : '',
          endedInProgress.length ? `${endedInProgress.length} ended while under way (caregivers clocked out and told)` : '',
          deleted.length ? `${deleted.length} removed (never claimed by anyone)` : '',
          refused.length ? `${refused.length} left alone` : ''
        ].filter(Boolean).join(', ') + '.'
      });
    } catch (error) {
      console.error('Bulk shift remove error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/scheduling/shifts/bulk-edit — correct several shifts at once.
  //
  // Owner-directed, 2026-10-05. Bulk removal has existed since PR #104; what
  // was missing is the gentler half, so fixing forty rows of a mistaken bulk
  // post meant opening forty editors. "These all move to 10 to 2" and "these
  // are all CNA now" are one decision, and they should be one action.
  //
  // ⚠️ ONE WRITER FOR A SHIFT'S TIME, so this route writes nothing itself: it
  // loops `applyShiftEdit`, the same editor a hand-typed correction and an
  // approved change request both come through. Restating any of its guards
  // here — the holder's eligibility, the overlap check, the time log following
  // the shift, the derived flags being re-derived — is how the board and the
  // timesheet start disagreeing about one visit, which is the failure this
  // repo keeps paying for. Build-enforced.
  //
  // ⚠️ SEQUENTIALLY, never in parallel. `applyShiftEdit` read-modify-writes
  // the whole `shifts` blob, so concurrent calls would each read the list
  // before the others wrote and the last one would silently drop the rest —
  // the same reason the OpenEMR document backfill files one at a time.
  //
  // THE SPEC IS ALL-OR-NOTHING; THE SHIFTS ARE NOT. A malformed licence level
  // writes nothing at all, because it is a mistake in the instruction itself.
  // But one shift of forty clashing with something the holder already has must
  // not refuse the other thirty-nine: that one is reported with the editor's
  // own reason and the rest go through. The rule bulk posting settled.
  router.post('/api/scheduling/shifts/bulk-edit', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const body = req.body || {};

      const ids = Array.isArray(body.shiftIds) ? body.shiftIds.map(v => String(v)).filter(Boolean) : [];
      if (ids.length === 0) return res.status(400).json({ error: 'Pick at least one shift.', code: 'NO_SHIFTS_SELECTED' });
      if (ids.length > sched.MAX_BULK_OCCURRENCES) {
        return res.status(400).json({
          error: `Edit at most ${sched.MAX_BULK_OCCURRENCES} shifts at a time.`, code: 'TOO_MANY_SHIFTS'
        });
      }

      // The instruction is checked ONCE, before a single shift is touched.
      const spec = body.edit && typeof body.edit === 'object' ? body.edit : {};
      const check = sched.validateBulkEdit(spec);
      if (!check.valid) {
        return res.status(400).json({ error: 'Some of those changes need correcting.', code: 'BULK_EDIT_INVALID', errors: check.errors });
      }

      const updated = [];
      const unchanged = [];
      const refused = [];
      const notices = [];

      for (const id of ids) {
        const rows = await readRows('shifts');
        const row = rows.find(r => r && r.id === id);
        if (!row) { refused.push({ shiftId: id, reason: 'Shift not found.', code: 'SHIFT_NOT_FOUND' }); continue; }

        // Each shift's own body: the time of day resolved against ITS date, in
        // Georgia. A shift the batch would not actually change contributes an
        // empty body, which the editor answers as "Nothing changed."
        const editBody = sched.buildBulkEditBody(row, spec);
        const result = await applyShiftEdit({
          shiftId: id, body: editBody, actor: req.user, context: { deferNotice: true }
        });

        if (result.error) {
          const errBody = result.error.body || {};
          refused.push({
            shiftId: id, start: row.start, clientName: row.client_name, status: row.status,
            reason: errBody.error || 'That shift could not be edited.',
            code: errBody.code || 'SHIFT_EDIT_REFUSED',
            // The editor's own hint, where it has one — "cancel the shift, or
            // release the caregiver first" is the next step, and dropping it
            // leaves somebody with a refusal and nothing to do about it.
            hint: errBody.hint || null
          });
          continue;
        }
        if (!result.changes || result.changes.length === 0) {
          unchanged.push({ shiftId: id, start: row.start, clientName: row.client_name });
          continue;
        }
        updated.push({
          shiftId: id, start: result.shift.start, end: result.shift.end,
          clientName: row.client_name, changed: result.changes, timeLogsUpdated: result.logsTouched
        });
        if (result.notice) notices.push(result.notice);
      }

      if (updated.length === 0) {
        return res.status(409).json({
          error: 'Nothing was changed.', code: 'BULK_EDIT_NOTHING_CHANGED', updated: [], unchanged, refused
        });
      }

      // ONE EMAIL PER PERSON PER CASE, not one per shift.
      //
      // THE THREE CASES MUST NOT BE FLATTENED, and that is why this groups by
      // case rather than just by caregiver. "4 of your shifts have moved" is an
      // instruction about where to be; said over a batch that included last
      // Tuesday it tells somebody they missed a visit, and said over an OFFER
      // it tells them they are committed to work they never accepted. The
      // single-shift editor already draws those three lines and the batch
      // keeps them: a caregiver with a mixed selection gets two short emails
      // rather than one wrong one.
      const caseOf = (n) => (n.isOffer ? 'offer' : (n.stillAhead ? 'moved' : 'corrected'));
      const holderGroups = new Map();
      notices.forEach(n => {
        if (!n.caregiverId) return;
        const key = `${n.caregiverId}:${caseOf(n)}`;
        if (!holderGroups.has(key)) holderGroups.set(key, { caregiverId: n.caregiverId, kind: caseOf(n), items: [] });
        holderGroups.get(key).items.push(n);
      });

      let emailed = 0;
      for (const [, group] of holderGroups) {
        const holder = await freshUser(group.caregiverId);
        if (!holder || !holder.email) continue;
        const list = group.items.slice().sort((a, b) => String(a.after.start).localeCompare(String(b.after.start)));
        const n = list.length;
        const many = n > 1;
        const first = list[0];
        const who = first.clientName;
        // Every shift in one group belongs to one case, so one sentence is
        // accurate for all of them. The FIRST time is named because a list of
        // forty is unreadable in an email and the schedule is the real answer.
        const copy = group.kind === 'offer'
          ? {
            subject: `${n} shift offer${many ? 's' : ''} updated — still need${many ? '' : 's'} your answer`,
            body: `${n} shift offer${many ? 's' : ''} for ${who} ${many ? 'have' : 'has'} been updated, starting with ${time.fmtDateTime(first.after.start)}–${time.fmtTime(first.after.end)}. ${many ? 'They are' : 'It is'} still ${many ? 'offers' : 'an offer'} — accept or decline in the app. You are not scheduled until you accept.`,
            cta: 'Answer the offers'
          }
          : group.kind === 'moved'
            ? {
              subject: `${n} shift${many ? 's' : ''} rescheduled — ${who}`,
              body: `${n} of your shifts for ${who} ${many ? 'have' : 'has'} been rescheduled, starting with ${time.fmtDateTime(first.after.start)}–${time.fmtTime(first.after.end)}. Open your schedule for the full list.`,
              cta: 'View your schedule'
            }
            : {
              // A PAST SHIFT IS A RECORD CORRECTION, and the question the
              // caregiver will actually have is about their pay.
              subject: `${n} shift record${many ? 's' : ''} corrected — ${who}`,
              body: `${n} of your past shift${many ? 's' : ''} for ${who} ${many ? 'have' : 'has'} been corrected by ${first.editedByName}, starting with ${time.fmtDateTime(first.after.start)}. Your timesheet has been updated to match. The hours you clocked have not changed.`,
              cta: 'View your schedule'
            };
        await queueNotification('shift_time_changed', holder.id, holder.email, holder.name,
          { subject: copy.subject, body: copy.body, ctaUrl: links.shiftFor(), ctaLabel: copy.cta },
          { relatedEntityId: `${first.shiftId}:bulk-edited:${n}`, relatedEntityType: 'shift', createdBy: req.user.id });
        emailed += 1;
      }

      // THE CLIENT HEARS ONLY ABOUT VISITS STILL TO COME that they were already
      // promised. "Your visit has been rescheduled" is false about one that has
      // already happened, and a client has nothing to do about a correction to
      // our own timesheet.
      const clientGroups = new Map();
      notices.forEach(n => {
        if (!n.stillAhead || !['confirmed', 'in_progress'].includes(n.status)) return;
        if (!clientGroups.has(n.clientId)) clientGroups.set(n.clientId, []);
        clientGroups.get(n.clientId).push(n);
      });
      for (const [clientId, list] of clientGroups) {
        const client = await loadClient(clientId);
        if (!client || !client.email) continue;
        const sorted = list.slice().sort((a, b) => String(a.after.start).localeCompare(String(b.after.start)));
        const n = sorted.length;
        await queueNotification('shift_time_changed_client', client.id, client.email, client.name,
          {
            subject: n > 1 ? 'Your caregiver visits have been rescheduled' : 'Your caregiver visit has been rescheduled',
            body: `${n} of your upcoming caregiver visit${n > 1 ? 's have' : ' has'} moved, starting with ${time.fmtDateTime(sorted[0].after.start)}. Your portal has the full schedule.`,
            ctaUrl: links.PATHS.PORTAL, ctaLabel: 'Open your portal'
          },
          { relatedEntityId: `${sorted[0].shiftId}:bulk-edited-client:${n}`, relatedEntityType: 'shift', createdBy: req.user.id });
        emailed += 1;
      }

      await logActivity(req.user.id, req.user.name || req.user.email, 'shifts_bulk_edited', 'shift', updated[0].shiftId,
        {
          fields: check.fields, shiftCount: updated.length, unchanged: unchanged.length,
          refused: refused.length, notified: emailed, role: req.user.role
        });

      res.json({
        updated, unchanged, refused, notified: emailed,
        message: [
          `${updated.length} shift${updated.length === 1 ? '' : 's'} updated`,
          unchanged.length ? `${unchanged.length} already read that way` : '',
          refused.length ? `${refused.length} left alone` : '',
          emailed ? `${emailed} notice${emailed === 1 ? '' : 's'} sent` : ''
        ].filter(Boolean).join(', ') + '.'
      });
    } catch (error) {
      console.error('Bulk shift edit error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/shifts — the master calendar for admin; for a caregiver,
  // ONLY their own shifts. A caregiver cannot read another caregiver's shifts.
  router.get('/api/scheduling/shifts', authenticateToken, async (req, res) => {
    try {
      if (!isScheduleManager(req.user) && !isShiftWorker(req.user) && !isW2Staff(req.user)) {
        return res.status(403).json({ error: 'Caregiver or clinical access required.', code: 'SCHEDULING_STAFF_ONLY' });
      }
      const rows = await readRows('shifts');
      // A caregiver (or W-2 staff member) never sees a cancelled shift (owner,
      // 2026-11-27). Their calendar shows confirmed, completed and open work;
      // a cancelled row is office history, and it stays on the board for the
      // office. Their hours are unaffected: time logs are their own read.
      // `mine=1` (owner, 2026-12-03): a personal calendar (My GFC, the
      // caregiver app, the clinician's own schedule) asks for the signed-in
      // person's own shifts even when that person manages the board. Without
      // it an admin's My Schedule showed every caregiver's shifts.
      const ownOnly = String(req.query.mine || '') === '1';
      const asBoard = isScheduleManager(req.user) && !ownOnly;
      let mine = asBoard ? rows
        : rows.filter(r => r && r.caregiver_id === req.user.id && r.status !== 'cancelled');
      if (req.query.status) mine = mine.filter(r => r.status === String(req.query.status));
      if (req.query.from) mine = mine.filter(r => String(r.start) >= String(req.query.from));
      if (req.query.to) mine = mine.filter(r => String(r.start) <= String(req.query.to));
      if (asBoard && req.query.clientId) mine = mine.filter(r => r.client_id === String(req.query.clientId));
      mine = mine.slice().sort((a, b) => String(a.start).localeCompare(String(b.start)));

      // Whether the visit log is already filed is a fact the clock-out gate
      // reads, so the schedule reads it too rather than showing a Clock out
      // button that the server is going to refuse. Observed, never assumed:
      // an in-progress shift with no log says so, and a shift that is not
      // running carries null rather than a guess.
      const filedLogs = await readRows('caregiver_visit_logs');
      // Same rule for the change request: the SERVER says whether this shift
      // can be asked about right now, and why not when it cannot. The screen
      // renders that answer instead of computing its own — a button that is
      // going to answer 409 is worse than no button, and a caregiver told
      // "too late" needs the office number, not a disabled control.
      const changeRequests = await readRows('shift_change_requests');
      // Capped at 500. A caregiver's calendar needs their newest shifts and
      // everything ahead, so their cap drops the OLDEST rows; the office board
      // keeps its existing order.
      const capped = asBoard ? mine.slice(0, 500) : mine.slice(-500);
      const page = capped.map((r) => {
        const out = publicShift(r);
        out.visitLogFiled = sched.isStaffShift(r) ? null : r.status === 'in_progress'
          ? filedLogs.some(v => v && String(v.shift_id) === String(r.id) &&
              String(v.caregiver_id) === String(r.caregiver_id) &&
              String(v.client_id) === String(r.client_id))
          : null;
        const askable = sched.canRequestShiftChange(r);
        out.changeRequestable = askable.ok;
        // The office number rides IN the reason for the one refusal a caregiver
        // can act on today, so the screen has a single string to print and
        // cannot show a different number from the one the consents carry.
        out.changeRequestBlockedReason = askable.ok ? null
          : (askable.code === 'CHANGE_REQUEST_TOO_LATE' && ORG.phone
            ? `${askable.message} ${ORG.phone}`
            : askable.message);
        out.changeRequestBlockedCode = askable.ok ? null : askable.code;
        // Which kinds this shift takes, served rather than restated in the
        // page — an offer takes a time change only, and a form offering
        // "I cannot work this" on an offer would be refused at the API.
        out.changeRequestKinds = askable.ok ? sched.kindsFor(r.status) : [];
        // The office's own record of a hand-set status. Office-only.
        if (asBoard) out.statusOverrides = r.status_overrides || [];
        const open = sched.findOpenChangeRequest(changeRequests, r.id);
        out.openChangeRequest = open
          ? { id: open.id, kind: open.kind, status: open.status, requestedAt: open.requested_at }
          : null;
        return out;
      });
      res.json({ shifts: page });
    } catch (error) {
      console.error('Shift list error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/my-upcoming-shifts — a client sees their OWN assigned
  // care only, never another client's, never the caregiver's other patients,
  // and never the staffing/ops detail (notes, cancel reasons, who posted it)
  // publicShift() carries for staff. A family login sees the same, scoped to
  // the client they are linked to. Locked-in schedule only: 'confirmed' and
  // 'in_progress' — a claim or an admin assignment the caregiver has not yet
  // accepted is not shown, so a client is never told about a visit that could
  // still fall through before anyone confirms it.
  router.get('/api/scheduling/my-upcoming-shifts', authenticateToken, async (req, res) => {
    try {
      let clientId = null;
      if (req.user.role === ROLES.CLIENT) clientId = req.user.id;
      else if (req.user.role === ROLES.FAMILY) clientId = req.user.familyOfClientId;
      else return res.status(403).json({ error: 'Only a client or their family can view this schedule.', code: 'SCHEDULE_READ_DENIED' });
      if (!clientId) return res.json({ shifts: [] });

      const rows = await readRows('shifts');
      const now = nowIso();
      const upcoming = rows
        .filter(r => r && r.client_id === clientId)
        .filter(r => r.status === 'confirmed' || r.status === 'in_progress')
        .filter(r => String(r.end) >= now)
        .sort((a, b) => String(a.start).localeCompare(String(b.start)))
        .slice(0, 50)
        .map(r => ({
          id: r.id,
          caregiverName: r.caregiver_name,
          start: r.start,
          end: r.end,
          status: r.status
        }));
      res.json({ shifts: upcoming });
    } catch (error) {
      console.error('Client upcoming-shifts error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/shifts/open — the whole open board (owner rule,
  // 2026-09-13). Every caregiver sees every open shift; one their licence does
  // not cover comes back with `claimable: false` and the REASON, and the UI
  // greys it out. Care-team-restricted shifts are still absent — see
  // sched.shiftVisibility() for why those two gates differ.
  //
  // Returning the reason matters as much as returning the row: "you need a CNA
  // sign-off for this" is a thing a caregiver can act on; a greyed row with no
  // explanation is just a locked door. The claim route re-checks
  // isEligibleForShift() independently, so a row shown here is never a row that
  // can be taken here.
  router.get('/api/scheduling/shifts/open', authenticateToken, requireSchedulable, async (req, res) => {
    try {
      const me = await freshUser(req.user.id);
      const users = await getUsers();
      const clientsById = new Map(users.filter(u => u.role === ROLES.CLIENT).map(u => [u.id, u]));
      const rows = await readRows('shifts');
      const open = rows
        .filter(r => r && r.status === 'open')
        .map(r => ({ row: r, vis: sched.shiftVisibility(me, r, clientsById.get(r.client_id)) }))
        .filter(x => x.vis.visible)
        .sort((a, b) => String(a.row.start).localeCompare(String(b.row.start)));
      res.json({
        shifts: open.slice(0, 200).map(x => ({
          ...publicShift(x.row),
          claimable: x.vis.claimable,
          ineligibleReason: x.vis.reason
        }))
      });
    } catch (error) {
      console.error('Open pool error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // Shared by every lifecycle route. Loads the shift, checks the transition is
  // legal, and REFUSES with a specific code rather than coercing.
  const moveShift = async ({ shiftId, to, actor, guard }) => {
    const rows = await readRows('shifts');
    const idx = rows.findIndex(r => r && r.id === shiftId);
    if (idx === -1) return { error: { status: 404, body: { error: 'Shift not found.', code: 'SHIFT_NOT_FOUND' } } };
    const shift = rows[idx];

    if (guard) {
      const refusal = await guard(shift);
      if (refusal) return { error: refusal };
    }

    const refusal = sched.transitionRefusal(shift.status, to);
    if (refusal) {
      return { error: { status: 409, body: { ...refusal, from: shift.status, to } } };
    }

    shift.status = to;
    const stamp = sched.SHIFT_STATUS_TIMESTAMP[to];
    if (stamp) shift[stamp] = nowIso();
    rows[idx] = shift;
    await db.set('shifts', rows);
    await logActivity(actor.id, actor.name || actor.email, `shift_${to}`, 'shift', shift.id,
      { role: actor.role, clientId: shift.client_id, caregiverId: shift.caregiver_id, from: refusal ? null : to });
    return { shift, rows };
  };

  // --- Pathway A: caregiver claims. A CLAIM DOES NOT CONFIRM THE SHIFT. ---
  router.post('/api/scheduling/shifts/:id/claim', authenticateToken, requireSchedulable, async (req, res) => {
    try {
      const me = await freshUser(req.user.id);
      const shiftsAll = await readRows('shifts');
      const target = shiftsAll.find(r => r && r.id === req.params.id);
      if (!target) return res.status(404).json({ error: 'Shift not found.', code: 'SHIFT_NOT_FOUND' });

      const client = await loadClient(target.client_id);
      if (!sched.isEligibleForShift(me, target, client)) {
        return res.status(403).json({
          error: 'That shift is not open to you.', code: 'SHIFT_NOT_ELIGIBLE',
          reason: sched.eligibilityReason(me, target, client)
        });
      }
      // Cleared to work? A caregiver cannot override their own clearance, so
      // this is a plain refusal that names what is outstanding and who each
      // item is waiting on.
      const cleared = await checkCaregiverCleared(me, req);
      if (!cleared.ok) {
        return res.status(cleared.status).json({
          error: cleared.code === 'CAREGIVER_NOT_CLEARED'
            ? 'You are not cleared to work yet. Finish the items on your onboarding checklist and we will get you scheduled.'
            : cleared.message,
          code: cleared.code,
          outstanding: cleared.outstanding || []
        });
      }

      const conflict = sched.findShiftConflict(shiftsAll, me.id, target);
      if (conflict) {
        return res.status(409).json({
          error: 'You already hold a shift that overlaps this one.', code: 'SHIFT_CONFLICT',
          conflict: { id: conflict.id, start: conflict.start, end: conflict.end, clientName: conflict.client_name }
        });
      }

      const result = await moveShift({ shiftId: req.params.id, to: 'claimed', actor: req.user });
      if (result.error) return res.status(result.error.status).json(result.error.body);

      const rows = result.rows;
      const idx = rows.findIndex(r => r.id === req.params.id);
      rows[idx].caregiver_id = me.id;
      rows[idx].caregiver_name = me.name;
      await db.set('shifts', rows);

      // Admin decides. The caregiver is told plainly that it is not yet theirs.
      for (const admin of (await getUsers()).filter(u => u.role === ROLES.ADMIN && u.email)) {
        await queueNotification('shift_claimed', admin.id, admin.email, admin.name,
          {
            subject: `Shift claim awaiting approval — ${rows[idx].client_name}`,
            body: `${me.name} claimed the ${time.fmtDateTime(rows[idx].start)} shift for ${rows[idx].client_name}. Approve or decline it in Scheduling.`,
            ctaUrl: links.PATHS.SCHEDULING, ctaLabel: 'Open scheduling'
          },
          { relatedEntityId: rows[idx].id, relatedEntityType: 'shift', createdBy: me.id });
      }

      res.json({
        shift: publicShift(rows[idx]),
        message: 'Claim submitted. An administrator approves it before the shift is yours.'
      });
    } catch (error) {
      console.error('Shift claim error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // Admin approves a claim → confirmed. Both parties notified.
  router.post('/api/scheduling/shifts/:id/approve', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const result = await moveShift({
        shiftId: req.params.id, to: 'confirmed', actor: req.user,
        guard: (shift) => shift.status !== 'claimed'
          ? { status: 409, body: { error: 'Only a claimed shift is approved. Use assign for a direct booking.', code: 'SHIFT_NOT_CLAIMED', from: shift.status } }
          : null
      });
      if (result.error) return res.status(result.error.status).json(result.error.body);
      await notifyConfirmed(result.shift, req.user);
      res.json({ shift: publicShift(result.shift) });
    } catch (error) {
      console.error('Shift approve error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // Admin declines a claim → back to the open pool, caregiver cleared.
  router.post('/api/scheduling/shifts/:id/decline-claim', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const result = await moveShift({
        shiftId: req.params.id, to: 'open', actor: req.user,
        guard: (shift) => shift.status !== 'claimed'
          ? { status: 409, body: { error: 'That shift is not awaiting a claim decision.', code: 'SHIFT_NOT_CLAIMED', from: shift.status } }
          : null
      });
      if (result.error) return res.status(result.error.status).json(result.error.body);
      // Captured BEFORE the release: releaseCaregiver clears the person, so
      // reading it afterwards would leave nobody to tell.
      const claimant = result.shift && result.shift.caregiver_id;
      const declineReason = String((req.body || {}).reason || '').trim();
      await releaseCaregiver(result.rows, req.params.id, declineReason);
      // They put their hand up for work and heard nothing back (audit, 2026-11-09).
      try {
        const notice = notifier();
        if (notice && claimant) {
          const who = (await getUsers()).find(u => u && u.id === claimant);
          if (who) {
            await notice.shiftClaimDeclined({
              user: who, when: time.fmtDateTime(result.shift.start),
              clientName: result.shift.client_name || null, reason: declineReason,
              ctaUrl: links.shiftFor(), actorId: req.user.id, shiftId: req.params.id
            });
          }
        }
      } catch (e) { console.error('[SHIFT] claim-declined notice failed (non-fatal):', e.message); }
      res.json({ shift: publicShift((await readRows('shifts')).find(r => r.id === req.params.id)) });
    } catch (error) {
      console.error('Shift decline-claim error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // --- Pathway B: admin assigns directly; the caregiver accepts or declines ---
  router.post('/api/scheduling/shifts/:id/assign', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const caregiverId = String((req.body || {}).caregiverId || '');
      const caregiver = await freshUser(caregiverId);
      const shiftsAll = await readRows('shifts');
      const target = shiftsAll.find(r => r && r.id === req.params.id);
      if (!target) return res.status(404).json({ error: 'Shift not found.', code: 'SHIFT_NOT_FOUND' });
      const staffShift = sched.isStaffShift(target);
      if (staffShift) {
        const why = staffShiftRefusal(caregiver, target);
        if (why) return res.status(400).json({ error: why, code: 'STAFF_SHIFT_WRONG_PERSON' });
      } else if (!caregiver || !isSchedulable(caregiver)) {
        return res.status(400).json({ error: 'Pick a caregiver with a license level on file.', code: 'CAREGIVER_INVALID' });
      }

      const client = target.client_id ? await loadClient(target.client_id) : null;
      if (!staffShift && !sched.isEligibleForShift(caregiver, target, client)) {
        return res.status(409).json({
          error: `${caregiver.name} cannot take that shift.`, code: 'SHIFT_NOT_ELIGIBLE',
          reason: sched.eligibilityReason(caregiver, target, client)
        });
      }
      // Cleared to work? An admin MAY go ahead anyway, with a reason, and the
      // reason plus the state it overrode are stamped on the shift — frozen,
      // because recomputing it later would erase the override the moment the
      // missing document was accepted. (The caregiver welcome packet; staff
      // are cleared through their own onboarding.)
      const cleared = staffShift ? { ok: true } : await checkCaregiverCleared(caregiver, req);
      if (!cleared.ok) {
        return res.status(cleared.status).json({
          error: cleared.message, code: cleared.code,
          outstanding: cleared.outstanding || [],
          overridable: cleared.overridable
        });
      }

      const conflict = sched.findShiftConflict(shiftsAll, caregiver.id, target);
      if (conflict) {
        return res.status(409).json({
          error: `${caregiver.name} already holds an overlapping shift.`, code: 'SHIFT_CONFLICT',
          conflict: { id: conflict.id, start: conflict.start, end: conflict.end, clientName: conflict.client_name }
        });
      }

      const result = await moveShift({ shiftId: req.params.id, to: 'assigned', actor: req.user });
      if (result.error) return res.status(result.error.status).json(result.error.body);

      const rows = result.rows;
      const idx = rows.findIndex(r => r.id === req.params.id);
      rows[idx].caregiver_id = caregiver.id;
      rows[idx].caregiver_name = caregiver.name;
      if (cleared.override) rows[idx].clearance_override = cleared.override;
      await db.set('shifts', rows);

      if (caregiver.email) {
        await queueNotification('shift_assigned', caregiver.id, caregiver.email, caregiver.name,
          {
            subject: `New shift offered — ${shiftWhat(rows[idx])}`,
            body: `You have been offered the ${time.fmtDateTime(rows[idx].start)} ${rows[idx].client_name ? `shift for ${rows[idx].client_name}` : shiftWhat(rows[idx])}. Accept or decline it in your schedule.`,
            ctaUrl: links.shiftFor(), ctaLabel: 'View the shift'
          },
          { relatedEntityId: rows[idx].id, relatedEntityType: 'shift', createdBy: req.user.id });
      }

      res.json({ shift: publicShift(rows[idx]) });
    } catch (error) {
      console.error('Shift assign error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // Caregiver accepts an assignment → confirmed.
  router.post('/api/scheduling/shifts/:id/accept', authenticateToken, requireShiftWorker, async (req, res) => {
    try {
      const result = await moveShift({
        shiftId: req.params.id, to: 'confirmed', actor: req.user,
        guard: (shift) => {
          if (shift.caregiver_id !== req.user.id) {
            return { status: 403, body: { error: 'That shift is not yours.', code: 'SHIFT_NOT_YOURS' } };
          }
          if (shift.status !== 'assigned') {
            return { status: 409, body: { error: 'That shift is not awaiting your acceptance.', code: 'SHIFT_NOT_ASSIGNED', from: shift.status } };
          }
          return null;
        }
      });
      if (result.error) return res.status(result.error.status).json(result.error.body);
      await notifyConfirmed(result.shift, req.user);
      res.json({ shift: publicShift(result.shift) });
    } catch (error) {
      console.error('Shift accept error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // Caregiver declines an assignment → the shift RETURNS TO THE OPEN POOL.
  router.post('/api/scheduling/shifts/:id/decline', authenticateToken, requireShiftWorker, async (req, res) => {
    try {
      const result = await moveShift({
        shiftId: req.params.id, to: 'open', actor: req.user,
        guard: (shift) => {
          if (shift.caregiver_id !== req.user.id) {
            return { status: 403, body: { error: 'That shift is not yours.', code: 'SHIFT_NOT_YOURS' } };
          }
          if (shift.status !== 'assigned') {
            return { status: 409, body: { error: 'Only an offered shift can be declined.', code: 'SHIFT_NOT_ASSIGNED', from: shift.status } };
          }
          return null;
        }
      });
      if (result.error) return res.status(result.error.status).json(result.error.body);
      await releaseCaregiver(result.rows, req.params.id, String((req.body || {}).reason || '').trim());

      for (const admin of (await getUsers()).filter(u => u.role === ROLES.ADMIN && u.email)) {
        await queueNotification('shift_declined', admin.id, admin.email, admin.name,
          {
            subject: sched.isStaffShift(result.shift) ? `Shift declined — assign someone else` : `Shift declined — back in the open pool`,
            body: sched.isStaffShift(result.shift)
              ? `${req.user.name} declined the ${time.fmtDateTime(result.shift.start)} ${shiftWhat(result.shift)}. Assign another ${sched.staffRoleLabel(sched.staffRoleOf(result.shift))}.`
              : `${req.user.name} declined the ${time.fmtDateTime(result.shift.start)} shift for ${result.shift.client_name}. It is open again.`,
            ctaUrl: links.PATHS.SCHEDULING, ctaLabel: 'Open scheduling'
          },
          { relatedEntityId: `${result.shift.id}:declined`, relatedEntityType: 'shift', createdBy: req.user.id });
      }

      res.json({ shift: publicShift((await readRows('shifts')).find(r => r.id === req.params.id)) });
    } catch (error) {
      console.error('Shift decline error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ---- The office ends a visit that is under way ---------------------------
  // Owner request, 2026-10-22: admin and manager need to be able to take an
  // in-progress shift off the board, not only adjust its time.
  //
  // ⚠️ STOPPING THE CLOCK IS THE WHOLE CORRECTNESS OF IT, not a tidy-up after.
  // Clock-out requires `status === 'in_progress'`, so cancelling the shift
  // WITHOUT closing its time log leaves the caregiver clocked in on a cancelled
  // shift with no way out: the route refuses them for ever, the log never gets
  // a `total_minutes`, and the hours they actually worked never reach payroll.
  // So the cancel and the clock-out are one act, through ONE writer, called by
  // the single cancel and the bulk remove alike — two copies of this rule is
  // how one door starts losing hours the other keeps.
  //
  // THE VISIT-LOG GATE DELIBERATELY DOES NOT APPLY HERE. A caregiver cannot
  // clock out until they have documented the visit; the OFFICE is never blocked
  // by documentation somebody else may never file — the client has gone to
  // hospital and the shift has to come off the board now. The undocumented
  // visit is not allowed to vanish quietly either, so it is flagged
  // (`no_visit_log`) for supervision to chase.
  //
  // Returns the closed log, or null when there was no open clock to stop.
  const endOfficeVisit = async ({ shift, reason, actor, at }) => {
    const logs = await readRows('time_logs');
    const li = logs.findIndex(l => l && String(l.shift_id) === String(shift.id) && !l.clock_out_at);
    if (li === -1) return null;
    const open = logs[li];

    // Same three-way match the caregiver's own clock-out uses: this shift, this
    // caregiver, this client. A log filed by somebody else never counts as this
    // visit being documented.
    const visitLogs = await readRows('caregiver_visit_logs');
    const documented = sched.isStaffShift(shift) || visitLogs.some(v =>
      v && String(v.shift_id) === String(shift.id) &&
      String(v.caregiver_id) === String(open.caregiver_id) &&
      String(v.client_id) === String(shift.client_id));

    const closed = sched.closeOfficeEndedLog(open, {
      at: at || nowIso(), reason,
      byId: actor.id, byName: actor.name || actor.email,
      documented
    });
    logs[li] = { ...open, ...closed };
    await db.set('time_logs', logs);

    await logActivity(actor.id, actor.name || actor.email, 'time_log_ended_by_office', 'time_log', logs[li].id,
      {
        role: actor.role, shiftId: shift.id, clientId: shift.client_id,
        caregiverId: open.caregiver_id, totalMinutes: logs[li].total_minutes,
        flags: logs[li].flags, reason
      });

    return logs[li];
  };

  // The caregiver is standing in the client's home with their clock stopped
  // from under them, so they are told at once — and told their hours are kept,
  // because that is the first thing anybody worries about.
  // A cancelled shift that had not started. Two audiences, two rules: the
  // person who held it is told whatever the date, because it is their work and
  // their pay; the CLIENT is told only about a visit still to come, since
  // "your visit is cancelled" is false about one that already happened.
  const notifyCancelled = async (before, shift, reason, actor) => {
    try {
      const notice = notifier();
      if (!notice) return;
      const when = time.fmtDateTime(shift.start);
      const holderId = (before && before.caregiver_id) || shift.caregiver_id || shift.released_from_id || null;
      if (holderId) {
        const holder = (await getUsers()).find(u => u && u.id === holderId);
        if (holder) {
          await notice.shiftCancelled({
            user: holder, when, clientName: shift.client_name || null, reason,
            ctaUrl: links.shiftFor(), actorId: actor.id, shiftId: shift.id
          });
        }
      }
      if (new Date(shift.start).getTime() > Date.now()) {
        await notice.caregiverVisitCancelled({
          clientId: shift.client_id, when, shiftId: shift.id, actorId: actor.id
        });
      }
    } catch (e) {
      console.error('[SHIFT] cancel notices failed (non-fatal):', e.message);
    }
  };

  const notifyOfficeEnded = async (shift, log, reason, actor) => {
    if (!shift.caregiver_id) return;
    const holder = await freshUser(shift.caregiver_id);
    if (!holder || !holder.email) return;
    const hours = log && log.total_minutes
      ? `The ${sched.minutesToHours(log.total_minutes)} hours you were clocked in for are recorded and will be paid.`
      : 'Your clocked hours are recorded.';
    await queueNotification('shift_cancelled', holder.id, holder.email, holder.name,
      {
        subject: `Visit ended by the office — ${shift.client_name}`,
        body: `${actor.name || 'The office'} ended your visit for ${shift.client_name} (${time.fmtDateTime(shift.start)}) and has clocked you out. Reason: ${reason} ${hours} You do not need to clock out yourself.`,
        ctaUrl: links.shiftFor(), ctaLabel: 'View your schedule'
      },
      { relatedEntityId: `${shift.id}:office-ended`, relatedEntityType: 'shift', createdBy: actor.id });
  };

  // Admin cancels a shift.
  router.post('/api/scheduling/shifts/:id/cancel', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const reason = String((req.body || {}).reason || '').trim();
      if (!reason) return res.status(400).json({ error: 'Say why the shift is cancelled.', code: 'CANCEL_REASON_REQUIRED' });

      // Read the status BEFORE the transition: `moveShift` has overwritten it by
      // the time it returns, and whether a clock needs stopping is a fact about
      // the shift as it stood.
      const beforeRows = await readRows('shifts');
      const beforeRow = beforeRows.find(r => r && r.id === req.params.id);
      const wasInProgress = !!beforeRow && beforeRow.status === 'in_progress';

      const result = await moveShift({ shiftId: req.params.id, to: 'cancelled', actor: req.user });
      if (result.error) return res.status(result.error.status).json(result.error.body);
      const rows = await readRows('shifts');
      const idx = rows.findIndex(r => r.id === req.params.id);
      rows[idx].cancel_reason = reason.slice(0, 1000);
      await db.set('shifts', rows);

      let endedLog = null;
      if (wasInProgress) {
        endedLog = await endOfficeVisit({ shift: rows[idx], reason, actor: req.user });
        await notifyOfficeEnded(rows[idx], endedLog, reason, req.user);
      } else {
        // ⚠️ THE LARGEST GAP THE 2026-11-09 AUDIT FOUND. Bulk-remove emails;
        // cancelling ONE shift told the holder only when it was already in
        // progress, and told the client nothing at all, ever.
        await notifyCancelled(beforeRow, rows[idx], reason, req.user);
      }

      res.json({
        shift: publicShift(rows[idx]),
        timeLog: endedLog ? publicTimeLog(endedLog) : null,
        message: wasInProgress
          ? (endedLog
            ? `Visit ended and ${rows[idx].caregiver_name || 'the caregiver'} clocked out at ${sched.minutesToHours(endedLog.total_minutes)} hours. They have been told.`
            : 'Shift cancelled. There was no open clock-in to stop.')
          : 'Shift cancelled.'
      });
    } catch (error) {
      console.error('Shift cancel error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/scheduling/shifts/:id/status — set a shift's status BY HAND
  // (owner, 2026-11-27: "an option to manually change these shift options, as
  // an admin or manager"). The lifecycle routes above each check that a move
  // is legal; this is the office's override for when the record is wrong and
  // the normal path cannot fix it — a shift cancelled by mistake, a visit that
  // happened but was never clocked, a completed shift that did not happen.
  //
  // What keeps it honest:
  //   · a reason is required and kept on the row (`status_overrides`), with
  //     who and when, and the activity log records the move;
  //   · a status that means somebody holds the shift needs somebody to hold
  //     it — the override never invents an assignee;
  //   · leaving `in_progress` closes an open clock-in the same way Ending the
  //     visit does, so no time log is left running against a shift that is
  //     no longer under way;
  //   · moving to `open` releases the holder the normal way, which also lapses
  //     any pending change request of theirs.
  // It writes NO hours. Marking a shift completed by hand does not create a
  // time log; typed-in hours stay an admin's job in Time Logs.
  router.post('/api/scheduling/shifts/:id/status', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const body = req.body || {};
      const to = String(body.status || '').trim();
      const reason = String(body.reason || '').trim();
      if (!sched.SHIFT_STATUSES.includes(to)) {
        return res.status(400).json({ error: `"${to}" is not a shift status.`, code: 'UNKNOWN_STATUS' });
      }
      if (!reason) return res.status(400).json({ error: 'Say why the status is being changed by hand.', code: 'STATUS_REASON_REQUIRED' });

      const rows = await readRows('shifts');
      const idx = rows.findIndex(r => r && r.id === req.params.id);
      if (idx === -1) return res.status(404).json({ error: 'Shift not found.', code: 'SHIFT_NOT_FOUND' });
      const from = rows[idx].status;
      if (from === to) return res.status(409).json({ error: `That shift is already ${to.replace(/_/g, ' ')}.`, code: 'STATUS_UNCHANGED' });
      if (to !== 'open' && to !== 'cancelled' && !rows[idx].caregiver_id) {
        return res.status(409).json({
          error: `Nobody holds this shift, so it cannot be ${to.replace(/_/g, ' ')}. Assign someone first, then set the status.`,
          code: 'SHIFT_NEEDS_HOLDER'
        });
      }

      // Stop a running clock before the status moves away from it.
      let endedLog = null;
      if (from === 'in_progress' && to !== 'in_progress') {
        endedLog = await endOfficeVisit({ shift: rows[idx], reason, actor: req.user });
      }

      const after = await readRows('shifts');
      const i = after.findIndex(r => r && r.id === req.params.id);
      const row = after[i];
      row.status = to;
      const stamp = sched.SHIFT_STATUS_TIMESTAMP[to];
      if (stamp) row[stamp] = nowIso();
      if (to === 'cancelled') row.cancel_reason = reason.slice(0, 1000);
      else if (from === 'cancelled') row.cancel_reason = null;
      row.status_overrides = (Array.isArray(row.status_overrides) ? row.status_overrides : []).concat([{
        from, to, reason: reason.slice(0, 1000), at: nowIso(),
        by_id: req.user.id, by_name: req.user.name || req.user.email
      }]);
      after[i] = row;
      await db.set('shifts', after);
      if (to === 'open' && row.caregiver_id) await releaseCaregiver(null, row.id, reason);

      await logActivity(req.user.id, req.user.name || req.user.email, 'shift_status_override', 'shift', row.id,
        { role: req.user.role, clientId: row.client_id, caregiverId: row.caregiver_id, from, to });

      const hadClockedHours = (await readRows('time_logs')).some(l => l && String(l.shift_id) === String(row.id) && l.clock_out_at && !l.ended_by_office);
      const fresh = (await readRows('shifts')).find(r => r && r.id === row.id);
      const out = publicShift(fresh);
      out.statusOverrides = fresh.status_overrides || [];
      res.json({
        shift: out,
        timeLog: endedLog ? publicTimeLog(endedLog) : null,
        message: `Status changed from ${from.replace(/_/g, ' ')} to ${to.replace(/_/g, ' ')}.` +
          (endedLog ? ` The open clock-in was closed at ${sched.minutesToHours(endedLog.total_minutes)} hours.` : '') +
          (to === 'completed' && !endedLog ? ' No hours were recorded by this change; add them in Time Logs if the visit was worked.' : '') +
          (to === 'in_progress' ? ' No clock-in was started.' : '') +
          (to === 'cancelled' && !endedLog && hadClockedHours ? ' Its clocked hours no longer count on the payroll report, payroll runs or invoices.' : '') +
          (from === 'cancelled' && hadClockedHours ? ' Its clocked hours count again on the payroll report, payroll runs and invoices.' : '') +
          ' Nobody was emailed.'
      });
    } catch (error) {
      console.error('Shift status override error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  const releaseCaregiver = async (rowsIn, shiftId, reason) => {
    const rows = rowsIn || await readRows('shifts');
    const idx = rows.findIndex(r => r && r.id === shiftId);
    if (idx === -1) return;
    // The person is cleared, but WHO let it go is kept — otherwise a shift that
    // bounced three times looks the same as one nobody ever touched.
    rows[idx].released_from_id = rows[idx].caregiver_id;
    rows[idx].released_from_name = rows[idx].caregiver_name;
    rows[idx].released_reason = reason ? reason.slice(0, 1000) : null;
    rows[idx].caregiver_id = null;
    rows[idx].caregiver_name = null;
    await db.set('shifts', rows);

    // A PENDING CHANGE REQUEST ABOUT THIS SHIFT IS NOW UNANSWERABLE. The person
    // who asked is no longer on it — they declined the offer, or the office
    // released them — so approving it would act on somebody else's shift and
    // leaving it pending fills the office queue with questions nobody can act
    // on. `closed` says plainly that nobody decided it; it lapsed.
    const crRows = await readRows('shift_change_requests');
    let closed = false;
    crRows.forEach(r => {
      if (r && r.status === 'pending' && String(r.shift_id) === String(shiftId)) {
        r.status = 'closed';
        r.decided_at = nowIso();
        r.decision_note = 'The shift is no longer assigned to you, so this request lapsed.';
        closed = true;
      }
    });
    if (closed) await db.set('shift_change_requests', crRows);
  };

  // ---- A caregiver asks for a shift to change -------------------------------
  // Owner-directed, 2026-09-21. Until now a caregiver holding a CONFIRMED shift
  // had no route at all: they could decline an offer they had not yet accepted,
  // and after that the only lever was phoning the office. So the ask left no
  // record, and whether somebody asks every week was invisible.
  //
  // THE ASK WRITES NOTHING TO THE SHIFT. It is a request, and a person answers
  // it. Approving runs through `applyShiftEdit` — the same editor a hand-typed
  // correction runs through — so the holder's eligibility, the overlap check,
  // the time log following the shift and the caregiver's email all happen once,
  // in one place, however the change was asked for.
  const publicChangeRequest = (r) => r && ({
    id: r.id,
    shiftId: r.shift_id,
    kind: r.kind,
    status: r.status,
    reason: r.reason,
    clientName: r.client_name,
    caregiverId: r.caregiver_id,
    caregiverName: r.caregiver_name,
    // The shift AS IT WAS when they asked. Kept on the row rather than read
    // back from the shift, because the whole point of showing it is to say
    // what they were looking at — and the shift may have moved since.
    shiftStart: r.shift_start_at_request,
    shiftEnd: r.shift_end_at_request,
    proposedStart: r.proposed_start,
    proposedEnd: r.proposed_end,
    minutesOfNotice: r.minutes_of_notice,
    requestedAt: r.requested_at,
    decidedAt: r.decided_at,
    decidedByName: r.decided_by_name,
    decisionNote: r.decision_note
  });

  // POST …/shifts/:id/change-request — the caregiver holding it asks.
  router.post('/api/scheduling/shifts/:id/change-request', authenticateToken, requireShiftWorker, async (req, res) => {
    try {
      const shifts = await readRows('shifts');
      const shift = shifts.find(r => r && r.id === req.params.id);
      if (!shift) return res.status(404).json({ error: 'Shift not found.', code: 'SHIFT_NOT_FOUND' });

      // Only the person holding it. Asking about somebody else's shift is not a
      // thing that has a meaning here.
      if (String(shift.caregiver_id || '') !== String(req.user.id)) {
        return res.status(403).json({ error: 'That shift is not yours.', code: 'SHIFT_NOT_YOURS' });
      }

      // Status and notice, answered by the SAME function the screen asks, so
      // the app never offers a button the server is going to refuse.
      const allowed = sched.canRequestShiftChange(shift);
      if (!allowed.ok) {
        return res.status(409).json({
          error: allowed.message, code: allowed.code,
          minutesOfNotice: allowed.minutesOfNotice,
          requiredMinutes: allowed.requiredMinutes,
          // A DEAD END IS HOW A CONTROL GETS WORKED AROUND. Inside the notice
          // window there is still a real problem to solve today, so the refusal
          // hands over the office number instead of just saying no.
          office: ORG.phone || null
        });
      }

      const { valid, errors, clean } = sched.validateChangeRequest(shift, req.body);
      if (!valid) return res.status(400).json({ error: 'That request needs correcting.', code: 'CHANGE_REQUEST_INVALID', errors });

      const rows = await readRows('shift_change_requests');
      // ONE open request per shift. Tapping Ask twice is the commonest way to
      // get two of everything, and two pending asks about one shift means the
      // office answers the same question twice.
      const open = sched.findOpenChangeRequest(rows, shift.id);
      if (open) {
        return res.status(409).json({
          error: 'You already have a request waiting on the office for this shift.',
          code: 'CHANGE_REQUEST_ALREADY_OPEN', request: publicChangeRequest(open)
        });
      }

      const row = {
        id: uuidv4(),
        shift_id: shift.id,
        client_id: shift.client_id,
        client_name: shift.client_name,
        caregiver_id: req.user.id,
        caregiver_name: req.user.name || req.user.email,
        kind: clean.kind,
        reason: clean.reason,
        proposed_start: clean.proposedStart || null,
        proposed_end: clean.proposedEnd || null,
        // A SNAPSHOT of the shift as it was asked about. If an admin moves the
        // shift before anyone answers, approving must not silently apply an old
        // ask to a different shift — the approve route compares these back.
        shift_start_at_request: shift.start,
        shift_end_at_request: shift.end,
        minutes_of_notice: allowed.minutesOfNotice,
        status: 'pending',
        requested_at: nowIso(),
        decided_at: null,
        decided_by_id: null,
        decided_by_name: null,
        decision_note: null
      };
      rows.push(row);
      await db.set('shift_change_requests', rows);

      await logActivity(req.user.id, row.caregiver_name, 'shift_change_requested', 'shift', shift.id,
        { clientId: shift.client_id, kind: row.kind, minutesOfNotice: row.minutes_of_notice, role: req.user.role });

      const when = time.fmtDateTime(shift.start);
      for (const admin of (await getUsers()).filter(u => u.role === ROLES.ADMIN && u.email)) {
        await queueNotification('shift_change_requested', admin.id, admin.email, admin.name,
          {
            subject: row.kind === 'drop'
              ? `${row.caregiver_name} cannot work a shift — ${row.client_name}`
              : `${row.caregiver_name} asked to move a shift — ${row.client_name}`,
            body: row.kind === 'drop'
              ? `${row.caregiver_name} has asked to hand back the ${when} shift for ${row.client_name}. Their reason: "${row.reason}". Nothing has changed yet — approving it puts the shift back in the open pool.`
              : `${row.caregiver_name} has asked to move the ${when} shift for ${row.client_name} to ${time.fmtDateTime(row.proposed_start)}–${time.fmtTime(row.proposed_end)}. Their reason: "${row.reason}". Nothing has changed yet.`,
            ctaUrl: links.PATHS.SCHEDULING, ctaLabel: 'Open scheduling'
          },
          { relatedEntityId: `${row.id}:requested`, relatedEntityType: 'shift', createdBy: req.user.id });
      }

      res.json({
        request: publicChangeRequest(row),
        message: row.kind === 'drop'
          ? 'Sent. The office will let you know — keep the shift until they do.'
          : 'Sent. The office will let you know — the shift has not moved yet.'
      });
    } catch (error) {
      console.error('Shift change request error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET …/change-requests — a caregiver sees their own; a manager sees them all.
  router.get('/api/scheduling/change-requests', authenticateToken, async (req, res) => {
    try {
      if (!isScheduleManager(req.user) && !isShiftWorker(req.user)) {
        return res.status(403).json({ error: 'Caregiver or scheduling access required.', code: 'SCHEDULING_STAFF_ONLY' });
      }
      const rows = await readRows('shift_change_requests');
      // A caregiver cannot widen this with a query parameter: the filter is the
      // manager's, and passing somebody else's id still returns your own rows.
      //
      // `mine=1` asks for your OWN requests even as a manager (owner report,
      // 2026-12-03). My GFC's "My requests" card is personal, and without it an
      // admin opening their own schedule saw every caregiver's requests listed
      // as theirs. The Scheduling app's office queue asks without it.
      const ownOnly = String(req.query.mine || '') === '1';
      const asOffice = isScheduleManager(req.user) && !ownOnly;
      let mine = asOffice ? rows : rows.filter(r => r && String(r.caregiver_id) === String(req.user.id));
      if (asOffice && req.query.status) {
        mine = mine.filter(r => r && r.status === String(req.query.status));
      }
      mine = mine.slice().sort((a, b) => String(b.requested_at || '').localeCompare(String(a.requested_at || '')));
      res.json({ requests: mine.slice(0, 200).map(publicChangeRequest) });
    } catch (error) {
      console.error('Change request list error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // Shared by approve and decline: find it, and refuse anything already answered.
  const loadPendingRequest = async (id) => {
    const rows = await readRows('shift_change_requests');
    const idx = rows.findIndex(r => r && r.id === id);
    if (idx === -1) return { error: { status: 404, body: { error: 'Request not found.', code: 'CHANGE_REQUEST_NOT_FOUND' } } };
    if (rows[idx].status !== 'pending') {
      return { error: { status: 409, body: {
        error: `That request was already ${rows[idx].status}${rows[idx].decided_by_name ? ` by ${rows[idx].decided_by_name}` : ''}.`,
        code: 'CHANGE_REQUEST_DECIDED', status: rows[idx].status
      } } };
    }
    return { rows, idx, row: rows[idx] };
  };

  // POST …/change-requests/:id/approve — a manager says yes, and it happens.
  router.post('/api/scheduling/change-requests/:id/approve', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const found = await loadPendingRequest(req.params.id);
      if (found.error) return res.status(found.error.status).json(found.error.body);
      const { rows, idx, row } = found;

      const shifts = await readRows('shifts');
      const shift = shifts.find(r => r && r.id === row.shift_id);
      if (!shift) return res.status(404).json({ error: 'The shift this request is about no longer exists.', code: 'SHIFT_NOT_FOUND' });

      // THE SHIFT MAY HAVE MOVED SINCE THEY ASKED. Approving a stale ask would
      // apply a caregiver's reasoning about one time to a different one, which
      // is worse than refusing: nobody would know it had happened.
      if (shift.start !== row.shift_start_at_request || shift.end !== row.shift_end_at_request) {
        return res.status(409).json({
          error: 'This shift has changed since the request was made. Ask them to send a fresh request against the new time.',
          code: 'SHIFT_MOVED_SINCE_REQUEST',
          requestedAgainst: { start: row.shift_start_at_request, end: row.shift_end_at_request },
          current: { start: shift.start, end: shift.end }
        });
      }
      // The caregiver must still be the one holding it.
      if (String(shift.caregiver_id || '') !== String(row.caregiver_id)) {
        return res.status(409).json({
          error: `${row.caregiver_name} is no longer on this shift.`,
          code: 'SHIFT_HOLDER_CHANGED'
        });
      }

      // Captured BEFORE the edit: approving a change on an offer leaves it an
      // offer, and the answer to "what happens now" is different in each case.
      const wasOffer = shift.status === 'assigned';

      let applied = null;
      if (row.kind === 'time_change') {
        // ONE writer. Every rule a hand-typed correction obeys, this obeys.
        applied = await applyShiftEdit({
          shiftId: shift.id,
          body: { start: row.proposed_start, end: row.proposed_end },
          actor: req.user,
          context: { approvedRequest: true, willConfirm: wasOffer }
        });
        if (applied.error) {
          // The edit was refused — a conflict, an eligibility problem. The
          // request stays PENDING rather than being marked approved against a
          // change that did not happen.
          return res.status(applied.error.status).json({
            ...applied.error.body,
            code: applied.error.body.code || 'CHANGE_NOT_APPLIED',
            hint: 'The request is still waiting. Resolve this, then approve it again, or decline it.'
          });
        }
      } else {
        // A DROP hands the shift back to the open pool. Same machinery the
        // decline route uses, so a shift released this way is indistinguishable
        // from one released any other way — including keeping WHO let it go.
        const moved = await moveShift({
          shiftId: shift.id, to: 'open', actor: req.user,
          guard: (s) => (s.status === 'confirmed' ? null : {
            status: 409,
            body: { error: `That shift is ${String(s.status).replace(/_/g, ' ')} and cannot be handed back.`, code: 'SHIFT_NOT_RELEASABLE', from: s.status }
          })
        });
        if (moved.error) return res.status(moved.error.status).json(moved.error.body);
        await releaseCaregiver(moved.rows, shift.id, `Handed back with the office's approval: ${row.reason}`);
      }

      // ASKING FOR A TIME IS AGREEING TO WORK IT (owner rule, 2026-09-21).
      // A caregiver only proposes a new time because they would take the shift
      // at that time, so approving it puts the shift on their schedule rather
      // than sending it back round for a second acceptance they have already
      // given in substance. Sending it back would mean the office approves a
      // change and still does not know whether the shift is staffed.
      //
      // Done through the state machine's own transition, so a shift confirmed
      // this way is indistinguishable from one confirmed by Accept — same
      // stamps, same client notification.
      let confirmedNow = false;
      if (wasOffer && row.kind === 'time_change') {
        const conf = await moveShift({
          shiftId: shift.id, to: 'confirmed', actor: req.user,
          guard: (sh) => (sh.status === 'assigned' ? null : {
            status: 409,
            body: { error: `That shift is ${String(sh.status).replace(/_/g, ' ')} and could not be confirmed.`, code: 'SHIFT_NOT_ASSIGNED', from: sh.status }
          })
        });
        if (conf.error) {
          // The time HAS moved — reporting success here would leave an offer
          // sitting at a new time that nobody knows is unconfirmed.
          return res.status(conf.error.status).json({
            ...conf.error.body,
            code: 'CHANGE_APPLIED_NOT_CONFIRMED',
            warning: 'The new time was saved, but the shift could not be confirmed. Confirm or reassign it by hand.'
          });
        }
        confirmedNow = true;
        await notifyConfirmed(conf.shift, req.user);
      }

      rows[idx].status = 'approved';
      rows[idx].decided_at = nowIso();
      rows[idx].decided_by_id = req.user.id;
      rows[idx].decided_by_name = req.user.name || req.user.email;
      rows[idx].decision_note = String((req.body || {}).note || '').trim().slice(0, 1000) || null;
      await db.set('shift_change_requests', rows);

      await logActivity(req.user.id, rows[idx].decided_by_name, 'shift_change_approved', 'shift', shift.id,
        { clientId: shift.client_id, kind: row.kind, requestId: row.id, role: req.user.role });

      // A time change already emailed the caregiver through the shared editor —
      // emailing again here would tell them the same thing twice. A drop did
      // not, so it says so here.
      if (row.kind === 'drop') {
        const holder = await freshUser(row.caregiver_id);
        if (holder && holder.email) {
          await queueNotification('shift_change_approved', holder.id, holder.email, holder.name,
            {
              subject: `You are off the ${time.fmtDateTime(row.shift_start_at_request)} shift`,
              body: `The office has approved handing back your ${time.fmtDateTime(row.shift_start_at_request)} shift for ${row.client_name}. It is open for another caregiver and you are no longer scheduled for it.`,
              ctaUrl: links.shiftFor(), ctaLabel: 'View your schedule'
            },
            { relatedEntityId: `${row.id}:approved`, relatedEntityType: 'shift', createdBy: req.user.id });
        }
      }

      const afterRow = (await readRows('shifts')).find(r => r.id === shift.id);
      res.json({
        request: publicChangeRequest(rows[idx]),
        shift: applied ? applied.shift : publicShift(afterRow),
        // Says plainly whether the shift is now STAFFED, because "Approved" on
        // its own does not tell an office whether to keep chasing it.
        confirmed: confirmedNow,
        message: row.kind === 'drop'
          ? `Approved. The shift is back in the open pool and ${row.caregiver_name} has been told.`
          : (confirmedNow
            ? `Approved. The shift has moved and is confirmed to ${row.caregiver_name} — they asked for that time, so it is on their schedule and needs no further acceptance.`
            : (applied ? applied.message : 'Approved.'))
      });
    } catch (error) {
      console.error('Change request approve error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST …/change-requests/:id/decline — a manager says no, and says why.
  router.post('/api/scheduling/change-requests/:id/decline', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const note = String((req.body || {}).note || '').trim();
      // A REASON IS REQUIRED. A caregiver told only "no" asks again, or stops
      // asking and just does not turn up — the same rule the rejected document
      // upload follows.
      if (!note) {
        return res.status(400).json({ error: 'Say why, so they know where they stand.', code: 'DECLINE_NOTE_REQUIRED' });
      }
      const found = await loadPendingRequest(req.params.id);
      if (found.error) return res.status(found.error.status).json(found.error.body);
      const { rows, idx, row } = found;

      rows[idx].status = 'declined';
      rows[idx].decided_at = nowIso();
      rows[idx].decided_by_id = req.user.id;
      rows[idx].decided_by_name = req.user.name || req.user.email;
      rows[idx].decision_note = note.slice(0, 1000);
      await db.set('shift_change_requests', rows);

      await logActivity(req.user.id, rows[idx].decided_by_name, 'shift_change_declined', 'shift', row.shift_id,
        { clientId: row.client_id, kind: row.kind, requestId: row.id, role: req.user.role });

      const declinedShift = (await readRows('shifts')).find(r => r && r.id === row.shift_id) || null;
      const holder = await freshUser(row.caregiver_id);
      if (holder && holder.email) {
        await queueNotification('shift_change_declined', holder.id, holder.email, holder.name,
          {
            subject: `Your shift request was not approved — ${row.client_name}`,
            // An OFFER is not "still yours" — they never accepted it, and the
            // thing they need to know is that the original offer stands and is
            // still waiting on their answer.
            body: `The office could not approve your request about the ${time.fmtDateTime(row.shift_start_at_request)} shift for ${row.client_name}. ${rows[idx].decided_by_name} said: "${rows[idx].decision_note}".`
              + (declinedShift && declinedShift.status === 'assigned'
                ? ' The original offer stands — accept it or decline it in the app.'
                : ' The shift is unchanged and still yours.'),
            ctaUrl: links.shiftFor(), ctaLabel: 'View your schedule'
          },
          { relatedEntityId: `${row.id}:declined`, relatedEntityType: 'shift', createdBy: req.user.id });
      }

      res.json({ request: publicChangeRequest(rows[idx]), message: `Declined. ${row.caregiver_name} has been told, with your reason.` });
    } catch (error) {
      console.error('Change request decline error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST …/change-requests/:id/withdraw — the caregiver changes their mind.
  // Their own request only: sorting itself out before anyone acts is the best
  // outcome, and it should not need an admin to clear the queue.
  router.post('/api/scheduling/change-requests/:id/withdraw', authenticateToken, requireShiftWorker, async (req, res) => {
    try {
      const found = await loadPendingRequest(req.params.id);
      if (found.error) return res.status(found.error.status).json(found.error.body);
      const { rows, idx, row } = found;
      if (String(row.caregiver_id) !== String(req.user.id)) {
        return res.status(403).json({ error: 'That request is not yours.', code: 'REQUEST_NOT_YOURS' });
      }
      rows[idx].status = 'withdrawn';
      rows[idx].decided_at = nowIso();
      rows[idx].decided_by_id = req.user.id;
      rows[idx].decided_by_name = req.user.name || req.user.email;
      await db.set('shift_change_requests', rows);
      await logActivity(req.user.id, rows[idx].decided_by_name, 'shift_change_withdrawn', 'shift', row.shift_id,
        { clientId: row.client_id, kind: row.kind, requestId: row.id, role: req.user.role });
      res.json({ request: publicChangeRequest(rows[idx]), message: 'Withdrawn. The office will not see it any more.' });
    } catch (error) {
      console.error('Change request withdraw error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // Both parties are told on confirmation — the caregiver and the client.
  const notifyConfirmed = async (shift, actor) => {
    const users = await getUsers();
    const when = time.fmtDateTime(shift.start);
    const caregiver = users.find(u => u.id === shift.caregiver_id);
    if (caregiver && caregiver.email) {
      await queueNotification('shift_confirmed', caregiver.id, caregiver.email, caregiver.name,
        {
          subject: `Shift confirmed — ${shift.client_name}`,
          body: `Your ${when} shift for ${shift.client_name} is confirmed.`,
          ctaUrl: links.shiftFor(), ctaLabel: 'View the shift'
        },
        { relatedEntityId: `${shift.id}:confirmed`, relatedEntityType: 'shift', createdBy: actor.id });
    }
    const notice = notifier();
    if (notice) {
      await notice.caregiverVisitConfirmed({
        clientId: shift.client_id,
        caregiverName: shift.caregiver_name || null,
        when, shiftId: shift.id, actorId: actor.id
      });
    }
  };

  // ==========================================================================
  // TIME TRACKING
  // ==========================================================================

  // POST /api/scheduling/shifts/:id/clock-in — only on a CONFIRMED shift.
  // An out-of-geofence clock-in SUCCEEDS and is flagged; it is never blocked.
  router.post('/api/scheduling/shifts/:id/clock-in', authenticateToken, requireShiftWorker, async (req, res) => {
    try {
      const rows = await readRows('shifts');
      const idx = rows.findIndex(r => r && r.id === req.params.id);
      if (idx === -1) return res.status(404).json({ error: 'Shift not found.', code: 'SHIFT_NOT_FOUND' });
      const shift = rows[idx];

      if (shift.caregiver_id !== req.user.id) {
        return res.status(403).json({ error: 'That shift is not yours.', code: 'SHIFT_NOT_YOURS' });
      }
      if (shift.status !== 'confirmed') {
        return res.status(409).json({
          error: shift.status === 'in_progress'
            ? 'You are already clocked in for that shift.'
            : 'You can only clock in on a confirmed shift.',
          code: shift.status === 'in_progress' ? 'ALREADY_CLOCKED_IN' : 'SHIFT_NOT_CONFIRMED',
          from: shift.status
        });
      }

      const at = nowIso();

      // Too early to start the clock. Checked before anything is written, so a
      // refusal leaves the shift confirmed and un-started rather than half
      // begun. Unlike the geofence this REFUSES — see the note on
      // CLOCK_IN_WINDOW_MINUTES for why the two differ. Late is never blocked.
      const window = sched.clockInWindow({ shift, at });
      if (!window.allowed) {
        const opens = new Date(window.opensAt);
        return res.status(409).json({
          error: `Too early. You can clock in from ${time.fmtDayTime(opens)}, two hours before the shift starts.`,
          code: 'CLOCK_IN_TOO_EARLY',
          opensAt: window.opensAt,
          minutesEarly: window.minutesEarly
        });
      }

      const staffShift = sched.isStaffShift(shift);
      if (staffShift) {
        const gate = await compensationGate(req.user);
        if (gate) return res.status(409).json({ error: gate, code: 'COMPENSATION_GATE' });
      }
      const logs = await readRows('time_logs');
      // ONE CLOCK AT A TIME. Someone on the staff clock cannot also start a
      // shift clock, and a staff shift cannot start over any open clock: two
      // open clocks are the same hours paid twice. (A caregiver's overlapping
      // shifts are already refused when the shift is taken.)
      if (logs.some(l => l && String(l.caregiver_id) === String(req.user.id) && !l.clock_out_at && (staffShift || !l.shift_id))) {
        return res.status(409).json({ error: 'You are already clocked in. Clock out first.', code: 'ALREADY_CLOCKED_IN' });
      }
      const client = shift.client_id ? await loadClient(shift.client_id) : null;
      const gps = normalizeGps((req.body || {}).gps);
      const { flags, geo } = sched.clockInFlags({ shift, client, gps, at });

      const row = {
        id: uuidv4(),
        shift_id: shift.id,
        client_id: shift.client_id || null,
        client_name: shift.client_name || null,
        // A staff shift is paid like any W-2 staff time (the payroll profile's
        // rate) and is never a client invoice line, even on a client visit.
        ...(staffShift ? { kind: 'staff', staff_role: sched.staffRoleOf(shift) } : {}),
        caregiver_id: req.user.id,
        caregiver_name: req.user.name || req.user.email,
        license_level: staffShift ? null : (req.user.licenseLevel || null),
        scheduled_start: shift.start,
        scheduled_end: shift.end,
        clock_in_at: at,
        clock_in_gps: gps,
        clock_in_geofence: geo,
        clock_out_at: null,
        clock_out_gps: null,
        clock_out_geofence: null,
        total_minutes: null,
        flags,
        edited: false,
        edit_reason: null,
        created_at: at
      };
      logs.push(row);
      await db.set('time_logs', logs);

      shift.status = 'in_progress';
      shift.started_at = at;
      rows[idx] = shift;
      await db.set('shifts', rows);

      await logActivity(req.user.id, row.caregiver_name, 'clock_in', 'time_log', row.id,
        { shiftId: shift.id, clientId: shift.client_id, flags, geofence: geo.verdict, distanceMeters: geo.distance });

      res.json({
        timeLog: publicTimeLog(row),
        shift: publicShift(shift),
        // The caregiver is told plainly when something was flagged. A silent
        // flag is an admin surprise later and a caregiver who cannot explain it.
        flagged: flags.length > 0,
        message: flags.includes('outside_geofence')
          ? `Clocked in. You are ${geo.distance}m from the client's address, so this is flagged for the office — no action needed if you are out with the client.`
          : 'Clocked in.'
      });
    } catch (error) {
      console.error('Clock-in error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // The same clock, for W-2 staff without a shift. No client, so no geofence
  // and no visit log; the row says it was clocked on a device, like any other.
  router.post('/api/scheduling/staff-clock/clock-in', authenticateToken, requireW2Staff, async (req, res) => {
    try {
      const u = req.user;
      const gate = await compensationGate(u);
      if (gate) return res.status(409).json({ error: gate, code: 'COMPENSATION_GATE' });
      const logs = await readRows('time_logs');
      if (logs.some(l => l && l.caregiver_id === u.id && !l.clock_out_at)) {
        return res.status(409).json({ error: 'You are already clocked in.', code: 'ALREADY_CLOCKED_IN' });
      }
      const at = nowIso();
      const row = {
        id: uuidv4(), shift_id: null, client_id: null, client_name: null, kind: 'staff',
        caregiver_id: u.id, caregiver_name: u.name || u.email, license_level: null,
        scheduled_start: null, scheduled_end: null,
        clock_in_at: at, clock_in_gps: null, clock_in_geofence: null,
        clock_out_at: null, clock_out_gps: null, clock_out_geofence: null,
        total_minutes: null, flags: [], edited: false, edit_reason: null, created_at: at
      };
      logs.push(row);
      await db.set('time_logs', logs);
      await logActivity(u.id, row.caregiver_name, 'clock_in', 'time_log', row.id, { staff: true });
      res.json({ timeLog: publicTimeLog(row), message: 'Clocked in.' });
    } catch (error) {
      console.error('Staff clock-in error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });
  router.post('/api/scheduling/staff-clock/clock-out', authenticateToken, requireW2Staff, async (req, res) => {
    try {
      const logs = await readRows('time_logs');
      const li = logs.findIndex(l => l && l.caregiver_id === req.user.id && !l.shift_id && !l.clock_out_at);
      if (li === -1) return res.status(409).json({ error: 'You are not clocked in.', code: 'NO_OPEN_TIME_LOG' });
      const at = nowIso();
      const log = logs[li];
      log.clock_out_at = at;
      log.total_minutes = sched.totalMinutes(log.clock_in_at, at);
      await db.set('time_logs', logs);
      await logActivity(req.user.id, log.caregiver_name, 'clock_out', 'time_log', log.id, { staff: true, totalMinutes: log.total_minutes });
      res.json({ timeLog: publicTimeLog(log), message: 'Clocked out.' });
    } catch (error) {
      console.error('Staff clock-out error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  router.post('/api/scheduling/shifts/:id/clock-out', authenticateToken, requireShiftWorker, async (req, res) => {
    try {
      const rows = await readRows('shifts');
      const idx = rows.findIndex(r => r && r.id === req.params.id);
      if (idx === -1) return res.status(404).json({ error: 'Shift not found.', code: 'SHIFT_NOT_FOUND' });
      const shift = rows[idx];

      if (shift.caregiver_id !== req.user.id) {
        return res.status(403).json({ error: 'That shift is not yours.', code: 'SHIFT_NOT_YOURS' });
      }
      if (shift.status !== 'in_progress') {
        return res.status(409).json({ error: 'You are not clocked in on that shift.', code: 'SHIFT_NOT_IN_PROGRESS', from: shift.status });
      }

      const logs = await readRows('time_logs');
      const li = logs.findIndex(l => l && l.shift_id === shift.id && !l.clock_out_at);
      if (li === -1) return res.status(409).json({ error: 'No open clock-in for that shift.', code: 'NO_OPEN_TIME_LOG' });

      // The visit has to be DOCUMENTED before the clock stops. Checked here,
      // before anything is written, so a refused clock-out leaves the shift
      // exactly as it was — still in progress, its time log still open.
      // Session 6 owns caregiver_visit_logs and already carries shift_id on
      // the row; this is the rule that makes it more than a marker.
      // It has to be THIS caregiver's log for THIS client on THIS shift.
      // Matching the shift id alone would let a log filed by someone else, or
      // for another client, satisfy a gate that was never theirs to satisfy.
      // A staff shift has no caregiver visit log: clinical work is documented
      // in the EHR, and office time has nothing to document.
      const visitLogs = sched.isStaffShift(shift) ? [] : await readRows('caregiver_visit_logs');
      const documented = sched.isStaffShift(shift) || visitLogs.some(v =>
        v && String(v.shift_id) === String(shift.id) &&
        String(v.caregiver_id) === String(req.user.id) &&
        String(v.client_id) === String(shift.client_id));
      if (!documented) {
        return res.status(409).json({
          error: 'File the visit log for this visit before you clock out.',
          code: 'VISIT_LOG_REQUIRED',
          shiftId: shift.id,
          clientId: shift.client_id
        });
      }

      const client = shift.client_id ? await loadClient(shift.client_id) : null;
      const at = nowIso();
      const gps = normalizeGps((req.body || {}).gps);
      const { flags, geo } = sched.clockOutFlags({ shift, client, gps, at });

      const log = logs[li];
      log.clock_out_at = at;
      log.clock_out_gps = gps;
      log.clock_out_geofence = geo;
      log.total_minutes = sched.totalMinutes(log.clock_in_at, at);
      log.flags = Array.from(new Set((log.flags || []).concat(flags)));
      logs[li] = log;
      await db.set('time_logs', logs);

      shift.status = 'completed';
      shift.completed_at = at;
      rows[idx] = shift;
      await db.set('shifts', rows);

      await logActivity(req.user.id, log.caregiver_name, 'clock_out', 'time_log', log.id,
        { shiftId: shift.id, clientId: shift.client_id, totalMinutes: log.total_minutes, flags: log.flags });

      res.json({ timeLog: publicTimeLog(log), shift: publicShift(shift), flagged: log.flags.length > 0 });
    } catch (error) {
      console.error('Clock-out error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/time-logs — a caregiver sees THEIR OWN history only.
  router.get('/api/scheduling/time-logs', authenticateToken, async (req, res) => {
    try {
      if (!isScheduleManager(req.user) && !isShiftWorker(req.user) && !isW2Staff(req.user)) {
        return res.status(403).json({ error: 'Caregiver or clinical access required.', code: 'SCHEDULING_STAFF_ONLY' });
      }
      const logs = await readRows('time_logs');
      let mine = isScheduleManager(req.user) ? logs : logs.filter(l => l && l.caregiver_id === req.user.id);
      if (isScheduleManager(req.user) && req.query.caregiverId) mine = mine.filter(l => l.caregiver_id === String(req.query.caregiverId));
      if (req.query.from) mine = mine.filter(l => String(l.clock_in_at) >= String(req.query.from));
      if (req.query.to) mine = mine.filter(l => String(l.clock_in_at) <= `${req.query.to}T23:59:59.999Z`);
      if (req.query.flagged === 'true') mine = mine.filter(l => (l.flags || []).length > 0);
      mine = mine.slice().sort((a, b) => String(b.clock_in_at).localeCompare(String(a.clock_in_at)));

      const totals = mine.reduce((acc, l) => acc + (l.total_minutes || 0), 0);
      res.json({
        timeLogs: mine.slice(0, 500).map(publicTimeLog),
        totalMinutes: totals,
        totalHours: sched.minutesToHours(totals)
      });
    } catch (error) {
      console.error('Time-log list error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/scheduling/time-logs — the office enters hours that were never
  // clocked. A dead phone, a forgotten tap, a visit nobody posted as a shift:
  // without this those hours cannot be paid at all, because every other way
  // into this collection starts at a clock-in on the caregiver's device.
  //
  // A REASON IS MANDATORY, exactly as it is for an edit. These hours are
  // ATTESTED by an administrator rather than observed by the app, so the row
  // says so in three places that already travel everywhere: the manual_entry
  // flag, an unverifiable geofence verdict (never "inside" — the app must not
  // claim a location it did not check), and the entering admin's name.
  router.post('/api/scheduling/time-logs', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const body = req.body || {};
      const reason = String(body.reason || '').trim();
      if (!reason) {
        return res.status(400).json({
          error: 'Say why these hours are being entered by hand.',
          code: 'ENTRY_REASON_REQUIRED'
        });
      }

      const clockInAt = isoOrNull(body.clockInAt);
      const clockOutAt = body.clockOutAt ? isoOrNull(body.clockOutAt) : null;
      if (!clockInAt) return res.status(400).json({ error: 'A valid start time is required.', code: 'CLOCK_IN_INVALID' });
      if (body.clockOutAt && !clockOutAt) {
        return res.status(400).json({ error: 'That end time is not a valid timestamp.', code: 'CLOCK_OUT_INVALID' });
      }
      if (clockOutAt && clockOutAt < clockInAt) {
        return res.status(400).json({ error: 'The end time is before the start time.', code: 'CLOCK_OUT_BEFORE_IN' });
      }

      const users = await getUsers();
      const caregiver = users.find(u => u && u.id === String(body.caregiverId || ''));
      if (!caregiver || !isSchedulable(caregiver)) {
        return res.status(400).json({ error: 'Pick a caregiver.', code: 'CAREGIVER_REQUIRED' });
      }
      const client = await loadClient(String(body.clientId || ''));
      if (!client) return res.status(400).json({ error: 'Pick a client.', code: 'CLIENT_REQUIRED' });

      // Optional: tie it to a real shift. It must be that caregiver's and that
      // client's, or the entry would attach hours to work someone else did.
      let shift = null;
      if (body.shiftId) {
        const shifts = await readRows('shifts');
        shift = shifts.find(s => s && s.id === String(body.shiftId)) || null;
        if (!shift) return res.status(404).json({ error: 'That shift does not exist.', code: 'SHIFT_NOT_FOUND' });
        if (shift.caregiver_id !== caregiver.id) {
          return res.status(409).json({ error: 'That shift belongs to a different caregiver.', code: 'SHIFT_CAREGIVER_MISMATCH' });
        }
        if (String(shift.client_id) !== String(client.id)) {
          return res.status(409).json({ error: 'That shift is for a different client.', code: 'SHIFT_CLIENT_MISMATCH' });
        }
      }

      const at = nowIso();
      const unverified = { verdict: 'unverifiable', reason: 'MANUAL_ENTRY', radius: null, distance: null };
      const row = {
        id: uuidv4(),
        shift_id: shift ? shift.id : null,
        client_id: client.id,
        client_name: client.name,
        caregiver_id: caregiver.id,
        caregiver_name: caregiver.name || caregiver.email,
        license_level: caregiver.licenseLevel || null,
        // Only a real shift carries a schedule. Copying the entered times in
        // here would invent a schedule that never existed and make the payroll
        // export read as though the caregiver worked exactly to plan.
        scheduled_start: shift ? shift.start : null,
        scheduled_end: shift ? shift.end : null,
        clock_in_at: clockInAt,
        clock_in_gps: null,
        clock_in_geofence: unverified,
        clock_out_at: clockOutAt,
        clock_out_gps: null,
        clock_out_geofence: clockOutAt ? unverified : null,
        total_minutes: clockOutAt ? sched.totalMinutes(clockInAt, clockOutAt) : null,
        flags: clockOutAt ? ['manual_entry'] : ['manual_entry', 'no_clock_out'],
        edited: false,
        edit_reason: null,
        entered_manually: true,
        entry_reason: reason,
        entered_by: req.user.id,
        entered_by_name: req.user.name || req.user.email,
        created_at: at
      };

      const logs = await readRows('time_logs');
      logs.push(row);
      await db.set('time_logs', logs);

      // Same append-only trail an edit writes, so "who put these hours in the
      // system, and why" has one answer whether they were typed or corrected.
      const edits = await readRows('time_log_edits');
      edits.push({
        id: uuidv4(),
        time_log_id: row.id,
        kind: 'manual_entry',
        before: null,
        after: { clockInAt: row.clock_in_at, clockOutAt: row.clock_out_at, totalMinutes: row.total_minutes },
        reason,
        by: req.user.id,
        by_name: row.entered_by_name,
        at
      });
      await db.set('time_log_edits', edits);

      await logActivity(req.user.id, row.entered_by_name, 'time_log_entered_manually', 'time_log', row.id, {
        caregiverId: caregiver.id, clientId: client.id, shiftId: row.shift_id,
        clockInAt: row.clock_in_at, clockOutAt: row.clock_out_at, reason
      });

      // Their timesheet changed and they were not told (audit, 2026-11-09).
      try {
        const notice = notifier();
        if (notice) {
          await notice.timeLogChanged({
            user: caregiver, when: time.fmtDateTime(row.clock_in_at),
            clientName: row.client_name || null, reason, created: true,
            ctaUrl: links.payFor(caregiver), actorId: req.user.id, logId: row.id
          });
        }
      } catch (e) { console.error('[SHIFT] time-log notice failed (non-fatal):', e.message); }

      res.json({ timeLog: publicTimeLog(row), message: 'Hours entered and flagged as a manual entry.' });
    } catch (error) {
      console.error('Manual time-log entry error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/scheduling/time-logs/:id/remove — Super Admin takes hours off
  // the record (owner, 2026-11-25: "we deleted that, but it doesn't delete
  // from the payroll log").
  //
  // THERE WAS NO WAY TO DO THIS. A time log could be corrected but never
  // removed, so a clock-in that should not exist at all (a stuck clock, a
  // duplicate, a visit that did not happen) stayed in `time_logs`, and every
  // payroll reader kept paying it whatever was done to the shift around it.
  //
  // THE ROW LEAVES `time_logs` ENTIRELY and is kept whole in
  // `time_logs_removed`. Moving it, rather than marking it, is the point: the
  // payroll export, the payroll run, timesheets, billing and the invoices all
  // read `time_logs`, and a "removed" flag would have to be honoured by every
  // one of them, now and in every reader written later. A row that is not
  // there cannot be paid by a reader that forgot. The archive, the edit trail
  // and the activity log keep who removed it, when and why.
  //
  // Refused, with the reason, where removing would hide money already moved
  // or work still under way: paid hours (locked, like an edit), hours on an
  // invoice, a correction still waiting on a decision, and a clock that is
  // still running on a visit in progress.
  router.post('/api/scheduling/time-logs/:id/remove', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const reason = String((req.body || {}).reason || '').trim();
      if (!reason) {
        return res.status(400).json({ error: 'Say why these hours are being removed.', code: 'REMOVE_REASON_REQUIRED' });
      }
      const logs = await readRows('time_logs');
      const log = logs.find(l => l && l.id === req.params.id);
      if (!log) return res.status(404).json({ error: 'Time log not found.', code: 'TIME_LOG_NOT_FOUND' });

      if (log.payroll_run_id) {
        return res.status(409).json({ error: 'These hours were paid in an approved payroll run and are locked. Add a correction to the next payroll run instead.', code: 'TIME_LOG_PAYROLL_LOCKED' });
      }
      const invoiced = (await readRows('patient_invoices')).find(inv => inv && inv.status !== 'void' &&
        (inv.lines || []).some(ln => ln && String(ln.timeLogId) === String(log.id)));
      if (invoiced) {
        const num = invoiced.displayNumber || invoiced.number;
        return res.status(409).json({ error: `These hours are on ${num ? `invoice ${num}` : 'an invoice'}. Void or correct the invoice first.`, code: 'TIME_LOG_INVOICED' });
      }
      const pending = (await readRows('time_log_adjustment_requests')).find(r => r && r.time_log_id === log.id && r.status === 'pending');
      if (pending) {
        return res.status(409).json({ error: 'A correction to these hours is waiting on a decision. Approve or decline it first.', code: 'ADJUSTMENT_ALREADY_PENDING' });
      }
      if (!log.clock_out_at && log.shift_id) {
        const shift = (await readRows('shifts')).find(s => s && String(s.id) === String(log.shift_id));
        if (shift && shift.status === 'in_progress') {
          return res.status(409).json({ error: 'This visit is still under way. End the visit or correct its times instead.', code: 'TIME_LOG_STILL_OPEN' });
        }
      }

      const at = nowIso();
      const byName = req.user.name || req.user.email;
      const before = { clockInAt: log.clock_in_at, clockOutAt: log.clock_out_at, totalMinutes: log.total_minutes };
      // Archive FIRST, then take it out of `time_logs`: if anything fails in
      // between, the worst case is a copy in the archive, never a lost row.
      const removed = await readRows('time_logs_removed');
      removed.push({ ...log, removed_at: at, removed_by: req.user.id, removed_by_name: byName, removal_reason: reason.slice(0, 1000) });
      await db.set('time_logs_removed', removed);
      const fresh = await readRows('time_logs');
      await db.set('time_logs', fresh.filter(l => !(l && l.id === log.id)));

      const edits = await readRows('time_log_edits');
      edits.push({
        id: uuidv4(), time_log_id: log.id, kind: 'removed', before, after: null,
        reason: reason.slice(0, 1000), by: req.user.id, by_name: byName, at
      });
      await db.set('time_log_edits', edits);

      await logActivity(req.user.id, byName, 'time_log_removed', 'time_log', log.id,
        { reason, before, caregiverId: log.caregiver_id, shiftId: log.shift_id, clientId: log.client_id });

      // Their timesheet changed; they are told, as they are for an edit.
      try {
        const notice = notifier();
        if (notice) {
          const who = (await getUsers()).find(u => u && u.id === log.caregiver_id);
          if (who) {
            await notice.timeLogChanged({
              user: who, when: time.fmtDateTime(log.clock_in_at),
              clientName: log.client_name || null, reason, removed: true,
              ctaUrl: links.payFor(who), actorId: req.user.id, logId: log.id
            });
          }
        }
      } catch (e) { console.error('[SHIFT] time-log removal notice failed (non-fatal):', e.message); }

      res.json({ removed: true, timeLogId: log.id, message: 'Hours removed. They no longer count toward payroll.' });
    } catch (error) {
      console.error('Time-log remove error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ---- THE ONE WRITER OF A TIME LOG'S TIMES --------------------------------
  // An admin's direct correction and an approved adjustment request both come
  // through here (owner, 2026-11-03: "one code path writes time"). It checks
  // the new times, writes them, and appends the edit trail. It returns the
  // stored row, or `{ error }` and writes nothing.
  const applyTimeLogEdit = async ({ timeLogId, clockInAt, clockOutAt, reason, actor, adjustment }) => {
    const logs = await readRows('time_logs');
    const idx = logs.findIndex(l => l && l.id === timeLogId);
    if (idx === -1) return { error: { status: 404, error: 'Time log not found.', code: 'TIME_LOG_NOT_FOUND' } };
    const log = logs[idx];
    // Paid hours are locked (payroll, 2026-11-08). An approved payroll run
    // paid this row; changing it now would make the stub and the timesheet
    // disagree. A correction goes into the next run as an adjustment.
    if (log.payroll_run_id) {
      return { error: { status: 409, error: 'These hours were paid in an approved payroll run and are locked. Add a correction to the next payroll run instead.', code: 'TIME_LOG_PAYROLL_LOCKED' } };
    }

    const before = { clockInAt: log.clock_in_at, clockOutAt: log.clock_out_at, totalMinutes: log.total_minutes };
    const nextIn = clockInAt !== undefined ? isoOrNull(clockInAt) : log.clock_in_at;
    const nextOut = clockOutAt !== undefined ? isoOrNull(clockOutAt) : log.clock_out_at;
    if (clockInAt !== undefined && !nextIn) {
      return { error: { status: 400, error: 'That clock-in time is not a valid timestamp.', code: 'CLOCK_IN_INVALID' } };
    }
    if (clockOutAt !== undefined && clockOutAt !== null && !nextOut) {
      return { error: { status: 400, error: 'That clock-out time is not a valid timestamp.', code: 'CLOCK_OUT_INVALID' } };
    }
    if (nextIn && nextOut && new Date(nextOut).getTime() < new Date(nextIn).getTime()) {
      return { error: { status: 400, error: 'The clock-out is before the clock-in.', code: 'CLOCK_OUT_BEFORE_IN' } };
    }

    const at = nowIso();
    const actorName = actor.name || actor.email;
    if (adjustment) {
      // The ORIGINAL values are kept on the row, never overwritten without a
      // trace. A second adjustment keeps the first original: "what was clocked"
      // has one answer however many times the row is corrected.
      if (!log.adjusted) {
        log.original_clock_in = log.clock_in_at;
        log.original_clock_out = log.clock_out_at;
        log.original_total_minutes = log.total_minutes;
      }
      log.adjusted = true;
      log.adjustment_request_id = adjustment.requestId;
      log.adjusted_by_id = adjustment.requestedById;
      log.adjusted_by_name = adjustment.requestedByName;
      log.approved_by_id = actor.id;
      log.approved_by_name = actorName;
      log.adjusted_at = at;
      log.adjustment_reason = String(reason).slice(0, 1000);
    }
    log.clock_in_at = nextIn;
    log.clock_out_at = nextOut;
    log.total_minutes = sched.totalMinutes(nextIn, nextOut);
    log.edited = true;
    log.edit_reason = String(reason).slice(0, 1000);
    log.edited_by = actor.id;
    log.edited_by_name = actorName;
    log.edited_at = at;
    log.flags = Array.from(new Set((log.flags || []).concat(adjustment ? 'adjusted_on_request' : 'admin_edited')));
    logs[idx] = log;
    await db.set('time_logs', logs);

    const after = { clockInAt: log.clock_in_at, clockOutAt: log.clock_out_at, totalMinutes: log.total_minutes };

    // Append-only edit trail alongside the activity entry, so the sequence of
    // corrections survives even if the log row is corrected again.
    const edits = await readRows('time_log_edits');
    edits.push({
      id: uuidv4(), time_log_id: log.id, before, after, reason: log.edit_reason,
      kind: adjustment ? 'adjustment_request' : 'admin_edit',
      adjustment_request_id: adjustment ? adjustment.requestId : null,
      by: actor.id, by_name: actorName, at
    });
    await db.set('time_log_edits', edits);
    return { log, before, after };
  };

  // PUT /api/scheduling/time-logs/:id — Super Admin correction. A REASON IS
  // MANDATORY, and the before/after goes to the activity log. There is no path
  // that edits a time log without leaving that trail. A manager or care
  // coordinator raises an adjustment request instead (below).
  router.put('/api/scheduling/time-logs/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const body = req.body || {};
      const reason = String(body.reason || '').trim();
      if (!reason) {
        return res.status(400).json({ error: 'A time-log edit needs a reason.', code: 'EDIT_REASON_REQUIRED' });
      }
      const out = await applyTimeLogEdit({
        timeLogId: req.params.id, clockInAt: body.clockInAt, clockOutAt: body.clockOutAt, reason, actor: req.user
      });
      if (out.error) return res.status(out.error.status).json({ error: out.error.error, code: out.error.code });
      const { log, before, after } = out;

      await logActivity(req.user.id, log.edited_by_name, 'time_log_edited', 'time_log', log.id,
        { reason: log.edit_reason, before, after, caregiverId: log.caregiver_id, shiftId: log.shift_id });

      // Deliberately HERE and not inside applyTimeLogEdit, which is also the
      // writer an APPROVED adjustment request comes through — and that path
      // already emails `time_adjustment_decided`. Putting it in the shared
      // writer would send two emails for one correction.
      try {
        const notice = notifier();
        if (notice) {
          const who = (await getUsers()).find(u => u && u.id === log.caregiver_id);
          if (who) {
            await notice.timeLogChanged({
              user: who, when: time.fmtDateTime(log.clock_in_at),
              clientName: log.client_name || null, reason: log.edit_reason, created: false,
              ctaUrl: links.payFor(who), actorId: req.user.id, logId: log.id
            });
          }
        }
      } catch (e) { console.error('[SHIFT] time-log edit notice failed (non-fatal):', e.message); }

      res.json({ timeLog: publicTimeLog(log), before, after });
    } catch (error) {
      console.error('Time-log edit error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ---- TIME ADJUSTMENT REQUESTS (owner, 2026-11-03) ------------------------
  // A manager or care coordinator who finds a wrong time log asks for it to be
  // corrected; the Super Admin approves or declines. Approving applies the
  // change through applyTimeLogEdit, the same writer the admin's own edit
  // uses. Nothing else applies a request.
  const ADJUSTMENT_STATUSES = Object.freeze(['pending', 'approved', 'declined']);
  const publicAdjustment = (r) => r && ({
    id: r.id, timeLogId: r.time_log_id, shiftId: r.shift_id,
    caregiverId: r.caregiver_id, caregiverName: r.caregiver_name || null, clientName: r.client_name || null,
    requestedById: r.requested_by_id, requestedByName: r.requested_by_name, requestedByRole: r.requested_by_role,
    requestedAt: r.requested_at,
    currentClockIn: r.current_clock_in, currentClockOut: r.current_clock_out,
    requestedClockIn: r.requested_clock_in, requestedClockOut: r.requested_clock_out,
    reason: r.reason, status: r.status,
    decidedById: r.decided_by_id, decidedByName: r.decided_by_name, decidedAt: r.decided_at,
    decisionNote: r.decision_note, history: r.history || []
  });

  // Raise a request to change a time log's times. One function for a manager
  // or care coordinator (any log) and an employee (their own hours, from their
  // timesheet: owner, 2026-11-13). It refuses or returns the stored request.
  const raiseAdjustment = async ({ timeLogId, body, actor, ownOnly }) => {
    body = body || {};
    const reason = String(body.reason || '').trim();
    if (!reason) return { status: 400, error: 'Say why this time needs changing.', code: 'ADJUSTMENT_REASON_REQUIRED' };
    const logs = await readRows('time_logs');
    const log = logs.find(l => l && l.id === timeLogId);
    if (!log || (ownOnly && String(log.caregiver_id) !== String(actor.id))) return { status: 404, error: 'Time log not found.', code: 'TIME_LOG_NOT_FOUND' };
    if (log.payroll_run_id) {
      return { status: 409, error: 'These hours were paid in an approved payroll run and are locked. A correction goes on the next payroll as an adjustment.', code: 'TIME_LOG_PAYROLL_LOCKED' };
    }
    const reqIn = body.clockInAt !== undefined ? isoOrNull(body.clockInAt) : log.clock_in_at;
    const reqOut = body.clockOutAt !== undefined ? isoOrNull(body.clockOutAt) : log.clock_out_at;
    if (body.clockInAt !== undefined && !reqIn) return { status: 400, error: 'That clock-in time is not a valid timestamp.', code: 'CLOCK_IN_INVALID' };
    if (body.clockOutAt !== undefined && body.clockOutAt !== null && !reqOut) return { status: 400, error: 'That clock-out time is not a valid timestamp.', code: 'CLOCK_OUT_INVALID' };
    if (reqIn && reqOut && new Date(reqOut).getTime() < new Date(reqIn).getTime()) return { status: 400, error: 'The clock-out is before the clock-in.', code: 'CLOCK_OUT_BEFORE_IN' };
    if (reqIn === log.clock_in_at && reqOut === log.clock_out_at) return { status: 400, error: 'Those are the times already on the log.', code: 'ADJUSTMENT_NO_CHANGE' };

    const rows = await readRows('time_log_adjustment_requests');
    const open = rows.find(r => r && r.time_log_id === log.id && r.status === 'pending');
    if (open) {
      return {
        status: 409, error: `${open.requested_by_name} already asked for this time to be changed on ${time.fmtDateTime(open.requested_at)}. It is waiting on the Super Admin.`,
        code: 'ADJUSTMENT_ALREADY_PENDING', request: publicAdjustment(open)
      };
    }

    const at = nowIso();
    const role = ownOnly ? 'self' : accountTypes.accountTypeOf(actor);
    const row = {
      id: uuidv4(),
      time_log_id: log.id,
      shift_id: log.shift_id || null,
      caregiver_id: log.caregiver_id,
      caregiver_name: log.caregiver_name || null,
      client_name: log.client_name || null,
      requested_by_id: actor.id,
      requested_by_name: actor.name || actor.email,
      requested_by_role: role,
      requested_at: at,
      current_clock_in: log.clock_in_at,
      current_clock_out: log.clock_out_at,
      requested_clock_in: reqIn,
      requested_clock_out: reqOut,
      reason: reason.slice(0, 1000),
      status: 'pending',
      decided_by_id: null, decided_by_name: null, decided_at: null, decision_note: null,
      // Append-only status trail.
      history: [{ status: 'pending', at, byId: actor.id, byName: actor.name || actor.email }]
    };
    rows.push(row);
    await db.set('time_log_adjustment_requests', rows);

    await logActivity(actor.id, row.requested_by_name, 'time_log_adjustment_requested', 'time_log', log.id, {
      requestId: row.id, role, caregiverId: log.caregiver_id,
      current: { clockInAt: row.current_clock_in, clockOutAt: row.current_clock_out },
      requested: { clockInAt: reqIn, clockOutAt: reqOut }
    });

    // The reason stays in the app: it can name a client.
    const who = ownOnly ? `${row.requested_by_name} asked to change their own clocked time` : `${row.requested_by_name} asked to change ${row.caregiver_name || 'a caregiver'}'s clocked time`;
    for (const admin of (await getUsers()).filter(u => u.role === ROLES.ADMIN && u.email && u.accountStatus !== 'inactive')) {
      await queueNotification('time_adjustment_requested', admin.id, admin.email, admin.name,
        {
          subject: 'A time adjustment is waiting for your approval',
          body: `${who} for ${time.fmtDateTime(row.current_clock_in)}. Nothing changes until you approve it. Open Payroll, then Timesheets, or Staff Scheduling to decide.`,
          ctaUrl: links.PATHS.SCHEDULING, ctaLabel: 'Open scheduling'
        },
        { relatedEntityId: `${row.id}:requested`, relatedEntityType: 'time_log', createdBy: actor.id });
    }
    return { row };
  };
  const sendRaised = (res, out) => (out.error
    ? res.status(out.status).json({ error: out.error, code: out.code, ...(out.request ? { request: out.request } : {}) })
    : res.json({ request: publicAdjustment(out.row), message: 'Sent to the Super Admin. The time does not change until they approve it.' }));

  // POST /api/scheduling/time-logs/:id/adjustment-requests — a manager or
  // care coordinator raises one.
  router.post('/api/scheduling/time-logs/:id/adjustment-requests', authenticateToken, requireScheduleManager, async (req, res) => {
    try { sendRaised(res, await raiseAdjustment({ timeLogId: req.params.id, body: req.body, actor: req.user })); }
    catch (error) { console.error('Adjustment request error:', error); res.status(500).json({ error: 'Server error' }); }
  });

  // POST /api/my/time-logs/:id/adjustment-requests — an employee asks for
  // their OWN hours to be changed, from their timesheet (owner, 2026-11-13).
  // Someone else's log reads as not found.
  router.post('/api/my/time-logs/:id/adjustment-requests', authenticateToken, async (req, res) => {
    try { sendRaised(res, await raiseAdjustment({ timeLogId: req.params.id, body: req.body, actor: req.user, ownOnly: true })); }
    catch (error) { console.error('Own adjustment request error:', error); res.status(500).json({ error: 'Server error' }); }
  });

  // GET /api/scheduling/adjustment-requests — the queue. Managers and
  // coordinators see every request (so nobody raises a second one); the Super
  // Admin works from the same list.
  router.get('/api/scheduling/adjustment-requests', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      let rows = await readRows('time_log_adjustment_requests');
      const status = req.query.status ? String(req.query.status) : null;
      if (status && ADJUSTMENT_STATUSES.includes(status)) rows = rows.filter(r => r.status === status);
      if (req.query.timeLogId) rows = rows.filter(r => r.time_log_id === String(req.query.timeLogId));
      rows = rows.slice().sort((a, b) => {
        // Pending first, oldest first within it: the one waiting longest is
        // the one most likely forgotten.
        if ((a.status === 'pending') !== (b.status === 'pending')) return a.status === 'pending' ? -1 : 1;
        return a.status === 'pending'
          ? String(a.requested_at).localeCompare(String(b.requested_at))
          : String(b.requested_at).localeCompare(String(a.requested_at));
      });
      res.json({
        requests: rows.slice(0, 500).map(publicAdjustment),
        pendingCount: rows.filter(r => r.status === 'pending').length,
        canDecide: isAdmin(req.user)
      });
    } catch (error) {
      console.error('Adjustment list error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // POST /api/scheduling/adjustment-requests/:id/decide — Super Admin only.
  router.post('/api/scheduling/adjustment-requests/:id/decide', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const body = req.body || {};
      const decision = String(body.decision || '').trim();
      if (!['approved', 'declined'].includes(decision)) {
        return res.status(400).json({ error: 'Choose approved or declined.', code: 'ADJUSTMENT_DECISION_INVALID' });
      }
      const note = String(body.note || '').trim().slice(0, 1000) || null;
      const rows = await readRows('time_log_adjustment_requests');
      const idx = rows.findIndex(r => r && r.id === req.params.id);
      if (idx === -1) return res.status(404).json({ error: 'Adjustment request not found.', code: 'ADJUSTMENT_NOT_FOUND' });
      const row = rows[idx];
      if (row.status !== 'pending') {
        return res.status(409).json({ error: `This request was already ${row.status}.`, code: 'ADJUSTMENT_ALREADY_DECIDED' });
      }

      let timeLog = null;
      if (decision === 'approved') {
        // A log corrected since the request was raised is a different log: the
        // requester reasoned about times that are no longer on it.
        const current = (await readRows('time_logs')).find(l => l && l.id === row.time_log_id);
        if (!current) return res.status(404).json({ error: 'That time log no longer exists.', code: 'TIME_LOG_NOT_FOUND' });
        if (current.clock_in_at !== row.current_clock_in || current.clock_out_at !== row.current_clock_out) {
          return res.status(409).json({
            error: 'This time log has changed since the request was raised. Decline it and ask for a new one.',
            code: 'ADJUSTMENT_STALE'
          });
        }
        const out = await applyTimeLogEdit({
          timeLogId: row.time_log_id,
          clockInAt: row.requested_clock_in, clockOutAt: row.requested_clock_out,
          reason: row.reason, actor: req.user,
          adjustment: { requestId: row.id, requestedById: row.requested_by_id, requestedByName: row.requested_by_name }
        });
        if (out.error) return res.status(out.error.status).json({ error: out.error.error, code: out.error.code });
        timeLog = out.log;
        await logActivity(req.user.id, req.user.name || req.user.email, 'time_log_edited', 'time_log', timeLog.id, {
          reason: timeLog.edit_reason, before: out.before, after: out.after,
          caregiverId: timeLog.caregiver_id, shiftId: timeLog.shift_id, adjustmentRequestId: row.id
        });
      }

      const at = nowIso();
      row.status = decision;
      row.decided_by_id = req.user.id;
      row.decided_by_name = req.user.name || req.user.email;
      row.decided_at = at;
      row.decision_note = note;
      row.history = (row.history || []).concat({ status: decision, at, byId: req.user.id, byName: row.decided_by_name, note });
      // Re-read before writing, so a request raised meanwhile is not dropped.
      const fresh = await readRows('time_log_adjustment_requests');
      const fi = fresh.findIndex(r => r && r.id === row.id);
      if (fi === -1) fresh.push(row); else fresh[fi] = row;
      await db.set('time_log_adjustment_requests', fresh);

      await logActivity(req.user.id, row.decided_by_name, `time_log_adjustment_${decision}`, 'time_log', row.time_log_id, {
        requestId: row.id, requestedById: row.requested_by_id, caregiverId: row.caregiver_id, note
      });

      const requester = (await getUsers()).find(u => u.id === row.requested_by_id);
      if (requester && requester.email) {
        await queueNotification('time_adjustment_decided', requester.id, requester.email, requester.name,
          {
            subject: decision === 'approved' ? 'Your time adjustment was approved' : 'Your time adjustment was declined',
            body: decision === 'approved'
              ? `The Super Admin approved your change to ${row.caregiver_name || 'the caregiver'}'s time for ${time.fmtDateTime(row.current_clock_in)}. The time log now shows the new times and keeps the originals.`
              : `The Super Admin declined your change to ${row.caregiver_name || 'the caregiver'}'s time for ${time.fmtDateTime(row.current_clock_in)}.${note ? ` Their note: "${note}".` : ''} The time log is unchanged.`,
            ctaUrl: links.PATHS.SCHEDULING, ctaLabel: 'Open scheduling'
          },
          { relatedEntityId: `${row.id}:${decision}`, relatedEntityType: 'time_log', createdBy: req.user.id });
      }

      res.json({ request: publicAdjustment(row), timeLog: timeLog ? publicTimeLog(timeLog) : null });
    } catch (error) {
      console.error('Adjustment decision error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ---- Payroll and billing rows ------------------------------------------
  // ONE builder for each, read by the CSV export (Super Admin) and by the JSON
  // view (manager, care coordinator). Two copies of "what payroll says" would
  // be two answers to the same question the first time one of them changed.
  const dateRangeError = (from, to) => {
    if (!sched.isIsoDate(from) || !sched.isIsoDate(to)) {
      return { status: 400, error: 'Give a from and to date (YYYY-MM-DD).', code: 'DATE_RANGE_REQUIRED' };
    }
    if (to < from) return { status: 400, error: 'The end date is before the start date.', code: 'DATE_RANGE_INVERTED' };
    return null;
  };

  // The adjustment columns (owner, 2026-11-03). The caregiver who worked the
  // shift stays the subject of the row; these say the time was changed, from
  // what, by whom and who approved it. An unadjusted row reads "no" and blanks.
  const adjustmentCells = (l) => {
    if (!l || !l.adjusted) {
      return { adjusted: 'no', originalHours: '', adjustedBy: '', approvedBy: '', adjustedAt: '', adjustmentReason: '' };
    }
    const local = sched.csvLocalDate(l.clock_in_at);
    return {
      adjusted: 'yes',
      originalHours: sched.minutesToHours(l.original_total_minutes),
      adjustedBy: l.adjusted_by_name || '',
      approvedBy: l.approved_by_name || '',
      adjustedAt: l.adjusted_at ? `${sched.csvDate(l.adjusted_at)} ${sched.csvTime(l.adjusted_at, local)}` : '',
      adjustmentReason: l.adjustment_reason || ''
    };
  };

  // ---- WHAT A CORRECTION LOOKS LIKE ON THE SHEET ---------------------------
  // `applyShiftEdit` already moves the time log's copy of the schedule and
  // stamps WHO corrected it and WHEN. Until now nothing read those stamps, so
  // a shift corrected after it started or concluded produced two sheets that
  // quietly disagreed with the board and with each other. These cells are that
  // stamp, on every row of both exports.
  const scheduleCells = (l) => ({
    scheduledHours: sched.minutesToHours(sched.scheduledMinutes(l)),
    hoursMatch: sched.hoursVsSchedule(l),
    // Stamped with its OWN date as the reference, so `csvTime` does not
    // month/day-prefix a time that already sits beside its date — a
    // correction is almost always on a different day than the visit, which
    // would have made every one of these cells read "11/6/2026 11/6 4:12 PM".
    scheduleCorrected: l.schedule_corrected_at
      ? `${sched.csvDate(l.schedule_corrected_at)} ${sched.csvTime(l.schedule_corrected_at, sched.csvLocalDate(l.schedule_corrected_at))}`
      : '',
    scheduleCorrectedBy: l.schedule_corrected_by_name || ''
  });

  // The stored flags, plus the one condition no flag records: a schedule
  // corrected onto a DIFFERENT Georgia day than the clock. Derived for the
  // sheet rather than written onto the row, because it is not an observation
  // of the visit — it is a statement about two records of it disagreeing.
  const flagsCell = (l) => {
    const flags = (l.flags || []).slice();
    if (sched.scheduleDateMoved(l) && !flags.includes('schedule_date_moved')) flags.push('schedule_date_moved');
    return flags.join(' ');
  };

  // ---- A VISIT THAT HAPPENED AND WAS NEVER CLOCKED INTO -------------------
  // Both exports are built from time logs, so a shift the board calls
  // completed with no log at all appeared in NEITHER sheet: the caregiver
  // unpaid, the client unbilled, and nothing anywhere saying a visit was
  // missing. Silence is the worst of the available answers — a blank cell is a
  // question somebody answers, a missing row is one nobody asks.
  //
  // It is a row now, dated by the shift's own Georgia date, carrying the
  // SCHEDULED hours so the size of the gap is visible and NO actual hours at
  // all, because nothing was recorded and a number here would be an invention.
  const SHIFTS_OWED_HOURS = Object.freeze(['in_progress', 'completed']);
  const shiftsWithNoTimeLog = (shiftRows, logs, statuses) => {
    const logged = new Set((logs || []).filter(l => l && l.shift_id).map(l => String(l.shift_id)));
    return (shiftRows || []).filter(s => s && s.id && statuses.includes(s.status) && !logged.has(String(s.id)));
  };
  // Shaped exactly like a time log so every shared cell builder above reads it
  // without a second code path. A second shape here is how one export starts
  // reporting what the other does not.
  const pseudoLog = (s, usersById) => {
    const holder = s.caregiver_id ? usersById.get(s.caregiver_id) : null;
    return {
      id: null, shift_id: s.id, no_time_log: true,
      caregiver_id: s.caregiver_id || null,
      caregiver_name: s.caregiver_name || (holder && holder.name) || '',
      client_id: s.client_id, client_name: s.client_name || '',
      // The HOLDER's licence, never the shift's requirement: those are
      // different facts and the sheets report the person.
      license_level: (holder && holder.licenseLevel) || null,
      clock_in_at: null, clock_out_at: null, total_minutes: null,
      scheduled_start: s.start, scheduled_end: s.end,
      flags: ['no_time_log'],
      schedule_corrected_at: s.edited_at || null,
      schedule_corrected_by_name: s.edited_by_name || null
    };
  };

  // Oldest first, by the date the row belongs on. A row with no clock falls
  // back to its schedule, so `clock_in_at` alone cannot order the list.
  const byRowDate = (a, b) =>
    String(sched.exportRowDate(a)).localeCompare(String(sched.exportRowDate(b))) ||
    String(a.clock_in_at || a.scheduled_start || '').localeCompare(String(b.clock_in_at || b.scheduled_start || ''));

  const buildPayrollRows = async (from, to) => {
    const allLogs = await readRows('time_logs');

    // Resolve each row's pay rate (owner request, 2026-09-13). A pay rate
    // that payroll never reads is a number stored and left inert — the exact
    // trap the competency ceiling was, one week earlier in this same repo.
    const allUsers = await getUsers();
    const usersById = new Map(allUsers.map(u => [u.id, u]));
    const shiftRows = await readRows('shifts');
    const shiftsById = new Map(shiftRows.filter(r => r && r.id).map(r => [r.id, r]));
    // What payroll itself reads, so this file and a payroll run cannot
    // disagree: the pay settings (two schedules), each person's payroll
    // profile (staff are paid at its rate), and the runs that paid a row.
    const payrollSettings = { ...ptax.DEFAULT_SETTINGS, ...((await db.get('payroll_settings')) || {}) };
    const payrollProfiles = (await db.get('payroll_profiles')) || {};
    const profileOf = (uid) => payrollProfiles[String(uid)] || pprof.defaultProfile(usersById.get(uid) || { id: uid });
    const runsById = new Map(((await db.get('payroll_runs')) || []).filter(r => r && r.id).map(r => [r.id, r]));
    const isStaffRow = (l) => l.kind === 'staff' || (!l.shift_id && !l.client_id);
    const staffRate = (p) => {
      if (p && p.payType === 'salary') return { rate: null, source: 'salary (clocked time is covered)' };
      if (p && p.hourlyRateCents > 0) return { rate: p.hourlyRateCents / 100, source: 'payroll profile' };
      return { rate: null, source: 'not set' };
    };

    // Filtered on the date the shift happened in GEORGIA, not in UTC. A 9pm
    // Georgia clock-in is already tomorrow in UTC, so a UTC-date filter both
    // dropped the last evening of the range and pulled in the evening before
    // it — and then handed the wrong date to the pay period.
    // A shift cancelled after it was clocked no longer pays (owner, 2026-11-27).
    const shiftIdx = sched.shiftIndex(shiftRows);
    const logs = allLogs
      .filter(l => !sched.hoursVoidedByCancel(l, shiftIdx))
      .concat(shiftsWithNoTimeLog(shiftRows, allLogs, SHIFTS_OWED_HOURS).map(s => pseudoLog(s, usersById)))
      .filter(l => {
        const d = sched.exportRowDate(l);
        return !!d && d >= from && d <= to;
      }).sort(byRowDate);

    return logs.map(l => {
      const shiftDate = sched.exportRowDate(l);
      const staffRow = isStaffRow(l);
      const profile = profileOf(l.caregiver_id);
      const schedule = pprof.scheduleFor(profile);
      const period = shiftDate ? ptax.periodFor(shiftDate, payrollSettings, schedule) : { start: '', end: '' };
      // Staff time: the payroll profile's rate, as a payroll run pays it.
      // Caregiver time: shift rate → this caregiver's rate for this client →
      // their base rate.
      const resolved = staffRow ? staffRate(profile) : cg.resolvePayRate(
        usersById.get(l.caregiver_id),
        l.client_id,
        shiftsById.get(l.shift_id)
      );
      const run = l.payroll_run_id ? runsById.get(l.payroll_run_id) : null;
      const hoursNum = sched.minutesToHours(l.total_minutes);
      // An unset rate prints EMPTY, never 0.00 — a blank cell is a question
      // for whoever runs payroll; a zero is an answer, and the wrong one.
      // Same for an open shift, where hours is null rather than zero.
      const gross = (resolved.rate !== null && hoursNum !== null && hoursNum !== undefined)
        ? (Math.round(resolved.rate * Number(hoursNum) * 100) / 100).toFixed(2)
        : '';
      return {
        timeLogId: l.id,
        // A gap row has no time log, so `timeLogId` is null on it. The screen
        // keys its table rows on this, and two gap rows sharing a null key is
        // a React key collision — so every row carries its own stable key.
        rowKey: l.id || `shift:${l.shift_id}`,
        caregiverId: l.caregiver_id,
        payRate: resolved.rate === null ? '' : resolved.rate.toFixed(2),
        payRateSource: resolved.rate === null ? (staffRow ? resolved.source : 'not set') : resolved.source,
        grossPay: gross,
        caregiverName: l.caregiver_name,
        // Caregiver (clocked on a client shift) or W-2 staff (no shift).
        workerType: staffRow ? 'W-2 staff' : 'Caregiver',
        licenseLevel: l.staff_role ? sched.staffRoleLabel(l.staff_role) || l.staff_role
          : (l.license_level ? cg.LICENSE_LABELS[l.license_level] || l.license_level : ''),
        clientName: l.client_name,
        shiftDate: sched.csvDate(l.clock_in_at || l.scheduled_start),
        scheduledStart: sched.csvTime(l.scheduled_start, shiftDate),
        scheduledEnd: sched.csvTime(l.scheduled_end, shiftDate),
        clockInAt: sched.csvTime(l.clock_in_at, shiftDate),
        clockOutAt: sched.csvTime(l.clock_out_at, shiftDate),
        hours: hoursNum,
        ...scheduleCells(l),
        ...adjustmentCells(l),
        flags: flagsCell(l),
        edited: l.edited ? 'yes' : '',
        editReason: l.edit_reason || '',
        source: l.no_time_log ? 'No time recorded' : (l.entered_manually ? 'Manual entry' : 'Clocked'),
        enteredBy: l.entered_manually ? (l.entered_by_name || '') : '',
        payPeriodStart: period.start,
        payPeriodEnd: period.end,
        paySchedule: ptax.PAY_SCHEDULES[schedule] ? `${ptax.PAY_SCHEDULES[schedule].label} (${period.frequency === 'weekly' ? 'weekly' : 'every two weeks'})` : '',
        payrollRun: run ? `${run.status === 'paid' ? 'Paid' : 'Approved'} · pay date ${run.period && run.period.payDate}` : (l.payroll_run_id ? 'Paid' : '')
      };
    });
  };

  // What gets INVOICED, which is a different question from payroll: one line
  // per visit, grouped by client.
  //
  // A visit still in progress has no final hours and is NOT listed — a
  // half-open visit on an invoice is a credit note waiting to happen, and that
  // rule stands. What changed is what happens to a visit the board calls
  // COMPLETED whose hours are missing: it used to be dropped silently, so a
  // caregiver who forgot to clock out, or never clocked in, left the client
  // unbilled with nothing on the sheet to say so. Such a visit is listed now
  // with its Billable Hours cell EMPTY — the protection was never the missing
  // row, it was the absence of a number — and 'Hours vs Schedule' says why.
  const buildBillingRows = async (from, to, onlyClient) => {
    const visitLogs = await readRows('caregiver_visit_logs');
    const documentedShiftIds = new Set(visitLogs.filter(v => v && v.shift_id).map(v => String(v.shift_id)));
    const allLogs = await readRows('time_logs');
    const shiftRows = await readRows('shifts');
    const shiftsById = new Map(shiftRows.filter(r => r && r.id).map(r => [r.id, r]));
    const usersById = new Map((await getUsers()).map(u => [u.id, u]));
    const concluded = (l) => {
      const s = shiftsById.get(l.shift_id);
      return !!(s && s.status === 'completed');
    };
    // What billing needs beside the hours (owner, 2026-11-15): the client's
    // agreed rate, what the hours bill at, whether the caregiver's timesheet
    // is approved, and the invoice the shift is on.
    const approval = invoiceRuns.approvalIndex(await readRows('payroll_timesheets'), await readRows('payroll_runs'));
    const invoiceOf = new Map();
    for (const inv of await readRows('patient_invoices')) {
      if (!inv || inv.status === 'void') continue;
      for (const ln of inv.lines || []) if (ln && ln.timeLogId) invoiceOf.set(String(ln.timeLogId), inv.displayNumber || inv.number);
    }
    const rateCentsOf = (clientId) => {
      const ra = (usersById.get(clientId) || {}).rateAgreement || {};
      const c = Math.round(Number(String(ra.hourlyRate || '').replace(/[$,\s]/g, '')) * 100);
      return c > 0 ? c : null;
    };
    const APPROVAL_LABEL = { paid: 'Paid in payroll', approved: 'Approved', changed: 'Changed since approved', waiting: 'Not approved yet' };

    const shiftIdx = sched.shiftIndex(shiftRows);
    const logs = allLogs
      .filter(l => l && (l.clock_out_at || concluded(l)) && !sched.hoursVoidedByCancel(l, shiftIdx))
      .concat(shiftsWithNoTimeLog(shiftRows, allLogs, ['completed']).map(s => pseudoLog(s, usersById)))
      .filter(l => {
        // A W-2 staff member's hours (no shift, no client) are payroll, never
        // a client invoice line (owner, 2026-11-08).
        if (!l.client_id || l.kind === 'staff') return false;
        if (onlyClient && String(l.client_id) !== onlyClient) return false;
        const d = sched.exportRowDate(l);   // Georgia's date, not UTC's
        return !!d && d >= from && d <= to;
      }).sort((a, b) =>
        String(a.client_name || '').localeCompare(String(b.client_name || '')) || byRowDate(a, b));

    return logs.map(l => {
      const rowDate = sched.exportRowDate(l);
      return {
        timeLogId: l.id,
        rowKey: l.id || `shift:${l.shift_id}`,
        caregiverId: l.caregiver_id,
        clientName: l.client_name,
        serviceDate: sched.csvDate(l.clock_in_at || l.scheduled_start),
        caregiverName: l.caregiver_name,
        licenseLevel: l.license_level ? cg.LICENSE_LABELS[l.license_level] || l.license_level : '',
        scheduledStart: sched.csvTime(l.scheduled_start, rowDate),
        scheduledEnd: sched.csvTime(l.scheduled_end, rowDate),
        clockInAt: sched.csvTime(l.clock_in_at, rowDate),
        clockOutAt: sched.csvTime(l.clock_out_at, rowDate),
        hours: sched.minutesToHours(l.total_minutes),
        ...scheduleCells(l),
        ...adjustmentCells(l),
        // Says what the GPS check could actually establish, never more: an
        // unverifiable clock-in is not the same claim as a verified one, and
        // an invoice should not blur them.
        verification: (l.clock_in_geofence && l.clock_in_geofence.verdict) || 'unverifiable',
        documented: documentedShiftIds.has(String(l.shift_id)) ? 'yes' : 'no',
        ...(() => {
          const rate = rateCentsOf(l.client_id);
          const mins = Number(l.total_minutes) || 0;
          const state = l.id && l.clock_out_at ? invoiceRuns.approvalOf({ timeLogId: l.id, caregiverId: l.caregiver_id, minutes: mins, serviceDate: rowDate }, approval) : 'waiting';
          return {
            clientRate: rate ? (rate / 100).toFixed(2) : '',
            billedAmount: rate && mins ? (phcInvoices.amountFromMinutes(mins, rate) / 100).toFixed(2) : '',
            timesheet: APPROVAL_LABEL[state] || '',
            invoice: (l.id && invoiceOf.get(String(l.id))) || ''
          };
        })()
      };
    });
  };

  // GET /api/scheduling/payroll.csv — the FILE, Super Admin only.
  // The hours file is payroll's: the Super Admin, or a payroll preparer
  // (the Payroll module granted in the Modules grid, owner 2026-11-13).
  const requireHoursExport = (req, res, next) => (req.user && (req.user.role === ROLES.ADMIN || accountTypes.hasModule(req.user, 'payroll')) ? next() : requireAdmin(req, res, next));
  router.get('/api/scheduling/payroll.csv', authenticateToken, requireHoursExport, async (req, res) => {
    try {
      const from = String(req.query.from || '');
      const to = String(req.query.to || '');
      const bad = dateRangeError(from, to);
      if (bad) return res.status(bad.status).json({ error: bad.error, code: bad.code });
      const rows = await buildPayrollRows(from, to);

      await logActivity(req.user.id, req.user.name || req.user.email, 'payroll_csv_exported', 'time_log', null,
        { from, to, rows: rows.length });

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', contentDisposition('attachment', `gfc_payroll_${from}_to_${to}.csv`));
      res.send(sched.toPayrollCsv(rows));
    } catch (error) {
      console.error('Payroll CSV error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/payroll — the same rows as JSON, to READ on screen.
  // Managers and care coordinators see the numbers; only the Super Admin
  // downloads a file (owner, 2026-11-03). Individual pay rates are included,
  // per the owner's assumed decision; drop the rate columns here if that
  // changes. Each view is audited like the export.
  router.get('/api/scheduling/payroll', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const from = String(req.query.from || '');
      const to = String(req.query.to || '');
      const bad = dateRangeError(from, to);
      if (bad) return res.status(bad.status).json({ error: bad.error, code: bad.code });
      const rows = await buildPayrollRows(from, to);
      await logActivity(req.user.id, req.user.name || req.user.email, 'payroll_viewed', 'time_log', null,
        { from, to, rows: rows.length, role: accountTypes.accountTypeOf(req.user) });
      res.json({ from, to, columns: sched.PAYROLL_CSV_COLUMNS, rows, canExport: isAdmin(req.user) });
    } catch (error) {
      console.error('Payroll view error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/billing.csv — the FILE, Super Admin only.
  router.get('/api/scheduling/billing.csv', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const from = String(req.query.from || '');
      const to = String(req.query.to || '');
      const bad = dateRangeError(from, to);
      if (bad) return res.status(bad.status).json({ error: bad.error, code: bad.code });
      const onlyClient = req.query.clientId ? String(req.query.clientId) : null;
      const rows = await buildBillingRows(from, to, onlyClient);

      await logActivity(req.user.id, req.user.name || req.user.email, 'billing_csv_exported', 'time_log', null,
        { from, to, clientId: onlyClient, rows: rows.length });

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', contentDisposition('attachment', `gfc_billing_${from}_to_${to}.csv`));
      res.send(sched.toPayrollCsv(rows, sched.BILLING_CSV_COLUMNS));
    } catch (error) {
      console.error('Billing CSV error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/billing — the same rows as JSON, read-only on screen.
  router.get('/api/scheduling/billing', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const from = String(req.query.from || '');
      const to = String(req.query.to || '');
      const bad = dateRangeError(from, to);
      if (bad) return res.status(bad.status).json({ error: bad.error, code: bad.code });
      const onlyClient = req.query.clientId ? String(req.query.clientId) : null;
      const rows = await buildBillingRows(from, to, onlyClient);
      await logActivity(req.user.id, req.user.name || req.user.email, 'billing_viewed', 'time_log', null,
        { from, to, clientId: onlyClient, rows: rows.length, role: accountTypes.accountTypeOf(req.user) });
      res.json({ from, to, columns: sched.BILLING_CSV_COLUMNS, rows, canExport: isAdmin(req.user) });
    } catch (error) {
      console.error('Billing view error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/my-hours.csv — a caregiver's OWN hours, for their own
  // records. Resolved from the token, so there is no id to pass and no other
  // caregiver's rows to reach. The date range is optional here (unlike
  // payroll): this is someone pulling their own timesheet, not a pay run.
  router.get('/api/scheduling/my-hours.csv', authenticateToken, requireSchedulableOrStaff, async (req, res) => {
    try {
      const from = req.query.from ? String(req.query.from) : '';
      const to = req.query.to ? String(req.query.to) : '';
      if (from && !sched.isIsoDate(from)) return res.status(400).json({ error: 'That start date is not YYYY-MM-DD.', code: 'DATE_INVALID' });
      if (to && !sched.isIsoDate(to)) return res.status(400).json({ error: 'That end date is not YYYY-MM-DD.', code: 'DATE_INVALID' });
      if (from && to && to < from) return res.status(400).json({ error: 'The end date is before the start date.', code: 'DATE_RANGE_INVERTED' });

      const allLogs = await readRows('time_logs');
      // Their own visits the office has NO hours for are included on purpose.
      // A caregiver finding their own unrecorded visit is the cheapest control
      // there is on unpaid work, and it was invisible to every sheet including
      // this one.
      const shiftRows = await readRows('shifts');
      const usersById = new Map((await getUsers()).map(u => [u.id, u]));
      const logs = allLogs
        .concat(shiftsWithNoTimeLog(shiftRows, allLogs, SHIFTS_OWED_HOURS).map(s => pseudoLog(s, usersById)))
        .filter(l => {
          if (!l || l.caregiver_id !== req.user.id) return false;
          const d = sched.exportRowDate(l);   // Georgia's date, not UTC's
          if (!d) return false;
          if (from && d < from) return false;
          if (to && d > to) return false;
          return true;
        }).sort(byRowDate);

      const rows = logs.map(l => {
        const rowDate = sched.exportRowDate(l);
        return {
          shiftDate: sched.csvDate(l.clock_in_at || l.scheduled_start),
          clientName: l.client_name,
          scheduledStart: sched.csvTime(l.scheduled_start, rowDate),
          scheduledEnd: sched.csvTime(l.scheduled_end, rowDate),
          clockInAt: sched.csvTime(l.clock_in_at, rowDate),
          clockOutAt: sched.csvTime(l.clock_out_at, rowDate),
          hours: sched.minutesToHours(l.total_minutes),
          scheduledHours: sched.minutesToHours(sched.scheduledMinutes(l)),
          flags: flagsCell(l),
          edited: l.edited ? 'yes' : ''
        };
      });

      await logActivity(req.user.id, req.user.name || req.user.email, 'caregiver_hours_exported', 'time_log', null,
        { from: from || null, to: to || null, rows: rows.length });

      const stamp = `${from || 'all'}_to_${to || 'today'}`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', contentDisposition('attachment', `my_hours_${stamp}.csv`));
      res.send(sched.toPayrollCsv(rows, sched.CAREGIVER_HOURS_CSV_COLUMNS));
    } catch (error) {
      console.error('Caregiver hours CSV error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/summary — the dashboard block (2026-09-13, owner request).
  //
  // One endpoint, one gate. The alternative was the admin hub calling four list
  // routes and doing the arithmetic itself, which would put a second copy of
  // "what counts as needing attention" in a page — and a dashboard that
  // disagrees with the screen it links to is worse than no dashboard.
  //
  // Every number is a THING SOMEONE MUST DO, not a vanity count, and each one
  // names where to go and answer it. Counts only: no client names, no
  // caregiver names, no addresses. A dashboard tile is a glance, and a glance
  // does not need PHI on it.
  router.get('/api/scheduling/summary', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const [shifts, logs, users] = await Promise.all([
        readRows('shifts'), readRows('time_logs'), getUsers()
      ]);
      const now = new Date();
      const dayStart = new Date(now); dayStart.setUTCHours(0, 0, 0, 0);
      const dayEnd = new Date(dayStart.getTime() + 86400000);
      const within = (v, a, b) => {
        const t = new Date(v).getTime();
        return isFinite(t) && t >= a.getTime() && t < b.getTime();
      };
      const live = shifts.filter(r => r && r.status);
      const clients = users.filter(u => u.role === ROLES.CLIENT);

      res.json({
        summary: {
          today: live.filter(r => within(r.start, dayStart, dayEnd)
            && ['confirmed', 'in_progress', 'completed'].includes(r.status)).length,
          inProgress: live.filter(r => r.status === 'in_progress').length,
          // Unfilled work: posted and nobody has taken it.
          openUnfilled: live.filter(r => r.status === 'open').length,
          // Pathway A — a caregiver claimed and is WAITING ON AN ADMIN.
          awaitingApproval: live.filter(r => r.status === 'claimed').length,
          // Pathway B — admin assigned and is waiting on the caregiver.
          awaitingAcceptance: live.filter(r => r.status === 'assigned').length,
          // A clock-in or clock-out that did not look right and nobody has
          // corrected. `admin_edited` means someone already dealt with it.
          flaggedTimeLogs: logs.filter(l => l && Array.isArray(l.flags)
            && l.flags.length > 0 && !l.flags.includes('admin_edited')).length,
          // Without coordinates a clock-in there can only ever be unverifiable.
          clientsMissingCoordinates: clients.filter(u => !sched.clientCoords(u)).length,
          clientCount: clients.length
        }
      });
    } catch (error) {
      console.error('Scheduling summary error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // GET /api/scheduling/caregivers — admin picker: who can hold a shift.
  router.get('/api/scheduling/caregivers', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const users = await getUsers();
      res.json({
        caregivers: users.filter(u => isSchedulable(u) && deactivated.isActive(u)).map(u => ({
          id: u.id, name: u.name,
          licenseLevel: cg.normalizeLevel(u.licenseLevel),
          licenseLabel: cg.LICENSE_LABELS[cg.normalizeLevel(u.licenseLevel)] || null,
          accountStatus: u.accountStatus || 'active',
          isClinician: !!u.hasClinicalAccess
        })),
        // Everyone else scheduled here (owner, 2026-11-09), by role.
        // Providers are not listed: they are on the EHR's clinical calendar.
        staff: users.filter(isStaffShiftWorker).map(u => ({
          id: u.id, name: u.name, role: accountTypes.accountTypeOf(u),
          roleLabel: sched.staffRoleLabel(accountTypes.accountTypeOf(u))
        })).sort((a, b) => String(a.name).localeCompare(String(b.name))),
        staffRoles: Object.entries(sched.STAFF_SHIFT_ROLES).map(([key, v]) => ({ key, label: v.label, clientVisits: v.clientVisits })),
        clients: users.filter(u => u.role === ROLES.CLIENT && deactivated.isActive(u)).map(u => ({
          id: u.id, name: u.name, careTier: u.careTier || null,
          geofenceRadiusMeters: sched.geofenceRadiusFor(u),
          hasCoordinates: !!sched.clientCoords(u),
          coordinates: sched.clientCoords(u),
          addressLine: addressLine(u)
        })),
        // WHAT THIS VIEWER MAY DO, answered by the server on every request.
        // Reading it off the login stored in the browser would mean a role an
        // admin narrowed this morning keeps its buttons until the next sign-in
        // — the trap `req.user.clinicalRole` was fixed for in 4.8. A manager is
        // told which controls are not theirs rather than handed buttons that
        // answer 403.
        access: {
          role: req.user.role,
          isManager: !!req.user.isManager,
          manageSchedule: isScheduleManager(req.user),
          managePay: isAdmin(req.user),
          manageLocations: isScheduleManager(req.user),
          // Managers and coordinators READ payroll and billing; only the Super
          // Admin downloads the file (owner, 2026-11-03).
          viewPay: isScheduleManager(req.user),
          exportPay: isAdmin(req.user),
          decideAdjustments: isAdmin(req.user),
          canOverrideGates: isAdmin(req.user)
        }
      });
    } catch (error) {
      console.error('Scheduling roster error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // PUT /api/scheduling/clients/:clientId/location — the office records the
  // client's address coordinates and, optionally, a geofence radius.
  //
  // This is the missing half of the geofence: the check exists, the data did
  // not, so every clock-in recorded `unverifiable` and there was nowhere in the
  // app to fix that. A manager or care coordinator may set it as well as the
  // Super Admin (owner decision, 2026-11-03): they set up the visits, so they
  // are the ones who find a clock-in landing as unverifiable. It still writes
  // ONLY the location fields, never the rest of the client record.
  router.put('/api/scheduling/clients/:clientId/location', authenticateToken, requireScheduleManager, async (req, res) => {
    try {
      const { valid, errors, clean } = sched.validateClientLocation(req.body);
      if (!valid) {
        return res.status(400).json({ error: errors[0].message, code: errors[0].code, errors });
      }

      const users = await getUsers();
      const idx = users.findIndex(u => u.id === req.params.clientId && u.role === ROLES.CLIENT);
      if (idx === -1) return res.status(404).json({ error: 'Client not found.', code: 'CLIENT_NOT_FOUND' });

      const before = sched.clientCoords(users[idx]);
      const address = { ...(users[idx].address && typeof users[idx].address === 'object' ? users[idx].address : {}) };
      if (clean.clearing) {
        delete address.lat;
        delete address.lng;
      } else {
        address.lat = clean.lat;
        address.lng = clean.lng;
      }
      users[idx].address = address;
      if (clean.radiusProvided) {
        if (clean.geofenceRadiusMeters === null) delete users[idx].geofenceRadiusMeters;
        else users[idx].geofenceRadiusMeters = clean.geofenceRadiusMeters;
      }

      await db.set('users', users);
      if (typeof deps.invalidateUsersCache === 'function') deps.invalidateUsersCache();

      // The audit entry records THAT the location changed and by whom, never the
      // coordinates: an activity log is not a second copy of where a patient lives.
      await logActivity(req.user.id, req.user.name || req.user.email, 'client_location_set', 'user', users[idx].id,
        {
          hadCoordinates: !!before,
          hasCoordinates: !!sched.clientCoords(users[idx]),
          cleared: clean.clearing,
          geofenceRadiusMeters: sched.geofenceRadiusFor(users[idx])
        });

      res.json({
        client: {
          id: users[idx].id, name: users[idx].name,
          hasCoordinates: !!sched.clientCoords(users[idx]),
          geofenceRadiusMeters: sched.geofenceRadiusFor(users[idx]),
          coordinates: sched.clientCoords(users[idx])
        },
        message: clean.clearing
          ? 'Coordinates cleared. Clock-ins at this client will record as geofence-unverifiable.'
          : `Saved. Clock-ins at this client are now checked against a ${sched.geofenceRadiusFor(users[idx])}m radius.`
      });
    } catch (error) {
      console.error('Client location error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  });

  // ---- Shapers ------------------------------------------------------------
  const publicAvailability = (r) => ({
    id: r.id, caregiverId: r.caregiver_id, caregiverName: r.caregiver_name,
    licenseLevel: r.license_level, effectiveFrom: r.effective_from,
    windows: r.windows, blackoutDates: r.blackout_dates, note: r.note,
    status: r.status, submittedAt: r.submitted_at,
    reviewedAt: r.reviewed_at, reviewedByName: r.reviewed_by_name,
    // Said plainly on both screens: a caregiver must be able to tell a change
    // they made from one the office recorded for them.
    enteredOnBehalf: !!r.entered_on_behalf,
    enteredByName: r.entered_by_name || null,
    entryNote: r.entry_note || null
  });

  const publicShift = (r) => r && ({
    id: r.id, clientId: r.client_id, clientName: r.client_name,
    // A staff shift names its role; a caregiver shift has none.
    staffRole: r.staff_role || null, staffRoleLabel: sched.staffRoleLabel(r.staff_role) || null,
    caregiverId: r.caregiver_id, caregiverName: r.caregiver_name,
    start: r.start, end: r.end,
    requiredLicenseLevel: r.required_license_level,
    // Stated, never inferred from a falsy field: a shift open to every level
    // says so in both UIs rather than simply omitting a "needs CNA" line.
    openToAllLevels: sched.isOpenToAllLevels(r),
    levelRequirementLabel: sched.shiftLevelLabel(r),
    poolVisibility: r.pool_visibility, careTier: r.care_tier, notes: r.notes,
    // Only the rate POSTED ON THE SHIFT, never anyone's base or per-client rate.
    // A posted rate is identical for everyone eligible to take the shift, so
    // showing it in the open pool leaks nothing about another caregiver's pay —
    // and a caregiver deciding whether to pick up a shift is entitled to know
    // what it pays. The client- and family-facing reader is a separate
    // allow-list (my-upcoming-shifts) and carries no rate at all: what we pay a
    // caregiver is the margin, and the client never sees it.
    payRate: cg.normalizePayRate(r.pay_rate),
    status: r.status,
    createdByName: r.created_by_name, createdAt: r.created_at,
    claimedAt: r.claimed_at, assignedAt: r.assigned_at, confirmedAt: r.confirmed_at,
    startedAt: r.started_at, completedAt: r.completed_at,
    cancelledAt: r.cancelled_at, cancelReason: r.cancel_reason || null,
    reopenedAt: r.reopened_at,
    releasedFromName: r.released_from_name || null, releasedReason: r.released_reason || null,
    // A shift that has been corrected says so on the board. An edit that leaves
    // no trace is the same silent rewrite the append-only rules exist to stop:
    // a caregiver who remembers a different time has to be able to see that the
    // time moved, and who moved it.
    editedAt: r.edited_at || null, editedByName: r.edited_by_name || null,
    editCount: Number(r.edit_count) || 0,
    // Which batch posted it, so a mistaken bulk post can be found as the one
    // thing it was rather than forty unrelated rows.
    bulkBatchId: r.bulk_batch_id || null,
    // An override that lives only in the store is barely better than a silent
    // one. It reaches every reader of the board so the shift itself says the
    // client was not enrolled when it was posted.
    enrollmentOverride: r.enrollment_override || null,
    // Same rule for the caregiver's side of it: an admin who scheduled someone
    // who was not cleared said why, and the board shows it. A stamp only in the
    // store is one nobody reads.
    clearanceOverride: r.clearance_override || null
  });

  const publicTimeLog = (l) => ({
    id: l.id, shiftId: l.shift_id, clientName: l.client_name,
    kind: l.kind || (l.shift_id ? 'shift' : 'staff'), staffRole: l.staff_role || null,
    caregiverId: l.caregiver_id, caregiverName: l.caregiver_name,
    scheduledStart: l.scheduled_start, scheduledEnd: l.scheduled_end,
    clockInAt: l.clock_in_at, clockOutAt: l.clock_out_at,
    clockInGeofence: l.clock_in_geofence, clockOutGeofence: l.clock_out_geofence,
    totalMinutes: l.total_minutes, totalHours: sched.minutesToHours(l.total_minutes),
    flags: l.flags || [],
    edited: !!l.edited, editReason: l.edit_reason || null,
    editedByName: l.edited_by_name || null, editedAt: l.edited_at || null,
    // Attested by the office rather than observed by the app. Surfaced so a
    // reviewer can tell a typed entry from a clocked one without reading flags.
    enteredManually: !!l.entered_manually,
    entryReason: l.entry_reason || null,
    enteredByName: l.entered_by_name || null,
    // An approved adjustment request (owner, 2026-11-03): the original times
    // stay readable beside the new ones.
    adjusted: !!l.adjusted,
    originalClockIn: l.adjusted ? (l.original_clock_in || null) : null,
    originalClockOut: l.adjusted ? (l.original_clock_out || null) : null,
    originalHours: l.adjusted ? sched.minutesToHours(l.original_total_minutes) : null,
    adjustedByName: l.adjusted_by_name || null,
    approvedByName: l.approved_by_name || null,
    adjustedAt: l.adjusted_at || null,
    adjustmentReason: l.adjustment_reason || null
  });

  const normalizeGps = (gps) => {
    if (!gps || typeof gps !== 'object') return null;
    const lat = Number(gps.lat), lng = Number(gps.lng);
    if (!isFinite(lat) || !isFinite(lng)) return null;
    const accuracy = Number(gps.accuracy);
    return { lat, lng, accuracy: isFinite(accuracy) ? Math.round(accuracy) : null };
  };

  const isoOrNull = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d.toISOString();
  };

  // DISCHARGE (owner, 2026-12-04). Cancel every shift for this client that
  // starts at or after `fromIso` and is not already over, through the same
  // transition the cancel route uses, and tell whoever held each one. The
  // client is not emailed per shift: the discharge itself is their notice.
  router.cancelClientShiftsFrom = async ({ clientId, fromIso, reason, actor }) => {
    const from = new Date(fromIso).getTime();
    const rows = await readRows('shifts');
    const targets = rows.filter(r => r && r.client_id === clientId &&
      ['open', 'claimed', 'assigned', 'confirmed'].includes(r.status) && new Date(r.start).getTime() >= from);
    const cancelled = [];
    for (const before of targets) {
      const result = await moveShift({ shiftId: before.id, to: 'cancelled', actor });
      if (result.error) continue;
      const now = await readRows('shifts');
      const idx = now.findIndex(r => r.id === before.id);
      if (idx === -1) continue;
      now[idx].cancel_reason = String(reason || 'Client discharged').slice(0, 1000);
      await db.set('shifts', now);
      cancelled.push(now[idx].id);
      try {
        const notice = notifier();
        const holderId = before.caregiver_id || null;
        const holder = holderId ? (await getUsers()).find(u => u && u.id === holderId) : null;
        if (notice && holder) {
          await notice.shiftCancelled({
            user: holder, when: time.fmtDateTime(before.start), clientName: before.client_name || null, reason: now[idx].cancel_reason,
            ctaUrl: links.shiftFor(), actorId: actor.id, shiftId: before.id
          });
        }
      } catch (e) { console.error('[SHIFT] discharge cancel notice failed (non-fatal):', e.message); }
    }
    return { cancelled: cancelled.length, ids: cancelled };
  };
  router.countClientShiftsFrom = async ({ clientId, fromIso }) => {
    const from = new Date(fromIso).getTime();
    return (await readRows('shifts')).filter(r => r && r.client_id === clientId &&
      ['open', 'claimed', 'assigned', 'confirmed'].includes(r.status) && new Date(r.start).getTime() >= from).length;
  };

  return router;
};
