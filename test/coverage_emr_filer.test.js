// Who files coverage in OpenEMR (owner, 2026-12-04): only the Super Admin,
// managers and the billing person have OpenEMR accounts. A care coordinator
// records the Availity check in the app and never touches OpenEMR.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin-enrollment.html'), 'utf8');

const sliceFn = (name) => {
  const start = server.indexOf(`const ${name} = async`);
  assert.ok(start > -1, `${name} not found`);
  const end = server.indexOf('\n};\n', start);
  return server.slice(start, end + 3);
};

const build = (deps) => {
  const src = sliceFn('mayFileCoverageToEmr');
  // eslint-disable-next-line no-new-func
  return new Function('openemr', 'accountTypes', 'emrAuth', `${src}\nreturn mayFileCoverageToEmr;`)(deps.openemr, deps.accountTypes, deps.emrAuth);
};
const accountTypes = { accountTypeOf: (u) => u.type };
const emrAuthFor = (connected) => ({ statusFor: async () => ({ connected }) });
const configured = { isConfigured: () => true };

test('a coordinator without an OpenEMR sign-in cannot file coverage; admin and manager can', async () => {
  const f = build({ openemr: configured, accountTypes, emrAuth: emrAuthFor(false) });
  assert.strictEqual(await f({ id: 'c', type: 'coordinator' }), false);
  assert.strictEqual(await f({ id: 'a', type: 'admin' }), true);
  assert.strictEqual(await f({ id: 'm', type: 'manager' }), true);
});

test('a billing person with a connected OpenEMR sign-in can file, whatever the account type', async () => {
  const f = build({ openemr: configured, accountTypes, emrAuth: emrAuthFor(true) });
  assert.strictEqual(await f({ id: 'b', type: 'coordinator' }), true);
});

test('nobody files when OpenEMR is not configured, and a failed status read is a no', async () => {
  const off = build({ openemr: { isConfigured: () => false }, accountTypes, emrAuth: emrAuthFor(true) });
  assert.strictEqual(await off({ id: 'a', type: 'admin' }), false);
  const broken = build({ openemr: configured, accountTypes, emrAuth: { statusFor: async () => { throw new Error('x'); } } });
  assert.strictEqual(await broken({ id: 'c', type: 'coordinator' }), false);
});

test('the check route asks before writing to OpenEMR, and the filing route refuses a non-filer before any write', () => {
  const check = server.indexOf("if (companyId && v.status === 'verified') {");
  const gate = server.indexOf('mayFileCoverageToEmr(req.user)', check);
  const write = server.indexOf('fileCoverageToEmr({', check);
  assert.ok(check > -1 && gate > check && write > gate);
  const route = server.indexOf("/insurance-verification/:rank/openemr'");
  assert.ok(route > -1, 'billing filing route exists');
  const r403 = server.indexOf("code: 'EMR_FILER_ONLY'", route);
  const notVerified = server.indexOf("code: 'INSURANCE_NOT_VERIFIED'", route);
  const rWrite = server.indexOf('fileCoverageToEmr({', route);
  assert.ok(r403 > route && rWrite > r403 && rWrite > notVerified, 'refusals come before the write');
  assert.match(server.slice(route - 200, route + 200), /requireBilling/);
});

test('the eligibility card hides the OpenEMR field from a non-filer and tells them billing files it', () => {
  assert.match(page, /\{data\.canFileToEmr && <div><label className="label">OpenEMR insurance company<\/label>/);
  assert.match(page, /Waiting on billing to file this coverage in OpenEMR/);
  assert.match(page, />File in OpenEMR</);
  assert.match(server, /canFileToEmr: await mayFileCoverageToEmr\(req\.user\)/);
});
