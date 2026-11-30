#!/usr/bin/env node
// Command line for agy-plus. Run `agy-plus help` for the list of commands.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HELP = `agy-plus - UX enhancements and hidden feature toggles for the Antigravity desktop app

Usage: agy-plus <command>

  install               Start agy-plus now and at every login
  uninstall             Stop it and remove the login item
      --restart-client    also restart Antigravity when it still runs through agy-plus
      --purge             also delete the settings in the data directory
  status                Show what is running and what is changed
  skills [list|off|on]  List or toggle builtin skill folders (default target: antigravity_guide)
  daemon                Run in the foreground (this is what the login item runs)
  help, --version

The features are chosen inside Antigravity: Settings > AGY Plus. The page is there after
Antigravity was restarted once while agy-plus runs. When the page is missing, "agy-plus
status" says why, and the same choices can be written into config.json in the data directory.

agy-plus does not modify the Antigravity app. It runs local forwarders and points the app at
them with login-session environment variables. Only requests of the desktop app are changed;
requests of the agy command line pass through unchanged. See README.md.
`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** agy-plus runs on macOS and Windows. */
const SUPPORTED = process.platform === 'darwin' || process.platform === 'win32';

function fail(message) {
  console.error(`agy-plus: ${message}`);
  process.exit(1);
}

function requireSupported() {
  if (!SUPPORTED) fail('agy-plus supports macOS and Windows only');
}

/** How to clear one variable by hand, for the messages below. */
function unsetHint(name) {
  return process.platform === 'win32'
    ? `[Environment]::SetEnvironmentVariable('${name}', $null, 'User')   (in PowerShell)`
    : `launchctl unsetenv ${name}`;
}

/** --home=<dir> (the Windows login item cannot set variables) sets the data directory. */
for (const arg of process.argv.slice(3)) {
  if (arg.startsWith('--home=') && arg.length > 7) process.env.AGY_PLUS_HOME = arg.slice(7);
}

/**
 * Last resort for a daemon that cannot even load its own code: remove our variables so
 * that the next start of Antigravity connects directly. Uses nothing from src/.
 */
function emergencyClear() {
  if (!SUPPORTED) return;
  const home =
    process.env.AGY_PLUS_HOME ||
    (process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'agy-plus')
      : path.join(os.homedir(), 'Library', 'Application Support', 'agy-plus'));
  // The ports as config.mjs finds them: from config.json (also with a byte-order mark or in
  // UTF-16), else the ones the daemon last ran on, else the defaults below.
  const portsIn = (name) => {
    try {
      const raw = fs.readFileSync(path.join(home, name));
      const text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8');
      return JSON.parse(text.replace(/^\uFEFF/, '')).ports || null;
    } catch {
      return null;
    }
  };
  const ports = portsIn('config.json') || portsIn('state.json') || {};
  // A port is written into a PowerShell command below, so it must be a number and nothing else.
  const port = (value, fallback) => (Number.isInteger(value) && value >= 1024 && value <= 65535 ? value : fallback);
  const ours = {
    CLOUD_CODE_URL: `http://127.0.0.1:${port(ports.cloudcode, 47931)}`,
    AICODE_ENDPOINT_URL: `http://127.0.0.1:${port(ports.aicode, 47932)}`,
    AGY_DEV_UI_URL: `http://127.0.0.1:${port(ports.devui, 47933)}`,
  };
  for (const [name, value] of Object.entries(ours)) {
    try {
      if (process.platform === 'win32') {
        const script = `if ([Environment]::GetEnvironmentVariable('${name}', 'User') -eq '${value}') { [Environment]::SetEnvironmentVariable('${name}', $null, 'User') }`;
        const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15000, windowsHide: true });
      } else {
        const current = execFileSync('/bin/launchctl', ['getenv', name], { encoding: 'utf8', timeout: 5000 }).trim();
        if (current === value) execFileSync('/bin/launchctl', ['unsetenv', name], { timeout: 5000 });
      }
    } catch {
      // nothing more can be done here
    }
  }
}

/** The log: one file of at most 1 MB, and the one before it as daemon.log.1. */
function makeLogger(file) {
  const MAX_BYTES = 1024 * 1024;
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    // no log yet
  }
  return (message) => {
    const line = `[${new Date().toISOString()}] ${message}\n`;
    try {
      // A daemon runs for weeks, so the size is also looked at while it runs.
      if (size > MAX_BYTES) {
        fs.renameSync(file, `${file}.1`);
        size = 0;
      }
      fs.appendFileSync(file, line, { mode: 0o600 });
      size += Buffer.byteLength(line);
    } catch {
      // logging must never stop the daemon
    }
    if (process.stdout.isTTY) process.stdout.write(line);
  };
}

/** Does this command run outside the desktop session of the user (over SSH, as a service)? Windows only. */
async function outsideDesktop() {
  if (process.platform !== 'win32') return false;
  const { tasklist } = await import('../src/winshell.mjs');
  return (await tasklist())?.find((p) => p.pid === process.pid)?.session === 0;
}

/**
 * Who answers on the port of the daemon: { answer, foreign }. `foreign`: it is the agy-plus of
 * another user of this machine, which is of no use to us.
 */
async function askDaemon(port) {
  const { ping } = await import('../src/daemon.mjs');
  const { isOurListener } = await import('../src/peer.mjs');
  const answer = await ping(port);
  return { answer, foreign: answer !== null && (await isOurListener(port)) === false };
}

/**
 * Stop the login item, or end with the reason. A stop that failed half way (an error was
 * reported, but the item is gone) counts as done: the caller then goes on and leaves no
 * variable behind.
 */
async function stopLoginItem(loginItem, what) {
  const stopped = await loginItem.unload();
  if (!stopped.ok && (await loginItem.isLoaded())) fail(`could not stop ${what}: ${stopped.stderr}`);
  return stopped;
}

async function cmdDaemon() {
  let daemon;
  let log = console.error;
  // A daemon that cannot start leaves no variable behind that points at it (on Windows the
  // variables of the last run are still set). The service manager starts it again after a
  // failure: it waits first, so that a cause that stays does not turn into a tight loop.
  const giveUp = async (err) => {
    emergencyClear();
    log(`could not start: ${err?.code ? err.message : err?.stack || err}`);
    await sleep(30_000);
    process.exit(1);
  };
  // Everything the daemon may need later is loaded now: after an update from the settings
  // page the files on disk are the ones of the new version.
  let loginItem = null;
  try {
    daemon = await import('../src/daemon.mjs');
    const config = await import('../src/config.mjs');
    if (SUPPORTED) loginItem = await import('../src/loginitem.mjs');
    config.ensureDataDir();
    log = makeLogger(config.files.log());
  } catch (err) {
    await giveUp(err);
  }
  process.on('uncaughtException', (err) => log(`uncaught exception: ${err?.stack || err}`));
  process.on('unhandledRejection', (err) => log(`unhandled rejection: ${err?.stack || err}`));

  log(`agy-plus ${daemon.VERSION} starting (pid ${process.pid}, node ${process.version})`);
  let handle;
  try {
    handle = await daemon.startDaemon({
      log,
      // An exit that is not a success: the login item starts the daemon again.
      onFatal: (reason) => {
        log(`stopping: ${reason}`);
        if (reason === 'updated') loginItem?.restartSoon({ log });
        process.exit(75);
      },
    });
  } catch (err) {
    await giveUp(err);
  }
  if (handle.status === 'already-running') {
    log('another agy-plus daemon is already running; this one exits');
    process.exit(0);
  }

  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    log(`received ${signal}`);
    await handle.stop();
    process.exit(0);
  };
  // On Windows, SIGHUP stands for the console being closed and SIGBREAK for Ctrl+Break.
  const signals = process.platform === 'win32' ? ['SIGINT', 'SIGHUP', 'SIGBREAK'] : ['SIGTERM', 'SIGINT', 'SIGHUP'];
  for (const signal of signals) process.on(signal, () => shutdown(signal));
}

async function cmdInstall() {
  requireSupported();
  const loginItem = await import('../src/loginitem.mjs');
  const { loadConfig } = await import('../src/config.mjs');
  const client = await import('../src/client.mjs');
  const env = await import('../src/env.mjs');
  const config = loadConfig();

  await stopLoginItem(loginItem, 'the old login item');
  // From here on the old daemon is gone. On Windows its variables are still set (they are
  // kept in the registry), so when no new daemon comes up they are cleared: Antigravity then
  // connects directly instead of pointing at ports that nobody listens on.
  const giveUp = async (message) => {
    await env.clearEnv(env.sessionEnvRunner(), env.allOurEnv(config.ports)).catch(() => {});
    fail(message);
  };
  let loaded;
  try {
    loaded = await loginItem.load();
  } catch (err) {
    await giveUp(`could not install the program: ${err?.message || err}`);
  }
  if (!loaded.ok) await giveUp(`could not register the login item (${loaded.plist}): ${loaded.stderr}`);

  let answer = null;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const asked = await askDaemon(config.ports.devui);
    if (asked.answer && !asked.foreign) answer = asked.answer;
    if (answer) break;
    await sleep(300);
  }
  // The login item stays: it keeps trying, and a daemon that comes up later sets the variables itself.
  if (!answer) await giveUp(`the daemon did not start. See the log: ${path.join(path.dirname(loaded.root), 'daemon.log')}`);
  console.log(`agy-plus is running (pid ${answer.pid}) and starts at every login.`);
  console.log(`Program copied to: ${loaded.root}`);
  // The settings page is a part of the Antigravity window, and the window is loaded when the app starts.
  const { running } = await client.clientState(config.appPath);
  console.log(`Next: ${running ? 'quit and reopen' : 'open'} Antigravity, then open Settings > AGY Plus and choose features.`);
}

async function cmdUninstall(args) {
  requireSupported();
  const loginItem = await import('../src/loginitem.mjs');
  const { loadConfig, files, dataDir } = await import('../src/config.mjs');
  const env = await import('../src/env.mjs');
  const client = await import('../src/client.mjs');
  const { computePending } = await import('../src/daemon.mjs');
  const { createSkillManager } = await import('../src/skills.mjs');
  // Every module is imported before removeFiles, and so is everything asked of one that is
  // imported on demand: run from the installed copy, the files are gone after it, and Node
  // looks for the file again even for a module it has already loaded.
  const outside = await outsideDesktop();
  const config = loadConfig();
  const desired = env.allOurEnv(config.ports);
  // What the client carries is looked at before anything is changed: where its own environment
  // cannot be read (Windows), the variables as they are set now stand in for it.
  const state = await client.clientState(config.appPath);

  const stopped = await stopLoginItem(loginItem, 'the login item');
  // On macOS the daemon clears its variables when it stops; on Windows it gets no chance to.
  // Do it here in both cases, also for a daemon that was not running.
  const cleared = await env.clearEnv(env.sessionEnvRunner(), desired);
  const restored = createSkillManager({ backupDir: files.skillsBackup() }).restoreAll();
  // A skill folder that could not be put back is in the data directory, which then stays.
  const purge = args.includes('--purge') && restored.left.length === 0;
  // Files that cannot be removed (Windows keeps a program that still runs) are named, and the
  // rest goes on: the client below may need its restart.
  let leftover = null;
  try {
    loginItem.removeFiles({ purge });
  } catch (err) {
    leftover = err?.message || String(err);
  }
  console.log(stopped.wasLoaded ? 'Stopped agy-plus and removed the login item.' : 'The login item was not loaded; files removed.');
  if (leftover) console.log(`Warning: some files could not be removed (${leftover}). Delete the folder by hand: ${dataDir()}`);
  if (restored.restored.length > 0) console.log(`Restored builtin skills: ${restored.restored.join(', ')}`);
  if (restored.left.length > 0) {
    console.log(`Warning: these builtin skills could not be put back: ${restored.left.join(', ')}.`);
    console.log(`They are kept in ${files.skillsBackup()}${args.includes('--purge') ? ', so the data directory was not deleted' : ''}.`);
    console.log(`Quit Antigravity and move them into ${restored.skillsDir}`);
  }
  for (const [name, result] of Object.entries(cleared)) {
    if (result === 'foreign') console.log(`Note: ${name} is set by another program and was left as it is.`);
    if (result === 'error') console.log(`Warning: could not clear ${name}. Run: ${unsetHint(name)}`);
  }
  // The news of the change reaches only the desktop session it is sent from.
  if (outside && Object.values(cleared).includes('cleared')) {
    console.log('Note: this ran outside your desktop session (over SSH, for example). Explorer keeps passing the');
    console.log('old values to the programs it starts until you sign out and in again.');
  }

  const { carries, routed } = computePending({
    enabled: false,
    client: state,
    base: env.ourEnv(config.ports),
    page: env.ourUiEnv(config.ports),
    changedAt: 0,
  });
  if (carries) {
    if (args.includes('--restart-client')) {
      const result = await client.restartClient(config.appPath);
      console.log(result.ok ? 'Antigravity was restarted and now connects directly.' : `Could not restart Antigravity: ${result.error}`);
    } else {
      // With rewriting off, the client had only the variable for the page files.
      console.log(`Antigravity is still running with the settings of agy-plus.${routed ? ' It can no longer reach its servers,' : ''}`);
      console.log(`${routed ? 'and a' : 'A'} window that is reloaded can no longer load its page.`);
      console.log('Quit and reopen Antigravity now.');
    }
  }
  // The variables were inherited by every program started while agy-plus was on.
  console.log('Programs that were opened while agy-plus was on (Terminal, for example) still carry its');
  console.log('variables. Quit and reopen them before you use the agy command line there.');
}

async function cmdStatus() {
  const { loadConfig, dataDir } = await import('../src/config.mjs');
  const { getJson, VERSION } = await import('../src/daemon.mjs');
  const { API_PREFIX } = await import('../src/api.mjs');
  const config = loadConfig();
  console.log(`agy-plus ${VERSION}`);
  console.log(`data directory: ${dataDir()}`);
  if (SUPPORTED) {
    const loginItem = await import('../src/loginitem.mjs');
    console.log(`login item:     ${(await loginItem.isLoaded()) ? 'loaded' : 'not loaded'}`);
  }
  const { answer, foreign } = await askDaemon(config.ports.devui);
  if (!answer || foreign) {
    console.log(`daemon:         not running${foreign ? ` (port ${config.ports.devui} is served by the agy-plus of another user)` : ''}`);
    if (SUPPORTED) {
      const env = await import('../src/env.mjs');
      const values = await env.readEnv(env.sessionEnvRunner(), env.allOurEnv(config.ports));
      for (const [name, { value, ours }] of Object.entries(values)) {
        if (value) console.log(`WARNING: ${name}=${value}${ours ? ` still points at agy-plus. Run: ${unsetHint(name)}` : ''}`);
      }
    }
    return;
  }
  console.log(`daemon:         running (pid ${answer.pid})`);
  const state = await getJson(config.ports.devui, `${API_PREFIX}state.json`);
  if (!state) {
    console.log('could not read the state from the daemon');
    if (await outsideDesktop()) console.log('(it answers only programs in your desktop session; this one runs over SSH or as a service)');
    return;
  }
  const update = state.update;
  if (update) {
    const auto = update.enabled ? '' : ' (the daily check is off)';
    if (update.available) {
      const button = update.installable ? 'Click "Update now" in Settings > AGY Plus, or run' : 'To update, run';
      console.log(`updates:        agy-plus ${update.latest} is available. ${button} the install command again:`);
      console.log(`                  ${update.command}`);
    } else if (update.checking) console.log('updates:        checking now');
    else if (update.error) console.log(`updates:        the last check failed: ${update.error}${auto}`);
    else if (update.checkedAt) console.log(`updates:        up to date, checked ${new Date(update.checkedAt).toLocaleString()}${auto}`);
    else console.log(`updates:        not checked yet${auto}`);
  }
  const client = !state.app.installed
    ? `not found at ${state.app.path}`
    : `${state.app.version}, ${state.client.running ? 'running' : 'not running'}` +
      (state.client.running ? (state.client.routed ? ', through agy-plus' : ', direct') : '');
  console.log(`rewriting:      ${state.enabled ? 'on' : 'off'}`);
  console.log(`variables:      ${state.env.status}`);
  console.log(`Antigravity:    ${client}`);
  const names = Object.keys(state.overrides);
  console.log(`overrides:      ${names.length}`);
  for (const name of names) console.log(`  ${name} = ${state.overrides[name]}`);
  const activeFeatures = Object.entries(state.features || {})
    .filter(([, on]) => on)
    .map(([name]) => name);
  if (activeFeatures.length > 0) console.log(`features:       ${activeFeatures.join(', ')}`);
  if (state.templates && state.templates.activeCount > 0) {
    const t = state.templates;
    const summary = t.seenAt
      ? `, last: profiles=${t.profiles} override=${t.changed} inserted=${t.inserted} markers_missing=${t.missing}`
      : '';
    console.log(`templates:      ${t.activeCount} active (${t.customCount} custom)${summary}`);
  }
  if (state.skills && Array.isArray(state.skills.disabled) && state.skills.disabled.length > 0) {
    console.log(`skills off:     ${state.skills.disabled.join(', ')}`);
  }
  const by = state.traffic?.byClient;
  if (by) {
    console.log(`requests:       desktop app ${by.desktop}; passed through unchanged: agy command line ${by.cli}, other ${by.other}`);
  }
  for (const [name, last] of Object.entries(state.lastInjection)) {
    console.log(`last rewrite:   ${name} ${new Date(last.at).toLocaleTimeString()} ${last.ok ? `${last.applied.length} applied` : 'NOT PATCHED'}`);
  }
  if (state.pendingRestart) console.log(`pending:        restart Antigravity to apply (${state.pendingReason})`);
  for (const w of state.warnings) console.log(`warning:        ${w.code} ${w.detail}`);
}

async function cmdSkills(args) {
  const { loadConfig, saveConfig, files } = await import('../src/config.mjs');
  const { DEFAULT_SKILL_TARGETS, createSkillManager, isValidSkillName } = await import('../src/skills.mjs');
  const [action = 'list', ...rest] = args;
  const config = loadConfig();
  const manager = createSkillManager({ backupDir: files.skillsBackup() });

  if (action === 'list') {
    const view = manager.status(config.disabledSkills);
    console.log(`builtin dir:    ${view.builtinDir}`);
    console.log(`backup dir:     ${files.skillsBackup()}`);
    console.log(`checksum:       ${view.checksumPresent ? 'present' : view.available ? 'MISSING' : 'n/a'}`);
    const enabled = view.items.filter((item) => item.enabled).map((item) => item.name);
    const disabled = view.items.filter((item) => !item.enabled).map((item) => item.name);
    console.log(`enabled:        ${enabled.length > 0 ? enabled.join(' ') : '(none)'}`);
    console.log(`disabled:       ${disabled.length > 0 ? disabled.join(' ') : '(none)'}`);
    return;
  }

  if (action !== 'off' && action !== 'on') {
    fail('usage: agy-plus skills [list | off [name ...] | on [--all | name ...]]');
  }
  const allFlag = action === 'on' && rest.includes('--all');
  const targets = allFlag ? [] : rest.length > 0 ? rest : [...DEFAULT_SKILL_TARGETS];
  for (const name of targets) {
    if (!isValidSkillName(name)) fail(`invalid skill name: ${name}`);
  }
  const disabled = new Set(config.disabledSkills);
  if (action === 'off') {
    for (const name of targets) disabled.add(name);
  } else if (allFlag) {
    disabled.clear();
  } else {
    for (const name of targets) disabled.delete(name);
  }
  const next = { ...config, disabledSkills: [...disabled] };
  saveConfig(next);
  const out = manager.reconcile(next.enabled ? next.disabledSkills : []);
  if (out.moved.length > 0) console.log(`moved to backup: ${out.moved.join(', ')}`);
  if (out.restored.length > 0) console.log(`restored: ${out.restored.join(', ')}`);
  if (out.moved.length === 0 && out.restored.length === 0) {
    console.log(`saved disabledSkills: ${next.disabledSkills.length > 0 ? next.disabledSkills.join(', ') : '(none)'}`);
  }
}

const [command = 'help', ...args] = process.argv.slice(2);
switch (command) {
  case 'daemon':
    await cmdDaemon();
    break;
  case 'install':
    await cmdInstall();
    break;
  case 'uninstall':
    await cmdUninstall(args);
    break;
  case 'status':
    await cmdStatus();
    break;
  case 'skills':
    await cmdSkills(args);
    break;
  case '--version':
  case '-v':
  case 'version': {
    const { VERSION } = await import('../src/daemon.mjs');
    console.log(VERSION);
    break;
  }
  case 'help':
  case '--help':
  case '-h':
    console.log(HELP);
    break;
  default:
    console.error(`agy-plus: unknown command "${command}"\n`);
    console.error(HELP);
    process.exit(2);
}
