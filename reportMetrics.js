'use strict';
// Two Reports metrics that used to read "unavailable" (owner, 2026-12-06):
// screening completion, now that the scored screening templates exist, and
// miles driven, now that road routing (Amazon Location) exists.
//
// Pure functions. The server loads the rows and, for miles, asks the router;
// nothing here reads a store or calls AWS.

const gfcTime = require('./public/gfc-time');
const apptTypes = require('./appointmentTypes');

const easternDate = (v) => {
  const p = v ? gfcTime.zonedParts(new Date(v)) : null;
  return p ? p.isoDate : null;
};

// Which recorded instrument answers which note section. The same mapping the
// sign gate uses (server.js noteSatisfiers), so a visit counted complete here
// is one whose screening the signature also recognised.
const SCREENING_SECTIONS = Object.freeze({
  cognitiveAssessment: (rows) => rows.some(r => r.instrument === 'minicog'),
  depressionScreen: (rows) => rows.some(r => r.instrument === 'phq2' || r.instrument === 'phq9'),
  functionalFallRisk: (rows) => rows.some(r => r.instrument === 'steadi'),
  screeningScores: (rows) => rows.length > 0
});

// A visit is DUE a screening when its visit type requires one of the sections
// above. It is COMPLETE when a scored screening answers every one of them.
// Only signed, undeleted visits since `since` count: a draft may still get one.
const screeningCompletion = ({ billing, attestations, screenings, since }) => {
  const signed = new Map();
  (attestations || []).forEach(a => {
    if (a && a.encounterUuid && a.signedAt) signed.set(String(a.encounterUuid), a.signedAt);
  });
  const byEncounter = new Map();
  (screenings || []).forEach(s => {
    if (!s || !s.encounterUuid) return;
    const k = String(s.encounterUuid);
    if (!byEncounter.has(k)) byEncounter.set(k, []);
    byEncounter.get(k).push(s);
  });
  let due = 0; let complete = 0;
  const missing = {};
  (billing || []).forEach(r => {
    if (!r || !r.encounterUuid || r.noteStatus === 'voided') return;
    const signedAt = signed.get(String(r.encounterUuid));
    if (!signedAt) return;
    const day = easternDate(signedAt);
    if (!day || (since && day < since)) return;
    const visit = (r.note && r.note.visit) || r.visit || {};
    const required = apptTypes.requiredSectionKeys(visit.appointmentType, { modality: visit.modality })
      .filter(k => SCREENING_SECTIONS[k]);
    if (!required.length) return;
    due += 1;
    const rows = byEncounter.get(String(r.encounterUuid)) || [];
    const gaps = required.filter(k => !SCREENING_SECTIONS[k](rows));
    if (!gaps.length) complete += 1;
    gaps.forEach(k => { missing[k] = (missing[k] || 0) + 1; });
  });

  // Every scored screening in the window, by instrument, with positives.
  const byInstrument = {};
  (screenings || []).forEach(s => {
    if (!s || !s.instrument) return;
    const day = easternDate(s.at);
    if (!day || (since && day < since)) return;
    const b = byInstrument[s.instrument] || (byInstrument[s.instrument] = { instrument: s.instrument, label: s.label || s.instrument, count: 0, positive: 0 });
    b.count += 1;
    if (s.positive) b.positive += 1;
  });

  return {
    value: due ? Math.round((complete / due) * 100) : null,
    due, complete,
    missing: Object.entries(missing).map(([section, count]) => ({ section, label: apptTypes.SECTIONS[section] || section, count })),
    byInstrument: Object.values(byInstrument).sort((a, b) => b.count - a.count),
    reason: due ? null : 'no_visits_due'
  };
};

// The days somebody drove: each clinician's arrivals on one Georgia date, in
// the order they arrived, at homes the app has coordinates for. Only days with
// two or more such stops have a drive between visits to measure.
const drivingDays = ({ timings, clientsById, coordsOf, since }) => {
  const days = new Map();
  (timings || []).forEach(t => {
    if (!t || !t.arrivedAt || !t.clientId) return;
    const day = easternDate(t.arrivedAt);
    if (!day || (since && day < since)) return;
    const client = clientsById.get(String(t.clientId));
    const c = client ? coordsOf(client) : null;
    if (!c) return;
    const key = `${t.providerId || t.byId || 'unknown'}|${day}`;
    if (!days.has(key)) days.set(key, { key, date: day, stops: [] });
    days.get(key).stops.push({ at: t.arrivedAt, lat: Number(c.lat), lng: Number(c.lng) });
  });
  return [...days.values()]
    .map(d => ({ ...d, stops: d.stops.sort((a, b) => String(a.at).localeCompare(String(b.at))) }))
    .filter(d => d.stops.length >= 2)
    .sort((a, b) => a.date.localeCompare(b.date));
};

// Notes left unsigned past the 48-hour standard (Clinical P&P manual 9.2:
// "Unsigned notes past forty-eight hours are reported to the Clinical Director
// weekly"). Counted from when the encounter was opened, grouped by the
// clinician who documented it, so the weekly review names who is behind.
// A voided (deleted) encounter, an orders-only visit with no note, and a note
// already signed are not counted.
const UNSIGNED_NOTE_HOURS = 48;
const unsignedPastStandard = ({ billing, attestations, now, hours = UNSIGNED_NOTE_HOURS }) => {
  const signed = new Set((attestations || [])
    .filter(a => a && a.encounterUuid && a.signedAt).map(a => String(a.encounterUuid)));
  const nowMs = new Date(now || Date.now()).getTime();
  const byClinician = new Map();
  let count = 0;
  (billing || []).forEach(r => {
    if (!r || !r.encounterUuid || r.noteStatus === 'voided') return;
    if (signed.has(String(r.encounterUuid))) return;
    if (r.ordersOnly === true && !r.note) return;
    const opened = new Date(r.createdAt || '').getTime();
    if (!Number.isFinite(opened)) return;
    const ageHours = Math.floor((nowMs - opened) / 3600000);
    if (ageHours < hours) return;
    count += 1;
    const rp = r.renderingProvider || {};
    const key = String(rp.id || 'unknown');
    const row = byClinician.get(key) || { clinicianId: rp.id || null, name: rp.name || 'Clinician not recorded', count: 0, oldestHours: 0 };
    row.count += 1;
    row.oldestHours = Math.max(row.oldestHours, ageHours);
    byClinician.set(key, row);
  });
  return {
    hours, count,
    byClinician: Array.from(byClinician.values()).sort((a, b) => b.count - a.count || b.oldestHours - a.oldestHours)
  };
};

module.exports = { SCREENING_SECTIONS, screeningCompletion, drivingDays, easternDate, UNSIGNED_NOTE_HOURS, unsignedPastStandard };
