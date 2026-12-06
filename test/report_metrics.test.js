'use strict';
// Reports: screening completion and miles driven (owner, 2026-12-06).
const test = require('node:test');
const assert = require('node:assert');
const rm = require('../reportMetrics');

const att = (euuid, at = '2026-12-05T15:00:00Z') => ({ encounterUuid: euuid, signedAt: at });
const enc = (euuid, type, extra = {}) => ({ encounterUuid: euuid, visit: { appointmentType: type, modality: 'in_person' }, ...extra });
const scr = (euuid, instrument, positive = false, at = '2026-12-05T14:00:00Z') => ({ encounterUuid: euuid, instrument, label: instrument, positive, at });

test('an AWV is complete only with Mini-Cog, a PHQ and STEADI recorded', () => {
  const r = rm.screeningCompletion({
    billing: [enc('e1', 'pc_awv'), enc('e2', 'pc_awv')],
    attestations: [att('e1'), att('e2')],
    screenings: [scr('e1', 'minicog'), scr('e1', 'phq2'), scr('e1', 'steadi', true), scr('e2', 'phq9')],
    since: '2026-10-01'
  });
  assert.strictEqual(r.due, 2);
  assert.strictEqual(r.complete, 1);
  assert.strictEqual(r.value, 50);
  assert.deepStrictEqual(r.missing.map(m => m.section).sort(), ['cognitiveAssessment', 'functionalFallRisk']);
  const steadi = r.byInstrument.find(b => b.instrument === 'steadi');
  assert.deepStrictEqual([steadi.count, steadi.positive], [1, 1]);
});

test('unsigned, deleted, old and non-screening visits are not counted as due', () => {
  const r = rm.screeningCompletion({
    billing: [enc('draft', 'pc_awv'), enc('void', 'awv', { noteStatus: 'voided' }), enc('old', 'pc_awv'), enc('fu', 'pc_follow_up')],
    attestations: [att('void'), att('old', '2026-01-02T15:00:00Z'), att('fu')],
    screenings: [],
    since: '2026-10-01'
  });
  assert.strictEqual(r.due, 0);
  assert.strictEqual(r.value, null);
  assert.strictEqual(r.reason, 'no_visits_due');
});

test('driving days group one clinician\'s arrivals per Georgia date, in arrival order', () => {
  const clients = new Map([['c1', { address: { lat: 33.86, lng: -84.46 } }], ['c2', { address: { lat: 33.88, lng: -84.51 } }], ['c3', { address: {} }]]);
  const coordsOf = (c) => (c.address.lat ? { lat: c.address.lat, lng: c.address.lng } : null);
  const days = rm.drivingDays({
    clientsById: clients, coordsOf, since: '2026-12-01',
    timings: [
      { providerId: '9', clientId: 'c2', arrivedAt: '2026-12-07T16:00:00Z' },
      { providerId: '9', clientId: 'c1', arrivedAt: '2026-12-07T14:00:00Z' },
      { providerId: '9', clientId: 'c3', arrivedAt: '2026-12-07T18:00:00Z' }, // no coordinates
      { providerId: '5', clientId: 'c1', arrivedAt: '2026-12-07T14:00:00Z' }, // one stop only
      // 11 PM Eastern on Dec 7 is Dec 8 in UTC; it belongs to Dec 7.
      { providerId: '7', clientId: 'c1', arrivedAt: '2026-12-07T20:00:00Z' },
      { providerId: '7', clientId: 'c2', arrivedAt: '2026-12-08T04:00:00Z' }
    ]
  });
  assert.strictEqual(days.length, 2);
  const d9 = days.find(d => d.key.startsWith('9|'));
  assert.deepStrictEqual(d9.stops.map(s => s.lat), [33.86, 33.88]);
  assert.strictEqual(days.find(d => d.key.startsWith('7|')).date, '2026-12-07');
});
