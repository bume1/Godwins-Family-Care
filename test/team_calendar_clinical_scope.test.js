'use strict';
// Owner, 2026-12-05: clinical visits on the Scheduling team calendar are shown
// to providers (and the Super Admin) only. No other group sees them there.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

test('the server answers who sees clinical visits: admin or provider, nobody else', () => {
  const src = fs.readFileSync(path.join(root, 'routes', 'scheduling.js'), 'utf8');
  assert.match(src, /seeClinicalVisits: isAdmin\(req\.user\) \|\| clinicalRoles\.clinicalRolesOf\(req\.user\)\.includes\(clinicalRoles\.CLINICAL_ROLES\.PROVIDER\)/);
});

test('the team calendar fetches no clinical visits unless the server allows it', () => {
  const page = fs.readFileSync(path.join(root, 'public', 'scheduling.html'), 'utf8');
  const cal = page.slice(page.indexOf('const TeamCalendar = ('), page.indexOf('const TeamCalendar = (') + 4000);
  const guard = cal.indexOf('if (!showClinical)');
  const fetch = cal.indexOf('/api/clinical/appointments');
  assert.ok(guard > 0 && fetch > guard, 'the guard returns before the clinical calendar is read');
  assert.match(page, /<TeamCalendar shifts=\{shifts\} showClinical=\{!!access\.seeClinicalVisits\} \/>/);
});

test('a coordinator, case manager or RN is not a provider for this rule', () => {
  const cr = require(path.join(root, 'clinicalRoles.js'));
  for (const clinicalRole of ['rn', 'lmsw', 'lcsw', 'coordinator', 'readOnly']) {
    assert.ok(!cr.clinicalRolesOf({ role: 'user', clinicalRole, hasClinicalAccess: true }).includes('provider'), clinicalRole);
  }
  assert.ok(cr.clinicalRolesOf({ role: 'user', clinicalRole: 'provider', hasClinicalAccess: true }).includes('provider'));
});
