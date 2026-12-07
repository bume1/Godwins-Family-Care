'use strict';
// A 1099 contractor in an employed chapter (owner, 2026-12-07: Dr. Eldeeb,
// care coordinator, contractor living outside the U.S.). The W-2 paperwork
// rows read as their contractor version: same ids and steps, so anything
// already recorded on them stays put.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const T = require('../onboarding/track');

const rows = (contractor) => {
  const t = T.buildTrack({ inputs: { chapter: 'F', careCoordinator: true, accountType: 'coordinator', contractor }, record: {}, today: '2026-12-07', packetRows: [] });
  return Object.fromEntries(t.items.map(i => [i.id, i]));
};

test('an employee keeps the W-2 rows exactly as before', () => {
  const r = rows(false);
  assert.strictEqual(r['F.5.01'].title, 'Offer letter and employment agreement');
  assert.strictEqual(r['F.5.03'].title, 'Employment and tax documentation');
  assert.ok(r['F.5.03'].elements.some(e => e.row === 'Form W-4'));
  assert.strictEqual(r['F.6.03'].link.url, '/my#hours/clock');
});

test('a contractor sees the contractor version of each row, never an I-9, a W-4 or the time clock', () => {
  const r = rows(true);
  assert.strictEqual(r['F.5.01'].title, 'Independent contractor agreement');
  assert.strictEqual(r['F.5.02'].title, 'Contractor classification');
  assert.strictEqual(r['F.5.03'].title, 'Tax form and payout details');
  const el = r['F.5.03'].elements.map(e => e.row).join(' ');
  assert.ok(/W-8BEN/.test(el) && /W-9/.test(el));
  assert.ok(!/I-9|W-4/.test(el), el);
  assert.strictEqual(r['F.6.03'].title, 'Hours in Apploye');
  assert.strictEqual(r['F.6.03'].link.url, '/my#hours/pay');
  for (const id of ['F.5.01', 'F.5.02', 'F.5.03', 'F.6.03']) assert.ok(r[id].description && !/I-9 within/.test(r[id].description), id);
});

test('same ids and the same steps either way, so recorded progress is kept', () => {
  const a = rows(false); const b = rows(true);
  for (const id of ['F.5.01', 'F.5.02', 'F.5.03', 'F.6.03']) assert.strictEqual(a[id].steps.length, b[id].steps.length, id);
  assert.deepStrictEqual(Object.keys(a).sort(), Object.keys(b).sort());
});

test('a W-8BEN on file satisfies the contractor tax row (Pay Setup reads it as the W-9 slot)', () => {
  const t = T.buildTrack({ inputs: { chapter: 'F', contractor: true }, record: {}, today: '2026-12-07',
    packetRows: [{ kind: 'payform:w9', item: 'PAY', title: 'Form W-9', required: true, source: 'office', status: 'complete' },
      { kind: 'payform:pay', item: 'PAY', title: 'How they are paid', required: true, source: 'caregiver', status: 'missing' }] });
  const it = t.items.find(i => i.id === 'F.5.03');
  const kinds = (it.packet || []).map(p => p.kind || p.row || p);
  assert.ok(JSON.stringify(kinds).includes('payform:w9') && !JSON.stringify(kinds).includes('payform:i9'), JSON.stringify(it.packet));
});

test('the server reads contractor from the account\'s W-2 / 1099 setting, never from Setup', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'onboarding.js'), 'utf8');
  assert.ok(/const contractor = who\.employmentType === '1099'/.test(src));
  assert.ok(/contractor: !!\(pk && pk\.contractor\)/.test(src));
  assert.ok(/careCoordinator: false, alsoTypes: \[\], contractor: false/.test(src), 'Setup cannot set it');
});

test('the track names the relationship: a contractor on an employed chapter reads as 1099', () => {
  const t = (c) => T.buildTrack({ inputs: { chapter: 'F', contractor: c }, record: {}, today: '2026-12-07' }).chapter.relationship;
  assert.strictEqual(t(false), 'W2');
  assert.strictEqual(t(true), '1099');
  assert.strictEqual(T.buildTrack({ inputs: { chapter: 'F' }, record: {}, today: '2026-12-07' }).chapter.relationship, 'W2');
});
