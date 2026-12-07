// ============================================================================
// ONBOARDING SOURCE DOCUMENTS — references only, never content
// ============================================================================
// The onboarding wizard is the GFC Onboarding Playbook executed in software.
// Every requirement it shows is READ FROM one of the documents below, which
// live in the company Drive and are revised in place (Admin P&P §17.2, Drive's
// Manage versions), so the file ids here survive every revision.
//
// This file holds the POINTER to each document and the version the catalog was
// transcribed against. It never holds a document's text. Where the catalog
// carries a short label or a classification, that label was transcribed from
// the document named here at the version named here, and the version flag
// (onboarding/versionFlags.js) reopens it when that document is reissued.
//
// No document in docs/ governs this work (owner, GFC-WIZ-PROMPT v2.0 §2).
//
// The version is read from each document's own control table at runtime,
// NEVER from the Drive filename: the filenames carry a version
// ("..._v2.2.docx") that becomes wrong the first time the file is revised in
// place.
// ============================================================================

'use strict';

// The file ids below are DEFAULTS (owner, 2026-11-16: "not hardcoded; in the
// field I can also swap out links"). A Super Admin can point any document at a
// different Drive file from the Training Library's Document Links list; that
// choice is stored in `document_links` and read back through the getters below,
// so every caller that reads `driveFileId` sees it on its next request.
const overrides = Object.create(null);

const RAW_SOURCES = Object.freeze({
  PLAYBOOK: Object.freeze({
    key: 'PLAYBOOK',
    title: 'GFC Onboarding Playbook',
    // Two copies sit in the Onboarding folder (HTML and PDF). The HTML is the
    // one the catalog was transcribed from, because its tables are machine-
    // readable; the PDF's text layer misaligns table rows. Which copy is
    // canonical is an open owner item (Admin P&P §17.2 allows one).
    driveFileId: '1bjeBX-gBbEizC9FWEWUputiJ-qM-qS9_',
    alternateDriveFileIds: Object.freeze(['1OJCv9l-DqTEFDvEjAIbrpCzlgG-Pkgg4']),
    mimeType: 'text/html',
    folder: '06 People / Onboarding',
    transcribedFromVersion: '3.0'
  }),
  CLINICAL_MANUAL: Object.freeze({
    key: 'CLINICAL_MANUAL',
    title: 'Clinical Policies and Procedures Manual',
    docNumber: 'GFC-CLIN',
    driveFileId: '1GPVkIDGXp12qfbSXFkjkABdi4fCNoQIF',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '2.5'
  }),
  // One SOP code group per document (owner, 2026-12-07): the combined clinical
  // set GFC-CLIN-SOP-S1 (v1.5, now in Superseded) was split into one file per
  // code. CLINICAL_SOP_KEYS lists them for the live readers.
  SOP_SYS_01: Object.freeze({
    key: 'SOP_SYS_01',
    title: 'SOP-SYS-01 · Systems of Record and Permitted Tools',
    docNumber: 'GFC-CLIN-SOP-SYS-01',
    driveFileId: '1ABL2c6OaguTxAeqiMDY7NKFaP0XlGOr-',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.1'
  }),
  SOP_ESC_01: Object.freeze({
    key: 'SOP_ESC_01',
    title: 'SOP-ESC-01 · Escalation and Physician Consultation',
    docNumber: 'GFC-CLIN-SOP-ESC-01',
    driveFileId: '1Q37r8fFKOpzAC_bPIIa_ZQEOm_TZTDP6',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.1'
  }),
  SOP_VIS_01: Object.freeze({
    key: 'SOP_VIS_01',
    title: 'SOP-VIS-01 · Visit Execution',
    docNumber: 'GFC-CLIN-SOP-VIS-01',
    driveFileId: '1RXYNqEC9SKHUpyvMuzaERjYmyhxl4Kr0',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.1'
  }),
  SOP_DOC_01: Object.freeze({
    key: 'SOP_DOC_01',
    title: 'SOP-DOC-01 · Clinical Documentation and Signature',
    docNumber: 'GFC-CLIN-SOP-DOC-01',
    driveFileId: '19twcqv1xuuujAz0eeVHoFDwuL1z0daje',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.1'
  }),
  SOP_ORD_01_02: Object.freeze({
    key: 'SOP_ORD_01_02',
    title: 'SOP-ORD-01 and 02 · Order Entry, Requisitions and Results Management',
    docNumber: 'GFC-CLIN-SOP-ORD-01-02',
    driveFileId: '1LQMKt3UdgDubyO-S4D3fPCwQkg0ta8ZM',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.1'
  }),
  SOP_RX_01: Object.freeze({
    key: 'SOP_RX_01',
    title: 'SOP-RX-01 · Prescribing, Refills, and Controlled Substances',
    docNumber: 'GFC-CLIN-SOP-RX-01',
    driveFileId: '1Qn5r4lGrevfQUfP3hBMHt0QNnremyvhT',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.1'
  }),
  SOP_EXM_01: Object.freeze({
    key: 'SOP_EXM_01',
    title: 'SOP-EXM-01 · Independent Medical Examination Workflow',
    docNumber: 'GFC-CLIN-SOP-EXM-01',
    driveFileId: '1_U02FPpkeBvnRPuU4k5Pm_tU1rxgT7fu',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.1'
  }),
  TRAINING_LIBRARY: Object.freeze({
    key: 'TRAINING_LIBRARY',
    title: 'Clinician Training Library',
    docNumber: 'GFC-CLIN-TRN',
    driveFileId: '1N4QxQjkwZ3-7FoL-j60clR75NeCwdCE5',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '06 People / Onboarding / Training',
    transcribedFromVersion: '1.2'
  }),
  // The private home care line's manual. The canonical copy in Policies /
  // Current is 3.2; the Playbook (B.10) names 3.0.
  PHC_MANUAL: Object.freeze({
    key: 'PHC_MANUAL',
    title: 'Private Home Care Policies and Procedures',
    docNumber: 'GFC-PHC',
    driveFileId: '13Ty--Ha1tBlXlgqTZhHgFAebTX_E4Djg',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '3.2'
  }),
  // Playbook G.1: issued during systems provisioning; holds the daily
  // workflow, weekly structure and check-in agenda. Not duplicated here.
  LIAISON_PLAYBOOK: Object.freeze({
    key: 'LIAISON_PLAYBOOK',
    title: 'Community Care Liaison Playbook',
    docNumber: 'GFC-CCL',
    // v2.6 (2026-12-03): Marjorie Bajo is now the office
    // contact, the GFC app replaces Gusto/Rippling for time. v2.5 was
    // 1bwdUxRntw89l0RlKgHkCkYGqWqQb-7XS.
    driveFileId: '1KyWDI5jLVnwh27vkOyH-ikCv-SK503zE',
    mimeType: 'application/pdf',
    folder: 'Liaison',
    transcribedFromVersion: '2.6'
  }),
  // Training material sources (owner, 2026-11-10, Training Material Tracker).
  // The GFC Team Directory replaced Team Roles v2, which Drive marks
  // superseded (owner, 2026-11-30). The key stays so stored links follow it.
  TEAM_ROLES: Object.freeze({
    key: 'TEAM_ROLES',
    title: 'GFC Team Directory',
    docNumber: 'GFC-ROLES',
    driveFileId: '1zsNL57BkvscuQx5HJDbRvEs8mPgWMGA8v_teF5AnAU0',
    mimeType: 'application/vnd.google-apps.document',
    folder: 'Onboarding Library / 00 All Employees'
  }),
  ADMIN_MANUAL: Object.freeze({
    key: 'ADMIN_MANUAL',
    title: 'Administrative and Business Operations Policies and Procedures',
    docNumber: 'GFC-ADMIN',
    driveFileId: '1xGFz0xxYI0U9g8GemrsCqD_eJeWb3udI',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '2.5'
  }),
  // The app SOP sets and the staff pay guide (owner, 2026-11-11). One .docx
  // per set, each with its own document number; the bundled admin SOP v1 they
  // replace is retired.
  // SOP-ACC-01 has its own file (owner, 2026-12-07).
  SOP_ACC_01: Object.freeze({
    key: 'SOP_ACC_01',
    title: 'SOP-ACC-01 · Signing In, Two-Step Sign-In, and Account Recovery',
    docNumber: 'GFC-ADMIN-SOP-ACC-01',
    driveFileId: '1gmq5MNjS82vA1zG7jsANQi7J3Wp74DHb',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.1'
  }),
  ADMIN_SOPS_SET1: Object.freeze({
    key: 'ADMIN_SOPS_SET1',
    title: 'SOP-ONB-01 to 04 · Onboarding, Training and Enrollment',
    docNumber: 'GFC-ADMIN-SOP-ONB-01-04',
    driveFileId: '10q08NFSmYIIwhbebsK7_uI-3iUc3lb2k',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '3.2'
  }),
  ADMIN_SOPS_SET2: Object.freeze({
    key: 'ADMIN_SOPS_SET2',
    title: 'SOP-SIG-01 and 02 · Documents to Sign',
    docNumber: 'GFC-ADMIN-SOP-SIG-01-02',
    driveFileId: '13cD62TmOqKr4GxzDDNQTM3JXh-DwG8rD',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.5'
  }),
  ADMIN_SOPS_SET4: Object.freeze({
    key: 'ADMIN_SOPS_SET4',
    title: 'SOP-PAY-03 · Your Pay Stub',
    docNumber: 'GFC-ADMIN-SOP-PAY-03',
    driveFileId: '1L1GeqBh-RJ4OPO2LYH56tIFCp9bJTjAS',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.3'
  }),
  ADMIN_SOPS_SET5: Object.freeze({
    key: 'ADMIN_SOPS_SET5',
    title: 'SOP-PAY-04 · Issuing Pay Stubs',
    docNumber: 'GFC-ADMIN-SOP-PAY-04',
    driveFileId: '1UgSUzmIEyvwNnUr2Nhn3iZgjNzyw807G',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.3'
  }),
  ADMIN_SOPS_SET6: Object.freeze({
    key: 'ADMIN_SOPS_SET6',
    title: 'SOP-PAY-05 and 06 · Running Payroll',
    docNumber: 'GFC-ADMIN-SOP-PAY-05-06',
    driveFileId: '1gHl202ik7Facyw9w4GWTdlD6fdR-GFzJ',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.3'
  }),
  // Running staff onboarding, for the office (owner, 2026-11-19).
  ADMIN_SOPS_SET7: Object.freeze({
    key: 'ADMIN_SOPS_SET7',
    title: 'SOP-ONB-05 to 07 · Running Staff Onboarding',
    docNumber: 'GFC-ADMIN-SOP-ONB-05-07',
    driveFileId: '1Fsw0O8DxvSK1hGZnXrxtj_XS1oZGB0Ue',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '01 Company / Policies & Procedures / Current',
    transcribedFromVersion: '1.4'
  }),
  // Set 9 (client intake) was split into SOP-INT-01 to 04 (2026-12-04). Those
  // live in the SOP register, so the old combined file is no longer listed here.
  STAFF_PAY_GUIDE: Object.freeze({
    key: 'STAFF_PAY_GUIDE',
    title: 'Staff Guide: Setting Up Your Pay',
    docNumber: 'GFC-STAFF-GUIDE-PAY',
    driveFileId: '1pdgksZaDfczISVC6uTV20bMT0MKaHWVv',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    folder: '06 People / Training',
    transcribedFromVersion: '1.0'
  }),
  // The staff how-to for what changed in the app (owner, 2026-11-18): in the
  // app training. Each new edition is swapped in from Policy & SOP Files.
  STAFF_APP_UPDATES_GUIDE: Object.freeze({
    key: 'STAFF_APP_UPDATES_GUIDE',
    title: 'Staff Guide to App Updates',
    docNumber: 'GFC-STAFF-GUIDE-APP',
    driveFileId: '1Q8YLuHuxhZoSdYJSZw-gErD1cQmjSgSau81J44L_YDY',
    mimeType: 'application/vnd.google-apps.document',
    folder: 'EMR & App Guides',
    transcribedFromVersion: '1.0'
  })
  // SOP Set 3 and its Gusto records guide left the admin file list (owner,
  // 2026-12-04): Gusto is retired and both files are in Superseded.
});

// Each source exposes `driveFileId` as a getter: the override when one is set,
// else the default written here (`defaultDriveFileId`).
const CLINICAL_SOP_KEYS = Object.freeze(['SOP_SYS_01', 'SOP_ESC_01', 'SOP_VIS_01', 'SOP_DOC_01', 'SOP_ORD_01_02', 'SOP_RX_01', 'SOP_EXM_01']);

const SOURCES = Object.freeze(Object.fromEntries(Object.entries(RAW_SOURCES).map(([key, s]) => {
  const o = Object.assign({}, s, { defaultDriveFileId: s.driveFileId });
  delete o.driveFileId;
  Object.defineProperty(o, 'driveFileId', { enumerable: true, get: () => overrides['source:' + key] || s.driveFileId });
  return [key, Object.freeze(o)];
})));

// The link a person clicks. Always the canonical copy, never a stored one.
function driveViewUrl(sourceKey) {
  const s = SOURCES[sourceKey];
  if (!s) throw new Error(`Unknown onboarding source: ${sourceKey}`);
  return `https://drive.google.com/file/d/${s.driveFileId}/view`;
}

// A reference to a place inside a source document. `section` is the
// document's own numbering ("C.6", "12.4", "SOP-RX-01", "TRN-208").
function ref(source, section, extra) {
  if (!SOURCES[source]) throw new Error(`Unknown onboarding source: ${source}`);
  if (!section) throw new Error(`A reference into ${source} needs a section`);
  return Object.freeze(Object.assign({ source, section: String(section) }, extra || {}));
}

// The staff pay guide, on the pay setup step of every onboarding list
// (owner, 2026-11-11): the guide sits where the work is done, not in a training.
const PAY_GUIDE = Object.freeze(Object.defineProperty({ label: 'Read the Staff Pay Guide' }, 'url',
  { enumerable: true, get: () => driveViewUrl('STAFF_PAY_GUIDE') }));

// A policy acknowledgment's files, overridable the same way. A policy whose
// files ARE a source document (the PHC manual, say) follows that source, so one
// change moves both; a policy with its own files is keyed `policy:<id>`.
const LINKED = Symbol('linkedAck');
function linkedAck(ack) {
  if (!ack || ack[LINKED]) return ack;
  const own = (ack.driveFileIds || []).slice();
  const src = ack.source && SOURCES[ack.source];
  const followsSource = !!(src && own.length === 1 && own[0] === src.defaultDriveFileId);
  const o = Object.assign({}, ack);
  delete o.driveFileIds;
  Object.defineProperty(o, 'driveFileIds', { enumerable: true, get: () => {
    const set = overrides['policy:' + ack.id];
    if (set) return [set];
    if (followsSource) return [src.driveFileId];
    return own.slice();
  } });
  Object.defineProperty(o, 'defaultDriveFileIds', { enumerable: false, value: Object.freeze(own) });
  Object.defineProperty(o, 'linkKey', { enumerable: false, value: followsSource ? 'source:' + ack.source : 'policy:' + ack.id });
  Object.defineProperty(o, LINKED, { value: true });
  return Object.freeze(o);
}

// The stored choices, loaded at boot and after every change.
function setOverrides(map) {
  Object.keys(overrides).forEach(k => { delete overrides[k]; });
  Object.entries(map || {}).forEach(([k, v]) => {
    const id = v && typeof v === 'object' ? v.fileId : v;
    if (typeof id === 'string' && /^[A-Za-z0-9_-]{20,}$/.test(id)) overrides[k] = id;
  });
}
const overrideFor = (key) => overrides[key] || null;
const linkAll = (list) => Object.freeze((list || []).map(linkedAck));

module.exports = { SOURCES, CLINICAL_SOP_KEYS, driveViewUrl, ref, PAY_GUIDE, linkedAck, linkAll, setOverrides, overrideFor };
