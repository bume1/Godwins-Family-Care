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
