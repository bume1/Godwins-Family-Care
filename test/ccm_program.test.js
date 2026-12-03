'use strict';
// The Care Management Program page (owner, 2026-12-03): "it should only be
// available to managers/coordinators and above." The program text lives
// outside public/ and only a module-gated route serves it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const at = require('../accountTypes');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('managers, care coordinators and the Super Admin have the module; nobody else does by default', () => {
  for (const t of ['admin', 'manager', 'coordinator']) assert.ok(at.hasModule(at.fieldsFor(t), 'ccm'), t);
  assert.ok(at.hasModule(at.fieldsFor('manager', { managerClinicalAccess: 'none' }), 'ccm'), 'a manager without chart access still has it');
  for (const t of ['provider', 'rn', 'lcsw', 'lmsw', 'liaison', 'client', 'family']) {
    assert.ok(!at.hasModule(at.fieldsFor(t), 'ccm'), t);
  }
  assert.ok(!at.hasModule({ ...at.fieldsFor('caregiver'), licenseLevel: 'cna' }, 'ccm'), 'caregiver');
});

test('a Super Admin can grant it to a clinician who makes the calls, and remove it from a manager', () => {
  const rn = at.fieldsFor('rn');
  assert.ok(at.hasModule({ ...rn, moduleAccess: at.moduleAccessFromChecks(rn, ['myGfc', 'clinical', 'ime', 'ccm']) }, 'ccm'));
  const mgr = at.fieldsFor('manager');
  const checks = at.modulesFor(mgr).filter(id => id !== 'ccm');
  assert.ok(!at.hasModule({ ...mgr, moduleAccess: at.moduleAccessFromChecks(mgr, checks) }, 'ccm'));
});

test('the program text is not in public/, and only the gated route serves it', () => {
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'ccm-program', 'program.html')));
  const shell = read('public/ccm.html');
  assert.ok(!/APCM base code|99490|G0556/.test(shell), 'the public shell carries no program content');
  assert.match(shell, /fetch\('\/api\/ccm\/program'/);
  const server = read('server.js');
  assert.match(server, /app\.get\('\/api\/ccm\/program', authenticateToken, requireCcmReader,/);
  assert.match(server, /accountTypes\.hasModule\(u, 'ccm'\)/);
  assert.match(server, /app\.get\('\/ccm', /);
});

test('the program page carries no inline script and no embedded image data', () => {
  const html = read('ccm-program/program.html');
  assert.ok(!/<script/i.test(html));
  assert.ok(!/data:image/.test(html));
  assert.match(html, /id="codes"/);
  assert.match(html, /id="bhi"/);
});
