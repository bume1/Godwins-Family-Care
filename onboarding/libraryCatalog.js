// ============================================================================
// WHY EACH TRAINING EXISTS, AND WHAT IT STILL NEEDS (owner, 2026-11-10)
// ============================================================================
// Taken from the owner's Training Material Tracker. One entry per module in
// the Training Library:
//
//   group    where it sits on the office's library page
//   policy   the canonical document it ties to and the sections, never the
//            text: the manual stays the one copy (the tracker's own rule)
//   next     what the office still has to do for it (office only)
//   note     the office's working note (office only: several name policy
//            holes that are not for staff)
//
// Staff see the policy line only. Whether a training is READY is never set
// here: it is computed from a written SOP or attached material.
// Pure, no I/O.
// ============================================================================

'use strict';

const { SOURCES } = require('./sources');

const GROUPS = Object.freeze(['Every role', 'Caregivers', 'Exams lane', 'Systems and orientation',
  'Clinical prep', 'Ready to see patients', 'First 90 days', 'Office', 'Care coordination', 'Community liaison']);
const NEXT = Object.freeze({
  write: 'Write SOP', attach: 'Attach existing', done: 'Covered', external: 'External',
  none: 'No material needed', confirm: 'Confirm source', gap: 'Policy gap'
});

const ALL = 'Every role', CG = 'Caregivers', EX = 'Exams lane', SY = 'Systems and orientation',
  CP = 'Clinical prep', RD = 'Ready to see patients', F90 = 'First 90 days',
  OF = 'Office', CC = 'Care coordination', LI = 'Community liaison';
const M = (sections) => ({ doc: 'CLINICAL_MANUAL', sections });
const PHC = (sections) => ({ doc: 'PHC_MANUAL', sections });
// A standalone SOP (2026-12-04), read from the SOP register so the link and
// the register cannot disagree. A source-backed SOP resolves through sources.
const REG = require('./sopRegister');
const SA = (sopId, sections) => {
  const d = REG.DEFAULT_DOCS.find(x => (x.procedures || []).some(p => p.id === sopId));
  if (!d) throw new Error(`libraryCatalog: ${sopId} is not in the SOP register`);
  return d.source ? { doc: d.source, sections: `${sopId}${sections ? ` · ${sections}` : ''}` }
    : { sop: sopId, title: `${sopId} ${d.title}`, fileId: d.fileId, sections: sections || 'Whole SOP' };
};
// A clinical SOP, now one file per code group (2026-12-07): the file comes
// from the register by the first procedure named.
const SOP = (sop, sections) => ({ doc: SA(sop.match(/SOP-[A-Z]+-\d+/)[0]).doc, sections: `${sop} · Manual ${sections}` });
const e = (group, policy, next, note) => Object.freeze({ group, policy: policy ? Object.freeze(policy) : null, next, note: note || '' });

const CATALOG = Object.freeze({
  'TRN-001': e(ALL, { doc: 'TEAM_ROLES', sections: 'Whole directory' }, 'attach', 'Attached: the GFC Team Directory, which replaced Team Roles v2. The Team Onboarding Deck slides 2 to 17 cover the same ground.'),
  'TRN-002': e(ALL, { doc: 'TEAM_ROLES', sections: 'Your role' }, 'attach', 'Attached: the GFC Team Directory. Split per role later if wanted.'),
  'TRN-010': e(ALL, SA('SOP-ACC-01', 'Admin Manual 3'), 'done', 'Split from TRN-004 (2026-12-04). Completions of TRN-004 carry over.'),
  'TRN-011': e(ALL, SA('SOP-ONB-01', 'Admin Manual 3'), 'done', 'Split from TRN-004 (2026-12-04).'),
  'TRN-012': e(ALL, SA('SOP-SIG-02'), 'done', 'Split from TRN-004 (2026-12-04).'),
  'TRN-013': e(ALL, SA('SOP-SCH-01'), 'done', 'Split from TRN-004 (2026-12-04).'),
  'TRN-014': e(ALL, SA('SOP-PAY-03'), 'done', 'Split from TRN-004 (2026-12-04). The Staff Pay Guide is attached too.'),
  'TRN-005': e(ALL, SOP('SOP-SYS-01', '3, 10.7–10.10, 21'), 'done'),
  'TRN-216': e(ALL, SA('SOP-RPT-01', 'Manual 19'), 'done', 'SOP-RPT-01 names the Georgia reporting routes and timelines.'),
  'TRN-217': e(ALL, SA('SOP-INC-01', 'Manual 24, 21.5, 10.10'), 'done', 'SOP-INC-01 joins the three reporting paths into one decision point.'),

  'TRN-501': e(CG, PHC('11.1 scheduling, 11.2 attendance, 11.3 timekeeping'), 'done', 'Video: Accepting Shifts, Clocking In - GFC App.'),
  'TRN-502': e(CG, PHC('9.2 documenting services, 9.3 corrections, 11.3 timekeeping'), 'done', 'Video: Submitting Visit Report, Clocking Out - GFC App.'),
  'TRN-503': e(CG, PHC('17.1 qualification before client contact, 17.3 orientation'), 'done', 'Video: Home Care Staff Onboarding-Documents. Also attached: the Staff Pay Guide and SOP-SIG-02 (signing from the app). The same pay guide is on the pay step of the onboarding list.'),

  'TRN-102': e(EX, null, 'external'),
  'TRN-103': e(EX, null, 'external'),
  'TRN-104': e(EX, SOP('SOP-EXM-01', '14, 23.5'), 'done'),
  'TRN-105': e(EX, SOP('SOP-EXM-01', '14.3'), 'done'),
  'TRN-106': e(EX, null, 'none'),

  'TRN-003': e(SY, SOP('SOP-SYS-01', '3, 10.7–10.10, 21'), 'done'),
  'TRN-006': e(SY, M('Whole manual'), 'done'),
  'TRN-008': e(SY, SOP('SOP-SYS-01', '10.7–10.10'), 'done'),
  'TRN-009': e(SY, M('3.4 other systems, 13.3 who does what, 13.7 vendors'), 'write', 'KaiCare supplies the platform and RPM devices; GFC clinical staff perform the care-coordination time. Active CCM management lives in KaiCare until an integration exists.'),

  'TRN-201': e(CP, SA('SOP-PAT-01', 'Manual 6.2–6.5, 8.1–8.5, 9'), 'done'),
  'TRN-202': e(CP, SOP('SOP-VIS-01', '8, 16, 17'), 'done'),
  'TRN-203': e(CP, SOP('SOP-VIS-01', '16'), 'done'),
  'TRN-204': e(CP, null, 'external'),
  'TRN-205': e(CP, SOP('SOP-DOC-01', '8.5, 9, 10.9'), 'done'),
  'TRN-206': e(CP, SOP('SOP-ORD-01 and SOP-ORD-02', '11.1–11.7'), 'done'),
  'TRN-207': e(CP, SOP('SOP-RX-01', '12'), 'done'),
  'TRN-208': e(CP, SOP('SOP-RX-01', '12.3'), 'done'),
  'TRN-209': e(CP, SOP('SOP-ESC-01', '2.5, 2.8, 18'), 'done'),
  'TRN-210': e(CP, SA('SOP-EMR-01', 'Manual 18.1–18.4, 7.2, 20.1'), 'done', 'Clinicians carry no emergency kit today: the standard is to call 911. GFC intends to supply home emergency kits.'),
  'TRN-211': e(CP, SA('SOP-BH-01', 'Manual 15, 8.5'), 'done', 'For a PMHNP or an NP who sees psychiatric visits, and for LCSWs and LMSWs.'),
  'TRN-212': e(CP, SA('SOP-BH-02', 'Manual 15, 8.5'), 'done', 'Psychiatric visits are seen by an NP under the Medical Director\'s oversight, following APA practice guidelines within NP scope.'),
  'TRN-213': e(CP, SA('SOP-CM-01', 'Manual 13'), 'done', 'Also for RNs and care coordinators.'),
  'TRN-214': e(CP, SA('SOP-TOC-01', 'Manual 20.2, 20.3, 15.6'), 'done'),
  'TRN-215': e(CP, SA('SOP-BIL-01', 'Manual 9, 23'), 'done', 'Not for LMSWs, who do not bill.'),
  'TRN-218': e(CP, SA('SOP-TH-01', 'Manual 7.2, 7.3, 8.1, 26.2'), 'done', 'Video visits in the app and audio-only visits.'),
  'TRN-219': e(CP, null, 'none'),
  'TRN-220': e(CP, M('11.3 and the CLIA certificate scope'), 'confirm', 'Observed competency. Confirm which written standard it is checked against.'),
  'TRN-221': e(CP, SA('SOP-RX-02'), 'done', 'Also for RNs. Not for social work.'),
  'TRN-222': e(CP, SA('SOP-DOC-02', 'Manual 9, 15'), 'done', 'LCSW and LMSW only.'),
  'TRN-224': e(ALL, SA('SOP-MSG-01'), 'done', 'Care Update is read by the patient, their POA and chosen family. Care Team is staff only.'),
  'TRN-223': e(CG, SA('SOP-HCS-02'), 'done', 'RNs only. Supervisory visits follow the Georgia 92-day rule.'),

  'TRN-301': e(RD, null, 'none'),
  'TRN-302': e(RD, null, 'none'),
  'TRN-303': e(RD, M('4.2 physician review intervals'), 'none'),
  'TRN-304': e(RD, null, 'none'),

  'TRN-401': e(F90, null, 'none'),
  'TRN-402': e(F90, null, 'none'),
  'TRN-403': e(F90, null, 'none'),
  'TRN-404': e(F90, null, 'none'),
  'TRN-405': e(F90, null, 'none'),

  // Care coordination, the office and the community liaison (2026-12-04).
  'TRN-701': e(CC, SA('SOP-ORD-03'), 'done', 'Replaces TRN-206 for coordinators.'),
  'TRN-702': e(CC, SA('SOP-RX-02'), 'done'),
  'TRN-801': e(LI, SA('SOP-SAL-01'), 'done'),
  ...Object.fromEntries(require('./modules').MODULES.filter(m => m.stage === 'OFFICE').map(m => [m.id, e(OF, SA(m.sop), 'done')]))
});

// Reference rows on the library page that are not modules: they live elsewhere
// in the app and are listed so a role's path reads complete.
const REFERENCE_ROWS = Object.freeze([
  Object.freeze({ id: 'Care Courses', title: 'Forty-hour training program and annual refresher (Care Courses)', group: CG,
    policy: Object.freeze(PHC('17.2 the forty-hour training program')), where: "Each caregiver's onboarding, Training tab" })
  // SOP Set 3 (Gusto records) was retired with Gusto (owner, 2026-11-30) and
  // moved to Superseded, so it is no longer listed here.
]);

const entryFor = (id) => CATALOG[id] || null;

function resolve(policy) {
  if (!policy) return null;
  if (policy.fileId) return Object.freeze({ document: policy.title, sections: policy.sections, url: `https://drive.google.com/file/d/${policy.fileId}/view` });
  const src = SOURCES[policy.doc];
  return Object.freeze({
    document: src ? `${src.title}${src.transcribedFromVersion ? ` v${src.transcribedFromVersion}` : ''}` : policy.doc,
    sections: policy.sections,
    url: src ? `https://drive.google.com/file/d/${src.driveFileId}/view` : null
  });
}
/** The policy line, resolved to its document's title and canonical link. */
const policyFor = (id) => resolve((entryFor(id) || {}).policy);
/** The reference rows with their policy resolved. */
const referenceRows = () => REFERENCE_ROWS.map(r => Object.assign({}, r, { policy: resolve(r.policy), guide: resolve(r.guide) }));


module.exports = { GROUPS, NEXT, CATALOG, REFERENCE_ROWS, entryFor, policyFor, referenceRows };
