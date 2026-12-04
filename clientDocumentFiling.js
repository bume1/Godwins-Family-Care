// ============================================================
// GODWINS FAMILY CARE — where a client's or patient's file goes in Drive,
// and what it is called there (owner, 2026-12-04).
//
// Owner report: "uploads via ALL app wizards should file to the right
// location, in order of upload." Before this, one client's files were spread
// over five Drive roots (GFC Client Documents, a lab-era "Service Reports /
// Attachments" folder, GFC Offline Intake Packets, a shared GFC Provider ROI
// Uploads folder holding every client's releases together, and per-order
// names), each named kind-first so a folder sorted by name was sorted by
// document type, then by an unreadable epoch number.
//
// The rule now, for every upload that belongs to a client or patient:
//
//   GFC Client Documents / <client name> / <section> / <file>
//
// where <section> is one of a short fixed list chosen from the document's
// kind, and <file> starts with the Eastern date and time it arrived, so the
// default name sort in Drive IS upload order:
//
//   2026-12-04 103215 - Insurance card - front.jpg
//
// Pure: no Drive, no database. server.js and googledrive.js call it.
// ============================================================

const PRACTICE_TZ = 'America/New_York';

// Numbered so Drive lists them in the order the office works through a file.
const SECTIONS = {
  identity: '01 ID and Insurance',
  legal: '02 Consents and Legal',
  records: '03 Medical Records',
  results: '04 Results and Orders',
  visits: '05 Visit Documents',
  other: '06 Other'
};

const KIND_SECTION = {
  photoId: 'identity',
  insuranceCard: 'identity',
  poaGuardianship: 'legal',
  advanceDirective: 'legal',
  dnrPolst: 'legal',
  recordRelease: 'legal',
  signedConsentScan: 'legal',
  intakePacket: 'legal',
  medicationList: 'records',
  priorRecords: 'records',
  referral: 'records',
  physicianOrder: 'records',
  result: 'results',
  orderFile: 'results',
  dischargeSummary: 'visits',
  dischargeMedList: 'visits',
  imeRecords: 'visits',
  imeExamRequest: 'visits',
  otherDocument: 'other'
};

const sectionFor = (kind) => SECTIONS[KIND_SECTION[kind] || 'other'];

// "2026-12-04 103215" (date, then 24-hour time with seconds) in Eastern. Built from Intl parts, never from toISOString
// (a UTC date is not a local date: a 9pm upload would file under tomorrow).
const stamp = (at) => {
  const d = at instanceof Date ? at : new Date(at || Date.now());
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: PRACTICE_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(d).reduce((m, p) => { m[p.type] = p.value; return m; }, {});
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}${parts.minute}${parts.second}`;
};

const clean = (s, max) => String(s || '').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// The Drive file name. Date first (upload order), then what it is, then the
// name the person gave it, so nobody has to open a file to know what it is.
const driveName = ({ at, label, fileName }) => {
  const what = clean(label, 60) || 'Document';
  const given = clean(fileName, 120) || 'file';
  return `${stamp(at)} - ${what} - ${given}`;
};

// Oldest first, the order things arrived. Undated rows keep their place at
// the end rather than jumping ahead of real dates.
const byUploadOrder = (a, b) => {
  const x = a && a.uploadedAt, y = b && b.uploadedAt;
  if (!x && !y) return 0;
  if (!x) return 1;
  if (!y) return -1;
  return String(x).localeCompare(String(y));
};

module.exports = { SECTIONS, KIND_SECTION, sectionFor, driveName, stamp, byUploadOrder, PRACTICE_TZ };
