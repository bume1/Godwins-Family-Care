'use strict';
// ============================================================================
// payFormGuard.js — a pay or tax form that arrives outside Pay Setup
// (owner, 2026-12-04)
// ============================================================================
// Tasha's G-4 (2026-11-27): the office made a custom onboarding task, "send
// her the G-4", she signed the state's own PDF, and it was uploaded to that
// task and the task ticked done. Payroll never heard of it, because a G-4
// counts only when it is signed in Pay Setup or a copy is put on file in
// Payroll (routes/payroll.js). The task was the wrong door and nothing said so.
//
// Two checks close it, both here so the words and the list live in one place:
//   taskNamesPayForm  a custom task whose title or details name a pay form is
//                     refused once, with where that form is really done. The
//                     office can still create it on purpose.
//   payFormKindOf     a file uploaded to an onboarding item that READS as a
//                     pay form (staffDocMatch's printed-title read) is filed
//                     under that form, so it shows in the person's Documents
//                     with Use For → Mark On File.
// Neither puts anything on file. A person in the office still does that.
// ============================================================================

const staffDocMatch = require('./staffDocMatch');

// The document kinds that are a Pay Setup form (staffDocMatch.KINDS[k].form).
const PAY_FORM_KINDS = Object.freeze(Object.keys(staffDocMatch.KINDS).filter(k => staffDocMatch.KINDS[k].form));

// How each form is named in a task's own words. Tried in this order; the
// first one named wins. A "withholding certificate" with no number is the
// state certificate.
const NAMED = [
  { kind: 'w8ben', re: /\bW-?8\s*-?\s*BEN\b/i },
  { kind: 'g4', re: /\bG-?4\b/i },
  { kind: 'w4', re: /\bW-?4\b/i },
  { kind: 'i9', re: /\bI-?9\b/i },
  { kind: 'w9', re: /\bW-?9\b/i },
  { kind: 'state_cert', re: /\bwithholding (?:allowance |exemption )?certificate\b/i }
];

const labelOf = (kind) => (staffDocMatch.KINDS[kind] || {}).label || kind;

/** The pay form a custom task's words name, or null. */
function taskNamesPayForm(title, details) {
  const text = `${title || ''} ${details || ''}`;
  const hit = NAMED.find(n => n.re.test(text));
  return hit ? hit.kind : null;
}

/** The refusal the office sees before making such a task. */
function taskRefusal(kind) {
  const label = labelOf(kind);
  return {
    error: `${label} is not done through a task. They sign it in My GFC → Hours & Pay → Pay Setup. A paper or PDF copy counts only once the office puts it on file: Admin Hub → User Management → their Documents → Use For → Mark On File. A task will not update payroll. Create it anyway only if it is for something else.`,
    code: 'PAY_FORM_TASK',
    form: kind,
    formLabel: label
  };
}

/** The pay-form kind a document reads as, from its printed words, or null. */
function payFormKindOf(match) {
  const k = match && match.readsAs;
  return k && PAY_FORM_KINDS.includes(k) ? k : null;
}

/**
 * Read an onboarding upload and, when it is a pay form, refile its document
 * row under that form. `rows` is the caregiver_documents list; returns the
 * updated row, or null when nothing changed. Pure apart from `textOf`.
 */
async function refileIfPayForm({ rows, docId, bytes, mimeType, textOf, aiRead, at }) {
  const i = rows.findIndex(r => r && r.id === docId);
  if (i === -1) return null;
  const { match } = await staffDocMatch.matchDocument({ bytes, mimeType, filedAs: null, textOf, aiRead, at });
  const kind = payFormKindOf(match);
  if (!kind) return null;
  const row = rows[i];
  const m = { ...match, ...staffDocMatch.verdict(match.smart, match.ai, kind) };
  rows[i] = {
    ...row,
    kind,
    match: m,
    // The office filed it, so it is reviewed: Use For is offered at once.
    status: row.uploaded_by_office ? 'accepted' : row.status,
    note: `${row.note ? `${row.note}. ` : ''}Reads as ${labelOf(kind)}. It counts for payroll only once the office puts it on file.`.slice(0, 1000),
    kind_history: [...(row.kind_history || []), { from: row.kind, to: kind, at, by: 'Read on upload' }]
  };
  return rows[i];
}

module.exports = { PAY_FORM_KINDS, taskNamesPayForm, taskRefusal, payFormKindOf, refileIfPayForm, labelOf };
