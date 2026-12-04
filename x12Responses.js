// x12Responses.js — reads the files a clearinghouse sends back (RCM build, owner, 2026-12-04).
//
// GFC's claims leave as OpenEMR's 837P, uploaded to Availity. Three kinds of
// file come back, and this module reads all three into plain objects:
//
//   999     Implementation acknowledgment. Was the FILE well formed? One
//           answer per transaction set (ST). A rejected set means no claim in
//           it reached a payer.
//   277CA   Claim acknowledgment. Was each CLAIM accepted into the payer's
//           system, or rejected at the front door? Keyed on the patient
//           control number GFC sent in CLM01.
//   835     Remittance advice (ERA). What the payer paid, adjusted and left
//           to the patient, claim by claim and line by line.
//
// PURE. Text in, objects out. No clock, no store, no network. Nothing here
// decides what to DO about a file: rcmLedger.js does that.
//
// HOUSE RULES THIS FILE FOLLOWS
//   - A file it cannot read is refused with a reason, never half-read. An ISA
//     header that is not 106 characters is not an X12 file.
//   - Delimiters come from the ISA, never assumed. Availity's are * : ~ today;
//     nothing guarantees tomorrow's.
//   - Money is kept in CENTS, as integers, so a $0.01 remainder never appears
//     from floating point. X12 amounts are decimal strings and are parsed by
//     hand, not through parseFloat.
//   - Every claim keeps its control number exactly as sent. OpenEMR writes
//     CLM01 as "<pid>-<encounter>", and that string is the only join between
//     a payer's answer and GFC's visit.

const ISA_LENGTH = 106;

// "123.4" → 12340, "-5" → -500, "" → 0. Refuses anything that is not a number.
const toCents = (raw) => {
  const s = String(raw == null ? '' : raw).trim();
  if (s === '') return 0;
  const m = /^(-)?(\d*)(?:\.(\d{0,2})\d*)?$/.exec(s);
  if (!m || (m[2] === '' && (m[3] === undefined || m[3] === ''))) return NaN;
  const whole = Number(m[2] || '0');
  const frac = Number(((m[3] || '') + '00').slice(0, 2));
  const cents = whole * 100 + frac;
  return m[1] ? -cents : cents;
};

// CCYYMMDD → YYYY-MM-DD; anything else → null.
const toIsoDate = (raw) => {
  const s = String(raw || '').trim();
  return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;
};

// Split an interchange into segments of elements, delimiters read from the ISA.
const tokenize = (text) => {
  const raw = String(text == null ? '' : text).replace(/^﻿/, '');
  const start = raw.indexOf('ISA');
  if (start === -1) return { error: 'This is not an X12 file: there is no ISA header.', code: 'X12_NO_ISA' };
  const body = raw.slice(start);
  if (body.length < ISA_LENGTH) return { error: 'This X12 file is cut short: the ISA header is incomplete.', code: 'X12_SHORT_ISA' };
  const el = body[3];
  const comp = body[104];
  const seg = body[105];
  if (!el || !seg || /[A-Za-z0-9 ]/.test(el) || /[A-Za-z0-9 ]/.test(seg) || el === seg) {
    return { error: 'This X12 file has an unreadable ISA header (its delimiters could not be read).', code: 'X12_BAD_ISA' };
  }
  const segments = body.split(seg)
    .map(s => s.replace(/^[\r\n]+|[\r\n]+$/g, ''))
    .filter(s => s.length)
    .map(s => s.split(el));
  return { segments, delimiters: { element: el, component: comp, segment: seg } };
};

const comps = (value, comp) => String(value == null ? '' : value).split(comp);

// What kind of file is this? Read from the first ST.
const transactionType = (segments) => {
  const st = segments.find(s => s[0] === 'ST');
  return st ? String(st[1] || '') : null;
};

// ── 999 ────────────────────────────────────────────────────────────────────
// IK5 / AK9 codes: A accepted, E accepted with errors, R rejected, M/W/X
// rejected (MAC, content, decrypt). P (AK9) partially accepted.
const ACK_ACCEPTED = new Set(['A', 'E']);

const parse999 = (segments) => {
  const sets = [];
  let cur = null;
  let summary = null;
  for (const s of segments) {
    if (s[0] === 'AK2') {
      cur = { transactionType: s[1] || null, controlNumber: s[2] || null, status: null, accepted: null, errors: [] };
      sets.push(cur);
    } else if (s[0] === 'IK3' && cur) {
      cur.errors.push({ segment: s[1] || null, position: s[2] || null, code: s[4] || null, kind: 'segment' });
    } else if (s[0] === 'IK4' && cur) {
      cur.errors.push({ element: s[1] || null, code: s[3] || null, value: s[4] || null, kind: 'element' });
    } else if (s[0] === 'IK5' && cur) {
      cur.status = s[1] || null;
      cur.accepted = ACK_ACCEPTED.has(cur.status);
      cur = null;
    } else if (s[0] === 'AK9') {
      summary = { status: s[1] || null, included: Number(s[2]) || 0, received: Number(s[3]) || 0, accepted: Number(s[4]) || 0 };
    }
  }
  const ak1 = segments.find(s => s[0] === 'AK1');
  return {
    type: '999',
    groupControlNumber: ak1 ? ak1[2] || null : null,
    sets,
    summary,
    // The whole file was refused when the group says so, or when every set did.
    rejected: summary ? !['A', 'E', 'P'].includes(summary.status) : (sets.length > 0 && sets.every(x => x.accepted === false))
  };
};

// ── 277CA ──────────────────────────────────────────────────────────────────
// STC01-1 claim status category. A1/A2 the claim is in; A3, A4, A6, A7, A8
// it was returned and nothing will be paid until it is corrected and sent
// again. A5 is "split", still in. Anything else is reported as received.
const REJECT_CATEGORIES = new Set(['A3', 'A4', 'A6', 'A7', 'A8']);
const ACCEPT_CATEGORIES = new Set(['A1', 'A2', 'A5']);

const parse277 = (segments, comp) => {
  const claims = [];
  let payerName = null;
  let cur = null;
  let level = null;
  for (const s of segments) {
    if (s[0] === 'HL') { level = s[3] || null; if (level !== 'PT') cur = null; continue; }
    if (s[0] === 'NM1' && s[1] === 'PR' && !payerName) payerName = s[3] || null;
    if (s[0] === 'TRN' && s[1] === '2' && level === 'PT') {
      cur = { controlNumber: s[2] || null, statuses: [], payerClaimNumber: null, serviceDate: null, chargeCents: null };
      claims.push(cur);
      continue;
    }
    if (!cur) continue;
    if (s[0] === 'STC') {
      const c1 = comps(s[1], comp);
      cur.statuses.push({
        category: c1[0] || null, status: c1[1] || null, entity: c1[2] || null,
        date: toIsoDate(s[2]), actionCode: s[3] || null,
        chargeCents: s[4] !== undefined && s[4] !== '' ? toCents(s[4]) : null,
        // A second and third status can ride on STC10 and STC11.
        extra: [s[10], s[11]].filter(Boolean).map(v => { const c = comps(v, comp); return { category: c[0] || null, status: c[1] || null }; }),
        message: s[12] || null
      });
      if (s[4] !== undefined && s[4] !== '' && cur.chargeCents == null) cur.chargeCents = toCents(s[4]);
    } else if (s[0] === 'REF' && s[1] === '1K') {
      cur.payerClaimNumber = s[2] || null;
    } else if (s[0] === 'DTP' && s[1] === '472') {
      cur.serviceDate = toIsoDate(String(s[3] || '').split('-')[0]);
    }
  }
  for (const c of claims) {
    const cats = c.statuses.map(x => x.category);
    c.rejected = cats.some(x => REJECT_CATEGORIES.has(x));
    c.accepted = !c.rejected && cats.some(x => ACCEPT_CATEGORIES.has(x));
  }
  return { type: '277CA', payerName, claims };
};

// ── 835 ────────────────────────────────────────────────────────────────────
// CLP02 claim status. 22 is a reversal of an earlier payment; 4 a denial.
const CLAIM_STATUS_LABELS = Object.freeze({
  1: 'Processed as primary', 2: 'Processed as secondary', 3: 'Processed as tertiary',
  4: 'Denied', 19: 'Processed as primary, forwarded to another payer',
  20: 'Processed as secondary, forwarded to another payer', 21: 'Processed as tertiary, forwarded to another payer',
  22: 'Reversal of previous payment', 23: 'Not our claim, forwarded to another payer', 25: 'Predetermination only'
});

// CAS: group code then up to six (reason, amount, quantity) triplets.
const readCas = (s) => {
  const out = [];
  for (let i = 2; i < s.length; i += 3) {
    if (!s[i]) continue;
    out.push({ group: s[1] || null, reason: s[i], amountCents: toCents(s[i + 1]), quantity: s[i + 2] ? Number(s[i + 2]) : null });
  }
  return out;
};

const parse835 = (segments, comp) => {
  const out = {
    type: '835', payerName: null, payeeName: null, payeeNpi: null,
    paymentMethod: null, paymentCents: null, paymentDate: null, traceNumber: null,
    claims: [], providerAdjustments: []
  };
  let claim = null;
  let line = null;
  let inHeader = true;
  for (const s of segments) {
    const id = s[0];
    if (id === 'BPR') {
      out.paymentCents = toCents(s[2]);
      out.paymentMethod = s[4] || null; // ACH, CHK, NON, BOP, FWT
      out.paymentDate = toIsoDate(s[16]);
    } else if (id === 'TRN' && inHeader) {
      out.traceNumber = s[2] || null;
    } else if (id === 'N1' && s[1] === 'PR') {
      out.payerName = s[2] || null;
    } else if (id === 'N1' && s[1] === 'PE') {
      out.payeeName = s[2] || null;
      if (s[3] === 'XX') out.payeeNpi = s[4] || null;
    } else if (id === 'CLP') {
      inHeader = false;
      line = null;
      claim = {
        controlNumber: s[1] || null, statusCode: String(s[2] || ''),
        statusLabel: CLAIM_STATUS_LABELS[Number(s[2])] || `Status ${s[2] || 'unknown'}`,
        chargeCents: toCents(s[3]), paidCents: toCents(s[4]), patientRespCents: toCents(s[5]),
        filingIndicator: s[6] || null, payerClaimNumber: s[7] || null,
        patientName: null, memberId: null, serviceFrom: null, serviceTo: null, receivedDate: null,
        adjustments: [], remarks: [], lines: []
      };
      out.claims.push(claim);
    } else if (id === 'CAS' && claim) {
      (line ? line.adjustments : claim.adjustments).push(...readCas(s));
    } else if (id === 'NM1' && claim && s[1] === 'QC') {
      claim.patientName = [s[4], s[3]].filter(Boolean).join(' ') || null;
      claim.memberId = s[9] || null;
    } else if ((id === 'MOA' || id === 'MIA') && claim) {
      // MOA03-07 (and MIA05, 20-24) carry remark codes.
      const idx = id === 'MOA' ? [3, 4, 5, 6, 7] : [5, 20, 21, 22, 23];
      for (const i of idx) if (s[i]) claim.remarks.push(s[i]);
    } else if (id === 'DTM' && claim) {
      const d = toIsoDate(s[2]);
      if (line && s[1] === '472') { line.serviceDate = d; }
      else if (!line && s[1] === '232') claim.serviceFrom = d;
      else if (!line && s[1] === '233') claim.serviceTo = d;
      else if (s[1] === '050') claim.receivedDate = d;
    } else if (id === 'SVC' && claim) {
      const proc = comps(s[1], comp);
      line = {
        code: proc[1] || null, modifiers: proc.slice(2, 6).filter(Boolean),
        chargeCents: toCents(s[2]), paidCents: toCents(s[3]), units: s[5] ? Number(s[5]) : 1,
        serviceDate: null, allowedCents: null, adjustments: [], remarks: []
      };
      claim.lines.push(line);
    } else if (id === 'AMT' && line && s[1] === 'B6') {
      line.allowedCents = toCents(s[2]);
    } else if (id === 'LQ' && (s[1] === 'HE' || s[1] === 'RX')) {
      (line ? line.remarks : (claim ? claim.remarks : [])).push(s[2]);
    } else if (id === 'PLB') {
      inHeader = false;
      claim = null; line = null;
      for (let i = 3; i < s.length; i += 2) {
        if (!s[i]) continue;
        const c = comps(s[i], comp);
        out.providerAdjustments.push({ reason: c[0] || null, reference: c[1] || null, amountCents: toCents(s[i + 1]) });
      }
    }
  }
  if (!out.claims.length && !out.providerAdjustments.length && out.paymentCents == null) {
    return { error: 'This 835 carries no payment, no claims and no provider adjustments.', code: 'X12_835_EMPTY' };
  }
  return out;
};

// The one entry point. Returns { type, ... } or { error, code }.
const parseResponseFile = (text) => {
  const t = tokenize(text);
  if (t.error) return t;
  const type = transactionType(t.segments);
  const comp = t.delimiters.component;
  if (type === '999') return parse999(t.segments);
  if (type === '277') return parse277(t.segments, comp);
  if (type === '835') return parse835(t.segments, comp);
  if (type === '837') return { error: 'This is a claim file (837), not a response. Upload it to Availity, not here.', code: 'X12_IS_837' };
  return { error: `This file is an X12 ${type || 'file with no ST segment'}, which the app does not read. Upload a 999, 277CA or 835.`, code: 'X12_UNSUPPORTED' };
};

module.exports = {
  toCents, toIsoDate, tokenize, parseResponseFile,
  parse999, parse277, parse835,
  CLAIM_STATUS_LABELS, REJECT_CATEGORIES, ACCEPT_CATEGORIES
};
