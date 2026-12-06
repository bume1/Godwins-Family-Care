'use strict';
// Road routing and the day's street map, on Amazon Location Service.
//
// WHY AMAZON LOCATION AND NOT A MAP API ELSEWHERE (owner decision, 2026-12-06).
// The day's stops are patients' homes. Amazon Location is on AWS's HIPAA
// eligible list and runs inside the same AWS account and BAA as the app, so
// coordinates never leave the covered boundary. A consumer map API would put
// the location of every patient's home in front of a vendor with no BAA.
//
// WHAT IS SENT: longitude/latitude pairs and nothing else. No name, no
// address, no appointment, no client id. Pins on the map image are numbered,
// never labelled with a name; the page puts names beside the numbers.
//
// CREDENTIALS: the AWS SDK's default chain, which on the EC2 host is the
// instance role. No keys are read or accepted here.
//
// SWITCHED ON BY ONE SETTING, `AWS_LOCATION_REGION`. Unset, every caller falls
// back to the straight-line plot it had before, and says so.

const crypto = require('crypto');

const STRAIGHT_LINE = 'straight_line';
const ROAD = 'road';
const METERS_PER_MILE = 1609.344;
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_STOPS = 25; // OptimizeWaypoints Advanced allows 30 incl. origin; routes allow more

const status = (env = process.env) => {
  const region = String(env.AWS_LOCATION_REGION || '').trim();
  if (!region) return { configured: false, region: null, reason: 'AWS_LOCATION_REGION is not set' };
  if (!/^[a-z]{2}(-gov)?-[a-z]+-\d$/.test(region)) {
    return { configured: false, region, reason: `AWS_LOCATION_REGION "${region}" is not a region name` };
  }
  return { configured: true, region, reason: null };
};

const validPoint = (p) => p && isFinite(Number(p.lat)) && isFinite(Number(p.lng)) &&
  !(Number(p.lat) === 0 && Number(p.lng) === 0) &&
  Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180;

// [lng, lat] — Amazon Location's order, and GeoJSON's. Rounded to 6 places
// (about 10 cm), which is all a front door needs.
const position = (p) => [Math.round(Number(p.lng) * 1e6) / 1e6, Math.round(Number(p.lat) * 1e6) / 1e6];

const toMiles = (meters) => (typeof meters === 'number' ? Math.round((meters / METERS_PER_MILE) * 10) / 10 : null);
const toMinutes = (seconds) => (typeof seconds === 'number' ? Math.round(seconds / 60) : null);

const cacheKey = (kind, payload) =>
  `${kind}:${crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex')}`;

const createRouter = ({ env = process.env, routesClient, mapsClient, now = () => Date.now() } = {}) => {
  const cache = new Map();
  const cached = async (key, fn) => {
    const hit = cache.get(key);
    if (hit && hit.exp > now()) return hit.value;
    const value = await fn();
    cache.set(key, { value, exp: now() + CACHE_TTL_MS });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return value;
  };

  let sdk = null;
  const clients = () => {
    const st = status(env);
    if (!st.configured) throw Object.assign(new Error(st.reason), { code: 'ROUTING_NOT_CONFIGURED' });
    if (!sdk) {
      const routes = routesClient || new (require('@aws-sdk/client-geo-routes').GeoRoutesClient)({ region: st.region });
      const maps = mapsClient || new (require('@aws-sdk/client-geo-maps').GeoMapsClient)({ region: st.region });
      sdk = { routes, maps };
    }
    return sdk;
  };
  const cmd = (pkg, name, input) => {
    // Tests pass plain clients with a send(); the real SDK wants Command objects.
    if (routesClient || mapsClient) return { name, input };
    const Cls = require(pkg)[`${name}Command`];
    return new Cls(input);
  };

  // The day's drive, in visiting order. Returns one leg per consecutive pair
  // of stops, plus the road geometry for the map.
  const dayRoute = async (stops) => {
    const pts = (stops || []).filter(validPoint).slice(0, MAX_STOPS);
    if (pts.length < 2) return { ok: false, reason: 'fewer_than_two_stops' };
    const input = {
      Origin: position(pts[0]),
      Destination: position(pts[pts.length - 1]),
      Waypoints: pts.slice(1, -1).map(p => ({ Position: position(p) })),
      TravelMode: 'Car',
      LegGeometryFormat: 'Simple'
    };
    return cached(cacheKey('route', input), async () => {
      const out = await clients().routes.send(cmd('@aws-sdk/client-geo-routes', 'CalculateRoutes', input));
      const route = (out && out.Routes && out.Routes[0]) || null;
      if (!route || !Array.isArray(route.Legs)) return { ok: false, reason: 'no_route_returned' };
      const legs = route.Legs.map(l => {
        const s = (l.VehicleLegDetails && l.VehicleLegDetails.Summary && l.VehicleLegDetails.Summary.Overview) || {};
        return { miles: toMiles(s.Distance), minutes: toMinutes(s.Duration) };
      });
      const geometry = [].concat(...route.Legs.map(l => (l.Geometry && l.Geometry.LineString) || []));
      const sum = route.Summary || {};
      return {
        ok: true,
        kind: ROAD,
        legs,
        geometry,
        totals: {
          miles: toMiles(sum.Distance != null ? sum.Distance : null) ??
            Math.round(legs.reduce((s, l) => s + (l.miles || 0), 0) * 10) / 10,
          minutes: toMinutes(sum.Duration != null ? sum.Duration : null) ??
            legs.reduce((s, l) => s + (l.minutes || 0), 0)
        }
      };
    });
  };

  // The fastest order to drive the stops. The FIRST stop stays first: it is
  // the morning's anchor, and without a known starting point (the clinician's
  // home or the office) there is nothing better to start from.
  const fastestOrder = async (stops) => {
    const pts = (stops || []).filter(validPoint).slice(0, MAX_STOPS);
    if (pts.length < 3) return { ok: true, order: pts.map((_, i) => i), minutes: null, miles: null };
    const input = {
      Origin: position(pts[0]),
      OriginOptions: { Id: '0' },
      Waypoints: pts.slice(1).map((p, i) => ({ Id: String(i + 1), Position: position(p) })),
      TravelMode: 'Car',
      OptimizeSequencingFor: 'FastestRoute'
    };
    return cached(cacheKey('optimize', input), async () => {
      const out = await clients().routes.send(cmd('@aws-sdk/client-geo-routes', 'OptimizeWaypoints', input));
      const ids = ((out && out.OptimizedWaypoints) || []).map(w => Number(w.Id)).filter(n => Number.isInteger(n));
      // Every stop must come back exactly once, or the answer is not an order.
      const complete = ids.length === pts.length && new Set(ids).size === pts.length && ids[0] === 0;
      if (!complete) return { ok: false, reason: 'incomplete_order_returned' };
      return { ok: true, order: ids, minutes: toMinutes(out.Duration), miles: toMiles(out.Distance) };
    });
  };

  // A street map image of the day: the road line and numbered pins. Pins
  // carry a number only, never a name.
  const dayMapImage = async ({ stops, geometry, width = 720, height = 480 }) => {
    const pts = (stops || []).filter(validPoint).slice(0, MAX_STOPS);
    if (!pts.length) return { ok: false, reason: 'no_stops' };
    const features = [];
    if (Array.isArray(geometry) && geometry.length > 1) {
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: geometry },
        properties: { color: '#C9A44A', width: 5, 'outline-color': '#033D50', 'outline-width': 1 }
      });
    }
    pts.forEach((p, i) => features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: position(p) },
      properties: { color: '#033D50', size: 'large', label: String(i + 1),
        'text-color': '#FFFFFF', 'outline-color': '#FFFFFF', 'outline-width': 2 }
    }));
    const input = {
      FileName: 'map@2x',
      Width: Math.min(1400, Math.max(200, Math.round(width))),
      Height: Math.min(1400, Math.max(200, Math.round(height))),
      Style: 'Standard',
      ScaleBarUnit: 'Miles',
      Padding: 60,
      GeoJsonOverlay: JSON.stringify({ type: 'FeatureCollection', features })
    };
    // The image is framed on the stops themselves, so every pin is in view.
    if (pts.length === 1) { input.Center = position(pts[0]).join(','); input.Radius = 1500; }
    else input.BoundedPositions = pts.map(p => position(p).join(',')).join(',');
    return cached(cacheKey('map', input), async () => {
      const out = await clients().maps.send(cmd('@aws-sdk/client-geo-maps', 'GetStaticMap', input));
      if (!out || !out.Blob) return { ok: false, reason: 'no_image_returned' };
      return { ok: true, image: Buffer.from(out.Blob), contentType: out.ContentType || 'image/png' };
    });
  };

  return { status: () => status(env), dayRoute, fastestOrder, dayMapImage };
};

module.exports = { createRouter, status, validPoint, position, toMiles, toMinutes, STRAIGHT_LINE, ROAD, MAX_STOPS };
