import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { parsePsLine, envFromPs, openEnv } from '../src/client.mjs';
import path from 'node:path';
import { DEFAULT_CONFIG, FEATURE_NAMES, dataDir, files, loadConfig, normalizeConfig, readConfig, removeObsoleteFiles, saveConfig } from '../src/config.mjs';
import { allOurEnv, applyEnv, clearEnv, oldEnv, ourEnv, ourUiEnv, readEnv } from '../src/env.mjs';
import { buildPlist, copyProgram, installedRoot } from '../src/launchd.mjs';
import { fakeRunner, tempHome } from './helpers.mjs';

const NO_FEATURES = { costPrices: false, uiChinese: false, chineseTitles: false, guidelinesOverride: false, slashCommandsOverride: false, progressNotes: false, videoAttachments: false };

function useTempHome(t) {
  const home = tempHome();
  const before = process.env.AGY_PLUS_HOME;
  process.env.AGY_PLUS_HOME = home;
  t.after(() => {
    if (before === undefined) delete process.env.AGY_PLUS_HOME;
    else process.env.AGY_PLUS_HOME = before;
    fs.rmSync(home, { recursive: true, force: true });
  });
  return home;
}

test('normalizeConfig fills defaults and drops what is not valid', () => {
  assert.deepEqual(normalizeConfig(null), { ...DEFAULT_CONFIG, flags: {} });
  const config = normalizeConfig({
    enabled: false,
    flags: { good: true, 'bad name': true, nested: { a: 1 }, n: 5 },
    // "ui" was the port of the web page that versions up to 0.2 had.
    ports: { cloudcode: 80, aicode: 50000, ui: 47930, devui: 'x' },
    upstreams: { cloudcode: 'ftp://example.com', aicode: 'https://example.com/some/path' },
    appPath: 'relative/Antigravity.app',
  });
  assert.equal(config.enabled, false);
  assert.deepEqual(config.flags, { good: true, n: 5 });
  assert.deepEqual(config.features, NO_FEATURES);
  assert.equal(config.pageLanguage, 'auto');
  assert.equal(normalizeConfig({ pageLanguage: 'en' }).pageLanguage, 'en');
  assert.equal(normalizeConfig({ pageLanguage: 'zh' }).pageLanguage, 'zh');
  for (const odd of ['EN', 'fr', true, null, ['en']]) assert.equal(normalizeConfig({ pageLanguage: odd }).pageLanguage, 'auto');
  assert.deepEqual(config.ports, {
    cloudcode: DEFAULT_CONFIG.ports.cloudcode,
    aicode: 50000,
    devui: DEFAULT_CONFIG.ports.devui,
  });
  assert.deepEqual(DEFAULT_CONFIG.ports, { cloudcode: 47931, aicode: 47932, devui: 47933 });
  assert.equal(config.upstreams.cloudcode, DEFAULT_CONFIG.upstreams.cloudcode);
  assert.equal(config.upstreams.aicode, 'https://example.com');
  assert.equal(config.appPath, DEFAULT_CONFIG.appPath);
});

test('the config is stored in the data directory, readable by the user only', (t) => {
  const home = useTempHome(t);
  assert.equal(dataDir(), home);
  assert.deepEqual(loadConfig().flags, {});
  saveConfig({ ...loadConfig(), flags: { a: true }, flagsChangedAt: 42 });
  assert.deepEqual(loadConfig().flags, { a: true });
  assert.equal(loadConfig().flagsChangedAt, 42);
  // Windows has no such modes; the data directory is in the user's profile.
  if (process.platform !== 'win32') assert.equal(fs.statSync(files.config()).mode & 0o777, 0o600);
  // A config file of an older version keeps its settings and loses the port that is gone.
  fs.writeFileSync(files.config(), JSON.stringify({ flags: { b: true }, ports: { cloudcode: 50001, aicode: 50002, ui: 50003, devui: 50004 } }));
  assert.deepEqual(loadConfig().flags, { b: true });
  assert.deepEqual(loadConfig().ports, { cloudcode: 50001, aicode: 50002, devui: 50004 });
});

test('the secret of the old web page is removed, and nothing else', (t) => {
  const home = useTempHome(t);
  saveConfig({ ...loadConfig(), flags: { a: true } });
  // Nothing to remove: no error.
  removeObsoleteFiles();
  fs.writeFileSync(`${home}/token`, 'a'.repeat(64), { mode: 0o600 });
  removeObsoleteFiles();
  assert.deepEqual(fs.readdirSync(home), ['config.json']);
  assert.equal(Object.hasOwn(files, 'token'), false);
});

test('a broken config file falls back to defaults', (t) => {
  useTempHome(t);
  fs.writeFileSync(files.config(), '{ not json');
  assert.deepEqual(loadConfig(), { ...DEFAULT_CONFIG, flags: {} });
});

test('a config file that cannot be read is told apart from one that is missing', (t) => {
  useTempHome(t);
  assert.equal(readConfig().status, 'missing');
  for (const text of ['{ not json', '[1, 2]', '"text"', 'null', '']) {
    fs.writeFileSync(files.config(), text);
    assert.equal(readConfig().status, 'invalid', text);
    assert.deepEqual(readConfig().config, { ...DEFAULT_CONFIG, flags: {} });
  }
  fs.writeFileSync(files.config(), '{"flags":{"a":true}}');
  assert.deepEqual([readConfig().status, readConfig().config.flags], ['ok', { a: true }]);
});

test('a config file that cannot be read keeps the ports the daemon last ran on', (t) => {
  useTempHome(t);
  fs.writeFileSync(files.state(), JSON.stringify({ ports: { cloudcode: 50001, aicode: 50002, devui: 50003 } }));
  fs.writeFileSync(files.config(), '{ "ports": { "cloudcode": 50001,, } }');
  assert.deepEqual(readConfig().config, { ...DEFAULT_CONFIG, flags: {}, ports: { cloudcode: 50001, aicode: 50002, devui: 50003 } });
  // A file that is missing is a new start, with the default ports.
  fs.rmSync(files.config());
  assert.deepEqual(readConfig().config.ports, DEFAULT_CONFIG.ports);
});

test('a config file saved by a Windows editor is read: with a byte-order mark, or in UTF-16', (t) => {
  useTempHome(t);
  const text = '{"flags":{"a":true},"enabled":false}';
  for (const bytes of [Buffer.from(`\uFEFF${text}`, 'utf8'), Buffer.from(`\uFEFF${text}`, 'utf16le')]) {
    fs.writeFileSync(files.config(), bytes);
    const { config, status } = readConfig();
    assert.deepEqual([status, config.flags, config.enabled], ['ok', { a: true }, false]);
  }
});

test('saving over a config file that cannot be read keeps a copy of it', (t) => {
  useTempHome(t);
  const broken = '{"flags":{"a":true,}}';
  fs.writeFileSync(files.config(), broken);
  saveConfig({ ...loadConfig(), enabled: false });
  assert.equal(fs.readFileSync(`${files.config()}.invalid`, 'utf8'), broken);
  assert.equal(readConfig().status, 'ok');
  // A file that is in order is replaced without a copy.
  fs.rmSync(`${files.config()}.invalid`);
  saveConfig({ ...loadConfig(), enabled: true });
  assert.equal(fs.existsSync(`${files.config()}.invalid`), false);
  assert.deepEqual(fs.readdirSync(dataDir()), ['config.json']);
});

test('the program is copied into the data directory, and a new copy replaces the old one whole', (t) => {
  useTempHome(t);
  const root = copyProgram();
  assert.equal(root, installedRoot());
  assert.ok(fs.existsSync(path.join(root, 'bin', 'agy-plus.mjs')));
  assert.ok(fs.existsSync(path.join(root, 'src', 'daemon.mjs')));
  // What an older version left behind is gone after the next copy, and nothing is left next to it.
  fs.writeFileSync(path.join(root, 'src', 'gone-in-this-version.mjs'), '');
  fs.mkdirSync(`${root}.new`);
  copyProgram();
  assert.equal(fs.existsSync(path.join(root, 'src', 'gone-in-this-version.mjs')), false);
  assert.ok(fs.existsSync(path.join(root, 'package.json')));
  assert.deepEqual(fs.readdirSync(dataDir()), ['app']);
});

/** Two variables that are set and cleared together. */
const DESIRED = { CLOUD_CODE_URL: 'http://127.0.0.1:47931', AICODE_ENDPOINT_URL: 'http://127.0.0.1:47932' };

test('ourEnv names the forwarder variable, ourUiEnv the one for the page files, oldEnv the one that is only cleared', () => {
  assert.deepEqual(ourEnv(DEFAULT_CONFIG.ports), { CLOUD_CODE_URL: 'http://127.0.0.1:47931' });
  // The client connects dictation and voice mode with TLS to the host in this variable.
  assert.deepEqual(oldEnv(DEFAULT_CONFIG.ports), { AICODE_ENDPOINT_URL: 'http://127.0.0.1:47932' });
  // Scheme, host and port only: the language server does not start with a path in this address.
  assert.deepEqual(ourUiEnv(DEFAULT_CONFIG.ports), { AGY_DEV_UI_URL: 'http://127.0.0.1:47933' });
  assert.deepEqual(allOurEnv(DEFAULT_CONFIG.ports), { ...DESIRED, AGY_DEV_UI_URL: 'http://127.0.0.1:47933' });
});

test('applyEnv sets both variables and is idempotent', async () => {
  const runner = fakeRunner();
  const first = await applyEnv(runner, DESIRED);
  assert.equal(first.ok, true);
  assert.deepEqual(runner.vars, DESIRED);
  const second = await applyEnv(runner, DESIRED);
  assert.deepEqual(second.results, { CLOUD_CODE_URL: 'kept', AICODE_ENDPOINT_URL: 'kept' });
  assert.equal(runner.calls.length, 2);
});

test('applyEnv sets nothing when one variable belongs to somebody else', async () => {
  const runner = fakeRunner({ AICODE_ENDPOINT_URL: 'http://127.0.0.1:9999' });
  const result = await applyEnv(runner, DESIRED);
  assert.equal(result.ok, false);
  assert.deepEqual(result.conflicts, { AICODE_ENDPOINT_URL: 'http://127.0.0.1:9999' });
  assert.deepEqual(runner.vars, { AICODE_ENDPOINT_URL: 'http://127.0.0.1:9999' });
  assert.equal(runner.calls.length, 0);
});

test('applyEnv removes its own half when the second variable cannot be set', async () => {
  const runner = fakeRunner();
  const set = runner.set;
  runner.set = async (name, value) => {
    if (name === 'AICODE_ENDPOINT_URL') throw new Error('boom');
    await set(name, value);
  };
  const result = await applyEnv(runner, DESIRED);
  assert.equal(result.ok, false);
  assert.deepEqual(runner.vars, {});
});

test('a variable that cannot be read is neither set nor cleared', async () => {
  const runner = fakeRunner({ CLOUD_CODE_URL: DESIRED.CLOUD_CODE_URL, AICODE_ENDPOINT_URL: 'http://elsewhere:1' });
  const get = runner.get;
  let failures = 0;
  runner.get = async (name) => {
    if (name !== 'AICODE_ENDPOINT_URL') return get(name);
    failures += 1;
    throw new Error('no answer');
  };
  assert.deepEqual((await readEnv(runner, DESIRED)).AICODE_ENDPOINT_URL, { value: '', ours: false, unknown: true });
  // It was asked twice before it was given up.
  assert.equal(failures, 2);
  const applied = await applyEnv(runner, DESIRED);
  assert.deepEqual([applied.ok, applied.results, applied.conflicts], [false, { CLOUD_CODE_URL: 'kept', AICODE_ENDPOINT_URL: 'error' }, {}]);
  assert.deepEqual(await clearEnv(runner, DESIRED), { CLOUD_CODE_URL: 'cleared', AICODE_ENDPOINT_URL: 'error' });
  assert.deepEqual(runner.vars, { AICODE_ENDPOINT_URL: 'http://elsewhere:1' });

  // One failure that does not repeat is not noticed.
  const flaky = fakeRunner();
  const flakyGet = flaky.get;
  let first = true;
  flaky.get = async (name) => {
    if (first) {
      first = false;
      throw new Error('once');
    }
    return flakyGet(name);
  };
  assert.equal((await applyEnv(flaky, DESIRED)).ok, true);
  assert.deepEqual(flaky.vars, DESIRED);
});

test('clearEnv removes our values and leaves foreign ones', async () => {
  const runner = fakeRunner({ CLOUD_CODE_URL: DESIRED.CLOUD_CODE_URL, AICODE_ENDPOINT_URL: 'http://elsewhere:1' });
  const results = await clearEnv(runner, DESIRED);
  assert.deepEqual(results, { CLOUD_CODE_URL: 'cleared', AICODE_ENDPOINT_URL: 'foreign' });
  assert.deepEqual(runner.vars, { AICODE_ENDPOINT_URL: 'http://elsewhere:1' });
  assert.deepEqual(await readEnv(runner, DESIRED), {
    CLOUD_CODE_URL: { value: '', ours: false },
    AICODE_ENDPOINT_URL: { value: 'http://elsewhere:1', ours: false },
  });
});

test('ps output is parsed', () => {
  const line = '14597   501 Tue Nov 24 09:59:41 2026     /Applications/Antigravity.app/Contents/Resources/bin/language_server --standalone --cloud_code_endpoint https://example.com';
  const parsed = parsePsLine(line);
  assert.equal(parsed.pid, 14597);
  // The user the process runs as: the app of another user of the machine is not ours.
  assert.equal(parsed.uid, 501);
  assert.equal(parsePsLine('  1     0 Mon Nov  2 08:00:00 2026     /sbin/launchd').uid, 0);
  assert.equal(new Date(parsed.startedAt).getFullYear(), 2026);
  assert.ok(parsed.command.startsWith('/Applications/Antigravity.app/'));
  assert.equal(parsePsLine('garbage'), null);

  const env = '/path/language_server --flag HOME=/Users/x CLOUD_CODE_URL=http://127.0.0.1:47931 XCLOUD_CODE_URL=nope';
  assert.equal(envFromPs(env, 'CLOUD_CODE_URL'), 'http://127.0.0.1:47931');
  assert.equal(envFromPs(env, 'AICODE_ENDPOINT_URL'), '');
});

test('a client that we start does not get old values of our variables from the terminal we run in', () => {
  const base = { ...DESIRED, AGY_DEV_UI_URL: 'http://127.0.0.1:47933', PATH: '/usr/bin' };
  assert.deepEqual(openEnv(base), { PATH: '/usr/bin' });
  assert.equal(base.CLOUD_CODE_URL, DESIRED.CLOUD_CODE_URL);
});

test('the login item definition is valid and escapes its strings', (t) => {
  const plist = buildPlist({ node: '/opt/a&b/node', script: '/x/<y>/agy-plus.mjs', errorLog: '/tmp/err.log', home: '' });
  assert.match(plist, /<string>\/opt\/a&amp;b\/node<\/string>/);
  assert.match(plist, /<string>\/x\/&lt;y&gt;\/agy-plus\.mjs<\/string>/);
  assert.match(plist, /<key>SuccessfulExit<\/key>\s*<false\/>/);
  assert.ok(!plist.includes('AGY_PLUS_HOME'));
  assert.ok(buildPlist({ node: 'n', script: 's', errorLog: 'e', home: '/h' }).includes('<string>/h</string>'));
  if (process.platform !== 'darwin') {
    t.diagnostic('plutil check skipped: not macOS');
  }
});

test('features of agy-plus are kept apart from the flags, and only known ones are kept', () => {
  assert.deepEqual(FEATURE_NAMES, ['costPrices', 'uiChinese', 'chineseTitles', 'guidelinesOverride', 'slashCommandsOverride', 'progressNotes', 'videoAttachments']);
  assert.deepEqual(normalizeConfig({ features: { costPrices: true, other: true } }).features, { ...NO_FEATURES, costPrices: true });
  assert.deepEqual(normalizeConfig({ features: { uiChinese: true, chineseTitles: true, guidelinesOverride: true, slashCommandsOverride: true } }).features, {
    ...NO_FEATURES,
    uiChinese: true,
    chineseTitles: true,
    guidelinesOverride: true,
    slashCommandsOverride: true,
  });
  for (const odd of [{ costPrices: 'yes' }, { costPrices: 1 }, { uiChinese: 'true' }, null, 'x', []]) {
    assert.deepEqual(normalizeConfig({ features: odd }).features, NO_FEATURES);
  }
  // A feature is not a flag: it is never part of what is sent to the client.
  assert.deepEqual(normalizeConfig({ features: { costPrices: true, guidelinesOverride: true } }).flags, {});
});

test('templates and disabledSkills are normalized and invalid entries dropped', () => {
  const validTpl = {
    path: 'models/*/modelExperiments/experiments/tpl/stringValue',
    action: 'section_override',
    match: { start: 'A', end: 'B' },
    replace_with: 'C',
    when_absent: 'insert',
  };
  const cfg = normalizeConfig({
    templates: [validTpl, { path: 'bad/path' }, { path: validTpl.path, action: 'section_override', match: { start: '', end: 'B' } }, null],
    disabledSkills: ['antigravity_guide', 'antigravity_guide', '../bad', '.checksum', 'automation'],
  });
  assert.deepEqual(cfg.templates, [validTpl]);
  assert.deepEqual(cfg.disabledSkills, ['antigravity_guide', 'automation']);
});

test('the daily look for a newer version is on unless the config says false', () => {
  assert.equal(normalizeConfig(null).updateCheck, true);
  assert.equal(normalizeConfig({ updateCheck: false }).updateCheck, false);
  for (const odd of [true, 'false', 0, null, undefined, []]) assert.equal(normalizeConfig({ updateCheck: odd }).updateCheck, true, JSON.stringify(odd));
});
