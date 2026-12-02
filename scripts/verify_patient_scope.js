// scripts/verify_patient_scope.js — CARE TEAM SCOPE, proven over real HTTP
// (owner, 2026-12-02: "care teams only see patient information they are
// assigned to").
//
// Boots the REAL server on an in-memory store (scripts/demo/demo_env.js), seeds
// made-up people, signs each in, and asks the routes. TEST DATA ONLY. Nothing
// here reaches OpenEMR, Drive or email.
//
//   node scripts/verify_patient_scope.js
//
// Exits non-zero on the first failed assertion.
process.env.PORT = process.env.PORT || '4791';
process.env.USERS_CACHE_TTL = '0';   // the probe seeds the store directly
const bcrypt = require('bcryptjs');
const env = require('./demo/demo_env');

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed++; console.log(`  ok   ${label}`); }
  else { failed++; console.log(`  FAIL ${label}${detail ? `  (${detail})` : ''}`); }
};

(async () => {
  await env.boot();
  await new Promise(r => setTimeout(r, 4000));   // let the boot migrations finish writing users
  const hash = await bcrypt.hash('Scope-test-2026!', 10);
  const base = { password: hash, accountStatus: 'active', requirePasswordChange: false, createdAt: new Date().toISOString() };
  const team = { assignedFNPs: ['p-on'], assignedCaseManager: 'cm-on', primaryCaregiver: null, backupCaregiver: null, careCoordinators: [] };
  const seed = [
    { ...base, id: 'p-on', email: 'p-on@test.local', name: 'Provider On Team', role: 'user', accountType: 'provider', clinicalRole: 'provider', hasClinicalAccess: true },
    { ...base, id: 'p-off', email: 'p-off@test.local', name: 'Provider Off Team', role: 'user', accountType: 'provider', clinicalRole: 'provider', hasClinicalAccess: true },
    { ...base, id: 'cm-on', email: 'cm-on@test.local', name: 'Case Manager On Team', role: 'caseManager', accountType: 'lmsw', clinicalRole: 'lmsw', hasClinicalAccess: true },
    { ...base, id: 'adm', email: 'adm@test.local', name: 'Super Admin', role: 'admin', accountType: 'admin' },
    { ...base, id: 'mgr', email: 'mgr@test.local', name: 'Office Manager', role: 'user', accountType: 'manager', isManager: true, clinicalRole: 'readOnly', managerClinicalAccess: 'view' },
    { ...base, id: 'coord', email: 'coord@test.local', name: 'Care Coordinator', role: 'user', accountType: 'coordinator', isManager: true, clinicalRole: 'coordinator' },
    { ...base, id: 'p-clients', email: 'p-clients@test.local', name: 'Provider With Clients Grant', role: 'user', accountType: 'provider', clinicalRole: 'provider', hasClinicalAccess: true,
      moduleAccess: { granted: ['clients'], removed: [] } },
    { ...base, id: 'c-mine', email: 'c-mine@test.local', name: 'Test Patient Assigned', role: 'client', serviceLine: 'IHPC', enrollmentStatus: 'enrolled', careTeam: team, intake: { dob: '1940-01-01' } },
    { ...base, id: 'c-other', email: 'c-other@test.local', name: 'Test Patient Unassigned', role: 'client', serviceLine: 'IHPC', enrollmentStatus: 'enrolled',
      careTeam: { assignedFNPs: [], assignedCaseManager: null, primaryCaregiver: null, backupCaregiver: null, careCoordinators: [] }, intake: { dob: '1941-01-01' } }
  ];
  const users = (env.STORE.get('users') || []).filter(u => !seed.some(s => s.id === u.id));
  env.STORE.set('users', [...users, ...seed]);
  const now = new Date(Date.now() - 20 * 86400000).toISOString();
  env.STORE.set('clinical_orders', [
    { id: 'o-mine', clientId: 'c-mine', orderType: 'lab', status: 'sent', createdAt: now, lastSentAt: now, sends: [{ sentAt: now }], orderReference: 'GFC-ORD-AAAAAA' },
    { id: 'o-other', clientId: 'c-other', orderType: 'lab', status: 'sent', createdAt: now, lastSentAt: now, sends: [{ sentAt: now }], orderReference: 'GFC-ORD-CCCCCC' }
  ]);
  env.STORE.set('clinical_results', [
    { id: 'r-mine', clientId: 'c-mine', interpretation: 'normal', receivedAt: now },
    { id: 'r-other', clientId: 'c-other', interpretation: 'critical', receivedAt: now }
  ]);

  const tok = {};
  for (const id of ['p-on', 'p-off', 'cm-on', 'coord', 'p-clients', 'adm', 'mgr']) {
    tok[id] = (await env.login(`${id}@test.local`, 'Scope-test-2026!')).token;
  }
  const ids = (r) => ((r.body && r.body.patients) || []).map(p => p.id).sort().join(',');

  console.log('\nPatient list (GET /api/clinical/patients)');
  check('assigned provider lists only their patient', ids(await env.call('GET', '/api/clinical/patients', tok['p-on'])) === 'c-mine');
  check('unassigned provider lists nobody', ids(await env.call('GET', '/api/clinical/patients', tok['p-off'])) === '');
  check('case manager lists only their patient', ids(await env.call('GET', '/api/clinical/patients', tok['cm-on'])) === 'c-mine');
  check('care coordinator lists everyone', ids(await env.call('GET', '/api/clinical/patients', tok.coord)) === 'c-mine,c-other');
  check('a provider granted the Clients module lists everyone', ids(await env.call('GET', '/api/clinical/patients', tok['p-clients'])) === 'c-mine,c-other');

  console.log('\nOne patient (routes that name :clientId)');
  for (const [label, url] of [['chart', '/api/clinical/patients/c-other/care-plan'], ['enrollment file', '/api/gfc/admin/enrollment/c-other'], ['documents', '/api/gfc/admin/enrollment/c-other/documents']]) {
    const r = await env.call('GET', url, tok['p-on']);
    check(`unassigned patient's ${label} is refused`, r.status === 403 && r.body && r.body.code === 'PATIENT_NOT_ASSIGNED', `${r.status} ${r.body && r.body.code}`);
  }
  {
    const r = await env.call('GET', '/api/gfc/admin/enrollment/c-mine', tok['p-on']);
    check('assigned patient\'s enrollment file opens', r.status === 200, String(r.status));
    const r2 = await env.call('GET', '/api/gfc/admin/enrollment/c-other', tok.coord);
    check('care coordinator opens any enrollment file', r2.status === 200, String(r2.status));
    const r3 = await env.call('PUT', '/api/gfc/admin/enrollment/c-other/details', tok['p-off'], { intake: {} });
    check('a write to an unassigned patient is refused too', r3.status === 403 && r3.body.code === 'PATIENT_NOT_ASSIGNED', `${r3.status} ${r3.body && r3.body.code}`);
  }

  console.log('\nRecords reached by another id');
  {
    const r = await env.call('GET', '/api/clinical/orders/o-other/requisition.pdf', tok['p-on']);
    check('another patient\'s order requisition is refused', r.status === 403 && r.body && r.body.code === 'PATIENT_NOT_ASSIGNED', `${r.status}`);
    const r2 = await env.call('POST', '/api/clinical/results/r-other/acknowledge', tok['p-on'], { followUpNote: 'x' });
    check('another patient\'s result cannot be acknowledged', r2.status === 403 && r2.body.code === 'PATIENT_NOT_ASSIGNED', `${r2.status} ${r2.body && r2.body.code}`);
  }

  console.log('\nWork lists');
  {
    const r = await env.call('GET', '/api/clinical/results/inbox', tok['p-on']);
    const got = ((r.body && r.body.results) || []).map(x => x.clientId);
    check('results inbox holds only assigned patients', r.status === 200 && !got.includes('c-other'), `${r.status} ${got}`);
    const r2 = await env.call('GET', '/api/clinical/orders/overdue', tok['p-on']);
    const o = ((r2.body && r2.body.orders) || []).map(x => x.clientId);
    check('overdue orders hold only assigned patients', r2.status === 200 && o.includes('c-mine') && !o.includes('c-other'), `${r2.status} ${o}`);
    const r3 = await env.call('GET', '/api/clinical/orders/overdue', tok.coord);
    const o3 = ((r3.body && r3.body.orders) || []).map(x => x.clientId);
    check('the coordinator\'s overdue list holds both', o3.includes('c-mine') && o3.includes('c-other'), String(o3));
    const r4 = await env.call('GET', '/api/gfc/admin/enrollment/list', tok['cm-on']);
    const e = JSON.stringify(r4.body || {});
    check('enrollment list for a case manager names only their patient', r4.status === 200 && e.includes('c-mine') && !e.includes('c-other'), String(r4.status));
    const r5 = await env.call('GET', '/api/clinical/work-queues', tok['p-on']);
    check('work queues leave out unassigned patients', r5.status === 200 && !JSON.stringify(r5.body).includes('c-other'), String(r5.status));
    const r6 = await env.call('GET', '/api/clinical/inbox', tok['p-off']);
    check('clinical inbox builds for a clinician with no patients', r6.status === 200 && !JSON.stringify(r6.body).includes('c-mine'), String(r6.status));
  }

  console.log('\nEmergency access (a covering clinician)');
  {
    const s1 = await env.call('GET', '/api/clinical/emergency-access/search?q=te', tok['p-on']);
    check('a search under three letters is refused', s1.status === 400, String(s1.status));
    const s2 = await env.call('GET', '/api/clinical/emergency-access/search?q=unassigned', tok['p-on']);
    const found = ((s2.body && s2.body.patients) || []).map(p => p.id);
    check('search finds the unassigned patient and not their own', found.includes('c-other') && !found.includes('c-mine'), String(found));
    check('search returns names and dates of birth only', !JSON.stringify(s2.body).includes('careTeam'), '');
    const r1 = await env.call('POST', '/api/clinical/emergency-access', tok['p-on'], { clientId: 'c-other', reason: 'cover' });
    check('a grant without a real reason is refused', r1.status === 400 && r1.body.code === 'EMERGENCY_REASON_REQUIRED', `${r1.status}`);
    const before = await env.call('GET', '/api/gfc/admin/enrollment/c-other', tok['p-on']);
    check('still refused before the grant', before.status === 403, String(before.status));
    const r2 = await env.call('POST', '/api/clinical/emergency-access', tok['p-on'], { clientId: 'c-other', reason: 'Covering today\'s visit for a colleague out sick' });
    check('a grant with a reason is given', r2.status === 200 && r2.body.grant && r2.body.grant.live, `${r2.status}`);
    const after = await env.call('GET', '/api/gfc/admin/enrollment/c-other', tok['p-on']);
    check('the patient opens during the grant', after.status === 200, String(after.status));
    const list = await env.call('GET', '/api/clinical/patients', tok['p-on']);
    const row = ((list.body && list.body.patients) || []).find(p => p.id === 'c-other');
    check('the patient list shows them, marked as emergency access', !!row && row.emergencyAccess === true, JSON.stringify(row || null).slice(0, 80));
    const stillMine = ((list.body && list.body.patients) || []).find(p => p.id === 'c-mine');
    check('their own patient is not marked emergency', !!stillMine && stillMine.emergencyAccess === false, '');
    const other = await env.call('GET', '/api/gfc/admin/enrollment/c-other', tok['p-off']);
    check('another clinician is still refused', other.status === 403, String(other.status));
    const co = await env.call('POST', '/api/clinical/emergency-access', tok.coord, { clientId: 'c-other', reason: 'Covering today\'s visit for a colleague' });
    check('the office is told it does not need emergency access', co.status === 409 && co.body.code === 'EMERGENCY_NOT_NEEDED', `${co.status}`);
    const rev = await env.call('GET', '/api/admin/emergency-access', tok.adm);
    const mineRow = ((rev.body && rev.body.grants) || []).find(g => g.clientId === 'c-other');
    check('the Super Admin sees the grant with its reason', rev.status === 200 && !!mineRow && /colleague out sick/.test(mineRow.reason), String(rev.status));
    const notAuditor = await env.call('GET', '/api/admin/emergency-access', tok['p-on']);
    check('a clinician cannot read the review', notAuditor.status === 403, String(notAuditor.status));

    console.log('\nEnding emergency access early (managers and the Super Admin)');
    const grantId = r2.body.grant.id;
    const act1 = await env.call('GET', '/api/clinical/emergency-access/active', tok['p-on']);
    check('a clinician cannot list open grants', act1.status === 403, String(act1.status));
    const act2 = await env.call('GET', '/api/clinical/emergency-access/active', tok.mgr);
    check('a manager lists the open grant', act2.status === 200 && (act2.body.grants || []).some(g => g.id === grantId), String(act2.status));
    const e1 = await env.call('POST', `/api/clinical/emergency-access/${grantId}/end`, tok['p-on'], {});
    check('the clinician holding it cannot end it this way', e1.status === 403 && e1.body.code === 'EMERGENCY_END_NOT_PERMITTED', String(e1.status));
    const e2 = await env.call('POST', `/api/clinical/emergency-access/${grantId}/end`, tok.coord, {});
    check('a care coordinator cannot end it', e2.status === 403, String(e2.status));
    const e3 = await env.call('POST', `/api/clinical/emergency-access/${grantId}/end`, tok.mgr, { reason: 'Colleague is back' });
    check('a manager ends it', e3.status === 200 && e3.body.grant && e3.body.grant.live === false && !!e3.body.grant.revokedAt, String(e3.status));
    const gone = await env.call('GET', '/api/gfc/admin/enrollment/c-other', tok['p-on']);
    check('the clinician is refused again right away', gone.status === 403, String(gone.status));
    const e4 = await env.call('POST', `/api/clinical/emergency-access/${grantId}/end`, tok.adm, {});
    check('ending it twice says it already ended', e4.status === 409 && e4.body.code === 'EMERGENCY_GRANT_ENDED', String(e4.status));
    const rev2 = await env.call('GET', '/api/admin/emergency-access', tok.adm);
    const row2 = ((rev2.body && rev2.body.grants) || []).find(g => g.id === grantId);
    check('the review still lists it, marked ended by the manager', !!row2 && row2.revokedByName === 'Office Manager', JSON.stringify(row2 || null).slice(0, 80));
    const stored = (env.STORE.get('emergency_access_grants') || []).find(g => g.id === grantId);
    check('the stored grant keeps its reason and the note', !!stored && /colleague out sick/.test(stored.reason) && stored.revokeReason === 'Colleague is back', '');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
