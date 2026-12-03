// rxTransmission.js — the prescription's trip from this app to iPrescribe and
// back (owner, 2026-11-30).
//
// WHY. GFC prescribes through iPrescribe, a phone app with ONE licence. The app
// and iPrescribe do not talk to each other, so until now a prescription was
// typed twice and the app recorded every one as "not transmitted" because it
// could not tell whether it ever went out. The owner's operating model:
//
//   1. A prescription is ENTERED ONCE, here, with every field iPrescribe asks
//      for. An RN may enter a REQUEST (non-controlled only); a provider may
//      enter a prescription.
//   2. It is written under the iPrescribe LICENCE HOLDER — the prescriber of
//      record — and the scope check runs against THAT person, because they are
//      the one who signs and sends it. Whoever typed it is kept as `enteredBy`.
//   3. The licence holder copies it into iPrescribe field by field and taps
//      "Sent in iPrescribe". Only then does it reach OpenEMR, the medication
//      list, the visit summary and the portal. "Not sent" needs a reason and
//      keeps it off the patient's side for good.
//
// THE APP NEVER CLAIMS A PRESCRIPTION WAS TRANSMITTED. "Sent" is a person
// saying they sent it, stamped with who and when — the same evidence rule the
// order "Mark as faxed" follows.
'use strict';

// ---- Transmission states ---------------------------------------------------
// `none` is every prescription recorded before this change: recorded and
// written to OpenEMR at the time, and still shown as it always was.
const PENDING = 'pending';
const SENT = 'sent';
const NOT_SENT = 'not_sent';
const LEGACY = 'none';
const TRANSMISSION_STATES = Object.freeze([PENDING, SENT, NOT_SENT, LEGACY]);
const TRANSMISSION_LABELS = Object.freeze({
  [PENDING]: 'To send in iPrescribe',
  [SENT]: 'Sent in iPrescribe',
  [NOT_SENT]: 'Not sent',
  [LEGACY]: 'Recorded before iPrescribe tracking'
});

const NOT_SENT_REASONS = Object.freeze(['plan_changed', 'duplicate', 'patient_declined', 'pharmacy_issue', 'entered_in_error', 'other']);
const NOT_SENT_REASON_LABELS = Object.freeze({
  plan_changed: 'The clinical plan changed',
  duplicate: 'Duplicate of another prescription',
  patient_declined: 'Patient declined',
  pharmacy_issue: 'Pharmacy or coverage problem',
  entered_in_error: 'Entered in error',
  other: 'Other'
});

// ---- The fields e-prescribing asks for -------------------------------------
// The existing form carried drug, dose, route, frequency, quantity, refills and
// instructions. These are the rest of what an e-prescription carries. They are
// optional on the record so older prescriptions still read; the form asks for
// them.
const DOSAGE_FORMS = Object.freeze(['tablet', 'capsule', 'solution', 'suspension', 'cream', 'ointment', 'gel', 'patch', 'inhaler', 'drops', 'spray', 'injection', 'suppository', 'powder', 'other']);
const QUANTITY_UNITS = Object.freeze(['tablet', 'capsule', 'mL', 'g', 'patch', 'inhaler', 'vial', 'pen', 'bottle', 'tube', 'box', 'each', 'other']);
// NCPDP's free-text note to the pharmacist is 210 characters. Longer is cut by
// the pharmacy system, so the form stops there rather than losing the end.
const PHARMACIST_NOTE_MAX = 210;
const DAYS_SUPPLY_MAX = 365;

const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const digits10 = (v) => {
  const d = String(v == null ? '' : v).replace(/\D+/g, '');
  const bare = d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
  return /^\d{10}$/.test(bare) ? bare : null;
};

// The e-prescribing details, cleaned. Returns { details } or { error, code }.
const normalizeRxDetails = (input) => {
  const i = input || {};
  const out = {};
  out.strength = clean(i.strength, 60) || null;
  const form = String(i.dosageForm || '').trim();
  if (form && !DOSAGE_FORMS.includes(form)) return { error: `Form must be one of ${DOSAGE_FORMS.join(', ')}`, code: 'RX_BAD_FORM' };
  out.dosageForm = form || null;
  const unit = String(i.quantityUnit || '').trim();
  if (unit && !QUANTITY_UNITS.includes(unit)) return { error: `Quantity unit must be one of ${QUANTITY_UNITS.join(', ')}`, code: 'RX_BAD_UNIT' };
  out.quantityUnit = unit || null;
  if (i.daysSupply === undefined || i.daysSupply === null || i.daysSupply === '') out.daysSupply = null;
  else {
    const n = Number(i.daysSupply);
    if (!Number.isInteger(n) || n < 1 || n > DAYS_SUPPLY_MAX) return { error: `Days supply must be a whole number from 1 to ${DAYS_SUPPLY_MAX}`, code: 'RX_BAD_DAYS_SUPPLY' };
    out.daysSupply = n;
  }
  // Substitution is allowed unless the prescriber says otherwise. A dispense-
  // as-written that nobody chose costs the patient money at the counter.
  out.substitutionAllowed = i.substitutionAllowed === false || i.substitutionAllowed === 'false' ? false : true;
  const note = String(i.pharmacistNote || '').trim();
  if (note.length > PHARMACIST_NOTE_MAX) return { error: `The note to the pharmacist is limited to ${PHARMACIST_NOTE_MAX} characters`, code: 'RX_NOTE_TOO_LONG' };
  out.pharmacistNote = note || null;
  const p = i.pharmacy && typeof i.pharmacy === 'object' ? i.pharmacy : {};
  const pharmacy = {
    name: clean(p.name, 120) || null,
    address: clean(p.address, 200) || null,
    phone: p.phone ? digits10(p.phone) : null,
    fax: p.fax ? digits10(p.fax) : null
  };
  if (p.phone && !pharmacy.phone) return { error: 'The pharmacy phone must be a 10-digit US number', code: 'RX_BAD_PHARMACY_PHONE' };
  if (p.fax && !pharmacy.fax) return { error: 'The pharmacy fax must be a 10-digit US number', code: 'RX_BAD_PHARMACY_FAX' };
  out.pharmacy = (pharmacy.name || pharmacy.address || pharmacy.phone || pharmacy.fax) ? pharmacy : null;
  return { details: out };
};

// ---- Who the prescription is written under ---------------------------------
// The licence holder is a SETTING (an admin picks the user), never a name in
// code: a second iPrescribe licence must be a settings change, not a rebuild.
// Unset, the person entering it is the prescriber of record, as before.
const resolveLicenseHolder = (users, settings) => {
  const id = settings && settings.iprescribeLicenseHolderId;
  if (!id) return null;
  const u = (users || []).find(x => x && String(x.id) === String(id));
  if (!u || u.accountStatus === 'inactive') return null;
  return u;
};

// Who may ENTER, and under whose authority. Returns
//   { prescriberOfRecord, mode: 'prescribe'|'request' } or { error, code, status }.
// `canPrescribe` / `canRequest` are the viewer's capabilities, asked of
// clinicalRoles by the caller — no credential rule is restated here.
const decideEntry = ({ actor, licenseHolder, canPrescribe, canRequest, schedule }) => {
  const controlled = !!schedule && schedule !== 'non_controlled';
  const isHolder = !!licenseHolder && !!actor && String(actor.id) === String(licenseHolder.id);
  if (!canPrescribe && !canRequest) {
    return { error: 'Your clinical role cannot enter a prescription or a prescription request.', code: 'RX_NOT_PERMITTED', status: 403 };
  }
  if (!canPrescribe) {
    // An RN's request is sent by the licence holder; with none configured there
    // is nobody to send it, and saying so beats a request that waits forever.
    if (!licenseHolder) {
      return { error: 'No iPrescribe licence holder is set, so a request has nobody to send it. An admin sets it under Clinical workspace → Settings → iPrescribe.', code: 'RX_NO_LICENSE_HOLDER', status: 409 };
    }
    if (controlled) {
      return { error: 'A controlled substance is written by the prescriber, not requested. Ask the prescriber to write it.', code: 'RX_REQUEST_CONTROLLED', status: 403 };
    }
    return { prescriberOfRecord: licenseHolder, mode: 'request' };
  }
  if (licenseHolder && !isHolder && controlled) {
    // The PDMP check and the DEA registration are the prescriber's own. A
    // colleague cannot attest a PDMP check made by somebody else.
    return { error: `A controlled prescription is written by ${licenseHolder.name || 'the iPrescribe licence holder'} directly, who checks the PDMP under their own registration.`, code: 'RX_CONTROLLED_HOLDER_ONLY', status: 403 };
  }
  return { prescriberOfRecord: licenseHolder || actor, mode: 'prescribe' };
};

// ---- Sent / Not sent ---------------------------------------------------------
// Only the prescriber of record marks it, because only they send it in
// iPrescribe. Only a pending prescription moves, and both answers are final.
const applyTransmission = ({ rx, status, reason, note, actor, at }) => {
  if (!rx) return { error: 'Prescription not found', code: 'RX_NOT_FOUND', status: 404 };
  if (rx.transmission !== PENDING) {
    return { error: `This prescription is already "${TRANSMISSION_LABELS[rx.transmission] || rx.transmission}".`, code: 'RX_NOT_PENDING', status: 409 };
  }
  const holderId = rx.prescriber && rx.prescriber.id;
  if (!actor || !holderId || String(actor.id) !== String(holderId)) {
    return { error: `Only ${(rx.prescriber && rx.prescriber.name) || 'the prescriber of record'} can mark this, because they are the one who sends it in iPrescribe.`, code: 'RX_NOT_PRESCRIBER', status: 403 };
  }
  const when = at || new Date().toISOString();
  const by = { id: actor.id, name: actor.name || actor.email || null };
  if (status === SENT) {
    return { rx: { ...rx, transmission: SENT, sentAt: when, sentBy: by, transmissionHistory: [...(rx.transmissionHistory || []), { status: SENT, at: when, by }] } };
  }
  if (status === NOT_SENT) {
    if (!NOT_SENT_REASONS.includes(reason)) return { error: `A reason is required: one of ${NOT_SENT_REASONS.join(', ')}`, code: 'RX_NOT_SENT_REASON', status: 400 };
    const text = clean(note, 500);
    if (reason === 'other' && !text) return { error: 'Say why it was not sent.', code: 'RX_NOT_SENT_NOTE', status: 400 };
    return { rx: { ...rx, transmission: NOT_SENT, notSentAt: when, notSentBy: by, notSentReason: reason, notSentNote: text || null,
      transmissionHistory: [...(rx.transmissionHistory || []), { status: NOT_SENT, at: when, by, reason }] } };
  }
  return { error: 'Status must be "sent" or "not_sent"', code: 'RX_BAD_TRANSMISSION', status: 400 };
};

// ---- The medication list, once it has gone out ----------------------------
// A new prescription adds the medicine (or updates the row of the same name);
// a change updates dose and frequency; a refill leaves the list alone. Matched
// by the same name key reconciliation uses, so the two never disagree about
// which row a medicine is.
const nameKey = (v) => String(v == null ? '' : v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const medsAfterSend = ({ medications, rx, at }) => {
  const list = Array.isArray(medications) ? medications.map(m => ({ ...m })) : [];
  if (!rx || rx.kind === 'refill') return { medications: list, change: null };
  const key = nameKey(rx.drug);
  const idx = list.findIndex(m => m && nameKey(m.name) === key);
  const dose = [rx.strength, rx.dose].filter(Boolean).join(' ') || rx.dose || '';
  const row = {
    name: String(rx.drug || '').slice(0, 200),
    dose: String(dose).slice(0, 100),
    route: String(rx.route || '').slice(0, 60),
    frequency: String(rx.frequency || '').slice(0, 100),
    prescriber: String((rx.prescriber && rx.prescriber.name) || '').slice(0, 120),
    pharmacy: String((rx.pharmacy && rx.pharmacy.name) || '').slice(0, 120),
    reconciledAt: at,
    fromPrescriptionId: rx.id
  };
  if (idx === -1) {
    list.push(row);
    return { medications: list, change: { action: 'started', previous: null } };
  }
  const prev = list[idx];
  list[idx] = { ...prev, ...row, ...(prev.emrPrescriptionId ? { emrPrescriptionId: prev.emrPrescriptionId } : {}) };
  const differs = String(prev.dose || '') !== row.dose || String(prev.frequency || '') !== row.frequency;
  return { medications: list, change: differs ? { action: 'changed', previous: { dose: prev.dose || '', frequency: prev.frequency || '' } } : null };
};

// ---- The copy panel ----------------------------------------------------------
// Each field in the order it is entered in iPrescribe, so the licence holder
// copies down the list rather than hunting. The ORDER is the only thing here
// that depends on iPrescribe's screen, and it is one list.
const fmtPhone = (d) => (d && d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : '');
const copyFields = (rx, { allergies } = {}) => {
  const r = rx || {};
  const drugLine = [r.drug, r.strength, r.dosageForm].filter(Boolean).join(' ');
  const sig = [r.dose, r.route, r.frequency].filter(Boolean).join(' ') + (r.instructions ? `. ${r.instructions}` : '');
  const ph = r.pharmacy || null;
  const rows = [
    ['patientAllergies', 'Allergies on file (check against iPrescribe)', allergies || 'None recorded in the app'],
    ['pharmacy', 'Pharmacy', ph ? [ph.name, ph.address, ph.phone ? `Ph ${fmtPhone(ph.phone)}` : null, ph.fax ? `Fax ${fmtPhone(ph.fax)}` : null].filter(Boolean).join(' · ') : 'Not entered (use the pharmacy on file in iPrescribe)'],
    ['drug', 'Medication', drugLine],
    ['sig', 'Directions (sig)', sig.trim()],
    ['quantity', 'Quantity', [r.quantity, r.quantityUnit].filter(v => v != null && v !== '').join(' ')],
    ['daysSupply', 'Days supply', r.daysSupply != null ? String(r.daysSupply) : ''],
    ['refills', 'Refills', r.refills != null ? String(r.refills) : '0'],
    ['substitution', 'Substitution', r.substitutionAllowed === false ? 'Dispense as written (no substitution)' : 'Substitution allowed'],
    ['pharmacistNote', 'Note to pharmacist', r.pharmacistNote || '']
  ];
  return rows.map(([key, label, value]) => ({ key, label, value: String(value || '') }));
};

const isPending = (rx) => !!rx && rx.transmission === PENDING;

// ---- The fill check (owner, 2026-12-03) ------------------------------------
// "Sent in iPrescribe" is the prescriber saying they sent it. The fill check is
// a second person confirming, in iPrescribe, that what went out matches what
// was entered here and that the pharmacy has it. The care coordinator (Dr.
// Eldeeb, interim medication reconciliation lead until a consultant pharmacist
// joins) holds a free iPrescribe staff account for this: he can see what was
// sent, he cannot send. The app still never reads iPrescribe; this is a person
// recording what they saw, stamped with who and when.
//
//   correct  — checked in iPrescribe, it matches and the pharmacy has it.
//   problem  — something differs or failed. Needs a reason and a note, and it
//              becomes a to-do for the prescriber of record.
//   resolved — the prescriber fixed it (resent, corrected, called the pharmacy).
// A prescription can be checked again; every check is kept in fillCheckHistory.
const FILL_CORRECT = 'correct';
const FILL_PROBLEM = 'problem';
const FILL_RESOLVED = 'resolved';
const FILL_CHECK_STATES = Object.freeze([FILL_CORRECT, FILL_PROBLEM, FILL_RESOLVED]);
const FILL_CHECK_LABELS = Object.freeze({
  unchecked: 'Not checked in iPrescribe yet',
  [FILL_CORRECT]: 'Checked in iPrescribe: correct',
  [FILL_PROBLEM]: 'Problem found in iPrescribe',
  [FILL_RESOLVED]: 'Problem resolved'
});
const FILL_PROBLEMS = Object.freeze(['not_in_iprescribe', 'transmission_failed', 'details_differ', 'pharmacy_issue', 'other']);
const FILL_PROBLEM_LABELS = Object.freeze({
  not_in_iprescribe: 'Not found in iPrescribe',
  transmission_failed: 'iPrescribe shows it failed or was not received',
  details_differ: 'Drug, dose, quantity or directions differ from the app',
  pharmacy_issue: 'Wrong pharmacy, or the pharmacy raised a problem',
  other: 'Other'
});

const fillCheckState = (rx) => (rx && rx.fillCheck && FILL_CHECK_STATES.includes(rx.fillCheck.result)) ? rx.fillCheck.result : 'unchecked';

// `canCheck` is the viewer's rxFillCheck capability, asked of clinicalRoles by
// the caller. Returns { rx } or { error, code, status }.
const applyFillCheck = ({ rx, result, problem, note, actor, canCheck, at }) => {
  if (!rx) return { error: 'Prescription not found', code: 'RX_NOT_FOUND', status: 404 };
  if (rx.transmission !== SENT) {
    return { error: 'Only a prescription marked "Sent in iPrescribe" can be checked.', code: 'RX_FILL_NOT_SENT', status: 409 };
  }
  if (!actor) return { error: 'Sign in again.', code: 'RX_FILL_NO_ACTOR', status: 401 };
  const when = at || new Date().toISOString();
  const by = { id: actor.id, name: actor.name || actor.email || null };
  const text = clean(note, 500);
  const current = fillCheckState(rx);
  let entry;
  if (result === FILL_CORRECT || result === FILL_PROBLEM) {
    if (!canCheck) return { error: 'Checking a prescription in iPrescribe is done by the care coordinator, an RN or a provider.', code: 'RX_FILL_NOT_PERMITTED', status: 403 };
    if (result === FILL_PROBLEM) {
      if (!FILL_PROBLEMS.includes(problem)) return { error: `Pick what is wrong: one of ${FILL_PROBLEMS.join(', ')}`, code: 'RX_FILL_PROBLEM_REASON', status: 400 };
      if (!text) return { error: 'Say what you saw in iPrescribe, so the prescriber can fix it.', code: 'RX_FILL_PROBLEM_NOTE', status: 400 };
    }
    entry = { result, problem: result === FILL_PROBLEM ? problem : null, note: text || null, at: when, by };
  } else if (result === FILL_RESOLVED) {
    if (current !== FILL_PROBLEM) return { error: 'There is no open problem on this prescription.', code: 'RX_FILL_NO_PROBLEM', status: 409 };
    const holderId = rx.prescriber && rx.prescriber.id;
    if (!holderId || String(actor.id) !== String(holderId)) {
      return { error: `Only ${(rx.prescriber && rx.prescriber.name) || 'the prescriber of record'} can resolve this, because they are the one who fixes it in iPrescribe.`, code: 'RX_FILL_NOT_PRESCRIBER', status: 403 };
    }
    if (!text) return { error: 'Say what you did (for example, resent it or called the pharmacy).', code: 'RX_FILL_RESOLVE_NOTE', status: 400 };
    entry = { result, problem: rx.fillCheck.problem || null, note: text, at: when, by };
  } else {
    return { error: 'Result must be "correct", "problem" or "resolved"', code: 'RX_FILL_BAD_RESULT', status: 400 };
  }
  return { rx: { ...rx, fillCheck: entry, fillCheckHistory: [...(rx.fillCheckHistory || []), entry] } };
};

// Still to be checked: sent, and never checked. A problem that was resolved
// goes back to the checker to confirm the fix.
const needsFillCheck = (rx) => !!rx && rx.transmission === SENT && (fillCheckState(rx) === 'unchecked' || fillCheckState(rx) === FILL_RESOLVED);

module.exports = {
  PENDING, SENT, NOT_SENT, LEGACY, TRANSMISSION_STATES, TRANSMISSION_LABELS,
  NOT_SENT_REASONS, NOT_SENT_REASON_LABELS,
  DOSAGE_FORMS, QUANTITY_UNITS, PHARMACIST_NOTE_MAX, DAYS_SUPPLY_MAX,
  normalizeRxDetails, resolveLicenseHolder, decideEntry, applyTransmission,
  medsAfterSend, copyFields, isPending, nameKey,
  FILL_CORRECT, FILL_PROBLEM, FILL_RESOLVED, FILL_CHECK_STATES, FILL_CHECK_LABELS,
  FILL_PROBLEMS, FILL_PROBLEM_LABELS, fillCheckState, applyFillCheck, needsFillCheck
};
