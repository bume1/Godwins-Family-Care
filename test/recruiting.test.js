// Recruiting (owner, 2026-12-03): website job applications and the office's
// review queue. The rules in recruiting.js, the Apply button the website adds
// to every page, the form's own source, and who gets the module.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const rec = require('../recruiting');
const website = require('../website');
const at = require('../accountTypes');

const good = () => ({
  role: 'caregiver', firstName: 'Jordan', lastName: 'Ellis', email: 'Jordan.Ellis@Example.com', cell: '(470) 555-0199',
  streetAddress: '45 Sample Street', city: 'Kennesaw', zip: '30144', adult: 'Yes', workEligible: 'Yes', essentialFunctions: 'Yes', reliableTransport: 'Yes',
  crimeViolence: 'No', crimeDishonesty: 'No', crimeSexual: 'No', crimeSubstances: 'No', bgConsent: 'true', certAck: 'true', sigName: 'Jordan Ellis',
  positions: 'Certified Nursing Assistant (CNA),Not a real position', daysAvailable: ['Monday', 'Funday'],
  workHistory: JSON.stringify([{ title: 'CNA', employer: 'Sample Co' }, { title: '', employer: '' }]),
  ssn: '1234', dob: '1990-01-01', citizen: 'Yes', dlNumber: 'X1'
});

test('a complete application normalises, and the fields GFC no longer asks for are never kept', () => {
  const n = rec.normalizeApplication(good(), { today: '2026-12-03' });
  assert.ok(n.value, JSON.stringify(n));
  assert.equal(n.value.applicant.email, 'jordan.ellis@example.com');
  assert.deepEqual(n.value.answers.positions, ['Certified Nursing Assistant (CNA)'], 'only offered positions are kept');
  assert.deepEqual(n.value.answers.daysAvailable, ['Monday']);
  assert.equal(n.value.answers.workHistory.length, 1, 'an empty job block is dropped');
  const all = JSON.stringify(n.value);
  for (const k of ['ssn', 'dob', 'citizen', 'dlNumber', '1990-01-01']) assert.ok(!all.includes(k), `${k} must not be stored`);
});

test('missing answers are named; a closed role, a bad email, a short phone and a stranger\'s signature are refused', () => {
  const miss = rec.normalizeApplication({ role: 'caregiver' });
  assert.equal(miss.code, 'APPLY_INCOMPLETE');
  assert.ok(miss.missingFields.includes('the background check authorization'));
  assert.equal(rec.normalizeApplication({ ...good(), role: 'nurse_practitioner' }).code, 'APPLY_ROLE_CLOSED');
  assert.equal(rec.normalizeApplication({ ...good(), email: 'nope' }).code, 'APPLY_BAD_EMAIL');
  assert.equal(rec.normalizeApplication({ ...good(), cell: '555-0199' }).code, 'APPLY_BAD_PHONE');
  assert.equal(rec.normalizeApplication({ ...good(), sigName: 'Someone Else' }).code, 'APPLY_SIGNATURE_NAME');
  const st = rec.normalizeApplication({ ...good(), role: 'caregiver_student' });
  assert.equal(st.code, 'APPLY_INCOMPLETE', 'a student names their school');
  assert.ok(rec.normalizeApplication({ ...good(), role: 'caregiver_student', studentSchool: 'Sample State' }).value);
});

test('a resume is typed by its bytes, not its name', () => {
  assert.equal(rec.checkResume(Buffer.from('%PDF-1.4 x'), 'cv.pdf').mime, 'application/pdf');
  assert.equal(rec.checkResume(Buffer.from('%PDF-1.4 x'), 'cv.exe').ok, true, 'a real PDF under any name is a PDF');
  assert.equal(rec.checkResume(Buffer.from('MZ\x90\x00binary'), 'cv.pdf').code, 'RESUME_BAD_TYPE');
  assert.equal(rec.checkResume(Buffer.from([0x50, 0x4b, 3, 4, 0, 0]), 'cv.docx').ext, 'docx');
  assert.equal(rec.checkResume(Buffer.from([0x50, 0x4b, 3, 4, 0, 0]), 'cv.zip').ok, false, 'a zip is only accepted as a .docx');
  assert.equal(rec.checkResume(Buffer.alloc(rec.RESUME_MAX_BYTES + 1, 0x25), 'big.pdf').code, 'RESUME_TOO_LARGE');
});

test('stages: closing needs a reason; the two call stages only move by booking or recording a call', () => {
  const row = rec.buildRow({ id: 'a', ref: 'APP-TEST', value: rec.normalizeApplication(good()).value, at: '2026-12-03T12:00:00Z' });
  assert.equal(row.stage, 'new');
  assert.equal(rec.checkStageChange(row, 'not_a_fit', '').code, 'STAGE_REASON_REQUIRED');
  assert.equal(rec.checkStageChange(row, 'not_a_fit', 'No transport').ok, true);
  assert.equal(rec.checkStageChange(row, 'screen_scheduled').code, 'STAGE_SET_BY_ACTION');
  assert.equal(rec.checkStageChange(row, 'screened').code, 'STAGE_SET_BY_ACTION');
  assert.equal(rec.checkStageChange(row, 'new').code, 'STAGE_SAME');
  assert.equal(rec.checkStageChange(row, 'bogus').code, 'STAGE_UNKNOWN');
  // Every stage label the sheet gets is one of its Stage dropdown's own words.
  const SHEET = ['Sourced', 'Contacted', 'Screen scheduled', 'Screened', 'Interview', 'Offer', 'Hired', 'Not now', 'Not a fit'];
  for (const s of rec.STAGES) assert.ok(SHEET.includes(s.sheet), s.id);
});

test('screening: a past time and a missing screener are refused; a not-a-fit outcome needs notes', () => {
  assert.equal(rec.normalizeScreening({ date: '2026-12-05', time: '10:30', method: 'phone', interviewerId: 'u1' }, { startsInFuture: false }).code, 'SCREEN_IN_PAST');
  assert.equal(rec.normalizeScreening({ date: '2026-12-05', time: '10:30', method: 'phone' }).code, 'SCREEN_INCOMPLETE');
  assert.equal(rec.normalizeScreening({ date: '2026-12-05', time: '25:00', method: 'phone', interviewerId: 'u1' }).code, 'SCREEN_INCOMPLETE');
  assert.equal(rec.normalizeScreening({ date: '2026-12-05', time: '10:30', method: 'video', interviewerId: 'u1' }, { startsInFuture: true }).value.minutes, 20);
  assert.equal(rec.normalizeOutcome({ outcome: 'not_a_fit' }).code, 'OUTCOME_REASON_REQUIRED');
  assert.equal(rec.normalizeOutcome({ outcome: 'advance' }).value.stage, 'interview');
  assert.equal(rec.normalizeOutcome({ outcome: 'no_show' }).value.stage, null);
});

test('review flags are for a person to read and never close an application', () => {
  const v = rec.normalizeApplication({ ...good(), reliableTransport: 'No', crimeDishonesty: 'Yes', certType: 'None' }).value;
  const row = rec.buildRow({ id: 'a', ref: 'APP-TEST', value: v, at: '2026-12-03T12:00:00Z' });
  const texts = rec.reviewFlags(row).map(f => f.text).join(' | ');
  assert.match(texts, /No reliable transportation/);
  assert.match(texts, /criminal history/);
  assert.match(texts, /CNA or HHA position with no certification/);
  assert.equal(row.stage, 'new', 'flags change nothing');
  assert.equal(rec.summary(row).flags, 3);
  assert.ok(!('ipHash' in rec.detail(row)), 'the hashed address never leaves the server');
});

test('the sheet row is in the Caregivers tab\'s own column order', () => {
  const row = rec.buildRow({ id: 'a', ref: 'APP-TEST', value: rec.normalizeApplication(good()).value, at: '2026-12-03T12:00:00Z' });
  const r = rec.sheetRow(row, 'https://app.example/recruiting#a');
  assert.equal(r.length, 15);
  assert.equal(r[0], 'Jordan Ellis'); assert.equal(r[4], 'jordan.ellis@example.com'); assert.equal(r[9], 'App ref APP-TEST');
  assert.equal(r[10], 'https://app.example/recruiting#a'); assert.equal(r[11], 'Sourced');
});

test('the website adds an Apply button to every page but the application itself', () => {
  const html = '<html><body><p>x</p></body></html>';
  assert.match(website.withApplyButton(html, '/'), /id="gfc-apply-fab" href="\/careers\/apply"/);
  assert.match(website.withApplyButton(html, '/careers/pca-student'), /href="\/careers\/apply\?role=caregiver_student"/);
  assert.equal(website.withApplyButton(html, '/careers/apply'), html);
  const lpn = '<a href="mailto:info@x.com?subject=Application%20LPN">Apply</a></body>';
  assert.match(website.withApplyButton(lpn, '/careers/lpn'), /href="mailto:info@x.com\?subject=Application%20LPN"/, 'a role not in the app yet keeps its own email link');
  // Every page in the tree gets exactly one, served or previewed.
  for (const [p, file] of Object.entries(website.PAGES)) {
    const out = website.withApplyButton(fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', file), 'utf8'), p);
    assert.equal((out.match(/id="gfc-apply-fab"/g) || []).length, p === '/careers/apply' ? 0 : 1, p);
  }
});

test('the application page posts to the app and asks for none of the dropped fields', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', 'careers__apply.html'), 'utf8');
  const main = src.slice(src.indexOf('<main'), src.indexOf('</main>'));
  assert.ok(main.includes("var ENDPOINT = '/api/website/apply'"));
  assert.ok(!/script\.google\.com/.test(main), 'no Apps Script');
  assert.ok(!/no-cors/.test(main), 'a failed send must be visible to the applicant');
  for (const id of ['id="ssn"', 'id="dob"', 'id="dlNumber"', 'id="citizen"']) assert.ok(!main.includes(id), id);
  assert.ok(main.includes('with or without reasonable accommodation'), 'the ADA wording');
  for (const f of ['careers__pca-student.html', 'careers__pca-experienced.html']) {
    const p = fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', f), 'utf8');
    assert.ok(/href="\/careers\/apply\?role=caregiver(_student)?"/.test(p), `${f} has its Apply for this role link`);
    assert.ok(!/godwinsfamilycarellc\.com\/wp-content/.test(p), `${f} loads no images from the old WordPress host`);
  }
});

test('the Recruiting module: the office by default, grantable to anyone on the team', () => {
  const u = (accountType, extra) => ({ id: 'x', ...at.fieldsFor(accountType), ...(extra || {}) });
  assert.ok(at.hasModule(u('admin'), 'recruiting'));
  assert.ok(at.hasModule(u('manager'), 'recruiting'));
  assert.ok(at.hasModule(u('coordinator'), 'recruiting'));
  assert.ok(!at.hasModule(u('caregiver', { licenseLevel: 'cna' }), 'recruiting'));
  assert.ok(!at.hasModule(u('provider'), 'recruiting'));
  assert.ok(at.hasModule(u('provider', { moduleAccess: { granted: ['recruiting'] } }), 'recruiting'), 'a clinician who screens nurse candidates can be granted it');
  assert.ok(!at.hasModule(u('client'), 'recruiting'));
});
