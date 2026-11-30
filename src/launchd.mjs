// Registering the daemon as a per-user login item on macOS (a launchd LaunchAgent).
// copyProgram and installedRoot are shared with the Windows version (taskscheduler.mjs).
//
// install copies the program into the data directory first. The login item then does not
// depend on where the source was downloaded to, and macOS does not block it from reading
// folders such as Documents or Downloads.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir, ensureDataDir } from './config.mjs';
import { retryBusy, run, sleep } from './run.mjs';

export const LABEL = 'dev.agy-plus.daemon';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
/** What an install copies, and what the update button replaces (selfupdate.mjs). */
export const PROGRAM_PARTS = Object.freeze(['bin', 'src', 'package.json', 'LICENSE', 'README.md']);
/** Removing a folder, tried again for a few seconds while Windows still holds a file in it. */
export const REMOVE = Object.freeze({ recursive: true, force: true, maxRetries: 8, retryDelay: 100 });

export const plistPath = () => path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
export const location = () => plistPath();
export const installedRoot = () => path.join(dataDir(), 'app');
/** The program folder, and what an install that was cut short can leave next to it. */
export const programDirs = () => [installedRoot(), `${installedRoot()}.new`, `${installedRoot()}.old`];
const domain = () => `gui/${process.getuid()}`;
const launchctl = (...args) => run('/bin/launchctl', args);

const xml = (text) =>
  String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** The LaunchAgent definition. Exported for the tests. */
export function buildPlist({ node, script, errorLog, home }) {
  const env = home ? `  <key>EnvironmentVariables</key>\n  <dict>\n    <key>AGY_PLUS_HOME</key>\n    <string>${xml(home)}</string>\n  </dict>\n` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(node)}</string>
    <string>${xml(script)}</string>
    <string>daemon</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardErrorPath</key>
  <string>${xml(errorLog)}</string>
${env}</dict>
</plist>
`;
}

/**
 * The path used to start node at login. A package manager's link (for example
 * /opt/homebrew/bin/node) survives an upgrade; the real path of the binary does not.
 */
export function stableNodePath() {
  let real;
  try {
    real = fs.realpathSync(process.execPath);
  } catch {
    return process.execPath;
  }
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, 'node');
    try {
      if (fs.realpathSync(candidate) === real) return candidate;
    } catch {
      // not there
    }
  }
  return process.execPath;
}

/**
 * Copy the program into the data directory. Returns the directory it now lives in.
 * The old copy is moved aside first and removed last: when the new one cannot be put in its
 * place, the old one comes back, so the login item never points at a folder that is not there.
 */
export function copyProgram() {
  const target = installedRoot();
  if (path.resolve(ROOT) === path.resolve(target)) return target;
  ensureDataDir();
  const staging = `${target}.new`;
  const old = `${target}.old`;
  for (const dir of [staging, old]) fs.rmSync(dir, REMOVE);
  fs.mkdirSync(staging, { recursive: true });
  for (const name of PROGRAM_PARTS) {
    const from = path.join(ROOT, name);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(staging, name), { recursive: true });
  }
  const hadOld = fs.existsSync(target);
  if (hadOld) retryBusy(() => fs.renameSync(target, old));
  try {
    retryBusy(() => fs.renameSync(staging, target));
  } catch (err) {
    if (hadOld) fs.renameSync(old, target);
    throw err;
  }
  try {
    fs.rmSync(old, REMOVE);
  } catch {
    // a leftover; the next install removes it
  }
  return target;
}

export async function isLoaded() {
  return (await launchctl('print', `${domain()}/${LABEL}`)).ok;
}

/** Stop the login item if it is loaded. launchd sends SIGTERM; the daemon clears its variables. */
export async function unload() {
  if (!(await isLoaded())) return { ok: true, wasLoaded: false };
  const result = await launchctl('bootout', `${domain()}/${LABEL}`);
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && (await isLoaded())) await sleep(300);
  return { ok: !(await isLoaded()), wasLoaded: true, stderr: result.stderr.trim() };
}

export async function load({ home = process.env.AGY_PLUS_HOME || '' } = {}) {
  const root = copyProgram();
  const file = plistPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const plist = buildPlist({
    node: stableNodePath(),
    script: path.join(root, 'bin', 'agy-plus.mjs'),
    errorLog: path.join(dataDir(), 'launchd-stderr.log'),
    home,
  });
  fs.writeFileSync(file, plist, { mode: 0o644 });
  const result = await launchctl('bootstrap', domain(), file);
  return { ok: result.ok, stderr: result.stderr.trim(), plist: file, root };
}

/** After an update the daemon ends with an error code, and launchd starts it again by itself (KeepAlive). */
export function restartSoon() {}

export function removeFiles({ purge = false } = {}) {
  fs.rmSync(plistPath(), { force: true });
  for (const dir of programDirs()) fs.rmSync(dir, REMOVE);
  if (purge) fs.rmSync(dataDir(), REMOVE);
}
