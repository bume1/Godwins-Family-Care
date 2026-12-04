// scripts/verify_coverage_emr_filer.js — who files coverage in OpenEMR
// (owner, 2026-12-04). Real app, in-memory store, OpenEMR stubbed. TEST DATA.
// A care coordinator records the Availity check and never reaches OpenEMR;
// the Super Admin (or a manager or billing person with an OpenEMR sign-in)
// files the verified coverage afterwards without re-running the check.
process.env.PORT = process.env.PORT || '4792';
const path = require('path');
const bcrypt = require(path.join(__dirname, '..', 'node_modules', 'bcryptjs'));
const env = require('./demo/demo_env');
const openemr = require('../openemr');

const writes = [];
openemr.isConfigured = () => true;
openemr.forActor = (actor) => ({
  listInsuranceCompanies: async () => [{ id: '7', name: 'Medicare Part B Georgia (TEST)' }],
  writePatientInsurance: async (pid, row) => { writes.push({ by: actor.id, pid, row }); return { uuid: 'INSUUID1' }; }
});

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FAIL', m); } };

(async () => {
  const pw = await bcrypt.hash('TestPass!2026', 4);
  env.STORE.set('users', [
    { id: 'c_cov_1', role: 'client', name: 'Test Client', email: 'cov.client@example.test', password: pw, enrollmentStatus: 'enrolled', serviceLine: 'IHPC', openEmrPatientId: 'PUUID1',
      intake: { dob: '1948-03-02', address: { street: '100 Test Lane', city: 'Atlanta', state: 'GA', zip: '30339' }, medicare: { id: '1EG4TE5MK72', coverageStart: '2024-01-01' } } }
  ]);
  const { call, login, STORE } = await env.boot();
  await new Promise(r => setTimeout(r, 1500));
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  await call('POST', '/api/users', a.token, { name: 'Riley Brooks', email: 'riley.brooks@example.test', password: 'TestPass!2026', accountType: 'coordinator', sendWelcomeEmail: false });
  const co = await login('riley.brooks@example.test', 'TestPass!2026');

  console.log('Care coordinator');
  let r = await call('GET', '/api/clinical/patients/c_cov_1/insurance', co.token);
  ok(r.status === 200 && r.body.canFileToEmr === false, `coordinator reads the card and is not an OpenEMR filer (${r.status})`);
  r = await call('POST', '/api/clinical/patients/c_cov_1/insurance-verification', co.token,
    { rank: 'primary', status: 'verified', method: 'availity_portal', planTypeAsFound: 'medicare_ffs', payerAsFound: 'Medicare Part B Georgia', checkedAt: '2026-12-04', openEmrInsuranceCompanyId: '7' });
  ok(r.status === 200 && r.body.verification.status === 'verified', 'coordinator records the Availity check');
  ok(!r.body.verification.emrInsurance && writes.length === 0, 'nothing was written to OpenEMR under the coordinator');
  ok((r.body.warnings || []).some(w => /done by billing/.test(w)), 'the coordinator is told billing files it');
  r = await call('POST', '/api/clinical/patients/c_cov_1/insurance-verification/primary/openemr', co.token, { openEmrInsuranceCompanyId: '7' });
  ok(r.status === 403 && r.body.code === 'EMR_FILER_ONLY', `coordinator cannot use the filing route (${r.status})`);

  console.log('Billing (Super Admin)');
  r = await call('GET', '/api/clinical/patients/c_cov_1/insurance', a.token);
  ok(r.status === 200 && r.body.canFileToEmr === true, 'admin is an OpenEMR filer');
  r = await call('POST', '/api/clinical/patients/c_cov_1/insurance-verification/primary/openemr', a.token, {});
  ok(r.status === 400 && r.body.code === 'EMR_COMPANY_REQUIRED', 'a company must be chosen');
  r = await call('POST', '/api/clinical/patients/c_cov_1/insurance-verification/primary/openemr', a.token, { openEmrInsuranceCompanyId: '7' });
  if (r.status !== 200) console.log(JSON.stringify(r.body).slice(0,400));
  ok(r.status === 200 && writes.length === 1 && writes[0].by !== co.user?.id && writes[0].pid === 'PUUID1', `filed on the chart under the admin's sign-in (${r.status})`);
  const stored = STORE.get('users').find(u => u.id === 'c_cov_1').insuranceVerification.primary;
  ok(stored.status === 'verified' && stored.payerAsFound === 'Medicare Part B Georgia' && stored.emrInsurance.written === true, "the coordinator's check is kept and now carries the OpenEMR row");

  console.log('Not verified');
  await call('POST', '/api/clinical/patients/c_cov_1/insurance-verification', co.token,
    { rank: 'primary', status: 'inactive', method: 'availity_portal', planTypeAsFound: 'medicare_ffs', payerAsFound: 'Medicare', checkedAt: '2026-12-04' });
  r = await call('POST', '/api/clinical/patients/c_cov_1/insurance-verification/primary/openemr', a.token, { openEmrInsuranceCompanyId: '7' });
  ok(r.status === 409 && r.body.code === 'INSURANCE_NOT_VERIFIED' && writes.length === 1, 'inactive coverage is refused before any write');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
