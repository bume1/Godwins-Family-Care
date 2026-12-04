// ============================================================================
// probeCareTeams.js — put a probe's clinicians on its patients' care teams.
//
// Since PR #375 (patientScope.js) a provider, RN, LCSW or case manager reaches
// only the patients whose care team names them. Probes written before that
// seeded patients with no care team, so every clinical call came back
// PATIENT_NOT_ASSIGNED and the probe stopped testing what it was written for.
// That is the minimum-necessary rule working, not a defect, so the fix belongs
// in the fixtures, never in a switch that turns the rule off.
//
// Two shapes, because probes seed two ways:
//   withCareTeams(users)            a users array a probe writes straight to
//                                   its store; returns a new array.
//   assignOverHttp(call, token)     a probe that creates users through the
//                                   API; the admin PUTs each patient's team.
//
// Every scoped staff member goes on every patient. A probe that tests the
// scope rule itself (verify_patient_scope.js) builds its own teams and does
// not use this.
// ============================================================================

'use strict';

const SCOPED = new Set(['user', 'caseManager']);

const union = (a, b) => [...new Set([...(Array.isArray(a) ? a : []), ...b].filter(Boolean).map(String))];

function teamWith(careTeam, staff) {
  const ct = (careTeam && typeof careTeam === 'object') ? careTeam : {};
  const clinicians = staff.filter(u => u.role === 'user').map(u => u.id);
  const caseManagers = staff.filter(u => u.role === 'caseManager').map(u => u.id);
  return {
    assignedFNPs: union(ct.assignedFNPs, clinicians),
    assignedCaseManager: ct.assignedCaseManager || null,
    supportingCaseManagers: union(ct.supportingCaseManagers, caseManagers),
    careCoordinators: union(ct.careCoordinators, []),
    primaryCaregiver: ct.primaryCaregiver || null,
    backupCaregiver: ct.backupCaregiver || null
  };
}

function withCareTeams(users) {
  const list = Array.isArray(users) ? users : [];
  const staff = list.filter(u => u && SCOPED.has(u.role));
  return list.map(u => (u && u.role === 'client') ? { ...u, careTeam: teamWith(u.careTeam, staff) } : u);
}

// call(method, path, token, body) -> { status, body }, the helper every
// HTTP probe already has.
// `only` limits it to the named staff ids, for a probe that needs someone
// left OFF the team (a referral adds the colleague it names).
async function assignOverHttp(call, token, { only } = {}) {
  const r = await call('GET', '/api/users', token);
  const users = Array.isArray(r.body) ? r.body : (r.body && r.body.users) || [];
  const keep = Array.isArray(only) ? new Set(only.map(String)) : null;
  const staff = users.filter(u => u && SCOPED.has(u.role) && (!keep || keep.has(String(u.id))));
  let n = 0;
  for (const c of users.filter(u => u && u.role === 'client')) {
    const put = await call('PUT', `/api/users/${c.id}`, token, { careTeam: teamWith(c.careTeam, staff) });
    if (put.status !== 200) throw new Error(`could not set the care team for ${c.id}: ${put.status} ${JSON.stringify(put.body)}`);
    n += 1;
  }
  return n;
}

module.exports = { withCareTeams, assignOverHttp, teamWith };
