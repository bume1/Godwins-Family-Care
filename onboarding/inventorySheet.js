// ============================================================================
// THE TRAINING INVENTORY SHEET (owner, 2026-11-30): "I need a living version
// ... in the app ... and a spreadsheet version that essentially powers that."
// ============================================================================
// One Google Sheet, one tab ("Inventory"), one row per training. The office
// connects it from the Training Library; the link is stored, never written
// into code. Two kinds of column:
//
//   OFFICE columns  the office edits these in the sheet and they power the app:
//                   next step, office note, and the policy line (document,
//                   sections, link). They land through the same TM.setOffice
//                   the library's own editor uses, so there is one writer.
//   APP columns     the app writes what only it knows: who takes the training,
//                   its format, whether staff can open it, its material, and
//                   how many people have finished it.
//
// A sync reads the office columns first, applies any that differ from what the
// app shows, then rewrites the whole tab from the app's state. So an edit made
// in the sheet reaches the app, and an edit made in the app reaches the sheet.
// A blank office cell puts that field back to the library's default.
// Pure, no I/O.
// ============================================================================

'use strict';

const TAB = 'Inventory';

// The column order is the contract with the sheet. `office: true` marks the
// columns the office edits there.
const COLUMNS = Object.freeze([
  { key: 'id', label: 'ID' },
  { key: 'title', label: 'Training' },
  { key: 'group', label: 'Group' },
  { key: 'who', label: 'Who takes it' },
  { key: 'format', label: 'Format' },
  { key: 'minutes', label: 'Minutes' },
  { key: 'host', label: 'Led by' },
  { key: 'signoff', label: 'Sign-off' },
  { key: 'ready', label: 'Open to staff' },
  { key: 'material', label: 'Material in the app' },
  { key: 'people', label: 'People finished' },
  { key: 'nextStep', label: 'Next step (edit here)', office: true },
  { key: 'note', label: 'Office note (edit here)', office: true },
  { key: 'policyDocument', label: 'Policy document (edit here)', office: true },
  { key: 'policySections', label: 'Policy sections (edit here)', office: true },
  { key: 'policyUrl', label: 'Policy link (edit here)', office: true },
  { key: 'syncedAt', label: 'Last synced by the app' }
]);
const INDEX = Object.freeze(Object.fromEntries(COLUMNS.map((c, i) => [c.key, i])));
const OFFICE_KEYS = Object.freeze(COLUMNS.filter(c => c.office).map(c => c.key));
const LAST_COLUMN = String.fromCharCode(64 + COLUMNS.length); // 17 columns -> Q

const range = (fromRow) => `${TAB}!A${fromRow || 1}:${LAST_COLUMN}`;

// The sheet shows next steps by their label ("Write SOP"); the app stores the key.
function labelFor(nextSteps, key) { return key ? (nextSteps[key] || key) : ''; }
function keyFor(nextSteps, label) {
  const v = String(label || '').trim();
  if (!v) return null;
  const hit = Object.entries(nextSteps).find(([k, l]) => l.toLowerCase() === v.toLowerCase() || k.toLowerCase() === v.toLowerCase());
  return hit ? hit[0] : undefined; // undefined: a value the app does not know
}

const MATERIAL_LABELS = Object.freeze({
  SOP_WRITTEN: 'Written SOP', MATERIAL_ADDED: 'Material added', SOP_NOT_WRITTEN: 'SOP not written yet',
  SOP_MISSING_FROM_DRIVE: 'SOP not found in Drive', NO_MATERIAL: 'Nothing yet'
});
function materialText(mat) {
  const base = MATERIAL_LABELS[mat.status] || 'Nothing yet';
  const n = (mat.links || []).length + (mat.files || []).length;
  const sops = (mat.sops || []).length ? ` (${mat.sops.join(', ')})` : (mat.plannedSop && !mat.ready ? ` (planned ${mat.plannedSop})` : '');
  return base + sops + (n ? `, ${n} link${n === 1 ? '' : 's'} or file${n === 1 ? '' : 's'}` : '');
}

const cell = (v) => (v === null || v === undefined ? '' : String(v));

/**
 * The tab's rows, header first, from the library's office view (the same
 * modules array GET /api/onboarding/admin/library returns).
 */
function buildRows(modules, nextSteps, syncedAt, typeLabels) {
  const tl = typeLabels || {};
  const header = COLUMNS.map(c => c.label);
  const rows = (modules || []).map(m => {
    const mat = m.material || {};
    const people = m.people || [];
    const done = people.filter(p => p.complete).length;
    const policy = m.policy || {};
    const values = {
      id: m.id, title: m.title, group: m.group,
      who: (m.forTypes && m.forTypes.length ? m.forTypes.map(t => tl[t] || t).join(', ') : m.audience) || '',
      format: m.shownFormat || m.format || '', minutes: m.minutes == null ? '' : m.minutes,
      host: m.host || '', signoff: m.signoff || '',
      ready: mat.ready ? 'Yes' : 'No',
      material: materialText(mat),
      people: people.length ? `${done} of ${people.length}` : '0',
      nextStep: labelFor(nextSteps, m.nextStep), note: m.officeNote || '',
      policyDocument: policy.document || '', policySections: policy.sections || '', policyUrl: policy.url || '',
      syncedAt: syncedAt || ''
    };
    return COLUMNS.map(c => cell(values[c.key]));
  });
  return [header].concat(rows);
}

/**
 * The office's edits in the sheet: for every row whose office columns differ
 * from what the app shows now, the body to send through TM.setOffice. Rows the
 * app does not know, and a header that is not ours, are reported, never guessed.
 */
function readEdits(values, modules, nextSteps) {
  const out = { edits: [], unknownIds: [], badNextSteps: [], headerOk: false };
  const rows = Array.isArray(values) ? values : [];
  if (!rows.length) return out;
  const header = (rows[0] || []).map(h => String(h || '').trim());
  out.headerOk = COLUMNS.every((c, i) => header[i] === c.label);
  if (!out.headerOk) return out;
  const byId = new Map((modules || []).map(m => [m.id, m]));
  for (const r of rows.slice(1)) {
    const get = (k) => String((r || [])[INDEX[k]] || '').trim();
    const id = get('id');
    if (!id) continue;
    const m = byId.get(id);
    if (!m) { out.unknownIds.push(id); continue; }
    const body = {};
    const step = keyFor(nextSteps, get('nextStep'));
    if (step === undefined) out.badNextSteps.push({ id, value: get('nextStep') });
    else if ((step || null) !== (m.nextStep || null)) body.nextStep = step;
    if (get('note') !== String(m.officeNote || '').trim()) body.note = get('note');
    const p = m.policy || {};
    const doc = get('policyDocument'), sec = get('policySections'), url = get('policyUrl');
    if (doc !== String(p.document || '').trim() || sec !== String(p.sections || '').trim() || url !== String(p.url || '').trim()) {
      body.policy = doc ? { document: doc, sections: sec, url: url || null } : null;
    }
    if (Object.keys(body).length) out.edits.push({ id, body });
  }
  return out;
}

module.exports = { TAB, COLUMNS, OFFICE_KEYS, range, buildRows, readEdits, labelFor, keyFor };
