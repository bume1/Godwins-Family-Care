'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const R = require('../referralSources');
const A = require('../assessmentRequests');

const root = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const form = fs.readFileSync(path.join(root, 'public', 'assessment.html'), 'utf8');
const staffPage = fs.readFileSync(path.join(root, 'public', 'admin-enrollment.html'), 'utf8');
const base = (o) => Object.assign({
  who: 'family', clientFirst: 'Ann', clientLast: 'Lee', dob: '1940-03-02', addressLine1: '1 Main St', city: 'Marietta', state: 'GA', zip: '30060',
  submitterFirst: 'Bo', submitterLast: 'Lee', relationship: A.OPTIONS.relationship[0], phone: '(404) 555-0100',
  careTypes: ['Home care'], coverage: ['Long-term care insurance'], ambulation: 'Uses walker / cane', twoPersonAssist: 'No', cognitionLevel: 'Mild'
}, o || {});

test('the list has unique codes, and only sources with a name to give ask for one', () => {
  assert.equal(new Set(R.CODES).size, R.CODES.length);
  for (const s of R.SOURCES) assert.ok(s.label && s.code);
  assert.ok(R.sourceFor('physician').nameLabel);
  assert.ok(!R.sourceFor('online_search').nameLabel);
  assert.ok(R.sourceFor('other').nameRequired);
});

test('the website question is optional; a bad source is refused by name, never dropped', () => {
  assert.deepEqual(R.normalizeReferral({}), { value: null });
  assert.equal(R.normalizeReferral({ referralSource: 'billboard' }).code, 'REFERRAL_BAD_SOURCE');
  assert.equal(R.normalizeReferral({ referralName: 'Dr. Patel' }).code, 'REFERRAL_SOURCE_REQUIRED', 'a name with no source is asked about');
  assert.equal(R.normalizeReferral({ referralSource: 'other' }).code, 'REFERRAL_NAME_REQUIRED');
  assert.deepEqual(R.normalizeReferral({ referralSource: 'physician', referralName: '  Dr.  Patel ' }).value, { source: 'physician', name: 'Dr. Patel' });
  assert.deepEqual(R.normalizeReferral({ referralSource: 'online_search', referralName: 'ignored' }).value, { source: 'online_search', name: '' }, 'no name where none is asked');
  assert.equal(R.normalizeReferral({}, { required: true }).code, 'REFERRAL_SOURCE_REQUIRED', 'staff must choose one');
});

test('the free assessment carries the referral onto the stored lead, and a bad one refuses the submission', () => {
  const ok = A.normalizeAssessment(base({ referralSource: 'hospital', referralName: 'Piedmont Atlanta' }), { today: '2026-12-04' });
  assert.ok(ok.value, JSON.stringify(ok));
  const row = A.buildRow({ id: 'a1', value: ok.value, at: '2026-12-04T15:00:00Z' });
  assert.equal(row.referral.source, 'hospital');
  assert.equal(row.referral.sourceLabel, 'Hospital or discharge planner');
  assert.equal(row.referral.name, 'Piedmont Atlanta');
  assert.equal(row.referral.updatedBy, null, 'from the website, nobody on staff');
  assert.equal(row.referral.history.length, 1);
  const none = A.buildRow({ id: 'a2', value: A.normalizeAssessment(base(), { today: '2026-12-04' }).value, at: '2026-12-04T15:00:00Z' });
  assert.equal(none.referral, null);
  const bad = A.normalizeAssessment(base({ referralSource: 'nope' }), { today: '2026-12-04' });
  assert.equal(bad.code, 'REFERRAL_BAD_SOURCE');
  assert.equal(bad.field, 'referralSource');
});

test('a change keeps the history and names who made it; a no-op is recognised', () => {
  const first = R.buildReferral({ source: 'physician', name: 'Dr. A', at: 't1', by: null });
  const second = R.buildReferral({ prior: first, source: 'physician', name: 'Dr. A', credited: { id: 'u9', name: 'Lia Son' }, at: 't2', by: { id: 'u1', name: 'Office' } });
  assert.equal(second.history.length, 2);
  assert.equal(second.creditedStaffName, 'Lia Son');
  assert.deepEqual(second.updatedBy, { id: 'u1', name: 'Office' });
  assert.equal(first.history.length, 1, 'the prior record is not mutated');
  assert.ok(R.sameReferral(second, { source: 'physician', name: 'Dr. A', creditedStaffId: 'u9' }));
  assert.ok(!R.sameReferral(second, { source: 'physician', name: 'Dr. A', creditedStaffId: null }));
});

test('only active team members can be credited', () => {
  const users = [
    { id: '1', name: 'Zed', role: 'admin', kind: 'team' },
    { id: '2', name: 'Amy', kind: 'team' },
    { id: '3', name: 'Client', kind: 'client' },
    { id: '4', name: 'Gone', kind: 'team', inactive: true }
  ];
  const list = R.creditableStaff(users, { isTeam: u => u.kind === 'team', isActive: u => !u.inactive });
  assert.deepEqual(list.map(u => u.id), ['2', '1']);
});

test('the report counts each person once, from lead to discharge, and names no client', () => {
  const ref = (source, name, staff) => R.buildReferral({ source, name, credited: staff ? { id: staff, name: 'Lia Son' } : null, at: '2026-12-01T00:00:00Z' });
  const leads = [
    { id: 'L1', status: 'new', createdAt: '2026-12-01T10:00:00Z', referral: ref('physician', 'Dr. Patel') },
    { id: 'L2', status: 'not_a_fit', createdAt: '2026-12-02T10:00:00Z', referral: ref('physician', 'dr patel') },
    { id: 'L3', status: 'converted', clientId: 'C1', createdAt: '2026-11-20T10:00:00Z', referral: ref('hospital', 'Piedmont') },
    { id: 'L4', status: 'contacted', createdAt: '2026-12-03T10:00:00Z', referral: null }
  ];
  const clients = [
    { id: 'C1', name: 'Secret Name', createdAt: '2026-11-21T10:00:00Z', enrollmentStatus: 'enrolled', referral: ref('hospital', 'Piedmont', 'S1'), intake: { insuranceTypes: ['Private pay only'] } },
    { id: 'C2', name: 'Other Name', createdAt: '2026-12-02T10:00:00Z', enrollmentStatus: 'discharged', referral: ref('physician', 'Dr. Patel', 'S1'), intake: { insuranceTypes: ['Medicaid'] } },
    { id: 'C3', name: 'Third', createdAt: '2026-12-02T10:00:00Z', enrollmentStatus: 'intake_pending' }
  ];
  const rep = R.buildReport({ leads, clients });
  assert.equal(rep.totals.total, 6, 'L3 counts on C1, not twice');
  assert.equal(rep.totals.everEnrolled, 2);
  assert.equal(rep.totals.becameClients, 3);
  const phys = rep.bySource.find(r => r.source === 'physician');
  assert.deepEqual([phys.total, phys.open, phys.not_a_fit, phys.discharged, phys.everEnrolled], [3, 1, 1, 1, 1]);
  assert.equal(rep.bySource[rep.bySource.length - 1].label, R.NOT_RECORDED, 'not recorded sorts last');
  assert.equal(rep.bySource[rep.bySource.length - 1].total, 2);
  const patel = rep.byReferrer.find(r => r.source === 'physician');
  assert.equal(patel.total, 3, '"Dr. Patel" and "dr patel" are one referrer');
  const staff = rep.byStaff.find(r => r.staffId === 'S1');
  assert.deepEqual([staff.total, staff.everEnrolled, staff.privatePayEnrolled], [2, 2, 1]);
  assert.ok(!JSON.stringify(rep).includes('Secret Name'), 'counts only');
  const dec = R.buildReport({ leads, clients, from: '2026-12-01', to: '2026-12-02' });
  assert.equal(dec.totals.total, 4, 'the window reads the referral date');
});

test('server wiring: the lead carries over on convert, edits are manager-only, reads are staff', () => {
  assert.ok(/referral: row\.referral \|\| null,/.test(server), 'convert hands the referral to the client');
  assert.ok(/referralSources: referralSources\.SOURCES/.test(server), 'the public form gets the list from the server');
  assert.ok(/app\.put\('\/api\/gfc\/admin\/assessments\/:id\/referral', authenticateToken, requireEnrollmentManager/.test(server));
  assert.ok(/app\.put\('\/api\/gfc\/admin\/enrollment\/:clientId\/referral', authenticateToken, requireEnrollmentManager/.test(server));
  assert.ok(/app\.get\('\/api\/gfc\/admin\/referral-sources\/options', authenticateToken, requireEnrollmentStaff/.test(server));
  assert.ok(/app\.get\('\/api\/gfc\/admin\/referral-sources\/report', authenticateToken, requireEnrollmentStaff/.test(server));
  assert.ok(/referral: client\.referral \|\| null,/.test(server), 'the client detail serves it');
  assert.ok(/REFERRAL_BAD_STAFF/.test(server), 'the credited person is checked on the server');
});

test('the pages use the server list and every route', () => {
  assert.ok(/j\.referralSources/.test(form), 'the website form reads the list it is given');
  assert.ok(!/Doctor or medical office/.test(form), 'and does not restate it');
  for (const p of ['/api/gfc/admin/referral-sources/options', '/api/gfc/admin/referral-sources/report', '/referral`', '/api/gfc/admin/enrollment/${id}/referral']) {
    assert.ok(staffPage.includes(p), p);
  }
  assert.ok(/\['referrals', 'Referral Sources'\]/.test(staffPage), 'the report tab');
});
