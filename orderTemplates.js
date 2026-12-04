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

// The starter set (owner, 2026-12-04). Seeded once, by name, so an edited or
// retired copy is never put back.
const HOME_HEALTH_TEMPLATE = Object.freeze({
  name: 'Home health referral',
  orderType: 'referral',
  priority: 'routine',
  description: 'Skilled home health start of care. Pick the agency, or leave it pending for the office to confirm.',
  fields: Object.freeze({
    specialty: 'Home health',
    reason: 'Skilled home health evaluation and treatment',
    urgency: 'routine',
    agencyPending: true,
    priorAuthRequired: false,
    clinicalSummary: [
      'Services requested: skilled nursing / physical therapy / occupational therapy / speech therapy / home health aide / medical social work (delete what does not apply).',
      'Skilled need: ',
      'Homebound status: leaving home takes a considerable and taxing effort because ',
      'Face-to-face encounter: date ____, by ____, related to the primary reason for home health.',
      'Medications and allergies: see attached chart summary.',
      'Please call the office with the start of care date.'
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
  validate, build, applyEdit, retire, forViewer, missingStarters, shapeFields
};
