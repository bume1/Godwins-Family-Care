'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');

test('the PHI footer notice shows only to an admin (no instruction text in non-admin views)', () => {
  const i = src.indexOf('Authorized users only.');
  assert.ok(i > 0);
  const before = src.slice(Math.max(0, i - 300), i);
  assert.match(before, /access\.role === 'admin' && \(/);
});

test('Pre-Visit says "No known allergies" once: the strip is hidden when the key line already says it', () => {
  assert.match(src, /b\.allergies && b\.allergies\.state !== 'none_known' && <AllergyStrip allergies=\{b\.allergies\} \/>/);
});
