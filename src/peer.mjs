// Who sent a request that arrived on one of our local ports?
//
// The settings page of agy-plus lives inside the Antigravity window, and its requests reach
// us through the language server (see api.mjs). Nothing secret can travel with them: the
// language server takes its page files from a plain address, and every file we serve there
// can be read by any program on this machine. So the sender is not asked for a secret. It is
// looked up instead: a request is answered only when it comes from a program that runs as
// the same user as agy-plus.
//
// macOS: lsof gives the answer. Without root rights it lists only the processes of the user
// who runs it, so a connection that it lists belongs to that user.
//
// Windows: netstat -ano lists the connections of every user, with the process at each end,
// and tasklist tells the desktop session of each process. Only the processes in the same
// desktop session as agy-plus count as ours: another user cannot start a program in our
// session. Session 0 holds the services and SSH logins of every user, so a daemon that runs
// there has nobody it can trust and refuses every request. (The login item starts it in the
// user's desktop session.) The owner of a process is not compared: a program started in our
// session with the password of another account (runas) counts as ours, as everything else
// in the session does.
//
// There are two cases:
//
//   - The program on the other end of the connection accepts no connections itself. Then it
//     is the sender (the command line of agy-plus, for example), and it is one of ours.
//
//   - The program on the other end accepts connections itself: it may pass on the request of
//     somebody else. The language server does exactly that, for anybody who can reach its
//     local port, without asking who it is. So every connection that it has accepted must
//     come from a program of ours as well, and so on along the chain. One connection whose
//     other end is not in the listing (a program of another user of this machine) is enough
//     to refuse the request: we cannot tell which of the connections it came through.
//
// A program can also go away right after it sent its request, so that its connection is
// missing from the listing. The program that passed the request on then ends its connection
// to us, or still holds the dead connection. Both are noticed: a request is answered only
// while the connection it came through is still open after the listing.

import { run, sleep } from './run.mjs';
import { system32, tasklist } from './winshell.mjs';

const LSOF = '/usr/sbin/lsof';

/** "[::ffff:127.0.0.1]:80" is the same end as "127.0.0.1:80". */
function plain(end) {
  const mapped = /^\[::ffff:(\d+\.\d+\.\d+\.\d+)\](:\d+)$/i.exec(end);
  return mapped ? mapped[1] + mapped[2] : end;
}

const portOf = (end) => end.slice(end.lastIndexOf(':') + 1);

/**
 * The TCP sockets in the output of `lsof -Fpn`: [{ pid, local, remote }].
 * A socket that waits for connections has a line "n127.0.0.1:54720", and its `remote` is
 * null. A connection has a line "n127.0.0.1:50001->127.0.0.1:47933": this end first.
 */
export function parseSockets(text) {
  const out = [];
  let pid = null;
  for (const row of String(text).split('\n')) {
    const line = row.trim();
    if (line.startsWith('p')) {
      pid = /^p\d+$/.test(line) ? Number(line.slice(1)) : null;
    } else if (line.startsWith('n') && pid !== null) {
      const at = line.indexOf('->');
      if (at === -1) out.push({ pid, local: plain(line.slice(1)), remote: null });
      else out.push({ pid, local: plain(line.slice(1, at)), remote: plain(line.slice(at + 2)) });
    }
  }
  return out;
}

/**
 * Where does a request come from that arrived on the connection from 127.0.0.1:`peerPort`
 * to our `port`? `sockets` are the TCP sockets of every program of our user.
 * @returns {'own'|'relayed'|'stranger'|'unknown-sender'}
 *   'own':            from a program of ours that accepts no connections itself.
 *   'relayed':        through a program of ours that accepts connections, and every
 *                     connection into the chain comes from a program of ours.
 *   'stranger':       the other end of the connection is not a program of ours.
 *   'unknown-sender': a program in the chain has accepted a connection whose other end is
 *                     not a program of ours.
 */
export function judge(sockets, port, peerPort) {
  const byPid = new Map();
  const opener = new Map();
  for (const socket of sockets) {
    if (!byPid.has(socket.pid)) byPid.set(socket.pid, []);
    byPid.get(socket.pid).push(socket);
    if (socket.remote !== null) opener.set(`${socket.local}->${socket.remote}`, socket.pid);
  }
  const first = opener.get(`127.0.0.1:${peerPort}->127.0.0.1:${port}`);
  if (first === undefined) return 'stranger';

  let relayed = false;
  const seen = new Set([first]);
  const queue = [first];
  while (queue.length > 0) {
    const mine = byPid.get(queue.pop()) || [];
    const listening = new Set(mine.filter((socket) => socket.remote === null).map((socket) => portOf(socket.local)));
    if (listening.size === 0) continue;
    relayed = true;
    for (const socket of mine) {
      // A connection that the program opened itself has a port of its own on this end.
      if (socket.remote === null || !listening.has(portOf(socket.local))) continue;
      const from = opener.get(`${socket.remote}->${socket.local}`);
      if (from === undefined) return 'unknown-sender';
      if (!seen.has(from)) {
        seen.add(from);
        queue.push(from);
      }
    }
  }
  return relayed ? 'relayed' : 'own';
}

/**
 * The TCP sockets in the output of `netstat -ano`: [{ pid, local, remote }]. A socket that
 * waits for connections has the remote end 0.0.0.0:0 or [::]:0. The state column is not
 * read: Windows translates it.
 */
export function parseNetstat(text) {
  const out = [];
  for (const row of String(text).split(/\r?\n/)) {
    const fields = row.trim().split(/\s+/);
    if (fields[0] !== 'TCP' || fields.length !== 5) continue;
    const pid = Number(fields[4]);
    // Connections that are closing (TIME_WAIT) belong to no process.
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const waiting = /^(?:0\.0\.0\.0|\[::\]|\*):(?:0|\*)$/.test(fields[2]);
    out.push({ pid, local: plain(fields[1]), remote: waiting ? null : plain(fields[2]) });
  }
  return out;
}

/** The sockets of the processes in the desktop session of `ownPid`. None when that is session 0. */
export function sameSession(sockets, processes, ownPid = process.pid) {
  const sessionOf = new Map(processes.map((p) => [p.pid, p.session]));
  const own = sessionOf.get(ownPid);
  if (own === undefined || own === 0) return [];
  return sockets.filter((socket) => sessionOf.get(socket.pid) === own);
}

/** The sockets of the processes of our desktop session, or null when they cannot be listed. */
async function listSocketsWindows({ timeoutMs }) {
  const [net, processes] = await Promise.all([
    run(system32('NETSTAT.EXE'), ['-ano'], { timeout: timeoutMs }),
    tasklist({ timeout: timeoutMs }),
  ]);
  return net.ok && processes !== null ? sameSession(parseNetstat(net.stdout), processes) : null;
}

/** The sockets of the processes of our user, or null when they cannot be listed. */
async function listSockets({ lsof, uid, timeoutMs }) {
  const result = await run(lsof, ['-nP', '-a', '-u', String(uid), '-iTCP', '-Fpn'], { timeout: timeoutMs });
  // lsof ends with a status of its own when it lists nothing or cannot read one process.
  // A listing that was cut short is worse than none: a connection may be missing from it.
  return result.code === null ? null : parseSockets(result.stdout);
}

/**
 * Is the program that waits for connections on our local `port` one of ours (see the top of
 * this file)? Null when that cannot be found out; from session 0 on Windows it never can.
 * The daemon asks this when its port is taken by something that says it is agy-plus: the
 * agy-plus of another user of this machine is of no use to us, and anybody can say the words.
 */
export async function isOurListener(port, { platform = process.platform, timeoutMs = 5000 } = {}) {
  if (platform === 'win32' && !((await tasklist({ timeout: timeoutMs })) || []).find((p) => p.pid === process.pid)?.session) return null;
  const sockets = await (platform === 'win32' ? listSocketsWindows({ timeoutMs }) : listSockets({ lsof: LSOF, uid: process.getuid(), timeoutMs }));
  return sockets && sockets.some((socket) => socket.remote === null && portOf(socket.local) === String(port));
}

/**
 * @param {object} [options]
 * @param {number} [options.retries]   lsof reads one process after the other, so a connection
 *                                     that is opened or closed meanwhile can look like the
 *                                     connection of an unknown sender. A later listing tells
 *                                     them apart: this many more are made, `retryMs` apart.
 * @param {number} [options.retryMs]
 * @param {number} [options.settleMs]  How long a relayed request waits after the listing for
 *                                     the news that its connection has ended.
 * @returns {(socket: import('node:net').Socket) => Promise<boolean>}
 *          Resolves to true when the request on `socket` comes from a program of our own
 *          user (on Windows: of our desktop session). When that cannot be found out, the
 *          answer is false.
 */
export function createPeerCheck({
  lsof = LSOF,
  uid = process.getuid?.(),
  timeoutMs = 3000,
  retries = 2,
  retryMs = 80,
  settleMs = 10,
  platform = process.platform,
  list = platform === 'win32' ? listSocketsWindows : listSockets,
} = {}) {
  // At most one listing runs at a time, and requests that arrive meanwhile share the next
  // one: a listing must start after the request has arrived. No answer is remembered: the
  // language server sends the requests of all its callers over the same connection.
  let running = null;
  let waiting = null;

  function listing() {
    if (!running) {
      running = Promise.resolve()
        .then(() => list({ lsof, uid, timeoutMs }))
        .then((sockets) => sockets || [], () => [])
        .finally(() => {
          running = null;
        });
      return running;
    }
    if (!waiting) {
      waiting = running.then(() => {
        waiting = null;
        return listing();
      });
    }
    return waiting;
  }

  const open = (socket) => !socket.destroyed && !socket.readableEnded && !socket.writableEnded;

  return async function isOurs(socket) {
    if (!socket || !open(socket)) return false;
    // On Windows the session takes the place of the user (see above).
    if (platform !== 'win32' && (uid === undefined || uid === null)) return false;
    if (socket.remoteAddress !== '127.0.0.1' || !socket.remotePort || !socket.localPort) return false;
    let verdict = judge(await listing(), socket.localPort, socket.remotePort);
    for (let left = retries; verdict === 'unknown-sender' && left > 0; left -= 1) {
      await sleep(retryMs);
      if (!open(socket)) return false;
      verdict = judge(await listing(), socket.localPort, socket.remotePort);
    }
    if (verdict === 'own') return open(socket);
    if (verdict !== 'relayed') return false;
    await sleep(settleMs);
    return open(socket);
  };
}
