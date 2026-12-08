// orderRequisitions.js — Session 4.10, Scope A
//
// AN ORDER THAT CANNOT LEAVE THE BUILDING IS A RECORD OF INTENT. Before this
// session an order was documentation plus an OpenEMR copy: nothing was produced
// that could be sent, nothing recorded that it HAD been sent, referrals and DME
// did not exist as order types at all, and a result had nowhere to land.
//
// THE TRANSMISSION MODEL IS AN OWNER DECISION AND IT IS NOT NEGOTIABLE IN CODE:
// GFC has no e-fax integration. A human faxes, from RingRx (owner, 2026-12-03;
// Doximity before that).
// So the app GENERATES and A PERSON TRANSMITS — it never calls a fax API and it
// never claims a fax was sent. What it does is produce a fax-ready PDF and then
// record the send WITH PROVENANCE when the clinician confirms it.
//
// `channel` is an enum rather than a boolean precisely so an e-fax integration
// can slot in later without a data migration. That integration is a non-goal
// here; the seam is the whole point of the enum.

'use strict';

const roles = require('./clinicalRoles');
const insuranceEligibility = require('./insuranceEligibility');

// ---- The two new order types --------------------------------------------
// PROVIDER-DIRECT ONLY, and that is safe BY CONSTRUCTION rather than by a new
// gate: `orderDirect` is a provider-only capability, and neither type appears in
// STANDING_ORDER_TYPES or in any role's CREDENTIAL_CEILING, so an RN, an LCSW or
// an LMSW is refused whether or not they name a protocol. The tests prove that
// construction rather than assuming it, because "nothing grants it" is exactly
// the kind of invariant a later session breaks by widening an enum.
const REFERRAL = 'referral';
const DME = 'dme';
const DOCUMENT_ORDER_TYPES = Object.freeze([REFERRAL, DME]);

// A referral's life is not a lab's life. A lab is sent and resulted; a referral
// is sent, the specialist's office schedules it, and it completes when the
// consult note comes back. Collapsing the two would mean a referral sitting at
// "sent" for six weeks with nothing saying an appointment exists.
const REFERRAL_STATUSES = Object.freeze(['ordered', 'sent', 'scheduled', 'accepted', 'completed', 'cancelled']);
const REFERRAL_TRANSITIONS = Object.freeze({
  ordered: ['sent', 'cancelled'],
  sent: ['scheduled', 'completed', 'cancelled'],
  scheduled: ['completed', 'cancelled'],
  completed: [],
  cancelled: []
});

// ---- An INTERNAL referral (owner, 2026-10-12) ---------------------------
// Referred to somebody on GFC's own clinical team: a social worker, an LCSW,
// another clinician. Nothing is faxed, so there is no requisition, no send and
// no outside appointment. It lands in that person's clinical inbox; they accept
// it and then complete it with a note saying what they did. That note is the
// evidence, the way a consult note is for an outside referral.
const INTERNAL = 'internal';
const EXTERNAL = 'external';
const INTERNAL_REFERRAL_TRANSITIONS = Object.freeze({
  ordered: ['accepted', 'completed', 'cancelled'],
  accepted: ['completed', 'cancelled'],
  completed: [],
  cancelled: []
});
const isInternalReferral = (order) => !!order && order.orderType === REFERRAL &&
  ((order.referral || {}).destination === INTERNAL);
const transitionsForReferral = (order) => isInternalReferral(order) ? INTERNAL_REFERRAL_TRANSITIONS : REFERRAL_TRANSITIONS;
const notForInternal = (order, what) => isInternalReferral(order)
  ? { error: `This referral went to ${((order.referral || {}).assignedTo || {}).name || 'a colleague'} inside the team, so there is nothing to ${what}. They accept and complete it from their inbox.`, code: 'ORDER_INTERNAL_REFERRAL', status: 409 }
  : null;

const URGENCIES = Object.freeze(['routine', 'urgent', 'stat']);

// ---- An imaging study's life (owner, 2026-12-03) ------------------------
// Faxed to an imaging centre, the centre books the patient, the report comes
// back. A lab has no appointment; a study does, so it gets 'scheduled'. The
// centre often books by phone before the order is faxed, so 'scheduled' is
// reachable from 'ordered' too.
const IMAGING = 'imaging';
const IMAGING_TRANSITIONS = Object.freeze({
  ordered: ['sent', 'scheduled', 'resulted', 'cancelled'],
  sent: ['scheduled', 'resulted', 'cancelled'],
  scheduled: ['resulted', 'cancelled'],
  resulted: [],
  cancelled: []
});
// The imaging centre on a new order. Optional at ordering: a blank fax means
// the centre is not chosen yet (facilityPending), and nothing can be faxed
// until somebody adds it. A typed fax must be a real one.
const buildImagingDestination = (input) => {
  const i = input || {};
  const src = (i.imaging && typeof i.imaging === 'object') ? i.imaging : i;
  const rawFax = String(src.facilityFax == null ? '' : src.facilityFax).trim();
  const facilityFax = rawFax ? normalizeFax(rawFax) : null;
  if (rawFax && !facilityFax) {
    return { error: 'The imaging centre fax must be a valid 10-digit number, or leave it blank until the centre is chosen', code: 'IMAGING_BAD_FACILITY_FAX' };
  }
  return {
    imaging: {
      facilityName: clean(src.facilityName, 160) || null,
      facilityFax,
      facilityPhone: clean(src.facilityPhone, 40) || null,
      facilityPending: !facilityFax,
      appointmentDate: null,
      appointmentTime: null
    }
  };
};

// ---- How an order is transmitted ----------------------------------------
// The seam for a future e-fax integration. `doximity` is today's answer; the
// others exist because a referral does genuinely sometimes go by portal, by
// phone or handed to the patient, and recording "doximity" for one of those
// would be a false provenance record on a PHI disclosure.
// RingRx is GFC's fax line (owner, 2026-12-03). Doximity stays in the list so
// sends recorded before the switch keep their true channel.
const SEND_CHANNELS = Object.freeze(['ringrx', 'doximity', 'efax', 'portal', 'phone', 'hand']);
const DEFAULT_SEND_CHANNEL = 'ringrx';
// Which channels carry a fax number. Declared here rather than inline in the
// send builder AND again in the form: a portal submission has no fax number and
// inventing one would put a false number on a disclosure record, so the two
// halves must not be able to disagree about which is which.
const FAX_SEND_CHANNELS = Object.freeze(['ringrx', 'doximity', 'efax']);
const SEND_CHANNEL_LABELS = Object.freeze({
  ringrx: 'RingRx fax', doximity: 'Doximity fax', efax: 'e-fax', portal: 'Payer / provider portal',
  phone: 'Read over the phone', hand: 'Handed to the patient'
});

// ---- Fax numbers --------------------------------------------------------
// A MISTYPED FAX NUMBER IS A MISDIRECTED PHI DISCLOSURE, which is why every fax
// field in this session validates rather than trusting the form. Ten digits,
// stored bare; a leading country code 1 is accepted and dropped because people
// type it. Nine or eleven digits is refused — there is no US fax number of
// either length, and guessing which digit was fat-fingered is worse than asking.
const normalizeFax = (raw) => {
  const digits = String(raw == null ? '' : raw).replace(/\D+/g, '');
  const bare = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return /^[2-9]\d{9}$/.test(bare) ? bare : null;
};
const formatFax = (raw) => {
  const n = normalizeFax(raw);
  if (!n) return String(raw == null ? '' : raw).trim() || '';
  return `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}`;
};

// ---- The order reference printed on the requisition ---------------------
// THIS IS HOW AN INBOUND FAX FINDS ITS WAY BACK TO ITS ORDER. Somebody reads it
// off a faxed page, possibly a poor one, and types it in — so the alphabet
// excludes every character that is ambiguous in that situation: no 0/O, no
// 1/I/L, no 2/Z, no 5/S, no 8/B. What is left cannot be misread into another
// valid reference.
const REF_ALPHABET = '34679ACDEFGHJKMNPQRTUVWXY';
const REF_PREFIX = 'GFC-ORD-';
const REF_LENGTH = 6;
const buildOrderReference = (rand) => {
  const pick = typeof rand === 'function' ? rand : Math.random;
  let out = '';
  for (let i = 0; i < REF_LENGTH; i++) out += REF_ALPHABET[Math.floor(pick() * REF_ALPHABET.length) % REF_ALPHABET.length];
  return `${REF_PREFIX}${out}`;
};
// Read a reference out of free text — an inbound fax's typed-in "which order is
// this" field, or an OCR'd line. Case-insensitive, tolerant of a missing or
// doubled separator, because the person typing it is reading a fax.
const parseOrderReference = (raw) => {
  const s = String(raw == null ? '' : raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const m = s.match(/GFCORD([A-Z0-9]{6})/);
  if (!m) return null;
  const body = m[1];
  // A reference that carries a character the alphabet excludes is not one of
  // ours: returning it anyway would match nothing and read as "no such order"
  // when the real answer is "that is not a GFC reference".
  return [...body].every(c => REF_ALPHABET.includes(c)) ? `${REF_PREFIX}${body}` : null;
};

// ---- Shared envelope ----------------------------------------------------
// Referrals and DME share the order envelope — id, client, encounter, ordering
// clinician, diagnoses, priority, status, audit fields — so the board, the
// status machinery, the requisition generator and the overdue sweep all read one
// shape. What differs is the payload, which is where the type-specific rules
// live. Every order still anchors to an encounter and to at least one encounter
// diagnosis, exactly as a lab order does.
const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(new Date(`${v}T12:00:00Z`).getTime());

const normalizeIcd10 = (raw) => {
  // A trailing period ("I10.") is how OpenEMR's code search returns a
  // three-character code; drop it, as clinicalRepository.normalizeIcd10 does.
  let s = String(raw || '').trim().toUpperCase().replace(/\s+/g, '').replace(/\.+$/, '');
  if (!s) return null;
  if (/^[A-Z][0-9][0-9A-Z][0-9A-Z]{1,4}$/.test(s)) s = `${s.slice(0, 3)}.${s.slice(3)}`;
  return /^[A-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$/.test(s) ? s : null;
};

const actorRecord = (actor) => ({
  id: (actor && actor.id) || null,
  name: (actor && actor.name) || null,
  licenseLevel: (actor && actor.licenseLevel) || null,
  npi: /^\d{10}$/.test(String((actor && actor.npi) || '').replace(/\D/g, '')) ? String(actor.npi).replace(/\D/g, '') : null,
  openEmrProviderId: actor && actor.openEmrProviderId ? String(actor.openEmrProviderId) : null
});

const buildEnvelope = ({ id, clientId, puuid, encounterUuid, orderType, input, actor, encounterDiagnoses, at, reference }) => {
  const i = input || {};
  const dxKnown = new Set((encounterDiagnoses || []).map(d => d && d.code).filter(Boolean));
  const diagnosisCodes = Array.from(new Set(
    (Array.isArray(i.diagnosisCodes) ? i.diagnosisCodes : []).map(normalizeIcd10).filter(Boolean)
  ));
  if (!diagnosisCodes.length) {
    return { error: 'Link the order to at least one encounter diagnosis', code: 'ORDER_NO_DIAGNOSIS' };
  }
  const unknown = diagnosisCodes.filter(c => !dxKnown.has(c));
  if (unknown.length) {
    return { error: `${unknown.join(', ')} is not a diagnosis on this encounter — add it to the encounter first`, code: 'ORDER_DX_UNKNOWN' };
  }
  const now = at || new Date().toISOString();
  const priority = URGENCIES.includes(i.priority) ? i.priority : 'routine';
  return {
    envelope: {
      id, clientId, puuid, encounterUuid: String(encounterUuid),
      orderType,
      orderReference: reference || buildOrderReference(),
      // Kept so every consumer that reads `tests` on an order keeps working.
      // A referral's "test" is the specialty; a DME order's is the item. The
      // requisition prints the payload, not this — but the board, the audit row
      // and the OpenEMR procedure_order copy all read `tests`, and giving them
      // an empty array would make a referral look like an order for nothing.
      tests: [],
      priority,
      diagnosisCodes,
      notes: clean(i.notes, 2000),
      orderingClinician: actorRecord(actor),
      status: 'ordered',
      statusHistory: [{ status: 'ordered', at: now, by: actorRecord(actor), note: null }],
      sends: [],
      transmission: 'manual',
      createdAt: now,
      updatedAt: now
    }
  };
};

// ---- Referral -----------------------------------------------------------
// The clinical summary is REQUIRED and is described on the form as the question
// you want answered, because a referral with no question is a referral the
// specialist has to phone about.
const REFERRAL_ATTACHMENT_KINDS = Object.freeze(['encounter_note', 'result']);
// `destination` is chosen on the form. `assignee` (internal) and `provider`
// (a saved outside provider) are RESOLVED BY THE SERVER from ids and passed in:
// the builder never trusts a name, role or fax typed for somebody else.
const referralDestinationOf = (input) => String((input || {}).destination || EXTERNAL) === INTERNAL ? INTERNAL : EXTERNAL;
const buildReferral = ({ id, clientId, puuid, encounterUuid, input, actor, encounterDiagnoses, at, reference, assignee, provider }) => {
  const env = buildEnvelope({ id, clientId, puuid, encounterUuid, orderType: REFERRAL, input, actor, encounterDiagnoses, at, reference });
  if (env.error) return env;
  const i = input || {};
  const destination = referralDestinationOf(i);
  const reason = clean(i.reason, 1000);
  if (destination === INTERNAL) return buildInternalReferral({ env, i, reason, assignee, actor });
  const specialty = clean(i.specialty, 120) || clean(provider && provider.specialty, 120);
  if (!specialty) return { error: 'A specialty is required', code: 'REFERRAL_NO_SPECIALTY' };
  if (!reason) return { error: 'A reason for referral is required', code: 'REFERRAL_NO_REASON' };
  const clinicalSummary = clean(i.clinicalSummary, 4000);
  if (!clinicalSummary) {
    return { error: 'A clinical summary is required — it is the question you want the specialist to answer', code: 'REFERRAL_NO_SUMMARY' };
  }
  // THE AGENCY IS OFTEN NOT KNOWN WHEN THE ORDER IS PLACED (home health above
  // all: the patient's plan picks one, or the office calls around). An explicit
  // `agencyPending` lets the referral be recorded with NO fax yet. It is a flag
  // the clinician sets on purpose, never a blank that slips through: a fax typed
  // wrongly is still refused, and a referral with neither a fax nor the flag is
  // refused exactly as before. Nothing can be faxed while it is pending
  // (applySend, the requisition) and the office fills it in with
  // applyDestinationEdit, which clears the flag when a valid fax arrives.
  // A SAVED PROVIDER fills only what the form left blank. What the clinician
  // typed for this referral wins, and it changes this referral only: the saved
  // entry is edited on its own, deliberately (referralDirectory).
  const saved = (provider && typeof provider === 'object') ? provider : null;
  const pick = (typed, fromSaved) => {
    const t = String(typed == null ? '' : typed).trim();
    return t || String(fromSaved == null ? '' : fromSaved).trim();
  };
  const rawFax = pick(i.receivingFax, saved && saved.fax);
  const receivingFax = normalizeFax(rawFax);
  const agencyPending = !!i.agencyPending && !rawFax;
  if (!receivingFax && !agencyPending) {
    return { error: 'A valid 10-digit receiving fax number is required — this is the number the requisition is faxed to. If the agency is not confirmed yet, tick "Agency not confirmed yet" instead.', code: 'REFERRAL_BAD_FAX' };
  }
  // PRIOR AUTHORIZATION. Medicare Advantage plans frequently require one and
  // it is the single most commonly forgotten step in a referral, so it is a
  // flag on the record rather than a line in the summary: a flag can be
  // reported on, chased and printed prominently.
  const priorAuthRequired = !!i.priorAuthRequired;
  const priorAuthNumber = clean(i.priorAuthNumber, 60) || null;
  const attachments = (Array.isArray(i.attachments) ? i.attachments : [])
    .map(a => (a && typeof a === 'object') ? a : null)
    .filter(a => a && REFERRAL_ATTACHMENT_KINDS.includes(String(a.kind)) && clean(a.id, 120))
    .map(a => ({ kind: String(a.kind), id: clean(a.id, 120), label: clean(a.label, 160) || null }))
    .slice(0, 12);
  return {
    order: {
      ...env.envelope,
      tests: [specialty],
      referral: {
        destination: EXTERNAL,
        referralProviderId: saved && saved.id ? String(saved.id) : null,
        specialty,
        receivingPractice: clean(pick(i.receivingPractice, saved && saved.practice), 160) || null,
        receivingProvider: clean(pick(i.receivingProvider, saved && saved.name), 160) || null,
        receivingFax: receivingFax || null,
        agencyPending,
        receivingPhone: clean(pick(i.receivingPhone, saved && saved.phone), 40) || null,
        reason,
        urgency: URGENCIES.includes(i.urgency) ? i.urgency : env.envelope.priority,
        clinicalSummary,
        attachments,
        priorAuthRequired,
        priorAuthNumber,
        appointmentDate: null
      }
    }
  };
};

// The person a patient is referred to inside GFC. The SERVER resolves them from
// an id against the user list and confirms they are a referral target; this only
// shapes what the order carries about them.
const assigneeRecord = (u) => ({
  id: String(u.id),
  name: clean(u.name, 160) || null,
  clinicalRole: u.clinicalRole || null,
  roleLabel: clean(u.roleLabel, 80) || null
});
const buildInternalReferral = ({ env, i, reason, assignee, actor }) => {
  if (!assignee || !assignee.id) {
    return { error: 'Choose who on the team this referral is for', code: 'REFERRAL_NO_ASSIGNEE' };
  }
  if (actor && actor.id && String(actor.id) === String(assignee.id)) {
    return { error: 'You cannot refer a patient to yourself', code: 'REFERRAL_SELF' };
  }
  if (!reason) return { error: 'A reason for referral is required', code: 'REFERRAL_NO_REASON' };
  const clinicalSummary = clean(i.clinicalSummary, 4000);
  if (!clinicalSummary) {
    return { error: 'Say what you need from them — it is the question you want answered', code: 'REFERRAL_NO_SUMMARY' };
  }
  const who = assigneeRecord(assignee);
  // What it is "for" reads as the colleague's discipline when the form gives
  // none (Social work, Counseling), so the order list still says something.
  const specialty = clean(i.specialty, 120) || who.roleLabel || 'Care team';
  return {
    order: {
      ...env.envelope,
      tests: [specialty],
      transmission: 'internal',
      referral: {
        destination: INTERNAL,
        assignedTo: who,
        specialty,
        reason,
        urgency: URGENCIES.includes(i.urgency) ? i.urgency : env.envelope.priority,
        clinicalSummary,
        attachments: [],
        // Nothing leaves the building, so none of the outside-referral fields
        // apply. They are null rather than absent so every reader sees one shape.
        receivingPractice: null, receivingProvider: null, receivingFax: null,
        receivingPhone: null, agencyPending: false,
        priorAuthRequired: false, priorAuthNumber: null, appointmentDate: null,
        acceptedAt: null, acceptedBy: null,
        completedAt: null, completedBy: null, completionNote: null
      }
    }
  };
};

const actorStamp = (actor) => ({ id: (actor && actor.id) || null, name: (actor && actor.name) || null });
// Only the person it was referred to accepts or completes it. Anybody else who
// should stop it cancels it (with a reason) instead.
const internalOwnerCheck = (order, actor) => {
  if (!order) return { error: 'Order not found', code: 'ORDER_NOT_FOUND', status: 404 };
  if (!isInternalReferral(order)) {
    return { error: 'Only a referral to someone on the team is accepted or completed this way', code: 'ORDER_NOT_INTERNAL_REFERRAL', status: 400 };
  }
  const to = (order.referral || {}).assignedTo || {};
  if (!actor || String(actor.id) !== String(to.id)) {
    return { error: `This referral is for ${to.name || 'someone else'}. Only they can accept or complete it.`, code: 'REFERRAL_NOT_YOURS', status: 403 };
  }
  return null;
};
const applyInternalAccept = ({ order, actor, at }) => {
  const refused = internalOwnerCheck(order, actor);
  if (refused) return refused;
  if (!(INTERNAL_REFERRAL_TRANSITIONS[order.status] || []).includes('accepted')) {
    return { error: `A referral that is "${order.status}" cannot be accepted.`, code: 'ORDER_BAD_TRANSITION', status: 409 };
  }
  const now = at || new Date().toISOString();
  return {
    order: {
      ...order, status: 'accepted',
      referral: { ...(order.referral || {}), acceptedAt: now, acceptedBy: actorStamp(actor) },
      statusHistory: [...(order.statusHistory || []), { status: 'accepted', at: now, by: actorStamp(actor), note: null }],
      updatedAt: now
    }
  };
};
const INTERNAL_COMPLETION_NOTE_MAX = 4000;
const applyInternalComplete = ({ order, actor, note, at }) => {
  const refused = internalOwnerCheck(order, actor);
  if (refused) return refused;
  if (!(INTERNAL_REFERRAL_TRANSITIONS[order.status] || []).includes('completed')) {
    return { error: `A referral that is "${order.status}" cannot be completed.`, code: 'ORDER_BAD_TRANSITION', status: 409 };
  }
  // "Done" with nothing said is a record that somebody clicked, not that the
  // patient was seen. The note is what the referring clinician reads.
  const text = clean(note, INTERNAL_COMPLETION_NOTE_MAX);
  if (!text) return { error: 'Say what you did — the referring clinician reads this', code: 'REFERRAL_COMPLETE_NO_NOTE', status: 400 };
  const now = at || new Date().toISOString();
  return {
    order: {
      ...order, status: 'completed',
      referral: {
        ...(order.referral || {}),
        acceptedAt: (order.referral || {}).acceptedAt || now,
        acceptedBy: (order.referral || {}).acceptedBy || actorStamp(actor),
        completedAt: now, completedBy: actorStamp(actor), completionNote: text
      },
      statusHistory: [...(order.statusHistory || []), { status: 'completed', at: now, by: actorStamp(actor), note: 'Completed by the colleague it was referred to' }],
      updatedAt: now
    }
  };
};

// The email to the colleague a patient was referred to. It takes NO arguments,
// which is the strongest guarantee available that it carries no patient: a
// builder that cannot be handed a name cannot leak one. The inbox has the rest.
const buildInternalReferralNotice = () => ({
  subject: 'A patient has been referred to you',
  heading: 'A new referral is waiting',
  body: 'A colleague has referred a patient to you. It is waiting in your clinical inbox, where you can accept it and complete it. This message deliberately carries no patient or clinical detail.',
  ctaLabel: 'Open Your Inbox'
});

// THE CARE TEAM FOLLOWS THE REFERRAL (owner, 2026-10-12). Somebody a patient is
// referred to joins that patient's care team, so they can message about them and
// are reached by escalations. A case manager fills the case manager slot when it
// is empty; when someone else already holds it they join as a SUPPORTING case
// manager rather than replacing them. Anyone else joins the clinician list.
// Pure: returns the new care team and what changed, writes nothing.
const isOnCareTeam = (careTeam, userId) => {
  const ct = (careTeam && typeof careTeam === 'object') ? careTeam : {};
  const id = String(userId || '');
  if (!id) return false;
  const inList = (v) => Array.isArray(v) && v.map(String).includes(id);
  return inList(ct.assignedFNPs) || inList(ct.supportingCaseManagers) || inList(ct.careCoordinators) ||
    [ct.assignedCaseManager, ct.primaryCaregiver, ct.backupCaregiver].map(x => String(x || '')).includes(id);
};
const careTeamWithAssignee = (careTeam, assignee) => {
  const ct = (careTeam && typeof careTeam === 'object') ? { ...careTeam } : {};
  const id = assignee && assignee.id ? String(assignee.id) : '';
  if (!id || isOnCareTeam(ct, id)) return { careTeam: ct, added: false, slot: null };
  if (assignee.role === 'caseManager') {
    if (!ct.assignedCaseManager) return { careTeam: { ...ct, assignedCaseManager: id }, added: true, slot: 'case_manager' };
    return {
      careTeam: { ...ct, supportingCaseManagers: [...(Array.isArray(ct.supportingCaseManagers) ? ct.supportingCaseManagers : []), id] },
      added: true, slot: 'supporting_case_manager'
    };
  }
  return {
    careTeam: { ...ct, assignedFNPs: [...(Array.isArray(ct.assignedFNPs) ? ct.assignedFNPs : []), id] },
    added: true, slot: 'clinician'
  };
};

// ---- DME: CMS's Standard Written Order ----------------------------------
// The SWO's six required elements (CMS Pub. 100-08 / 42 CFR 410.38) are
// SERVER-ENFORCED before the order can be finalized, one refusal each, because
// a supplier holding an SWO missing any of them cannot bill — and the order
// having looked complete on our screen is not a defence.
//
//   1. beneficiary name or MBI          4. quantity to be dispensed
//   2. order date                       5. treating practitioner name or NPI
//   3. general description of the item  6. treating practitioner signature
//
// Elements 1, 2, 5 and 6 come from the record rather than from the form: the
// patient is the patient, the date is the order date, the practitioner is the
// ordering clinician, and the signature is the electronic signature statement
// the requisition prints. So they are validated against what we HAVE, and the
// refusal names which one is missing rather than asking for it twice.
const SWO_ELEMENTS = Object.freeze([
  { key: 'beneficiary', label: 'Beneficiary name or MBI', code: 'DME_SWO_NO_BENEFICIARY' },
  { key: 'orderDate', label: 'Order date', code: 'DME_SWO_NO_ORDER_DATE' },
  { key: 'itemDescription', label: 'General description of the item', code: 'DME_SWO_NO_ITEM' },
  { key: 'quantity', label: 'Quantity to be dispensed', code: 'DME_SWO_NO_QUANTITY' },
  { key: 'practitioner', label: 'Treating practitioner name or NPI', code: 'DME_SWO_NO_PRACTITIONER' },
  { key: 'signature', label: 'Treating practitioner signature', code: 'DME_SWO_NO_SIGNATURE' }
]);

// A face-to-face encounter supporting a DME order must fall within the SIX
// MONTHS BEFORE the order date. Measured in calendar months rather than 180
// days, because that is how the rule reads and a February order would otherwise
// be judged by a different window than an August one.
const F2F_MONTHS = 6;
const f2fWindowStart = (orderDate) => {
  const d = new Date(`${orderDate}T12:00:00Z`);
  const out = new Date(d.getTime());
  out.setUTCMonth(out.getUTCMonth() - F2F_MONTHS);
  return out.toISOString().slice(0, 10);
};

const buildDmeOrder = ({ id, clientId, puuid, encounterUuid, input, actor, encounterDiagnoses, client, at, reference }) => {
  const env = buildEnvelope({ id, clientId, puuid, encounterUuid, orderType: DME, input, actor, encounterDiagnoses, at, reference });
  if (env.error) return env;
  const i = input || {};
  const intake = (client && client.intake) || {};

  // ── SWO element 3 ──
  const itemDescription = clean(i.itemDescription, 400);
  if (!itemDescription) {
    return { error: 'A general description of the item is required (narrative, HCPCS code, or brand and model) — SWO element 3', code: 'DME_SWO_NO_ITEM' };
  }
  // ── SWO element 4 ──
  const quantity = parseInt(i.quantity, 10);
  if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 999) {
    return { error: 'A quantity to be dispensed is required and must be a whole number greater than 0 — SWO element 4', code: 'DME_SWO_NO_QUANTITY' };
  }
  // ── SWO element 2 ──
  const orderDate = isYmd(i.orderDate) ? String(i.orderDate) : (at || new Date().toISOString()).slice(0, 10);
  if (!isYmd(orderDate)) {
    return { error: 'An order date is required — SWO element 2', code: 'DME_SWO_NO_ORDER_DATE' };
  }
  // ── SWO element 1: from the RECORD, not the form ──
  const beneficiaryName = clean(client && client.name, 160) ||
    [clean(intake.firstName, 80), clean(intake.lastName, 80)].filter(Boolean).join(' ');
  // Only a number in the MBI format is read off the record as the MBI; a plan
  // member ID is not one (insuranceEligibility.patientIdentifiers).
  const mbi = clean(i.mbi || insuranceEligibility.patientIdentifiers(client).mbi, 40) || null;
  if (!beneficiaryName && !mbi) {
    return { error: 'The beneficiary has neither a name nor an MBI on file — SWO element 1. Fill in the client record first.', code: 'DME_SWO_NO_BENEFICIARY' };
  }
  // ── SWO element 5: the treating practitioner ──
  const practitioner = env.envelope.orderingClinician;
  if (!practitioner.name && !practitioner.npi) {
    return { error: 'The treating practitioner has neither a name nor an NPI on file — SWO element 5', code: 'DME_SWO_NO_PRACTITIONER' };
  }
  // ── SWO element 6: the signature. An NPI is what makes the electronic
  // signature statement a signature a supplier can act on, so an ordering
  // clinician with no NPI is refused HERE rather than at PDF time — refusing at
  // PDF time would mean a finalized DME order that can never be sent.
  if (!practitioner.npi) {
    return { error: `${practitioner.name || 'This clinician'} has no NPI on file, so the requisition cannot carry the treating practitioner's signature — SWO element 6. An admin sets it on the user record.`, code: 'DME_SWO_NO_SIGNATURE' };
  }

  const supplierFax = normalizeFax(i.supplierFax);
  if (!supplierFax) {
    return { error: 'A valid 10-digit supplier fax number is required — this is the number the written order is faxed to', code: 'DME_BAD_SUPPLIER_FAX' };
  }
  const supplierName = clean(i.supplierName, 160);
  if (!supplierName) return { error: 'A supplier name is required', code: 'DME_NO_SUPPLIER' };
  const lengthOfNeed = clean(i.lengthOfNeed, 80);
  if (!lengthOfNeed) {
    return { error: 'A length of need is required (for example "99 months" for permanent need)', code: 'DME_NO_LENGTH_OF_NEED' };
  }

  // THE TWO FLAGS ARE THE PROVIDER'S, AND CMS'S REQUIRED LIST IS NOT IN CODE.
  // That list changes, and a stale copy of it in a source file would either
  // block a legitimate order or wave through one that needed a written order
  // before delivery. The provider sets the flags; the UI links to the current
  // list.
  const requiresF2F = !!i.requiresF2F;
  let faceToFaceDate = null;
  if (requiresF2F) {
    faceToFaceDate = isYmd(i.faceToFaceDate) ? String(i.faceToFaceDate) : null;
    if (!faceToFaceDate) {
      return { error: 'This item requires a face-to-face encounter, so a face-to-face date is required', code: 'DME_NO_F2F_DATE' };
    }
    const start = f2fWindowStart(orderDate);
    if (faceToFaceDate < start || faceToFaceDate > orderDate) {
      return {
        error: `The face-to-face encounter of ${faceToFaceDate} is outside the six months before the order date (${start} to ${orderDate}). A new face-to-face encounter is needed.`,
        code: 'DME_F2F_OUT_OF_WINDOW', windowStart: start, windowEnd: orderDate
      };
    }
  }

  return {
    order: {
      ...env.envelope,
      tests: [itemDescription],
      dme: {
        // The six SWO elements, stored as the order carries them so a later
        // reader does not have to re-derive which rule each value satisfied.
        beneficiaryName: beneficiaryName || null,
        mbi,
        orderDate,
        itemDescription,
        hcpcsCode: clean(i.hcpcsCode, 20).toUpperCase() || null,
        quantity,
        practitionerName: practitioner.name,
        practitionerNpi: practitioner.npi,
        // The signature itself is the electronic signature statement the
        // requisition prints; this records that the element is satisfied and
        // by whom, which is what a supplier audit asks.
        signatureMethod: 'electronic',
        supplierName,
        supplierFax,
        supplierPhone: clean(i.supplierPhone, 40) || null,
        lengthOfNeed,
        requiresF2F,
        faceToFaceDate,
        // Link the face-to-face to the encounter it came from when one exists,
        // so the supporting documentation is findable rather than asserted.
        faceToFaceEncounterUuid: requiresF2F ? (clean(i.faceToFaceEncounterUuid, 80) || String(encounterUuid)) : null,
        requiresWOPD: !!i.requiresWOPD
      }
    }
  };
};

// What is missing, for a screen that wants to show the checklist rather than
// discover the refusals one at a time. The ROUTE is the control; this is so the
// form can be honest before the click.
const swoGaps = (order) => {
  const d = (order && order.dme) || {};
  const have = {
    beneficiary: !!(d.beneficiaryName || d.mbi),
    orderDate: !!d.orderDate,
    itemDescription: !!d.itemDescription,
    quantity: Number.isInteger(d.quantity) && d.quantity > 0,
    practitioner: !!(d.practitionerName || d.practitionerNpi),
    signature: !!d.practitionerNpi
  };
  return SWO_ELEMENTS.filter(e => !have[e.key]).map(e => ({ element: e.key, label: e.label, code: e.code }));
};

// ---- 42 CFR 424.507: the ordering practitioner's Medicare enrolment -----
//
// When the practitioner who ORDERED a clinical lab test, imaging study or
// DMEPOS item is not enrolled in Medicare in approved status, the LAB's, the
// IMAGING CENTRE's or the SUPPLIER's claim is denied. That is not GFC's claim,
// which is exactly why it is easy to forget — and why it is GFC's problem: the
// supplier calls the patient, or writes the order off, and the patient does not
// get the equipment.
//
// WARN AND RECORD, DO NOT HARD-BLOCK. Commercial patients exist, urgent care
// exists, and a clinician who is mid-enrolment still has to be able to order a
// test for someone who needs one today. What is not acceptable is it happening
// silently, so the acknowledgment carries a reason and lands on the order.
//
// 'opted_out' passes deliberately: an opted-out practitioner is outside
// Medicare by choice and the patient is in a private contract, which is a
// different arrangement rather than a missing enrolment.
const ENROLLMENT_STATUSES = Object.freeze(['approved', 'pending', 'none', 'opted_out']);
const ENROLLMENT_LABELS = Object.freeze({
  approved: 'Enrolled — approved',
  pending: 'Enrolment pending',
  none: 'Not enrolled',
  opted_out: 'Opted out of Medicare'
});
const ENROLLMENT_OK = Object.freeze(['approved', 'opted_out']);
// The order types 424.507 reaches. REFERRALS ARE DELIBERATELY ABSENT: a
// referral to a specialist is not an ordered service under 424.507, and warning
// on it would train clinicians to click past the warning that matters.
const ENROLLMENT_GATED_TYPES = Object.freeze(['lab', 'imaging', DME]);

const normalizeMedicareEnrollment = (raw) => {
  const v = (raw && typeof raw === 'object') ? raw : {};
  const status = ENROLLMENT_STATUSES.includes(String(v.status || '')) ? String(v.status) : null;
  return {
    status,
    effectiveDate: isYmd(v.effectiveDate) ? String(v.effectiveDate) : null,
    verifiedAt: v.verifiedAt ? String(v.verifiedAt).slice(0, 40) : null,
    verifiedBy: clean(v.verifiedBy, 120) || null
  };
};

// Is this patient a Medicare patient? Asked of the ONE payer vocabulary
// (insuranceEligibility.js), which reads every stored shape, 'medicare_b'
// included. UNKNOWN IS NOT MEDICARE: warning every patient whose payer we
// cannot read would make the warning meaningless. This is the PATIENT's payer;
// the ordering clinician's own Medicare enrollment is a different fact,
// checked below.
const isMedicarePatient = (client) => insuranceEligibility.isMedicare(client);

const checkOrderingEnrollment = ({ orderType, client, orderingUser, acknowledgment }) => {
  if (!ENROLLMENT_GATED_TYPES.includes(String(orderType))) return { required: false, ok: true };
  if (!isMedicarePatient(client)) return { required: false, ok: true };
  const enrollment = normalizeMedicareEnrollment(orderingUser && orderingUser.medicareEnrollment);
  if (enrollment.status && ENROLLMENT_OK.includes(enrollment.status)) {
    return { required: true, ok: true, enrollment };
  }
  const who = (orderingUser && orderingUser.name) || 'The ordering clinician';
  const state = enrollment.status ? ENROLLMENT_LABELS[enrollment.status] : 'not recorded';
  const message = `${who} is ${state} in Medicare. Under 42 CFR 424.507 the ${orderType === DME ? "supplier's" : "performing facility's"} claim for this ${orderType} order will be denied because the ordering practitioner is not enrolled in approved status. Acknowledge and give a reason to place it anyway.`;
  const ack = (acknowledgment && typeof acknowledgment === 'object') ? acknowledgment : {};
  const reason = clean(ack.reason, 500);
  if (!ack.acknowledged || !reason) {
    return {
      required: true, ok: false, enrollment,
      error: message, code: 'ORDERING_PROVIDER_NOT_ENROLLED',
      needsReason: true
    };
  }
  return {
    required: true, ok: true, enrollment,
    // Recorded on the order. A warning acknowledged and not recorded is a
    // warning nobody can find afterwards, which is the same as no warning.
    acknowledgment: {
      acknowledged: true, reason,
      enrollmentStatus: enrollment.status || 'unrecorded',
      orderingClinicianId: (orderingUser && orderingUser.id) || null,
      orderingClinicianName: (orderingUser && orderingUser.name) || null
    }
  };
};

// ---- Recording the send -------------------------------------------------
// 'sent' IS NO LONGER REACHABLE FROM THE GENERIC STATUS ROUTE. A bare click
// that moved an order to "sent" recorded that somebody believed it had gone —
// not where it went, not to what number, and not on what channel. When the
// recipient is a fax number, that provenance IS the disclosure record.
//
// An order can be re-sent, and each send is its own row rather than an
// overwrite: a referral faxed to the wrong number and then to the right one is
// two disclosures, and only one of them is the one we meant.
const buildSendRecord = ({ input, actor, order, at }) => {
  const i = input || {};
  const channel = SEND_CHANNELS.includes(String(i.channel || '')) ? String(i.channel) : DEFAULT_SEND_CHANNEL;
  const recipientName = clean(i.recipientName, 160) || defaultRecipientName(order);
  if (!recipientName) return { error: 'Who it was sent to is required', code: 'SEND_NO_RECIPIENT' };
  // A fax number is required for the fax channels and meaningless for the
  // others — a portal submission has no fax number, and inventing one would put
  // a false number on a disclosure record.
  let recipientFax = null;
  if (FAX_SEND_CHANNELS.includes(channel)) {
    recipientFax = normalizeFax(i.recipientFax || defaultRecipientFax(order));
    if (!recipientFax) {
      return { error: 'A valid 10-digit fax number is required to record a fax send', code: 'SEND_BAD_FAX' };
    }
  }
  const now = at || new Date().toISOString();
  return {
    send: {
      channel,
      channelLabel: SEND_CHANNEL_LABELS[channel],
      recipientName,
      recipientFax,
      note: clean(i.note, 500) || null,
      sentAt: now,
      sentBy: { id: (actor && actor.id) || null, name: (actor && actor.name) || null },
      // Which requisition was actually sent. A re-generated requisition after an
      // edit is a different document, so the send names the one in hand.
      requisitionGeneratedAt: (order && order.requisitionGeneratedAt) || null
    }
  };
};
const defaultRecipientName = (order) => {
  if (!order) return '';
  if (order.orderType === REFERRAL) {
    const r = order.referral || {};
    return r.receivingPractice || r.receivingProvider || r.specialty || '';
  }
  if (order.orderType === DME) return (order.dme || {}).supplierName || '';
  if (order.orderType === IMAGING) return (order.imaging || {}).facilityName || '';
  return '';
};
const defaultRecipientFax = (order) => {
  if (!order) return '';
  if (order.orderType === REFERRAL) return (order.referral || {}).receivingFax || '';
  if (order.orderType === DME) return (order.dme || {}).supplierFax || '';
  if (order.orderType === IMAGING) return (order.imaging || {}).facilityFax || '';
  return '';
};

// Applying a send: the status moves to 'sent' and the send row is appended.
// A cancelled or completed order is refused — "sent" after the fact is not a
// correction, it is a different event, and a resend of a live order is the
// thing this supports.
// An order recorded before the place it goes was known: a referral before the
// agency is confirmed, or an imaging order before the imaging centre is chosen
// (owner, 2026-12-03). Nothing can be faxed while it is pending.
const isAgencyPending = (order) => {
  if (!order) return false;
  if (order.orderType === REFERRAL) return !!(order.referral || {}).agencyPending && !(order.referral || {}).receivingFax;
  if (order.orderType === IMAGING) return !!(order.imaging || {}).facilityPending && !(order.imaging || {}).facilityFax;
  return false;
};
const SENDABLE_STATUSES = Object.freeze(['ordered', 'sent', 'scheduled']);
const applySend = ({ order, input, actor, at }) => {
  if (!order) return { error: 'Order not found', code: 'ORDER_NOT_FOUND', status: 404 };
  const internal = notForInternal(order, 'fax');
  if (internal) return internal;
  // A lab drawn in-house can be faxed to its lab after the draw; it stays collected.
  const labCollected = order.orderType === 'lab' && order.status === 'collected';
  if (!SENDABLE_STATUSES.includes(String(order.status)) && !labCollected) {
    return { error: `An order that is "${order.status}" cannot be recorded as faxed.`, code: 'ORDER_NOT_SENDABLE', status: 409 };
  }
  if (isAgencyPending(order) && FAX_SEND_CHANNELS.includes(String((input || {}).channel || DEFAULT_SEND_CHANNEL))) {
    return {
      error: order.orderType === IMAGING
        ? 'No imaging centre is chosen yet, so there is no fax number to send to. Add the centre and its fax first.'
        : 'The receiving agency is not confirmed yet, so there is no fax number to send to. Use Update destination to add the agency and fax first.',
      code: 'ORDER_AGENCY_PENDING', status: 409
    };
  }
  const built = buildSendRecord({ input, actor, order, at });
  if (built.error) return { ...built, status: 400 };
  const now = at || new Date().toISOString();
  const resend = (order.sends || []).length > 0;
  // A re-send of an order already SCHEDULED keeps the appointment: the centre
  // asked for the order again, it did not un-book the visit.
  const status = order.status === 'scheduled' ? 'scheduled' : (labCollected ? 'collected' : 'sent');
  return {
    order: {
      ...order,
      status,
      sends: [...(order.sends || []), built.send],
      lastSentAt: built.send.sentAt,
      // A send recorded after a destination change is the re-send that change
      // was waiting for.
      resendNeeded: false,
      statusHistory: [...(order.statusHistory || []), {
        status, at: now, by: { id: (actor && actor.id) || null, name: (actor && actor.name) || null },
        note: `${resend ? 'Re-sent' : 'Sent'} by ${built.send.channelLabel} to ${built.send.recipientName}${built.send.recipientFax ? ` at ${formatFax(built.send.recipientFax)}` : ''}`
      }],
      updatedAt: now
    },
    send: built.send,
    resend
  };
};

// ---- Sent BY the app through RingRx ----------------------------------------
// A send the app made itself carries the RingRx message id on its send row, so
// the record of the disclosure and the fax that carried it are one row. The
// status is stored exactly as RingRx wrote it: what "delivered" looks like on
// GFC's account is confirmed by a test fax, not assumed here.
const RINGRX_STATUS_MAX_HISTORY = 10;
const withRingRxDelivery = ({ order, delivery, at }) => {
  const sends = [...((order && order.sends) || [])];
  if (!sends.length) return order;
  const i = sends.length - 1;
  const d = delivery || {};
  sends[i] = {
    ...sends[i],
    sentByApp: true,
    ringrx: {
      messageId: d.messageId || null,
      status: d.status || null,
      retry: d.retry || null,
      history: Array.isArray(d.history) ? d.history.slice(-RINGRX_STATUS_MAX_HISTORY) : null,
      submittedAt: at || sends[i].sentAt,
      checkedAt: null
    }
  };
  return { ...order, sends };
};
// The newest send the app made through RingRx, or -1.
const latestRingRxSendIndex = (order) => {
  const sends = (order && order.sends) || [];
  for (let i = sends.length - 1; i >= 0; i--) if (sends[i] && sends[i].ringrx) return i;
  return -1;
};
const applyRingRxStatus = ({ order, index, reading, at }) => {
  const sends = [...((order && order.sends) || [])];
  if (index < 0 || !sends[index] || !sends[index].ringrx) return { error: 'This order has no fax the app sent through RingRx.', code: 'RINGRX_NO_APP_SEND', status: 404 };
  const r = reading || {};
  sends[index] = {
    ...sends[index],
    ringrx: {
      ...sends[index].ringrx,
      status: r.status || sends[index].ringrx.status || null,
      retry: r.retry || null,
      history: Array.isArray(r.history) ? r.history.slice(-RINGRX_STATUS_MAX_HISTORY) : sends[index].ringrx.history,
      checkedAt: at || new Date().toISOString()
    }
  };
  return { order: { ...order, sends }, send: sends[index] };
};

// A referral's appointment date, recorded when the specialist's office calls
// back. This is the state a lab order has no equivalent of, and the reason a
// referral has its own transitions.
// An imaging study is scheduled too (owner, 2026-12-03): the imaging centre
// books the patient, and until that date is on the order nobody can tell a
// study waiting for its appointment from one nobody called about.
const SCHEDULABLE = Object.freeze({ [REFERRAL]: 'referral', imaging: 'imaging' });
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const applyScheduled = ({ order, appointmentDate, appointmentTime, actor, at }) => {
  if (!order) return { error: 'Order not found', code: 'ORDER_NOT_FOUND', status: 404 };
  const bucket = SCHEDULABLE[String(order.orderType)];
  if (!bucket) {
    return { error: 'Only a referral or an imaging study is scheduled', code: 'ORDER_NOT_SCHEDULABLE', status: 400 };
  }
  const internal = notForInternal(order, 'schedule with an outside office');
  if (internal) return internal;
  const transitions = order.orderType === REFERRAL ? REFERRAL_TRANSITIONS : IMAGING_TRANSITIONS;
  // Rescheduling a scheduled order is allowed: the office moved the appointment.
  if (order.status !== 'scheduled' && !(transitions[order.status] || []).includes('scheduled')) {
    return { error: `${order.orderType === REFERRAL ? 'A referral' : 'An imaging order'} that is "${order.status}" cannot be marked scheduled.`, code: 'ORDER_BAD_TRANSITION', status: 409 };
  }
  if (!isYmd(appointmentDate)) {
    return { error: 'An appointment date (YYYY-MM-DD) is required', code: 'REFERRAL_NO_APPOINTMENT_DATE', status: 400 };
  }
  const time = appointmentTime == null || appointmentTime === '' ? null : String(appointmentTime).slice(0, 5);
  if (time !== null && !HM_RE.test(time)) {
    return { error: 'The appointment time must be a time of day (HH:MM).', code: 'ORDER_BAD_APPOINTMENT_TIME', status: 400 };
  }
  const now = at || new Date().toISOString();
  const rescheduled = order.status === 'scheduled';
  return {
    order: {
      ...order, status: 'scheduled',
      [bucket]: { ...(order[bucket] || {}), appointmentDate: String(appointmentDate), appointmentTime: time },
      statusHistory: [...(order.statusHistory || []), {
        status: 'scheduled', at: now, by: { id: (actor && actor.id) || null, name: (actor && actor.name) || null },
        note: `${rescheduled ? 'Rescheduled to' : 'Appointment'} ${appointmentDate}${time ? ` ${time}` : ''}`
      }],
      updatedAt: now
    }
  };
};
const applyReferralScheduled = applyScheduled;

// ---- Updating where an order goes ---------------------------------------
// THE AGENCY IS OFTEN CONFIRMED AFTER THE ORDER IS PLACED. A referral or a
// written order is created by the clinician; who actually receives it is settled
// by whoever calls around, which is the office or social work. Before this, the
// destination was fixed at creation and the only correction was to cancel and
// re-enter the whole order.
//
// THE EDIT REACHES DESTINATION FIELDS AND NOTHING ELSE, and that list is the
// control: it is what lets a case manager, who is read-only everywhere else,
// hold this one door. The clinical content — diagnoses, reason, clinical summary,
// item, quantity, the ordering clinician — is not on it, and a body that names
// one is REFUSED BY NAME rather than having the key dropped, because a silent
// drop reads as "saved". A type absent from the table (labs) has no
// destination to edit, so a new order type is not editable until somebody
// declares its fields here.
const DESTINATION_FIELDS = Object.freeze({
  [REFERRAL]: Object.freeze({
    bucket: 'referral',
    fields: Object.freeze([
      { key: 'receivingPractice', label: 'Receiving practice', max: 160 },
      { key: 'receivingProvider', label: 'Receiving provider', max: 160 },
      { key: 'receivingFax', label: 'Receiving fax', fax: true, required: true, badFaxCode: 'REFERRAL_BAD_FAX' },
      { key: 'receivingPhone', label: 'Receiving phone', max: 40 }
    ])
  }),
  [DME]: Object.freeze({
    bucket: 'dme',
    fields: Object.freeze([
      { key: 'supplierName', label: 'Supplier name', max: 160, required: true, missingCode: 'DME_NO_SUPPLIER' },
      { key: 'supplierFax', label: 'Supplier fax', fax: true, required: true, badFaxCode: 'DME_BAD_SUPPLIER_FAX' },
      { key: 'supplierPhone', label: 'Supplier phone', max: 40 }
    ])
  }),
  // Owner, 2026-12-03: imaging goes to an imaging centre, chosen after the
  // order by whoever books the study.
  imaging: Object.freeze({
    bucket: 'imaging',
    pendingKey: 'facilityPending',
    fields: Object.freeze([
      { key: 'facilityName', label: 'Imaging centre', max: 160 },
      { key: 'facilityFax', label: 'Imaging centre fax', fax: true, required: true, badFaxCode: 'IMAGING_BAD_FACILITY_FAX' },
      { key: 'facilityPhone', label: 'Imaging centre phone', max: 40 }
    ])
  })
});
// Only an order still in flight. Once it is completed or cancelled the
// destination is history, and rewriting it would change who a finished
// disclosure appears to have gone to.
const DESTINATION_EDITABLE_STATUSES = Object.freeze(['ordered', 'sent', 'scheduled']);
const destinationFieldsFor = (orderType) => (DESTINATION_FIELDS[String(orderType)] || {}).fields || null;
// What the screen draws its form from. Served, never restated in the page.
const destinationFormFields = () => Object.fromEntries(Object.entries(DESTINATION_FIELDS).map(([type, spec]) =>
  [type, spec.fields.map(f => ({ key: f.key, label: f.label, required: !!f.required, fax: !!f.fax }))]));

const applyDestinationEdit = ({ order, input, actor, at }) => {
  if (!order) return { error: 'Order not found', code: 'ORDER_NOT_FOUND', status: 404 };
  const spec = DESTINATION_FIELDS[String(order.orderType)];
  if (!spec || isInternalReferral(order)) {
    return { error: isInternalReferral(order)
      ? 'This referral went to someone on the team, so it has no outside practice or fax to update. Cancel it and refer again to send it elsewhere.'
      : `A ${order.orderType} order has no receiving practice to update here.`, code: 'ORDER_NO_DESTINATION', status: 400 };
  }
  if (!DESTINATION_EDITABLE_STATUSES.includes(String(order.status))) {
    return { error: `An order that is "${order.status}" can no longer have its destination changed.`, code: 'ORDER_DESTINATION_LOCKED', status: 409 };
  }
  const i = (input && typeof input === 'object') ? input : {};
  const known = new Set(spec.fields.map(f => f.key));
  // `changeReason` is why the destination is changing. It is deliberately not
  // called `reason`: a referral has its own clinical `reason`, and the two must
  // never be mistakable for one another.
  const stray = Object.keys(i).filter(k => k !== 'changeReason' && !known.has(k));
  if (stray.length) {
    return {
      error: `${stray.join(', ')} ${stray.length === 1 ? 'is' : 'are'} not part of where the order goes and cannot be changed here. Only ${spec.fields.map(f => f.label.toLowerCase()).join(', ')} can.`,
      code: 'ORDER_DESTINATION_FIELD_NOT_EDITABLE', status: 400
    };
  }
  const current = order[spec.bucket] || {};
  const next = { ...current };
  const pending = isAgencyPending(order);
  const changes = [];
  for (const f of spec.fields) {
    // An ABSENT key means leave it alone; a present one is a decision, including
    // a blank one (which clears an optional field and is refused on a required one).
    if (!Object.prototype.hasOwnProperty.call(i, f.key)) continue;
    let value;
    // A pending agency may stay without a fax: a blank fax on a pending order is
    // "still not confirmed", not an error, so the office can save the practice
    // name first and add the number when they have it.
    if (f.fax && pending && !String(i[f.key] == null ? '' : i[f.key]).trim()) continue;
    if (f.fax) {
      value = normalizeFax(i[f.key]);
      if (!value) {
        return { error: `A valid 10-digit ${f.label.toLowerCase()} number is required — this is the number the requisition is faxed to`, code: f.badFaxCode, status: 400 };
      }
    } else {
      value = clean(i[f.key], f.max) || null;
      if (!value && f.required) {
        return { error: `${f.label} is required`, code: f.missingCode || 'ORDER_DESTINATION_FIELD_REQUIRED', status: 400 };
      }
    }
    const before = current[f.key] == null || current[f.key] === '' ? null : current[f.key];
    if (before === value) continue;
    next[f.key] = value;
    changes.push({ field: f.key, label: f.label, from: before, to: value });
  }
  if (!changes.length) {
    return { error: 'Nothing changed — those are already the destination on this order.', code: 'ORDER_DESTINATION_NO_CHANGE', status: 400 };
  }
  // A FAX NUMBER CHANGED AFTER THE ORDER WENT OUT IS AN ADMISSION THAT THE FIRST
  // SEND MAY HAVE GONE TO THE WRONG PLACE, so it needs a reason and it raises a
  // flag until somebody records the re-send. The earlier send row is left
  // exactly as it was: it is a disclosure that happened.
  const faxField = spec.fields.find(f => f.fax);
  const faxChanged = changes.some(c => c.field === faxField.key);
  const alreadySent = (order.sends || []).length > 0;
  const reason = clean(i.changeReason, 500) || null;
  if (faxChanged && alreadySent && !reason) {
    return {
      error: 'This order has already been faxed. Say why the fax number is changing (for example, "the agency confirmed a different intake fax") so the earlier send can be reviewed.',
      code: 'ORDER_DESTINATION_REASON_REQUIRED', status: 400
    };
  }
  // A valid fax on a pending order IS the agency being confirmed.
  const pendingKey = spec.pendingKey || 'agencyPending';
  if (pending && next[faxField.key]) next[pendingKey] = false;
  const now = at || new Date().toISOString();
  const by = {
    id: (actor && actor.id) || null, name: (actor && actor.name) || null,
    clinicalRole: (actor && actor.clinicalRole) || null, role: (actor && actor.role) || null
  };
  const resendNeeded = faxChanged && alreadySent ? true : !!order.resendNeeded;
  return {
    order: {
      ...order,
      [spec.bucket]: next,
      resendNeeded,
      destinationHistory: [...(order.destinationHistory || []), { at: now, by, changes, reason }],
      updatedAt: now
    },
    changes, faxChanged, resendNeeded
  };
};

// ---- Overdue: the lost fax ----------------------------------------------
// THE LOST FAX IS THE FAILURE MODE OF A MANUAL WORKFLOW, and the harm is not
// that it was lost — it is that nobody noticed. An order sent and never
// answered looks exactly like an order working its way through a lab.
//
// Owner-confirmed thresholds. Named constants, in days, so changing one is a
// one-line edit rather than a hunt.
const OVERDUE_DAYS = Object.freeze({ lab: 7, imaging: 14, referral: 30, procedure: 14, dme: 14 });
const DAY_MS = 86400000;
const overdueThresholdFor = (orderType) => OVERDUE_DAYS[String(orderType)] ?? null;
// An order is overdue when it is SENT (not merely ordered — nothing is waiting
// on the outside world until it has gone) and no result has come back.
// A lab is also waiting once it is entered in Quest or the specimen is drawn.
const isAwaitingResult = (order) => !!order && (['sent', 'scheduled'].includes(String(order.status))
  || (order.orderType === 'lab' && ['submitted', 'collected'].includes(String(order.status))));
// For a lab the clock starts when the specimen was drawn, which is when the lab
// has it; failing that, when it was entered in Quest.
const labClockStart = (order) => {
  if (!order || order.orderType !== 'lab' || !order.lab) return null;
  if (order.lab.collectedAt) return `${order.lab.collectedAt}T${order.lab.collectedTime || '12:00'}:00`;
  return order.lab.submittedAt || null;
};
const overdueAgeDays = (order, now) => {
  const labStart = labClockStart(order);
  if (labStart) {
    const ms = new Date(now || Date.now()).getTime() - new Date(labStart).getTime();
    return Number.isFinite(ms) ? Math.floor(ms / DAY_MS) : null;
  }
  // The clock starts at the LAST send, not the first. A referral re-faxed to a
  // corrected number has been waiting since that fax, not since the one that
  // went nowhere — otherwise a corrected order reads as overdue on the day it
  // is finally sent properly.
  const lastSend = ((order && order.sends) || []).slice(-1)[0] || null;
  const sentAt = (order && order.lastSentAt) || (lastSend && lastSend.sentAt) || null;
  if (!sentAt) return null;
  const ms = new Date(now || Date.now()).getTime() - new Date(sentAt).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / DAY_MS) : null;
};
const isOverdue = (order, now) => {
  if (!isAwaitingResult(order)) return false;
  const threshold = overdueThresholdFor(order.orderType);
  if (threshold == null) return false;
  const age = overdueAgeDays(order, now);
  return age != null && age >= threshold;
};
// The list, with the recipient and the fax number it went to, because the whole
// point of the screen is that somebody can pick up the phone.
const buildOverdueList = (orders, now) => (Array.isArray(orders) ? orders : [])
  .filter(o => isOverdue(o, now))
  .map(o => {
    const last = (o.sends || []).slice(-1)[0] || {};
    return {
      id: o.id, clientId: o.clientId, orderType: o.orderType, orderReference: o.orderReference,
      status: o.status, priority: o.priority,
      tests: o.tests || [],
      sentAt: o.lastSentAt || last.sentAt || null,
      ageDays: overdueAgeDays(o, now),
      thresholdDays: overdueThresholdFor(o.orderType),
      recipientName: last.recipientName || defaultRecipientName(o)
        || (o.orderType === 'lab' && o.lab ? (o.lab.performingLab === 'quest' ? 'Quest Diagnostics' : o.lab.labName) : null) || null,
      requisitionNumber: (o.lab && o.lab.requisitionNumber) || null,
      collectedAt: (o.lab && o.lab.collectedAt) || null,
      recipientFax: last.recipientFax || defaultRecipientFax(o) || null,
      channel: last.channel || null,
      orderingClinician: o.orderingClinician || null,
      encounterUuid: o.encounterUuid || null
    };
  })
  .sort((a, b) => (b.ageDays - a.ageDays) || String(a.orderReference).localeCompare(String(b.orderReference)));

// ---- The return-fax settings block --------------------------------------
// "Return results to:" on every requisition. THE NUMBER LIVES IN THE DATABASE,
// never in code: it changes the day GFC has an org fax line, and that must be a
// settings edit, not a deploy. `seedReturnFax` writes it ONLY IF UNSET, so a
// re-run, or a boot after an admin has changed it, never overwrites the admin's
// value.
const DEFAULT_RETURN_FAX_LABEL = 'Godwins Family Care — clinical';
const normalizeRequisitionSettings = (stored, fallback) => {
  const s = (stored && typeof stored === 'object') ? stored : {};
  const f = (fallback && typeof fallback === 'object') ? fallback : {};
  const fax = normalizeFax(s.returnFax);
  return {
    returnFax: fax,
    returnFaxFormatted: fax ? formatFax(fax) : null,
    returnFaxLabel: clean(s.returnFaxLabel, 120) || DEFAULT_RETURN_FAX_LABEL,
    requisitionPhone: clean(s.requisitionPhone, 40) || clean(f.phone, 40) || null,
    updatedAt: s.updatedAt || null,
    updatedBy: s.updatedBy || null
  };
};
// Returns { settings, changed, reason } — pure, so the boot path and the test
// exercise the same function rather than two copies of the rule.
// Numbers an earlier build SEEDED and the practice has since retired. A stored
// value equal to one of these that no admin ever saved (no updatedBy) is the old
// seed, not a choice, so it is replaced by the current seed. An admin who saved
// it on purpose keeps it.
const RETIRED_SEED_FAXES = ['6786927445'];
const seedReturnFax = (stored, seedValue) => {
  const s = (stored && typeof stored === 'object') ? { ...stored } : {};
  const seed = normalizeFax(seedValue);
  if (!seed) return { settings: s, changed: false, reason: 'no valid seed value supplied' };
  const current = normalizeFax(s.returnFax);
  if (current && current !== seed && RETIRED_SEED_FAXES.includes(current) && !s.updatedBy) {
    return {
      settings: { ...s, returnFax: seed, seededAt: new Date().toISOString(), seededFrom: 'migration', replacedSeed: current },
      changed: true,
      reason: `replaced the retired seed ${formatFax(current)} with ${formatFax(seed)}`
    };
  }
  if (current) {
    return { settings: s, changed: false, reason: `already set to ${formatFax(s.returnFax)} — left alone` };
  }
  return {
    settings: { ...s, returnFax: seed, seededAt: new Date().toISOString(), seededFrom: 'migration' },
    changed: true,
    reason: `seeded ${formatFax(seed)}`
  };
};

// ---- The requisition filename ------------------------------------------
// GFC_[type]_[lastname]_[yyyymmdd]_[ref].pdf — through contentDisposition.js
// like every other download in this app, because a real surname breaks a
// hand-built header (a macOS screenshot filename once 500'd every document
// download in this repo).
const requisitionFileName = (order, client) => {
  const last = String(((client && client.intake) || {}).lastName || String((client && client.name) || '').trim().split(/\s+/).slice(-1)[0] || 'patient')
    .replace(/[^A-Za-z0-9-]/g, '') || 'patient';
  const ymd = String((order && (order.dme || {}).orderDate) || (order && order.createdAt) || new Date().toISOString()).slice(0, 10).replace(/-/g, '');
  const ref = String((order && order.orderReference) || '').replace(REF_PREFIX, '') || 'noref';
  return `GFC_${String((order && order.orderType) || 'order')}_${last}_${ymd}_${ref}.pdf`;
};

// Which OpenEMR document category a generated requisition files into. The chart
// must hold EXACTLY what was sent.
const REQUISITION_CATEGORY = '/Orders';

// ── Notes and files on an order ───────────────────────────────────────────
// A home health order is finalized over days: an agency is confirmed, a
// face-to-face note arrives, somebody phones and gets a name. Notes and files
// are APPEND-ONLY working records beside the order. They never touch the
// clinical content of the order or its status, and neither one moves an order
// to sent or resulted (those still need their own evidence routes).
const ORDER_NOTE_MAX = 2000;
const ORDER_FILE_LABEL_MAX = 120;

const buildOrderNote = ({ order, text, actor, at, id }) => {
  if (!order) return { error: 'Order not found', status: 404, code: 'ORDER_NOT_FOUND' };
  const t = String(text == null ? '' : text).trim();
  if (!t) return { error: 'Write the note first.', status: 400, code: 'ORDER_NOTE_EMPTY' };
  if (t.length > ORDER_NOTE_MAX) {
    return { error: `A note is at most ${ORDER_NOTE_MAX} characters.`, status: 400, code: 'ORDER_NOTE_TOO_LONG' };
  }
  const note = { id, text: t, by: { id: actor && actor.id, name: actor && (actor.name || actor.email) }, at };
  return { note, order: { ...order, orderNotes: [...(order.orderNotes || []), note], updatedAt: at } };
};

const buildOrderFile = ({ order, label, fileName, mimeType, byteLength, stored, emrFiled, actor, at, id }) => {
  if (!order) return { error: 'Order not found', status: 404, code: 'ORDER_NOT_FOUND' };
  const lab = String(label == null ? '' : label).trim().slice(0, ORDER_FILE_LABEL_MAX);
  const file = {
    id, label: lab || null, fileName: String(fileName || 'document'), mimeType, byteLength,
    driveFileId: (stored && (stored.fileId || stored.id)) || null,
    emrFiled: !!emrFiled,
    by: { id: actor && actor.id, name: actor && (actor.name || actor.email) }, at
  };
  return { file, order: { ...order, orderFiles: [...(order.orderFiles || []), file], updatedAt: at } };
};

// What a browser may see of an attached file: never the Drive id.
const publicOrderFile = (f) => {
  const { driveFileId, ...rest } = f || {};
  return rest;
};

// An order as a browser sees it: attached files without their storage ids,
// and never the submit key (it is only the server's duplicate check).
const publicOrder = (o) => {
  if (!o) return o;
  const { idempotencyKey, ...rest } = o;
  return Array.isArray(rest.orderFiles) ? { ...rest, orderFiles: rest.orderFiles.map(publicOrderFile) } : rest;
};

// ── New Order from the chart (owner, 2026-11-09) ───────────────────────────
// An order is still anchored to a visit; the chart's Orders tab picks the visit
// for the clinician. Open drafts first (newest first), then the single most
// recent SIGNED visit. Owner rule: an order on a signed visit uses only the
// diagnoses that visit was signed with, and is recorded on the note as an
// addendum. An older signed visit is never offered.
const isVoidedRecord = (r) => !!r && String(r.noteStatus || '') === 'voided';
const signedDiagnoses = (record, attestation) => {
  const dx = (record && Array.isArray(record.diagnoses)) ? record.diagnoses : [];
  const signed = attestation && Array.isArray(attestation.diagnosisCodes) ? attestation.diagnosisCodes : null;
  return signed ? dx.filter(d => d && signed.includes(d.code)) : dx;
};
const recordDate = (r) => String((r && (r.date || r.createdAt)) || '');
const orderPlacementTargets = ({ records, attestations, clientId, labelFor }) => {
  const mine = (records || []).filter(r => r && r.clientId === clientId && r.encounterUuid && !isVoidedRecord(r));
  const attOf = (r) => (attestations || []).find(a => a && a.encounterUuid === r.encounterUuid && a.signedAt) || null;
  const byNewest = (a, b) => recordDate(b).localeCompare(recordDate(a));
  const shape = (r, att) => ({
    encounterUuid: r.encounterUuid,
    date: String(recordDate(r)).slice(0, 10) || null,
    reason: r.reason || null,
    visitLabel: (labelFor && labelFor(r)) || null,
    signed: !!att,
    signedAt: att ? att.signedAt : null,
    signedByName: att && att.signedBy ? att.signedBy.name || null : null,
    afterSigning: !!att,
    ordersOnly: r.ordersOnly === true && !r.note,
    diagnoses: (att ? signedDiagnoses(r, att) : (r.diagnoses || []))
      .filter(d => d && d.code).map(d => ({ code: d.code, description: d.description || '' }))
  });
  const drafts = mine.filter(r => !attOf(r)).sort(byNewest).map(r => shape(r, null));
  // A SIGNED orders-only visit (2026-11-30) is closed for good and never takes
  // the latest-signed slot: that slot is the last real visit, whose signed
  // diagnoses an order added after signing may use. A same-day order opens a
  // fresh orders-only visit instead.
  const signed = mine.filter(r => attOf(r) && !(r.ordersOnly === true && !r.note)).sort((a, b) => String(attOf(b).signedAt).localeCompare(String(attOf(a).signedAt)));
  const latestSigned = signed.length ? shape(signed[0], attOf(signed[0])) : null;
  const targets = latestSigned ? [...drafts, latestSigned] : drafts;
  return {
    targets,
    defaultEncounterUuid: targets.length ? targets[0].encounterUuid : null,
    emptyReason: targets.length ? null : 'NO_VISITS'
  };
};
const afterSigningGate = ({ targets, encounterUuid }) => {
  const t = (targets || []).find(x => x && x.encounterUuid === String(encounterUuid) && x.afterSigning);
  if (t) return { ok: true };
  return { ok: false, status: 409, code: 'ORDER_AFTER_SIGNING_NOT_LATEST',
    error: 'An order can be added after signing only to the most recent signed visit. Start a visit for this order instead.' };
};
// The addendum says WHAT was ordered and under which diagnoses, never the
// clinical summary, reason or notes: addenda republish to the patient portal.
const buildOrderAddendumText = (order, { standingOrderRef } = {}) => {
  const o = order || {};
  const dx = (o.diagnosisCodes || []).join(', ');
  let what;
  if (o.orderType === REFERRAL) {
    const r = o.referral || {};
    what = `Referral added after signing: ${r.specialty || 'referral'}${r.destination === INTERNAL ? ', to the care team' : ''}.`;
  } else if (o.orderType === DME) {
    const d = o.dme || {};
    what = `Written order added after signing: ${d.itemDescription || 'equipment'}${d.quantity ? ` ×${d.quantity}` : ''}.`;
  } else {
    const type = String(o.orderType || 'order');
    what = `Order added after signing: ${type.charAt(0).toUpperCase()}${type.slice(1)} (${o.priority || 'routine'}) — ${(o.tests || []).join(', ')}.`;
  }
  const parts = [what];
  if (dx) parts.push(`Linked dx: ${dx}.`);
  if (o.orderReference) parts.push(`Reference ${o.orderReference}.`);
  if (standingOrderRef) parts.push(`Placed under standing order "${standingOrderRef.title}" v${standingOrderRef.version}.`);
  return parts.join(' ');
};
// One submit key per form, scoped to the person and the visit, so a double
// click or a retry returns the order already placed instead of a second one.
const orderIdempotencyKey = (userId, encounterUuid, key) => {
  const raw = String(key || '').trim().slice(0, 120);
  if (!raw || !userId || !encounterUuid) return null;
  return `${userId}:${encounterUuid}:${raw}`;
};

// ---- The delegating physician (Georgia Rule 360-32-.02(5)(g)) ---------------
// Every order an APRN or PA issues names the delegating physician's name,
// address and phone. It is per clinician, because each protocol names its own
// physician, and it lives on the user record beside the protocol number.
const DELEGATED_CREDENTIALS = ['NP', 'PA'];
const needsDelegatingPhysician = (credential) => DELEGATED_CREDENTIALS.includes(String(credential || '').trim().toUpperCase());
const normalizeDelegatingPhysician = (input) => {
  const v = (input && typeof input === 'object') ? input : {};
  const out = {
    name: clean(v.name, 120) || null,
    address: clean(v.address, 200) || null,
    phone: clean(v.phone, 40) || null
  };
  return (out.name || out.address || out.phone) ? out : null;
};
// What is still missing, by field, so a refusal names it.
const delegatingPhysicianGaps = (dp) => {
  const v = dp || {};
  return ['name', 'address', 'phone'].filter(k => !String(v[k] || '').trim());
};

// ── Is this order signed? (owner, 2026-12-08) ─────────────────────────────
// An order is signed when the visit it sits on is signed: Sign & Submit on a
// visit with a note, Sign Orders on an orders-only visit. An order added after
// a visit was signed is signed by the addendum that placing it writes, so its
// signature time is its own. An order executed under a standing order carries
// the protocol's signature. Until one of those exists, the requisition prints
// no electronic signature and the order is not sent.
const orderSignature = (order, attestations) => {
  const o = order || {};
  if (o.standingOrder && o.standingOrder.id) {
    return { signed: true, basis: 'standing_order', signedAt: o.createdAt || null };
  }
  const att = (attestations || []).find(a => a && o.encounterUuid && String(a.encounterUuid) === String(o.encounterUuid) && a.signedAt) || null;
  if (!att) return { signed: false, basis: null, signedAt: null };
  const afterSigning = String(o.createdAt || '') > String(att.signedAt);
  return { signed: true, basis: afterSigning ? 'addendum' : 'visit', signedAt: afterSigning ? o.createdAt : att.signedAt };
};
const ORDER_UNSIGNED_REFUSAL = Object.freeze({
  error: 'This order is not signed yet. The ordering clinician signs the visit it is on (Sign Orders on an orders-only visit), then it can be sent.',
  code: 'ORDER_NOT_SIGNED'
});

// ── Editing the order sheet while it is unsigned (owner, 2026-12-08) ──────
// The words on the sheet (the notes, and on a referral the reason and the
// clinical summary) stay editable by the ordering clinician until the order is
// signed or sent. After that the sheet is what was signed, and a change is a
// new note on the order.
const SHEET_FIELDS = Object.freeze({
  notes: { label: 'Notes', max: 2000 },
  reason: { label: 'Reason for referral', max: 1000, referralOnly: true, required: true },
  clinicalSummary: { label: 'Clinical summary', max: 4000, referralOnly: true, required: true }
});
const sheetEditRefusal = ({ order, signature, actor }) => {
  const o = order || {};
  if (!actor || !o.orderingClinician || String(o.orderingClinician.id) !== String(actor.id)) {
    return { status: 403, error: 'Only the clinician who placed this order edits its sheet.', code: 'ORDER_SHEET_NOT_YOURS' };
  }
  if (signature && signature.signed) {
    return { status: 409, error: 'This order is signed. Add a note to the order instead of changing the sheet.', code: 'ORDER_SHEET_SIGNED' };
  }
  if (String(o.status || '') !== 'ordered' || (o.sends || []).length) {
    return { status: 409, error: 'This order has been sent or closed, so its sheet is fixed. Add a note to the order instead.', code: 'ORDER_SHEET_LOCKED' };
  }
  return null;
};
const applySheetEdit = ({ order, input, actor, at }) => {
  const o = order || {};
  const i = input || {};
  const isReferral = o.orderType === 'referral';
  const next = { ...o, referral: isReferral ? { ...(o.referral || {}) } : o.referral };
  const changes = [];
  for (const [key, def] of Object.entries(SHEET_FIELDS)) {
    if (i[key] === undefined) continue;
    if (def.referralOnly && !isReferral) continue;
    const value = clean(i[key], def.max);
    if (def.required && !value) return { error: `${def.label} cannot be blank.`, code: 'ORDER_SHEET_FIELD_REQUIRED' };
    const before = def.referralOnly ? (next.referral[key] || '') : (next[key] || '');
    if (value === before) continue;
    if (def.referralOnly) next.referral[key] = value; else next[key] = value;
    changes.push({ field: key, label: def.label });
  }
  if (!changes.length) return { error: 'Nothing changed.', code: 'ORDER_SHEET_NO_CHANGE' };
  const stamp = at || new Date().toISOString();
  next.sheetEdits = [...(o.sheetEdits || []), { at: stamp, by: { id: actor.id, name: actor.name || null }, fields: changes.map(c => c.field) }];
  next.updatedAt = stamp;
  return { order: next, changes };
};

// ── The patient's address on a requisition (owner report, 2026-12-08) ─────
// The first structured address that has something in it, then the one-line
// address the intake keeps, then the chart's own demographics. An empty
// structured object is not an address: reading `client.address || ...` picked
// `{}` and printed a dash on a referral whose patient had an address on file.
const addressParts = (a) => {
  if (!a) return '';
  if (typeof a === 'string') return a.trim();
  if (typeof a !== 'object') return '';
  const street = [a.line1 || a.street || (Array.isArray(a.line) ? a.line.join(' ') : a.line), a.line2].filter(x => x && String(x).trim()).join(' ');
  const cityState = [a.city, a.state].filter(x => x && String(x).trim()).join(', ');
  return [street, cityState, a.zip || a.postalCode || a.postal_code].filter(x => x && String(x).trim()).join(' ').trim();
};
const patientAddressLine = (client, fhirPatient) => {
  const c = client || {};
  const intake = c.intake || {};
  for (const cand of [intake.address, c.address, intake.addressLine1, c.addressLine1]) {
    const line = addressParts(cand);
    if (line) return line;
  }
  const fa = fhirPatient && Array.isArray(fhirPatient.address)
    ? (fhirPatient.address.find(a => a && a.use === 'home') || fhirPatient.address[0]) : null;
  return addressParts(fa) || '';
};

module.exports = {
  DELEGATED_CREDENTIALS, needsDelegatingPhysician, normalizeDelegatingPhysician, delegatingPhysicianGaps,
  publicOrder, orderPlacementTargets, afterSigningGate, signedDiagnoses, buildOrderAddendumText, orderIdempotencyKey,
  ORDER_NOTE_MAX, ORDER_FILE_LABEL_MAX, buildOrderNote, buildOrderFile, publicOrderFile,
  REFERRAL, DME, DOCUMENT_ORDER_TYPES,
  REFERRAL_STATUSES, REFERRAL_TRANSITIONS, URGENCIES,
  INTERNAL, EXTERNAL, INTERNAL_REFERRAL_TRANSITIONS, isInternalReferral, transitionsForReferral,
  referralDestinationOf, applyInternalAccept, applyInternalComplete, INTERNAL_COMPLETION_NOTE_MAX,
  buildInternalReferralNotice, isOnCareTeam, careTeamWithAssignee,
  SEND_CHANNELS, DEFAULT_SEND_CHANNEL, FAX_SEND_CHANNELS, SEND_CHANNEL_LABELS, SENDABLE_STATUSES,
  normalizeFax, formatFax,
  REF_ALPHABET, REF_PREFIX, buildOrderReference, parseOrderReference,
  buildReferral, buildDmeOrder, REFERRAL_ATTACHMENT_KINDS,
  SWO_ELEMENTS, swoGaps, F2F_MONTHS, f2fWindowStart,
  ENROLLMENT_STATUSES, ENROLLMENT_LABELS, ENROLLMENT_OK, ENROLLMENT_GATED_TYPES,
  normalizeMedicareEnrollment, isMedicarePatient, checkOrderingEnrollment,
  buildSendRecord, applySend, applyReferralScheduled, applyScheduled,
  withRingRxDelivery, latestRingRxSendIndex, applyRingRxStatus,
  IMAGING, IMAGING_TRANSITIONS, buildImagingDestination,
  isAgencyPending, DESTINATION_FIELDS, DESTINATION_EDITABLE_STATUSES, destinationFieldsFor, destinationFormFields, applyDestinationEdit,
  defaultRecipientName, defaultRecipientFax,
  OVERDUE_DAYS, overdueThresholdFor, isAwaitingResult, overdueAgeDays, isOverdue, buildOverdueList,
  DEFAULT_RETURN_FAX_LABEL, normalizeRequisitionSettings, seedReturnFax,
  requisitionFileName, REQUISITION_CATEGORY,
  normalizeIcd10,
  orderSignature, ORDER_UNSIGNED_REFUSAL, patientAddressLine, SHEET_FIELDS, sheetEditRefusal, applySheetEdit
};
