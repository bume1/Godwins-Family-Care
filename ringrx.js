// RingRx fax: the app sends an order's requisition by fax itself (owner,
// 2026-11-30: RingRx replaces Doximity, and the app should send rather than
// only record that someone sent).
//
// INERT UNTIL CONFIGURED. Nothing talks to RingRx until all three settings are
// in the server environment (/opt/gfc/app.env), and status() names every one
// that is missing so the setup takes one restart, not three:
//   RINGRX_BASE_URL     the GFC portal host, e.g. https://<portal-host>
//   RINGRX_API_TOKEN    the API key's token
//   RINGRX_API_SECRET   the API key's secret (shown once by RingRx; it goes
//                       straight into the env file, never chat, email or docs)
//
// AUTH (RingRx API guide): POST /auth/token with {token, secret} as JSON returns
// {access_token, expires_in}. expires_in is an ABSOLUTE Unix time in seconds,
// not a duration, and an access token lasts 5 minutes. An API key gets no
// refresh token, so the client simply asks again with the key.
//
// SENDING: POST /voicemails/fax, multipart, faxfiles[] + called_number. The
// cover page fields carry no PHI: the recipient's practice name, our name and
// number, and the GFC order reference (an order number, which is how a returned
// result finds its order).
//
// SETTLED BY A LIVE TEST FAX (2026-12-04): the send response carries the new
// message's id as `_id` (a 32-character hex string) and no `id`. The fax then
// moves from message_folder `outbox` to `sent` (or another folder), where the
// list endpoint returns it with that same value as `id`. There is NO route that
// reads one message by id (`GET /voicemails/{id}` answers 404 "Route not
// found"), so a sent fax is found by listing its folder and matching the id.
// The status is still stored as RingRx wrote it, never mapped to a meaning this
// module cannot observe.

const REFRESH_MARGIN_MS = 30 * 1000;   // ask again 30 s before expiry
const FALLBACK_LIFETIME_MS = 4 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 60 * 1000;

const SETTINGS = Object.freeze([
  ['RINGRX_BASE_URL', 'the RingRx portal host'],
  ['RINGRX_API_TOKEN', 'the RingRx API key token'],
  ['RINGRX_API_SECRET', 'the RingRx API key secret']
]);

class RingRxError extends Error {
  constructor(message, { code, status, detail } = {}) {
    super(message);
    this.code = code || 'RINGRX_ERROR';
    this.status = status || null;
    this.detail = detail || null;
  }
}

const trimSlash = (s) => String(s || '').trim().replace(/\/+$/, '');

// The id of a message, in whichever shape the response carries it.
const pickId = (body) => {
  if (!body || typeof body !== 'object') return null;
  const candidates = [body.id, body._id, body.uuid, body.voicemail && body.voicemail.id, body.message && body.message.id,
    body.data && body.data.id, Array.isArray(body) && body[0] && body[0].id,
    Array.isArray(body.voicemails) && body.voicemails[0] && body.voicemails[0].id];
  const hit = candidates.find(v => (typeof v === 'string' || typeof v === 'number') && String(v).trim() !== '');
  return hit === undefined ? null : String(hit);
};

// The status fields of one message record, stored as RingRx wrote them.
const pickStatus = (body) => {
  const rec = (body && (body.voicemail || body.message || body.data)) || body || {};
  const r = Array.isArray(rec) ? (rec[0] || {}) : rec;
  const str = (v) => (v === undefined || v === null || v === '' ? null : String(v).slice(0, 80));
  const history = Array.isArray(r.history) ? r.history.slice(-10).map(h => (typeof h === 'string' ? h : JSON.stringify(h)).slice(0, 300)) : null;
  return { status: str(r.status), retry: str(r.retry), history };
};

const createRingRx = ({ env = process.env, fetchImpl = (...a) => fetch(...a), now = () => Date.now() } = {}) => {
  let cached = null; // { accessToken, expiresAtMs }

  const settings = () => ({
    baseUrl: trimSlash(env.RINGRX_BASE_URL),
    token: String(env.RINGRX_API_TOKEN || '').trim(),
    secret: String(env.RINGRX_API_SECRET || '').trim()
  });

  // Names every missing setting, never a value.
  const status = () => {
    const missing = SETTINGS.filter(([k]) => !String(env[k] || '').trim()).map(([k, label]) => ({ key: k, label }));
    const base = trimSlash(env.RINGRX_BASE_URL);
    // https only; plain http is accepted for a local test double and nothing else.
    const badBase = base && !/^https:\/\//i.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(base);
    return {
      configured: missing.length === 0 && !badBase,
      missing: missing.map(m => m.key),
      reason: missing.length
        ? `RingRx fax is not connected: ${missing.map(m => m.label).join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set on the server.`
        : badBase ? 'RingRx fax is not connected: RINGRX_BASE_URL must start with https://.' : null
    };
  };

  const timed = async (url, init) => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await fetchImpl(url, { ...init, signal: ac.signal });
    } catch (e) {
      throw new RingRxError(`RingRx could not be reached (${e.name === 'AbortError' ? 'timed out' : e.message}).`, { code: 'RINGRX_UNREACHABLE' });
    } finally { clearTimeout(t); }
  };

  const readBody = async (res) => {
    const text = await res.text().catch(() => '');
    try { return { json: text ? JSON.parse(text) : null, text }; } catch { return { json: null, text }; }
  };

  const errorText = (body) => {
    const j = body.json;
    const msg = (j && (j.error || j.message || (j.errors && JSON.stringify(j.errors)))) || body.text || '';
    return String(msg).slice(0, 240);
  };

  const accessToken = async () => {
    const st = status();
    if (!st.configured) throw new RingRxError(st.reason, { code: 'RINGRX_NOT_CONFIGURED' });
    if (cached && cached.expiresAtMs - REFRESH_MARGIN_MS > now()) return cached.accessToken;
    const { baseUrl, token, secret } = settings();
    const res = await timed(`${baseUrl}/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ token, secret })
    });
    const body = await readBody(res);
    if (!res.ok || !body.json || !body.json.access_token) {
      cached = null;
      throw new RingRxError(res.status === 401
        ? 'RingRx refused the API key. Check the token and secret in the server environment, or issue a new key in the RingRx portal.'
        : `RingRx sign-in failed (${res.status}${errorText(body) ? `: ${errorText(body)}` : ''}).`,
      { code: res.status === 401 ? 'RINGRX_AUTH_REFUSED' : 'RINGRX_AUTH_FAILED', status: res.status });
    }
    // expires_in is an absolute Unix time in SECONDS. A value that is not a
    // sane future time gets the fallback lifetime rather than a guess.
    const exp = Number(body.json.expires_in);
    const expMs = Number.isFinite(exp) && exp * 1000 > now() ? exp * 1000 : now() + FALLBACK_LIFETIME_MS;
    cached = { accessToken: String(body.json.access_token), expiresAtMs: expMs };
    return cached.accessToken;
  };

  // One authorized request; a 401 drops the cached token and tries once more,
  // because a token can be revoked before its stated expiry.
  const authed = async (path, init) => {
    const { baseUrl } = settings();
    for (let attempt = 0; attempt < 2; attempt++) {
      const bearer = await accessToken();
      const res = await timed(`${baseUrl}${path}`, {
        ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${bearer}`, Accept: 'application/json' }
      });
      if (res.status === 401 && attempt === 0) { cached = null; continue; }
      return { res, body: await readBody(res) };
    }
    throw new RingRxError('RingRx refused the request.', { code: 'RINGRX_AUTH_REFUSED', status: 401 });
  };

  // Sends one fax. Returns { messageId, response } or throws a RingRxError.
  const sendFax = async ({ pdf, fileName, toNumber, toName, subject, companyName, contactPhone, ringrxCover = true }) => {
    const digits = String(toNumber || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    if (!/^\d{10}$/.test(digits)) throw new RingRxError('A valid 10-digit fax number is required.', { code: 'RINGRX_BAD_NUMBER' });
    if (!pdf || !pdf.length) throw new RingRxError('There is no document to fax.', { code: 'RINGRX_NO_DOCUMENT' });
    const form = new FormData();
    form.append('faxfiles[]', new Blob([pdf], { type: 'application/pdf' }), fileName || 'requisition.pdf');
    form.append('called_number', `1${digits}`);
    if (toName) form.append('called_name', String(toName).slice(0, 80));
    // The app normally draws its own cover (faxCover.js) and puts it in front
    // of the document, so RingRx is asked for none: two covers is noise, and
    // only ours carries the confidentiality notice. The RingRx cover fields
    // are sent only when a caller asks RingRx to draw one.
    if (ringrxCover) {
      if (subject) form.append('subject', String(subject).slice(0, 80));
      if (companyName) form.append('company_name', String(companyName).slice(0, 80));
      if (contactPhone) form.append('contact_phone_number', String(contactPhone).replace(/\D/g, '').slice(0, 15));
      form.append('cover', 'true');
    }
    const { res, body } = await authed('/voicemails/fax', { method: 'POST', body: form });
    if (!res.ok) {
      throw new RingRxError(`RingRx did not accept the fax (${res.status}${errorText(body) ? `: ${errorText(body)}` : ''}).`,
        { code: 'RINGRX_SEND_REFUSED', status: res.status });
    }
    return { messageId: pickId(body.json), ...pickStatus(body.json) };
  };

  // Reads one sent fax's record. RingRx has no read-by-id route, so the fax is
  // found by listing the folders a sent fax moves through and matching its id.
  // The default list returns the inbox only, which is why the folders are named.
  const SENT_FOLDERS = ['outbox', 'sent', 'failed'];
  const getFax = async (messageId) => {
    if (!messageId) throw new RingRxError('This send has no RingRx message id to look up.', { code: 'RINGRX_NO_MESSAGE_ID' });
    const want = String(messageId);
    for (const folder of SENT_FOLDERS) {
      const { res, body } = await authed(`/voicemails?message_folder=${encodeURIComponent(folder)}`, { method: 'GET' });
      if (!res.ok) {
        throw new RingRxError(`RingRx could not list its ${folder} faxes (${res.status}${errorText(body) ? `: ${errorText(body)}` : ''}).`,
          { code: 'RINGRX_STATUS_FAILED', status: res.status });
      }
      const json = body.json;
      const rows = Array.isArray(json) ? json : (json && Array.isArray(json.voicemails) ? json.voicemails : []);
      const hit = rows.find(r => r && (String(r.id) === want || String(r._id) === want));
      if (hit) return { ...pickStatus(hit), folder: hit.message_folder ? String(hit.message_folder).slice(0, 40) : folder };
    }
    throw new RingRxError('RingRx has no sent fax with that id. It may have been deleted from the RingRx mailbox.',
      { code: 'RINGRX_FAX_NOT_FOUND', status: 404 });
  };

  // Reads one received fax's PDF back from the RingRx mailbox. This is the
  // backstop for a webhook the app missed or could not store: RingRx retries a
  // failed callback three times and then drops the EVENT, but the fax itself
  // stays in the mailbox. Returns a Buffer that starts %PDF, or throws.
  const getFaxPdf = async (faxId) => {
    if (!faxId) throw new RingRxError('This fax has no RingRx id to fetch.', { code: 'RINGRX_NO_MESSAGE_ID' });
    const { baseUrl } = settings();
    for (let attempt = 0; attempt < 2; attempt++) {
      const bearer = await accessToken();
      const res = await timed(`${baseUrl}/voicemails/${encodeURIComponent(faxId)}/fax_payload_pdf`, {
        method: 'GET', headers: { Authorization: `Bearer ${bearer}`, Accept: 'application/pdf' }
      });
      if (res.status === 401 && attempt === 0) { cached = null; continue; }
      if (!res.ok) {
        const body = await readBody(res);
        throw new RingRxError(`RingRx could not return that fax (${res.status}${errorText(body) ? `: ${errorText(body)}` : ''}).`,
          { code: res.status === 404 ? 'RINGRX_FAX_NOT_FOUND' : 'RINGRX_FETCH_FAILED', status: res.status });
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      // A body that is not a PDF is not the fax, whatever the status said.
      if (bytes.length < 5 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
        throw new RingRxError('RingRx answered, but what came back is not a PDF.', { code: 'RINGRX_FETCH_NOT_PDF' });
      }
      return bytes;
    }
    throw new RingRxError('RingRx refused the request.', { code: 'RINGRX_AUTH_REFUSED', status: 401 });
  };

  // ── Inbound setup: one fax callback, bound to the fax service ──────────
  // RingRx's guide: create a PbxCallback of type fax (POST /pbxcallbacks,
  // body wrapped in pbx_callback), then bind it by reading the fax service
  // (GET /pbxfaxes), setting pbx_callback_id, and sending the WHOLE object back
  // (PATCH /pbxfaxes). Basic auth on the callback is how the app knows a post
  // really came from RingRx; the password is the webhook secret from the
  // server environment and is sent to RingRx, never returned or logged.
  const listOf = (json, key) => {
    if (Array.isArray(json)) return json;
    if (json && Array.isArray(json[key])) return json[key];
    if (json && Array.isArray(json.data)) return json.data;
    return [];
  };
  const unwrap = (rec, key) => (rec && typeof rec === 'object' && rec[key] && typeof rec[key] === 'object') ? rec[key] : rec;
  const jsonCall = async (path, method, payload) => {
    const init = { method, headers: { 'Content-Type': 'application/json' } };
    if (payload !== undefined) init.body = JSON.stringify(payload);
    const { res, body } = await authed(path, init);
    if (!res.ok) {
      throw new RingRxError(`RingRx refused ${method} ${path.split('?')[0]} (${res.status}${errorText(body) ? `: ${errorText(body)}` : ''}).`,
        { code: res.status === 403 ? 'RINGRX_NEEDS_ADMIN_KEY' : 'RINGRX_SETUP_FAILED', status: res.status });
    }
    return body.json;
  };

  // Creates the fax callback if none points at this URL, and binds it to every
  // fax service that has no callback or already has ours. A fax service bound
  // to SOMEBODY ELSE'S callback is left alone and reported: GFC may have bound
  // it for another reason, and overwriting it would silently stop that.
  const connectInboundFax = async ({ url, username, password, name = 'GFC app inbound fax' }) => {
    if (!/^https:\/\//i.test(String(url || ''))) throw new RingRxError('The inbound fax address must start with https://.', { code: 'RINGRX_BAD_CALLBACK_URL' });
    if (!password) throw new RingRxError('The webhook secret is not set on the server.', { code: 'RINGRX_WEBHOOK_SECRET_MISSING' });
    const callbacks = listOf(await jsonCall('/pbxcallbacks', 'GET'), 'pbx_callbacks').map(c => unwrap(c, 'pbx_callback'));
    const base = String(url).split('?')[0];
    let cb = callbacks.find(c => c && String(c.url || '').split('?')[0] === base);
    let created = false;
    const wanted = { name, callback_type: 'fax', url, use_basic_auth: true, auth_username: username, auth_password: password };
    if (!cb) {
      cb = unwrap(await jsonCall('/pbxcallbacks', 'POST', { pbx_callback: wanted }), 'pbx_callback');
      created = true;
    } else {
      // Same URL already there: refresh it so the password matches the server's.
      cb = unwrap(await jsonCall('/pbxcallbacks', 'PATCH', { pbx_callback: { ...cb, ...wanted, id: cb.id } }), 'pbx_callback') || cb;
    }
    const callbackId = pickId(cb);
    if (!callbackId) throw new RingRxError('RingRx saved the callback but did not say its id.', { code: 'RINGRX_SETUP_FAILED' });
    const services = listOf(await jsonCall('/pbxfaxes', 'GET'), 'pbx_faxes').map(f => unwrap(f, 'pbx_fax'));
    const bound = []; const skipped = [];
    for (const svc of services) {
      if (!svc || typeof svc !== 'object') continue;
      const label = String(svc.name || svc.extension || svc.id || 'fax service').slice(0, 80);
      const current = svc.pbx_callback_id == null || svc.pbx_callback_id === '' ? null : String(svc.pbx_callback_id);
      if (current && current !== callbackId) { skipped.push({ name: label, reason: 'already sends to another callback' }); continue; }
      if (current !== callbackId) await jsonCall('/pbxfaxes', 'PATCH', { pbx_fax: { ...svc, pbx_callback_id: callbackId } });
      bound.push({ name: label, alreadyBound: current === callbackId });
    }
    return { callbackId, created, bound, skipped, services: services.length };
  };

  // Calls and texts on the clinical line, for the chart (owner, 2026-12-07).
  // Creates (or refreshes) one `sms` callback and one `cdr` callback pointing
  // at the app, then binds the sms callback to the clinical number. The cdr
  // callback covers the whole account; the app keeps only clinical-line calls.
  // A number already sending its texts to another callback is left alone.
  const ensureCallback = async (callbacks, { type, url, name, username, password }) => {
    const base = String(url).split('?')[0];
    const cb = callbacks.find(c => c && String(c.url || '').split('?')[0] === base);
    const wanted = { name, callback_type: type, url, use_basic_auth: true, auth_username: username, auth_password: password };
    if (!cb) return { cb: unwrap(await jsonCall('/pbxcallbacks', 'POST', { pbx_callback: wanted }), 'pbx_callback'), created: true };
    const out = unwrap(await jsonCall('/pbxcallbacks', 'PATCH', { pbx_callback: { ...cb, ...wanted, id: cb.id } }), 'pbx_callback') || cb;
    return { cb: out, created: false };
  };
  const connectCallsAndTexts = async ({ smsUrl, cdrUrl, username, password, number }) => {
    for (const u of [smsUrl, cdrUrl]) {
      if (!/^https:\/\//i.test(String(u || ''))) throw new RingRxError('The callback address must start with https://.', { code: 'RINGRX_BAD_CALLBACK_URL' });
    }
    if (!password) throw new RingRxError('The webhook secret is not set on the server.', { code: 'RINGRX_WEBHOOK_SECRET_MISSING' });
    const digits = (v) => String(v || '').replace(/\D/g, '').slice(-10);
    if (digits(number).length !== 10) throw new RingRxError('The clinical line number is not set.', { code: 'RINGRX_NO_CLINICAL_NUMBER' });
    const callbacks = listOf(await jsonCall('/pbxcallbacks', 'GET'), 'pbx_callbacks').map(c => unwrap(c, 'pbx_callback'));
    const sms = await ensureCallback(callbacks, { type: 'sms', url: smsUrl, name: 'GFC app texts to chart', username, password });
    const cdr = await ensureCallback(callbacks, { type: 'cdr', url: cdrUrl, name: 'GFC app calls to chart', username, password });
    const smsId = pickId(sms.cb);
    const cdrId = pickId(cdr.cb);
    if (!smsId || !cdrId) throw new RingRxError('RingRx saved the callback but did not say its id.', { code: 'RINGRX_SETUP_FAILED' });
    const numbers = listOf(await jsonCall('/phonenumbers', 'GET'), 'phone_numbers').map(n => unwrap(n, 'phone_number'));
    const rec = numbers.find(n => n && [n.number, n.phone_number, n.did, n.name].some(v => digits(v) === digits(number)));
    let textsBound = false; let textsSkipped = null;
    if (!rec) textsSkipped = 'the clinical number was not found on the RingRx account';
    else {
      const current = rec.pbx_callback_id == null || rec.pbx_callback_id === '' ? null : String(rec.pbx_callback_id);
      if (current && current !== smsId) textsSkipped = 'the clinical number already sends its texts to another callback';
      else {
        if (current !== smsId) await jsonCall('/phonenumbers', 'PATCH', { phone_number: { ...rec, pbx_callback_id: smsId } });
        textsBound = true;
      }
    }
    return { smsCallbackId: smsId, cdrCallbackId: cdrId, created: { sms: sms.created, cdr: cdr.created }, textsBound, textsSkipped };
  };
  // Which of the two callbacks exist, and whether the clinical number sends
  // its texts to ours. Names and yes/no only.
  const callsAndTextsStatus = async ({ smsUrl, cdrUrl, number }) => {
    const digits = (v) => String(v || '').replace(/\D/g, '').slice(-10);
    const callbacks = listOf(await jsonCall('/pbxcallbacks', 'GET'), 'pbx_callbacks').map(c => unwrap(c, 'pbx_callback'));
    const find = (u) => callbacks.find(c => c && String(c.url || '').split('?')[0] === String(u).split('?')[0]);
    const sms = find(smsUrl); const cdr = find(cdrUrl);
    const numbers = listOf(await jsonCall('/phonenumbers', 'GET'), 'phone_numbers').map(n => unwrap(n, 'phone_number'));
    const rec = numbers.find(n => n && [n.number, n.phone_number, n.did, n.name].some(v => digits(v) === digits(number)));
    const textsBound = !!(sms && rec && String(rec.pbx_callback_id || '') === String(pickId(sms)));
    return { calls: !!cdr, texts: textsBound, numberFound: !!rec };
  };

  return { status, sendFax, getFax, getFaxPdf, connectInboundFax, connectCallsAndTexts, callsAndTextsStatus, _accessToken: accessToken };
};

const defaultClient = createRingRx();
module.exports = {
  createRingRx, RingRxError, pickId, pickStatus, SETTINGS,
  status: (...a) => defaultClient.status(...a),
  sendFax: (...a) => defaultClient.sendFax(...a),
  getFax: (...a) => defaultClient.getFax(...a),
  getFaxPdf: (...a) => defaultClient.getFaxPdf(...a),
  connectInboundFax: (...a) => defaultClient.connectInboundFax(...a),
  connectCallsAndTexts: (...a) => defaultClient.connectCallsAndTexts(...a),
  callsAndTextsStatus: (...a) => defaultClient.callsAndTextsStatus(...a)
};
