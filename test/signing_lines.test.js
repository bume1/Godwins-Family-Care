'use strict';
// Every line in every onboarding document (owner, 2026-12-02): "some
// documents don't read all lines". Policies and office-sent documents get the
// same line-by-line handling the offer agreements got.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const AF = require('../onboarding/agreementFields');

const B = '____________________________';
async function pdfOf(rows) {
  const doc = await PDFDocument.create(); const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  rows.forEach(([y, t]) => page.drawText(t, { x: 60, y, size: 11, font }));
  return Buffer.from(await doc.save());
}

test('two blanks on one line are two lines ("Signature: ____ Date: ____")', async () => {
  const f = await AF.detectFields(await pdfOf([[600, 'EMPLOYEE'], [580, `Signature: ${B} Date: ${B}`], [560, 'Printed Name: Ann Lee']]), { hireName: 'Ann Lee' });
  assert.deepStrictEqual(f.map(x => x.kind), ['signature', 'date']);
  assert.ok(f[1].x > f[0].x + 100, 'the date sits to the right of the signature');
  assert.ok(f.every(x => x.party === 'hire'));
});

test("a policy's \"Approved by\" block is the policy owners', never the signer's", async () => {
  const f = await AF.detectFields(await pdfOf([[620, 'Approved by:'], [600, `Signature: ${B} Date: ${B}`], [584, 'Executive Director'], [566, `Signature: ${B} Date: ${B}`], [550, 'Clinical Director']]), {});
  assert.strictEqual(f.length, 4);
  assert.ok(f.every(x => x.party === 'skip'), JSON.stringify(f));
});

test('a Supervisor block is GFC\'s; an Employee block is theirs; a blank printed name names nobody', async () => {
  const f = await AF.detectFields(await pdfOf([[640, 'Employee'], [622, `Signature ${B}`], [604, `Printed name ${B}`], [586, `Date ${B}`],
    [550, 'Supervisor'], [532, `Signature ${B}`], [514, `Printed name ${B}`], [496, `Date ${B}`]]), { hireName: 'Ann Lee' });
  assert.deepStrictEqual(f.map(x => x.party), ['hire', 'hire', 'hire', 'office', 'office', 'office']);
  assert.ok(f.every(x => !x.context || !/_/.test(x.context)), 'no blank line as a signatory name');
});

test('signerOnlyPlan: an unnamed block is the signer\'s, a version line takes the version, a document date is not filled', () => {
  const out = AF.signerOnlyPlan([
    { id: 'a', kind: 'signature', party: 'unknown', label: 'Signature' },
    { id: 'b', kind: 'text', party: 'unknown', label: 'Handbook version received' },
    { id: 'c', kind: 'text', party: 'unknown', label: 'Training completed on' },
    { id: 'd', kind: 'date', party: 'send', label: 'Appendix revision date' },
    { id: 'e', kind: 'signature', party: 'office', label: 'Signature' }
  ], { version: '2.0' });
  assert.deepStrictEqual(out.map(x => x.party), ['hire', 'hire', 'hire', 'skip', 'office']);
  assert.strictEqual(out[1].value, '2.0');
  assert.deepStrictEqual(AF.signerInputs(out).map(x => x.id), ['c']);
});

test('cleanValues names what is missing and keeps only real inputs', () => {
  const fields = [{ id: 'c', kind: 'text', party: 'hire', label: 'Training completed on', page: 1 }];
  assert.deepStrictEqual(AF.cleanValues(fields, {}).missing, ['Training completed on']);
  const ok = AF.cleanValues(fields, { c: '  Nov 30,   2026 ', zz: 'injected' });
  assert.deepStrictEqual(ok, { values: { c: 'Nov 30, 2026' }, missing: [], invalid: [] });
});

test("a free-text line gets what was typed, never the signer's name", async () => {
  const bytes = await pdfOf([[640, `Training completed on ${B}`], [600, `Signature ${B}`]]);
  const fields = AF.signerOnlyPlan(await AF.detectFields(bytes, {}), {});
  const t = fields.find(f => f.kind === 'text');
  const blank = await AF.stampFields(bytes, fields, 'hire', { name: 'Ann Lee' });
  assert.ok(!/Ann Lee/.test((await AF.readLines(blank))[0].lines.find(l => /Training/.test(l.text)).text));
  const typed = await AF.stampFields(bytes, fields, 'hire', { name: 'Ann Lee', fieldValues: { [t.id]: 'Nov 30, 2026' } });
  assert.ok(/Nov 30, 2026/.test((await AF.readLines(typed))[0].text));
});

test('every route that builds a signed copy passes its lines (no document signs with the record page alone)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'staffPortal.js'), 'utf8').replace(/\/\/.*$/gm, '');
  const calls = src.split('signedDocument.buildSignedCopy(').slice(1).map(c => c.slice(0, 600));
  assert.ok(calls.length >= 4, `found ${calls.length}`);
  for (const c of calls) assert.ok(/\bfields\b/.test(c.split('});')[0]), c.slice(0, 200));
  assert.ok(/DOC_FIELDS_UNASSIGNED/.test(src), 'an office send refuses unplaced lines');
});

test('lines under a labelled signature line ("Employee signature ____") belong to the same person', async () => {
  const f = await AF.detectFields(await pdfOf([[700, 'Employee agrees to the vehicle use terms.'], [640, `Employee signature ${B}`], [622, `Printed name ${B}`], [604, `Date ${B}`],
    [550, `Supervisor signature ${B}`], [532, `Printed name ${B}`], [514, `Date ${B}`]]), {});
  assert.deepStrictEqual(f.map(x => x.party), ['hire', 'hire', 'hire', 'office', 'office', 'office'], JSON.stringify(f.map(x => [x.label, x.party])));
});

test('a drawn signature is cropped to its ink, so it fills the line instead of shrinking with the pad', () => {
  const { PNG } = require('pngjs');
  const pad = new PNG({ width: 600, height: 200 }); // transparent, like the signing canvas
  for (let y = 90; y < 110; y++) for (let x = 40; x < 160; x++) { const i = (y * 600 + x) * 4; pad.data[i] = 10; pad.data[i + 1] = 20; pad.data[i + 2] = 30; pad.data[i + 3] = 255; }
  const out = PNG.sync.read(AF.trimSignature(PNG.sync.write(pad)));
  assert.ok(out.width < 140 && out.height < 40, `cropped to the ink: ${out.width}x${out.height}`);
  assert.ok(out.width >= 120 && out.height >= 20, 'none of the ink is cut off');
  const blank = PNG.sync.write(new PNG({ width: 50, height: 20 }));
  assert.strictEqual(AF.trimSignature(blank), blank, 'an empty pad comes back as it was');
  const junk = Buffer.from('not a png');
  assert.strictEqual(AF.trimSignature(junk), junk, 'anything unreadable comes back as it was');
});

test('a signature never rises into the text above its line', async () => {
  const { PNG } = require('pngjs');
  const ink = new PNG({ width: 300, height: 120 });
  for (let i = 0; i < ink.data.length; i += 4) { ink.data[i + 3] = 255; } // all ink: the image is the signature
  const sig = 'data:image/png;base64,' + PNG.sync.write(ink).toString('base64');
  const pdf = await pdfOf([[700, 'Terms.'], [640, `Employee signature ${B}`], [550, 'Supervisor'], [534, `Signature ${B}`]]);
  const fields = await AF.detectFields(pdf, {});
  const tight = fields.find(f => f.party === 'office'); const open = fields.find(f => f.party === 'hire');
  assert.ok(tight.room < 20 && open.room > 40, JSON.stringify(fields.map(f => [f.label, f.room])));
  const { PDFDocument: D } = require('pdf-lib');
  const heights = [];
  for (const f of [tight, open]) {
    const doc = await D.load(pdf); const page = doc.getPages()[0];
    const orig = page.drawImage.bind(page); page.drawImage = (img, o) => { heights.push(o.height); return orig(img, o); };
    await AF.stampFields(doc, [f], f.party, { signaturePng: sig });
  }
  assert.ok(heights[0] <= tight.room, `the Supervisor line's signature stays under its heading (${heights[0]} <= ${tight.room})`);
  assert.ok(heights[1] >= 20, `an open line gets a full-size signature (${heights[1]})`);
});

// ---- Named dates and typed lines (2026-12-02, walked as a new hire) ----
const { PDFDocument: PD2, StandardFonts: SF2 } = require('pdf-lib');
const formPdf = async () => {
  const d = await PD2.create(); const p = d.addPage([612, 792]); const f = await d.embedFont(SF2.TimesRoman);
  ['Date: ____________________', '', 'License Number: ______________________', 'License Expiration Date: ______________________', '', '',
   'CLINICIAN', 'Signature: ______________________________', 'Printed Name: Kathryn Strickland', 'Date: ______________________________']
    .forEach((t, i) => p.drawText(t, { x: 72, y: 720 - i * 22, size: 11, font: f }));
  return Buffer.from(await d.save());
};

test('a named date is typed by the signer; only a plain Date is stamped', async () => {
  const AFm = require('../onboarding/agreementFields');
  const found = await AFm.detectFields(await formPdf(), { hireName: 'Kathryn Strickland', officeNames: [] });
  const exp = found.find(f => /expiration/i.test(f.label));
  assert.equal(exp.kind, 'date'); assert.equal(exp.entry, true);
  assert.notEqual(exp.party, 'send', 'a licence expiry is never filled with the date the document is sent');
  const docDate = found.find(f => f.label === 'Date' && f.party === 'send'); assert.ok(docDate && !docDate.entry);
  const sigDate = found.find(f => f.label === 'Date' && f.party === 'hire'); assert.ok(sigDate && !sigDate.entry);
  const placed = found.map(f => (f.party === 'unknown' ? Object.assign({}, f, { party: 'hire' }) : f));
  const inputs = AFm.signerInputs(placed);
  assert.deepEqual(inputs.map(i => [i.label, i.type]), [['License Number', 'text'], ['License Expiration Date', 'date']]);
});

test('a typed date is checked and written as a calendar date, never shifted', () => {
  const AFm = require('../onboarding/agreementFields');
  assert.equal(AFm.typedDateLabel('2027-06-30'), 'June 30, 2027');
  assert.equal(AFm.typedDateLabel('2027-02-30'), null);
  assert.equal(AFm.typedDateLabel('next week'), null);
  const fields = [{ id: 'e', party: 'hire', kind: 'date', entry: true, label: 'License Expiration Date' }];
  assert.deepEqual(AFm.cleanValues(fields, { e: '2027-01-01' }).values, { e: 'January 1, 2027' });
  assert.deepEqual(AFm.cleanValues(fields, { e: 'soon' }).invalid, ['License Expiration Date']);
});

test('the signed copy carries the typed date on a named line, not the signing date', async () => {
  const AFm = require('../onboarding/agreementFields');
  const pdf = await formPdf();
  const found = (await AFm.detectFields(pdf, { hireName: 'Kathryn Strickland', officeNames: [] })).map(f => (f.party === 'unknown' ? Object.assign({}, f, { party: 'hire' }) : f));
  const exp = found.find(f => /expiration/i.test(f.label));
  const out = await AFm.stampFields(pdf, found, 'hire', { dateLabel: 'December 2, 2026', name: 'Kathryn Strickland', fieldValues: { [exp.id]: 'June 30, 2027' } });
  const lines = await AFm.readLines(out);
  const text = lines.map(p => p.text).join('\n');
  assert.match(text, /June 30, 2027/);
  assert.equal((text.match(/December 2, 2026/g) || []).length, 1, 'only the signature-block date carries the signing date');
});

test('a new hire with a pending offer can load the lines they type', () => {
  const SOm = require('../staffOffers');
  const u = { offer: { status: 'sent', everSigned: false, sendId: 's1' } };
  assert.equal(SOm.pathAllowedWhilePending('/api/my/document-sends/s1/fields', u), true);
});
