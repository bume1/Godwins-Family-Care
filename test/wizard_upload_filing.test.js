// Every client/patient wizard upload files to the right place, in upload
// order, and never reports success when Drive refused it (owner, 2026-12-04).
// The end-to-end proof is scripts/verify_wizard_uploads.js; these pin the rules.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const filing = require('../clientDocumentFiling');
const legacy = require('../legacyFileMigration');

const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const between = (a, b) => {
  const i = SERVER.indexOf(a); const j = SERVER.indexOf(b, i + 1);
  assert.ok(i > 0 && j > i, `source block not found: ${a}`);
  return SERVER.slice(i, j);
};
const stripComments = (s) => s.replace(/^\s*\/\/.*$/gm, '');

test('the Drive name starts with the Eastern date and time, so a name sort is upload order', () => {
  // 02:30 UTC on Dec 5 is 9:30 PM on Dec 4 in Georgia.
  assert.strictEqual(filing.driveName({ at: '2026-12-05T02:30:05Z', label: 'Insurance card', fileName: 'front.jpg' }),
    '2026-12-04 213005 - Insurance card - front.jpg');
  const names = ['2026-12-04T15:00:09Z', '2026-12-04T15:00:10Z', '2026-12-04T16:00:00Z']
    .map(at => filing.driveName({ at, label: 'X', fileName: 'a.pdf' }));
  assert.deepStrictEqual([...names].sort(), names);
  assert.ok(!/[/\\:]/.test(filing.driveName({ at: new Date(), label: 'A/B: c', fileName: 'x\\y.pdf' })), 'no path characters');
});

test('every declared document kind has a section, and unknown kinds fall to Other', () => {
  const block = (SERVER.match(/const GFC_EXPECTED_DOCUMENTS = \[[\s\S]*?\n\];/) || [''])[0];
  const kinds = [...block.matchAll(/kind: '([a-zA-Z_]+)'/g)].map(m => m[1]);
  assert.ok(kinds.length > 10);
  for (const k of kinds) assert.ok(filing.KIND_SECTION[k], `${k} has no Drive section`);
  assert.strictEqual(filing.sectionFor('insuranceCard'), '01 ID and Insurance');
  assert.strictEqual(filing.sectionFor('recordRelease'), '02 Consents and Legal');
  assert.strictEqual(filing.sectionFor('result'), '04 Results and Orders');
  assert.strictEqual(filing.sectionFor('nope'), '06 Other');
});

test('rows sort oldest first, undated last', () => {
  const rows = [{ uploadedAt: '2026-12-02' }, {}, { uploadedAt: '2026-12-01' }].sort(filing.byUploadOrder);
  assert.deepStrictEqual(rows.map(r => r.uploadedAt || null), ['2026-12-01', '2026-12-02', null]);
});

test('older packet and paper-consent links join the document list once, as office records', () => {
  const users = [{ id: 'c1', role: 'client', createdAt: '2026-09-01T00:00:00Z',
    offlinePacketDriveUrls: ['https://drive.google.com/file/d/AAAAAAAAAAAA1/view', 'not-a-drive-link'],
    consentMeta: { npp: { scanUrl: 'https://drive.google.com/open?id=BBBBBBBBBBBB2', recordedAt: '2026-09-02T00:00:00Z' } } },
  { id: 's1', role: 'admin', offlinePacketDriveUrls: ['https://drive.google.com/file/d/CCCCCCCCCCCC3/view'] }];
  const first = legacy.plan(users, [], { consentTitles: { npp: 'Notice of Privacy Practices' } });
  assert.strictEqual(first.length, 2, 'a link with no Drive id and a non-client are skipped');
  assert.ok(first.every(r => r.source === 'staff' && r.status === 'accepted' && r.clientId === 'c1'));
  assert.strictEqual(first.find(r => r.kind === 'signedConsentScan').consentType, 'npp');
  assert.strictEqual(legacy.plan(users, first).length, 0, 'idempotent');
  assert.deepStrictEqual(legacy.unmigrated(users[0].offlinePacketDriveUrls, first), ['not-a-drive-link']);
});

test('filed-record kinds are never chased, and client doors cannot name them', () => {
  const expected = between('const expectedDocumentsForServiceLine', 'const buildDocumentChecklist');
  assert.match(expected, /d\.scope !== 'RECORD'/);
  const checklist = between('const buildDocumentChecklist', 'const isClientOrPoa');
  assert.match(checklist, /scope === 'RECORD'[\s\S]*if \(row\.files\.length\) rows\.push\(row\)/, 'listed only once a file exists');
  assert.match(checklist, /\.sort\(docFiling\.byUploadOrder\)/, 'files in upload order');
  const resolve = between('const resolveDocumentKind', 'const buildClientDocumentRow');
  assert.match(resolve, /opts\.staff \|\| d\.scope !== 'RECORD'/);
  const staffDoor = between("app.post('/api/gfc/admin/enrollment/:clientId/documents/upload'", '// ── Reading a scanned document');
  assert.match(staffDoor, /resolveDocumentKind\(kind, client\.id, requests, \{ staff: true \}\)/);
});

test('the release scan, the offline packet and the paper consent store first and refuse on a Drive failure', () => {
  const roi = stripComments(between('const handleRoiUpload', "app.post('/api/gfc/transfer-roi/upload'"));
  assert.ok(roi.indexOf("storeClientFile({") < roi.indexOf('insertConsentEvent('), 'the release is stored before the event is written');
  assert.ok(roi.indexOf('status(502)') < roi.indexOf("roiTransfer: 'signed'"), 'a Drive failure returns before the release is marked signed');
  assert.ok(!/uploadProviderROIFile/.test(roi), 'a scanned release no longer goes to the shared ROI folder');

  const offline = stripComments(between("app.post('/api/gfc/admin/enrollment/offline'", '// Consent checklist → statuses'));
  assert.ok(!/uploadOfflinePacketFile|testConnection/.test(offline), 'no best-effort packet folder');
  assert.match(offline, /status\(502\)/);
  assert.match(offline, /detectFileType\(/, 'scans are typed by their bytes');

  const paper = stripComments(between("app.post('/api/gfc/admin/enrollment/:clientId/consent/:type/offline'", '// GET /api/gfc/admin/enrollment/:clientId/enrollment-packet.zip'));
  assert.ok(paper.indexOf('status(502)') < paper.indexOf("[type]: 'signed_offline'"), 'no scan stored, no consent recorded');
  assert.ok(!/uploadOfflinePacketFile|testConnection/.test(paper));
  assert.match(paper, /scanFiled: true/);
});

test('no client or patient upload uses a name or folder outside the filing rule', () => {
  const src = stripComments(SERVER);
  // Every client-folder write passes a descriptor, never a hand-built name.
  const calls = [...src.matchAll(/uploadClientDocumentFile\(([^;]*?)\)/g)].map(m => m[1]);
  assert.ok(calls.length >= 3);
  for (const c of calls) assert.match(c, /\{\s*kind/, `a raw-name Drive call: ${c.slice(0, 80)}`);
  assert.ok(!/\$\{kind\}_\$\{\(client\.slug/.test(src), 'the old kind-first names are gone');
});
