'use strict';
// Owner ask (2026-12-07): a quick way for a patient or family to message the
// team about appointments. Home and Schedule each carry one button that opens
// a new Support message (the office books visits) with the opening words typed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const portal = fs.readFileSync(path.join(__dirname, '..', 'public', 'portal.html'), 'utf8');
const libSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'components', 'gfc-messaging.js'), 'utf8');

test('Home and Schedule both offer the appointment message button', () => {
  const calls = portal.match(/onNavigate\('messages', \{ compose: 'appointment' \}\)/g) || [];
  assert.strictEqual(calls.length, 2);
  assert.match(portal, /Message Us About an Appointment/);
});

test('the appointment message opens on Support with opening words', () => {
  assert.match(portal, /APPOINTMENT_MESSAGE = \{ channel: 'support', text: 'About my appointment: ' \}/);
  assert.match(portal, /opts\.compose === 'appointment' \? APPOINTMENT_MESSAGE : null/);
  assert.match(portal, /startText: \(compose && startText\) \|\| undefined/);
});

test('plain navigation to Messages does not prefill anything', () => {
  // Every other caller passes no options, so msgStart resets to null.
  assert.match(portal, /setMsgStart\(id === 'messages' && opts && opts\.compose === 'appointment'/);
});

function fakeDom() {
  const el = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [], appendChild() {}, setAttribute() {} };
  return {
    getElementById: () => el,
    createElement: () => ({ setAttribute() {}, appendChild() {}, style: {} }),
    head: { appendChild() {} },
    querySelector: () => null,
    el
  };
}

test('the component prefills the draft only when it opens the compose view', async () => {
  const doc = fakeDom();
  const channels = [{ id: 'support', label: 'Support', available: true }];
  const ctx = {
    window: {}, document: doc, console,
    fetch: async (url) => ({ ok: true, status: 200, json: async () => (String(url).includes('channels') ? { channels } : { threads: [] }) }),
    location: { origin: '' }, setTimeout, clearTimeout, Promise, JSON, FormData: function () {}, localStorage: { getItem: () => null }
  };
  ctx.window = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(libSrc, ctx);
  const lib = ctx.GFCMessaging || ctx.window.GFCMessaging;
  assert.ok(lib, 'component registers');
  lib.mount('x', { authToken: 't', startCompose: 'support', startText: 'About my appointment: ' });
  await new Promise(r => setTimeout(r, 20));
  assert.match(doc.el.innerHTML, /About my appointment:/);
});
