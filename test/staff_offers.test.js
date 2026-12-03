// The offer letter as the first onboarding step (owner, 2026-11-19).
// scripts/verify_offer_flow.js drives the whole flow through the real routes;
// these pin the rules it rests on.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const SO = require('../staffOffers');
const PSL = require('../passwordSetLinks');
const T = require('../onboarding/track');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
// Line comments only: a block-comment strip would eat from a '/api/*' string to the next '*/'.
const noComments = (s) => s.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
const sent = (extra) => ({ offer: Object.assign(SO.sentState(null, { sendId: 'send_a', itemId: 'B.5.01', title: 'Offer letter', actor: { id: 'adm', name: 'Admin' } }), extra || {}) });

test('no offer field means no gate: everyone already working is untouched', () => {
  assert.strictEqual(SO.offerPending({ id: 'x' }), false);
  assert.strictEqual(SO.offerPending(null), false);
});

test('a sent, never-signed offer gates; signed and declined do not', () => {
  const u = sent();
  assert.strictEqual(SO.offerPending(u), true);
  const s = SO.signedState(u.offer, { sendId: 'send_a' });
  assert.strictEqual(SO.offerPending({ offer: s }), false);
  assert.strictEqual(s.everSigned, true);
  const d = SO.declinedState(u.offer, { note: 'No thanks' });
  assert.strictEqual(SO.offerPending({ offer: d }), false);
  assert.strictEqual(d.declineNote, 'No thanks');
});

test('signing a different document never settles the offer', () => {
  const u = sent();
  assert.strictEqual(SO.signedState(u.offer, { sendId: 'send_other' }), null);
});

test('a new version after a signed offer never locks the person out', () => {
  const signed = SO.signedState(sent().offer, { sendId: 'send_a' });
  const again = SO.sentState(signed, { sendId: 'send_b', itemId: 'B.5.01', title: 'Offer letter v2' });
  assert.strictEqual(again.status, 'sent');
  assert.strictEqual(again.everSigned, true);
  assert.strictEqual(SO.offerPending({ offer: again }), false);
  assert.deepStrictEqual(again.history.map(h => h.event), ['sent', 'signed', 'new_version']);
});

test('only an unanswered offer can be declined, and the note is capped', () => {
  assert.strictEqual(SO.declinedState(SO.signedState(sent().offer, { sendId: 'send_a' }), { note: 'x' }), null);
  const d = SO.declinedState(sent().offer, { note: 'y'.repeat(900) });
  assert.strictEqual(d.declineNote.length, SO.DECLINE_NOTE_MAX);
  assert.strictEqual(SO.declinedState(sent().offer, { note: '   ' }).declineNote, null);
});

test('the gate allows signing in and out, the offer routes and the offer document, and nothing else', () => {
  const u = sent();
  for (const p of ['/api/auth/logout', '/api/auth/heartbeat', '/api/my/offer', '/api/my/offer/decline',
    '/api/my/document-sends/send_a/file', '/api/my/document-sends/send_a/preview', '/api/my/document-sends/send_a/sign?x=1', '/offer', '/my-gfc.js']) {
    assert.strictEqual(SO.pathAllowedWhilePending(p, u), true, p);
  }
  for (const p of ['/api/my/document-sends', '/api/my/document-sends/send_other/sign', '/api/my/welcome-packet', '/api/onboarding/me',
    '/api/caregiver/me', '/api/my/offerings', '/api/users', '/api/clinical/patients', '/api/my/document-sends/send_a/file/extra']) {
    assert.strictEqual(SO.pathAllowedWhilePending(p, u), false, p);
  }
});

test('every staff chapter but the student placement has an offer item, and each is signable by the new hire', () => {
  for (const ch of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'R1']) {
    const id = SO.offerItemFor(ch);
    const item = T.findItem(id);
    assert.ok(item, `${ch} → ${id}`);
    assert.ok(item.steps.some(s => s.actor === 'NEW_HIRE' && s.action === 'SIGN'), `${id} must have a NEW_HIRE SIGN step`);
  }
  assert.strictEqual(SO.offerItemFor('H'), null);
});

test('after signing: caregivers to the caregiver app, everyone else to the welcome packet', () => {
  assert.strictEqual(SO.nextAfterSigning('caregiver'), '/caregiver');
  assert.strictEqual(SO.nextAfterSigning('rn'), '/my#welcome');
});

test('an offer link lasts 7 days; the other links are unchanged', () => {
  const at = new Date('2026-11-19T12:00:00Z');
  const span = (purpose) => { const r = PSL.buildLink({ userId: 'u', purpose, now: at }).record; return new Date(r.expiresAt) - new Date(r.createdAt); };
  assert.strictEqual(span('offer'), 7 * 24 * 3600 * 1000);
  assert.strictEqual(span('admin'), 24 * 3600 * 1000);
  assert.strictEqual(span('self_service'), 3600 * 1000);
  assert.strictEqual(PSL.buildLink({ userId: 'u', purpose: 'offer' }).record.purpose, 'offer');
});

test('the gate is in authenticateToken, server-side, after the inactive check', () => {
  const src = noComments(read('server.js'));
  const at = src.indexOf('const authenticateToken = async');
  const body = src.slice(at, src.indexOf('req.user = {', at));
  // accessHeld (2026-12-02) is the offer gate widened to "signed, not yet
  // released": it includes offerPending, so the same guard holds both.
  const gate = body.indexOf('staffOffers.accessHeld(freshUser)');
  assert.ok(gate > 0, 'the offer gate must sit in authenticateToken');
  assert.ok(body.indexOf("code: 'AUTH_INACTIVE'") < gate, 'after the inactive check');
  assert.ok(/staffOffers\.pathAllowedWhilePending\(req\.originalUrl, freshUser\)/.test(body.slice(gate, gate + 300)));
  assert.ok(/code: 'OFFER_PENDING'/.test(body.slice(gate, gate + 500)));
});

test('sign-in lands on /offer before the welcome packet', () => {
  const src = noComments(read('server.js'));
  const login = src.slice(src.indexOf("app.post('/api/auth/login'"), src.indexOf("app.post('/api/auth/client-login'"));
  const w = login.indexOf('staffWelcomePending(user)'); const o = login.indexOf('staffOffers.accessHeld(user)');
  assert.ok(w > 0 && o > w, 'the offer landing must be set after (so it wins over) the welcome packet');
  const page = read('public/login.html');
  const d = page.slice(page.indexOf('const directDestination'));
  assert.ok(d.indexOf("u.landing === '/offer'") < d.indexOf("get('hub') === '1'"), 'the offer outranks the hub button');
});

test('only an OFFER link signs the person in; other links still send them to sign in', () => {
  const src = noComments(read('server.js'));
  const route = src.slice(src.indexOf("app.post('/api/auth/reset-password'"), src.indexOf("app.get('/api/auth/password-reset-link/:token'"));
  assert.ok(/if \(found\.record\.purpose === 'offer'\) \{[\s\S]*?finishLogin\(/.test(route));
  assert.strictEqual((route.match(/finishLogin\(/g) || []).length, 1);
});

test('the sign route settles the offer, and a caregiver\'s signed offer files as their offer letter', () => {
  const src = noComments(read('routes/staffPortal.js'));
  const sign = src.slice(src.indexOf("router.post('/api/my/document-sends/:id/sign'"));
  assert.ok(/settleOfferOnSign\(deps, \{ userId: me\.userId, sendId: s\.id/.test(sign));
  assert.ok(/kind: \(s\.offer && me\.audience === 'caregiver'\) \? 'offer_letter' : 'signed_document'/.test(sign));
  // Only in the document sign route: the policy sign route has no send.
  assert.strictEqual((src.match(/'offer_letter'/g) || []).length, 1);
});

test('the offer page uses the shared document viewer and My GFC\'s frame', () => {
  const page = read('public/offer.html');
  assert.ok(/window\.GFCDocSign\.SignWorkspace/.test(page), 'the same signing viewer');
  assert.ok(/<script type="text\/babel" src="\/document-sign-ui\.js"><\/script>/.test(page));
  assert.ok(/const \{ Shell, Section, call \} = window\.MyGFC/.test(page), 'My GFC\'s Shell');
  assert.ok(/hideHub/.test(page), 'no way out to the hub');
  assert.ok(/<script src="\/session-guard\.js"><\/script>/.test(page));
});

test('every signed-in page is sent to /offer on OFFER_PENDING', () => {
  const g = read('public/session-guard.js');
  assert.ok(/data\.code === 'OFFER_PENDING'\) window\.location\.replace\('\/offer'\)/.test(g));
});

test('the decline note goes to the office email, never the activity log', () => {
  const src = noComments(read('routes/staffOffers.js'));
  const route = src.slice(src.indexOf("router.post('/api/my/offer/decline'"));
  const log = route.slice(route.indexOf("logActivity(u.id"), route.indexOf(';', route.indexOf("logActivity(u.id")));
  // Only whether there was a note, never the note.
  assert.match(log, /\{ withNote: !!saved\.offer\.declineNote \}\)$/);
  assert.strictEqual((log.match(/declineNote/g) || []).length, 1, log);
  assert.ok(/accountStatus = 'inactive'/.test(route) && /revokeAllForUser/.test(route));
});

// ---- Every agreement up front (owner, 2026-12-02) ---------------------------
test('an offer of several documents is signed only when the last one is', () => {
  const docs = [{ sendId: 's1', itemId: 'C.5.01', title: 'Offer' }, { sendId: 's2', itemId: null, title: 'Employment' },
    { sendId: 's3', itemId: null, title: 'NDA' }, { sendId: 's4', itemId: 'E.2.01', title: 'IME' }];
  let o = SO.sentState(null, { docs, title: 'Offer and Agreements', actor: { id: 'adm', name: 'Admin' } });
  assert.strictEqual(o.sendId, 's1'); assert.strictEqual(o.itemId, 'C.5.01'); assert.strictEqual(o.docs.length, 4);
  for (const id of ['s1', 's2', 's3']) {
    o = SO.signedState(o, { sendId: id });
    assert.strictEqual(o.status, 'sent', id); assert.strictEqual(SO.offerPending({ offer: o }), true, id);
  }
  assert.strictEqual(SO.signedState(o, { sendId: 'other' }), null);
  o = SO.signedState(o, { sendId: 's4' });
  assert.strictEqual(o.status, 'signed'); assert.ok(o.everSigned && o.docs.every(d => d.signedAt));
  assert.strictEqual(SO.offerPending({ offer: o }), false);
});

test('while pending, every document of the offer can be opened and signed, and nothing else', () => {
  const o = SO.sentState(null, { docs: [{ sendId: 'a1' }, { sendId: 'a2' }], title: 'Offer' });
  const u = { offer: o };
  for (const id of ['a1', 'a2']) for (const x of ['file', 'fields', 'preview', 'sign']) assert.strictEqual(SO.pathAllowedWhilePending(`/api/my/document-sends/${id}/${x}`, u), true, `${id}/${x}`);
  assert.strictEqual(SO.pathAllowedWhilePending('/api/my/document-sends/zz/sign', u), false);
});

test('an offer sent before 2026-12-02 (no docs) reads as its one document', () => {
  const old = { status: 'sent', sendId: 'old1', itemId: 'B.5.01', title: 'Offer letter' };
  assert.deepStrictEqual(SO.sendIdsOf(old), ['old1']);
  const s = SO.signedState(old, { sendId: 'old1' });
  assert.strictEqual(s.status, 'signed');
  assert.strictEqual(SO.publicOffer(old).docs.length, 1);
});

test('a document is filed on the offer item, the exam contract item (hybrid only), or none', () => {
  assert.strictEqual(SO.itemForRole('offer', 'E'), 'C.5.01');
  assert.strictEqual(SO.itemForRole('contract', 'E'), 'E.2.01');
  assert.strictEqual(SO.itemForRole('contract', 'C'), null);
  assert.strictEqual(SO.itemForRole('', 'E'), null);
  const T = require('../onboarding/track');
  assert.ok(T.findItem('E.2.01'), 'the exam contract item exists');
});

test('the office form sends every agreement, and the offer page signs each one', () => {
  const office = read('public/onboarding.html');
  assert.ok(/<input type="file" multiple/.test(office));
  assert.ok((office.match(/appendOfferDocs\(fd, docs\)/g) || []).length === 2, 'both the New Hire form and Send New Version');
  const page = read('public/offer.html');
  assert.ok(/docs\.map\(\(x, n\) =>/.test(page) && /setOpen\(x\)/.test(page));
});

test('every W-2 checklist has a signed NDA item, and the offer can file the NDA on it', () => {
  const T = require('../onboarding/track');
  for (const [ch, id] of Object.entries(SO.NDA_ITEM_BY_CHAPTER)) {
    const it = T.findItem(id);
    assert.ok(it, `${ch}: ${id}`);
    assert.ok(it.steps.some(s => s.actor === 'NEW_HIRE' && s.action === 'SIGN'), `${id} is signed by them`);
    assert.strictEqual(SO.itemForRole('nda', ch), id);
  }
  assert.strictEqual(SO.itemForRole('nda', 'D'), null, 'a contractor\'s confidentiality is in the contractor agreement');
});

test('Schedule 1 shows only for a provider who brings legacy patients, with the spreadsheet', () => {
  const T = require('../onboarding/track');
  const ids = (inp) => { const c = T.composeChecklist(T.normalizeInputs(inp)); return (Array.isArray(c) ? c : c.items).map(i => i.id); };
  for (const [ch, id] of [['C', 'C.5.09'], ['E', 'C.5.09'], ['D', 'D.4.05']]) {
    assert.ok(!ids({ chapter: ch }).includes(id), `${ch}: hidden by default`);
    assert.ok(ids({ chapter: ch, legacyPatients: true }).includes(id), `${ch}: shown when switched on`);
  }
  const it = T.findItem('C.5.09');
  assert.strictEqual(it.link.url, '/templates/gfc-schedule-1-legacy-patients.xlsx');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'templates', 'gfc-schedule-1-legacy-patients.xlsx')));
  assert.ok(/legacyPatients: 'Brings legacy patients \(Schedule 1\)'/.test(read('public/onboarding.html')));
});
