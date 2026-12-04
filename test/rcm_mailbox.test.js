'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mb = require('../rcmMailbox');

const ENV = { AVAILITY_SFTP_USER: 'gfcuser', AVAILITY_SFTP_PASSWORD: 's3cret-pass' };

function fakeClient(files, { failGet = [], failList = null } = {}) {
  const calls = { list: [], get: [], ended: 0 };
  return {
    calls,
    connect: async () => ({
      list: async (dir) => { calls.list.push(dir); if (failList) throw failList; return files.map(f => ({ type: '-', name: f.name, size: f.size ?? f.body.length, modifyTime: f.mtime ?? 1 })); },
      get: async (p) => { calls.get.push(p); const name = p.split('/').pop(); if (failGet.includes(name)) throw new Error('read reset'); return Buffer.from(files.find(f => f.name === name).body); },
      end: async () => { calls.ended++; }
    })
  };
}
const ingestOk = (outcome = 'read') => async ({ fileName }) => ({ outcome, type: '835', message: `read ${fileName}` });

test('settings name every missing value and never expose the password', () => {
  const none = mb.mailboxSettings({});
  assert.equal(none.configured, false);
  assert.deepEqual(none.missing, ['the mailbox username', 'the mailbox password']);
  assert.equal(none.host, 'files.availity.com');
  assert.equal(none.receiveDir, 'ReceiveFiles');
  const s = mb.mailboxSettings(ENV);
  assert.equal(s.configured, true);
  assert.equal(JSON.stringify(mb.publicSettings(s)).includes('s3cret-pass'), false);
  assert.equal(JSON.stringify(mb.mailboxView(s, {})).includes('s3cret-pass'), false);
  assert.equal(mb.mailboxSettings({ ...ENV, AVAILITY_SFTP_ENABLED: 'false' }).configured, false);
  assert.equal(mb.mailboxSettings({ ...ENV, AVAILITY_SFTP_POLL_MINUTES: '1' }).intervalMinutes, mb.MIN_INTERVAL_MINUTES);
  assert.equal(mb.mailboxSettings({ ...ENV, AVAILITY_SFTP_RECEIVE_DIR: '/out/' }).receiveDir, '/out');
});

test('a run reads each new file once and remembers it', async () => {
  const settings = mb.mailboxSettings(ENV);
  const fc = fakeClient([{ name: 'a.835', body: 'ISA*one' }, { name: 'b.999', body: 'ISA*two' }]);
  const first = await mb.pullOnce({ connect: fc.connect, settings, state: {}, ingest: ingestOk() });
  assert.equal(first.run.ok, true);
  assert.equal(first.run.counts.read, 2);
  assert.deepEqual(fc.calls.get, ['ReceiveFiles/a.835', 'ReceiveFiles/b.999']);
  assert.equal(fc.calls.ended, 1);
  const second = await mb.pullOnce({ connect: fc.connect, settings, state: first.state, ingest: ingestOk() });
  assert.equal(second.run.counts.new, 0);
  assert.equal(fc.calls.get.length, 2, 'nothing downloaded twice');
  assert.equal(second.state.history.length, 2);
});

test('a file whose name is reused with new contents is read again', async () => {
  const settings = mb.mailboxSettings(ENV);
  const one = fakeClient([{ name: 'r.835', body: 'ISA*one', mtime: 1 }]);
  const a = await mb.pullOnce({ connect: one.connect, settings, state: {}, ingest: ingestOk() });
  const two = fakeClient([{ name: 'r.835', body: 'ISA*one-two', mtime: 2 }]);
  const b = await mb.pullOnce({ connect: two.connect, settings, state: a.state, ingest: ingestOk() });
  assert.equal(b.run.counts.read, 1);
});

test('a download failure is not remembered, so the next run retries it', async () => {
  const settings = mb.mailboxSettings(ENV);
  const bad = fakeClient([{ name: 'a.835', body: 'x' }, { name: 'b.835', body: 'y' }], { failGet: ['a.835'] });
  const r = await mb.pullOnce({ connect: bad.connect, settings, state: {}, ingest: ingestOk() });
  assert.equal(r.run.ok, false);
  assert.equal(r.run.counts.failed, 1);
  assert.equal(r.run.counts.read, 1);
  const good = fakeClient([{ name: 'a.835', body: 'x' }, { name: 'b.835', body: 'y' }]);
  const r2 = await mb.pullOnce({ connect: good.connect, settings, state: r.state, ingest: ingestOk() });
  assert.deepEqual(good.calls.get, ['ReceiveFiles/a.835']);
  assert.equal(r2.run.ok, true);
  assert.equal(r2.state.lastSuccessAt, r2.run.at);
});

test('a file that is not a response file is remembered with its reason', async () => {
  const settings = mb.mailboxSettings(ENV);
  const fc = fakeClient([{ name: 'report.txt', body: 'hello' }]);
  const r = await mb.pullOnce({ connect: fc.connect, settings, state: {}, ingest: ingestOk('not_response') });
  assert.equal(r.run.counts.skipped, 1);
  assert.equal(r.run.ok, true);
  const r2 = await mb.pullOnce({ connect: fc.connect, settings, state: r.state, ingest: ingestOk() });
  assert.equal(r2.run.counts.new, 0);
});

test('an oversized file is never downloaded', async () => {
  const settings = mb.mailboxSettings(ENV);
  const fc = fakeClient([{ name: 'huge.835', body: 'x', size: mb.MAX_FILE_BYTES + 1 }]);
  const r = await mb.pullOnce({ connect: fc.connect, settings, state: {}, ingest: ingestOk() });
  assert.equal(fc.calls.get.length, 0);
  assert.equal(r.run.files[0].outcome, 'too_large');
});

test('a refused sign-in says so, hides the password, and still closes the connection', async () => {
  const settings = mb.mailboxSettings(ENV);
  const fc = fakeClient([], { failList: new Error('All configured authentication methods failed for s3cret-pass') });
  const r = await mb.pullOnce({ connect: fc.connect, settings, state: { lastSuccessAt: 'earlier' }, ingest: ingestOk() });
  assert.equal(r.run.ok, false);
  assert.match(r.run.hint, /refused the sign-in/);
  assert.equal(r.run.error.includes('s3cret-pass'), false);
  assert.equal(fc.calls.ended, 1);
  assert.equal(r.state.lastSuccessAt, 'earlier');
});

test('a mailbox that is not set up connects to nothing', async () => {
  let connected = false;
  const r = await mb.pullOnce({ connect: async () => { connected = true; }, settings: mb.mailboxSettings({}), state: {}, ingest: ingestOk() });
  assert.equal(connected, false);
  assert.match(r.run.error, /mailbox username/);
});

test('the mailbox never deletes, renames or uploads on Availity', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'rcmMailbox.js'), 'utf8').replace(/\/\/.*$/gm, '');
  for (const verb of ['.delete(', '.rename(', '.put(', '.fastPut(', '.rmdir(', '.mkdir(', '.append(']) {
    assert.equal(src.includes(verb), false, `rcmMailbox must not call ${verb}`);
  }
});

test('server: the mailbox and the upload share one reader, serialised', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const route = src.slice(src.indexOf("app.post('/api/gfc/admin/rcm/files'"), src.indexOf('// ── The Availity mailbox'));
  assert.match(route, /ingestRcmFile\(/);
  assert.equal(route.includes('parseResponseFile'), false, 'the upload route must not read files itself');
  const job = src.slice(src.indexOf('const runRcmMailbox'), src.indexOf('const rcmMailboxView'));
  assert.match(job, /ingestRcmFile\(/);
  assert.match(src, /rcmWriteChain = run\.catch/);
  assert.match(src, /app\.post\('\/api\/gfc\/admin\/rcm\/mailbox\/check', authenticateToken, requireBilling/);
});

test('a sign-in saved on the screen is used when the server has none, and the server wins when it has both', () => {
  const saved = { username: 'godwinsfc_edi', password: 'Saved-Pass-12345!', passwordSetAt: '2026-12-04T12:00:00.000Z' };
  const s = mb.mailboxSettings({}, saved);
  assert.equal(s.configured, true);
  assert.equal(s.source, 'saved');
  assert.equal(s.username, 'godwinsfc_edi');
  assert.equal(s.passwordSetAt, saved.passwordSetAt);
  const view = JSON.stringify(mb.mailboxView(s, {}));
  assert.equal(view.includes('Saved-Pass-12345!'), false);
  const both = mb.mailboxSettings(ENV, saved);
  assert.equal(both.source, 'server');
  assert.equal(both.username, 'gfcuser');
  assert.equal(both.passwordSetAt, null, 'a password set on the server has no known date, so nothing is claimed about its expiry');
  // A saved row whose password could not be decrypted is not a sign-in.
  assert.equal(mb.mailboxSettings({}, { username: 'u', password: '' }).configured, false);
});

test('the password expiry is 90 days from when it was saved, with a two-week warning', () => {
  const set = '2026-12-04T12:00:00.000Z';
  const early = mb.passwordExpiry(set, new Date('2027-01-04T12:00:00Z'));
  assert.equal(early.expiresAt, '2027-03-04T12:00:00.000Z');
  assert.equal(early.warn, false);
  assert.equal(mb.passwordExpiry(set, new Date('2027-02-19T12:00:00Z')).warn, true);
  assert.equal(mb.passwordExpiry(set, new Date('2027-02-17T12:00:00Z')).warn, false);
  assert.equal(mb.passwordExpiry(set, new Date('2027-03-05T12:00:00Z')).expired, true);
  assert.equal(mb.passwordExpiry(null), null);
  assert.equal(mb.passwordExpiry('not a date'), null);
});

test('a sign-in is checked against Availity\'s own rules before it is saved', () => {
  assert.equal(mb.validateCredentials({ username: 'godwinsfc_edi', password: 'Abcdefghijkl1!' }).ok, true);
  assert.equal(mb.validateCredentials({ username: '.bad', password: 'Abcdefghijkl1!' }).ok, false);
  assert.equal(mb.validateCredentials({ username: 'ok_user', password: 'Short1!' }).ok, false);
  assert.equal(mb.validateCredentials({ username: 'ok_user', password: 'abcdefghijklmn1!' }).ok, false, 'no upper-case letter');
  assert.equal(mb.validateCredentials({ username: 'ok_user', password: 'Abcdefghijklmno' }).ok, false, 'no number or symbol');
});

test('a run keeps state the server added (the expiry warning marker)', async () => {
  const fc = fakeClient([]);
  const r = await mb.pullOnce({ connect: fc.connect, settings: mb.mailboxSettings(ENV), state: { passwordWarnedFor: 'x' }, ingest: ingestOk() });
  assert.equal(r.state.passwordWarnedFor, 'x');
});

test('server: the saved sign-in is Super Admin only, sealed, and never logged or returned', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const i = src.indexOf("app.put('/api/gfc/admin/rcm/mailbox/credentials'");
  assert.ok(i > 0);
  const block = src.slice(i, src.indexOf("app.delete('/api/gfc/admin/rcm/mailbox/credentials'", i));
  assert.match(block, /authenticateToken, requireAdmin,/);
  assert.match(block, /passwordSealed: sealSecret\(body\.password\)/);
  assert.equal(/logActivity\([^)]*password[^S]/.test(block.replace(/rcm_mailbox_password_changed/g, '')), false, 'the password never goes into the activity log');
  assert.equal(/res\.[a-z]+\([^)]*body\.password/.test(block), false);
  // The schedule no longer depends on a restart: each tick asks.
  assert.match(src, /const tick = async \(\) => \{\s*const s = await rcmMailboxSettings\(\);/);
});
