'use strict';
// Owner, 2026-12-06: the clinical workspace calls the client records page
// "Enrollment", and a provider can print their own (assigned) patient list.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');

test('the sidebar link reads Enrollment, not Clients & Patients', () => {
  assert.match(page, /\{ key: 'enrollment', tab: 'Enrollment'/);
  assert.match(page, /enrollment: 'Enrollment'/);
  assert.ok(!/'Clients & Patients'/.test(page));
});

test('the Patients page has a Print List button that prints the rows on screen', () => {
  assert.match(page, /onClick=\{\(\) => printPatientList\(rows, printedBy\)\}><i className="ti ti-printer" \/>Print List<\/button>/);
});

test('every value written to the print window is escaped', () => {
  const start = page.indexOf('const printPatientList');
  const fn = page.slice(start, page.indexOf('const readRecent', start));
  // Every interpolated field goes through escPrint.
  for (const field of ['p.name', 'p.preferredName', 'care', 'p.careTierLabel', 'p.mrn', 'patientStatus(p).label', 'printedBy']) {
    assert.ok(fn.includes('escPrint(' + field) || fn.includes('escPrint([' + field) || fn.includes('escPrint(p.dob') , `${field} is escaped`);
  }
  assert.ok(!/\+ p\.name \+|\+ p\.mrn \+/.test(fn), 'no raw field concatenated');
  // escPrint itself handles the five HTML characters.
  const escSrc = page.match(/const escPrint = \(v\) => [^\n]+/)[0];
  const escPrint = eval(escSrc.replace('const escPrint = ', ''));
  assert.strictEqual(escPrint('<b>"O\'Brien" & co</b>'), '&lt;b&gt;&quot;O&#39;Brien&quot; &amp; co&lt;/b&gt;');
});
