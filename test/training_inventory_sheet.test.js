'use strict';
// The living training inventory (owner, 2026-11-30): a Google Sheet the office
// connects, which a sync keeps in step with the Training Library both ways.

const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const VF = require('../onboarding/versionFlags');
const INV = require('../onboarding/inventorySheet');

const USERS = {
  admin: { id: 'admin', name: 'Bianca Ume', role: 'admin' },
  li1: { id: 'li1', name: 'Lee Liaison', role: 'user', accountType: 'liaison' }
};

// A fake Google Sheets client holding one spreadsheet in memory.
function fakeSheets() {
  const book = { tabs: { 'Training List': [] }, calls: [] };
  const tabName = (range) => range.split('!')[0];
  const client = { spreadsheets: {
    get: async () => ({ data: { sheets: Object.keys(book.tabs).map(title => ({ properties: { title } })) } }),
    batchUpdate: async ({ requestBody }) => { for (const r of requestBody.requests) if (r.addSheet) book.tabs[r.addSheet.properties.title] = []; book.calls.push('batchUpdate'); return { data: {} }; },
    values: {
      get: async ({ range }) => ({ data: { values: JSON.parse(JSON.stringify(book.tabs[tabName(range)] || [])) } }),
      clear: async ({ range }) => { book.tabs[tabName(range)] = []; return { data: {} }; },
      update: async ({ range, requestBody }) => { book.tabs[tabName(range)] = JSON.parse(JSON.stringify(requestBody.values)); return { data: {} }; }
    }
  } };
  return { book, client };
}

async function mount(sheets) {
  const store = {};
  const db = { get: async (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : null), set: async (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } };
  const app = express(); app.use(express.json());
  app.use(require('../routes/onboarding')({
    db, config: {}, logActivity: async () => {}, getUsers: async () => Object.values(USERS),
    authenticateToken: (req, res, next) => { req.user = USERS[req.headers['x-as']]; if (!req.user) return res.status(401).json({}); next(); },
    drive: {}, detectFileType: () => null, uuidv4: () => Math.random().toString(36).slice(2),
    getSheetsClient: sheets ? async () => sheets.client : undefined,
    sourceLoader: { manualState: async () => ({ ok: true, currentVersion: '2.2', changeLog: VF.SEEDED_CHANGES.slice() }), checks: async () => ({ ok: true, sops: {}, library: {} }) }
  }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (as, m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'x-as': as, 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json() }; };
  return { store, call, close: () => server.close() };
}

const SHEET = 'https://docs.google.com/spreadsheets/d/1ZapTPPMVLANFBsp8FKpJueSAsd-H41PCYG60jQWjbnY/edit#gid=0';

test('only the office connects a sheet, and a bad link is refused by name', async () => {
  const h = await mount(fakeSheets());
  try {
    assert.strictEqual((await h.call('li1', 'PUT', '/api/onboarding/admin/library/inventory-sheet', { link: SHEET })).status, 403);
    assert.strictEqual((await h.call('admin', 'PUT', '/api/onboarding/admin/library/inventory-sheet', { link: 'not a link !' })).body.code, 'INVENTORY_SHEET_LINK_INVALID');
    const r = await h.call('admin', 'PUT', '/api/onboarding/admin/library/inventory-sheet', { link: SHEET });
    assert.strictEqual(r.body.sheetId, '1ZapTPPMVLANFBsp8FKpJueSAsd-H41PCYG60jQWjbnY');
    const lib = (await h.call('admin', 'GET', '/api/onboarding/admin/library')).body;
    assert.strictEqual(lib.inventorySheet.sheetId, '1ZapTPPMVLANFBsp8FKpJueSAsd-H41PCYG60jQWjbnY');
    assert.ok(Array.isArray(lib.modules) && lib.modules.length > 0, 'the library still answers its modules');
  } finally { h.close(); }
});

test('sync with nothing connected is refused, never guessed', async () => {
  const h = await mount(fakeSheets());
  try {
    assert.strictEqual((await h.call('admin', 'POST', '/api/onboarding/admin/library/inventory-sheet/sync')).body.code, 'INVENTORY_SHEET_NOT_SET');
  } finally { h.close(); }
});

test('first sync makes the tab and writes one row per training, leaving other tabs alone', async () => {
  const s = fakeSheets(); s.book.tabs['Training List'] = [['keep me']];
  const h = await mount(s);
  try {
    await h.call('admin', 'PUT', '/api/onboarding/admin/library/inventory-sheet', { link: SHEET });
    const r = await h.call('admin', 'POST', '/api/onboarding/admin/library/inventory-sheet/sync');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.createdTab, true);
    const lib = (await h.call('admin', 'GET', '/api/onboarding/admin/library')).body;
    const tab = s.book.tabs[INV.TAB];
    assert.deepStrictEqual(tab[0], INV.COLUMNS.map(c => c.label));
    assert.strictEqual(tab.length - 1, lib.modules.length);
    assert.strictEqual(r.body.rowsWritten, lib.modules.length);
    assert.deepStrictEqual(s.book.tabs['Training List'], [['keep me']]);
    assert.strictEqual(lib.inventorySheet.lastSync.rowsWritten, lib.modules.length);
  } finally { h.close(); }
});

test('an office edit made in the sheet reaches the app, and a blank cell clears it', async () => {
  const s = fakeSheets();
  const h = await mount(s);
  try {
    await h.call('admin', 'PUT', '/api/onboarding/admin/library/inventory-sheet', { link: SHEET });
    await h.call('admin', 'POST', '/api/onboarding/admin/library/inventory-sheet/sync');
    const tab = s.book.tabs[INV.TAB];
    const row = tab[1]; const id = row[0];
    row[11] = 'Write SOP'; row[12] = 'Bianca drafting this week';
    row[13] = 'Clinical P&P'; row[14] = '§4.2'; row[15] = 'https://drive.google.com/file/d/abc/view';
    let r = await h.call('admin', 'POST', '/api/onboarding/admin/library/inventory-sheet/sync');
    assert.deepStrictEqual(r.body.applied, [id]);
    let m = (await h.call('admin', 'GET', '/api/onboarding/admin/library')).body.modules.find(x => x.id === id);
    assert.strictEqual(m.nextStep, 'write');
    assert.strictEqual(m.officeNote, 'Bianca drafting this week');
    assert.strictEqual(m.policy.document, 'Clinical P&P');
    // The rewritten sheet carries the edit back.
    assert.strictEqual(s.book.tabs[INV.TAB].find(x => x[0] === id)[12], 'Bianca drafting this week');
    // A second sync with no change applies nothing.
    r = await h.call('admin', 'POST', '/api/onboarding/admin/library/inventory-sheet/sync');
    assert.deepStrictEqual(r.body.applied, []);
    // Blanking the note in the sheet clears it in the app.
    s.book.tabs[INV.TAB].find(x => x[0] === id)[12] = '';
    await h.call('admin', 'POST', '/api/onboarding/admin/library/inventory-sheet/sync');
    m = (await h.call('admin', 'GET', '/api/onboarding/admin/library')).body.modules.find(x => x.id === id);
    assert.ok(!m.officeNote);
  } finally { h.close(); }
});

test('an unknown next step or training id is reported, not applied', async () => {
  const s = fakeSheets();
  const h = await mount(s);
  try {
    await h.call('admin', 'PUT', '/api/onboarding/admin/library/inventory-sheet', { link: SHEET });
    await h.call('admin', 'POST', '/api/onboarding/admin/library/inventory-sheet/sync');
    const tab = s.book.tabs[INV.TAB];
    tab[1][11] = 'Do something else';
    tab.push(['TRN-999', 'Made up']);
    const r = await h.call('admin', 'POST', '/api/onboarding/admin/library/inventory-sheet/sync');
    assert.deepStrictEqual(r.body.unknownIds, ['TRN-999']);
    assert.strictEqual(r.body.badNextSteps[0].value, 'Do something else');
    assert.deepStrictEqual(r.body.applied, []);
  } finally { h.close(); }
});

test('a changed header stops the sync before anything is read or written', async () => {
  const s = fakeSheets();
  const h = await mount(s);
  try {
    await h.call('admin', 'PUT', '/api/onboarding/admin/library/inventory-sheet', { link: SHEET });
    await h.call('admin', 'POST', '/api/onboarding/admin/library/inventory-sheet/sync');
    s.book.tabs[INV.TAB][0][1] = 'Course';
    const before = JSON.stringify(s.book.tabs[INV.TAB]);
    const r = await h.call('admin', 'POST', '/api/onboarding/admin/library/inventory-sheet/sync');
    assert.strictEqual(r.body.code, 'INVENTORY_SHEET_HEADER_CHANGED');
    assert.strictEqual(JSON.stringify(s.book.tabs[INV.TAB]), before);
  } finally { h.close(); }
});

test('a Google refusal comes back with its reason and a hint', async () => {
  const s = fakeSheets(); s.client.spreadsheets.get = async () => { throw new Error('The caller does not have permission'); };
  const h = await mount(s);
  try {
    await h.call('admin', 'PUT', '/api/onboarding/admin/library/inventory-sheet', { link: SHEET });
    const r = await h.call('admin', 'POST', '/api/onboarding/admin/library/inventory-sheet/sync');
    assert.strictEqual(r.status, 502);
    assert.strictEqual(r.body.code, 'INVENTORY_SHEET_SYNC_FAILED');
    assert.match(r.body.error, /does not have permission/);
    assert.ok(r.body.hint);
  } finally { h.close(); }
});
