// ============================================================================
// MIA DESK routes — staff requests to Dr. Ume and the office (2026-12-02)
// ============================================================================
// The rules are in miaDesk.js. This file stores, gates and tells people.
//
//   GET  /api/my/desk                 the asker's own requests; the admin
//                                     team also gets the whole queue
//   POST /api/my/desk                 send a request
//   POST /api/my/desk/:id/reply       answer, reply, or change the status
//   POST /api/my/desk/mia/session     a single-use Nuance session token, so
//                                     the page can open a video call with Mia
//   GET  /api/my/desk/mia/knowledge   Mia's look-up: passages from GFC's
//                                     approved documents (?q=), and for a
//                                     Super Admin which documents she reads
//   GET/POST /api/my/desk/mia/memory  what Mia remembers about this staff
//                                     member (kept in the app, never Nuance)
//   PUT  /api/my/desk/mia/connection  Super Admin: save (or remove) the Nuance
//                                     API key, checked with Nuance first and
//                                     stored encrypted, like the Apploye key
//
// Under /api/my, so every read and write is in the PHI audit trail: a request
// may name a patient.
// ============================================================================

'use strict';

const express = require('express');
const accountTypes = require('../accountTypes');
const desk = require('../miaDesk');
const quoSms = require('../quoSms');
const practiceTime = require('../public/gfc-time');
const crypto = require('crypto');
const pc = require('../payrollCrypto');
const mk = require('../miaKnowledge');

const STORE = 'mia_desk_requests';
const DIGESTS = 'mia_desk_digests';
const SETTINGS = 'mia_desk_settings';
const KEY_SHAPE = /^nk_[A-Za-z0-9_-]{20,200}$/;
const STAFF_TYPES = Object.freeze(['admin', 'manager', 'coordinator', 'billing', 'provider', 'rn', 'lcsw', 'lmsw', 'caregiver', 'liaison']);

module.exports = function createMiaDeskRoutes(deps) {
  const { db, authenticateToken, uuidv4, logActivity, getUsers, getAppBaseUrl } = deps;
  // Read lazily: both are built further down server.js.
  const notify = () => (typeof deps.notify === 'function' ? deps.notify() : deps.notify) || null;
  const sms = () => (typeof deps.sms === 'function' ? deps.sms() : deps.sms) || null;
  const env = deps.env || process.env;
  const doFetch = deps.fetchImpl || ((...a) => fetch(...a));
  // The key saved in the app (encrypted) wins; NUANCE_API_KEY on the server is
  // the fallback. Either one switches Mia on.
  const settings = async () => ((await db.get(SETTINGS)) || {});
  async function miaKeySource() {
    const st = await settings();
    if (st.nuanceKeyEnc) {
      try { return { key: pc.open(st.nuanceKeyEnc, env), source: 'app', st }; }
      catch (e) { console.error('[DESK] the saved Nuance key could not be opened:', e.message); }
    }
    const fromEnv = String(env.NUANCE_API_KEY || '').trim();
    return { key: fromEnv || null, source: fromEnv ? 'server' : null, st };
  }
  const miaKey = async () => (await miaKeySource()).key;
  const miaHost = () => String(env.NUANCE_API_URL || 'https://api.nuancelabs.ai').replace(/\/+$/, '');
  const router = express.Router();
  // Mia's library, read live from Drive and held in memory (miaKnowledge.js).
  let knowledge = deps.knowledge || null;
  const lib = () => {
    if (!knowledge) knowledge = mk.createKnowledge({ drive: deps.drive || require('../googledrive') });
    return knowledge;
  };
  const memoryOf = async (userId) => (((await db.get(mk.MEMORY)) || {})[userId] || []);
  async function remember(userId, entry) {
    const all = (await db.get(mk.MEMORY)) || {};
    await db.set(mk.MEMORY, mk.addMemory(all, userId, entry, new Date().toISOString()));
  }
  const nowIso = () => new Date().toISOString();
  const typeOf = (u) => { const t = accountTypes.accountTypeOf(u); return STAFF_TYPES.includes(t) ? t : null; };
  const rows = async () => ((await db.get(STORE)) || []).filter(Boolean);
  const save = async (row) => {
    const all = await rows();
    const i = all.findIndex(r => r.id === row.id);
    if (i === -1) all.push(row); else all[i] = row;
    await db.set(STORE, all);
  };

  const requireStaff = (req, res, next) => (typeOf(req.user) ? next()
    : res.status(403).json({ error: 'The Mia Desk is for GFC staff.', code: 'DESK_STAFF_ONLY' }));

  const baseUrl = async () => { try { return (await getAppBaseUrl()) || ''; } catch (_) { return ''; } };

  // Who gets the urgent text: MIA_DESK_ALERT_PHONE if set (comma list), else
  // every active Super Admin with a phone on their account.
  async function alertTargets() {
    const fromEnv = String(env.MIA_DESK_ALERT_PHONE || '').split(',').map(s => quoSms.toE164(s)).filter(Boolean);
    const users = await getUsers();
    const admins = users.filter(u => u && u.role === 'admin' && u.accountStatus !== 'inactive');
    if (fromEnv.length) return fromEnv.map(to => ({ to, user: admins.find(u => quoSms.toE164(u.loginPhone || u.phone) === to) || null }));
    const seen = new Set();
    return admins.map(u => ({ to: quoSms.toE164(u.loginPhone || u.phone || u.mobilePhone), user: u }))
      .filter(t => t.to && !seen.has(t.to) && seen.add(t.to));
  }

  async function sendUrgentAlert(row) {
    const s = sms();
    if (!s || typeof s.sendAccountText !== 'function') return { ok: false, error: 'Texting is not available.' };
    const targets = await alertTargets();
    if (!targets.length) return { ok: false, error: 'No phone number on file for Dr. Ume. Set MIA_DESK_ALERT_PHONE.' };
    const content = desk.urgentText({ requesterName: row.requester_name, kind: row.kind, forWhom: row.for_whom, url: `${await baseUrl()}/my#desk` });
    let sent = 0; let lastErr = null;
    for (const t of targets) {
      const r = await s.sendAccountText({ user: t.user, to: t.to, content, kind: 'mia_desk_urgent' });
      if (r && r.ok) sent += 1; else lastErr = (r && r.error) || 'The text did not send.';
    }
    return sent ? { ok: true } : { ok: false, error: lastErr };
  }

  router.get('/api/my/desk', authenticateToken, requireStaff, async (req, res) => {
    try {
      const all = await rows();
      const out = { mine: desk.mine(all, req.user.id), canAnswer: desk.mayAnswer(typeOf(req.user)),
        options: { kinds: desk.KINDS, for: desk.FOR, urgency: desk.URGENCY },
        // Mia on video shows only once a Nuance key is on the server.
        mia: { available: false } };
      const k = await miaKeySource();
      out.mia.available = !!k.key;
      // Only a Super Admin sees how Mia is connected, and never the key itself.
      if (req.user.role === 'admin') {
        out.mia.connection = { connected: !!k.key, source: k.source, keyLast4: k.source === 'app' ? (k.st.nuanceKeyLast4 || null) : null,
          connectedAt: k.source === 'app' ? (k.st.nuanceConnectedAt || null) : null, canSave: pc.configured(env) };
      }
      if (out.canAnswer) out.inbox = desk.inbox(all);
      res.json(out);
    } catch (e) {
      console.error('[DESK] read failed:', e.message);
      res.status(500).json({ error: 'The Mia Desk could not be read. Try again.' });
    }
  });

  router.post('/api/my/desk', authenticateToken, requireStaff, async (req, res) => {
    const v = desk.validateNew(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error, code: v.code });
    const row = desk.newRow({ value: v.value, user: req.user, id: uuidv4(), now: nowIso() });
    await save(row);
    await logActivity(req.user.id, req.user.name, 'mia_desk_request_sent', 'mia_desk_request', row.id, { kind: row.kind, forWhom: row.for_whom, urgency: row.urgency });
    let alert = null;
    if (row.urgency === 'urgent') {
      try { alert = await sendUrgentAlert(row); } catch (e) { alert = { ok: false, error: e.message }; }
      const fresh = (await rows()).find(r => r.id === row.id) || row;
      if (alert.ok) fresh.alerted_at = nowIso(); else fresh.alert_error = String(alert.error || '').slice(0, 200);
      await save(fresh);
      if (!alert.ok) console.error('[DESK] urgent text not sent:', alert.error);
      return res.status(201).json({ request: desk.view(fresh), alerted: !!alert.ok });
    }
    res.status(201).json({ request: desk.view(row), alerted: false });
  });

  router.post('/api/my/desk/:id/reply', authenticateToken, requireStaff, async (req, res) => {
    const all = await rows();
    const row = all.find(r => r.id === req.params.id);
    const out = desk.applyReply(row, { user: req.user, type: typeOf(req.user), text: req.body && req.body.text, status: req.body && req.body.status, now: nowIso() });
    if (!out.ok) return res.status(out.status).json({ error: out.error, code: out.code });
    await save(out.row);
    await logActivity(req.user.id, req.user.name, 'mia_desk_request_replied', 'mia_desk_request', row.id, { status: out.row.status });
    // Tell the asker there is an answer. The email names nothing from the
    // request: it says an answer is waiting and links to it.
    if (out.answered) {
      try {
        const asker = (await getUsers()).find(u => u && String(u.id) === String(row.requester_id));
        const n = notify();
        if (asker && n && n.miaDeskAnswered) {
          await n.miaDeskAnswered({ user: asker, requestId: row.id, answeredByName: req.user.name, ctaUrl: `${await baseUrl()}/my#desk`, actorId: req.user.id });
        }
      } catch (e) { console.error('[DESK] answer notice failed (non-fatal):', e.message); }
    }
    res.json({ request: desk.view(out.row) });
  });

  // A single-use Nuance session token for this staff member. The API key never
  // leaves the server. end_user_id is a one-way hash of the user id, never a
  // name or email (Nuance's rule), so one person's policy pause is theirs alone.
  router.post('/api/my/desk/mia/session', authenticateToken, requireStaff, async (req, res) => {
    const key = await miaKey();
    if (!key) return res.status(503).json({ error: 'Mia is not switched on yet.', code: 'MIA_NOT_CONFIGURED' });
    const salt = String(env.JWT_SECRET || env.SESSION_SECRET || 'gfc-mia');
    const endUserId = 'gfc_' + crypto.createHash('sha256').update(`${salt}:${req.user.id}`).digest('hex').slice(0, 40);
    let memory = '';
    try { memory = mk.memoryForPrompt(await memoryOf(req.user.id)); } catch (_) { memory = ''; }
    const body = desk.miaTokenBody({ endUserId, personaId: String(env.NUANCE_PERSONA_ID || '').trim() || null, memory });
    let r; let data = null;
    try {
      r = await doFetch(`${miaHost()}/session-tokens`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      try { data = await r.json(); } catch (_) { data = null; }
    } catch (e) {
      console.error('[DESK] Nuance unreachable:', e.message);
      return res.status(502).json({ error: 'Mia could not be reached. Type your request below instead.', code: 'MIA_UNREACHABLE' });
    }
    if (!r.ok || !data || !data.token) {
      const detail = data && (typeof data.detail === 'string' ? data.detail : data.message || (data.error && data.error.message)) || '';
      console.error(`[DESK] Nuance refused a session token (${r.status}): ${String(detail).slice(0, 300)}`);
      const busy = r.status === 409 || r.status === 429 || r.status === 503;
      return res.status(busy ? 503 : 502).json({
        error: busy ? 'Mia is busy right now. Type your request below, or try again in a few minutes.' : 'Mia could not start. Type your request below instead.',
        code: busy ? 'MIA_BUSY' : 'MIA_REFUSED', status: r.status
      });
    }
    if (Array.isArray(data.warnings) && data.warnings.length) console.warn('[DESK] Nuance token warnings:', JSON.stringify(data.warnings).slice(0, 500));
    await logActivity(req.user.id, req.user.name, 'mia_call_started', 'mia_desk', null, {});
    res.json({ token: data.token });
  });

  // Mia's look-up. The passages are policy text with phone numbers and long
  // digit runs taken out (Nuance ends a call on a phone number). The topic is
  // remembered as "asked about", which is how Mia picks up next time.
  router.get('/api/my/desk/mia/knowledge', authenticateToken, requireStaff, async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 300);
    if (!q) {
      if (req.user.role !== 'admin') return res.status(400).json({ error: 'Ask a question.', code: 'MIA_NO_QUESTION' });
      try { if (req.query.refresh === '1') await lib().refresh(); } catch (e) { console.error('[MIA] library refresh failed:', e.message); }
      return res.json({ status: lib().status() });
    }
    let out;
    try { out = await lib().ask(q); }
    catch (e) {
      console.error('[MIA] look-up failed:', e.message);
      return res.status(502).json({ error: 'The documents could not be read right now.', code: 'MIA_LIBRARY_UNAVAILABLE' });
    }
    const topic = mk.cleanNote({ topic: q, note: '' });
    if (!topic.error) { try { await remember(req.user.id, { kind: 'asked', topic: topic.topic }); } catch (_) { /* memory is a nicety */ } }
    res.json(out);
  });

  router.get('/api/my/desk/mia/memory', authenticateToken, requireStaff, async (req, res) => {
    res.json({ memory: (await memoryOf(req.user.id)).map(e => ({ at: e.at, kind: e.kind, topic: e.topic, note: e.note })) });
  });

  router.post('/api/my/desk/mia/memory', authenticateToken, requireStaff, async (req, res) => {
    const c = mk.cleanNote(req.body || {});
    if (c.error) return res.status(400).json({ error: c.error, code: 'MIA_NOTE_REFUSED' });
    await remember(req.user.id, { kind: 'note', topic: c.topic, note: c.note });
    res.json({ ok: true });
  });

  // Warm the library in the background and keep it fresh, without holding up
  // boot or a test run. A document that changes in Drive is re-read on the
  // next pass (its checksum moved); the rest come from the cache.
  router.startKnowledge = function startKnowledge() {
    const warm = () => lib().refresh().catch(e => console.error('[MIA] library build failed (non-fatal):', e.message));
    const t1 = setTimeout(warm, 30 * 1000); if (t1.unref) t1.unref();
    const t2 = setInterval(warm, 60 * 60 * 1000); if (t2.unref) t2.unref();
  };

  // Save or remove the Nuance key (Super Admin only). The key is tried with
  // Nuance first, using Mia's real setup, so a wrong key or a prompt Nuance
  // will not accept is refused here rather than on a staff member's call.
  router.put('/api/my/desk/mia/connection', authenticateToken, async (req, res) => {
    if (!req.user || req.user.role !== 'admin') return res.status(403).json({ error: 'Only a Super Admin can connect Mia.', code: 'MIA_ADMIN_ONLY' });
    const b = req.body || {};
    if (b.disconnect === true) {
      await db.set(SETTINGS, {});
      await logActivity(req.user.id, req.user.name, 'mia_disconnected', 'mia_desk', null, {});
      return res.json({ ok: true, connected: false });
    }
    const key = String(b.key || '').trim();
    if (!KEY_SHAPE.test(key)) return res.status(400).json({ error: 'That does not look like a Nuance API key. It starts with nk_.', code: 'MIA_KEY_SHAPE' });
    if (!pc.configured(env)) return res.status(503).json({ error: 'The app cannot store secrets yet (PAYROLL_ENCRYPTION_KEY is not set on the server).', code: 'MIA_CANNOT_STORE' });
    let r; let data = null;
    try {
      r = await doFetch(`${miaHost()}/session-tokens`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(desk.miaTokenBody({ endUserId: 'gfc_connection_check', personaId: String(env.NUANCE_PERSONA_ID || '').trim() || null }))
      });
      try { data = await r.json(); } catch (_) { data = null; }
    } catch (e) {
      return res.status(502).json({ error: 'Nuance could not be reached to check the key. Try again in a minute.', code: 'MIA_UNREACHABLE' });
    }
    if (r.status === 401 || r.status === 403) return res.status(400).json({ error: 'Nuance refused that key. Check it was copied in full.', code: 'MIA_KEY_REFUSED' });
    if (!r.ok || !data || !data.token) {
      const detail = data && (typeof data.detail === 'string' ? data.detail : data.message || (data.error && data.error.message)) || '';
      return res.status(502).json({ error: `Nuance did not accept Mia's setup${detail ? `: ${String(detail).slice(0, 300)}` : '.'}`, code: 'MIA_SETUP_REFUSED', status: r.status });
    }
    await db.set(SETTINGS, { nuanceKeyEnc: pc.seal(key, env), nuanceKeyLast4: key.slice(-4), nuanceConnectedAt: nowIso(), nuanceConnectedBy: req.user.name || null });
    await logActivity(req.user.id, req.user.name, 'mia_connected', 'mia_desk', null, { keyLast4: key.slice(-4) });
    res.json({ ok: true, connected: true, keyLast4: key.slice(-4) });
  });

  // The 7 AM and 5 PM digest to the Super Admins, judged on Georgia's clock.
  // Called every minute from server.js; sends at most once per slot.
  async function sweepDigest(now = new Date()) {
    try {
      const parts = practiceTime.zonedParts(now);
      if (!parts) return null;
      const sent = (await db.get(DIGESTS)) || [];
      const due = desk.digestDue(parts, sent);
      if (!due) return null;
      // Claim the slot first, so two ticks can never both send it.
      await db.set(DIGESTS, sent.concat(due.key).slice(-60));
      const summary = desk.digestSummary(await rows(), now.toISOString());
      if (!summary.count) return { key: due.key, sent: 0 };
      const n = notify();
      if (!n || !n.miaDeskDigest) return { key: due.key, sent: 0 };
      const users = await getUsers();
      const admins = users.filter(u => u && u.role === 'admin' && u.email && u.accountStatus !== 'inactive');
      let count = 0;
      for (const u of admins) {
        const r = await n.miaDeskDigest({ user: u, summary, slot: due.slot, key: due.key, ctaUrl: `${await baseUrl()}/my#desk` });
        count += (r && r.notified) || 0;
      }
      if (count) console.log(`[DESK] digest ${due.key} queued for ${count} recipient(s), ${summary.count} open.`);
      return { key: due.key, sent: count };
    } catch (e) {
      console.error('[DESK] digest sweep failed (non-fatal):', e.message);
      return null;
    }
  }

  router.sweepDigest = sweepDigest;
  return router;
};
