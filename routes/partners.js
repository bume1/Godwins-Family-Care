// ============================================================================
// PARTNER API routes (2026-12-09). The rules are in partnerApi.js.
// ============================================================================
// For the partner (API key, never a browser), HL7 FHIR R4, application/fhir+json:
//   GET  /api/partner/fhir/R4/metadata                    CapabilityStatement (no key, no PHI)
//   GET  /api/partner/fhir/R4/Patient[?_id=]              searchset Bundle of the shared patients
//   GET  /api/partner/fhir/R4/Patient/:id                 one shared Patient
//   GET  /api/partner/fhir/R4/Patient/:id/$everything     Bundle of everything for one patient
//   GET  /api/partner/fhir/R4/:type?patient=:id           Coverage, Condition, MedicationStatement,
//                                                         AllergyIntolerance, Observation, Encounter,
//                                                         Appointment (no patient = all shared patients)
// For a partner's own sign-in (role 'partner', the /partner page):
//   GET  /api/partner-portal/patients             the same list the API returns
//   GET  /api/partner-portal/patients/:patientId  the same record the API returns
// For the Super Admin (Care Management Program > KaiCare access):
//   GET    /api/admin/partners                               keys, test lock, who is shared
//   POST   /api/admin/partners/:partnerId/key                issue or replace the key (shown once)
//   DELETE /api/admin/partners/:partnerId/key                revoke the key
//   PUT    /api/admin/partners/:partnerId/settings           { testOnly }
//   PUT    /api/admin/partners/:partnerId/patients/:clientId { shared }
//   POST   /api/admin/partners/:partnerId/logins             { name, email } add a login
//   POST   /api/admin/partners/:partnerId/logins/:userId/active { active } turn it off or on
//   GET    /api/admin/partners/:partnerId/activity           what they read, and when
//
// Both prefixes are PHI prefixes, so every call lands in the durable audit log.
// A patient who is not shared answers 404, exactly like one that does not
// exist: a partner must not learn who else GFC serves.
// ============================================================================

'use strict';

const express = require('express');
const papi = require('../partnerApi');
const fhir = require('../partnerFhir');

const KEYS = 'partner_api_keys';
const SHARING = 'partner_patient_sharing';
const SETTINGS = 'partner_settings';
const RATE_PER_MINUTE = 120;

module.exports = function partnerRoutes(deps) {
  const { db, getUsers, authenticateToken, logActivity, audit, patientPublish, practiceToday,
    hashPassword, sendWelcomeEmail, revokeSessions, invalidateUsersCache, newId } = deps;
  const router = express.Router();
  const rows = async (k) => (await db.get(k)) || [];
  const settingsFor = async (partnerId) => ((await db.get(SETTINGS)) || {})[partnerId] || { testOnly: true };
  const isSuperAdmin = (u) => !!u && u.role === 'admin';
  const requireSuperAdmin = (req, res, next) => (isSuperAdmin(req.user) ? next()
    : res.status(403).json({ error: 'Only the Super Admin manages partner sharing.', code: 'SUPER_ADMIN_ONLY' }));

  // ---- Partner side --------------------------------------------------------
  const sendFhir = (res, status, body) => res.status(status).type('application/fhir+json').send(JSON.stringify(body));
  const hits = new Map();
  const requirePartnerKey = async (req, res, next) => {
    try {
      const found = papi.resolveKey(papi.keyFromRequest(req), await rows(KEYS));
      if (!found || !found.partner) return sendFhir(res.set('WWW-Authenticate', 'Bearer'), 401, fhir.operationOutcome('login', 'A valid API key is required.'));
      const minute = Math.floor(Date.now() / 60000);
      const slot = hits.get(found.partner.id);
      const count = slot && slot.minute === minute ? slot.count + 1 : 1;
      hits.set(found.partner.id, { minute, count });
      if (count > RATE_PER_MINUTE) return sendFhir(res, 429, fhir.operationOutcome('throttled', 'Too many requests. Try again in a minute.'));
      req.partner = found.partner;
      if (audit) audit.bindUser({ id: `partner:${found.partner.id}`, name: `${found.partner.name} (partner API)`, role: 'partner' }, null);
      next();
    } catch (e) {
      console.error('Partner key check failed:', e.message);
      sendFhir(res, 500, fhir.operationOutcome('exception', 'Server error'));
    }
  };
  const logRead = (req, action, clientId) => logActivity(`partner:${req.partner.id}`, `${req.partner.name} (partner API)`, action, 'client', clientId || null,
    { partnerId: req.partner.id, patientId: clientId || null, resource: req.path });

  // One list and one record, read by the API key and by a partner login, so
  // the two can never show different patients or different fields.
  const listFor = async (partnerId) => {
    const share = await rows(SHARING);
    const ids = new Set(papi.sharedClientIds(share, partnerId));
    const users = await getUsers();
    return users.filter(u => u && u.role === 'client' && ids.has(u.id) && u.accountStatus !== 'inactive')
      .map(c => papi.buildPartnerListEntry(c, share.find(r => r.partnerId === partnerId && r.clientId === c.id)));
  };
  const recordFor = async (partnerId, id) => {
    const share = await rows(SHARING);
    const client = (await getUsers()).find(u => u && u.id === id && u.role === 'client' && u.accountStatus !== 'inactive');
    if (!client || !papi.isShared(share, partnerId, id)) return null;
    const [charts, records, atts, visits, appts] = await Promise.all([
      rows('patient_published_chart'), rows('encounter_billing'), rows('encounter_attestations'),
      rows('patient_published_visits'), rows('patient_published_appointments')
    ]);
    return papi.buildPartnerRecord({
      client,
      publishedChart: charts.find(r => r && r.clientId === id) || null,
      appHeld: patientPublish.appHeldHealth(client),
      encounterRecords: records, attestations: atts, publishedVisits: visits, publishedAppointments: appts,
      today: practiceToday()
    });
  };

  const FHIR_BASE = '/api/partner/fhir/R4';
  const baseUrl = (req) => {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    return `${proto}://${req.get('host')}${FHIR_BASE}`;
  };
  const notFound = (res) => sendFhir(res, 404, fhir.operationOutcome('not-found', 'Resource not found.'));
  const fhirError = (res, label, e) => {
    console.error(`Partner FHIR ${label} error:`, e.message);
    sendFhir(res, 500, fhir.operationOutcome('exception', 'Server error'));
  };
  // A patient reference may be "abc" or "Patient/abc".
  const patientParam = (v) => String(v || '').replace(/^Patient\//, '').trim();
  // Resources for the given shared patients (all shared when ids is null).
  const resourcesForPatients = async (partnerId, ids) => {
    const list = ids || (await listFor(partnerId)).map(p => p.patientId);
    const out = [];
    for (const id of list) {
      const record = await recordFor(partnerId, id);
      if (record) out.push(fhir.resourcesFor(record));
    }
    return out;
  };

  router.get('/api/partner/fhir/R4/metadata', (req, res) => {
    sendFhir(res, 200, fhir.capabilityStatement(baseUrl(req), new Date().toISOString().slice(0, 10)));
  });

  router.get('/api/partner/fhir/R4/Patient', requirePartnerKey, async (req, res) => {
    try {
      const only = req.query._id ? [patientParam(req.query._id)] : null;
      const sets = await resourcesForPatients(req.partner.id, only);
      await logRead(req, 'partner_patient_list_read', only ? only[0] : null);
      sendFhir(res, 200, fhir.searchBundle(baseUrl(req), sets.map(s => s.Patient[0])));
    } catch (e) { fhirError(res, 'Patient search', e); }
  });

  router.get('/api/partner/fhir/R4/Patient/:id', requirePartnerKey, async (req, res) => {
    try {
      const id = String(req.params.id || '');
      const record = await recordFor(req.partner.id, id);
      if (!record) return notFound(res);
      await logRead(req, 'partner_patient_record_read', id);
      sendFhir(res, 200, fhir.toPatient(record));
    } catch (e) { fhirError(res, 'Patient read', e); }
  });

  router.get('/api/partner/fhir/R4/Patient/:id/:op', requirePartnerKey, async (req, res) => {
    try {
      if (req.params.op !== '$everything') return notFound(res);
      const id = String(req.params.id || '');
      const record = await recordFor(req.partner.id, id);
      if (!record) return notFound(res);
      await logRead(req, 'partner_patient_record_read', id);
      const all = fhir.resourcesFor(record);
      sendFhir(res, 200, fhir.searchBundle(baseUrl(req), Object.values(all).flat()));
    } catch (e) { fhirError(res, 'Patient $everything', e); }
  });

  router.get('/api/partner/fhir/R4/:type', requirePartnerKey, async (req, res) => {
    try {
      const type = String(req.params.type || '');
      if (!fhir.SEARCH_TYPES.includes(type)) return notFound(res);
      const pid = req.query.patient ? patientParam(req.query.patient) : null;
      if (pid && !(await recordFor(req.partner.id, pid))) {
        // An unshared patient looks exactly like one with no data.
        return sendFhir(res, 200, fhir.searchBundle(baseUrl(req), []));
      }
      const sets = await resourcesForPatients(req.partner.id, pid ? [pid] : null);
      await logRead(req, pid ? 'partner_patient_record_read' : 'partner_patient_list_read', pid);
      sendFhir(res, 200, fhir.searchBundle(baseUrl(req), sets.flatMap(s => s[type] || [])));
    } catch (e) { fhirError(res, `${req.params.type} search`, e); }
  });

  // ---- A partner's own sign-in ---------------------------------------------
  // authenticateToken already refused every other route for this account.
  const requirePartnerLogin = (req, res, next) => (papi.isPartnerLogin(req.user) && req.user.accountStatus !== 'inactive'
    ? next() : res.status(403).json({ error: 'This page is for partner logins.', code: 'PARTNER_LOGIN_ONLY' }));
  const logLoginRead = (req, action, clientId) => logActivity(req.user.id, req.user.name || req.user.email, action, 'client', clientId || null,
    { partnerId: req.user.partnerId, patientId: clientId || null, via: 'login', resource: req.path });

  router.get('/api/partner-portal/patients', authenticateToken, requirePartnerLogin, async (req, res) => {
    try {
      const list = await listFor(req.user.partnerId);
      await logLoginRead(req, 'partner_patient_list_read', null);
      res.json({ partner: papi.partnerById(req.user.partnerId).name, count: list.length, patients: list });
    } catch (e) { console.error('Partner portal list error:', e.message); res.status(500).json({ error: 'Server error' }); }
  });

  router.get('/api/partner-portal/patients/:patientId', authenticateToken, requirePartnerLogin, async (req, res) => {
    try {
      const id = String(req.params.patientId || '');
      const record = await recordFor(req.user.partnerId, id);
      if (!record) return res.status(404).json({ error: 'Patient not found', code: 'PATIENT_NOT_FOUND' });
      await logLoginRead(req, 'partner_patient_record_read', id);
      res.json({ generatedAt: new Date().toISOString(), patient: record });
    } catch (e) { console.error('Partner portal record error:', e.message); res.status(500).json({ error: 'Server error' }); }
  });

  // ---- Super Admin side ----------------------------------------------------
  const adminView = async () => {
    const [keys, share, allSettings, users] = await Promise.all([rows(KEYS), rows(SHARING), db.get(SETTINGS), getUsers()]);
    const byId = new Map(users.map(u => [u.id, u]));
    return papi.PARTNERS.map(p => {
      const live = keys.find(k => k.partnerId === p.id && !k.revokedAt) || null;
      return {
        id: p.id, name: p.name,
        testOnly: ((allSettings || {})[p.id] || { testOnly: true }).testOnly !== false,
        key: live ? { last4: live.last4, createdAt: live.createdAt, createdByName: live.createdByName } : null,
        logins: users.filter(u => u && u.role === papi.PARTNER_LOGIN_ROLE && u.partnerId === p.id)
          .map(u => ({ userId: u.id, name: u.name, email: u.email, active: u.accountStatus !== 'inactive', createdAt: u.createdAt || null,
            mfaEnrolled: !!(u.mfa && u.mfa.enrolledAt) })),
        patients: share.filter(r => r.partnerId === p.id && r.shared && byId.has(r.clientId)).map(r => {
          const c = byId.get(r.clientId);
          return { clientId: r.clientId, name: c.name, dob: c.dob || (c.intake || {}).dob || null, isTest: papi.isTestPatient(c), sharedAt: r.at, sharedByName: r.byName };
        })
      };
    });
  };
  const partnerOr404 = (req, res) => {
    const p = papi.partnerById(req.params.partnerId);
    if (!p) res.status(404).json({ error: 'Unknown partner', code: 'PARTNER_UNKNOWN' });
    return p;
  };
  const actorName = (u) => u.name || u.email;

  router.get('/api/admin/partners', authenticateToken, requireSuperAdmin, async (req, res) => {
    try { res.json({ partners: await adminView() }); } catch (e) { console.error(e.message); res.status(500).json({ error: 'Server error' }); }
  });

  router.post('/api/admin/partners/:partnerId/key', authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
      const p = partnerOr404(req, res); if (!p) return;
      const key = papi.generateKey(p.id);
      const at = new Date().toISOString();
      const keys = (await rows(KEYS)).map(k => (k.partnerId === p.id && !k.revokedAt ? { ...k, revokedAt: at, revokedById: req.user.id, revokedByName: actorName(req.user), revokedReason: 'replaced' } : k));
      keys.push({ partnerId: p.id, keyHash: papi.hashKey(key), last4: key.slice(-4), createdAt: at, createdById: req.user.id, createdByName: actorName(req.user), revokedAt: null });
      await db.set(KEYS, keys);
      await logActivity(req.user.id, actorName(req.user), 'partner_key_issued', 'partner', p.id, { partnerId: p.id, last4: key.slice(-4) });
      res.json({ key, shownOnce: true, partners: await adminView() });
    } catch (e) { console.error(e.message); res.status(500).json({ error: 'Server error' }); }
  });

  router.delete('/api/admin/partners/:partnerId/key', authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
      const p = partnerOr404(req, res); if (!p) return;
      const at = new Date().toISOString();
      let n = 0;
      const keys = (await rows(KEYS)).map(k => { if (k.partnerId === p.id && !k.revokedAt) { n++; return { ...k, revokedAt: at, revokedById: req.user.id, revokedByName: actorName(req.user), revokedReason: 'revoked' }; } return k; });
      await db.set(KEYS, keys);
      if (n) await logActivity(req.user.id, actorName(req.user), 'partner_key_revoked', 'partner', p.id, { partnerId: p.id });
      res.json({ revoked: n, partners: await adminView() });
    } catch (e) { console.error(e.message); res.status(500).json({ error: 'Server error' }); }
  });

  router.put('/api/admin/partners/:partnerId/settings', authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
      const p = partnerOr404(req, res); if (!p) return;
      if (typeof (req.body || {}).testOnly !== 'boolean') return res.status(400).json({ error: 'testOnly must be true or false', code: 'BAD_SETTING' });
      const all = (await db.get(SETTINGS)) || {};
      const prev = all[p.id] || { testOnly: true };
      all[p.id] = { ...prev, testOnly: req.body.testOnly, updatedAt: new Date().toISOString(), updatedById: req.user.id, updatedByName: actorName(req.user) };
      await db.set(SETTINGS, all);
      await logActivity(req.user.id, actorName(req.user), req.body.testOnly ? 'partner_test_lock_on' : 'partner_test_lock_lifted', 'partner', p.id, { partnerId: p.id });
      res.json({ partners: await adminView() });
    } catch (e) { console.error(e.message); res.status(500).json({ error: 'Server error' }); }
  });

  router.put('/api/admin/partners/:partnerId/patients/:clientId', authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
      const p = partnerOr404(req, res); if (!p) return;
      if (typeof (req.body || {}).shared !== 'boolean') return res.status(400).json({ error: 'shared must be true or false', code: 'BAD_SETTING' });
      const share = await rows(SHARING);
      const client = (await getUsers()).find(u => u && u.id === req.params.clientId);
      const out = papi.applyShare({ rows: share, partnerId: p.id, client, shared: req.body.shared, actor: req.user, settings: await settingsFor(p.id) });
      if (out.error) return res.status(out.code === 'CLIENT_NOT_FOUND' ? 404 : 409).json({ error: out.error, code: out.code });
      const i = share.findIndex(r => r.partnerId === p.id && r.clientId === client.id);
      if (i === -1) share.push(out.row); else share[i] = out.row;
      await db.set(SHARING, share);
      if (out.changed) await logActivity(req.user.id, actorName(req.user), req.body.shared ? 'partner_patient_shared' : 'partner_patient_unshared', 'client', client.id, { partnerId: p.id, patientId: client.id });
      res.json({ partners: await adminView() });
    } catch (e) { console.error(e.message); res.status(500).json({ error: 'Server error' }); }
  });

  // ---- Partner logins (Super Admin) ----------------------------------------
  const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  router.post('/api/admin/partners/:partnerId/logins', authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
      const p = partnerOr404(req, res); if (!p) return;
      const name = String((req.body || {}).name || '').trim().slice(0, 120);
      const email = String((req.body || {}).email || '').trim().toLowerCase();
      if (!name) return res.status(400).json({ error: 'Enter their name.', code: 'NAME_REQUIRED' });
      if (!EMAIL_SHAPE.test(email)) return res.status(400).json({ error: 'Enter a valid email address.', code: 'EMAIL_INVALID' });
      const users = await getUsers();
      if (users.some(u => u && String(u.email || '').toLowerCase() === email)) {
        return res.status(409).json({ error: 'An account with that email already exists.', code: 'EMAIL_IN_USE' });
      }
      const temp = `Temp${require('crypto').randomBytes(6).toString('hex')}!`;
      const user = {
        id: newId(), name, email, password: await hashPassword(temp),
        role: papi.PARTNER_LOGIN_ROLE, partnerId: p.id, accountStatus: 'active',
        requirePasswordChange: true, createdAt: new Date().toISOString(),
        createdById: req.user.id, createdByName: actorName(req.user)
      };
      users.push(user);
      await db.set('users', users);
      if (invalidateUsersCache) invalidateUsersCache();
      await logActivity(req.user.id, actorName(req.user), 'partner_login_created', 'user', user.id, { partnerId: p.id });
      const sent = sendWelcomeEmail ? await sendWelcomeEmail(user, temp) : { success: false };
      res.json({ welcomeEmail: sent && sent.success ? 'sent' : 'failed', partners: await adminView() });
    } catch (e) { console.error('Partner login create failed:', e.message); res.status(500).json({ error: 'Server error' }); }
  });

  router.post('/api/admin/partners/:partnerId/logins/:userId/active', authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
      const p = partnerOr404(req, res); if (!p) return;
      if (typeof (req.body || {}).active !== 'boolean') return res.status(400).json({ error: 'active must be true or false', code: 'BAD_SETTING' });
      const users = await getUsers();
      const i = users.findIndex(u => u && u.id === req.params.userId && u.role === papi.PARTNER_LOGIN_ROLE && u.partnerId === p.id);
      if (i === -1) return res.status(404).json({ error: 'That login was not found.', code: 'PARTNER_LOGIN_NOT_FOUND' });
      users[i] = { ...users[i], accountStatus: req.body.active ? 'active' : 'inactive' };
      await db.set('users', users);
      if (invalidateUsersCache) invalidateUsersCache();
      if (!req.body.active && revokeSessions) await revokeSessions(users[i].id, 'partner_login_turned_off');
      await logActivity(req.user.id, actorName(req.user), req.body.active ? 'partner_login_turned_on' : 'partner_login_turned_off', 'user', users[i].id, { partnerId: p.id });
      res.json({ partners: await adminView() });
    } catch (e) { console.error('Partner login update failed:', e.message); res.status(500).json({ error: 'Server error' }); }
  });

  // What the partner read, by key or by login, newest first. Names only, never
  // a record's contents.
  router.get('/api/admin/partners/:partnerId/activity', authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
      const p = partnerOr404(req, res); if (!p) return;
      const users = await getUsers();
      const byId = new Map(users.map(u => [u.id, u]));
      const log = (await db.get('activity_log')) || [];
      const items = log.filter(a => a && String(a.action || '').startsWith('partner_') && a.details && a.details.partnerId === p.id)
        .slice(0, 200)
        .map(a => {
          const pid = a.details.patientId || (a.entityType === 'client' ? a.entityId : null);
          return { at: a.timestamp, action: a.action, by: a.userName, via: a.details.via || (String(a.userId).startsWith('partner:') ? 'api' : 'staff'),
            patientName: pid && byId.get(pid) ? byId.get(pid).name : null, resource: a.details.resource || null };
        });
      res.json({ partner: p.id, items });
    } catch (e) { console.error('Partner activity read failed:', e.message); res.status(500).json({ error: 'Server error' }); }
  });

  return router;
};
module.exports.COLLECTIONS = Object.freeze([KEYS, SHARING, SETTINGS]);
