// ============================================================================
// auditLog.js — the durable, append-only audit log (Session 5.4)
//
// Every PHI access writes a row: who (user id, name, role), what (action,
// entity type + id, patient id), where (resource path, method), when (ISO
// timestamp), from where (hashed IP), and on whose behalf (actingFor, for a
// POA). Rows are appended through the data store's audit surface — a real
// table on Postgres, daily buckets on the dev adapters — and are NEVER
// truncated. The lab-era `activity_log` blob keeps its 500-entry cap for the
// admin UI; it is a view, the audit log is the record.
//
// Two ways a row gets written, and both are needed:
//   1. logActivity(...) — every explicit call the app already makes (EMR
//      reads/writes, consent events, escalations, logins, admin actions).
//      server.js routes those through record() as well as the old blob.
//   2. the PHI-prefix middleware — every request under a PHI prefix
//      (/api/gfc, /api/clinical, /api/caregiver, /api/scheduling,
//      /api/messaging, /api/users, /api/emr …) writes a `phi_access` row on
//      completion, whatever the handler did or forgot. Build-enforced in
//      test/audit_log.test.js: every /api route is either under a PHI prefix
//      or in the explicit NON-PHI allowlist.
//
// The request context (AsyncLocalStorage) carries the acting user, role,
// hashed IP and request id so a logActivity() call deep in a helper still
// lands with the right attribution.
// ============================================================================
'use strict';
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');

const als = new AsyncLocalStorage();
const currentContext = () => als.getStore() || null;

// Which parts of the API are PHI. A route that is not under one of these
// prefixes must be in NON_PHI_PREFIXES, or the build fails.
const PHI_PREFIXES = Object.freeze([
  '/api/gfc', '/api/clinical', '/api/caregiver', '/api/scheduling', '/api/messaging', '/api/emr',
  '/api/users', '/api/client', '/api/client-documents', '/api/client-portal', '/api/client-portals',
  '/api/service-reports', '/api/service-portal', '/api/admin', '/api/admin-hub', '/api/hubspot', '/api/projects', '/api/team-members', '/api/reporting',
  // T1 C4: the one-tap video join link. Not under /api at all, because it is a
  // link somebody taps in a text message — and it opens a live door into a
  // patient's consultation, so it is as much a PHI access as any chart read.
  '/v',
  // The video check-in with Mia (2026-12-02): the patient's page and the call
  // that checks their date of birth and opens the session.
  '/c', '/api/checkin',
  // Staff incident and near-miss reports can name a client and what happened
  // to them, so every read and write is a PHI access.
  '/api/incidents',
  // The clinic iPad's veteran sign-in: a name and phone number tied to an exam.
  '/api/veterans',
  // The website's free assessment: a family describing someone's care needs.
  '/api/assessment',
  // The website contact form: a visitor may write about someone's health.
  '/api/website',
  // The IME record analyzer: a veteran's claim file and what was read from it.
  '/api/ime',
  // Staff onboarding and credentialing. Not PATIENT data, so the collection
  // is registered phi:false — but a credentialing file carries an NPDB report, a
  // DEA registration, immunization and TB results and a home address, and who
  // opened it is exactly what a durable audit trail is for. The playbook calls
  // the gate-opening record the credentialing committee decision; this is the
  // read side of the same thing.
  '/api/onboarding',
  // Job applications and screening calls. An applicant is not a patient, but
  // an application carries a home address, answers about criminal history and
  // a resume, and who opened it belongs in the trail (owner, 2026-12-03).
  '/api/recruiting',
  // My GFC, the staff portal: a person's own employment documents, and which
  // shared Drive folders they opened. Who read what belongs in the trail.
  '/api/my',
  // Pay stubs arriving from the payroll Apps Script. Not PHI, but pay is
  // exactly what a durable record of who sent what should cover.
  '/api/payroll',
  // The partner API (2026-12-09): an outside platform reading shared patients.
  '/api/partner',
  '/api/partner-portal',
  // A facility partner's private-link page (2026-12-10): bank and W-9 details
  // go in through it, so who sent what belongs in the durable trail.
  '/api/facility-portal'
]);
// Not PHI by construction: auth handshakes (audited by their own events),
// templates/config/announcements, email unsubscribe tokens, bootstrap.
const NON_PHI_PREFIXES = Object.freeze([
  '/api/auth', '/api/bootstrap-admin', '/api/config', '/api/settings', '/api/portal-settings', '/api/templates',
  '/api/announcements', '/api/changelog', '/api/feedback', '/api/email', '/api/unsubscribe', '/api/resubscribe',
  '/api/webhook', '/api/webhooks', '/healthz',
  // The Portal Hub's area list: which screens an account may open, no PHI.
  '/api/staff',
  // The Sales Portal's scripts and links: outreach material, no client records.
  '/api/sales',
  // The Care Management Program reference (2026-12-03): program design and
  // billing rules, no patient records.
  '/api/ccm'
]);
const isPhiPath = (p) => PHI_PREFIXES.some(pre => p === pre || p.startsWith(pre + '/'));

const hashIp = (ip, salt) => (ip ? crypto.createHash('sha256').update(`${salt}:${ip}`).digest('hex') : null);
const clientIp = (req) => {
  const fwd = String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
  return fwd || (req.socket && req.socket.remoteAddress) || req.ip || '';
};
// The patient a request is about, when the route names one. Never a body
// field — a body can say anything; the URL is what the guard checked.
const patientIdFrom = (req) => {
  const p = req.params || {};
  return p.clientId || p.patientId || (req.route && /\/patients\/:id/.test(req.route.path) ? p.id : null) || null;
};

const createAuditLog = ({ store, salt, now = () => new Date() }) => {
  const record = async (entry) => {
    const ctx = currentContext() || {};
    const row = {
      id: entry.id || crypto.randomUUID(),
      timestamp: entry.timestamp || now().toISOString(),
      userId: entry.userId ?? ctx.userId ?? null,
      userName: entry.userName ?? ctx.userName ?? null,
      role: entry.role ?? (entry.details && entry.details.role) ?? ctx.role ?? null,
      action: entry.action,
      entityType: entry.entityType || null,
      entityId: entry.entityId == null ? null : String(entry.entityId),
      patientId: entry.patientId ?? (entry.details && entry.details.patientId) ?? ctx.patientId ?? null,
      actingFor: entry.actingFor ?? (entry.details && entry.details.actingFor) ?? ctx.actingFor ?? null,
      resource: entry.resource ?? (entry.details && entry.details.resource) ?? ctx.resource ?? null,
      method: entry.method ?? ctx.method ?? null,
      ipHash: entry.ipHash ?? ctx.ipHash ?? null,
      requestId: entry.requestId ?? ctx.requestId ?? null,
      details: entry.details == null ? null : entry.details
    };
    const impersonatorId = entry.impersonatorId ?? ctx.impersonatorId ?? null;
    if (impersonatorId) {
      row.impersonatorId = impersonatorId;
      row.impersonatorName = entry.impersonatorName ?? ctx.impersonatorName ?? null;
      row.details = { ...(row.details || {}), actingAsBy: impersonatorId, actingAsByName: row.impersonatorName };
    }
    await store.appendAudit(row);
    return row;
  };

  // Express middleware #1: request context for everything downstream.
  const contextMiddleware = (req, res, next) => {
    const ctx = { requestId: crypto.randomUUID(), ipHash: hashIp(clientIp(req), salt), method: req.method, resource: req.path, startedAt: Date.now() };
    res.setHeader('X-Request-Id', ctx.requestId);
    als.run(ctx, () => next());
  };
  // Called by the auth middleware once the user is known.
  const bindUser = (user, session) => {
    const ctx = currentContext();
    if (!ctx || !user) return;
    ctx.userId = user.id; ctx.userName = user.name || user.email || null; ctx.role = user.role || null;
    ctx.sessionId = session ? session.id : null;
    if (user.role === 'family' && user.familyIsPoa && user.familyOfClientId) ctx.actingFor = user.familyOfClientId;
    // "View as" (impersonation.js): every row says who was really at the keyboard.
    if (session && session.impersonatorId) { ctx.impersonatorId = session.impersonatorId; ctx.impersonatorName = session.impersonatorName || null; }
  };
  // Express middleware #2: every completed request under a PHI prefix is a
  // row. Written on 'finish' so the status is known; a refused request (401,
  // 403) is recorded too — an attempt is part of the trail.
  const phiAccessMiddleware = (req, res, next) => {
    if (!isPhiPath(req.path)) return next();
    const ctx = currentContext();
    res.on('finish', () => {
      const user = req.user || null;
      Promise.resolve(record({
        action: 'phi_access', entityType: 'route', entityId: `${req.method} ${req.baseUrl || ''}${req.route ? req.route.path : req.path}`,
        userId: user ? user.id : null, userName: user ? (user.name || user.email) : null, role: user ? user.role : null,
        patientId: patientIdFrom(req), resource: `${req.baseUrl || ''}${req.path}`, method: req.method,
        actingFor: user && user.role === 'family' && user.familyIsPoa ? user.familyOfClientId : null,
        impersonatorId: (req.session && req.session.impersonatorId) || null,
        impersonatorName: (req.session && req.session.impersonatorName) || null,
        details: { status: res.statusCode, durationMs: ctx ? Date.now() - ctx.startedAt : null, sessionId: (req.session && req.session.id) || null }
      })).catch(err => console.error('audit_log write failed:', err.message));
    });
    next();
  };

  return { record, contextMiddleware, phiAccessMiddleware, bindUser, currentContext, isPhiPath, PHI_PREFIXES, NON_PHI_PREFIXES, read: (q) => store.readAudit(q), count: () => store.countAudit() };
};

module.exports = { createAuditLog, currentContext, isPhiPath, PHI_PREFIXES, NON_PHI_PREFIXES, hashIp, _internal: { patientIdFrom, clientIp, als } };
