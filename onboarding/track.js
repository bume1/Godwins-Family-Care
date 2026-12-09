// ============================================================================
// THE ONBOARDING TRACK — Chapter C composed from the catalog, plus the stored
// state of what each party has done
// ============================================================================
// PURE. Nothing here reads a store or a clock it was not handed. The routes
// load the record and pass it in; this decides what the record means.
//
// THE CHECKLIST IS DERIVED, NEVER STORED (the rule #260 set, kept). Change
// the hire's inputs and the checklist recomposes; what somebody already did
// stays in the record because it is a fact.
//
// COLLABORATIVE (owner, 2026-11-08). Every item is a sequence of steps, each
// owned by the new hire or an office role:
//   * she may complete only her own steps;
//   * the office may complete ANY step, hers included, and a step the office
//     completes for her is stamped OFFICE_ON_BEHALF with who did it;
//   * a VERIFY step needs the source checked and the date, and cannot come
//     before the step it verifies;
//   * the office can return her step with a reason, which reopens it.
// ============================================================================

'use strict';

const V = require('./vocabulary');
const PL = require('./phaseLayout');
// The checklist as shown: one phase order for every role (owner, 2026-12-09).
const C = PL.layoutChapter('C', require('./chapterC'));
// Every chapter built so far. A person's record names theirs in inputs.chapter
// (owner, 2026-11-08: clinicians first, the admin team next, the rest after).
const CHAPTERS = Object.freeze({ A: PL.layoutChapter('A', require('./chapterA')), B: PL.layoutChapter('B', require('./chapterB')), C, D: PL.layoutChapter('D', require('./chapterD')), E: PL.layoutChapter('E', require('./chapterE')), F: PL.layoutChapter('F', require('./chapterF')), G: PL.layoutChapter('G', require('./chapterG')), H: PL.layoutChapter('H', require('./chapterH')), R1: PL.layoutChapter('R1', require('./chapterR1')) });
const chapterOf = (inputs) => CHAPTERS[(inputs && inputs.chapter) || 'C'] || C;
// Item and acknowledgment ids are unique across chapters, so one lookup serves all.
// Chapter E carries C's items as they are, so an id appears once here.
const ALL_ITEMS = Object.freeze(Array.from(new Map([].concat(...Object.values(CHAPTERS).map(ch => ch.ITEMS)).map(it => [it.id, it])).values()));
const ALL_ACKS = Object.freeze(Object.values(Object.values(CHAPTERS).reduce((acc, ch) => {
  ch.ACKNOWLEDGMENTS.forEach(a => { if (!acc[a.id]) acc[a.id] = a; }); return acc;
}, {})));
const { MODULES, progressFor } = require('./modules');
const LT = require('./libraryTrainings');
const VF = require('./versionFlags');
const { carryOver } = require('./legacy260');
const DESC = require('./descriptions');

const { ACTORS, ACTIONS, FILED_BY } = V;
const DAY_MS = 24 * 60 * 60 * 1000;
// Chapters where the training table follows the person's roles (2026-12-06).
const ROLE_TABLE_CHAPTERS = Object.freeze(['A', 'B', 'C', 'E', 'F', 'G']);
const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const ymd = (v) => (isYmd(v) ? v : String(v || '').slice(0, 10));
const daysBetween = (a, b) => Math.floor((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY_MS);

const STATUS = Object.freeze({
  NOT_STARTED: 'NOT_STARTED',
  IN_PROGRESS: 'IN_PROGRESS',
  SUBMITTED: 'SUBMITTED',       // her steps are in; the office's are not
  RETURNED: 'RETURNED',         // the office sent her step back, with a reason
  COMPLETE: 'COMPLETE',
  EXPIRED: 'EXPIRED',           // complete, and its interval has passed
  NOT_APPLICABLE: 'NOT_APPLICABLE'
});

// ---- inputs -----------------------------------------------------------------
const SERVICE_LINES = Object.freeze(['IME', 'PRIVATE_PAY', 'INSURED', 'BEHAVIORAL']);

// A caregiver's license level on her account, read as a classification.
const LEVEL_CLASS = Object.freeze({ sitter: 'COMPANION', pca: 'PCA', cna: 'PCA', lpn: 'NURSING' });
const CERTIFIED_LEVELS = Object.freeze(['cna', 'lpn']);
const classOf = (r) => (['COMPANION', 'PCA', 'NURSING'].includes(r.caregiverClass) ? r.caregiverClass
  : (r.chapter === 'A' && LEVEL_CLASS[r.licenseLevel]) || null);

function fortyHourReason(r) {
  if (r.chapter !== 'A') return null;
  const cls = classOf(r);
  if (r.holdsCareCertificate === true) return 'Off: her welcome packet says she holds a PCA, CNA, HHA or nursing certificate.';
  if (CERTIFIED_LEVELS.includes(r.licenseLevel)) return `Off: her account's license level is ${r.licenseLevel.toUpperCase()}, which is already certified.`;
  if (cls === 'NURSING') return 'Off: she is classed as licensed nursing.';
  if (r.fortyHourRoute === true) return 'On: ticked below.';
  if (cls === 'PCA') return r.caregiverClass ? 'On: classed as a PCA with no certificate on file.' : 'On: her account\'s license level is PCA and no certificate is on file.';
  if (cls === 'COMPANION') return 'Off: she is classed as a companion. Choose PCA above, or tick the box below, if she will qualify as a PCA here.';
  return 'Off: no license level on her account and no class chosen. Set her license level to PCA in User Management, choose PCA above, or tick the box below.';
}

function normalizeInputs(raw) {
  // A license level typed or stored as "PCA" reads the same as "pca".
  const r = Object.assign({}, raw || {}, raw && raw.licenseLevel ? { licenseLevel: String(raw.licenseLevel).trim().toLowerCase() } : {});
  const arr = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
  const serviceLines = Array.from(new Set(arr(r.serviceLines).filter(s => SERVICE_LINES.includes(s))));
  const workState = String(r.workState || 'GA').trim().toUpperCase().slice(0, 2) || 'GA';
  return {
    chapter: CHAPTERS[r.chapter] ? r.chapter : 'C',
    serviceLines,
    credentials: arr(r.credentials),                 // e.g. FNP, PMHNP
    payers: arr(r.payers),                           // insured billing is per payer
    controlledSubstances: r.controlledSubstances === true,
    outsideEmployment: r.outsideEmployment === true,
    residenceUnderPhc: r.residenceUnderPhc === true,
    drives: r.drives === true,
    prescribes: r.prescribes === true,
    telehealth: r.telehealth === true,
    // Chapter F (non-clinical) inputs.
    workState,
    outOfState: workState !== 'GA',
    federallyReimbursed: r.federallyReimbursed === true,
    entersResidence: r.entersResidence === true,
    variableComp: r.variableComp === true,
    // Chapter B (registered nurse) inputs.
    supervisoryDelegation: r.supervisoryDelegation === true,
    directsTraining: r.directsTraining === true,
    // Chapter D (contracted clinician) inputs.
    baaRequired: r.baaRequired === true,
    // A provider who brings an established panel lists it on Schedule 1
    // (owner, 2026-12-02). Off for everyone else.
    legacyPatients: r.legacyPatients === true,
    // Chapter A (caregiver) inputs. The classification the office set, else
    // the one her license level on the account implies (owner, 2026-11-09).
    caregiverClass: ['COMPANION', 'PCA', 'NURSING'].includes(r.caregiverClass) ? r.caregiverClass
      : (r.chapter === 'A' && LEVEL_CLASS[r.licenseLevel]) || null,
    // Owner, 2026-11-09: a caregiver who already holds a PCA, CNA or HHA
    // certificate (or nursing licensure) never takes the forty-hour program;
    // she does the remaining training only. `holdsCareCertificate` is read
    // from her welcome packet by the server, never set by hand.
    holdsCareCertificate: r.holdsCareCertificate === true || CERTIFIED_LEVELS.includes(r.licenseLevel),
    // The forty-hour program applies by itself to a PCA with no PCA, CNA or
    // HHA certificate (owner, 2026-11-09: it had depended on a box nobody
    // ticked). The office can still tick it for anyone else it applies to.
    fortyHourRoute: (r.fortyHourRoute === true || (r.chapter === 'A' && classOf(r) === 'PCA'))
      && !(r.holdsCareCertificate === true || CERTIFIED_LEVELS.includes(r.licenseLevel)) && classOf(r) !== 'NURSING',
    // Why the forty-hour program is on or off, in words, so the office never
    // has to guess (owner report, 2026-11-09: it did not show and nothing said why).
    fortyHourReason: fortyHourReason(r),
    // A care coordinator gets the clinical scope items (owner, 2026-11-09).
    // Read from their account by the server, never set in Setup.
    careCoordinator: r.careCoordinator === true,
    // A 1099 contractor in an employed chapter (owner, 2026-12-07): the W-2
    // paperwork rows read as their contractor version. Read from the
    // account's W-2 / 1099 setting by the server, never set in Setup.
    contractor: r.contractor === true,
    // The person's account type (owner, 2026-12-04): social work skips the
    // medical modules, and TRN-211 opens to them. Set by buildTrack.
    accountType: typeof r.accountType === 'string' && r.accountType ? r.accountType : null,
    // Every other role the person holds (owner, 2026-12-04: one person can be
    // an RN and Billing, or a manager and the care coordinator). Read from
    // their account by the server, never set in Setup.
    alsoTypes: Array.isArray(r.alsoTypes) ? [...new Set(r.alsoTypes.map(String).filter(Boolean))] : [],
    startDate: isYmd(r.startDate) ? r.startDate : null
  };
}

// Lanes are what the Training Library filters modules on. Examinations are the
// EXAMS lane; every other service line is patient care.
function lanesOf(inputs) {
  const lanes = [];
  if (inputs.serviceLines.includes('IME')) lanes.push('EXAMS');
  if (inputs.serviceLines.some(s => s !== 'IME')) lanes.push('CLINICAL');
  return lanes;
}

function matchesWhen(when, inputs) {
  if (!when) return true;
  if (when.serviceLines && !when.serviceLines.some(s => inputs.serviceLines.includes(s))) return false;
  if (when.controlledSubstances === true && !inputs.controlledSubstances) return false;
  if (when.outsideEmployment === true && !inputs.outsideEmployment) return false;
  if (when.residenceUnderPhc === true && !inputs.residenceUnderPhc) return false;
  if (when.drives === true && !inputs.drives) return false;
  if (when.prescribes === true && !inputs.prescribes) return false;
  if (when.telehealth === true && !inputs.telehealth) return false;
  if (when.outOfState === true && !inputs.outOfState) return false;
  if (when.federallyReimbursed === true && !inputs.federallyReimbursed) return false;
  if (when.entersResidence === true && !inputs.entersResidence) return false;
  if (when.variableComp === true && !inputs.variableComp) return false;
  if (when.supervisoryDelegation === true && !inputs.supervisoryDelegation) return false;
  if (when.directsTraining === true && !inputs.directsTraining) return false;
  if (when.baaRequired === true && !inputs.baaRequired) return false;
  if (when.legacyPatients === true && !inputs.legacyPatients) return false;
  if (when.fortyHourRoute === true && !inputs.fortyHourRoute) return false;
  if (when.careCoordinator === true && !inputs.careCoordinator) return false;
  if (when.contractor === true && !inputs.contractor) return false;
  if (when.contractor === false && inputs.contractor) return false;
  // An element tied to a class shows when that class is set, or when none is
  // set yet (the office sees every route until it records which applies).
  if (when.caregiverClass && inputs.caregiverClass && when.caregiverClass !== inputs.caregiverClass) return false;
  return true;
}

function composeChecklist(inputs) {
  const i = normalizeInputs(inputs);
  return chapterOf(i).ITEMS.filter(it => matchesWhen(it.when, i)).map(it => asContractor(it, i));
}

// A row that carries a contractor version (`forContractor`) reads as that
// version for a 1099 contractor: same id and same steps, so what is already
// recorded against the row stays where it is.
function asContractor(it, i) {
  if (!i.contractor || !it.forContractor) return it;
  return Object.freeze(Object.assign({}, it, it.forContractor, { descId: `${it.id}.contractor`, forContractor: undefined }));
}

const findItem = (id) => ALL_ITEMS.find(it => it.id === String(id || '')) || null;


// ---- tasks the office added (owner, 2026-11-09) ----------------------------
// An admin or manager adds a task to one person, or to everyone onboarding
// under a chapter, now and later. It is shaped like a Playbook item so every
// door (steps, files, notes, not applicable) treats it the same, and it is
// never a Playbook item: no classification is claimed for it. She marks it
// done; if the office asked to review it, it is complete only once reviewed.
// OWNER, 2026-11-10: a task lands INSIDE a phase of the person's own
// checklist, never in a phase of its own. The office picks the phase; a task
// with no phase, or one naming a phase this chapter does not have (a task
// saved before this change, or one for another chapter's person), sits in the
// chapter's last phase.
const CUSTOM_PHASE = Object.freeze({ id: 'GFC', label: 'Added by GFC', plainWhen: 'Tasks added by the office',
  title: 'Added by GFC', when: 'Added by the office', ref: null }); // retired 2026-11-10; kept for old references
function phaseForCustom(row, phases, legacy) {
  const ids = (phases || []).map(p => p.id);
  if (row && row.phase && ids.includes(row.phase)) return row.phase;
  // A phase retired by the 2026-12-09 layout maps to where its tasks went.
  if (row && row.phase && legacy && ids.includes(legacy[row.phase])) return legacy[row.phase];
  return ids.length ? ids[ids.length - 1] : CUSTOM_PHASE.id;
}
function customItem(row, phases, legacy) {
  // A task carrying a document (owner, 2026-11-09) is done by signing or
  // acknowledging that document, never by a "mark done".
  const firstAction = row.documentSendId ? (row.documentAction === 'sign' ? ACTIONS.SIGN : ACTIONS.ACKNOWLEDGE) : ACTIONS.COMPLETE;
  const steps = [Object.freeze({ actor: ACTORS.NEW_HIRE, action: firstAction, actorBasis: 'STATED' })];
  if (row.review) steps.push(Object.freeze({ actor: ACTORS.OFFICE, action: ACTIONS.REVIEW, actorBasis: 'STATED' }));
  return Object.freeze({
    id: String(row.id), chapter: 'GFC', phase: phaseForCustom(row, phases, legacy), title: String(row.title || 'Task'), ref: null,
    elements: row.details ? [String(row.details)] : undefined,
    steps: Object.freeze(steps), classifications: [], classificationNote: 'Added by the office; not a Playbook item.',
    custom: true, askForFile: !!row.askForFile,
    document: row.documentSendId ? Object.freeze({ sendId: String(row.documentSendId), action: row.documentAction === 'sign' ? 'sign' : 'acknowledge', title: String(row.title || '') }) : null,
    scope: row.scope && row.scope.userId ? { userId: String(row.scope.userId) } : { chapter: row.scope && row.scope.chapter }
  });
}
/** The office-added tasks that apply to this person: theirs, or their chapter's. Removed ones never. */
function customItemsFor(rows, inputs, userId) {
  const ch = normalizeInputs(inputs).chapter || 'C';
  const chap = CHAPTERS[ch] || C;
  return (rows || []).filter(r => r && !r.removedAt && r.scope
    && ((r.scope.userId && String(r.scope.userId) === String(userId)) || (!r.scope.userId && r.scope.chapter === ch)))
    .map(r => customItem(r, chap.PHASES, chap.LEGACY_PHASE));
}

// ---- one item's state ------------------------------------------------------
// Stored shape, per item id:
//   { steps: { [index]: { at, byId, byName, filedBy, source?, verifiedOn?, note? } },
//     returned: { at, byName, reason, step } | null,
//     notApplicable: { at, byName, reason } | null,
//     acknowledgments: { [ackId]: { version, at, byName, filedBy } },
//     proofFiles: [...], notes: [...] }

// SIGN OR ACKNOWLEDGE (owner, 2026-11-15). A document marked `sign` counts
// only once it is signed: in the app with a drawn signature, or on paper and
// filed by the office. An older click-acknowledgment of it is kept and shown,
// but asks them to sign. A document marked `acknowledge` counts on any record.
const ackAction = (doc) => (doc && doc.action === 'sign' ? 'sign' : 'acknowledge');
const SIGNATURE_METHODS = Object.freeze(['signed', 'paper']);
function ackSatisfies(doc, got) {
  if (!got) return false;
  const versionOk = doc.version === 'Current' || String(got.version) === String(doc.version);
  if (!versionOk) return false;
  return ackAction(doc) !== 'sign' || SIGNATURE_METHODS.includes(got.method);
}

function ackStatus(item, state) {
  if (!item.acknowledges) return null;
  const acks = (state && state.acknowledgments) || {};
  return item.acknowledges.map(id => {
    const doc = ALL_ACKS.find(a => a.id === id);
    const got = acks[id] || null;
    const current = ackSatisfies(doc, got);
    const versionOk = !!(got && (doc.version === 'Current' || String(got.version) === String(doc.version)));
    return {
      id, title: doc.title, required: doc.version,
      action: ackAction(doc),
      playbookStates: doc.playbookStates || null,
      signed: got ? got.version : null,
      signedAt: got ? got.at : null,
      filedBy: got ? got.filedBy : null,
      method: got ? (got.method || null) : null,
      documentId: got ? (got.documentId || null) : null,
      current,
      // "signed 2.0, 2.2 required" — a signature on an older version is shown
      // as exactly that, never as complete.
      stale: !!(got && !versionOk),
      // Acknowledged at the right version, but this document must be signed.
      needsSignature: !!(got && versionOk && !current)
    };
  });
}

// Chapter A: an item names welcome-packet entries (`packet`) whose status is
// read from the packet's own checklist, never stored here. An entry the
// packet marks not required does not hold the item open; a missing packet
// fails closed (every entry reads missing).
const PACKET_HERS = ['caregiver', 'gfc_sign'];
function packetEvidence(item, packetRows) {
  if (!item.packet) return null;
  const rows = Array.isArray(packetRows) ? packetRows : [];
  return item.packet.map(kind => {
    const r = rows.find(x => x && x.kind === kind) || null;
    // A Pay Setup form (`payform:w9`, 2026-11-15) is ASSIST evidence: done in
    // Pay Setup, it can satisfy her SUBMIT step, and put on file by the office
    // it can satisfy the office's VERIFY. It never holds an item open on its
    // own, so an item already finished does not reopen.
    const assist = String(kind).startsWith('payform:');
    return {
      kind, item: r ? r.item : null, title: r ? r.title : kind,
      required: r ? !!r.required : true,
      status: r ? r.status : 'missing',
      hers: r ? PACKET_HERS.includes(r.source) : true,
      office: !!(r && r.source === 'office'),
      signs: !!(r && r.source === 'gfc_sign'),
      ...(assist ? { assist: true } : {})
    };
  });
}
const packetSatisfied = (rows) => !rows || rows.every(r => r.assist || !r.required || r.status === 'complete');

function itemStatus(item, state, today, packetRows) {
  const st = state || {};
  if (st.notApplicable) return STATUS.NOT_APPLICABLE;
  const pkt = packetEvidence(item, packetRows);
  const pktDone = packetSatisfied(pkt);
  const steps = st.steps || {};
  // An acknowledgment item is complete when every document is acknowledged at
  // the required version: its ACKNOWLEDGE step is satisfied by the documents,
  // never recorded on its own, so it cannot read done over a stale version.
  const acks = ackStatus(item, st);
  const acksComplete = acks ? acks.every(a => a.current) : true;
  // Pay Setup forms named by the item (assist evidence): all done fulfils her
  // SUBMIT; all put on file by the office also fulfils the office's VERIFY.
  const pay = pkt ? pkt.filter(r => r.assist) : [];
  const payDone = pay.length > 0 && pay.every(r => r.status === 'complete');
  const payVerified = payDone && pay.every(r => r.office);
  const done = item.steps.map((s, i) => !!steps[i] || !!(acks && s.action === ACTIONS.ACKNOWLEDGE && acksComplete)
    || (payDone && s.actor === ACTORS.NEW_HIRE && s.action === ACTIONS.SUBMIT)
    || (payVerified && s.action === ACTIONS.VERIFY));

  const allDone = done.every(Boolean) && acksComplete && pktDone;
  if (allDone) {
    if (item.repeats === 'annually') {
      const lastIdx = item.steps.length - 1;
      const last = steps[lastIdx] && ymd(steps[lastIdx].at);
      if (last && today && daysBetween(last, ymd(today)) > 365) return STATUS.EXPIRED;
    }
    return STATUS.COMPLETE;
  }
  if (st.returned) return STATUS.RETURNED;
  const anyDone = done.some(Boolean) || (acks && acks.some(a => a.signed))
    || !!(pkt && pkt.some(r => !r.assist && (r.status === 'complete' || r.status === 'in_review')));
  if (!anyDone) return STATUS.NOT_STARTED;
  const herStepsDone = item.steps.every((s, i) => s.actor !== ACTORS.NEW_HIRE || done[i])
    && (acks ? acksComplete : true)
    && (pkt ? pkt.every(r => r.assist || !r.hers || !r.required || ['complete', 'in_review'].includes(r.status)) : true);
  const officeLeft = item.steps.some((s, i) => s.actor !== ACTORS.NEW_HIRE && !done[i])
    || !!(pkt && pkt.some(r => !r.assist && r.required && r.status !== 'complete' && (!r.hers || r.status === 'in_review')));
  if (herStepsDone && officeLeft) return STATUS.SUBMITTED;
  return STATUS.IN_PROGRESS;
}

function nextStep(item, state) {
  const steps = (state && state.steps) || {};
  const acks = ackStatus(item, state);
  const acksComplete = acks ? acks.every(a => a.current) : true;
  const i = item.steps.findIndex((s, idx) => !steps[idx] && !(acks && s.action === ACTIONS.ACKNOWLEDGE && acksComplete));
  return i === -1 ? null : Object.assign({ index: i }, item.steps[i]);
}

// ---- recording a step --------------------------------------------------------
function refuse(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/**
 * Records one step and returns the item's new state. Never mutates.
 *
 * `actor` is { id, name, isOffice }. `body` carries what the step needs:
 *   VERIFY — { source, verifiedOn } (what was checked, and when)
 *   any    — { note }
 */
function recordStep(item, state, stepIndex, actor, body, now, opts) {
  if (!item) throw refuse('ITEM_UNKNOWN', 'No such onboarding item.');
  const idx = Number(stepIndex);
  const step = item.steps[idx];
  if (!Number.isInteger(idx) || !step) throw refuse('STEP_UNKNOWN', 'That item has no such step.');
  const st = JSON.parse(JSON.stringify(state || {}));
  if (st.notApplicable) throw refuse('ITEM_NOT_APPLICABLE', 'This item has been marked not applicable.');
  st.steps = st.steps || {};
  if (st.steps[idx]) throw refuse('STEP_ALREADY_DONE', 'That step is already recorded.');
  // A document the office sent is signed or acknowledged by the person, in
  // the app, never marked done by anyone (owner, 2026-11-09).
  if (item.document && step.actor === ACTORS.NEW_HIRE && !(opts && opts.viaDocument === true)) {
    throw refuse('DOCUMENT_SIGN_ROUTE', item.document.action === 'sign' ? 'This document is signed by them in the app.' : 'This document is acknowledged by them in the app.');
  }
  if (item.acknowledges && step.action === ACTIONS.ACKNOWLEDGE) {
    throw refuse('ACK_PER_DOCUMENT', 'Acknowledge each document at its version instead.');
  }
  // A SIGNATURE IS A SIGNATURE (owner, 2026-11-15): her SIGN step (an offer
  // letter, an employment agreement) is done by her signing the document the
  // office attaches, never by a tick. The office may record it only once the
  // signed paper copy is on the item.
  if (step.action === ACTIONS.SIGN && step.actor === ACTORS.NEW_HIRE && !(opts && opts.viaDocument === true)) {
    if (!actor.isOffice) throw refuse('SIGN_IN_APP', 'The office sends this to you to sign in the app.');
    if (!((state && state.files) || []).length) {
      throw refuse('SIGNED_COPY_REQUIRED', 'Attach the document for them to sign, or upload the signed paper copy first.');
    }
  }

  const hers = step.actor === ACTORS.NEW_HIRE;
  if (!actor.isOffice && !hers) {
    // She can never complete an office step, a verification above all: her
    // say-so recorded as a verification would put an unchecked fact behind a
    // readiness determination.
    throw refuse('STEP_NOT_YOURS', 'The office completes this step.');
  }
  if (step.action === ACTIONS.VERIFY) {
    if (idx > 0 && !st.steps[idx - 1]) {
      throw refuse('VERIFY_BEFORE_SUBMISSION', 'There is nothing to verify until the step before it is done.');
    }
    const source = String((body && body.source) || '').trim();
    const verifiedOn = String((body && body.verifiedOn) || '').trim();
    if (!source) throw refuse('VERIFY_SOURCE_REQUIRED', 'Name the source you checked.');
    if (!isYmd(verifiedOn)) throw refuse('VERIFY_DATE_REQUIRED', 'Give the date you checked it.');
  }
  st.steps[idx] = {
    at: now,
    byId: String(actor.id),
    byName: actor.name || null,
    filedBy: hers && actor.isOffice ? FILED_BY.OFFICE_ON_BEHALF : FILED_BY.SELF,
    source: step.action === ACTIONS.VERIFY ? String(body.source).trim().slice(0, 300) : undefined,
    verifiedOn: step.action === ACTIONS.VERIFY ? String(body.verifiedOn).trim() : undefined,
    note: body && body.note ? String(body.note).trim().slice(0, 2000) : undefined
  };
  if (hers) st.returned = null;
  return st;
}

/** The office sends her step back, which reopens it. A reason is required. */
function returnStep(item, state, stepIndex, actor, reason, now) {
  if (!actor || !actor.isOffice) throw refuse('RETURN_OFFICE_ONLY', 'Only the office returns a submission.');
  const why = String(reason || '').trim();
  if (!why) throw refuse('RETURN_REASON_REQUIRED', 'Say why it is being returned, so she knows what to fix.');
  const idx = Number(stepIndex);
  const step = item.steps[idx];
  if (!step || step.actor !== ACTORS.NEW_HIRE) throw refuse('RETURN_NOT_HER_STEP', 'Only her own steps can be returned to her.');
  const st = JSON.parse(JSON.stringify(state || {}));
  st.steps = st.steps || {};
  if (!st.steps[idx]) throw refuse('RETURN_NOTHING_SUBMITTED', 'That step has not been submitted.');
  // Kept, not erased: what she sent and why it came back are both history.
  st.history = (st.history || []).concat([{ type: 'returned', step: idx, was: st.steps[idx], at: now, byName: actor.name, reason: why.slice(0, 1000) }]);
  delete st.steps[idx];
  // Any later step that depended on it (a verification) reopens too.
  item.steps.forEach((s, i) => { if (i > idx && st.steps[i] && s.action === ACTIONS.VERIFY) delete st.steps[i]; });
  st.returned = { at: now, byName: actor.name, reason: why.slice(0, 1000), step: idx };
  return st;
}

/**
 * An acknowledgment of one named document, at the version she signed.
 * `extra.method`: 'signed' or 'acknowledged' (in the app, through the signing
 * screen, with `extra.documentId` the filed copy), or, from the office,
 * 'paper' for a signed paper copy and 'office' for an acknowledgment.
 */
function recordAcknowledgment(item, state, ackId, version, actor, now, extra) {
  if (!item || !item.acknowledges || !item.acknowledges.includes(ackId)) {
    throw refuse('ACK_UNKNOWN', 'That document is not acknowledged on this item.');
  }
  const v = String(version || '').trim();
  if (!v) throw refuse('ACK_VERSION_REQUIRED', 'Record the version that was signed.');
  const doc = ALL_ACKS.find(a => a.id === ackId);
  const x = extra || {};
  const method = actor.isOffice ? (ackAction(doc) === 'sign' ? 'paper' : 'office') : x.method;
  if (!actor.isOffice && !['signed', 'acknowledged'].includes(method)) {
    throw refuse('ACK_OPEN_DOCUMENT', ackAction(doc) === 'sign' ? 'Open the document and sign it.' : 'Open the document and acknowledge it.');
  }
  // A paper signature is filed with its signed copy on the item (owner,
  // 2026-11-16), the same rule as an offer letter signed on paper.
  if (actor.isOffice && ackAction(doc) === 'sign' && !((state && state.files) || []).length) {
    throw refuse('SIGNED_COPY_REQUIRED', 'Upload the signed paper copy on this item first.');
  }
  if (!actor.isOffice && ackAction(doc) === 'sign' && method !== 'signed') {
    throw refuse('ACK_SIGNATURE_REQUIRED', 'This document must be signed, not only acknowledged.');
  }
  const st = JSON.parse(JSON.stringify(state || {}));
  st.acknowledgments = st.acknowledgments || {};
  // The record it replaces is kept, so an older acknowledgment stays history.
  if (st.acknowledgments[ackId]) st.ackHistory = (st.ackHistory || []).concat([Object.assign({ ackId }, st.acknowledgments[ackId])]);
  st.acknowledgments[ackId] = {
    version: v, at: now, byId: String(actor.id), byName: actor.name || null,
    filedBy: actor.isOffice ? FILED_BY.OFFICE_ON_BEHALF : FILED_BY.SELF,
    method, documentId: x.documentId || null
  };
  return st;
}

// ---- modules ---------------------------------------------------------------
function moduleApplies(m, inputs) {
  const lanes = lanesOf(inputs);
  const type = inputs.accountType || null;
  if (type && (m.notFor || []).includes(type)) return false;
  if (m.lanes.length && !m.lanes.some(l => lanes.includes(l))) return false;
  const types = [type].concat(inputs.alsoTypes || []).filter(Boolean);
  if (m.credentials.length && !m.credentials.some(c => (inputs.credentials || []).includes(c))
    && !types.some(t => (m.openTo || []).includes(t))) return false;
  return true;
}

/**
 * A module's state for this learner. A module flagged by a manual reissue is
 * not started by a NEW learner until it is reviewed (Training Library §2.2);
 * a learner who already completed it keeps the completion.
 */
function moduleState(m, progress, flag) {
  const p = progress || {};
  const done = !!(p.completedAt && String(p.version || '1') === String(m.version));
  const underReview = !!(flag && flag.status === VF.STATUS.FLAGGED);
  return {
    id: m.id,
    complete: done,
    completedAt: done ? p.completedAt : null,
    // A version bump re-checks anyone who completed the earlier version.
    recheckForNewVersion: !!(p.completedAt && !done),
    available: !done && !underReview,
    underReview: underReview && !done
  };
}

// ---- phases and determinations ---------------------------------------------
// A chapter that names its own TRAINING list (D) takes exactly those Library
// modules, placed in its own phases; everything else is untouched.
function chapterTraining(ch) {
  return Array.isArray(ch.TRAINING) ? new Map(ch.TRAINING.map(t => [t.id, t])) : null;
}

/** The module ids a chapter's own curriculum can carry, whatever the person's lanes. */
function chapterBaseIds(chapterId) {
  const ch = chapterOf(normalizeInputs({ chapter: chapterId }));
  const own = chapterTraining(ch);
  return MODULES.filter(m => !m.audience && (own ? own.has(m.id) : (ch === C || ch.CHAPTER.usesTrainingLibrary === true))).map(m => m.id);
}

function phaseModules(phaseId, inputs) {
  const own = chapterTraining(chapterOf(inputs));
  if (own) return MODULES.filter(m => own.has(m.id) && own.get(m.id).phase === phaseId && moduleApplies(m, inputs));
  return MODULES.filter(m => moduleApplies(m, inputs)
    && m.requiredFor.some(r => r.kind === 'phase' && r.target === phaseId));
}

// A chapter that does not train clinically (D: contracted, D.1-D.2) opens its
// service lines on the C.8 conditions alone. Requiring a module there would
// make the readiness record evidence of employment.
function determinationModules(detId, inputs) {
  if (chapterOf(inputs).CHAPTER.trainsClinically === false) return [];
  return MODULES.filter(m => moduleApplies(m, inputs)
    && m.requiredFor.some(r => r.kind === 'determination' && r.target === detId));
}

/**
 * A service line's readiness. ELIGIBLE IS NOT OPENED: a line opens only when
 * the named readiness owner records the determination (C.8). What is listed
 * as outstanding is what the app can see; the C.8 conditions themselves are
 * confirmed by that owner at signing, one by one.
 */
function determinationStatus(det, inputs, record, flags) {
  const stored = record.determinations || {};
  // Insurance billing opens payer by payer: each payer's determination is its
  // own record, keyed "INSURED:<payer>".
  const openedPayers = det.perPayer
    ? Object.entries(stored).filter(([k]) => k.startsWith(`${det.id}:`)).map(([, v]) => Object.assign({}, v))
    : [];
  const opened = det.perPayer ? (openedPayers[0] || null) : (stored[det.id] || null);
  const modules = determinationModules(det.id, inputs);
  const included = (det.includes || []).flatMap(id => determinationModules(id, inputs));
  const all = Array.from(new Map([...modules, ...included].map(m => [m.id, m])).values());
  const outstandingModules = all.filter(m => !moduleState(m, progressFor(m, record.training), flags[m.id]).complete)
    .map(m => m.id);
  return {
    id: det.id, title: det.title, label: det.label, serviceLine: det.serviceLine,
    serviceLineLabel: (C.SERVICE_LINES.find(l => l.id === det.serviceLine) || {}).label || null, ref: det.ref,
    conditions: det.conditions, perPayer: !!det.perPayer,
    openItem: det.openItem || null,
    requiredModules: all.map(m => m.id),
    outstandingModules,
    eligible: outstandingModules.length === 0,
    opened: opened ? Object.assign({}, opened) : null,
    openedPayers
  };
}

/** The owner's written determination. Refused while modules are outstanding. */
function openDetermination(detId, inputs, record, body, actor, flags, now) {
  if (!actor || !actor.isOffice) throw refuse('DETERMINATION_OFFICE_ONLY', 'A readiness determination is recorded by its named owner.');
  const i = normalizeInputs(inputs);
  const det = chapterOf(i).DETERMINATIONS.find(d => d.id === detId);
  if (!det) throw refuse('DETERMINATION_UNKNOWN', 'No such service line.');
  if (!i.serviceLines.includes(detId)) throw refuse('DETERMINATION_NOT_IN_SCOPE', 'This service line is not in her scope.');
  const status = determinationStatus(det, i, record, flags || {});
  if (!status.eligible) {
    const e = refuse('DETERMINATION_NOT_READY', 'Training required for this service line is not complete.');
    e.outstanding = status.outstandingModules;
    throw e;
  }
  const b = body || {};
  const confirmed = Array.isArray(b.conditionsConfirmed) ? b.conditionsConfirmed.map(String) : [];
  const missing = det.conditions.filter(c => !confirmed.includes(c));
  if (missing.length) {
    const e = refuse('DETERMINATION_CONDITIONS', 'Every condition is confirmed before the line opens.');
    e.missing = missing;
    throw e;
  }
  const scope = String(b.approvedScope || '').trim();
  if (!scope) throw refuse('DETERMINATION_SCOPE_REQUIRED', 'State the approved scope.');
  if (det.perPayer && !String(b.payer || '').trim()) throw refuse('DETERMINATION_PAYER_REQUIRED', 'Insured billing opens payer by payer. Name the payer.');
  return {
    at: now,
    reviewedBy: { id: String(actor.id), name: actor.name || null },
    conditionsConfirmed: confirmed,
    approvedScope: scope.slice(0, 2000),
    payer: det.perPayer ? String(b.payer).trim() : null,
    // Frozen onto the record, never recomputed: a later change must not
    // rewrite a past decision.
    modulesComplete: status.requiredModules.slice()
  };
}

// ---- the whole picture ------------------------------------------------------
/**
 * `audience` is 'office' or 'new_hire'. The office sees who acts on each step
 * and whether the Playbook stated that actor or we inferred it, and every
 * module's version flag. Her view leaves the internal basis out.
 */
// `legacy` is { items, titles }: a #260 record's item states and the old
// titles. Shown as evidence on the matching item; it never completes one.
const R = require('./renewals');
const CC = require('./caregiverCourses');

// A recurring duty taken as a course collection (A.10.R4) is recorded done
// by the latest year whose every certificate is on file, never by hand only.
function recWithCourseDuties(ch, rec) {
  const extra = {};
  ch.RECURRING.filter(r => r.courses).forEach(r => {
    const byCycle = (rec.courseCerts || {})[r.courses] || {};
    const done = Object.keys(byCycle).map(cy => CC.progress(r.courses, byCycle[cy], cy)).filter(p => p.complete && p.completedOn)
      .map(p => p.completedOn).sort().pop();
    const hand = ((rec.recurring || {})[r.id] || {}).lastDoneOn;
    if (done && (!hand || done > hand)) extra[r.id] = Object.assign({}, (rec.recurring || {})[r.id] || {}, { lastDoneOn: done, byName: 'Care Courses certificates' });
  });
  return Object.keys(extra).length ? Object.assign({}, rec, { recurring: Object.assign({}, rec.recurring || {}, extra) }) : rec;
}

// THE STAFF WELCOME PACKET IS STEP 1 (owner, 2026-11-09). Every chapter but
// A (caregivers carry their own packet through Chapter A's items) opens with
// it. It has no steps of its own: it is complete when the packet is signed
// in My GFC, read from the packet store like Chapter A's evidence and never
// stored here, so nobody can tick it by hand. The route passes the packet's
// one row (`staff_welcome`) in packetRows; a caller that passes no rows gets
// the chapter exactly as written.
const STAFF_WELCOME_ITEM_ID = 'WELCOME';
const staffWelcomeItem = (ch) => Object.freeze({
  id: STAFF_WELCOME_ITEM_ID, phase: ch.WELCOME_PHASE || ch.PHASES[0].id, title: 'Welcome packet signed', ref: null,
  classifications: [], classificationNote: null, steps: [], packet: ['staff_welcome'],
  link: { url: '/my#welcome', label: 'Open Welcome Packet' }
});

// ---- the office's edits to built-in tasks (owner, 2026-11-18) ----------------
// "We should be able to edit and reorganize hard-coded onboarding tasks."
// overrides: { [itemId]: { title?, phase?, order?, hidden? } }. A phase this
// chapter does not have is ignored; a hidden task leaves the checklist but its
// recorded steps stay, so restoring it brings them back. Order sorts within a
// phase; a task with no order keeps the Playbook's.
function applyItemOverrides(list, overrides, phases, legacy) {
  const ov = overrides || {};
  const ids = (phases || []).map(p => p.id);
  return list
    .filter(it => !(ov[it.id] && ov[it.id].hidden))
    .map((it, idx) => {
      const o = ov[it.id];
      const base = Object.assign({}, it, { _seq: idx });
      if (!o) return base;
      if (o.title && String(o.title).trim()) base.title = String(o.title).trim();
      const op = o.phase && (ids.includes(o.phase) ? o.phase : (legacy || {})[o.phase]);
      if (op && ids.includes(op)) base.phase = op;
      if (Number.isFinite(o.order)) base._order = o.order;
      base.edited = true;
      return base;
    })
    .sort((a, b) => {
      const pa = ids.indexOf(a.phase); const pb = ids.indexOf(b.phase);
      if (pa !== pb) return pa - pb;
      const oa = Number.isFinite(a._order) ? a._order : a._seq * 10; const ob = Number.isFinite(b._order) ? b._order : b._seq * 10;
      return oa - ob || a._seq - b._seq;
    });
}

function buildTrack({ inputs, record, today, audience = 'new_hire', manualVersion, moduleReviews, legacy, packetRows, customTasks, libraryTrainings, accountType, materialReady, itemOverrides, moduleTrain, editedTrain } = {}) {
  const i = normalizeInputs(Object.assign({}, inputs || {}, accountType ? { accountType } : {}));
  const ch = chapterOf(i);
  const rec = record || {};
  const carried = carryOver(legacy && legacy.items, legacy && legacy.titles);
  const flags = Object.fromEntries(VF.evaluateAll(MODULES, {
    currentVersion: manualVersion || '2.2', reviews: moduleReviews || {}
  }).map(f => [f.moduleId, f]));
  const office = audience === 'office';

  const checklist = composeChecklist(i);
  if (ch.CHAPTER.id !== 'A' && Array.isArray(packetRows) && ch.PHASES.length) checklist.unshift(staffWelcomeItem(ch));
  const custom = customItemsFor(customTasks, i, rec.userId);
  const items = applyItemOverrides(checklist.concat(custom), itemOverrides, ch.PHASES, ch.LEGACY_PHASE).map(it => {
    const st0 = (rec.items || {})[it.id] || null;
    // Her SUBMIT on a Pay Setup item reads done once Pay Setup is done
    // (2026-11-18): shown done and never named as her next step.
    const payEv = (packetEvidence(it, packetRows) || []).filter(r => r.assist);
    const payDoneHere = payEv.length > 0 && payEv.every(r => r.status === 'complete');
    let st = st0;
    if (payDoneHere) {
      const k = it.steps.findIndex((x, i2) => x.actor === ACTORS.NEW_HIRE && x.action === ACTIONS.SUBMIT && !((st0 || {}).steps || {})[i2]);
      if (k !== -1) st = Object.assign({}, st0 || {}, { steps: Object.assign({}, (st0 || {}).steps || {}, { [k]: { at: null, byName: 'Pay Setup', filedBy: 'SELF' } }) });
    }
    const ns = nextStep(it, st);
    // A completed item whose document has expired reads Renewal Due.
    const expiry = R.expiryOf(it.id, st, today || new Date());
    let status = itemStatus(it, st, today, packetRows);
    // An item taken as a course collection is done only when every course
    // has its certificate (and any step is recorded).
    const courseProgress = it.courses ? CC.progress(it.courses, ((rec.courseCerts || {})[it.courses] || {})[CC.cycleFor(it.courses, ymd(today || new Date().toISOString()))], CC.cycleFor(it.courses, ymd(today || new Date().toISOString()))) : null;
    if (courseProgress && !courseProgress.complete && status === STATUS.COMPLETE) status = STATUS.IN_PROGRESS;
    if (courseProgress && !courseProgress.complete && status === STATUS.NOT_STARTED && courseProgress.coursesDone) status = STATUS.IN_PROGRESS;
    const packet = packetEvidence(it, packetRows);
    // Waiting on her when her packet entry is still missing or sent back.
    const packetWaitsOnHer = !!(packet && packet.some(r => !r.assist && r.hers && r.required && ['missing', 'rejected'].includes(r.status)));
    if (expiry && expiry.status === 'EXPIRED' && status === STATUS.COMPLETE) status = STATUS.EXPIRED;
    return {
      id: it.id, phase: it.phase, title: it.title, ref: it.ref, edited: !!it.edited, modulesFrom: it.modulesFrom || null,
      status,
      classifications: it.classifications.map(c => ({ phrase: c.phrase, row: c.row, from: c.from, legal: V.isLegalRequirement(c) })),
      classificationNote: it.classificationNote || null,
      steps: it.steps.map((s, idx) => {
        const done = st && st.steps && st.steps[idx];
        const out = {
          index: idx, actor: s.actor, actorLabel: V.ACTOR_LABELS[s.actor], action: s.action,
          hers: s.actor === ACTORS.NEW_HIRE,
          done: !!done,
          at: done ? done.at : null,
          byName: done ? done.byName : null,
          filedBy: done ? done.filedBy : null,
          source: done && done.source ? done.source : null,
          verifiedOn: done && done.verifiedOn ? done.verifiedOn : null
        };
        if (office) out.actorBasis = s.actorBasis;
        return out;
      }),
      next: ns ? { index: ns.index, actor: ns.actor, actorLabel: V.ACTOR_LABELS[ns.actor], hers: ns.actor === ACTORS.NEW_HIRE } : null,
      courses: courseProgress ? { id: courseProgress.id, hoursDone: courseProgress.hoursDone, totalHours: courseProgress.totalHours } : null,
      waitingOnHer: !!((packetWaitsOnHer || (courseProgress && !courseProgress.complete) || (ns && ns.actor === ACTORS.NEW_HIRE)) && status !== STATUS.COMPLETE && status !== STATUS.NOT_APPLICABLE),
      packet,
      returned: st && st.returned ? st.returned : null,
      acknowledgments: ackStatus(it, st),
      link: it.link || null,
      // Extra help for the step (the Staff Pay Guide). It goes away once the
      // step is done: the guide itself stays in the Training Library.
      guide: it.guide && status !== STATUS.COMPLETE && status !== STATUS.NOT_APPLICABLE ? it.guide : null,
      elements: it.elements
        ? it.elements.filter(e => typeof e === 'string' || matchesWhen(e.when, i)).map(e => (typeof e === 'string' ? { row: e } : { row: e.row, ref: e.ref }))
        : null,
      separateRecord: it.separateRecord || null,
      repeats: it.repeats || null,
      expiry,
      renewals: st && st.history ? st.history.length : 0,
      notApplicable: st && st.notApplicable ? st.notApplicable : null,
      carriedOver: carried.byItem[it.id] || [],
      custom: !!it.custom, askForFile: !!it.askForFile, scope: it.custom ? it.scope : undefined,
      // A document the office attached to this person's item (2026-11-10), or a
      // custom task's own.
      document: it.document || (st && st.document) || null,
      // Every document on the item (2026-12-02): the offer letter and the
      // employment agreement can share one.
      documents: it.document ? [it.document] : (st && st.document ? [st.document].concat(st.alsoDocuments || []) : []),
      // What the item is, in words (owner, 2026-11-09). Where the words came
      // from is the office's to know, not the new hire's.
      description: (DESC.descriptionFor(it.descId || it.id) || DESC.descriptionFor(it.id) || {}).text || null,
      descriptionSource: office ? ((DESC.descriptionFor(it.descId || it.id) || DESC.descriptionFor(it.id) || {}).source || null) : undefined
    };
  });

  // The chapter's own curriculum: the clinical Library for C and E, a named
  // list for D. On top of it (owner, 2026-11-10), every role gets the six
  // general modules and the trainings the office scoped to their account
  // type, in their chapter's training phase (libraryTrainings.js).
  const own = chapterTraining(ch);
  const alsoTypes = [...new Set((i.alsoTypes || []).concat(i.careCoordinator ? ['coordinator'] : []))];
  // The procedure table (owner, 2026-12-06): a training whose procedure the
  // office edited goes only to the roles listed there, whichever rule gave it.
  const myTypes = accountType ? [accountType].concat(alsoTypes) : [];
  // Retroactive (owner, 2026-12-06): in the employed chapters a person gets
  // what the table gives their roles, whatever chapter they were set up in.
  // A contracted clinician, a student or the supervising physician keeps
  // that relationship's own curriculum, with only the office's edits applied.
  const mt = (ROLE_TABLE_CHAPTERS.includes(ch.CHAPTER.id) ? moduleTrain : (editedTrain || moduleTrain)) || {};
  const base = MODULES.filter(m => !m.audience && (own ? own.has(m.id) : (ch === C || ch.CHAPTER.usesTrainingLibrary === true)) && moduleApplies(m, i)
    && !(myTypes.length && Array.isArray(mt[m.id]) && !mt[m.id].some(t => myTypes.includes(t))));
  const extras = LT.extrasFor({ chapterId: ch.CHAPTER.id, accountType, rows: libraryTrainings, alreadyIds: base.map(m => m.id), moduleTrain: mt,
    // A manager who is also a care coordinator gets the coordinator trainings (owner, 2026-12-04).
    // Every other role they hold adds that role's trainings too.
    alsoTypes })
    // A training the table adds keeps its lane and credential rule: an
    // examinations-only clinician is not given clinical-visit trainings.
    .filter(x => !x.byTable || moduleApplies(x.module, i));
  const extraPhase = new Map(extras.map(x => [x.module.id, x.phase]));
  const extraOf = new Map(extras.map(x => [x.module.id, x]));
  const modules = base.concat(extras.map(x => x.module)).map(m => {
    const prog = progressFor(m, rec.training);
    const s = moduleState(m, prog, flags[m.id]);
    const rechecks = s.complete ? R.rechecksFor(m, prog, today || new Date()) : null;
    const out = {
      rechecks,
      id: m.id, title: (extraOf.get(m.id) || {}).title || m.title, phase: extraPhase.has(m.id) ? extraPhase.get(m.id) : (own ? own.get(m.id).phase : m.phase), stage: m.stage, format: m.format,
      description: m.description || null, addedByOffice: !!m.addedByOffice,
      minutes: m.minutes, host: (extraOf.get(m.id) || {}).host || m.host, signoff: m.signoff,
      fromLibrary: extraOf.has(m.id),
      policyOverride: extraOf.has(m.id) && 'policy' in extraOf.get(m.id) ? extraOf.get(m.id).policy : undefined,
      requiredFor: m.requiredFor, sopRefs: m.sopRefs, manualRefs: m.manualRefs,
      unlocksAfter: m.unlocksAfter, ref: m.libraryRef,
      carriedOver: carried.byModule[m.id] || [],
      creditedFrom: prog && prog.creditedFrom ? prog.creditedFrom : null,
      sop: m.sop || null,
      ...s
    };
    if (office) {
      out.versionFlag = flags[m.id];
      out.proposedManualRefs = m.proposedManualRefs;
      out.proposedBasis = m.proposedBasis;
      out.plannedSop = m.plannedSop;
    }
    return out;
  });

  const phases = ch.PHASES.map(p => {
    const its = items.filter(x => x.phase === p.id);
    const mods = phaseModules(p.id, i).map(m => m.id).concat(extras.filter(x => x.phase === p.id).map(x => x.module.id));
    // A library training with no material yet doesn't hold the phase open
    // (owner, 2026-11-10). The chapter's own curriculum still does.
    const modsOpen = mods.filter(id => {
      const x = modules.find(y => y.id === id) || {};
      if (x.complete) return false;
      return !(x.fromLibrary && materialReady && !materialReady(id));
    });
    const itemsOpen = its.filter(x => x.status !== STATUS.COMPLETE && x.status !== STATUS.NOT_APPLICABLE).map(x => x.id);
    return {
      id: p.id, number: p.number, label: p.label, plainWhen: p.plainWhen,
      title: p.title, when: p.when, ref: p.ref, separateRecord: p.separateRecord || null, readiness: !!p.readiness,
      items: its.map(x => x.id), requiredModules: mods,
      outstandingItems: itemsOpen, outstandingModules: modsOpen,
      complete: itemsOpen.length === 0 && modsOpen.length === 0 && (its.length > 0 || mods.length > 0)
    };
  });

  const determinations = ch.DETERMINATIONS.filter(d => i.serviceLines.includes(d.id))
    .map(d => determinationStatus(d, i, rec, flags));

  // Care Courses collections this person takes (Chapter A): the 40-hour
  // program on that route, and the current year's annual training.
  const todayYmd = ymd(today || new Date().toISOString());
  const trainingCourses = ch.CHAPTER.id !== 'A' ? [] : ['GFC_CORE', 'PCA_40', 'ANNUAL_8']
    .filter(id => id !== 'PCA_40' || i.fortyHourRoute)
    .map(id => {
      const cycle = CC.cycleFor(id, todayYmd);
      return CC.progress(id, ((rec.courseCerts || {})[id] || {})[cycle], cycle);
    });

  const out = {
    // A 1099 contractor on an employed chapter reads as contracted (2026-12-07).
    chapter: i.contractor && ch.CHAPTER.relationship === 'W2' ? Object.freeze(Object.assign({}, ch.CHAPTER, { relationship: '1099' })) : ch.CHAPTER,
    inputs: i, lanes: lanesOf(i), trainingCourses,
    phases, items, modules, determinations,
    // Built-in tasks the office took off this chapter's checklist, so they can be restored.
    hiddenItems: office ? checklist.concat(custom).filter(it => itemOverrides && itemOverrides[it.id] && itemOverrides[it.id].hidden).map(it => ({ id: it.id, title: it.title, phase: it.phase })) : undefined,
    recurring: ch.RECURRING.filter(r => matchesWhen(r.when, i)).map(r => ({
      id: r.id, interval: r.interval, requirement: r.requirement,
      // A row the Playbook does not classify carries none; it is never filled in.
      classification: r.classification ? { phrase: r.classification.phrase, legal: V.isLegalRequirement(r.classification) } : null,
      classificationNote: r.classificationNote || null,
      ownerLabels: r.owner.map(o => V.ACTOR_LABELS[o])
    })),
    renewals: {
      items: items.filter(x => x.expiry).map(x => ({ id: x.id, title: x.title, status: x.status, expiry: x.expiry, renewals: x.renewals,
        hers: !!(x.next ? x.next.hers : true) })),
      recurring: R.recurringFor(ch.RECURRING.filter(r => matchesWhen(r.when, i)), recWithCourseDuties(ch, rec), i.startDate, today || new Date()),
      basis: office ? R.EXPIRING_BASIS : undefined
    },
    counts: {
      items: items.length,
      complete: items.filter(x => x.status === STATUS.COMPLETE || x.status === STATUS.NOT_APPLICABLE).length,
      waitingOnHer: items.filter(x => x.waitingOnHer).length,
      returned: items.filter(x => x.status === STATUS.RETURNED).length
    }
  };
  // What needs attention after the first ninety days, counted once here so
  // the office overview and her home read the same numbers.
  out.counts.renewalsDue = out.renewals.items.filter(x => x.expiry.status === 'EXPIRED' || x.expiry.status === 'SOON').length;
  out.counts.recurringDue = out.renewals.recurring.filter(r => r.status === 'OVERDUE' || r.status === 'SOON').length;
  out.counts.rechecksDue = modules.filter(m => m.rechecks && m.rechecks.dueNow.length).length;
  if (office) {
    out.moduleFlags = {
      flagged: Object.values(flags).filter(f => f.status === VF.STATUS.FLAGGED).map(f => f.moduleId),
      pending: Object.values(flags).filter(f => f.status === VF.STATUS.PENDING).map(f => f.moduleId)
    };
    out.legacyUnmapped = carried.unmapped;
  }
  return out;
}

module.exports = {
  applyItemOverrides,
  ackAction, ackSatisfies, ackStatus, SIGNATURE_METHODS,
  chapterBaseIds,
  STATUS, SERVICE_LINES, normalizeInputs, lanesOf, composeChecklist, findItem,
  itemStatus, nextStep, recordStep, returnStep, recordAcknowledgment,
  moduleApplies, moduleState, determinationStatus, openDetermination, buildTrack,
  CHAPTERS, ALL_ACKS, chapterOf, packetEvidence, STAFF_WELCOME_ITEM_ID, customItem, customItemsFor, CUSTOM_PHASE, phaseForCustom
};
