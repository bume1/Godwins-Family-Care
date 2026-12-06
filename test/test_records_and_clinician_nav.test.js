'use strict';
// Test patients in the live app, and the clinician navigation (owner, 2026-12-05).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const tr = require('../testRecords');
const quoSms = require('../quoSms');
const phoneLogin = require('../phoneLogin');

const root = path.join(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'public', 'clinical.html'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

test('a TEST record is named so in capitals, or flagged', () => {
  assert.equal(tr.isTestRecord({ name: 'TEST Patient Vinings' }), true);
  assert.equal(tr.isTestRecord({ name: 'Testa Brown' }), false);
  assert.equal(tr.isTestRecord({ name: 'Test Brown' }), false, 'only the capital TEST prefix counts');
  assert.equal(tr.isTestRecord({ name: 'Ada Bell', isTestRecord: true }), true);
  assert.equal(tr.isTestRecord(null), false);
});

test('a test patient faxes only to a GFC number', () => {
  const p = { name: 'TEST Patient One' };
  assert.equal(tr.testFaxRefusal(p, '(770) 275-8991', ['770-275-8991']), null);
  assert.equal(tr.testFaxRefusal(p, '1-770-275-8991', ['7702758991']), null);
  const r = tr.testFaxRefusal(p, '404-555-0100', ['770-275-8991']);
  assert.equal(r.code, 'TEST_PATIENT_FAX');
  assert.match(r.error, /770-275-8991/);
  assert.equal(tr.testFaxRefusal({ name: 'Ada Bell' }, '404-555-0100', ['770-275-8991']), null, 'a real patient is untouched');
  assert.equal(tr.testFaxRefusal(p, '404-555-0100', []).code, 'TEST_PATIENT_FAX', 'no own number known: refused');
});

test('a test patient is never texted', () => {
  const opted = { role: 'client', smsOptIn: { enabled: true } };
  assert.equal(quoSms.textsOn({ ...opted, name: 'Ada Bell' }), true);
  assert.equal(quoSms.textsOn({ ...opted, name: 'TEST Patient One' }), false);
  const phoneOnly = { role: 'client', loginPhone: '+14045550100', email: '', accountStatus: 'active' };
  assert.equal(phoneLogin.mayTextNotices({ ...phoneOnly, name: 'TEST Patient One' }), false);
});

test('the server guards fax, billing and email for test patients', () => {
  const fax = server.slice(server.indexOf("app.post('/api/clinical/orders/:orderId/fax'"));
  assert.ok(fax.indexOf('testRecords.testFaxRefusal') > 0 && fax.indexOf('testRecords.testFaxRefusal') < fax.indexOf('ringrx.sendFax'),
    'the test fax check runs before RingRx is called');
  const bill = server.slice(server.indexOf("/encounters/:euuid/billing-submit'"));
  assert.ok(bill.indexOf('TEST_BILLING_REFUSAL') > 0 && bill.indexOf('TEST_BILLING_REFUSAL') < bill.indexOf('const biller'));
  const gate = server.slice(server.indexOf('const recipientMayBeEmailed'), server.indexOf('const textInPlaceOfEmail'));
  assert.match(gate, /isTestPatientSide\(user, users\)/);
  assert.match(gate, /testRecords\.testEmailAllowed\(recipientEmail, admins\)/);
});

test('a test patient is emailed only at a plus address of a Super Admin inbox (owner, 2026-12-05)', () => {
  const admins = [{ email: 'Owner@Example.com', role: 'admin' }, { email: 'gone@example.com', role: 'admin', accountStatus: 'inactive' }];
  assert.equal(tr.testEmailAllowed('owner+vinings@example.com', admins), true, 'a tag on the admin inbox lands with the admin');
  assert.equal(tr.testEmailAllowed('owner@example.com', admins), false, 'the untagged inbox itself is not a test patient address');
  assert.equal(tr.testEmailAllowed('someone+vinings@example.com', admins), false, 'a plus address of anyone else is refused');
  assert.equal(tr.testEmailAllowed('owner+x@other.com', admins), false, 'same name, another domain: refused');
  assert.equal(tr.testEmailAllowed('gone+x@example.com', admins), false, 'an inactive admin does not count');
  assert.equal(tr.testEmailAllowed('', admins), false);
  assert.equal(tr.plusBase('a+b+c@x.com'), 'a@x.com');
  // A named test inbox (TEST_EMAIL_INBOXES) counts too, tagged only.
  assert.equal(tr.testEmailAllowed('tester+vinings@mail.test', [], ['tester@mail.test']), true);
  assert.equal(tr.testEmailAllowed('tester@mail.test', [], ['tester@mail.test']), false);
  assert.equal(tr.testEmailAllowed('other+v@mail.test', [], ['tester@mail.test']), false);
  assert.deepEqual(tr.testInboxesFromEnv(' A@x.com, bad, b+c@y.com ,c@z.com'), ['a@x.com', 'c@z.com']);
});

test('the calendar is in the main list and on the phone bar', () => {
  assert.match(page, /\{ key: 'schedule', tab: 'Calendar', icon: 'ti-calendar-week', group: 'main', phone: true \}/);
  const nav = page.slice(page.indexOf('const NAV_VIEWS'), page.indexOf(']);', page.indexOf('const NAV_VIEWS')));
  assert.ok(nav.indexOf("key: 'schedule'") < nav.indexOf("key: 'inbox'"), 'Calendar comes before Inbox');
  assert.equal((nav.match(/phone: true/g) || []).length, 4, 'four views on the phone bar, plus More');
});

test('chart tabs follow the visit, and prescriptions are named', () => {
  const t = page.slice(page.indexOf('const tabs = ['), page.indexOf('];', page.indexOf('const tabs = [')));
  const order = [...t.matchAll(/\['(\w+)', '([^']+)'/g)].map(m => m[1]);
  assert.deepEqual(order.slice(0, 5), ['summary', 'visits', 'orders', 'medications', 'results']);
  assert.match(t, /\['medications', 'Meds & Rx'/);
  assert.doesNotMatch(t, /Rest of Record/);
});

test('the chart banner offers the quick actions, drawn from capabilities', () => {
  const qa = page.slice(page.indexOf('const ChartQuickActions'), page.indexOf('const PatientBanner'));
  for (const label of ['Order Lab or Imaging', 'Refer', 'Prescribe or Refill', 'Results', 'Draft an Order']) assert.ok(qa.includes(`'${label}'`), label);
  assert.match(qa, /useCan\('prescribe'\)/);
  assert.match(page, /<ChartQuickActions onGo=\{onGo\} \/>/);
  assert.match(page, /onGo=\{setTab\} \/>/);
});

test('setup checks name what a new clinician is missing', () => {
  const { setupChecks } = require('../clinicianSetup');
  const np = { role: 'user', clinicalRole: 'provider', hasClinicalAccess: true, prescriberCredential: 'NP' };
  const bare = setupChecks(np, { emr: { connected: false }, patientCount: 0 });
  assert.equal(bare.ready, false);
  const missing = bare.checks.filter(c => !c.ok).map(c => c.key).sort();
  assert.deepEqual(missing, ['delegatingPhysician', 'emrLogin', 'emrProvider', 'npi', 'patients', 'protocol']);
  for (const c of bare.checks.filter(c => !c.ok)) assert.ok(c.fix && c.fix.length > 20, c.key);
  const full = setupChecks({ ...np, npi: '1234567893', protocolNumber: '341150', openEmrProviderId: '9', delegatingPhysician: { name: 'Dr. Test Physician', address: '1 Test St, Atlanta GA', phone: '770-555-0100' } }, { emr: { connected: true }, patientCount: 3 });
  assert.equal(full.ready, true);
  const md = setupChecks({ role: 'user', clinicalRole: 'provider', hasClinicalAccess: true, prescriberCredential: 'MD', npi: '1', openEmrProviderId: '2' }, { emr: { connected: true }, patientCount: null });
  assert.equal(md.ready, true, 'an MD needs no protocol, and an unscoped viewer has no patient count');
  const none = setupChecks({ role: 'user' }, {});
  assert.equal(none.ready, false); assert.equal(none.checks[0].key, 'role');
  assert.match(page, /<SetupCard setup=\{emrStatus && emrStatus\.mySetup\} \/>/);
  assert.match(server, /mySetup = clinicianSetup\.setupChecks\(setupUser/);
  // req.user carries no prescriberCredential or protocolNumber, so the status
  // route must read them off the stored user or the card is always wrong.
  assert.match(server, /prescriberCredential: me\.prescriberCredential/);
  assert.match(server, /protocolNumber: me\.protocolNumber/);
  assert.match(server, /delegatingPhysician: me\.delegatingPhysician/);
  const half = setupChecks({ ...np, npi: '1234567893', protocolNumber: '341150', openEmrProviderId: '9', delegatingPhysician: { name: 'Dr. X' } }, { emr: { connected: true }, patientCount: 3 });
  assert.equal(half.ready, false, 'a delegating physician with no address or phone is not on file');
});

// Owner, 2026-12-05: one care management note; minutes count by who did it.
test('CCM minutes count for US-based clinical staff and coordinators, never for staff outside the US', () => {
  const roles = require('../clinicalRoles');
  const apptTypes = require('../appointmentTypes');
  assert.equal(roles.ccmMinutesCount({ role: 'user', hasClinicalAccess: true, clinicalRole: 'rn' }), true);
  assert.equal(roles.ccmMinutesCount({ role: 'user', hasClinicalAccess: true, clinicalRole: 'coordinator' }), true);
  assert.equal(roles.ccmMinutesCount({ role: 'user', hasClinicalAccess: true, clinicalRole: 'coordinator', worksOutsideUs: true }), false);
  assert.equal(roles.ccmMinutesCount({ role: 'user', hasClinicalAccess: true, clinicalRole: 'provider', worksOutsideUs: true }), false);
  assert.equal(roles.ccmMinutesCount({ role: 'client' }), false);
  assert.equal(apptTypes.signsUnbilled('pc_phone_ccm', 'coordinator'), true);
  assert.equal(apptTypes.signsUnbilled('pc_phone_ccm', 'provider'), false, 'a provider-signed call still goes to billing');
  assert.equal(apptTypes.signsUnbilled('pc_follow_up', 'coordinator'), false);
  const server = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /record\.ccmMinutes = \{[\s\S]{0,200}counts: clinicalRoles\.ccmMinutesCount\(req\.user\)/);
  assert.match(server, /worksOutsideUs: freshUser\.worksOutsideUs === true/);
});

test('digest visit line opens the schedule on its date; no provider-directory notice on the clinician calendar', () => {
  const fs = require('fs');
  const html = fs.readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  assert.ok(html.includes("onGo(o.view, o.date ? { date: o.date } : undefined)"), 'digest passes the date');
  assert.ok(html.includes('initialDate={scheduleDate}'), 'schedule receives the date');
  assert.ok(!html.includes('{providersData.notice}'), 'build text about the EMR ACL is not shown to clinicians');
});

test('a note opened from a booked visit takes the visit\'s place and date; the banner claims nothing while loading', () => {
  const page = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  assert.match(page, /String\(x\.eid\) === String\(appointmentEid\)/, 'the note looks up its own appointment');
  assert.match(page, /if \(a\.location === 'telehealth'\) setVisit\(v => \(\{ \.\.\.v, modality: 'telehealth' \}\)\)/);
  assert.match(page, /else if \(known\) setVisit\(v => \(\{ \.\.\.v, location: a\.location \}\)\)/, 'the booking wins over the usual location');
  assert.match(page, /\}, \[patient\.id, appointmentEid\]\);/);
  assert.match(page, /apptInfo && apptInfo\.date \? new Date\(`\$\{apptInfo\.date\}T12:00:00`\)/, 'the header shows the visit date, read at midday so it is not a day early');
  assert.match(page, /\{!banner \? 'Loading…' : \(idBits\.length/);
  assert.match(page, /\{banner \? <AllergyStrip allergies=\{b\.allergies\} \/> : <div[^>]*>Loading allergies…<\/div>\}/);
});

test('an encounter dated Dec 7 reads Dec 7: OpenEMR wall time is not UTC', () => {
  const repo = require('../clinicalRepository');
  assert.strictEqual(repo.summarizeEncounter({ id: 'e', period: { start: '2026-12-07T00:00:00+00:00' } }).start, '2026-12-07T00:00:00');
  assert.strictEqual(repo.summarizeEncounter({ id: 'e', period: { start: '2026-12-07T09:00:00Z' } }).start, '2026-12-07T09:00:00');
  assert.strictEqual(repo.summarizeEncounter({ id: 'e', period: { start: '2026-12-07' } }).start, '2026-12-07');
  assert.strictEqual(repo.summarizeEncounter({ id: 'e', period: {} }).start, null);
});

test('a future visit stays Upcoming after its note is started; no build text under the list', () => {
  const page = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  assert.match(page, /const isUpcoming = \(a\) => a\.date >= today && \(a\.state === 'scheduled' \|\| a\.state === 'documented'\);/);
  assert.ok(!/Book the next visit/.test(page));
});

test('walkthrough text fixes: build text admin-only, honest stepper, dx hint, code-search notice admin-only', () => {
  const fs = require('fs');
  const page = fs.readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  const server = fs.readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(!page.includes('Anyone writing on this chart can keep editing'), 'draft banner carries no build text');
  assert.ok(!page.includes('Record one anyway if the visit warrants it'), 'risk card carries no instruction');
  assert.match(page, /<AdminOnly><span>OpenEMR encounter/, 'EMR encounter number is admin-only');
  assert.match(page, /<AdminOnly><div className="text-xs text-stone-500">OpenEMR billing note/, 'billing note is admin-only');
  assert.match(page, /<AdminOnly><p className="text-\[11px\] text-stone-600">Quest labs are entered/, 'Quest instruction is admin-only');
  assert.match(page, /s\.key === 'sign' && <span[^>]*>ready<\/span>/, 'unsigned Sign step reads ready, never done');
  assert.match(page, /s\.key !== 'actions'/, 'optional Orders & Rx never reads done');
  assert.match(page, /pick one or more/, 'disabled Record Order says why');
  assert.match(server, /notice: req\.user\.role !== 'admin' \? undefined/, 'code-search notice is admin-only');
  assert.ok(!server.includes('(transmission is manual)'), 'order message carries no build text');
});

test('a TEST patient Rx never lands with a real prescriber', () => {
  const tr = require('../testRecords');
  const bethel = { id: 'b', name: 'Bethel Godwins' };
  const testNp = { id: 't', name: 'TEST Provider' };
  const admin = { id: 'a', name: 'Owner', role: 'admin' };
  const rn = { id: 'r', name: 'Real RN' };
  const testPt = { id: 'p', name: 'TEST Vinings Patient' };
  const realPt = { id: 'q', name: 'Jane Doe' };
  assert.strictEqual(tr.testLicenseHolder(realPt, testNp, bethel), bethel, 'a real patient keeps the practice licence holder');
  assert.strictEqual(tr.testLicenseHolder(testPt, testNp, bethel), testNp, 'TEST staff are prescriber of record on a TEST patient');
  assert.strictEqual(tr.testLicenseHolder(testPt, admin, bethel), admin, 'a Super Admin testing is their own holder');
  assert.strictEqual(tr.testLicenseHolder(testPt, rn, bethel), null, 'a real holder is never used for a TEST patient');
  const server = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  assert.strictEqual((server.match(/testRecords\.testLicenseHolder\(/g) || []).length, 2, 'entry and the form context both apply it');
});

test('signing walkthrough: no instructional text after signing, facts minutes carry to the sign card', () => {
  const fs = require('fs');
  const html = fs.readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  const srv = fs.readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  for (const gone of ['Corrections go in as addenda below', 'signed as you, timestamped now', 'service codes are added and the visit submitted by billing',
    'Publishing again is safe', 'signed before portal publishing existed', 'this is how it stops being forgotten', 'Unverified and not saved to the chart. Confirm']) {
    assert.ok(!html.includes(gone), `still shows: ${gone}`);
  }
  assert.ok(!srv.includes('billing adds the service codes and submits'));
  assert.match(html, /\{!result && <div className="border-2 border-amber-400/);
  assert.match(html, /setTotalMins\(m => m \|\| String\(factsMinutes\)\)/);
  assert.match(html, /useEffect\(\(\) => \{ setMsg\(null\); \}, \[step\]\)/);
});

test('results walkthrough: no instructional text on the results screens, lab statuses read as words', () => {
  const fs = require('fs');
  const html = fs.readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  for (const gone of ['The PDF is the record', 'Patients do not see these values', 'never shown on the patient portal', 'The attached report is the record. Open a row']) {
    assert.ok(!html.includes(gone), `still shows: ${gone}`);
  }
  assert.match(html, /submitted: 'Submitted', collected: 'Collected'/);
});
