'use strict';
// ============================================================================
// clinicianSetup.js — "is my account ready to see patients?" (owner, 2026-12-05)
//
// A new NP's first training session stalled on things nobody could see: no
// OpenEMR provider mapped (so My Day said the calendar could not be read), no
// OpenEMR sign-in, no protocol on file (so prescribing was refused), and no
// patients on her care team (so the Patients list was empty). Each of those
// is a rule some route already enforces. This module only ASKS each one and
// says, in plain words, what is missing and who fixes it.
// ============================================================================
const clinicalRoles = require('./clinicalRoles');
const controlled = require('./controlledSubstances');

const NEEDS_NPI = ['provider', 'lcsw'];
const OWN_CALENDAR = ['provider', 'rn', 'lcsw', 'lmsw'];

// user: the signed-in user record. emr: openemr.getStatus(user).
// patientCount: patients on their care team (null when they see everyone).
function setupChecks(user, { emr = {}, patientCount = null } = {}) {
  const role = clinicalRoles.resolveClinicalRole(user);
  const checks = [];
  const add = (key, ok, label, fix) => checks.push({ key, ok: !!ok, label, fix: ok ? null : fix });
  if (!role || role === 'readOnly') {
    add('role', false, 'Clinical role', 'The office sets your role under Admin Hub, Users, Edit User, Roles.');
    return { role: role || null, checks, ready: false };
  }
  add('role', true, `Clinical role: ${clinicalRoles.CLINICAL_ROLE_LABELS[role] || role}`);
  if (NEEDS_NPI.includes(role)) add('npi', !!String(user.npi || '').trim(), 'NPI on file', 'The office adds your NPI on your user record. Orders and signed notes need it.');
  if (role === 'provider') {
    const cred = String(user.prescriberCredential || '').toUpperCase();
    add('credential', !!cred, 'Credential (NP, MD, DO or PA)', 'The office sets your credential on your user record. Without it no prescription can be recorded.');
    if (cred === 'NP' || cred === 'PA') add('protocol', controlled.protocolOnFile(user), 'Protocol (NPA) number on file', 'The office enters your protocol number on your user record. Prescribing is refused until it is there.');
    if (cred === 'NP' || cred === 'PA') {
      const dp = user.delegatingPhysician || {};
      add('delegatingPhysician', !!(String(dp.name || '').trim() && String(dp.address || '').trim() && String(dp.phone || '').trim()),
        'Delegating physician on file', 'The office enters your delegating physician\'s name, address and phone on your user record. Order requisitions are refused until they are there.');
    }
  }
  if (OWN_CALENDAR.includes(role)) add('emrProvider', !!String(user.openEmrProviderId || '').trim(), 'Linked to your OpenEMR provider', 'The office links your OpenEMR provider on your user record. Until then your calendar cannot be read.');
  add('emrLogin', !!emr.connected, 'Your own OpenEMR sign-in connected', 'Open My Profile, Connect OpenEMR, and sign in with the OpenEMR login the office gave you.');
  if (patientCount !== null) add('patients', patientCount > 0, patientCount > 0 ? `Patients on your care team: ${patientCount}` : 'Patients on your care team', 'The office adds you to each patient\'s Care Team (client record, Care Team, Save). Booking a visit with you also adds you.');
  return { role, checks, ready: checks.every(c => c.ok) };
}

module.exports = { setupChecks };
