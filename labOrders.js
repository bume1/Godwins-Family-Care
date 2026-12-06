'use strict';
// ── Lab orders built for how GFC actually draws labs (owner, 2026-11-30) ──
//
// GFC draws labs BOTH in-house (at a visit, specimen sent to the lab) and at a
// patient service centre (the patient goes to a Quest PSC). Quest is the lab.
// The order itself is placed in Quest Quanum, which prints the requisition and
// gives it a number; there is no fax to send. What the app has to know is:
//   - which lab performs it, and for Quest the Quanum requisition number,
//     because that number is printed on the report that comes back and is how
//     the result finds its order;
//   - where the specimen is drawn, whether the patient must fast, who is billed,
//     and whether a Medicare ABN is needed and what the patient decided;
//   - that the specimen was actually collected, and when.
//
// Nothing here talks to Quest. The Quest HL7 results feed is still deferred
// (owner decision); a person enters the requisition number from Quanum.
//
// A lab placed before the draw site is decided is allowed, exactly as an
// imaging order may be placed before the centre is chosen: `collection` is null
// and the order says so until somebody sets it.

const LAB_PERFORMERS = Object.freeze(['quest', 'other']);
const LAB_PERFORMER_LABELS = Object.freeze({ quest: 'Quest Diagnostics', other: 'Another lab' });
const LAB_COLLECTIONS = Object.freeze(['in_house', 'psc']);
const LAB_COLLECTION_LABELS = Object.freeze({ in_house: 'Drawn in-house', psc: 'Quest patient service center' });
const LAB_BILL_TO = Object.freeze(['insurance', 'patient', 'practice']);
const LAB_BILL_TO_LABELS = Object.freeze({ insurance: 'Patient insurance', patient: 'Patient (self-pay)', practice: 'GFC (client bill)' });
// A Medicare Advance Beneficiary Notice. "needed" means somebody decided this
// test may not be covered and the patient has not answered yet; nothing is
// collected until they have, because drawing first and asking after is the
// case where the patient cannot be billed.
const ABN_STATES = Object.freeze(['not_needed', 'needed', 'signed', 'refused']);
const ABN_LABELS = Object.freeze({
  not_needed: 'No ABN needed', needed: 'ABN needed, not signed yet',
  signed: 'ABN signed (patient accepts the charge)', refused: 'ABN: patient declined the test'
});

// The lab lifecycle. `submitted` = entered in Quest Quanum, requisition number
// recorded. `sent` stays for a lab that is faxed (another lab). `collected` =
// the specimen was drawn. A lab drawn in-house can be collected before or after
// the requisition is entered, so both orders are allowed.
const LAB_TRANSITIONS = Object.freeze({
  ordered: ['submitted', 'sent', 'collected', 'resulted', 'cancelled'],
  submitted: ['collected', 'resulted', 'cancelled'],
  sent: ['collected', 'resulted', 'cancelled'],
  collected: ['resulted', 'cancelled'],
  resulted: [],
  cancelled: []
});
const LAB_OPEN_STATUSES = Object.freeze(['ordered', 'submitted', 'sent', 'collected']);

const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));
const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const georgiaDate = (iso) => {
  const p = require('./public/gfc-time').zonedParts(new Date(iso));
  return (p && p.isoDate) || String(iso).slice(0, 10);
};
const by = (actor) => ({ id: (actor && actor.id) || null, name: (actor && actor.name) || null });
const pick = (v, list, fallback) => (list.includes(String(v)) ? String(v) : fallback);

// A Quanum requisition number: letters, digits and dashes, read off a screen or
// a printed form and typed back. Normalized so "abc 123" and "ABC123" match.
const normalizeRequisitionNumber = (raw) => {
  const s = String(raw == null ? '' : raw).toUpperCase().replace(/[\s]/g, '');
  return /^[A-Z0-9-]{4,30}$/.test(s) ? s : null;
};

const isLab = (order) => !!order && order.orderType === 'lab';

// What an older lab order (placed before this) reads as: Quest, draw site not
// decided, nothing about fasting, billing or an ABN recorded.
const labOf = (order) => ({
  performingLab: 'quest', labName: null, collection: null, fasting: false, billTo: null, abn: 'not_needed',
  specimenNotes: null, requisitionNumber: null, submittedAt: null, submittedBy: null,
  collectedAt: null, collectedBy: null, collectionNote: null,
  ...((order && order.lab) || {})
});

// The lab block on a NEW order. Every choice is optional at ordering except
// that a typed lab name is needed when the lab is not Quest.
const buildLabDetails = (input) => {
  const i = input || {};
  const src = (i.lab && typeof i.lab === 'object') ? i.lab : i;
  const performingLab = pick(src.performingLab, LAB_PERFORMERS, 'quest');
  const labName = clean(src.labName, 160) || null;
  if (performingLab === 'other' && !labName) {
    return { error: 'Name the lab that performs this test, or choose Quest.', code: 'LAB_NO_NAME', status: 400 };
  }
  const collection = src.collection == null || src.collection === '' ? null : pick(src.collection, LAB_COLLECTIONS, undefined);
  if (collection === undefined) return { error: `Where is the specimen drawn? One of ${LAB_COLLECTIONS.join(', ')}.`, code: 'LAB_BAD_COLLECTION', status: 400 };
  const billTo = src.billTo == null || src.billTo === '' ? null : pick(src.billTo, LAB_BILL_TO, undefined);
  if (billTo === undefined) return { error: `Bill to must be one of ${LAB_BILL_TO.join(', ')}.`, code: 'LAB_BAD_BILL_TO', status: 400 };
  const abn = src.abn == null || src.abn === '' ? 'not_needed' : pick(src.abn, ABN_STATES, undefined);
  if (abn === undefined) return { error: `ABN must be one of ${ABN_STATES.join(', ')}.`, code: 'LAB_BAD_ABN', status: 400 };
  return {
    lab: {
      ...labOf(null),
      performingLab,
      labName: performingLab === 'quest' ? null : labName,
      collection,
      fasting: src.fasting === true || src.fasting === 'true',
      billTo,
      abn,
      specimenNotes: clean(src.specimenNotes, 500) || null
    }
  };
};

const notALab = () => ({ error: 'Only a lab order has lab details', code: 'ORDER_NOT_LAB', status: 400 });
const closed = (order) => !LAB_OPEN_STATUSES.includes(String(order.status));

// Change the lab details after ordering (the draw site, fasting, who is
// billed, the ABN outcome). Never the tests or the diagnoses: those stay as the
// clinician wrote them. Every change is kept.
const LAB_EDITABLE_KEYS = Object.freeze(['performingLab', 'labName', 'collection', 'fasting', 'billTo', 'abn', 'specimenNotes']);
const applyLabDetailsEdit = ({ order, input, actor, at }) => {
  if (!order) return { error: 'Order not found', code: 'ORDER_NOT_FOUND', status: 404 };
  if (!isLab(order)) return notALab();
  if (closed(order)) {
    return { error: `A lab order that is "${order.status}" can no longer be changed.`, code: 'LAB_DETAILS_LOCKED', status: 409 };
  }
  const i = input || {};
  const extra = Object.keys(i).filter(k => !LAB_EDITABLE_KEYS.includes(k));
  if (extra.length) {
    return { error: `Only the lab details can be changed here (not ${extra.join(', ')}).`, code: 'LAB_DETAILS_FIELD_NOT_EDITABLE', status: 400 };
  }
  const current = labOf(order);
  const merged = { ...current, ...Object.fromEntries(LAB_EDITABLE_KEYS.filter(k => k in i).map(k => [k, i[k]])) };
  const built = buildLabDetails({ lab: merged });
  if (built.error) return built;
  const next = { ...current, ...Object.fromEntries(LAB_EDITABLE_KEYS.map(k => [k, built.lab[k]])) };
  // A collected specimen keeps its draw site: it was drawn where it was drawn.
  if (current.collectedAt && next.collection !== current.collection) {
    return { error: 'The specimen is already collected, so the draw site cannot change.', code: 'LAB_COLLECTION_LOCKED', status: 409 };
  }
  const changes = LAB_EDITABLE_KEYS
    .filter(k => JSON.stringify(current[k]) !== JSON.stringify(next[k]))
    .map(k => ({ field: k, from: current[k], to: next[k] }));
  if (!changes.length) return { error: 'Nothing changed.', code: 'LAB_DETAILS_UNCHANGED', status: 400 };
  const now = at || new Date().toISOString();
  return {
    order: {
      ...order,
      lab: next,
      labHistory: [...(order.labHistory || []), { at: now, by: by(actor), changes }],
      updatedAt: now
    },
    changes
  };
};

// "Submitted to Quest": the order was entered in Quanum and this is the
// requisition number it printed. Re-entering corrects a typo; the old number
// is kept in the history so a report carrying it can still be traced.
const applyLabSubmitted = ({ order, requisitionNumber, actor, at }) => {
  if (!order) return { error: 'Order not found', code: 'ORDER_NOT_FOUND', status: 404 };
  if (!isLab(order)) return notALab();
  const lab = labOf(order);
  if (lab.performingLab !== 'quest') {
    return { error: 'This lab order goes to another lab, so it is faxed, not entered in Quest. Use Mark Faxed.', code: 'LAB_NOT_QUEST', status: 409 };
  }
  if (!['ordered', 'submitted', 'collected'].includes(String(order.status))) {
    return { error: `A lab order that is "${order.status}" cannot take a requisition number.`, code: 'ORDER_BAD_TRANSITION', status: 409 };
  }
  const number = normalizeRequisitionNumber(requisitionNumber);
  if (!number) {
    return { error: 'Enter the requisition number Quest Quanum printed (letters, numbers and dashes).', code: 'LAB_BAD_REQUISITION', status: 400 };
  }
  if (number === lab.requisitionNumber) {
    return { error: 'That requisition number is already on this order.', code: 'LAB_REQUISITION_UNCHANGED', status: 400 };
  }
  const now = at || new Date().toISOString();
  const status = order.status === 'ordered' ? 'submitted' : order.status;
  const correcting = !!lab.requisitionNumber;
  return {
    order: {
      ...order,
      status,
      lab: { ...lab, requisitionNumber: number, submittedAt: lab.submittedAt || now, submittedBy: lab.submittedBy || by(actor) },
      requisitionHistory: [...(order.requisitionHistory || []), { at: now, by: by(actor), from: lab.requisitionNumber, to: number }],
      statusHistory: [...(order.statusHistory || []), {
        status, at: now, by: by(actor),
        note: correcting ? `Quest requisition corrected from ${lab.requisitionNumber} to ${number}` : `Entered in Quest Quanum, requisition ${number}`
      }],
      updatedAt: now
    },
    requisitionNumber: number,
    corrected: correcting
  };
};

// "Specimen collected". Needs to know where it was drawn, and an ABN that is
// still waiting on the patient stops it: draw first and ask after is exactly
// the case where the patient cannot be billed.
const applyLabCollected = ({ order, input, actor, at }) => {
  if (!order) return { error: 'Order not found', code: 'ORDER_NOT_FOUND', status: 404 };
  if (!isLab(order)) return notALab();
  const i = input || {};
  if (!['ordered', 'submitted', 'sent'].includes(String(order.status))) {
    return {
      error: order.status === 'collected' ? 'This specimen is already recorded as collected.' : `A lab order that is "${order.status}" cannot be marked collected.`,
      code: order.status === 'collected' ? 'LAB_ALREADY_COLLECTED' : 'ORDER_BAD_TRANSITION', status: 409
    };
  }
  const lab = labOf(order);
  if (lab.abn === 'needed') {
    return { error: 'This test needs a signed ABN first. Record whether the patient signed or declined it, then mark the specimen collected.', code: 'LAB_ABN_PENDING', status: 409 };
  }
  if (lab.abn === 'refused') {
    return { error: 'The patient declined this test on the ABN, so no specimen should be drawn. Cancel the order instead.', code: 'LAB_ABN_REFUSED', status: 409 };
  }
  const collection = i.collection ? pick(i.collection, LAB_COLLECTIONS, null) : lab.collection;
  if (!collection) {
    return { error: 'Say where the specimen was drawn: in-house or at a Quest patient service center.', code: 'LAB_NO_COLLECTION', status: 400 };
  }
  const now = at || new Date().toISOString();
  // Today IN GEORGIA, not in UTC: an evening draw is still today here, while
  // UTC has already moved to tomorrow.
  const today = georgiaDate(now);
  const date = i.collectedDate == null || i.collectedDate === '' ? today : String(i.collectedDate);
  if (!isYmd(date)) return { error: 'The collection date must be a date (YYYY-MM-DD).', code: 'LAB_BAD_COLLECTED_DATE', status: 400 };
  if (date > today) return { error: 'The collection date cannot be in the future.', code: 'LAB_COLLECTED_FUTURE', status: 400 };
  const time = i.collectedTime == null || i.collectedTime === '' ? null : String(i.collectedTime).slice(0, 5);
  if (time !== null && !HM_RE.test(time)) return { error: 'The collection time must be a time of day (HH:MM).', code: 'LAB_BAD_COLLECTED_TIME', status: 400 };
  const note = clean(i.note, 500) || null;
  return {
    order: {
      ...order,
      status: 'collected',
      lab: { ...lab, collection, collectedAt: date, collectedTime: time, collectedBy: by(actor), collectionNote: note },
      statusHistory: [...(order.statusHistory || []), {
        status: 'collected', at: now, by: by(actor),
        note: `Specimen collected ${date}${time ? ` ${time}` : ''} (${LAB_COLLECTION_LABELS[collection]})${note ? `: ${note}` : ''}`
      }],
      updatedAt: now
    }
  };
};

// What the order screens show for a lab, in words.
const labSummary = (order) => {
  if (!isLab(order)) return null;
  const lab = labOf(order);
  return {
    performer: lab.performingLab === 'quest' ? LAB_PERFORMER_LABELS.quest : (lab.labName || LAB_PERFORMER_LABELS.other),
    collection: lab.collection ? LAB_COLLECTION_LABELS[lab.collection] : null,
    billTo: lab.billTo ? LAB_BILL_TO_LABELS[lab.billTo] : null,
    abn: ABN_LABELS[lab.abn] || null,
    abnPending: lab.abn === 'needed',
    drawSitePending: !lab.collection,
    fasting: !!lab.fasting,
    requisitionNumber: lab.requisitionNumber
  };
};

// Served to the order form so it never names its own options.
const labOptions = () => ({
  performers: LAB_PERFORMERS.map(v => ({ value: v, label: LAB_PERFORMER_LABELS[v] })),
  collections: LAB_COLLECTIONS.map(v => ({ value: v, label: LAB_COLLECTION_LABELS[v] })),
  billTo: LAB_BILL_TO.map(v => ({ value: v, label: LAB_BILL_TO_LABELS[v] })),
  abn: ABN_STATES.map(v => ({ value: v, label: ABN_LABELS[v] }))
});

// Find the lab order a Quest report belongs to, by the requisition number
// printed on it. Current number first, then any number it was corrected from.
const findByRequisition = (orders, raw) => {
  const number = normalizeRequisitionNumber(raw);
  if (!number) return { number: null, idx: -1 };
  const rows = Array.isArray(orders) ? orders : [];
  let idx = rows.findIndex(o => isLab(o) && labOf(o).requisitionNumber === number);
  if (idx === -1) idx = rows.findIndex(o => isLab(o) && (o.requisitionHistory || []).some(h => h && h.from === number));
  return { number, idx };
};

module.exports = {
  LAB_PERFORMERS, LAB_PERFORMER_LABELS, LAB_COLLECTIONS, LAB_COLLECTION_LABELS, LAB_BILL_TO, LAB_BILL_TO_LABELS,
  ABN_STATES, ABN_LABELS, LAB_TRANSITIONS, LAB_OPEN_STATUSES, LAB_EDITABLE_KEYS,
  normalizeRequisitionNumber, isLab, labOf, buildLabDetails, applyLabDetailsEdit, applyLabSubmitted, applyLabCollected,
  labSummary, labOptions, findByRequisition
};
