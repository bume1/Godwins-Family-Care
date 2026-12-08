'use strict';
// Files attached to an order (a face-to-face note, a prior report) travel with
// its requisition, after the letter, in the order they were attached
// (owner, 2026-12-08: a referral goes out with its F2F note). A PDF goes as
// it is; a JPEG or PNG becomes one Letter page. A file that cannot be read is
// reported by name, never dropped quietly: the fax route refuses to send
// without it.
const { PDFDocument } = require('pdf-lib');

const LETTER = [612, 792];
const MARGIN = 36;

const sniff = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;
  if (buf.slice(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (buf[0] === 0x89 && buf.slice(1, 4).toString('latin1') === 'PNG') return 'png';
  return null;
};

const toPdfBuffer = async (buf) => {
  const kind = sniff(buf);
  if (kind === 'pdf') {
    await PDFDocument.load(buf, { ignoreEncryption: true }); // throws when unreadable
    return buf;
  }
  if (kind === 'jpg' || kind === 'png') {
    const doc = await PDFDocument.create();
    const img = kind === 'jpg' ? await doc.embedJpg(buf) : await doc.embedPng(buf);
    const page = doc.addPage(LETTER);
    const maxW = LETTER[0] - MARGIN * 2;
    const maxH = LETTER[1] - MARGIN * 2 - 40; // room for the identifier strips
    const s = Math.min(maxW / img.width, maxH / img.height, 1);
    const w = img.width * s; const h = img.height * s;
    page.drawImage(img, { x: (LETTER[0] - w) / 2, y: (LETTER[1] - h) / 2, width: w, height: h });
    return Buffer.from(await doc.save());
  }
  throw new Error('not a PDF, JPEG or PNG');
};

// download(file) -> Buffer. Returns { buffers, included, failed }.
const collectOrderFiles = async (order, download) => {
  const buffers = []; const included = []; const failed = [];
  for (const f of ((order && order.orderFiles) || [])) {
    if (!f) continue;
    const name = f.label || f.fileName || 'attached file';
    try {
      if (!f.driveFileId) throw new Error('no stored copy');
      const buf = await download(f);
      buffers.push(await toPdfBuffer(buf));
      included.push(name);
    } catch (e) {
      failed.push({ name, reason: e && e.message ? e.message : 'could not be read' });
    }
  }
  return { buffers, included, failed };
};

module.exports = { toPdfBuffer, collectOrderFiles, sniff };
