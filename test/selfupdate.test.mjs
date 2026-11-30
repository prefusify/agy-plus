import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { createSelfUpdater, downloadArchive, programFiles, readTarGz, replaceParts } from '../src/selfupdate.mjs';
import { ARCHIVE_URL } from '../src/update.mjs';
import { makeTarGz, programArchive, tempHome } from './helpers.mjs';

function tempDir(t) {
  const dir = tempHome();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Write files below `dir`: { 'src/a.mjs': text }. */
function writeFiles(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

/** Every file below `dir`, with its text: { 'src/a.mjs': text }. */
function readFiles(dir) {
  const out = {};
  const walk = (folder, prefix) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(folder, entry.name), name);
      else out[name] = fs.readFileSync(path.join(folder, entry.name), 'utf8');
    }
  };
  if (fs.existsSync(dir)) walk(dir, '');
  return out;
}

/** An installed agy-plus 0.4.0 in <home>/app, with a file of the user next to the parts. */
function installed(home) {
  const app = path.join(home, 'app');
  writeFiles(app, {
    'package.json': JSON.stringify({ name: 'agy-plus', version: '0.4.0' }),
    'bin/agy-plus.mjs': '// agy-plus 0.4.0\n',
    'src/daemon.mjs': "export const made = '0.4.0';\n",
    'src/gone-in-the-new-version.mjs': 'old',
    LICENSE: 'MIT',
    'README.md': '# agy-plus 0.4.0',
    'notes.txt': 'not a part of the program',
  });
  return app;
}

// ---- the archive ----------------------------------------------------------------------------

test('the files of a tar.gz are read, with long names, and folders and links are left out', () => {
  const longName = `top/src/${'x'.repeat(120)}.mjs`;
  const files = readTarGz(
    makeTarGz([
      { name: 'top/', type: '5' },
      { name: 'top/bin/run.mjs', data: '#!/usr/bin/env node', mode: 0o755 },
      { name: longName, data: 'long', long: true },
      { name: 'b.mjs', data: 'split', prefix: 'top/src/deep' },
      { name: 'top/link', type: '2' },
      { name: 'top/empty.txt', data: '' },
    ])
  );
  assert.deepEqual(
    files.map(({ name, data, mode }) => [name, data.toString('utf8'), mode]),
    [
      ['top/bin/run.mjs', '#!/usr/bin/env node', 0o755],
      [longName, 'long', 0o644],
      ['top/src/deep/b.mjs', 'split', 0o644],
      ['top/empty.txt', '', 0o644],
    ]
  );
});

test('an archive that is cut short or is no archive is refused', () => {
  const tar = zlib.gunzipSync(programArchive({ version: '1.0.0' }));
  // Cut between two headers, in a header, and in the body of a file.
  for (const length of [1536, 1024 + 600, tar.length - 1024 - 300]) {
    assert.throws(() => readTarGz(zlib.gzipSync(tar.subarray(0, length))), /cut short/, String(length));
  }
  assert.throws(() => readTarGz(Buffer.from('<html>not found</html>')));
  assert.throws(() => readTarGz(programArchive({ version: '1.0.0' }).subarray(0, 300)));
});

test('only the parts of the program are taken, from the one top folder', () => {
  const files = programFiles(readTarGz(programArchive({ version: '1.0.0' })));
  assert.deepEqual([...files.keys()].sort(), ['LICENSE', 'README.md', 'bin/agy-plus.mjs', 'package.json', 'src/daemon.mjs', 'src/l10n/zh-CN.json']);
  assert.equal(files.get('bin/agy-plus.mjs').mode, 0o755);
  assert.throws(() => programFiles([{ name: 'a/src/x.mjs', data: Buffer.from('') }, { name: 'b/src/y.mjs', data: Buffer.from('') }]), /more than one top folder/);
  for (const bad of ['top/src/../../evil.mjs', 'top/src/./x.mjs', 'top/src//x.mjs', 'top/src/a\\b.mjs', 'top/src/c:x.mjs']) {
    assert.throws(() => programFiles([{ name: bad, data: Buffer.from('') }]), /not safe/, bad);
  }
});

test('the archive is downloaded from GitHub, following its redirect, and not without limit', async () => {
  const asked = [];
  const archive = programArchive({ version: '1.0.0' });
  const fetchImpl = async (url, init) => {
    asked.push([url, init.redirect, init.headers['user-agent']]);
    return new Response(archive);
  };
  assert.deepEqual(await downloadArchive({ fetchImpl }), archive);
  assert.deepEqual(asked, [[ARCHIVE_URL, undefined, 'agy-plus']]);
  await assert.rejects(downloadArchive({ fetchImpl: async () => new Response('', { status: 404 }) }), /HTTP 404/);
  await assert.rejects(downloadArchive({ fetchImpl: async () => new Response(Buffer.alloc(5000)), maxBytes: 1000 }), /too large/);
});

// ---- putting the parts in place ---------------------------------------------------------------

test('the parts are replaced inside the program folder, and other files stay', (t) => {
  const home = tempDir(t);
  const app = installed(home);
  const staging = path.join(home, 'app.new');
  writeFiles(staging, { 'package.json': '{"version":"0.5.0"}', 'bin/agy-plus.mjs': 'new bin', 'src/daemon.mjs': 'new daemon', LICENSE: 'MIT', 'README.md': 'new' });
  replaceParts(staging, app);
  assert.deepEqual(readFiles(app), {
    'package.json': '{"version":"0.5.0"}',
    'bin/agy-plus.mjs': 'new bin',
    'src/daemon.mjs': 'new daemon',
    LICENSE: 'MIT',
    'README.md': 'new',
    'notes.txt': 'not a part of the program',
  });
  assert.equal(fs.existsSync(`${app}.old`), false);
});

test('a step that fails puts the old parts back', (t) => {
  const home = tempDir(t);
  const app = installed(home);
  const before = readFiles(app);
  const staging = path.join(home, 'app.new');
  writeFiles(staging, { 'package.json': '{}', 'bin/agy-plus.mjs': 'new bin', 'src/daemon.mjs': 'new daemon', LICENSE: 'MIT', 'README.md': 'new' });
  // The third rename fails: bin is already new, src is moved aside.
  let calls = 0;
  const rename = (from, to) => {
    calls += 1;
    if (calls === 4) throw Object.assign(new Error('no room'), { code: 'ENOSPC' });
    fs.renameSync(from, to);
  };
  assert.throws(() => replaceParts(staging, app, { rename }), /no room/);
  assert.deepEqual(readFiles(app), before);
});

// ---- the whole update ---------------------------------------------------------------------------

/** An updater for an installed 0.4.0 in a temporary data folder. */
function updaterFor(t, { archive, download, programRoot } = {}) {
  const home = tempDir(t);
  const app = installed(home);
  const logs = [];
  const updater = createSelfUpdater({
    programRoot: programRoot ?? app,
    installRoot: app,
    current: '0.4.0',
    loginItem: 1,
    nodeVersion: '20.11.0',
    download: download ?? (async () => archive),
    log: (m) => logs.push(m),
  });
  return { home, app, updater, logs };
}

test('a newer version is put in place of the installed one', async (t) => {
  const { app, updater, logs } = updaterFor(t, { archive: programArchive({ version: '0.5.0' }) });
  assert.equal(updater.selfInstall, true);
  assert.deepEqual(await updater.install(), { ok: true, version: '0.5.0' });
  const files = readFiles(app);
  assert.equal(JSON.parse(files['package.json']).version, '0.5.0');
  assert.equal(files['src/daemon.mjs'], "export const made = '0.5.0';\n");
  // The parts are the new ones as a whole: a file the new version does not have is gone.
  assert.equal(Object.hasOwn(files, 'src/gone-in-the-new-version.mjs'), false);
  // What an install does not copy is not taken, and the file of the user stays.
  assert.equal(Object.hasOwn(files, 'test/daemon.test.mjs'), false);
  assert.equal(files['notes.txt'], 'not a part of the program');
  assert.equal(fs.existsSync(`${app}.new`), false);
  assert.equal(fs.existsSync(`${app}.old`), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(app, 'bin', 'agy-plus.mjs')).mode & 0o777, 0o755);
  assert.deepEqual(logs, ['update: 0.5.0 is in place of 0.4.0']);
});

test('nothing is changed when the download cannot be used', async (t) => {
  const cases = [
    [{ download: async () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })) }, { error: 'update-download-failed', detail: 'fetch failed (ECONNRESET)' }],
    [{ archive: Buffer.from('<html>') }, { error: 'update-bad-archive' }],
    [{ archive: programArchive({ version: '0.5.0', name: 'other-tool' }) }, { error: 'update-bad-archive', detail: 'the archive does not hold the program of agy-plus' }],
    [{ archive: makeTarGz([{ name: 'agy-plus-main/package.json', data: '{"name":"agy-plus","version":"0.5.0"}' }]) }, { error: 'update-bad-archive' }],
    [{ archive: programArchive({ version: '0.4.0' }) }, { error: 'update-not-newer', detail: '0.4.0' }],
    [{ archive: programArchive({ version: '0.3.9' }) }, { error: 'update-not-newer', detail: '0.3.9' }],
    // A newer Node.js, and a new login item, come only from the installers.
    [{ archive: programArchive({ version: '0.5.0', node: '>=22' }) }, { error: 'update-needs-installer', detail: 'node' }],
    [{ archive: programArchive({ version: '0.5.0', node: '^20 || ^22' }) }, { error: 'update-needs-installer', detail: 'node' }],
    [{ archive: programArchive({ version: '0.5.0', loginItem: 2 }) }, { error: 'update-needs-installer', detail: 'login-item' }],
    [{ archive: programArchive({ version: '0.5.0', loginItem: null }) }, { error: 'update-needs-installer', detail: 'login-item' }],
  ];
  for (const [options, expected] of cases) {
    const { app, updater } = updaterFor(t, options);
    const before = readFiles(app);
    const result = await updater.install();
    assert.equal(result.ok, false, JSON.stringify(expected));
    assert.equal(result.error, expected.error);
    if (expected.detail) assert.equal(result.detail, expected.detail);
    assert.deepEqual(readFiles(app), before, JSON.stringify(expected));
    assert.equal(fs.existsSync(`${app}.new`), false);
  }
});

test('a daemon that does not run from the installed program cannot update it', async (t) => {
  let downloads = 0;
  const { app, updater } = updaterFor(t, {
    programRoot: '/somewhere/a-clone',
    download: async () => {
      downloads += 1;
      return programArchive({ version: '0.5.0' });
    },
  });
  assert.equal(updater.selfInstall, false);
  assert.deepEqual(await updater.install(), { ok: false, error: 'update-needs-installer', detail: 'not-installed' });
  assert.equal(downloads, 0);
  assert.equal(JSON.parse(readFiles(app)['package.json']).version, '0.4.0');
});

test('one update at a time', async (t) => {
  let release;
  const { updater } = updaterFor(t, { download: () => new Promise((resolve) => (release = () => resolve(programArchive({ version: '0.5.0' })))) });
  const first = updater.install();
  assert.equal(updater.busy(), true);
  assert.deepEqual(await updater.install(), { ok: false, error: 'busy' });
  await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.deepEqual(await first, { ok: true, version: '0.5.0' });
  assert.equal(updater.busy(), false);
});

test('the installed program is recognised through a link', { skip: process.platform === 'win32' && 'links need rights on Windows' }, (t) => {
  const home = tempDir(t);
  const app = installed(home);
  fs.symlinkSync(app, path.join(home, 'link-to-app'));
  const updater = createSelfUpdater({ programRoot: path.join(home, 'link-to-app'), installRoot: app, current: '0.4.0', loginItem: 1 });
  assert.equal(updater.selfInstall, true);
});
