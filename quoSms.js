// ============================================================================
// GODWINS FAMILY CARE — Care Team messages by text, through Quo.
//
// Owner, 2026-10-15: "quo has baa we signed. I want the messages bi
// directional." The office line (Quo inbox "Godwins Family Care Main",
// the ORG phone) sends a Care Team message to the patient and their POA as a
// text, and a text back lands in the patient's Care Team thread. A reply typed
// in the Quo app on that line is recorded in the thread too, so the record is
// whole whichever app someone answered in.
//
// This file is the pure half (phone numbers, wording, quiet hours, keywords,
// the webhook signature) plus a small Quo API client. Who is texted and where
// a reply lands live in routes/messaging.js, beside the thread rules.
//
// Rules:
//  - Nothing is sent until QUO_API_KEY is set. Nothing inbound is accepted
//    until QUO_WEBHOOK_SECRET is set and the signature checks.
//  - A person is texted only after they turn texts on themselves (opt-in on
//    their own record), and STOP turns it off.
//  - No text leaves between 9pm and 8am Eastern; it waits until 8am.
//  - Attachments are never sent by text, only a note that one is waiting.
// ============================================================================
'use strict';

const crypto = require('crypto');
const gfcTime = require('./public/gfc-time.js');
const { ORG } = require('./public/consent-text.js');
const nf = require('./public/note-format.js');
const familyLinks = require('./familyLinks');   // POA is per patient; one family account can cover several

const QUIET_START = 21 * 60;   // 9pm Eastern
const QUIET_END = 8 * 60;      // 8am Eastern
const MAX_TEXT_BODY = 1200;    // the message part; long messages say "continued in your portal"
const SIGNATURE_TOLERANCE_MS = 10 * 60 * 1000;

// ---- Phone numbers ---------------------------------------------------------
// US numbers only, as Quo sends them: +1XXXXXXXXXX. Anything that is not ten
// digits (after a leading 1) is not a number we can text, and returns null
// rather than a guess.
function toE164(raw) {
  if (raw === null || raw === undefined) return null;
  let d = String(raw).replace(/[^\d]/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  if (d.length !== 10 || /^[01]/.test(d)) return null;
  return '+1' + d;
}
const prettyPhone = (e164) => {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(String(e164 || ''));
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : String(e164 || '');
};

// TWO GFC lines (owner, 2026-10-30):
//  - the Care Team line, (346) 245-5658: every Care Team text, whoever in the
//    thread wrote it, and the line a patient's reply must come back to.
//  - the office main line, ORG.phone (404) 913-6705: texts from the office
//    (admin, manager), such as a veteran's arrival notice to the provider.
// Each can be overridden on the server; QUO_FROM_NUMBER is the older name for
// the Care Team line and still works.
const CARE_TEAM_LINE_DEFAULT = '+13462455658';
const careTeamNumber = () => toE164(process.env.QUO_CARE_TEAM_NUMBER || process.env.QUO_FROM_NUMBER || CARE_TEAM_LINE_DEFAULT);
const officeNumber = () => toE164(process.env.QUO_OFFICE_NUMBER || ORG.phone);
// Kept for older callers: the Care Team line.
const fromNumber = careTeamNumber;
// Both GFC lines, for recognising a call or text as ours.
const gfcLines = () => [careTeamNumber(), officeNumber()].filter(Boolean);

function status() {
  const missing = [];
  if (!process.env.QUO_API_KEY) missing.push('QUO_API_KEY');
  if (!careTeamNumber()) missing.push('QUO_CARE_TEAM_NUMBER');
  return {
    sending: missing.length === 0,
    receiving: webhookSecrets().length > 0,
    from: careTeamNumber(),
    careTeamLine: careTeamNumber(),
    officeLine: officeNumber(),
    missing: missing.concat(process.env.QUO_WEBHOOK_SECRET ? [] : ['QUO_WEBHOOK_SECRET'])
  };
}

// ---- Who a number belongs to -----------------------------------------------
// The patient's own number (their intake phone, or the one on their record) and
// the number of each designated POA (owner, 2026-10-15: "make sure both patient
// and POA phone numbers are recognized as being connected to the patient").
// Plain family are not: they are not on Care Team messages.
// A client who signs in by phone (phoneLogin.js) is recognised on that number too.
// `alternatePhones` (owner, 2026-12-07): the patient's other numbers, such as
// a cell phone when intake took the home phone. Added by the office from
// Notifications → Settings → Calls and Texts Not Matched to a Patient.
const altPhones = (client) => (client && Array.isArray(client.alternatePhones) ? client.alternatePhones : [])
  .map(a => (a && typeof a === 'object' ? a.phone : a));
const phonesForClient = (client) => [client && client.loginPhone, client && client.intake && client.intake.phone, client && client.phone, ...altPhones(client)]
  .map(toE164).filter((p, i, a) => p && a.indexOf(p) === i);
const phoneForUser = (user, client) => {
  if (!user) return null;
  if (user.role === 'client') return phonesForClient(client || user)[0] || null;
  return toE164(user.phone) || toE164(user.loginPhone);
};

// Every patient-side person a number names: [{ user, client, isPoa }].
// Inactive accounts never match. Two people can share one number (a couple on
// one landline), so the caller decides what to do with more than one.
function matchPhone(e164, users) {
  const want = toE164(e164);
  if (!want) return [];
  const list = (Array.isArray(users) ? users : []).filter(u => u && (u.accountStatus || 'active') !== 'inactive');
  const clients = new Map(list.filter(u => u.role === 'client').map(u => [u.id, u]));
  const out = [];
  for (const c of clients.values()) {
    if (phonesForClient(c).includes(want)) out.push({ user: c, client: c, isPoa: false });
  }
  // One match per patient this person is POA for: a POA for both parents
  // texting from one phone names two patients, and the caller treats that as
  // ambiguous rather than guessing.
  for (const u of list) {
    if (u.role !== 'family' || (toE164(u.phone) !== want && toE164(u.loginPhone) !== want)) continue;
    for (const l of familyLinks.linksOf(u)) {
      const c = l.isPoa ? clients.get(l.clientId) : null;
      if (c) out.push({ user: u, client: c, isPoa: true });
    }
  }
  return out;
}

// A CALL from someone else on the patient's file (owner, 2026-12-07: "calls
// and texts from patients ... are supposed to save to the chart"): a family
// member linked to the patient who is not their POA, the intake's primary
// contact, or an emergency contact. A call about the patient is a call about
// their care, so it charts, naming who was on the line. Texts do NOT use this:
// a text lands in the Care Team conversation as the patient or POA, and plain
// family are not on that conversation.
// Returns matchPhone's answers first; these only when it has none.
function matchCallPhone(e164, users) {
  const direct = matchPhone(e164, users);
  if (direct.length) return direct;
  const want = toE164(e164);
  if (!want) return [];
  const list = (Array.isArray(users) ? users : []).filter(u => u && (u.accountStatus || 'active') !== 'inactive');
  const clients = new Map(list.filter(u => u.role === 'client').map(u => [u.id, u]));
  const out = [];
  const seen = new Set();
  const add = (client, user) => {
    const k = `${client.id}|${user.id || user.name}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ user, client, isPoa: false, isContact: true });
  };
  for (const u of list) {
    if (u.role !== 'family' || (toE164(u.phone) !== want && toE164(u.loginPhone) !== want)) continue;
    for (const l of familyLinks.linksOf(u)) {
      const c = clients.get(l.clientId);
      if (c) add(c, { id: u.id, name: u.name || null, relationship: l.relationship || 'family' });
    }
  }
  for (const c of clients.values()) {
    const intake = c.intake || {};
    const contacts = [intake.primaryContact, ...(Array.isArray(intake.emergencyContacts) ? intake.emergencyContacts : [])];
    for (const p of contacts) {
      if (p && toE164(p.phone) === want) add(c, { id: null, name: p.name || null, relationship: p.relationship || 'contact' });
    }
  }
  return out;
}

// ---- Opt-in ------------------------------------------------------------------
// A TEST patient is never texted (testRecords.js), whatever the opt-in says.
const textsOn = (user) => !!(user && user.smsOptIn && user.smsOptIn.enabled && !(user.role === 'client' && require('./testRecords').isTestRecord(user)));

// A patient or POA who texts the Care Team line has started a text
// conversation with us, so replies go back to them by text (owner,
// 2026-11-02: replies were reaching the portal only). Returns the new opt-in
// record, or null to leave it alone. Someone who ever turned texts off, by STOP
// or in the portal, is never switched back on this way.
function optInFromIncomingText(current, at) {
  const c = current || {};
  if (c.enabled === true) return null;
  if (c.enabled === false || c.stoppedAt) return null;
  return { ...c, enabled: true, optedInAt: at, stoppedAt: null, changedBy: 'texted the care team' };
}

// ---- The wording -------------------------------------------------------------
// The message itself (the BAA covers it), as plain text, from the person who
// wrote it. A file is named as waiting, never sent. The first text a person
// gets says how to stop, as carriers require.
function outgoingText({ senderName, body, format, attachmentCount = 0, portalUrl, first = false }) {
  let text = format === 'markup' ? nf.toPlainText(String(body || '')) : String(body || '');
  text = text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  let cut = false;
  if (text.length > MAX_TEXT_BODY) { text = text.slice(0, MAX_TEXT_BODY).replace(/\s+\S*$/, '') + '…'; cut = true; }
  const lines = [`Godwins Family Care, from ${senderName || 'your care team'}:`];
  if (text) lines.push(text);
  if (cut) lines.push('(The rest is in your portal.)');
  if (attachmentCount > 0) lines.push(attachmentCount === 1 ? '(1 file is waiting in your portal.)' : `(${attachmentCount} files are waiting in your portal.)`);
  lines.push(`Reply to this text, or open your portal: ${portalUrl}`);
  if (first) lines.push('Reply STOP to stop texts.');
  return lines.join('\n');
}

// ---- Quiet hours ---------------------------------------------------------------
// Returns null when a text may go now, else the ISO instant it may go (8am
// Eastern, today or tomorrow). Eastern is measured, not assumed (daylight time).
function quietUntil(now = new Date()) {
  const p = gfcTime.zonedParts(now);
  if (!p) return null;
  const m = p.minutesOfDay;
  if (m >= QUIET_END && m < QUIET_START) return null;
  let day = p.isoDate;
  if (m >= QUIET_START) {
    const next = new Date(Date.parse(`${p.isoDate}T12:00:00Z`) + 24 * 3600 * 1000);
    day = next.toISOString().slice(0, 10);
  }
  return gfcTime.instantFromZoned(day, '08:00');
}

// ---- Keywords ------------------------------------------------------------------
// Carrier-standard words. A keyword is the whole text, never a word inside one:
// "please stop the evening visits" is a message, not an opt-out.
function keyword(body) {
  const w = String(body || '').trim().toUpperCase().replace(/[.!]+$/, '');
  if (['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'OPTOUT', 'REVOKE'].includes(w)) return 'stop';
  if (['START', 'UNSTOP', 'YES'].includes(w)) return 'start';
  if (w === 'HELP' || w === 'INFO') return 'help';
  return null;
}

// ---- Webhook signature -----------------------------------------------------------
// Quo (formerly OpenPhone) signs each webhook: header
//   openphone-signature: hmac;1;<timestamp ms>;<base64 HMAC-SHA256>
// over `${timestamp}.${raw body}`, keyed with the base64-decoded signing secret.
// A stale timestamp is refused so a captured request cannot be replayed later.
function verifySignature(rawBody, header, secret, now = Date.now()) {
  if (!secret || !header || rawBody === undefined || rawBody === null) return false;
  const parts = String(header).split(';');
  if (parts.length !== 4 || parts[0] !== 'hmac' || parts[1] !== '1') return false;
  const ts = parts[2];
  const given = parts[3];
  if (!/^\d+$/.test(ts) || Math.abs(now - Number(ts)) > SIGNATURE_TOLERANCE_MS) return false;
  const raw = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), 'utf8');
  const key = Buffer.from(String(secret), 'base64');
  const want = crypto.createHmac('sha256', key).update(Buffer.concat([Buffer.from(ts + '.', 'utf8'), raw])).digest('base64');
  const a = Buffer.from(want);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Quo gives each webhook its own signing key, and calls, messages, summaries
// and transcripts may be separate webhooks (owner testing, 2026-10-21). So
// QUO_WEBHOOK_SECRET may hold several keys, separated by commas; a request is
// accepted when it checks against any one of them.
function webhookSecrets() {
  return String(process.env.QUO_WEBHOOK_SECRET || '').split(/[,\s]+/).map(x => x.trim()).filter(Boolean);
}
function verifyAnySignature(rawBody, header, secrets, now = Date.now()) {
  return (secrets || []).some(s => verifySignature(rawBody, header, s, now));
}

// ---- The Quo API -------------------------------------------------------------------
// One call: send a text from a GFC line. The caller names the line (`from`),
// so no text goes out on the wrong one by default. The key is sent as Quo expects
// (the bare key in Authorization). Returns Quo's message id, which is how the
// webhook for our own send is recognised and not recorded twice.
function createClient({ fetchImpl } = {}) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  const base = () => (process.env.QUO_API_BASE || 'https://api.openphone.com/v1').replace(/\/+$/, '');
  async function sendText({ to, content, from }) {
    const key = process.env.QUO_API_KEY;
    if (!from) { const e = new Error('No GFC line was named to send this text from.'); e.code = 'SMS_NO_FROM_LINE'; throw e; }
    if (!key) { const e = new Error('Texting is not set up (QUO_API_KEY).'); e.code = 'SMS_NOT_CONFIGURED'; throw e; }
    const res = await doFetch(`${base()}/messages`, {
      method: 'POST',
      headers: { Authorization: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], content })
    });
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (!res.ok) {
      const e = new Error(`Quo refused the text (${res.status})${data && data.message ? ': ' + data.message : ''}`);
      e.status = res.status;
      throw e;
    }
    return { id: (data && data.data && data.data.id) || (data && data.id) || null };
  }
  // Reading history, for backfilling calls and texts that arrived before a
  // number was on file (owner, 2026-12-07). Quo lists calls and messages per
  // line AND per participant: there is no "everything on the line" read.
  async function get(path, params = {}) {
    const key = process.env.QUO_API_KEY;
    if (!key) { const e = new Error('Quo is not set up (QUO_API_KEY).'); e.code = 'SMS_NOT_CONFIGURED'; throw e; }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      (Array.isArray(v) ? v : [v]).forEach(x => qs.append(k, x));
    }
    const res = await doFetch(`${base()}${path}${qs.toString() ? '?' + qs.toString() : ''}`, { headers: { Authorization: key } });
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (res.status === 404) return null;
    if (!res.ok) {
      const e = new Error(`Quo refused the read (${res.status})${data && data.message ? ': ' + data.message : ''}`);
      e.status = res.status;
      throw e;
    }
    return data;
  }
  async function pages(path, params, maxPages = 10) {
    const out = [];
    let pageToken = null;
    for (let n = 0; n < maxPages; n++) {
      const data = await get(path, { ...params, maxResults: 100, pageToken });
      const rows = (data && Array.isArray(data.data)) ? data.data : [];
      out.push(...rows);
      pageToken = data && data.nextPageToken;
      if (!pageToken || !rows.length) break;
    }
    return out;
  }
  async function listPhoneNumbers() {
    const data = await get('/phone-numbers');
    return ((data && data.data) || []).map(p => ({ id: p.id, number: toE164(p.number || p.phoneNumber), name: p.name || null }));
  }
  const listCalls = ({ phoneNumberId, participant, createdAfter }) =>
    pages('/calls', { phoneNumberId, participants: participant, createdAfter });
  const listMessages = ({ phoneNumberId, participant, createdAfter }) =>
    pages('/messages', { phoneNumberId, participants: participant, createdAfter });
  const getCallSummary = async (callId) => { const d = await get(`/call-summaries/${encodeURIComponent(callId)}`); return d && d.data ? d.data : null; };
  const getCallTranscript = async (callId) => { const d = await get(`/call-transcripts/${encodeURIComponent(callId)}`); return d && d.data ? d.data : null; };
  // Quo lists webhooks per user (the workspace owner when none is named), so
  // every user's are read: a webhook made in the Quo app by anyone counts.
  async function listWebhooks() {
    const seen = new Map();
    const add = (rows) => (rows || []).forEach(h => { if (h && h.id && !seen.has(h.id)) seen.set(h.id, h); });
    const first = await get('/webhooks');
    add(first && first.data);
    let users = [];
    try { const u = await get('/users', { maxResults: 50 }); users = (u && u.data) || []; } catch (_) { users = []; }
    for (const u of users) {
      if (!u || !u.id) continue;
      try { const d = await get('/webhooks', { userId: u.id }); add(d && d.data); } catch (_) { /* that user's list is not readable with this key */ }
    }
    return [...seen.values()];
  }
  // Make one webhook. `kind` is Quo's path for it: messages, calls,
  // call-summaries or call-transcripts. Quo answers with the signing key,
  // which the caller keeps on the server and never shows.
  async function createWebhook(kind, { url, events, resourceIds, label }) {
    const key = process.env.QUO_API_KEY;
    if (!key) { const e = new Error('Quo is not set up (QUO_API_KEY).'); e.code = 'SMS_NOT_CONFIGURED'; throw e; }
    if (!['messages', 'calls', 'call-summaries', 'call-transcripts'].includes(kind)) throw new Error('Unknown Quo webhook kind.');
    const res = await doFetch(`${base()}/webhooks/${kind}`, {
      method: 'POST',
      headers: { Authorization: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, events, resourceIds, label, status: 'enabled' })
    });
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (!res.ok) {
      const e = new Error(`Quo refused the webhook (${res.status})${data && data.message ? ': ' + data.message : ''}`);
      e.status = res.status;
      throw e;
    }
    const w = (data && data.data) || data || {};
    return { id: w.id || null, key: w.key || null, events: w.events || events };
  }
  return { sendText, listPhoneNumbers, listCalls, listMessages, getCallSummary, getCallTranscript, listWebhooks, createWebhook };
}

// The events the chart needs from each GFC line, and whether Quo's webhook
// settings deliver them to this app. `hooks` is Quo's GET /v1/webhooks list,
// `lines` is [{ name, number, id }]. Answers names and gaps only: never a
// webhook URL, key or id, so the result is safe to show anywhere.
const REQUIRED_WEBHOOK_EVENTS = ['message.received', 'call.completed', 'call.summary.completed', 'call.transcript.completed'];
const WEBHOOK_KIND_FOR_EVENT = {
  'message.received': 'messages', 'call.completed': 'calls',
  'call.summary.completed': 'call-summaries', 'call.transcript.completed': 'call-transcripts'
};
function webhookCoverage(hooks, lines, { path = '/api/webhooks/quo' } = {}) {
  const ours = (Array.isArray(hooks) ? hooks : []).filter(h => h && !h.deletedAt && String(h.url || '').includes(path));
  const live = ours.filter(h => String(h.status || 'enabled').toLowerCase() === 'enabled');
  const problems = [];
  if (!ours.length) problems.push('No Quo webhook points at this app.');
  else if (!live.length) problems.push('The Quo webhook pointing at this app is turned off.');
  const covers = (h, line) => {
    const ids = Array.isArray(h.resourceIds) ? h.resourceIds : [];
    return !ids.length || ids.includes('*') || (line.id && ids.includes(line.id));
  };
  const out = lines.map(line => {
    const got = new Set();
    for (const h of live) if (covers(h, line)) (Array.isArray(h.events) ? h.events : []).forEach(e => got.add(e));
    const missing = REQUIRED_WEBHOOK_EVENTS.filter(e => !got.has(e));
    if (!line.id) problems.push(`The ${line.name} was not found in Quo.`);
    else if (missing.length) problems.push(`The ${line.name} is missing: ${missing.join(', ')}.`);
    return { name: line.name, found: !!line.id, missingEvents: line.id ? missing : REQUIRED_WEBHOOK_EVENTS.slice() };
  });
  return { ok: problems.length === 0, lines: out, problems };
}

// Quo's API rows as the webhook events they would have been, so a backfill
// runs through exactly the code a live event does. `line` and `participant`
// are the two numbers the read was made for (an API call row names neither
// side by direction).
function callEventFromApi(c, { line, participant }) {
  if (!c || !c.id) return null;
  const incoming = c.direction === 'incoming';
  return { type: 'call.completed', createdAt: c.completedAt || c.updatedAt || c.createdAt,
    data: { object: { ...c, from: incoming ? participant : line, to: incoming ? line : participant } } };
}
function messageEventFromApi(m, { line, participant }) {
  if (!m || !m.id) return null;
  const incoming = m.direction === 'incoming';
  return { type: incoming ? 'message.received' : 'message.delivered', createdAt: m.createdAt,
    data: { object: { ...m, from: incoming ? participant : line, to: [incoming ? line : participant] } } };
}

// ---- Reading a webhook ---------------------------------------------------------------
// Only text messages on the office line. `direction` says who sent it.
function readEvent(evt) {
  const type = evt && evt.type;
  const m = evt && evt.data && evt.data.object;
  if (!m || (type !== 'message.received' && type !== 'message.delivered')) return null;
  const to = Array.isArray(m.to) ? m.to : [m.to];
  const incoming = m.direction === 'incoming' || type === 'message.received';
  return {
    type,
    id: m.id || null,
    direction: incoming ? 'incoming' : 'outgoing',
    patientPhone: toE164(incoming ? m.from : to[0]),
    officePhone: toE164(incoming ? to[0] : m.from),
    body: String(m.body || m.text || m.content || ''),
    mediaCount: Array.isArray(m.media) ? m.media.length : 0,
    quoUserId: m.userId || null,
    at: m.createdAt || evt.createdAt || new Date().toISOString()
  };
}

module.exports = {
  REQUIRED_WEBHOOK_EVENTS, WEBHOOK_KIND_FOR_EVENT, webhookCoverage,
  QUIET_START, QUIET_END, MAX_TEXT_BODY,
  toE164, prettyPhone, fromNumber, careTeamNumber, officeNumber, gfcLines, CARE_TEAM_LINE_DEFAULT, status,
  phonesForClient, phoneForUser, matchPhone, matchCallPhone, textsOn, optInFromIncomingText,
  outgoingText, quietUntil, keyword, verifySignature, webhookSecrets, verifyAnySignature, createClient, readEvent,
  callEventFromApi, messageEventFromApi
};
