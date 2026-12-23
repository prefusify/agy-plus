// The environment variables that point Antigravity at this program: one for the forwarder of
// its cloud requests, and one for the page files, which hold the settings page of agy-plus.
//
// They live in the login session, so every app started afterwards inherits them:
//   - macOS: launchctl setenv. The values are gone after a restart of the computer.
//   - Windows: the user environment (HKCU\Environment). Setting a value there tells
//     Explorer, which passes it on to every program started from the Start menu, the
//     taskbar or a shortcut. The values stay after a restart of the computer; the daemon
//     starts again at login and serves them.
// The dangerous state is "variable still set, nobody listening": a client started then
// cannot reach the cloud. The rules below exist to avoid it:
//   - set a variable only after our port is listening;
//   - never overwrite a value somebody else set;
//   - clear a variable only when its value is ours.

import { run } from './run.mjs';
import { powershell, psQuote, system32 } from './winshell.mjs';

export const ENV_NAMES = Object.freeze({ cloudcode: 'CLOUD_CODE_URL', aicode: 'AICODE_ENDPOINT_URL', devui: 'AGY_DEV_UI_URL' });

/** The variable for the forwarder, { CLOUD_CODE_URL: 'http://127.0.0.1:47931' }. */
export function ourEnv(ports) {
  return { [ENV_NAMES.cloudcode]: `http://127.0.0.1:${ports.cloudcode}` };
}

/**
 * The variable that agy-plus set up to 0.7.0. It is only cleared now, never set: the client
 * takes the host for dictation and voice mode from it too, and always speaks TLS to that
 * host, also when the address says http. A plain HTTP port of ours cannot answer that.
 */
export function oldEnv(ports) {
  return { [ENV_NAMES.aicode]: `http://127.0.0.1:${ports.aicode}` };
}

/** The variable that makes the client take its page files from us. Set while those files can be served. */
export function ourUiEnv(ports) {
  return { [ENV_NAMES.devui]: `http://127.0.0.1:${ports.devui}` };
}

/** Every variable that this or an earlier version of agy-plus can have set. */
export function allOurEnv(ports) {
  return { ...ourEnv(ports), ...oldEnv(ports), ...ourUiEnv(ports) };
}

/** Reads and writes the login-session environment of this system. Replaced by a fake in the tests. */
export function sessionEnvRunner(platform = process.platform) {
  if (platform === 'darwin') return launchctlRunner();
  if (platform === 'win32') return windowsRunner();
  const unsupported = async () => {
    throw new Error('agy-plus can set login-session variables on macOS and Windows only');
  };
  return { get: unsupported, set: unsupported, unset: unsupported };
}

/** The value of `name` in the output of `reg query HKCU\Environment`. Exported for the tests. */
export function parseRegQuery(text, name) {
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s+(\S+)\s+REG_(?:EXPAND_)?SZ(?:\s+(.*))?$/.exec(line);
    if (m && m[1].toLowerCase() === name.toLowerCase()) return (m[2] || '').trim();
  }
  return '';
}

const VALID_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The user environment of Windows. Reading uses reg.exe, which is quick. Writing goes
 * through .NET, which also sends WM_SETTINGCHANGE: Explorer then takes the new value for
 * the programs it starts. That message reaches only the desktop session it is sent from,
 * so the daemon must run in the user's desktop session (the login item makes sure of it).
 */
export function windowsRunner() {
  const write = async (name, value) => {
    if (!VALID_NAME.test(name)) throw new Error(`invalid variable name: ${name}`);
    const literal = value === null ? '$null' : psQuote(value);
    const result = await powershell(`[Environment]::SetEnvironmentVariable(${psQuote(name)}, ${literal}, 'User')`);
    if (!result.ok) throw new Error(`could not ${value === null ? 'clear' : 'set'} ${name}: ${result.stderr.trim()}`);
  };
  return {
    get: async (name) => {
      if (!VALID_NAME.test(name)) throw new Error(`invalid variable name: ${name}`);
      // The whole key is asked for. reg.exe then ends with 0 also when the value is not there,
      // so a failure means that reg.exe gave no answer (an administrator can switch it off),
      // and not that the variable is unset. .NET is asked then, which is slower.
      const result = await run(system32('reg.exe'), ['query', 'HKCU\\Environment'], { timeout: 5000 });
      if (result.ok) return parseRegQuery(result.stdout, name);
      const slow = await powershell(`[Console]::Out.Write([Environment]::GetEnvironmentVariable(${psQuote(name)}, 'User'))`);
      if (!slow.ok) throw new Error(`could not read ${name}: ${slow.stderr.trim()}`);
      return slow.stdout.trim();
    },
    set: (name, value) => write(name, value),
    unset: (name) => write(name, null),
  };
}

/** The login-session environment of macOS. */
export function launchctlRunner() {
  const launchctl = async (...args) => {
    const result = await run('/bin/launchctl', args, { timeout: 5000 });
    if (!result.ok) throw new Error(`launchctl ${args[0]} ${args[1]} failed: ${result.stderr.trim()}`);
    return result.stdout.trim();
  };
  return {
    get: (name) => launchctl('getenv', name),
    set: async (name, value) => void (await launchctl('setenv', name, value)),
    unset: async (name) => void (await launchctl('unsetenv', name)),
  };
}

/**
 * { NAME: { value, ours } }. A variable that could not be read (after a second try) has
 * `unknown: true` as well: it is then neither set nor cleared, because it may hold the value
 * of another program.
 */
export async function readEnv(runner, desired) {
  const out = {};
  for (const [name, want] of Object.entries(desired)) {
    try {
      const value = await runner.get(name).catch(() => runner.get(name));
      out[name] = { value, ours: value === want };
    } catch {
      out[name] = { value: '', ours: false, unknown: true };
    }
  }
  return out;
}

/**
 * Set each variable unless somebody else already set it.
 * @returns {{ ok: boolean, results: Record<string, 'set'|'kept'|'conflict'|'error'>, conflicts: Record<string, string> }}
 */
export async function applyEnv(runner, desired) {
  const results = {};
  const conflicts = {};
  const current = await readEnv(runner, desired);
  // Check every variable first: they are set together or not at all.
  for (const [name, { value, ours }] of Object.entries(current)) {
    if (value && !ours) conflicts[name] = value;
  }
  if (Object.keys(conflicts).length > 0) {
    for (const name of Object.keys(desired)) results[name] = conflicts[name] ? 'conflict' : 'kept';
    return { ok: false, results, conflicts };
  }
  if (Object.values(current).some((entry) => entry.unknown)) {
    for (const name of Object.keys(desired)) results[name] = current[name].unknown ? 'error' : 'kept';
    return { ok: false, results, conflicts };
  }
  let ok = true;
  for (const [name, want] of Object.entries(desired)) {
    if (current[name].ours) {
      results[name] = 'kept';
      continue;
    }
    try {
      await runner.set(name, want);
      results[name] = 'set';
    } catch {
      results[name] = 'error';
      ok = false;
    }
  }
  if (!ok) await clearEnv(runner, desired);
  return { ok, results, conflicts };
}

/** Clear each variable whose current value is ours. Foreign values are left alone. */
export async function clearEnv(runner, desired) {
  const results = {};
  const current = await readEnv(runner, desired);
  for (const [name, { value, ours, unknown }] of Object.entries(current)) {
    if (unknown) {
      results[name] = 'error';
    } else if (!value) {
      results[name] = 'absent';
    } else if (!ours) {
      results[name] = 'foreign';
    } else {
      try {
        await runner.unset(name);
        results[name] = 'cleared';
      } catch {
        results[name] = 'error';
      }
    }
  }
  return results;
}
