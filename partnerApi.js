// ============================================================================
// PARTNER API: read-only patient data for an outside platform (2026-12-09)
// ============================================================================
// Owner decision (Dec 9 2026): KaiCare (care management platform, BAA signed
// 10/12/2026) gets NO OpenEMR login. OpenEMR can limit a login by kind of data
// but not by patient, so an OpenEMR account would see every chart. Instead the
// app serves a read-only API that returns ONLY the patients an admin has
// switched on for that partner.
//
// Rules this module holds, and routes/partners.js enforces:
//   1. Off by default. A patient reaches a partner only after an admin turns
//      sharing on for that patient, and the turn-on is recorded (who, when).
//   2. Test lock. While a partner is in test mode, only "TEST " patients can
//      be switched on. Lifting the lock is a separate, recorded admin action.
//   3. One key per partner, shown once. Only its SHA-256 is stored; rotating
//      replaces it and revoking ends it.
//   4. Minimum necessary. The record carries what a care management program
//      needs (identity, coverage, diagnoses, problems, medications, allergies,
//      vitals, visit dates, upcoming visits). Never notes, documents, SSN
//      digits, rates or internal ids from OpenEMR.
//   5. It reads only what the app already holds. Nothing here calls OpenEMR:
//      the app has no system login to OpenEMR, by design (Session 5.2).
// ============================================================================

'use strict';

const crypto = require('crypto');

// The partners the app knows. A partner not on this list does not exist.
const PARTNERS = Object.freeze([
  { id: 'kaicare', name: 'KaiCare' }
]);
const partnerById = (id) => PARTNERS.find(p => p.id === String(id || '')) || null;

const KEY_PREFIX = 'gfcp_';
const KEY_SHAPE = /^gfcp_[a-z0-9]+_[A-Za-z0-9_-]{40,}$/;
const generateKey = (partnerId) => `${KEY_PREFIX}${partnerId}_${crypto.randomBytes(32).toString('base64url')}`;
const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');
// Constant-time compare of two hex hashes.
const sameHash = (a, b) => {
  const x = Buffer.from(String(a || ''), 'hex');
  const y = Buffer.from(String(b || ''), 'hex');
  return x.length === 32 && y.length === 32 && crypto.timingSafeEqual(x, y);
};
// "Authorization: Bearer <key>" or "X-API-Key: <key>".
const keyFromRequest = (req) => {
  const h = (req && req.headers) || {};
  const auth = String(h.authorization || '');
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  const key = m ? m[1] : String(h['x-api-key'] || '').trim();
  return KEY_SHAPE.test(key) ? key : null;
};
// Which partner a key belongs to: the live key row whose hash matches.
const resolveKey = (key, keyRows) => {
  if (!key) return null;
  const h = hashKey(key);
  const row = (keyRows || []).find(r => r && !r.revokedAt && sameHash(r.keyHash, h));
  return row ? { partner: partnerById(row.partnerId), row } : null;
};

const isTestPatient = (client) => /^TEST\s/.test(String((client && client.name) || '').trim());

// Sharing rows: { partnerId, clientId, shared, at, byId, byName, history[] }.
const isShared = (rows, partnerId, clientId) =>
  !!(rows || []).find(r => r && r.partnerId === partnerId && r.clientId === clientId && r.shared);
const sharedClientIds = (rows, partnerId) =>
  (rows || []).filter(r => r && r.partnerId === partnerId && r.shared).map(r => r.clientId);

// Turning a patient on or off. Returns { row } or { error, code }.
const applyShare = ({ rows, partnerId, client, shared, actor, settings, at }) => {
  if (!partnerById(partnerId)) return { error: 'Unknown partner', code: 'PARTNER_UNKNOWN' };
  if (!client || client.role !== 'client') return { error: 'Client not found', code: 'CLIENT_NOT_FOUND' };
  const testOnly = !settings || settings.testOnly !== false;
  if (shared && testOnly && !isTestPatient(client)) {
    return { error: 'This partner is limited to TEST patients. Lift the test lock before sharing a real patient.', code: 'PARTNER_TEST_ONLY' };
  }
  const when = at || new Date().toISOString();
  const by = { byId: actor ? actor.id : null, byName: actor ? (actor.name || actor.email || null) : null };
  const existing = (rows || []).find(r => r && r.partnerId === partnerId && r.clientId === client.id);
  const row = existing
    ? { ...existing, history: [...(existing.history || []), { shared: existing.shared, at: existing.at, byId: existing.byId, byName: existing.byName }] }
    : { partnerId, clientId: client.id, history: [] };
  Object.assign(row, { shared: !!shared, at: when, ...by });
  return { row, changed: !existing || !!existing.shared !== !!shared };
};

// ---- The record a partner receives ---------------------------------------
const clean = (v, max = 200) => {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
};
const splitName = (name) => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { first: null, last: null };
  return { first: parts[0], last: parts.length > 1 ? parts.slice(1).join(' ') : null };
};
const coverageFrom = (client) => {
  const intake = client.intake || {};
  const p = client.payer || {};
  const med = { ...(p.medicare || {}), ...(intake.medicare || {}) };
  const mcd = { ...(p.medicaid || {}), ...(intake.medicaid || {}) };
  const com = { ...(p.commercial || {}), ...(intake.commercial || {}) };
  const out = [];
  if (med.id || med.advMemberId || med.advantagePlan) {
    out.push({
      kind: med.advantagePlan || med.type === 'advantage' ? 'medicare_advantage' : 'medicare',
      rank: clean(med.rank, 20), mbi: clean(med.id, 20), planName: clean(med.advantagePlan),
      memberId: clean(med.advMemberId, 40), groupNumber: clean(med.advGroupNum, 40), partD: clean(med.partD)
    });
  }
  if (mcd.memberId || mcd.plan) out.push({ kind: 'medicaid', rank: clean(mcd.rank, 20), memberId: clean(mcd.memberId, 40), planName: clean(mcd.plan) });
  if (com.carrier || com.memberId) {
    out.push({ kind: 'commercial', rank: clean(com.rank, 20), carrier: clean(com.carrier), planName: clean(com.planName), memberId: clean(com.memberId, 40), groupNumber: clean(com.groupNum, 40) });
  }
  return out;
};
// Coded diagnoses from SIGNED visits, newest first, one row per code.
const diagnosesFrom = ({ client, encounterRecords, attestations }) => {
  const signed = new Set((attestations || []).filter(a => a && a.signedAt).map(a => String(a.encounterUuid)));
  const recs = (encounterRecords || [])
    .filter(r => r && r.clientId === client.id && signed.has(String(r.encounterUuid)) && r.noteStatus !== 'voided' && !r.deletedAt)
    .sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')));
  const byCode = new Map();
  for (const r of recs) {
    for (const d of r.diagnoses || []) {
      if (!d || !d.code || byCode.has(d.code)) continue;
      byCode.set(d.code, { code: d.code, system: 'ICD-10-CM', description: clean(d.description, 250), lastCodedOn: String(r.date || r.createdAt || '').slice(0, 10) || null });
    }
  }
  return [...byCode.values()];
};
const visitsFrom = ({ client, publishedVisits }) => (publishedVisits || [])
  .filter(v => v && v.clientId === client.id && v.visit)
  .map(v => ({ date: clean(v.visit.date, 30), clinician: clean(v.visit.provider, 120), reason: clean(v.visit.reason, 250), status: clean(v.visit.status, 30) }))
  .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
const upcomingFrom = ({ client, publishedAppointments, today }) => {
  const row = (publishedAppointments || []).find(r => r && r.clientId === client.id);
  return ((row && row.appointments) || [])
    .filter(a => a && String(a.date || '') >= String(today || ''))
    .map(a => ({ date: clean(a.date, 30), startTime: clean(a.startTime, 20), title: clean(a.title, 80), clinician: clean(a.provider, 120), location: clean(a.location, 80) }));
};
const listRows = (section, fallback, mapRow) => {
  if (Array.isArray(section)) return { source: 'chart', rows: section.map(mapRow) };
  if (fallback && Array.isArray(fallback.rows)) return { source: fallback.source || 'reported', rows: fallback.rows.map(mapRow) };
  return { source: null, rows: [] };
};

// The whole record. `appHeld` is patientPublish.appHeldHealth(client).
const buildPartnerRecord = ({ client, publishedChart, appHeld, encounterRecords, attestations, publishedVisits, publishedAppointments, today }) => {
  const intake = client.intake || {};
  const addr = client.address || intake.address || {};
  const team = intake.medicalTeam || {};
  const name = splitName(client.name);
  const chart = publishedChart || {};
  const held = appHeld || {};
  return {
    patientId: client.id,
    name: { full: clean(client.name), first: name.first, last: name.last },
    dateOfBirth: clean(client.dob || intake.dob, 10),
    sex: clean(client.gender || intake.gender, 30),
    phone: clean(client.phone || intake.phone, 30),
    email: clean(client.email, 120),
    preferredLanguage: clean(intake.primaryLanguage || intake.language, 60),
    address: { line1: clean(addr.line1), line2: clean(addr.line2), city: clean(addr.city, 80), state: clean(addr.state, 20), zip: clean(addr.zip, 10) },
    serviceLine: clean(client.serviceLine, 20),
    enrollmentStatus: clean(client.enrollmentStatus, 40),
    primaryCareProvider: { name: clean(team.pcpName), practice: clean(team.pcpPractice), phone: clean(team.pcpPhone, 30) },
    preferredPharmacy: { name: clean(team.preferredPharmacy), phone: clean(team.pharmacyPhone, 30) },
    coverage: coverageFrom(client),
    diagnoses: diagnosesFrom({ client, encounterRecords, attestations }),
    problems: listRows(chart.problems, held.problems, p => ({ name: clean(p.name || p.title), status: clean(p.status, 30), since: clean(p.since || p.onset, 30) })),
    medications: listRows(chart.medications, held.medications, m => ({ name: clean(m.name), instructions: clean(m.instructions, 250), status: clean(m.status, 30), since: clean(m.since, 30) })),
    allergies: listRows(chart.allergies, held.allergies, a => ({ name: clean(a.name || a.title), severity: clean(a.severity, 40), status: clean(a.status, 30) })),
    vitals: chart.vitals || null,
    chartPublishedAt: chart.publishedAt || null,
    visits: visitsFrom({ client, publishedVisits }),
    upcomingVisits: upcomingFrom({ client, publishedAppointments, today })
  };
};
// The list entry: enough to match a patient, nothing clinical.
const buildPartnerListEntry = (client, shareRow) => ({
  patientId: client.id,
  name: clean(client.name),
  dateOfBirth: clean(client.dob || (client.intake || {}).dob, 10),
  sharedSince: shareRow ? shareRow.at : null
});

// Fields that must never appear in anything sent to a partner. The test walks
// every key of a built record against this list.
const NEVER_SENT = Object.freeze(['ssnLast4', 'ssn', 'subjective', 'objective', 'assessment', 'plan', 'note', 'notes',
  'openEmrPatientId', 'openEmrFacilityId', 'rateAgreement', 'hourlyRate', 'driveFileId', 'password', 'passwordHash', 'signature', 'ipHash']);

// ---- Partner logins (2026-12-09) -----------------------------------------
// A partner's own people can sign in to see exactly what the API returns for
// the patients shared with that partner, and nothing else. The account has
// role 'partner' and names its partner; it reaches ONLY the routes below. An
// allow-list, so a route added later is closed to partners until named here.
const PARTNER_LOGIN_ROLE = 'partner';
const isPartnerLogin = (u) => !!u && u.role === PARTNER_LOGIN_ROLE && !!partnerById(u.partnerId);
const PARTNER_LOGIN_ROUTES = Object.freeze([
  ['GET', /^\/api\/partner-portal\/patients(\/[^/]+)?$/],
  ['GET', /^\/api\/auth\/heartbeat$/],
  ['GET', /^\/api\/auth\/mfa\/status$/],
  ['GET', /^\/api\/auth\/sessions$/],
  ['GET', /^\/api\/staff\/hub$/],
  ['POST', /^\/api\/auth\/logout$/],
  ['POST', /^\/api\/auth\/change-password$/],
  ['POST', /^\/api\/auth\/mfa\/recovery-codes\/regenerate$/]
]);
const partnerLoginAllows = (method, path) => {
  const m = String(method || '').toUpperCase();
  const p = String(path || '').split('?')[0].replace(/\/+$/, '');
  return PARTNER_LOGIN_ROUTES.some(([rm, re]) => rm === m && re.test(p));
};
const PARTNER_LOGIN_REFUSED = Object.freeze({
  error: 'A partner login can only view the patients shared with your organization.',
  code: 'PARTNER_LOGIN_SCOPE'
});

module.exports = {
  PARTNERS, partnerById, KEY_PREFIX, generateKey, hashKey, keyFromRequest, resolveKey,
  isTestPatient, isShared, sharedClientIds, applyShare,
  buildPartnerRecord, buildPartnerListEntry, NEVER_SENT,
  PARTNER_LOGIN_ROLE, isPartnerLogin, partnerLoginAllows, PARTNER_LOGIN_ROUTES, PARTNER_LOGIN_REFUSED,
  _internal: { coverageFrom, diagnosesFrom, visitsFrom, upcomingFrom, sameHash }
};
