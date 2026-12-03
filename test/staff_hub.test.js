'use strict';
// The Portal Hub as the staff front door (owner, 2026-11-09): areas declared
// once in accountTypes.js, read by the hub and by the shared staff bar, every
// staff page carrying the bar, and the Admin Hub wearing the My GFC frame.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const at = require('../accountTypes');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/[^\n]*/g, '$1').replace(/<!--[\s\S]*?-->/g, '');

const STAFF_PAGES = ['admin-hub', 'admin-enrollment', 'scheduling', 'caregivers', 'clinical', 'billing',
  'messages', 'onboarding', 'audit', 'my', 'ime', 'incidents', 'ccm'];

test('every staff page carries the shared staff bar exactly once', () => {
  for (const p of STAFF_PAGES) {
    const src = stripComments(read(`public/${p}.html`));
    const n = (src.match(/<script src="\/staff-nav\.js"><\/script>/g) || []).length;
    assert.equal(n, 1, `${p}.html`);
  }
  for (const p of ['portal', 'caregiver', 'signup', 'login']) {
    assert.ok(!read(`public/${p}.html`).includes('staff-nav.js'), `${p}.html is not a staff page`);
  }
});

test('the bar decides nothing about access: it draws the server\'s areas, and only for accounts that land on the hub', () => {
  const src = stripComments(read('public/staff-nav.js'));
  assert.match(src, /fetch\('\/api\/staff\/hub'/);
  assert.match(src, /d\.landing === null && Array\.isArray\(d\.areas\)\) render\(d\.areas\)/);
  assert.ok(!/role\s*===|isManager|clinicalRole|accountType/.test(src), 'no role rule of its own');
});

test('every link the hub offers resolves to a page this app serves', () => {
  const sources = [read('server.js')].concat(fs.readdirSync(path.join(__dirname, '..', 'routes'))
    .filter(f => f.endsWith('.js')).map(f => read(`routes/${f}`))).join('\n');
  const served = (p) => new RegExp(`\\.get\\(\\s*\\[?\\s*'${p.replace(/[/.]/g, '\\$&')}'`).test(sources);
  const types = ['admin', 'manager', 'coordinator', 'provider', 'rn', 'lcsw', 'lmsw', 'liaison'];
  const all = new Set();
  for (const t of types) for (const l of at.hubTilesFor(at.fieldsFor(t))) all.add(new URL(l.path, 'http://x').pathname);
  all.add('/caregiver');
  for (const p of all) assert.ok(served(p), `${p} is not served`);
  // The control: a path nobody serves must fail this check, or it proves nothing.
  assert.ok(!served('/admin-hub'), 'the check cannot tell a real route from a dead one');
});

test('the area list is not PHI and is not audited as PHI', () => {
  const { isPhiPath, NON_PHI_PREFIXES } = require('../auditLog');
  assert.ok(NON_PHI_PREFIXES.includes('/api/staff'));
  assert.ok(!isPhiPath('/api/staff/hub'));
});

// Load the bar in a stub browser to run its own area matcher.
function loadBar() {
  const window = { location: { pathname: '/', search: '', origin: 'http://x' } };
  const ctx = { window, document: { readyState: 'complete', querySelector: () => null }, localStorage: { getItem: () => null },
    URL, console, fetch: () => Promise.reject(new Error('no network')) };
  vm.runInNewContext(read('public/staff-nav.js'), ctx);
  return window.GFC_STAFF_NAV;
}

test('the bar names the area you are in, query string included', () => {
  const { currentArea } = loadBar();
  const areas = at.hubAreasFor(at.fieldsFor('admin'));
  const where = (pathname, search = '') => (currentArea(areas, { pathname, search, origin: 'http://x' }) || {}).id || null;
  assert.equal(where('/caregivers'), 'people');
  assert.equal(where('/scheduling'), 'people');
  assert.equal(where('/clients'), 'clients');
  assert.equal(where('/clients', '?client=c1'), 'clients');
  assert.equal(where('/admin', '?view=users&group=staff'), 'people');
  assert.equal(where('/admin'), 'adminCompliance');
  assert.equal(where('/clinical'), 'clinical');
  assert.equal(where('/billing'), 'billing');
  assert.equal(where('/somewhere-else'), null);
});

test('the Admin Hub wears the My GFC frame, banner and all', () => {
  const hub = read('public/admin-hub.html');
  assert.match(hub, /<script type="text\/babel" src="\/my-gfc\.js"><\/script>/);
  assert.ok(hub.indexOf('src="/my-gfc.js"') < hub.indexOf("const { useState, useEffect, useRef } = React;"), 'the frame loads before the page');
  assert.match(hub, /<MG\.Shell sections=\{sections\}[^>]*tag="Admin Hub"/);
  assert.match(hub, /const view = activePage === 'dashboard' \? 'home' : activePage;/, 'the dashboard is the frame\'s home, which draws the banner');
  const shell = read('public/my-gfc.js');
  assert.match(shell, /tag = 'My GFC' \}\) \{/);
  assert.match(shell, /<div className="mg-tag">\{tag\}<\/div>/);
  assert.ok(!/banner-admin\.webp/.test(stripComments(hub.slice(hub.indexOf('const DashboardPage')))), 'the old dashboard banner is gone');
});

test('User Management is our team; the old clients filter goes to the Clients area', () => {
  const hub = read('public/admin-hub.html');
  assert.match(hub, /if \(g === 'clients'\) \{ window\.location\.replace\('\/clients'\); return 'all'; \}/);
  assert.match(hub, /return g === 'staff' \? g : 'all';/);
  assert.match(hub, /const matchesRole = roleFilter === 'all' \|\| roleFilter === 'staff' \|\| user\.role === roleFilter;/);
});

test('Independent Medical Examinations is its own area under Clinical (owner, 2026-11-09)', () => {
  for (const t of ['admin', 'manager', 'coordinator', 'provider', 'rn', 'lcsw', 'lmsw']) {
    const clinical = at.hubAreasFor(at.fieldsFor(t)).find(a => a.id === 'clinical');
    assert.ok(clinical && clinical.links.some(l => l.id === 'ime' && l.path === '/ime'), t);
  }
  for (const t of ['caregiver', 'client', 'family', 'liaison']) {
    assert.ok(!at.hubTilesFor({ ...at.fieldsFor(t), licenseLevel: 'cna' }).some(l => l.id === 'ime'), t);
  }
  // A manager with no clinical access still runs exam day.
  const none = at.hubAreasFor(at.fieldsFor('manager', { managerClinicalAccess: 'none' })).find(a => a.id === 'clinical');
  assert.deepEqual(none.links.map(l => l.id), ['ime', 'ccm']);
});

test('the exam-day list moved from the Admin Hub into the IME area', () => {
  const hub = stripComments(read('public/admin-hub.html'));
  assert.ok(!/const VeteransPage|vetFetch|id: 'veterans'/.test(hub), 'the Admin Hub no longer carries the list or its menu entry');
  assert.match(hub, /case 'veterans': window\.location\.replace\('\/ime#exam'\); return null;/, 'an old link lands in the new area');
  const ime = stripComments(read('public/ime.html'));
  for (const route of ["'/api/veterans/roster?date='", "'/api/veterans/checkins?date='", "'/api/veterans/checkins/'", "'/api/veterans/roster'"]) {
    assert.ok(ime.includes(route), route);
  }
  assert.match(ime, /data-tab="exam">Exam Day<\/a>/);
  assert.match(ime, /data-tab="files">Claim Files \(AI Review\)<\/a>/);
  // The claim files refusal no longer blanks the whole page: Exam Day still loads.
  assert.match(ime, /if \(r\.ok\) meta = r\.body; else metaErr = /);
});

test('the Portal Hub banner is the brand graphic, shown whole', () => {
  const login = read('public/login.html');
  assert.match(login, /<img src="\/banners\/banner-hub\.webp" className="block w-full h-auto/);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'banners', 'banner-hub.webp')));
  assert.ok(!/banner-admin\.webp/.test(stripComments(login)), 'the old photo banner is gone from the hub');
});

// Owner, 2026-11-09: "make sure roles on the portal hub match their actual
// roles". The hub used to work the badge out from lab-era fields, so every
// clinician read "Team Member" and every caregiver "Vendor".
test('the hub names each account by its real account type', () => {
  const want = {
    admin: 'Super Admin', manager: 'Manager', coordinator: 'Care Coordinator',
    provider: 'Provider (FNP / MD / PA)', rn: 'RN', lcsw: 'LCSW', lmsw: 'LMSW / Case Manager',
    liaison: 'Community Care Liaison', client: 'Client', family: 'Family / Authorized Contact'
  };
  for (const [type, label] of Object.entries(want)) {
    assert.equal(at.accountTypeLabel(Object.assign({}, at.fieldsFor(type), { accountType: type })), label, type);
    // A record written before account types existed reads the same.
    if (type !== 'liaison') assert.equal(at.accountTypeLabel(at.fieldsFor(type)), label, `${type} (derived)`);
  }
  assert.equal(at.accountTypeLabel({ role: 'vendor', licenseLevel: 'cna' }), 'Caregiver (CNA)');
  assert.equal(at.accountTypeLabel({ role: 'vendor' }), 'Caregiver');
  assert.equal(at.accountTypeLabel({ role: 'user' }), 'Account type not set');
});

test('the hub page shows the server\'s role name and works none out itself', () => {
  const src = stripComments(read('public/login.html'));
  const hub = src.slice(src.indexOf('const PortalHub'), src.indexOf('<footer'));
  assert.ok(hub.length > 1000, 'could not find the hub component');
  assert.ok(!/'Team Member'|'Vendor'|External Vendor/.test(hub), 'no lab-era role names');
  assert.match(hub, /user\.accountTypeLabel/);
  assert.match(hub, /d\.accountTypeLabel/);
  const server = read('server.js');
  assert.match(server, /accountTypeLabel: accountTypes\.accountTypeLabel\(user\)/);
  assert.match(server, /accountTypeLabel: accountTypes\.accountTypeLabel\(me\)/);
});

// Owner, 2026-11-09 (User Management screenshot): every staff row read
// "Client" under Portal Access, and the Super Admin was asked to confirm a
// guessed "provider" clinical role.
test('User Management shows what each person can actually open', () => {
  assert.deepEqual(at.accessSummaryFor({ ...at.fieldsFor('provider'), accountType: 'provider' }), ['Portal Hub', 'Clinical']);
  assert.deepEqual(at.accessSummaryFor({ ...at.fieldsFor('client'), accountType: 'client', slug: 'jane' }), ['Patient portal']);
  assert.deepEqual(at.accessSummaryFor({ role: 'vendor', licenseLevel: 'pca' }), ['Caregiver app']);
  assert.deepEqual(at.accessSummaryFor({ role: 'vendor' }), [], 'a caregiver with no licence level opens nothing yet');
  const admin = at.accessSummaryFor({ ...at.fieldsFor('admin'), accountType: 'admin' });
  assert.ok(admin.includes('Admin & Compliance') && !admin.includes('Patient portal'));
  const page = stripComments(read('public/admin-hub.html'));
  assert.ok(!/title="Client Portal">Client</.test(page), 'the lab-era Client badge is gone');
  assert.match(page, /user\.accessSummary/);
  assert.match(read('server.js'), /accessSummary: accountTypes\.accessSummaryFor\(u\)/);
});

test('only a clinician whose type nobody chose is asked to confirm a guessed clinical role', () => {
  const guessed = { clinicalRole: 'provider', clinicalRoleAutoAssigned: true };
  assert.equal(at.clinicalRoleNeedsConfirming({ ...guessed, role: 'admin' }), false, 'a Super Admin');
  assert.equal(at.clinicalRoleNeedsConfirming({ ...guessed, role: 'user', isManager: true }), false, 'a manager');
  assert.equal(at.clinicalRoleNeedsConfirming({ ...guessed, role: 'user', hasClinicalAccess: true }), true, 'an untyped clinician');
  assert.equal(at.clinicalRoleNeedsConfirming({ ...guessed, role: 'user', accountType: 'provider' }), false, 'type chosen');
  assert.equal(at.clinicalRoleNeedsConfirming({ role: 'user', clinicalRole: 'provider' }), false, 'never guessed');
  assert.match(read('server.js'), /clinicalRoleAutoAssigned: accountTypes\.clinicalRoleNeedsConfirming\(u\)/);
});
