// Registering the daemon as a per-user login item on Windows: a Task Scheduler task that
// starts at login.
//
// The task runs in the user's desktop session (logon type Interactive), without raised
// rights. It has to: the environment variables reach Explorer only from that session (see
// env.mjs), and the caller check trusts only the processes of that session (see peer.mjs).
//
// launchd starts the daemon again when it stops; Task Scheduler does not (conhost ends with 0
// even when node was killed, so the task counts as a success). A second trigger therefore
// starts the task every minute; while the daemon runs, Task Scheduler skips those starts
// (MultipleInstances IgnoreNew). Without it, a daemon that died would leave the variables
// pointing at ports nobody listens on until the next login.
//
// The task runs a copy of node.exe in the data directory (runtime\node.exe), made at install.
// Installers such as winget keep Node in a folder named after its version and remove that
// folder at an upgrade; a task that pointed there would no longer start, and the variables
// would keep pointing at ports nobody listens on. Running install again refreshes the copy.
//
// node.exe is a console program; started directly, it would open a console window at every
// login. conhost.exe --headless runs it without one. Node also stops at once when the
// variable OPENSSL_CONF names a file it cannot read (a removed OpenSSL leaves such a variable
// behind; an elevated process over SSH may not follow the folder links that scoop makes);
// --openssl-config with an empty file of our own makes it ignore the variable.

import fs from 'node:fs';
import path from 'node:path';
import { dataDir, ensureDataDir } from './config.mjs';
import { copyProgram, installedRoot } from './launchd.mjs';
import { powershell, psQuote, system32 } from './winshell.mjs';

export const TASK_NAME = 'agy-plus';
export { installedRoot };

export const location = () => `Task Scheduler, task "${TASK_NAME}"`;
export const opensslConfigFile = () => path.win32.join(dataDir(), 'openssl.cnf');
export const runtimeDir = () => path.win32.join(dataDir(), 'runtime');

/**
 * Copy the running node.exe into the data directory. Returns the path the task should run.
 * Windows may keep the old copy locked for a moment after the old daemon ended, so the
 * replacement is tried for a few seconds. Throws when it cannot be done.
 */
function privateNode() {
  const target = path.win32.join(runtimeDir(), 'node.exe');
  if (path.win32.resolve(process.execPath).toLowerCase() === target.toLowerCase()) return target;
  fs.mkdirSync(runtimeDir(), { recursive: true });
  const staging = `${target}.new`;
  fs.copyFileSync(process.execPath, staging);
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.renameSync(staging, target);
      return target;
    } catch (err) {
      if (attempt >= 20) {
        fs.rmSync(staging, { force: true });
        throw new Error(`could not replace ${target}: ${err.message}`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
}

/** What the task runs. Exported for the tests. */
export function buildAction({ node, script, opensslConfig, home, conhost = system32('conhost.exe') }) {
  const quote = (text) => `"${text}"`;
  const args = ['--headless', quote(node), `--openssl-config=${quote(opensslConfig)}`, quote(script), 'daemon'];
  if (home) args.push(`--home=${quote(home)}`);
  return { execute: conhost, arguments: args.join(' ') };
}

/** The PowerShell script that registers and starts the task. Exported for the tests. */
export function buildRegisterScript({ action, workingDirectory }) {
  return `
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute ${psQuote(action.execute)} -Argument ${psQuote(action.arguments)} -WorkingDirectory ${psQuote(workingDirectory)}
$logon = New-ScheduledTaskTrigger -AtLogOn -User $user
# Every minute, without end (an empty duration). While the daemon runs, IgnoreNew skips these starts.
$watch = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -Priority 5
Register-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -Action $action -Trigger @($logon, $watch) -Principal $principal -Settings $settings -Description 'agy-plus: local forwarders and settings page for Antigravity' -Force | Out-Null
# Registered from an administrator terminal, the task belongs to the Administrators group and
# the user may only read it: uninstall from a normal terminal would then fail. Give the user
# full control in every case.
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$service = New-Object -ComObject Schedule.Service
$service.Connect()
$service.GetFolder('\\').GetTask(${psQuote(TASK_NAME)}).SetSecurityDescriptor("D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;FA;;;$sid)", 0)
Start-ScheduledTask -TaskName ${psQuote(TASK_NAME)}
'started'
`;
}

/** The PowerShell script that stops and removes the task. Exported for the tests. */
export function buildRemoveScript({ root }) {
  return `
$task = Get-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -ErrorAction SilentlyContinue
if (-not $task) { 'absent'; return }
Stop-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -Confirm:$false
# Ending the task ends conhost; make sure the daemon under it is gone before a new one starts.
$root = ${psQuote(root)}
$deadline = (Get-Date).AddSeconds(10)
do {
  $left = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($root) -and $_.CommandLine.Contains(' daemon') })
  if ($left.Count -eq 0) { break }
  foreach ($p in $left) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 300
} while ((Get-Date) -lt $deadline)
'removed'
`;
}

export async function isLoaded() {
  const result = await powershell(`if (Get-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }`);
  return result.ok && result.stdout.trim() === 'yes';
}

/** A friendlier text for the errors of Task Scheduler. Exported for the tests. */
export function explainTaskError(stderr) {
  const text = String(stderr || '').trim();
  // 0x80070005: access denied. The task can then only be changed by an administrator (an
  // administrator changed it, or it was registered before its access was set at install).
  if (/0x80070005|access is denied/i.test(text)) {
    return `access denied by Task Scheduler. The task "${TASK_NAME}" was registered from an administrator terminal; run this command once from an administrator terminal (${text})`;
  }
  return text;
}

/**
 * Stop the daemon and remove the task. Unlike launchd, Task Scheduler gives the daemon no
 * chance to clear its variables: the caller does that (uninstall), or the next daemon takes
 * them over (install).
 */
export async function unload() {
  const result = await powershell(buildRemoveScript({ root: installedRoot() }), { timeout: 60000 });
  const said = result.stdout.trim();
  if (!result.ok) return { ok: false, wasLoaded: true, stderr: explainTaskError(result.stderr) };
  return { ok: true, wasLoaded: said !== 'absent' };
}

export async function load({ home = process.env.AGY_PLUS_HOME || '' } = {}) {
  const root = copyProgram();
  ensureDataDir();
  if (!fs.existsSync(opensslConfigFile())) fs.writeFileSync(opensslConfigFile(), '');
  let node;
  try {
    node = privateNode();
  } catch (err) {
    return { ok: false, stderr: err.message, plist: location(), root };
  }
  const action = buildAction({
    node,
    script: path.win32.join(root, 'bin', 'agy-plus.mjs'),
    opensslConfig: opensslConfigFile(),
    home,
  });
  const result = await powershell(buildRegisterScript({ action, workingDirectory: root }), { timeout: 60000 });
  return { ok: result.ok, stderr: explainTaskError(result.stderr), plist: location(), root };
}

export function removeFiles({ purge = false } = {}) {
  fs.rmSync(installedRoot(), { recursive: true, force: true });
  fs.rmSync(runtimeDir(), { recursive: true, force: true });
  if (purge) fs.rmSync(dataDir(), { recursive: true, force: true });
}
