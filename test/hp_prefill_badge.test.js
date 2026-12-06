// Walkthrough 2026-12-06: the Chief Complaint box read "FROM INTAKE — TAP TO
// CONFIRM" when intake supplied nothing, and kept saying it after the
// clinician typed their own words.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');

test('chief concern is marked from intake only when intake supplied it', () => {
  const i = src.indexOf('<Prefilled fieldKey="chiefConcern"');
  assert.ok(i > 0);
  const tag = src.slice(i, src.indexOf('>', i) + 1);
  assert.ok(/quiet=\{!pf\.chiefConcern\}/.test(tag), 'badge shown with nothing pre-filled');
});

test('typing in the chief concern confirms it', () => {
  const i = src.indexOf('<Prefilled fieldKey="chiefConcern"');
  const body = src.slice(i, src.indexOf('</Prefilled>', i));
  assert.ok(/set\('chiefConcern', v\); confirm\('chiefConcern'\)/.test(body), 'editing does not confirm');
});

test('a quiet Prefilled renders no badge', () => {
  const i = src.indexOf('const Prefilled = ');
  const body = src.slice(i, src.indexOf('};', i));
  assert.ok(/if \(quiet\) return <div>\{children\}<\/div>;/.test(body));
});

test('order form guidance sits behind Hint, not on screen for clinicians', () => {
  const fs = require('fs');
  const page = fs.readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  assert.doesNotMatch(page, /<p className="text-\[11px\] text-stone-600">Imaging centre\. Leave the fax blank/);
  assert.match(page, /Imaging centre <Hint>Leave the fax blank/);
  assert.match(page, /<b>Agency not confirmed yet<\/b> <Hint>Place the order now/);
});

test('order detail hides internal record ids and names the referral destination in words', () => {
  const fs = require('fs');
  const src = fs.readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  assert.ok(src.includes("&& !/Id$/.test(k))"), 'order detail must drop *Id keys from the facts list');
  assert.ok(src.includes("external: 'Outside provider', internal: 'Our care team'"), 'destination is shown in words');
  assert.ok(!src.includes('Saved fax {chosenSaved.faxFormatted}. A change typed below applies to this referral only.'), 'saved-fax guidance sits behind Hint');
});

test('standing-order form can name patients, and its guidance sits behind Hint', () => {
  const fs = require('fs');
  const src = fs.readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  const form = src.slice(src.indexOf('const ProtocolForm'), src.indexOf('const ProtocolDetail'));
  assert.ok(form.includes("toggle('namedClientIds', p.id)"), 'named scope needs a patient picker');
  assert.ok(form.includes("namedClientIds: f.namedClientIds"), 'named patients are sent to the server');
  assert.ok(!form.includes("permission flag wearing a document's clothes"), 'expiry guidance is plain and behind Hint');
  assert.ok(!src.includes('Nothing outside this list can be ordered under the protocol — a test typed in'), 'tests guidance behind Hint');
});

test('a standing order with a bare expiry date lasts through that whole day in Georgia', () => {
  const so = require('../standingOrders');
  const author = { id: 'p1', name: 'Test Provider', role: 'user', clinicalRole: 'provider', npi: '1234567893' };
  const input = {
    title: 'TEST panel', permittedOrderTypes: ['lab'], permittedTests: ['HbA1c'],
    permittedExecutorRoles: ['rn'], indications: ['E11.9'],
    effectiveAt: '2026-12-01', expiresAt: '2026-12-31', status: 'draft'
  };
  const built = so.buildStandingOrder({ id: 'x', input, author, at: '2026-12-06T15:00:00.000Z' });
  assert.ok(built.standingOrder, built.error);
  const o = built.standingOrder;
  // Midnight Eastern on Dec 1 (EST, UTC-5), and the last instant of Dec 31.
  assert.equal(o.effectiveAt, '2026-12-01T05:00:00.000Z');
  assert.equal(o.expiresAt, '2027-01-01T04:59:59.999Z');
  // Still good at 9 PM Eastern on Dec 31; lapsed one minute after midnight.
  const live = { ...o, status: 'active', signedAt: o.createdAt || '2026-12-06T15:00:00.000Z' };
  assert.equal(so.effectiveStatus(live, '2027-01-01T02:00:00.000Z'), 'active');
  assert.equal(so.effectiveStatus(live, '2027-01-01T05:01:00.000Z'), 'expired');
  // The refusal names the day the provider typed, not the UTC day.
  const r = so.authorizeExecution({ standingOrder: live, actor: { clinicalRole: 'rn' }, orderType: 'lab', tests: ['HbA1c'], diagnosisCodes: ['E11.9'], clientId: 'c', at: '2027-01-02T12:00:00.000Z' });
  assert.match(r.error, /expired 2026-12-31\./);
});

test('results inbox reads the escalation wait in minutes and keeps its guidance behind Hint', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  const m = page.match(/const escalationWait = \(hours\) => \{[\s\S]*?\n    \};/);
  assert.ok(m, 'escalationWait helper present');
  const escalationWait = new Function(`${m[0]}; return escalationWait;`)();
  assert.equal(escalationWait(0.25), '15 minutes');
  assert.equal(escalationWait(4), '4 hours');
  assert.equal(escalationWait(1), '1 hour');
  assert.match(page, /<Hint>If anything on the report is flagged high, low or abnormal/);
  assert.match(page, /Escalation <Hint>/);
});
