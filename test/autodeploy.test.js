'use strict';
// deploy/autodeploy.sh, run for real against a throwaway git "origin", a
// clone standing in for /opt/gfc/app, and a stub docker that "deploys" by
// writing the healthz answer the real app would give.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'deploy', 'autodeploy.sh');
const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;
const skip = !(has('git') && has('flock') && has('curl')) && 'needs git, flock and curl';

function sh(cwd, ...args) { return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim(); }

function setup({ buildFails = false, healthReports = true, viaContainer = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autodeploy-'));
  const origin = path.join(root, 'origin.git');
  const seed = path.join(root, 'seed');
  const app = path.join(root, 'app');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, seed]);
  fs.writeFileSync(path.join(seed, 'server.js'), 'v1\n');
  sh(seed, 'add', '.'); sh(seed, 'commit', '-qm', 'v1'); sh(seed, 'push', '-q', 'origin', 'HEAD:main');
  execFileSync('git', ['clone', '-q', origin, app]);
  const health = path.join(root, 'healthz.json');
  const calls = path.join(root, 'docker-calls');
  const docker = path.join(root, 'docker');
  fs.writeFileSync(docker, `#!/bin/sh
if [ "$2" = "exec" ]; then echo "$*" >> "${calls}.exec"; cat "${health}"; exit $?; fi
echo "$*" >> "${calls}"
${buildFails ? 'exit 1' : ''}
${healthReports ? `printf '{"ok":true,"version":"%s"}' "$(cat "${app}/BUILD_SHA")" > "${health}"` : ''}
`, { mode: 0o755 });
  const env = { ...process.env, APP_DIR: app, DOCKER: docker, ...(viaContainer ? {} : { HEALTH_URL: 'file://' + health }),
    LOCK_FILE: path.join(root, 'lock'), HEALTH_TRIES: '2', HEALTH_WAIT: '0' };
  const run = () => spawnSync('bash', [SCRIPT], { env, encoding: 'utf8' });
  const push = (name) => { fs.writeFileSync(path.join(seed, 'server.js'), name + '\n'); sh(seed, 'commit', '-qam', name); sh(seed, 'push', '-q', 'origin', 'HEAD:main'); return sh(seed, 'rev-parse', 'HEAD'); };
  const builds = () => fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').length : 0;
  const execs = () => fs.existsSync(calls + '.exec') ? fs.readFileSync(calls + '.exec', 'utf8') : '';
  return { root, app, run, push, builds, health, execs };
}

test('first run deploys the current commit and reports it live', { skip }, () => {
  const t = setup();
  const r = t.run();
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /LIVE/);
  assert.strictEqual(t.builds(), 1);
  assert.strictEqual(fs.readFileSync(path.join(t.app, 'BUILD_SHA'), 'utf8').trim(), sh(t.app, 'rev-parse', 'HEAD'));
});

test('by default health is read from inside the app container, not a host port', { skip }, () => {
  const t = setup({ viaContainer: true });
  const r = t.run();
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /LIVE/);
  assert.match(t.execs(), /compose exec -T app wget -qO- -T 5 http:\/\/127\.0\.0\.1:3000\/healthz/);
});

test('nothing new means no rebuild', { skip }, () => {
  const t = setup();
  t.run();
  const r = t.run();
  assert.strictEqual(r.status, 0);
  assert.strictEqual(t.builds(), 1, 'a second run with no new commit must not build');
});

test('a merge to main is pulled, built and confirmed live', { skip }, () => {
  const t = setup();
  t.run();
  const sha = t.push('v2');
  const r = t.run();
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(sh(t.app, 'rev-parse', 'HEAD'), sha);
  assert.strictEqual(fs.readFileSync(path.join(t.app, 'server.js'), 'utf8'), 'v2\n');
  assert.match(r.stdout, new RegExp('LIVE ' + sha.slice(0, 7)));
  assert.strictEqual(t.builds(), 2);
});

test('local edits on the server are never overwritten', { skip }, () => {
  const t = setup();
  t.run();
  fs.writeFileSync(path.join(t.app, 'server.js'), 'hand edit\n');
  t.push('v2');
  const r = t.run();
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout, /REFUSED/);
  assert.strictEqual(fs.readFileSync(path.join(t.app, 'server.js'), 'utf8'), 'hand edit\n');
  assert.strictEqual(t.builds(), 1);
});

test('a failed build leaves the previous version recorded and exits non-zero', { skip }, () => {
  const t = setup({ buildFails: true });
  const r = t.run();
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout, /BUILD FAILED/);
  assert.strictEqual(fs.readFileSync(path.join(t.app, 'BUILD_SHA'), 'utf8').trim(), '');
});

test('a build the app never reports is not called live', { skip }, () => {
  const t = setup({ healthReports: false });
  const r = t.run();
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout, /WARNING/);
  assert.doesNotMatch(r.stdout, /LIVE/);
});

test('a second run while one is in progress is skipped, not doubled', { skip }, () => {
  const t = setup();
  const lock = path.join(t.root, 'lock');
  const holder = spawnSync('bash', ['-c', `flock "${lock}" sleep 2 & sleep 0.3; LOCK_FILE="${lock}" APP_DIR=x bash "${SCRIPT}"; wait`], { encoding: 'utf8' });
  assert.match(holder.stdout, /another deploy is still running/);
});

test('/healthz reports the deployed commit', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(src, /version: BUILD_SHA/);
  assert.match(src, /readFileSync\(path\.join\(__dirname, 'BUILD_SHA'\)/);
  const ignore = fs.readFileSync(path.join(__dirname, '..', '.dockerignore'), 'utf8').split('\n').map(s => s.trim());
  assert.ok(!ignore.includes('BUILD_SHA'), 'BUILD_SHA must reach the image');
  assert.ok(fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8').includes('BUILD_SHA'));
});
