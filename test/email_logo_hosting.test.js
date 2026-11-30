'use strict';
// Owner report, 2026-11-30: the signature logo showed as a broken image. It
// pointed at a WordPress upload that was not part of the media copied when
// the site moved into the app. The logos now come from the app's own
// committed public/brand folder, by absolute https URL.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { renderGfcEmail } = require('../emailTemplates');

test('every image in a rendered email is an absolute https URL to a file the app ships', () => {
  const { html } = renderGfcEmail({ paragraphs: ['Hello there.'] });
  const srcs = [...html.matchAll(/<img[^>]+src="([^"]+)"/g)].map(m => m[1]);
  assert.equal(srcs.length, 2, 'header and signature logos');
  for (const s of srcs) {
    assert.match(s, /^https:\/\//, 'an inbox cannot load a relative path');
    assert.doesNotMatch(s, /wp-content/, 'not the old WordPress uploads');
    const u = new URL(s);
    assert.match(u.pathname, /^\/brand\//);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', u.pathname)), `${u.pathname} is committed in public/`);
  }
});

test('each logo carries width and height so a client that blocks images keeps the layout', () => {
  const { html } = renderGfcEmail({ paragraphs: ['x'] });
  for (const m of html.matchAll(/<img[^>]*>/g)) {
    assert.match(m[0], /width="\d+"/);
    assert.match(m[0], /height="\d+"/);
    assert.match(m[0], /alt="[^"]+"/);
  }
});
