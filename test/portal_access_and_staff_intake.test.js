'use strict';
// Owner, 2026-12-01: a converted free-assessment patient can be given their
// own login (email or mobile), and the office finishing the intake with a
// family moves the client to Intake complete (Ready for review) on its own.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const SERVER = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const UI = fs.readFileSync(path.join(root, 'public', 'client-account-ui.js'), 'utf8');

// Lift the two helpers out of server.js and run them against stubs.
function liftIntakeHelpers({ required = ['a', 'b'] } = {}) {
  const start = SERVER.indexOf('function intakeSubmitBlockers(client)');
  const end = SERVER.indexOf('// POST /api/gfc/intake/submit');
  assert.ok(start > 0 && end > start, 'helpers not found where expected');
  return new Function('requiredConsentTypes', 'isConsentSatisfied', 'validateClientCoreFields', 'deriveAge',
    `${SERVER.slice(start, end)}; return { intakeSubmitBlockers, completeIntakeIfReady };`)(
    () => required,
    (c) => !!c && (c.status === 'signed' || c.status === 'signed_offline'),
    () => ({}),
    () => 80
  );
}
const signed = { status: 'signed_offline' };
const full = () => ({
  enrollmentStatus: 'intake_pending', serviceLine: 'PHC',
  consents: { a: signed, b: signed },
  intake: { dob: '1946-01-02', primaryContact: { name: 'Ann' } }
});
const actor = { id: 'u1', name: 'Coord One' };

test('a complete record moves to intake_complete and records who completed it', () => {
  const { completeIntakeIfReady } = liftIntakeHelpers();
  const c = full();
  assert.strictEqual(completeIntakeIfReady(c, actor), true);
  assert.strictEqual(c.enrollmentStatus, 'intake_complete');
  assert.strictEqual(c.intakeCompletedBy.kind, 'staff');
  assert.strictEqual(c.intakeCompletedBy.id, 'u1');
  assert.ok(c.intake.submittedAt);
  assert.strictEqual(c.intake.age, 80);
});

test('a missing consent, DOB or primary contact keeps it pending', () => {
  const { completeIntakeIfReady, intakeSubmitBlockers } = liftIntakeHelpers();
  const a = full(); a.consents.b = { status: 'pending' };
  assert.strictEqual(completeIntakeIfReady(a, actor), false);
  assert.strictEqual(a.enrollmentStatus, 'intake_pending');
  assert.deepStrictEqual(intakeSubmitBlockers(a).missingConsents, ['b']);
  const b = full(); delete b.intake.dob;
  assert.strictEqual(completeIntakeIfReady(b, actor), false);
  const c = full(); c.intake.primaryContact = {};
  assert.strictEqual(completeIntakeIfReady(c, actor), false);
  assert.strictEqual(c.intakeCompletedBy, undefined);
});

test('an enrolled or already-complete client is never moved back or restamped', () => {
  const { completeIntakeIfReady } = liftIntakeHelpers();
  const c = full(); c.enrollmentStatus = 'enrolled';
  assert.strictEqual(completeIntakeIfReady(c, actor), false);
  assert.strictEqual(c.enrollmentStatus, 'enrolled');
  assert.strictEqual(c.intakeCompletedBy, undefined);
});

test('the client Submit and the office path read the same blockers', () => {
  const submit = SERVER.slice(SERVER.indexOf("app.post('/api/gfc/intake/submit'"), SERVER.indexOf('// Flip the gate.'));
  assert.match(submit, /intakeSubmitBlockers\(client\)/);
  assert.doesNotMatch(submit, /requiredConsentTypes\(/, 'submit restates the consent rule instead of sharing it');
});

test('a staff details save and a paper signature both try to complete the intake', () => {
  const details = SERVER.slice(SERVER.indexOf("app.put('/api/gfc/admin/enrollment/:clientId/details'"));
  assert.match(details.slice(0, 12000), /\n\s+const intakeCompleted = completeIntakeIfReady\(client, req\.user\);/);
  const offline = SERVER.slice(SERVER.indexOf("app.post('/api/gfc/admin/enrollment/:clientId/consent/:type/offline'"));
  assert.match(offline.slice(0, 8000), /\n\s+const intakeCompleted = completeIntakeIfReady\(client, req\.user\);/);
});

test('portal access: gated to the office, one channel, placeholder only, a link never a password', () => {
  const start = SERVER.indexOf("app.post('/api/gfc/admin/enrollment/:clientId/portal-access'");
  assert.ok(start > 0, 'portal-access route missing');
  const route = SERVER.slice(start, SERVER.indexOf('\n});\n', start));
  assert.match(route, /authenticateToken, requireEnrollmentManager/);
  assert.match(route, /PORTAL_ACCESS_CHANNEL_REQUIRED/);
  assert.match(route, /isPlaceholderEmail\(client\.email\) \|\| client\.loginPhone/);
  assert.match(route, /PORTAL_ACCESS_EXISTS/);
  assert.match(route, /EMAIL_IN_USE/);
  assert.match(route, /checkLoginPhone/);
  assert.match(route, /passwordSetLinks\.buildLink\(/);
  assert.match(route, /sendPhoneWelcome\(client\)/);
  assert.doesNotMatch(route, /generateTempPassword|temporaryPassword|sendWelcomeEmail\(/, 'a password must never be sent');
  assert.doesNotMatch(route, /client\.password\s*=/, 'the route must not set a password');
});

test('the account section offers Give Portal Access only to a patient with no login', () => {
  assert.match(UI, /const GivePortalAccess = /);
  assert.match(UI, /\{client\.noLogin && client\.role !== 'family' && <GivePortalAccess /);
  assert.match(UI, /\/portal-access`/);
});
