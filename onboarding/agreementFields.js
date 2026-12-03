// ============================================================================
// THE BLANKS IN AN AGREEMENT, AND WHO FILLS EACH ONE (owner, 2026-12-02)
// ============================================================================
// Owner: "fields such as dates or open fields that are for [the new hire]
// versus the office are able to be reflected ... and they're done. I don't
// want anything to be missed."
//
// Before this, signing added one record page to the end of the PDF and left
// every line inside the agreement blank: the new hire's signature and date
// lines, GFC's countersignature lines, and the offer letter's own date. The
// record page is good evidence; a contract with every signature line empty
// is not a contract anyone wants to file.
//
// So every blank line in a document is FOUND when the office attaches it,
// each is given an owner, and each is FILLED by that owner:
//
//   'hire'   the new hire's signature, date and name lines, stamped when they
//            sign (their drawn signature, the date they signed).
//   'office' GFC's signature and date lines, stamped when the named
//            signatory countersigns in the app.
//   'send'   the document's own date (the offer letter's "Date: ____" above
//            the salutation), stamped with the date it is sent.
//   'later'  a schedule's acknowledgment, completed when the schedule itself
//            is delivered (Schedule 1, the legacy patient list).
//   'skip'   a line the office has decided is left as it is.
//   'unknown' found but not placed. An offer is refused until the office
//            says whose it is, so nothing is missed by default.
//
// Text positions come from pdfjs-dist (the text layer of the PDF as the
// office made it); stamping uses pdf-lib, the same library every signed copy
// in this app is built with.
// ============================================================================
'use strict';

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const PARTIES = Object.freeze(['hire', 'office', 'send', 'later', 'skip', 'unknown']);
const KINDS = Object.freeze(['signature', 'date', 'name', 'title', 'initials', 'text']);
const BLANK = /_{5,}/;

let pdfjsP = null;
const pdfjs = () => (pdfjsP = pdfjsP || import('pdfjs-dist/legacy/build/pdf.mjs'));

// The words of a person's name worth matching on: three letters or more,
// never a title or a test marker.
const STOP = new Set(['dr', 'mr', 'mrs', 'ms', 'miss', 'test', 'the', 'and', 'md', 'mba', 'msn', 'aprn', 'fnp', 'rn', 'lpn', 'np', 'phd', 'dnp', 'lcsw', 'lmsw', 'package']);
function nameTokens(name) {
  return String(name || '').toLowerCase().replace(/[^a-z\s'-]/g, ' ').split(/\s+/)
    .map(t => t.replace(/^['-]+|['-]+$/g, '')).filter(t => t.length >= 3 && !STOP.has(t));
}
const mentions = (text, name) => {
  const words = new Set(nameTokens(text));
  return nameTokens(name).some(t => words.has(t));
};

// The page's text as lines, top to bottom, each with its pieces.
async function readLines(pdfBytes) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(pdfBytes), disableFontFace: true, isEvalSupported: false, useSystemFonts: false, verbosity: 0 }).promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const items = tc.items.filter(it => it && typeof it.str === 'string' && it.str.trim()).map(it => ({
      str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: Math.abs(it.transform[3]) || 10
    }));
    items.sort((a, b) => (b.y - a.y) || (a.x - b.x));
    const lines = [];
    for (const it of items) {
      const line = lines.find(l => Math.abs(l.y - it.y) < 2.5);
      if (line) line.items.push(it); else lines.push({ y: it.y, items: [it] });
    }
    for (const l of lines) { l.items.sort((a, b) => a.x - b.x); l.text = l.items.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim(); }
    lines.sort((a, b) => b.y - a.y);
    pages.push({ page: p, lines, text: lines.map(l => l.text).join('\n') });
  }
  await doc.destroy();
  return pages;
}

function kindOf(label) {
  const l = label.toLowerCase();
  if (/initial/.test(l)) return 'initials';
  if (/sign/.test(l) || !l.trim()) return 'signature';
  if (/date/.test(l)) return 'date';
  if (/name/.test(l)) return 'name';
  if (/title/.test(l)) return 'title';
  return 'text';
}

// Where the blank itself starts inside its piece of text. The piece is laid
// out in a proportional font, so this is an estimate from the share of the
// characters before the first underscore; the stamp is offset a little to
// clear the label either way.
function blankGeometry(item, which) {
  const m = which || (() => { const x = item.str.match(BLANK); return x ? { index: x.index, len: x[0].length } : null; })();
  const at = m ? m.index : 0;
  const len = item.str.length || 1;
  const blankChars = m ? m.len : len;
  // Underscores run wider than the average letter, so weight them.
  const allBlank = (item.str.match(new RegExp(BLANK.source, 'g')) || []).join('').length;
  const unit = item.w / ((len - allBlank) * 1 + allBlank * 1.1 || 1);
  const atW = (() => { const pre = item.str.slice(0, at); const u = (pre.match(/_/g) || []).length; return (pre.length - u) + u * 1.1; })();
  const x = item.x + atW * unit;
  return { x: Math.round(x * 10) / 10, y: Math.round(item.y * 10) / 10, w: Math.round(Math.max(40, blankChars * 1.1 * unit) * 10) / 10 };
}

/**
 * Finds every blank line and decides whose it is.
 * people: { hireName, officeNames: [names of the office's signatories] }
 * Returns [{ id, page, kind, party, label, context, x, y, w }].
 */
const PLAIN_DATE = /^(?:date|dated|date signed|signature date|signed on|effective date|date of (?:this )?(?:letter|agreement|offer|document))?$/i;

async function detectFields(pdfBytes, people = {}) {
  const pages = await readLines(pdfBytes);
  const hireName = people.hireName || '';
  const officeNames = (people.officeNames || []).filter(Boolean);
  const isOfficeText = (t) => /\btitle:/i.test(t) || officeNames.some(n => mentions(t, n)) || /godwins family care llc/i.test(t);
  const fields = [];
  for (const pg of pages) {
    const { lines } = pg;
    const scheduleOrExhibitAck = /^\s*schedule\s+\d+\b/im.test(pg.text) && /acknowledged|complete and accurate/i.test(pg.text);
    // A block starts at a signature line (labelled or bare) and runs over the
    // lines just below it until a gap or the next signature line.
    const isSigLine = (l) => BLANK.test(l.text) && kindOf(l.text.split(BLANK)[0]) === 'signature';
    const blockOf = (i) => {
      let start = -1;
      for (let k = i; k >= 0 && k >= i - 4; k--) {
        if (k < i && lines[k + 1] && (lines[k].y - lines[k + 1].y) > 30) break;
        if (isSigLine(lines[k])) { start = k; break; }
      }
      if (start === -1) return null;
      const out = [lines[start]];
      for (let k = start + 1; k < lines.length && k <= start + 5; k++) {
        if ((lines[k - 1].y - lines[k].y) > 30 || isSigLine(lines[k])) break;
        out.push(lines[k]);
      }
      // The line or two above: "GODWINS FAMILY CARE LLC", "CLINICIAN", "Warmly,".
      const above = [];
      for (let k = start - 1; k >= 0 && k >= start - 2; k--) {
        if ((lines[k].y - lines[k + 1].y) > 30) break;
        above.push(lines[k]);
      }
      return { lines: out, above };
    };
    lines.forEach((line, i) => {
      for (const item of line.items) {
        if (!BLANK.test(item.str)) continue;
        // One piece of text can hold more than one blank ("Signature: ____
        // Date: ____"), so every blank in it is its own line (2026-12-02).
        const blanks = []; const re = new RegExp(BLANK.source, 'g'); let bm;
        while ((bm = re.exec(item.str))) blanks.push({ index: bm.index, len: bm[0].length });
        blanks.forEach((bl, bi) => {
        // The label is whatever precedes the blank: the earlier pieces of the
        // line for the first blank, the text since the previous blank after that.
        const prevEnd = bi ? blanks[bi - 1].index + blanks[bi - 1].len : 0;
        const before = bi ? '' : line.items.filter(x => x.x < item.x).map(x => x.str).join(' ');
        const label = (before + ' ' + item.str.slice(prevEnd, bl.index)).replace(/\s+/g, ' ').trim().replace(/[\s:|]+$/, '');
        const kind = kindOf(label);
        // A date line that names something ("License expiration date",
        // "Date of birth", "Training completed on date") is a date the signer
        // TYPES, never today's date stamped in (2026-12-02: a licence expiry
        // filled with the signing date would be a false statement in a
        // signed record). Only a plain "Date" / "Dated" / "Date signed" is
        // stamped with the day it is signed or sent.
        const typedDate = kind === 'date' && !PLAIN_DATE.test(label);
        const g = blankGeometry(item, bl);
        let party = 'unknown'; let context = '';
        const block = blockOf(i);
        const ownText = block ? block.lines.map(l => l.text).join(' | ') : '';
        // A heading just above the block ("GODWINS FAMILY CARE LLC",
        // "CLINICIAN", "ACCEPTED AND AGREED:"), never the previous block's lines.
        const heading = block && block.above[0] && !BLANK.test(block.above[0].text) && !/:\s*\S/.test(block.above[0].text) ? block.above[0].text : '';
        // "Approved by:" a few lines up is the document's own approval (a
        // policy's adoption by its owners), never a line for the person signing.
        const approval = (() => { for (let k = i; k >= 0 && k >= i - 8; k--) { if (/^\s*approved by\b/i.test(lines[k].text)) return true; if (k < i && /^\s*\d+(\.\d+)*\s+[A-Z]/.test(lines[k].text) && !BLANK.test(lines[k].text)) break; } return false; })();
        if (scheduleOrExhibitAck) { party = 'later'; context = 'Schedule acknowledgment'; }
        else if (approval) { party = 'skip'; context = 'Document approval, not for the signer'; }
        else if (/\b(clinician|employee|personnel|examiner|contractor|new hire|staff member)\b/i.test(label)) { party = 'hire'; context = label; }
        else if (/\b(gfc|company|employer)\b/i.test(label)) { party = 'office'; context = label; }
        else if (block) {
          // The printed name in the block (or the name under a bare line).
          const named = block.lines.slice(1).map(l => l.text).find(t => /printed name|^name:/i.test(t)) ||
            block.lines.slice(1).map(l => l.text).find(t => !BLANK.test(t)) || '';
          // A printed-name line that is still blank names nobody.
          context = BLANK.test(named) ? '' : named.replace(/^printed name:?\s*/i, '').replace(/^\|\s*/, '').trim();
          const hireNamed = hireName && mentions(named, hireName) && !officeNames.some(n => mentions(named, n));
          if (hireNamed) party = 'hire';
          else if (isOfficeText(ownText) || /godwins family care|\bgfc\b|company|employer|supervisor/i.test(heading)) party = 'office';
          else if (/\b(clinician|employee|personnel|examiner|contractor|accepted and agreed)\b/i.test(heading)) party = 'hire';
          else if (hireName && mentions(ownText, hireName)) party = 'hire';
          else {
            // The block's own signature line says whose it is ("Employee
            // signature ____" above "Printed name ____" and "Date ____"), so
            // the lines under it belong to the same person (2026-12-02).
            const sigLabel = block.lines[0].text.split(BLANK)[0];
            if (/\b(clinician|employee|personnel|examiner|contractor|new hire|staff member)\b/i.test(sigLabel)) party = 'hire';
            else if (/\b(gfc|company|employer|supervisor)\b/i.test(sigLabel)) party = 'office';
          }
        } else if (kind === 'date' && !typedDate) {
          // A plain "Date: ____" with no signature above it is the
          // document's own date.
          party = 'send'; context = 'Date of the document';
        }
        // Clear space above the line, so a signature can rise into it without
        // running over the text above (a "Supervisor" heading, a clause).
        const above = lines[i - 1];
        const room = above ? Math.round((above.y - line.y - Math.max(...above.items.map(x => x.h || 10)) * 0.25) * 10) / 10 : 40;
        fields.push(Object.assign({ id: `p${pg.page}-${Math.round(g.y)}-${Math.round(g.x)}`, page: pg.page, kind, party, label: label || 'Signature line', context, x: g.x, y: g.y, w: g.w, room }, typedDate ? { entry: true } : {}));
        });
      }
    });
  }
  return fields;
}

// The office's choices on top of what was found. Only a known party for a
// field that exists; anything else is ignored.
function applyPlan(fields, plan) {
  const p = plan && typeof plan === 'object' ? plan : {};
  return fields.map(f => (PARTIES.includes(p[f.id]) && p[f.id] !== 'unknown' ? Object.assign({}, f, { party: p[f.id], assignedBy: 'office' }) : f));
}

// A document only the signer signs, with no send step (a GFC policy): a
// signature block nobody else is named on is theirs, a "version" line takes
// the document's version, any other free-text line is theirs to type, and a
// date "of the document" has nobody to date it. Lines already placed stay.
function signerOnlyPlan(fields, { version } = {}) {
  return (fields || []).map(f => {
    if (f.party === 'send') return Object.assign({}, f, { party: 'skip', context: f.context || 'Not filled at signing' });
    if (f.party !== 'unknown') return f;
    if (f.kind === 'text' && /version/i.test(f.label) && version) return Object.assign({}, f, { party: 'hire', value: String(version), context: 'Filled with the document version' });
    return Object.assign({}, f, { party: 'hire' });
  });
}

// The free-text lines the signer types themselves, for the signing screen.
// A named date ("License expiration date") is one of them, entered with a
// date picker; a plain signing date is stamped, never typed.
const isTypedLine = (f) => f.kind === 'text' || (f.kind === 'date' && f.entry === true);
function signerInputs(fields) {
  return (fields || []).filter(f => f.party === 'hire' && isTypedLine(f) && (f.value == null || f.value === ''))
    .map(f => ({ id: f.id, label: f.label || 'Entry', page: f.page, type: f.kind === 'date' ? 'date' : 'text' }));
}

// "2027-06-30" from a date picker, as "June 30, 2027". Read as a calendar
// date, never an instant, so no time zone can move it a day.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function typedDateLabel(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || '').trim());
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (y < 1900 || y > 2200 || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return `${MONTHS[mo - 1]} ${d}, ${y}`;
}

// Checks what the signer typed: every input answered, nothing else kept.
function cleanValues(fields, raw) {
  const out = {}; const missing = [];
  const given = raw && typeof raw === 'object' ? raw : {};
  const invalid = [];
  for (const inp of signerInputs(fields)) {
    const v = String(given[inp.id] == null ? '' : given[inp.id]).replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!v) { missing.push(inp.label); continue; }
    if (inp.type === 'date') {
      // Already formatted (a preview round trip) or a picker value.
      const label = typedDateLabel(v) || (/^[A-Z][a-z]+ \d{1,2}, \d{4}$/.test(v) && MONTHS.includes(v.split(' ')[0]) ? v : null);
      if (!label) { invalid.push(inp.label); continue; }
      out[inp.id] = label;
    } else out[inp.id] = v;
  }
  return { values: out, missing, invalid };
}

// What the office is shown, counted.
function summarize(fields) {
  const by = (party) => fields.filter(f => f.party === party).length;
  return { total: fields.length, hire: by('hire'), office: by('office'), send: by('send'), later: by('later'), skip: by('skip'), unknown: by('unknown') };
}

const pngOf = (dataUrl) => Buffer.from(String(dataUrl || '').replace(/^data:image\/png;base64,/, ''), 'base64');

// A drawn signature arrives as the whole signing pad: a wide canvas with the
// ink in a small part of it. Scaled to a signature line as it is, the ink
// shrinks to a few points high (2026-12-02). Cropping to the ink first lets
// it fill the line. Anything unreadable is returned as it came.
function trimSignature(buf) {
  try {
    const { PNG } = require('pngjs');
    const png = PNG.sync.read(buf);
    const { width: w, height: h, data } = png;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const ink = data[i + 3] > 24 && (data[i] < 200 || data[i + 1] < 200 || data[i + 2] < 200);
        if (ink) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
    }
    if (x1 < 0) return buf;
    const pad = Math.max(2, Math.round(Math.min(w, h) * 0.02));
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
    if (x0 === 0 && y0 === 0 && x1 === w - 1 && y1 === h - 1) return buf;
    const out = new PNG({ width: x1 - x0 + 1, height: y1 - y0 + 1 });
    PNG.bitblt(png, out, x0, y0, out.width, out.height, 0, 0);
    return PNG.sync.write(out);
  } catch (e) { return buf; }
}

/**
 * Stamps the fields that belong to `party` onto the PDF.
 * values: { signaturePng, name, title, dateLabel, initials }
 * Returns the PDFDocument (caller saves) when given one, else bytes.
 */
async function stampFields(docOrBytes, fields, party, values = {}) {
  const doc = docOrBytes instanceof PDFDocument ? docOrBytes : await PDFDocument.load(docOrBytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const ink = rgb(0.05, 0.12, 0.35);
  let sigImg = null;
  if (values.signaturePng && /^data:image\/png;base64,/.test(values.signaturePng)) sigImg = await doc.embedPng(trimSignature(pngOf(values.signaturePng)));
  const pages = doc.getPages();
  const mine = (fields || []).filter(f => f.party === party);
  for (const f of mine) {
    const page = pages[f.page - 1];
    if (!page) continue;
    const x = f.x + 4; const baseY = f.y + 2;
    const text = (t, size = 10) => page.drawText(String(t).replace(/[^\x20-\x7E\xA0-\xFF]/g, '?'), { x, y: baseY, size, font, color: ink });
    if (f.kind === 'signature' || f.kind === 'initials') {
      if (!sigImg) { if (values.name) text(`/s/ ${values.name}`); continue; }
      const room = Number.isFinite(f.room) ? f.room - 3 : 18; const maxH = Math.max(10, Math.min(f.kind === 'initials' ? 14 : 22, room)); const maxW = Math.max(40, Math.min(f.w - 8, f.kind === 'initials' ? 60 : 170));
      const scale = Math.min(maxH / sigImg.height, maxW / sigImg.width);
      page.drawImage(sigImg, { x, y: f.y - 1, width: sigImg.width * scale, height: sigImg.height * scale });
    } else if (f.kind === 'date' && f.entry === true && party === 'hire') {
      // A named date the signer entered. Never today's date in its place.
      const v = f.value != null && f.value !== '' ? f.value : (values.fieldValues || {})[f.id];
      if (v) text(String(v).slice(0, 80));
    } else if (f.kind === 'date') { if (values.dateLabel) text(values.dateLabel); }
    else if (f.kind === 'name') { if (values.name) text(values.name); }
    else if (f.kind === 'title') { if (values.title) text(values.title); }
    else {
      // A free-text line ("Training completed on", "Handbook version
      // received"): the value set for it, or what the signer typed. Never
      // their name by default (2026-12-02).
      const v = f.value != null && f.value !== '' ? f.value : (values.fieldValues || {})[f.id];
      if (v) text(String(v).slice(0, 80));
    }
  }
  if (docOrBytes instanceof PDFDocument) return doc;
  return Buffer.from(await doc.save());
}

// "December 2, 2026", in Georgia.
const dateLabel = (iso) => new Date(iso || Date.now()).toLocaleDateString('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'long', day: 'numeric' });

module.exports = { PARTIES, KINDS, trimSignature, nameTokens, mentions, readLines, detectFields, applyPlan, summarize, stampFields, dateLabel, signerOnlyPlan, signerInputs, cleanValues, typedDateLabel };
