'use strict';
// Road routing on Amazon Location (owner decision, 2026-12-06): road miles,
// drive time, the fastest order, and the day's street map. The AWS clients are
// faked; what is asserted is what would be SENT and how the answer is read.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const roadRouting = require('../roadRouting');
const myDay = require('../myDay');

const ENV = { AWS_LOCATION_REGION: 'us-east-1' };
const fakeClient = (handler) => {
  const sent = [];
  return { sent, send: async (c) => { sent.push(c); return handler(c); } };
};
const legOut = (meters, secs, line) => ({
  Geometry: { LineString: line },
  VehicleLegDetails: { Summary: { Overview: { Distance: meters, Duration: secs } } }
});
const A = { lat: 33.864313, lng: -84.465064 };
const B = { lat: 33.885937, lng: -84.517961 };
const C = { lat: 33.838145, lng: -84.37877 };

test('switched off unless AWS_LOCATION_REGION names a region', () => {
  assert.strictEqual(roadRouting.status({}).configured, false);
  assert.strictEqual(roadRouting.status({ AWS_LOCATION_REGION: 'nowhere' }).configured, false);
  assert.strictEqual(roadRouting.status(ENV).configured, true);
});

test('a day route sends coordinates only, in visiting order, and reads road miles and minutes', async () => {
  const routes = fakeClient(() => ({ Routes: [{
    Legs: [legOut(8046.72, 840, [[-84.46, 33.86], [-84.51, 33.88]]), legOut(16093.44, 1500, [[-84.51, 33.88], [-84.37, 33.83]])],
    Summary: { Distance: 24140.16, Duration: 2340 }
  }] }));
  const r = roadRouting.createRouter({ env: ENV, routesClient: routes, mapsClient: fakeClient(() => ({})) });
  const out = await r.dayRoute([A, B, C]);
  assert.strictEqual(out.ok, true);
  assert.deepStrictEqual(out.legs, [{ miles: 5, minutes: 14 }, { miles: 10, minutes: 25 }]);
  assert.deepStrictEqual(out.totals, { miles: 15, minutes: 39 });
  const input = routes.sent[0].input;
  assert.deepStrictEqual(input.Origin, [A.lng, A.lat]);
  assert.deepStrictEqual(input.Destination, [C.lng, C.lat]);
  assert.deepStrictEqual(input.Waypoints, [{ Position: [B.lng, B.lat] }]);
  // Nothing but numbers leaves: no name, address or id anywhere in the request.
  assert.doesNotMatch(JSON.stringify(input), /[A-Za-z]{3,}.*Patient|clientId|address/);
});

test('the same day asked twice is answered from cache, not billed twice', async () => {
  const routes = fakeClient(() => ({ Routes: [{ Legs: [legOut(1609.344, 60, [])], Summary: {} }] }));
  const r = roadRouting.createRouter({ env: ENV, routesClient: routes, mapsClient: fakeClient(() => ({})) });
  await r.dayRoute([A, B]); await r.dayRoute([A, B]);
  assert.strictEqual(routes.sent.length, 1);
});

test('the fastest order keeps the first stop first and must return every stop once', async () => {
  const routes = fakeClient((c) => c.name === 'OptimizeWaypoints'
    ? { OptimizedWaypoints: [{ Id: '0' }, { Id: '2' }, { Id: '1' }], Duration: 1800, Distance: 16093.44 }
    : {});
  const r = roadRouting.createRouter({ env: ENV, routesClient: routes, mapsClient: fakeClient(() => ({})) });
  const out = await r.fastestOrder([A, B, C]);
  assert.deepStrictEqual(out, { ok: true, order: [0, 2, 1], minutes: 30, miles: 10 });
  assert.deepStrictEqual(routes.sent[0].input.Origin, [A.lng, A.lat]);

  const bad = roadRouting.createRouter({ env: ENV, mapsClient: fakeClient(() => ({})),
    routesClient: fakeClient(() => ({ OptimizedWaypoints: [{ Id: '0' }, { Id: '2' }] })) });
  assert.strictEqual((await bad.fastestOrder([A, B, C])).ok, false, 'a short answer is not an order');
});

test('the map image numbers the pins and never carries a name', async () => {
  const maps = fakeClient(() => ({ Blob: new Uint8Array([137, 80, 78, 71]), ContentType: 'image/png' }));
  const r = roadRouting.createRouter({ env: ENV, routesClient: fakeClient(() => ({})), mapsClient: maps });
  const out = await r.dayMapImage({ stops: [A, B], geometry: [[A.lng, A.lat], [B.lng, B.lat]] });
  assert.strictEqual(out.ok, true);
  const overlay = JSON.parse(maps.sent[0].input.GeoJsonOverlay);
  const labels = overlay.features.filter(f => f.geometry.type === 'Point').map(f => f.properties.label);
  assert.deepStrictEqual(labels, ['1', '2']);
  assert.strictEqual(overlay.features[0].geometry.type, 'LineString');
});

test('applyRoadRoute puts each leg on the visit it arrives at; a mismatched route changes nothing', () => {
  const day = {
    visits: [
      { eid: '1', coords: A, state: 'scheduled', distance: { miles: null, reason: 'first_stop' } },
      { eid: 'x', coords: B, state: 'cancelled', distance: {} },
      { eid: '2', coords: B, state: 'scheduled', distance: { miles: 3.2, kind: 'straight_line' } },
      { eid: 'v', coords: null, remote: true, state: 'scheduled', distance: {} },
      { eid: '3', coords: C, state: 'scheduled', distance: { miles: 7.9, kind: 'straight_line' } }
    ],
    totals: { miles: 11.1, milesKind: 'straight_line', driveMinutes: null }
  };
  assert.deepStrictEqual(myDay.routeStops(day).map(v => v.eid), ['1', '2', '3']);
  const road = { ok: true, legs: [{ miles: 5, minutes: 14 }, { miles: 10, minutes: 25 }], totals: { miles: 15, minutes: 39 } };
  const out = myDay.applyRoadRoute(day, road);
  assert.deepStrictEqual([out.visits[2].distance.roadMiles, out.visits[2].distance.driveMinutes], [5, 14]);
  assert.deepStrictEqual([out.visits[4].distance.roadMiles, out.visits[4].distance.driveMinutes], [10, 25]);
  assert.strictEqual(out.visits[2].distance.miles, 3.2, 'the straight-line figure is kept beside it');
  assert.deepStrictEqual([out.totals.roadMiles, out.totals.driveMinutes], [15, 39]);
  assert.strictEqual(myDay.applyRoadRoute(day, { ok: true, legs: [{}], totals: {} }), day);
  assert.strictEqual(myDay.applyRoadRoute(day, null), day);
});

test('a road order is used when complete; otherwise the proposal falls back to straight line', () => {
  const visits = [
    { eid: '1', patientName: 'One', time: '09:00', state: 'scheduled', coords: A },
    { eid: '2', patientName: 'Two', time: '10:30', state: 'scheduled', coords: B },
    { eid: '3', patientName: 'Three', time: '12:30', state: 'scheduled', coords: C }
  ];
  const road = myDay.proposeRouteOrder({ visits, roadOrder: [0, 2, 1], minutesBefore: 50, minutesAfter: 38 });
  assert.strictEqual(road.proposal.basis, 'drive_time');
  assert.deepStrictEqual(road.proposal.order.map(o => o.patientName), ['One', 'Three', 'Two']);
  assert.strictEqual(road.proposal.savedMinutes, 12);
  const same = myDay.proposeRouteOrder({ visits, roadOrder: [0, 1, 2], minutesBefore: 50, minutesAfter: 50 });
  assert.strictEqual(same.reason, 'already_fastest');
  const broken = myDay.proposeRouteOrder({ visits, roadOrder: [0, 0, 1] });
  assert.strictEqual(broken.proposal.basis, 'straight_line');
});

test('the page carries no instruction text on the proposal or the map', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  assert.doesNotMatch(page, /Nothing has changed yet\. Accepting this rebooks/);
  assert.doesNotMatch(page, /Relative positions only/);
  assert.match(page, /\/api\/clinical\/my-day\/map\//);
});

// Live, 2026-12-06: the overlay rides in the URL's query string, and a real
// day's road line (thousands of points) made AWS answer with an HTML error
// page, so the map never drew. The line is thinned until the encoded overlay
// fits, keeping both ends and every numbered pin.
test('a long road line is thinned so the map request fits in a URL', async () => {
  const long = [];
  for (let i = 0; i <= 5000; i++) {
    const t = i / 5000;
    long.push([A.lng + (C.lng - A.lng) * t + Math.sin(i / 7) * 0.002, A.lat + (C.lat - A.lat) * t + Math.cos(i / 11) * 0.002]);
  }
  const maps = fakeClient(() => ({ Blob: new Uint8Array([137, 80, 78, 71]), ContentType: 'image/png' }));
  const r = roadRouting.createRouter({ env: ENV, routesClient: fakeClient(() => ({})), mapsClient: maps });
  const out = await r.dayMapImage({ stops: [A, B, C], geometry: long });
  assert.strictEqual(out.ok, true);
  const raw = maps.sent[0].input.GeoJsonOverlay;
  assert.ok(encodeURIComponent(raw).length <= roadRouting.MAX_OVERLAY_CHARS, `encoded overlay is ${encodeURIComponent(raw).length} chars`);
  const overlay = JSON.parse(raw);
  const line = overlay.features.find(f => f.geometry.type === 'LineString').geometry.coordinates;
  assert.ok(line.length >= 2 && line.length < long.length);
  assert.deepStrictEqual(line[0], [Math.round(long[0][0] * 1e5) / 1e5, Math.round(long[0][1] * 1e5) / 1e5]);
  assert.deepStrictEqual(line[line.length - 1], [Math.round(long[5000][0] * 1e5) / 1e5, Math.round(long[5000][1] * 1e5) / 1e5]);
  assert.deepStrictEqual(overlay.features.filter(f => f.geometry.type === 'Point').map(f => f.properties.label), ['1', '2', '3']);
});

test('a short road line is sent whole (only rounded)', () => {
  const line = [[-84.465064, 33.864313], [-84.5, 33.87], [-84.517961, 33.885937]];
  const fitted = roadRouting.fitLine(line, (c) => ({ c }));
  assert.strictEqual(fitted.length, 3);
});

test('a retina map never asks AWS for more than 700 pixels a side, and keeps its shape', () => {
  const rr = require('../roadRouting');
  const s = rr.fitSize(720, 480);
  assert.ok(s.Width <= 700 && s.Height <= 700);
  assert.ok(Math.abs(s.Width / s.Height - 1.5) < 0.01);
  assert.deepStrictEqual(rr.fitSize(400, 300), { Width: 400, Height: 300 });
  const big = rr.fitSize(1400, 1400);
  assert.ok(big.Width <= 700 && big.Height <= 700);
});
