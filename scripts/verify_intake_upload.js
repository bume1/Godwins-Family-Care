// scripts/verify_intake_upload.js — the intake wizard's upload, end to end
// through the real app (2026-12-04). In-memory store, Drive stubbed. TEST DATA.
//
// Proves: a wizard upload lands in client_document_uploads with its kind and
// shows on the client's checklist and the staff document list; a Drive
// failure answers 502 and writes nothing; an unknown kind is refused; and the
// boot migration carries an old intakeUploads row across and asks again for
// one that never reached Drive.
process.env.PORT = process.env.PORT || '4791';
const path = require('path');
const bcrypt = require(path.join(__dirname, '..', 'node_modules', 'bcryptjs'));
const env = require('./demo/demo_env');
const drive = require('../googledrive');

let driveFails = false; const stored = [];
drive.uploadClientDocumentFile = async (clientName, fileName, buf, mime) => {
  if (driveFails) throw new Error('drive down (test)');
  stored.push({ fileName, size: buf.length, mime });
  return { fileId: `TESTFILE${stored.length}xxxxxxxx`, fileName, webViewLink: `https://drive.google.com/file/d/TESTFILE${stored.length}xxxxxxxx/view` };
};
drive.uploadServiceReportAttachment = async () => { throw new Error('the intake upload must not use the old service-report path'); };

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };
const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n%test\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');

(async () => {
  const pw = await bcrypt.hash('TestPass!2026', 4);
  env.STORE.set('users', [
    { id: 'c_test_1', role: 'client', name: 'Test Client', email: 'test.client@example.test', password: pw, enrollmentStatus: 'intake_pending', serviceLine: 'BOTH', requirePasswordChange: false,
      intakeUploads: [
        { name: 'card.jpg', storedName: 'intake_old_1_card.jpg', url: 'https://drive.google.com/file/d/OLDFILEabcdef123456/view?usp=drivesdk', uploadedAt: '2026-11-01T12:00:00Z' },
        { name: 'lost.pdf', storedName: 'intake_old_2_lost.pdf', url: null, uploadedAt: '2026-11-02T12:00:00Z' }
      ] }
  ]);
  const { call, login, STORE } = await env.boot();
  await new Promise(r => setTimeout(r, 1500));

  console.log('Boot migration');
  let uploads = STORE.get('client_document_uploads') || [];
  const mig = uploads.filter(u => u.migratedFrom === 'intakeUploads');
  ok(mig.length === 1 && mig[0].driveFileId === 'OLDFILEabcdef123456' && mig[0].status === 'received', 'an old row with a Drive link becomes a received document');
  const asks = (STORE.get('client_document_requests') || []).filter(r => r.kind === 'custom:sign-up-file-resend');
  ok(asks.length === 1 && asks[0].clientId === 'c_test_1' && asks[0].status === 'open', 'a file that never reached Drive is asked for again, once');

  const c = await login('test.client@example.test', 'TestPass!2026');
  const t = c.token;

  console.log('Wizard upload');
  let r = await call('POST', '/api/gfc/intake/upload', t, { kind: 'insuranceCard', fileName: 'ins front.pdf', fileDataB64: PDF });
  ok(r.status === 200 && r.body.document && r.body.document.kind === 'insuranceCard', `upload accepted with its kind (${r.status})`);
  uploads = STORE.get('client_document_uploads') || [];
  const row = uploads.find(u => u.fileName === 'ins front.pdf');
  ok(row && row.clientId === 'c_test_1' && row.status === 'received' && row.driveFileId, 'stored in the client document list, awaiting review');
  ok(!(STORE.get('users').find(u => u.id === 'c_test_1').intakeUploads || []).some(u => u.name === 'ins front.pdf'), 'nothing new written to the old intakeUploads field');

  r = await call('POST', '/api/gfc/intake/upload', t, { fileName: 'note.pdf', fileDataB64: PDF });
  ok(r.status === 200 && r.body.document.kind === 'otherDocument', 'no kind named lands as "Something else"');

  console.log('Refusals');
  const before = (STORE.get('client_document_uploads') || []).length;
  driveFails = true;
  r = await call('POST', '/api/gfc/intake/upload', t, { kind: 'photoId', fileName: 'id.pdf', fileDataB64: PDF });
  ok(r.status === 502 && r.body.code === 'DOCUMENT_STORAGE_UNAVAILABLE', `Drive failure refuses the upload (${r.status})`);
  ok((STORE.get('client_document_uploads') || []).length === before, 'and writes nothing');
  driveFails = false;
  r = await call('POST', '/api/gfc/intake/upload', t, { kind: 'madeUpKind', fileName: 'x.pdf', fileDataB64: PDF });
  ok(r.status === 400, `unknown kind refused (${r.status})`);
  r = await call('POST', '/api/gfc/intake/upload', t, { kind: 'custom:sign-up-file-resend', fileName: 'again.pdf', fileDataB64: PDF });
  ok(r.status === 200, 'the automatic re-ask can be answered');
  ok(((STORE.get('client_document_requests') || []).find(q => q.kind === 'custom:sign-up-file-resend') || {}).status === 'fulfilled', 'and answering it closes the ask');

  console.log('Staff view');
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const staff = await call('GET', '/api/gfc/admin/enrollment/c_test_1/documents', a.token);
  ok(staff.status === 200 && JSON.stringify(staff.body).includes('ins front.pdf'), `staff enrollment view lists the file (${staff.status})`);

  // The Documents tab opens once intake is submitted.
  const up = await call('PUT', '/api/users/c_test_1', a.token, { enrollmentStatus: 'intake_complete' });
  ok(up.status === 200, `intake marked submitted (${up.status})`);
  const docs = await call('GET', '/api/gfc/documents', t);
  const flat = JSON.stringify(docs.body || {});
  ok(docs.status === 200 && flat.includes('ins front.pdf'), `the client sees it on the Documents tab after submitting intake (${docs.status})`);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
