// A stored file opens ON THE PAGE on the staff side (owner report, 2026-12-08:
// "files attached to tasks aren't opening in the onboarding area"). The pages
// fired a hidden download link, which showed nothing on a phone or in the
// in-app browser; the client page had the same fix in #486.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('onboarding, the Training Library and My GFC open documents through the shared preview', () => {
  for (const f of ['public/onboarding.html', 'public/staff-library.js', 'public/my-gfc.js']) {
    const src = strip(read(f));
    assert.match(src, /const openFile = async \(path, name\) => window\.GFCFilePreview\.open\(\{ path, name, token: getToken\(\) \}\)/, `${f} opens files in the preview`);
  }
});

test('no staff page opens a document through a hidden download link any more', () => {
  for (const f of ['public/onboarding.html', 'public/staff-library.js']) {
    assert.doesNotMatch(strip(read(f)), /a\.download\s*=/, `${f} still forces a download`);
  }
  // My GFC keeps exactly one: the hours spreadsheet export, which IS a download.
  const my = strip(read('public/my-gfc.js'));
  assert.strictEqual((my.match(/a\.download\s*=/g) || []).length, 1);
  assert.match(my, /downloadFile\('\/api\/scheduling\/my-hours\.csv'/);
});

test('every page that loads those scripts loads the preview too', () => {
  for (const f of ['public/onboarding.html', 'public/my.html', 'public/admin-hub.html', 'public/caregiver.html', 'public/offer.html']) {
    assert.match(read(f), /<script src="\/file-preview\.js"><\/script>/, `${f} is missing /file-preview.js`);
  }
});

test('the preview sends the token in the header, never the URL', () => {
  const src = strip(read('public/file-preview.js'));
  assert.match(src, /headers: \{ Authorization: 'Bearer ' \+/);
  assert.doesNotMatch(src, /[?&]token=/);
  assert.doesNotMatch(src, /localStorage/, 'the page passes its own getToken(), the preview never reads storage');
});

test('onboarding files are typed by their bytes before the stored type', () => {
  const src = strip(read('routes/onboarding.js'));
  assert.match(src, /const typeOf = \(buf, stored\) =>/);
  assert.doesNotMatch(src, /setHeader\('Content-Type', (f\.mime|mime)( \|\| 'application\/octet-stream')?\)/);
  assert.strictEqual((src.match(/setHeader\('Content-Type', typeOf\(buf,/g) || []).length, 4);
});
