// ============================================================================
// miaKnowledge.js — what Mia knows about how GFC runs (owner, 2026-12-02)
// ============================================================================
// "I want her to have a complete knowledge of her systems, and to be able to
// teach them back." Mia answers from GFC's own approved documents: the policy
// manuals, the SOP sets, the training library and the app guides, read live
// from their canonical Drive copies (the same list the Training Library uses,
// onboarding/sources.js, so a Super Admin's swapped link is followed here
// too). Nothing is copied into the database; the index lives in memory and is
// rebuilt when a document's Drive checksum changes.
//
// No model is involved in finding an answer: a plain word search picks the
// passages, and Mia (on Nuance) reads them. These are policy documents with no
// patient information in them. Two things are still removed before a passage
// leaves the server, because Nuance ends a call on a phone number in a tool
// result: phone numbers, and any long run of digits.
//
// Mia's memory of each staff member (what they asked about, what she taught
// them) is kept here too, in the app, never on Nuance. Notes are short and
// refused when they look like they carry a patient detail.
// ============================================================================

'use strict';

const { SOURCES } = require('./onboarding/sources');
const D = require('./onboarding/documentText');
// A PDF's text layer, line by line (the same reader the offer signer uses).
const readPdfLines = (buf) => require('./onboarding/agreementFields').readLines(buf);

// Retired documents Mia must not teach from.
const EXCLUDED = new Set(['GUSTO_RECORDS_GUIDE', 'ADMIN_SOPS_SET3']);
const MEMORY = 'mia_memory';
const MEMORY_PER_PERSON = 40;
const MEMORY_IN_PROMPT = 8;
const NOTE_MAX = 240;
const CHUNK_CHARS = 1100;

const STOP = new Set(('a an and are as at be by can do does for from has have how i if in is it its me my of on or our '
  + 'should so that the their them then there this to us was we what when where which who why will with you your '
  + 'gfc godwins family care please tell show walk teach').split(' '));

function stem(w) {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}
function words(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/)
    .filter(w => w.length > 1 && !STOP.has(w)).map(stem);
}

// A heading: short, not a sentence, and numbered or styled like one.
const HEADING = /^((\d+(\.\d+)*\.?|[A-Z]\.\d+(\.\d+)*|SOP[-\s][A-Z0-9-]+|TRN-\d+|Section\s+\d+|Module\s+\d+|Part\s+[A-Z0-9]+|Step\s+\d+)\b|^[A-Z][A-Z0-9 ,&/()-]{5,}$)/;
const isHeading = (l) => l.length <= 110 && !/[.;:]$/.test(l) && HEADING.test(l);

/** Split a document's lines into passages, each carrying its nearest heading. */
function chunk(lines, meta) {
  const out = [];
  let heading = meta.title;
  let buf = [];
  let size = 0;
  const flush = () => {
    const text = buf.join('\n').trim();
    if (text) out.push({ source: meta.key, document: meta.title, docNumber: meta.docNumber || null, heading, text });
    buf = []; size = 0;
  };
  for (const raw of lines || []) {
    const l = String(raw || '').trim();
    if (!l) continue;
    if (isHeading(l)) { flush(); heading = l; buf.push(l); size += l.length; continue; }
    if (size + l.length > CHUNK_CHARS && size > 200) { flush(); buf.push(`(${heading}, continued)`); }
    buf.push(l); size += l.length + 1;
  }
  flush();
  return out;
}

/** An index over passages: word counts for a simple BM25 search. */
function buildIndex(passages) {
  const docs = passages.map(p => {
    const body = words(p.text);
    const head = words(`${p.heading} ${p.document}`);
    const tf = new Map();
    for (const w of body) tf.set(w, (tf.get(w) || 0) + 1);
    for (const w of head) tf.set(w, (tf.get(w) || 0) + 3); // a word in the heading counts more
    return { p, tf, len: body.length + head.length * 3 };
  });
  const df = new Map();
  for (const d of docs) for (const w of d.tf.keys()) df.set(w, (df.get(w) || 0) + 1);
  const avg = docs.reduce((s, d) => s + d.len, 0) / (docs.length || 1);
  return { docs, df, avg, n: docs.length };
}

// Everyday words staff say, and the words the documents use for the same
// thing. A question is widened with these before the search, so "who do I
// tell if a patient is hurt" finds "Notify by phone" and "injury".
const SAY_ALSO = Object.freeze({
  tell: ['notify', 'report'], call: ['notify', 'phone'], text: ['notify', 'message'], let: ['notify'],
  hurt: ['injury', 'incident'], injured: ['injury', 'incident'], fell: ['fall'], fall: ['incident'],
  sick: ['illness', 'callout'], late: ['tardy', 'lateness'], off: ['pto', 'leave'], vacation: ['pto', 'leave'],
  paid: ['pay', 'payroll'], paycheck: ['pay', 'payroll'], money: ['pay'],
  boss: ['supervisor', 'manager'], mistake: ['error', 'incident'], quit: ['resignation'], fired: ['termination'],
  abuse: ['neglect', 'mandatory'], hours: ['time', 'timesheet'], shift: ['schedule'], login: ['sign', 'password']
});

function search(index, query, limit = 3) {
  if (!index || !index.n) return [];
  const asked = [...new Set(words(query))];
  if (!asked.length) return [];
  // Each word they said, with the document words that mean the same thing.
  const groups = asked.map(w => ({ own: w, also: (SAY_ALSO[w] || []).map(stem).filter(x => x !== w) }));
  const k1 = 1.4; const b = 0.75;
  const idf = (w) => Math.log(1 + (index.n - index.df.get(w) + 0.5) / (index.df.get(w) + 0.5));
  const part = (d, w) => { const f = d.tf.get(w); return f ? idf(w) * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.len / index.avg)) : 0; };
  const scored = [];
  for (const d of index.docs) {
    let s = 0; let covered = 0;
    for (const g of groups) {
      // A word they said counts fully; a word that means the same, half.
      const best = Math.max(part(d, g.own), ...g.also.map(w => 0.5 * part(d, w)));
      if (best > 0) { s += best; covered++; }
    }
    // Belt and braces: BM25 already favours a passage that answers more of the
    // question, and no test case found ranks differently without this factor.
    if (s > 0) scored.push({ s: s * (covered / groups.length), d });
  }
  scored.sort((a, b2) => b2.s - a.s);
  return scored.slice(0, limit).map(x => x.d.p);
}

/** What may leave the server for Nuance: no phone numbers, no long digit runs. */
function scrub(text) {
  return String(text || '')
    .replace(/\+?1?[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, '[the number is in the app]')
    .replace(/\d{7,}/g, '[number in the app]');
}

function answerFor(index, query) {
  const hits = search(index, query, 4);
  return {
    found: hits.length > 0,
    passages: hits.map(p => ({ document: p.document, section: p.heading, text: scrub(p.text).slice(0, 1600) }))
  };
}

// Current documents in Drive (Policies & Procedures / Current) that the
// Training Library does not list yet. Reviewed against the folder on
// 2026-12-02. The file type is read from Drive at build time; the one given
// here is only a fallback.
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const EXTRA_SOURCES = Object.freeze([
  { key: 'ADMIN_SOPS_SET8', title: 'SOP-PAY-08 and 09 · Contractor Time and Payment, Office', driveFileId: '14kUHiFEoIR-F7_RyK_dKTzNNAv1z2NS9', mimeType: DOCX },
  { key: 'ADMIN_SOPS_SET10', title: 'SOP-PAY-11 and 10 · Sending Pay Through PNC PINACLE', driveFileId: '1vc56o6YyfHNKgO4-qWxc0t6ETRzzjdy_', mimeType: DOCX },
  { key: 'SOP_PAY_07', title: 'SOP-PAY-07 Contractor Time and Pay', driveFileId: '1IQgzi_sOlNbkGCK7BqxYm4phS2MOMJsr', mimeType: DOCX },
  { key: 'SOP_SCH_01', title: 'SOP-SCH-01 Staff Schedule and Availability', driveFileId: '19SyYCZ5KOGd5MhbRRp5CQ4eXyLFlSPt5', mimeType: DOCX },
  { key: 'SOP_INC_01', title: 'SOP-INC-01 Incidents and Near Misses', driveFileId: '1lHasMLmH323bbmHZagSGCpIGKjzHY--6', mimeType: DOCX },
  { key: 'SOP_RPT_01', title: 'SOP-RPT-01 Mandatory Reporting', driveFileId: '1HN3l8a_ISz0RoSt2YhA2zKp7tXhpwzNk', mimeType: DOCX },
  { key: 'EMPLOYEE_HANDBOOK', title: 'Employee Handbook', driveFileId: '1ElUSh7DrndmdPPOnrThCJlPolyDK-LRu', mimeType: DOCX },
  { key: 'CODE_OF_CONDUCT', title: 'Staff Code of Conduct', driveFileId: '1WnFWH0xpec_wO3SpE_75OCnf2JnB3IsB', mimeType: DOCX },
  { key: 'CODE_OF_CONDUCT_FIELD', title: 'Code of Conduct Field Addendum', driveFileId: '1ouYGN0jUEZ3NfvfCALumIUeDXhN1gKBG', mimeType: DOCX },
  { key: 'REGULATORY_REFERENCE', title: 'Regulatory Compliance Reference', driveFileId: '1jJQSsrs1rEoEcNRNghINouwAZGct2hrjLM-betf7Du8', mimeType: 'application/vnd.google-apps.document' }
].map(Object.freeze));

/** The documents Mia reads: the Training Library's list plus the extras. */
function sourceList() {
  const seen = new Set();
  const out = [];
  for (const s of [...Object.values(SOURCES), ...EXTRA_SOURCES]) {
    if (!s || EXCLUDED.has(s.key) || !s.driveFileId || seen.has(s.driveFileId)) continue;
    seen.add(s.driveFileId);
    out.push(s);
  }
  return out;
}

/**
 * Reads every source from Drive and keeps an index in memory, rebuilt only
 * when a document's checksum changes. A document that cannot be read is
 * reported by name, never treated as empty.
 */
function createKnowledge({ drive, now = () => new Date().toISOString() }) {
  const cache = new Map(); // key -> { stamp, passages }
  let index = null;
  let status = { builtAt: null, documents: [], unreadable: [] };
  let building = null;

  async function linesFor(src) {
    const fp = await drive.getFileFingerprint(src.driveFileId);
    const mime = fp.mimeType || src.mimeType || '';
    const stamp = fp.md5Checksum || `${fp.modifiedTime}:${fp.version}`;
    const hit = cache.get(src.key);
    if (hit && hit.stamp === stamp) return hit;
    let lines;
    if (/google-apps\.document/.test(mime)) {
      if (typeof drive.exportFileBuffer !== 'function') throw new Error('Google Docs export is not available');
      lines = D.htmlToLines(await drive.exportFileBuffer(src.driveFileId, 'text/html'));
    } else if (/html/.test(mime) || /wordprocessingml/.test(mime)) {
      lines = D.toLines(await drive.downloadFileBuffer(src.driveFileId), mime);
    } else if (/pdf/.test(mime)) {
      const pages = await readPdfLines(await drive.downloadFileBuffer(src.driveFileId));
      lines = pages.flatMap(p => p.lines.map(l => l.text));
    } else {
      throw new Error(`Mia cannot read this kind of file yet (${mime || 'unknown type'})`);
    }
    const value = { stamp, passages: chunk(lines, src) };
    cache.set(src.key, value);
    return value;
  }

  async function build() {
    const documents = []; const unreadable = []; let passages = [];
    for (const src of sourceList()) {
      try {
        const v = await linesFor(src);
        passages = passages.concat(v.passages);
        documents.push({ key: src.key, title: src.title, passages: v.passages.length });
      } catch (e) {
        const reason = drive.describeDriveError ? drive.describeDriveError(e).reason : (e && e.message) || 'unknown';
        unreadable.push({ key: src.key, title: src.title, reason });
      }
    }
    index = buildIndex(passages);
    status = { builtAt: now(), documents, unreadable };
    if (unreadable.length) console.warn(`[MIA] ${unreadable.length} document(s) could not be read: ${unreadable.map(u => u.title).join('; ')}`);
    return status;
  }

  function refresh() {
    if (!building) building = build().finally(() => { building = null; });
    return building;
  }

  async function ask(query) {
    if (!index) await refresh();
    return answerFor(index, query);
  }

  return { ask, refresh, status: () => status };
}

// ---- memory -----------------------------------------------------------------
// Looks like a patient detail, or anything Nuance would end a call over.
const PATIENT_HINT = /\b(dob|date of birth|mrn|medical record|ssn|social security|diagnos|medication|address)\b|\d{3}[\s.-]?\d{3}[\s.-]?\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4}|\b\d{5,}\b/i;

function cleanNote({ topic, note }) {
  const t = String(topic || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const n = String(note || '').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX);
  if (!t && !n) return { error: 'Nothing to remember.' };
  if (PATIENT_HINT.test(`${t} ${n}`)) return { error: 'That looks like it has a patient detail or a number in it, so it was not saved. Keep notes to what was learned.' };
  return { topic: t || 'General', note: n };
}

function addMemory(all, userId, entry, at) {
  const out = Object.assign({}, all || {});
  const mine = (out[userId] || []).slice();
  mine.push({ at, kind: entry.kind || 'note', topic: entry.topic, note: entry.note || '' });
  out[userId] = mine.slice(-MEMORY_PER_PERSON);
  return out;
}

/** The lines added to Mia's prompt for this person: newest few, no ids. */
function memoryForPrompt(entries) {
  const list = (entries || []).slice(-MEMORY_IN_PROMPT);
  if (!list.length) return '';
  return 'What you remember from earlier calls with this staff member, oldest first: '
    + list.map(e => `${String(e.at || '').slice(0, 10)} ${e.kind === 'asked' ? 'asked about' : 'learned'} ${e.topic}${e.note ? ` (${e.note})` : ''}`).join('; ')
    + '. Use it to pick up where you left off, and do not repeat what they already know unless they ask.';
}

module.exports = {
  EXCLUDED, EXTRA_SOURCES, MEMORY, MEMORY_PER_PERSON, MEMORY_IN_PROMPT, NOTE_MAX,
  SAY_ALSO, words, chunk, isHeading, buildIndex, search, scrub, answerFor, sourceList, createKnowledge,
  cleanNote, addMemory, memoryForPrompt
};
