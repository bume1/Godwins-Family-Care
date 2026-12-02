// Every line in an agreement has an owner, GFC countersigns its own lines,
// and signing no longer opens the app until the office releases it
// (owner, 2026-12-02).
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const AF = require('../onboarding/agreementFields');
const SD = require('../onboarding/signedDocument');
const SO = require('../staffOffers');
const accountTypes = require('../accountTypes');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const noComments = (s) => s.replace(/^\s*\/\/.*$/gm, '');

// An agreement laid out like GFC's: a document date, a letter signature, an
// "accepted" block, a two-party signature page and a schedule acknowledgment.
async function agreement() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const page = (lines) => {
    const p = doc.addPage([612, 792]);
    lines.forEach(([y, t]) => p.drawText(t, { x: 72, y, size: 11, font }));
  };
  page([[700, 'OFFER OF ENGAGEMENT'], [673, 'Date: ____________________'], [650, 'Rae Example, FNP-C'], [630, 'Dear Rae,'], [600, 'We are pleased to offer you a place on our team.']]);
  page([[700, 'Warmly,'], [685, '_____________________________________________'], [672, 'Bianca G. C. Ume, MD, MBA, MS'], [659, 'Co-Owner & Executive Director'],
    [620, 'ACCEPTED AND AGREED:'], [603, 'Signature: _____________________________________________'], [586, 'Printed Name: Rae Example, FNP-C'], [570, 'Date: _____________________________________________']]);
  page([[717, 'IN WITNESS WHEREOF, the Parties have executed this Agreement.'], [691, 'GODWINS FAMILY CARE LLC'], [676, 'Signature: _____________________________________________'],
    [659, 'Printed Name: Bianca G. C. Ume, MD, MBA, MS'], [642, 'Title: Co-Owner & Executive Director'], [626, 'Date: _____________________________________________'],
    [600, 'CLINICIAN'], [584, 'Signature: _____________________________________________'], [568, 'Printed Name: Rae Example, FNP-C'], [551, 'Date: _____________________________________________']]);
  page([[720, 'SCHEDULE 1'], [700, 'SCHEDULE OF LEGACY PATIENTS'], [450, 'Acknowledged as complete and accurate as of the date below:'],
    [410, 'Clinician Signature: ______________________________'], [388, 'GFC Signature: ____________________________________'], [367, 'Date: ______________________________']]);
  page([[700, 'Notes: ______________________________']]);
  return Buffer.from(await doc.save());
}
const PEOPLE = { hireName: 'Rae Example', officeNames: ['Dr. Bianca Ume'] };
// A one-pixel PNG.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test('every blank line is found and given its owner', async () => {
  const f = await AF.detectFields(await agreement(), PEOPLE);
  const on = (page) => f.filter(x => x.page === page).map(x => `${x.kind}:${x.party}`);
  assert.deepStrictEqual(on(1), ['date:send'], 'the document date is filled when it is sent');
  assert.deepStrictEqual(on(2), ['signature:office', 'signature:hire', 'date:hire'], 'the letter is GFC\'s, the acceptance theirs');
  assert.deepStrictEqual(on(3), ['signature:office', 'date:office', 'signature:hire', 'date:hire'], 'GFC\'s block and the clinician\'s block');
  assert.deepStrictEqual(on(4), ['signature:later', 'signature:later', 'date:later'], 'a schedule\'s acknowledgment waits for the schedule');
  assert.deepStrictEqual(on(5), ['text:unknown'], 'a line nobody can place is never guessed');
});

test('the owner does not depend on matching the hire\'s name exactly', async () => {
  const f = await AF.detectFields(await agreement(), { hireName: 'Someone Else', officeNames: ['Dr. Bianca Ume'] });
  assert.deepStrictEqual(f.filter(x => x.page === 3).map(x => x.party), ['office', 'office', 'hire', 'hire'], 'read from the block headings');
  assert.deepStrictEqual(f.filter(x => x.page === 2).map(x => x.party), ['office', 'hire', 'hire'], '"ACCEPTED AND AGREED" is theirs');
});

test('the office places a line, and only with a real owner', async () => {
  const f = await AF.detectFields(await agreement(), PEOPLE);
  const notes = f.find(x => x.page === 5);
  const placed = AF.applyPlan(f, { [notes.id]: 'skip', nope: 'hire' });
  assert.strictEqual(placed.find(x => x.id === notes.id).party, 'skip');
  assert.strictEqual(AF.applyPlan(f, { [notes.id]: 'everyone' }).find(x => x.id === notes.id).party, 'unknown', 'an unknown party is ignored');
  assert.strictEqual(AF.applyPlan(f, { [notes.id]: 'unknown' }).find(x => x.id === notes.id).party, 'unknown');
  assert.strictEqual(AF.summarize(placed).unknown, 0);
});

const textOn = async (bytes, page) => (await AF.readLines(bytes))[page - 1].text;

test('signing fills their lines inside the document, and only theirs', async () => {
  const pdf = await agreement();
  const fields = await AF.detectFields(pdf, PEOPLE);
  const signedAt = '2026-12-21T15:00:00.000Z';
  const out = await SD.buildSignedCopy(pdf, { action: 'sign', title: 'Offer', printedName: 'Rae Example', signaturePng: PNG, signedAt, fields });
  const today = AF.dateLabel(signedAt);
  const p3 = await textOn(out.bytes, 3);
  const lines = p3.split('\n');
  const officeDate = lines.find(l => /^Date:/.test(l));
  const hireDate = lines.filter(l => /^Date:/.test(l))[1];
  assert.ok(hireDate.includes(today), 'their date line is dated');
  assert.ok(!officeDate.includes(today), 'GFC\'s date line is left for the countersignature');
  assert.ok(!(await textOn(out.bytes, 1)).includes(today), 'the document date is not theirs');
  assert.deepStrictEqual(out.filledPages, [2, 3]);
  assert.strictEqual(out.recordPage, 6, 'the record page still follows the document');
  assert.ok((await textOn(out.bytes, 6)).includes('Lines filled in the document: 2 signature lines, 2 date lines, on pages 2, 3.'));
});

test('a document with no lines found signs exactly as before', async () => {
  const pdf = await agreement();
  const out = await SD.buildSignedCopy(pdf, { action: 'sign', title: 'Offer', printedName: 'Rae Example', signaturePng: PNG, signedAt: '2026-12-21T15:00:00.000Z' });
  assert.deepStrictEqual(out.filledPages, []);
  assert.ok(!(await textOn(out.bytes, 3)).includes('December 21, 2026'));
});

test('the countersignature fills GFC\'s lines on the signed copy and adds its own record', async () => {
  const pdf = await agreement();
  const fields = await AF.detectFields(pdf, PEOPLE);
  const signed = await SD.buildSignedCopy(pdf, { action: 'sign', title: 'Offer', printedName: 'Rae Example', signaturePng: PNG, signedAt: '2026-12-21T15:00:00.000Z', fields });
  const at = '2026-12-22T15:00:00.000Z';
  const out = await SD.buildCountersignedCopy(signed.bytes, { fields, printedName: 'Bianca Ume', signaturePng: PNG, signedAt: at, signedAtLabel: 'December 22, 2026', title: 'CEO', documentTitle: 'Offer' });
  const dates = (await textOn(out.bytes, 3)).split('\n').filter(l => /^Date:/.test(l));
  assert.ok(dates[0].includes('December 22, 2026') && dates[1].includes('December 21, 2026'), 'GFC dated its line; theirs is untouched');
  const doc = await PDFDocument.load(out.bytes);
  assert.strictEqual(doc.getPageCount(), 7, 'one countersignature record page more');
  const rec = await textOn(out.bytes, 7);
  assert.ok(rec.includes('Countersignature Record'));
  assert.ok(rec.includes('Document: Offer') && !rec.includes('Document: CEO'), 'the record names the document, not the countersigner\'s title');
  assert.ok(rec.includes('Title: CEO'), 'the countersigner\'s title is its own line');
  assert.ok((await textOn(out.bytes, 4)).split('\n').filter(l => /Signature:|^Date:/.test(l)).every(l => !/December/.test(l)), 'the schedule acknowledgment waits for the schedule');
});

// ---- guided access ---------------------------------------------------------
const sent = () => SO.sentState(null, { docs: [{ sendId: 's1', itemId: 'C.5.01', title: 'Offer' }, { sendId: 's2', itemId: 'C.5.08', title: 'NDA' }], actor: { id: 'a', name: 'Office' } });

test('signing the last agreement holds their access and their modules', () => {
  let o = SO.signedState(sent(), { sendId: 's1', holdModules: ['myGfc', 'messages', 'clinical', 'ime'] });
  assert.ok(SO.offerPending({ offer: o }) && !SO.awaitingRelease({ offer: o }));
  o = SO.signedState(o, { sendId: 's2', holdModules: ['myGfc', 'messages', 'clinical', 'ime'] });
  assert.strictEqual(o.status, 'signed');
  assert.ok(!SO.offerPending({ offer: o }), 'signed');
  assert.ok(SO.awaitingRelease({ offer: o }) && SO.accessHeld({ offer: o }), 'but nothing opens until the office releases it');
  assert.deepStrictEqual(o.heldModules, ['clinical', 'ime'], 'My GFC and Messages are never held');
});

test('the office releases My GFC first, then the rest, one by one', () => {
  let o = SO.signedState(SO.signedState(sent(), { sendId: 's1' }), { sendId: 's2', holdModules: ['clinical', 'ime'] });
  o = SO.releasedState(o, { modules: ['ime'], actor: { name: 'Coord' } });
  assert.ok(!SO.accessHeld({ offer: o }), 'the gate lifts');
  assert.deepStrictEqual(o.heldModules, ['clinical']);
  assert.strictEqual(o.releasedByName, 'Coord');
  const u = { role: 'provider', accountType: 'provider', offer: o };
  assert.strictEqual(accountTypes.hasModule(u, 'clinical'), false, 'a held module stays shut');
  assert.strictEqual(accountTypes.hasModule(u, 'ime'), true, 'a released one opens');
  assert.strictEqual(accountTypes.hasModule(Object.assign({}, u, { offer: null }), 'clinical'), true, 'their type opens it once released');
  o = SO.releasedState(o, { modules: ['clinical'] });
  assert.deepStrictEqual(o.heldModules, []);
  assert.strictEqual(SO.releasedState(o, { modules: ['clinical'] }), null, 'nothing left to release');
});

test('nobody already working is locked out', () => {
  // An offer signed before this change: no releasePending.
  assert.ok(!SO.accessHeld({ offer: { status: 'signed', everSigned: true } }));
  // A new version for someone already working signs without a hold.
  const prev = { status: 'signed', everSigned: true, docs: [{ sendId: 'old', signedAt: 'x' }] };
  let o = SO.sentState(prev, { sendId: 'n1', itemId: 'C.5.01', title: 'New terms' });
  o = SO.signedState(o, { sendId: 'n1', holdModules: ['clinical'] });
  assert.ok(!SO.accessHeld({ offer: o }));
  assert.deepStrictEqual(o.heldModules, []);
});

test('a new version does not open access the office has not released', () => {
  let o = SO.signedState(SO.signedState(sent(), { sendId: 's1' }), { sendId: 's2', holdModules: ['clinical'] });
  o = SO.sentState(o, { sendId: 'n1', itemId: 'C.5.01', title: 'New terms' });
  assert.ok(SO.awaitingRelease({ offer: o }), 'still held through a new version');
  assert.deepStrictEqual(o.heldModules, ['clinical']);
});

test('the server holds the gate until release, and the routes exist', () => {
  const server = noComments(read('server.js'));
  const auth = server.slice(server.indexOf('const authenticateToken = async'), server.indexOf('req.user = {', server.indexOf('const authenticateToken = async')));
  assert.ok(auth.includes('staffOffers.accessHeld(freshUser)'));
  assert.ok(!/staffOffers\.offerPending\(user\)\) userResponse\.landing/.test(server), 'sign-in lands on the offer page while access is held');
  const routes = noComments(read('routes/staffOffers.js'));
  for (const r of ["'/api/onboarding/admin/offer-fields'", "'/api/onboarding/admin/people/:userId/offer/countersign'", "'/api/onboarding/admin/people/:userId/offer/release'"]) assert.ok(routes.includes(r), r);
  assert.ok(/code: 'OFFER_FIELDS_UNASSIGNED'/.test(routes), 'an unplaced line refuses the send');
  assert.ok(/code: 'COUNTERSIGN_NOT_SIGNATORY'/.test(routes), 'only the named signatory countersigns');
  assert.ok(/code: 'RELEASE_SELF'/.test(routes), 'nobody releases their own access');
  const settle = routes.slice(routes.indexOf('settleOfferOnSign = async'));
  assert.ok(/if \(SO\.awaitingRelease\(u\)\) return '\/offer';/.test(settle), 'signing the last agreement stays on the offer page');
});

test('the offer email is formal: review thoroughly, questions first, then what opens', () => {
  const server = noComments(read('server.js'));
  const fn = server.slice(server.indexOf('async function issueOfferLink'), server.indexOf('async function sendPhoneWelcome'));
  assert.ok(/formally offer you/.test(fn));
  assert.ok(/thoroughly before signing/.test(fn));
  assert.ok(/questions or concerns, contact our office/.test(fn));
  assert.ok(/our office will open your access to My GFC/.test(fn));
  assert.ok(/salutation: 'Dear'/.test(fn) && /closing: 'Sincerely,'/.test(fn));
  assert.ok(!/delighted/.test(fn), 'the old casual copy is gone');
});
