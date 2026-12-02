// ============================================================================
// A DOCUMENT THE OFFICE SENT, SIGNED OR ACKNOWLEDGED IN ONBOARDING
// (owner, 2026-11-09)
// ============================================================================
// The office attaches its own PDF (a contract, a policy) to an onboarding task.
// The employee reads it in the app and acknowledges it or signs it. The copy
// that files to their Documents is the ORIGINAL PDF, untouched, with one page
// appended that records what they did: who, when, how, and the SHA-256 of the
// exact document they were shown, so the copy can be tied to it later.
//
// THE LINES INSIDE THE DOCUMENT (owner, 2026-12-02). When the office's PDF
// has blank lines found and given owners (onboarding/agreementFields.js),
// the signer's own lines are filled too: their drawn signature on each of
// their signature lines, the date on each of their date lines. GFC's lines
// are filled later, when the named signatory countersigns.
// ============================================================================

'use strict';

const crypto = require('crypto');
const { PDFDocument, StandardFonts, rgb, degrees } = require('pdf-lib');
const AF = require('./agreementFields');

const ACTIONS = Object.freeze(['acknowledge', 'sign']);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// Plain text the standard font can draw: anything outside Latin-1 becomes '?'
// rather than throwing halfway through a signature page.
const safe = (s) => String(s == null ? '' : s).replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');

function wrap(text, font, size, width) {
  const words = safe(text).split(/\s+/); const lines = []; let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) > width && line) { lines.push(line); line = w; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * originalPdf: Buffer. Returns { bytes: Buffer, originalSha256 }.
 * record: { action, title, printedName, email, signedAt (ISO), signedAtLabel, ipHash, signaturePng (data URL, sign only) }
 */
async function buildSignedCopy(originalPdf, record) {
  if (!ACTIONS.includes(record.action)) throw new Error('Unknown document action.');
  const originalSha256 = sha256(originalPdf);
  const doc = await PDFDocument.load(originalPdf, { ignoreEncryption: true });
  // Their lines inside the document, filled before the record page is added.
  const mine = record.action === 'sign' ? (record.fields || []).filter(f => f.party === 'hire') : [];
  if (mine.length) {
    await AF.stampFields(doc, mine, 'hire', {
      signaturePng: record.signaturePng || null, name: record.printedName || '',
      dateLabel: record.preview ? AF.dateLabel() : AF.dateLabel(record.signedAt),
      fieldValues: record.fieldValues || {}
    });
  }
  const filledPages = [...new Set(mine.map(f => f.page))].sort((a, b) => a - b);
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const navy = rgb(3 / 255, 61 / 255, 80 / 255);
  // A preview (owner, 2026-11-15): the page they will add by signing, shown
  // beside the document while they sign. Marked in words and across the
  // page so it is never taken for a signed copy; no time, no network hash.
  const preview = !!record.preview;
  let y = 730;
  const line = (text, opts = {}) => {
    const f = opts.bold ? bold : font; const size = opts.size || 11;
    for (const l of wrap(text, f, size, 512)) { page.drawText(l, { x: 50, y, size, font: f, color: opts.color || rgb(0.1, 0.16, 0.2) }); y -= size + 6; }
    y -= opts.gap || 4;
  };
  if (preview) {
    page.drawText('PREVIEW \u00B7 NOT SIGNED', { x: 110, y: 240, size: 46, font: bold, color: rgb(0.75, 0.2, 0.2), opacity: 0.16, rotate: degrees(35) });
    line(`PREVIEW, NOT SIGNED: this page is added when you press ${record.action === 'sign' ? 'Sign' : 'Acknowledge'}.`, { bold: true, size: 10, color: rgb(0.71, 0.27, 0.18), gap: 10 });
  }
  line('Godwins Family Care', { bold: true, size: 13, color: navy });
  line(record.action === 'sign' ? 'Electronic Signature Record' : 'Acknowledgment Record', { bold: true, size: 18, color: navy, gap: 10 });
  line(`Document: ${record.title}`, { bold: true });
  const who = record.printedName || (preview ? 'Your name' : '');
  line(record.action === 'sign'
    ? `${who} signed this document electronically in the Godwins Family Care app.`
    : `${who} confirmed in the Godwins Family Care app that they have read and understood this document.`, { gap: 12 });
  if (record.action === 'sign' && record.signaturePng) {
    const png = AF.trimSignature(Buffer.from(String(record.signaturePng).replace(/^data:image\/png;base64,/, ''), 'base64'));
    const img = await doc.embedPng(png);
    const sc = Math.min(260 / img.width, 70 / img.height, 1); const w = img.width * sc; const h = img.height * sc;
    page.drawImage(img, { x: 50, y: y - h, width: w, height: h });
    y -= h + 6;
    page.drawLine({ start: { x: 50, y }, end: { x: 330, y }, thickness: 0.8, color: rgb(0.5, 0.5, 0.5) });
    y -= 16;
    line('Signature', { size: 9, color: rgb(0.4, 0.4, 0.4), gap: 10 });
  }
  line(`Printed name: ${who}`);
  line(`Account: ${record.email || 'not recorded'}`);
  if (preview) {
    line('Date and time: added when you ' + (record.action === 'sign' ? 'sign' : 'acknowledge'), { gap: 10 });
  } else {
    line(`Date and time: ${record.signedAtLabel || record.signedAt}`);
    line(`Network (hashed): ${record.ipHash || 'not recorded'}`, { gap: 10 });
  }
  if (mine.length) {
    const sig = mine.filter(f => f.kind === 'signature' || f.kind === 'initials').length;
    const dates = mine.filter(f => f.kind === 'date').length;
    const other = mine.length - sig - dates;
    line(`Lines ${preview ? 'this fills' : 'filled'} in the document: ${[sig ? `${sig} signature line${sig === 1 ? '' : 's'}` : '', dates ? `${dates} date line${dates === 1 ? '' : 's'}` : '', other ? `${other} other line${other === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ')}, on page${filledPages.length === 1 ? '' : 's'} ${filledPages.join(', ')}.`, { size: 10, gap: 8 });
  }
  line(`Original document SHA-256: ${originalSha256}`, { size: 9 });
  line(preview
    ? 'The pages before this one are the document exactly as it is shown. This page is added when you ' + (record.action === 'sign' ? 'sign.' : 'acknowledge.')
    : 'The pages before this one are the document exactly as it was shown. This page was added when it was ' + (record.action === 'sign' ? 'signed.' : 'acknowledged.'), { size: 9, color: rgb(0.4, 0.4, 0.4) });
  return { bytes: Buffer.from(await doc.save()), originalSha256, filledPages, recordPage: doc.getPageCount() };
}

// GFC's countersignature (2026-12-02): the office's lines filled on the copy
// the new hire signed, and a second record page saying who countersigned,
// when, and the SHA-256 of the signed copy it was added to.
async function buildCountersignedCopy(signedPdf, record) {
  const signedSha256 = sha256(signedPdf);
  const doc = await PDFDocument.load(signedPdf, { ignoreEncryption: true });
  const theirs = (record.fields || []).filter(f => f.party === 'office');
  await AF.stampFields(doc, theirs, 'office', { signaturePng: record.signaturePng, name: record.printedName, title: record.title || '', dateLabel: AF.dateLabel(record.signedAt) });
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const navy = rgb(3 / 255, 61 / 255, 80 / 255);
  let y = 730;
  const line = (text, opts = {}) => {
    const f = opts.bold ? bold : font; const size = opts.size || 11;
    for (const l of wrap(text, f, size, 512)) { page.drawText(l, { x: 50, y, size, font: f, color: opts.color || rgb(0.1, 0.16, 0.2) }); y -= size + 6; }
    y -= opts.gap || 4;
  };
  line('Godwins Family Care', { bold: true, size: 13, color: navy });
  line('Countersignature Record', { bold: true, size: 18, color: navy, gap: 10 });
  // record.title is the countersigner's job title, never the document's name.
  line(`Document: ${record.documentTitle || ''}`, { bold: true });
  line(`${record.printedName} countersigned this document electronically for Godwins Family Care LLC in the Godwins Family Care app.`, { gap: 12 });
  if (record.signaturePng) {
    const img = await doc.embedPng(AF.trimSignature(Buffer.from(String(record.signaturePng).replace(/^data:image\/png;base64,/, ''), 'base64')));
    const sc = Math.min(260 / img.width, 70 / img.height, 1); const w = img.width * sc; const h = img.height * sc;
    page.drawImage(img, { x: 50, y: y - h, width: w, height: h });
    y -= h + 22;
  }
  line(`Printed name: ${record.printedName}`);
  if (record.title) line(`Title: ${record.title}`);
  line(`Account: ${record.email || 'not recorded'}`);
  line(`Date and time: ${record.signedAtLabel || record.signedAt}`);
  line(`Network (hashed): ${record.ipHash || 'not recorded'}`, { gap: 10 });
  const pages = [...new Set(theirs.map(f => f.page))].sort((a, b) => a - b);
  if (theirs.length) line(`GFC lines filled in the document: ${theirs.length}, on page${pages.length === 1 ? '' : 's'} ${pages.join(', ')}.`, { size: 10, gap: 8 });
  line(`Signed copy SHA-256: ${signedSha256}`, { size: 9 });
  line('The pages before this one are the copy the staff member signed, with GFC\'s lines filled. This page was added when it was countersigned.', { size: 9, color: rgb(0.4, 0.4, 0.4) });
  return { bytes: Buffer.from(await doc.save()), signedSha256 };
}

module.exports = { ACTIONS, sha256, buildSignedCopy, buildCountersignedCopy };
