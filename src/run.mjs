// Running other programs, and waiting. Every program is started with execFile and fixed
// arguments; nothing is passed through a shell.

import { execFile } from 'node:child_process';
import fs from 'node:fs';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run a program. Resolves { ok, code, stdout, stderr }; never rejects. `code` is the exit
 * status, or null when the program did not run to its end (not found, timed out, killed, or
 * more output than fits).
 */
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

/**
 * Do a file operation again for a short time while Windows says the file is in use: a
 * program that just ended, a virus scanner or the search index can hold a file for a moment.
 * Other systems do not lock files this way, so there the first failure is final.
 */
export function retryBusy(operation, { tries = 20, waitMs = 250 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return operation();
    } catch (err) {
      const busy = process.platform === 'win32' && ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(err?.code);
      if (!busy || attempt >= tries) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
}

/** Write a file so that a reader sees the old content or the new one, never a part. */
export function writeFileAtomic(file, text, mode = 0o600) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode });
  try {
    retryBusy(() => fs.renameSync(tmp, file), { tries: 8, waitMs: 50 });
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}
