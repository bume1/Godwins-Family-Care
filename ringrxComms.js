'use strict';
// Calls and texts on the RingRx clinical line go on the chart the same way
// Quo's do (owner, 2026-12-07). RingRx posts two callbacks the app uses:
//   sms  one text, in or out, on a number the callback is bound to
//        { uuid, from, to, message, timestamp } (an outgoing text's `from` is
//        the sending user's email, not a number)
//   cdr  every finished call on the account, about five minutes after it ends
//        { id, aleg_uuid, start_time, direction, caller_id_number, dialed_digits,
//          calling_party, called_party, duration, bill_duration, ... }
// This module turns each into the event shape the Quo handlers already read,
// so a RingRx call or text is filed by exactly the code a Quo one is. It holds
// no state and makes no calls.
const quoSms = require('./quoSms');

const CLINICAL_LINE_DEFAULT = '+17702758990';
const clinicalLine = () => quoSms.toE164(process.env.RINGRX_CLINICAL_NUMBER || CLINICAL_LINE_DEFAULT);

const str = (v) => (v === undefined || v === null ? '' : String(v)).trim();
const isEmail = (v) => /@/.test(str(v));

// RingRx's timestamp is epoch milliseconds as a string; start_time is a date
// string. Either way an ISO string comes back, or null.
function iso(v) {
  const s = str(v);
  if (!s) return null;
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    const d = new Date(s.length === 10 ? n * 1000 : n);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// A number RingRx gave us, or null. Extensions (3 or 4 digits) are not numbers.
function phone(v) {
  const s = str(v);
  if (!s || isEmail(s)) return null;
  const digits = s.replace(/\D/g, '');
  if (digits.length < 10) return null;
  return quoSms.toE164(s);
}

// One text. Inbound when it was sent TO the clinical line; outbound when it
// came FROM it (or from a RingRx user's email). Anything else is a text on
// another RingRx number and is not ours to file.
function smsEvent(body, { line = clinicalLine() } = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const id = str(b.uuid || b.id);
  if (!id) return null;
  const to = phone(b.to);
  const from = phone(b.from);
  let direction = null;
  if (to && to === line) direction = 'incoming';
  else if ((from && from === line) || (isEmail(b.from) && to && to !== line)) direction = 'outgoing';
  if (!direction) return null;
  const patient = direction === 'incoming' ? from : to;
  if (!patient) return null;
  return {
    type: direction === 'incoming' ? 'message.received' : 'message.delivered',
    createdAt: iso(b.timestamp) || new Date().toISOString(),
    data: { object: {
      id: `ringrx:${id}`, direction,
      from: direction === 'incoming' ? patient : line,
      to: [direction === 'incoming' ? line : patient],
      text: str(b.message || b.body || b.text).slice(0, 4000),
      createdAt: iso(b.timestamp) || undefined
    } }
  };
}

// One finished call. Only calls with an outside number on the clinical line:
// an internal call, or one on another RingRx number, is not ours.
function cdrEvent(body, { line = clinicalLine() } = {}) {
  const b = body && typeof body === 'object' ? body : {};
  const id = str(b.id || b.aleg_uuid || b.uuid);
  if (!id) return null;
  const dir = str(b.direction).toLowerCase();
  if (dir !== 'inbound' && dir !== 'outbound') return null;
  const incoming = dir === 'inbound';
  const ours = incoming
    ? [b.dialed_digits, b.called_party].map(phone).find(Boolean)
    : [b.caller_id_number, b.calling_party].map(phone).find(Boolean);
  if (ours !== line) return null;
  const other = incoming
    ? [b.caller_id_number, b.calling_party].map(phone).find(Boolean)
    : [b.dialed_digits, b.called_party].map(phone).find(Boolean);
  if (!other || other === line) return null;
  const start = iso(b.start_time);
  const total = Math.max(0, Math.round(Number(b.duration) || 0));
  // bill_duration is the time from answer; 0 is a call nobody picked up.
  const talk = Math.max(0, Math.round(Number(b.bill_duration) || 0));
  const answered = talk > 0;
  const startMs = start ? Date.parse(start) : null;
  const answeredAt = answered && startMs !== null ? new Date(startMs + (total - talk) * 1000).toISOString() : null;
  const completedAt = startMs !== null ? new Date(startMs + total * 1000).toISOString() : new Date().toISOString();
  return {
    type: 'call.completed',
    createdAt: completedAt,
    data: { object: {
      id: `ringrx:${id}`,
      direction: incoming ? 'incoming' : 'outgoing',
      from: incoming ? other : line,
      to: incoming ? line : other,
      answeredAt, completedAt, createdAt: start || completedAt,
      duration: answered ? talk : 0,
      status: answered ? 'completed' : 'missed'
    } }
  };
}

// The body RingRx sent, read whether it came as JSON, a form, or raw bytes.
function readBody(req) {
  const b = req && req.body;
  if (Buffer.isBuffer(b)) {
    const s = b.toString('utf8');
    try { return JSON.parse(s); } catch (_) { return Object.fromEntries(new URLSearchParams(s)); }
  }
  if (typeof b === 'string') {
    try { return JSON.parse(b); } catch (_) { return Object.fromEntries(new URLSearchParams(b)); }
  }
  return b && typeof b === 'object' ? b : {};
}

const callbackUrls = (appBaseUrl) => {
  const base = String(appBaseUrl || '').replace(/\/+$/, '');
  return { sms: `${base}/api/webhooks/ringrx/sms`, cdr: `${base}/api/webhooks/ringrx/cdr` };
};

module.exports = { CLINICAL_LINE_DEFAULT, clinicalLine, smsEvent, cdrEvent, readBody, callbackUrls, iso };
