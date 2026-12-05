'use strict';
/**
 * The shared clinical note: one draft per encounter, editable by anyone
 * writing on the chart until it is signed; every save stamped with its editor;
 * the last save never silently winning; carry-forward held for review; the
 * signature — author, clinician addendum, co-signatures — written into the note
 * itself (owner, 2026-09-27).
 *
 * The HTTP half is scripts/verify_note_lifecycle.js, through the real routes.
 * This file pins the pure rules those routes call, and the wiring that makes
 * the routes call them.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');

const notes = require('../clinicalNotes');
const pdf = require('../pdf-generator');
const packetImport = require('../welcomePacketImport');

const SERVER = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

const RN = { id: 'rn_1', name: 'Ruth Nolan', licenseLevel: 'RN', npi: null };
const FNP = { id: 'fnp_1', name: 'Bethel Godwins', licenseLevel: 'FNP', npi: '1234567893' };
const LMSW = { id: 'lmsw_1', name: 'Mara Shaw', licenseLevel: 'LMSW', npi: null };

const rev = (version, who, at, extra = {}) => ({ version, savedBy: who, savedAt: at, action: 'save', ...extra });

// ---- Concurrency ----------------------------------------------------------

test('a save against the current version is accepted', () => {
  const r = notes.checkNoteVersion({ noteVersion: 2 }, 2, rev(2, FNP, '2026-09-27T14:00:00Z'));
  assert.strictEqual(r.ok, true);
});

test('a stale save is refused, naming who saved first and when', () => {
  const r = notes.checkNoteVersion({ noteVersion: 2 }, 1, rev(2, FNP, '2026-09-27T14:00:00Z'));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'NOTE_CHANGED');
  assert.strictEqual(r.lastSavedBy.name, 'Bethel Godwins');
  assert.match(r.error, /Bethel Godwins saved this note/);
  assert.match(r.error, /Your changes are kept on screen/);
});

test('a save with no base version is refused — never treated as "latest wins"', () => {
  for (const base of [undefined, null, '', 'latest']) {
    const r = notes.checkNoteVersion({ noteVersion: 3 }, base, rev(3, RN, '2026-09-27T14:00:00Z'));
    assert.strictEqual(r.ok, false, `base ${JSON.stringify(base)} must not pass`);
  }
});

test('the save route runs the version check before it writes', () => {
  const src = stripComments(SERVER);
  const at = src.indexOf("app.put('/api/clinical/patients/:clientId/encounters/:euuid/note'");
  assert.ok(at > 0, 'the note save route exists');
  const body = src.slice(at, src.indexOf('\napp.', at + 10));
  const check = body.indexOf('checkNoteVersion(');
  const write = body.indexOf("db.set('encounter_billing'") > -1 ? body.indexOf("db.set('encounter_billing'") : body.indexOf('saveBillingRecord(');
  assert.ok(check > 0, 'the save route checks the version');
  assert.ok(write > check, 'and it checks BEFORE it writes');
  assert.match(body, /NOTE_CHANGED|version\.ok/, 'and it acts on the answer');
});

// ---- Revisions: who, when, which sections — never the text -------------

test('a revision records who saved and which sections changed, never the text', () => {
  const before = { kind: 'followup', assessment: 'Stable', plan: 'Same' };
  const after = { kind: 'followup', assessment: 'Improving on standing', plan: 'Same' };
  const changed = notes.changedKeys(before, after);
  assert.deepStrictEqual(changed, ['assessment']);
  const row = notes.buildNoteRevision({
    // The record carries the note, as it does in production — without it a
    // revision that copied the text would pass this test unseen.
    id: 'r1', record: { encounterUuid: 'e1', clientId: 'c1', note: after }, version: 2,
    actor: { id: FNP.id, name: FNP.name, email: 'f@x', role: 'user', licenseLevel: 'FNP' }, clinicalRole: 'provider', changed, action: 'save'
  });
  assert.strictEqual(row.savedBy.id, FNP.id);
  assert.strictEqual(row.savedBy.clinicalRole, 'provider');
  assert.deepStrictEqual(row.sectionsChanged, ['assessment']);
  assert.ok(!JSON.stringify(row).includes('Improving'), 'the revision must not carry the note text');
});

test('contributors are every editor once, in the order they first saved', () => {
  const list = notes.contributorsFrom([
    rev(1, RN, '2026-09-27T13:00:00Z'), rev(2, FNP, '2026-09-27T14:00:00Z'), rev(3, RN, '2026-09-27T15:00:00Z')
  ]);
  assert.deepStrictEqual(list.map(c => c.name), ['Ruth Nolan', 'Bethel Godwins']);
  assert.strictEqual(list[0].saves, 2);
  assert.strictEqual(list[0].lastAt, '2026-09-27T15:00:00Z');
});

// ---- Template sections are derived, never read from a stored field ------

test('completed sections are derived from what the note actually says', () => {
  const note = { kind: 'followup', chiefConcern: 'Fall', subjective: '', assessment: 'Orthostatic', plan: '', sections: { socialHistory: 'Lives alone' }, vitals: {}, hp: {} };
  const done = notes.deriveCompletedSections(note);
  assert.ok(done.includes('chiefComplaint'), 'chief concern answers the chief complaint');
  assert.ok(done.includes('assessment'));
  assert.ok(done.includes('socialHistory'), 'a section with its own box counts when filled');
  assert.ok(!done.includes('plan'), 'an empty field does not count');
  assert.ok(!done.includes('hpi'), 'an empty subjective does not answer the HPI');
});

test('a blank formatted field ("**  **") does not count as written', () => {
  const done = notes.deriveCompletedSections({ kind: 'followup', plan: '**  **', sections: { followUp: '- ' } });
  assert.ok(!done.includes('plan'));
  assert.ok(!done.includes('followUp'));
});

test('an order or a structured risk assessment satisfies its section', () => {
  const done = notes.deriveCompletedSections({ kind: 'followup' }, { ordersRxReferrals: true });
  assert.ok(done.includes('ordersRxReferrals'));
});

test('every sign-readiness call derives the sections — none reads the stored field alone', () => {
  const src = stripComments(SERVER);
  const reads = src.match(/completedSections:\s*[^,\n}]+/g) || [];
  assert.ok(reads.length >= 2, 'the readiness calls pass completedSections');
  const stored = src.match(/completedSections:\s*(ctx\.)?record\.completedSections\b(?!\s*\|\|)/g) || [];
  assert.deepStrictEqual(stored, [], 'a readiness call must not read record.completedSections directly — nothing writes it before signing');
  assert.ok((src.match(/deriveCompletedSections\(/g) || []).length >= 3, 'the sign route, the readiness preview and the note view all derive it');
});

// ---- Carry forward --------------------------------------------------------

const PRIOR = {
  kind: 'hp', chiefConcern: 'Fall', subjective: 'Dizzy', objective: '', assessment: 'Orthostatic', plan: 'Hold diuretic',
  sections: { socialHistory: 'Lives alone' }, vitals: { bpRightSys: '118', hr: '88' },
  hp: { systemsExam: { general: 'Alert' } }, visitDate: '2026-09-20'
};

test('carry-forward copies the whole note except vitals and the visit date', () => {
  const c = notes.carryForwardContent(PRIOR);
  assert.strictEqual(c.assessment, 'Orthostatic');
  assert.strictEqual(c.sections.socialHistory, 'Lives alone');
  assert.deepStrictEqual(c.hp.systemsExam, { general: 'Alert' }, 'exam findings carry (owner decision)');
  assert.deepStrictEqual(c.vitals, {}, 'vitals never carry');
  assert.strictEqual(c.visitDate, undefined, 'the visit date never carries');
  c.hp.systemsExam.general = 'changed';
  assert.strictEqual(PRIOR.hp.systemsExam.general, 'Alert', 'a copy, never a reference to the source note');
});

test('every carried field is held for review until edited or confirmed', () => {
  const content = notes.carryForwardContent(PRIOR);
  const note = { ...content, carriedForward: notes.buildCarriedForward({ fromEncounterUuid: 'e0', fromDate: '2026-09-20', content }) };
  const pending = notes.carriedPending(note);
  assert.ok(pending.includes('assessment') && pending.includes('hp.systemsExam') && pending.includes('sections.socialHistory'));
  assert.ok(!pending.includes('vitals'));

  const edited = { ...note, assessment: 'Improving' };
  assert.ok(!notes.carriedPending(edited).includes('assessment'), 'editing a field clears it');

  const confirmed = { ...note, carriedForward: { ...note.carriedForward, confirmed: ['plan'] } };
  assert.ok(!notes.carriedPending(confirmed).includes('plan'), 'confirming a field clears it');
  assert.ok(notes.carriedPending(confirmed).includes('assessment'), 'and only that field');
});

test('signing is refused while any carried field is unreviewed, and names them', () => {
  const content = notes.carryForwardContent(PRIOR);
  const note = { ...content, kind: 'followup', carriedForward: notes.buildCarriedForward({ fromEncounterUuid: 'e0', content }) };
  const r = notes.checkNoteForSigning(note);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'NOTE_CARRIED_FORWARD_UNREVIEWED');
  assert.match(r.error, /Assessment/);
});

test('a legacy OpenEMR note loses its header, vitals line, history and signature when carried', () => {
  const text = [
    '[GFC CLINICIAN] Ruth Nolan, RN', 'Documented by Ruth Nolan', 'Hold diuretic', 'VITALS — BP 118/70',
    'NOTE HISTORY — every saved draft, its editor and time:', '  v1  Ruth Nolan', '',
    '========================================', 'ELECTRONICALLY SIGNED', 'Signed by Ruth Nolan'
  ].join('\n');
  const out = notes.stripLegacyText(text);
  assert.strictEqual(out, 'Hold diuretic');
});

// ---- Vitals on an older note opened for editing (owner report, 2026-09-28) ----
// A note filed with the old buttons has no app copy; opening it seeds it from
// its OpenEMR text. Its vitals were dropped there, so whoever opened it saw
// blank vitals and their save rewrote the OpenEMR note without them.

const LEGACY_HP = {
  subjective: '[GFC CLINICIAN] Ruth Nolan, RN\n\nFeels steadier this week',
  objective: 'VITALS — BP right arm 130/80; BP left arm 128/—; HR 72; Temp 98.1; RR 16; SpO2 97; Wt —; Ht 66\n\n'
    + 'SYSTEMS EXAM:\nGeneral: Well appearing\nLung Sounds: Clear\n\nHOME-HAZARD INVENTORY:\nGrab Bars: no\nNotes: Loose rug',
  assessment: 'Stable',
  plan: 'Continue current medications\nRN Track assignment: A2 — needs ADL help\nDocumented by Ruth Nolan'
};
const LEGACY_FU = {
  subjective: '[GFC CLINICIAN] Bethel Godwins, FNP\n\nKnee pain',
  objective: 'VITALS — BP 118/70; HR —; Temp —; RR —; SpO2 96; Wt —; Ht —; Pain 3/10\n\nLungs clear',
  assessment: 'OA', plan: 'Ice\nDocumented by Bethel Godwins'
};

test('an older H&P opened for editing keeps its vitals, both arms, and opens as an H&P', () => {
  const n = notes.noteFromLegacyNarrative(LEGACY_HP);
  assert.strictEqual(n.kind, 'hp');
  assert.deepStrictEqual(n.vitals, { bpRightSys: '130', bpRightDia: '80', bpLeftSys: '128', hr: '72', temp: '98.1', rr: '16', spo2: '97', height: '66' });
  assert.deepStrictEqual(n.hp.systemsExam, { general: 'Well appearing', lungSounds: 'Clear' });
  assert.deepStrictEqual(n.hp.homeHazards, { grabBars: 'no', notes: 'Loose rug' });
  assert.deepStrictEqual(n.hp.triage, { track: 'A2', rationale: 'needs ADL help' });
  assert.doesNotMatch(n.objective, /SYSTEMS EXAM|VITALS|Lung Sounds/, 'the exam blocks moved into their boxes, not duplicated in Objective');
  assert.doesNotMatch(n.plan, /RN Track|Documented by/);
  assert.match(n.plan, /Continue current medications/);
});

test('an older follow-up keeps its vitals and stays a follow-up', () => {
  const n = notes.noteFromLegacyNarrative(LEGACY_FU);
  assert.strictEqual(n.kind, 'followup');
  assert.deepStrictEqual(n.vitals, { bpSys: '118', bpDia: '70', spo2: '96', pain: '3' });
  assert.strictEqual(n.objective, 'Lungs clear');
  assert.deepStrictEqual(n.hp, {});
});

test('the initial visit opens as an H&P even when its BP line was left blank', () => {
  const soap = { objective: 'VITALS — BP —/—; HR 70; Temp —; RR —; SpO2 —; Wt —; Ht —', plan: 'x' };
  assert.strictEqual(notes.noteFromLegacyNarrative(soap).kind, 'followup');
  assert.strictEqual(notes.noteFromLegacyNarrative(soap, undefined, { isInitialVisit: true }).kind, 'hp');
});

test('a note with no vitals line reads back as no vitals, not as an error', () => {
  assert.deepStrictEqual(notes.parseLegacyVitals('Lungs clear'), {});
  assert.deepStrictEqual(notes.parseLegacyVitals(''), {});
});

test('a telehealth vitals line from a shared note parses too', () => {
  const line = notes.vitalsLine({ vitals: { bpSys: '120', bpDia: '80', hr: '64' }, visit: { modality: 'telehealth' } });
  assert.deepStrictEqual(notes.parseLegacyVitals(line), { bpSys: '120', bpDia: '80', hr: '64' });
});

test('the server tells the parser which encounter was the initial visit', () => {
  const src = stripComments(SERVER);
  assert.match(src, /noteFromLegacyNarrative\(cur, record\.noteKind, \{ isInitialVisit \}\)/);
});

// ---- Draft vitals in the chart before signing (owner decision, 2026-09-28) ----

const draftRecord = (extra = {}) => ({
  encounterUuid: 'enc_1', date: '2026-09-27', noteStatus: 'draft',
  note: { kind: 'followup', visitDate: '2026-09-27', vitals: { bpSys: '118', bpDia: '70', hr: '72', pain: '3' } }, ...extra
});

test('an unsigned draft\'s vitals become chart rows, each marked draft', () => {
  const rows = notes.draftVitalsRows(draftRecord());
  assert.deepStrictEqual(rows.map(r => r.name), ['Blood pressure', 'Heart rate', 'Pain score']);
  assert.ok(rows.every(r => r.draft === true && r.at === '2026-09-27' && r.encounterUuid === 'enc_1'));
  assert.strictEqual(rows[0].value, '118/70 mmHg');
});

test('an H&P draft shows both arms on one row', () => {
  const rows = notes.draftVitalsRows(draftRecord({ note: { kind: 'hp', vitals: { bpRightSys: '130', bpRightDia: '80', bpLeftSys: '128', bpLeftDia: '78' } } }));
  assert.strictEqual(rows[0].value, 'right 130/80 · left 128/78');
});

test('draft vitals drop out once signed, once written to OpenEMR, or when discarded', () => {
  assert.strictEqual(notes.draftVitalsRows(draftRecord({ noteStatus: 'signed' })).length, 0);
  assert.strictEqual(notes.draftVitalsRows(draftRecord({ noteStatus: 'voided' })).length, 0);
  assert.strictEqual(notes.draftVitalsRows(draftRecord({ vitalsWrittenAt: '2026-09-27T15:00:00Z' })).length, 0);
  assert.strictEqual(notes.draftVitalsRows(draftRecord({ note: { kind: 'followup', vitals: {} } })).length, 0);
  assert.strictEqual(notes.draftVitalsRows({ encounterUuid: 'x', noteStatus: 'draft' }).length, 0);
});

test('an older note\'s unchanged vitals are not sent to OpenEMR a second time at signing', () => {
  const v = { bpSys: '118', bpDia: '70' };
  assert.strictEqual(notes.vitalsNeedRow({ note: { vitals: v }, legacyVitals: { ...v } }), false);
  assert.strictEqual(notes.vitalsNeedRow({ note: { vitals: { ...v, hr: '80' } }, legacyVitals: v }), true, 'changed readings get a new row');
  assert.strictEqual(notes.vitalsNeedRow({ note: { vitals: v } }), true, 'a new-style note writes its row');
  assert.strictEqual(notes.vitalsNeedRow({ note: { vitals: {} } }), false);
});

// ---- Vitals showing twice (owner report, 2026-09-28) ----

test('an older note\'s arm typed as "n/a/n/a" reads back as unable to take, not as "n" and "a/n/a"', () => {
  const v = notes.parseLegacyVitals('VITALS — BP right arm 135/76; BP left arm n/a/n/a; HR 60');
  assert.deepStrictEqual(v, { bpRightSys: '135', bpRightDia: '76', bpLeftUnable: 'yes',
    bpLeftUnableReason: 'Recorded as "n/a/n/a" on the original note', hr: '60' });
  const u = notes.parseLegacyVitals('VITALS — BP right arm 120/80; BP left arm unable to obtain (fistula)');
  assert.strictEqual(u.bpLeftUnable, 'yes');
  assert.strictEqual(u.bpLeftUnableReason, 'fistula');
  assert.deepStrictEqual(notes.parseLegacyVitals('VITALS — BP right arm —/—; BP left arm 118/70'), { bpLeftSys: '118', bpLeftDia: '70' });
  // Round trip: what signing writes reads back the same.
  const hp = { bpRightSys: '130', bpRightDia: '80', bpLeftUnable: 'yes', bpLeftUnableReason: 'pacemaker side' };
  const back = notes.parseLegacyVitals(`VITALS — ${notes.buildVitalsRow({ vitals: hp }).note}`);
  assert.deepStrictEqual(back, hp);
});

test('an older note\'s vitals already in OpenEMR are not listed again as a draft', () => {
  const v = { bpRightSys: '135', bpRightDia: '76', bpLeftSys: 'n', bpLeftDia: 'a/n/a', hr: '60' };
  const rec = draftRecord({ note: { kind: 'hp', visitDate: '2026-09-24', vitals: v }, legacyVitals: { ...v } });
  assert.strictEqual(notes.draftVitalsRows(rec).length, 0);
  const changed = draftRecord({ note: { kind: 'hp', visitDate: '2026-09-24', vitals: { ...v, hr: '88' } }, legacyVitals: { ...v } });
  assert.ok(notes.draftVitalsRows(changed).length > 0, 'a changed reading shows as a draft until signed');
});

test('ticking "Unable to take" on an arm OpenEMR never had a number for is not a new reading', () => {
  const legacy = { bpRightSys: '135', bpRightDia: '76', bpLeftSys: 'n', bpLeftDia: 'a/n/a', hr: '60' };
  const now = { bpRightSys: '135', bpRightDia: '76', bpLeftUnable: 'yes', bpLeftUnableReason: 'fistula', hr: '60' };
  assert.strictEqual(notes.vitalsNeedRow({ note: { vitals: now }, legacyVitals: legacy }), false);
  assert.strictEqual(notes.draftVitalsRows(draftRecord({ note: { kind: 'hp', vitals: now }, legacyVitals: legacy })).length, 0);
  assert.strictEqual(notes.vitalsNeedRow({ note: { vitals: { ...now, bpRightSys: '140' } }, legacyVitals: legacy }), true);
  for (const k of ['pulse', 'temperature', 'respiration', 'oxygen_saturation', 'weight', 'height']) {
    const key = { pulse: 'hr', temperature: 'temp', respiration: 'rr', oxygen_saturation: 'spo2', weight: 'weight', height: 'height' }[k];
    assert.strictEqual(notes.vitalsNeedRow({ note: { vitals: { ...now, [key]: '99' } }, legacyVitals: legacy }), true, `${k} change needs a row`);
  }
});

test('OpenEMR vitals rows with no reading are dropped; real readings, including two-part BP, are kept', () => {
  const repo = require('../clinicalRepository');
  const code = (t) => ({ text: t });
  const rows = [
    { id: 'panel', code: code('Vital signs panel') },
    { id: 'loc', code: code('Temperature Location') },
    { id: 'o2x', code: code('oxygen_saturation'), component: [{ code: code('Inhaled oxygen flow rate'), valueQuantity: {} }, { code: code('SpO2 concentration'), valueQuantity: { value: null } }] },
    { id: 'hr', code: code('Heart rate'), valueQuantity: { value: 60, unit: '/min' } },
    { id: 'zero', code: code('Pain'), valueQuantity: { value: 0 } },
    { id: 'bp', code: code('Blood pressure'), component: [{ code: code('Systolic'), valueQuantity: { value: 135 } }, { code: code('Diastolic'), valueQuantity: { value: 76 } }] }
  ];
  assert.deepStrictEqual(repo.summarizeVitalObservations(rows).map(r => r.id), ['hr', 'zero', 'bp']);
  const src = stripComments(SERVER);
  assert.match(src, /rows: clinicalRepo\.summarizeVitalObservations\(vitals\.value\) \}/);
  assert.match(src, /\{ ok: true, rows: clinicalRepo\.summarizeVitalObservations\(vitals\.value\) \}/);
});

test('the chart and My Day both read draft vitals, and signing checks the older note\'s readings', () => {
  const src = stripComments(SERVER);
  // (Read raw: the crude comment stripper swallows this stretch of server.js
  // through a "/*" inside a string earlier on.)
  assert.match(SERVER, /\n\s+draftVitals: await draftVitalsFor\(client\.id\)/);
  assert.match(src, /const drafts = await draftVitalsFor\(client\.id\);/);
  assert.match(src, /record\.legacyVitals && !clinicalNotes\.vitalsNeedRow\(record\)/);
  assert.match(src, /if \(lv && Object\.keys\(lv\)\.length\) record\.legacyVitals = lv;/);
});

test('the page labels draft vitals and never decides for itself which ones are drafts', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
  assert.match(page, /chart\.draftVitals/);
  assert.match(page, /k\.lastVitals\.draft && <DraftVitalsChip \/>/);
  assert.match(page, /Draft — not yet in OpenEMR/);
});

// ---- Signing rules that moved from save to sign --------------------------

test('an H&P can be SAVED without both arms but not SIGNED without them', () => {
  const s = notes.sanitizeNote({ kind: 'hp', chiefConcern: 'Fall', vitals: { bpRightSys: '118', bpRightDia: '70' } });
  assert.ok(!s.error, 'saving a half-finished H&P is allowed');
  const r = notes.checkNoteForSigning(s.note);
  assert.strictEqual(r.code, 'HP_BP_BOTH_ARMS');
  const both = notes.checkNoteForSigning({ ...s.note, vitals: { ...s.note.vitals, bpLeftSys: '112', bpLeftDia: '68' } });
  assert.strictEqual(both.ok, true);
});

test('the visit picked at the top of the note survives sanitizing', () => {
  const s = notes.sanitizeNote({ kind: 'hp', chiefConcern: 'Fall', visit: { appointmentType: 'pc_new_patient', modality: 'telehealth', location: 'home', extra: 'x' } });
  assert.deepStrictEqual(s.note.visit, { appointmentType: 'pc_new_patient', modality: 'telehealth', location: 'home' });
});

// ---- The signature block ---------------------------------------------------

const AUTHOR_ATT = { signedAt: '2026-09-27T15:00:00Z', signedBy: RN, signedByClinicalRole: 'rn', coSignStatus: 'pending' };

test('an author signature is marked as such and says it is awaiting the clinician addendum', () => {
  const summary = notes.buildSignatureSummary({ attestation: AUTHOR_ATT, record: { coSignStatus: 'pending' } });
  const text = notes.signatureBlockLines(summary).join('\n');
  assert.match(text, /ELECTRONICALLY SIGNED/);
  assert.match(text, /Signed by Ruth Nolan, RN — AUTHOR \(not a billing signature\)/);
  assert.match(text, /AWAITING CLINICIAN ADDENDUM/);
});

test('after the addendum the block names both people and every co-signer', () => {
  const record = {
    coSignStatus: 'cleared', coSignedBy: FNP, coSignedAt: '2026-09-27T16:00:00Z',
    coSignatures: [{ ...LMSW, at: '2026-09-27T17:00:00Z' }, { name: 'Lena Cole', licenseLevel: 'LCSW', at: '2026-09-27T17:30:00Z' }]
  };
  const text = notes.signatureBlockLines(notes.buildSignatureSummary({ attestation: { ...AUTHOR_ATT, coSignStatus: 'cleared' }, record })).join('\n');
  assert.match(text, /Signed by Ruth Nolan, RN — AUTHOR/);
  assert.match(text, /Clinician addendum and billing signature: Bethel Godwins, FNP \(NPI 1234567893\)/);
  assert.match(text, /Co-signed by Mara Shaw, LMSW/);
  assert.match(text, /Co-signed by Lena Cole, LCSW/);
  assert.doesNotMatch(text, /AWAITING/);
});

test('a provider who signs directly is the billing signature, not an author', () => {
  const summary = notes.buildSignatureSummary({ attestation: { signedAt: '2026-09-27T15:00:00Z', signedBy: FNP, signedByClinicalRole: 'provider' }, record: { coSignStatus: 'not_required' } });
  assert.strictEqual(summary.signer.capacity, 'billing');
  assert.doesNotMatch(notes.signatureBlockLines(summary).join('\n'), /AUTHOR/);
});

// ---- The OpenEMR narrative -------------------------------------------------

test('the OpenEMR narrative keeps structure, drops formatting markers, and ends with history then signature', () => {
  const note = { kind: 'followup', chiefConcern: '**Fall** at home', subjective: '## History\n- dizzy for _two days_', assessment: 'Orthostatic', plan: '1. Hold diuretic', sections: {}, vitals: {}, hp: {} };
  const out = notes.composeNarrative({
    note, revisions: [rev(1, RN, '2026-09-27T13:00:00Z')],
    signature: notes.buildSignatureSummary({ attestation: AUTHOR_ATT, record: { coSignStatus: 'pending' } })
  });
  const all = Object.values(out).join('\n');
  assert.match(out.subjective, /Chief concern: Fall at home/);
  assert.match(out.subjective, /HISTORY/);
  assert.match(out.subjective, /• dizzy for two days/);
  assert.doesNotMatch(all, /\*\*|__|_two/);
  const hist = out.plan.indexOf('NOTE HISTORY');
  const sig = out.plan.indexOf('ELECTRONICALLY SIGNED');
  assert.ok(hist > 0 && sig > hist, 'the signature is the last thing in the note');
});

test('a discarded draft says so in words and carries no clinical content', () => {
  const out = notes.composeNarrative({ note: { assessment: 'something clinical' }, voided: { by: RN, at: '2026-09-27T13:00:00Z', reason: 'Wrong patient' } });
  assert.match(out.subjective, /ENTERED IN ERROR — encounter deleted by Ruth Nolan, RN — .* — Wrong patient/);
  assert.doesNotMatch(Object.values(out).join('\n'), /something clinical/);
});

test('signing a legacy note appends the signature once, replacing any earlier block', () => {
  const summary = notes.buildSignatureSummary({ attestation: { signedAt: '2026-09-27T15:00:00Z', signedBy: FNP }, record: {} });
  const once = notes.appendSignatureToLegacyPlan('Hold diuretic', summary);
  const twice = notes.appendSignatureToLegacyPlan(once, summary);
  assert.strictEqual((twice.match(/ELECTRONICALLY SIGNED/g) || []).length, 1);
  assert.match(twice, /^Hold diuretic/);
});

// ---- The signed-note PDF --------------------------------------------------

const pdfText = async (buffer) => {
  const doc = await PDFDocument.load(buffer);
  return (await packetImport.extractRuns(doc)).map(r => r.text).join(' ');
};

test('the signed-note PDF carries the note, the signer and every co-signer', async () => {
  const note = { kind: 'followup', chiefConcern: '**Fall** at home', assessment: 'Orthostatic hypotension', plan: '1. Hold diuretic', sections: {}, vitals: {}, hp: {} };
  const record = { coSignStatus: 'cleared', coSignedBy: FNP, coSignedAt: '2026-09-27T16:00:00Z', coSignatures: [{ ...LMSW, at: '2026-09-27T17:00:00Z' }] };
  const buf = await pdf.generateSignedNotePDF({
    patientName: 'Test Patient', dob: '1948-03-11', visitDate: '2026-09-27', visitLabel: 'Follow-up', encounterId: '101',
    items: notes.noteReadingOrder(note),
    signature: notes.buildSignatureSummary({ attestation: { ...AUTHOR_ATT, coSignStatus: 'cleared' }, record }),
    person: (p) => `${p.name}${p.licenseLevel ? `, ${p.licenseLevel}` : ''}`,
    history: [rev(1, RN, '2026-09-27T13:00:00Z')], addenda: [], voided: null
  });
  assert.strictEqual(buf.slice(0, 5).toString(), '%PDF-');
  const text = (await pdfText(buf)).replace(/\s+/g, ' ');
  assert.match(text, /Orthostatic hypotension/);
  assert.match(text, /ELECTRONICALLY SIGNED/);
  assert.match(text, /Ruth Nolan, RN/);
  assert.match(text, /Bethel Godwins, FNP/);
  assert.match(text, /Mara Shaw, LMSW/);
  assert.doesNotMatch(text, /\*\*Fall/, 'formatting markers never print');
  // The header: the title reads "Clinical Note" and the practice's logo, not a
  // typed company name, sits in the bar.
  assert.match(text, /Clinical Note/);
  assert.doesNotMatch(text, /Godwins Family Care LLC/);
  assert.ok(buf.toString('latin1').includes('/Subtype /Image'), 'the logo image is embedded');
});

test('the PDF signature block is drawn in bold', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'pdf-generator.js'), 'utf8');
  const at = src.indexOf('async function generateSignedNotePDF');
  const body = src.slice(at, src.indexOf('\nasync function', at + 10) > 0 ? src.indexOf('\nasync function', at + 10) : undefined);
  const block = body.slice(body.indexOf("'ELECTRONICALLY SIGNED'") - 200);
  assert.match(block, /font\('Helvetica-Bold'\)[^\n]*\.text\('ELECTRONICALLY SIGNED'/);
  assert.match(block, /for \(const l of lines\)[\s\S]{0,200}font\('Helvetica-Bold'\)/, 'every signature line is bold');
});

// ---- One note, in the visit type's order (owner report, 2026-09-28) ------
// The template sections used to sit in a separate "Visit sections" card in the
// middle of the note, so the page read as two notes. The layout helper is
// lifted out of the page and RUN.
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
const layoutSrc = (() => {
  const a = PAGE.indexOf('const FIXED_BLOCK_FOR_SECTION = ');
  const b = PAGE.indexOf('// One section\'s own box');
  assert.ok(a > 0 && b > a, 'the layout helper moved — re-anchor this slice');
  return PAGE.slice(a, b);
})();
const layout = new Function('NF', `${layoutSrc}; return { FIXED_BLOCK_FOR_SECTION, SECTIONS_COVERED_BY_CARDS, noteLayout };`)(require('../public/note-format.js'));
const apptTypes = require('../appointmentTypes');
const newPatientSections = apptTypes.sectionsFor('pc_new_patient', 'in_person')
  .map(s => ({ key: s.key, label: s.label || apptTypes.SECTIONS[s.key], required: s.required === true, ownField: notes.sectionHasOwnField(s.key) }));
const HP_FIXED = ['chiefConcern', 'subjective', 'vitals', 'exam', 'assessment', 'plan'];

test('the page maps exactly the sections the server says a fixed field answers', () => {
  assert.deepStrictEqual(Object.keys(layout.FIXED_BLOCK_FOR_SECTION).sort(), Object.keys(notes.FIELD_FOR_SECTION).sort());
});

test('a New Patient note lays out every section once, in the template\'s order', () => {
  const items = layout.noteLayout({ sections: newPatientSections, fixedBlocks: HP_FIXED, extraBlocks: ['skinWound', 'pain', 'hazards', 'triage'], extraLabel: 'Home visit assessment', stored: {} });
  const order = items.filter(i => i.kind !== 'heading').map(i => (i.kind === 'fixed' ? `fixed:${i.block}` : `${i.kind}:${i.section.key}`));
  // Advance care planning joined the New Patient note before follow-up
  // (owner, 2026-12-05).
  assert.deepStrictEqual(order.slice(0, 17), [
    'fixed:chiefConcern', 'fixed:subjective', 'section:pmhSurgical', 'section:familyHistory', 'section:socialHistory',
    'section:medReconciliation', 'section:allergies', 'section:ros', 'fixed:vitals', 'fixed:exam', 'fixed:assessment',
    'fixed:plan', 'pointer:ordersRxReferrals', 'section:careManagementEligibility', 'section:advanceCarePlanning',
    'section:followUp', 'section:mdmOrTime'
  ]);
  assert.deepStrictEqual(order.slice(17), ['fixed:skinWound', 'fixed:pain', 'fixed:hazards', 'fixed:triage']);
  assert.strictEqual(new Set(order).size, order.length, 'nothing appears twice');
  // A section a fixed field answers never also gets its own box.
  assert.ok(!items.some(i => i.kind === 'section' && notes.FIELD_FOR_SECTION[i.section.key]));
});

test('orders and prescriptions are the interactive cards, not a second free-text box', () => {
  const items = layout.noteLayout({ sections: newPatientSections, fixedBlocks: HP_FIXED, stored: {} });
  const orders = items.find(i => i.section && i.section.key === 'ordersRxReferrals');
  assert.strictEqual(orders.kind, 'pointer');
  assert.match(orders.card, /Orders and Prescriptions cards/);
  // An orders section is never REQUIRED, so a pointer can never block signing.
  for (const t of apptTypes.APPOINTMENT_TYPES) for (const m of ['in_person', 'telehealth']) {
    for (const s of apptTypes.sectionsFor(t.key, m)) {
      if (layout.SECTIONS_COVERED_BY_CARDS[s.key]) assert.notStrictEqual(s.required, true, `${t.key} requires ${s.key}`);
    }
  }
});

test('nothing already typed is hidden: an old orders note and a section from another visit type still show', () => {
  const stored = { ordersRxReferrals: 'Ordered CMP by phone', treatmentPlan: 'From when this was a BH visit' };
  const items = layout.noteLayout({ sections: newPatientSections, fixedBlocks: HP_FIXED, stored, labelFor: k => k });
  assert.strictEqual(items.find(i => i.section && i.section.key === 'ordersRxReferrals').kind, 'section', 'typed text keeps its box');
  const orphan = items.find(i => i.section && i.section.key === 'treatmentPlan');
  assert.ok(orphan && orphan.kind === 'section', 'a section this visit type no longer lists still shows');
  assert.ok(items.some(i => i.kind === 'heading' && /earlier visit type/.test(i.label)));
});

test('with no visit type chosen, the note still shows every field in the usual order', () => {
  const items = layout.noteLayout({ sections: [], fixedBlocks: HP_FIXED, extraBlocks: ['triage'], extraLabel: 'Home visit assessment', stored: {} });
  assert.deepStrictEqual(items.filter(i => i.kind === 'fixed').map(i => i.block), [...HP_FIXED, 'triage']);
});

test('the separate "Visit sections" card is gone from both note editors', () => {
  assert.ok(!/<h2>Visit sections<\/h2>/.test(PAGE));
  assert.ok(!PAGE.includes('<TemplateSections'));
  assert.strictEqual((PAGE.match(/\{noteLayout\(\{/g) || []).length, 2, 'the H&P and the follow-up note both use the one layout');
});

test('a prescription counts toward "Orders / Rx / Referrals" on the server', () => {
  assert.match(SERVER, /ordersRxReferrals: \(ctx\.orders \|\| \[\]\)\.length > 0 \|\| \(ctx\.prescriptions \|\| \[\]\)\.length > 0/);
});

// ---- An arm that can't be used for a BP (owner, 2026-09-28) --------------

const hpWith = (vitals) => notes.sanitizeNote({ kind: 'hp', chiefConcern: 'Visit', vitals }).note;

test('an H&P signs with one arm marked unable to take, with its reason', () => {
  const n = hpWith({ bpRightSys: '135', bpRightDia: '76', bpLeftUnable: 'yes', bpLeftUnableReason: 'Pacemaker side' });
  assert.deepStrictEqual(notes.checkNoteForSigning(n), { ok: true });
  assert.match(notes.vitalsLine(n), /BP right arm 135\/76; BP left arm unable to obtain \(Pacemaker side\)/);
  const row = notes.buildVitalsRow(n);
  assert.strictEqual(row.bps, '135'); assert.strictEqual(row.bpd, '76');
  assert.match(row.note, /left arm unable to obtain \(Pacemaker side\)/);
  assert.match(notes.draftVitalsRows({ encounterUuid: 'e', noteStatus: 'draft', note: n })[0].value, /left unable to obtain/);
});

test('"unable to take" without a reason, or a blank arm, still refuses signing', () => {
  const noReason = notes.checkNoteForSigning(hpWith({ bpRightSys: '135', bpLeftUnable: 'yes' }));
  assert.strictEqual(noReason.code, 'HP_BP_BOTH_ARMS'); assert.match(noReason.error, /without a reason/);
  const blank = notes.checkNoteForSigning(hpWith({ bpRightSys: '135' }));
  assert.strictEqual(blank.code, 'HP_BP_BOTH_ARMS'); assert.match(blank.error, /Unable to take/);
});

test('the reason is kept at full length, the readings stay short', () => {
  const long = 'Right-sided AV fistula for dialysis — do not cuff this arm per nephrology';
  const n = hpWith({ bpLeftSys: '130', bpRightUnable: 'yes', bpRightUnableReason: long, hr: '12345678901234567890' });
  assert.strictEqual(n.vitals.bpRightUnableReason, long);
  assert.strictEqual(n.vitals.hr.length, 16);
});

test('two section names for one field show that field once', () => {
  const secs = [
    { key: 'hpi', label: 'HPI', ownField: false },
    { key: 'intervalHistory', label: 'Interval History', ownField: false },
    { key: 'vitals', label: 'Vitals', ownField: false },
    { key: 'awvVitals', label: 'Vitals (AWV)', ownField: false }
  ];
  const items = layout.noteLayout({ sections: secs, fixedBlocks: HP_FIXED, stored: {} });
  assert.strictEqual(items.filter(i => i.kind === 'fixed' && i.block === 'subjective').length, 1);
  assert.strictEqual(items.filter(i => i.kind === 'fixed' && i.block === 'vitals').length, 1);
});

// ---- Deleting a mistaken encounter (owner, 2026-09-28) --------------------

test('an unsigned encounter with nothing hanging off it can be deleted', () => {
  assert.deepStrictEqual(notes.checkEncounterDeletable({ record: { noteStatus: 'draft' }, closed: false, orders: [], prescriptions: [] }), { ok: true });
});

test('a signed note cannot be deleted — it is corrected by addendum', () => {
  const r = notes.checkEncounterDeletable({ record: { noteStatus: 'signed' }, closed: true, orders: [], prescriptions: [] });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.code, 'ENCOUNTER_CLOSED'); assert.match(r.error, /addendum/);
});

test('an encounter with a live order or any prescription is not deleted, and each is named', () => {
  const r = notes.checkEncounterDeletable({ record: { noteStatus: 'draft' }, closed: false,
    orders: [{ tests: ['CMP'], status: 'sent' }, { tests: ['CBC'], status: 'cancelled' }],
    prescriptions: [{ drug: 'Lisinopril 10 mg' }] });
  assert.strictEqual(r.code, 'ENCOUNTER_HAS_ORDERS');
  assert.deepStrictEqual(r.blockers, ['order "CMP" (sent)', 'prescription "Lisinopril 10 mg"']);
  assert.match(r.error, /Cancel the order/); assert.match(r.error, /prescription cannot be deleted/);
  // A cancelled order alone does not block.
  assert.strictEqual(notes.checkEncounterDeletable({ record: { noteStatus: 'draft' }, closed: false, orders: [{ tests: ['CBC'], status: 'cancelled' }], prescriptions: [] }).ok, true);
});

test('a deleted encounter cannot be deleted twice', () => {
  assert.strictEqual(notes.checkEncounterDeletable({ record: { noteStatus: 'voided' }, closed: false }).code, 'ENCOUNTER_ALREADY_DELETED');
});

test('the delete route checks first, needs a reason, releases the appointment and the initial-visit stamp', () => {
  const src = stripComments(SERVER);
  const route = src.slice(src.indexOf("app.post('/api/clinical/patients/:clientId/encounters/:euuid/note/void'"));
  const body = route.slice(0, route.indexOf('\napp.'));
  assert.ok(body.indexOf('checkEncounterDeletable(') < body.indexOf('saveBillingRecord('), 'the check runs before anything is written');
  assert.match(body, /NOTE_VOID_REASON_REQUIRED/);
  assert.match(body, /db\.set\('appointment_encounters'/);
  assert.match(body, /delete ctx\.users\[ctx\.idx\]\.clinicalInitialVisit/);
});

test('every list of encounters leaves the deleted ones out', () => {
  assert.match(SERVER, /\? withoutDeleted\(encounters\.value\.map\(clinicalRepo\.summarizeEncounter\), deletedEnc\)/, 'chart banner: last visit');
  assert.match(SERVER, /rows: withoutDeleted\(t\.rows, deletedEnc\)/, 'chart encounters section');
  assert.match(SERVER, /const encRows = encounters\.status === 'fulfilled' \? withoutDeleted\(/, 'pre-visit packet: last visit');
  assert.match(SERVER, /encounters = withoutDeleted\(encRes\.value\.map\(clinicalRepo\.summarizeEncounter\), await deletedEncounterIds\(client\.id\)\)/, 'timeline');
  // Portal P1: the patient portal reads PUBLISHED visits only, and a deleted
  // (voided) encounter never publishes.
  assert.match(SERVER, /if \(rec\.noteStatus === clinicalNotes\.NOTE_STATUS\.VOIDED\) return \{ published: false, skipped: 'VOIDED' \}/, 'the patient portal never shows a deleted visit');
  assert.match(SERVER, /encounters: includeDeleted \? list : list\.filter\(e => e\.noteStatus !== 'voided'\)/);
});
