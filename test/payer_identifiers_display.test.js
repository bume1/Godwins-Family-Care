// ============================================================================
// test/payer_identifiers_display.test.js — insurance on the client page and
// the chart header (2026-12-08)
//
//   1. Only a number in CMS's MBI format is labelled MBI, on the chart header
//      and on a faxed requisition. A plan member ID typed into the Medicare box
//      shows under the plan's own name.
//   2. The client page's Payer / insurance panel reads its labels from the
//      enrollment declaration, so nested blocks and the card list are never
//      printed as "[object Object]".
//   3. The Files lines read the stored uploads (the Documents card), not only
//      the old intake link.
//   4. A stored document is typed by its bytes when served, and the page
//      previews it in place instead of downloading it.
// ============================================================================
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const ins = require(path.join(root, 'insuranceEligibility.js'));
const repo = require(path.join(root, 'clinicalRepository.js'));
const ADMIN = fs.readFileSync(path.join(root, 'public', 'admin-enrollment.html'), 'utf8');
const CLINICAL = fs.readFileSync(path.join(root, 'public', 'clinical.html'), 'utf8');
const SERVER = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const PDF = fs.readFileSync(path.join(root, 'pdf-generator.js'), 'utf8');

const VALID_MBI = '1EG4TE5MK73';

test('a valid MBI is the MBI, and no member ID is added for Original Medicare', () => {
  const ids = ins.patientIdentifiers({ intake: { medicare: { id: '1eg4-te5-mk73', type: 'Part A & B' } } });
  assert.equal(ids.mbi, VALID_MBI);
  assert.equal(ids.memberId, null);
});

test('a Medicare Advantage number typed in the Medicare box is not called an MBI', () => {
  const client = { intake: { insuranceTypes: ['Medicare Advantage'], medicare: { id: '912345678', advantagePlan: 'UHC Dual Complete' } } };
  const ids = ins.patientIdentifiers(client);
  assert.equal(ids.mbi, null, 'a 9-digit plan number is not an MBI');
  assert.deepEqual([ids.memberId.label, ids.memberId.value], ['UHC Dual Complete ID', '912345678']);
});

test('an Advantage plan with its own member ID and a real MBI shows both, each under its own label', () => {
  const ids = ins.patientIdentifiers({ intake: { medicare: { id: VALID_MBI, advantagePlan: 'Humana Gold Plus', advMemberId: 'H12345678' } } });
  assert.equal(ids.mbi, VALID_MBI);
  assert.deepEqual([ids.memberId.label, ids.memberId.value], ['Humana Gold Plus ID', 'H12345678']);
});

test('Original Medicare with a malformed number reads "Medicare ID", never "MBI"', () => {
  const ids = ins.patientIdentifiers({ intake: { medicare: { id: '123-45-6789A', type: 'Part A & B' } } });
  assert.equal(ids.mbi, null);
  assert.equal(ids.memberId.label, 'Medicare ID');
});

test('a commercial member ID shows under the carrier name', () => {
  const ids = ins.patientIdentifiers({ intake: { commercial: { carrier: 'Aetna', memberId: 'W123456789' } } });
  assert.equal(ids.mbi, null);
  assert.deepEqual([ids.memberId.label, ids.memberId.value], ['Aetna ID', 'W123456789']);
});

test('the chart header carries the MBI only when it is one, and the plan ID beside it', () => {
  const banner = repo.buildPatientBanner({
    client: { id: 'c1', name: 'TEST Patient', intake: { dob: '1940-01-01', medicare: { id: '912345678', advantagePlan: 'UHC Dual Complete' } } },
    today: '2026-12-08'
  });
  assert.equal(banner.mbi, null);
  assert.equal(banner.memberId.value, '912345678');
  assert.match(CLINICAL, /b\.memberId && b\.memberId\.value \? `\$\{b\.memberId\.label\} \$\{b\.memberId\.value\}`/);
});

test('the requisition stamps the plan ID under its own label when there is no MBI', () => {
  assert.match(PDF, /const ids = insuranceEligibility\.patientIdentifiers\(client\)/);
  assert.match(PDF, /const mbi = \(order\.dme && order\.dme\.mbi\) \|\| ids\.mbi \|\| ''/);
  assert.match(PDF, /`\$\{ids\.altId\.label\} \$\{reqDash\(ids\.altId\.value\)\}`/);
  assert.ok(!/client\.payer \|\| \{\}\)\.memberId\) \|\| ''/.test(PDF), 'a payer member ID must not be read as the MBI');
});

test('the Payer / insurance panel is built from the enrollment declaration, never String(object)', () => {
  const at = ADMIN.indexOf('<Section title="Payer / insurance">');
  const section = ADMIN.slice(at, ADMIN.indexOf('</Section>', at));
  assert.match(section, /<PayerPanel client=\{client\} \/>/);
  assert.ok(!/String\(v\)/.test(section), 'the old panel printed String(value), which is "[object Object]" for a block');
  assert.match(ADMIN, /F\.SECTIONS\.find\(x => x\.key === 'insurance'\)/);
  assert.match(ADMIN, /if \(typeof v === 'object'\) return '';/);
  assert.match(ADMIN, /Insurance cards on file/);
});

test('the Files lines read the stored uploads before the old intake link', () => {
  assert.match(ADMIN, /<FileLine label="Insurance card" kind="insuranceCard" docState=\{docState\}/);
  assert.match(ADMIN, /<FileLine label="Advance directive" kind="advanceDirective" docState=\{docState\}/);
  assert.match(ADMIN, /\.filter\(f => f\.status !== 'rejected'\)/);
});

test('a stored document is typed by its bytes when served', () => {
  const at = SERVER.indexOf('const serveStoredDocument = async');
  const body = SERVER.slice(at, SERVER.indexOf('\n};', at));
  assert.match(body, /res\.setHeader\('Content-Type', detectFileType\(buf\) \|\| row\.mimeType/);
  assert.match(body, /contentDisposition\('inline'/);
});
