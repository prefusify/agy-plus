// Running Windows programs and PowerShell scripts. Used on Windows only.
//
// A script is handed over with -EncodedCommand (UTF-16LE, base64), so no character of it
// passes through the quoting rules of a command line. Values inside a script are written
// as single-quoted PowerShell strings with psQuote().

import { execFile } from 'node:child_process';
import path from 'node:path';

const systemRoot = () => process.env.SystemRoot || process.env.windir || 'C:\\Windows';

export const system32 = (name) => path.win32.join(systemRoot(), 'System32', name);

export const POWERSHELL = () => path.win32.join(systemRoot(), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** A single-quoted PowerShell string: the only special character inside is the quote itself. */
export function psQuote(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

export function encodeCommand(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/** Run a program with fixed arguments. Resolves { ok, code, stdout, stderr }; never rejects. */
export function run(file, args, { timeout = 15000, env } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, ...(env ? { env } : {}) }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? (typeof err.code === 'number' ? err.code : null) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

/** One CSV line of tasklist: "image","pid","session name","session#","memory". */
function csvFields(line) {
  const out = [];
  const re = /"((?:[^"]|"")*)"/g;
  let m;
  while ((m = re.exec(line)) !== null) out.push(m[1].replaceAll('""', '"'));
  return out;
}

/** The output of `tasklist /fo csv /nh`: [{ image, pid, session }]. Exported for the tests. */
export function parseTasklist(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const fields = csvFields(line);
    if (fields.length < 4) continue;
    const pid = Number(fields[1]);
    const session = Number(fields[3]);
    if (!Number.isInteger(pid) || !Number.isInteger(session)) continue;
    out.push({ image: fields[0], pid, session });
  }
  return out;
}

/** Every process: [{ image, pid, session }], or null when tasklist failed. */
export async function tasklist({ timeout = 8000 } = {}) {
  const result = await run(system32('tasklist.exe'), ['/fo', 'csv', '/nh'], { timeout });
  return result.ok ? parseTasklist(result.stdout) : null;
}

/**
 * Run a PowerShell script. Its output is read as UTF-8: the script should not print
 * anything but ASCII, or JSON made with ConvertTo-Json (which escapes the rest).
 */
export function powershell(script, { timeout = 20000 } = {}) {
  // An error ends the script with its message as plain text on stderr (PowerShell would
  // otherwise print it as CLIXML when stderr is not a console).
  const wrapped = [
    "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.Encoding]::UTF8",
    'try {',
    script,
    "} catch { [Console]::Error.WriteLine($_.Exception.Message + ' [' + $_.FullyQualifiedErrorId + ']'); exit 1 }",
  ].join('\n');
  return run(POWERSHELL(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodeCommand(wrapped)], {
    timeout,
  });
}
