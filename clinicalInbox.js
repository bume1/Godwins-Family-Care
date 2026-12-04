// clinicalInbox.js — "what is waiting on a clinician", in one place.
//
// Session 4.8 created four states that nothing on screen ever showed, and
// Session 6 created a fifth. An encounter an LMSW signed sits with its charge
// held; a standing-order execution sits with a co-sign DUE DATE running; an
// IHPC care plan sits pending a provider's signature; a caregiver's skilled
// note sits `pending_review`; and since 2026-09-22 a filed H&P sits documented
// but unsigned, because filing stopped pretending to sign.
//
// A pending state nothing surfaces is a field left inert — the trap this repo
// has paid for with the competency ceiling, the caregiver feed and the two
// missing admin screens. This module is the surface.
//
// TWO RULES SHAPE EVERYTHING HERE:
//
//   1. Every item says WHO it is waiting on. "4 pending" that does not say
//      whether it is waiting on you or on someone else is a number nobody can
//      act on — the rule the scheduling dashboard set on 2026-09-13.
//   2. No credential rule is restated. Whether a viewer may co-sign is asked
//      of `clinicalRoles`, which is the one place that answers it. A second
//      copy of "who may co-sign" is how the inbox starts offering an action
//      the route then refuses.
'use strict';
const clinicalRoles = require('./clinicalRoles');
const carePlanReview = require('./carePlanReview');
const patientScope = require('./patientScope');

const KINDS = Object.freeze({
  ENCOUNTER_CO_SIGN: 'encounter_co_sign',
  ORDER_CO_SIGN: 'order_co_sign',
  CARE_PLAN_CO_SIGN: 'care_plan_co_sign',
  VISIT_LOG_REVIEW: 'visit_log_review',
  ENCOUNTER_UNSIGNED: 'encounter_unsigned',
  ORDERS_ONLY_UNSIGNED: 'orders_only_unsigned',
  ENCOUNTER_AWAITING_BILLING: 'encounter_awaiting_billing',
  INTERNAL_REFERRAL: 'internal_referral',
  PHONE_CALL: 'phone_call',
  RX_TO_SEND: 'rx_to_send',
  RX_TO_CHECK: 'rx_to_check',
  RX_FILL_PROBLEM: 'rx_fill_problem',
  // Owner, 2026-12-03: what the care coordinator prepares for a clinician.
  DRAFT_ORDER_TO_SIGN: 'draft_order_to_sign',
  DRAFT_ORDER_RETURNED: 'draft_order_returned',
  MED_REC_PREPARED: 'med_rec_prepared',
  // Owner, 2026-12-04: a care plan past, or within two weeks of, its review date.
  CARE_PLAN_REVIEW_DUE: 'care_plan_review_due'
});

const KIND_LABELS = Object.freeze({
  [KINDS.ENCOUNTER_CO_SIGN]: 'Note awaiting clinician addendum',
  [KINDS.ORDER_CO_SIGN]: 'Order awaiting co-signature',
  [KINDS.CARE_PLAN_CO_SIGN]: 'Care plan awaiting provider signature',
  [KINDS.VISIT_LOG_REVIEW]: 'Caregiver note awaiting review',
  [KINDS.ENCOUNTER_UNSIGNED]: 'Encounter documented but not signed',
  [KINDS.ORDERS_ONLY_UNSIGNED]: 'Orders to sign',
  [KINDS.ENCOUNTER_AWAITING_BILLING]: 'Signed note awaiting billing',
  [KINDS.INTERNAL_REFERRAL]: 'Referral from the team',
  [KINDS.PHONE_CALL]: 'Phone call to document',
  [KINDS.RX_TO_SEND]: 'Prescription to send in iPrescribe',
  [KINDS.RX_TO_CHECK]: 'Sent prescription to check in iPrescribe',
  [KINDS.RX_FILL_PROBLEM]: 'Prescription problem to fix in iPrescribe',
  [KINDS.DRAFT_ORDER_TO_SIGN]: 'Draft order to sign',
  [KINDS.DRAFT_ORDER_RETURNED]: 'Draft order returned to you',
  [KINDS.MED_REC_PREPARED]: 'Medication reconciliation to confirm',
  [KINDS.CARE_PLAN_REVIEW_DUE]: 'Care plan review due'
});

const iso = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

// A due date that has passed is the one thing in here with a deadline of its
// own. Everything else is ordered by age.
const isOverdue = (dueAt, now) => {
  const d = iso(dueAt); if (!d) return false;
  return new Date(d).getTime() < new Date(now).getTime();
};

// Who a viewer is, for the purpose of this list only. Resolved once so every
// item asks the same question of the same answer.
const viewerAbilities = (viewer) => ({
  id: (viewer && viewer.id) || null,
  canCoSignEncounter: clinicalRoles.canCoSignEncounter(viewer),
  canCoSignCarePlan: clinicalRoles.canCoSignCarePlan(viewer),
  canReviewNotes: clinicalRoles.can(viewer, clinicalRoles.CAPABILITIES.NURSING_NOTE),
  canSignBillable: clinicalRoles.can(viewer, clinicalRoles.CAPABILITIES.SIGN_BILLABLE_ENCOUNTER),
  canSignOrdersOnly: clinicalRoles.canSignOrdersOnly(viewer),
  canSubmitBilling: clinicalRoles.canSubmitBilling(viewer),
  // 2026-12-03: the fill check is the care coordinator's list. Providers and
  // RNs may check too, but it is not put in front of them as work.
  checksFills: clinicalRoles.isCoordinator(viewer) && clinicalRoles.can(viewer, clinicalRoles.CAPABILITIES.RX_FILL_CHECK)
});

// A co-signature cannot be self-issued — the route refuses it (CO_SIGN_SELF).
// So the person who signed never sees their own hold as actionable, or the
// inbox offers a button the server will reject.
const notSelf = (v, signerId) => !!v.id && !!signerId && String(v.id) !== String(signerId);

const item = (o) => ({
  kind: o.kind,
  status: o.status || null,
  label: KIND_LABELS[o.kind],
  id: String(o.id),
  clientId: o.clientId != null ? String(o.clientId) : null,
  patientName: o.patientName || null,
  encounterUuid: o.encounterUuid || null,
  at: iso(o.at),
  dueAt: iso(o.dueAt) || null,
  overdue: !!o.overdue,
  actionable: !!o.actionable,
  waitingOn: o.waitingOn,
  detail: o.detail || null,
  // A home care client has no chart in the clinical workspace; their care plan
  // opens on its own page. The screen reads this rather than the service line.
  noChart: !!o.noChart
});

const buildInbox = ({
  viewer, encounterRecords, attestations, orders, carePlanClients, visitLogs, patientNames, now,
  calls, canDocumentCall, clinicianNamesFor, prescriptions, draftOrders, medRecPrepared, today
} = {}) => {
  const at = iso(now) || new Date().toISOString();
  const v = viewerAbilities(viewer);
  const nameOf = (clientId) => (patientNames && patientNames.get
    ? (patientNames.get(String(clientId)) || null)
    : ((patientNames || {})[String(clientId)] || null));
  const attByUuid = new Map((attestations || []).map(a => [String(a.encounterUuid), a]));
  const items = [];

  // 1. A note an RN or LMSW signed as its AUTHOR (owner rule, 2026-09-27):
  //    locked, charge HELD, until a provider — or an LCSW for behavioral
  //    health — adds the clinician addendum that is its billable signature.
  for (const r of (encounterRecords || [])) {
    if (!r || r.coSignStatus !== 'pending') continue;
    const att = attByUuid.get(String(r.encounterUuid)) || null;
    const signerId = att && att.signedBy ? att.signedBy.id : null;
    const signerName = att && att.signedBy ? att.signedBy.name : null;
    items.push(item({
      kind: KINDS.ENCOUNTER_CO_SIGN,
      id: r.encounterUuid, clientId: r.clientId, patientName: nameOf(r.clientId),
      encounterUuid: r.encounterUuid,
      at: (att && att.signedAt) || r.updatedAt || r.date,
      actionable: v.canCoSignEncounter && notSelf(v, signerId),
      waitingOn: v.canCoSignEncounter && notSelf(v, signerId) ? 'you' : 'a provider or an LCSW',
      detail: signerName
        ? `Signed by ${signerName} as the note's author; not billable until a clinician adds the addendum.`
        : 'Not billable until a clinician adds the addendum.'
    }));
  }

  // 2. A standing-order execution. The ONLY item here with a deadline of its
  //    own, so an overdue one sorts to the top.
  for (const o of (orders || [])) {
    // The execution route spreads the co-sign fields onto the order itself
    // (Object.assign(order, auth.coSign)), so they live at the top level.
    // Reading a nested `coSign` object meant no standing-order co-sign ever
    // reached the inbox. The nested shape is still read in case one exists.
    const cs = o ? (o.coSignStatus ? o : o.coSign) : null;
    if (!cs || cs.coSignStatus !== 'pending') continue;
    const executedById = o.executedBy && o.executedBy.id;
    const canAct = v.canCoSignEncounter && notSelf(v, executedById);
    items.push(item({
      kind: KINDS.ORDER_CO_SIGN,
      id: o.id, clientId: o.clientId, patientName: nameOf(o.clientId),
      encounterUuid: o.encounterUuid || null,
      at: o.createdAt || o.at, dueAt: cs.coSignDueAt || null,
      overdue: isOverdue(cs.coSignDueAt, at),
      actionable: canAct,
      waitingOn: canAct ? 'you' : 'the authorizing provider',
      detail: o.executedBy && o.executedBy.name
        ? `Executed by ${o.executedBy.name} under a standing order.`
        : 'Executed under a standing order.'
    }));
  }

  // 3. A care plan waiting on a clinician's co-signature: an IHPC plan an RN
  //    authored, or any plan an LMSW or care coordinator wrote, home care
  //    included. The author's signature is kept; the co-signature completes it.
  for (const c of (carePlanClients || [])) {
    const plan = c && c.carePlan;
    if (!plan || plan.providerCoSignStatus !== 'pending') continue;
    const authorId = plan.authoredById || (plan.authoredBy && plan.authoredBy.id) || null;
    // Line- and author-aware: an RN completes a home care plan, and a clinical
    // one a coordinator or LMSW wrote, never a clinical one an RN wrote.
    const canAct = clinicalRoles.canCompleteCarePlan(viewer, c.serviceLine, plan) && notSelf(v, authorId);
    items.push(item({
      kind: KINDS.CARE_PLAN_CO_SIGN,
      id: `${c.id}:v${plan.version || 1}`, clientId: c.id, patientName: c.name || nameOf(c.id),
      at: plan.authoredAt || plan.updatedAt || null,
      actionable: canAct,
      waitingOn: canAct ? 'you' : 'a clinician',
      noChart: !clinicalRoles.isClinicalLine(c.serviceLine),
      detail: plan.providerCoSignReason || `Version ${plan.version || 1} is written and waiting on a clinician's co-signature.`
    }));
  }

  // 4. A caregiver's skilled note. Session 6 routes it to a clinician BECAUSE
  //    the work was performed under licensed oversight — so the review has to
  //    actually happen, which means somebody has to be able to see it.
  for (const l of (visitLogs || [])) {
    if (!l || l.status !== 'pending_review') continue;
    items.push(item({
      kind: KINDS.VISIT_LOG_REVIEW,
      id: l.id, clientId: l.clientId, patientName: nameOf(l.clientId),
      at: l.submittedAt || l.at || l.createdAt,
      actionable: v.canReviewNotes,
      waitingOn: v.canReviewNotes ? 'you' : 'a clinician',
      detail: l.caregiverName ? `Submitted by ${l.caregiverName}.` : 'A skilled task was documented.'
    }));
  }

  // 5. Filed but unsigned. New on 2026-09-22: filing an H&P stopped claiming
  //    to sign, so a clinician needs to see what she has left open. Only the
  //    clinician who documented it is told it is hers — an unsigned encounter
  //    is not a queue the whole practice works.
  for (const r of (encounterRecords || [])) {
    if (!r) continue;
    if (r.coSignStatus === 'pending') continue;          // already listed above
    if (attByUuid.has(String(r.encounterUuid))) continue; // signed
    if (r.noteStatus === 'voided') continue;              // a discarded draft waits on nobody
    const renderedById = r.renderingProvider && r.renderingProvider.id;
    const isMine = !!v.id && !!renderedById && String(v.id) === String(renderedById);
    // An orders-only visit (2026-11-22) holds orders, not a note. Since
    // 2026-11-30 its ORDERS are signed to close it ("like Epic"), so it waits on
    // the clinician who opened it, but only while it holds a live order: an
    // empty one is deleted, not signed, and waits on nobody. Once somebody
    // writes a note on it, it is a visit again and listed below as one.
    if (r.ordersOnly === true && !r.note) {
      const live = (orders || []).filter(o => o && String(o.encounterUuid) === String(r.encounterUuid) && String(o.status || '') !== 'cancelled');
      if (!live.length) continue;
      const dx = (r.diagnoses || []).length;
      items.push(item({
        kind: KINDS.ORDERS_ONLY_UNSIGNED,
        id: r.encounterUuid, clientId: r.clientId, patientName: nameOf(r.clientId),
        encounterUuid: r.encounterUuid,
        at: r.updatedAt || r.date,
        actionable: isMine && v.canSignOrdersOnly,
        waitingOn: isMine ? 'you' : 'the ordering clinician',
        detail: `${live.length} order${live.length === 1 ? '' : 's'}, ${dx} diagnos${dx === 1 ? 'is' : 'es'}. Sign the orders to close this orders-only visit.`
      }));
      continue;
    }
    items.push(item({
      kind: KINDS.ENCOUNTER_UNSIGNED,
      id: r.encounterUuid, clientId: r.clientId, patientName: nameOf(r.clientId),
      encounterUuid: r.encounterUuid,
      at: r.updatedAt || r.date,
      actionable: isMine && v.canSignBillable,
      waitingOn: isMine ? 'you' : 'the documenting clinician',
      detail: `${(r.diagnoses || []).length} diagnosis code(s), ${(r.services || []).length} service code(s) recorded.`
    }));
  }

  // 6. Signed by the clinician and sent to billing (owner, 2026-09-29):
  //    billing adds the service codes and submits. Waiting on billing — an
  //    admin or a manager — and on nobody clinical.
  for (const r of (encounterRecords || [])) {
    if (!r || r.billingStatus !== 'awaiting_billing' || r.coSignStatus === 'pending') continue;
    const att = attByUuid.get(String(r.encounterUuid)) || null;
    if (!att) continue;
    items.push(item({
      kind: KINDS.ENCOUNTER_AWAITING_BILLING,
      id: r.encounterUuid, clientId: r.clientId, patientName: nameOf(r.clientId),
      encounterUuid: r.encounterUuid,
      at: r.sentToBillingAt || att.signedAt || r.updatedAt,
      actionable: v.canSubmitBilling,
      waitingOn: v.canSubmitBilling ? 'you' : 'billing',
      detail: `Signed by ${(att.signedBy && att.signedBy.name) || 'the clinician'}. ${(r.services || []).length} service code(s) so far.`
    }));
  }

  // 7. A referral to someone on the team (owner, 2026-10-12). It waits on the
  //    one person it was referred to, by name, and only they can act on it:
  //    the accept and complete routes refuse anybody else (REFERRAL_NOT_YOURS).
  //    Everyone else sees it under Everything, so a referral nobody picks up is
  //    visible to the practice rather than sitting in one inbox unseen.
  for (const o of (orders || [])) {
    if (!o || o.orderType !== 'referral') continue;
    const r = o.referral || {};
    if (r.destination !== 'internal' || !['ordered', 'accepted'].includes(o.status)) continue;
    const to = r.assignedTo || {};
    const mine = !!v.id && !!to.id && String(v.id) === String(to.id);
    const from = (o.orderingClinician && o.orderingClinician.name) || 'a colleague';
    items.push(item({
      kind: KINDS.INTERNAL_REFERRAL,
      status: o.status,
      id: o.id, clientId: o.clientId, patientName: nameOf(o.clientId),
      at: o.createdAt,
      actionable: mine,
      waitingOn: mine ? 'you' : (to.name || 'the colleague it was referred to'),
      detail: `${o.status === 'accepted' ? 'Accepted. ' : ''}From ${from}${r.reason ? `: ${r.reason}` : ''}`
    }));
  }

  // 8. A call on the office line with a patient or their POA (owner,
  //    2026-10-19), waiting to be written up as a Phone Call note. Whether the
  //    viewer may write that note type is the SERVER's answer
  //    (`canDocumentCall`, from appointmentTypes.canDocumentType), never a
  //    role list here. It waits on the patient's assigned clinicians by name;
  //    one already opened waits on whoever opened it.
  for (const c of (calls || [])) {
    if (!c || c.pending_summary) continue;
    if (c.status !== 'waiting' && c.status !== 'started') continue;
    const startedByMe = c.status === 'started' && !!v.id && String(c.started_by_id) === String(v.id);
    const names = typeof clinicianNamesFor === 'function' ? clinicianNamesFor(c.client_id) : [];
    const waitingOn = c.status === 'started'
      ? (startedByMe ? 'you' : (c.started_by_name || 'the clinician who opened it'))
      : (canDocumentCall ? 'you' : (names.length ? names.join(', ') : "the patient's clinician"));
    items.push(item({
      kind: KINDS.PHONE_CALL,
      status: c.status,
      id: c.id, clientId: c.client_id, patientName: nameOf(c.client_id),
      at: c.started_at || c.created_at,
      actionable: c.status === 'started' ? startedByMe : !!canDocumentCall,
      waitingOn,
      detail: (c.status === 'started' ? `Opened by ${c.started_by_name || 'a clinician'}, not saved yet. ` : '') + (c.detail || '')
    }));
  }

  // 9. A prescription waiting to be sent in iPrescribe (owner, 2026-11-30).
  //    It waits on the prescriber of record by name, and only they can mark
  //    it: they are the one who sends it (rxTransmission.applyTransmission).
  for (const r of (prescriptions || [])) {
    if (!r || r.transmission !== 'pending') continue;
    const holder = r.prescriber || {};
    const mine = !!v.id && !!holder.id && String(v.id) === String(holder.id);
    const by = r.enteredBy && r.enteredBy.id && String(r.enteredBy.id) !== String(holder.id) ? r.enteredBy.name : null;
    const what = [r.drug, r.strength, r.dose].filter(Boolean).join(' ');
    items.push(item({
      kind: KINDS.RX_TO_SEND,
      status: r.entryMode === 'request' ? 'request' : 'prescription',
      id: r.id, clientId: r.clientId, patientName: nameOf(r.clientId),
      at: r.createdAt,
      actionable: mine,
      waitingOn: mine ? 'you' : (holder.name || 'the prescriber'),
      detail: `${r.kind === 'refill' ? 'Refill' : r.kind === 'change' ? 'Change' : 'New'}: ${what}${by ? ` · ${r.entryMode === 'request' ? 'requested' : 'entered'} by ${by}` : ''}`
    }));
  }

  // 10. A sent prescription nobody has checked in iPrescribe yet, and a
  //     problem the check found (owner, 2026-12-03). The check waits on the
  //     care coordinator; a problem waits on the prescriber of record by name,
  //     the only person who can fix it in iPrescribe.
  for (const r of (prescriptions || [])) {
    if (!r || r.transmission !== 'sent') continue;
    const what = [r.drug, r.strength, r.dose].filter(Boolean).join(' ');
    const fc = r.fillCheck || null;
    const holder = r.prescriber || {};
    if (fc && fc.result === 'problem') {
      const mine = !!v.id && !!holder.id && String(v.id) === String(holder.id);
      items.push(item({
        kind: KINDS.RX_FILL_PROBLEM, status: fc.problem || 'problem',
        id: r.id, clientId: r.clientId, patientName: nameOf(r.clientId),
        at: fc.at, actionable: mine,
        waitingOn: mine ? 'you' : (holder.name || 'the prescriber'),
        detail: `${what}: ${fc.note || ''}${fc.by && fc.by.name ? ` · found by ${fc.by.name}` : ''}`
      }));
    } else if ((!fc || fc.result === 'resolved') && v.checksFills) {
      items.push(item({
        kind: KINDS.RX_TO_CHECK, status: fc ? 'recheck' : 'new',
        id: r.id, clientId: r.clientId, patientName: nameOf(r.clientId),
        at: (fc && fc.at) || r.sentAt || r.createdAt, actionable: true, waitingOn: 'you',
        detail: `${what}${fc ? ` · resolved by ${(fc.by && fc.by.name) || 'the prescriber'}: ${fc.note || ''}` : ` · sent by ${(r.sentBy && r.sentBy.name) || holder.name || 'the prescriber'}`}`
      }));
    }
  }

  // 11. A draft order the care coordinator prepared (owner, 2026-12-03). It
  //     waits on the clinician it names; anyone who could place that order may
  //     sign it (clinicalRoles.canSignDraftOrder), so cover works. A RETURNED
  //     draft waits on the coordinator who wrote it.
  for (const d of (draftOrders || [])) {
    if (!d) continue;
    if (d.status === 'awaiting_signature') {
      const signer = d.signer || {};
      const mine = !!v.id && String(v.id) === String(signer.id);
      items.push(item({
        kind: KINDS.DRAFT_ORDER_TO_SIGN, status: d.orderType || null,
        id: d.id, clientId: d.clientId, patientName: nameOf(d.clientId), encounterUuid: null,
        at: d.updatedAt || d.preparedAt,
        // On "Waiting on me" for the clinician it names. Anyone else who could
        // sign it covers from the chart's Orders tab.
        actionable: mine && clinicalRoles.canSignDraftOrder(viewer, d),
        waitingOn: mine ? 'you' : (signer.name || 'a clinician'),
        detail: `${d.summary || 'Order'} · drafted by ${(d.preparedBy && d.preparedBy.name) || 'the coordinator'}`
      }));
    } else if (d.status === 'returned') {
      const prep = d.preparedBy || {};
      const mine = !!v.id && String(v.id) === String(prep.id);
      items.push(item({
        kind: KINDS.DRAFT_ORDER_RETURNED, status: d.orderType || null,
        id: d.id, clientId: d.clientId, patientName: nameOf(d.clientId), encounterUuid: null,
        at: (d.returned && d.returned.at) || d.updatedAt,
        actionable: mine,
        waitingOn: mine ? 'you' : (prep.name || 'the coordinator'),
        detail: `${d.summary || 'Order'} · ${(d.returned && d.returned.by && d.returned.by.name) || 'A clinician'}: ${(d.returned && d.returned.reason) || ''}`
      }));
    }
  }

  // 12. A reconciliation the coordinator prepared, waiting for an RN or a
  //     provider to confirm it (owner, 2026-12-03). Anyone who reconciles may.
  for (const m of (medRecPrepared || [])) {
    if (!m || !m.clientId) continue;
    const canConfirm = clinicalRoles.can(viewer, clinicalRoles.CAPABILITIES.MED_REC);
    items.push(item({
      kind: KINDS.MED_REC_PREPARED, id: `medrec:${m.clientId}`, clientId: m.clientId, patientName: nameOf(m.clientId),
      at: m.preparedAt, actionable: canConfirm,
      waitingOn: canConfirm ? 'you' : 'an RN or a provider',
      detail: `${m.count || 0} medication${m.count === 1 ? '' : 's'} · prepared by ${(m.preparedBy && m.preparedBy.name) || 'the coordinator'}`
    }));
  }

  // 13. A care plan due for review (owner, 2026-12-04). The due date is
  //     carePlanReview's answer, the same one the Care Plan tab shows. Overdue
  //     sorts to the top; due soon (within two weeks) is listed so the visit
  //     can be booked before it lapses. It is a clinician's judgement:
  //     actionable for someone who may SIGN a care plan (provider, RN, LCSW)
  //     and is on this patient's care team or wrote the plan. An author who
  //     cannot sign (coordinator, LMSW) sees it but does not record it, since
  //     a review carries no co-signature. A plan still waiting on a co-signature is not
  //     listed here; that item is already in the inbox.
  const reviewToday = /^\d{4}-\d{2}-\d{2}$/.test(String(today || '')) ? today : at.slice(0, 10);
  const canAuthor = clinicalRoles.can(viewer, clinicalRoles.CAPABILITIES.CARE_PLAN_SIGN);
  for (const c of (carePlanClients || [])) {
    if (!carePlanReview.isTracked(c)) continue;
    const plan = c.carePlan;
    if (plan.providerCoSignStatus === 'pending') continue;
    const due = carePlanReview.dueFor(c);
    const state = due && carePlanReview.stateFor(due.dueDate, reviewToday);
    if (!state) continue;
    const authorId = plan.authoredById || (plan.authoredBy && plan.authoredBy.id) || null;
    const onTeam = !!v.id && (patientScope.careTeamIds(c).includes(String(v.id)) || String(authorId || '') === String(v.id));
    const canAct = canAuthor && onTeam;
    const authorName = (typeof plan.authoredBy === 'string' ? plan.authoredBy : (plan.authoredBy && plan.authoredBy.name)) || plan.rnName || null;
    items.push(item({
      kind: KINDS.CARE_PLAN_REVIEW_DUE, status: state,
      id: `review:${c.id}:v${plan.version || 1}:${due.dueDate}`, clientId: c.id, patientName: c.name || nameOf(c.id),
      at: `${due.dueDate}T12:00:00Z`, dueAt: `${due.dueDate}T12:00:00Z`,
      overdue: state === 'overdue',
      actionable: canAct,
      waitingOn: canAct ? 'you' : (authorName || 'the care team'),
      noChart: !clinicalRoles.isClinicalLine(c.serviceLine),
      detail: carePlanReview.describe(due, reviewToday)
    }));
  }

  // Overdue first, then oldest first: the thing that has been waiting longest
  // is the thing most likely to have been forgotten.
  items.sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    const ta = a.at ? new Date(a.at).getTime() : 0;
    const tb = b.at ? new Date(b.at).getTime() : 0;
    return ta - tb;
  });

  const counts = { total: items.length, actionable: items.filter(i => i.actionable).length, overdue: items.filter(i => i.overdue).length };
  for (const k of Object.values(KINDS)) counts[k] = items.filter(i => i.kind === k).length;
  return { items, counts };
};

module.exports = { KINDS, KIND_LABELS, buildInbox, viewerAbilities, isOverdue };
