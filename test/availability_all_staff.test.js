'use strict';
// Availability from every staff member, in one place (owner, 2026-12-02):
// "availability to come from not just caregivers, but also providers and
// contractors ... W-2 employees and contractors ... in the same availability
// area". And the contractors' planned hours by week moved out of Payroll into
// that same Scheduling area.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const bodyParser = require('body-parser');
const http = require('node:http');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const plus = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

const USERS = [
  { id: 'adm', email: 'a@g.test', name: 'GFC Admin', role: 'admin', accountType: 'admin' },
  { id: 'cg', email: 'c@g.test', name: 'Tasha Green', role: 'vendor', accountType: 'caregiver', licenseLevel: 'cna', employmentType: 'W2' },
  { id: 'np', email: 'n@g.test', name: 'Dr Contract', role: 'user', accountType: 'provider', clinicalRole: 'provider', hasClinicalAccess: true, employmentType: '1099' },
  { id: 'li', email: 'l@g.test', name: 'Lia Liaison', role: 'liaison', accountType: 'liaison', employmentType: 'W2' },
  { id: 'lc', email: 'k@g.test', name: 'Lee Contractor', role: 'liaison', accountType: 'liaison', employmentType: '1099' },
  { id: 'cl', email: 'p@g.test', name: 'A Client', role: 'client', accountType: 'client' }
];

function harness(users = USERS) {
  const store = new Map();
  const db = {
    get: async k => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null),
    set: async (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); }
  };
  const app = express();
  app.use(bodyParser.json());
  app.use(require('../routes/scheduling')({
    db, config: require('../config'),
    logActivity: async () => {}, queueNotification: async () => ({ id: 'n' }),
    getUsers: async () => JSON.parse(JSON.stringify(users)),
    invalidateUsersCache: () => {},
    authenticateToken: (req, res, next) => {
      const u = users.find(x => x.id === req.headers['x-as']);
      if (!u) return res.status(401).json({ error: 'no' });
      req.user = JSON.parse(JSON.stringify(u));
      next();
    },
    uuidv4: () => `id-${Math.random().toString(36).slice(2, 10)}`
  }));
  return { app, db };
}

const call = (app, method, url, as, body) => new Promise((resolve, reject) => {
  const srv = http.createServer(app).listen(0, () => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ port: srv.address().port, path: url, method,
      headers: Object.assign({ 'x-as': as }, data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) }, (res) => {
      let b = ''; res.on('data', c => b += c);
      res.on('end', () => { srv.close(); resolve({ status: res.statusCode, body: b ? JSON.parse(b) : null }); });
    });
    req.on('error', e => { srv.close(); reject(e); });
    if (data) req.write(data);
    req.end();
  });
});

const AVAIL = { effectiveFrom: plus(20), windows: [{ day: 'Tue', start: '08:00', end: '12:00' }], note: 'Mornings only' };

test('a W-2 liaison submits availability AND reads it back (the read used to refuse non-clinicians)', async () => {
  const h = harness();
  const post = await call(h.app, 'POST', '/api/scheduling/availability', 'li', AVAIL);
  assert.equal(post.status, 200);
  const get = await call(h.app, 'GET', '/api/scheduling/availability', 'li');
  assert.equal(get.status, 200, 'their own submission must be readable');
  assert.equal(get.body.availability.length, 1);
  assert.equal(get.body.availability[0].note, 'Mornings only');
  assert.equal(get.body.plannedHours.eligible, false, 'W-2 staff do not keep planned hours');
});

test('a client still has no availability', async () => {
  const h = harness();
  assert.equal((await call(h.app, 'GET', '/api/scheduling/availability', 'cl')).status, 403);
  assert.equal((await call(h.app, 'POST', '/api/scheduling/availability', 'cl', AVAIL)).status, 403);
  assert.equal((await call(h.app, 'GET', '/api/scheduling/planned-hours', 'cl')).status, 403);
});

test('the office list carries each person\'s group and W-2 or contractor, so it can be filtered', async () => {
  const h = harness();
  for (const who of ['cg', 'np', 'li', 'lc']) {
    assert.equal((await call(h.app, 'POST', '/api/scheduling/availability', who, AVAIL)).status, 200, who);
  }
  const r = await call(h.app, 'GET', '/api/scheduling/availability?scope=all', 'adm');
  const by = Object.fromEntries(r.body.availability.map(a => [a.caregiverId || a.caregiverName, a]));
  const find = (name) => r.body.availability.find(a => a.caregiverName === name);
  assert.equal(find('Tasha Green').staffGroup, 'caregiver');
  assert.equal(find('Tasha Green').employment, 'w2');
  assert.equal(find('Dr Contract').staffGroup, 'clinician');
  assert.equal(find('Dr Contract').employment, 'contractor');
  assert.equal(find('Lia Liaison').staffGroup, 'office');
  assert.equal(find('Lee Contractor').employment, 'contractor');
  assert.ok(by);
});

test('the office can record a change for anyone who keeps availability, not only caregivers', async () => {
  const h = harness();
  const roster = await call(h.app, 'GET', '/api/scheduling/availability/caregivers', 'adm');
  const ids = roster.body.caregivers.map(c => c.id);
  for (const id of ['cg', 'np', 'li', 'lc', 'adm']) assert.ok(ids.includes(id), `${id} should be listed`);
  assert.ok(!ids.includes('cl'), 'never a client');
  const lc = roster.body.caregivers.find(c => c.id === 'lc');
  assert.equal(lc.employment, 'contractor');
  assert.deepEqual(Object.keys(lc).sort(), ['employment', 'id', 'licenseLabel', 'name', 'staffGroup'], 'still an allow-list of fields');
  const rec = await call(h.app, 'POST', '/api/scheduling/availability', 'adm', Object.assign({ caregiverId: 'lc' }, AVAIL));
  assert.equal(rec.status, 200);
  assert.equal(rec.body.availability.enteredOnBehalf, true);
});

test('planned hours: a contractor keeps them in Scheduling; W-2 staff are refused', async () => {
  const h = harness();
  const g = await call(h.app, 'GET', '/api/scheduling/planned-hours', 'lc');
  assert.equal(g.status, 200);
  assert.equal(g.body.eligible, true);
  assert.equal(g.body.weeks.length, 4);
  const wk = g.body.weeks[1].weekStart;
  const put = await call(h.app, 'PUT', '/api/scheduling/planned-hours', 'lc', { weekStart: wk, hours: '12.5', note: 'Tue and Thu' });
  assert.equal(put.status, 200);
  const back = await call(h.app, 'GET', '/api/scheduling/planned-hours', 'lc');
  assert.equal(back.body.weeks[1].hours, 12.5);
  assert.equal(back.body.weeks[1].note, 'Tue and Thu');
  // The office reads it on the Availability tab.
  const office = await call(h.app, 'GET', '/api/scheduling/planned-hours/office', 'adm');
  assert.equal(office.status, 200);
  assert.equal(office.body.entries.length, 1);
  assert.equal(office.body.entries[0].name, 'Lee Contractor');
  // Only the office reads everyone's.
  assert.equal((await call(h.app, 'GET', '/api/scheduling/planned-hours/office', 'lc')).status, 403);
  // W-2 staff are refused the write.
  assert.equal((await call(h.app, 'PUT', '/api/scheduling/planned-hours', 'li', { weekStart: wk, hours: 5 })).status, 403);
  // Emptying both clears the week.
  await call(h.app, 'PUT', '/api/scheduling/planned-hours', 'lc', { weekStart: wk, hours: '', note: '' });
  assert.equal((await call(h.app, 'GET', '/api/scheduling/planned-hours', 'lc')).body.weeks[1].hours, null);
  // A week outside the four is refused.
  assert.equal((await call(h.app, 'PUT', '/api/scheduling/planned-hours', 'lc', { weekStart: '2020-01-06', hours: 4 })).status, 400);
});

test('planned hours live in Scheduling, never Payroll, and pay never reads them', () => {
  for (const f of ['routes/payroll.js', 'payrollEngine.js', 'public/payroll.html', 'public/my-pay.js']) {
    const src = read(f);
    assert.ok(!/planned[_-]hours|PlannedHours/i.test(src), `${f} must not carry planned hours`);
  }
  assert.match(read('routes/scheduling.js'), /router\.put\('\/api\/scheduling\/planned-hours', authenticateToken, requireAvailabilityStaff/);
  assert.match(read('dataMigration.js'), /key: 'planned_hours'/);
});

test('the shared availability form shows planned hours, with no disclaimer wording', () => {
  const src = read('public/components/caregiver-schedule.js');
  assert.match(src, /Planned hours by week/);
  assert.match(src, /\/api\/scheduling\/planned-hours/);
  assert.ok(!/set your own hours|not a schedule|does not change your pay/i.test(src), 'no disclaimer the owner did not ask for');
  const page = read('public/scheduling.html');
  assert.match(page, /\/api\/scheduling\/planned-hours\/office/);
  assert.match(page, /Contractors only/);
});

// My Schedule and the team calendar (owner, 2026-12-02): "a calendar with your
// schedule at the top, availability at the bottom", and a team view for the
// office of who is on the schedule.
test('My GFC → My Schedule: the calendar on top, availability beneath, clinical visits for clinicians', () => {
  const src = read('public/my-gfc.js');
  const sec = src.slice(src.indexOf("view === 'availability' && !profile.isCaregiver"));
  const cal = sec.indexOf('<StaffScheduleMount'); const av = sec.indexOf('<StaffAvailabilityMount');
  assert.ok(cal > 0 && av > cal, 'the schedule calendar sits above the availability form');
  assert.match(src, /label: 'My Schedule'/);
  assert.match(src, /onlyTabs: \['schedule', 'offers'\], loadVisits/);
  assert.match(src, /ownVisits = !!\(profile && profile.isClinician/, 'only a clinician gets a visit loader');
  assert.match(src, /\/api\/clinical\/appointments\?/);
  // Shifts moved out of Hours & Pay; the plain clock stays there.
  const comp = read('public/components/caregiver-schedule.js');
  const staffTabs = comp.slice(comp.indexOf('state.staffOnly ? ['), comp.indexOf('] : [', comp.indexOf('state.staffOnly ? [')));
  assert.ok(!/'schedule'|'offers'/.test(staffTabs), 'Hours & Pay keeps the clock and hours only');
});

test('the profile names whose OpenEMR calendar My Schedule reads', () => {
  assert.match(read('routes/staffPortal.js'), /visitProviderId: req\.user\.openEmrProviderId \?/);
});

test('the office has a team calendar: shifts and each clinician\'s visits, one row per person', () => {
  const page = read('public/scheduling.html');
  assert.match(page, /\{ id: 'team', label: 'Team calendar' \}/);
  assert.match(page, /shownTab === 'team' && <TeamCalendar shifts=\{shifts\} showClinical=\{!!access\.seeClinicalVisits\} \/>/, 'clinical visits only for providers and the Super Admin (owner, 2026-12-05)');
  assert.match(page, /api\(`\/api\/clinical\/appointments\?from=\$\{weekStart\}&to=\$\{weekEnd\}`\)/);
  assert.match(page, /EMR_NOT_CONNECTED/, 'a failed visit read is said, never an empty week');
  assert.ok(!/TEAM_ON = \[[^\]]*'cancelled'/.test(page), 'a cancelled shift is not "on"');
});

test('mine=1: a schedule manager reads only their OWN shifts on a personal calendar (owner, 2026-12-03)', async () => {
  const { app, db } = harness();
  await db.set('shifts', [
    { id: 's1', caregiver_id: 'cg', status: 'confirmed', start: plus(1) + 'T14:00:00.000Z', end: plus(1) + 'T18:00:00.000Z', client_id: 'cl' },
    { id: 's2', caregiver_id: 'li', status: 'assigned', start: plus(2) + 'T14:00:00.000Z', end: plus(2) + 'T18:00:00.000Z', staff_role: 'liaison' },
    { id: 's3', caregiver_id: null, status: 'open', start: plus(3) + 'T14:00:00.000Z', end: plus(3) + 'T18:00:00.000Z', client_id: 'cl' },
    { id: 's4', caregiver_id: 'adm', status: 'cancelled', start: plus(4) + 'T14:00:00.000Z', end: plus(4) + 'T18:00:00.000Z', staff_role: 'office' }
  ]);
  const board = await call(app, 'GET', '/api/scheduling/shifts', 'adm');
  assert.equal(board.body.shifts.length, 4, 'the office board still reads every shift');
  const own = await call(app, 'GET', '/api/scheduling/shifts?mine=1', 'adm');
  assert.deepEqual(own.body.shifts.map(s => s.id), [], 'an admin with nothing assigned sees nothing on My Schedule');
  const cg = await call(app, 'GET', '/api/scheduling/shifts?mine=1', 'cg');
  assert.deepEqual(cg.body.shifts.map(s => s.id), ['s1']);
  const li = await call(app, 'GET', '/api/scheduling/shifts?mine=1', 'li');
  assert.deepEqual(li.body.shifts.map(s => s.id), ['s2']);
});

test('every personal calendar asks for mine=1, and My Schedule drops the open pool', () => {
  const comp = read('public/components/caregiver-schedule.js');
  assert.ok(!/api\(state, '\/api\/scheduling\/shifts'\)/.test(comp), 'the component never reads the whole board');
  const cal = comp.slice(comp.indexOf('function calEntries'), comp.indexOf('function dayKey'));
  assert.ok(!/state\.open/.test(cal), 'the calendar never draws the open pool');
  assert.ok(!/api\('\/api\/scheduling\/shifts'\)/.test(read('public/caregiver.html')), 'caregiver app home reads only its own shifts');
  const my = read('public/my-gfc.js');
  assert.match(my, /profile\.visitProviderId \|\| !profile\.isAdmin/, 'an unmapped admin never loads the whole practice calendar');
});

test('My GFC availability is own-only for everyone, the admin included; the office list asks by name (owner, 2026-12-03)', async () => {
  const { app } = harness();
  assert.equal((await call(app, 'POST', '/api/scheduling/availability', 'cg', AVAIL)).status < 300, true);
  assert.equal((await call(app, 'POST', '/api/scheduling/availability', 'li', AVAIL)).status < 300, true);
  const admOwn = await call(app, 'GET', '/api/scheduling/availability', 'adm');
  assert.deepEqual(admOwn.body.availability, [], 'an admin\'s own card shows nobody else\'s rows');
  const cgOwn = await call(app, 'GET', '/api/scheduling/availability', 'cg');
  assert.deepEqual(cgOwn.body.availability.map(r => r.caregiverId || r.caregiver_id), ['cg']);
  const office = await call(app, 'GET', '/api/scheduling/availability?scope=all', 'adm');
  assert.equal(office.body.availability.length, 2, 'the office list still sees everyone');
  const cgAll = await call(app, 'GET', '/api/scheduling/availability?scope=all', 'cg');
  assert.equal(cgAll.body.availability.length, 1, 'a caregiver asking for all still gets only their own');
});

// "Availability of other team members is visible in other people's view. It
// needs to be unique to the user account and only super admin / manager /
// admin able to see all in the scheduling app" (owner, 2026-12-03).
test('only the Super Admin and a manager read everyone\'s availability; a coordinator records but sees their own', async () => {
  const users = USERS.concat([
    { id: 'mgr', email: 'm@g.test', name: 'Mo Manager', role: 'user', accountType: 'manager', isManager: true },
    { id: 'co', email: 'o@g.test', name: 'Cora Coordinator', role: 'user', accountType: 'coordinator', isManager: true }
  ]);
  const { app } = harness(users);
  await call(app, 'POST', '/api/scheduling/availability', 'cg', AVAIL);
  await call(app, 'POST', '/api/scheduling/availability', 'li', AVAIL);
  const mgr = await call(app, 'GET', '/api/scheduling/availability?scope=all', 'mgr');
  assert.equal(mgr.body.availability.length, 2);
  assert.equal(mgr.body.access.viewAll, true);
  const co = await call(app, 'GET', '/api/scheduling/availability?scope=all', 'co');
  assert.equal(co.status, 200);
  assert.deepEqual(co.body.availability, [], 'a coordinator asking for all gets only their own');
  assert.equal(co.body.access.viewAll, false);
  assert.equal(co.body.access.recordForOthers, true, 'a coordinator still records a phoned-in change');
  const byId = await call(app, 'GET', '/api/scheduling/availability?caregiverId=cg', 'co');
  assert.deepEqual(byId.body.availability, [], 'nor by naming one person');
  const rec = await call(app, 'POST', '/api/scheduling/availability', 'co', Object.assign({ caregiverId: 'cg' }, AVAIL));
  assert.ok(rec.status < 300, 'recording for somebody still works');
  assert.equal((await call(app, 'GET', '/api/scheduling/planned-hours/office', 'co')).status, 403);
  assert.equal((await call(app, 'GET', '/api/scheduling/planned-hours/office', 'mgr')).status, 200);
  assert.equal((await call(app, 'GET', '/api/scheduling/planned-hours/office', 'adm')).status, 200);
  const html = read('public/scheduling.html');
  assert.match(html, /shownTab === 'availability' && canViewAllAvail && \(/, 'the team list renders only for viewAll');
  assert.match(html, /canViewAllAvail && plannedView/, 'the planned hours table too');
});

test('My GFC "My requests" is own-only for a manager; the office queue still sees all', async () => {
  const { app, db } = harness();
  await db.set('shift_change_requests', [
    { id: 'r1', caregiver_id: 'cg', shift_id: 's1', kind: 'time_change', status: 'approved', requested_at: '2026-11-30T10:00:00Z', reason: 'x' },
    { id: 'r2', caregiver_id: 'adm', shift_id: 's2', kind: 'drop', status: 'pending', requested_at: '2026-12-01T10:00:00Z', reason: 'y' }
  ]);
  const own = await call(app, 'GET', '/api/scheduling/change-requests?mine=1', 'adm');
  assert.deepEqual(own.body.requests.map(r => r.id), ['r2'], 'nobody else\'s request on the admin\'s own card');
  const office = await call(app, 'GET', '/api/scheduling/change-requests', 'adm');
  assert.equal(office.body.requests.length, 2);
  const cg = await call(app, 'GET', '/api/scheduling/change-requests', 'cg');
  assert.deepEqual(cg.body.requests.map(r => r.id), ['r1']);
  const comp = read('public/components/caregiver-schedule.js');
  assert.ok(!/api\(state, '\/api\/scheduling\/change-requests'\)/.test(comp), 'the personal card always asks for mine=1');
});
