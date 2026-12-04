// ============================================================================
// intakeUploadMigration.js — carries files sent through the intake wizard's
// old upload route into the client document store (2026-12-04).
//
// The old route wrote each file's Drive link to client.intakeUploads, which no
// screen ever read, so staff never saw those files. Each row that still points
// at a Drive file becomes a normal client upload ("received", awaiting office
// review). A row with no link was a file Drive refused while the app told the
// client it was uploaded; there is nothing to carry, so it is counted for the
// office to ask again. Idempotent: a row already carried is skipped by its
// stored name. Pure.
// ============================================================================

const driveIdFromUrl = (url) => {
  const s = String(url || '');
  const m = s.match(/\/d\/([A-Za-z0-9_-]{10,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  return m ? m[1] : null;
};

const mimeFromName = (name) => {
  const n = String(name || '').toLowerCase();
  if (n.endsWith('.pdf')) return 'application/pdf';
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
  return 'application/octet-stream';
};

const plan = (users, existingRows, { clientRole = 'client', now = new Date().toISOString() } = {}) => {
  const carried = new Set((existingRows || []).map(r => r && r.storedName).filter(Boolean));
  const rows = [];
  const lost = [];
  let n = 0;
  for (const u of users || []) {
    if (!u || u.role !== clientRole || !Array.isArray(u.intakeUploads)) continue;
    for (const up of u.intakeUploads) {
      if (!up) continue;
      const storedName = up.storedName || `${u.id}_${up.uploadedAt || ''}_${up.name || ''}`;
      if (carried.has(storedName)) continue;
      const fileId = driveIdFromUrl(up.url);
      if (!fileId) { lost.push({ clientId: u.id, uploadedAt: up.uploadedAt || null }); continue; }
      n += 1;
      rows.push({
        id: `doc_mig_${Date.now()}_${n}`,
        clientId: u.id,
        kind: 'otherDocument',
        encounterUuid: null,
        fileName: String(up.name || 'Intake document').slice(0, 200),
        storedName,
        mimeType: mimeFromName(up.name),
        size: null,
        driveFileId: fileId,
        driveUrl: up.url,
        uploadedAt: up.uploadedAt || now,
        uploadedById: u.id,
        uploadedByName: u.name || u.email || 'Client',
        source: 'client',
        channel: 'app',
        status: 'received',
        migratedFrom: 'intakeUploads',
        migratedAt: now
      });
      carried.add(storedName);
    }
  }
  return { rows, lost };
};

// A file Drive refused is asked for again, once, on the client's own document
// list, so neither the client nor the office has to notice it on their own.
// Never a second ask for the same client (any status: a fulfilled or
// cancelled one is still the answer).
const RESEND_KIND = 'custom:sign-up-file-resend';
const resendRequests = (lost, existingRequests, { now = new Date().toISOString() } = {}) => {
  const asked = new Set((existingRequests || []).filter(r => r && r.kind === RESEND_KIND).map(r => r.clientId));
  const out = [];
  for (const { clientId } of lost || []) {
    if (asked.has(clientId)) continue;
    asked.add(clientId);
    out.push({
      id: `req_mig_${Date.now()}_${out.length + 1}`,
      clientId, kind: RESEND_KIND,
      label: 'A file you sent during sign-up',
      note: 'A file you attached while signing up did not reach us. Please send it again here.',
      dueAt: null, status: 'open', requestedAt: now,
      requestedById: null, requestedByName: 'GFC (automatic)', reminders: []
    });
  }
  return out;
};

module.exports = { plan, resendRequests, driveIdFromUrl, RESEND_KIND };
