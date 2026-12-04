// ============================================================================
// clientDischarge.js — DISCHARGING A CLIENT OR PATIENT (owner, 2026-12-04).
//
// "I had a hidden button be added for inactivated patients, but revise to be
// comprehensive." Deactivating an account hid the person and did nothing
// else: future caregiver shifts stayed on the board, visit reminders still
// went out, nobody recorded why the person left, and a practice-initiated
// discharge carried no notice period. This module is the RULES of a discharge;
// server.js does the writes.
//
// THE NOTICE RULES COME FROM GFC'S OWN SIGNED AGREEMENTS, not from a statute:
//   * Private Home Care Service Agreement §8: GFC may end the agreement with
//     fourteen days written notice, and may end service immediately where a
//     caregiver's safety is at risk, where care needs exceed what a private
//     home care provider license allows, or where the account is materially
//     past due after written notice.
//   * In-Home Primary Care Services Agreement: GFC may end it with thirty days
//     written notice, during which urgent needs are still covered, and will
//     provide records and reasonable help finding another provider.
//   * The client may end either at any time. A death needs no notice.
// So a GFC-initiated discharge is refused when its effective date is earlier
// than the notice period allows, and the refusal says the earliest date.
//
// THE LIFECYCLE
//   scheduled  → recorded with a reason and an effective date; care continues
//                until that date (the notice period is still care).
//   completed  → on or after the effective date: the client leaves every
//                active list, future shifts are cancelled, reminders stop.
//   cancelled  → a scheduled discharge that will not happen.
//   readmitted → a completed discharge reversed; the record is kept.
// A discharge is never deleted. Earlier ones move to `dischargeHistory`.
//
// A PARTIAL DISCHARGE. A client on BOTH lines can leave one service and keep
// the other: completion moves the service line, nothing is deactivated.
//
// Pure: no I/O.
// ============================================================================

'use strict';

const NOTICE_DAYS = Object.freeze({ PHC: 14, IHPC: 30 });

// initiatedBy: who ended the relationship, which decides whether a notice
// period applies. immediatePhc: the home care agreement lets GFC end service
// without the notice period for this reason. needsDestination: who is taking
// over is recorded, and records go to them.
const REASONS = Object.freeze([
  { code: 'goals_met', label: 'Care goals met, no longer needs services', initiatedBy: 'mutual' },
  { code: 'client_request', label: 'Client or family chose to end services', initiatedBy: 'client' },
  { code: 'moved', label: 'Moved out of the service area', initiatedBy: 'client' },
  { code: 'transferred', label: 'Transferred to another provider or agency', initiatedBy: 'client', needsDestination: true },
  { code: 'hospice', label: 'Enrolled in hospice', initiatedBy: 'client', needsDestination: true },
  { code: 'facility', label: 'Moved to a facility (nursing home, assisted living)', initiatedBy: 'client', needsDestination: true },
  { code: 'deceased', label: 'Client died', initiatedBy: 'none' },
  { code: 'nonpayment', label: 'Account past due after written notice', initiatedBy: 'gfc', immediatePhc: true },
  { code: 'safety', label: 'Caregiver or staff safety at risk', initiatedBy: 'gfc', immediatePhc: true },
  { code: 'needs_exceed', label: 'Care needs exceed what GFC may provide', initiatedBy: 'gfc', immediatePhc: true },
  { code: 'missed_visits', label: 'Repeated missed visits or care plan not followed', initiatedBy: 'gfc' },
  { code: 'other', label: 'Other (explain in the note)', initiatedBy: 'gfc' }
].map(r => Object.freeze(r)));

const NOTICE_CHANNELS = Object.freeze(['mail', 'email', 'hand', 'portal']);
const reasonFor = (code) => REASONS.find(r => r.code === code) || null;

const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));
const addDays = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const clean = (v, n) => String(v === undefined || v === null ? '' : v).trim().slice(0, n);

// Which lines this client is on, as PHC / IHPC.
function linesOf(client) {
  const line = String((client && client.serviceLine) || 'PHC').toUpperCase();
  return line === 'BOTH' ? ['PHC', 'IHPC'] : [line === 'IHPC' ? 'IHPC' : 'PHC'];
}

// The earliest effective date a GFC-initiated discharge may have, per line.
function earliestEffective({ reason, lines, noticeDate }) {
  const r = reasonFor(reason);
  if (!r || r.initiatedBy !== 'gfc' || !isYmd(noticeDate)) return null;
  const days = Math.max(...lines.map(l => (l === 'PHC' && r.immediatePhc) ? 0 : NOTICE_DAYS[l]));
  return addDays(noticeDate, days);
}

/**
 * Validate a discharge and build the record. Returns { ok, record } or
 * { ok: false, code, error }. Mutates nothing.
 */
function buildDischarge({ client, body, actor, today }) {
  const b = body || {};
  if (!client) return { ok: false, code: 'CLIENT_NOT_FOUND', error: 'Client not found.' };
  if (client.discharge && client.discharge.status === 'scheduled') {
    return { ok: false, code: 'DISCHARGE_ALREADY_SCHEDULED', error: 'A discharge is already scheduled. Change or cancel that one.' };
  }
  if (client.enrollmentStatus === 'discharged') {
    return { ok: false, code: 'ALREADY_DISCHARGED', error: 'This client is already discharged. Readmit them first.' };
  }
  const r = reasonFor(b.reason);
  if (!r) return { ok: false, code: 'DISCHARGE_REASON_REQUIRED', error: 'Choose why the client is being discharged.' };

  const onLines = linesOf(client);
  const scope = String(b.scope || 'ALL').toUpperCase();
  let lines;
  if (scope === 'ALL') lines = onLines;
  else if (['PHC', 'IHPC'].includes(scope) && onLines.includes(scope)) lines = [scope];
  else return { ok: false, code: 'DISCHARGE_SCOPE_INVALID', error: 'Discharge from all services, or from one service the client is on.' };
  if (scope !== 'ALL' && r.code === 'deceased') {
    return { ok: false, code: 'DISCHARGE_SCOPE_INVALID', error: 'A death ends every service.' };
  }

  const effectiveDate = clean(b.effectiveDate, 10);
  if (!isYmd(effectiveDate)) return { ok: false, code: 'DISCHARGE_DATE_REQUIRED', error: 'Enter the date services end.' };

  const note = clean(b.note, 2000);
  if (r.code === 'other' && !note) return { ok: false, code: 'DISCHARGE_NOTE_REQUIRED', error: 'Explain the reason in the note.' };

  const destination = clean(b.destination, 200);
  if (r.needsDestination && !destination) {
    return { ok: false, code: 'DISCHARGE_DESTINATION_REQUIRED', error: 'Name the provider, hospice or facility taking over, so records can go to them.' };
  }

  let noticeDate = null; let noticeChannel = null;
  if (r.initiatedBy === 'gfc') {
    noticeDate = clean(b.noticeDate, 10);
    if (!isYmd(noticeDate)) {
      return { ok: false, code: 'DISCHARGE_NOTICE_REQUIRED', error: 'GFC is ending services, so record the date written notice was or will be given.' };
    }
    noticeChannel = NOTICE_CHANNELS.includes(b.noticeChannel) ? b.noticeChannel : null;
    if (!noticeChannel) return { ok: false, code: 'DISCHARGE_NOTICE_REQUIRED', error: 'Say how the written notice is given: mail, email, by hand or the portal.' };
    const earliest = earliestEffective({ reason: r.code, lines, noticeDate });
    if (earliest && effectiveDate < earliest) {
      const why = lines.includes('IHPC')
        ? 'The primary care agreement promises thirty days written notice.'
        : 'The home care agreement promises fourteen days written notice for this reason.';
      return { ok: false, code: 'DISCHARGE_NOTICE_TOO_SHORT', earliest, error: `${why} The earliest end date is ${earliest}.` };
    }
  }

  const at = new Date().toISOString();
  return {
    ok: true,
    record: {
      status: 'scheduled',
      reason: r.code, reasonLabel: r.label, initiatedBy: r.initiatedBy,
      scope, lines, fromServiceLine: String(client.serviceLine || 'PHC').toUpperCase(),
      effectiveDate, noticeDate, noticeChannel, destination: destination || null, note: note || null,
      steps: {},
      scheduledAt: at, scheduledById: actor && actor.id, scheduledByName: actor && (actor.name || actor.email) || null,
      today: today || at.slice(0, 10)
    }
  };
}

// The checklist a discharge is worked through. Derived each time, never
// stored, from the record and what the server counts (future shifts, future
// clinical visits, open invoices). `done` is a checkable fact.
function checklist(record, counts = {}) {
  if (!record) return [];
  const s = record.steps || {};
  const clinical = (record.lines || []).includes('IHPC');
  const r = reasonFor(record.reason) || {};
  const items = [];
  items.push({ key: 'recorded', label: 'Reason and end date recorded', done: true, auto: true });
  if (record.initiatedBy === 'gfc') {
    items.push({ key: 'notice', label: `Written notice given (${record.noticeChannel || 'channel not set'}, ${record.noticeDate || 'no date'})`, done: !!s.notice, manual: true,
      hint: 'Download the notice letter, give it to the client, then mark it given.' });
  }
  if (clinical) {
    items.push({ key: 'summary', label: 'Clinical discharge summary written', done: !!(record.summary && record.summary.text),
      hint: 'A provider, RN or LCSW writes it from the discharge banner at the top of the patient\'s chart in the clinical workspace.' });
    items.push({ key: 'clinicalVisits', label: 'Clinical visits after the end date cancelled',
      done: counts.futureVisits === 0, count: counts.futureVisits,
      hint: counts.futureVisits === null || counts.futureVisits === undefined ? 'Check the schedule; the calendar could not be read here.' : 'Cancel them in Schedule. Their reminders stop at completion either way.' });
  }
  if (r.needsDestination || record.reason === 'transferred') {
    items.push({ key: 'recordsSent', label: `Records sent to ${record.destination || 'the receiving provider'}`, done: !!s.recordsSent, manual: true,
      hint: 'Send under the client\'s release of information, then mark it sent.' });
  }
  if ((record.lines || []).includes('PHC')) {
    items.push({ key: 'shifts', label: 'Caregiver shifts after the end date cancelled', done: counts.futureShifts === 0, count: counts.futureShifts, auto: true,
      hint: 'Cancelled automatically when the discharge is completed.' });
    items.push({ key: 'equipment', label: 'Keys, equipment and home supplies returned or not applicable', done: !!s.equipment, manual: true });
  }
  items.push({ key: 'balance', label: 'Open balance reviewed', done: !!s.balance, manual: true, count: counts.openInvoices,
    hint: counts.openInvoices ? `${counts.openInvoices} statement(s) are still open.` : 'No open statements.' });
  items.push({ key: 'careTeam', label: 'Care team told', done: record.status === 'completed', auto: true,
    hint: 'Told automatically when the discharge is completed.' });
  return items;
}

const MANUAL_STEPS = Object.freeze(['notice', 'recordsSent', 'equipment', 'balance']);

// What the client becomes at completion. Full discharge: discharged and
// deactivated. Partial: the remaining line, nothing deactivated.
function completionEffect(client, record) {
  const onLines = linesOf(client);
  const remaining = onLines.filter(l => !(record.lines || []).includes(l));
  if (!remaining.length) return { full: true, nextServiceLine: null };
  return { full: false, nextServiceLine: remaining[0] };
}

module.exports = {
  NOTICE_DAYS, REASONS, NOTICE_CHANNELS, MANUAL_STEPS,
  reasonFor, linesOf, earliestEffective, buildDischarge, checklist, completionEffect, isYmd, addDays
};
