// ============================================================================
// inboundFax.js — FAXES THAT COME IN ON THE RINGRX LINE (owner, 2026-11-30:
// RingRx replaces Doximity; the app should receive, not only send).
//
// RingRx posts every received fax to the app as a raw PDF the moment it lands
// (a "fax callback"). The fax has no patient on it yet: a lab result, a consult
// note, a hospital discharge, or an advert. So it waits here, in a holding
// queue, until a person on the fax desk opens it and files it to a patient
// (and to an order when one matches), or dismisses it with a reason.
//
// THE RULES, each for a reason:
//   * A post is accepted only with the webhook secret (Basic auth from the
//     callback, or the X-GFC-Webhook-Secret header). Anyone can reach a public
//     URL; only RingRx holds the secret.
//   * Duplicates are discarded by RingRx's fax id. RingRx retries a failed
//     callback at 5, 10 and 15 minutes, and a retry of a fax already received
//     must not become a second copy in the queue.
//   * A suggested match is a SUGGESTION. A reference read off the fax's text
//     points at an order, and a person still confirms the patient. A fax
//     misfiled to the wrong patient is the worst outcome here.
//   * Nothing is ever deleted. A dismissed fax keeps who, when and why.
//
// Pure apart from readPdfText (pdfjs). server.js does the storing.
// ============================================================================

const crypto = require('crypto');
const orderReq = require('./orderRequisitions');
const labOrders = require('./labOrders');

const STATUSES = Object.freeze(['received', 'stored', 'storage_failed', 'filed', 'dismissed']);
const OPEN_STATUSES = Object.freeze(['received', 'stored', 'storage_failed']);
const STATUS_LABELS = Object.freeze({
  received: 'Arriving', stored: 'Waiting to file', storage_failed: 'Not stored yet',
  filed: 'Filed', dismissed: 'Dismissed'
});
const SECRET_HEADER = 'x-gfc-webhook-secret';
const BASIC_USERNAME = 'ringrx';
const MIN_SECRET_LENGTH = 24;
const DISMISS_REASON_MAX = 300;

const str = (v, max) => {
  const s = v == null ? '' : String(Array.isArray(v) ? v[0] : v).trim();
  return s ? s.slice(0, max) : null;
};
const digits = (v) => {
  const d = String(Array.isArray(v) ? v[0] : (v == null ? '' : v)).replace(/\D/g, '').slice(0, 15);
  return d || null;
};

// Is the webhook secret set, and long enough to mean anything? Names the
// problem, never the value.
const webhookStatus = (env = process.env) => {
  const s = String(env.RINGRX_WEBHOOK_SECRET || '').trim();
  if (!s) return { configured: false, reason: 'Inbound fax is not connected: RINGRX_WEBHOOK_SECRET is not set on the server.' };
  if (s.length < MIN_SECRET_LENGTH) return { configured: false, reason: `Inbound fax is not connected: RINGRX_WEBHOOK_SECRET must be at least ${MIN_SECRET_LENGTH} characters.` };
  return { configured: true, reason: null };
};

// Compare without leaking how much of the secret matched: both sides are
// hashed to the same length first, then compared in constant time.
const sameSecret = (given, secret) => {
  if (!given || !secret) return false;
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(secret)).digest();
  return crypto.timingSafeEqual(a, b);
};

// Did this post come from RingRx? Accepts Basic auth (any username, the secret
// as password, which is how the callback is set up) or the secret header.
const verifyWebhook = (headers, env = process.env) => {
  const st = webhookStatus(env);
  if (!st.configured) return { ok: false, status: 503, code: 'RINGRX_WEBHOOK_NOT_CONFIGURED' };
  const secret = String(env.RINGRX_WEBHOOK_SECRET).trim();
  const h = headers || {};
  const header = h[SECRET_HEADER] || h['X-GFC-Webhook-Secret'];
  if (header && sameSecret(String(header), secret)) return { ok: true, via: 'header' };
  const auth = String(h.authorization || h.Authorization || '');
  const m = auth.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (m) {
    let decoded = '';
    try { decoded = Buffer.from(m[1], 'base64').toString('utf8'); } catch { decoded = ''; }
    const i = decoded.indexOf(':');
    if (i >= 0 && sameSecret(decoded.slice(i + 1), secret)) return { ok: true, via: 'basic' };
  }
  return { ok: false, status: 401, code: 'RINGRX_WEBHOOK_UNAUTHORIZED' };
};

// The callback URL's tokens, read defensively: every value came from outside.
// RingRx's fax tokens are {id} {caller} {called} {pages} {filename} {mailbox}
// {created_at}; the app's callback names them id, from, to, pages, file,
// mailbox and at.
const parseWebhookQuery = (q) => {
  const query = q || {};
  const id = str(query.id, 80);
  const pages = Number.parseInt(str(query.pages, 6) || '', 10);
  const file = str(query.file || query.filename, 160);
  return {
    ringrxId: id && /^[A-Za-z0-9_.:-]+$/.test(id) ? id : null,
    fromNumber: digits(query.from || query.caller),
    toNumber: digits(query.to || query.called),
    pages: Number.isFinite(pages) && pages >= 0 && pages < 10000 ? pages : null,
    fileName: file ? file.replace(/[^A-Za-z0-9._ -]/g, '_') : null,
    mailbox: str(query.mailbox, 40),
    ringrxReceivedAt: str(query.at || query.created_at, 40)
  };
};

const sha256 = (buf) => crypto.createHash('sha256').update(buf || Buffer.alloc(0)).digest('hex');

// RingRx's id when it sent one; the bytes' hash otherwise, so even a callback
// set up without {id} cannot queue the same fax twice.
const dedupeKey = ({ ringrxId, hash }) => (ringrxId ? `ringrx:${ringrxId}` : `sha256:${hash}`);

const findDuplicate = (rows, key) => (Array.isArray(rows) ? rows : []).find(r => r && r.dedupeKey === key) || null;

const buildInboundFax = ({ id, parsed, hash, byteLength, contentType, at }) => ({
  id,
  source: 'ringrx',
  dedupeKey: dedupeKey({ ringrxId: parsed.ringrxId, hash }),
  ringrxId: parsed.ringrxId,
  fromNumber: parsed.fromNumber,
  toNumber: parsed.toNumber,
  pages: parsed.pages,
  fileName: parsed.fileName || `fax_${String(at).slice(0, 10)}.pdf`,
  mailbox: parsed.mailbox,
  ringrxReceivedAt: parsed.ringrxReceivedAt,
  receivedAt: at,
  byteLength: byteLength || 0,
  contentType: str(contentType, 80),
  sha256: hash,
  status: 'received',
  storage: null,          // { storageRef, mimeType } once stored; never sent to a browser
  storageError: null,
  suggestion: null,       // { orderId, clientId, via, reference }
  filed: null,            // { resultId, clientId, orderId, at, byId, byName }
  dismissed: null,        // { reason, at, byId, byName }
  history: [{ at, event: 'received', by: 'RingRx' }]
});

const isOpen = (row) => !!row && OPEN_STATUSES.includes(row.status);

const withEvent = (row, at, event, by, extra) => ({
  ...row, history: [...(row.history || []), { at, event, by: by || null, ...(extra || {}) }].slice(-30)
});

const applyStored = (row, { storageRef, mimeType, at, by }) => withEvent({
  ...row, status: 'stored', storage: { storageRef: String(storageRef), mimeType: mimeType || 'application/pdf' }, storageError: null
}, at, 'stored', by);

const applyStorageFailed = (row, { error, at, by }) => withEvent({
  ...row, status: row.status === 'stored' ? 'stored' : 'storage_failed', storageError: String(error || 'unknown').slice(0, 300)
}, at, 'storage_failed', by);

const applyFiled = (row, { resultId, clientId, orderId, at, actor }) => {
  if (!isOpen(row)) return { error: `This fax is already ${STATUS_LABELS[row && row.status] || 'closed'}.`, code: 'INBOUND_FAX_CLOSED', status: 409 };
  if (!row.storage) return { error: 'This fax has not been stored yet. Fetch it from RingRx first.', code: 'INBOUND_FAX_NOT_STORED', status: 409 };
  return {
    row: withEvent({
      ...row, status: 'filed',
      filed: { resultId: String(resultId), clientId: String(clientId), orderId: orderId ? String(orderId) : null, at, byId: actor.id, byName: actor.name || null }
    }, at, 'filed', actor.name || actor.id)
  };
};

const applyDismissed = (row, { reason, at, actor }) => {
  if (!isOpen(row)) return { error: `This fax is already ${STATUS_LABELS[row && row.status] || 'closed'}.`, code: 'INBOUND_FAX_CLOSED', status: 409 };
  const r = str(reason, DISMISS_REASON_MAX);
  if (!r || r.length < 3) return { error: 'Say why this fax is being dismissed (for example: advert, wrong number, duplicate).', code: 'INBOUND_FAX_REASON_REQUIRED', status: 400 };
  return {
    row: withEvent({ ...row, status: 'dismissed', dismissed: { reason: r, at, byId: actor.id, byName: actor.name || null } },
      at, 'dismissed', actor.name || actor.id)
  };
};

// What a browser may see of a row. The storage pointer and the hash stay on
// the server; the fax is opened through the app so every read is audited.
const publicFax = (row) => {
  if (!row) return null;
  const { storage, sha256: _h, dedupeKey: _k, ...rest } = row;
  return { ...rest, stored: !!storage, statusLabel: STATUS_LABELS[row.status] || row.status };
};

// Oldest first: the fax that has waited longest is the one most likely to be
// forgotten.
const openQueue = (rows) => (Array.isArray(rows) ? rows : []).filter(isOpen)
  .sort((a, b) => String(a.receivedAt).localeCompare(String(b.receivedAt)));

// A reference or Quest requisition number read off the fax's text, pointing at
// an order this app placed. A suggestion only: the person filing confirms the
// patient, and the filing route re-checks that the order is that patient's.
const suggestMatch = (text, orders) => {
  const t = String(text || '').toUpperCase();
  if (!t.trim()) return null;
  const rows = Array.isArray(orders) ? orders : [];
  const refs = (t.match(/GFC[\s-]*ORD[\s-]*[A-Z0-9]{6}/g) || []).map(orderReq.parseOrderReference).filter(Boolean);
  for (const ref of refs) {
    const o = rows.find(r => r && r.orderReference === ref);
    if (o) return { orderId: o.id, clientId: o.clientId, via: 'order_reference', reference: ref };
  }
  // Quest requisition numbers are free-form, so only an EXACT token match to a
  // number already on one of our lab orders counts, and only one long enough
  // not to appear by chance: tokens shorter than six characters are dropped,
  // so a short number can never match.
  const tokens = new Set(t.split(/[^A-Z0-9-]+/).filter(x => x.length >= 6));
  for (const o of rows) {
    if (!labOrders.isLab(o)) continue;
    const n = labOrders.labOf(o).requisitionNumber;
    if (n && tokens.has(n)) return { orderId: o.id, clientId: o.clientId, via: 'requisition_number', reference: n };
  }
  return null;
};

// The fax's text layer, when it has one (an e-fax from a lab often does; a
// scanned page does not). Never throws: no text is an answer, not an error.
let pdfjsP = null;
const pdfjs = () => (pdfjsP = pdfjsP || import('pdfjs-dist/legacy/build/pdf.mjs'));
const readPdfText = async (bytes, { maxPages = 6 } = {}) => {
  try {
    const lib = await pdfjs();
    const doc = await lib.getDocument({ data: new Uint8Array(bytes), disableFontFace: true, isEvalSupported: false, useSystemFonts: false, verbosity: 0 }).promise;
    const out = [];
    for (let p = 1; p <= Math.min(doc.numPages, maxPages); p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      out.push(tc.items.map(it => (it && typeof it.str === 'string' ? it.str : '')).join(' '));
    }
    await doc.destroy();
    return out.join('\n');
  } catch {
    return '';
  }
};

// The address RingRx is told to post to. Tokens in braces are RingRx's own and
// are replaced by RingRx on each fax. {created_at} is left out: it carries
// spaces, and the app records its own arrival time anyway.
const callbackUrl = (appBaseUrl) => `${String(appBaseUrl || '').replace(/\/+$/, '')}/api/webhooks/ringrx/fax?id={id}&from={caller}&to={called}&pages={pages}&file={filename}&mailbox={mailbox}`;

module.exports = {
  STATUSES, OPEN_STATUSES, STATUS_LABELS, SECRET_HEADER, BASIC_USERNAME, MIN_SECRET_LENGTH, DISMISS_REASON_MAX,
  webhookStatus, verifyWebhook, parseWebhookQuery, sha256, dedupeKey, findDuplicate, buildInboundFax,
  isOpen, applyStored, applyStorageFailed, applyFiled, applyDismissed, publicFax, openQueue,
  suggestMatch, readPdfText, callbackUrl
};
