// ============================================================================
// PHCP scheduling — pure helpers (Session 7)
// Spec: docs/GFC_App_Build_v2.md §5, §5.4 (data model)
//       docs/GFC_Caregiver_Profile_Schema_v1.md (licenseLevel, availability)
//       docs/GFC_Client_Care_Profile_Schema_v1.md (careTeam, careTier, address)
//
// PURE functions over plain data. No db, no express, no I/O — the same reason
// caregiverRepository.js and consentRegistry.js are shaped this way: the rules
// that matter here (who may see a shift, which state transitions are legal,
// whether a clock-in is inside the geofence) are testable without the app.
//
// TWO SCHEDULING SYSTEMS EXIST BY DESIGN.
// PHCP caregiver shifts live in the app store. Clinical appointments live in
// OpenEMR (Session 4.2). They are not coupled and share no code path. If a
// future edit reaches for openemr.js from this file, it is in the wrong lane —
// test/scheduling.test.js fails the build on it.
//
// The license-level vocabulary is REQUIRED from caregiverRepository.js rather
// than restated. Session 6 owns that enum; a second copy here would be the
// thing that silently drifts, and a drifting license enum decides who may take
// a skilled shift.
// ============================================================================

const cg = require('./caregiverRepository');
const practiceTime = require('./public/gfc-time');   // every time read or shown is Eastern

// ---- Availability ----------------------------------------------------------
// ---- How far ahead availability has to start -------------------------------
// Owner decision, 2026-10-27, replacing a single 30-day rule that made
// availability effectively uneditable: "make it 2 weeks then let a caregiver
// change existing availability on short notice."
//
// TWO FLOORS, because they answer two different questions. A FIRST submission
// is what admin builds a schedule from, so it needs real notice. CHANGING
// availability already on file is somebody telling us their life changed —
// refusing that does not keep them available on a Tuesday, it just means we
// find out when they decline the shift.
//
// ⚠️ THIS IS SAFE ONLY BECAUSE AVAILABILITY DOES NOT RELEASE SHIFTS. Changing
// it never touches a shift the caregiver already holds: `availabilityCoversShift`
// has no caller on any route, so a confirmed shift stays confirmed and getting
// out of a specific one is still the change-request route, with its own notice
// minimum and the office number when that window has passed. Availability is
// forward planning; a shift is a commitment. If a later session wires
// availability into holding or keeping a shift, these floors have to be
// revisited at the same time.
const AVAILABILITY_LEAD_DAYS = 14;

// Changing what is already on file. One constant: the office can move it.
const AVAILABILITY_CHANGE_LEAD_DAYS = 1;

// THE TWO-WEEK FLOOR IS FOR CAREGIVERS ONLY (owner report, 2026-12-08). The
// floor exists so the office can build caregiver shifts around a first
// submission. Since 2026-12-02 every staff member keeps availability (office,
// liaisons, clinicians, contractors), and none of them is scheduled into
// caregiver shifts from it. Holding them to two weeks meant a new clinical
// coordinator could not tell us when he works until two weeks after he
// started. Everyone who is not a caregiver gets the short-notice floor, first
// submission or not. Defaults to the strict floor when the caller says nothing.
function availabilityLeadDays({ isChange = false, isCaregiver = true } = {}) {
  return (isChange || !isCaregiver) ? AVAILABILITY_CHANGE_LEAD_DAYS : AVAILABILITY_LEAD_DAYS;
}

const DAYS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);

const DAY_ALIASES = Object.freeze({
  sun: 'Sun', sunday: 'Sun', mon: 'Mon', monday: 'Mon', tue: 'Tue', tues: 'Tue',
  tuesday: 'Tue', wed: 'Wed', weds: 'Wed', wednesday: 'Wed', thu: 'Thu',
  thur: 'Thu', thurs: 'Thu', thursday: 'Thu', fri: 'Fri', friday: 'Fri',
  sat: 'Sat', saturday: 'Sat'
});

const normalizeDay = (v) => DAY_ALIASES[String(v || '').trim().toLowerCase()] || null;

// "HH:MM" 24-hour. Anything else is not a time and is refused rather than
// coerced to midnight — a window that silently became 00:00–00:00 would post
// a caregiver as available all night.
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const isTime = (v) => TIME_RE.test(String(v || ''));
const minutesOfDay = (hhmm) => {
  const m = TIME_RE.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

const isIsoDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(`${v}T00:00:00Z`).getTime());

const dayStartUtc = (isoDate) => new Date(`${isoDate}T00:00:00Z`).getTime();
const DAY_MS = 86400000;

// Whole days between "today" and the effective date, both taken as UTC dates so
// a submission at 23:59 is not counted as a day later than one at 00:01.
function daysUntil(effectiveFrom, now = new Date()) {
  if (!isIsoDate(effectiveFrom)) return null;
  const nowDate = new Date(now).toISOString().slice(0, 10);
  return Math.round((dayStartUtc(effectiveFrom) - dayStartUtc(nowDate)) / DAY_MS);
}

// Validates an availability submission. Returns { valid, errors, clean }.
// Errors are specific: an admin reading the log should know which window was
// wrong, not merely that "availability was invalid".
// `isChange` means this caregiver already has availability on file, so the
// shorter floor applies. The CALLER establishes that from the store rather than
// this function reading it, which keeps the rule pure and testable both ways.
function validateAvailability(input, now = new Date(), { isChange = false, isCaregiver = true } = {}) {
  const body = input && typeof input === 'object' ? input : {};
  const errors = [];
  const required = availabilityLeadDays({ isChange, isCaregiver });
  const shortNotice = required === AVAILABILITY_CHANGE_LEAD_DAYS;

  const lead = daysUntil(body.effectiveFrom, now);
  if (lead === null) {
    errors.push({ field: 'effectiveFrom', code: 'EFFECTIVE_FROM_INVALID', message: 'Give the date this availability starts, as YYYY-MM-DD.' });
  } else if (lead < required) {
    // The refusal names the floor that was actually applied. One message for
    // both would send a caregiver changing next week's hours to read a rule
    // about new submissions and conclude the app is simply wrong.
    errors.push({
      field: 'effectiveFrom', code: 'AVAILABILITY_LEAD_TIME',
      message: isChange
        ? `A change to your availability starts at least ${required} day${required === 1 ? '' : 's'} ahead. That date is ${lead} day${lead === 1 ? '' : 's'} out.`
        : shortNotice
          ? `Availability starts at least ${required} day${required === 1 ? '' : 's'} ahead. That date is ${lead} day${lead === 1 ? '' : 's'} out.`
          : `Availability is submitted at least ${required} days ahead. That date is ${lead} day${lead === 1 ? '' : 's'} out.`,
      daysOut: lead, required, isChange
    });
  }

  const windows = [];
  const rawWindows = Array.isArray(body.windows) ? body.windows : [];
  if (rawWindows.length === 0) {
    errors.push({ field: 'windows', code: 'NO_WINDOWS', message: 'Add at least one day and time you can work.' });
  }
  rawWindows.forEach((w, i) => {
    const day = normalizeDay(w && w.day);
    if (!day) {
      errors.push({ field: `windows[${i}].day`, code: 'DAY_INVALID', message: 'Pick a day of the week.' });
      return;
    }
    if (!isTime(w.start) || !isTime(w.end)) {
      errors.push({ field: `windows[${i}]`, code: 'TIME_INVALID', message: 'Times are HH:MM on a 24-hour clock.' });
      return;
    }
    const start = minutesOfDay(w.start);
    const end = minutesOfDay(w.end);
    // An overnight window is legitimate (shiftType "overnight"), so end < start
    // is allowed and read as crossing midnight. end === start is not a window.
    if (start === end) {
      errors.push({ field: `windows[${i}]`, code: 'WINDOW_EMPTY', message: 'That window starts and ends at the same time.' });
      return;
    }
    windows.push({ day, start: w.start, end: w.end, overnight: end < start });
  });

  const blackoutDates = [];
  for (const d of (Array.isArray(body.blackoutDates) ? body.blackoutDates : [])) {
    if (!isIsoDate(d)) {
      errors.push({ field: 'blackoutDates', code: 'BLACKOUT_INVALID', message: `"${d}" is not a date.` });
      continue;
    }
    if (!blackoutDates.includes(d)) blackoutDates.push(d);
  }

  return {
    valid: errors.length === 0,
    errors,
    clean: { effectiveFrom: body.effectiveFrom, windows, blackoutDates, note: String(body.note || '').trim().slice(0, 500) }
  };
}

// Does this availability record cover the shift? Used to rank and to warn, NOT
// as a hard gate: a caregiver may pick up a shift outside their stated window,
// and blocking that would leave real coverage gaps unfilled.
function availabilityCoversShift(availability, shift) {
  if (!availability || !shift) return false;
  const start = new Date(shift.start);
  const end = new Date(shift.end);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) return false;

  // READ IN EASTERN, not UTC. A caregiver who says "Tuesdays, 9am to 5pm" means
  // Georgia time; `getUTCDay()` puts a Tuesday 8pm shift on WEDNESDAY at 00:00
  // and matches it against the wrong window — or against none, which reads as
  // "outside their availability" for a shift squarely inside it. Same for the
  // blackout date and the effective date: both are days a person named.
  const parts = practiceTime.zonedParts(start);
  if (!parts) return false;

  const date = parts.isoDate;
  if (availability.effectiveFrom && date < availability.effectiveFrom) return false;
  if (Array.isArray(availability.blackoutDates) && availability.blackoutDates.includes(date)) return false;

  const day = DAYS[parts.weekdayIndex];
  const shiftStart = parts.minutesOfDay;
  const shiftEnd = shiftStart + Math.round((end.getTime() - start.getTime()) / 60000);

  return (availability.windows || []).some(w => {
    if (w.day !== day) return false;
    const ws = minutesOfDay(w.start);
    let we = minutesOfDay(w.end);
    if (ws === null || we === null) return false;
    if (we <= ws) we += 24 * 60;                    // overnight window
    return shiftStart >= ws && shiftEnd <= we;
  });
}

// ---- Shift lifecycle -------------------------------------------------------
// Open → Claimed/Assigned → Confirmed → In Progress → Completed.
// Two pathways reach Confirmed and they are NOT the same:
//   A (caregiver self-select): open → claimed → admin approves → confirmed.
//     A claim does not confirm anything. Admin declining returns it to open.
//   B (admin assignment):      open → assigned → caregiver accepts → confirmed.
//     A decline returns it to open.
// Cancellation is available to admin until work starts.
const SHIFT_STATUSES = Object.freeze([
  'open', 'claimed', 'assigned', 'confirmed', 'in_progress', 'completed', 'cancelled'
]);

const SHIFT_TRANSITIONS = Object.freeze({
  open: ['claimed', 'assigned', 'cancelled'],
  claimed: ['confirmed', 'open', 'cancelled'],       // admin approves / declines
  assigned: ['confirmed', 'open', 'cancelled'],      // caregiver accepts / declines
  confirmed: ['in_progress', 'open', 'cancelled'],   // clock in / released / cancelled
  in_progress: ['completed', 'cancelled'],           // clock out / office ends it
  completed: [],
  cancelled: []
});

const canTransitionShift = (from, to) => (SHIFT_TRANSITIONS[from] || []).includes(to);

// The reason a transition is refused, in words a caller can show. Never coerce
// to a legal state: a shift that quietly jumps to confirmed is a shift nobody
// agreed to work.
function transitionRefusal(from, to) {
  if (!SHIFT_STATUSES.includes(to)) return { code: 'UNKNOWN_STATUS', message: `"${to}" is not a shift status.` };
  if (!SHIFT_STATUSES.includes(from)) return { code: 'UNKNOWN_STATUS', message: `"${from}" is not a shift status.` };
  if (canTransitionShift(from, to)) return null;
  if (from === 'completed') return { code: 'SHIFT_COMPLETED', message: 'That shift is finished and cannot change.' };
  if (from === 'cancelled') return { code: 'SHIFT_CANCELLED', message: 'That shift was cancelled.' };
  if (from === 'in_progress') {
    // Cancelled is legal now (the office can call off a visit under way), so
    // this only fires for the genuinely illegal targets — and it must not go
    // on claiming that clocking out is the only way, which was true until
    // 2026-10-22 and is the sentence the owner was reading.
    return {
      code: 'SHIFT_IN_PROGRESS',
      message: 'That shift is under way. It can be completed by clocking out, or ended by the office.'
    };
  }
  if (to === 'confirmed' && from === 'open') {
    return { code: 'SHIFT_NOT_TAKEN', message: 'Nobody has claimed or been assigned that shift yet.' };
  }
  return { code: 'INVALID_SHIFT_TRANSITION', message: `A ${from.replace(/_/g, ' ')} shift cannot become ${to.replace(/_/g, ' ')}.` };
}

// Which timestamp a transition stamps. Every state change is timestamped, so
// the row carries its own history rather than only its current state.
const SHIFT_STATUS_TIMESTAMP = Object.freeze({
  claimed: 'claimed_at', assigned: 'assigned_at', confirmed: 'confirmed_at',
  in_progress: 'started_at', completed: 'completed_at', cancelled: 'cancelled_at',
  open: 'reopened_at'
});

// ---- License requirement on a shift ----------------------------------------
// A shift's requirement has three readings and they are NOT the same:
//   'any'            explicitly open to every license level — a stated intent
//   a license level  that level or higher (scope is cumulative up the ladder)
//   anything else    unrecognized, so the shift is invisible to everyone
//
// "Open to all" used to be expressed only by leaving the field blank, which
// meant an admin who never touched the dropdown posted a skilled shift to the
// whole roster by accident. 'any' makes the permissive case something someone
// chose. A blank is still read as open — rows already stored carry one — but
// the admin form no longer has a blank default.
const LICENSE_REQUIREMENT_ANY = 'any';

function normalizeLicenseRequirement(raw) {
  const v = String(raw === null || raw === undefined ? '' : raw).trim().toLowerCase();
  if (v === '' || v === LICENSE_REQUIREMENT_ANY) return { ok: true, level: null };
  const level = cg.normalizeLevel(v);
  return level ? { ok: true, level } : { ok: false, level: null };
}

const shiftRequirement = (shift) =>
  normalizeLicenseRequirement(shift && (shift.required_license_level !== undefined && shift.required_license_level !== null
    ? shift.required_license_level
    : shift.requiredLicenseLevel));

// What the requirement says, in words. Silence is not the same as a stated
// fact, so an open-to-all shift SAYS it rather than simply omitting a line.
function shiftLevelLabel(shift) {
  const r = shiftRequirement(shift);
  if (!r.ok) return 'Requirement not recognized — nobody can take this shift';
  if (!r.level) return 'Open to all license levels';
  if (r.level === 'lpn') return 'LPN only';
  return `${cg.LICENSE_LABELS[r.level]} and above`;
}

const isOpenToAllLevels = (shift) => {
  const r = shiftRequirement(shift);
  return r.ok && !r.level;
};

// ---- Staff shifts (owner, 2026-11-09) ---------------------------------------
// The scheduling board schedules ALL staff, not only caregivers, EXCEPT
// providers, who are booked on the clinical calendar in the EHR. A staff
// shift names a ROLE and is assigned to one person in that role: there is no
// open pool for staff. RN, LMSW and LCSW shifts may be a client visit or
// office time; the office roles never carry a client. A staff shift is never
// visible to a caregiver and never takes a licence level.
const STAFF_SHIFT_ROLES = Object.freeze({
  rn: Object.freeze({ label: 'RN', clientVisits: true }),
  lmsw: Object.freeze({ label: 'LMSW / Case Manager', clientVisits: true }),
  lcsw: Object.freeze({ label: 'LCSW', clientVisits: true }),
  coordinator: Object.freeze({ label: 'Care Coordinator', clientVisits: false }),
  manager: Object.freeze({ label: 'Manager', clientVisits: false }),
  liaison: Object.freeze({ label: 'Community Care Liaison', clientVisits: false })
});
const staffRoleOf = (shift) => (shift && (shift.staff_role || shift.staffRole)) || null;
const isStaffShift = (shift) => !!staffRoleOf(shift);
const staffRoleLabel = (role) => (STAFF_SHIFT_ROLES[role] ? STAFF_SHIFT_ROLES[role].label : null);

// ---- Open-pool eligibility -------------------------------------------------
// A caregiver sees an open shift only when their license level meets the
// requirement AND the shift is open to them. Anything else is invisible —
// enforced at the API, not by hiding a row in the UI.
function isEligibleForShift(caregiver, shift, client) {
  if (isStaffShift(shift)) return false;   // staff shifts are assigned by role, never claimed
  if (!cg.isCaregiver(caregiver)) return false;
  if (caregiver.accountStatus === 'inactive') return false;
  if (!shift) return false;

  const level = cg.normalizeLevel(caregiver.licenseLevel);
  // 'any' (or a legacy blank) is open to every caregiver; a level means that
  // level or higher. An unrecognized requirement is NOT treated as "no
  // requirement" — that would open a skilled shift to a sitter.
  const required = shiftRequirement(shift);
  if (!required.ok) return false;
  if (required.level && cg.LEVEL_RANK[level] < cg.LEVEL_RANK[required.level]) return false;

  const visibility = shift.pool_visibility || shift.poolVisibility || 'all_eligible';
  if (visibility === 'care_team') {
    return !!client && cg.isAssignedToCaregiver(caregiver, client);
  }
  return true;
}

// ---- Open-pool VISIBILITY (owner rule, 2026-09-13) -------------------------
// Visibility and claimability are two different questions and this is the only
// place that answers both, so they cannot drift.
//
// The owner's rule: every caregiver sees every open shift. One whose licence
// requirement they do not meet is shown GREYED OUT with the reason, not hidden.
// A caregiver who can see the whole board knows what work exists and what
// credential would open it; a hidden row just looks like no work.
//
// That is safe because hiding was never the control — `isEligibleForShift()`
// still gates the claim at the API and is UNCHANGED by this. `claimable` is
// defined in terms of it rather than re-deriving the rule.
//
// ONE thing stays hidden, deliberately: a `care_team` shift. That restriction
// is about who may know this client is receiving care, not about licence, so
// widening it would put a client's name and address in front of caregivers who
// are not assigned to them. A licence gate greys out; a care-team gate hides.
function shiftVisibility(caregiver, shift, client) {
  if (!cg.isCaregiver(caregiver)) return { visible: false, claimable: false, reason: 'not a caregiver' };
  if (caregiver.accountStatus === 'inactive') return { visible: false, claimable: false, reason: 'account inactive' };
  if (!shift) return { visible: false, claimable: false, reason: 'no shift' };
  if (isStaffShift(shift)) return { visible: false, claimable: false, reason: 'staff shift' };

  const visibility = shift.pool_visibility || shift.poolVisibility || 'all_eligible';
  if (visibility === 'care_team' && !(client && cg.isAssignedToCaregiver(caregiver, client))) {
    return { visible: false, claimable: false, reason: 'shift is limited to the client\'s care team' };
  }

  const claimable = isEligibleForShift(caregiver, shift, client);
  return {
    visible: true,
    claimable,
    reason: claimable ? null : eligibilityReason(caregiver, shift, client)
  };
}

// Why a caregiver is not eligible — for the admin view, so "why can't Adaeze
// see this shift" has an answer that is not guesswork.
function eligibilityReason(caregiver, shift, client) {
  if (isStaffShift(shift)) return `this is a ${staffRoleLabel(staffRoleOf(shift))} shift, not a caregiver shift`;
  if (!cg.isCaregiver(caregiver)) return 'not a caregiver';
  if (caregiver.accountStatus === 'inactive') return 'account inactive';
  const level = cg.normalizeLevel(caregiver.licenseLevel);
  const required = shiftRequirement(shift);
  if (!required.ok) {
    return 'the shift\'s license requirement is not recognized, so nobody can take it';
  }
  if (required.level && cg.LEVEL_RANK[level] < cg.LEVEL_RANK[required.level]) {
    return `license level ${cg.LICENSE_LABELS[level]} is below the required ${cg.LICENSE_LABELS[required.level]}`;
  }
  const visibility = shift && (shift.pool_visibility || shift.poolVisibility);
  if (visibility === 'care_team' && !(client && cg.isAssignedToCaregiver(caregiver, client))) {
    return 'shift is limited to the client\'s care team';
  }
  return null;
}

// Two shifts for the same caregiver that overlap in time. Checked before a
// claim or an assignment confirms — one person cannot be in two homes at once.
function shiftsOverlap(a, b) {
  const as = new Date(a.start).getTime(), ae = new Date(a.end).getTime();
  const bs = new Date(b.start).getTime(), be = new Date(b.end).getTime();
  if ([as, ae, bs, be].some(n => isNaN(n))) return false;
  return as < be && bs < ae;
}

const BLOCKING_STATUSES = Object.freeze(['claimed', 'assigned', 'confirmed', 'in_progress']);

function findShiftConflict(rows, caregiverId, shift) {
  return (rows || []).find(r =>
    r && r.id !== shift.id &&
    r.caregiver_id === caregiverId &&
    BLOCKING_STATUSES.includes(r.status) &&
    shiftsOverlap({ start: r.start, end: r.end }, shift)
  ) || null;
}

// ---- Geofence + time-log flags --------------------------------------------
// 150m default, per-client override. An out-of-radius clock-in is FLAGGED, not
// blocked: a caregiver may legitimately be transporting the client, and a
// blocked clock-in means unpaid work and no record of the visit at all.
const DEFAULT_GEOFENCE_METERS = 150;
const DEFAULT_GRACE_MINUTES = 10;

// ---- Clock-in window -------------------------------------------------------
// A caregiver may clock in from two hours before the shift starts, and not a
// minute earlier. This one BLOCKS where the geofence only flags, and the
// asymmetry is deliberate: being somewhere unexpected has honest explanations
// (transporting the client), whereas starting the clock five hours early does
// not — it is either a mistake or time that was not worked.
//
// It constrains EARLY only. A caregiver arriving late must always be able to
// clock in: refusing them would mean unpaid work and no record of the visit,
// which is the outcome this whole subsystem exists to prevent. Lateness is
// already flagged (late_clock_in) and flagging is the right answer there.
const CLOCK_IN_WINDOW_MINUTES = 120;

// ⚠️ HOW FAR PAST ITS SCHEDULED END AN OFFICE-ENDED VISIT IS STILL TRUSTWORTHY.
// The office ending a visit that is genuinely under way is the normal case, and
// there "now" really is when the caregiver stopped. But a clock nobody stopped
// stays running: a caregiver who left on Monday and forgot to clock out is
// still "in progress" on Wednesday, and stopping that clock on Wednesday does
// NOT mean they worked until Wednesday. Past this window nobody actually knows
// when they left, so payroll is handed a blank and a flag instead of a number
// somebody would otherwise pay. Two hours over a planned end is a long visit;
// two days is a forgotten clock.
const STALE_CLOCK_AFTER_MINUTES = 120;

// The same question where there is no schedule to measure against. Nobody works
// one continuous clocked shift longer than this, so an elapsed time past it is
// a clock that was never stopped rather than hours somebody is owed.
const MAX_PLAUSIBLE_SHIFT_MINUTES = 16 * 60;

// Pure so the rule is testable without a shift row or a clock.
//   { allowed, opensAt, minutesEarly }
// A shift whose start cannot be read is ALLOWED through: that shift is broken
// either way, and blocking a caregiver out of a visit over a data problem is
// the worse of the two failures.
function clockInWindow({ shift, at, windowMinutes = CLOCK_IN_WINDOW_MINUTES }) {
  const start = new Date((shift || {}).start);
  const now = new Date(at);
  if (isNaN(start.getTime()) || isNaN(now.getTime())) {
    return { allowed: true, opensAt: null, minutesEarly: null };
  }
  const opens = new Date(start.getTime() - windowMinutes * 60000);
  if (now >= opens) return { allowed: true, opensAt: opens.toISOString(), minutesEarly: 0 };
  return {
    allowed: false,
    opensAt: opens.toISOString(),
    minutesEarly: Math.ceil((opens.getTime() - now.getTime()) / 60000)
  };
}

const EARTH_RADIUS_M = 6371000;
const toRad = (deg) => (deg * Math.PI) / 180;

function distanceMeters(a, b) {
  if (!a || !b) return null;
  const lat1 = Number(a.lat), lng1 = Number(a.lng), lat2 = Number(b.lat), lng2 = Number(b.lng);
  if ([lat1, lng1, lat2, lng2].some(n => !isFinite(n))) return null;
  // 0,0 is in the Gulf of Guinea. Treated as "no coordinate" because it is far
  // more often an unset field than a real location for a Georgia home-care visit.
  if ((lat1 === 0 && lng1 === 0) || (lat2 === 0 && lng2 === 0)) return null;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h))));
}

const geofenceRadiusFor = (client) => {
  const raw = client && client.geofenceRadiusMeters;
  const n = Number(raw);
  return isFinite(n) && n > 0 ? Math.round(n) : DEFAULT_GEOFENCE_METERS;
};

const clientCoords = (client) => {
  const addr = (client && client.address) || {};
  const lat = Number(addr.lat), lng = Number(addr.lng);
  if (!isFinite(lat) || !isFinite(lng) || (lat === 0 && lng === 0)) return null;
  return { lat, lng };
};

// Returns the geofence verdict for one clock event.
//   inside            — within the radius
//   outside           — beyond it; FLAGGED, never blocked
//   unverifiable      — no client coordinates or no GPS from the device
// "unverifiable" is deliberately its own answer. Reporting a missing
// coordinate as "inside" would be the app claiming something it cannot observe.
function evaluateGeofence(client, gps) {
  const radius = geofenceRadiusFor(client);
  const home = clientCoords(client);
  const point = gps && isFinite(Number(gps.lat)) && isFinite(Number(gps.lng))
    ? { lat: Number(gps.lat), lng: Number(gps.lng) } : null;

  if (!home) return { verdict: 'unverifiable', reason: 'NO_CLIENT_COORDINATES', radius, distance: null };
  if (!point) return { verdict: 'unverifiable', reason: 'NO_DEVICE_GPS', radius, distance: null };

  const distance = distanceMeters(home, point);
  if (distance === null) return { verdict: 'unverifiable', reason: 'NO_DEVICE_GPS', radius, distance: null };
  return { verdict: distance <= radius ? 'inside' : 'outside', reason: null, radius, distance };
}

// ---- Client location (admin-set) -------------------------------------------
// Coordinates are the whole reason a clock-in can be checked at all. Without
// them evaluateGeofence answers `unverifiable` forever — honest, but it means
// nobody can tell a caregiver who was at the door from one who was not.
const GEOFENCE_MIN_METERS = 25;
const GEOFENCE_MAX_METERS = 5000;

function validateClientLocation(input) {
  const body = input && typeof input === 'object' ? input : {};
  const errors = [];

  // Both fields empty is a deliberate CLEAR, not a mistake: an address that
  // turns out to be wrong is better removed than left pointing somewhere else.
  const blank = (v) => v === null || v === undefined || String(v).trim() === '';
  const clearing = blank(body.lat) && blank(body.lng);

  let lat = null;
  let lng = null;
  if (!clearing) {
    lat = Number(body.lat);
    lng = Number(body.lng);
    if (!isFinite(lat) || lat < -90 || lat > 90) {
      errors.push({ field: 'lat', code: 'LAT_INVALID', message: 'Latitude is a number between -90 and 90.' });
    }
    if (!isFinite(lng) || lng < -180 || lng > 180) {
      errors.push({ field: 'lng', code: 'LNG_INVALID', message: 'Longitude is a number between -180 and 180.' });
    }
    // 0,0 is open ocean off West Africa. evaluateGeofence already reads it as an
    // UNSET field, so storing it would leave a client looking configured while
    // every clock-in there stayed unverifiable. Refuse it at the door instead.
    if (lat === 0 && lng === 0) {
      errors.push({
        field: 'lat', code: 'COORDINATES_NULL_ISLAND',
        message: '0, 0 is not a location. Leave both boxes empty to clear the coordinates.'
      });
    }
  }

  // An absent key keeps whatever is stored; an empty one resets to the default.
  const radiusProvided = Object.prototype.hasOwnProperty.call(body, 'geofenceRadiusMeters');
  let geofenceRadiusMeters = null;
  if (radiusProvided && !blank(body.geofenceRadiusMeters)) {
    const n = Number(body.geofenceRadiusMeters);
    if (!isFinite(n) || n < GEOFENCE_MIN_METERS || n > GEOFENCE_MAX_METERS) {
      errors.push({
        field: 'geofenceRadiusMeters', code: 'RADIUS_INVALID',
        message: `The radius is between ${GEOFENCE_MIN_METERS}m and ${GEOFENCE_MAX_METERS}m.`
      });
    } else {
      geofenceRadiusMeters = Math.round(n);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    clean: { lat: clearing ? null : lat, lng: clearing ? null : lng, clearing, radiusProvided, geofenceRadiusMeters }
  };
}

const TIME_LOG_FLAGS = Object.freeze([
  'outside_geofence', 'geofence_unverifiable', 'late_clock_in',
  'early_clock_out', 'late_clock_out', 'no_clock_out', 'admin_edited',
  // Typed in by the office because no clock-in happened at all — a dead
  // phone, a forgotten tap, an unscheduled visit. It is a FLAG, not a quiet
  // row: these hours are attested by an administrator, not observed by the
  // app, and payroll and an audit both need to be able to tell the two apart.
  'manual_entry',
  // The OFFICE stopped this clock, not the caregiver. A visit called off part
  // way through — the client went to hospital, the caregiver clocked into the
  // wrong client, a family sent them home — still has real hours on it, and
  // those hours are paid. Payroll and supervision both have to be able to tell
  // a clock an administrator stopped from one a caregiver stopped themselves:
  // they are different facts about who was present and who decided.
  'ended_by_office',
  // Ended with no visit log filed. The office is never BLOCKED from calling
  // off a visit by documentation a caregiver may never file, but an undocumented
  // visit is not allowed to disappear quietly either — this is what supervision
  // chases.
  'no_visit_log',
  // The clock was still running long after the visit should have ended, so the
  // hours could not be worked out and payroll must settle them with the
  // caregiver. The row carries NO total: a blank is a question, a number is an
  // answer, and the wrong one would be paid.
  'hours_need_review'
]);

// Flags for a clock-in. A flag is a signal to admin, never a refusal.
function clockInFlags({ shift, client, gps, at, graceMinutes = DEFAULT_GRACE_MINUTES }) {
  const flags = [];
  // Office time on a staff shift has no client and no place to check, so it
  // is neither inside, outside nor "unverifiable": the check does not apply.
  const geo = (!client && isStaffShift(shift))
    ? { verdict: 'not_applicable', reason: 'OFFICE_SHIFT', radius: null, distance: null }
    : evaluateGeofence(client, gps);
  if (geo.verdict === 'outside') flags.push('outside_geofence');
  if (geo.verdict === 'unverifiable') flags.push('geofence_unverifiable');

  const scheduled = new Date(shift && shift.start).getTime();
  const actual = new Date(at).getTime();
  if (isFinite(scheduled) && isFinite(actual) && actual > scheduled + graceMinutes * 60000) {
    flags.push('late_clock_in');
  }
  return { flags, geo };
}

function clockOutFlags({ shift, client, gps, at, graceMinutes = DEFAULT_GRACE_MINUTES }) {
  const flags = [];
  // Office time on a staff shift has no client and no place to check, so it
  // is neither inside, outside nor "unverifiable": the check does not apply.
  const geo = (!client && isStaffShift(shift))
    ? { verdict: 'not_applicable', reason: 'OFFICE_SHIFT', radius: null, distance: null }
    : evaluateGeofence(client, gps);
  if (geo.verdict === 'outside') flags.push('outside_geofence');
  if (geo.verdict === 'unverifiable') flags.push('geofence_unverifiable');

  const scheduled = new Date(shift && shift.end).getTime();
  const actual = new Date(at).getTime();
  if (isFinite(scheduled) && isFinite(actual)) {
    if (actual < scheduled - graceMinutes * 60000) flags.push('early_clock_out');
    if (actual > scheduled + graceMinutes * 60000) flags.push('late_clock_out');
  }
  return { flags, geo };
}

// Worked minutes. Never negative and never invented: a missing or unparseable
// clock-out yields null, which the CSV renders as blank rather than as zero
// hours worked.
function totalMinutes(clockInAt, clockOutAt) {
  const a = new Date(clockInAt).getTime();
  const b = new Date(clockOutAt).getTime();
  if (!isFinite(a) || !isFinite(b)) return null;
  const mins = Math.round((b - a) / 60000);
  return mins >= 0 ? mins : null;
}

const minutesToHours = (mins) => (mins === null || mins === undefined ? null : Math.round((mins / 60) * 100) / 100);

// ---- Pay periods -----------------------------------------------------------
// Bi-weekly by default, anchored on a configurable Monday so a change of anchor
// is one value rather than a rewrite. Callers may always just pass a date range.
const DEFAULT_PAY_PERIOD_ANCHOR = '2026-01-05';   // a Monday
const DEFAULT_PAY_PERIOD_DAYS = 14;

function payPeriodFor(date, { anchor = DEFAULT_PAY_PERIOD_ANCHOR, lengthDays = DEFAULT_PAY_PERIOD_DAYS } = {}) {
  const d = isIsoDate(date) ? date : new Date(date).toISOString().slice(0, 10);
  if (!isIsoDate(d)) return null;
  const elapsed = Math.floor((dayStartUtc(d) - dayStartUtc(anchor)) / DAY_MS);
  const index = Math.floor(elapsed / lengthDays);
  const startMs = dayStartUtc(anchor) + index * lengthDays * DAY_MS;
  return {
    start: new Date(startMs).toISOString().slice(0, 10),
    end: new Date(startMs + (lengthDays - 1) * DAY_MS).toISOString().slice(0, 10),
    index
  };
}

// ---- Payroll CSV -----------------------------------------------------------
// PROVISIONAL HEADER — the Session 7 brief says to confirm the column set with
// the owner before finalizing. Until that confirmation lands this is the
// documented default, and it is ONE constant so changing it is a one-line edit
// rather than a rewrite. It carries what a payroll run needs and nothing
// clinical: no diagnosis, no visit content, no care-plan text.
const PAYROLL_CSV_COLUMNS = Object.freeze([
  { key: 'caregiverName', header: 'Caregiver' },
  { key: 'licenseLevel', header: 'License Level' },
  { key: 'clientName', header: 'Client' },
  // EARLY on purpose (owner, 2026-11-03): somebody scanning a pay run sees at
  // a glance which rows had their time changed after an approved adjustment
  // request. The caregiver stays the subject of the row either way.
  { key: 'adjusted', header: 'Adjusted' },
  { key: 'shiftDate', header: 'Shift Date' },
  { key: 'scheduledStart', header: 'Scheduled Start' },
  { key: 'scheduledEnd', header: 'Scheduled End' },
  { key: 'clockInAt', header: 'Clock In' },
  { key: 'clockOutAt', header: 'Clock Out' },
  { key: 'hours', header: 'Hours' },
  // The SCHEDULED length beside the paid length, and whether they agree.
  // Hours are still the clock's answer; these two columns exist so a schedule
  // corrected after the visit cannot disagree with the pay in silence.
  { key: 'scheduledHours', header: 'Scheduled Hours' },
  { key: 'hoursMatch', header: 'Hours vs Schedule' },
  { key: 'originalHours', header: 'Original Hours' },
  { key: 'adjustedBy', header: 'Adjusted By' },
  { key: 'approvedBy', header: 'Approved By' },
  { key: 'adjustedAt', header: 'Adjusted At' },
  { key: 'adjustmentReason', header: 'Adjustment Reason' },
  // What we PAY, added 2026-09-13 once a caregiver pay rate existed to read.
  // An unset rate prints EMPTY, never 0.00: a blank cell is a question for
  // whoever runs payroll, a zero is an answer and the wrong one. `Rate Source`
  // says WHERE the number came from (shift · client · base · not set), because
  // "why is this person's rate different this week" needs an answer that is not
  // guesswork. Nothing clinical is added — still build-enforced.
  { key: 'payRate', header: 'Pay Rate' },
  { key: 'payRateSource', header: 'Rate Source' },
  { key: 'grossPay', header: 'Gross Pay' },
  { key: 'flags', header: 'Flags' },
  { key: 'edited', header: 'Edited' },
  { key: 'editReason', header: 'Edit Reason' },
  // Clocked on a device, or typed in by the office. A payroll run should not
  // have to infer that difference from a flags column.
  { key: 'source', header: 'Source' },
  { key: 'enteredBy', header: 'Entered By' },
  // A shift edited after it started or concluded stamps the time log. Payroll
  // reads that stamp now, so "this row's schedule was changed on the 14th by
  // the office" is on the sheet rather than only in the activity log.
  { key: 'scheduleCorrected', header: 'Schedule Corrected' },
  { key: 'scheduleCorrectedBy', header: 'Corrected By' },
  { key: 'payPeriodStart', header: 'Pay Period Start' },
  { key: 'payPeriodEnd', header: 'Pay Period End' },
  // Owner, 2026-11-08: W-2 staff clock in on the same clock, so payroll says
  // which kind of worker each row is. LAST, so a payroll import mapped by
  // column position keeps working.
  { key: 'workerType', header: 'Worker Type' },
  // Owner, 2026-11-09: the export has to match what payroll actually does.
  // The pay period is the person's own pay schedule (caregivers weekly,
  // everyone else every two weeks), and a row already paid names its run.
  // Appended, so a positional import keeps every earlier column.
  { key: 'paySchedule', header: 'Pay Schedule' },
  { key: 'payrollRun', header: 'Paid In Payroll Run' }
]);

// ---- Client billing CSV ----------------------------------------------------
// What gets INVOICED, which is a different question from what gets PAID: one
// line per completed visit, grouped by client, carrying the hours that back
// the charge. No pay rate and nothing clinical — an invoice line says a visit
// of this length happened on this date, not what was done during it.
const BILLING_CSV_COLUMNS = Object.freeze([
  { key: 'clientName', header: 'Client' },
  { key: 'serviceDate', header: 'Service Date' },
  { key: 'caregiverName', header: 'Caregiver' },
  { key: 'licenseLevel', header: 'License Level' },
  { key: 'adjusted', header: 'Adjusted' },
  { key: 'scheduledStart', header: 'Scheduled Start' },
  { key: 'scheduledEnd', header: 'Scheduled End' },
  { key: 'clockInAt', header: 'Actual In' },
  { key: 'clockOutAt', header: 'Actual Out' },
  { key: 'hours', header: 'Billable Hours' },
  { key: 'scheduledHours', header: 'Scheduled Hours' },
  { key: 'hoursMatch', header: 'Hours vs Schedule' },
  { key: 'originalHours', header: 'Original Hours' },
  { key: 'adjustedBy', header: 'Adjusted By' },
  { key: 'approvedBy', header: 'Approved By' },
  { key: 'adjustedAt', header: 'Adjusted At' },
  { key: 'adjustmentReason', header: 'Adjustment Reason' },
  { key: 'scheduleCorrected', header: 'Schedule Corrected' },
  { key: 'verification', header: 'Visit Verification' },
  { key: 'documented', header: 'Visit Documented' },
  // Owner, 2026-11-15: billing reads the export too. The client's agreed
  // hourly rate, what this visit bills at it (figured from minutes), whether
  // the caregiver's timesheet is approved, and the invoice it is on. Appended
  // so an import mapped by column position keeps every earlier column.
  { key: 'clientRate', header: 'Client Rate' },
  { key: 'billedAmount', header: 'Billed Amount' },
  { key: 'timesheet', header: 'Timesheet' },
  { key: 'invoice', header: 'Invoice' }
]);

// ---- A caregiver's own hours ----------------------------------------------
// Their own record of their own work, for their own files. Deliberately no
// other caregiver's rows and no edit-reason column: an admin correction and
// why it was made belongs on the payroll export, not in a personal copy that
// reads like a dispute.
const CAREGIVER_HOURS_CSV_COLUMNS = Object.freeze([
  { key: 'shiftDate', header: 'Date' },
  { key: 'clientName', header: 'Client' },
  { key: 'scheduledStart', header: 'Scheduled Start' },
  { key: 'scheduledEnd', header: 'Scheduled End' },
  { key: 'clockInAt', header: 'Clock In' },
  { key: 'clockOutAt', header: 'Clock Out' },
  { key: 'hours', header: 'Hours' },
  // The scheduled length, so a caregiver can see both figures on their own
  // record. Deliberately NOT the 'Hours vs Schedule' column the payroll and
  // billing sheets carry: "under by 0.50 h" on somebody's personal copy reads
  // as an accusation, and this file exists for their files, not for a dispute.
  { key: 'scheduledHours', header: 'Scheduled Hours' },
  { key: 'flags', header: 'Flags' },
  { key: 'edited', header: 'Adjusted by office' }
]);

// ---- Spreadsheet date and time formatting ---------------------------------
// A stored time is a UTC ISO instant ("2026-10-03T23:00:00.000Z"). Three
// exports used to put that straight into a cell, so payroll and billing opened
// in Excel reading `2026-10-03T23:00:00.000Z` — not a format anybody asked
// for, not a date Excel parses, and FOUR HOURS WRONG as a wall-clock reading
// of a Georgia shift. These render the Eastern value a person would recognise,
// through the one clock module (`public/gfc-time.js`), the same rule the
// notices and the PDFs already follow.
//
// `csvLocalDate` IS NOT COSMETIC. The row's own date column, the date filter
// and the pay period were all `iso.slice(0, 10)`, which is the UTC date: a
// 9pm Georgia shift is already TOMORROW in UTC, so it filed under the wrong
// day and could land in the wrong PAY PERIOD. The date a shift happened on is
// the date it happened on in Georgia.
const csvLocalDate = (value) => {
  const p = practiceTime.zonedParts(value);
  return p ? p.isoDate : '';
};

// "10/3/2026"
const csvDate = (value) => practiceTime.fmtDate(value);

// "9:00 AM" — or "10/4 6:00 AM" when the instant falls on a different Eastern
// day than the row it sits on. Time alone is what a timesheet wants beside a
// date column, but an overnight shift ends on the next day and a bare "6:00
// AM" there reads as six hours before the start instead of nine hours after.
// Date-stamping only the rows that cross keeps the common case clean without
// ever being ambiguous.
function csvTime(value, onIsoDate) {
  const p = practiceTime.zonedParts(value);
  if (!p) return '';
  const time = practiceTime.fmtTime(value);
  if (!onIsoDate || p.isoDate === onIsoDate) return time;
  return `${p.month}/${p.day} ${time}`;
}

// ---- WHAT THE EXPORTS MUST SAY ABOUT A CORRECTED SHIFT --------------------
// Owner report, 2026-11-06: changes to shifts worked after they have started
// or concluded must carry across to the payroll and billing exports, and they
// were not matching.
//
// They were not, in three ways, and all three are the same shape: THE
// CORRECTION IS RECORDED ON THE TIME LOG AND NEITHER EXPORT READ IT.
//
//  1. `applyShiftEdit` moves the log's `scheduled_start`/`scheduled_end` and
//     stamps `schedule_corrected_at` + `schedule_corrected_by_name`. No
//     export read either stamp, so a visit whose schedule had been corrected
//     read exactly like one that never was.
//  2. Hours come from the CLOCK, never the schedule. That rule is right — you
//     pay for time worked, not time planned — but nothing said when the two
//     disagreed, so a shift corrected on the board and not on the clock went
//     on paying the old figure in silence. That is how somebody is overpaid.
//  3. Re-deriving the flags REMOVES `late_clock_out`, so correcting the
//     schedule deleted the one visible hint that the clock ran past the shift.
//
// The fix is to make the disagreement VISIBLE rather than to change what is
// paid: the clock still decides the money. A reviewer can now see, per row,
// the scheduled hours, whether they agree with the hours being paid, and when
// and by whom the schedule was corrected.

// Minutes in the SCHEDULED window, or null when there is no window.
//
// ⚠️ `new Date(null)` IS THE EPOCH, AND THE EPOCH IS FINITE, so `totalMinutes`
// answers 0 — not null — for a log carrying no schedule at all. A scheduled
// window read as "0 hours" would then report every such row as an overpayment
// of its entire length. Empties are rejected before a Date is constructed.
// Fourth occurrence of that trap in this repo (the availability matcher, the
// shift-edit flag re-derivation, the stale-clock check, now here).
function scheduledMinutes(log) {
  const at = (v) => (v === null || v === undefined || v === '' ? NaN : new Date(v).getTime());
  const a = at(log && log.scheduled_start);
  const b = at(log && log.scheduled_end);
  if (!isFinite(a) || !isFinite(b)) return null;
  const mins = Math.round((b - a) / 60000);
  return mins >= 0 ? mins : null;
}

// Does what is being paid agree with what was scheduled? Answers in words a
// person running payroll can act on, never a bare number:
//   ''                  there is no schedule to compare against
//   'no hours recorded'  the visit has no clocked hours at all
//   'match'              within the same grace the late/early flags use
//   'over by 1.08 h'     paying MORE than the corrected schedule
//   'under by 0.50 h'    paying LESS than it
// The grace is the flags' own, so a row that reads 'match' here is a row that
// earned no lateness flag either; two different answers to one question is how
// a sheet stops being trusted.
function hoursVsSchedule(log, graceMinutes = DEFAULT_GRACE_MINUTES) {
  const planned = scheduledMinutes(log);
  if (planned === null) return '';
  const worked = log && log.total_minutes;
  if (worked === null || worked === undefined) return 'no hours recorded';
  const diff = Number(worked) - planned;
  if (!isFinite(diff)) return '';
  if (Math.abs(diff) <= graceMinutes) return 'match';
  const h = Math.abs(Math.round((diff / 60) * 100) / 100).toFixed(2);
  return diff > 0 ? `over by ${h} h` : `under by ${h} h`;
}

// A shift corrected onto a DIFFERENT Georgia day than it was clocked on.
//
// Both exports date a row by when the work was DONE — the clock — because
// that is what a pay period and a service date mean, and re-bucketing a row
// onto a day nobody worked would move real hours into the wrong pay period.
// So the row is deliberately NOT moved. It is FLAGGED: either the date edit
// was wrong or the clock was, and both of those want a person to look rather
// than a silent re-file.
function scheduleDateMoved(log) {
  if (!log || !log.clock_in_at) return false;
  const clocked = csvLocalDate(log.clock_in_at);
  const planned = csvLocalDate(log.scheduled_start);
  return !!(clocked && planned && clocked !== planned);
}

// The Georgia date a row belongs on: the clock when there is one, otherwise
// the schedule. A visit nobody clocked into has only its scheduled date, and
// before this it fell out of the date filter entirely — which is precisely how
// a completed visit went missing from both sheets.
function exportRowDate(log) {
  return csvLocalDate(log && log.clock_in_at) || csvLocalDate(log && log.scheduled_start);
}

// RFC 4180 quoting. A field is quoted when it contains a comma, a quote, a
// newline, or leading/trailing space; embedded quotes are doubled. A leading
// =, +, - or @ is prefixed with a single quote so a spreadsheet does not
// evaluate a caregiver's note as a formula.
function csvCell(value) {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s) || /^\s|\s$/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toPayrollCsv(rows, columns = PAYROLL_CSV_COLUMNS) {
  const header = columns.map(c => csvCell(c.header)).join(',');
  const body = (rows || []).map(r => columns.map(c => csvCell(r[c.key])).join(','));
  // CRLF: Excel is the destination and it is the format's own line ending.
  return [header].concat(body).join('\r\n') + '\r\n';
}

// ---- Shift requests (client-initiated, Pathway A) --------------------------
const SHIFT_REQUEST_STATUSES = Object.freeze(['requested', 'posted', 'declined', 'withdrawn']);
const SHIFT_REQUEST_TRANSITIONS = Object.freeze({
  requested: ['posted', 'declined', 'withdrawn'],
  posted: [], declined: [], withdrawn: []
});
const canTransitionRequest = (from, to) => (SHIFT_REQUEST_TRANSITIONS[from] || []).includes(to);

// ---- Shift validation ------------------------------------------------------
function validateShift(input) {
  const body = input && typeof input === 'object' ? input : {};
  const errors = [];

  const start = new Date(body.start).getTime();
  const end = new Date(body.end).getTime();
  if (!isFinite(start)) errors.push({ field: 'start', code: 'START_INVALID', message: 'Give a start time.' });
  if (!isFinite(end)) errors.push({ field: 'end', code: 'END_INVALID', message: 'Give an end time.' });
  if (isFinite(start) && isFinite(end) && end <= start) {
    errors.push({ field: 'end', code: 'END_BEFORE_START', message: 'The shift ends before it starts.' });
  }
  if (isFinite(start) && isFinite(end) && end - start > 24 * 3600 * 1000) {
    // Live-in care is scheduled as consecutive days, not one 72-hour row, so a
    // shift longer than a day is a typo far more often than an intent.
    errors.push({ field: 'end', code: 'SHIFT_TOO_LONG', message: 'A single shift cannot run longer than 24 hours. Book consecutive shifts.' });
  }
  const staffRole = body.staffRole ? String(body.staffRole).trim().toLowerCase() : null;
  if (staffRole && staffRole === 'provider') {
    errors.push({ field: 'staffRole', code: 'STAFF_ROLE_PROVIDER', message: 'Providers are scheduled on the clinical calendar in the EHR, not here.' });
  } else if (staffRole && !STAFF_SHIFT_ROLES[staffRole]) {
    errors.push({ field: 'staffRole', code: 'STAFF_ROLE_INVALID', message: `"${body.staffRole}" is not a role that is scheduled here.` });
  }
  if (staffRole && STAFF_SHIFT_ROLES[staffRole] && !STAFF_SHIFT_ROLES[staffRole].clientVisits && body.clientId) {
    errors.push({ field: 'clientId', code: 'STAFF_ROLE_NO_CLIENT', message: `A ${STAFF_SHIFT_ROLES[staffRole].label} shift is office time and has no client.` });
  }
  if (!staffRole && !body.clientId) errors.push({ field: 'clientId', code: 'CLIENT_REQUIRED', message: 'Pick a client.' });

  const required = staffRole ? { ok: true, level: null } : normalizeLicenseRequirement(body.requiredLicenseLevel);
  if (!required.ok) {
    errors.push({
      field: 'requiredLicenseLevel', code: 'LICENSE_LEVEL_INVALID',
      message: `"${body.requiredLicenseLevel}" is not a license level. Use a level, or "any" to open the shift to every caregiver.`
    });
  }
  const visibility = staffRole ? 'assigned' : (body.poolVisibility || 'all_eligible');
  if (!staffRole && !['all_eligible', 'care_team'].includes(visibility)) {
    errors.push({ field: 'poolVisibility', code: 'VISIBILITY_INVALID', message: 'Visibility is all_eligible or care_team.' });
  }

  return {
    valid: errors.length === 0,
    errors,
    clean: {
      clientId: body.clientId || null,
      staffRole: staffRole && STAFF_SHIFT_ROLES[staffRole] ? staffRole : null,
      start: isFinite(start) ? new Date(start).toISOString() : null,
      end: isFinite(end) ? new Date(end).toISOString() : null,
      // 'any' is stored as null, so eligibility has exactly one shape to read
      // and no row carries a second spelling of "no requirement".
      requiredLicenseLevel: required.level,
      openToAllLevels: required.ok && !required.level,
      poolVisibility: visibility,
      careTier: body.careTier ? String(body.careTier).trim().slice(0, 20) : null,
      notes: String(body.notes || '').trim().slice(0, 2000)
    }
  };
}

// ============================================================================
// EDITING A POSTED SHIFT (owner request, 2026-09-20)
// ============================================================================
// A shift was write-once: posted, then moved through its lifecycle, and the
// only way to correct a wrong time was to cancel it and post another — which
// loses the claim, the assignment and the caregiver's acceptance along with the
// typo. The owner's ask is the plain one: fix the time, including on a shift
// that has already happened.
//
// WHAT MAY BE EDITED IS AN ALLOW-LIST, for the same reason the enrollment
// editor's is: a key the list does not carry never reaches the row. Two values
// are deliberately outside it.
//
//   clientId — moving a shift to another client is not a correction, it is a
//     different shift. It would have to re-run the enrollment gate, the
//     geofence, the care-team visibility and the caregiver's eligibility, and
//     any time log already filed against it names the old client. Cancel and
//     repost.
//   status — the lifecycle is a state machine with its own routes and its own
//     refusals. An editor that can set a status is a second, quieter way to
//     confirm a shift nobody accepted.
const SHIFT_EDITABLE_FIELDS = Object.freeze([
  'start', 'end', 'requiredLicenseLevel', 'poolVisibility', 'careTier', 'notes', 'payRate'
]);

// A cancelled shift is a tombstone: it did not happen, nothing is derived from
// it and there is nothing on it to correct. Everything else is editable —
// INCLUDING completed and in-progress, which is the owner's whole point.
const EDITABLE_SHIFT_STATUSES = Object.freeze([
  'open', 'claimed', 'assigned', 'confirmed', 'in_progress', 'completed'
]);

const canEditShift = (shift) => !!shift && EDITABLE_SHIFT_STATUSES.includes(shift.status);

// The field on the row each editable key writes to.
const SHIFT_EDIT_COLUMN = Object.freeze({
  start: 'start', end: 'end', requiredLicenseLevel: 'required_license_level',
  poolVisibility: 'pool_visibility', careTier: 'care_tier', notes: 'notes', payRate: 'pay_rate'
});

// An ABSENT key means "leave this alone"; a key present and empty means "clear
// it". Collapsing the two is how an edit form that cannot show a field wipes
// it — the trap the enrollment editor hit two days ago, one surface along.
function validateShiftEdit(shift, input) {
  const body = input && typeof input === 'object' ? input : {};
  const errors = [];
  const changes = [];
  const next = {};

  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

  Object.keys(body).forEach(k => {
    if (k === 'clientId' || k === 'status') {
      errors.push({
        field: k, code: k === 'clientId' ? 'CLIENT_NOT_EDITABLE' : 'STATUS_NOT_EDITABLE',
        message: k === 'clientId'
          ? 'A shift cannot be moved to a different client. Cancel it and post a new one.'
          : 'Use the shift actions to move a shift through its lifecycle.'
      });
    }
  });

  // Times are validated as a PAIR against whatever the row will hold after the
  // edit, so moving only the start still gets checked against the existing end.
  const startIso = has('start') ? new Date(body.start).getTime() : new Date(shift.start).getTime();
  const endIso = has('end') ? new Date(body.end).getTime() : new Date(shift.end).getTime();
  if (has('start') && !isFinite(startIso)) errors.push({ field: 'start', code: 'START_INVALID', message: 'Give a start time.' });
  if (has('end') && !isFinite(endIso)) errors.push({ field: 'end', code: 'END_INVALID', message: 'Give an end time.' });
  if (isFinite(startIso) && isFinite(endIso)) {
    if (endIso <= startIso) errors.push({ field: 'end', code: 'END_BEFORE_START', message: 'The shift ends before it starts.' });
    else if (endIso - startIso > 24 * 3600 * 1000) {
      errors.push({ field: 'end', code: 'SHIFT_TOO_LONG', message: 'A single shift cannot run longer than 24 hours. Book consecutive shifts.' });
    }
  }
  // A time in the past is deliberately ACCEPTED. Correcting last Tuesday's
  // shift is the owner's stated reason for this route existing.
  if (has('start') && isFinite(startIso)) {
    const iso = new Date(startIso).toISOString();
    if (iso !== shift.start) { next.start = iso; changes.push('start'); }
  }
  if (has('end') && isFinite(endIso)) {
    const iso = new Date(endIso).toISOString();
    if (iso !== shift.end) { next.end = iso; changes.push('end'); }
  }

  if (has('requiredLicenseLevel')) {
    const required = normalizeLicenseRequirement(body.requiredLicenseLevel);
    if (!required.ok) {
      errors.push({
        field: 'requiredLicenseLevel', code: 'LICENSE_LEVEL_INVALID',
        message: `"${body.requiredLicenseLevel}" is not a license level. Use a level, or "any" to open the shift to every caregiver.`
      });
    } else if ((required.level || null) !== (shift.required_license_level || null)) {
      next.requiredLicenseLevel = required.level;
      changes.push('requiredLicenseLevel');
    }
  }

  if (has('poolVisibility')) {
    const v = body.poolVisibility || 'all_eligible';
    if (!['all_eligible', 'care_team'].includes(v)) {
      errors.push({ field: 'poolVisibility', code: 'VISIBILITY_INVALID', message: 'Visibility is all_eligible or care_team.' });
    } else if (v !== shift.pool_visibility) { next.poolVisibility = v; changes.push('poolVisibility'); }
  }

  if (has('careTier')) {
    const v = body.careTier ? String(body.careTier).trim().slice(0, 20) : null;
    if (v !== (shift.care_tier || null)) { next.careTier = v; changes.push('careTier'); }
  }

  if (has('notes')) {
    const v = String(body.notes === null || body.notes === undefined ? '' : body.notes).trim().slice(0, 2000);
    if (v !== (shift.notes || '')) { next.notes = v; changes.push('notes'); }
  }

  if (has('payRate')) {
    const v = cg.normalizePayRate(body.payRate);
    if (v !== cg.normalizePayRate(shift.pay_rate)) { next.payRate = v; changes.push('payRate'); }
  }

  return { valid: errors.length === 0, errors, clean: next, changes };
}


// ---- A caregiver asks for a shift to change --------------------------------
// Owner-directed, 2026-09-21: "caregivers should be able to request adjustments
// in scheduled shift times in the app."
//
// Before this, a caregiver holding a confirmed shift had NO route at all. They
// could decline an offer they had not yet accepted, and after that the only
// lever was phoning the office — so the ask left no record, and the pattern of
// who asks for what was invisible. This is the ask, in the app, with an answer
// that comes back to them.
//
// AN ASK IS NOT A CHANGE. The request writes nothing to the shift. An admin or
// a manager approves it, and the approval runs through the SAME editor a
// hand-typed correction runs through — the holder's eligibility, the overlap
// check, the time log following the shift, the derived flags being re-derived.
// A second writer for one value is how the board and the timesheet start
// disagreeing, which is the failure this repo keeps paying for.
const CHANGE_REQUEST_KINDS = Object.freeze(['time_change', 'drop']);

// A shift they hold, OR an offer still waiting on their answer (owner-directed,
// 2026-09-21: "the caregiver should be able to request time changes for shifts
// they haven't accepted, too").
//
// An offer is exactly where a time question is cheapest to answer: the
// alternative to negotiating is the caregiver declining outright, and then the
// office has lost them and still has the shift. Approving a change on an offer
// leaves it AN OFFER — it goes back for their acceptance, it is not confirmed
// on their behalf.
//
// A started or finished shift is not a schedule question any more; that is a
// timesheet correction, which is admin's own route with its own mandatory
// reason.
const REQUESTABLE_SHIFT_STATUSES = Object.freeze(['confirmed', 'assigned']);

// WHICH KINDS MAKE SENSE IN WHICH STATE. Handing back an offer is what Decline
// already does — a second, quieter door to do the same thing is how two paths
// drift, and one of them stops sending the notification the other sends. So on
// an offer the only ask is a time change, and the refusal points at Decline
// rather than pretending the option does not exist.
const KINDS_BY_SHIFT_STATUS = Object.freeze({
  confirmed: Object.freeze(['time_change', 'drop']),
  assigned: Object.freeze(['time_change'])
});
const kindsFor = (status) => KINDS_BY_SHIFT_STATUS[status] || [];

// OWNER DECISION, 2026-09-21: a request needs a notice minimum, and inside it
// the caregiver phones instead. ONE constant — change this line to change the
// policy. The refusal deliberately names the office and says to call rather
// than just saying no: a dead end is how a control gets worked around, and a
// caregiver who cannot tell us at all is worse than one who tells us late.
const CHANGE_REQUEST_NOTICE_MINUTES = 24 * 60;

// `closed` is not a decision anybody made: it is what a pending request becomes
// when the shift it is about no longer has that caregiver on it — they declined
// the offer, or the office released them. Leaving it pending would fill the
// office queue with questions nobody can act on, and answering it would act on
// a shift that has moved on.
const CHANGE_REQUEST_STATUSES = Object.freeze(['pending', 'approved', 'declined', 'withdrawn', 'closed']);

// Can this caregiver ask about this shift, right now? Split out from the route
// so the SCREEN and the API answer the same question — the app must never
// offer a control the server is going to refuse.
function canRequestShiftChange(shift, at = new Date()) {
  if (!shift) return { ok: false, code: 'SHIFT_NOT_FOUND', message: 'Shift not found.' };
  if (!REQUESTABLE_SHIFT_STATUSES.includes(shift.status)) {
    return {
      ok: false, code: 'SHIFT_NOT_REQUESTABLE', status: shift.status,
      message: shift.status === 'assigned'
        ? 'This shift is still an offer. Accept it, or decline it, from the offer itself.'
        : `A ${String(shift.status).replace(/_/g, ' ')} shift cannot be changed by request. Speak to the office.`
    };
  }
  const startMs = shift.start ? new Date(shift.start).getTime() : NaN;
  if (!isFinite(startMs)) return { ok: false, code: 'SHIFT_START_INVALID', message: 'That shift has no usable start time.' };

  // `new Date(null)` is the EPOCH and the epoch is finite, so an empty `at`
  // would read as 1970 and make every shift look like it had decades of
  // notice. Same trap the flag re-derivation hit on 2026-09-20.
  const nowMs = (at === null || at === undefined || at === '') ? NaN : new Date(at).getTime();
  if (!isFinite(nowMs)) return { ok: false, code: 'NOW_INVALID', message: 'Could not read the current time.' };

  const minutesOfNotice = Math.floor((startMs - nowMs) / 60000);
  if (minutesOfNotice <= 0) {
    return {
      ok: false, code: 'SHIFT_ALREADY_STARTED', minutesOfNotice,
      message: 'That shift has already started. Speak to the office.'
    };
  }
  if (minutesOfNotice < CHANGE_REQUEST_NOTICE_MINUTES) {
    return {
      ok: false, code: 'CHANGE_REQUEST_TOO_LATE', minutesOfNotice,
      requiredMinutes: CHANGE_REQUEST_NOTICE_MINUTES,
      message: `A change is requested at least ${Math.round(CHANGE_REQUEST_NOTICE_MINUTES / 60)} hours ahead, and that shift starts in ${describeNotice(minutesOfNotice)}. Call the office so somebody can act on it today.`
    };
  }
  return { ok: true, minutesOfNotice };
}

// "in 3 hours", "in 45 minutes" — a caregiver reading a refusal on a phone
// needs to know how short they were, not a raw minute count.
function describeNotice(minutes) {
  const m = Math.max(0, Math.floor(Number(minutes) || 0));
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'}`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? '' : 's'}`;
}

// What the caregiver is asking for. A `time_change` carries a proposed start
// and end; a `drop` carries neither and means "I cannot work this one".
//
// A REASON IS REQUIRED ON BOTH. The office is being asked to move a client's
// care or find a replacement, and "no reason given" is not something anyone can
// act on or weigh. It is also the only field that makes a repeated pattern
// readable later.
function validateChangeRequest(shift, input) {
  const body = input && typeof input === 'object' ? input : {};
  const errors = [];
  const clean = {};

  const kind = String(body.kind || '').trim();
  const allowedKinds = kindsFor(shift && shift.status);
  if (!CHANGE_REQUEST_KINDS.includes(kind)) {
    errors.push({
      field: 'kind', code: 'KIND_INVALID',
      message: 'Say whether you are asking to change the time or to hand the shift back.',
      options: allowedKinds.slice()
    });
  } else if (!allowedKinds.includes(kind)) {
    // Refused BY NAME with what to do instead. Silently dropping it would read
    // as "sent" and nothing would happen.
    errors.push({
      field: 'kind', code: 'KIND_NOT_FOR_THIS_SHIFT',
      message: kind === 'drop' && shift && shift.status === 'assigned'
        ? 'You have not accepted this shift yet — decline the offer instead of asking to hand it back.'
        : `That is not something you can ask about a ${String(shift && shift.status).replace(/_/g, ' ')} shift.`,
      options: allowedKinds.slice()
    });
  } else {
    clean.kind = kind;
  }

  const reason = String(body.reason === null || body.reason === undefined ? '' : body.reason).trim();
  if (!reason) {
    errors.push({ field: 'reason', code: 'REASON_REQUIRED', message: 'Tell the office why, in a sentence.' });
  } else {
    clean.reason = reason.slice(0, 1000);
  }

  if (kind === 'time_change') {
    const startMs = body.proposedStart ? new Date(body.proposedStart).getTime() : NaN;
    const endMs = body.proposedEnd ? new Date(body.proposedEnd).getTime() : NaN;
    if (!isFinite(startMs)) errors.push({ field: 'proposedStart', code: 'START_INVALID', message: 'Give the start time you are asking for.' });
    if (!isFinite(endMs)) errors.push({ field: 'proposedEnd', code: 'END_INVALID', message: 'Give the end time you are asking for.' });
    if (isFinite(startMs) && isFinite(endMs)) {
      if (endMs <= startMs) {
        errors.push({ field: 'proposedEnd', code: 'END_BEFORE_START', message: 'That ends before it starts.' });
      } else if (endMs - startMs > 24 * 3600 * 1000) {
        errors.push({ field: 'proposedEnd', code: 'SHIFT_TOO_LONG', message: 'A single shift cannot run longer than 24 hours.' });
      } else if (startMs <= Date.now()) {
        errors.push({ field: 'proposedStart', code: 'START_IN_PAST', message: 'Ask for a time that has not already passed.' });
      } else {
        const sIso = new Date(startMs).toISOString();
        const eIso = new Date(endMs).toISOString();
        // An ask that matches what is already on the board is not an ask. It
        // would sit in the queue, get approved, change nothing, and read to
        // everyone as though something had been done.
        if (sIso === shift.start && eIso === shift.end) {
          errors.push({
            field: 'proposedStart', code: 'NO_CHANGE_REQUESTED',
            message: 'That is the time the shift already has.'
          });
        } else {
          clean.proposedStart = sIso;
          clean.proposedEnd = eIso;
        }
      }
    }
  }

  return { valid: errors.length === 0, errors, clean };
}

// An open request is one still waiting on somebody. ONE per shift at a time:
// clicking Ask twice is the commonest way to get two of everything, and two
// pending asks about one shift means whoever works the queue answers the same
// question twice and the second answer overwrites the first.
const isOpenChangeRequest = (row) => !!row && row.status === 'pending';

function findOpenChangeRequest(rows, shiftId) {
  return (Array.isArray(rows) ? rows : []).find(r => isOpenChangeRequest(r) && String(r.shift_id) === String(shiftId)) || null;
}

// ---- The flags a corrected schedule makes wrong -----------------------------
// A time log carries two different kinds of flag and the difference decides
// what an edit may touch. `late_clock_in`, `early_clock_out` and
// `late_clock_out` are DERIVED — they are the gap between the schedule and what
// the caregiver did, so correcting a schedule that was wrong makes them wrong
// too. Somebody who arrived exactly on time for a 1pm visit posted at 9am is
// carrying a four-hour "late" mark they did not earn, and that mark is the
// whole reason the office is correcting the shift.
//
// The geofence verdicts, `no_clock_out`, `manual_entry` and `admin_edited` are
// OBSERVATIONS. Where somebody stood is not a function of what the calendar
// said, so an edit never rewrites them.
// ---- The office ends a visit that is under way ----------------------------
// Owner request, 2026-10-22: admin and manager need to be able to take a shift
// off the board, or adjust it, while a caregiver is clocked in on it.
//
// ⚠️ STOPPING THE CLOCK IS NOT A SIDE EFFECT HERE — IT IS THE WHOLE
// CORRECTNESS OF IT. Cancelling an in-progress shift without closing its time
// log leaves the caregiver clocked in on a cancelled shift with NO WAY OUT:
// the clock-out route requires `status === 'in_progress'`, so it would refuse
// them for ever, the open log would never get a `total_minutes`, and the hours
// they actually worked would vanish from payroll. So the cancel and the
// clock-out are one act.
//
// Three rules, and each is a thing somebody loses money or trust over:
//
//   1. THE HOURS WORKED ARE A FACT AND THEY SURVIVE. `clock_in_at` is never
//      touched and `total_minutes` is computed to the moment the office ended
//      it. Care that was given gets paid whatever the paperwork says — the
//      same rule that keeps clock-in and clock-out outside every gate in this
//      system.
//   2. NO `early_clock_out`. The caregiver did not leave early; somebody at
//      the office stopped their clock. Awarding it is a mark on their record
//      they did not earn, which is exactly why a corrected schedule re-derives
//      these flags rather than keeping them.
//   3. IT IS NEVER MISTAKEN FOR A CAREGIVER'S OWN CLOCK-OUT. `ended_by_office`
//      plus who, when and why ride on the row, because "the caregiver went
//      home" and "the office called the visit off" are different facts and
//      payroll reads this row, not the shift.
//
// Was this clock still running long after the visit should have finished?
// Measured against the SHIFT'S OWN SCHEDULE, which the time log carries its own
// copy of precisely so payroll never has to go and look it up. With no schedule
// to measure against, an implausibly long single clock answers the same
// question. Either way the answer decides whether the hours are a fact or a
// question for a person.
function isStaleClock(log, endedAt, elapsed) {
  // ⚠️ `new Date(null)` IS THE EPOCH, AND THE EPOCH IS FINITE. Reject the
  // empties BEFORE constructing a Date, or a log with no schedule measures
  // itself against 1970, reads as stale at three hours, and silently drops the
  // hours of a visit nobody did anything wrong on. This repo has paid for that
  // trap twice already (the re-derived flags, the Eastern formatter); it is
  // the third.
  const se = log && log.scheduled_end;
  const end = (se === null || se === undefined || se === '') ? NaN : new Date(se).getTime();
  const stopped = (endedAt === null || endedAt === undefined || endedAt === '') ? NaN : new Date(endedAt).getTime();
  if (isFinite(end) && isFinite(stopped)) {
    return stopped > end + STALE_CLOCK_AFTER_MINUTES * 60000;
  }
  return typeof elapsed === 'number' && elapsed > MAX_PLAUSIBLE_SHIFT_MINUTES;
}

// Pure: it returns the fields to write and touches nothing, so both doors (the
// single cancel and the bulk remove) can share one writer rather than keeping
// two copies of a rule that must not drift.
function closeOfficeEndedLog(log, { at, reason, byId, byName, documented } = {}) {
  if (!log) return null;
  const endedAt = at || new Date().toISOString();

  // Geofence verdicts are OBSERVATIONS of where somebody stood and are never
  // rewritten. `early_clock_out` is dropped: see rule 2.
  const kept = (Array.isArray(log.flags) ? log.flags : []).filter(f => f !== 'early_clock_out');
  const flags = kept.slice();
  if (!flags.includes('ended_by_office')) flags.push('ended_by_office');
  if (!documented && !flags.includes('no_visit_log')) flags.push('no_visit_log');

  // ⚠️ A STALE CLOCK IS NOT HOURS WORKED, and this is the guard that keeps a
  // forgotten clock-out off somebody's pay. Rule 1 above says the hours worked
  // survive — true when the office ends a visit that is actually happening. It
  // is NOT true when the office is closing out a clock the caregiver left
  // running: "now" is when an administrator pressed a button, not when the
  // caregiver went home, and measuring to it pays days for a four-hour visit.
  // When we cannot tell, the row carries no total at all — the rule
  // `totalMinutes` already follows for an impossible interval, and the rule the
  // pay-rate column follows: a blank asks payroll a question, a number answers
  // it and would be paid.
  const elapsed = totalMinutes(log.clock_in_at, endedAt);
  const stale = isStaleClock(log, endedAt, elapsed);
  if (stale && !flags.includes('hours_need_review')) flags.push('hours_need_review');

  return {
    clock_out_at: endedAt,
    // The caregiver's own clock-out records where they were standing. Nobody
    // was standing anywhere when the office pressed a button, so claiming a
    // location would be inventing one.
    clock_out_gps: null,
    clock_out_geofence: { verdict: 'unverifiable', reason: 'The office ended this visit; no clock-out location was taken.' },
    total_minutes: stale ? null : elapsed,
    flags,
    ended_by_office: true,
    ended_by_office_at: endedAt,
    ended_by_office_id: byId || null,
    ended_by_office_name: byName || null,
    ended_by_office_reason: String(reason || '').slice(0, 1000)
  };
}

const SCHEDULE_DERIVED_FLAGS = Object.freeze(['late_clock_in', 'early_clock_out', 'late_clock_out']);

function rederiveScheduleFlags(log, shift, graceMinutes = DEFAULT_GRACE_MINUTES) {
  const kept = (log && Array.isArray(log.flags) ? log.flags : [])
    .filter(f => !SCHEDULE_DERIVED_FLAGS.includes(f));
  const derived = [];
  // `new Date(null)` is the EPOCH, not an invalid date, and the epoch is
  // finite — so a visit still running, with no clock-out yet, computed as
  // having clocked out in 1970 and earned an "early clock out". An empty value
  // is rejected before a Date is ever constructed. Same trap as the formatter
  // that printed "12/31/1969, 7:00 PM" for a missing time (2026-09-16).
  const at = (v) => (v === null || v === undefined || v === '' ? NaN : new Date(v).getTime());
  const start = at(shift && shift.start);
  const end = at(shift && shift.end);
  const inAt = at(log && log.clock_in_at);
  const outAt = at(log && log.clock_out_at);

  if (isFinite(start) && isFinite(inAt) && inAt > start + graceMinutes * 60000) derived.push('late_clock_in');
  if (isFinite(end) && isFinite(outAt)) {
    // An OFFICE-ENDED visit never earns `early_clock_out`, here either. The
    // clock was stopped for the caregiver, so re-deriving it from a corrected
    // schedule would quietly put back the mark `closeOfficeEndedLog` removed —
    // and a schedule correction is exactly when that would happen.
    const officeEnded = !!(log && log.ended_by_office);
    if (!officeEnded && outAt < end - graceMinutes * 60000) derived.push('early_clock_out');
    if (outAt > end + graceMinutes * 60000) derived.push('late_clock_out');
  }
  // Order is preserved so a diff of the row reads as a change of substance
  // rather than a reshuffle.
  return kept.concat(derived.filter(f => !kept.includes(f)));
}

// ============================================================================
// BULK POSTING (owner request, 2026-09-20)
// ============================================================================
// Home care is a standing pattern — "Mon, Wed, Fri, 9 to 1, through the end of
// November" — and posting it one row at a time is forty identical form fills
// with forty chances to fat-finger one.
//
// The times are EASTERN WALL CLOCK, expanded here rather than in the browser.
// "9am every Monday" is 13:00Z in October and 14:00Z in November: a generator
// that adds seven days to an instant is an hour wrong for half the year, which
// is the availability-matcher bug (2026-09-16) pointed at creation instead of
// matching. Every occurrence is built from its own date through
// instantFromZoned, so the clock is right on both sides of the transition.
const MAX_BULK_OCCURRENCES = 200;

function expandRecurrence(input) {
  const body = input && typeof input === 'object' ? input : {};
  const errors = [];

  const startDate = String(body.startDate || '').trim();
  const endDate = String(body.endDate || '').trim();
  if (!isIsoDate(startDate)) errors.push({ field: 'startDate', code: 'START_DATE_INVALID', message: 'Give a first date.' });
  if (!isIsoDate(endDate)) errors.push({ field: 'endDate', code: 'END_DATE_INVALID', message: 'Give a last date.' });
  if (isIsoDate(startDate) && isIsoDate(endDate) && dayStartUtc(endDate) < dayStartUtc(startDate)) {
    errors.push({ field: 'endDate', code: 'DATE_RANGE_BACKWARDS', message: 'The last date is before the first.' });
  }

  const startTime = String(body.startTime || '').trim();
  const endTime = String(body.endTime || '').trim();
  if (!isTime(startTime)) errors.push({ field: 'startTime', code: 'START_TIME_INVALID', message: 'Give a start time as HH:MM.' });
  if (!isTime(endTime)) errors.push({ field: 'endTime', code: 'END_TIME_INVALID', message: 'Give an end time as HH:MM.' });

  const rawDays = Array.isArray(body.daysOfWeek) ? body.daysOfWeek : [];
  const days = [];
  rawDays.forEach(d => {
    const norm = normalizeDay(d);
    if (!norm) errors.push({ field: 'daysOfWeek', code: 'DAY_INVALID', message: `"${d}" is not a day of the week.` });
    else if (!days.includes(norm)) days.push(norm);
  });
  if (days.length === 0 && rawDays.length === 0) {
    errors.push({ field: 'daysOfWeek', code: 'DAYS_REQUIRED', message: 'Pick at least one day of the week.' });
  }

  // An overnight shift is legitimate — 10pm to 6am is a real home-care shift —
  // and it ends on the NEXT calendar day. Expressed here rather than refused,
  // the same way availability already models an overnight window.
  const overnight = isTime(startTime) && isTime(endTime) && minutesOfDay(endTime) <= minutesOfDay(startTime);

  if (errors.length > 0) return { valid: false, errors, occurrences: [] };

  const occurrences = [];
  let truncated = false;
  for (let ts = dayStartUtc(startDate); ts <= dayStartUtc(endDate); ts += DAY_MS) {
    const date = new Date(ts).toISOString().slice(0, 10);
    // The weekday of a plain calendar date, which has no timezone of its own.
    const weekday = DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
    if (!days.includes(weekday)) continue;
    if (occurrences.length >= MAX_BULK_OCCURRENCES) { truncated = true; break; }
    const start = practiceTime.instantFromZoned(date, startTime);
    const endDay = overnight ? new Date(ts + DAY_MS).toISOString().slice(0, 10) : date;
    const end = practiceTime.instantFromZoned(endDay, endTime);
    if (!start || !end) continue;
    occurrences.push({ date, start, end });
  }

  if (occurrences.length === 0) {
    return {
      valid: false, occurrences: [],
      errors: [{
        field: 'daysOfWeek', code: 'NO_OCCURRENCES',
        message: 'No dates in that range fall on the days you picked.'
      }]
    };
  }
  if (truncated) {
    return {
      valid: false, occurrences: [],
      errors: [{
        field: 'endDate', code: 'TOO_MANY_OCCURRENCES',
        message: `That range is more than ${MAX_BULK_OCCURRENCES} shifts. Post it in shorter stretches.`
      }]
    };
  }
  return { valid: true, errors: [], occurrences, overnight };
}

// A shift that has already been posted twice for the same client at the same
// time is somebody clicking Post twice, not two visits. Bulk posting skips it
// rather than refusing the whole batch — and a CANCELLED row does not count,
// because reposting a shift that was called off is a real thing to do.
function findDuplicateShift(rows, clientId, start, end) {
  return (rows || []).find(r =>
    r && r.client_id === clientId && r.status !== 'cancelled' &&
    r.start === start && r.end === end) || null;
}

// ---- Removing in bulk ------------------------------------------------------
// Cancelling is the normal answer and it leaves a tombstone, because a shift
// somebody was confirmed on is a record of care that was promised. But a batch
// posted to the wrong client is a TYPO, and forty cancelled tombstones for a
// mistake nobody ever saw is clutter that makes the real cancellations harder
// to find.
//
// So a shift is deleted outright only when nobody has ever held it: still open,
// never claimed, never assigned, no caregiver, and no time log against it.
// Anything else cancels, with its reason, exactly as the single-shift route
// already does. Which of the two happened is reported per row, never guessed at
// by the caller.
function isNeverHeld(shift, timeLogs) {
  if (!shift || shift.status !== 'open') return false;
  if (shift.caregiver_id || shift.claimed_at || shift.assigned_at || shift.confirmed_at) return false;
  if (shift.started_at || shift.completed_at) return false;
  return !(timeLogs || []).some(l => l && String(l.shift_id) === String(shift.id));
}

// ---- Editing a batch of shifts in one go ----------------------------------
// Owner-directed, 2026-10-05: "add the option to bulk delete or bulk edit
// shifts already released to the pool."
//
// Bulk REMOVAL already existed (PR #104) and already handles a pool shift
// correctly — one nobody ever held is a posting mistake and is taken off the
// board rather than left as a tombstone. What did not exist is editing a
// batch, so correcting forty rows of a mistaken bulk post meant opening forty
// editors.
//
// ⚠️ A BATCH EDIT CANNOT TAKE AN ABSOLUTE START AND END, and that is the whole
// shape of this. Handing forty shifts one instant would stack all forty on top
// of each other at one moment — forty visits to one client at 9am on one
// Tuesday. What an office actually means by "these all move to 10 to 2" is a
// TIME OF DAY, with every shift keeping its own calendar date. So the batch
// speaks `startTime`/`endTime` as HH:MM, exactly as the bulk POST form already
// does, and each shift's own date is read back out of its stored instant.
//
// THE DATE IS READ IN EASTERN, NEVER IN UTC. A 9pm Georgia shift is already
// tomorrow in UTC, so `shift.start.slice(0, 10)` would move it to the wrong
// day — the bug class this repo has now paid for three times (the availability
// matcher, the calendar buckets, the payroll CSV). `zonedParts` answers the
// date it is in Georgia.
//
// It returns a body for `validateShiftEdit`/`applyShiftEdit` and never writes
// anything: ONE writer for a shift's time, and this is not it.
const BULK_EDIT_FIELDS = Object.freeze([
  'startTime', 'endTime', 'requiredLicenseLevel', 'poolVisibility', 'careTier', 'notes', 'payRate'
]);

// The batch spec itself, checked once before a single shift is touched. The
// TEMPLATE is all-or-nothing and the OCCURRENCES are not — the rule bulk
// posting settled: a malformed licence level writes nothing at all, while one
// shift of forty clashing must not refuse the other thirty-nine.
function validateBulkEdit(input) {
  const body = input && typeof input === 'object' ? input : {};
  const errors = [];
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);

  Object.keys(body).forEach(k => {
    if (k === 'start' || k === 'end') {
      errors.push({
        field: k, code: 'ABSOLUTE_TIME_NOT_ALLOWED',
        message: 'A batch takes a time of day (startTime/endTime), not one instant — every shift keeps its own date.'
      });
    }
    if (k === 'clientId' || k === 'status') {
      errors.push({
        field: k, code: k === 'clientId' ? 'CLIENT_NOT_EDITABLE' : 'STATUS_NOT_EDITABLE',
        message: k === 'clientId'
          ? 'A shift cannot be moved to a different client. Cancel it and post a new one.'
          : 'Use the shift actions to move a shift through its lifecycle.'
      });
    }
  });

  // BOTH ENDS OR NEITHER. A new start with the old end is ambiguous across a
  // batch whose shifts are not all the same length: a 9–13 and a 9–17 given
  // only "start 10:00" would become 10–13 and 10–17, which is two different
  // decisions from one instruction. Asking for both is one extra box and it
  // removes the guess.
  if (has('startTime') !== has('endTime')) {
    errors.push({
      field: has('startTime') ? 'endTime' : 'startTime', code: 'TIME_PAIR_REQUIRED',
      message: 'Give both a start time and an end time, or neither — a batch holds shifts of different lengths.'
    });
  }
  if (has('startTime') && !isTime(body.startTime)) {
    errors.push({ field: 'startTime', code: 'START_TIME_INVALID', message: 'Give a start time as HH:MM.' });
  }
  if (has('endTime') && !isTime(body.endTime)) {
    errors.push({ field: 'endTime', code: 'END_TIME_INVALID', message: 'Give an end time as HH:MM.' });
  }

  if (has('requiredLicenseLevel')) {
    const required = normalizeLicenseRequirement(body.requiredLicenseLevel);
    if (!required.ok) {
      errors.push({
        field: 'requiredLicenseLevel', code: 'LICENSE_LEVEL_INVALID',
        message: `"${body.requiredLicenseLevel}" is not a license level. Use a level, or "any" to open the shifts to every caregiver.`
      });
    }
  }
  if (has('poolVisibility') && !['all_eligible', 'care_team'].includes(body.poolVisibility || 'all_eligible')) {
    errors.push({ field: 'poolVisibility', code: 'VISIBILITY_INVALID', message: 'Visibility is all_eligible or care_team.' });
  }

  const touched = BULK_EDIT_FIELDS.filter(k => has(k));
  if (touched.length === 0) {
    errors.push({ field: 'edit', code: 'NOTHING_TO_CHANGE', message: 'Say what to change on these shifts.' });
  }

  return { valid: errors.length === 0, errors, fields: touched };
}

// One shift's worth of the batch, as a body `validateShiftEdit` understands.
// A batch key the spec does not carry is absent from the body, and an absent
// key means "leave this alone" — the rule the single-shift editor already
// follows, so a batch that changes only the licence level cannot blank a note.
function buildBulkEditBody(shift, input) {
  const body = input && typeof input === 'object' ? input : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  const out = {};

  if (has('startTime') && has('endTime') && isTime(body.startTime) && isTime(body.endTime)) {
    // THE SHIFT'S OWN DATE, in Georgia. See the header: a UTC slice moves an
    // evening shift to the next day.
    const parts = practiceTime.zonedParts(shift.start);
    if (parts) {
      const startTime = String(body.startTime).trim();
      const endTime = String(body.endTime).trim();
      // An overnight shift ends on the NEXT calendar day — 10pm to 6am is a
      // real home-care shift. Same rule `expandRecurrence` applies when it
      // builds a pattern, rather than a second reading of it here.
      const overnight = minutesOfDay(endTime) <= minutesOfDay(startTime);
      const start = practiceTime.instantFromZoned(parts.isoDate, startTime);
      const endDay = overnight
        ? new Date(dayStartUtc(parts.isoDate) + DAY_MS).toISOString().slice(0, 10)
        : parts.isoDate;
      const end = practiceTime.instantFromZoned(endDay, endTime);
      if (start && end) { out.start = start; out.end = end; }
    }
  }

  ['requiredLicenseLevel', 'poolVisibility', 'careTier', 'notes', 'payRate'].forEach(k => {
    if (has(k)) out[k] = body[k];
  });

  return out;
}

// ---- Whether a person's availability covers a time -------------------------
// Owner, 2026-11-08: clinicians submit availability the same way caregivers
// do, and booking a clinical visit checks it. One answer for both:
//   NONE     no availability on file
//   INSIDE   the submission in force covers the whole visit
//   OUTSIDE  it does not
// The submission in force is the newest (availability is append-only).
function availabilityVerdict(rows, personId, start, end) {
  const mine = (rows || []).filter(r => r && String(r.caregiver_id) === String(personId))
    .sort((a, b) => String(b.submitted_at || '').localeCompare(String(a.submitted_at || '')));
  const current = mine[0];
  if (!current) return { status: 'NONE', submittedAt: null };
  const covers = availabilityCoversShift({
    effectiveFrom: current.effective_from, blackoutDates: current.blackout_dates || [], windows: current.windows || []
  }, { start, end });
  return { status: covers ? 'INSIDE' : 'OUTSIDE', submittedAt: current.submitted_at || null };
}

// ---- HOURS ON A CANCELLED SHIFT -------------------------------------------
// Owner report, 2026-11-27: a shift taken off the board kept showing on the
// payroll report, the payroll run and the invoices. Every one of those reads
// TIME LOGS, never the shift, so a shift set to cancelled by hand (the status
// override) left its clocked hours paid and billed.
//
// A cancelled shift's hours stop counting, with ONE exception: a visit the
// office ended while it was under way (`ended_by_office`). Those hours were
// worked and are kept on purpose (see closeOfficeEndedLog, rule 1).
//
// `shiftsById` is a Map of shift id -> shift row. Pure.
function hoursVoidedByCancel(log, shiftsById) {
  // Hours already paid in an approved run stay on the record; a correction
  // to paid hours is a line on the next run, never a silent disappearance.
  if (!log || !log.shift_id || log.ended_by_office || log.payroll_run_id) return false;
  const s = shiftsById && shiftsById.get(String(log.shift_id));
  return !!(s && s.status === 'cancelled');
}
function shiftIndex(shiftRows) {
  return new Map((shiftRows || []).filter(r => r && r.id).map(r => [String(r.id), r]));
}

module.exports = {
  hoursVoidedByCancel, shiftIndex,
  STAFF_SHIFT_ROLES, staffRoleOf, isStaffShift, staffRoleLabel,
  AVAILABILITY_LEAD_DAYS, DAYS, normalizeDay, isTime, minutesOfDay, isIsoDate, daysUntil,
  validateAvailability, availabilityCoversShift, availabilityVerdict, AVAILABILITY_CHANGE_LEAD_DAYS, availabilityLeadDays,
  SHIFT_STATUSES, SHIFT_TRANSITIONS, SHIFT_STATUS_TIMESTAMP,
  canTransitionShift, transitionRefusal, validateShift,
  SHIFT_EDITABLE_FIELDS, EDITABLE_SHIFT_STATUSES, SHIFT_EDIT_COLUMN, canEditShift, validateShiftEdit,
  SCHEDULE_DERIVED_FLAGS, rederiveScheduleFlags, closeOfficeEndedLog,
  STALE_CLOCK_AFTER_MINUTES, MAX_PLAUSIBLE_SHIFT_MINUTES, isStaleClock,
  CHANGE_REQUEST_KINDS, CHANGE_REQUEST_STATUSES, CHANGE_REQUEST_NOTICE_MINUTES,
  REQUESTABLE_SHIFT_STATUSES, KINDS_BY_SHIFT_STATUS, kindsFor,
  canRequestShiftChange, validateChangeRequest,
  describeNotice, isOpenChangeRequest, findOpenChangeRequest,
  MAX_BULK_OCCURRENCES, expandRecurrence, findDuplicateShift, isNeverHeld,
  BULK_EDIT_FIELDS, validateBulkEdit, buildBulkEditBody,
  LICENSE_REQUIREMENT_ANY, normalizeLicenseRequirement, shiftLevelLabel, isOpenToAllLevels,
  isEligibleForShift, eligibilityReason, shiftVisibility, shiftsOverlap, findShiftConflict, BLOCKING_STATUSES,
  DEFAULT_GEOFENCE_METERS, DEFAULT_GRACE_MINUTES, distanceMeters, geofenceRadiusFor, clientCoords,
  evaluateGeofence, GEOFENCE_MIN_METERS, GEOFENCE_MAX_METERS, validateClientLocation, TIME_LOG_FLAGS, clockInFlags, clockOutFlags, totalMinutes, minutesToHours,
  CLOCK_IN_WINDOW_MINUTES, clockInWindow,
  DEFAULT_PAY_PERIOD_ANCHOR, DEFAULT_PAY_PERIOD_DAYS, payPeriodFor,
  PAYROLL_CSV_COLUMNS, BILLING_CSV_COLUMNS, CAREGIVER_HOURS_CSV_COLUMNS, csvCell, toPayrollCsv,
  csvLocalDate, csvDate, csvTime,
  scheduledMinutes, hoursVsSchedule, scheduleDateMoved, exportRowDate,
  SHIFT_REQUEST_STATUSES, SHIFT_REQUEST_TRANSITIONS, canTransitionRequest
};
