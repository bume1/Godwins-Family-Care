'use strict';
// Staff incident report (owner, 2026-11-30; SOP-INC-01 3.2): clinicians and
// office staff file incidents and near misses into the same Incident Log the
// caregivers' visit-log incidents land in.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const links = require('../appLinks');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const ADMIN = { id: 'a1', name: 'Office Admin', email: 'a@x.test', role: 'admin', accountType: 'admin' };
const RN = { id: 'r1', name: 'Rae Nurse', email: 'r@x.test', role: 'user', accountType: 'rn', clinicalRole: 'rn', hasClinicalAccess: true };
const LIAISON = { id: 'l1', name: 'Lee Liaison', email: 'l@x.test', role: 'liaison', accountType: 'liaison' };
const CLIENT = { id: 'c1', name: 'Ada Bell', role: 'client' };
const FAMILY = { id: 'f1', name: 'Fay Bell', role: 'family', familyOfClientId: 'c1' };
const USERS = [ADMIN, RN, LIAISON, CLIENT, FAMILY];

const GOOD = {
  category: 'clinical', occurredAt: '2026-11-29T15:00:00Z', place: 'Patient home',
  present: 'RN, daughter', whatHappened: 'Wrong dose drawn up, caught before given.',
  actionsTaken: 'Discarded and redrew.', notified: 'Dr. Ume by phone, 10:05 AM'
};

async function mount(t, as, store = { incident_reports: [], incident_events: [] }) {
  const db = { get: async (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : null), set: async (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } };
  const activity = [];
  const filed = [];
  const closed = [];
  let ids = 0;
  const app = express();
  app.use(express.json());
  app.use(require('../routes/caregiver')({
    db, config, logActivity: async (...a) => { activity.push(a); }, queueNotification: async () => {},
    getUsers: async () => USERS, invalidateUsersCache: () => {},
    authenticateToken: (req, _res, next) => { req.user = as; next(); },
    uuidv4: () => `id${++ids}`, drive: {}, detectFileType: () => null,
    getAppBaseUrl: async () => 'https://app.test',
    notify: { staffIncidentFiled: async (a) => { filed.push(a); return { notified: 1 }; }, incidentClosed: async (a) => { closed.push(a); } }
  }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  return { store, activity, filed, closed, call };
}

test('a clinician files a report; it lands open in the Incident Log with the SOP fields', async (t) => {
  const h = await mount(t, RN);
  const r = await h.call('POST', '/api/incidents', { ...GOOD, clientId: 'c1', nearMiss: true });
  assert.strictEqual(r.status, 201);
  const row = h.store.incident_reports[0];
  assert.strictEqual(row.source, 'staff');
  assert.strictEqual(row.status, 'open');
  assert.strictEqual(row.reporter_id, 'r1');
  assert.strictEqual(row.client_id, 'c1');
  assert.strictEqual(row.near_miss, true);
  assert.match(row.label, /^Near miss: Clinical$/);
  assert.strictEqual(row.actions_taken, GOOD.actionsTaken);
  assert.strictEqual(row.notified, GOOD.notified);
  assert.strictEqual(row.caregiver_id, null);
  assert.strictEqual(h.store.incident_events[0].action, 'reported');
  // The activity log says a report was filed, never what it said.
  const act = JSON.stringify(h.activity);
  assert.ok(act.includes('incident_reported'));
  assert.ok(!act.includes('Wrong dose') && !act.includes('Discarded'));
  // The office is told, PHI-free, with a link straight to this incident.
  assert.strictEqual(h.filed.length, 1);
  assert.deepStrictEqual(h.filed[0].users.map(u => u.id), ['a1']);
  assert.strictEqual(h.filed[0].ctaUrl, `https://app.test${links.PATHS.INCIDENT_LOG}#${row.id}`);
  // It reads back in the Incident Log.
  const list = await h.call('GET', '/api/caregiver/incidents?status=open');
  assert.strictEqual(list.data.incidents[0].client_name, 'Ada Bell');
});

test('required fields are refused by name and nothing is written', async (t) => {
  const h = await mount(t, RN);
  assert.strictEqual((await h.call('POST', '/api/incidents', { ...GOOD, category: 'made_up' })).data.code, 'INCIDENT_CATEGORY_REQUIRED');
  assert.strictEqual((await h.call('POST', '/api/incidents', { ...GOOD, occurredAt: '' })).data.code, 'INCIDENT_WHEN_REQUIRED');
  assert.strictEqual((await h.call('POST', '/api/incidents', { ...GOOD, occurredAt: '2999-01-01T00:00:00Z' })).data.code, 'INCIDENT_WHEN_FUTURE');
  const miss = await h.call('POST', '/api/incidents', { ...GOOD, actionsTaken: ' ', notified: '' });
  assert.strictEqual(miss.data.code, 'INCIDENT_FIELDS_REQUIRED');
  assert.deepStrictEqual(miss.data.missing, ['what you did', 'who you told and when']);
  assert.strictEqual(h.store.incident_reports.length, 0);
});

test('clients and family cannot file; staff without the client list give a reference instead', async (t) => {
  for (const who of [CLIENT, FAMILY]) {
    const h = await mount(t, who);
    assert.strictEqual((await h.call('POST', '/api/incidents', GOOD)).status, 403, who.name);
    assert.strictEqual((await h.call('GET', '/api/incidents/report-form')).status, 403, who.name);
  }
  const h = await mount(t, LIAISON);
  const form = await h.call('GET', '/api/incidents/report-form');
  assert.strictEqual(form.data.clients, null, 'no client list for a liaison');
  assert.ok(form.data.categories.some(c => c.id === 'privacy'));
  assert.strictEqual((await h.call('POST', '/api/incidents', { ...GOOD, clientId: 'c1' })).status, 403);
  const ok = await h.call('POST', '/api/incidents', { ...GOOD, patientRef: 'AB-1234567890-way-too-long-reference-text-here' });
  assert.strictEqual(ok.status, 201);
  assert.strictEqual(h.store.incident_reports[0].client_id, null);
  assert.strictEqual(h.store.incident_reports[0].patient_ref.length, 40);
});

test('the form serves the client list to clinical staff only, and refuses an unknown client', async (t) => {
  const h = await mount(t, RN);
  const form = await h.call('GET', '/api/incidents/report-form');
  assert.deepStrictEqual(form.data.clients, [{ id: 'c1', name: 'Ada Bell' }]);
  assert.strictEqual((await h.call('POST', '/api/incidents', { ...GOOD, clientId: 'r1' })).status, 404, 'a staff id is not a client');
});

test('closing a staff report tells the person who filed it, in My GFC', async (t) => {
  const store = { incident_reports: [], incident_events: [] };
  await (await mount(t, RN, store)).call('POST', '/api/incidents', GOOD);
  const h = await mount(t, ADMIN, store);
  const r = await h.call('POST', `/api/caregiver/incidents/${store.incident_reports[0].id}/close`, { note: 'Pharmacy check added.' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(h.closed.length, 1);
  assert.strictEqual(h.closed[0].user.id, 'r1');
  assert.strictEqual(h.closed[0].ctaUrl, `https://app.test${links.PATHS.MY_GFC}`);
  assert.strictEqual(h.closed[0].occurredAt, '2026-11-29T15:00:00.000Z');
});

test('the pages: the form loads its categories from the server, and the log links to it', () => {
  const form = read('public/incident-report.html');
  assert.ok(form.includes("'/api/incidents/report-form'"));
  assert.ok(!/innerHTML/.test(form), 'built with DOM nodes only');
  assert.ok(!/Privacy or security|Staff safety/.test(form), 'category labels come from the server');
  assert.ok(read('public/incidents.html').includes('href="/incident-report"'));
  assert.ok(read('public/my-gfc.js').includes("'/incident-report'"));
  assert.strictEqual(links.PATHS.INCIDENT_REPORT, '/incident-report');
});

test('the filed notice carries no patient and no detail', async () => {
  const sent = [];
  const { createNotifier } = require('../notifications');
  const n = createNotifier({ queueNotification: async (...a) => { sent.push(a); return { id: 'q' }; }, getUsers: async () => USERS, config, getAppBaseUrl: async () => 'https://app.test' });
  await n.staffIncidentFiled({ users: [ADMIN, RN], incidentId: 'i9', categoryLabel: 'Clinical', nearMiss: false, reporterName: 'Rae Nurse', ctaUrl: 'https://app.test/incidents#i9', actorId: 'r1' });
  const text = JSON.stringify(sent);
  assert.ok(text.includes('An incident was reported'));
  assert.ok(!text.includes('Ada') && !text.includes('dose'));
  assert.strictEqual(sent.length, 1, 'the reporter is not emailed about their own report');
});
