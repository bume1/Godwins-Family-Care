// The GFC cover page on every fax the app sends (owner, 2026-12-04: "cover
// page included", "include the provider's name"). The cover is RENDERED and
// read back, so what is asserted is what a fax machine would print.
const test = require('node:test');
const assert = require('node:assert');
const PDFDocument = require('pdfkit');
const { PDFDocument: LibDoc } = require('pdf-lib');
const faxCover = require('../faxCover');

const textOf = async (bytes, pageIndex = 0) => {
  const lib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await lib.getDocument({ data: new Uint8Array(bytes), disableFontFace: true, isEvalSupported: false, verbosity: 0 }).promise;
  const page = await doc.getPage(pageIndex + 1);
  const tc = await page.getTextContent();
  const text = tc.items.map(i => i.str).join(' ').replace(/\s+/g, ' ');
  const pages = doc.numPages;
  await doc.destroy();
  return { text, pages };
};

const twoPageDoc = () => new Promise((resolve) => {
  const d = new PDFDocument({ size: 'LETTER' });
  const c = []; d.on('data', x => c.push(x)); d.on('end', () => resolve(Buffer.concat(c)));
  d.text('REQUISITION PAGE ONE TEST PATIENT'); d.addPage(); d.text('REQUISITION PAGE TWO'); d.end();
});

const INPUT = {
  toName: 'Northside Imaging', toFax: '4045550199',
  from: { name: 'Godwins Family Care LLC', address: '4300 Paces Ferry Rd SE, Suite 500, Atlanta, GA 30339', phone: '404-913-6705', fax: '4045550100' },
  provider: { name: 'Jordan Ellis', credential: 'NP', npi: '1234567893' },
  sentBy: 'Test Coordinator', subject: 'GFC order GFC-ORD-ABC234', at: '2026-12-04T15:30:00Z'
};

test('the cover goes in front, the document follows whole, and the page count includes the cover', async () => {
  const { pdf, totalPages } = await faxCover.withCover(await twoPageDoc(), INPUT);
  assert.strictEqual(totalPages, 3);
  const first = await textOf(pdf, 0);
  assert.strictEqual(first.pages, 3);
  assert.match(first.text, /FAX/);
  assert.match(first.text, /3 including this cover/);
  assert.match((await textOf(pdf, 1)).text, /REQUISITION PAGE ONE/);
  assert.match((await textOf(pdf, 2)).text, /REQUISITION PAGE TWO/);
});

test('the cover names the recipient, GFC, the ordering provider with NPI, the return fax and the order number', async () => {
  const { pdf } = await faxCover.withCover(await twoPageDoc(), INPUT);
  const { text } = await textOf(pdf, 0);
  for (const s of ['Northside Imaging', '404-555-0199', 'Godwins Family Care LLC', '404-913-6705', '404-555-0100',
    'Jordan Ellis, NP', '1234567893', 'Test Coordinator', 'GFC order GFC-ORD-ABC234', 'December 4, 2026', 'ET']) {
    assert.ok(text.includes(s), `cover shows ${s}`);
  }
});

test('the confidentiality notice is on the cover', async () => {
  const { pdf } = await faxCover.withCover(await twoPageDoc(), INPUT);
  const { text } = await textOf(pdf, 0);
  assert.match(text, /CONFIDENTIALITY NOTICE/);
  assert.match(text, /protected health information/);
  assert.match(text, /destroy every page/);
});

test('nothing about the patient reaches the cover, even if a caller passes it', async () => {
  const { pdf } = await faxCover.withCover(await twoPageDoc(), { ...INPUT, patientName: 'TEST PATIENT', dob: '1950-01-01' });
  const { text } = await textOf(pdf, 0);
  assert.doesNotMatch(text, /TEST PATIENT|1950/);
  const labels = faxCover.coverFields(INPUT).map(([l]) => l);
  assert.deepStrictEqual(labels, ['To', 'To fax', 'From', 'Phone', 'Return fax', 'Provider', 'Provider NPI', 'Sent by', 'Date', 'Pages', 'Re'].filter(l => l !== 'Pages'));
});

test('a missing return fax says so rather than printing a wrong number; a missing provider leaves the line off', () => {
  const rows = faxCover.coverFields({ ...INPUT, from: { ...INPUT.from, fax: null }, provider: null });
  assert.deepStrictEqual(rows.find(([l]) => l === 'Return fax'), ['Return fax', 'Not set']);
  assert.ok(!rows.some(([l]) => l === 'Provider' || l === 'Provider NPI'));
});

test('the cover is fax-safe: black ink only', async () => {
  const bytes = await faxCover.buildCoverPage({ ...INPUT, totalPages: 2 });
  const doc = await LibDoc.load(bytes);
  assert.strictEqual(doc.getPageCount(), 1);
  // Content streams are compressed: inflate each one before looking at it.
  const zlib = require('zlib');
  const latin = bytes.toString('latin1');
  let raw = '';
  for (const m of latin.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    const end = latin.indexOf('endstream', start);
    try { raw += zlib.inflateSync(Buffer.from(latin.slice(start, end), 'latin1')).toString('latin1'); } catch { /* not a deflated stream */ }
  }
  // pdfkit writes colours as "r g b scn"; every one must be 0 0 0.
  const colours = raw.match(/[\d.]+ [\d.]+ [\d.]+ (scn|SCN|rg|RG)/g) || [];
  assert.ok(colours.length > 0, 'the stream must carry colour operators, or this proves nothing');
  for (const c of colours) assert.match(c, /^0 0 0 /, c);
});

test('Eastern time, whatever the server clock', () => {
  assert.strictEqual(faxCover.easternStamp('2026-12-05T02:30:00Z'), 'December 4, 2026 at 9:30 PM ET');
});

test('the branded letterhead: the practice logo is on the cover, in solid black, with the contact lines beside it', async () => {
  const fs = require('fs');
  assert.ok(fs.existsSync(faxCover.LOGO_PATH), 'the fax logo file ships with the app');
  const bytes = await faxCover.buildCoverPage({ ...INPUT, from: { ...INPUT.from, web: 'godwinsfamilycarellc.com' }, totalPages: 2 });
  assert.match(bytes.toString('latin1'), /\/Subtype \/Image/, 'the logo is embedded');
  const { text } = await textOf(bytes, 0);
  assert.match(text, /godwinsfamilycarellc\.com/);
  assert.match(text, /Fax 404-555-0100/);
  // Every opaque pixel of the fax logo is pure black: a fax prints grey as speckle.
  const { PNG } = (() => { try { return require('pngjs'); } catch { return {}; } })();
  if (PNG) {
    const png = PNG.sync.read(fs.readFileSync(faxCover.LOGO_PATH));
    for (let i = 0; i < png.data.length; i += 4) {
      if (png.data[i + 3] > 0) assert.ok(png.data[i] === 0 && png.data[i + 1] === 0 && png.data[i + 2] === 0, 'logo pixel is black');
    }
  }
});
