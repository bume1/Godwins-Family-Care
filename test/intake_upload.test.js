// The intake wizard's upload goes to the same document store as the
// Documents tab (2026-12-04). Before, it wrote to client.intakeUploads, which
// nothing read, and said "uploaded" when Drive had refused the file.
// The end-to-end proof is scripts/verify_intake_upload.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const mig = require('../intakeUploadMigration');

const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8')
  .replace(/^\s*\/\/.*$/gm, '');
const portal = fs.readFileSync(path.join(__dirname, '..', 'public', 'portal.html'), 'utf8');

test('the intake route delegates to the shared client upload handler', () => {
  const m = src.match(/app\.post\('\/api\/gfc\/intake\/upload'[\s\S]*?\);\n/);
  assert.ok(m, 'route present');
  assert.match(m[0], /handleClientDocumentUpload\(req, res/);
  assert.doesNotMatch(m[0], /uploadServiceReportAttachment|intakeUploads/);
  assert.match(src, /app\.post\('\/api\/gfc\/documents\/upload'[^\n]*handleClientDocumentUpload\(req, res\)/);
});

test('nothing writes client.intakeUploads any more', () => {
  assert.doesNotMatch(src, /\.intakeUploads\s*=/);
});

test('a Drive failure refuses the shared upload rather than recording it', () => {
  const body = src.slice(src.indexOf('const handleClientDocumentUpload'), src.indexOf("app.post('/api/gfc/documents/upload'"));
  assert.match(body, /status\(502\)[\s\S]*DOCUMENT_STORAGE_UNAVAILABLE/);
  assert.ok(body.indexOf('status(502)') < body.indexOf("db.set('client_document_uploads'"), 'refusal comes before the write');
});

test('the wizard names the kind, offers only known kinds, and no longer offers a remove button that removes nothing', () => {
  assert.match(portal, /uploadGfcIntakeDoc\(token, \{ kind: uploadKind/);
  const kinds = [...portal.matchAll(/\{ kind: '([a-zA-Z]+)', label: '/g)].map(m => m[1]);
  for (const k of ['insuranceCard', 'photoId', 'advanceDirective', 'otherDocument']) assert.ok(kinds.includes(k), k);
  const serverKinds = [...src.matchAll(/\{ kind: '([a-zA-Z]+)',\s+scope:/g)].map(m => m[1]);
  for (const k of kinds) if (['insuranceCard', 'photoId', 'advanceDirective', 'poaGuardianship', 'priorRecords', 'otherDocument'].includes(k)) assert.ok(serverKinds.includes(k), `${k} is a server kind`);
  assert.doesNotMatch(portal, /set\('uploads', form\.uploads\.filter/);
  assert.match(portal, /was not sent\./);
});

test('migration: a row with a Drive link is carried, a row without one is counted, and a re-run adds nothing', () => {
  const users = [
    { id: 'c1', role: 'client', name: 'Test Client', intakeUploads: [
      { name: 'a.pdf', storedName: 's1', url: 'https://drive.google.com/file/d/ABCDEFGHIJKL123/view', uploadedAt: '2026-11-01T00:00:00Z' },
      { name: 'b.png', storedName: 's2', url: 'https://drive.google.com/open?id=ZYXWVUTSRQ9876', uploadedAt: '2026-11-02T00:00:00Z' },
      { name: 'c.pdf', storedName: 's3', url: null }
    ] },
    { id: 's1', role: 'admin', intakeUploads: [{ name: 'x', url: 'https://drive.google.com/file/d/ABCDEFGHIJKL999/view' }] }
  ];
  const first = mig.plan(users, []);
  assert.strictEqual(first.rows.length, 2);
  assert.deepStrictEqual(first.rows.map(r => r.driveFileId), ['ABCDEFGHIJKL123', 'ZYXWVUTSRQ9876']);
  assert.deepStrictEqual(first.rows.map(r => r.mimeType), ['application/pdf', 'image/png']);
  for (const r of first.rows) { assert.strictEqual(r.status, 'received'); assert.strictEqual(r.source, 'client'); assert.strictEqual(r.clientId, 'c1'); }
  assert.deepStrictEqual(first.lost.map(l => l.clientId), ['c1']);
  const again = mig.plan(users, first.rows);
  assert.strictEqual(again.rows.length, 0);
});

test('a lost file is asked for again once per client, never twice', () => {
  const lost = [{ clientId: 'c1' }, { clientId: 'c1' }, { clientId: 'c2' }];
  const asks = mig.resendRequests(lost, []);
  assert.deepStrictEqual(asks.map(a => a.clientId), ['c1', 'c2']);
  for (const a of asks) { assert.strictEqual(a.status, 'open'); assert.strictEqual(a.kind, mig.RESEND_KIND); }
  assert.strictEqual(mig.resendRequests(lost, [{ ...asks[0], status: 'fulfilled' }, asks[1]]).length, 0);
});
