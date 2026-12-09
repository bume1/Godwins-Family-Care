// ============================================================================
// PARTNER DATA AS HL7 FHIR R4 (owner, 2026-12-09).
// A care management partner reads the patients GFC shares with it in the
// healthcare industry's standard format, HL7 FHIR Release 4 (US Core
// conventions where they apply). Every resource here is built from the one
// partner record (partnerApi.buildPartnerRecord), so the FHIR API, the partner
// login page and the record can never disagree about what is shared.
//
// Resources: Patient, Coverage, Condition (coded diagnoses and the problem
// list), MedicationStatement, AllergyIntolerance, Observation (vital signs),
// Encounter (signed visits) and Appointment (upcoming visits). Pure functions.
// ============================================================================

'use strict';

const gfcTime = require('./public/gfc-time.js');

const FHIR_VERSION = '4.0.1';
const ID_SYSTEM = 'https://godwinsfamilycarellc.com/fhir/patient-id';
const SYS = Object.freeze({
  icd10: 'http://hl7.org/fhir/sid/icd-10-cm',
  loinc: 'http://loinc.org',
  ucum: 'http://unitsofmeasure.org',
  mbi: 'http://hl7.org/fhir/sid/us-mbi',
  conditionClinical: 'http://terminology.hl7.org/CodeSystem/condition-clinical',
  conditionCategory: 'http://terminology.hl7.org/CodeSystem/condition-category',
  allergyClinical: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical',
  obsCategory: 'http://terminology.hl7.org/CodeSystem/observation-category',
  actCode: 'http://terminology.hl7.org/CodeSystem/v3-ActCode',
  sopt: 'https://nahdo.org/sopt',
  coverageClass: 'http://terminology.hl7.org/CodeSystem/coverage-class',
  subscriberRel: 'http://terminology.hl7.org/CodeSystem/subscriber-relationship'
});

// FHIR ids are [A-Za-z0-9\-\.]{1,64}.
const fhirId = (...parts) => parts.map(p => String(p == null ? '' : p).replace(/[^A-Za-z0-9.-]/g, '-')).join('-').slice(0, 64);
const compact = (o) => {
  if (Array.isArray(o)) { const a = o.map(compact).filter(v => v !== undefined); return a.length ? a : undefined; }
  if (o && typeof o === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(o)) { const c = compact(v); if (c !== undefined) out[k] = c; }
    return Object.keys(out).length ? out : undefined;
  }
  return o === null || o === '' ? undefined : o;
};
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const dateOnly = (s) => { const d = String(s || '').slice(0, 10); return isDate(d) ? d : undefined; };
const patientRef = (record) => ({ reference: `Patient/${record.patientId}`, display: record.name && record.name.full ? record.name.full : undefined });

const GENDER = { male: 'male', m: 'male', man: 'male', female: 'female', f: 'female', woman: 'female', other: 'other', 'non-binary': 'other', nonbinary: 'other' };
const genderOf = (s) => (s ? (GENDER[String(s).toLowerCase().trim()] || 'unknown') : undefined);

function toPatient(record) {
  const a = record.address || {};
  const pcp = record.primaryCareProvider || {};
  return compact({
    resourceType: 'Patient',
    id: record.patientId,
    meta: { profile: ['http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient'] },
    identifier: [{ use: 'usual', system: ID_SYSTEM, value: record.patientId }],
    active: true,
    name: [{ use: 'official', text: record.name.full, family: record.name.last, given: record.name.first ? [record.name.first] : undefined }],
    telecom: [
      record.phone ? { system: 'phone', value: record.phone, use: 'home' } : null,
      record.email ? { system: 'email', value: record.email } : null
    ],
    gender: genderOf(record.sex),
    birthDate: dateOnly(record.dateOfBirth),
    address: (a.line1 || a.city || a.zip) ? [{ use: 'home', line: [a.line1, a.line2].filter(Boolean), city: a.city, state: a.state, postalCode: a.zip, country: 'US' }] : undefined,
    communication: record.preferredLanguage ? [{ language: { text: record.preferredLanguage }, preferred: true }] : undefined,
    generalPractitioner: pcp.name ? [{ display: [pcp.name, pcp.practice].filter(Boolean).join(', ') }] : undefined
  });
}

const COVERAGE_TYPE = {
  medicare: { code: '1', display: 'MEDICARE' },
  medicare_advantage: { code: '11', display: 'Medicare (Managed Care)' },
  medicaid: { code: '2', display: 'MEDICAID' },
  commercial: { code: '5', display: 'PRIVATE HEALTH INSURANCE' }
};
const ORDER = { primary: 1, secondary: 2, tertiary: 3 };
function toCoverages(record) {
  return (record.coverage || []).map((c, i) => {
    const t = COVERAGE_TYPE[c.kind] || { code: '9', display: 'MISCELLANEOUS/OTHER' };
    const payor = c.kind === 'medicare' ? 'Centers for Medicare and Medicaid Services' : (c.carrier || c.planName || t.display);
    const memberId = c.kind === 'medicare' ? c.mbi : (c.memberId || c.mbi);
    return compact({
      resourceType: 'Coverage',
      id: fhirId(record.patientId, 'cov', i + 1),
      status: 'active',
      type: { coding: [{ system: SYS.sopt, code: t.code, display: t.display }], text: t.display },
      subscriberId: memberId,
      identifier: c.mbi ? [{ system: SYS.mbi, value: c.mbi }] : undefined,
      beneficiary: patientRef(record),
      relationship: { coding: [{ system: SYS.subscriberRel, code: 'self' }] },
      payor: [{ display: payor }],
      order: ORDER[String(c.rank || '').toLowerCase()],
      class: [
        c.planName ? { type: { coding: [{ system: SYS.coverageClass, code: 'plan' }] }, value: c.planName, name: c.planName } : null,
        c.groupNumber ? { type: { coding: [{ system: SYS.coverageClass, code: 'group' }] }, value: c.groupNumber } : null,
        c.partD ? { type: { coding: [{ system: SYS.coverageClass, code: 'rxgroup' }] }, value: c.partD } : null
      ]
    });
  });
}

const activeClinical = (status, system) => {
  const s = String(status || 'active').toLowerCase();
  const code = /resolv/.test(s) ? 'resolved' : /inactive|stopped|completed/.test(s) ? 'inactive' : 'active';
  return { coding: [{ system, code }] };
};
function toConditions(record) {
  const coded = (record.diagnoses || []).map(d => compact({
    resourceType: 'Condition',
    id: fhirId(record.patientId, 'dx', d.code),
    clinicalStatus: activeClinical('active', SYS.conditionClinical),
    category: [{ coding: [{ system: SYS.conditionCategory, code: 'encounter-diagnosis', display: 'Encounter Diagnosis' }] }],
    code: { coding: [{ system: SYS.icd10, code: d.code, display: d.description }], text: d.description || d.code },
    subject: patientRef(record),
    recordedDate: dateOnly(d.lastCodedOn)
  }));
  const problems = ((record.problems || {}).rows || []).filter(p => p && p.name).map((p, i) => compact({
    resourceType: 'Condition',
    id: fhirId(record.patientId, 'prob', i + 1),
    clinicalStatus: activeClinical(p.status, SYS.conditionClinical),
    category: [{ coding: [{ system: SYS.conditionCategory, code: 'problem-list-item', display: 'Problem List Item' }] }],
    code: { text: p.name },
    subject: patientRef(record),
    onsetString: p.since || undefined
  }));
  return [...coded, ...problems];
}

function toMedicationStatements(record) {
  return ((record.medications || {}).rows || []).filter(m => m && m.name).map((m, i) => {
    const s = String(m.status || 'active').toLowerCase();
    return compact({
      resourceType: 'MedicationStatement',
      id: fhirId(record.patientId, 'med', i + 1),
      status: /stop|discontinu/.test(s) ? 'stopped' : /complet/.test(s) ? 'completed' : 'active',
      medicationCodeableConcept: { text: m.name },
      subject: patientRef(record),
      effectivePeriod: dateOnly(m.since) ? { start: dateOnly(m.since) } : undefined,
      informationSource: (record.medications || {}).source === 'reported' ? { reference: `Patient/${record.patientId}` } : undefined,
      dosage: m.instructions ? [{ text: m.instructions }] : undefined
    });
  });
}

const SEVERITY = { mild: 'mild', moderate: 'moderate', severe: 'severe' };
function toAllergies(record) {
  return ((record.allergies || {}).rows || []).filter(a => a && a.name).map((a, i) => {
    const sev = SEVERITY[String(a.severity || '').toLowerCase().trim()];
    return compact({
      resourceType: 'AllergyIntolerance',
      id: fhirId(record.patientId, 'alg', i + 1),
      clinicalStatus: activeClinical(a.status, SYS.allergyClinical),
      code: { text: a.name },
      patient: patientRef(record),
      reaction: sev ? [{ severity: sev, manifestation: [{ text: a.severity }] }] : undefined
    });
  });
}

const num = (s) => { const m = String(s == null ? '' : s).match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : null; };
const VITAL = [
  ['heartRate', '8867-4', 'Heart rate', '/min', '/min'],
  ['respiration', '9279-1', 'Respiratory rate', '/min', '/min'],
  ['temperature', '8310-5', 'Body temperature', '[degF]', 'degF'],
  ['oxygen', '59408-5', 'Oxygen saturation in Arterial blood by Pulse oximetry', '%', '%'],
  ['weight', '29463-7', 'Body weight', '[lb_av]', 'lb'],
  ['height', '8302-2', 'Body height', '[in_i]', 'in']
];
function toVitals(record) {
  const v = record.vitals;
  if (!v || typeof v !== 'object') return [];
  const when = dateOnly(v.date) || dateOnly(record.chartPublishedAt);
  const base = (key, code, display) => ({
    resourceType: 'Observation',
    id: fhirId(record.patientId, 'vs', key, when || 'latest'),
    status: 'final',
    category: [{ coding: [{ system: SYS.obsCategory, code: 'vital-signs', display: 'Vital Signs' }] }],
    code: { coding: [{ system: SYS.loinc, code, display }], text: display },
    subject: patientRef(record),
    effectiveDateTime: when
  });
  const out = [];
  const bp = String(v.bloodPressure || '').match(/(\d{2,3})\s*\/\s*(\d{2,3})/);
  if (bp) {
    out.push(compact({
      ...base('bp', '85354-9', 'Blood pressure panel with all children optional'),
      component: [
        { code: { coding: [{ system: SYS.loinc, code: '8480-6', display: 'Systolic blood pressure' }] }, valueQuantity: { value: Number(bp[1]), unit: 'mmHg', system: SYS.ucum, code: 'mm[Hg]' } },
        { code: { coding: [{ system: SYS.loinc, code: '8462-4', display: 'Diastolic blood pressure' }] }, valueQuantity: { value: Number(bp[2]), unit: 'mmHg', system: SYS.ucum, code: 'mm[Hg]' } }
      ]
    }));
  }
  for (const [key, code, display, ucum, unit] of VITAL) {
    const n = num(v[key]);
    if (n == null) continue;
    out.push(compact({ ...base(key, code, display), valueQuantity: { value: n, unit, system: SYS.ucum, code: ucum } }));
  }
  return out;
}

function toEncounters(record) {
  return (record.visits || []).filter(v => v && dateOnly(v.date)).map((v, i) => compact({
    resourceType: 'Encounter',
    id: fhirId(record.patientId, 'enc', dateOnly(v.date), i + 1),
    status: 'finished',
    class: { system: SYS.actCode, code: 'AMB', display: 'ambulatory' },
    subject: patientRef(record),
    participant: v.clinician ? [{ individual: { display: v.clinician } }] : undefined,
    period: { start: dateOnly(v.date) },
    reasonCode: v.reason ? [{ text: v.reason }] : undefined
  }));
}

// "10:30 AM" or "14:30" → "14:30"
const hhmm = (t) => {
  const m = String(t || '').trim().match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])?$/);
  if (!m) return null;
  let h = Number(m[1]);
  if (m[3]) { const pm = /p/i.test(m[3]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  return h < 24 ? `${String(h).padStart(2, '0')}:${m[2]}` : null;
};
function toAppointments(record) {
  return (record.upcomingVisits || []).filter(a => a && dateOnly(a.date)).map((a, i) => {
    const t = hhmm(a.startTime);
    let start;
    if (t) { try { start = gfcTime.instantFromZoned(dateOnly(a.date), t).toISOString(); } catch (_) { start = undefined; } }
    return compact({
      resourceType: 'Appointment',
      id: fhirId(record.patientId, 'appt', dateOnly(a.date), i + 1),
      status: 'booked',
      description: a.title,
      start,
      participant: [
        { actor: patientRef(record), status: 'accepted' },
        a.clinician ? { actor: { display: a.clinician }, status: 'accepted' } : null
      ],
      comment: undefined
    });
  });
}

// Every resource for one patient, by type.
function resourcesFor(record) {
  return {
    Patient: [toPatient(record)],
    Coverage: toCoverages(record),
    Condition: toConditions(record),
    MedicationStatement: toMedicationStatements(record),
    AllergyIntolerance: toAllergies(record),
    Observation: toVitals(record),
    Encounter: toEncounters(record),
    Appointment: toAppointments(record)
  };
}
const SEARCH_TYPES = Object.freeze(['Coverage', 'Condition', 'MedicationStatement', 'AllergyIntolerance', 'Observation', 'Encounter', 'Appointment']);

function searchBundle(base, resources) {
  return {
    resourceType: 'Bundle',
    type: 'searchset',
    total: resources.length,
    entry: resources.map(r => ({ fullUrl: `${base}/${r.resourceType}/${r.id}`, resource: r, search: { mode: 'match' } }))
  };
}

function operationOutcome(code, text, severity = 'error') {
  return { resourceType: 'OperationOutcome', issue: [{ severity, code, diagnostics: text }] };
}

function capabilityStatement(base, date) {
  const r = (type, interactions, params) => compact({
    type,
    interaction: interactions.map(code => ({ code })),
    searchParam: params ? params.map(([name, t]) => ({ name, type: t })) : undefined
  });
  return {
    resourceType: 'CapabilityStatement',
    status: 'active',
    date,
    publisher: 'Godwins Family Care',
    kind: 'instance',
    implementation: { description: 'Godwins Family Care partner FHIR API (read-only, shared patients only)', url: base },
    fhirVersion: FHIR_VERSION,
    format: ['application/fhir+json'],
    rest: [{
      mode: 'server',
      security: { description: 'Bearer API key issued by Godwins Family Care. Only patients shared with the partner are returned.' },
      resource: [
        { ...r('Patient', ['read', 'search-type'], [['_id', 'token']]), operation: [{ name: 'everything', definition: 'http://hl7.org/fhir/OperationDefinition/Patient-everything' }] },
        ...SEARCH_TYPES.map(t => r(t, ['search-type'], [['patient', 'reference']]))
      ]
    }]
  };
}

module.exports = {
  FHIR_VERSION, SYS, SEARCH_TYPES,
  toPatient, toCoverages, toConditions, toMedicationStatements, toAllergies, toVitals, toEncounters, toAppointments,
  resourcesFor, searchBundle, operationOutcome, capabilityStatement, fhirId, hhmm
};
