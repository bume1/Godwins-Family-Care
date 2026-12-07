// End-to-end check of the Dec 4 2026 module map: each role's training list,
// the manager who is also the care coordinator, the PSYCH credential, credit
// from TRN-004, and the office Library grouped by SOP code or by role.
// Boots the REAL app on an in-memory store with made-up people. TEST DATA ONLY.
// Run: node scripts/demo/verify_module_realign.js <outDir>
const fs = require('fs'); const path = require('path');
const env = require('./demo_env');
const OUT = process.argv[2] || path.join(__dirname, 'out');
const ok = (c, m) => { if (!c) { console.log('FAIL -', m); process.exitCode = 1; } else console.log('ok -', m); };
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const { call, login, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const people = [
    ['Morgan Hale', 'morgan.hale@example.com', 'manager', { accountTypes: ['manager', 'coordinator'] }],
    ['Casey Moore', 'casey.moore@example.com', 'manager', {}],
    ['Riley Brooks', 'riley.brooks@example.com', 'coordinator', {}],
    ['Avery Lane', 'avery.lane@example.com', 'rn', {}],
    ['Sam Ortiz', 'sam.ortiz@example.com', 'lcsw', {}],
    ['Drew Patel', 'drew.patel@example.com', 'lmsw', {}],
    ['Jordan Ellis', 'jordan.ellis@example.com', 'provider', {}],
    ['Quinn Rivera', 'quinn.rivera@example.com', 'provider', {}],
    ['Tasha Reed', 'tasha.reed@example.com', 'caregiver', { licenseLevel: 'cna' }]
  ];
  for (const [name, email, accountType, extra] of people) {
    const r = await call('POST', '/api/users', a.token, Object.assign({ name, email, password: 'DemoPass!2026', accountType, sendWelcomeEmail: false }, extra));
    if (r.status >= 300) throw new Error(`${email}: ${JSON.stringify(r.body)}`);
  }
  env.settleUsers();
  const users = STORE.get('users');
  users.forEach(u => { u.welcomeDone = true; const p = people.find(x => x[1] === u.email); if (p && p[3].clinicalRole) u.clinicalRole = p[3].clinicalRole; });
  STORE.set('users', users);
  const idOf = (email) => STORE.get('users').find(u => u.email === email).id;
  const credentials = { 'jordan.ellis@example.com': ['FNP'], 'quinn.rivera@example.com': ['FNP', 'PSYCH'], 'sam.ortiz@example.com': ['LCSW'], 'drew.patel@example.com': ['LMSW'], 'avery.lane@example.com': ['RN'] };
  const modsFor = async (email) => {
    const inputs = credentials[email] ? { serviceLines: ['PRIVATE_PAY'], credentials: credentials[email] } : {};
    const put = await call('PUT', `/api/onboarding/admin/people/${idOf(email)}/inputs`, a.token, inputs);
    if (put.status >= 300) console.log('  inputs', email, put.status, JSON.stringify(put.body).slice(0, 200));
    const l = await login(email, 'DemoPass!2026');
    const me = await call('GET', '/api/onboarding/me', l.token);
    const mods = ((me.body && me.body.track && me.body.track.modules) || []);
    return { mods, ids: mods.map(m => m.id), token: l.token };
  };
  const report = {};
  for (const [, email] of people) { const r = await modsFor(email); report[email] = r.ids; console.log(`  ${email}: ${r.ids.join(' ')}`); }
  const has = (email, ...ids) => ids.every(i => report[email].includes(i));
  const lacks = (email, ...ids) => ids.every(i => !report[email].includes(i));
  const everyone = ['TRN-010', 'TRN-011', 'TRN-012', 'TRN-013', 'TRN-014'];
  for (const [, email] of people) ok(has(email, ...everyone) && lacks(email, 'TRN-004', 'TRN-007'), `${email} has TRN-010 to 014, not TRN-004 or 007`);
  ok(has('morgan.hale@example.com', 'TRN-701', 'TRN-702', 'TRN-601'), 'manager who is also coordinator gets the coordinator and office modules');
  ok(has('casey.moore@example.com', 'TRN-601') && lacks('casey.moore@example.com', 'TRN-701'), 'a plain manager gets office modules, not coordinator ones');
  ok(has('riley.brooks@example.com', 'TRN-701', 'TRN-702') && lacks('riley.brooks@example.com', 'TRN-601'), 'coordinator gets 701 and 702, not office modules');
  ok(has('avery.lane@example.com', 'TRN-201', 'TRN-210', 'TRN-218', 'TRN-223') && lacks('avery.lane@example.com', 'TRN-212', 'TRN-215'), 'RN gets the RN clinical set, not psych or billing');
  ok(has('sam.ortiz@example.com', 'TRN-211', 'TRN-222') && lacks('sam.ortiz@example.com', 'TRN-206', 'TRN-207', 'TRN-208', 'TRN-221'), 'LCSW: TRN-211 and social work notes, no prescribing or bag technique');
  ok(has('drew.patel@example.com', 'TRN-211', 'TRN-222') && lacks('drew.patel@example.com', 'TRN-215', 'TRN-207'), 'LMSW: TRN-211, no billing or prescribing');
  ok(has('jordan.ellis@example.com', 'TRN-207', 'TRN-221') && lacks('jordan.ellis@example.com', 'TRN-211', 'TRN-212'), 'provider without PSYCH: no psych modules');
  ok(has('quinn.rivera@example.com', 'TRN-211', 'TRN-212'), 'provider with PSYCH gets TRN-211 and TRN-212');
  ok(has('tasha.reed@example.com', 'TRN-501', 'TRN-502') && lacks('tasha.reed@example.com', 'TRN-201', 'TRN-601'), 'caregiver gets caregiver modules only');

  // Credit from TRN-004: someone who finished the old tour is done with all five.
  const recs = STORE.get('onboarding_records') || [];
  const rec = recs.find(r => r.userId === idOf('avery.lane@example.com') || r.user_id === idOf('avery.lane@example.com'));
  ok(!!rec, 'Avery has an onboarding record');
  if (rec) { rec.training = Object.assign({}, rec.training, { 'TRN-004': { completedAt: '2026-11-20T15:00:00Z', version: '1' } }); STORE.set('onboarding_records', recs); }
  const after = await modsFor('avery.lane@example.com');
  const done = (m) => !!(m && (m.complete || m.completedAt || (m.state && m.state.complete) || m.status === 'COMPLETE'));
  for (const id of everyone) ok(done(after.mods.find(m => m.id === id)), `${id} credited from TRN-004`);
  ok(!done(after.mods.find(m => m.id === 'TRN-201')), 'credit does not spill onto other modules');
  console.log('  sample module shape:', JSON.stringify(after.mods.find(m => m.id === 'TRN-010')).slice(0, 300));

  // Office Library: code grouping data.
  const lib = await call('GET', '/api/onboarding/admin/library', a.token);
  const by = (id) => lib.body.modules.find(m => m.id === id);
  ok(by('TRN-701').sopCode === 'ORD' && by('TRN-221').sopCode === 'RX' && by('TRN-010').sopCode === 'ACC', 'library modules carry their SOP code');
  ok((by('TRN-701').forTypes || []).join() === 'coordinator', `TRN-701 forTypes ${by('TRN-701').forTypes}`);
  fs.writeFileSync(path.join(OUT, 'role_report.json'), JSON.stringify(report, null, 2));
  process.exit(process.exitCode || 0);
})().catch(e => { console.error(e); process.exit(1); });
