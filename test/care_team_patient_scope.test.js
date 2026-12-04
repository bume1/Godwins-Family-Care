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
    assert.ok(/loadOrderForActor\(req\.params\.orderId, res, req\)/.test(h) || /refuseOutsideCareTeam\(req, res,/.test(h) || /internalReferralStep\(/.test(h) || /labStep\(/.test(h),
      `${method.toUpperCase()} ${route} does not check the care team`);
  }
  // The lab steps share one handler, and it loads the order through the loader.
  const labStep = src.slice(src.indexOf('const labStep = '), src.indexOf('const labStep = ') + 400);
  assert.match(labStep, /loadOrderForActor\(req\.params\.orderId, res, req\)/);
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

// ---- Emergency access (owner, 2026-12-02: "A & C") ------------------------
test('a live emergency grant opens one patient, and only for its window', () => {
  const now = Date.parse('2026-12-02T15:00:00Z');
  const g = scope.buildEmergencyGrant({ id: 'g1', user: provider('fnpX'), client: other, reason: 'Covering a visit for a colleague out sick', now });
  assert.equal(Date.parse(g.expiresAt) - now, scope.EMERGENCY_ACCESS_HOURS * 3600 * 1000);
  const ids = scope.activeEmergencyClientIds('fnpX', [g], now + 60000);
  assert.deepStrictEqual(ids, ['c2']);
  const covering = { ...provider('fnpX'), emergencyClientIds: ids };
  assert.equal(scope.canSeePatient(covering, other), true);
  assert.equal(scope.canSeePatient(covering, mine), false, 'a grant for one patient opens no other');
  assert.deepStrictEqual(scope.filterPatients(covering, [mine, other, bare]).map(c => c.id), ['c2']);
  // Expired, revoked, or someone else's grant: nothing.
  assert.deepStrictEqual(scope.activeEmergencyClientIds('fnpX', [g], Date.parse(g.expiresAt) + 1), []);
  assert.deepStrictEqual(scope.activeEmergencyClientIds('fnpX', [{ ...g, revokedAt: '2026-12-02T15:30:00Z' }], now + 60000), []);
  assert.deepStrictEqual(scope.activeEmergencyClientIds('someoneElse', [g], now + 60000), []);
});

test('emergency access needs a real reason', () => {
  assert.ok(scope.emergencyReasonError(''));
  assert.ok(scope.emergencyReasonError('   '));
  assert.ok(scope.emergencyReasonError('covering'));
  assert.ok(scope.emergencyReasonError('x'.repeat(501)));
  assert.equal(scope.emergencyReasonError('Covering today\'s visit for Bethel'), null);
});

test('emergency access is wired: attached in auth, granted with a reason, logged, reviewed', () => {
  const start = src.indexOf('const authenticateToken = async');
  const auth = src.slice(start, src.indexOf('const canAccessProject', start));
  assert.match(auth, /req\.user\.emergencyClientIds = patientScope\.activeEmergencyClientIds\(/);
  assert.ok(auth.indexOf('emergencyClientIds =') < auth.indexOf('patientScope.NOT_ASSIGNED'), 'grants attach before the scope check');
  const post = handlerOf('post', '/api/clinical/emergency-access');
  assert.match(post, /requireEmergencyAccessRequester/);
  assert.match(post, /patientScope\.emergencyReasonError\(body\.reason\)/);
  assert.match(post, /'emergency_access_granted'/);
  assert.doesNotMatch(post, /logActivity\([^;]*reason:/, 'the audit row names the grant, not the reason text');
  assert.match(handlerOf('get', '/api/clinical/emergency-access/search'), /'emergency_access_search'/);
  assert.match(handlerOf('get', '/api/admin/emergency-access'), /requireAuditReader/);
  const reg = require('../dataMigration').COLLECTION_REGISTRY.find(c => c.key === 'emergency_access_grants');
  assert.ok(reg && reg.phi === true, 'emergency_access_grants is registered as PHI');
});

// ---- Ending emergency access early (owner, 2026-12-02: managers and admins only)
test('only a manager or the Super Admin may end emergency access, and ending closes the grant', () => {
  assert.equal(scope.canEndEmergencyAccess(admin), true);
  assert.equal(scope.canEndEmergencyAccess(manager), true);
  assert.equal(scope.canEndEmergencyAccess(coordinator), false, 'a care coordinator is not a manager here');
  assert.equal(scope.canEndEmergencyAccess(provider('fnp1')), false);
  assert.equal(scope.canEndEmergencyAccess(caseManager('cm1')), false);
  assert.equal(scope.canEndEmergencyAccess({ ...admin, accountStatus: 'inactive' }), false);
  const now = Date.parse('2026-12-02T15:00:00Z');
  const g = scope.buildEmergencyGrant({ id: 'g1', user: provider('fnpX'), client: other, reason: 'Covering a visit for a colleague out sick', now });
  const ended = scope.endEmergencyGrant(g, { by: manager, reason: ' colleague is back ', now: now + 60000 });
  assert.equal(ended.revokedBy, 'm1');
  assert.equal(ended.revokeReason, 'colleague is back');
  assert.equal(ended.reason, g.reason, 'the original reason is kept');
  assert.deepStrictEqual(scope.activeEmergencyClientIds('fnpX', [ended], now + 120000), [], 'an ended grant opens nothing');
});

test('the end route is gated, logged and never deletes the grant', () => {
  const h = handlerOf('post', '/api/clinical/emergency-access/:grantId/end');
  assert.match(h, /requireEmergencyAccessEnder/);
  assert.match(h, /patientScope\.endEmergencyGrant\(/);
  assert.match(h, /'emergency_access_ended'/);
  assert.doesNotMatch(h, /\.splice\(|\.filter\(/, 'ending stamps the grant; it is never removed');
  assert.match(handlerOf('get', '/api/clinical/emergency-access/active'), /requireEmergencyAccessEnder/);
  const gate = src.slice(src.indexOf('const requireEmergencyAccessEnder'), src.indexOf('const requireEmergencyAccessEnder') + 300);
  assert.match(gate, /patientScope\.canEndEmergencyAccess\(req\.user\)/);
});
