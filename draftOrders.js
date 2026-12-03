// draftOrders.js — an order a care coordinator prepares and a clinician signs.
//
// Owner, 2026-12-03 (Dr. Eldeeb, Clinical Care Coordinator): "He can place
// draft orders in the app. It just requires that a clinician signs off on
// those orders." A draft is NOT an order:
//
//   • It lives in its own collection (`draft_orders`), never in
//     `clinical_orders`. Everything that reads orders (the requisition, Mark
//     as Faxed, the overdue list, result matching, OpenEMR's procedure_order,
//     the patient portal) therefore cannot see one. Nothing can be faxed,
//     printed or filed from a draft, because none of those routes can find it.
//   • Signing it PLACES it, through the same order route a clinician uses
//     directly, under the signer's own sign-in. Every rule that route enforces
//     (diagnoses on the visit, the CMS written-order elements, the NPI, 42 CFR
//     424.507, scope of practice for a referral) is enforced on the signer at
//     the moment of signing. The signer becomes the ordering clinician of
//     record; the coordinator is recorded as who prepared it.
//   • A clinician may return a draft with a reason. The coordinator edits and
//     resubmits it, or withdraws it.
//
// This module is pure: the server loads and saves, this decides.
'use strict';
const clinicalRoles = require('./clinicalRoles');

const STATUS = Object.freeze({
  AWAITING: 'awaiting_signature',
  RETURNED: 'returned',
  SIGNED: 'signed',
  WITHDRAWN: 'withdrawn'
});
const STATUS_LABELS = Object.freeze({
  [STATUS.AWAITING]: 'Awaiting signature',
  [STATUS.RETURNED]: 'Returned to coordinator',
  [STATUS.SIGNED]: 'Signed',
  [STATUS.WITHDRAWN]: 'Withdrawn'
});
const OPEN_STATUSES = Object.freeze([STATUS.AWAITING, STATUS.RETURNED]);
const NOTE_MAX = 1000;
const PAYLOAD_MAX_BYTES = 20000;
// Keys a draft never carries: who places it and under what authority is
// decided at signing, by the signer, never by the person who drafted it.
const STRIPPED_KEYS = Object.freeze([
  'idempotencyKey', 'standingOrderId', 'afterSigning', 'enrollmentAcknowledgment'
]);

const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const who = (u) => u ? { id: String(u.id), name: u.name || u.email || null, clinicalRole: clinicalRoles.resolveClinicalRole(u) } : null;

// The order form's body, minus anything that decides authority. Kept as the
// form sent it, so the signer's placement is exactly what was drafted.
const sanitizePayload = (input) => {
  const p = (input && typeof input === 'object' && !Array.isArray(input)) ? { ...input } : {};
  for (const k of STRIPPED_KEYS) delete p[k];
  const orderType = clean(p.orderType, 40);
  if (!orderType) return { error: 'Choose what kind of order this is.', code: 'DRAFT_NO_TYPE' };
  p.orderType = orderType;
  if (JSON.stringify(p).length > PAYLOAD_MAX_BYTES) return { error: 'This draft is too large to save.', code: 'DRAFT_TOO_LARGE' };
  return { payload: p };
};

// One line a clinician reads in a list: what is being ordered.
const summarize = (payload) => {
  const p = payload || {};
  const type = String(p.orderType || '');
  if (type === 'referral') {
    const to = p.destination === 'internal' ? 'a colleague on the team' : (p.receivingName || p.specialty || 'an outside provider');
    return `Referral to ${to}${p.reason ? `: ${clean(p.reason, 120)}` : ''}`;
  }
  if (type === 'dme') return `Equipment: ${clean(p.itemDescription, 120) || 'item not named'}${p.quantity ? ` × ${clean(p.quantity, 20)}` : ''}`;
  const tests = Array.isArray(p.tests) ? p.tests : String(p.tests || '').split('\n');
  const list = tests.map(t => clean(t, 200)).filter(Boolean);
  const label = type ? type.charAt(0).toUpperCase() + type.slice(1) : 'Order';
  return `${label}: ${list.join(', ') || 'no tests named'}`;
};

const historyEntry = (action, actor, at, note) => ({ action, at, by: who(actor), note: note || null });

// A new draft. `signer` is the clinician it waits on; the server has already
// checked they could place it (canSignDraftOrder).
const buildDraft = ({ id, clientId, payload, encounterUuid, signer, actor, note, at }) => {
  const now = at || new Date().toISOString();
  return {
    id: String(id), clientId: String(clientId),
    status: STATUS.AWAITING,
    payload,
    summary: summarize(payload),
    orderType: payload.orderType,
    encounterUuid: encounterUuid ? String(encounterUuid) : null,
    signer: { id: String(signer.id), name: signer.name || signer.email || null },
    preparedBy: who(actor),
    preparedAt: now,
    updatedAt: now,
    note: clean(note, NOTE_MAX) || null,
    returned: null,
    signedAt: null, signedBy: null,
    placedOrderId: null, placedOrderReference: null, placedEncounterUuid: null,
    history: [historyEntry('drafted', actor, now, clean(note, NOTE_MAX) || null)]
  };
};

const isPreparer = (draft, user) => !!draft && !!user && !!draft.preparedBy && String(draft.preparedBy.id) === String(user.id);

// The coordinator edits a draft that is waiting or was returned, and it goes
// back to the signer as awaiting signature.
const applyEdit = ({ draft, actor, payload, encounterUuid, signer, note, at }) => {
  if (!draft) return { error: 'Draft not found', code: 'DRAFT_NOT_FOUND', status: 404 };
  if (!OPEN_STATUSES.includes(draft.status)) return { error: `This draft is already ${STATUS_LABELS[draft.status].toLowerCase()}.`, code: 'DRAFT_NOT_OPEN', status: 409 };
  if (!isPreparer(draft, actor)) return { error: 'Only the person who drafted this order can change it. The signing clinician can return it with a note.', code: 'DRAFT_NOT_PREPARER', status: 403 };
  const now = at || new Date().toISOString();
  const resubmitted = draft.status === STATUS.RETURNED;
  return {
    draft: {
      ...draft,
      status: STATUS.AWAITING,
      payload: payload || draft.payload,
      summary: summarize(payload || draft.payload),
      orderType: (payload || draft.payload).orderType,
      encounterUuid: encounterUuid !== undefined ? (encounterUuid ? String(encounterUuid) : null) : draft.encounterUuid,
      signer: signer ? { id: String(signer.id), name: signer.name || signer.email || null } : draft.signer,
      note: note !== undefined ? (clean(note, NOTE_MAX) || null) : draft.note,
      updatedAt: now,
      history: [...(draft.history || []), historyEntry(resubmitted ? 'resubmitted' : 'edited', actor, now, note !== undefined ? clean(note, NOTE_MAX) || null : null)]
    },
    resubmitted
  };
};

const applyWithdraw = ({ draft, actor, reason, at }) => {
  if (!draft) return { error: 'Draft not found', code: 'DRAFT_NOT_FOUND', status: 404 };
  if (!OPEN_STATUSES.includes(draft.status)) return { error: `This draft is already ${STATUS_LABELS[draft.status].toLowerCase()}.`, code: 'DRAFT_NOT_OPEN', status: 409 };
  if (!isPreparer(draft, actor)) return { error: 'Only the person who drafted this order can withdraw it.', code: 'DRAFT_NOT_PREPARER', status: 403 };
  const now = at || new Date().toISOString();
  return { draft: { ...draft, status: STATUS.WITHDRAWN, updatedAt: now, history: [...(draft.history || []), historyEntry('withdrawn', actor, now, clean(reason, NOTE_MAX) || null)] } };
};

// A clinician sends it back. A reason is required: "returned" with no reason
// leaves the coordinator guessing what to change.
const applyReturn = ({ draft, actor, reason, at }) => {
  if (!draft) return { error: 'Draft not found', code: 'DRAFT_NOT_FOUND', status: 404 };
  if (draft.status !== STATUS.AWAITING) return { error: `This draft is ${STATUS_LABELS[draft.status].toLowerCase()}, not waiting for a signature.`, code: 'DRAFT_NOT_AWAITING', status: 409 };
  if (!clinicalRoles.canSignDraftOrder(actor, draft)) {
    return { error: 'Only a clinician who could sign this order can return it.', code: 'DRAFT_SIGN_NOT_PERMITTED', status: 403 };
  }
  const r = clean(reason, NOTE_MAX);
  if (!r) return { error: 'Say what needs to change, so the coordinator can fix it.', code: 'DRAFT_RETURN_NO_REASON', status: 400 };
  const now = at || new Date().toISOString();
  return { draft: { ...draft, status: STATUS.RETURNED, updatedAt: now, returned: { at: now, by: who(actor), reason: r },
    history: [...(draft.history || []), historyEntry('returned', actor, now, r)] } };
};

// Checked BEFORE the order is placed. The placement itself is the order route.
const checkSign = ({ draft, actor }) => {
  if (!draft) return { error: 'Draft not found', code: 'DRAFT_NOT_FOUND', status: 404 };
  if (draft.status === STATUS.SIGNED) {
    return { error: `Already signed ${draft.signedAt} by ${(draft.signedBy && draft.signedBy.name) || 'a clinician'}.`, code: 'DRAFT_ALREADY_SIGNED', status: 409 };
  }
  if (draft.status !== STATUS.AWAITING) return { error: `This draft is ${STATUS_LABELS[draft.status].toLowerCase()}, not waiting for a signature.`, code: 'DRAFT_NOT_AWAITING', status: 409 };
  if (!clinicalRoles.canSignDraftOrder(actor, draft)) {
    return { error: 'A licensed clinician who could place this order signs it. A care coordinator prepares it.', code: 'DRAFT_SIGN_NOT_PERMITTED', status: 403 };
  }
  return { ok: true };
};

const applySigned = ({ draft, actor, order, encounterUuid, payload, at }) => {
  const now = at || new Date().toISOString();
  const edited = payload && JSON.stringify(payload) !== JSON.stringify(draft.payload);
  return {
    ...draft,
    status: STATUS.SIGNED,
    payload: payload || draft.payload,
    summary: summarize(payload || draft.payload),
    signedAt: now, signedBy: who(actor),
    placedOrderId: order ? String(order.id) : null,
    placedOrderReference: (order && order.orderReference) || null,
    placedEncounterUuid: encounterUuid ? String(encounterUuid) : null,
    updatedAt: now,
    history: [...(draft.history || []), historyEntry(edited ? 'edited_and_signed' : 'signed', actor, now, null)]
  };
};

// What this viewer may do with this draft, answered once so the page never
// offers a button the route refuses.
const forViewer = (draft, viewer) => ({
  ...draft,
  statusLabel: STATUS_LABELS[draft.status] || draft.status,
  can: {
    sign: draft.status === STATUS.AWAITING && clinicalRoles.canSignDraftOrder(viewer, draft),
    returnIt: draft.status === STATUS.AWAITING && clinicalRoles.canSignDraftOrder(viewer, draft),
    edit: OPEN_STATUSES.includes(draft.status) && isPreparer(draft, viewer),
    withdraw: OPEN_STATUSES.includes(draft.status) && isPreparer(draft, viewer)
  }
});

module.exports = {
  STATUS, STATUS_LABELS, OPEN_STATUSES, NOTE_MAX, STRIPPED_KEYS,
  sanitizePayload, summarize, buildDraft, applyEdit, applyWithdraw, applyReturn,
  checkSign, applySigned, forViewer, isPreparer
};
