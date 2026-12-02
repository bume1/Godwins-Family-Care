'use strict';
// CARE TEAM SCOPE (owner, 2026-12-02): "we need to put safeguards in the app
// for care teams to only see patient information they are assigned to."
// patientScope.js holds the rule; server.js enforces it on every route that
// names a patient as :clientId (in authenticateToken), on the routes that reach
// a patient through another record, and on every work list.
// scripts/verify_patient_scope.js proves it over real HTTP.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const scope = require('../patientScope');

const team = { assignedFNPs: ['fnp1'], assignedCaseManager: 'cm1', supportingCaseManagers: ['cm2'],
  careCoordinators: ['co1'], primaryCaregiver: 'cg1', backupCaregiver: 'cg2' };
const mine = { id: 'c1', role: 'client', careTeam: team };
const other = { id: 'c2', role: 'client', careTeam: { assignedFNPs: [] } };
const bare = { id: 'c3', role: 'client' };

const provider = (id, extra = {}) => ({ id, role: 'user', accountType: 'provider', clinicalRole: 'provider', ...extra });
const caseManager = (id) => ({ id, role: 'caseManager', accountType: 'lmsw', clinicalRole: 'lmsw' });
const admin = { id: 'a1', role: 'admin', accountType: 'admin' };
const manager = { id: 'm1', role: 'user', accountType: 'manager', isManager: true, clinicalRole: 'readOnly' };
const coordinator = { id: 'co9', role: 'user', accountType: 'coordinator', isManager: true, clinicalRole: 'coordinator' };

test('every care team slot counts', () => {
  assert.deepStrictEqual(scope.careTeamIds(mine).sort(), ['cg1', 'cg2', 'cm1', 'cm2', 'co1', 'fnp1']);
  assert.deepStrictEqual(scope.careTeamIds(bare), []);
  assert.equal(scope.isOnCareTeam(provider('fnp1'), mine), true);
  assert.equal(scope.isOnCareTeam(caseManager('cm2'), mine), true, 'a supporting case manager is on the team');
});

test('a clinician or case manager sees only their assigned patients', () => {
  assert.equal(scope.isScoped(provider('fnp1')), true);
  assert.equal(scope.canSeePatient(provider('fnp1'), mine), true);
  assert.equal(scope.canSeePatient(provider('fnp1'), other), false);
  assert.equal(scope.canSeePatient(provider('fnpX'), mine), false);
  assert.equal(scope.canSeePatient(caseManager('cm1'), mine), true);
  assert.equal(scope.canSeePatient(caseManager('cm1'), other), false);
  assert.equal(scope.canSeePatient(provider('fnp1'), bare), false, 'no care team means nobody is assigned');
  assert.deepStrictEqual(scope.filterPatients(provider('fnp1'), [mine, other, bare]).map(c => c.id), ['c1']);
});

test('the office keeps the whole roster: admin, manager, care coordinator', () => {
  for (const u of [admin, manager, coordinator]) {
    assert.equal(scope.isScoped(u), false, u.accountType);
    assert.equal(scope.canSeePatient(u, other), true, u.accountType);
    assert.equal(scope.visibleClientIds(u, [mine, other]), null, u.accountType);
  }
});

test('the roster follows the Clients and Billing modules, both ways', () => {
  // A provider an admin granted the Clients module sees everyone.
  assert.equal(scope.isScoped(provider('p', { moduleAccess: { granted: ['clients'], removed: [] } })), false);
  assert.equal(scope.isScoped(provider('p', { moduleAccess: { granted: ['billing'], removed: [] } })), false);
  // A coordinator with Clients and Billing taken away is held to their care team.
  const narrowed = { ...coordinator, moduleAccess: { granted: [], removed: ['clients', 'billing'] } };
  assert.equal(scope.isScoped(narrowed), true);
  assert.equal(scope.canSeePatient(narrowed, mine), false);
  assert.equal(scope.canSeePatient({ ...narrowed, id: 'co1' }, mine), true);
  // An inactive account holds no roster.
  assert.equal(scope.hasRosterAccess({ ...admin, accountStatus: 'inactive' }), false);
});

test('caregivers, liaisons, clients and family are left to their own rules', () => {
  for (const role of ['vendor', 'liaison', 'client', 'family']) {
    assert.equal(scope.isScoped({ id: 'x', role }), false, role);
  }
});

test('rows with no patient are hidden from a scoped viewer and shown to the office', () => {
  const ids = scope.visibleClientIds(provider('fnp1'), [mine, other]);
  assert.equal(scope.rowVisible(ids, 'c1'), true);
  assert.equal(scope.rowVisible(ids, 'c2'), false);
  assert.equal(scope.rowVisible(ids, null), false);
  assert.equal(scope.rowVisible(null, null), true);
});

// ---- Build enforcement: the rule is applied where the data leaves ---------
const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8')
  .replace(/^\s*\/\/.*$/gm, '');   // line comments only: a '/*' inside a path string is not a comment
const handlerOf = (method, route) => {
  const start = src.indexOf(`app.${method}('${route}'`);
  assert.ok(start !== -1, `route ${method.toUpperCase()} ${route} not found`);
  const next = src.indexOf('\napp.', start + 10);
  return src.slice(start, next === -1 ? undefined : next);
};

test('authenticateToken refuses an unassigned :clientId for a scoped viewer', () => {
  const start = src.indexOf('const authenticateToken = async');
  const body = src.slice(start, src.indexOf('const canAccessProject', start));
  assert.match(body, /req\.params && req\.params\.clientId/);
  assert.match(body, /patientScope\.isScoped\(req\.user\)/);
  assert.match(body, /!patientScope\.canSeePatient\(req\.user, target\)/);
  assert.match(body, /return res\.status\(403\)\.json\(patientScope\.NOT_ASSIGNED\)/);
  // ...and it runs before the route, i.e. before the final next().
  assert.ok(body.indexOf('patientScope.NOT_ASSIGNED') < body.lastIndexOf('next();'));
});

test('routes that reach a patient through another record ask the care team rule', () => {
  const routes = [
    ['get', '/api/clinical/prescriptions/:rxId/copy'],
    ['post', '/api/clinical/prescriptions/:rxId/transmission'],
    ['post', '/api/clinical/results/:resultId/acknowledge'],
    ['post', '/api/clinical/orders/:orderId/status'],
    ['post', '/api/clinical/orders/:orderId/co-sign'],
    ['post', '/api/clinical/calls/:callId/document'],
    ['post', '/api/clinical/calls/:callId/dismiss'],
    ['post', '/api/clinical/ai/reviews/:id/decisions'],
    ['get', '/api/clinical/nearby']
  ];
  for (const [m, r] of routes) assert.match(handlerOf(m, r), /refuseOutsideCareTeam\(req, res,/, r);
  // Every order route goes through the loader, and the loader asks.
  const orderRoutes = src.match(/app\.(get|post|put)\('\/api\/clinical\/orders\/:orderId[^']*'/g) || [];
  assert.ok(orderRoutes.length >= 10);
  for (const decl of orderRoutes) {
    const route = decl.match(/'([^']+)'/)[1]; const method = decl.match(/app\.(\w+)/)[1];
    const h = handlerOf(method, route);
    assert.ok(/loadOrderForActor\(req\.params\.orderId, res, req\)/.test(h) || /refuseOutsideCareTeam\(req, res,/.test(h) || /internalReferralStep\(/.test(h),
      `${method.toUpperCase()} ${route} does not check the care team`);
  }
  const loader = src.slice(src.indexOf('const loadOrderForActor = async'), src.indexOf('const loadOrderForActor = async') + 700);
  assert.match(loader, /refuseOutsideCareTeam\(req, res, order\.clientId\)/);
});

test('every work list is narrowed to the viewer\'s patients', () => {
  for (const [m, r] of [
    ['get', '/api/clinical/patients'], ['get', '/api/clinical/inbox'], ['get', '/api/clinical/results/inbox'],
    ['get', '/api/clinical/orders/overdue'], ['get', '/api/clinical/work-queues'], ['get', '/api/clinical/encounters/queue'],
    ['get', '/api/clinical/my-day'], ['get', '/api/clinical/digest'], ['get', '/api/clinical/appointments'],
    ['get', '/api/gfc/admin/enrollment/list']
  ]) assert.match(handlerOf(m, r), /patientScope\.(filterPatients|visibleClientIds)\(req\.user/, r);
});

test('being booked onto a visit puts the clinician on the care team', () => {
  assert.match(handlerOf('post', '/api/clinical/patients/:clientId/appointments'), /addToCareTeamForVisit\(/);
  assert.match(handlerOf('put', '/api/clinical/appointments/:eid/attendees'), /addToCareTeamForVisit\(/);
});
