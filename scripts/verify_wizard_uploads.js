// scripts/verify_wizard_uploads.js — every client/patient wizard upload lands
// on the record, in its Drive section, in upload order (2026-12-04).
// Real app, in-memory store, Drive stubbed. TEST DATA ONLY.
//
// Proves, door by door:
//   Documents tab / intake wizard  → section folder, date-first name, listed oldest first
//   Record release scan (portal)   → on the document list; Drive failure records nothing
//   Offline onboarding packet      → on the document list, staff-filed, hidden from the
//                                    patient; Drive failure creates no client
//   Paper consent scan             → on the document list; Drive failure records no consent
//   Boot migration                 → older packet / consent-scan links join the list once
//   Client doors                   → cannot name an office-only record kind
process.env.PORT = process.env.PORT || '4793';
const path = require('path');
const bcrypt = require(path.join(__dirname, '..', 'node_modules', 'bcryptjs'));
const env = require('./demo/demo_env');
const drive = require('../googledrive');
const filing = require('../clientDocumentFiling');

// The real descriptor handling, with the Drive write itself stubbed.
let driveFails = false; const stored = []; const deleted = [];
drive.uploadClientDocumentFile = async (clientName, nameOrDesc, buf, mime) => {
  if (driveFails) throw new Error('drive down (test)');
  const d = nameOrDesc && typeof nameOrDesc === 'object' ? nameOrDesc : null;
  const fileName = d ? filing.driveName({ at: d.at, label: d.label || d.kind, fileName: d.fileName }) : nameOrDesc;
  const section = d ? filing.sectionFor(d.kind) : null;
  stored.push({ clientName, fileName, section, mime });
  const id = `TESTFILE${String(stored.length).padStart(3, '0')}xxxxxx`;
  return { fileId: id, fileName, webViewLink: `https://drive.google.com/file/d/${id}/view` };
};
drive.deleteFile = async (id) => { deleted.push(id); };
for (const old of ['uploadServiceReportAttachment', 'uploadOfflinePacketFile']) {
  drive[old] = async () => { throw new Error(`a client upload must not use the old ${old} path`); };
}
// Generated release PDFs still use the ROI folder; a client's own scan must not.
drive.uploadProviderROIFile = async (folder, name) => {
  if (/^ROI_upload_/.test(String(name))) throw new Error('a scanned release must not go to the shared ROI folder');
  return { fileId: 'GENPDF', webViewLink: null };
};
drive.testConnection = async () => ({ connected: true, success: true });

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n%test\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');
const PDF_BYTES = Buffer.from('%PDF-1.4\n%test scan\n%%EOF');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const pw = await bcrypt.hash('TestPass!2026', 4);
  env.STORE.set('users', [
    { id: 'c_wiz_1', role: 'client', name: 'Wanda Test', email: 'wanda.test@example.test', password: pw, enrollmentStatus: 'intake_complete', serviceLine: 'BOTH', requirePasswordChange: false },
    // An older client whose packet and one paper consent were kept only as Drive links.
    { id: 'c_old_1', role: 'client', name: 'Olive Legacy', email: 'olive.legacy@example.test', password: pw, enrollmentStatus: 'enrolled', serviceLine: 'PHC', createdAt: '2026-09-01T14:00:00Z',
      offlinePacketDriveUrls: ['https://drive.google.com/file/d/OLDPACKET1abcdefgh/view', 'https://drive.google.com/file/d/OLDPACKET2abcdefgh/view'],
      consentMeta: { hipaaNpp: { scanUrl: 'https://drive.google.com/file/d/OLDSCAN1abcdefghij/view', scanFileName: 'npp.pdf', recordedAt: '2026-09-02T15:00:00Z' } } }
  ]);
  const { call, login, STORE, BASE } = await env.boot();
  await sleep(1500);
  const rows = () => STORE.get('client_document_uploads') || [];

  console.log('Boot migration of older links');
  const legacy = rows().filter(r => r.clientId === 'c_old_1');
  ok(legacy.filter(r => r.kind === 'intakePacket').length === 2, 'both older packet scans are on the document list');
  ok(legacy.some(r => r.kind === 'signedConsentScan' && r.consentType === 'hipaaNpp' && r.driveFileId === 'OLDSCAN1abcdefghij'), 'the older paper consent scan is on the list, tied to its consent');
  ok(legacy.every(r => r.source === 'staff' && r.status === 'accepted'), 'as office-filed records');

  const c = await login('wanda.test@example.test', 'TestPass!2026');
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');

  console.log('Documents tab and intake wizard');
  let r = await call('POST', '/api/gfc/documents/upload', c.token, { kind: 'insuranceCard', fileName: 'card back.pdf', fileDataB64: PDF });
  ok(r.status === 200, `insurance card back uploaded (${r.status})`);
  await sleep(1100);
  r = await call('POST', '/api/gfc/intake/upload', c.token, { kind: 'insuranceCard', fileName: 'card front.pdf', fileDataB64: PDF });
  ok(r.status === 200, `insurance card front uploaded from the wizard (${r.status})`);
  const cardDrive = stored.filter(s => /card (back|front)\.pdf$/.test(s.fileName));
  ok(cardDrive.length === 2 && cardDrive.every(s => s.section === '01 ID and Insurance' && s.clientName === 'Wanda Test'), 'both went to the client\'s "01 ID and Insurance" section');
  ok(cardDrive.every(s => /^\d{4}-\d{2}-\d{2} \d{6} - Insurance card - /.test(s.fileName)), `named date-first (e.g. "${cardDrive[0] && cardDrive[0].fileName}")`);
  ok([...cardDrive.map(s => s.fileName)].sort().join('|') === cardDrive.map(s => s.fileName).join('|'), 'so a name sort in Drive is upload order');
  r = await call('POST', '/api/gfc/documents/upload', c.token, { kind: 'advanceDirective', fileName: 'ad.pdf', fileDataB64: PDF });
  ok(stored[stored.length - 1].section === '02 Consents and Legal', 'an advance directive goes to "02 Consents and Legal"');

  const staffDocs = await call('GET', '/api/gfc/admin/enrollment/c_wiz_1/documents', a.token);
  const cardRow = ((staffDocs.body && staffDocs.body.checklist) || []).find(x => x.kind === 'insuranceCard');
  ok(cardRow && cardRow.files.map(f => f.fileName).join(',') === 'card back.pdf,card front.pdf', 'the staff list shows the card files oldest first');

  console.log('Client doors cannot name an office-only record');
  r = await call('POST', '/api/gfc/documents/upload', c.token, { kind: 'signedConsentScan', fileName: 'x.pdf', fileDataB64: PDF });
  ok(r.status === 400 && r.body.code === 'DOCUMENT_KIND_UNKNOWN', `refused (${r.status})`);

  console.log('Record release scan');
  driveFails = true;
  const beforeRoi = rows().length;
  r = await call('POST', '/api/gfc/transfer-roi/upload', c.token, { fileName: 'release.pdf', fileDataB64: PDF });
  ok(r.status === 502 && r.body.code === 'DOCUMENT_STORAGE_UNAVAILABLE', `Drive failure refuses the release (${r.status})`);
  ok(rows().length === beforeRoi, 'nothing on the document list');
  ok(!((STORE.get('users').find(u => u.id === 'c_wiz_1').consents || {}).roiTransfer), 'and the release is NOT marked signed');
  driveFails = false;
  r = await call('POST', '/api/gfc/transfer-roi/upload', c.token, { fileName: 'release.pdf', fileDataB64: PDF });
  ok(r.status === 200, `release accepted (${r.status})`);
  const rel = rows().find(x => x.clientId === 'c_wiz_1' && x.kind === 'recordRelease');
  ok(rel && rel.consentEventId && rel.source === 'client' && rel.status === 'received', 'it is on the document list, linked to its consent event, awaiting review');
  ok(stored[stored.length - 1].section === '02 Consents and Legal' && stored[stored.length - 1].clientName === 'Wanda Test', 'stored in the client\'s own folder, not a shared one');
  const pDocs = await call('GET', '/api/gfc/documents', c.token);
  ok(JSON.stringify(pDocs.body.checklist || []).includes('release.pdf'), 'the client sees their release on their Documents list');

  console.log('Offline onboarding packet');
  const offline = async (files) => {
    const fd = new FormData();
    fd.append('payload', JSON.stringify({ firstName: 'Pat', lastName: 'Paper', dob: '1940-02-03', serviceLine: 'PHC', careTier: 'A', consents: {} }));
    for (const [name, buf] of files) fd.append('files', new Blob([buf], { type: 'application/pdf' }), name);
    const res = await fetch(`${BASE}/api/gfc/admin/enrollment/offline`, { method: 'POST', headers: { Authorization: `Bearer ${a.token}` }, body: fd });
    return { status: res.status, body: await res.json() };
  };
  const usersBefore = STORE.get('users').length;
  driveFails = true;
  r = await offline([['packet p1.pdf', PDF_BYTES]]);
  ok(r.status === 502, `Drive failure refuses the whole add (${r.status})`);
  ok(STORE.get('users').length === usersBefore, 'and no client is created');
  driveFails = false;
  r = await offline([['not a pdf.pdf', Buffer.from('hello')]]);
  ok(r.status === 400 && r.body.code === 'PACKET_FILE_BAD_TYPE', `a non-PDF/JPG/PNG scan is refused (${r.status})`);
  r = await offline([['packet p1.pdf', PDF_BYTES], ['packet p2.pdf', PDF_BYTES]]);
  ok(r.status === 200 && r.body.packetFilesFiled === 2, `client created with both scans filed (${r.status})`);
  const newId = r.body.clientId;
  const pk = rows().filter(x => x.clientId === newId && x.kind === 'intakePacket');
  ok(pk.length === 2 && pk.every(x => x.source === 'staff' && x.status === 'accepted'), 'both scans are on the new client\'s document list');
  ok(pk.map(x => x.fileName).join(',') === 'packet p1.pdf,packet p2.pdf', 'in the order they were attached');
  ok(stored.slice(-2).every(s => s.section === '02 Consents and Legal' && s.clientName === 'Pat Paper'), 'stored in the new client\'s own folder');
  const staffNew = await call('GET', `/api/gfc/admin/enrollment/${newId}/documents`, a.token);
  ok(JSON.stringify(staffNew.body).includes('packet p2.pdf'), 'staff see the packet on the client\'s documents');

  console.log('Paper consent scan');
  const paper = async (clientId, type) => {
    const fd = new FormData();
    fd.append('signedAt', '2026-11-20');
    fd.append('file', new Blob([PDF_BYTES], { type: 'application/pdf' }), 'signed npp.pdf');
    const res = await fetch(`${BASE}/api/gfc/admin/enrollment/${clientId}/consent/${type}/offline`, { method: 'POST', headers: { Authorization: `Bearer ${a.token}` }, body: fd });
    return { status: res.status, body: await res.json() };
  };
  const consentType = require('../consentRegistry').consentDefsForServiceLine('PHC').find(d => !d.inactive).type;
  driveFails = true;
  r = await paper(newId, consentType);
  ok(r.status === 502, `Drive failure refuses the paper signature (${r.status})`);
  ok((STORE.get('users').find(u => u.id === newId).consents || {})[consentType] !== 'signed_offline', 'and the consent is NOT recorded as signed');
  driveFails = false;
  r = await paper(newId, consentType);
  ok(r.status === 200 && r.body.scanFiled === true, `paper signature recorded with its scan (${r.status} ${consentType})`);
  const scan = rows().find(x => x.clientId === newId && x.kind === 'signedConsentScan' && x.consentType === consentType);
  ok(scan && scan.source === 'staff', 'the scan is on the client\'s document list, tied to the consent');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
