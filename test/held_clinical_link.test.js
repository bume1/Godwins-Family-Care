// A new hire released to My GFC while the office still holds the clinical
// module must not be offered a Clinical Workspace link that lands on a
// refusal (found walking a hybrid clinician's offer end to end, 2026-12-02).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const at = require('../accountTypes');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('the profile answers clinicalOpen from hasModule, the one access answer', () => {
  const src = strip(fs.readFileSync(path.join(__dirname, '../routes/staffPortal.js'), 'utf8'));
  assert.match(src, /clinicalOpen:\s*accountTypes\.hasModule\(req\.user,\s*'clinical'\)/);
});

test('My GFC offers the Clinical Workspace link only when it is open', () => {
  const src = strip(fs.readFileSync(path.join(__dirname, '../public/my.html'), 'utf8'));
  assert.match(src, /profile\.isClinician && profile\.clinicalOpen !== false\) \? \{ href: '\/clinical'/);
});

test('a held clinical module reads as closed; released, it opens', () => {
  const u = { id: 'k', role: 'user', accountType: 'provider', hasClinicalAccess: true, accountStatus: 'active',
    offer: { status: 'signed', everSigned: true, releasePending: false, heldModules: ['clinical'] } };
  assert.equal(at.hasModule(u, 'clinical'), false);
  u.offer.heldModules = [];
  assert.equal(at.hasModule(u, 'clinical'), true);
});

const CR = require('../clinicalRoles');
test('a held Clinical Workspace gives no clinical role, read or write, until released', () => {
  const u = { id: 'k', role: 'user', accountType: 'provider', hasClinicalAccess: true, clinicalRole: 'provider', accountStatus: 'active',
    offer: { heldModules: ['clinical', 'ime'] } };
  assert.equal(CR.canClinicalRead(u), false);
  assert.equal(CR.canClinicalWrite(u), false);
  u.offer.heldModules = ['ime'];
  assert.equal(CR.canClinicalRead(u), true);
  assert.equal(CR.canClinicalWrite(u), true);
});

test('the request user carries the held modules, so every gate reads the hold', () => {
  const src = strip(fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8'));
  assert.match(src, /offer:\s*\(freshUser\.offer && Array\.isArray\(freshUser\.offer\.heldModules\)[\s\S]{0,120}heldModules: freshUser\.offer\.heldModules\.map\(String\)/);
});

test('no sign-in page still carries the lab-era "Precision Diagnostics" name', () => {
  for (const f of ['admin-hub.html', 'portal.html', 'service-portal.html']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../public', f), 'utf8'), /Precision Diagnostics/, f);
  }
});
