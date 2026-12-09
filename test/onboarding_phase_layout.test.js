'use strict';

// Owner, 2026-12-09: "not satisfied with the organization of the onboarding
// phases. For example, welcome packet is in pre-screening." One phase order
// for every role; reordering and moving tasks work on a phone.

const test = require('node:test');
const assert = require('node:assert');
const T = require('../onboarding/track');
const PL = require('../onboarding/phaseLayout');

const ORDER = ['HIRE', 'SIGN', 'PAPER', 'CLEAR', 'CRED', 'ACCESS', 'TRAIN', 'LIVE', 'FIRST90'];
const RAW = { A: require('../onboarding/chapterA'), B: require('../onboarding/chapterB'), C: require('../onboarding/chapterC'), D: require('../onboarding/chapterD'),
  E: require('../onboarding/chapterE'), F: require('../onboarding/chapterF'), G: require('../onboarding/chapterG'), H: require('../onboarding/chapterH'), R1: require('../onboarding/chapterR1') };

test('every role follows the same phase order and skips what does not apply', () => {
  Object.entries(T.CHAPTERS).forEach(([id, ch]) => {
    const stages = ch.PHASES.map(p => p.stage);
    const idx = stages.map(s => ORDER.indexOf(s));
    assert.ok(idx.every(i => i >= 0), `${id}: unknown stage`);
    assert.deepStrictEqual(idx.slice().sort((a, b) => a - b), idx, `${id}: phases out of order (${stages.join(', ')})`);
    assert.deepStrictEqual(ch.PHASES.map(p => p.number), ch.PHASES.map((_, n) => n + 1), `${id}: numbered 1..n`);
  });
});

test('every task is placed exactly once, in a phase of its own checklist, and none is lost', () => {
  Object.entries(T.CHAPTERS).forEach(([id, ch]) => {
    const raw = RAW[id].ITEMS.map(i => i.id).sort();
    assert.deepStrictEqual(ch.ITEMS.map(i => i.id).sort(), raw, `${id}: same tasks as the Playbook chapter`);
    const placed = PL.LAYOUT[id].flatMap(l => l.items).filter(x => x !== 'WELCOME');
    raw.forEach(itemId => assert.ok(placed.includes(itemId), `${id}: ${itemId} has no place in the layout`));
    assert.strictEqual(new Set(placed).size, placed.length, `${id}: a task is placed twice`);
    const phaseIds = ch.PHASES.map(p => p.id);
    ch.ITEMS.forEach(it => assert.ok(phaseIds.includes(it.phase), `${id}: ${it.id} sits in ${it.phase}`));
  });
});

test('the welcome packet opens the paperwork phase, never the screening before an offer', () => {
  ['B', 'C', 'D', 'E', 'F', 'G', 'H'].forEach(id => {
    const t = T.buildTrack({ inputs: { chapter: id }, record: {}, packetRows: [] });
    const w = t.items.find(i => i.id === 'WELCOME');
    const ph = t.phases.find(p => p.id === w.phase);
    assert.strictEqual(ph.stage || T.CHAPTERS[id].PHASES.find(p => p.id === w.phase).stage, 'PAPER', id);
    assert.strictEqual(t.items.filter(i => i.phase === w.phase)[0].id, 'WELCOME', `${id}: first in its phase`);
  });
});

test('the hybrid clinician: agreements, then paperwork with the W-9, and the exam phase is gone', () => {
  const t = T.buildTrack({ inputs: { chapter: 'E', serviceLines: ['INSURED', 'IME'], credentials: ['FNP'] }, record: {}, packetRows: [] });
  const ph = (id) => t.items.filter(i => i.phase === id).map(i => i.id);
  assert.deepStrictEqual(ph('C.5'), ['C.5.01', 'C.5.08', 'E.2.01']);
  assert.deepStrictEqual(ph('C.PW').slice(0, 4), ['WELCOME', 'C.5.07', 'C.5.03', 'E.2.02']);
  assert.ok(!t.phases.some(p => p.id === 'E.2'));
  assert.ok(ph('C.CL').includes('C.6.10') && ph('C.6').includes('C.6.18'), 'TB in clearance, BLS in credentials');
  assert.deepStrictEqual(ph('C.SA'), ['C.7.01']);
  assert.strictEqual(t.phases.find(p => p.id === 'C.6').separateRecord, 'CREDENTIALING');
  assert.ok(t.phases.find(p => p.id === 'C.8').readiness);
});

test('a task saved against a retired phase lands where that phase went', () => {
  const t = T.buildTrack({ inputs: { chapter: 'E' }, record: { userId: 'u1' }, customTasks: [{ id: 'GFC-1', title: 'Vendor form', scope: { userId: 'u1' }, phase: 'E.2' }],
    itemOverrides: { 'E.2.03': { phase: 'E.2' } } });
  assert.strictEqual(t.items.find(i => i.id === 'GFC-1').phase, 'C.PW');
  assert.strictEqual(t.items.find(i => i.id === 'E.2.03').phase, 'C.PW');
});

test('the one-time move: old orders reset, old phase pins cleared, real moves and titles kept, pay tasks to paperwork', () => {
  const raw = (id) => ({ 'C.5.03': 'C.5', 'C.5.07': 'C.5', 'C.4.02': 'C.4', 'A.4.03': 'A.4' })[id] || null;
  const out = PL.migrateStored({
    overrides: { 'C.5.03': { order: 20, phase: 'C.5', byName: 'X' }, 'C.5.07': { order: 80 }, 'C.4.02': { title: 'NPDB check', phase: 'C.4', order: 30 }, 'A.4.03': { phase: 'A.5' } },
    customTasks: [{ id: 'G1', title: 'Complete your Pay Setup in Hours & Pay', phase: 'C.5' }, { id: 'G2', title: 'Complete G-4', phase: 'A.5' },
      { id: 'G3', title: 'Sign updated agreements', phase: 'C.5' }, { id: 'G4', title: 'DEA registration certificate', phase: 'C.6' }, { id: 'G5', title: 'W-9', phase: 'E.2' }],
    playbookPhaseOf: raw
  });
  assert.deepStrictEqual(out.overrides, { 'C.4.02': { title: 'NPDB check' }, 'A.4.03': { phase: 'A.5' } });
  assert.deepStrictEqual(out.customTasks.map(t => t.phase), ['C.PW', 'A.PW', 'C.5', 'C.6', 'C.PW']);
  assert.strictEqual(out.log.orderCleared.length, 3);
});

test('the boot step runs the move once', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(src, /if \(await db\.get\(PL\.MIGRATION_KEY\)\) return null;/);
  assert.match(src, /await migrateOnboardingPhaseLayout\(\);/);
});
