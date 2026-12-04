'use strict';
// DEACTIVATED ACCOUNTS (owner, 2026-12-03): "when an account is deactivated
// for a patient or client, it should hide them from the view of all staff
// except admin. For admin only, the clients or staff that are deactivated are
// in a collapsible list at the bottom of the patient list, client list or
// user/staff list." deactivated.js holds the rule; the routes and pages below
// apply it. scripts/demo/verify_deactivated_lists.js proves it in a browser.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const d = require('../deactivated');

const admin = { id: 'a', role: 'admin' };
const manager = { id: 'm', role: 'user', accountType: 'manager', isManager: true };
const coordinator = { id: 'c', role: 'user', accountType: 'coordinator', isManager: true };
const provider = { id: 'p', role: 'user', accountType: 'provider', clinicalRole: 'provider' };
const on = { id: '1', name: 'On', accountStatus: 'active' };
const legacy = { id: '2', name: 'No status' };
const off = { id: '3', name: 'Off', accountStatus: 'inactive' };

test('only an active Super Admin or Manager sees deactivated people', () => {
  assert.equal(d.canSeeDeactivated(admin), true);
  assert.equal(d.canSeeDeactivated(manager), true);
  assert.equal(d.canSeeDeactivated({ ...manager, accountStatus: 'inactive' }), false);
  assert.equal(d.canSeeDeactivated(coordinator), false, 'a care coordinator carries isManager but is not a manager');
  assert.equal(d.canSeeDeactivated(provider), false);
  assert.equal(d.canSeeDeactivated({ ...admin, accountStatus: 'inactive' }), false);
  assert.equal(d.canSeeDeactivated(null), false);
});

test('a record with no status is active; inactive is deactivated', () => {
  assert.equal(d.isActive(legacy), true);
  assert.equal(d.isDeactivated(off), true);
  assert.deepStrictEqual(d.activeOnly([on, legacy, off, null]).map(u => u.id), ['1', '2']);
});

test('split keeps the working list clean for everyone and hands the rest to the Super Admin and Managers only', () => {
  const a = d.split(admin, [on, off, legacy]);
  assert.deepStrictEqual(a.active.map(u => u.id), ['1', '2']);
  assert.deepStrictEqual(a.deactivated.map(u => u.id), ['3']);
  const m = d.split(manager, [on, off, legacy]);
  assert.deepStrictEqual(m.deactivated.map(u => u.id), ['3']);
  const c = d.split(coordinator, [on, off, legacy]);
  assert.deepStrictEqual(c.active.map(u => u.id), ['1', '2']);
  assert.deepStrictEqual(c.deactivated, []);
});

test('visibleTo gives the Super Admin and Managers everyone and anyone else active people only', () => {
  assert.deepStrictEqual(d.visibleTo(admin, [on, off]).map(u => u.id), ['1', '3']);
  assert.deepStrictEqual(d.visibleTo(manager, [on, off]).map(u => u.id), ['1', '3']);
  assert.deepStrictEqual(d.visibleTo(coordinator, [on, off]).map(u => u.id), ['1']);
  assert.deepStrictEqual(d.visibleTo(provider, [on, off]).map(u => u.id), ['1']);
});

// ---- Build enforcement: the lists and pickers apply the rule ---------------
// Whole-line comments only: a block-comment regex would eat code after a
// string such as 'image/*'.
const strip = (s) => s.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const read = (f) => strip(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
const server = read('server.js');
const routeBody = (src, marker) => {
  const i = src.indexOf(marker); assert.ok(i >= 0, `route not found: ${marker}`);
  const j = src.indexOf('\n});', i); return src.slice(i, j > i ? j : i + 4000);
};

test('the user list sends deactivated people to the Super Admin and Managers only', () => {
  assert.match(routeBody(server, "app.get('/api/users',"), /deactivated\.visibleTo\(req\.user,/);
});

test('the patient and client lists split off deactivated people and only the Super Admin and Managers get them back', () => {
  const pts = routeBody(server, "app.get('/api/clinical/patients',");
  assert.match(pts, /deactivated\.split\(req\.user,/);
  assert.match(pts, /if \(deactivated\.canSeeDeactivated\(req\.user\)\)[\s\S]*deactivatedPatients/);
  assert.match(pts, /patients: rows/);
  assert.match(pts, /scoped\.active\.filter/);
  const enr = routeBody(server, "app.get('/api/gfc/admin/enrollment/list',");
  assert.match(enr, /deactivated\.split\(req\.user,/);
  assert.match(enr, /let clients = split\.active;/);
  assert.match(enr, /deactivated\.canSeeDeactivated\(req\.user\) \? \{\s*deactivated:/);
});

test('search, nearby and the pickers never offer a deactivated person', () => {
  assert.match(routeBody(server, "app.get('/api/clinical/emergency-access/search',"), /deactivated\.isActive\(u\)/);
  assert.match(routeBody(server, "app.get('/api/team-members',"), /deactivated\.isActive\(u\)/);
  const checks = [
    ['routes/messaging.js', /ROLES\.CLIENT && deactivated\.isActive\(u\) && inScope/],
    ['routes/scheduling.js', /isSchedulable\(u\) && deactivated\.isActive\(u\)/],
    ['routes/scheduling.js', /ROLES\.CLIENT && deactivated\.isActive\(u\)\)\.map/],
    ['routes/caregiver.js', /ROLES\.CLIENT && deactivated\.isActive\(u\) && cg\.isAssignedToCaregiver/],
    ['routes/staffPortal.js', /role === 'client' && deactivated\.isActive\(u\) && assignedTo/],
    ['routes/welcomePacket.js', /cg\.isCaregiver\(u\) && deactivated\.isActive\(u\)/],
    ['routes/onboarding.js', /!deactivated\.isDeactivated\(/]
  ];
  for (const [f, re] of checks) assert.match(read(f), re, f);
});

test('the three pages list deactivated people apart, collapsed by default', () => {
  const hub = read('public/admin-hub.html');
  assert.match(hub, /const filteredUsers = matchingUsers\.filter\(u => u\.accountStatus !== 'inactive'\)/);
  assert.match(hub, /data-testid="deactivated-users"/);
  assert.match(hub, /const \[showDeactivated, setShowDeactivated\] = useState\(false\)/);
  const clients = read('public/admin-enrollment.html');
  assert.match(clients, /data-testid="deactivated-clients"/);
  assert.match(clients, /const \[showDeactivated, setShowDeactivated\] = useState\(false\)/);
  const clinical = read('public/clinical.html');
  assert.match(clinical, /data-testid="deactivated-patients"/);
  assert.match(clinical, /const DeactivatedPatients = \(\{ rows, onOpen \}\) => \{\s*const \[open, setOpen\] = useState\(false\)/);
});

test('care team pickers leave deactivated staff out unless they still hold the slot', () => {
  const ui = read('public/client-account-ui.js');
  assert.match(ui, /users\.filter\(u => isActiveAccount\(u\) \|\| held\.has\(String\(u\.id\)\)\)/);
  assert.match(ui, /\(deactivated\)/);
});
