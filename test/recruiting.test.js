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
  // Every open role applies through the app now (phase two): no button sends anyone to email.
  const pages = { '/careers/lpn': 'lpn', '/careers/nurse-practitioner': 'np_primary', '/careers/nurse-practitioner-behavioral': 'pmhnp',
    '/careers/collaborating-physician': 'collaborating_physician', '/careers/community-care-liaison': 'liaison' };
  for (const [p, role] of Object.entries(pages)) {
    const out = website.withApplyButton('<a href="mailto:info@x.com?subject=Apply">Apply</a></body>', p);
    assert.match(out, new RegExp(`id="gfc-apply-fab" href="/careers/apply\\?role=${role}"`), p);
    assert.ok(rec.roleOf(role) && rec.roleOf(role).open, `${role} is a role the form takes`);
    assert.equal(rec.roleOf(role).page, p, `${role} points back at its own careers page`);
  }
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
  for (const r of rec.ROLES.filter(x => x.open)) {
    assert.ok(main.includes(`name="role" value="${r.id}"`), `the form offers ${r.id}`);
    const f = 'careers__' + r.page.replace('/careers/', '') + '.html';
    const p = fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', f), 'utf8');
    assert.ok(p.includes(`href="/careers/apply?role=${r.id}"`), `${f} has its own Apply link`);
    assert.ok(!/mailto:[^"]*subject=Application/i.test(p), `${f} no longer asks for an emailed application`);
  }
  for (const f of ['careers__pca-student.html', 'careers__pca-experienced.html']) {
    const p = fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', f), 'utf8');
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

// ---- Phase two (owner, 2026-12-04): clinical and liaison roles ------------
const base = () => ({
  firstName: 'Riley', lastName: 'Morgan', email: 'riley@example.com', cell: '(678) 555-0142', streetAddress: '9 Sample Road', city: 'Marietta', zip: '30060',
  adult: 'Yes', workEligible: 'Yes', essentialFunctions: 'Yes', crimeViolence: 'No', crimeDishonesty: 'No', crimeSexual: 'No', crimeSubstances: 'No',
  bgConsent: 'true', certAck: 'true', sigName: 'Riley Morgan'
});
const np = () => ({ ...base(), role: 'np_primary', reliableTransport: 'Yes', licenseType: 'FNP', licenseState: 'ga', licenseNumber: 'RN-TEST-1',
  yearsExperience: '3 to 5 years', licenseAction: 'No', npi: '1234567893', dea: 'Yes, active', cpExams: 'Yes', bls: 'Yes', homeVisits: 'Yes',
  employmentTypes: 'Part-time,Made up', payPreference: 'Either', positions: 'Certified Nursing Assistant (CNA)', certType: 'CNA', studentSchool: 'X' });

test('a nurse practitioner application keeps its licence answers and none of the caregiver ones', () => {
  const n = rec.normalizeApplication(np(), { today: '2026-12-04' });
  assert.ok(n.value, JSON.stringify(n));
  const q = n.value.answers;
  assert.equal(q.licenseState, 'GA'); assert.equal(q.npi, '1234567893'); assert.equal(q.dea, 'Yes, active');
  assert.deepEqual(q.employmentTypes, ['Part-time'], 'only offered schedule types are kept');
  assert.deepEqual(q.positions, [], 'caregiver positions are not stored against a clinical role');
  assert.equal(q.certType, ''); assert.equal(q.school, '');
  const miss = rec.normalizeApplication({ ...np(), licenseType: '', licenseNumber: '', yearsExperience: '', licenseAction: '' });
  assert.equal(miss.code, 'APPLY_INCOMPLETE');
  for (const m of ['your license type', 'your license number', 'your years of experience', 'the license history question']) assert.ok(miss.missingFields.includes(m), m);
  assert.equal(rec.normalizeApplication({ ...np(), licenseType: 'PMHNP' }).code, 'APPLY_INCOMPLETE', 'a PMHNP licence is not offered on the primary care form');
  assert.equal(rec.normalizeApplication({ ...np(), npi: '1234567890' }).code, 'APPLY_BAD_NPI');
  assert.ok(rec.normalizeApplication({ ...np(), npi: '' }).value, 'an NPI is optional');
  assert.ok(!rec.npiValid('123456789'));
});

test('the physician and the liaison are not asked about transport; the physician names a specialty', () => {
  const md = { ...base(), role: 'collaborating_physician', licenseType: 'MD', licenseNumber: 'MD-TEST', yearsExperience: 'More than 10 years', licenseAction: 'No' };
  assert.ok(rec.normalizeApplication(md).code === 'APPLY_INCOMPLETE' && rec.normalizeApplication(md).missingFields.includes('your specialty'));
  const ok = rec.normalizeApplication({ ...md, specialty: 'Internal medicine', reliableTransport: 'No' });
  assert.ok(ok.value); assert.equal(ok.value.answers.reliableTransport, '', 'not asked, not stored');
  const li = rec.normalizeApplication({ ...base(), role: 'liaison', referralExperience: 'No', partnerTypes: ['Skilled nursing', 'Nope'], licenseNumber: 'X' });
  assert.ok(li.value, JSON.stringify(li));
  assert.deepEqual(li.value.answers.partnerTypes, ['Skilled nursing']);
  assert.ok(!('licenseNumber' in li.value.answers), 'a liaison has no licence fields');
  const row = rec.buildRow({ id: 'l', ref: 'APP-LI', value: li.value, at: '2026-12-04T12:00:00Z' });
  assert.match(rec.reviewFlags(row).map(f => f.text).join(' | '), /referral relationships/);
});

test('licence flags: out of state, expired, an action, too few years and no DEA are read by a person', () => {
  const v = rec.normalizeApplication({ ...np(), licenseState: 'FL', licenseExpiration: '2026-01-01', licenseAction: 'Yes', licenseActionExplain: 'Probation in 2015',
    yearsExperience: '1 year', dea: 'No', bls: 'No' }, { today: '2026-12-04' }).value;
  const row = rec.buildRow({ id: 'n', ref: 'APP-NP', value: v, at: '2026-12-04T12:00:00Z' });
  const t = rec.reviewFlags(row, { today: '2026-12-04' }).map(f => f.text).join(' | ');
  for (const rx of [/Georgia/, /License has expired/, /OIG/, /at least 2 years/, /No DEA/, /BLS/]) assert.match(t, rx);
  assert.equal(row.stage, 'new');
  const lpn = rec.normalizeApplication({ ...base(), role: 'lpn', reliableTransport: 'Yes', licenseType: 'LPN', licenseState: 'SC', licenseNumber: 'LPN-1', yearsExperience: '2 years', licenseAction: 'No', npi: '1234567893' }).value;
  assert.ok(!('npi' in lpn.answers), 'an LPN is not asked for an NPI');
  const lrow = rec.buildRow({ id: 'p', ref: 'APP-LPN', value: lpn, at: '2026-12-04T12:00:00Z' });
  assert.match(rec.reviewFlags(lrow).map(f => f.text).join(' | '), /Compact/i);
});

test('each family has its own screening questions, and the sheet tab follows the role', () => {
  for (const r of rec.ROLES) assert.ok(rec.screenQuestionsFor(r.id).length >= 3, r.id);
  assert.notDeepEqual(rec.screenQuestionsFor('np_primary'), rec.screenQuestionsFor('caregiver'));
  assert.notDeepEqual(rec.screenQuestionsFor('liaison'), rec.screenQuestionsFor('collaborating_physician'));
  assert.deepEqual(rec.screenQuestionsFor('caregiver'), rec.SCREEN_QUESTIONS);
  assert.equal(rec.sheetTabFor('caregiver'), 'Caregivers');
  assert.equal(rec.sheetTabFor('lpn'), 'Caregivers');
  for (const id of ['np_primary', 'pmhnp', 'collaborating_physician', 'liaison']) assert.equal(rec.sheetTabFor(id), 'Clinical & Liaison', id);
  const row = rec.buildRow({ id: 'n', ref: 'APP-NP', value: rec.normalizeApplication(np()).value, at: '2026-12-04T12:00:00Z' });
  const r = rec.sheetRow(row, 'https://app.example/recruiting#n');
  assert.equal(r.length, 15);
  assert.match(r[2], /FNP GA/); assert.match(r[2], /NPI 1234567893/);
  const key = rec.screenQuestionsFor('np_primary')[0].key;
  assert.equal(rec.normalizeOutcome({ outcome: 'advance', answers: { [key]: 'Yes, ready' } }, 'np_primary').value.stage, 'interview');
});
