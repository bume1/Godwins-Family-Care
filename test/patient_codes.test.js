'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const pc = require('../patientCodes');
const clinicalRepo = require('../clinicalRepository');

test('every client gets a unique random code; staff and existing codes are untouched', () => {
  const users = [
    { id: 'a', role: 'client', name: 'Ada Bell' },
    { id: 'b', role: 'client', name: 'Bo Cole', patientCode: 'P-7KQ3X' },
    { id: 'c', role: 'admin', name: 'Admin' },
    { id: 'd', role: 'client', patientCode: 'junk' }
  ];
  const { assigned } = pc.assignMissing(users);
  assert.equal(assigned, 2);
  assert.equal(users[1].patientCode, 'P-7KQ3X', 'a code once given never changes');
  assert.equal(users[2].patientCode, undefined, 'staff get no code');
  assert.ok(pc.isCode(users[0].patientCode) && pc.isCode(users[3].patientCode));
  assert.equal(new Set(users.map(u => u.patientCode).filter(Boolean)).size, 3);
  assert.equal(pc.assignMissing(users).assigned, 0, 'idempotent');
});

test('a collision is retried, never reused', () => {
  let n = 0;
  const seq = [0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
  const code = pc.newCode(new Set(['P-33333']), () => seq[n++] || 0);
  assert.equal(code, 'P-33334');
});

test('the code is not derived from the person: same input, different codes', () => {
  const a = [{ role: 'client', name: 'Ada Bell', dob: '1940-01-01' }];
  const b = [{ role: 'client', name: 'Ada Bell', dob: '1940-01-01' }];
  pc.assignMissing(a); pc.assignMissing(b);
  // 25^5 codes: two random draws matching is ~1 in 9.7 million.
  assert.notEqual(a[0].patientCode, b[0].patientCode);
  const src = fs.readFileSync(path.join(__dirname, '..', 'patientCodes.js'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /\.(name|dob|id|openEmrRecordNumber|email)\b/, 'the generator reads nothing about the person');
});

test('a spoken or typed code is tidied, and nothing else passes', () => {
  assert.equal(pc.normalize('p 7kq3x'), 'P-7KQ3X');
  assert.equal(pc.normalize('7KQ3X'), 'P-7KQ3X');
  assert.equal(pc.normalize('P-7KQ0X'), null, 'confusable characters are not in the alphabet');
  assert.equal(pc.normalize('Ada'), null);
});

test('the code reaches the chart banner, the patient list and the enrollment page', () => {
  const banner = clinicalRepo.buildPatientBanner({ client: { id: 'a', name: 'Ada', patientCode: 'P-7KQ3X' }, linked: false, today: '2026-12-02' });
  assert.equal(banner.patientCode, 'P-7KQ3X');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /patientCode: u\.patientCode \|\| null/);
  assert.match(server, /patientCode: client\.patientCode \|\| null/);
  assert.match(server, /await migratePatientCodes\(\);/);
  const clin = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  assert.match(clin, /b\.patientCode \? `Code \$\{b\.patientCode\}`/);
  const enr = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin-enrollment.html'), 'utf8');
  assert.match(enr, /Patient code \{client\.patientCode\}/);
});
