// ============================================================================
// ONE TABLE FOR WHO TRAINS AND WHO READS (owner, 2026-12-06)
// ============================================================================
// "Different roles require access to different sets of training material, and
// instead of having two different breakdowns ... we need to just have one
// unified kind of algorithm." Until now two rules decided what a person saw:
// the training rule (chapter curriculum + extras) and the SOP register's
// "Shown to" list on each document. They drifted (TRN-005 was given to roles
// that could not open SOP-SYS-01).
//
// Now there is one row per PROCEDURE (SOP-ORD-03), stored in the SOP register:
//   - Must train: the roles that get every training tied to that procedure.
//     Its default is today's training rule, so nothing changes for anyone
//     until the office edits a row.
//   - Can read: the document's own "Can read" list PLUS everyone who must
//     train on any procedure in it. A role that trains on a procedure can
//     always open its SOP.
//
// A training is tied to ONE procedure: its first SOP reference. Trainings with
// no SOP keep the old rule and are listed for the office to tie to one.
// Pure functions only; the routes load the stored table and pass it in.
// ============================================================================

const SR = require('./sopRegister');

const PROC_RE = /^(SOP-[A-Z]{2,4}-\d{2})\b/;

/** The procedure a training is tied to, or null. */
function primaryProc(m, policy) {
  const x = m || {};
  const tries = [x.sop].concat(x.writtenSops || [], x.sopRefs || []);
  const doc = String(((policy !== undefined ? policy : x.policy) || {}).document || '').trim();
  if (doc) tries.push(doc);
  for (const t of tries) { const hit = PROC_RE.exec(String(t || '').trim()); if (hit) return hit[1]; }
  return null;
}

/** { procId: [moduleId…] } for every module in the pool. */
function trainingsByProc(pool, policyOf) {
  const out = {};
  for (const m of pool || []) {
    const p = primaryProc(m, policyOf ? policyOf(m) : undefined);
    if (p) (out[p] = out[p] || []).push(m.id);
  }
  return out;
}

/**
 * Today's rule, per procedure: everyone the training rule gives any of its
 * trainings to. `who` is LT.whoGets() computed WITHOUT overrides.
 */
function defaultTrain(byProc, who) {
  const out = {};
  for (const p of Object.keys(byProc)) {
    const s = new Set();
    byProc[p].forEach(id => (who[id] || []).forEach(t => s.add(t)));
    out[p] = SR.STAFF_TYPES.filter(t => s.has(t));
  }
  return out;
}

/** The office's edits, cleaned: { procId: [type…] }. */
function overrides(stored) {
  const src = (stored && stored.procedures) || {};
  const out = {};
  for (const p of Object.keys(src)) {
    const e = src[p];
    if (!e || !Array.isArray(e.train)) continue;
    out[p] = SR.STAFF_TYPES.filter(t => e.train.includes(t));
  }
  return out;
}

/**
 * What buildTrack, extrasFor and whoGets read: { moduleId: [type…] } for each
 * training whose procedure the office edited. Absent = today's rule.
 */
function moduleTrain(byProc, over) {
  const out = {};
  for (const p of Object.keys(over || {})) (byProc[p] || []).forEach(id => { out[id] = over[p].slice(); });
  return out;
}

/**
 * The table applied to EVERYONE, retroactively (owner, 2026-12-06: "it needs
 * to be retroactive, so change all employees currently to be in alignment").
 * Every training tied to a procedure goes to exactly the roles the table
 * gives it, whatever chapter a person was set up in years ago. Unedited
 * procedures keep each training's own default roles (so the caregiver's
 * shift training does not go to the office just because SOP-SCH-01 also
 * covers availability); an edited procedure sends all its trainings to the
 * roles on its row. A credential-gated training (prescribing, PMHNP) stays
 * with its credential rule. → { moduleId: [type…] }
 */
function alignedTrain(byProc, who, over, pool) {
  const gated = new Set((pool || []).filter(m => (m.credentials || []).length).map(m => m.id));
  const out = {};
  // Every training some role gets by default, tied to a procedure or not
  // (a training with no SOP still follows the role, never the chapter).
  for (const id of Object.keys(who || {})) {
    if (gated.has(id) || !(who[id] || []).length) continue;
    out[id] = SR.STAFF_TYPES.filter(t => who[id].includes(t));
  }
  return Object.assign(out, moduleTrain(byProc, over));
}

/** Must-train roles for a procedure, after the office's edit. */
function effectiveTrain(procId, defaults, over) {
  return (over && over[procId]) || (defaults && defaults[procId]) || [];
}

/**
 * SR.view, with reading following training: under each code, a document
 * shows to a role it is shown to, or to a role that must train on one of that
 * code's procedures in it. Widened per code, never per document, so training
 * on SOP-SYS-01 opens the SYS part of a set and not its ORD or RX parts.
 */
function viewFor(reg, { types, everyone } = {}, trainOf) {
  const mine = Array.isArray(types) ? types : [];
  const all = SR.view(reg, { everyone: true });
  if (everyone) return all;
  return all.map(g => Object.assign({}, g, {
    documents: g.documents.filter(d => intersects(d.roles, mine)
      || (d.procedures || []).some(p => intersects(trainOf(p.id), mine)))
  })).filter(g => g.documents.length);
}

/** Validate the Super Admin's edit. → { ok, train } | { ok, reset } | { ok:false, … } */
function validateTrain(body) {
  const b = body || {};
  if (b.reset === true) return { ok: true, reset: true };
  if (!Array.isArray(b.train)) return { ok: false, code: 'PROCEDURE_TRAIN_REQUIRED', error: 'Send the roles who must train, or reset.' };
  const bad = b.train.map(String).filter(t => !SR.STAFF_TYPES.includes(t));
  if (bad.length) return { ok: false, code: 'PROCEDURE_ROLE_UNKNOWN', error: `Not a staff role: ${bad.join(', ')}.` };
  return { ok: true, train: SR.STAFF_TYPES.filter(t => b.train.includes(t)) };
}

const intersects = (a, b) => (a || []).some(x => (b || []).includes(x));

module.exports = { primaryProc, trainingsByProc, defaultTrain, overrides, moduleTrain, alignedTrain, effectiveTrain, viewFor, validateTrain, intersects };
