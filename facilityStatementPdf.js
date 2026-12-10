// ============================================================================
// facilityStatementPdf.js — a facility partner's monthly statement / invoice
// as a PDF (owner, 2026-12-10). Dates and amounts only: a visit day is a date,
// never a person.
// ============================================================================
'use strict';

const PDFDocument = require('pdfkit');
const path = require('path');
const fs = require('fs');
const fp = require('./facilityPartners');

const NAVY = '#033D50', GOLD = '#A9853A', INK = '#1a2a32', MUTED = '#5b6b73';
const LOGO = path.join(__dirname, 'public', 'brand', 'logo-full-color-transparent.png');
const prettyDay = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const prettyInstant = (iso) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' }) : '');

function makeStatementPdf(inv, partner) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 56 });
    const chunks = [];
    doc.on('data', c => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject);
    const W = doc.page.width - 112;
    if (fs.existsSync(LOGO)) { try { doc.image(LOGO, 56, 48, { height: 46 }); } catch (_) { /* no logo */ } }
    doc.font('Helvetica-Bold').fontSize(18).fillColor(NAVY).text('Space Use Statement', 56, 56, { width: W, align: 'right' });
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(`${fp.monthLabel(inv.month)}  ·  ${inv.invoiceNo || ''}`, { width: W, align: 'right' });
    doc.moveTo(56, 112).lineTo(56 + W, 112).lineWidth(1.5).strokeColor(GOLD).stroke();

    let y = 126;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(GOLD).text('FROM', 56, y).text('TO', 56 + W / 2, y);
    doc.font('Helvetica').fontSize(10.5).fillColor(INK)
      .text('Godwins Family Care LLC\n4300 Paces Ferry Rd SE, Ste 500\nAtlanta, GA 30339', 56, y + 13, { width: W / 2 - 10 })
      .text([partner && partner.name, partner && partner.contactName, partner && partner.spaceLabel].filter(Boolean).join('\n'), 56 + W / 2, y + 13, { width: W / 2 });
    y += 76;
    doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(`Rate: ${inv.rateLabel || ''}`, 56, y, { width: W });
    y += 22;

    // Table
    const col = [56, 56 + W * 0.55, 56 + W];
    doc.rect(56, y, W, 20).fill('#F1ECE2');
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(NAVY).text('Visit day', col[0] + 8, y + 6).text('Amount', col[1], y + 6, { width: col[2] - col[1] - 8, align: 'right' });
    y += 24;
    doc.font('Helvetica').fontSize(10.5).fillColor(INK);
    const row = (label, cents, bold) => {
      if (y > doc.page.height - 120) { doc.addPage(); y = 56; }
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').text(label, col[0] + 8, y, { width: col[1] - col[0] - 16 })
        .text(fp.usd(cents), col[1], y, { width: col[2] - col[1] - 8, align: 'right' });
      y += 18;
    };
    for (const l of inv.lines || []) row(prettyDay(l.date), l.amountCents);
    for (const a of inv.adjustments || []) row(`Adjustment: ${a.description}`, a.amountCents);
    doc.moveTo(56, y + 2).lineTo(56 + W, y + 2).lineWidth(0.75).strokeColor('#D9CFBE').stroke();
    y += 8;
    row(`Total (${inv.dayCount || 0} visit day${inv.dayCount === 1 ? '' : 's'})`, inv.totalCents, true);

    y += 14;
    doc.font('Helvetica').fontSize(10).fillColor(MUTED);
    const status = inv.status === 'paid'
      ? `Paid ${prettyInstant(inv.paidAt)} by ${fp.PAID_BY[inv.paidVia] || 'payment'}. Reference: ${inv.paymentConfirmation}.`
      : inv.status === 'approved' ? 'Approved for payment.' : 'Prepared for review.';
    doc.text(status, 56, y, { width: W });
    doc.fontSize(8.5).fillColor(MUTED).text(`Prepared by Godwins Family Care from its record of visit days at the partner's space. Generated ${prettyInstant(new Date().toISOString())}.`, 56, doc.page.height - 84, { width: W, align: 'center' });
    doc.end();
  });
}

module.exports = { makeStatementPdf };
