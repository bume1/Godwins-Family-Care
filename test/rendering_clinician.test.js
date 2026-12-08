'use strict';
// The rendering clinician on an unsigned visit (owner report, 2026-12-08: the
// office showed as rendering clinician on orders a nurse practitioner placed).
//
//  - an unsigned visit's rendering clinician can be changed to a provider or
//    an LCSW (an admin only with an NPI); a signed or deleted visit cannot
//  - an orders-only visit follows whoever ordered, unless the current
//    rendering clinician can render and already has live orders on it
//  - signing an orders-only visit makes the signer the rendering clinician
//  - coding by the office does not replace a chosen or orders-only clinician
//  - the encounter view's orders carry their signature, so Send and Mark
//    Faxed stay hidden on unsigned orders there too
//
// Mutations each confirmed to fail a test here:
//   M1 canRenderVisit lets an RN render
//   M2 canRenderVisit lets an admin with no NPI render
//   M3 the route accepts a signed visit
//   M4 the default ignores a chosen clinician
//   M5 the default switches away from a clinician who already ordered
//   M6 sign-orders leaves the opener as rendering clinician, or lets an RN
//      signer replace the ordering clinician
//   M7 applyCoding replaces a chosen clinician with the coder
//   M8 the encounter view lists orders without their signature
//   M9 the title is rewritten on a visit with a note
//   M10 a failed title rewrite fails the save instead of warning
//   M11 the change route stops rewriting the title
//   M12 the order default stops rewriting the title
//   M13 signing stops rewriting the title
//   M14 the encounter PUT sends the signed-in username over the encounter's provider
//   M15 opening a visit stops correcting a stale orders-only title
//   M16 a credential already in the name is added again
process.env.OPENEMR_BASE_URL = process.env.OPENEMR_BASE_URL || 'https://emr.test';
process.env.OPENEMR_CLIENT_ID = process.env.OPENEMR_CLIENT_ID || 'cid';
process.env.OPENEMR_CLIENT_SECRET = process.env.OPENEMR_CLIENT_SECRET || 'secret';
process.env.OPENEMR_REDIRECT_URI = process.env.OPENEMR_REDIRECT_URI || 'https://app.test/cb';
process.env.EMR_TOKEN_ENCRYPTION_KEY = process.env.EMR_TOKEN_ENCRYPTION_KEY || 'k'.repeat(64);
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const clinicalRoles = require('../clinicalRoles');
const clinicalRepo = require('../clinicalRepository');
const clinicalNotes = require('../clinicalNotes');

const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
const SERVER = strip(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'));
const PAGE = fs.readFileSync(path.join(__dirname, '..', 'public', 'clinical.html'), 'utf8');
const slice = (start, end) => {
  const a = SERVER.indexOf(start);
  assert.ok(a >= 0, `moved: ${start}`);
  const b = SERVER.indexOf(end, a);
  assert.ok(b > a, `end moved: ${start}`);
  return SERVER.slice(a, b);
};

const NP = { id: 'np1', name: 'Nurse Practitioner', role: 'user', hasClinicalAccess: true, clinicalRole: 'provider', npi: '1234567893' };
const NP2 = { id: 'np2', name: 'Second NP', role: 'user', hasClinicalAccess: true, clinicalRole: 'provider', npi: '1234567894' };
const RN = { id: 'rn1', name: 'Registered Nurse', role: 'user', hasClinicalAccess: true, clinicalRole: 'rn' };
const LCSW = { id: 'sw1', name: 'Social Worker', role: 'user', hasClinicalAccess: true, clinicalRole: 'lcsw' };
const ADMIN = { id: 'ad1', name: 'Office Admin', role: 'admin' };
const ADMIN_NPI = { ...ADMIN, id: 'ad2', npi: '1234567895' };

test('only a provider or an LCSW may render a visit; an admin needs an NPI', () => {
  assert.equal(clinicalRoles.canRenderVisit(NP), true);
  assert.equal(clinicalRoles.canRenderVisit(LCSW), true);
  assert.equal(clinicalRoles.canRenderVisit(RN), false);
  assert.equal(clinicalRoles.canRenderVisit(ADMIN), false);
  assert.equal(clinicalRoles.canRenderVisit(ADMIN_NPI), true);
  assert.equal(clinicalRoles.canRenderVisit({ ...NP, accountStatus: 'inactive' }), false);
  assert.equal(clinicalRoles.canRenderVisit(null), false);
});

// ---- the default on placing an order, lifted out of server.js and run ----
const build = (users) => {
  const src = slice('const isOpenOrdersOnly = ', 'const todaysOrdersOnlyVisit') +
    slice('const renderingDefaultForOrder = ', 'app.put(\'/api/clinical/patients/:clientId/encounters/:euuid/rendering-clinician\'');
  // eslint-disable-next-line no-new-func
  return new Function('clinicalNotes', 'clinicalRoles', 'clinicalRepo', 'getUsers',
    `${src}\nreturn { renderingDefaultForOrder, renderingOptionsFor };`)(clinicalNotes, clinicalRoles, clinicalRepo, async () => users);
};
const USERS = [NP, NP2, RN, ADMIN, ADMIN_NPI];
const actor = (u) => clinicalRepo.actorRecord(u);
const ordersOnly = (by) => ({ ordersOnly: true, renderingProvider: actor(by) });
const order = (id, by, status = 'ordered') => ({ id, status, orderingClinician: { id: by.id } });

test('an orders-only visit opened by the office follows the clinician who ordered', async () => {
  const { renderingDefaultForOrder } = build(USERS);
  const o = order('o1', NP);
  const r = await renderingDefaultForOrder(ordersOnly(ADMIN), [o], o);
  assert.equal(r && r.id, 'np1');
});

test('a chosen clinician, a visit with a note, and an RN orderer do not move it', async () => {
  const { renderingDefaultForOrder } = build(USERS);
  const o = order('o1', NP);
  assert.equal(await renderingDefaultForOrder({ ...ordersOnly(ADMIN), renderingProviderChosen: { byId: 'x' } }, [o], o), null);
  assert.equal(await renderingDefaultForOrder({ ...ordersOnly(ADMIN), note: { cc: 'x' } }, [o], o), null);
  assert.equal(await renderingDefaultForOrder({ ...ordersOnly(ADMIN), ordersOnly: false }, [o], o), null);
  const r = order('o2', RN);
  assert.equal(await renderingDefaultForOrder(ordersOnly(ADMIN), [r], r), null);
});

test('a second clinician ordering does not take the visit from one who already ordered', async () => {
  const { renderingDefaultForOrder } = build(USERS);
  const first = order('o1', NP);
  const second = order('o2', NP2);
  assert.equal(await renderingDefaultForOrder(ordersOnly(NP), [first, second], second), null);
  // ...but a cancelled order is not "already ordered"
  const cancelled = order('o1', NP, 'cancelled');
  const r = await renderingDefaultForOrder(ordersOnly(NP), [cancelled, second], second);
  assert.equal(r && r.id, 'np2');
});

test('the picker lists renderable clinicians, the care team first', () => {
  const { renderingOptionsFor } = build(USERS);
  const opts = renderingOptionsFor(USERS, { careTeam: { assignedFNPs: ['np2'] } });
  assert.deepStrictEqual(opts.map(o => o.id), ['np2', 'np1', 'ad2']);
  assert.equal(opts[0].onCareTeam, true);
  assert.equal(opts.find(o => o.id === 'np1').npi, '1234567893');
});

// ---- the route --------------------------------------------------------------
test('the change route refuses a signed or deleted visit and an unlicensed choice, and records who chose', () => {
  const body = slice("app.put('/api/clinical/patients/:clientId/encounters/:euuid/rendering-clinician'", '\n});\n');
  assert.match(body, /requireClinicalWrite/);
  assert.match(body, /if \(ctx\.closed\)[^\n]*ENCOUNTER_CLOSED/);
  assert.match(body, /NOTE_VOIDED/);
  assert.match(body, /if \(!clinicalRoles\.canRenderVisit\(target\)\)[\s\S]*?RENDERING_NOT_LICENSED/);
  assert.match(body, /renderingProviderChosen: \{ byId: req\.user\.id/);
  assert.match(body, /rendering_clinician_changed/);
});

test('a provider who signs an orders-only visit becomes its rendering clinician; an RN does not', () => {
  const body = slice("encounters/:euuid/sign-orders'", '\n});\n');
  assert.match(body, /\.\.\.\(clinicalRoles\.canRenderVisit\(req\.user\)\s*\? \{ renderingProvider: attestation\.signedBy \|\|/);
});

test('placing an order on an open visit applies the default before saving', () => {
  const body = slice('placeOrderHandler = async', '\n});\n');
  assert.match(body, /await renderingDefaultForOrder\(ctx\.record, ctx\.orders, built\.order\)/);
  assert.ok(body.indexOf('renderingDefaultForOrder') < body.indexOf('await saveBillingRecord(ctx.rows, ctx.record)'));
});

// ---- coding does not take it over -----------------------------------------
const codingArgs = { diagnoses: [{ code: 'I10', primary: true }], services: [] };
test('coding by the office keeps a chosen or orders-only clinician, and replaces an ordinary one', () => {
  const chosen = clinicalRepo.applyCoding({ renderingProvider: actor(NP), renderingProviderChosen: { byId: 'x' } }, codingArgs, ADMIN, null).record;
  assert.equal(chosen.renderingProvider.id, 'np1');
  const oo = clinicalRepo.applyCoding({ ordersOnly: true, renderingProvider: actor(NP) }, codingArgs, ADMIN, null).record;
  assert.equal(oo.renderingProvider.id, 'np1');
  const plain = clinicalRepo.applyCoding({ renderingProvider: actor(NP) }, codingArgs, NP2, null).record;
  assert.equal(plain.renderingProvider.id, 'np2');
});

// ---- the encounter view's orders carry their signature --------------------
test('the encounter view passes this visit\'s signature to every order it lists', () => {
  assert.match(SERVER, /orders: \(ctx\.orders \|\| \[\]\)\.map\(o => orderForViewer\(o, req\.user, ctx\.attestation \? \[ctx\.attestation\] : \[\]\)\)/);
  assert.match(SERVER, /canChangeRendering: !ctx\.closed/);
});

test('the page offers the change only when the server allows it, and calls the route', () => {
  assert.match(PAGE, /d\.canChangeRendering && \(d\.renderingOptions \|\| \[\]\)\.length > 0/);
  assert.match(PAGE, /setRenderingClinician: \(id, euuid, userId\) => authedFetch\(`\/api\/clinical\/patients\/\$\{id\}\/encounters\/\$\{euuid\}\/rendering-clinician`/);
});

// ---- the orders-only title follows the rendering clinician (2026-12-08) ----
const buildTitle = () => {
  const src = slice('const ORDERS_ONLY_REASON = ', 'const todaysOrdersOnlyVisit');
  // eslint-disable-next-line no-new-func
  return new Function('clinicalNotes', 'clinicalRepo', `${src}\nreturn { ordersOnlyTitleFor, retitleOrdersOnlyVisit };`)(clinicalNotes, clinicalRepo);
};
const fakeEmr = (fail) => { const calls = []; return { calls, updateEncounter: async (p, e, f) => { if (fail) throw new Error('refused'); calls.push({ p, e, f }); return {}; } }; };
const CLIENT = { openEmrPatientId: 'pu1' };

test('an orders-only title names the rendering clinician with credential and NPI', () => {
  const { ordersOnlyTitleFor } = buildTitle();
  assert.equal(ordersOnlyTitleFor(actor({ ...NP, licenseLevel: 'FNP' })), 'Orders only — Nurse Practitioner, FNP (NPI 1234567893)');
});

test('the title is rewritten on an orders-only visit, never on one with a note', async () => {
  const { retitleOrdersOnlyVisit } = buildTitle();
  const emr = fakeEmr();
  assert.equal(await retitleOrdersOnlyVisit(emr, CLIENT, { ...ordersOnly(ADMIN), encounterUuid: 'e1' }, actor(NP), []), true);
  assert.deepEqual(emr.calls, [{ p: 'pu1', e: 'e1', f: { reason: 'Orders only — Nurse Practitioner (NPI 1234567893)' } }]);
  assert.equal(await retitleOrdersOnlyVisit(emr, CLIENT, { ...ordersOnly(ADMIN), encounterUuid: 'e1', note: { cc: 'x' } }, actor(NP), []), false);
  assert.equal(await retitleOrdersOnlyVisit(emr, CLIENT, { ...ordersOnly(ADMIN), encounterUuid: 'e1', ordersOnly: false }, actor(NP), []), false);
  assert.equal(emr.calls.length, 1);
});

test('a refused title rewrite is a warning, never a failed save', async () => {
  const { retitleOrdersOnlyVisit } = buildTitle();
  const warnings = [];
  assert.equal(await retitleOrdersOnlyVisit(fakeEmr(true), CLIENT, { ...ordersOnly(ADMIN), encounterUuid: 'e1' }, actor(NP), warnings), false);
  assert.match(warnings[0], /still names the earlier clinician/);
});

test('changing the clinician, the order default and signing each rewrite the title', () => {
  const route = slice("app.put('/api/clinical/patients/:clientId/encounters/:euuid/rendering-clinician'", 'let placeOrderHandler');
  assert.match(route, /retitleOrdersOnlyVisit\(ctx\.emr, ctx\.client, record, record\.renderingProvider/);
  const place = slice('const swapTo = await renderingDefaultForOrder', 'const syncWarning');
  assert.match(place, /retitleOrdersOnlyVisit\(ctx\.emr, ctx\.client, ctx\.record, ctx\.record\.renderingProvider/);
  const sign = slice('const attestation = clinicalRepo.buildOrdersOnlyAttestation', 'orders_only_signed');
  assert.match(sign, /\n\s*await retitleOrdersOnlyVisit\(ctx\.emr, ctx\.client, \{ \.\.\.record, note: null \}, record\.renderingProvider/);
});

test('the encounter update sends the encounter\'s own provider as author, never "unknown"', async () => {
  const openemr = require('../openemr');
  openemr.setTokenProvider(async () => ({ accessToken: 't', emrUser: { username: null } }));
  const realFetch = global.fetch;
  const puts = [];
  global.fetch = async (url, opts) => {
    const json = (o) => ({ status: 200, text: async () => JSON.stringify(o) });
    if (opts.method === 'GET') return json({ data: [{ eid: 9, provider_username: 'bethel', reason: 'Orders only — Bianca Ume (NPI not on file)' }] });
    puts.push(JSON.parse(opts.body));
    return json({ data: [{ eid: 9 }] });
  };
  try {
    await openemr.forActor({ id: 'u1' }).updateEncounter('pu1', 'eu1', { reason: 'Orders only — Bethel' });
    assert.equal(puts[0].user, 'bethel');
    assert.equal(puts[0].reason, 'Orders only — Bethel');
    global.fetch = async (url, opts) => ({ status: 200, text: async () => JSON.stringify(opts.method === 'GET' ? { data: [{ eid: 9 }] } : { data: [] }) });
    await assert.rejects(openemr.forActor({ id: 'u1' }).updateEncounter('pu1', 'eu1', { reason: 'x' }), /Could not tell who authored/);
  } finally { global.fetch = realFetch; }
});

test('with no username on the row or token, the encounter provider\'s OpenEMR username is looked up, then the configured fallback', async () => {
  const openemr = require('../openemr');
  const config = require('../config');
  openemr.setTokenProvider(async () => ({ accessToken: 't', emrUser: { username: null } }));
  const realFetch = global.fetch;
  const puts = [];
  let practitioners = [{ id: 4, username: 'someone' }, { id: 5, username: 'bgodwins' }];
  global.fetch = async (url, opts) => {
    const json = (o, status = 200) => ({ status, text: async () => JSON.stringify(o) });
    if (opts.method === 'GET' && /practitioner/.test(String(url))) return practitioners ? json({ data: practitioners }) : json({ message: 'denied' }, 403);
    if (opts.method === 'GET') return json({ data: [{ eid: 9, provider_id: 5 }] });
    puts.push(JSON.parse(opts.body));
    return json({ data: [{ eid: 9 }] });
  };
  const saved = process.env.OPENEMR_ENCOUNTER_AUTHOR;
  assert.ok(!config.OPENEMR.ENCOUNTER_AUTHOR, 'test needs the config value unset');
  try {
    await openemr.forActor({ id: 'u1' }).updateEncounter('pu1', 'eu1', { reason: 'r' });
    assert.equal(puts[0].user, 'bgodwins');
    practitioners = null;
    process.env.OPENEMR_ENCOUNTER_AUTHOR = 'gfcadmin';
    await openemr.forActor({ id: 'u1' }).updateEncounter('pu1', 'eu1', { reason: 'r' });
    assert.equal(puts[1].user, 'gfcadmin');
    delete process.env.OPENEMR_ENCOUNTER_AUTHOR;
    await assert.rejects(openemr.forActor({ id: 'u1' }).updateEncounter('pu1', 'eu1', { reason: 'r' }), /tried: encounter row; signed-in token; your user record \(OpenEMR username blank\); encounter provider's user record; practitioner list \(403\); OPENEMR_ENCOUNTER_AUTHOR unset/);
  } finally { global.fetch = realFetch; if (saved === undefined) delete process.env.OPENEMR_ENCOUNTER_AUTHOR; else process.env.OPENEMR_ENCOUNTER_AUTHOR = saved; }
});

test('the acting user\'s recorded OpenEMR username, then the encounter provider\'s, is sent as author', async () => {
  const openemr = require('../openemr');
  openemr.setTokenProvider(async () => ({ accessToken: 't', emrUser: { username: null } }));
  const realFetch = global.fetch;
  const puts = [];
  global.fetch = async (url, opts) => {
    const json = (o, status = 200) => ({ status, text: async () => JSON.stringify(o) });
    if (opts.method === 'GET' && /practitioner/.test(String(url))) return json({ message: 'denied' }, 403);
    if (opts.method === 'GET') return json({ data: [{ eid: 9, provider_id: 5 }] });
    puts.push(JSON.parse(opts.body));
    return json({ data: [{ eid: 9 }] });
  };
  try {
    await openemr.forActor({ id: 'u1', openEmrUsername: 'admin' }).updateEncounter('pu1', 'eu1', { reason: 'r' });
    assert.equal(puts[0].user, 'admin');
    openemr.setProviderUsernameLookup(async (id) => (id === '5' ? 'bgodwins' : null));
    await openemr.forActor({ id: 'u1' }).updateEncounter('pu1', 'eu1', { reason: 'r' });
    assert.equal(puts[1].user, 'bgodwins');
  } finally { global.fetch = realFetch; openemr.setProviderUsernameLookup(null); }
});

test('the user form keeps an OpenEMR username and the server trims it to a safe login name', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const m = src.match(/function normalizeOpenEmrUsername\(v\) \{[\s\S]*?\n\}/);
  // eslint-disable-next-line no-new-func
  const norm = new Function(`${m[0]}; return normalizeOpenEmrUsername;`)();
  assert.equal(norm('  admin '), 'admin');
  assert.equal(norm('b godwins'), null);
  assert.equal(norm(''), null);
  assert.match(src, /openEmrUsername: u\.openEmrUsername \|\| null/);
  assert.match(src, /users\[idx\]\.openEmrUsername = normalizeOpenEmrUsername\(openEmrUsername\)/);
  const hub = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin-hub.html'), 'utf8');
  assert.match(hub, /openEmrUsername: user\.openEmrUsername \|\| ''/);
  // Shown for every staff account, Super Admin included, not only clinicians.
  const field = hub.indexOf('OpenEMR username</label>');
  const guard = hub.lastIndexOf("{!['client', 'family', 'vendor'].includes(formData.role) && (", field);
  assert.ok(guard > 0 && field - guard < 200, 'username field sits under the staff-wide guard');
});

test('a stale orders-only title is corrected when a clinical writer opens the visit', () => {
  const src = slice('const ORDERS_ONLY_REASON = ', 'const todaysOrdersOnlyVisit');
  // eslint-disable-next-line no-new-func
  const { staleOrdersOnlyTitle } = new Function('clinicalNotes', 'clinicalRepo', `${src}\nreturn { staleOrdersOnlyTitle };`)(clinicalNotes, clinicalRepo);
  const rec = { ordersOnly: true, renderingProvider: actor(NP) };
  assert.equal(staleOrdersOnlyTitle(rec, 'Orders only — Bianca Ume (NPI not on file)'), true);
  assert.equal(staleOrdersOnlyTitle(rec, 'Orders only — Nurse Practitioner (NPI 1234567893)'), false);
  assert.equal(staleOrdersOnlyTitle({ ...rec, note: { cc: 'x' } }, 'Orders only — Bianca Ume'), false);
  assert.equal(staleOrdersOnlyTitle(rec, 'Follow-up — Bianca Ume'), false);
  const view = slice("app.get('/api/clinical/patients/:clientId/encounters/:euuid', authenticateToken", 'let narrative = []');
  assert.match(view, /const stale = staleOrdersOnlyTitle\(record, emrRow\.reason\)/);
  assert.match(view, /titleHeal\.ok = await retitleOrdersOnlyVisit\(emr, client, record, record\.renderingProvider, warns\)/);
  assert.match(view, /if \(titleHeal\.ok\) emrRow\.reason = ordersOnlyTitleFor/);
});

test('a credential already in the name is not added twice', () => {
  const g = { name: 'Dinesh Gandhi, MD', licenseLevel: 'MD', npi: '1234567893' };
  assert.equal(clinicalRepo.actorStamp(g), 'Dinesh Gandhi, MD (NPI 1234567893)');
  assert.equal(clinicalRepo.actorStamp({ ...g, name: 'Dinesh Gandhi' }), 'Dinesh Gandhi, MD (NPI 1234567893)');
  assert.equal(clinicalRepo.nameWithCredential('Dinesh Gandhi, MD', 'MD'), 'Dinesh Gandhi, MD');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), /map\.set\(String\(u\.openEmrProviderId\), clinicalRepo\.nameWithCredential\(u\.name, u\.licenseLevel\)\)/);
  const shared = fs.readFileSync(path.join(__dirname, '..', 'public', 'components', 'claim-shared.jsx'), 'utf8');
  assert.match(shared, /const npiLabel = \(p\) => p \? `\$\{p\.name \|\| '—'\}\$\{credSuffix\(p\.name, p\.licenseLevel\)\}/);
});
