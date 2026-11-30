// The update button: install a newer agy-plus from the settings page.
//
// The daemon downloads the archive of the main branch (the file the one-step installers
// download too), takes the program files out of it, checks them, and puts them in place of
// the files it runs from. Then it stops, and the login item starts it again from the new
// files: launchd at once (it starts the daemon again after any exit that is not a success),
// Task Scheduler with the help of restartSoon (taskscheduler.mjs).
//
// The parts inside the program folder (bin, src, package.json, ...) are replaced one after
// the other; the folder itself stays. On Windows the daemon and conhost run in that folder,
// and a folder that a process runs in cannot be renamed. When a step fails, the parts that
// were already replaced are put back, so the program stays whole.
//
// A newer Node.js and a new login item come only from the installers. A version that needs
// either is refused before anything is changed (installerNeed in update.mjs).

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PROGRAM_PARTS, REMOVE } from './launchd.mjs';
import { retryBusy } from './run.mjs';
import { installerNeed, isNewer, updateSource } from './update.mjs';

const MAX_DOWNLOAD = 32 * 1024 * 1024;
const MAX_UNPACKED = 128 * 1024 * 1024;
const MAX_FILES = 5000;

/** Why a step failed, in a few words. fetch says only "fetch failed"; the code is in the cause. */
function reasonOf(err) {
  const message = String(err?.message || err);
  const code = err?.cause?.code;
  return typeof code === 'string' && !message.includes(code) ? `${message} (${code})` : message;
}

/** The value of `key` in the records of a pax header ("<length> <key>=<value>\n"), or null. */
function paxValue(body, key) {
  const text = body.toString('utf8');
  let at = 0;
  while (at < text.length) {
    const space = text.indexOf(' ', at);
    const length = Number(text.slice(at, space));
    if (space === -1 || !Number.isSafeInteger(length) || length <= 0) break;
    const record = text.slice(space + 1, at + length - 1);
    const equals = record.indexOf('=');
    if (equals !== -1 && record.slice(0, equals) === key) return record.slice(equals + 1);
    at += length;
  }
  return null;
}

/**
 * The regular files in a .tar.gz: [{ name, data, mode }]. Folders, links and everything else
 * are left out. Long names are read from pax headers and from the ustar prefix.
 */
export function readTarGz(archive, { maxUnpacked = MAX_UNPACKED, maxFiles = MAX_FILES } = {}) {
  const tar = zlib.gunzipSync(archive, { maxOutputLength: maxUnpacked });
  const files = [];
  let longName = null;
  let at = 0;
  // A whole archive ends with an empty block; without it, the archive was cut short.
  let ended = false;
  while (at + 512 <= tar.length) {
    const header = tar.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) {
      ended = true;
      break;
    }
    const text = (start, length) => {
      const raw = header.subarray(start, start + length);
      const end = raw.indexOf(0);
      return raw.subarray(0, end === -1 ? length : end).toString('utf8');
    };
    const size = parseInt(text(124, 12).trim() || '0', 8);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('the archive has a broken header');
    const body = tar.subarray(at + 512, at + 512 + size);
    if (body.length < size) throw new Error('the archive is cut short');
    at += 512 + Math.ceil(size / 512) * 512;
    const type = String.fromCharCode(header[156]);
    if (type === 'x') {
      longName = paxValue(body, 'path');
      continue;
    }
    if (type === 'g') continue;
    const prefix = text(257, 5) === 'ustar' ? text(345, 155) : '';
    const name = longName ?? (prefix ? `${prefix}/${text(0, 100)}` : text(0, 100));
    longName = null;
    if (type !== '0' && type !== '\0') continue;
    files.push({ name, data: Buffer.from(body), mode: parseInt(text(100, 8).trim() || '644', 8) & 0o777 });
    if (files.length > maxFiles) throw new Error('the archive has too many files');
  }
  if (!ended) throw new Error('the archive is cut short');
  return files;
}

/**
 * The program out of the files of the archive: Map of 'src/daemon.mjs' → { data, mode }.
 * Everything lies in one top folder (agy-plus-main/); only the parts an install copies are
 * taken. A name that could lead out of the program folder stops it all.
 */
export function programFiles(files) {
  const out = new Map();
  let top = null;
  for (const { name, data, mode } of files) {
    const parts = name.split('/');
    if (top === null) top = parts[0];
    else if (parts[0] !== top) throw new Error('the archive has more than one top folder');
    const rest = parts.slice(1);
    if (!PROGRAM_PARTS.includes(rest[0])) continue;
    if (rest.some((part) => part === '' || part === '.' || part === '..' || /[\\:\0]/.test(part))) {
      throw new Error(`the archive has a name that is not safe: ${name}`);
    }
    out.set(rest.join('/'), { data, mode });
  }
  return out;
}

/** Download the archive. A redirect is followed: GitHub hands archives out from codeload.github.com. */
export async function downloadArchive({ url = updateSource().archive, fetchImpl = globalThis.fetch, timeoutMs = 120_000, maxBytes = MAX_DOWNLOAD } = {}) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': 'agy-plus' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('the archive is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Write the program into a fresh folder. */
export function writeProgram(files, dir) {
  fs.rmSync(dir, REMOVE);
  for (const [name, { data, mode }] of files) {
    const file = path.join(dir, ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data, { mode: mode & 0o111 ? 0o755 : 0o644 });
  }
}

/**
 * Put the parts in `staging` in place of those in `target`, one after the other. The old
 * parts wait in <target>.old until all are in place; when a step fails, they go back.
 * `rename` is there for the tests.
 */
export function replaceParts(staging, target, { rename = fs.renameSync } = {}) {
  const old = `${target}.old`;
  fs.rmSync(old, REMOVE);
  fs.mkdirSync(old, { recursive: true });
  const done = [];
  try {
    for (const name of PROGRAM_PARTS) {
      const step = { name, hadOld: fs.existsSync(path.join(target, name)), placed: false };
      if (step.hadOld) retryBusy(() => rename(path.join(target, name), path.join(old, name)));
      done.push(step);
      if (fs.existsSync(path.join(staging, name))) {
        retryBusy(() => rename(path.join(staging, name), path.join(target, name)));
        step.placed = true;
      }
    }
  } catch (err) {
    for (const step of done.reverse()) {
      const to = path.join(target, step.name);
      try {
        if (step.placed) fs.rmSync(to, REMOVE);
        if (step.hadOld) retryBusy(() => fs.renameSync(path.join(old, step.name), to));
      } catch {
        // what cannot be put back stays in <target>.old; the install command repairs it
      }
    }
    throw err;
  }
  try {
    fs.rmSync(old, REMOVE);
  } catch {
    // a leftover; the next update or install removes it
  }
}

/**
 * @param {object} options
 * @param {string} options.programRoot  The folder the daemon runs from.
 * @param {string} options.installRoot  The folder an install puts the program in (<data>/app).
 * @param {string} options.current      The version that runs.
 * @param {number|null} options.loginItem  agyPlus.loginItem of the version that runs.
 * @param {() => Promise<Buffer>} [options.download]
 */
export function createSelfUpdater({ programRoot, installRoot, current, loginItem, nodeVersion = process.versions.node, download = downloadArchive, log = () => {} }) {
  // Only a daemon that runs from the installed program can replace it and be started again
  // by the login item; one started by hand from a clone cannot. The paths are compared as the
  // system sees them: through links, and on Windows without regard to case.
  const real = (dir) => {
    try {
      return fs.realpathSync.native(dir);
    } catch {
      return path.resolve(dir);
    }
  };
  const fold = (dir) => (process.platform === 'win32' ? real(dir).toLowerCase() : real(dir));
  const selfInstall = fold(programRoot) === fold(installRoot);
  let running = null;

  async function run() {
    let archive;
    try {
      archive = await download();
    } catch (err) {
      log(`update: download failed (${reasonOf(err)})`);
      return { ok: false, error: 'update-download-failed', detail: reasonOf(err) };
    }
    let files;
    let pkg;
    try {
      files = programFiles(readTarGz(archive));
      pkg = JSON.parse(files.get('package.json')?.data.toString('utf8') ?? 'null');
      if (pkg?.name !== 'agy-plus' || !files.has('bin/agy-plus.mjs') || !files.has('src/daemon.mjs')) {
        throw new Error('the archive does not hold the program of agy-plus');
      }
    } catch (err) {
      log(`update: the download cannot be used (${reasonOf(err)})`);
      return { ok: false, error: 'update-bad-archive', detail: reasonOf(err) };
    }
    if (!isNewer(pkg.version, current)) return { ok: false, error: 'update-not-newer', detail: String(pkg.version) };
    const need = installerNeed(pkg, { loginItem, nodeVersion });
    if (need) return { ok: false, error: 'update-needs-installer', detail: need };
    const staging = `${installRoot}.new`;
    try {
      writeProgram(files, staging);
      replaceParts(staging, installRoot);
    } catch (err) {
      log(`update: ${pkg.version} could not be put in place, ${current} stays (${reasonOf(err)})`);
      return { ok: false, error: 'update-failed', detail: reasonOf(err) };
    } finally {
      try {
        fs.rmSync(staging, REMOVE);
      } catch {
        // a leftover; the next update or install removes it
      }
    }
    log(`update: ${pkg.version} is in place of ${current}`);
    return { ok: true, version: pkg.version };
  }

  /** Download, check and put the new version in place. One at a time. */
  function install() {
    if (running) return Promise.resolve({ ok: false, error: 'busy' });
    if (!selfInstall) return Promise.resolve({ ok: false, error: 'update-needs-installer', detail: 'not-installed' });
    running = run().finally(() => {
      running = null;
    });
    return running;
  }

  return { install, selfInstall, busy: () => running !== null };
}
