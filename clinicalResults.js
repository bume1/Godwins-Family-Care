// clinicalResults.js — Session 4.10, Scope C
//
// WHY. Before this session "resulted" was a status label a human clicked. No
// value was stored, there was no inbox, and `acknowledgeAbnormalResult` had
// existed as a capability since Session 4.8 WITH NO ROUTE BEHIND IT — a
// permission nothing could exercise, which is the same class of inert field the
// competency ceiling was.
//
// With results arriving by fax to one person's phone, the two realistic harms
// are an ABNORMAL RESULT NOBODY WITH AUTHORITY EVER SAW, and A RESULT THAT NEVER
// ARRIVED THAT NOBODY NOTICED WAS MISSING. The inbox addresses the first; the
// overdue list (orderRequisitions.js) addresses the second. Neither is a report
// — both are worklists that empty.
//
// STRUCTURED VALUES AND LOINC ARE OUT OF SCOPE. The PDF is the record; the
// INTERPRETATION FLAG drives the routing. That is a deliberate boundary: a
// half-parsed lab value is worse than an unparsed PDF, because somebody trends
// it.

'use strict';

const roles = require('./clinicalRoles');

// ---- The interpretation flag -------------------------------------------
// Three values, because three different things happen. `critical` pages
// somebody; `abnormal` requires a follow-up note saying what is being done;
// `normal` is acknowledged by any provider so the inbox can actually empty.
const INTERPRETATIONS = Object.freeze(['normal', 'abnormal', 'critical']);
const INTERPRETATION_LABELS = Object.freeze({
  normal: 'Normal', abnormal: 'Abnormal', critical: 'Critical'
});
// Which interpretations need the ACKNOWLEDGE_ABNORMAL_RESULT capability, and a
// follow-up note with them.
const CLINICAL_JUDGEMENT_INTERPRETATIONS = Object.freeze(['abnormal', 'critical']);
const needsClinicalJudgement = (i) => CLINICAL_JUDGEMENT_INTERPRETATIONS.includes(String(i || ''));

// Where a received document files in the chart, by what it is. NOT Google
// Drive: Drive is not configured, and a record RECEIVED FOR CARE belongs in the
// chart by the document-routing rule in the OpenEMR setup guide.
const CATEGORY_BY_ORDER_TYPE = Object.freeze({
  lab: '/Lab Report',
  imaging: '/Imaging',
  procedure: '/Lab Report',
  referral: '/Consult',
  dme: '/Orders'
});
// An inbound document that matches no order — a hospital discharge summary, a
// result from an outside provider. It is still a received record.
const UNMATCHED_CATEGORY = '/Medical Record';
const categoryFor = (orderType) => CATEGORY_BY_ORDER_TYPE[String(orderType || '')] || UNMATCHED_CATEGORY;

// ---- Escalation and overdue clocks ------------------------------------
// Owner-confirmed. Named constants: the numbers are a clinical policy decision
// and changing one must be a one-line edit, not a hunt through a handler.
const ABNORMAL_ESCALATION_BUSINESS_DAYS = 1;
// Clinical P&P manual 11.6: a critical value not acted on within fifteen
// minutes escalates. Expressed in hours so the existing arithmetic holds.
const CRITICAL_ESCALATION_HOURS = 0.25;
const HOUR_MS = 3600000;

// BUSINESS days, not calendar days, and that is the whole reason this function
// exists rather than a multiplication. An abnormal result attached on a Friday
// afternoon is not two days old on Sunday: nobody was in the office, and an
// escalation that fires over a weekend teaches people to ignore escalations.
// Saturday and Sunday are skipped. Public holidays are NOT modelled — that
// needs a calendar the app does not have, and treating one holiday as a working
// day errs toward escalating slightly early, which is the safe direction.
const businessDaysBetween = (fromIso, toIso) => {
  const a = new Date(fromIso);
  const b = new Date(toIso);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b <= a) return 0;
  let count = 0;
  // Walk in whole 24h steps from the attach instant. Each step that lands on a
  // weekday in the PRACTICE zone counts — the server is pinned to Eastern, so
  // getDay() here is Georgia's day.
  const cursor = new Date(a.getTime());
  while (cursor.getTime() + 86400000 <= b.getTime()) {
    cursor.setTime(cursor.getTime() + 86400000);
    const day = cursor.getDay();
    if (day !== 0 && day !== 6) count++;
  }
  return count;
};

const isEscalated = (result, now) => {
  if (!result || result.acknowledgedAt) return false;
  const at = result.receivedAt || result.createdAt;
  if (!at) return false;
  const nowIso = (now && new Date(now).toISOString()) || new Date().toISOString();
  if (result.interpretation === 'critical') {
    return (new Date(nowIso).getTime() - new Date(at).getTime()) >= CRITICAL_ESCALATION_HOURS * HOUR_MS;
  }
  if (result.interpretation === 'abnormal') {
    return businessDaysBetween(at, nowIso) >= ABNORMAL_ESCALATION_BUSINESS_DAYS;
  }
  // A normal result is not escalated to admin. It waits to be acknowledged; it
  // is not an emergency that nobody looked at it yet.
  return false;
};

// ---- Building a result row ---------------------------------------------
const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(new Date(`${v}T12:00:00Z`).getTime());

// WHO THIS RESULT IS FOR. Under a standing order the ordering clinician of
// record is the AUTHORIZING PROVIDER, not the nurse who executed it — Session
// 4.8 already files the order that way, so this reads the order's own
// orderingClinician rather than re-deriving the rule. Re-deriving it is how the
// inbox would start routing a critical result to a nurse who cannot act on it.
const routeToFor = (order) => {
  const oc = (order && order.orderingClinician) || {};
  return {
    userId: oc.id || null,
    name: oc.name || null,
    npi: oc.npi || null,
    // Named so a reader of the row can see WHY it went where it went without
    // opening the order.
    via: order && order.authority === 'standing_order' ? 'authorizing_provider' : 'ordering_clinician',
    standingOrderId: (order && order.standingOrder && order.standingOrder.id) || null
  };
};

// ---- Key lab values (owner, 2026-11-30; rebuilt 2026-12-05) -------------
// The report is still the record. What staff ENTER beside it is a fixed list of
// the analytes a primary care and psychiatric practice follows over time, so a
// chart can show a trend (an A1c going 8.1, 7.6, 7.0) against its reference
// range and goal without anyone opening three PDFs. A fixed catalog, never free
// text, so the same test always lands in the same row. Units are fixed per test.
//
// FLAGS ARE COMPUTED, NOT CHOSEN (owner review, 2026-12-05). Each value is
// stored with the reference range it was judged against: the range printed on
// the report when staff type it, otherwise the catalog's adult range below. The
// flag follows from the number and the range (H/L), or from the critical limits
// (HH/LL). A hand-picked flag drifted from the number and could not be audited.
//
// The ranges are typical adult ranges as Quest Diagnostics prints them; a lab's
// own range on the report always wins, which is why the entry form pre-fills
// these and lets staff overwrite them. `sex` ranges apply when the chart records
// the patient's sex. Critical limits are the common laboratory critical-call
// values. `goal` is a common treatment target drawn as a line on the trend
// (A1c below 7%, ADA Standards of Care; LDL below 100 mg/dL); it never changes
// the flag. Plausibility (min/max) only catches a typo.
// Care team only; the patient portal never receives values.
const LAB_PANELS = Object.freeze([
  { key: 'diabetes', label: 'Diabetes' },
  { key: 'lipids', label: 'Lipid panel' },
  { key: 'cmp', label: 'Metabolic panel (BMP/CMP)' },
  { key: 'liver', label: 'Liver panel (LFTs)' },
  { key: 'cbc', label: 'CBC' },
  { key: 'thyroid', label: 'Thyroid' },
  { key: 'minerals', label: 'Minerals and vitamins' },
  { key: 'kidney', label: 'Kidney and urine' },
  { key: 'psych', label: 'Psychiatric medication monitoring' },
  { key: 'other', label: 'Other' }
]);
const LAB_VALUE_CATALOG = Object.freeze([
  // Diabetes
  { key: 'a1c', panel: 'diabetes', label: 'Hemoglobin A1c', unit: '%', min: 2, max: 25, refHigh: 5.6, goal: { below: 7, label: 'Goal <7%' } },
  { key: 'glucose', panel: 'diabetes', label: 'Glucose', unit: 'mg/dL', min: 10, max: 2000, refLow: 65, refHigh: 99, criticalLow: 50, criticalHigh: 400 },
  // Lipids
  { key: 'total_cholesterol', panel: 'lipids', label: 'Total cholesterol', unit: 'mg/dL', min: 20, max: 2000, refHigh: 199 },
  { key: 'ldl', panel: 'lipids', label: 'LDL cholesterol', unit: 'mg/dL', min: 1, max: 1000, refHigh: 99, goal: { below: 100, label: 'Goal <100' } },
  { key: 'hdl', panel: 'lipids', label: 'HDL cholesterol', unit: 'mg/dL', min: 1, max: 300, refLow: 40, sex: { F: { refLow: 50 }, M: { refLow: 40 } } },
  { key: 'triglycerides', panel: 'lipids', label: 'Triglycerides', unit: 'mg/dL', min: 5, max: 10000, refHigh: 149 },
  { key: 'non_hdl', panel: 'lipids', label: 'Non-HDL cholesterol', unit: 'mg/dL', min: 1, max: 2000, refHigh: 129 },
  // Metabolic panel
  { key: 'sodium', panel: 'cmp', label: 'Sodium', unit: 'mmol/L', min: 90, max: 200, refLow: 135, refHigh: 146, criticalLow: 120, criticalHigh: 160 },
  { key: 'potassium', panel: 'cmp', label: 'Potassium', unit: 'mmol/L', min: 1, max: 12, refLow: 3.5, refHigh: 5.3, criticalLow: 2.8, criticalHigh: 6.2 },
  { key: 'chloride', panel: 'cmp', label: 'Chloride', unit: 'mmol/L', min: 50, max: 160, refLow: 98, refHigh: 110 },
  { key: 'co2', panel: 'cmp', label: 'Carbon dioxide (CO2)', unit: 'mmol/L', min: 2, max: 60, refLow: 20, refHigh: 32, criticalLow: 10, criticalHigh: 40 },
  { key: 'bun', panel: 'cmp', label: 'BUN', unit: 'mg/dL', min: 1, max: 300, refLow: 7, refHigh: 25 },
  { key: 'creatinine', panel: 'cmp', label: 'Creatinine', unit: 'mg/dL', min: 0.05, max: 30, refLow: 0.5, refHigh: 1.29, sex: { F: { refLow: 0.5, refHigh: 1.05 }, M: { refLow: 0.6, refHigh: 1.29 } } },
  { key: 'egfr', panel: 'cmp', label: 'eGFR', unit: 'mL/min/1.73m2', min: 1, max: 200, refLow: 60 },
  { key: 'calcium', panel: 'cmp', label: 'Calcium', unit: 'mg/dL', min: 2, max: 25, refLow: 8.6, refHigh: 10.3, criticalLow: 6.5, criticalHigh: 13 },
  { key: 'total_protein', panel: 'cmp', label: 'Total protein', unit: 'g/dL', min: 1, max: 20, refLow: 6.1, refHigh: 8.1 },
  { key: 'albumin', panel: 'cmp', label: 'Albumin', unit: 'g/dL', min: 0.5, max: 10, refLow: 3.6, refHigh: 5.1 },
  // Liver panel
  { key: 'ast', panel: 'liver', label: 'AST', unit: 'U/L', min: 1, max: 20000, refLow: 10, refHigh: 40, sex: { F: { refLow: 10, refHigh: 35 }, M: { refLow: 10, refHigh: 40 } } },
  { key: 'alt', panel: 'liver', label: 'ALT', unit: 'U/L', min: 1, max: 20000, refLow: 6, refHigh: 46, sex: { F: { refLow: 6, refHigh: 29 }, M: { refLow: 9, refHigh: 46 } } },
  { key: 'alk_phos', panel: 'liver', label: 'Alkaline phosphatase', unit: 'U/L', min: 1, max: 5000, refLow: 37, refHigh: 153 },
  { key: 'bilirubin_total', panel: 'liver', label: 'Bilirubin, total', unit: 'mg/dL', min: 0.05, max: 60, refLow: 0.2, refHigh: 1.2 },
  { key: 'bilirubin_direct', panel: 'liver', label: 'Bilirubin, direct', unit: 'mg/dL', min: 0, max: 40, refHigh: 0.2 },
  { key: 'ggt', panel: 'liver', label: 'GGT', unit: 'U/L', min: 1, max: 5000, refLow: 3, refHigh: 70, sex: { F: { refLow: 3, refHigh: 55 }, M: { refLow: 3, refHigh: 70 } } },
  // CBC
  { key: 'wbc', panel: 'cbc', label: 'WBC', unit: 'thousand/uL', min: 0.1, max: 500, refLow: 3.8, refHigh: 10.8, criticalLow: 2, criticalHigh: 30 },
  { key: 'rbc', panel: 'cbc', label: 'RBC', unit: 'million/uL', min: 0.5, max: 10, refLow: 3.8, refHigh: 5.8, sex: { F: { refLow: 3.8, refHigh: 5.1 }, M: { refLow: 4.2, refHigh: 5.8 } } },
  { key: 'hemoglobin', panel: 'cbc', label: 'Hemoglobin', unit: 'g/dL', min: 1, max: 30, refLow: 11.7, refHigh: 17.1, criticalLow: 7, criticalHigh: 20, sex: { F: { refLow: 11.7, refHigh: 15.5 }, M: { refLow: 13.2, refHigh: 17.1 } } },
  { key: 'hematocrit', panel: 'cbc', label: 'Hematocrit', unit: '%', min: 3, max: 80, refLow: 35, refHigh: 50, criticalLow: 20, criticalHigh: 60, sex: { F: { refLow: 35, refHigh: 45 }, M: { refLow: 38.5, refHigh: 50 } } },
  { key: 'mcv', panel: 'cbc', label: 'MCV', unit: 'fL', min: 40, max: 150, refLow: 80, refHigh: 100 },
  { key: 'rdw', panel: 'cbc', label: 'RDW', unit: '%', min: 5, max: 40, refLow: 11, refHigh: 15 },
  { key: 'platelets', panel: 'cbc', label: 'Platelets', unit: 'thousand/uL', min: 1, max: 3000, refLow: 140, refHigh: 400, criticalLow: 20, criticalHigh: 1000 },
  { key: 'anc', panel: 'cbc', label: 'Absolute neutrophils (ANC)', unit: 'cells/uL', min: 0, max: 100000, refLow: 1500, refHigh: 7800, criticalLow: 500 },
  { key: 'lymphocytes_abs', panel: 'cbc', label: 'Absolute lymphocytes', unit: 'cells/uL', min: 0, max: 100000, refLow: 850, refHigh: 3900 },
  // Thyroid
  { key: 'tsh', panel: 'thyroid', label: 'TSH', unit: 'mIU/L', min: 0.001, max: 500, refLow: 0.4, refHigh: 4.5 },
  { key: 'free_t4', panel: 'thyroid', label: 'Free T4', unit: 'ng/dL', min: 0.05, max: 15, refLow: 0.8, refHigh: 1.8 },
  // Minerals and vitamins
  { key: 'magnesium', panel: 'minerals', label: 'Magnesium', unit: 'mg/dL', min: 0.2, max: 15, refLow: 1.5, refHigh: 2.5, criticalLow: 1, criticalHigh: 4.9 },
  { key: 'phosphorus', panel: 'minerals', label: 'Phosphorus', unit: 'mg/dL', min: 0.2, max: 20, refLow: 2.5, refHigh: 4.5, criticalLow: 1 },
  { key: 'vitamin_d', panel: 'minerals', label: 'Vitamin D, 25-OH', unit: 'ng/mL', min: 1, max: 300, refLow: 30, refHigh: 100 },
  { key: 'b12', panel: 'minerals', label: 'Vitamin B12', unit: 'pg/mL', min: 20, max: 10000, refLow: 200, refHigh: 1100 },
  { key: 'folate', panel: 'minerals', label: 'Folate', unit: 'ng/mL', min: 0.1, max: 100, refLow: 5.4 },
  { key: 'ferritin', panel: 'minerals', label: 'Ferritin', unit: 'ng/mL', min: 1, max: 100000, refLow: 16, refHigh: 380, sex: { F: { refLow: 16, refHigh: 154 }, M: { refLow: 38, refHigh: 380 } } },
  // Kidney and urine
  { key: 'uacr', panel: 'kidney', label: 'Urine albumin/creatinine ratio', unit: 'mg/g', min: 0, max: 20000, refHigh: 29 },
  { key: 'uric_acid', panel: 'kidney', label: 'Uric acid', unit: 'mg/dL', min: 0.5, max: 30, refLow: 2.5, refHigh: 8, sex: { F: { refLow: 2.5, refHigh: 7 }, M: { refLow: 4, refHigh: 8 } } },
  // Psychiatric medication monitoring. Drug levels carry the usual therapeutic
  // range as the reference range; the metabolic monitoring an antipsychotic
  // needs (A1c, glucose, lipids) and lithium's (TSH, calcium, creatinine, eGFR)
  // are the entries above.
  { key: 'lithium', panel: 'psych', label: 'Lithium level', unit: 'mmol/L', min: 0, max: 10, refLow: 0.6, refHigh: 1.2, criticalHigh: 2 },
  { key: 'valproate', panel: 'psych', label: 'Valproic acid level', unit: 'mcg/mL', min: 0, max: 500, refLow: 50, refHigh: 100, criticalHigh: 150 },
  { key: 'carbamazepine', panel: 'psych', label: 'Carbamazepine level', unit: 'mcg/mL', min: 0, max: 100, refLow: 4, refHigh: 12, criticalHigh: 15 },
  { key: 'clozapine', panel: 'psych', label: 'Clozapine level', unit: 'ng/mL', min: 0, max: 5000, refLow: 350, refHigh: 600, criticalHigh: 1000 },
  { key: 'prolactin', panel: 'psych', label: 'Prolactin', unit: 'ng/mL', min: 0, max: 5000, refLow: 2, refHigh: 29, sex: { F: { refLow: 3, refHigh: 30 }, M: { refLow: 2, refHigh: 18 } } },
  // Other
  { key: 'inr', panel: 'other', label: 'INR', unit: '', min: 0.5, max: 20, refLow: 0.9, refHigh: 1.1, criticalHigh: 5 },
  { key: 'psa', panel: 'other', label: 'PSA, total', unit: 'ng/mL', min: 0, max: 10000, refHigh: 4 }
]);
// H/L outside the reference range; HH/LL past a critical limit.
const LAB_VALUE_FLAGS = Object.freeze(['H', 'L', 'HH', 'LL']);
const LAB_FLAG_LABELS = Object.freeze({ H: 'High', L: 'Low', HH: 'Critical high', LL: 'Critical low' });
const LAB_VALUE_MAX = 60;
const catalogEntry = (key) => LAB_VALUE_CATALOG.find(c => c.key === String(key || '')) || null;
// The patient's sex as the chart records it, reduced to the two keys the
// catalog's sex-specific ranges use. Anything else uses the general range.
const sexKey = (sex) => {
  const s = String(sex || '').trim().toLowerCase();
  return s === 'female' || s === 'f' ? 'F' : s === 'male' || s === 'm' ? 'M' : null;
};
// The catalog's default range for this patient.
const defaultRange = (entry, sex) => {
  if (!entry) return { refLow: null, refHigh: null };
  const s = sexKey(sex);
  const over = (s && entry.sex && entry.sex[s]) || {};
  const pick = (k) => (over[k] != null ? over[k] : (entry[k] != null ? entry[k] : null));
  return { refLow: pick('refLow'), refHigh: pick('refHigh') };
};
const fmtNum = (n) => String(Math.round(Number(n) * 1000) / 1000);
const rangeText = (lo, hi) => lo != null && hi != null ? `${fmtNum(lo)}-${fmtNum(hi)}`
  : lo != null ? `≥ ${fmtNum(lo)}` : hi != null ? `≤ ${fmtNum(hi)}` : '';
// The flag a value earns. Critical limits first, then the reference range.
const computeFlag = (value, { refLow, refHigh, criticalLow, criticalHigh } = {}) => {
  if (!Number.isFinite(value)) return null;
  if (criticalLow != null && value < criticalLow) return 'LL';
  if (criticalHigh != null && value > criticalHigh) return 'HH';
  if (refLow != null && value < refLow) return 'L';
  if (refHigh != null && value > refHigh) return 'H';
  return null;
};
// A range bound typed from the report: blank means "use the catalog's".
const readBound = (raw) => {
  if (raw == null || String(raw).trim() === '') return { blank: true };
  const n = Number(String(raw).replace(/,/g, '').trim());
  return Number.isFinite(n) ? { value: n } : { bad: true };
};
// Values arrive with a file upload, so as a JSON string; an array also works.
// Blank rows are ignored. A row with a test but no number, a number out of the
// test's plausible range, or the same test twice is refused BY NAME: a typo
// stored as a value is worse than no value, because it plots.
const buildLabValues = (raw, { sex } = {}) => {
  let rows = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return { values: [] };
    try { rows = JSON.parse(raw); } catch (_) { return { error: 'The lab values could not be read.', code: 'RESULT_VALUES_UNREADABLE' }; }
  }
  if (rows == null) return { values: [] };
  if (!Array.isArray(rows)) return { error: 'The lab values must be a list.', code: 'RESULT_VALUES_UNREADABLE' };
  const out = [];
  const seen = new Set();
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const key = String(r.key || '').trim();
    const rawValue = r.value == null ? '' : String(r.value).trim();
    if (!key && !rawValue) continue;
    const entry = catalogEntry(key);
    if (!entry) return { error: `"${key}" is not one of the lab values the app tracks.`, code: 'RESULT_VALUE_UNKNOWN' };
    if (!rawValue) return { error: `Enter a number for ${entry.label}, or remove that row.`, code: 'RESULT_VALUE_MISSING' };
    const value = Number(rawValue.replace(/,/g, ''));
    if (!Number.isFinite(value)) return { error: `${entry.label} must be a number (${rawValue} is not).`, code: 'RESULT_VALUE_NOT_NUMBER' };
    if (value < entry.min || value > entry.max) {
      return { error: `${entry.label} of ${value} ${entry.unit} is outside what the test reports (${entry.min} to ${entry.max}). Check the report.`, code: 'RESULT_VALUE_OUT_OF_RANGE' };
    }
    if (seen.has(entry.key)) return { error: `${entry.label} is entered twice.`, code: 'RESULT_VALUE_DUPLICATE' };
    seen.add(entry.key);
    // The range printed on the report wins; a blank bound uses the catalog's.
    const def = defaultRange(entry, sex);
    const lo = readBound(r.refLow);
    const hi = readBound(r.refHigh);
    if (lo.bad || hi.bad) return { error: `The reference range for ${entry.label} must be numbers.`, code: 'RESULT_RANGE_NOT_NUMBER' };
    const refLow = lo.blank ? def.refLow : lo.value;
    const refHigh = hi.blank ? def.refHigh : hi.value;
    if (refLow != null && refHigh != null && refLow > refHigh) {
      return { error: `The reference range for ${entry.label} reads low ${refLow} above high ${refHigh}. Check the report.`, code: 'RESULT_RANGE_INVERTED' };
    }
    const rangeSource = (lo.blank && hi.blank) ? 'catalog' : 'report';
    const flag = computeFlag(value, { refLow, refHigh, criticalLow: entry.criticalLow, criticalHigh: entry.criticalHigh });
    out.push({ key: entry.key, label: entry.label, unit: entry.unit, value, flag, refLow, refHigh, refText: rangeText(refLow, refHigh), rangeSource });
    if (out.length > LAB_VALUE_MAX) return { error: 'Too many lab values on one result.', code: 'RESULT_VALUES_TOO_MANY' };
  }
  return { values: out };
};
// The least severe interpretation the values allow. Any critical value makes
// the report critical; any value out of range makes it at least abnormal.
const interpretationFloor = (values) => {
  const flags = (Array.isArray(values) ? values : []).map(v => v && v.flag);
  if (flags.some(f => f === 'HH' || f === 'LL')) return 'critical';
  if (flags.some(f => f === 'H' || f === 'L')) return 'abnormal';
  return null;
};
// The values outside range, in a short line a list can show ("LDL 162 H").
const abnormalValues = (values) => (Array.isArray(values) ? values : [])
  .filter(v => v && v.flag)
  .map(v => ({ key: v.key, label: v.label, value: v.value, unit: v.unit, flag: v.flag }));
// One series per test, oldest first, from every result on file for a patient,
// with the latest reference range and the catalog's goal line.
const buildLabTrends = (results) => {
  const by = new Map();
  for (const r of (Array.isArray(results) ? results : [])) {
    if (!r || !Array.isArray(r.values)) continue;
    for (const v of r.values) {
      const entry = catalogEntry(v && v.key);
      if (!entry || !Number.isFinite(v.value)) continue;
      if (!by.has(entry.key)) {
        by.set(entry.key, { key: entry.key, label: entry.label, unit: entry.unit, panel: entry.panel || 'other', goal: entry.goal || null, points: [] });
      }
      by.get(entry.key).points.push({
        date: r.resultDate, value: v.value, flag: v.flag || null, resultId: r.id, performedBy: r.performedBy || null,
        refLow: v.refLow != null ? v.refLow : null, refHigh: v.refHigh != null ? v.refHigh : null
      });
    }
  }
  const order = LAB_VALUE_CATALOG.map(c => c.key);
  return Array.from(by.values())
    .map(s => {
      const points = s.points.sort((a, b) => String(a.date).localeCompare(String(b.date)));
      const last = points[points.length - 1];
      const prev = points.length > 1 ? points[points.length - 2] : null;
      // The band drawn behind the line is the latest report's range; an older
      // row stored before ranges were recorded falls back to the catalog's.
      const def = defaultRange(catalogEntry(s.key));
      const withRange = [...points].reverse().find(p => p.refLow != null || p.refHigh != null);
      const refLow = withRange ? withRange.refLow : def.refLow;
      const refHigh = withRange ? withRange.refHigh : def.refHigh;
      return { ...s, points, latest: last, change: prev ? Math.round((last.value - prev.value) * 100) / 100 : null, refLow, refHigh, refText: rangeText(refLow, refHigh) };
    })
    .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
};

// ---- Receiving --------------------------------------------------------

// The test or report name a list shows. Typed when filing; otherwise what the
// order asked for. Never the filer's summary, which is an impression, not a title.
const orderTestName = (order) => {
  if (!order) return '';
  if (order.orderType === 'referral') return `Consult: ${(order.referral && order.referral.specialty) || order.specialty || 'referral'}`;
  if (order.orderType === 'dme') return (order.dme && order.dme.itemDescription) || order.itemDescription || 'Equipment';
  return Array.isArray(order.tests) ? order.tests.join(', ') : '';
};
const SEVERITY_ORDER = Object.freeze(['normal', 'abnormal', 'critical']);
const buildResult = ({ id, clientId, puuid, order, input, actor, file, at, sex }) => {
  const i = input || {};
  const interpretation = INTERPRETATIONS.includes(String(i.interpretation || '')) ? String(i.interpretation) : null;
  if (!interpretation) {
    return { error: `An interpretation is required — one of ${INTERPRETATIONS.join(', ')}. It is what decides who this reaches and how fast.`, code: 'RESULT_NO_INTERPRETATION' };
  }
  const resultDate = isYmd(i.resultDate) ? String(i.resultDate) : null;
  if (!resultDate) return { error: 'A result date (YYYY-MM-DD) is required', code: 'RESULT_NO_DATE' };
  const now = at || new Date().toISOString();
  if (resultDate > now.slice(0, 10)) {
    return { error: 'A result date cannot be in the future', code: 'RESULT_DATE_FUTURE' };
  }
  const performedBy = clean(i.performedBy, 160);
  if (!performedBy) {
    return { error: 'The performing lab or facility is required', code: 'RESULT_NO_PERFORMER' };
  }
  const summary = clean(i.summary, 2000);
  if (!summary) {
    return { error: 'A short summary is required — the PDF is the record, but the summary is what the inbox shows', code: 'RESULT_NO_SUMMARY' };
  }
  if (!file || !file.fileName) {
    return { error: 'The result document is required', code: 'RESULT_NO_FILE' };
  }
  const lv = buildLabValues(i.values, { sex });
  if (lv.error) return lv;
  // The report as a whole is never milder than its own numbers: a critical
  // value cannot be filed under a Normal report, because the interpretation is
  // what routes it.
  const floor = interpretationFloor(lv.values);
  if (floor && SEVERITY_ORDER.indexOf(interpretation) < SEVERITY_ORDER.indexOf(floor)) {
    const named = abnormalValues(lv.values).map(v => `${v.label} ${v.value} (${LAB_FLAG_LABELS[v.flag]})`).join(', ');
    return { error: `This report has values out of range (${named}), so it is filed as ${floor}, not ${interpretation}.`, code: 'RESULT_INTERPRETATION_BELOW_VALUES' };
  }
  const testName = clean(i.testName, 200) || orderTestName(order) || null;
  // Lab values belong on a lab result (or an unmatched report that is a lab).
  if (lv.values.length && order && order.orderType !== 'lab') {
    return { error: 'Lab values are recorded on a lab result only.', code: 'RESULT_VALUES_NOT_LAB' };
  }
  const requisitionNumber = (order && order.lab && order.lab.requisitionNumber)
    || require('./labOrders').normalizeRequisitionNumber(i.requisitionNumber) || null;
  return {
    result: {
      id, clientId, puuid: puuid || null,
      orderId: (order && order.id) || null,
      orderType: (order && order.orderType) || null,
      orderReference: (order && order.orderReference) || null,
      encounterUuid: (order && order.encounterUuid) || null,
      interpretation,
      testName,
      resultDate,
      performedBy,
      summary,
      values: lv.values,
      requisitionNumber,
      // What was received, and where it went in the chart. The bytes are never
      // held here — the chart holds them, and this is the pointer plus the
      // provenance of the receipt.
      document: {
        fileName: clean(file.fileName, 200),
        mimeType: clean(file.mimeType, 80) || 'application/pdf',
        byteLength: Number.isInteger(file.byteLength) ? file.byteLength : null,
        emrCategory: categoryFor(order && order.orderType),
        emrFiled: !!file.emrFiled,
        emrError: file.emrError ? clean(file.emrError, 300) : null
      },
      // How it arrived. RingRx is GFC's fax line (owner, 2026-12-03);
      // `doximity_inbox` stays so older rows keep their true channel.
      receivedVia: ['ringrx_inbox', 'doximity_inbox', 'efax', 'portal', 'mail', 'hand'].includes(String(i.receivedVia || ''))
        ? String(i.receivedVia) : 'ringrx_inbox',
      receivedAt: now,
      receivedBy: { id: (actor && actor.id) || null, name: (actor && actor.name) || null },
      routeTo: routeToFor(order),
      // Unmatched inbound: attached to the PATIENT with no order. It lands in
      // the same inbox for review rather than in a second place nobody opens.
      unmatched: !order,
      acknowledgedAt: null,
      acknowledgedBy: null,
      followUpNote: null,
      escalatedAt: null,
      createdAt: now,
      updatedAt: now
    }
  };
};

// ---- Acknowledging ----------------------------------------------------
// ANY PROVIDER MAY ACKNOWLEDGE A NORMAL RESULT; abnormal and critical need the
// ACKNOWLEDGE_ABNORMAL_RESULT capability, because those are the ones that carry
// a clinical decision. Gating normal results the same way would leave an inbox
// nobody but a provider can ever empty, and an inbox that does not empty is an
// inbox nobody reads.
const canAcknowledge = (user, interpretation) => {
  if (needsClinicalJudgement(interpretation)) {
    return roles.can(user, roles.CAPABILITIES.ACKNOWLEDGE_ABNORMAL_RESULT);
  }
  // A normal result is acknowledged by anyone licensed to read the chart and
  // write in it — the RN who ordered it under a protocol included.
  return roles.canClinicalWrite(user);
};

const PATIENT_NOTE_MAX = 500;
const applyAcknowledgement = ({ result, actor, input, at }) => {
  if (!result) return { error: 'Result not found', code: 'RESULT_NOT_FOUND', status: 404 };
  if (result.acknowledgedAt) {
    return {
      error: `This result was already acknowledged ${result.acknowledgedAt} by ${(result.acknowledgedBy && result.acknowledgedBy.name) || 'a clinician'}.`,
      code: 'RESULT_ALREADY_ACKNOWLEDGED', status: 409
    };
  }
  if (!canAcknowledge(actor, result.interpretation)) {
    return {
      error: needsClinicalJudgement(result.interpretation)
        ? `Clinically acknowledging a ${INTERPRETATION_LABELS[result.interpretation].toLowerCase()} result is limited to a provider.`
        : 'Acknowledging a result requires a clinical licence.',
      code: 'CLINICAL_CREDENTIAL', capability: roles.CAPABILITIES.ACKNOWLEDGE_ABNORMAL_RESULT,
      clinicalRole: roles.resolveClinicalRole(actor), status: 403
    };
  }
  const note = clean((input || {}).followUpNote, 4000);
  // A FOLLOW-UP NOTE IS REQUIRED FOR ABNORMAL AND CRITICAL: what are you doing
  // about it. "Acknowledged" on an abnormal result with no plan is a record that
  // somebody saw it, which is not the same as a record that it was handled.
  if (needsClinicalJudgement(result.interpretation) && !note) {
    return {
      error: `A ${INTERPRETATION_LABELS[result.interpretation].toLowerCase()} result needs a follow-up note saying what is being done about it.`,
      code: 'RESULT_NO_FOLLOW_UP', status: 400
    };
  }
  const now = at || new Date().toISOString();
  return {
    result: {
      ...result,
      acknowledgedAt: now,
      acknowledgedBy: {
        id: (actor && actor.id) || null, name: (actor && actor.name) || null,
        clinicalRole: roles.resolveClinicalRole(actor)
      },
      followUpNote: note || null,
      // Portal P1: an optional plain-language line FOR THE PATIENT, shown on
      // their portal beside the result. The follow-up note above is the care
      // team's and never reaches the patient.
      patientNote: clean((input || {}).patientNote, PATIENT_NOTE_MAX) || null,
      updatedAt: now
    }
  };
};

// ---- The inbox --------------------------------------------------------
// Critical pinned first, then abnormal, then normal; OLDEST FIRST within each,
// because the oldest unanswered result is the one most likely to have been
// forgotten.
const SEVERITY_RANK = Object.freeze({ critical: 0, abnormal: 1, normal: 2 });
const buildInbox = (results, { user, isAdmin, now } = {}) => {
  const rows = (Array.isArray(results) ? results : []).filter(r => r && !r.acknowledgedAt);
  const myId = (user && user.id) || null;
  const visible = rows.filter(r => {
    // An admin sees every unacknowledged result — admin is the escalation
    // target, and a result routed to a clinician who has left has to be
    // reachable by somebody.
    if (isAdmin) return true;
    // An unmatched inbound result is routed to nobody by construction, so it is
    // visible to every clinician: routing it to nobody and showing it to nobody
    // would be a document received and lost.
    if (r.unmatched || !r.routeTo || !r.routeTo.userId) return true;
    if (myId && r.routeTo.userId === myId) return true;
    // Escalated results surface to everyone who can act, not only the person who
    // did not answer them. That is the point of escalating.
    return isEscalated(r, now);
  });
  return visible
    .map(r => ({ ...r, escalated: isEscalated(r, now) }))
    .sort((a, b) =>
      (SEVERITY_RANK[a.interpretation] ?? 9) - (SEVERITY_RANK[b.interpretation] ?? 9) ||
      String(a.receivedAt || a.createdAt).localeCompare(String(b.receivedAt || b.createdAt)));
};

// What admin needs paging about: unacknowledged past the threshold for its
// interpretation.
const buildEscalations = (results, now) => (Array.isArray(results) ? results : [])
  .filter(r => isEscalated(r, now))
  .map(r => ({
    id: r.id, clientId: r.clientId, interpretation: r.interpretation,
    orderReference: r.orderReference || null, orderId: r.orderId || null,
    receivedAt: r.receivedAt || r.createdAt,
    routeTo: r.routeTo || null,
    thresholdDescription: r.interpretation === 'critical'
      ? `${Math.round(CRITICAL_ESCALATION_HOURS * 60)} minutes`
      : `${ABNORMAL_ESCALATION_BUSINESS_DAYS} business day${ABNORMAL_ESCALATION_BUSINESS_DAYS === 1 ? '' : 's'}`
  }))
  .sort((a, b) => (SEVERITY_RANK[a.interpretation] ?? 9) - (SEVERITY_RANK[b.interpretation] ?? 9) ||
    String(a.receivedAt).localeCompare(String(b.receivedAt)));

// ---- The critical notice ----------------------------------------------
// NON-PHI WORDING, and that is not a style choice. The notice lands in an inbox
// on somebody's phone: it may never carry the value, the patient's name, or what
// the test was. It says a critical result is waiting and where to go.
//
// Returns the template data the notification queue takes. The DESTINATION comes
// from appLinks at the call site — every URL in every notice goes through that
// module, and a literal here would be the fifth place the answer was given.
const buildCriticalNotice = () => ({
  subject: 'A critical result is waiting for your review',
  heading: 'A critical result is waiting',
  body: 'A result marked critical has been filed and is waiting for your review in the clinician workspace. This message deliberately carries no patient or clinical detail.',
  ctaLabel: 'Open the results inbox'
});

// ---- The order side of a received result ------------------------------
// STATUS FOLLOWS EVIDENCE. Attaching a result moves the order to 'resulted' — a
// referral to 'completed', because a referral is finished when the consult note
// comes back, and there is no 'resulted' in a referral's lifecycle.
//
// 'resulted' is removed from the generic status route in the same session, so an
// order can no longer be marked resulted without a result attached. That pairing
// is the control: either half alone leaves a way to claim a result that does not
// exist.
const resultedStatusFor = (order) => (order && order.orderType === 'referral') ? 'completed' : 'resulted';
const applyResultToOrder = ({ order, result, actor, at }) => {
  if (!order) return { error: 'Order not found', code: 'ORDER_NOT_FOUND', status: 404 };
  if (['cancelled'].includes(String(order.status))) {
    return { error: 'A cancelled order cannot receive a result.', code: 'ORDER_CANCELLED', status: 409 };
  }
  const next = resultedStatusFor(order);
  const now = at || new Date().toISOString();
  return {
    order: {
      ...order,
      status: next,
      resultIds: [...(order.resultIds || []), result.id],
      statusHistory: [...(order.statusHistory || []), {
        status: next, at: now, by: { id: (actor && actor.id) || null, name: (actor && actor.name) || null },
        note: `${INTERPRETATION_LABELS[result.interpretation]} result from ${result.performedBy} filed`
      }],
      updatedAt: now
    }
  };
};

// What a list calls a result: the test name, else what the order asked for,
// else the document's name. Rows filed before testName existed fall back.
const resultTitle = (r, order) => (r && (r.testName || orderTestName(order || r.order) || (r.document && r.document.fileName))) || 'Result';

// ---- Release to the patient portal -------------------------------------
// The Portal P1 rule (2026-09-29, reaffirmed by the owner 2026-12-05): a
// result tied to an order is on the patient's portal when it is filed, and
// announced once when reviewed. Two exceptions, both released by the review:
// an UNMATCHED outside record (nothing confirms whose it is), and an order the
// ordering clinician marked "hold the result until I review it", with the
// harm reason recorded (the Cures Act preventing-harm exception is an
// individual determination, never a blanket delay).
const releaseAtFiling = ({ result, order }) => {
  if (!result || result.unmatched) return null;
  if (order && order.holdResultForReview) return null;
  return result.receivedAt || result.createdAt || null;
};

// ---- Holding one order's result (owner, 2026-12-05) ---------------------
// Set or cleared by a provider (the capability that clinically acknowledges an
// abnormal result) before the result is filed. Setting it needs the harm
// reason, because the preventing-harm exception rests on an individual
// determination that is written down. Once a result is filed the hold has done
// its job, and the review is what releases it.
const HOLD_REASON_MAX = 500;
const canHoldResult = (user) => roles.can(user, roles.CAPABILITIES.ACKNOWLEDGE_ABNORMAL_RESULT);
const applyResultHold = ({ order, actor, input, at }) => {
  if (!order) return { error: 'Order not found', code: 'ORDER_NOT_FOUND', status: 404 };
  if (!canHoldResult(actor)) {
    return { error: 'Holding a result from the patient portal is a provider decision.', code: 'CLINICAL_CREDENTIAL', status: 403 };
  }
  if (['cancelled', 'resulted', 'completed'].includes(String(order.status)) || (order.resultIds || []).length) {
    return { error: 'This order already has its result (or was cancelled), so a hold no longer applies. The review is what releases a held result.', code: 'RESULT_HOLD_TOO_LATE', status: 409 };
  }
  const i = input || {};
  const now = at || new Date().toISOString();
  const by = { id: (actor && actor.id) || null, name: (actor && actor.name) || null };
  if (i.hold === false || i.hold === 'false') {
    if (!order.holdResultForReview) return { error: 'This order has no hold to remove.', code: 'RESULT_HOLD_NONE', status: 409 };
    return { order: { ...order, holdResultForReview: null,
      resultHoldHistory: [...(order.resultHoldHistory || []), { action: 'removed', at: now, by }], updatedAt: now } };
  }
  const reason = clean(i.reason, HOLD_REASON_MAX);
  if (!reason) {
    return { error: 'Say why seeing this result before you review it could harm the patient. The reason is kept on the order.', code: 'RESULT_HOLD_NO_REASON', status: 400 };
  }
  const hold = { reason, at: now, by };
  return { order: { ...order, holdResultForReview: hold,
    resultHoldHistory: [...(order.resultHoldHistory || []), { action: 'set', ...hold }], updatedAt: now } };
};

module.exports = {
  INTERPRETATIONS, INTERPRETATION_LABELS, CLINICAL_JUDGEMENT_INTERPRETATIONS, needsClinicalJudgement,
  CATEGORY_BY_ORDER_TYPE, UNMATCHED_CATEGORY, categoryFor,
  ABNORMAL_ESCALATION_BUSINESS_DAYS, CRITICAL_ESCALATION_HOURS,
  businessDaysBetween, isEscalated,
  routeToFor, buildResult,
  canAcknowledge, applyAcknowledgement, PATIENT_NOTE_MAX,
  SEVERITY_RANK, buildInbox, buildEscalations,
  buildCriticalNotice,
  resultedStatusFor, applyResultToOrder,
  LAB_VALUE_CATALOG, LAB_VALUE_FLAGS, LAB_FLAG_LABELS, LAB_PANELS, buildLabValues, buildLabTrends,
  computeFlag, defaultRange, sexKey, interpretationFloor, abnormalValues, orderTestName, resultTitle,
  releaseAtFiling, canHoldResult, applyResultHold, HOLD_REASON_MAX
};
