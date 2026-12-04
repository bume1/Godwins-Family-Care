// ============================================================================
// faxCover.js — THE GFC COVER PAGE ON EVERY FAX THE APP SENDS (owner,
// 2026-12-04: "cover page included").
//
// RingRx can draw its own cover, but GFC does not control what it says, and a
// fax carrying health information needs a confidentiality notice on its first
// page. So the app draws the cover itself, puts it in front of the document,
// and tells RingRx not to add a second one.
//
// THE RULES, each for a reason:
//   * NO PATIENT INFORMATION ON THE COVER. It is the page most likely to be
//     read by whoever is standing at the machine. It names the recipient, GFC,
//     the ordering provider (owner, 2026-12-04), the page count and the GFC
//     order number (an order number, which is how a
//     returned result finds its order), and nothing about the patient.
//   * Built to survive a fax: black on white, no grey, 10 pt minimum.
//   * The cover is for the fax only. The chart keeps the requisition as it
//     was, without a cover page.
//
// Pure apart from the PDF libraries.
// ============================================================================

const PDFDocument = require('pdfkit');
const { PDFDocument: LibDoc } = require('pdf-lib');

const CONFIDENTIALITY_NOTICE =
  'CONFIDENTIALITY NOTICE: This fax may contain protected health information that is privileged and ' +
  'confidential under federal and state law, including HIPAA (45 CFR Parts 160 and 164). It is intended ' +
  'only for the person or organization named above. If you are not the intended recipient, you are ' +
  'notified that any review, use, disclosure, copying or distribution of this fax is prohibited. If you ' +
  'received this fax in error, please call the sender at the number above right away and destroy every ' +
  'page you received.';

const clean = (v, max) => {
  const s = v == null ? '' : String(v).replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : '';
};

const formatNumber = (v) => {
  const d = String(v || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : clean(v, 30);
};

// Eastern, always: a cover read in Georgia says Georgia's time.
const easternStamp = (at) => {
  const d = at ? new Date(at) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    timeZone: 'America/New_York', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
  }) + ' ET';
};

// The fields the cover prints, in order. Exported so a test can assert the
// cover carries exactly these and nothing a caller tried to add.
const coverFields = ({ toName, toFax, from, provider, sentBy, subject, totalPages, at }) => {
  const pr = provider || {};
  const providerLine = [clean(pr.name, 80), clean(pr.credential, 20)].filter(Boolean).join(', ');
  const f = from || {};
  return [
    ['To', clean(toName, 80) || 'Records department'],
    ['To fax', formatNumber(toFax)],
    ['From', clean(f.name, 80)],
    ['Phone', formatNumber(f.phone)],
    ['Return fax', f.fax ? formatNumber(f.fax) : 'Not set'],
    ['Provider', providerLine],
    ['Provider NPI', clean(pr.npi, 10)],
    ['Sent by', clean(sentBy, 80)],
    ['Date', easternStamp(at)],
    ['Pages', totalPages ? `${totalPages} including this cover` : ''],
    ['Re', clean(subject, 80)]
  ].filter(([, v]) => v);
};

const buildCoverPage = (input) => new Promise((resolve, reject) => {
  try {
    const doc = new PDFDocument({ size: 'LETTER', margin: 54, info: { Title: 'Fax cover', Producer: 'GFC' } });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const left = 54; const width = 612 - 108;
    const f = input.from || {};

    doc.fillColor('#000000').strokeColor('#000000');
    doc.font('Helvetica-Bold').fontSize(22).text(clean(f.name, 80) || 'Godwins Family Care LLC', left, 60, { width });
    if (f.address) doc.font('Helvetica').fontSize(11).text(clean(f.address, 120), { width });
    doc.moveDown(0.6);
    doc.lineWidth(2).moveTo(left, doc.y).lineTo(left + width, doc.y).stroke();
    doc.moveDown(0.8);
    doc.font('Helvetica-Bold').fontSize(30).text('FAX', left, doc.y, { width });
    doc.moveDown(0.6);

    const labelW = 110;
    for (const [label, value] of coverFields(input)) {
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(13).text(label, left, y, { width: labelW });
      doc.font('Helvetica').fontSize(13).text(value, left + labelW, y, { width: width - labelW });
      doc.moveDown(0.5);
    }

    const note = clean(input.note, 400);
    if (note) {
      doc.moveDown(0.4);
      doc.font('Helvetica-Bold').fontSize(12).text('Message', left, doc.y, { width });
      doc.font('Helvetica').fontSize(12).text(note, left, doc.y, { width });
    }

    // The notice sits in a ruled box at the foot of the page, where a reader
    // looking for it expects it.
    const boxTop = 792 - 54 - 120;
    doc.lineWidth(1.5).rect(left, boxTop, width, 120).stroke();
    doc.font('Helvetica-Bold').fontSize(10.5).text(CONFIDENTIALITY_NOTICE, left + 10, boxTop + 10, { width: width - 20, lineGap: 1 });
    doc.end();
  } catch (e) { reject(e); }
});

// The cover in front of the document. Returns { pdf, totalPages }.
const withCover = async (documentPdf, input) => {
  const body = await LibDoc.load(documentPdf);
  const totalPages = body.getPageCount() + 1;
  const coverBytes = await buildCoverPage({ ...input, totalPages });
  const out = await LibDoc.create();
  const [cover] = await out.copyPages(await LibDoc.load(coverBytes), [0]);
  out.addPage(cover);
  for (const p of await out.copyPages(body, body.getPageIndices())) out.addPage(p);
  return { pdf: Buffer.from(await out.save()), totalPages };
};

module.exports = { CONFIDENTIALITY_NOTICE, coverFields, buildCoverPage, withCover, formatNumber, easternStamp };
