'use strict';
// P&P manual 9.2: notes unsigned past 48 hours are reported to the Clinical
// Director weekly. reportMetrics.unsignedPastStandard is that report.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const rm = require('../reportMetrics');

const now = '2026-12-06T12:00:00Z';
const hoursAgo = (h) => new Date(new Date(now).getTime() - h * 3600000).toISOString();
const bethel = { id: 'u1', name: 'Bethel Godwins' };
const other = { id: 'u2', name: 'Thanmayie' };

test('counts only unsigned, live, documented notes at or past 48 hours, by clinician', () => {
  const billing = [
    { encounterUuid: 'a', createdAt: hoursAgo(49), renderingProvider: bethel, note: {} },
    { encounterUuid: 'b', createdAt: hoursAgo(120), renderingProvider: bethel, note: {} },
    { encounterUuid: 'c', createdAt: hoursAgo(47), renderingProvider: bethel, note: {} },      // inside the standard
    { encounterUuid: 'd', createdAt: hoursAgo(60), renderingProvider: other, note: {} },
    { encounterUuid: 'e', createdAt: hoursAgo(60), renderingProvider: other, note: {} },        // signed
    { encounterUuid: 'f', createdAt: hoursAgo(60), renderingProvider: other, noteStatus: 'voided' },
    { encounterUuid: 'g', createdAt: hoursAgo(60), renderingProvider: other, ordersOnly: true }  // orders-only, no note
  ];
  const r = rm.unsignedPastStandard({ billing, attestations: [{ encounterUuid: 'e', signedAt: hoursAgo(1) }], now });
  assert.strictEqual(r.hours, 48);
  assert.strictEqual(r.count, 3);
  assert.deepStrictEqual(r.byClinician.map(c => [c.name, c.count, c.oldestHours]), [['Bethel Godwins', 2, 120], ['Thanmayie', 1, 60]]);
});

test('an empty practice reports zero, not nothing', () => {
  const r = rm.unsignedPastStandard({ billing: [], attestations: [], now });
  assert.strictEqual(r.count, 0);
  assert.deepStrictEqual(r.byClinician, []);
});

test('the analytics route serves it and Reports shows it', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /unsignedPastStandard: reportMetrics\.unsignedPastStandard\(\{ billing, attestations, now: new Date\(\) \}\)/);
  const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  assert.match(page, /Unsigned Past \{m\.unsignedPastStandard\.hours\} Hours/);
});
