'use strict';
// Owner, 2026-12-05: the Scheduling team calendar shows no clinical visits and
// no "Clinical visit" legend. Providers see visits on the clinical calendar.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

test('the team calendar reads no clinical visits and shows no clinical legend', () => {
  const page = fs.readFileSync(path.join(root, 'public', 'scheduling.html'), 'utf8');
  const start = page.indexOf('const TeamCalendar = (');
  const end = page.indexOf('\nconst ', start + 30);
  const cal = page.slice(start, end > start ? end : start + 6000).replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/\/api\/clinical\//.test(cal), 'no clinical read on the team calendar');
  assert.ok(!/Clinical visit/.test(cal), 'no clinical legend');
  assert.match(page, /<TeamCalendar shifts=\{shifts\} \/>/);
  assert.ok(!/\.teamitem\.visit|\.dot\.visit/.test(page), 'visit styles removed');
});

test('the scheduling access answer no longer carries a clinical-visit flag', () => {
  const src = fs.readFileSync(path.join(root, 'routes', 'scheduling.js'), 'utf8');
  assert.ok(!/seeClinicalVisits/.test(src));
  const page = fs.readFileSync(path.join(root, 'public', 'scheduling.html'), 'utf8');
  assert.ok(!/seeClinicalVisits|showClinical/.test(page));
});
