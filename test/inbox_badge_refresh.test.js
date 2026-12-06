'use strict';
// After acknowledging a result or finishing an inbox item, the Inbox tab and
// sidebar counts must refresh without a page reload (found Dec 6 2026: the
// Results tab still read "(1)" over an empty list).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const src = fs.readFileSync(require('path').join(__dirname, '..', 'public', 'clinical.html'), 'utf8');

test('the Inbox and Results tabs are handed loadBadges', () => {
  assert.match(src, /<InboxView[\s\S]{0,300}?onChanged=\{loadBadges\}/);
  assert.match(src, /<ResultsInbox [^\n]*onChanged=\{loadBadges\}/);
});

test('acknowledging a result calls onChanged', () => {
  assert.match(src, /<ResultAckForm r=\{r\} onDone=\{\(\) => \{ setOpenId\(null\); load\(\); if \(onChanged\) onChanged\(\); \}\} \/>/);
});

test('every inbox reload refreshes the counts', () => {
  assert.match(src, /api\.inbox\(\)\.then\(r => \{ setData\(r\); setErr\(''\); if \(onChanged\) onChanged\(\); \}\)/);
});
