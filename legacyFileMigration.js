// ============================================================================
// legacyFileMigration.js — puts two kinds of older wizard files on the
// client's document list (2026-12-04).
//
//   client.offlinePacketDriveUrls   paper intake packet scans (offline onboarding)
//   client.consentMeta[t].scanUrl   a paper consent's scan
//
// Both were stored only as Drive links on the client record, outside the
// document list, so the chart, the checklist and OpenEMR filing never saw
// them. Each link that names a Drive file becomes an office-filed row
// (accepted, hidden from the patient until shared, the same as any other
// staff filing). Idempotent by `legacyUrl`. Pure.
// ============================================================================

const driveIdFromUrl = (url) => {
  const s = String(url || '');
  const m = s.match(/\/d\/([A-Za-z0-9_-]{10,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  return m ? m[1] : null;
};

const mimeFromName = (name) => {
  const n = String(name || '').toLowerCase();
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
  return 'application/pdf';
};

const plan = (users, existingRows, { clientRole = 'client', now = new Date().toISOString(), consentTitles = {} } = {}) => {
  const done = new Set((existingRows || []).map(r => r && r.legacyUrl).filter(Boolean));
  const rows = [];
  let n = 0;
  const add = (u, { kind, url, fileName, at, extra }) => {
    if (!url || done.has(url)) return;
    const fileId = driveIdFromUrl(url);
    if (!fileId) return;
    done.add(url);
    n += 1;
    rows.push({
      id: `doc_legacy_${Date.parse(now) || 0}_${n}`,
      clientId: u.id,
      kind,
      encounterUuid: null,
      fileName: String(fileName).slice(0, 200),
      storedName: null,
      mimeType: mimeFromName(fileName),
      size: null,
      driveFileId: fileId,
      driveUrl: url,
      uploadedAt: at || u.createdAt || now,
      uploadedById: null,
      uploadedByName: 'Office (moved from an older record)',
      source: 'staff',
      channel: 'app',
      status: 'accepted',
      reviewedAt: now,
      reviewedByName: 'Moved from an older record',
      legacyUrl: url,
      migratedAt: now,
      ...(extra || {})
    });
  };
  for (const u of users || []) {
    if (!u || u.role !== clientRole) continue;
    (Array.isArray(u.offlinePacketDriveUrls) ? u.offlinePacketDriveUrls : []).forEach((url, i) =>
      add(u, { kind: 'intakePacket', url, fileName: `Intake packet scan ${i + 1}`, at: u.createdAt }));
    const meta = u.consentMeta || {};
    for (const type of Object.keys(meta)) {
      const m = meta[type] || {};
      if (!m.scanUrl) continue;
      add(u, {
        kind: 'signedConsentScan', url: m.scanUrl,
        fileName: m.scanFileName || `Signed ${consentTitles[type] || type}`,
        at: m.recordedAt || m.signedAt, extra: { consentType: type }
      });
    }
  }
  return rows;
};

// The Drive links a reader may still list by themselves: those with no row.
const unmigrated = (urls, rows) => {
  const have = new Set((rows || []).map(r => r && r.legacyUrl).filter(Boolean));
  return (urls || []).filter(u => !have.has(u));
};

module.exports = { plan, unmigrated, driveIdFromUrl };
