'use strict';
// Reorder (owner, 2026-12-07): "providers only can resend previous orders",
// and the button is one "providers and coordinators see". A reorder COPIES a
// placed order into a NEW order form for the same patient. Nothing is placed by
// the copy: a provider checks the form and places it under their own authority
// (and signs it like any other order), and a care coordinator saves it as a
// DRAFT that waits for a clinician to sign (draftOrders.js). An RN, LCSW or
// LMSW is not offered it: a reorder is a new order, and placing one on their
// own authority is a provider's.
//
// Different from Save as Template (orderTemplates.js): a template strips the
// patient out so it can be used for anyone. A reorder keeps THIS patient's
// order as it was (tests, diagnoses, where it goes, the clinical summary) and
// drops only what belongs to the earlier order itself: its reference, its
// status and sends, its results, its prior-auth number, its dates.
const clinicalRoles = require('./clinicalRoles');

const REORDERABLE_TYPES = Object.freeze(['lab', 'imaging', 'procedure', 'referral', 'dme']);
const MODE = Object.freeze({ PLACE: 'place', DRAFT: 'draft' });

// Who may reorder and how. A provider places it; a coordinator drafts it.
// Anyone else answers null and sees no button.
const reorderModeFor = (user) => {
  if (!user) return null;
  const C = clinicalRoles.CAPABILITIES;
  if (clinicalRoles.can(user, C.ORDER_DIRECT)) return MODE.PLACE;
  if (clinicalRoles.can(user, C.DRAFT_ORDER)) return MODE.DRAFT;
  return null;
};

const str = (v) => (v == null ? '' : String(v));
const isSafeId = (v) => typeof v === 'string' && /^[\w-]{1,64}$/.test(v);

// The earlier order's diagnoses, with their descriptions where the visit it was
// placed on still has them, so the new form can add any the chosen visit lacks.
const diagnosesFor = (order, sourceDiagnoses) => {
  const known = new Map((Array.isArray(sourceDiagnoses) ? sourceDiagnoses : [])
    .filter(d => d && d.code).map(d => [String(d.code), d]));
  return (Array.isArray(order.diagnosisCodes) ? order.diagnosisCodes : []).filter(Boolean).map(code => {
    const d = known.get(String(code));
    return { code: String(code), description: (d && d.description) || '' };
  });
};

// The ORDER FORM's body for a copy of `order`: the same keys the form posts,
// so the form opens filled in and the server checks it like any new order.
const reorderPayload = (order, { sourceDiagnoses } = {}) => {
  const o = order && typeof order === 'object' ? order : null;
  if (!o) return { error: 'Order not found', code: 'ORDER_NOT_FOUND' };
  const orderType = str(o.orderType);
  if (!REORDERABLE_TYPES.includes(orderType)) {
    return { error: 'This kind of order cannot be reordered. Place a new one.', code: 'REORDER_TYPE' };
  }
  const diagnoses = diagnosesFor(o, sourceDiagnoses);
  const payload = {
    orderType,
    priority: str(o.priority) || 'routine',
    diagnosisCodes: diagnoses.map(d => d.code),
    addDiagnoses: diagnoses,
    notes: str(o.notes),
    reorderOf: str(o.id)
  };
  if (orderType === 'referral') {
    const r = o.referral || {};
    Object.assign(payload, {
      specialty: str(r.specialty), reason: str(r.reason), clinicalSummary: str(r.clinicalSummary),
      urgency: str(r.urgency), tests: ''
    });
    if (r.destination === 'internal') {
      const to = r.assignedTo || {};
      Object.assign(payload, {
        destination: 'internal', referTo: to.id ? `team:${to.id}` : '', assigneeId: str(to.id),
        referralProviderId: '', receivingPractice: '', receivingProvider: '', receivingFax: '', receivingPhone: '',
        agencyPending: false, priorAuthRequired: false, saveProvider: false
      });
    } else {
      const saved = isSafeId(str(r.referralProviderId)) ? str(r.referralProviderId) : '';
      Object.assign(payload, {
        destination: 'external', referTo: saved ? `saved:${saved}` : 'new', assigneeId: '', referralProviderId: saved,
        receivingPractice: str(r.receivingPractice), receivingProvider: str(r.receivingProvider),
        receivingFax: str(r.receivingFax), receivingPhone: str(r.receivingPhone),
        agencyPending: !r.receivingFax, priorAuthRequired: !!r.priorAuthRequired,
        // Already on the list, or typed once for this patient: never saved
        // again as a second entry by a copy.
        saveProvider: false
      });
    }
    return { payload };
  }
  if (orderType === 'dme') {
    const d = o.dme || {};
    Object.assign(payload, {
      tests: '',
      itemDescription: str(d.itemDescription), hcpcsCode: str(d.hcpcsCode),
      quantity: d.quantity != null ? String(d.quantity) : '',
      supplierName: str(d.supplierName), supplierFax: str(d.supplierFax), supplierPhone: str(d.supplierPhone),
      lengthOfNeed: str(d.lengthOfNeed),
      // The face-to-face DATE belongs to the earlier order and its window is
      // measured from a new order date, so it is asked again.
      requiresF2F: !!d.requiresF2F, faceToFaceDate: '', requiresWOPD: !!d.requiresWOPD
    });
    return { payload };
  }
  payload.tests = (Array.isArray(o.tests) ? o.tests : []).filter(Boolean).join('\n');
  if (orderType === 'lab') {
    const l = o.lab || {};
    Object.assign(payload, {
      performingLab: str(l.performingLab) || 'quest', labName: str(l.labName), collection: str(l.collection),
      fasting: !!l.fasting, billTo: str(l.billTo), abn: str(l.abn) || 'not_needed', specimenNotes: str(l.specimenNotes)
    });
  }
  if (orderType === 'imaging') {
    const m = o.imaging || {};
    Object.assign(payload, { facilityName: str(m.facilityName), facilityFax: str(m.facilityFax), facilityPhone: str(m.facilityPhone) });
  }
  return { payload };
};

// Where a new order says it came from. Resolved by the server from the id the
// form sent, and only for an order of the same patient.
const reorderOfFor = (input, orders, clientId) => {
  const id = input && input.reorderOf;
  if (!isSafeId(id)) return null;
  const src = (orders || []).find(o => o && o.id === id && o.clientId === clientId);
  return src ? { orderId: src.id, orderReference: src.orderReference || null } : null;
};

module.exports = { REORDERABLE_TYPES, MODE, reorderModeFor, reorderPayload, reorderOfFor };
