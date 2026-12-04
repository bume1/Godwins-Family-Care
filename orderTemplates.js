'use strict';

// ORDER TEMPLATES (owner, 2026-12-04).
//
// A template is a saved, pre-filled order with NO patient in it. Someone
// placing an order picks one and the order form fills in; they add the
// patient's details and a licensed clinician signs it like any other order.
// "Home health is just one kind of referral" (owner): a template is how a
// common referral becomes one pick, without a separate order type.
//
// What a template may carry is an ALLOW-LIST per order type. Anything else is
// dropped, so a template can never carry a client id, a diagnosis or an
// encounter. Diagnoses are linked on each order, from the patient's own visit.
//
// Templates are retired, never deleted: an order placed from one keeps the
// template id it was started from, and that id must still mean something.

const ORDER_TYPES = Object.freeze(['referral', 'lab', 'imaging']);
const URGENCIES = Object.freeze(['routine', 'urgent', 'stat']);

const TEXT = (max) => ({ kind: 'text', max });
const BOOL = { kind: 'bool' };

// The fields each type's template may fill. Keys are the order form's keys.
const TEMPLATE_FIELDS = Object.freeze({
  referral: Object.freeze({
    specialty: TEXT(120),
    reason: TEXT(500),
    clinicalSummary: TEXT(4000),
    urgency: { kind: 'enum', values: URGENCIES },
    priorAuthRequired: BOOL,
    agencyPending: BOOL,
    referralProviderId: TEXT(120),
    receivingPractice: TEXT(160),
    receivingProvider: TEXT(160),
    receivingFax: TEXT(20),
    receivingPhone: TEXT(40)
  }),
  lab: Object.freeze({
    tests: TEXT(2000),
    notes: TEXT(2000),
    fasting: BOOL,
    collection: TEXT(60),
    specimenNotes: TEXT(1000)
  }),
  imaging: Object.freeze({
    tests: TEXT(2000),
    notes: TEXT(2000),
    facilityName: TEXT(160),
    facilityFax: TEXT(20),
    facilityPhone: TEXT(40)
  })
});

const PRIORITIES = Object.freeze(['routine', 'urgent', 'stat']);

const clean = (v, max) => String(v == null ? '' : v).replace(/\s+$/g, '').replace(/^\s+/g, '').slice(0, max);
const faxDigits = (v) => String(v || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');

// Shape the fields for one type. Unknown keys are dropped; a fax must be ten
// digits or blank, because a template that fills in a wrong fax sends the next
// fifty referrals to a stranger.
const shapeFields = (orderType, raw) => {
  const spec = TEMPLATE_FIELDS[orderType];
  const out = {};
  const src = raw && typeof raw === 'object' ? raw : {};
  for (const [key, rule] of Object.entries(spec)) {
    if (!(key in src)) continue;
    const v = src[key];
    if (rule.kind === 'bool') { out[key] = !!v; continue; }
    if (rule.kind === 'enum') { if (rule.values.includes(v)) out[key] = v; continue; }
    const s = clean(Array.isArray(v) ? v.join('\n') : v, rule.max);
    if (s) out[key] = s;
  }
  for (const k of ['receivingFax', 'facilityFax']) {
    if (out[k] == null) continue;
    const d = faxDigits(out[k]);
    if (d.length !== 10) return { error: `The fax number in a template must be ten digits, or left blank.`, code: 'TEMPLATE_BAD_FAX' };
    out[k] = d;
  }
  // A fax given means the agency is known.
  if (out.receivingFax) out.agencyPending = false;
  return { fields: out };
};

// Validate a create or an edit. `existing` is the row being edited, if any.
const validate = (input, existing) => {
  const i = input && typeof input === 'object' ? input : {};
  const name = clean(i.name != null ? i.name : existing && existing.name, 80);
  if (!name) return { error: 'Give the template a name, for example "Home health referral".', code: 'TEMPLATE_NO_NAME' };
  const orderType = existing ? existing.orderType : i.orderType;
  if (!ORDER_TYPES.includes(orderType)) {
    return { error: `A template is for a referral, a lab or an imaging order.`, code: 'TEMPLATE_BAD_TYPE' };
  }
  if (existing && i.orderType && i.orderType !== existing.orderType) {
    return { error: 'A template keeps its order type. Make a new template for a different type.', code: 'TEMPLATE_TYPE_LOCKED' };
  }
  const shaped = shapeFields(orderType, i.fields != null ? i.fields : existing && existing.fields);
  if (shaped.error) return shaped;
  const f = shaped.fields;
  if (orderType === 'referral' && !f.specialty) {
    return { error: 'A referral template needs the specialty or service, for example "Home health".', code: 'TEMPLATE_NO_SPECIALTY' };
  }
  if (orderType !== 'referral' && !f.tests) {
    return { error: 'A lab or imaging template needs at least one test or study.', code: 'TEMPLATE_NO_TESTS' };
  }
  const priority = PRIORITIES.includes(i.priority) ? i.priority : (existing && existing.priority) || 'routine';
  const description = clean(i.description != null ? i.description : existing && existing.description, 300);
  return { value: { name, orderType, priority, description, fields: f } };
};

const stamp = (actor) => ({ id: actor && actor.id ? String(actor.id) : null, name: (actor && (actor.name || actor.email)) || null });

const build = ({ id, value, actor, now }) => ({
  id, ...value, active: true,
  createdAt: now, createdBy: stamp(actor), updatedAt: now, updatedBy: stamp(actor), history: []
});

const applyEdit = (row, value, actor, now) => {
  const changed = ['name', 'priority', 'description'].filter(k => String(row[k] || '') !== String(value[k] || ''));
  if (JSON.stringify(row.fields || {}) !== JSON.stringify(value.fields || {})) changed.push('fields');
  return {
    ...row, ...value, updatedAt: now, updatedBy: stamp(actor),
    history: [...(row.history || []), { at: now, by: stamp(actor), changed }]
  };
};

const retire = (row, actor, now) => ({
  ...row, active: false, retiredAt: now, retiredBy: stamp(actor),
  history: [...(row.history || []), { at: now, by: stamp(actor), changed: ['retired'] }]
});

// What a page is given: the template minus its edit history.
const forViewer = (row) => {
  const { history, ...rest } = row;
  return rest;
};

// ── Save a past order as a template (owner, 2026-12-04) ─────────────────
// "How can we use a previous order for home health as a template?" A placed
// order is read through the SAME allow-list a typed template is, so nothing
// outside TEMPLATE_FIELDS survives: no client, no diagnosis, no visit, no
// dates, no signature, no prior auth number, no sends. What does survive is
// the wording, and a clinical summary written for one patient can still name
// them, so the page shows it for editing first and the server refuses a save
// that still carries this patient's identifiers (patientDetailsIn).
const SAVABLE_FROM_ORDER = Object.freeze(['referral', 'lab', 'imaging']);

const fromOrder = (order) => {
  const o = order && typeof order === 'object' ? order : {};
  const orderType = String(o.orderType || '');
  if (!SAVABLE_FROM_ORDER.includes(orderType)) {
    return { error: 'Only a referral, a lab or an imaging order can be saved as a template.', code: 'TEMPLATE_SOURCE_TYPE' };
  }
  let raw;
  if (orderType === 'referral') {
    const r = o.referral || {};
    // A referral to a colleague names a person on the team for one patient.
    // A template for it would hand every patient to that one person.
    if (r.destination === 'internal') {
      return { error: 'A referral to someone on the team cannot be saved as a template. Templates are for outside referrals.', code: 'TEMPLATE_SOURCE_INTERNAL' };
    }
    raw = {
      specialty: r.specialty, reason: r.reason, clinicalSummary: r.clinicalSummary,
      urgency: r.urgency, priorAuthRequired: !!r.priorAuthRequired,
      referralProviderId: r.referralProviderId || undefined,
      receivingPractice: r.receivingPractice || undefined, receivingProvider: r.receivingProvider || undefined,
      receivingFax: r.receivingFax || undefined, receivingPhone: r.receivingPhone || undefined,
      agencyPending: !r.receivingFax
    };
  } else {
    raw = { tests: Array.isArray(o.tests) ? o.tests : o.tests, notes: o.notes || undefined };
    if (orderType === 'lab') {
      const l = o.lab || {};
      raw.fasting = !!l.fasting;
      if (l.collection) raw.collection = l.collection;
      if (l.specimenNotes) raw.specimenNotes = l.specimenNotes;
    } else {
      const m = o.imaging || {};
      Object.assign(raw, { facilityName: m.facilityName || undefined, facilityFax: m.facilityFax || undefined, facilityPhone: m.facilityPhone || undefined });
    }
  }
  for (const k of Object.keys(raw)) if (raw[k] === undefined) delete raw[k];
  const shaped = shapeFields(orderType, raw);
  if (shaped.error) return shaped;
  const priority = PRIORITIES.includes(o.priority) ? o.priority : 'routine';
  const label = orderType === 'referral' ? (shaped.fields.specialty || 'Referral') : String((shaped.fields.tests || '').split('\n')[0] || orderType);
  return { value: { name: clean(`${label} ${orderType === 'referral' ? 'referral' : 'order'}`, 80), orderType, priority, description: '', fields: shaped.fields } };
};

// Which of THIS patient's identifiers a template's words still carry. Answers
// labels only, never the value, so the reply cannot leak what it found.
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const digitsOf = (v) => String(v || '').replace(/\D/g, '');
const dobForms = (dob) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dob || ''));
  if (!m) return [];
  const [, y, mo, d] = m;
  const mi = String(Number(mo)), di = String(Number(d));
  return [`${y}-${mo}-${d}`, `${mo}/${d}/${y}`, `${mi}/${di}/${y}`, `${mo}/${d}/${y.slice(2)}`, `${mi}/${di}/${y.slice(2)}`, `${mo}-${d}-${y}`];
};
// Business names (the agency, its contact, the imaging centre) are left out:
// a patient called Sample must not block "Sample Home Health".
const PLACE_FIELDS = new Set(['receivingPractice', 'receivingProvider', 'facilityName', 'referralProviderId']);
const textOf = (fields) => Object.entries(fields || {}).filter(([k, v]) => typeof v === 'string' && !PLACE_FIELDS.has(k)).map(([, v]) => v).join('\n');
const patientDetailsIn = (fields, client) => {
  const raw = client && typeof client === 'object' ? client : {};
  // Intake answers fill what the client record leaves blank (DOB, phone and
  // address usually live there).
  const intake = raw.intake && typeof raw.intake === 'object' ? raw.intake : {};
  const c = { ...raw, dob: raw.dob || raw.dateOfBirth || intake.dob || intake.dateOfBirth,
    phone: raw.phone || intake.phone, address: raw.address || intake.address,
    mbi: raw.mbi || intake.mbi, firstName: raw.firstName || intake.firstName, lastName: raw.lastName || intake.lastName };
  const text = textOf(fields);
  if (!text) return [];
  const found = [];
  // Name parts are matched as whole, capitalised words: "Brown" in a summary
  // is this patient; "brown" is a colour.
  const names = [c.name, c.preferredName, c.firstName, c.lastName].filter(Boolean).join(' ')
    .split(/[\s,]+/).map(w => w.replace(/[^A-Za-z'-]/g, '')).filter(w => w.length >= 3);
  if ([...new Set(names)].some(w => new RegExp(`(^|[^A-Za-z])${escapeRe(w)}(?![A-Za-z])`).test(text))) found.push('name');
  if (dobForms(c.dob).some(f => text.includes(f))) found.push('date of birth');
  const textDigits = text.replace(/[^\dA-Za-z]/g, '').toUpperCase();
  const ids = [c.mbi, (c.payer || {}).memberId, c.mrn].map(v => String(v || '').replace(/[^\dA-Za-z]/g, '').toUpperCase()).filter(v => v.length >= 6);
  if (ids.some(id => textDigits.includes(id))) found.push('Medicare or member ID');
  const phone = digitsOf(c.phone).replace(/^1(?=\d{10}$)/, '');
  if (phone.length === 10 && digitsOf(text).includes(phone)) found.push('phone number');
  const street = typeof c.address === 'string' ? c.address : (c.address && (c.address.street || c.address.line1)) || '';
  const streetHead = String(street).split(',')[0].trim();
  if (streetHead.length >= 6 && text.toLowerCase().includes(streetHead.toLowerCase())) found.push('street address');
  return found;
};

// The starter set (owner, 2026-12-04). Seeded once, by name, so an edited or
// retired copy is never put back.
// The wording is the practice's own, taken from its first home health order
// (owner, 2026-12-04) with the patient's details replaced by blanks.
const HOME_HEALTH_TEMPLATE = Object.freeze({
  name: 'Home health referral',
  orderType: 'referral',
  priority: 'routine',
  description: 'Skilled home health, evaluate and treat (SN, PT, OT, MSW, HHA). Fill in the homebound reason and face-to-face date, and pick the agency or leave it pending for the office.',
  fields: Object.freeze({
    specialty: 'Home Health',
    reason: 'Patient is homebound due to ____. Leaving the home requires caregiver assistance and walker/rollator or wheelchair and constitutes a considerable and taxing effort.',
    urgency: 'routine',
    agencyPending: true,
    priorAuthRequired: false,
    clinicalSummary: [
      'Evaluate and treat. Patient is homebound due to ____ requiring close clinical support at home. Leaving the home requires caregiver assistance and walker/rollator or wheelchair and constitutes a considerable and taxing effort.',
      '',
      'Requested disciplines (delete what does not apply): Skilled Nursing for medication reconciliation, cardiopulmonary/volume-status assessment, BP/orthostatic monitoring, fall-risk assessment, and chronic disease education; PT for gait, balance, strength, bed mobility, and transfer training; OT for ADL retraining, adaptive equipment, and home-safety assessment; MSW for caregiver strain, resource coordination, and long-term support planning; HHA as an adjunct to skilled services for personal-care needs.',
      'Frequency/duration: Evaluate and treat; frequency and duration per agency assessment and plan of care, subject to payer authorization.',
      'Face-to-face encounter: date ____, by ____, related to the primary reason for home health.'
    ].join('\n')
  })
});

const STARTER_TEMPLATES = Object.freeze([HOME_HEALTH_TEMPLATE]);

// Returns the rows to add (never changes existing rows).
const missingStarters = (rows, seededNames) => {
  const have = new Set((rows || []).map(r => String(r.name || '').toLowerCase()));
  const done = new Set((seededNames || []).map(n => String(n).toLowerCase()));
  return STARTER_TEMPLATES.filter(t => !have.has(t.name.toLowerCase()) && !done.has(t.name.toLowerCase()));
};

module.exports = {
  ORDER_TYPES, TEMPLATE_FIELDS, STARTER_TEMPLATES, HOME_HEALTH_TEMPLATE,
  validate, build, applyEdit, retire, forViewer, missingStarters, shapeFields,
  fromOrder, patientDetailsIn, SAVABLE_FROM_ORDER
};
