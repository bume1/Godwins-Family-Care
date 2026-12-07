'use strict';
// The clinical workspace keeps an address for every place (owner, 2026-12-07):
// "it is hell to navigate back to an area bc the app will take you back to the
// clinical home". parseRoute/routeHash are lifted out of the page and RUN.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const PAGE = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
const slice = (start, end) => {
  const a = PAGE.indexOf(start); const b = PAGE.indexOf(end, a);
  assert.ok(a > 0 && b > a, `anchor moved: ${start}`);
  return PAGE.slice(a, b);
};
const src = [
  slice('const NAV_VIEWS = Object.freeze([', '\n    ]);') + '\n    ]);',
  slice('const LEGACY_VIEWS = ', '\n'), slice('const INBOX_TABS = ', '\n'),
  slice('const parseRoute = (hash) => {', '\n    const escalationWait')
].join('\n');
// eslint-disable-next-line no-new-func
const { parseRoute, routeHash } = new Function(`${src}\nreturn { parseRoute, routeHash };`)();

test('every place round-trips through its address', () => {
  const places = [
    { view: 'myday' }, { view: 'inbox', inboxTab: 'work' }, { view: 'inbox', inboxTab: 'results' },
    { view: 'charts', patientId: 'c-1', tab: 'summary' }, { view: 'charts', patientId: 'c-1', tab: 'medications' },
    { view: 'charts', patientId: 'c-1', tab: 'orders', ordersFilter: 'imaging' },
    { view: 'charts', patientId: 'c-1', tab: 'visits', encounterUuid: 'e-1' }
  ];
  for (const p of places) {
    const back = parseRoute(`#${routeHash(p)}`);
    for (const k of Object.keys(p)) if (!(k === 'inboxTab' && p[k] === 'work')) assert.strictEqual(back[k], p[k], `${routeHash(p)} lost ${k}`);
  }
});

test('old links still land, and an unknown address names nothing', () => {
  assert.deepStrictEqual(parseRoute('#results'), { view: 'inbox', inboxTab: 'results' });
  assert.strictEqual(parseRoute('#nowhere'), null);
  assert.strictEqual(parseRoute(''), null);
  assert.strictEqual(parseRoute('#inbox/bogus').inboxTab, 'work');
});

test('a filtered Orders link keeps its filter while the chart opens', () => {
  assert.match(PAGE, /if \(opts && opts\.ordersFilter\) setOrdersFilter\(opts\.ordersFilter\);/);
  assert.match(PAGE, /openChartById\(r\.patientId, \{ tab: r\.tab, encounterUuid: r\.encounterUuid, ordersFilter: r\.ordersFilter \}\)/);
});

test('moves push history and Back re-reads the address', () => {
  assert.match(PAGE, /window\.history\.pushState\(null, '', url\)/);
  assert.match(PAGE, /window\.addEventListener\('popstate', onPop\)/);
});
