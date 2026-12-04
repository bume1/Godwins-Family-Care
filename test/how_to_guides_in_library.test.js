'use strict';

// The how-to guides reach the Training Library (owner, 2026-11-18: "it doesn't
// appear all of our how to guides are reflected in the training library").

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { SOURCES, driveViewUrl } = require('../onboarding/sources');
const TM = require('../onboarding/trainingMaterial');
const LC = require('../onboarding/libraryCatalog');

test('the staff guide to app updates is in the app training, and swappable from Policy & SOP Files', () => {
  assert.strictEqual(SOURCES.STAFF_APP_UPDATES_GUIDE.driveFileId, '1Q8YLuHuxhZoSdYJSZw-gErD1cQmjSgSau81J44L_YDY');
  const links = TM.seedDefaults({}, 'T1').all['TRN-010'].links;
  const g = links.find(l => /Staff Guide to App Updates/.test(l.label));
  assert.ok(g, 'on TRN-010, signing in to the app');
  assert.strictEqual(g.url, driveViewUrl('STAFF_APP_UPDATES_GUIDE'));
});

test('a live TRN-010 seeded before the guide existed gets it, once', () => {
  const all = TM.seedDefaults({}, 'T1').all;
  all['TRN-010'] = Object.assign({}, all['TRN-010'], {
    links: all['TRN-010'].links.filter(l => !/App Updates/.test(l.label)),
    defaultKeysSeeded: all['TRN-010'].defaultKeysSeeded.filter(k => k !== 'app-updates')
  });
  const again = TM.seedDefaults(all, 'T2');
  assert.ok(again.seeded.includes('TRN-010'));
  assert.strictEqual(again.all['TRN-010'].links.filter(l => /App Updates/.test(l.label)).length, 1);
  assert.deepStrictEqual(TM.seedDefaults(again.all, 'T3').seeded, []);
});

test('Gusto is retired: no SOP Set 3 row in the library, and its guide is in no staff material (owner, 2026-11-30)', () => {
  assert.ok(!LC.referenceRows().some(r => r.id === 'SOP Set 3' || /Gusto/.test(r.title)));
  const all = TM.seedDefaults({}, 'T1').all;
  for (const e of Object.values(all)) assert.ok(!e.links.some(l => /1FrWwUksOxQ1LivUbSZ/.test(l.url)), 'not in staff material');
});

test('TRN-001 and TRN-002 open the GFC Team Directory, and the superseded Team Roles v2 link is retired', () => {
  const S = require('../onboarding/sources');
  assert.strictEqual(S.SOURCES.TEAM_ROLES.title, 'GFC Team Directory');
  const old = 'https://drive.google.com/file/d/1Z6v89NQvbcY7yBmixo8hw-LIPQ3YE5yc/view';
  // An office that already has the old link seeded gets it removed and the directory added.
  const prior = { 'TRN-001': { links: [{ id: 'l1', url: old, label: 'Team Roles v2' }], defaultKeysSeeded: ['team-roles'] } };
  const all = TM.seedDefaults(prior, 'T1').all;
  for (const id of ['TRN-001', 'TRN-002']) {
    const live = all[id].links.filter(l => !l.removedAt);
    assert.ok(!live.some(l => l.url === old), `${id} still links Team Roles v2`);
    assert.ok(live.some(l => /1zsNL57BkvscuQx5HJDbRvEs8mPgWMGA8v_teF5AnAU0/.test(l.url)), `${id} links the Team Directory`);
  }
});
