'use strict';
// ============================================================================
// Patient codes (owner, 2026-12-02)
// ============================================================================
// A short random code for every client, so staff can refer to a patient on a
// Mia video call without saying a name or a record number. Mia's audio and
// video run on Nuance's servers and Nuance has no BAA, so what is said there
// must not identify anyone.
//
// Why a NEW code and not the MRN: a medical record number is one of HIPAA's
// listed identifiers (45 CFR 164.514(b)(2)(i)(H)) and OpenEMR numbers patients
// in order. 164.514(c) allows a code a covered entity assigns as long as it is
// NOT derived from anything about the person and the key stays inside the
// covered entity. So the code is pure randomness, and only GFC's own records
// map it back to a patient. Never derive it from a name, DOB, MRN or id.
//
// Alphabet: no 0/O, 1/I/L, 2/Z, 5/S or 8/B, the same set order references use,
// because the code is read aloud and typed back.
// ============================================================================

const crypto = require('crypto');

const ALPHABET = '34679ACDEFGHJKMNPQRTUVWXY';
const PREFIX = 'P-';
const LENGTH = 5;
const PATTERN = new RegExp(`^${PREFIX}[${ALPHABET}]{${LENGTH}}$`);

function newCode(taken = new Set(), pick = (n) => crypto.randomInt(n)) {
  for (let tries = 0; tries < 1000; tries++) {
    let body = '';
    for (let i = 0; i < LENGTH; i++) body += ALPHABET[pick(ALPHABET.length)];
    const code = PREFIX + body;
    if (!taken.has(code)) return code;
  }
  throw new Error('Could not find a free patient code.');
}

const isCode = (v) => typeof v === 'string' && PATTERN.test(v);

/** A typed or spoken code, tidied: "p 7kq2x" -> "P-7KQ2X", or null. */
function normalize(v) {
  const s = String(v || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  const body = s.startsWith('P') && s.length === LENGTH + 1 ? s.slice(1) : s;
  const code = PREFIX + body;
  return isCode(code) ? code : null;
}

/**
 * Gives every client without a valid code a new unique one. Returns the
 * users array (changed in place) and how many were assigned. A code once
 * given is never replaced, so a code staff have used keeps meaning that
 * patient.
 */
function assignMissing(users, clientRole = 'client', pick) {
  const list = Array.isArray(users) ? users : [];
  const taken = new Set(list.map(u => u && u.patientCode).filter(isCode));
  let assigned = 0;
  for (const u of list) {
    if (!u || u.role !== clientRole || isCode(u.patientCode)) continue;
    u.patientCode = newCode(taken, pick);
    taken.add(u.patientCode);
    assigned += 1;
  }
  return { users: list, assigned };
}

module.exports = { ALPHABET, PREFIX, LENGTH, newCode, isCode, normalize, assignMissing };
