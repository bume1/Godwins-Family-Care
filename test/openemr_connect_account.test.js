// OpenEMR accounts are one per person (owner, 2026-12-04: "we need individual
// trails"). Every staff member who uses OpenEMR through the app connects their
// own sign-in once, from My GFC → My Profile, and the admin can see and clear
// that connection for every account type that has one.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dataStore = require('../dataStore');
const { createEmrAuth } = require('../emrAuth');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const server = read('server.js');
const cards = strip(read('public/account-cards.js'));
const hub = read('public/admin-hub.html');

const CFG = { OPENEMR: { BASE_URL: 'https://emr.example.test/', SITE: 'default', CLIENT_ID: 'cid', CLIENT_SECRET: 's',
  REDIRECT_URI: 'https://app.example.test/oauth/callback', SCOPES: 'openid offline_access', TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex') } };
const authFor = () => {
  const store = dataStore.createStore({ adapter: 'memory', env: { NODE_ENV: 'test' } });
  const fetch = async (url) => (String(url).endsWith('/token')
    ? { status: 200, json: async () => ({ access_token: 'AT', refresh_token: 'RT', expires_in: 3600, scope: 'openid' }) }
    : { status: 200, json: async () => ({ sub: 's', preferred_username: 'coord1' }) });
  return createEmrAuth({ store, config: CFG, fetch, now: () => Date.parse('2026-12-04T12:00:00.000Z') });
};

test('a sign-in started from My Profile lands back on My Profile', async () => {
  const auth = authFor();
  const { state } = await auth.beginAuthorization({ id: 'u1' }, { returnTo: 'account' });
  assert.equal((await auth.completeAuthorization({ state, code: 'C' })).returnTo, '/my#account');
});

test('the connect route accepts account, and still nothing outside the list', () => {
  const at = server.indexOf("app.get('/api/emr/connect'");
  const body = server.slice(at, server.indexOf('\napp.', at + 10));
  assert.match(body, /\['billing', 'account'\]\.includes\(req\.query\.return\) \? req\.query\.return : 'clinical'/);
});

test('the callback puts the result before a #fragment, so /my#account still reads it', () => {
  const at = server.indexOf("app.get('/oauth/callback'");
  const body = server.slice(at, server.indexOf('try {', at));
  const m = body.match(/const back = \(q, to\) => \{[\s\S]*?\n  \};/);
  assert.ok(m, 'back() found');
  let sent = null;
  const res = { redirect: (u) => { sent = u; } };
  const back = new Function('res', 'URLSearchParams', `${m[0]}; return back;`)(res, URLSearchParams);
  back({ emr: 'connected' }, '/my#account');
  assert.equal(sent, '/my?emr=connected#account');
  back({ emr: 'error', reason: 'EMR_AUTH_DENIED' }, '/billing');
  assert.equal(sent, '/billing?emr=error&reason=EMR_AUTH_DENIED');
  back({ emr: 'connected' }, undefined);
  assert.equal(sent, '/clinical?emr=connected');
});

test('My Profile offers Connect OpenEMR when not connected, returning to the account page', () => {
  assert.match(cards, /call\('\/api\/emr\/connect\?return=account'\)/);
  assert.match(cards, /window\.location\.href = r\.url/);
  assert.match(cards, /'Connect OpenEMR'/);
  assert.match(cards, /q\.get\('emr'\)/, 'the result of the round trip is shown');
});

test('the admin user form shows the OpenEMR connection for office and clinical types, not caregivers or clients', () => {
  const m = hub.match(/const EMR_ACCOUNT_TYPES = (\[[^\]]+\]);\s*const usesOpenEmr = (\(u\) => [^;]+);/);
  assert.ok(m, 'usesOpenEmr defined');
  const usesOpenEmr = new Function(`const EMR_ACCOUNT_TYPES = ${m[1]}; return ${m[2]};`)();
  for (const t of ['admin', 'manager', 'coordinator', 'provider', 'rn', 'lcsw', 'lmsw']) assert.ok(usesOpenEmr({ accountType: t }), t);
  for (const t of ['caregiver', 'liaison', 'client', 'family', '']) assert.ok(!usesOpenEmr({ accountType: t }), t);
  assert.ok(usesOpenEmr({ accountType: '', hasClinicalAccess: true }), 'a clinical flag still counts');
  assert.match(hub, /\{usesOpenEmr\(formData\) && \(/);
  assert.match(hub, /if \(usesOpenEmr\(user\)\) refreshEmrStatus\(user\.id\);/);
  assert.doesNotMatch(hub, /formData\.hasClinicalAccess && \(\s*<div className="mt-3 p-3 bg-gray-50 rounded-lg">/);
});
