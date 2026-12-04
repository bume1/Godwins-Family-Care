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
  dob: '1990-01-01', ssnLast4: '12-34', citizenship: 'Lawful permanent resident', hasDriversLicense: 'Yes', dlNumber: 'ga123', dlState: 'g.a', dlExpiration: '2029-05-01',
  ssn: '123-45-6789', citizen: 'Yes'
});

test('a complete application normalises; caregiver onboarding details live only in identity', () => {
  const n = rec.normalizeApplication(good(), { today: '2026-12-03' });
  assert.ok(n.value, JSON.stringify(n));
  assert.equal(n.value.applicant.email, 'jordan.ellis@example.com');
  assert.deepEqual(n.value.answers.positions, ['Certified Nursing Assistant (CNA)'], 'only offered positions are kept');
  assert.deepEqual(n.value.answers.daysAvailable, ['Monday']);
  assert.equal(n.value.answers.workHistory.length, 1, 'an empty job block is dropped');
  assert.deepEqual(n.value.identity, { dob: '1990-01-01', ssnLast4: '1234', citizenship: 'Lawful permanent resident', hasDriversLicense: 'Yes', dlNumber: 'GA123', dlState: 'GA', dlExpiration: '2029-05-01' });
  const rest = JSON.stringify({ applicant: n.value.applicant, answers: n.value.answers });
  for (const k of ['1990-01-01', '1234', 'GA123', 'Lawful permanent', '6789']) assert.ok(!rest.includes(k), `${k} must not leave identity`);
  assert.ok(!JSON.stringify(n.value).includes('6789'), 'a full SSN is never kept');
  const row = rec.buildRow({ id: 'a1', ref: 'R1', value: n.value, at: '2026-12-03T12:00:00Z' });
  const out = JSON.stringify([rec.summary(row), rec.sheetRow(row, 'https://x'), rec.reviewFlags(row)]);
  for (const k of ['1990-01-01', '1234', 'GA123', 'Lawful permanent']) assert.ok(!out.includes(k), `${k} must not reach the list, sheet or flags`);
  assert.equal(rec.detail(row).identity.ssnLast4, '1234', 'the application detail carries it for the hiring team');
});

test('caregiver onboarding details are required, checked, and never asked of clinicians', () => {
  const miss = rec.normalizeApplication({ ...good(), dob: '', ssnLast4: '', citizenship: '', hasDriversLicense: '' }, { today: '2026-12-03' });
  assert.equal(miss.code, 'APPLY_INCOMPLETE');
  for (const m of ['your date of birth', 'the last 4 of your SSN', 'your citizenship or work status', "whether you have a driver's license"]) assert.ok(miss.missingFields.includes(m), m);
  const dl = rec.normalizeApplication({ ...good(), dlNumber: '', dlState: '' }, { today: '2026-12-03' });
  assert.ok(dl.missingFields.includes("your driver's license number"));
  const noDl = rec.normalizeApplication({ ...good(), hasDriversLicense: 'No' }, { today: '2026-12-03' });
  assert.equal(noDl.value.identity.dlNumber, '', 'a licence number is not kept when they said they have none');
  assert.equal(rec.normalizeApplication({ ...good(), ssnLast4: '12' }, { today: '2026-12-03' }).code, 'APPLY_BAD_SSN4');
  assert.equal(rec.normalizeApplication({ ...good(), dob: '2010-01-01' }, { today: '2026-12-03' }).code, 'APPLY_UNDER_18');
  assert.equal(rec.normalizeApplication({ ...good(), citizenship: 'Martian' }, { today: '2026-12-03' }).code, 'APPLY_INCOMPLETE', 'an option we never offered is not an answer');
  const clin = rec.normalizeApplication({ ...np(), dob: '1980-01-01', ssnLast4: '9999' }, { today: '2026-12-04' });
  assert.ok(clin.value && clin.value.identity === null, 'a clinician is not asked and nothing is kept');
  assert.ok(!JSON.stringify(clin.value).includes('9999'));
  assert.equal(rec.ageOn('2008-12-04', '2026-12-03'), 17); assert.equal(rec.ageOn('2008-12-03', '2026-12-03'), 18);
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

test('the application page posts to the app; only caregivers are asked onboarding details, never a full SSN', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', 'careers__apply.html'), 'utf8');
  const main = src.slice(src.indexOf('<main'), src.indexOf('</main>'));
  assert.ok(main.includes("var ENDPOINT = '/api/website/apply'"));
  assert.ok(!/script\.google\.com/.test(main), 'no Apps Script');
  assert.ok(!/no-cors/.test(main), 'a failed send must be visible to the applicant');
  for (const id of ['id="ssn"', 'id="citizen"']) assert.ok(!main.includes(id), id);
  const onb = main.slice(main.indexOf('For Onboarding') - 200, main.indexOf('Eligibility</h2>'));
  assert.ok(/data-roles="caregiver caregiver_student"/.test(onb), 'the onboarding section is for caregivers only');
  for (const id of ['id="dob"', 'id="ssnLast4"', 'id="citizenship"', 'id="hasDriversLicense"', 'id="dlNumber"', 'id="dlState"']) assert.ok(onb.includes(id), id);
  assert.ok(/id="ssnLast4"[^>]*maxlength="4"/.test(onb), 'four digits only');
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

// ---- candidates the office adds by hand (owner, 2026-12-04) --------------
const officeIn = (o = {}) => ({ firstName: 'Zara', lastName: 'Dawson', role: 'caregiver', email: 'Zara@Example.com', cell: '1-470-555-0199', city: 'Atlanta', state: 'ga', source: 'Indeed', firstContact: '2026-11-30', ...o });

test('an office-added candidate needs a name and a role, and a closed stage needs a reason', () => {
  const n = rec.normalizeOfficeCandidate(officeIn());
  assert.equal(n.value.applicant.email, 'zara@example.com');
  assert.equal(n.value.applicant.cell, '(470) 555-0199');
  assert.equal(n.value.applicant.state, 'GA');
  assert.equal(rec.normalizeOfficeCandidate({ firstName: 'A' }).code, 'CANDIDATE_INCOMPLETE');
  assert.equal(rec.normalizeOfficeCandidate(officeIn({ role: 'janitor' })).code, 'CANDIDATE_INCOMPLETE');
  assert.equal(rec.normalizeOfficeCandidate(officeIn({ email: 'nope' })).code, 'CANDIDATE_EMAIL');
  assert.equal(rec.normalizeOfficeCandidate(officeIn({ cell: '555' })).code, 'CANDIDATE_PHONE');
  assert.equal(rec.normalizeOfficeCandidate(officeIn({ stage: 'screened' })).code, 'CANDIDATE_STAGE');
  assert.equal(rec.normalizeOfficeCandidate(officeIn({ stage: 'not_now' })).code, 'CANDIDATE_REASON_REQUIRED');
  assert.ok(rec.normalizeOfficeCandidate(officeIn({ stage: 'not_now', reason: 'Took another job' })).value);
  assert.ok(rec.normalizeOfficeCandidate(officeIn({ email: '', cell: '' })).value, 'email and phone are optional');
});

test('an office row takes no identity or attestation, says where it came from, and keeps a typed next step only at its stage', () => {
  const v = rec.normalizeOfficeCandidate(officeIn({ role: 'np_primary', credentials: 'FNP-C, GA', stage: 'offer', nextStep: 'Agreement out for review', nextStepDate: '2026-12-15', note: 'Final interview Sep 22', ssnLast4: '1234', dob: '1990-01-01' })).value;
  const row = rec.buildOfficeRow({ id: 'o1', ref: 'APP-OFF', value: v, at: '2026-12-04T12:00:00Z', by: { id: 'u1', name: 'Bianca' } });
  assert.equal(row.identity, null);
  assert.equal(row.source, 'office');
  assert.equal(row.stage, 'offer');
  assert.deepEqual(row.history.map(x => x.to), ['new', 'offer']);
  assert.equal(row.notes[0].text, 'Final interview Sep 22');
  assert.ok(!JSON.stringify(row).includes('1234'), 'no identity field is taken from the office form');
  const flags = rec.reviewFlags(row).map(f => f.text).join(' | ');
  assert.match(flags, /Added by the office/);
  assert.doesNotMatch(flags, /Georgia license|DEA|BLS/, 'the form\'s checks are not read on a row with no form');
  assert.deepEqual(rec.nextStep(row), { text: 'Agreement out for review', date: '2026-12-15' });
  const moved = { ...row, stage: 'hired' };
  assert.equal(rec.nextStep(moved).text, '', 'a typed next step does not outlive its stage');
  const sr = rec.sheetRow(row, 'https://app.example/recruiting#o1');
  assert.equal(sr[2], 'FNP-C, GA');
  assert.equal(sr[7], 'Indeed');
  assert.equal(sr[11], 'Offer');
  assert.equal(sr[13], '2026-12-15');
  assert.equal(rec.summary(row).source, 'office');
});

test('the add route stores the candidate, refuses a duplicate, and takes over the office\'s own sheet row', async () => {
  const express = require('express');
  const http = require('http');
  const store = {};
  const db = { get: async (k) => store[k], set: async (k, v) => { store[k] = v; } };
  const sheetData = [['Name'], ['Someone Else', '', '', '', '', '', '', '', 'Contacted', 'Call back'], ['ZARA dawson', '', '', '', '', '', '', '', 'Contacted', 'Left voicemail 11/30']];
  const writes = [];
  const sheets = { spreadsheets: { values: {
    get: async () => ({ data: { values: sheetData } }),
    update: async (a) => { writes.push(a); },
    append: async (a) => { writes.push({ append: a }); }
  } } };
  const user = { id: 'u1', name: 'Office', role: 'admin', isSuperAdmin: true, accountStatus: 'active' };
  const createRoutes = require('../routes/recruiting');
  const router = createRoutes({
    db, authenticateToken: (req, res, next) => { req.user = user; next(); }, uuidv4: () => 'id-' + Math.random().toString(36).slice(2),
    logActivity: async () => {}, getUsers: async () => [user], getAppBaseUrl: async () => 'https://app.example', sendEmail: async () => ({}),
    emailTemplates: { renderGfcEmail: () => ({ text: '', html: '' }) }, hashIp: () => 'x', makeLimiter: () => () => false, practiceToday: () => '2026-12-04',
    drive: { getSheetsClient: async () => sheets }, env: { RECRUITING_PIPELINE_SHEET_ID: 'sheet' }
  });
  const app = express(); app.use(express.json()); app.use(router);
  const server = http.createServer(app); await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  const post = (path, body) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    const ok = at.hasModule(user, 'recruiting');
    if (!ok) user.accountTypes = ['super_admin'];
    const r1 = await post('/api/recruiting/applications', officeIn({ stage: 'interview', nextStep: 'Interview on Meet', nextStepDate: '2026-12-07' }));
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.equal(r1.body.application.source, 'office');
    assert.equal(store.job_applications.length, 1);
    const r2 = await post('/api/recruiting/applications', officeIn());
    assert.equal(r2.status, 409);
    assert.equal(r2.body.code, 'CANDIDATE_EXISTS');
    const bad = await post('/api/recruiting/applications', { firstName: 'X' });
    assert.equal(bad.status, 400);
    await new Promise(r => setTimeout(r, 50));
    assert.ok(!writes.some(w => w.append), 'no second row is added when the office already has one');
    const j = writes.find(w => /!J3$/.test(w.range));
    assert.ok(j, 'the existing row is taken over');
    assert.match(j.requestBody.values[0][0], /^Left voicemail 11\/30 \| App ref /, 'the office\'s note is kept');
    assert.ok(writes.some(w => /!L3:O3$/.test(w.range) && w.requestBody.values[0][0] === 'Interview' && w.requestBody.values[0][2] === '2026-12-07'));
    assert.equal(store.job_applications[0].sheet.adopted, true);
  } finally { server.close(); }
});

test('Update Sheet sends every candidate the sheet is missing, once, and leaves NP Priority to the office', async () => {
  const express = require('express');
  const http = require('http');
  const store = { job_applications: [
    { id: 'a', ref: 'APP-AAAAAA', applicant: { firstName: 'Cara', lastName: 'Giver' }, role: 'caregiver', source: 'office', stage: 'new', sheet: { synced: false, error: 'unauthorized_client' } },
    { id: 'b', ref: 'APP-BBBBBB', applicant: { firstName: 'Dee', lastName: 'Greene' }, role: 'np_primary', source: 'office', stage: 'reviewing' },
    { id: 'c', ref: 'APP-CCCCCC', applicant: { firstName: 'New', lastName: 'Liaison' }, role: 'liaison', source: 'website', stage: 'new', identity: { dob: '1990-01-01', ssnLast4: '1234' } },
    { id: 'd', ref: 'APP-DDDDDD', applicant: { firstName: 'Done', lastName: 'Already' }, role: 'caregiver', source: 'website', stage: 'new', sheet: { synced: true } }
  ] };
  const db = { get: async (k) => store[k], set: async (k, v) => { store[k] = v; } };
  const tabs = { Caregivers: [['Name'], ['Cara Giver', '', '', '', '', '', '', '', 'Sourced', '']], 'NP Priority': [['Name'], ['Dee Greene']], 'Clinical & Liaison': [['Name']] };
  const writes = []; const reads = [];
  const tabOf = (range) => range.split('!')[0].replace(/^'|'$/g, '').replace(/''/g, "'");
  const sheets = { spreadsheets: { values: {
    get: async (a) => (reads.push(a.range), { data: { values: tabOf(a.range) === 'NP Priority' ? tabs['NP Priority'].map(r => [r[0]]) : tabs[tabOf(a.range)] } }),
    update: async (a) => { writes.push(a); },
    append: async (a) => { writes.push({ append: a }); }
  } } };
  const user = { id: 'u1', name: 'Office', role: 'admin', isSuperAdmin: true, accountStatus: 'active', accountTypes: ['super_admin'] };
  const router = require('../routes/recruiting')({
    db, authenticateToken: (req, res, next) => { req.user = user; next(); }, uuidv4: () => 'x',
    logActivity: async () => {}, getUsers: async () => [user], getAppBaseUrl: async () => 'https://app.example', sendEmail: async () => ({}),
    emailTemplates: { renderGfcEmail: () => ({ text: '', html: '' }) }, hashIp: () => 'x', makeLimiter: () => () => false, practiceToday: () => '2026-12-04',
    drive: { getSheetsClient: async () => sheets }, env: { RECRUITING_PIPELINE_SHEET_ID: 'sheet' }, sheetPaceMs: 0
  });
  const app = express(); app.use(express.json()); app.use(router);
  const server = http.createServer(app); await new Promise(r => server.listen(0, r));
  const port = server.address().port;
  try {
    const before = await fetch(`http://127.0.0.1:${port}/api/recruiting/applications`).then(r => r.json());
    assert.equal(before.sheetBehind, 3);
    // It answers at once and works in the background, so a long catch-up
    // can never outlive the proxy in front of the app.
    const started = await fetch(`http://127.0.0.1:${port}/api/recruiting/sheet/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(started.status, 202);
    let job = (await started.json()).job;
    assert.equal(job.total, 3);
    for (let i = 0; i < 100 && job.running; i++) {
      await new Promise(ok => setTimeout(ok, 10));
      job = (await fetch(`http://127.0.0.1:${port}/api/recruiting/applications`).then(r => r.json())).sheetSync;
    }
    assert.deepEqual([job.running, job.done, job.failed], [false, 3, 0]);
    const perTab = {}; reads.forEach(x => { perTab[x] = (perTab[x] || 0) + 1; });
    assert.ok(Object.values(perTab).every(n => n === 1), 'each tab is read once per catch-up: ' + JSON.stringify(perTab));
    const appends = writes.filter(w => w.append);
    assert.equal(appends.length, 1, 'only the new liaison is added as a row');
    assert.match(appends[0].append.range, /Clinical & Liaison/);
    assert.ok(!JSON.stringify(appends).includes('1990-01-01') && !JSON.stringify(appends).includes('1234'), 'no identity details reach the sheet');
    assert.ok(!writes.some(w => /NP Priority/.test(w.range || '')), 'NP Priority is never written');
    assert.ok(writes.some(w => /Caregivers'?!J2$/.test(w.range)), 'the office caregiver takes over their existing row');
    const byId = Object.fromEntries(store.job_applications.map(x => [x.id, x.sheet]));
    assert.equal(byId.b.handKept, 'NP Priority');
    assert.ok(['a', 'b', 'c', 'd'].every(k => byId[k].synced));
    const after = await fetch(`http://127.0.0.1:${port}/api/recruiting/applications`).then(r => r.json());
    assert.equal(after.sheetBehind, 0);
  } finally { server.close(); }
});

// ---- imported candidates who applied on our earlier form (owner, 2026-12-04)
test('how an office candidate applied: validated, and our earlier form is not flagged as "no application"', () => {
  assert.deepEqual(rec.normalizeAppliedElsewhere({}), { value: null });
  assert.equal(rec.normalizeAppliedElsewhere({ appliedVia: 'fax' }).code, 'APPLIED_VIA_UNKNOWN');
  assert.equal(rec.normalizeAppliedElsewhere({ appliedVia: 'email', appliedOn: 'last week' }).code, 'APPLIED_ON_BAD');
  assert.equal(rec.normalizeAppliedElsewhere({ appliedVia: 'email', appliedOn: '2099-01-01' }).code, 'APPLIED_ON_FUTURE');
  assert.deepEqual(rec.normalizeAppliedElsewhere({ appliedVia: 'gfc_form', appliedOn: '2026-09-24' }).value, { via: 'gfc_form', on: '2026-09-24' });

  const mk = (o) => rec.buildOfficeRow({ id: 'x', ref: 'APP-XXXXXX', value: rec.normalizeOfficeCandidate(officeIn(o)).value, at: '2026-12-04T15:00:00Z', by: { id: 'u', name: 'Office' } });
  const plain = mk({});
  assert.match(rec.reviewFlags(plain).map(f => f.text).join(' '), /have not filled in our application form/);
  assert.equal(rec.summary(plain).applicationOnFile, false);

  const ours = mk({ appliedVia: 'gfc_form', appliedOn: '2026-09-24' });
  const t = rec.reviewFlags(ours).map(f => f.text).join(' ');
  assert.doesNotMatch(t, /have not filled in our application form/, 'a candidate who filled in our earlier form is not told to fill one in');
  assert.match(t, /Applied on our earlier GFC application form, Sep 24, 2026/);
  assert.match(t, /signed application is not attached yet/);
  assert.equal(rec.summary(ours).applicationOnFile, true);
  ours.appliedElsewhere.file = { fileId: 'secret-drive-id', fileName: 'Zara Dawson - Application.pdf', mime: 'application/pdf', size: 100, at: 'x' };
  ours.resume = { fileId: 'secret-2', fileName: 'r.pdf', mime: 'application/pdf', size: 10 };
  assert.equal(rec.summary(ours).flags, 0, 'nothing left to look at once both are attached');
  assert.ok(!JSON.stringify(rec.detail(ours)).includes('secret'), 'Drive ids never reach the browser');

  const board = mk({ appliedVia: 'job_board' });
  assert.match(rec.reviewFlags(board).map(f => f.text).join(' '), /Applied on a job board\. They have not filled in our application form/);
});

test('a Drive id is read out of the links the office pastes', () => {
  const id = '1irg1shMjbHUn2Vrn0IOKuZBer_RyFSQs';
  assert.equal(rec.driveIdFrom(`https://drive.google.com/file/d/${id}/view?usp=drive_link`), id);
  assert.equal(rec.driveIdFrom(`https://drive.google.com/open?id=${id}`), id);
  assert.equal(rec.driveIdFrom(`https://docs.google.com/document/d/${id}/edit`), id);
  assert.equal(rec.driveIdFrom(id), id);
  assert.equal(rec.driveIdFrom('https://example.com/x'), null);
  assert.equal(rec.driveIdFrom(''), null);
});

test('resume and application attach by upload or Drive link, only from the recruiting folders', async () => {
  const express = require('express');
  const http = require('http');
  const PDF = Buffer.from('%PDF-1.4 test');
  const files = {
    'app-file-0000000000000000000': { id: 'app-file-0000000000000000000', name: 'Zara Dawson application.pdf', mimeType: 'application/pdf', parents: ['13pwknPs3a21zYYYkmoa_pzthEIl4yFk9'], buf: PDF },
    'resume-doc-00000000000000000': { id: 'resume-doc-00000000000000000', name: 'Zara resume', mimeType: 'application/vnd.google-apps.document', parents: ['sub-folder'], buf: null },
    'sub-folder': { id: 'sub-folder', parents: ['1Fo9xc2qTeoJEYDJGDi8OybhN2c0SzkWk'] },
    'payroll-file-000000000000000': { id: 'payroll-file-000000000000000', name: 'W-9.pdf', mimeType: 'application/pdf', parents: ['payroll-folder'], buf: PDF },
    'payroll-folder': { id: 'payroll-folder', parents: [] },
    'docx-no-ext-0000000000000000': { id: 'docx-no-ext-0000000000000000', name: 'Resume 2025', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', parents: ['1Fo9xc2qTeoJEYDJGDi8OybhN2c0SzkWk'], buf: Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0]) }
  };
  const uploads = [];
  const drive = {
    getSheetsClient: async () => { throw new Error('no sheet'); },
    getFileInfo: async (id) => { if (!files[id]) throw new Error('File not found'); const { buf, ...i } = files[id]; return i; },
    downloadFileBuffer: async (id) => (files[id] ? files[id].buf : PDF),
    exportFileBuffer: async (id, mime) => { assert.equal(mime, 'application/pdf'); return PDF; },
    uploadJobApplicationFile: async (folder, name, buf, mime) => { uploads.push({ folder, name, mime }); return { fileId: 'stored-' + uploads.length }; }
  };
  const store = {};
  const db = { get: async (k) => store[k], set: async (k, v) => { store[k] = v; } };
  const user = { id: 'u1', name: 'Office', role: 'admin', isSuperAdmin: true, accountStatus: 'active', accountTypes: ['super_admin'] };
  const router = require('../routes/recruiting')({
    db, authenticateToken: (req, res, next) => { req.user = user; next(); }, uuidv4: () => 'id-' + Math.random().toString(36).slice(2),
    logActivity: async () => {}, getUsers: async () => [user], getAppBaseUrl: async () => 'https://app.example', sendEmail: async () => ({}),
    emailTemplates: { renderGfcEmail: () => ({ text: '', html: '' }) }, hashIp: () => 'x', makeLimiter: () => () => false, practiceToday: () => '2026-12-04',
    drive, env: {}
  });
  const app = express(); app.use(express.json()); app.use(router);
  const server = http.createServer(app); await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  try {
    const made = await post('/api/recruiting/applications', officeIn({ appliedVia: 'gfc_form', appliedOn: '2026-09-24' }));
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const id = made.body.application.id;
    assert.equal(made.body.application.appliedElsewhere.via, 'gfc_form');

    const out = await post(`/api/recruiting/applications/${id}/applied-elsewhere`, { driveUrl: 'https://drive.google.com/file/d/payroll-file-000000000000000/view' });
    assert.equal(out.status, 400); assert.equal(out.body.code, 'DRIVE_FILE_OUTSIDE', 'a file outside the recruiting folders is refused');
    assert.equal((await post(`/api/recruiting/applications/${id}/resume`, { driveUrl: 'nonsense' })).body.code, 'DRIVE_LINK_BAD');
    assert.equal((await post(`/api/recruiting/applications/${id}/resume`, {})).body.code, 'FILE_MISSING');

    const a1 = await post(`/api/recruiting/applications/${id}/applied-elsewhere`, { driveUrl: 'https://drive.google.com/file/d/app-file-0000000000000000000/view' });
    assert.equal(a1.status, 200, JSON.stringify(a1.body));
    assert.equal(a1.body.application.appliedElsewhere.via, 'gfc_form', 'an attach alone keeps how they applied');
    assert.equal(a1.body.application.appliedElsewhere.file.fileName, 'Zara Dawson - Application.pdf');

    const r1 = await post(`/api/recruiting/applications/${id}/resume`, { driveUrl: 'https://docs.google.com/document/d/resume-doc-00000000000000000/edit' });
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.equal(r1.body.application.resume.mime, 'application/pdf', 'a Google Doc is filed as a PDF');
    assert.equal(r1.body.summary.hasResume, true);
    assert.equal(r1.body.summary.flags, 0);

    const r2 = await post(`/api/recruiting/applications/${id}/resume`, { driveUrl: 'docx-no-ext-0000000000000000' });
    assert.equal(r2.status, 200, JSON.stringify(r2.body));
    assert.match(r2.body.application.resume.fileName, /\.docx$/, 'a Word file whose Drive name lost its extension is still read');

    // upload from the computer
    const fd = new FormData(); fd.append('file', new Blob([PDF], { type: 'application/pdf' }), 'resume.pdf');
    const up = await fetch(`${base}/api/recruiting/applications/${id}/resume`, { method: 'POST', body: fd }).then(r => r.json());
    assert.equal(up.application.resume.mime, 'application/pdf');
    assert.ok(uploads.every(u => u.folder.startsWith(made.body.application.ref)), 'copies go in the candidate\'s own folder');

    const opened = await fetch(`${base}/api/recruiting/applications/${id}/application-file`);
    assert.equal(opened.status, 200);
    const row = store.job_applications.find(r => r.id === id);
    assert.ok(row.notes.some(n => /Attached the resume/.test(n.text)) && row.notes.some(n => /Replaced the resume/.test(n.text)));
  } finally { server.close(); }
});
