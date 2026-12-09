// The partner API (2026-12-09): KaiCare reads only the patients the Super Admin
// switches on, with its own key. Driven through the shipped router over HTTP.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const express = require('express');
const papi = require('../partnerApi');
const partnerRoutes = require('../routes/partners');
const patientPublish = require('../patientPublish');

const F = '/api/partner/fhir/R4';
const ids = (bundle) => (bundle.entry || []).map(e => e.resource.id);

const memDb = (seed = {}) => {
  const data = JSON.parse(JSON.stringify(seed));
  return { get: async (k) => (k in data ? JSON.parse(JSON.stringify(data[k])) : null), set: async (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); }, data };
};
const ADMIN = { id: 'a1', role: 'admin', name: 'Bianca Ume' };
const MANAGER = { id: 'm1', role: 'user', accountType: 'manager', name: 'Mgr' };
const TEST_PT = {
  id: 'c-test', role: 'client', name: 'TEST PatientOne', dob: '1940-01-02', phone: '404-555-0100', email: 't@example.com', serviceLine: 'ihpc',
  payer: { ssnLast4: '1234' },
  intake: { dob: '1940-01-02', medicare: { id: '1EG4TE5MK73', rank: 'primary' }, medicalTeam: { pcpName: 'Dr Who' }, conditions: ['Hypertension'], medications: [{ name: 'Lisinopril', dose: '10 mg' }] },
  rateAgreement: { hourlyRate: 30 }, openEmrPatientId: 'puuid-secret'
};
const REAL_PT = { id: 'c-real', role: 'client', name: 'Dorothy Example', dob: '1930-05-05', intake: {} };
const OTHER_TEST = { id: 'c-test2', role: 'client', name: 'TEST PatientTwo', intake: {} };

const PARTNER_USER = { id: 'p1', role: 'partner', partnerId: 'kaicare', name: 'Hari', email: 'hari@example.com' };
const boot = async (seed = {}) => {
  const db = memDb({ users: [ADMIN, MANAGER, TEST_PT, REAL_PT, OTHER_TEST, PARTNER_USER], ...seed });
  const welcomes = []; const revoked = [];
  const activity = [];
  const app = express();
  app.use(express.json());
  const authenticateToken = (req, res, next) => {
    const who = req.headers['x-test-user'];
    if (!who) return res.status(401).json({ code: 'AUTH_MISSING' });
    if (who === 'partner') { req.user = (db.data.users || []).find(u => u.id === 'p1'); return next(); }
    req.user = who === 'admin' ? ADMIN : MANAGER; next();
  };
  app.use(partnerRoutes({
    db, getUsers: async () => (await db.get('users')) || [],
    authenticateToken, logActivity: async (...a) => { activity.push(a); }, audit: { bindUser() {} },
    patientPublish, practiceToday: () => '2026-12-09',
    hashPassword: async (pw) => 'hashed:' + pw.length, sendWelcomeEmail: async (u) => { welcomes.push(u.email); return { success: true }; },
    revokeSessions: async (id) => { revoked.push(id); }, invalidateUsersCache: () => {}, newId: () => 'new-' + Math.random().toString(36).slice(2)
  }));
  const srv = await new Promise(r => { const s = http.createServer(app).listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, { user, key, body } = {}) => {
    const headers = {};
    if (user) headers['x-test-user'] = user;
    if (key) headers.authorization = `Bearer ${key}`;
    if (body) headers['content-type'] = 'application/json';
    const r = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  return { db, call, activity, welcomes, revoked, close: () => srv.close() };
};

test('nothing is reachable without a valid key', async () => {
  const t = await boot();
  try {
    const none = await t.call('GET', `${F}/Patient`);
    assert.strictEqual(none.status, 401);
    assert.strictEqual(none.body.resourceType, 'OperationOutcome');
    assert.strictEqual((await t.call('GET', `${F}/Patient`, { key: 'gfcp_kaicare_' + 'x'.repeat(43) })).status, 401);
    assert.strictEqual((await t.call('GET', `${F}/Condition`)).status, 401);
    // The CapabilityStatement is public and carries no patient data.
    const cap = await t.call('GET', `${F}/metadata`);
    assert.strictEqual(cap.status, 200);
    assert.strictEqual(cap.body.resourceType, 'CapabilityStatement');
    assert.strictEqual(cap.body.fhirVersion, '4.0.1');
  } finally { t.close(); }
});

test('only the Super Admin manages partners', async () => {
  const t = await boot();
  try {
    assert.strictEqual((await t.call('GET', '/api/admin/partners', { user: 'manager' })).status, 403);
    assert.strictEqual((await t.call('POST', '/api/admin/partners/kaicare/key', { user: 'manager' })).status, 403);
    assert.strictEqual((await t.call('POST', '/api/admin/partners/nobody/key', { user: 'admin' })).status, 404);
  } finally { t.close(); }
});

test('the key is shown once and only its hash is stored', async () => {
  const t = await boot();
  try {
    const r = await t.call('POST', '/api/admin/partners/kaicare/key', { user: 'admin' });
    assert.strictEqual(r.status, 200);
    assert.match(r.body.key, /^gfcp_kaicare_/);
    const stored = JSON.stringify(t.db.data.partner_api_keys);
    assert.ok(!stored.includes(r.body.key), 'the raw key must never be stored');
    assert.ok(stored.includes(papi.hashKey(r.body.key)));
    const view = await t.call('GET', '/api/admin/partners', { user: 'admin' });
    assert.ok(!JSON.stringify(view.body).includes(r.body.key), 'the key is not shown again');
  } finally { t.close(); }
});

test('a patient is invisible until shared, and the test lock holds real patients back', async () => {
  const t = await boot();
  try {
    const { body: { key } } = await t.call('POST', '/api/admin/partners/kaicare/key', { user: 'admin' });
    let list = await t.call('GET', `${F}/Patient`, { key });
    assert.strictEqual(list.body.resourceType, 'Bundle');
    assert.deepStrictEqual(ids(list.body), []);
    assert.strictEqual((await t.call('GET', `${F}/Patient/c-test`, { key })).status, 404);

    const blocked = await t.call('PUT', '/api/admin/partners/kaicare/patients/c-real', { user: 'admin', body: { shared: true } });
    assert.strictEqual(blocked.status, 409);
    assert.strictEqual(blocked.body.code, 'PARTNER_TEST_ONLY');

    assert.strictEqual((await t.call('PUT', '/api/admin/partners/kaicare/patients/c-test', { user: 'admin', body: { shared: true } })).status, 200);
    list = await t.call('GET', `${F}/Patient`, { key });
    assert.deepStrictEqual(ids(list.body), ['c-test']);
    // Another patient that exists answers exactly like one that does not.
    for (const path of ['Patient/X', 'Patient/X/$everything']) {
      const other = await t.call('GET', `${F}/${path.replace('X', 'c-test2')}`, { key });
      const none = await t.call('GET', `${F}/${path.replace('X', 'does-not-exist')}`, { key });
      assert.strictEqual(other.status, 404);
      assert.deepStrictEqual([other.status, other.body], [none.status, none.body]);
    }
    const otherSearch = await t.call('GET', `${F}/Condition?patient=Patient/c-test2`, { key });
    assert.deepStrictEqual([otherSearch.status, otherSearch.body.total], [200, 0]);
    assert.deepStrictEqual(ids((await t.call('GET', `${F}/Patient?_id=c-test2`, { key })).body), []);

    // Lifting the lock lets a real patient be shared, one at a time.
    await t.call('PUT', '/api/admin/partners/kaicare/settings', { user: 'admin', body: { testOnly: false } });
    assert.strictEqual((await t.call('PUT', '/api/admin/partners/kaicare/patients/c-real', { user: 'admin', body: { shared: true } })).status, 200);
    list = await t.call('GET', `${F}/Patient`, { key });
    assert.deepStrictEqual(ids(list.body).sort(), ['c-real', 'c-test']);
  } finally { t.close(); }
});

test('stopping sharing and revoking the key both end access at once', async () => {
  const t = await boot();
  try {
    const { body: { key } } = await t.call('POST', '/api/admin/partners/kaicare/key', { user: 'admin' });
    await t.call('PUT', '/api/admin/partners/kaicare/patients/c-test', { user: 'admin', body: { shared: true } });
    assert.strictEqual((await t.call('GET', `${F}/Patient/c-test`, { key })).status, 200);
    await t.call('PUT', '/api/admin/partners/kaicare/patients/c-test', { user: 'admin', body: { shared: false } });
    assert.strictEqual((await t.call('GET', `${F}/Patient/c-test`, { key })).status, 404);
    const hist = t.db.data.partner_patient_sharing.find(r => r.clientId === 'c-test').history;
    assert.strictEqual(hist.length, 1, 'turning sharing off keeps the record of when it was on');

    const { body: { key: key2 } } = await t.call('POST', '/api/admin/partners/kaicare/key', { user: 'admin' });
    assert.strictEqual((await t.call('GET', `${F}/Patient`, { key })).status, 401, 'a replaced key stops working');
    assert.strictEqual((await t.call('GET', `${F}/Patient`, { key: key2 })).status, 200);
    await t.call('DELETE', '/api/admin/partners/kaicare/key', { user: 'admin' });
    assert.strictEqual((await t.call('GET', `${F}/Patient`, { key: key2 })).status, 401);
  } finally { t.close(); }
});

test('the record carries what care management needs and nothing it should not', async () => {
  const seed = {
    encounter_billing: [
      { clientId: 'c-test', encounterUuid: 'e1', date: '2026-11-01', diagnoses: [{ code: 'I10', description: 'Essential hypertension' }] },
      { clientId: 'c-test', encounterUuid: 'e2', date: '2026-11-20', diagnoses: [{ code: 'E11.9', description: 'Type 2 diabetes' }] },
      { clientId: 'c-real', encounterUuid: 'e3', date: '2026-11-20', diagnoses: [{ code: 'Z00.00', description: 'Other patient' }] }
    ],
    encounter_attestations: [{ encounterUuid: 'e1', signedAt: '2026-11-01T15:00:00Z' }, { encounterUuid: 'e3', signedAt: '2026-11-20T15:00:00Z' }],
    patient_published_visits: [{ clientId: 'c-test', encounterUuid: 'e1', visit: { date: '2026-11-01', provider: 'Bethel Godwins', reason: 'Follow-up', status: 'complete' }, note: { subjective: ['secret note text'] } }]
  };
  const t = await boot(seed);
  try {
    const { body: { key } } = await t.call('POST', '/api/admin/partners/kaicare/key', { user: 'admin' });
    await t.call('PUT', '/api/admin/partners/kaicare/patients/c-test', { user: 'admin', body: { shared: true } });
    const { status, body } = await t.call('GET', `${F}/Patient/c-test/$everything`, { key });
    assert.strictEqual(status, 200);
    assert.strictEqual(body.resourceType, 'Bundle');
    assert.strictEqual(body.type, 'searchset');
    const of = (type) => body.entry.map(e => e.resource).filter(r => r.resourceType === type);
    const pt = of('Patient')[0];
    assert.strictEqual(pt.birthDate, '1940-01-02');
    assert.ok(body.entry.every(e => e.fullUrl.includes('/api/partner/fhir/R4/')), 'every entry has a fullUrl');
    const cov = of('Coverage')[0];
    assert.strictEqual(cov.identifier[0].system, 'http://hl7.org/fhir/sid/us-mbi');
    assert.strictEqual(cov.identifier[0].value, '1EG4TE5MK73');
    assert.strictEqual(cov.beneficiary.reference, 'Patient/c-test');
    const dx = of('Condition').filter(c => c.code.coding && c.code.coding[0].system === 'http://hl7.org/fhir/sid/icd-10-cm');
    assert.deepStrictEqual(dx.map(c => c.code.coding[0].code), ['I10'], 'only signed visits, only this patient');
    assert.ok(of('Condition').some(c => c.code.text === 'Hypertension'), 'the problem list comes through');
    assert.strictEqual(of('MedicationStatement')[0].medicationCodeableConcept.text, 'Lisinopril 10 mg');
    assert.ok(of('Encounter').some(e => e.participant && e.participant[0].individual.display === 'Bethel Godwins'));
    for (const r of body.entry.map(e => e.resource)) {
      if (r.resourceType !== 'Patient') assert.ok(JSON.stringify(r).includes('Patient/c-test'), `${r.resourceType} points at its patient`);
    }
    // A type search returns the same resources.
    const cond = await t.call('GET', `${F}/Condition?patient=c-test`, { key });
    assert.strictEqual(cond.body.total, of('Condition').length);
    assert.strictEqual((await t.call('GET', `${F}/Patient/c-test/$nothing`, { key })).status, 404);
    assert.strictEqual((await t.call('GET', `${F}/Practitioner`, { key })).status, 404);
    const text = JSON.stringify(body);
    for (const bad of ['secret note text', '1234', 'puuid-secret', 'hourlyRate', 'Other patient']) assert.ok(!text.includes(bad), `must not send ${bad}`);
    const walk = (o) => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { assert.ok(!papi.NEVER_SENT.includes(k), `key ${k} must not be sent`); walk(v); } };
    walk(body);
    assert.ok(t.activity.some(a => a[2] === 'partner_patient_record_read' && a[4] === 'c-test'), 'every record read is logged');
  } finally { t.close(); }
});

test('the router never calls OpenEMR', () => {
  const src = require('fs').readFileSync(require.resolve('../routes/partners.js'), 'utf8') + require('fs').readFileSync(require.resolve('../partnerApi.js'), 'utf8');
  const code = src.replace(/\/\/.*$/gm, '');
  assert.ok(!/require\([^)]*openemr/i.test(code) && !/forActor\(/.test(code));
});

test('a partner login sees only its shared patients, through the same record', async () => {
  const t = await boot();
  try {
    await t.call('PUT', '/api/admin/partners/kaicare/patients/c-test', { user: 'admin', body: { shared: true } });
    const list = await t.call('GET', '/api/partner-portal/patients', { user: 'partner' });
    assert.strictEqual(list.status, 200);
    assert.deepStrictEqual(list.body.patients.map(p => p.patientId), ['c-test']);
    assert.strictEqual((await t.call('GET', '/api/partner-portal/patients/c-test2', { user: 'partner' })).status, 404);
    assert.strictEqual((await t.call('GET', '/api/partner-portal/patients/c-real', { user: 'partner' })).status, 404);
    const rec = await t.call('GET', '/api/partner-portal/patients/c-test', { user: 'partner' });
    assert.strictEqual(rec.status, 200);
    assert.strictEqual(rec.body.patient.patientId, 'c-test');
    const read = t.activity.find(a => a[2] === 'partner_patient_record_read');
    assert.strictEqual(read[5].via, 'login');
    // Staff are not partner logins.
    assert.strictEqual((await t.call('GET', '/api/partner-portal/patients', { user: 'manager' })).status, 403);
  } finally { t.close(); }
});

test('the Super Admin adds and turns off a partner login', async () => {
  const t = await boot();
  try {
    assert.strictEqual((await t.call('POST', '/api/admin/partners/kaicare/logins', { user: 'manager', body: { name: 'X', email: 'x@example.com' } })).status, 403);
    assert.strictEqual((await t.call('POST', '/api/admin/partners/kaicare/logins', { user: 'admin', body: { name: 'Dup', email: 'HARI@example.com' } })).status, 409);
    const r = await t.call('POST', '/api/admin/partners/kaicare/logins', { user: 'admin', body: { name: 'Luis', email: 'luis@example.com' } });
    assert.strictEqual(r.status, 200);
    const made = t.db.data.users.find(u => u.email === 'luis@example.com');
    assert.strictEqual(made.role, 'partner');
    assert.strictEqual(made.partnerId, 'kaicare');
    assert.strictEqual(made.requirePasswordChange, true);
    assert.deepStrictEqual(t.welcomes, ['luis@example.com']);
    assert.ok(r.body.partners[0].logins.some(l => l.email === 'luis@example.com' && l.active));
    const off = await t.call('POST', '/api/admin/partners/kaicare/logins/p1/active', { user: 'admin', body: { active: false } });
    assert.strictEqual(off.status, 200);
    assert.strictEqual(t.db.data.users.find(u => u.id === 'p1').accountStatus, 'inactive');
    assert.deepStrictEqual(t.revoked, ['p1']);
    assert.strictEqual((await t.call('GET', '/api/partner-portal/patients', { user: 'partner' })).status, 403);
    assert.strictEqual((await t.call('POST', '/api/admin/partners/kaicare/logins/a1/active', { user: 'admin', body: { active: false } })).status, 404,
      'only a partner login can be turned off here');
  } finally { t.close(); }
});

test('activity shows what the partner read, never record contents', async () => {
  const t = await boot();
  try {
    await t.call('PUT', '/api/admin/partners/kaicare/patients/c-test', { user: 'admin', body: { shared: true } });
    t.db.data.activity_log = t.activity.map(a => ({ userId: a[0], userName: a[1], action: a[2], entityType: a[3], entityId: a[4], details: a[5], timestamp: '2026-12-09T15:00:00Z' }));
    t.db.data.activity_log.unshift({ userId: 'p1', userName: 'Hari', action: 'partner_patient_record_read', entityType: 'client', entityId: 'c-test',
      details: { partnerId: 'kaicare', patientId: 'c-test', via: 'login' }, timestamp: '2026-12-09T16:00:00Z' });
    t.db.data.activity_log.push({ userId: 'x', action: 'client_viewed', details: { patientId: 'c-real' } });
    const r = await t.call('GET', '/api/admin/partners/kaicare/activity', { user: 'admin' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.items[0].via, 'login');
    assert.strictEqual(r.body.items[0].patientName, 'TEST PatientOne');
    assert.ok(r.body.items.every(i => i.action.startsWith('partner_')));
    assert.strictEqual((await t.call('GET', '/api/admin/partners/kaicare/activity', { user: 'manager' })).status, 403);
  } finally { t.close(); }
});

test('a partner login reaches only the partner portal and its own account routes', () => {
  assert.ok(papi.partnerLoginAllows('GET', '/api/partner-portal/patients'));
  assert.ok(papi.partnerLoginAllows('GET', '/api/partner-portal/patients/c-test?x=1'));
  assert.ok(papi.partnerLoginAllows('POST', '/api/auth/logout'));
  for (const [m, p] of [['GET', '/api/clinical/patients'], ['GET', '/api/clinical/emergency-access/search'], ['POST', '/api/clinical/emergency-access'],
    ['GET', '/api/users'], ['GET', '/api/gfc/admin/enrollment'], ['GET', '/api/messaging/threads'], ['POST', '/api/partner-portal/patients'],
    ['GET', '/api/admin/partners'], ['GET', '/api/partner/fhir/R4/Patient'], ['GET', '/api/partner-portal/patients/a/b']]) {
    assert.strictEqual(papi.partnerLoginAllows(m, p), false, `${m} ${p} must be refused`);
  }
  assert.strictEqual(papi.isPartnerLogin({ role: 'partner', partnerId: 'nobody' }), false);
});

test('server.js applies the partner allow-list inside authenticateToken, for every route', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  const a = src.indexOf('const authenticateToken = ');
  assert.ok(a > -1);
  const body = src.slice(a, src.indexOf('\n};', a));
  assert.match(body, /\n\s+if \(freshUser\.role === partnerApi\.PARTNER_LOGIN_ROLE\) \{/);
  assert.match(body, /if \(!partnerApi\.partnerLoginAllows\(req\.method, req\.originalUrl \|\| req\.path\)\) \{/);
  assert.match(body, /return res\.status\(403\)\.json\(partnerApi\.PARTNER_LOGIN_REFUSED\);\n\s+\}\n\s+\}/);
  assert.strictEqual(require('../accountTypes').landingFor({ role: 'partner', partnerId: 'kaicare' }), '/partner');
  assert.strictEqual(require('../mfa').mfaRequiredFor({ role: 'partner', partnerId: 'kaicare' }, []), true);
});
