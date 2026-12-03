'use strict';
// A coordinator's refill REQUEST form must not tell them their own prescriber
// credential is missing when the real gap is that no iPrescribe licence holder
// is set (owner, 2026-12-03). The coordinator has no credential and needs none.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
const start = src.indexOf('const RxForm = (');
const form = src.slice(start, src.indexOf('Save for iPrescribe', start) + 40);

test('a request with no licence holder names the missing setting', () => {
  assert.ok(start > 0);
  assert.match(form, /requestOnly && !p\.viaLicenseHolder && \(\s*<p[^>]*>\s*No prescriber is set for iPrescribe yet/);
});

test('the own-credential message is not shown to a requester with no holder', () => {
  assert.match(form, /\{!p\.prescriberCredential && !\(requestOnly && !p\.viaLicenseHolder\) && \(/);
});

test('Send Request stays disabled until a licence holder is set', () => {
  assert.match(form, /disabled=\{busy \|\| \(requestOnly && !p\.viaLicenseHolder\) \|\|/);
});
