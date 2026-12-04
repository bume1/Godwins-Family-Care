'use strict';
// Order templates (owner, 2026-12-04): a saved, pre-filled order with no
// patient in it. "Home health is just one kind of referral."
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const T = require('../orderTemplates');

const ROOT = path.join(__dirname, '..');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
const server = stripComments(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8'));
const page = fs.readFileSync(path.join(ROOT, 'public', 'clinical.html'), 'utf8');

test('the home health starter is a referral, not its own order type', () => {
  assert.equal(T.HOME_HEALTH_TEMPLATE.orderType, 'referral');
  assert.deepEqual([...T.ORDER_TYPES].sort(), ['imaging', 'lab', 'referral']);
  const v = T.validate(JSON.parse(JSON.stringify(T.HOME_HEALTH_TEMPLATE)));
  assert.ok(!v.error, v.error);
  assert.equal(v.value.fields.specialty, 'Home Health');
  assert.equal(v.value.fields.agencyPending, true);
  assert.match(v.value.fields.clinicalSummary, /homebound due to ____/);
  assert.match(v.value.fields.clinicalSummary, /Face-to-face/);
});

test('a template can never carry a patient, a diagnosis or an encounter', () => {
  const v = T.validate({ name: 'X', orderType: 'referral', fields: {
    specialty: 'Cardiology', clientId: 'c1', diagnosisCodes: ['I10'], encounterUuid: 'e1', assigneeId: 'u1', patientName: 'Ada'
  } });
  assert.ok(!v.error);
  for (const k of ['clientId', 'diagnosisCodes', 'encounterUuid', 'assigneeId', 'patientName']) assert.ok(!(k in v.value.fields), k);
});

test('a template fax is ten digits or blank, and a fax means the agency is known', () => {
  assert.equal(T.validate({ name: 'X', orderType: 'referral', fields: { specialty: 'HH', receivingFax: '555-1234' } }).code, 'TEMPLATE_BAD_FAX');
  assert.equal(T.validate({ name: 'X', orderType: 'imaging', fields: { tests: 'CXR', facilityFax: '12' } }).code, 'TEMPLATE_BAD_FAX');
  const ok = T.validate({ name: 'X', orderType: 'referral', fields: { specialty: 'HH', receivingFax: '1 (404) 555-0100', agencyPending: true } });
  assert.equal(ok.value.fields.receivingFax, '4045550100');
  assert.equal(ok.value.fields.agencyPending, false);
});

test('each type needs its core, and a name', () => {
  assert.equal(T.validate({ orderType: 'referral', fields: { specialty: 'HH' } }).code, 'TEMPLATE_NO_NAME');
  assert.equal(T.validate({ name: 'X', orderType: 'referral', fields: {} }).code, 'TEMPLATE_NO_SPECIALTY');
  assert.equal(T.validate({ name: 'X', orderType: 'lab', fields: {} }).code, 'TEMPLATE_NO_TESTS');
  assert.equal(T.validate({ name: 'X', orderType: 'dme', fields: {} }).code, 'TEMPLATE_BAD_TYPE');
  assert.equal(T.validate({ name: 'X', orderType: 'lab', fields: { tests: ['CBC', 'CMP'] } }).value.fields.tests, 'CBC\nCMP');
});

test('editing keeps the order type and records what changed', () => {
  const v = T.validate({ name: 'Labs', orderType: 'lab', fields: { tests: 'CBC' } });
  const row = T.build({ id: 't1', value: v.value, actor: { id: 'u1', name: 'Coordinator' }, now: '2026-12-04T10:00:00Z' });
  assert.equal(T.validate({ orderType: 'referral' }, row).code, 'TEMPLATE_TYPE_LOCKED');
  const e = T.validate({ fields: { tests: 'CBC\nA1c' } }, row);
  const edited = T.applyEdit(row, e.value, { id: 'u2', name: 'Bethel' }, '2026-12-04T11:00:00Z');
  assert.deepEqual(edited.history[0].changed, ['fields']);
  assert.equal(edited.updatedBy.name, 'Bethel');
  assert.equal(edited.createdBy.name, 'Coordinator');
  assert.ok(!('history' in T.forViewer(edited)));
});

test('retired, never deleted; a starter is seeded once by name', () => {
  const row = T.build({ id: 't1', value: T.validate(JSON.parse(JSON.stringify(T.HOME_HEALTH_TEMPLATE))).value, actor: null, now: 'n' });
  const r = T.retire(row, { id: 'u', name: 'A' }, 'n2');
  assert.equal(r.active, false);
  assert.equal(r.retiredBy.name, 'A');
  assert.equal(T.missingStarters([], []).length, 1);
  assert.equal(T.missingStarters([r], []).length, 0, 'a retired starter is not put back');
  assert.equal(T.missingStarters([{ ...row, name: 'Renamed' }], ['Home health referral']).length, 0, 'a renamed starter is not put back');
});

test('reads are clinical reads; writes use the order-destination gate (coordinators included)', () => {
  assert.match(server, /app\.get\('\/api\/clinical\/order-templates', authenticateToken, requireClinicalRead,/);
  for (const re of [/app\.post\('\/api\/clinical\/order-templates', authenticateToken, requireOrderDestinationEditor,/,
    /app\.put\('\/api\/clinical\/order-templates\/:id', authenticateToken, requireOrderDestinationEditor,/,
    /app\.post\('\/api\/clinical\/order-templates\/:id\/retire', authenticateToken, requireOrderDestinationEditor,/]) assert.match(server, re);
  assert.ok(!/app\.delete\('\/api\/clinical\/order-templates/.test(server), 'templates are never deleted');
  const clinicalRoles = require('../clinicalRoles');
  assert.equal(clinicalRoles.canEditOrderDestination({ role: 'user', hasClinicalAccess: true, clinicalRole: 'coordinator' }), true);
});

test('the template id rides on the placed order, and the collection is registered', () => {
  assert.match(server, /built\.order\.templateId = req\.body\.templateId/);
  assert.match(server, /await seedOrderTemplates\(\);/);
  const { COLLECTION_REGISTRY } = require('../dataMigration');
  const reg = COLLECTION_REGISTRY.find(c => c.key === 'order_templates');
  assert.ok(reg, 'order_templates registered');
  assert.equal(reg.phi, false);
});

// The page's applyOrderTemplate is lifted out and RUN, not read.
const lift = () => {
  const start = page.indexOf('const applyOrderTemplate = ');
  const end = page.indexOf('const TemplatePicker = ', start);
  assert.ok(start > 0 && end > start, 'applyOrderTemplate anchors moved');
  const body = page.slice(start, end);
  const BLANK = page.match(/const BLANK_EXTERNAL = (\{[^}]*\});/)[1];
  return new Function(`const BLANK_EXTERNAL = ${BLANK};\n${body}\nreturn applyOrderTemplate;`)();
};

test('picking the home health template fills a referral to an agency not yet chosen', () => {
  const apply = lift();
  const t = { id: 't1', orderType: 'referral', priority: 'routine', fields: T.validate(JSON.parse(JSON.stringify(T.HOME_HEALTH_TEMPLATE))).value.fields };
  const f = apply({ orderType: 'lab', tests: 'CBC', priority: 'stat', diagnosisCodes: ['I10'], standingOrderId: 'so1' }, t, []);
  assert.equal(f.orderType, 'referral');
  assert.equal(f.destination, 'external');
  assert.equal(f.referTo, 'new');
  assert.equal(f.agencyPending, true);
  assert.equal(f.saveProvider, false);
  assert.equal(f.specialty, 'Home Health');
  assert.equal(f.templateId, 't1');
  assert.equal(f.priority, 'routine');
  assert.equal(f.standingOrderId, '');
  assert.deepEqual(f.diagnosisCodes, ['I10'], 'the diagnoses stay the visit\'s own');
  assert.equal(f.receivingFax, '');
});

test('a referral template naming a saved provider picks that provider', () => {
  const apply = lift();
  const t = { id: 't2', orderType: 'referral', fields: { specialty: 'HH', referralProviderId: 'p1' } };
  const f = apply({ diagnosisCodes: [] }, t, [{ id: 'p1', name: 'Amedisys', practice: 'Amedisys Atlanta', fax: '4045550100', phone: '' }]);
  assert.equal(f.referTo, 'saved:p1');
  assert.equal(f.receivingFax, '4045550100');
  assert.equal(f.agencyPending, false);
});

test('a lab template fills the tests and the lab details', () => {
  const apply = lift();
  const f = apply({ orderType: 'referral', collection: '', fasting: false }, { id: 't3', orderType: 'lab', fields: { tests: 'CBC\nCMP', fasting: true, collection: 'home' } }, []);
  assert.equal(f.orderType, 'lab');
  assert.equal(f.tests, 'CBC\nCMP');
  assert.equal(f.fasting, true);
  assert.equal(f.collection, 'home');
});

// ── Save a past order as a template (owner, 2026-12-04) ─────────────────
const HH_ORDER = {
  id: 'o1', clientId: 'c1', encounterUuid: 'e1', orderType: 'referral', priority: 'routine',
  orderReference: 'GFC-ORD-ABCDEF', diagnosisCodes: ['I50.9'], createdAt: '2026-10-06T20:00:00Z',
  orderingClinician: { id: 'u1', name: 'Dr. Ume' }, sends: [{ sentAt: 'x' }], statusHistory: [{ status: 'ordered' }],
  referral: {
    destination: 'external', specialty: 'Home health', reason: 'Skilled nursing, PT and OT',
    clinicalSummary: 'SN for CHF teaching and med management. PT/OT for gait and transfers.',
    urgency: 'urgent', priorAuthRequired: true, priorAuthNumber: 'PA-778899',
    receivingPractice: 'Example Home Health', receivingProvider: 'Intake', receivingFax: '4045550100', receivingPhone: '4045550101',
    agencyPending: false, appointmentDate: '2026-10-10', attachments: [{ kind: 'encounter_note', id: 'n1' }]
  }
};

test('a placed referral becomes a template with its wording and agency, and nothing about the patient', () => {
  const t = T.fromOrder(HH_ORDER);
  assert.ok(!t.error, t.error);
  assert.equal(t.value.orderType, 'referral');
  assert.equal(t.value.name, 'Home health referral');
  const f = t.value.fields;
  assert.equal(f.specialty, 'Home health');
  assert.equal(f.clinicalSummary, HH_ORDER.referral.clinicalSummary);
  assert.equal(f.receivingFax, '4045550100');
  assert.equal(f.agencyPending, false);
  assert.equal(f.urgency, 'urgent');
  assert.equal(f.priorAuthRequired, true);
  for (const k of ['priorAuthNumber', 'appointmentDate', 'attachments', 'clientId', 'diagnosisCodes', 'encounterUuid', 'destination'])
    assert.ok(!(k in f), k);
  const json = JSON.stringify(t.value);
  for (const leak of ['c1', 'e1', 'I50.9', 'GFC-ORD', 'PA-778899', '2026-10', 'Dr. Ume']) assert.ok(!json.includes(leak), leak);
  // And what it holds passes the same validator a typed template does.
  assert.ok(!T.validate(t.value).error);
});

test('a referral with no agency yet stays pending; labs and imaging keep their own details', () => {
  const pending = T.fromOrder({ ...HH_ORDER, referral: { ...HH_ORDER.referral, receivingFax: null, receivingPractice: null, agencyPending: true } });
  assert.equal(pending.value.fields.agencyPending, true);
  assert.ok(!('receivingFax' in pending.value.fields));
  const lab = T.fromOrder({ orderType: 'lab', tests: ['CBC', 'CMP'], notes: 'AM draw', lab: { fasting: true, collection: 'home', specimenNotes: 'two tubes', requisitionNumber: 'Q123', collectedAt: '2026-10-01' } });
  assert.deepEqual(lab.value.fields, { tests: 'CBC\nCMP', notes: 'AM draw', fasting: true, collection: 'home', specimenNotes: 'two tubes' });
  const img = T.fromOrder({ orderType: 'imaging', tests: ['CXR 2 view'], imaging: { facilityName: 'Example Imaging', facilityFax: '4045550199', appointmentDate: '2026-10-02' } });
  assert.deepEqual(img.value.fields, { tests: 'CXR 2 view', facilityName: 'Example Imaging', facilityFax: '4045550199' });
});

test('an internal referral, a DME order or a prescription is not saved as a template', () => {
  assert.equal(T.fromOrder({ ...HH_ORDER, referral: { ...HH_ORDER.referral, destination: 'internal' } }).code, 'TEMPLATE_SOURCE_INTERNAL');
  assert.equal(T.fromOrder({ orderType: 'dme' }).code, 'TEMPLATE_SOURCE_TYPE');
  assert.equal(T.fromOrder(null).code, 'TEMPLATE_SOURCE_TYPE');
});

test("the patient's own identifiers are found in the words, and only labels come back", () => {
  const client = { name: 'Ada Q. Lovelace', dob: '1931-07-05', phone: '(404) 555-1212', mbi: '1EG4-TE5-MK73', address: { street: '12 Peachtree Lane, Atlanta' } };
  const hit = T.patientDetailsIn({ clinicalSummary: 'Ms. Lovelace, DOB 7/5/1931, MBI 1EG4TE5MK73, at 12 Peachtree Lane, phone 404.555.1212' }, client);
  assert.deepEqual(hit, ['name', 'date of birth', 'Medicare or member ID', 'phone number', 'street address']);
  assert.ok(!JSON.stringify(hit).includes('Lovelace'));
  // Lower-case words and other numbers are not this patient.
  assert.deepEqual(T.patientDetailsIn({ clinicalSummary: 'ada compliant ramp; call 404-555-0000; seen 07/05/2026' }, client), []);
  assert.deepEqual(T.patientDetailsIn({}, client), []);
  // An agency that shares a word with the patient's name is not the patient.
  assert.deepEqual(T.patientDetailsIn({ receivingPractice: 'Lovelace Home Health', clinicalSummary: 'SN and PT' }, client), []);
  // Intake answers count when the record itself is blank.
  assert.deepEqual(T.patientDetailsIn({ clinicalSummary: 'born 04/12/1948' }, { name: 'X Y', intake: { dob: '1948-04-12' } }), ['date of birth']);
});

test('the server re-checks the words against the patient before saving a template made from an order', () => {
  assert.match(server, /app\.get\('\/api\/clinical\/orders\/:orderId\/as-template', authenticateToken, requireClinicalRead, requireOrderDestinationEditor/);
  const post = server.slice(server.indexOf("app.post('/api/clinical/order-templates',"), server.indexOf("app.put('/api/clinical/order-templates/:id'"));
  assert.match(post, /fromOrderId/);
  assert.match(post, /loadOrderForActor\(fromOrderId/);
  assert.match(post, /patientDetailsIn\(\{ \.\.\.v\.value\.fields, templateName: v\.value\.name, templateDescription: v\.value\.description \}, found\.client\)/);
  assert.match(post, /if \(left\.length\) \{\s*return res\.status\(422\)/);
  assert.match(post, /TEMPLATE_HAS_PATIENT_DETAILS/);
  assert.match(page, /api\.orderAsTemplate\(order\.id\)/);
  assert.match(page, /fromOrderId=\{order\.id\}/);
});
