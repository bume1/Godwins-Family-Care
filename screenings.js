// screenings.js — recording a screening result on an encounter (owner, 2026-10-11)
//
// A social worker's standing-order work is mostly screening: PHQ-9, GAD-7, a
// social-needs (SDOH) screen. Until now there was nowhere to record one. The
// standing-order machinery permitted a `screening` order type, and
// `buildOrder` refused it, so a screening protocol could be signed and never
// executed.
//
// A screening is not an order. Nothing is sent anywhere and nothing comes
// back: it is administered and scored in the same visit. So it is its own
// record on the encounter, and a standing order (when one is named) is the
// authority it was given under, exactly as for an order.
//
// ⚠️ THE INSTRUMENTS THEMSELVES ARE OPENEMR'S (owner, 2026-09-23: "OpenEMR
// already has these templates so I don't want to recreate but add"). This
// module records the TOTAL and what it means. It does not rebuild the
// questions. The one item it asks for separately is PHQ-9 item 9, because a
// positive answer there is a safety question that cannot wait for someone to
// open the template.

const INSTRUMENTS = Object.freeze({
  phq2: {
    key: 'phq2', label: 'PHQ-2', min: 0, max: 6,
    // A score of 3 or more is a positive screen, followed by a PHQ-9.
    bands: [{ upTo: 2, label: 'Negative' }, { upTo: 6, label: 'Positive: complete a PHQ-9' }],
    positiveFrom: 3
  },
  phq9: {
    key: 'phq9', label: 'PHQ-9', min: 0, max: 27,
    bands: [
      { upTo: 4, label: 'Minimal' }, { upTo: 9, label: 'Mild' }, { upTo: 14, label: 'Moderate' },
      { upTo: 19, label: 'Moderately severe' }, { upTo: 27, label: 'Severe' }
    ],
    positiveFrom: 10,
    asksItem9: true
  },
  gad7: {
    key: 'gad7', label: 'GAD-7', min: 0, max: 21,
    bands: [{ upTo: 4, label: 'Minimal' }, { upTo: 9, label: 'Mild' }, { upTo: 14, label: 'Moderate' }, { upTo: 21, label: 'Severe' }],
    positiveFrom: 10
  },
  // ── Geriatric assessments (owner, 2026-12-05: "all the proper forms during
  // assessment"). The same rule as above: the questions are the instrument's
  // own, administered from the published form or OpenEMR's template, and this
  // records the TOTAL and what it means. On four of them a LOWER score is the
  // concern, so `positiveUpTo` marks the cut-off from below.
  minicog: {
    key: 'minicog', label: 'Mini-Cog', min: 0, max: 5,
    // 3-word recall (0–3) + clock draw (0 or 2). Under 3 screens positive.
    bands: [{ upTo: 2, label: 'Positive: possible cognitive impairment, evaluate further' }, { upTo: 5, label: 'Negative' }],
    positiveUpTo: 2, lowerIsWorse: true,
    hint: 'Word recall (0–3) plus clock draw (0 or 2).'
  },
  steadi: {
    key: 'steadi', label: 'Fall risk (STEADI Stay Independent)', min: 0, max: 14,
    // CDC STEADI self-check: 4 or more is at risk of falling.
    bands: [{ upTo: 3, label: 'Not at increased risk' }, { upTo: 14, label: 'At risk of falling: complete a fall risk assessment' }],
    positiveFrom: 4,
    hint: 'The 12-question CDC brochure, 0–14.'
  },
  katz: {
    key: 'katz', label: 'Katz ADL', min: 0, max: 6,
    bands: [{ upTo: 2, label: 'Severe functional impairment' }, { upTo: 4, label: 'Moderate functional impairment' },
      { upTo: 5, label: 'Needs help with one activity' }, { upTo: 6, label: 'Independent in all six activities' }],
    positiveUpTo: 5, lowerIsWorse: true,
    hint: 'One point for each activity done independently.'
  },
  lawton: {
    key: 'lawton', label: 'Lawton IADL', min: 0, max: 8,
    bands: [{ upTo: 7, label: 'Needs help with one or more daily tasks' }, { upTo: 8, label: 'Independent in all eight' }],
    positiveUpTo: 7, lowerIsWorse: true,
    hint: 'One point for each task done independently.'
  },
  braden: {
    key: 'braden', label: 'Braden (pressure injury risk)', min: 6, max: 23,
    bands: [{ upTo: 9, label: 'Very high risk' }, { upTo: 12, label: 'High risk' }, { upTo: 14, label: 'Moderate risk' },
      { upTo: 18, label: 'Mild risk' }, { upTo: 23, label: 'Not at risk' }],
    positiveUpTo: 18, lowerIsWorse: true,
    hint: 'Six subscales, 6–23.'
  },
  mnasf: {
    key: 'mnasf', label: 'Nutrition (MNA-SF)', min: 0, max: 14,
    bands: [{ upTo: 7, label: 'Malnourished' }, { upTo: 11, label: 'At risk of malnutrition' }, { upTo: 14, label: 'Normal nutritional status' }],
    positiveUpTo: 11, lowerIsWorse: true,
    hint: 'Mini Nutritional Assessment short form, 0–14.'
  },
  sdoh: {
    key: 'sdoh', label: 'Social needs (SDOH)', min: null, max: null,
    // No score: a list of the needs the client named. Any need is positive.
    needs: ['food', 'housing', 'transportation', 'utilities', 'safety', 'caregiving', 'financial', 'isolation']
  }
});
const INSTRUMENT_KEYS = Object.freeze(Object.keys(INSTRUMENTS));
const NEED_LABELS = Object.freeze({
  food: 'Food', housing: 'Housing', transportation: 'Transportation', utilities: 'Utilities',
  safety: 'Personal safety', caregiving: 'Caregiver support', financial: 'Money / bills', isolation: 'Loneliness / isolation'
});

const bandFor = (inst, score) => {
  const b = (inst.bands || []).find(x => score <= x.upTo);
  return b ? b.label : null;
};

const toInt = (v) => {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
};

// The input → a stored row, or a refusal. Pure.
const buildScreening = ({ id, clientId, encounterUuid, input, actor, at, standingOrderRef, authorizedBy }) => {
  const i = input || {};
  const inst = INSTRUMENTS[String(i.instrument || '').trim()];
  if (!inst) return { error: `Choose a screening: ${INSTRUMENT_KEYS.map(k => INSTRUMENTS[k].label).join(', ')}`, code: 'SCREENING_BAD_INSTRUMENT' };
  const row = {
    id, clientId, encounterUuid: String(encounterUuid),
    instrument: inst.key, label: inst.label,
    score: null, interpretation: null, positive: false, needs: [], item9: null,
    notes: String(i.notes || '').trim().slice(0, 2000),
    recordedBy: actor ? { id: actor.id, name: actor.name || null, clinicalRole: actor.clinicalRole || null, licenseLevel: actor.licenseLevel || null } : null,
    authority: standingOrderRef ? 'standing_order' : 'direct',
    standingOrder: standingOrderRef || null,
    authorizedBy: authorizedBy || null,
    at: at || new Date().toISOString()
  };
  if (inst.key === 'sdoh') {
    const raw = Array.isArray(i.needs) ? i.needs.map(x => String(x).trim()) : [];
    const unknown = raw.filter(n => !inst.needs.includes(n));
    if (unknown.length) return { error: `${unknown.join(', ')} is not a need on this screen. Choose from: ${inst.needs.map(n => NEED_LABELS[n]).join(', ')}.`, code: 'SCREENING_BAD_NEED' };
    row.needs = Array.from(new Set(raw));
    row.positive = row.needs.length > 0;
    row.interpretation = row.positive ? `Needs named: ${row.needs.map(n => NEED_LABELS[n]).join(', ')}` : 'No needs named';
    return { screening: row };
  }
  const score = toInt(i.score);
  if (score === null) return { error: `Enter the ${inst.label} total score.`, code: 'SCREENING_NO_SCORE' };
  if (Number.isNaN(score) || score < inst.min || score > inst.max) {
    return { error: `A ${inst.label} total is a whole number from ${inst.min} to ${inst.max}.`, code: 'SCREENING_BAD_SCORE' };
  }
  row.score = score;
  row.interpretation = bandFor(inst, score);
  row.positive = inst.positiveUpTo !== undefined ? score <= inst.positiveUpTo : score >= inst.positiveFrom;
  if (inst.asksItem9) {
    // Item 9 (thoughts of being better off dead or of self-harm) is answered
    // 0–3. It is REQUIRED: a PHQ-9 recorded without it would let a positive
    // answer pass unseen.
    const item9 = toInt(i.item9);
    if (item9 === null) return { error: 'Enter the answer to PHQ-9 item 9 (thoughts of self-harm), 0 to 3.', code: 'SCREENING_ITEM9_REQUIRED' };
    if (Number.isNaN(item9) || item9 < 0 || item9 > 3) return { error: 'PHQ-9 item 9 is answered 0 to 3.', code: 'SCREENING_BAD_ITEM9' };
    if (item9 > score) return { error: 'Item 9 cannot be more than the total score.', code: 'SCREENING_BAD_ITEM9' };
    row.item9 = item9;
  }
  return { screening: row };
};

// Whether this result needs a risk assessment before the visit is closed.
// Item 9 above 0 is the one answer that must never wait.
const needsRiskAssessment = (row) => !!(row && row.instrument === 'phq9' && Number(row.item9) > 0);

// One line per result, for the note in OpenEMR and the encounter view.
const describe = (row) => {
  if (!row) return '';
  if (row.instrument === 'sdoh') return `${row.label}: ${row.interpretation}`;
  const parts = [`${row.label} ${row.score}/${INSTRUMENTS[row.instrument].max} (${row.interpretation})`];
  if (row.item9 != null) parts.push(`item 9: ${row.item9}`);
  return parts.join(', ');
};

// The catalog served to the page, so it never restates the ranges.
const catalog = () => INSTRUMENT_KEYS.map(k => {
  const inst = INSTRUMENTS[k];
  return {
    key: inst.key, label: inst.label, min: inst.min, max: inst.max, asksItem9: !!inst.asksItem9,
    lowerIsWorse: !!inst.lowerIsWorse, hint: inst.hint || null,
    needs: inst.needs ? inst.needs.map(n => ({ key: n, label: NEED_LABELS[n] })) : null
  };
});

module.exports = { INSTRUMENTS, INSTRUMENT_KEYS, NEED_LABELS, buildScreening, needsRiskAssessment, describe, catalog };
