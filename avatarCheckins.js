// ============================================================================
// avatarCheckins.js — a short video check-in with an AI persona ("Mia")
// (owner-directed, 2026-12-02)
//
// Owner: "as we are using our voice assistant ... via Sonia, there's an option
// for us to connect with these patients for a quick, short video call with Mia
// ... so it's more personable." Sona (Quo's voice agent) has no video, and
// Quo's BAA does not cover texting, so the door is a link: the care team texts
// a PHI-free link, the patient opens a page in THIS app, proves who they are,
// and the page opens a video session with the persona.
//
// ⚠️ NO PATIENT EVER REACHES A VENDOR WITHOUT A BAA ON FILE, AND THAT IS
// STRUCTURAL, NOT A SETTING SOMEBODY REMEMBERS. A patient talking to a video
// persona is PHI the moment they say their name, so the vendor is a business
// associate (45 CFR 160.103). `readiness()` answers "may a patient session
// start" and it is false unless BOTH:
//   - AVATAR_VENDOR names a vendor this file knows, with its key set, and
//   - AVATAR_BAA_ON_FILE names THAT SAME vendor.
// Naming the vendor in the BAA flag (not `true`) is deliberate: switching the
// vendor from one with a BAA to one without must not carry the BAA across.
// As of 2026-12-02 Nuance Labs (Mia) offers no BAA and its beta excludes
// healthcare, so this ships switched off for Mia.
//
// ⚠️ THE PERSONA IS TOLD THE PATIENT'S FIRST NAME AND THE PURPOSE, NOTHING
// ELSE. `personaContext` takes exactly those two arguments, so it cannot be
// handed a diagnosis, a medication or a date of birth. The purpose is an enum,
// never free text typed by staff, for the same reason. Claude-side context
// (anything clinical) is a later decision and needs its own review.
//
// The link reuses videoJoinTokens' token mechanics (256 bits, stored hashed,
// constant-time compare) rather than copying them. It differs in two ways: it
// is bound to a CLIENT, not an appointment, and it carries its own 24-hour
// expiry because there is no visit window to borrow.
//
// This module is the pure logic. server.js owns the routes and the store; the
// vendor calls live in avatarVendors.js.
// ============================================================================
'use strict';

const crypto = require('crypto');
const joinTokens = require('./videoJoinTokens');

const LINK_HOURS = 24;
const MAX_DOB_ATTEMPTS = 5;

const PURPOSES = Object.freeze({
  welcome: 'Welcome to Godwins Family Care',
  visit_prep: 'Getting ready for your upcoming visit',
  follow_up: 'Checking in after your visit',
  general: 'A quick check-in from your care team'
});

const VENDORS = Object.freeze({
  nuance: { label: 'Mia (Nuance Labs)', keyEnv: 'NUANCE_API_KEY' },
  tavus: { label: 'Tavus', keyEnv: 'TAVUS_API_KEY' }
});

// ── May a patient session start? ────────────────────────────────────────────
// Every "no" names its reason, because the person who reads it is an admin
// deciding what to set up next, not a developer.
function readiness(env = process.env) {
  const vendor = String(env.AVATAR_VENDOR || '').trim().toLowerCase();
  const known = Object.prototype.hasOwnProperty.call(VENDORS, vendor) ? VENDORS[vendor] : null;
  const keySet = !!(known && String(env[known.keyEnv] || '').trim());
  const baaFor = String(env.AVATAR_BAA_ON_FILE || '').trim().toLowerCase();
  const baaOnFile = !!known && baaFor === vendor;
  let reason = null;
  if (!vendor) reason = 'No video check-in vendor is set up (AVATAR_VENDOR).';
  else if (!known) reason = `"${vendor}" is not a video check-in vendor this app knows.`;
  else if (!keySet) reason = `${known.label} has no API key set (${known.keyEnv}).`;
  else if (!baaOnFile) reason = `${known.label} has no signed BAA on file, so a patient cannot be connected to it.`;
  return {
    vendor: known ? vendor : null,
    vendorLabel: known ? known.label : null,
    keySet,
    baaOnFile,
    ready: !reason,
    reason
  };
}

// ── The link ────────────────────────────────────────────────────────────────
function buildCheckin({ clientId, purpose, issuedBy, salt, now }) {
  if (!clientId) throw Object.assign(new Error('A check-in link needs a patient'), { code: 'CHECKIN_NO_CLIENT' });
  if (!Object.prototype.hasOwnProperty.call(PURPOSES, purpose)) {
    throw Object.assign(new Error(`A check-in's purpose is one of: ${Object.keys(PURPOSES).join(', ')}`), { code: 'CHECKIN_BAD_PURPOSE' });
  }
  if (!salt) throw Object.assign(new Error('A check-in link cannot be hashed without a secret'), { code: 'CHECKIN_NO_SALT' });
  const at = (now || (() => new Date()))();
  const token = joinTokens.generateToken();
  return {
    token,
    // The plaintext token is returned once, to go into one text, and never stored.
    row: {
      id: `avc_${at.getTime()}_${crypto.randomBytes(4).toString('hex')}`,
      clientId: String(clientId),
      purpose,
      tokenHash: joinTokens.hashToken(token, salt),
      issuedById: issuedBy ? String(issuedBy.id || '') || null : null,
      issuedByName: issuedBy ? (issuedBy.name || issuedBy.email || null) : null,
      createdAt: at.toISOString(),
      expiresAt: new Date(at.getTime() + LINK_HOURS * 3600 * 1000).toISOString(),
      revokedAt: null,
      dobAttempts: 0,
      verifiedAt: null,
      sessionStartedAt: null,
      vendor: null,
      textedAt: null,
      textOutcome: null
    }
  };
}

const findByToken = (rows, token, salt) => joinTokens.findByToken(rows, token, salt);

// One live link per patient: issuing a new one shuts the old, so a forwarded
// text is one link's exposure, not a drawer of working ones.
function revokeLiveFor(rows, clientId, reason, now) {
  const at = (now || (() => new Date()))().toISOString();
  let n = 0;
  for (const r of rows || []) {
    if (r && !r.revokedAt && String(r.clientId) === String(clientId)) {
      r.revokedAt = at; r.revokedReason = reason || null; n += 1;
    }
  }
  return n;
}

// ok, or the code that says which next step the holder needs.
function linkState(row, now = Date.now()) {
  if (!row) return { ok: false, code: 'CHECKIN_NOT_FOUND' };
  if (row.revokedAt) return { ok: false, code: 'CHECKIN_REVOKED' };
  if (Date.parse(row.expiresAt) <= now) return { ok: false, code: 'CHECKIN_EXPIRED' };
  if (Number(row.dobAttempts || 0) >= MAX_DOB_ATTEMPTS) return { ok: false, code: 'CHECKIN_LOCKED' };
  return { ok: true };
}

// ── Who is holding the link ───────────────────────────────────────────────
// The link alone is not enough: a text can be read by whoever holds the phone.
// The date of birth on file must match before the persona says a name.
const isoDob = (v) => {
  const s = String(v || '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return null;
};
function checkDob(onFile, typed) {
  const a = isoDob(onFile);
  const b = isoDob(typed);
  if (!a) return { ok: false, code: 'CHECKIN_NO_DOB_ON_FILE' };
  return { ok: !!b && a === b, code: b && a === b ? null : 'CHECKIN_DOB_MISMATCH' };
}

const firstNameOf = (client) => {
  const f = (client && (client.firstName || (client.intake && client.intake.firstName))) || '';
  if (f) return String(f).trim();
  return String((client && client.name) || '').trim().split(/\s+/)[0] || '';
};

// ── What the persona is told ─────────────────────────────────────────────────
// TWO ARGUMENTS. Do not widen this: it is the only text that leaves for the
// vendor, and a function that cannot be handed a chart cannot leak one.
function personaContext({ firstName, purpose }) {
  const name = String(firstName || '').replace(/[^\p{L}' -]/gu, '').slice(0, 40).trim();
  const topic = PURPOSES[purpose] || PURPOSES.general;
  return [
    'You are Mia, a friendly virtual assistant for Godwins Family Care, a home-based primary care and home care practice in Georgia.',
    'Say at the start that you are an AI assistant for Godwins Family Care. Never claim to be a person.',
    name ? `You are speaking with ${name}.` : 'You are speaking with a patient of the practice.',
    `The reason for this call: ${topic}. Keep it warm and short, about five minutes.`,
    'Do not give medical, legal or financial advice, and do not discuss diagnoses, test results or medications. If they ask, say their care team will follow up and that you will pass the question on.',
    'If they describe an emergency, chest pain, trouble breathing, or thoughts of harming themselves, tell them to call 911 (or 988 for a mental health crisis) right away.',
    'Before you finish, ask if there is anything they would like the care team to know, and thank them.'
  ].join(' ');
}

// ── The text ───────────────────────────────────────────────────────────────────
// No name, no purpose, no clinical word. Quo's BAA does not cover texting, and
// whoever picks up the phone reads this first.
function smsText(url) {
  return `Godwins Family Care: here is the link for your short video check-in. ${url} It works for ${LINK_HOURS} hours. Questions? Call us.`;
}

// What staff see on the chart. Never the token.
const forStaff = (row, now = Date.now()) => ({
  id: row.id,
  purpose: row.purpose,
  purposeLabel: PURPOSES[row.purpose] || row.purpose,
  issuedByName: row.issuedByName || null,
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
  textOutcome: row.textOutcome || null,
  verifiedAt: row.verifiedAt || null,
  sessionStartedAt: row.sessionStartedAt || null,
  state: linkState(row, now).ok ? 'open' : linkState(row, now).code
});

module.exports = {
  LINK_HOURS, MAX_DOB_ATTEMPTS, PURPOSES, VENDORS,
  readiness, buildCheckin, findByToken, revokeLiveFor, linkState,
  isoDob, checkDob, firstNameOf, personaContext, smsText, forStaff
};
