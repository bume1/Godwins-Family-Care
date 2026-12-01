'use strict';
// 2026-11-30 — the prescription → iPrescribe → med list loop.
//
// The app records a prescription; the iPrescribe licence holder sends it in
// iPrescribe and taps Sent. Only then does it reach OpenEMR, the medication
// list and the patient. These tests pin the rules that decide who may enter,
// who may mark, and what Sent changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const rx = require('../rxTransmission');
const controlled = require('../controlledSubstances');
const clinicalRoles = require('../clinicalRoles');
const clinicalRepo = require('../clinicalRepository');
const patientPublish = require('../patientPublish');
const inbox = require('../clinicalInbox');

const ROOT = path.join(__dirname, '..');
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const SERVER = strip(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8'));
const CLINICAL = fs.readFileSync(path.join(ROOT, 'public/clinical.html'), 'utf8');

const bethel = { id: 'u-bethel', name: 'Bethel Godwins', role: 'user', clinicalRole: 'provider', prescriberCredential: 'NP', protocolNumber: '341150' };
const np2 = { id: 'u-np2', name: 'Second NP', role: 'user', clinicalRole: 'provider', prescriberCredential: 'NP', protocolNumber: 'X' };
const nurse = { id: 'u-rn', name: 'Rita Nurse', role: 'user', clinicalRole: 'rn' };

// ---- normalizeRxDetails --------------------------------------------------------
test('details: substitution defaults to allowed; only an explicit false blocks it', () => {
  assert.equal(rx.normalizeRxDetails({}).details.substitutionAllowed, true);
  assert.equal(rx.normalizeRxDetails({ substitutionAllowed: false }).details.substitutionAllowed, false);
  assert.equal(rx.normalizeRxDetails({ substitutionAllowed: 'false' }).details.substitutionAllowed, false);
  assert.equal(rx.normalizeRxDetails({ substitutionAllowed: 0 }).details.substitutionAllowed, true);
});

test('details: form and unit come from the served lists, not free text', () => {
  assert.equal(rx.normalizeRxDetails({ dosageForm: 'tablet', quantityUnit: 'tablet' }).details.dosageForm, 'tablet');
  assert.equal(rx.normalizeRxDetails({ dosageForm: 'pill' }).code, 'RX_BAD_FORM');
  assert.equal(rx.normalizeRxDetails({ quantityUnit: 'handful' }).code, 'RX_BAD_UNIT');
});

test('details: days supply is a whole number 1–365; blank is null, never 0', () => {
  assert.equal(rx.normalizeRxDetails({ daysSupply: '' }).details.daysSupply, null);
  assert.equal(rx.normalizeRxDetails({ daysSupply: '30' }).details.daysSupply, 30);
  for (const bad of [0, -1, 1.5, 366, 'abc']) assert.equal(rx.normalizeRxDetails({ daysSupply: bad }).code, 'RX_BAD_DAYS_SUPPLY', String(bad));
});

test('details: the pharmacist note is capped at the iPrescribe limit, refused rather than cut', () => {
  assert.equal(rx.normalizeRxDetails({ pharmacistNote: 'x'.repeat(rx.PHARMACIST_NOTE_MAX) }).details.pharmacistNote.length, rx.PHARMACIST_NOTE_MAX);
  assert.equal(rx.normalizeRxDetails({ pharmacistNote: 'x'.repeat(rx.PHARMACIST_NOTE_MAX + 1) }).code, 'RX_NOTE_TOO_LONG');
});

test('details: pharmacy phone and fax must be real 10-digit numbers; an empty pharmacy is null', () => {
  assert.equal(rx.normalizeRxDetails({ pharmacy: {} }).details.pharmacy, null);
  const ok = rx.normalizeRxDetails({ pharmacy: { name: 'CVS', phone: '1 (404) 555-1212', fax: '404.555.1313' } }).details.pharmacy;
  assert.deepEqual([ok.phone, ok.fax], ['4045551212', '4045551313']);
  assert.equal(rx.normalizeRxDetails({ pharmacy: { phone: '555-1212' } }).code, 'RX_BAD_PHARMACY_PHONE');
  assert.equal(rx.normalizeRxDetails({ pharmacy: { fax: '12' } }).code, 'RX_BAD_PHARMACY_FAX');
});

// ---- resolveLicenseHolder -----------------------------------------------------
test('license holder is a setting; unset, missing or inactive resolves to null', () => {
  const users = [bethel, { ...np2, accountStatus: 'inactive' }];
  assert.equal(rx.resolveLicenseHolder(users, {}), null);
  assert.equal(rx.resolveLicenseHolder(users, { iprescribeLicenseHolderId: 'u-bethel' }).id, 'u-bethel');
  assert.equal(rx.resolveLicenseHolder(users, { iprescribeLicenseHolderId: 'u-np2' }), null);
  assert.equal(rx.resolveLicenseHolder(users, { iprescribeLicenseHolderId: 'nobody' }), null);
});

test('no licence holder is named in code', () => {
  const src = strip(fs.readFileSync(path.join(ROOT, 'rxTransmission.js'), 'utf8'));
  assert.doesNotMatch(src, /bethel|godwins/i);
});

// ---- decideEntry --------------------------------------------------------------
test('entry: a nurse request is written under the licence holder', () => {
  const r = rx.decideEntry({ actor: nurse, licenseHolder: bethel, canPrescribe: false, canRequest: true, schedule: 'non_controlled' });
  assert.equal(r.mode, 'request');
  assert.equal(r.prescriberOfRecord.id, 'u-bethel');
});

test('entry: a nurse request with no licence holder is refused, not left waiting', () => {
  assert.equal(rx.decideEntry({ actor: nurse, licenseHolder: null, canPrescribe: false, canRequest: true, schedule: 'non_controlled' }).code, 'RX_NO_LICENSE_HOLDER');
});

test('entry: a nurse cannot request a controlled substance, at any schedule', () => {
  for (const s of ['CII', 'CIII', 'CIV', 'CV']) {
    assert.equal(rx.decideEntry({ actor: nurse, licenseHolder: bethel, canPrescribe: false, canRequest: true, schedule: s }).code, 'RX_REQUEST_CONTROLLED', s);
  }
});

test('entry: someone with neither capability is refused', () => {
  assert.equal(rx.decideEntry({ actor: { id: 'x' }, licenseHolder: bethel, canPrescribe: false, canRequest: false, schedule: 'non_controlled' }).code, 'RX_NOT_PERMITTED');
});

test('entry: another prescriber writes non-controlled under the holder, but not controlled', () => {
  const ok = rx.decideEntry({ actor: np2, licenseHolder: bethel, canPrescribe: true, canRequest: false, schedule: 'non_controlled' });
  assert.equal(ok.prescriberOfRecord.id, 'u-bethel');
  assert.equal(ok.mode, 'prescribe');
  assert.equal(rx.decideEntry({ actor: np2, licenseHolder: bethel, canPrescribe: true, canRequest: false, schedule: 'CIV' }).code, 'RX_CONTROLLED_HOLDER_ONLY');
});

test('entry: the holder writes controlled under their own name; no holder → the actor', () => {
  assert.equal(rx.decideEntry({ actor: bethel, licenseHolder: bethel, canPrescribe: true, canRequest: false, schedule: 'CIV' }).prescriberOfRecord.id, 'u-bethel');
  assert.equal(rx.decideEntry({ actor: np2, licenseHolder: null, canPrescribe: true, canRequest: false, schedule: 'CIV' }).prescriberOfRecord.id, 'u-np2');
});

// ---- applyTransmission --------------------------------------------------------
const pending = () => ({ id: 'rx1', transmission: 'pending', prescriber: { id: 'u-bethel', name: 'Bethel Godwins' }, kind: 'new', drug: 'Lisinopril' });

test('transmission: only the prescriber of record marks it', () => {
  assert.equal(rx.applyTransmission({ rx: pending(), status: 'sent', actor: nurse }).code, 'RX_NOT_PRESCRIBER');
  assert.equal(rx.applyTransmission({ rx: pending(), status: 'sent', actor: np2 }).code, 'RX_NOT_PRESCRIBER');
  const r = rx.applyTransmission({ rx: pending(), status: 'sent', actor: bethel, at: '2026-11-30T15:00:00Z' }).rx;
  assert.equal(r.transmission, 'sent');
  assert.equal(r.sentAt, '2026-11-30T15:00:00Z');
  assert.equal(r.sentBy.id, 'u-bethel');
  assert.equal(r.transmissionHistory.length, 1);
});

test('transmission: both answers are final; a legacy row cannot be marked', () => {
  const sent = rx.applyTransmission({ rx: pending(), status: 'sent', actor: bethel }).rx;
  assert.equal(rx.applyTransmission({ rx: sent, status: 'not_sent', reason: 'duplicate', actor: bethel }).code, 'RX_NOT_PENDING');
  assert.equal(rx.applyTransmission({ rx: { ...pending(), transmission: 'none' }, status: 'sent', actor: bethel }).code, 'RX_NOT_PENDING');
});

test('transmission: not sent needs a listed reason, and "other" needs words', () => {
  assert.equal(rx.applyTransmission({ rx: pending(), status: 'not_sent', actor: bethel }).code, 'RX_NOT_SENT_REASON');
  assert.equal(rx.applyTransmission({ rx: pending(), status: 'not_sent', reason: 'whim', actor: bethel }).code, 'RX_NOT_SENT_REASON');
  assert.equal(rx.applyTransmission({ rx: pending(), status: 'not_sent', reason: 'other', note: '  ', actor: bethel }).code, 'RX_NOT_SENT_NOTE');
  const r = rx.applyTransmission({ rx: pending(), status: 'not_sent', reason: 'duplicate', actor: bethel }).rx;
  assert.equal(r.transmission, 'not_sent');
  assert.equal(r.notSentReason, 'duplicate');
  assert.equal(rx.applyTransmission({ rx: pending(), status: 'maybe', actor: bethel }).code, 'RX_BAD_TRANSMISSION');
});

// ---- medsAfterSend ------------------------------------------------------------
test('med list: a new prescription adds the medicine once, matched by name', () => {
  const { medications, change } = rx.medsAfterSend({ medications: [], rx: { id: 'rx1', kind: 'new', drug: 'Lisinopril', strength: '10 mg', dose: '1 tab', frequency: 'daily', prescriber: { name: 'B' } }, at: 't' });
  assert.equal(medications.length, 1);
  assert.equal(change.action, 'started');
  assert.equal(medications[0].fromPrescriptionId, 'rx1');
  const again = rx.medsAfterSend({ medications, rx: { id: 'rx2', kind: 'new', drug: 'lisinopril', strength: '10 mg', dose: '1 tab', frequency: 'daily' }, at: 't2' });
  assert.equal(again.medications.length, 1, 'same name updates the row, never doubles it');
  assert.equal(again.change, null, 'nothing changed, so no change row');
});

test('med list: a change records the previous dose; a refill leaves the list alone', () => {
  const start = [{ name: 'Metformin', dose: '500 mg', frequency: 'BID', emrPrescriptionId: 'e9' }];
  const ch = rx.medsAfterSend({ medications: start, rx: { id: 'rx3', kind: 'change', drug: 'Metformin', dose: '1000 mg', frequency: 'BID' }, at: 't' });
  assert.equal(ch.change.action, 'changed');
  assert.equal(ch.change.previous.dose, '500 mg');
  assert.equal(ch.medications[0].emrPrescriptionId, 'e9', 'the OpenEMR link survives');
  assert.equal(start[0].dose, '500 mg', 'the input is not mutated');
  const rf = rx.medsAfterSend({ medications: start, rx: { id: 'rx4', kind: 'refill', drug: 'Metformin', dose: '9 mg' }, at: 't' });
  assert.equal(rf.change, null);
  assert.equal(rf.medications[0].dose, '500 mg');
});

// ---- copyFields ---------------------------------------------------------------
test('copy panel: allergies first, then pharmacy, then the drug, in one fixed order', () => {
  const f = rx.copyFields({ drug: 'Lisinopril', strength: '10 mg', dosageForm: 'tablet', dose: '1 tab', route: 'oral', frequency: 'daily', quantity: 30, quantityUnit: 'tablet', refills: 2, substitutionAllowed: false, pharmacy: { name: 'CVS', phone: '4045551212' } }, { allergies: 'PCN' });
  assert.deepEqual(f.map(x => x.key), ['patientAllergies', 'pharmacy', 'drug', 'sig', 'quantity', 'daysSupply', 'refills', 'substitution', 'pharmacistNote']);
  assert.equal(f[0].value, 'PCN');
  assert.match(f[1].value, /\(404\) 555-1212/);
  assert.equal(f[2].value, 'Lisinopril 10 mg tablet');
  assert.match(f[7].value, /Dispense as written/);
});

test('copy panel: missing allergies say so rather than reading as none', () => {
  assert.equal(rx.copyFields({})[0].value, 'None recorded in the app');
});

// ---- buildPrescription --------------------------------------------------------
test('a built prescription starts pending, names the prescriber of record and who entered it', () => {
  const r = clinicalRepo.buildPrescription({ id: 'rx9', clientId: 'c1', puuid: 'p', encounterUuid: 'e', at: '2026-11-30T10:00:00Z',
    input: { kind: 'new', drug: 'Lisinopril', dose: '10 mg', route: 'oral', frequency: 'daily', quantity: 30, refills: 0, schedule: 'non_controlled', authority: { schedule: 'non_controlled', prescriberCredential: 'NP' } },
    actor: nurse, prescriberOfRecord: bethel, mode: 'request' });
  assert.ok(!r.error, r.error);
  const row = r.prescription || r;
  assert.equal(row.transmission, 'pending');
  assert.equal(row.prescriber.id, 'u-bethel');
  assert.equal(row.enteredBy.id, 'u-rn');
});

test('a new prescription needs a visit; a refill does not', () => {
  const base = { id: 'rx', clientId: 'c1', puuid: 'p', at: 't', actor: bethel, prescriberOfRecord: bethel, mode: 'prescribe' };
  const input = { drug: 'Lisinopril', dose: '10 mg', route: 'oral', frequency: 'daily', quantity: 30, refills: 0, schedule: 'non_controlled', authority: { schedule: 'non_controlled', prescriberCredential: 'NP' } };
  assert.equal(clinicalRepo.buildPrescription({ ...base, encounterUuid: null, input: { ...input, kind: 'new' } }).code, 'RX_NEW_NEEDS_VISIT');
  const rf = clinicalRepo.buildPrescription({ ...base, encounterUuid: null, input: { ...input, kind: 'refill' } });
  assert.ok(!rf.error, rf.error);
});

// ---- the protocol gate -------------------------------------------------------
test('an NP or PA with no protocol number on file cannot prescribe; an MD needs none', () => {
  assert.deepEqual([...controlled.PROTOCOL_REQUIRED_CREDENTIALS].sort(), ['NP', 'PA']);
  assert.equal(controlled.protocolOnFile({ protocolNumber: '  ' }), false);
  assert.equal(controlled.protocolOnFile(bethel), true);
  const r = controlled.evaluatePrescription({ user: { ...bethel, protocolNumber: '' }, schedule: 'non_controlled', drug: 'Lisinopril' });
  assert.equal(r.code, 'PROTOCOL_NOT_ON_FILE');
  const md = controlled.evaluatePrescription({ user: { id: 'm', prescriberCredential: 'MD' }, schedule: 'non_controlled', drug: 'Lisinopril' });
  assert.notEqual(md.code, 'PROTOCOL_NOT_ON_FILE');
});

// ---- roles -------------------------------------------------------------------
test('only an RN holds the request capability; nobody outside provider prescribes', () => {
  assert.equal(clinicalRoles.can(nurse, clinicalRoles.CAPABILITIES.RX_REQUEST), true);
  assert.equal(clinicalRoles.can(nurse, clinicalRoles.CAPABILITIES.PRESCRIBE), false);
  for (const role of ['lcsw', 'lmsw', 'readOnly']) {
    assert.equal(clinicalRoles.can({ clinicalRole: role }, clinicalRoles.CAPABILITIES.RX_REQUEST), false, role);
  }
});

// ---- the patient sees only what went out -------------------------------------
test('the patient never sees a pending or not-sent prescription', () => {
  const rows = [{ id: 'a', transmission: 'pending' }, { id: 'b', transmission: 'not_sent' }, { id: 'c', transmission: 'sent' }, { id: 'd', transmission: 'none' }];
  assert.deepEqual(patientPublish.sentPrescriptions(rows).map(r => r.id).sort(), ['c', 'd']);
});

// ---- the inbox ---------------------------------------------------------------
test('a pending prescription is an inbox item only its prescriber of record can act on', () => {
  const p = [{ id: 'rx1', clientId: 'c1', transmission: 'pending', kind: 'new', drug: 'Lisinopril', prescriber: { id: 'u-bethel', name: 'Bethel Godwins' }, enteredBy: { id: 'u-rn', name: 'Rita Nurse' }, entryMode: 'request', createdAt: '2026-11-30T10:00:00Z' },
    { id: 'rx2', clientId: 'c1', transmission: 'sent', kind: 'new', drug: 'X', prescriber: { id: 'u-bethel' } }];
  const forHolder = inbox.buildInbox({ viewer: bethel, prescriptions: p, clients: [{ id: 'c1', name: 'Test Patient' }] });
  const items = (forHolder.items || forHolder).filter(i => i.kind === inbox.KINDS.RX_TO_SEND);
  assert.equal(items.length, 1);
  assert.equal(items[0].actionable, true);
  const forNurse = inbox.buildInbox({ viewer: nurse, prescriptions: p, clients: [{ id: 'c1', name: 'Test Patient' }] });
  const n = (forNurse.items || forNurse).filter(i => i.kind === inbox.KINDS.RX_TO_SEND);
  assert.ok(n.every(i => !i.actionable));
});

// ---- the server wiring ---------------------------------------------------------
test('entering a prescription writes nothing to OpenEMR; marking it sent does', () => {
  const entry = SERVER.slice(SERVER.indexOf('const saveNewPrescription'), SERVER.indexOf('const saveNewPrescription') + 3000);
  assert.ok(entry.length > 100);
  assert.doesNotMatch(entry, /createPrescription\(/);
  const markAt = SERVER.indexOf("app.post('/api/clinical/prescriptions/:rxId/transmission'");
  assert.ok(markAt > 0, 'the transmission route exists');
  const mark = SERVER.slice(markAt, markAt + 6000);
  assert.match(mark, /rxTransmission\.applyTransmission\(/);
  assert.match(mark, /createPrescription\(/);
  assert.match(mark, /medsAfterSend\(/);
});

test('the page restates no credential rule: it reads the served protocol flags', () => {
  assert.doesNotMatch(CLINICAL, /PROTOCOL_REQUIRED_CREDENTIALS/);
  assert.match(CLINICAL, /protocolRequired/);
});
