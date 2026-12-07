// End-to-end check: the one table applies to EVERY current employee, whatever
// chapter their onboarding record was first set up in (owner, 2026-12-06:
// "it needs to be retroactive, so change all employees currently to be in
// alignment"). Boots the REAL app on an in-memory store with made-up people,
// sets two of them up in the wrong chapter the way an older record might be,
// and reads their checklist, Library and the office views back. TEST DATA ONLY.
// Run: node scripts/demo/verify_table_retroactive.js
const env = require('./demo_env');
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL -', m); } else console.log('ok -', m); };
const PW = 'DemoPass!2026';
(async () => {
  const { call, login, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  const mk = async (name, email, body) => {
    const r = await call('POST', '/api/users', a.token, Object.assign({ name, email, password: PW, sendWelcomeEmail: false }, body));
    if (r.status >= 300) throw new Error(`${email}: ${JSON.stringify(r.body)}`);
  };
  await mk('Nora Vale', 'nora.vale@example.com', { accountType: 'rn' });
  await mk('Owen Park', 'owen.park@example.com', { accountType: 'provider' });
  await mk('Ivy Chen', 'ivy.chen@example.com', { accountType: 'rn' });
  env.settleUsers();
  const users = STORE.get('users'); users.forEach(u => { u.welcomeDone = true; }); STORE.set('users', users);
  const idOf = (email) => STORE.get('users').find(u => u.email === email).id;
  // Nora (RN) set up as a clinician (chapter C); Owen (provider) set up in the
  // office chapter (F); Ivy (RN) set up the usual way (chapter B).
  const setup = { 'nora.vale@example.com': 'C', 'owen.park@example.com': 'F', 'ivy.chen@example.com': 'B' };
  for (const [e, ch] of Object.entries(setup)) {
    const r = await call('PUT', `/api/onboarding/admin/people/${idOf(e)}/inputs`, a.token, { chapter: ch, serviceLines: ['INSURED'] });
    ok(r.status < 300, `${e} set up in chapter ${ch}`);
  }
  const tok = {}; for (const e of Object.keys(setup)) tok[e] = (await login(e, PW)).token;
  const trainings = async (e) => (await call('GET', '/api/onboarding/me', tok[e])).body.track.modules.map(x => x.id);
  const lib = (await call('GET', '/api/onboarding/admin/library', a.token)).body.modules;
  const forTypes = (id) => (lib.find(m => m.id === id) || {}).forTypes || [];

  const nora = await trainings('nora.vale@example.com');
  const ivy = await trainings('ivy.chen@example.com');
  ok(['TRN-207', 'TRN-208', 'TRN-215', 'TRN-003'].every(id => !nora.includes(id)), 'Nora (RN, set up as a clinician) no longer gets prescriber-only trainings');
  ok(['TRN-201', 'TRN-202', 'TRN-221'].every(id => nora.includes(id)), 'Nora keeps the RN clinical set');
  ok(nora.slice().sort().join() === ivy.slice().sort().join(), `Nora and Ivy (both RN) now have the same trainings (${nora.length})`);
  for (const id of nora) ok(forTypes(id).includes('rn') || !forTypes(id).length, `${id}: the office Library also lists RN`);

  const owen = await trainings('owen.park@example.com');
  ok(['TRN-003', 'TRN-201', 'TRN-202', 'TRN-221'].every(id => owen.includes(id)), 'Owen (provider, set up in the office chapter) now gets the provider set');

  const ov = (await call('GET', `/api/onboarding/admin/people/${idOf('nora.vale@example.com')}`, a.token)).body;
  const ovIds = ((ov.track || {}).modules || []).map(m => m.id);
  ok(ovIds.slice().sort().join() === nora.slice().sort().join(), 'the office view of Nora shows the same trainings she sees');
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
