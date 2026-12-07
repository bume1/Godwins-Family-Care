'use strict';

// Material the app ships with, seeded once per file (owner, 2026-11-10).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const TM = require('../onboarding/trainingMaterial');
const { findModule } = require('../onboarding/modules');

const ACTOR = { id: 'a', name: 'Admin' };

// Read from sources.js, the one place a Drive pointer is written.
const { driveViewUrl } = require('../onboarding/sources');
const ACC1 = driveViewUrl('SOP_ACC_01');
const SET1 = driveViewUrl('ADMIN_SOPS_SET1');
const SET2 = driveViewUrl('ADMIN_SOPS_SET2');
const SET4 = driveViewUrl('ADMIN_SOPS_SET4');
const PAY = 'https://drive.google.com/file/d/1pdgksZaDfczISVC6uTV20bMT0MKaHWVv/view';
const APP_UPDATES = 'https://drive.google.com/file/d/1Q8YLuHuxhZoSdYJSZw-gErD1cQmjSgSau81J44L_YDY/view';

test('existing Drive material is attached and those trainings read ready', () => {
  const { all, seeded } = TM.seedDefaults({}, '2026-11-10T00:00:00Z');
  assert.deepStrictEqual(seeded.slice().sort(), Object.keys(TM.DEFAULT_MATERIAL).sort());
  for (const id of ['TRN-001', 'TRN-002', 'TRN-010', 'TRN-011', 'TRN-012', 'TRN-013', 'TRN-014', 'TRN-501', 'TRN-502', 'TRN-503']) {
    assert.ok(seeded.includes(id), id);
  }
  for (const id of seeded) {
    const mat = TM.materialFor(findModule(id), all[id], null);
    assert.strictEqual(mat.ready, true, id);
    mat.links.forEach(l => assert.match(l.url, /^https:\/\/(docs|drive)\.google\.com\//, id));
  }
  // The app training was split into one module per SOP (owner, 2026-12-04):
  // each takes the document that teaches it.
  const urls = (id) => all[id].links.map(l => l.url);
  assert.deepStrictEqual(urls('TRN-010'), [ACC1, APP_UPDATES], 'signing in: SOP-ACC-01, then the guide to app updates');
  assert.deepStrictEqual(urls('TRN-011'), [SET1]);
  assert.deepStrictEqual(urls('TRN-012'), [SET2]);
  assert.deepStrictEqual(urls('TRN-014'), [SET4, PAY], 'hours and pay: Set 4, then the staff pay guide');
  // One source point: the training link and the onboarding pay step read the same entry.
  const { PAY_GUIDE } = require('../onboarding/sources');
  const payLinks = ['TRN-014', 'TRN-503'].map(id => all[id].links.find(l => /Setting Up Your Pay/.test(l.label)));
  payLinks.forEach(l => assert.strictEqual(l.url, PAY_GUIDE.url));
  assert.ok(!all['TRN-503'].links.some(l => /15I0r9-OCLSQIdsLQwBFb4PuR1wTJ4QKY/.test(l.url)), 'the office payroll SOP never reaches staff');
  for (const id of ['TRN-010', 'TRN-011', 'TRN-012', 'TRN-013', 'TRN-014']) {
    assert.ok(!all[id].links.some(l => /15I0r9-OCLSQIdsLQwBFb4PuR1wTJ4QKY/.test(l.url)), id);
  }
  assert.strictEqual(all['TRN-501'].links[0].kind, 'video');
  for (const id of ['TRN-010', 'TRN-011', 'TRN-012', 'TRN-013', 'TRN-014']) {
    assert.ok(['NONE', 'ATTEST'].includes(findModule(id).signoff), `${id}: staff mark the app training complete themselves`);
  }
});

test('a module that teaches one SOP opens that SOP, read from the register', () => {
  const REG = require('../onboarding/sopRegister');
  const { MODULES } = require('../onboarding/modules');
  for (const m of MODULES.filter(x => x.sop)) {
    const d = REG.DEFAULT_DOCS.find(x => (x.procedures || []).some(p => p.id === m.sop));
    assert.ok(d, `${m.id}: ${m.sop} is in the SOP register`);
    const defaults = TM.DEFAULT_MATERIAL[m.id] || [];
    assert.ok(defaults.length, `${m.id} carries material`);
    if (!d.source) assert.ok(defaults.some(x => x.url === `https://drive.google.com/file/d/${d.fileId}/view`), `${m.id} opens ${m.sop}`);
  }
});

test('the seed never overrides the office: not twice, not after removal, not over their own link', () => {
  const first = TM.seedDefaults({}, 'T1').all;
  assert.deepStrictEqual(TM.seedDefaults(first, 'T2').seeded, [], 'once only');
  const removed = TM.remove(first['TRN-010'], 'links', 'default-TRN-010-sop-set1', ACTOR, 'T3');
  assert.ok(!TM.seedDefaults(Object.assign({}, first, { 'TRN-010': removed }), 'T4').seeded.includes('TRN-010'), 'a removal stays removed');
  const own = TM.addLink(null, { label: 'Our copy of SOP-ACC-01', url: ACC1, kind: 'document' }, ACTOR, 'T0', 'x1');
  const kept = TM.seedDefaults({ 'TRN-010': own }, 'T5').all['TRN-010'];
  assert.strictEqual(kept.links.filter(l => l.url === ACC1).length, 1, 'the same document is never added twice');
  assert.strictEqual(kept.links[0].label, 'Our copy of SOP-ACC-01', 'the office label stays');
});

test('a seeded link follows a split: the stored "Set 1" label and file are replaced on read (2026-12-07)', () => {
  const stored = { links: [{ id: 'default-TRN-010-sop-set1', url: 'https://drive.google.com/file/d/1E3MZ8CTwJSL_woaV_nWhGEKk6R86EIW5/view',
    label: 'Administrative SOPs Set 1: Signing In, Onboarding and Training (SOP-ACC-01)', kind: 'document' }], files: [], defaultKeysSeeded: ['sop-set1'] };
  const mat = TM.materialFor(findModule('TRN-010'), stored, null);
  assert.strictEqual(mat.links[0].url, ACC1);
  assert.match(mat.links[0].label, /^SOP-ACC-01 · /);
  assert.ok(!/Set 1|SOP-ONB/.test(mat.links[0].label));
});

test('a deployment with the retired TRN-004 keeps its stored record, and its successors get their own material', () => {
  const OLD_SOP1 = 'https://docs.google.com/document/d/1Bs-wgsurXK3SbJt2aLFD1AtmUEqp2FPqapqM_OA0oFw/view';
  const live = { 'TRN-004': { links: [{ id: 'default-TRN-004-sop-set1', url: SET1, label: 'Set 1', kind: 'document' }, { id: 'old', url: OLD_SOP1, label: 'SOP 1', kind: 'document', removedAt: 'T0' }], files: [], defaultKeysSeeded: ['sop1', 'sop-set1'], defaultSeededAt: 'T0' } };
  const before = JSON.stringify(live);
  const { all, seeded } = TM.seedDefaults(live, 'T1');
  assert.strictEqual(JSON.stringify(live), before, 'the stored copy is not changed in place');
  assert.strictEqual(JSON.stringify(all['TRN-004']), JSON.stringify(live['TRN-004']), 'the retired record stays as it was');
  assert.ok(!seeded.includes('TRN-004'), 'nothing new is seeded onto a retired module');
  for (const id of ['TRN-010', 'TRN-011', 'TRN-012', 'TRN-014']) assert.ok(seeded.includes(id), id);
  assert.ok(!Object.values(all).some(e => (e.links || []).some(l => l.url === OLD_SOP1 && !l.removedAt)), 'the withdrawn SOP 1 never comes back');
  assert.deepStrictEqual(TM.seedDefaults(all, 'T2').seeded, [], 'once only');
});

test('one module holds several guides: the office can add a file per area of the app', () => {
  let e = TM.seedDefaults({}, 'T1').all['TRN-014'];
  e = TM.addLink(e, { label: 'App guide: Hours & Pay', url: 'https://docs.google.com/document/d/a', kind: 'document' }, ACTOR, 'T2', 'l2');
  e = TM.addLink(e, { label: 'App guide: Timesheets', url: 'https://docs.google.com/document/d/b', kind: 'document' }, ACTOR, 'T3', 'l3');
  assert.strictEqual(TM.materialFor(findModule('TRN-014'), e, null).links.length, 4);
  assert.match(findModule('TRN-014').title, /Hours and pay/);
});

test('a deployment seeded before Set 4 existed gets Set 4 added, once', () => {
  const all = TM.seedDefaults({}, 'T1').all;
  for (const id of ['TRN-014', 'TRN-503']) all[id] = Object.assign({}, all[id], { links: all[id].links.filter(l => l.url !== SET4), defaultKeysSeeded: all[id].defaultKeysSeeded.filter(k => k !== 'sop-set4') });
  const again = TM.seedDefaults(all, 'T2').all;
  for (const id of ['TRN-014', 'TRN-503']) {
    const set4 = TM.materialFor(findModule(id), again[id], null).links.filter(l => l.url === SET4);
    assert.strictEqual(set4.length, 1, id);
  }
  assert.deepStrictEqual(TM.seedDefaults(again, 'T3').seeded, [], 'once only');
});

test('the server runs the seed at boot', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(src, /\n\s+await seedDefaultTrainingMaterial\(\);/);
});
