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
  assert.deepStrictEqual(ok, { values: { c: 'Nov 30, 2026' }, missing: [] });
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
