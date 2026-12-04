// rcmLedger.js — the claim ledger: what happened to every claim after release
// (RCM build, owner, 2026-12-04: "run claims and the full RCM in house").
//
// THE CHAIN, and which half of it this file owns:
//   signed note → coding → Submit to billing → charges in OpenEMR → Release
//   (all built before this) → OpenEMR's Billing Manager writes the 837P → the
//   biller uploads it to Availity → Availity returns 999 / 277CA / 835 files.
//   THIS FILE starts at Release. One row per released visit, and every answer
//   that comes back for it is appended as an event. The status is DERIVED from
//   those events, never typed in, so it cannot disagree with the files.
//
// WHAT THIS FILE DOES NOT DO, ON PURPOSE:
//   - It never builds or sends a claim. OpenEMR writes the 837 and a person
//     uploads it. A "submitted" mark is a person saying they uploaded it.
//   - It never posts to OpenEMR's ledger. OpenEMR's own ERA posting reads the
//     same 835 file; this is the work view: what is owed, what was denied,
//     what is about to miss its filing deadline.
//   - It never works out a patient balance from a charge. The patient's share
//     is what the payer's 835 says it is (CLP05 / PR adjustments) and nothing
//     else. No 835, no patient balance (the same rule as patientBilling.js).
//
// PURE. Every function takes the rows it needs and returns new rows. The
// clock is a parameter.

const STATUS = Object.freeze({
  RELEASED: 'released',           // released in the app, not yet uploaded
  SUBMITTED: 'submitted',         // a person uploaded the 837 with it
  ACCEPTED: 'accepted',           // 277CA: the payer took it in
  REJECTED: 'rejected',           // 277CA: returned at the door; fix and resend
  PAID: 'paid',                   // 835: paid (some or all)
  PATIENT_RESP: 'patient_resp',   // 835: processed, $0 paid, all of it the patient's share
  DENIED: 'denied',               // 835: denied
  REVERSED: 'reversed',           // 835: an earlier payment was taken back
  APPEALED: 'appealed',           // a person filed an appeal or reconsideration
  WRITTEN_OFF: 'written_off',     // a person closed the balance, with a reason
  CLOSED: 'closed'                // a person closed it as done
});

const STATUS_LABELS = Object.freeze({
  released: 'Released, not uploaded', submitted: 'Uploaded, waiting on payer', accepted: 'Accepted by payer',
  rejected: 'Rejected, fix and resend', paid: 'Paid', patient_resp: 'Processed, patient share only',
  denied: 'Denied', reversed: 'Payment reversed', appealed: 'Appeal filed', written_off: 'Written off', closed: 'Closed'
});

// Statuses where money may still come from the payer.
const OPEN_INSURANCE = new Set([STATUS.RELEASED, STATUS.SUBMITTED, STATUS.ACCEPTED, STATUS.REJECTED, STATUS.DENIED, STATUS.REVERSED, STATUS.APPEALED]);
// Statuses that need a person to act.
const NEEDS_WORK = new Set([STATUS.REJECTED, STATUS.DENIED, STATUS.REVERSED]);

// Adjustments that are the ordinary arithmetic of a paid claim, not a denial:
// the fee-schedule reduction, sequestration, and the patient's cost share.
const ROUTINE_ADJUSTMENTS = new Set(['CO-45', 'CO-253', 'CO-59', 'OA-23', 'PR-1', 'PR-2', 'PR-3', 'PR-66']);

// Claim Adjustment Reason Codes GFC is most likely to see, in plain words,
// and what kind of work each one is. Paraphrased from the X12 CARC list
// (https://x12.org/codes/claim-adjustment-reason-codes). A code not listed is
// shown as its number with a pointer to that list, never guessed at.
const CARC = Object.freeze({
  1: ['Deductible', 'patient'], 2: ['Coinsurance', 'patient'], 3: ['Copay', 'patient'],
  4: ['Procedure code does not fit the modifier used', 'fix'],
  5: ['Procedure code does not fit the place of service', 'fix'],
  11: ['Diagnosis does not fit the procedure', 'fix'],
  16: ['Claim is missing information or has a billing error (see the remark codes)', 'fix'],
  18: ['Exact duplicate of a claim already received', 'duplicate'],
  22: ['Another payer may be primary (coordination of benefits)', 'coverage'],
  23: ['Reduced by what an earlier payer paid or adjusted', 'routine'],
  24: ['Covered under a capitation or managed care agreement', 'coverage'],
  26: ['Service was before coverage started', 'coverage'],
  27: ['Service was after coverage ended', 'coverage'],
  29: ['Filing deadline has passed', 'timely'],
  31: ['Payer cannot identify the patient as its member', 'coverage'],
  45: ['Charge is above the fee schedule or allowed amount', 'routine'],
  50: ['Payer does not consider it medically necessary', 'appeal'],
  58: ['Place of service judged inappropriate', 'fix'],
  59: ['Reduced under multiple or concurrent procedure rules', 'routine'],
  96: ['Non-covered charge', 'appeal'],
  97: ['Included in the payment for another service already paid', 'appeal'],
  109: ['Not covered by this payer; send to the correct payer', 'coverage'],
  119: ['Benefit maximum for the period has been reached', 'patient'],
  151: ['Payer says the documentation does not support this many services', 'appeal'],
  167: ['Diagnosis is not covered', 'appeal'],
  170: ['Not paid when performed or billed by this type of provider', 'enrollment'],
  181: ['Procedure code was not valid on the date of service', 'fix'],
  182: ['Modifier was not valid on the date of service', 'fix'],
  185: ['Rendering provider is not eligible to perform this service', 'enrollment'],
  197: ['Prior authorization or notification was missing', 'appeal'],
  204: ['Not covered under the patient\'s current plan', 'coverage'],
  234: ['Procedure is not paid separately', 'appeal'],
  236: ['Not payable with another service the same day under NCCI', 'appeal'],
  252: ['An attachment or other documentation is required', 'fix'],
  253: ['Sequestration (federal payment reduction)', 'routine'],
  B7: ['Provider was not enrolled or eligible on this date of service', 'enrollment'],
  B15: ['Needs a qualifying service that was not received or covered', 'appeal']
});

const WORK_KIND_LABELS = Object.freeze({
  fix: 'Correct the claim and resend',
  duplicate: 'Check whether the first claim was paid; do not resend',
  coverage: 'Verify coverage and bill the right payer',
  timely: 'Filing deadline: find proof of timely filing or write off',
  appeal: 'Review the record; appeal or write off',
  enrollment: 'Provider enrollment issue: check PECOS and the payer roster',
  patient: 'Patient cost share',
  routine: 'Routine adjustment',
  unknown: 'Look up the code'
});

const describeAdjustment = (group, reason) => {
  const hit = CARC[reason] || CARC[String(reason).toUpperCase()];
  return {
    key: `${group}-${reason}`,
    text: hit ? hit[0] : `Reason code ${reason} (look it up on the X12 CARC list)`,
    kind: hit ? hit[1] : 'unknown',
    routine: ROUTINE_ADJUSTMENTS.has(`${group}-${reason}`) || group === 'PR'
  };
};

// OpenEMR's CLM01 is "<pid>-<encounter>". The encounter number is the join.
const encounterFromControl = (control) => {
  const m = /^\s*(\d+)-(\d+)\s*$/.exec(String(control || ''));
  return m ? { pid: m[1], eid: m[2] } : null;
};

// Find the ledger row a payer's control number belongs to. An exact stored
// control number wins; otherwise the encounter number. Two rows on one
// encounter number is a conflict, reported as no match rather than guessed.
const matchClaim = (claims, control) => {
  const c = String(control || '').trim();
  if (!c) return null;
  const exact = claims.filter(r => r.controlNumber && r.controlNumber === c);
  if (exact.length === 1) return exact[0];
  const parts = encounterFromControl(c);
  if (!parts) return null;
  const byEid = claims.filter(r => String(r.encounterEid || '') === parts.eid);
  return byEid.length === 1 ? byEid[0] : null;
};

// ── Building a row at release ───────────────────────────────────────────────
// Filing limits: Medicare and Medicare Advantage out of network follow the
// 12-month rule (42 CFR 424.44). Any other payer has no limit until billing
// enters one, and the screen says so rather than inventing 90 days.
const MEDICARE_FILING_DAYS = 365;

const buildClaimRow = ({ id, record, client, payer, at, by }) => {
  const lines = (record.claimRelease && record.claimRelease.lines) || [];
  const chargeCents = lines.reduce((a, l) => {
    const fee = Math.round(Number(l.fee || 0) * 100);
    return a + (Number.isFinite(fee) ? fee : 0);
  }, 0);
  const kind = payer && payer.kind ? payer.kind : null;
  return {
    id,
    encounterUuid: record.encounterUuid,
    encounterEid: record.encounterEid != null ? String(record.encounterEid) : null,
    clientId: record.clientId || (client && client.id) || null,
    serviceDate: String(record.date || '').slice(0, 10) || null,
    renderingName: (record.renderingProvider && record.renderingProvider.name) || null,
    codes: lines.map(l => [l.code, ...(l.modifiers || [])].filter(Boolean).join('-')),
    chargeCents,
    payerKind: kind,
    payerName: (payer && payer.payerName) || null,
    filingLimitDays: kind === 'medicare_ffs' || kind === 'medicare_advantage' ? MEDICARE_FILING_DAYS : null,
    controlNumber: null,
    releasedAt: at,
    releasedBy: by || null,
    submissions: [],
    events: [],
    work: [],
    createdAt: at
  };
};

// ── Applying a response file ────────────────────────────────────────────────
const event277 = (c, fileId, at) => ({
  source: '277CA', fileId, at,
  accepted: !!c.accepted, rejected: !!c.rejected,
  payerClaimNumber: c.payerClaimNumber || null,
  statuses: (c.statuses || []).map(s => ({ category: s.category, status: s.status, message: s.message || null }))
});

const event835 = (c, file, fileId, at) => ({
  source: '835', fileId, at,
  statusCode: c.statusCode, statusLabel: c.statusLabel,
  chargeCents: c.chargeCents, paidCents: c.paidCents, patientRespCents: c.patientRespCents,
  payerClaimNumber: c.payerClaimNumber || null, payerName: file.payerName || null,
  paymentDate: file.paymentDate || null, traceNumber: file.traceNumber || null,
  adjustments: [...(c.adjustments || []), ...(c.lines || []).flatMap(l => (l.adjustments || []).map(a => ({ ...a, code: l.code })))],
  remarks: [...new Set([...(c.remarks || []), ...(c.lines || []).flatMap(l => l.remarks || [])])],
  lines: (c.lines || []).map(l => ({ code: l.code, modifiers: l.modifiers, chargeCents: l.chargeCents, paidCents: l.paidCents, allowedCents: l.allowedCents, serviceDate: l.serviceDate }))
});

// Returns { claims, matched, unmatched }. A claim already holding an event
// from this file is not given a second one, so re-reading a file is harmless.
const applyResponse = (claims, parsed, { fileId, at }) => {
  const out = claims.map(r => ({ ...r }));
  const matched = [];
  const unmatched = [];
  const add = (control, makeEvent, summary) => {
    const hit = matchClaim(out, control);
    if (!hit) { unmatched.push({ controlNumber: control || null, ...summary }); return; }
    if ((hit.events || []).some(e => e.fileId === fileId && e.controlNumber === control)) return;
    hit.events = [...(hit.events || []), { ...makeEvent(), controlNumber: control }];
    if (!hit.controlNumber && control) hit.controlNumber = control;
    matched.push({ claimId: hit.id, controlNumber: control });
  };
  if (parsed.type === '277CA') {
    for (const c of parsed.claims || []) add(c.controlNumber, () => event277(c, fileId, at), { accepted: c.accepted, rejected: c.rejected });
  } else if (parsed.type === '835') {
    for (const c of parsed.claims || []) add(c.controlNumber, () => event835(c, parsed, fileId, at), { paidCents: c.paidCents, statusLabel: c.statusLabel });
  }
  return { claims: out, matched, unmatched };
};

// ── Deriving where a claim stands ───────────────────────────────────────────
const daysBetween = (fromIso, toIso) => {
  const a = Date.parse(`${String(fromIso).slice(0, 10)}T12:00:00Z`);
  const b = Date.parse(`${String(toIso).slice(0, 10)}T12:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / 86400000) : null;
};
const addDays = (iso, n) => {
  const t = Date.parse(`${String(iso).slice(0, 10)}T12:00:00Z`);
  return Number.isFinite(t) ? new Date(t + n * 86400000).toISOString().slice(0, 10) : null;
};

const AGING_BUCKETS = Object.freeze([
  { key: '0_30', label: '0–30 days', max: 30 }, { key: '31_60', label: '31–60 days', max: 60 },
  { key: '61_90', label: '61–90 days', max: 90 }, { key: '91_120', label: '91–120 days', max: 120 },
  { key: '120_plus', label: 'Over 120 days', max: Infinity }
]);
const bucketFor = (days) => (AGING_BUCKETS.find(b => days <= b.max) || AGING_BUCKETS[AGING_BUCKETS.length - 1]).key;

const deriveClaim = (row, today) => {
  // Events and staff actions interleaved in the order they happened.
  const timeline = [
    ...(row.submissions || []).map(s => ({ ...s, kind: 'submission' })),
    ...(row.events || []).map(e => ({ ...e, kind: 'response' })),
    ...(row.work || []).map(w => ({ ...w, kind: 'work' }))
  ].sort((a, b) => String(a.at).localeCompare(String(b.at)));

  let status = STATUS.RELEASED;
  let paidCents = 0;
  let patientRespCents = null;
  let lastEra = null;
  let lastReject = null;
  for (const t of timeline) {
    if (t.kind === 'submission') status = STATUS.SUBMITTED;
    else if (t.kind === 'response' && t.source === '277CA') {
      if (t.rejected) { status = STATUS.REJECTED; lastReject = t; }
      else if (t.accepted && [STATUS.SUBMITTED, STATUS.RELEASED, STATUS.REJECTED].includes(status)) status = STATUS.ACCEPTED;
    } else if (t.kind === 'response' && t.source === '835') {
      paidCents += t.paidCents || 0;
      lastEra = t;
      if (t.statusCode === '22') { status = STATUS.REVERSED; patientRespCents = null; continue; }
      patientRespCents = t.patientRespCents || 0;
      const nonRoutine = (t.adjustments || []).filter(a => !describeAdjustment(a.group, a.reason).routine);
      if (t.statusCode === '4' || ((t.paidCents || 0) === 0 && nonRoutine.length)) status = STATUS.DENIED;
      else if ((t.paidCents || 0) > 0) status = STATUS.PAID;
      else status = STATUS.PATIENT_RESP;
    } else if (t.kind === 'work') {
      if (t.action === 'appeal') status = STATUS.APPEALED;
      else if (t.action === 'write_off') status = STATUS.WRITTEN_OFF;
      else if (t.action === 'close') status = STATUS.CLOSED;
      else if (t.action === 'resubmit') status = STATUS.SUBMITTED;
      else if (t.action === 'reopen') status = paidCents > 0 ? STATUS.PAID : STATUS.SUBMITTED;
    }
  }

  // Denied money on the latest remittance: every non-routine adjustment.
  const denials = lastEra ? (lastEra.adjustments || [])
    .map(a => ({ ...a, ...describeAdjustment(a.group, a.reason) }))
    .filter(a => !a.routine) : [];
  const deniedCents = denials.reduce((a, d) => a + (d.amountCents || 0), 0);
  const routineCents = lastEra ? (lastEra.adjustments || [])
    .filter(a => describeAdjustment(a.group, a.reason).routine && a.group !== 'PR')
    .reduce((a, d) => a + (d.amountCents || 0), 0) : 0;

  // What is still owed by insurance: the whole charge until a remittance
  // arrives; after one, only what was denied and is still being worked.
  // A paid claim with a line denied still has that line's money open.
  const lineDenials = !!lastEra && status === STATUS.PAID && denials.length > 0;
  let insuranceOpenCents = 0;
  if (lineDenials) insuranceOpenCents = deniedCents;
  else if (OPEN_INSURANCE.has(status)) {
    insuranceOpenCents = lastEra && status !== STATUS.REVERSED
      ? deniedCents
      : Math.max(0, (row.chargeCents || 0) - paidCents);
  }

  const ageDays = row.serviceDate ? daysBetween(row.serviceDate, today) : null;
  const deadline = row.filingLimitDays && row.serviceDate ? addDays(row.serviceDate, row.filingLimitDays) : null;
  const daysToDeadline = deadline ? daysBetween(today, deadline) : null;
  // A deadline matters only until a payer has the claim on file.
  const filedWithPayer = (row.events || []).some(e => (e.source === '277CA' && e.accepted) || e.source === '835');
  const filingRisk = !filedWithPayer && daysToDeadline != null && daysToDeadline <= 30
    ? (daysToDeadline < 0 ? 'missed' : 'due_soon') : null;

  return {
    ...row,
    status, statusLabel: STATUS_LABELS[status],
    paidCents, patientRespCents, deniedCents, routineAdjustmentCents: routineCents,
    insuranceOpenCents,
    lineDenials,
    denials: denials.map(d => ({ key: d.key, text: d.text, kind: d.kind, workLabel: WORK_KIND_LABELS[d.kind], amountCents: d.amountCents, code: d.code || null })),
    remarks: lastEra ? lastEra.remarks || [] : [],
    rejection: status === STATUS.REJECTED && lastReject ? lastReject.statuses : null,
    payerClaimNumber: (lastEra && lastEra.payerClaimNumber) || ((row.events || []).find(e => e.payerClaimNumber) || {}).payerClaimNumber || null,
    ageDays, agingBucket: ageDays != null && insuranceOpenCents > 0 ? bucketFor(ageDays) : null,
    filingDeadline: deadline, daysToDeadline, filingRisk,
    needsWork: NEEDS_WORK.has(status) || lineDenials || filingRisk != null || status === STATUS.RELEASED && ageDays != null && ageDays > 7,
    lastActivityAt: timeline.length ? timeline[timeline.length - 1].at : row.releasedAt
  };
};

// The A/R summary the screen opens with. Cents throughout.
const summarize = (derived) => {
  const aging = Object.fromEntries(AGING_BUCKETS.map(b => [b.key, { label: b.label, cents: 0, count: 0 }]));
  let insuranceOpenCents = 0, patientRespCents = 0, paidCents = 0, deniedOpenCents = 0;
  const counts = Object.fromEntries(Object.values(STATUS).map(s => [s, 0]));
  for (const c of derived) {
    counts[c.status] = (counts[c.status] || 0) + 1;
    paidCents += c.paidCents || 0;
    if (c.patientRespCents && ![STATUS.WRITTEN_OFF, STATUS.CLOSED].includes(c.status)) patientRespCents += c.patientRespCents;
    if (c.insuranceOpenCents > 0) {
      insuranceOpenCents += c.insuranceOpenCents;
      if (c.agingBucket) { aging[c.agingBucket].cents += c.insuranceOpenCents; aging[c.agingBucket].count += 1; }
      if ([STATUS.DENIED, STATUS.APPEALED].includes(c.status) || c.deniedCents > 0) deniedOpenCents += c.deniedCents || 0;
    }
  }
  return {
    insuranceOpenCents, patientRespCents, paidCents, deniedOpenCents,
    aging: AGING_BUCKETS.map(b => ({ key: b.key, ...aging[b.key] })),
    counts,
    needsWork: derived.filter(c => c.needsWork).length,
    filingAtRisk: derived.filter(c => c.filingRisk).length
  };
};

// ── Staff actions ───────────────────────────────────────────────────────────
const WORK_ACTIONS = Object.freeze({
  resubmit: { label: 'Corrected and resent', needsNote: true },
  appeal: { label: 'Appeal or reconsideration filed', needsNote: true },
  write_off: { label: 'Written off', needsNote: true },
  close: { label: 'Closed', needsNote: false },
  reopen: { label: 'Reopened', needsNote: true },
  note: { label: 'Note', needsNote: true }
});
const NOTE_MAX = 1000;

const checkWork = (row, input) => {
  const action = String((input && input.action) || '');
  const spec = WORK_ACTIONS[action];
  if (!spec) return { error: 'Choose what was done: resent, appeal, write off, close, reopen or note.', code: 'RCM_BAD_ACTION' };
  const note = String((input && input.note) || '').trim().slice(0, NOTE_MAX);
  if (spec.needsNote && !note) return { error: `Say what was done. "${spec.label}" needs a note.`, code: 'RCM_NOTE_REQUIRED' };
  const status = deriveClaim(row, new Date().toISOString()).status;
  if (action === 'resubmit' && ![STATUS.REJECTED, STATUS.DENIED, STATUS.REVERSED, STATUS.APPEALED].includes(status)) {
    return { error: 'Only a rejected, denied or reversed claim is resent.', code: 'RCM_NOT_RESENDABLE' };
  }
  if (action === 'reopen' && ![STATUS.WRITTEN_OFF, STATUS.CLOSED].includes(status)) {
    return { error: 'Only a written-off or closed claim is reopened.', code: 'RCM_NOT_CLOSED' };
  }
  if ((action === 'write_off' || action === 'close') && [STATUS.WRITTEN_OFF, STATUS.CLOSED].includes(status)) {
    return { error: 'This claim is already closed.', code: 'RCM_ALREADY_CLOSED' };
  }
  return { action, note, label: spec.label };
};

// Marking a batch uploaded. Only released claims (never uploaded) qualify;
// a resend goes through the resubmit action, which needs a note.
const checkSubmission = (rows, ids) => {
  const want = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
  if (!want.length) return { error: 'Choose the claims that were in the file you uploaded.', code: 'RCM_NONE_CHOSEN' };
  const found = want.map(id => rows.find(r => r.id === id));
  if (found.some(r => !r)) return { error: 'One of those claims was not found. Reload and try again.', code: 'RCM_CLAIM_NOT_FOUND' };
  const already = found.filter(r => (r.submissions || []).length);
  if (already.length) return { error: `${already.length} of those claims ${already.length === 1 ? 'was' : 'were'} already marked uploaded. A resend is recorded on the claim itself, with a note.`, code: 'RCM_ALREADY_SUBMITTED' };
  return { rows: found };
};

module.exports = {
  STATUS, STATUS_LABELS, CARC, WORK_KIND_LABELS, ROUTINE_ADJUSTMENTS, AGING_BUCKETS, WORK_ACTIONS,
  MEDICARE_FILING_DAYS, NOTE_MAX,
  describeAdjustment, encounterFromControl, matchClaim,
  buildClaimRow, applyResponse, deriveClaim, summarize, checkWork, checkSubmission
};
