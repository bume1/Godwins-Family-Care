// ============================================================================
// ONE PHASE ORDER FOR EVERY CHECKLIST (owner, 2026-12-09)
// ============================================================================
// "Not satisfied with the organization of the onboarding phases. The welcome
// packet is in pre-screening." The chapters keep the Playbook's sections as
// written (chapterX.js); this file decides only how the checklist is SHOWN:
// which phase each task sits in, and in what order. Every role follows the
// same sequence and skips a phase that does not apply to it:
//
//   1 Before the Offer            office checks before an offer
//   2 Offer and Agreements        what the person signs to join
//   3 Welcome and Paperwork       welcome packet, I-9, tax, pay, acknowledgments
//   4 Background and Health       background, exclusion, drug, TB, immunizations
//   5 Credentials and Enrollment  licensure, NPI, CAQH, DEA, malpractice, payers
//   6 Systems Access              accounts and logins
//   7 Orientation and Training    orientation, every training, competency
//   8 Go-Live                     ready to see patients / first shifts
//   9 First 90 Days               30, 60 and 90 day reviews
//
// Task ids never change, so nothing recorded against a task moves or is lost.
// Phase ids that keep their meaning keep their id (stored office edits and
// office-added tasks name them); a phase that no longer exists is mapped in
// LEGACY_PHASE so a task saved against it lands somewhere sensible.
// The office can still move or reorder any task from the app; those edits win.
// ============================================================================

'use strict';

const S = Object.freeze({
  HIRE: { label: 'Before the Offer', plainWhen: 'Office checks before an offer', when: 'Before an offer is extended' },
  SIGN: { label: 'Offer and Agreements', plainWhen: 'What you sign to join', when: 'At offer' },
  PAPER: { label: 'Welcome and New-Hire Paperwork', plainWhen: 'Your welcome packet and first-day forms', when: 'At acceptance, before the start date' },
  CLEAR: { label: 'Background and Health Clearance', plainWhen: 'Checks before you start', when: 'Before any client or patient contact' },
  CRED: { label: 'Credentials and Enrollment', plainWhen: 'Licenses, registrations and enrollment', when: 'Starts the day the agreements are signed' },
  ACCESS: { label: 'Systems Access', plainWhen: 'Your accounts and logins', when: 'Before the first day of work' },
  TRAIN: { label: 'Orientation and Training', plainWhen: 'Orientation, trainings and competency', when: 'Before working on your own' },
  LIVE: { label: 'Go-Live', plainWhen: 'Ready to work on your own', when: 'First assignments' },
  FIRST90: { label: 'First 90 Days', plainWhen: 'Your 30, 60 and 90 day reviews', when: 'Days thirty, sixty and ninety' }
});

// [phaseId, stage, overrides, [item ids in order]]
const L = (id, stage, items, extra) => ({ id, stage, items, extra: extra || {} });

const C_LAYOUT = [
  L('C.4', 'HIRE', ['C.4.01', 'C.4.02', 'C.4.03', 'C.4.04', 'C.4.05']),
  L('C.5', 'SIGN', ['C.5.01', 'C.5.08', 'E.2.01']),
  L('C.PW', 'PAPER', ['WELCOME', 'C.5.07', 'C.5.03', 'E.2.02', 'C.5.02', 'E.2.03', 'C.5.04', 'C.5.05', 'C.5.06']),
  L('C.CL', 'CLEAR', ['C.6.08', 'C.6.10', 'C.6.11', 'C.6.12']),
  L('C.6', 'CRED', ['C.6.01', 'C.6.16', 'C.6.19', 'C.6.18', 'C.6.02', 'C.6.03', 'C.6.04', 'C.6.05', 'C.6.17', 'C.6.14', 'C.6.13', 'C.6.06', 'C.6.15', 'C.6.07', 'C.6.09'],
    { separateRecord: 'CREDENTIALING' }),
  L('C.SA', 'ACCESS', ['C.7.01']),
  L('C.7', 'TRAIN', ['C.7.02', 'C.7.03', 'C.7.04', 'C.7.05', 'C.7.06']),
  L('C.8', 'LIVE', ['C.5.09'], { label: 'Go-Live: Ready to See Patients', plainWhen: 'Each service line opens on its own', readiness: true }),
  L('C.9', 'FIRST90', ['C.9.01', 'C.9.02'], { plainWhen: 'Your first visits and check-ins' })
];

const LAYOUT = Object.freeze({
  A: [
    L('A.4', 'HIRE', ['A.4.01', 'A.4.02', 'A.4.03']),
    L('A.5', 'SIGN', ['A.5.01', 'A.5.05']),
    L('A.PW', 'PAPER', ['A.5.02', 'A.5.03', 'A.5.04', 'A.6.08']),
    L('A.6', 'CLEAR', ['A.6.01', 'A.6.02', 'A.6.03', 'A.6.04', 'A.6.05', 'A.6.06']),
    L('A.7', 'TRAIN', ['A.7.01', 'A.6.07', 'A.7.04', 'A.7.02', 'A.7.03']),
    L('A.8', 'LIVE', ['A.8.01', 'A.8.02'], { label: 'Go-Live: First Shifts', plainWhen: 'Your mentor and first-week check-in' }),
    L('A.9', 'FIRST90', ['A.9.01', 'A.9.02', 'A.9.03'])
  ],
  B: [
    L('B.4', 'HIRE', ['B.4.01', 'B.4.02', 'B.4.03']),
    L('B.5', 'SIGN', ['B.5.01', 'B.5.04']),
    L('B.PW', 'PAPER', ['WELCOME', 'B.5.02', 'B.5.03', 'B.6.07']),
    L('B.6', 'CLEAR', ['B.6.02', 'B.6.03', 'B.6.04', 'B.6.06']),
    L('B.CR', 'CRED', ['B.6.01', 'B.6.05'], { label: 'Credentials', plainWhen: 'Your license and BLS' }),
    L('B.7', 'TRAIN', ['B.7.01', 'B.7.02', 'B.7.03', 'B.7.04', 'B.7.05'])
  ],
  C: C_LAYOUT,
  E: C_LAYOUT,
  D: [
    L('D.4', 'SIGN', ['D.4.01', 'D.4.02', 'D.4.04']),
    L('D.PW', 'PAPER', ['WELCOME', 'D.4.03']),
    L('D.CL', 'CLEAR', ['D.5.09']),
    L('D.5', 'CRED', ['D.5.01', 'D.5.02', 'D.5.03', 'D.5.04', 'D.5.05', 'D.5.06', 'D.5.07', 'D.5.08'], { separateRecord: 'CREDENTIALING' }),
    L('D.SA', 'ACCESS', ['D.6.01']),
    L('D.6', 'TRAIN', ['D.6.02', 'D.6.03', 'D.6.04']),
    L('D.7', 'LIVE', ['D.4.05'], { label: 'Go-Live: Ready to See Patients', plainWhen: 'Each service line opens on its own', readiness: true })
  ],
  F: [
    L('F.4', 'HIRE', ['F.4.01', 'F.4.02']),
    L('F.5', 'SIGN', ['F.5.01', 'F.5.08']),
    L('F.PW', 'PAPER', ['WELCOME', 'F.5.03', 'F.5.02', 'F.6.01', 'F.6.02', 'F.5.05', 'F.5.06', 'F.8.01']),
    L('F.CL', 'CLEAR', ['F.5.04', 'F.5.07']),
    L('F.6', 'ACCESS', ['F.7.01', 'F.6.03']),
    L('F.7', 'TRAIN', ['F.7.02', 'F.7.03', 'F.7.05', 'F.CC.01', 'F.CC.02', 'F.CC.03']),
    L('F.GL', 'LIVE', ['F.7.04'], { plainWhen: 'Your supervised first weeks' }),
    L('F.9', 'FIRST90', ['F.9.01', 'F.9.02', 'F.9.03'])
  ],
  G: [
    L('F.4', 'HIRE', ['F.4.01', 'F.4.02']),
    L('F.5', 'SIGN', ['F.5.01', 'F.5.08']),
    L('F.PW', 'PAPER', ['WELCOME', 'F.5.03', 'F.5.02', 'F.6.01', 'F.6.02', 'F.5.05', 'F.5.06', 'G.5.01']),
    L('F.CL', 'CLEAR', ['F.5.04', 'F.5.07']),
    L('F.6', 'ACCESS', ['G.2.01', 'G.2.02', 'G.2.03', 'G.2.04', 'F.6.03', 'G.3.01'], { plainWhen: 'Your accounts, line and portal' }),
    L('G.2', 'TRAIN', ['G.2.06', 'G.2.05', 'G.6.01'], { plainWhen: 'Before your first prospect call' }),
    L('G.4', 'FIRST90', ['G.4.01', 'G.4.02', 'G.4.03'], { plainWhen: 'Your 30, 60 and 90 day review points' })
  ],
  H: [
    L('H.3', 'SIGN', ['H.3.01', 'H.3.02'], { label: 'Affiliation Agreement', plainWhen: 'Before your placement starts' }),
    L('H.PW', 'PAPER', ['WELCOME', 'H.3.03', 'H.3.04'], { label: 'Welcome and Acknowledgments', plainWhen: 'Your welcome packet and acknowledgments' }),
    L('H.4', 'CLEAR', ['H.4.01', 'H.4.02', 'H.4.03']),
    L('H.5', 'TRAIN', ['H.5.01', 'H.5.02', 'H.5.03'], { label: 'Orientation and Supervised Placement', plainWhen: 'Your supervised placement' })
  ],
  R1: [
    L('R1.2a', 'HIRE', ['R1.2.01', 'R1.2.02', 'R1.2.03'], { label: 'Verification', plainWhen: 'Before any agreement is signed' }),
    L('R1.AG', 'SIGN', ['R1.1.01', 'WELCOME'], { label: 'Agreement and Welcome', plainWhen: 'Your physician agreement and welcome packet' }),
    L('R1.2b', 'CRED', ['R1.2.04', 'R1.2.05', 'R1.2.06'], { label: 'Protocol Agreements and Filing', plainWhen: 'One agreement per clinician' }),
    L('R1.T', 'TRAIN', [], { label: 'App Training', plainWhen: 'Before your first chart review in the app' })
  ]
});

// A phase that existed before this layout and is gone now: where a task
// saved against it (an office edit or an office-added task) goes.
const LEGACY_PHASE = Object.freeze({ E: Object.freeze({ 'E.2': 'C.PW' }) });

function layoutChapter(chapterId, ch) {
  const spec = LAYOUT[chapterId];
  if (!spec) return ch;
  const raw = new Map(ch.PHASES.map(p => [p.id, p]));
  const PHASES = Object.freeze(spec.map((s, n) => {
    const base = raw.get(s.id) || {};
    const std = S[s.stage];
    return Object.freeze(Object.assign({ ref: base.ref || null, title: base.title || null }, {
      id: s.id, stage: s.stage, number: n + 1,
      label: s.extra.label || std.label, plainWhen: s.extra.plainWhen || std.plainWhen, when: std.when
    }, s.extra.separateRecord ? { separateRecord: s.extra.separateRecord } : {}, s.extra.readiness ? { readiness: true } : {}));
  }));
  const placed = new Map();
  spec.forEach((s, pi) => s.items.forEach((id, k) => placed.set(id, { phase: s.id, rank: pi * 1000 + k })));
  const ids = PHASES.map(p => p.id);
  const ITEMS = Object.freeze(ch.ITEMS.map((it, k) => {
    const pl = placed.get(it.id);
    const phase = pl ? pl.phase : (ids.includes(it.phase) ? it.phase : ((LEGACY_PHASE[chapterId] || {})[it.phase] || ids[ids.length - 1]));
    const rank = pl ? pl.rank : ids.indexOf(phase) * 1000 + 500 + k;
    return { it: it.phase === phase ? it : Object.freeze(Object.assign({}, it, { phase, playbookPhase: it.phase })), rank };
  }).sort((a, b) => a.rank - b.rank).map(x => x.it));
  const welcome = spec.find(s => s.items.includes('WELCOME'));
  return Object.freeze(Object.assign({}, ch, {
    PHASES, ITEMS, PLAYBOOK_PHASES: ch.PHASES,
    WELCOME_PHASE: welcome ? welcome.id : null,
    LEGACY_PHASE: LEGACY_PHASE[chapterId] || {}
  }));
}

/** Where a stored phase id lands in this chapter today. */
function currentPhase(ch, phaseId) {
  if (!phaseId) return null;
  if (ch.PHASES.some(p => p.id === phaseId)) return phaseId;
  return (ch.LEGACY_PHASE || {})[phaseId] || null;
}

// ---- one-time move of what the office stored (2026-12-09) -------------------
// 1. A task's saved ORDER was set inside the old phases, so it is cleared and
//    each phase takes the new order. Titles, real moves and hidden tasks stay.
// 2. Edit Task always sent the phase back, so a title edit pinned the task to
//    its old phase. A saved phase equal to the Playbook phase is not a move,
//    so it is cleared.
// 3. An office-added pay or tax task saved in the signing phase goes to the
//    paperwork phase; one saved in the retired E.2 goes where E.2 went.
const PAPER_FOR_SIGN = Object.freeze({ 'A.5': 'A.PW', 'B.5': 'B.PW', 'C.5': 'C.PW', 'D.4': 'D.PW', 'F.5': 'F.PW' });
const PAPERWORK_TITLE = /pay setup|direct deposit|\bg-?4\b|\bw-?4\b|\bw-?9\b|\bi-?9\b|\btax\b/i;
const MIGRATION_KEY = 'onboarding_phase_layout_2026_12_09';
function migrateStored({ overrides, customTasks, playbookPhaseOf }) {
  const ov = JSON.parse(JSON.stringify(overrides || {}));
  const tasks = JSON.parse(JSON.stringify(customTasks || []));
  const log = { orderCleared: [], phasePinCleared: [], tasksMoved: [] };
  Object.keys(ov).forEach(id => {
    const o = ov[id];
    if ('order' in o) { log.orderCleared.push({ id, order: o.order }); delete o.order; }
    if (o.phase && playbookPhaseOf(id) === o.phase) { log.phasePinCleared.push({ id, phase: o.phase }); delete o.phase; }
    if (!Object.keys(o).some(k => ['title', 'phase', 'hidden'].includes(k))) delete ov[id];
  });
  tasks.forEach(t => {
    if (!t || t.removedAt) return;
    let to = null;
    if (t.phase === 'E.2') to = 'C.PW';
    else if (PAPER_FOR_SIGN[t.phase] && PAPERWORK_TITLE.test(String(t.title || ''))) to = PAPER_FOR_SIGN[t.phase];
    if (to) { log.tasksMoved.push({ id: t.id, from: t.phase, to }); t.phase = to; }
  });
  return { overrides: ov, customTasks: tasks, log };
}

module.exports = { STAGES: S, LAYOUT, LEGACY_PHASE, layoutChapter, currentPhase, migrateStored, MIGRATION_KEY };
