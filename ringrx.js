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
// WHAT IS NOT DOCUMENTED, AND SO IS READ DEFENSIVELY: the send response's id
// field and the sent fax's status values. The id is looked for in the shapes an
// API like this uses; the status is stored as RingRx wrote it, never mapped to a
// meaning this module cannot observe. A test fax on the live account settles
// both (open item 4 in the RingRx integration notes).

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
  const candidates = [body.id, body.uuid, body.voicemail && body.voicemail.id, body.message && body.message.id,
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
  const sendFax = async ({ pdf, fileName, toNumber, toName, subject, companyName, contactPhone }) => {
    const digits = String(toNumber || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    if (!/^\d{10}$/.test(digits)) throw new RingRxError('A valid 10-digit fax number is required.', { code: 'RINGRX_BAD_NUMBER' });
    if (!pdf || !pdf.length) throw new RingRxError('There is no document to fax.', { code: 'RINGRX_NO_DOCUMENT' });
    const form = new FormData();
    form.append('faxfiles[]', new Blob([pdf], { type: 'application/pdf' }), fileName || 'requisition.pdf');
    form.append('called_number', `1${digits}`);
    if (toName) form.append('called_name', String(toName).slice(0, 80));
    if (subject) form.append('subject', String(subject).slice(0, 80));
    if (companyName) form.append('company_name', String(companyName).slice(0, 80));
    if (contactPhone) form.append('contact_phone_number', String(contactPhone).replace(/\D/g, '').slice(0, 15));
    form.append('cover', 'true');
    const { res, body } = await authed('/voicemails/fax', { method: 'POST', body: form });
    if (!res.ok) {
      throw new RingRxError(`RingRx did not accept the fax (${res.status}${errorText(body) ? `: ${errorText(body)}` : ''}).`,
        { code: 'RINGRX_SEND_REFUSED', status: res.status });
    }
    return { messageId: pickId(body.json), ...pickStatus(body.json) };
  };

  // Reads one sent fax's record.
  const getFax = async (messageId) => {
    if (!messageId) throw new RingRxError('This send has no RingRx message id to look up.', { code: 'RINGRX_NO_MESSAGE_ID' });
    const { res, body } = await authed(`/voicemails/${encodeURIComponent(messageId)}`, { method: 'GET' });
    if (!res.ok) {
      throw new RingRxError(`RingRx could not return that fax (${res.status}${errorText(body) ? `: ${errorText(body)}` : ''}).`,
        { code: res.status === 404 ? 'RINGRX_FAX_NOT_FOUND' : 'RINGRX_STATUS_FAILED', status: res.status });
    }
    return pickStatus(body.json);
  };

  return { status, sendFax, getFax, _accessToken: accessToken };
};

const defaultClient = createRingRx();
module.exports = {
  createRingRx, RingRxError, pickId, pickStatus, SETTINGS,
  status: (...a) => defaultClient.status(...a),
  sendFax: (...a) => defaultClient.sendFax(...a),
  getFax: (...a) => defaultClient.getFax(...a)
};
