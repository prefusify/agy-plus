// What we can learn about Antigravity on Windows, and how to restart it.
//
// The processes are listed with tasklist, which is quick. Their paths, command lines and
// start times come from PowerShell (CIM), which takes a third of a second; it is asked only
// when the list of Antigravity processes has changed.
//
// Windows has no command that shows the environment of another process. A short C# routine
// reads it from the process itself (its PEB), which Windows allows for the processes of the
// same user. The environment of a process does not change after it started, so it is read
// once per language server process.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ENV_NAMES, windowsRunner } from './env.mjs';
import { languageServerCandidates, mainExecutable } from './platform.mjs';
import { powershell, psQuote, run, system32, tasklist } from './winshell.mjs';

const MAIN_IMAGE = 'antigravity.exe';
const LS_IMAGE = 'language_server.exe';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lower = (text) => String(text || '').toLowerCase();

/**
 * The version in package.json inside resources\app.asar. An asar archive starts with two
 * pickles: 8 bytes that give the size of the header, then the header (a JSON text). File
 * offsets in the header count from the end of the header. Exported for the tests.
 */
export function readAsarVersion(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(16);
    if (fs.readSync(fd, head, 0, 16, 0) !== 16) return null;
    const headerSize = head.readUInt32LE(4);
    const jsonSize = head.readUInt32LE(12);
    if (jsonSize === 0 || jsonSize > headerSize || headerSize > 256 * 1024 * 1024) return null;
    const json = Buffer.alloc(jsonSize);
    if (fs.readSync(fd, json, 0, jsonSize, 16) !== jsonSize) return null;
    const entry = JSON.parse(json.toString('utf8'))?.files?.['package.json'];
    if (!entry || entry.unpacked || !Number.isInteger(entry.size) || entry.size > 1024 * 1024) return null;
    const content = Buffer.alloc(entry.size);
    if (fs.readSync(fd, content, 0, entry.size, 8 + headerSize + Number(entry.offset)) !== entry.size) return null;
    const version = JSON.parse(content.toString('utf8')).version;
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** { installed, version, bundleId } */
export async function appInfo(appPath) {
  if (!fs.existsSync(mainExecutable(appPath, 'win32'))) return { installed: false, version: null, bundleId: null };
  return { installed: true, version: readAsarVersion(path.win32.join(appPath, 'resources', 'app.asar')), bundleId: null };
}

// The client runs programs of its own with Antigravity.exe too: plugin runtimes start it as
// Node (through the language server and cmd.exe). Such a process has the language server or
// the app among its ancestors; it is marked `nested` and is not a main process.
const DETAILS_SCRIPT = `
$all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine, CreationDate)
$byId = @{}
foreach ($p in $all) { $byId[[int]$p.ProcessId] = $p }
$list = @($all | Where-Object { $_.Name -eq 'Antigravity.exe' -or $_.Name -eq 'language_server.exe' } | ForEach-Object {
  $started = $null
  if ($_.CreationDate) { $started = [long]([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }
  $nested = $false
  $up = $byId[[int]$_.ParentProcessId]
  for ($i = 0; $i -lt 6 -and $up; $i++) {
    if ($up.Name -eq 'language_server.exe' -or $up.Name -eq 'Antigravity.exe') { $nested = $true; break }
    $up = $byId[[int]$up.ParentProcessId]
  }
  [pscustomobject]@{ pid = [int]$_.ProcessId; name = $_.Name; path = $_.ExecutablePath; command = $_.CommandLine; started = $started; nested = $nested }
})
ConvertTo-Json -InputObject $list -Compress -Depth 2
`;

/** The JSON printed by DETAILS_SCRIPT: [{ pid, name, path, command, started, nested }]. Exported for the tests. */
export function parseDetails(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text).trim() || '[]');
  } catch {
    return null;
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list
    .filter((p) => p && Number.isInteger(p.pid))
    .map((p) => ({
      pid: p.pid,
      name: String(p.name || ''),
      path: p.path ? String(p.path) : '',
      command: p.command ? String(p.command) : '',
      started: Number.isFinite(p.started) ? p.started : null,
      nested: p.nested === true,
    }));
}

let details = { key: null, list: [] };

/** The Antigravity processes with path, command line and start time. */
async function processes() {
  const all = await tasklist();
  if (all === null) return details.list;
  const ours = all.filter((p) => lower(p.image) === MAIN_IMAGE || lower(p.image) === LS_IMAGE);
  const key = ours
    .map((p) => p.pid)
    .sort((a, b) => a - b)
    .join(',');
  if (key === details.key) return details.list;
  if (ours.length === 0) {
    details = { key, list: [] };
    return [];
  }
  const result = await powershell(DETAILS_SCRIPT);
  const list = result.ok ? parseDetails(result.stdout) : null;
  if (list === null) return [];
  details = { key, list };
  return list;
}

/** The path of the program a process runs; from the command line when Windows did not tell it. */
function programOf(p) {
  if (p.path) return p.path;
  const m = /^\s*"([^"]+)"|^\s*(\S+)/.exec(p.command);
  return m ? m[1] || m[2] : '';
}

/** Split the processes into the main process(es) of the app and its language server. Exported for the tests. */
export function pickProcesses(list, appPath) {
  const mainFile = lower(mainExecutable(appPath, 'win32'));
  const lsFile = lower(languageServerCandidates(appPath, 'win32')[0]);
  // Electron starts helpers (renderer, GPU, ...) from the same program with --type=.
  const mains = list.filter((p) => lower(programOf(p)) === mainFile && !/\s--type=/.test(p.command) && !p.nested);
  const ls = list.find((p) => lower(programOf(p)) === lsFile) || null;
  return { mains, ls };
}

/** The C# routine that reads the environment block of another process (64-bit). */
const READ_ENV_TYPE = `
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class AgyPlusProcessEnvironment {
  [StructLayout(LayoutKind.Sequential)] struct Pbi { public IntPtr ExitStatus; public IntPtr Peb; public IntPtr Affinity; public IntPtr Priority; public IntPtr Pid; public IntPtr ParentPid; }
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int cls, ref Pbi pbi, int len, out int ret);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadProcessMemory(IntPtr h, IntPtr addr, byte[] buf, IntPtr size, out IntPtr read);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  static byte[] Read(IntPtr h, IntPtr addr, int n) {
    var b = new byte[n]; IntPtr r;
    if (!ReadProcessMemory(h, addr, b, (IntPtr)n, out r)) throw new Exception("ReadProcessMemory " + Marshal.GetLastWin32Error());
    return b;
  }
  public static string Get(int pid) {
    IntPtr h = OpenProcess(0x0410, false, pid);
    if (h == IntPtr.Zero) throw new Exception("OpenProcess " + Marshal.GetLastWin32Error());
    try {
      var pbi = new Pbi(); int ret;
      int status = NtQueryInformationProcess(h, 0, ref pbi, Marshal.SizeOf(pbi), out ret);
      if (status != 0) throw new Exception("NtQueryInformationProcess " + status);
      IntPtr parameters = (IntPtr)BitConverter.ToInt64(Read(h, pbi.Peb + 0x20, 8), 0);
      byte[] p = Read(h, parameters, 0x400);
      IntPtr env = (IntPtr)BitConverter.ToInt64(p, 0x80);
      long size = BitConverter.ToInt64(p, 0x3F0);
      if (size <= 0 || size > (1 << 20)) size = 32768;
      return Encoding.Unicode.GetString(Read(h, env, (int)size));
    } finally { CloseHandle(h); }
  }
}
'@
`;

function readEnvScript(pid, names) {
  return `${READ_ENV_TYPE}
$wanted = @(${names.map(psQuote).join(', ')})
$out = @{}
foreach ($entry in ([AgyPlusProcessEnvironment]::Get(${Number(pid)}) -split [char]0)) {
  $at = $entry.IndexOf('=')
  if ($at -gt 0) { $name = $entry.Substring(0, $at); if ($wanted -contains $name) { $out[$name] = $entry.Substring($at + 1) } }
}
ConvertTo-Json -InputObject $out -Compress
`;
}

let envCache = { key: null, env: {} };

/** Our variables in the environment of a process: { NAME: value }. Null when they could not be read. */
async function processEnv(pid, started) {
  const key = `${pid}:${started}`;
  if (envCache.key === key) return envCache.env;
  const names = Object.values(ENV_NAMES);
  const result = await powershell(readEnvScript(pid, names));
  if (!result.ok) return null;
  let parsed;
  try {
    parsed = JSON.parse(result.stdout.trim() || '{}');
  } catch {
    return null;
  }
  const env = {};
  for (const name of names) env[name] = typeof parsed?.[name] === 'string' ? parsed[name] : '';
  envCache = { key, env };
  return env;
}

/**
 * The running client, if any:
 * { running, lsPid, lsStartedAt, endpointArg, env: { CLOUD_CODE_URL, AICODE_ENDPOINT_URL, AGY_DEV_UI_URL } }
 */
export async function clientState(appPath) {
  const state = { running: false, lsPid: null, lsStartedAt: null, endpointArg: null, env: {} };
  const { mains, ls } = pickProcesses(await processes(), appPath);
  state.running = mains.length > 0;
  if (!ls) return state;
  state.lsPid = ls.pid;
  state.lsStartedAt = ls.started;
  const arg = /--cloud_code_endpoint[= ](\S+)/.exec(ls.command);
  state.endpointArg = arg ? arg[1].replace(/^"|"$/g, '') : null;
  // When the environment cannot be read (a security program may block the routine), take the
  // values the user environment has now: a client is then rather restarted once too often than
  // left pointing at ports that nobody listens on after an uninstall.
  state.env = (await processEnv(ls.pid, ls.started)) || (await userEnv());
  return state;
}

/** Our variables as the user environment has them now: { NAME: value }. */
async function userEnv(runner = windowsRunner()) {
  const env = {};
  for (const name of Object.values(ENV_NAMES)) {
    try {
      env[name] = await runner.get(name);
    } catch {
      env[name] = '';
    }
  }
  return env;
}

/**
 * The environment for a client that we start: ours, with our variables as they are in the
 * user environment now. A program started from the Start menu gets the same values.
 * Exported for the tests.
 */
export function launchEnv(base, current) {
  const env = { ...base };
  for (const name of Object.values(ENV_NAMES)) {
    // Windows treats names without regard to case; drop every spelling first.
    for (const key of Object.keys(env)) if (key.toUpperCase() === name) delete env[key];
    if (current[name]) env[name] = current[name];
  }
  return env;
}

/** Quit the app (if it runs), wait for it to exit, start it again. */
export async function restartClient(appPath, { runner = windowsRunner() } = {}) {
  const info = await appInfo(appPath);
  if (!info.installed) return { ok: false, error: 'app not found' };
  const mainPids = async () => pickProcesses(await processes(), appPath).mains.map((p) => p.pid);
  const waitForExit = async (ms) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline && (await mainPids()).length > 0) await sleep(500);
    return (await mainPids()).length === 0;
  };

  let method = 'not-running';
  const running = await mainPids();
  if (running.length > 0) {
    // Without /F, taskkill asks the windows of the process to close, as a click on X would. The
    // app is never killed: it may be waiting for the user (unsaved work, a running agent), and
    // the macOS version does not kill it either.
    method = 'close';
    for (const pid of running) await run(system32('taskkill.exe'), ['/PID', String(pid)]);
    if (!(await waitForExit(20000))) return { ok: false, error: 'the app did not quit' };
    await sleep(800);
  }

  const current = await userEnv(runner);
  const started = await new Promise((resolve) => {
    try {
      const child = spawn(mainExecutable(appPath, 'win32'), [], {
        cwd: appPath,
        env: launchEnv(process.env, current),
        detached: true,
        stdio: 'ignore',
      });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
  return started ? { ok: true, method } : { ok: false, error: 'could not start the app' };
}
