import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  ARCHIVE_URL,
  CHANGELOG_URL,
  LATEST_URL,
  createUpdateChecker,
  fetchLatestVersion,
  installerNeed,
  isNewer,
  minimumNode,
  parseVersion,
  updateCommand,
  updateSource,
} from '../src/update.mjs';
import { tempHome } from './helpers.mjs';

function tempFile(t) {
  const dir = tempHome();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'update.json');
}

/** A clock that the test moves, and a GitHub that answers what the test says. */
function fakes() {
  const clock = { at: 1_000_000 };
  const github = { version: '0.4.0', node: '>=18', loginItem: 1, asked: 0, fail: null };
  return {
    clock,
    github,
    now: () => clock.at,
    fetchLatest: async () => {
      github.asked += 1;
      if (github.fail) throw github.fail;
      return { version: github.version, engines: { node: github.node }, agyPlus: { loginItem: github.loginItem } };
    },
  };
}

const HOUR = 3600_000;

test('versions are compared number by number, and only the form 1.2.3 counts', () => {
  assert.deepEqual(parseVersion('0.4.0'), [0, 4, 0]);
  assert.deepEqual(parseVersion('12.0.103'), [12, 0, 103]);
  for (const odd of ['0.4', '0.4.0.1', 'v0.4.0', '0.4.0-beta', ' 0.4.0', '', null, 4, ['0.4.0']]) assert.equal(parseVersion(odd), null, String(odd));
  assert.equal(isNewer('0.4.1', '0.4.0'), true);
  assert.equal(isNewer('0.10.0', '0.9.9'), true);
  assert.equal(isNewer('1.0.0', '0.99.99'), true);
  assert.equal(isNewer('0.4.0', '0.4.0'), false);
  // A copy that is ahead of GitHub (a development copy) is not told to go back.
  assert.equal(isNewer('0.4.0', '0.5.0'), false);
  assert.equal(isNewer('nonsense', '0.4.0'), false);
  assert.equal(isNewer('0.5.0', 'nonsense'), false);
});

test('the update command is the one-step installer of the system', () => {
  assert.equal(updateCommand('darwin'), 'curl -fsSL https://raw.githubusercontent.com/prefusify/agy-plus/main/install.sh | bash');
  assert.equal(updateCommand('win32'), 'irm https://raw.githubusercontent.com/prefusify/agy-plus/main/install.ps1 | iex');
  // The same lines as in the README, so that a user meets one command only.
  for (const file of ['README.md', 'README.en.md']) {
    const readme = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const platform of ['darwin', 'win32']) assert.ok(readme.includes(updateCommand(platform)), `${file}: ${platform}`);
  }
  assert.equal(LATEST_URL, 'https://raw.githubusercontent.com/prefusify/agy-plus/main/package.json');
  assert.equal(CHANGELOG_URL, 'https://github.com/prefusify/agy-plus/blob/main/CHANGELOG.md');
});

test('the version is read from package.json on GitHub, and nothing else is taken from the answer', async () => {
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push([url, init.headers['user-agent'], init.method]);
    return new Response(JSON.stringify({ name: 'agy-plus', version: '0.5.2', engines: { node: '>=20' }, agyPlus: { loginItem: 2 }, scripts: { postinstall: 'x' } }));
  };
  assert.deepEqual(await fetchLatestVersion({ fetchImpl }), { version: '0.5.2', engines: { node: '>=20' }, agyPlus: { loginItem: 2 } });
  // A plain GET that names nobody but the tool.
  assert.deepEqual(asked, [[LATEST_URL, 'agy-plus', undefined]]);

  await assert.rejects(fetchLatestVersion({ fetchImpl: async () => new Response('no', { status: 404 }) }), /HTTP 404/);
  await assert.rejects(fetchLatestVersion({ fetchImpl: async () => new Response('<html>') }), /not JSON/);
  await assert.rejects(fetchLatestVersion({ fetchImpl: async () => new Response('{"version":"latest"}') }), /no version number/);
  await assert.rejects(fetchLatestVersion({ fetchImpl: async () => new Response('null') }), /no version number/);
  await assert.rejects(fetchLatestVersion({ fetchImpl: async () => new Response(' '.repeat(5000)), maxBytes: 1000 }), /too large/);
  // Values of another shape are left out.
  const odd = await fetchLatestVersion({ fetchImpl: async () => new Response(JSON.stringify({ version: '1.0.0', engines: { node: 18 }, agyPlus: { loginItem: '2' } })) });
  assert.deepEqual(odd, { version: '1.0.0', engines: { node: null }, agyPlus: { loginItem: null } });
});

test('the first check runs at once, and the answer is asked for again after a day', async (t) => {
  const file = tempFile(t);
  const f = fakes();
  const logs = [];
  const checker = createUpdateChecker({ file, current: '0.4.0', fetchLatest: f.fetchLatest, now: f.now, log: (m) => logs.push(m), platform: 'darwin' });
  assert.deepEqual(checker.view(true), {
    enabled: true,
    current: '0.4.0',
    latest: null,
    available: false,
    installable: false,
    needs: null,
    checkedAt: null,
    checking: false,
    error: null,
    errorAt: null,
    platform: 'darwin',
    command: updateCommand('darwin'),
    changelog: CHANGELOG_URL,
  });

  checker.checkIfStale();
  // A second caller meanwhile does not ask a second time.
  checker.checkIfStale();
  assert.equal(checker.view(true).checking, true);
  assert.deepEqual(await checker.check(), { ok: true });
  assert.equal(f.github.asked, 1);
  let view = checker.view(true);
  assert.equal(view.checking, false);
  assert.equal(view.latest, '0.4.0');
  assert.equal(view.available, false);
  assert.equal(view.checkedAt, f.clock.at);
  assert.deepEqual(logs, ['update check: the newest version is 0.4.0, this is 0.4.0']);

  // Within a day nothing is asked.
  f.clock.at += 23 * HOUR;
  checker.checkIfStale();
  assert.equal(f.github.asked, 1);

  // A day later the new version is found.
  f.github.version = '0.4.1';
  f.clock.at += 2 * HOUR;
  checker.checkIfStale();
  await checker.check();
  assert.equal(f.github.asked, 2);
  view = checker.view(false);
  assert.equal(view.enabled, false);
  assert.equal(view.latest, '0.4.1');
  assert.equal(view.available, true);
});

test('a failed check is said in a few words and tried again after an hour', async (t) => {
  const file = tempFile(t);
  const f = fakes();
  const logs = [];
  const checker = createUpdateChecker({ file, current: '0.4.0', fetchLatest: f.fetchLatest, now: f.now, log: (m) => logs.push(m) });
  // What fetch says when the name cannot be looked up: the code is in the cause.
  f.github.fail = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) });
  assert.deepEqual(await checker.check(), { ok: false, error: 'fetch failed (ENOTFOUND)' });
  let view = checker.view(true);
  assert.equal(view.error, 'fetch failed (ENOTFOUND)');
  assert.equal(view.errorAt, f.clock.at);
  assert.equal(view.checkedAt, null);

  // Not again within the hour, and the same failure is logged once.
  f.clock.at += 30 * 60_000;
  checker.checkIfStale();
  assert.equal(f.github.asked, 1);
  f.clock.at += 31 * 60_000;
  checker.checkIfStale();
  // Waiting for it joins the check that runs; it does not ask once more.
  await checker.check();
  assert.equal(f.github.asked, 2);
  assert.equal(logs.filter((line) => line.includes('failed')).length, 1);

  // An answer without a version number is a failure too.
  f.github.fail = null;
  f.github.version = 'soon';
  assert.deepEqual(await checker.check(), { ok: false, error: 'the answer has no version number' });
  f.github.version = undefined;
  assert.deepEqual(await checker.check(), { ok: false, error: 'the answer has no version number' });

  // A success clears the failure.
  f.github.version = '0.4.0';
  assert.deepEqual(await checker.check(), { ok: true });
  view = checker.view(true);
  assert.equal(view.error, null);
  assert.equal(view.errorAt, null);
});

test('a check by hand that fails is tried again after an hour, also when the last answer is new', async (t) => {
  const file = tempFile(t);
  const f = fakes();
  const checker = createUpdateChecker({ file, current: '0.4.0', fetchLatest: f.fetchLatest, now: f.now });
  await checker.check();
  f.github.fail = new Error('offline');
  f.clock.at += HOUR;
  await checker.check();
  f.github.fail = null;
  f.clock.at += HOUR + 1;
  checker.checkIfStale();
  await checker.check();
  assert.equal(f.github.asked, 3);
  assert.equal(checker.view(true).error, null);
});

test('the answer survives a restart, and a clock that was put back asks again', async (t) => {
  const file = tempFile(t);
  const f = fakes();
  f.github.version = '0.5.0';
  await createUpdateChecker({ file, current: '0.4.0', fetchLatest: f.fetchLatest, now: f.now }).check();
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved, { source: LATEST_URL, latest: '0.5.0', node: '>=18', loginItem: 1, checkedAt: f.clock.at });

  // The next start knows the answer and does not ask within the day.
  const again = createUpdateChecker({ file, current: '0.4.0', fetchLatest: f.fetchLatest, now: f.now });
  assert.equal(again.view(true).available, true);
  again.checkIfStale();
  assert.equal(f.github.asked, 1);

  // After the update the same answer says: nothing newer.
  assert.equal(createUpdateChecker({ file, current: '0.5.0', fetchLatest: f.fetchLatest, now: f.now }).view(true).available, false);

  // The clock went back a day: the answer looks as if it came from the future, and is asked for again.
  f.clock.at -= 24 * HOUR;
  again.checkIfStale();
  await again.check();
  assert.equal(f.github.asked, 2);
});

test('a stored answer that is not in order is not used', (t) => {
  const file = tempFile(t);
  for (const text of ['not json', '{"latest":"x","checkedAt":1}', '{"latest":"0.5.0"}', '{"latest":"0.5.0","checkedAt":"yesterday"}', '[]']) {
    fs.writeFileSync(file, text);
    const view = createUpdateChecker({ file, current: '0.4.0' }).view(true);
    assert.equal(view.latest, null, text);
    assert.equal(view.checkedAt, null, text);
  }
});

test('a check that throws at once still ends, and the next one can run', async (t) => {
  const file = tempFile(t);
  let calls = 0;
  const checker = createUpdateChecker({
    file,
    current: '0.4.0',
    fetchLatest: () => {
      calls += 1;
      throw new Error('broken');
    },
  });
  assert.deepEqual(await checker.check(), { ok: false, error: 'broken' });
  assert.equal(checker.view(true).checking, false);
  assert.deepEqual(await checker.check(), { ok: false, error: 'broken' });
  assert.equal(calls, 2);
});

test('what a version needs that the update button cannot give', () => {
  assert.deepEqual(minimumNode('>=18'), [18, 0, 0]);
  assert.deepEqual(minimumNode('>= 20.6'), [20, 6, 0]);
  assert.deepEqual(minimumNode('>=22.1.3'), [22, 1, 3]);
  for (const odd of ['^20', '18', '>=18 <25', '', null, 18]) assert.equal(minimumNode(odd), null, String(odd));

  const pkg = (node, loginItem) => ({ engines: { node }, agyPlus: { loginItem } });
  assert.equal(installerNeed(pkg('>=18', 1), { loginItem: 1, nodeVersion: '18.0.0' }), null);
  assert.equal(installerNeed(pkg('>=20.6', 1), { loginItem: 1, nodeVersion: '20.5.9' }), 'node');
  // A range that cannot be read could need anything: only the installers are sure.
  assert.equal(installerNeed(pkg('^22', 1), { loginItem: 1, nodeVersion: '24.0.0' }), 'node');
  assert.equal(installerNeed(pkg('>=18', 2), { loginItem: 1, nodeVersion: '24.0.0' }), 'login-item');
  assert.equal(installerNeed({ engines: { node: '>=18' } }, { loginItem: 1, nodeVersion: '24.0.0' }), 'login-item');
});

test('a test of a whole update can name another place to update from', () => {
  assert.deepEqual(updateSource({}), { latest: LATEST_URL, archive: ARCHIVE_URL });
  assert.deepEqual(updateSource({ AGY_PLUS_UPDATE_FROM: 'http://127.0.0.1:8080/' }), {
    latest: 'http://127.0.0.1:8080/package.json',
    archive: 'http://127.0.0.1:8080/main.tar.gz',
  });
});

test('the update button is offered only where it can install the newer version', async (t) => {
  const file = tempFile(t);
  const f = fakes();
  const make = (options) => createUpdateChecker({ file, current: '0.4.0', loginItem: 1, nodeVersion: '20.0.0', fetchLatest: f.fetchLatest, now: f.now, ...options });
  f.github.version = '0.5.0';
  await make({ selfInstall: true }).check();
  let view = make({ selfInstall: true }).view(true);
  assert.deepEqual([view.available, view.installable, view.needs], [true, true, null]);
  // Not run from the installed program: the command only.
  view = make({ selfInstall: false }).view(true);
  assert.deepEqual([view.available, view.installable, view.needs], [true, false, null]);

  // What the newer version needs is kept with the answer, and judged against this Node.js.
  f.github.node = '>=22';
  await make({ selfInstall: true }).check();
  assert.deepEqual(make({ selfInstall: true }).view(true).needs, 'node');
  assert.equal(make({ selfInstall: true, nodeVersion: '22.4.0' }).view(true).installable, true);
  f.github.node = '>=18';
  f.github.loginItem = 2;
  await make({ selfInstall: true }).check();
  view = make({ selfInstall: true }).view(true);
  assert.deepEqual([view.installable, view.needs], [false, 'login-item']);

  // Nothing newer: nothing to install, and no reason given.
  f.github.version = '0.4.0';
  await make({ selfInstall: true }).check();
  view = make({ selfInstall: true }).view(true);
  assert.deepEqual([view.available, view.installable, view.needs], [false, false, null]);
});
