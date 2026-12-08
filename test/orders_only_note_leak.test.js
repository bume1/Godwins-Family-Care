'use strict';
// 2026-12-08: a signed orders-only visit showed another visit's call note.
// OpenEMR's soap_note LIST can return a different encounter's note, so it is
// a fallback only for pre-4.4 encounters whose record never stated a sid.
// Mutations each confirmed to fail a test here:
//   M1 the helper allows an orders-only visit
//   M2 the helper allows a record that states narrativeNoteSid: null
//   M3 the encounter detail route reads the list without the helper
//   M4 the sign readiness check reads the list without the helper
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const start = src.indexOf('const soapListFallbackAllowed =');
const end = src.indexOf(';\n', start);
assert.ok(start > 0 && end > start, 'helper not found');
// eslint-disable-next-line no-new-func
const allowed = new Function(`${src.slice(start, end + 1)}; return soapListFallbackAllowed;`)();

test('an orders-only visit never reads the soap_note list', () => {
  assert.strictEqual(allowed({ ordersOnly: true, narrativeNoteSid: null }), false);
  assert.strictEqual(allowed({ ordersOnly: true }), false);
});
test('a record that states its sid, even null, never reads the list', () => {
  assert.strictEqual(allowed({ narrativeNoteSid: null }), false);
  assert.strictEqual(allowed({ narrativeNoteSid: '12' }), false);
  assert.strictEqual(allowed({ note: { s: 'x' } }), false);
});
test('a pre-4.4 record with no sid key may still read the list', () => {
  assert.strictEqual(allowed({ encounterUuid: 'e' }), true);
  assert.strictEqual(allowed(null), false);
});
test('both list readers go through the helper', () => {
  const code = src.replace(/\/\/[^\n]*/g, '');
  assert.match(code, /if \(!narrative\.length && notesR\.ok && soapListFallbackAllowed\(record\)\)/);
  assert.match(code, /if \(!hasNote && soapListFallbackAllowed\(ctx\.record\)\)/);
  const calls = code.match(/getSoapNotes\(/g) || [];
  assert.strictEqual(calls.length, 2, 'a new getSoapNotes reader must be guarded too');
});
