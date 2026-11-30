// Whether a newer agy-plus is out, and whether the update button can install it.
//
// The one-step installers install the main branch of the GitHub repository, so the version
// in package.json on that branch is the newest one a user can get. While the check is on
// (config.updateCheck, on by default), the daemon reads that file at most once a day and
// keeps the answer in update.json. The request is a plain GET of a public file; nothing of
// the user is sent. Only three things are taken from the answer: the version (in the form
// 1.2.3), engines.node and agyPlus.loginItem. The command that the page and `status` show is
// written here, not taken from it.
//
// The update button (selfupdate.mjs) cannot bring a newer Node.js or a new login item; only
// the installers can. agyPlus.loginItem is a number that is raised in a version whose login
// item or installers changed in a way that needs a new install.
//
// A redirect is followed: GitHub redirects the files of a renamed repository, and a copy
// that is installed should still learn about the versions after the new name.

import fs from 'node:fs';
import { writeFileAtomic } from './run.mjs';

export const REPOSITORY = 'prefusify/agy-plus';
const RAW = `https://raw.githubusercontent.com/${REPOSITORY}/main`;
export const LATEST_URL = `${RAW}/package.json`;
/** The archive of the main branch: what the one-step installers download, and the update button too. */
export const ARCHIVE_URL = `https://github.com/${REPOSITORY}/archive/refs/heads/main.tar.gz`;
export const CHANGELOG_URL = `https://github.com/${REPOSITORY}/blob/main/CHANGELOG.md`;

/**
 * Where new versions come from. For a test of a whole update, AGY_PLUS_UPDATE_FROM names
 * another place that serves package.json and main.tar.gz.
 */
export function updateSource(env = process.env) {
  const from = String(env.AGY_PLUS_UPDATE_FROM || '').replace(/\/+$/, '');
  return from ? { latest: `${from}/package.json`, archive: `${from}/main.tar.gz` } : { latest: LATEST_URL, archive: ARCHIVE_URL };
}

const MAX_BYTES = 64 * 1024;
const VERSION_RE = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/;

/** [major, minor, patch] of a version such as 0.4.1, or null. Versions with a suffix (1.0.0-beta) are not used. */
export function parseVersion(text) {
  const match = typeof text === 'string' ? VERSION_RE.exec(text) : null;
  return match ? match.slice(1).map(Number) : null;
}

/** -1, 0 or 1 for two versions as [major, minor, patch]. */
function compareParts(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}

/** Is `latest` a higher version than `current`? False when either one is not a version. */
export function isNewer(latest, current) {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  return Boolean(a && b) && compareParts(a, b) > 0;
}

/** The lowest Node.js that `engines.node` allows ('>=18', '>=20.6'), or null for a range of another form. */
export function minimumNode(range) {
  const match = typeof range === 'string' ? /^>=\s*(\d{1,4})(?:\.(\d{1,4}))?(?:\.(\d{1,4}))?$/.exec(range.trim()) : null;
  return match ? [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)] : null;
}

/**
 * What a version (its package.json) needs that the update button cannot give: 'node' (a
 * newer Node.js than this one, or a range that cannot be read), 'login-item' (a new login
 * item), or null.
 */
export function installerNeed(pkg, { loginItem, nodeVersion = process.versions.node }) {
  const need = minimumNode(pkg?.engines?.node);
  const have = parseVersion(nodeVersion);
  if (!need || !have || compareParts(have, need) < 0) return 'node';
  if ((pkg?.agyPlus?.loginItem ?? null) !== loginItem) return 'login-item';
  return null;
}

/** Only what is used of a package.json: the version, engines.node and agyPlus.loginItem. */
function manifestOf(pkg) {
  const node = pkg?.engines?.node;
  const loginItem = pkg?.agyPlus?.loginItem;
  return {
    version: pkg?.version,
    engines: { node: typeof node === 'string' && node.length <= 50 ? node : null },
    agyPlus: { loginItem: Number.isSafeInteger(loginItem) ? loginItem : null },
  };
}

/** The command that installs the newest version: the one-step installer of this system. */
export function updateCommand(platform = process.platform) {
  return platform === 'win32' ? `irm ${RAW}/install.ps1 | iex` : `curl -fsSL ${RAW}/install.sh | bash`;
}

/** Why a check failed, in a few words. fetch says only "fetch failed"; the code is in the cause. */
function reasonOf(err) {
  const message = String(err?.message || err);
  const code = err?.cause?.code;
  return typeof code === 'string' && !message.includes(code) ? `${message} (${code})` : message;
}

/**
 * package.json on the main branch, as far as it is used: { version, engines: { node },
 * agyPlus: { loginItem } }. Rejects when the answer has no version number.
 */
export async function fetchLatestVersion({ url = updateSource().latest, fetchImpl = globalThis.fetch, timeoutMs = 30_000, maxBytes = MAX_BYTES } = {}) {
  const res = await fetchImpl(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { accept: 'application/json, text/plain', 'user-agent': 'agy-plus' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('the answer is too large');
    chunks.push(chunk);
  }
  let manifest;
  try {
    manifest = manifestOf(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    throw new Error('the answer is not JSON');
  }
  if (!parseVersion(manifest.version)) throw new Error('the answer has no version number');
  return manifest;
}

/**
 * The newest version as far as it is known, in memory and on disk.
 * @param {object} options
 * @param {string} options.file                      Where the last answer is kept.
 * @param {string} options.current                   The version that runs.
 * @param {number|null} options.loginItem            agyPlus.loginItem of the version that runs.
 * @param {boolean} [options.selfInstall]            The update button can work here (see selfupdate.mjs).
 * @param {() => Promise<object>} [options.fetchLatest]  Reads package.json on GitHub (see fetchLatestVersion).
 * @param {number} [options.maxAgeMs]                An answer older than this is asked for again.
 * @param {number} [options.retryMs]                 How long to wait after a check that failed.
 */
export function createUpdateChecker({
  file,
  current,
  loginItem = null,
  selfInstall = false,
  nodeVersion = process.versions.node,
  fetchLatest = fetchLatestVersion,
  log = () => {},
  now = Date.now,
  maxAgeMs = 24 * 3600_000,
  retryMs = 3600_000,
  platform = process.platform,
}) {
  // The newest version, and what it needs (see installerNeed).
  let latest = null;
  let latestNeeds = { node: null, loginItem: null };
  let checkedAt = null;
  let failure = null;
  let inflight = null;

  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parseVersion(saved?.latest) && Number.isFinite(saved.checkedAt)) {
      latest = saved.latest;
      checkedAt = saved.checkedAt;
      latestNeeds = manifestOf({ engines: { node: saved.node }, agyPlus: { loginItem: saved.loginItem } });
    }
  } catch {
    // not checked yet
  }

  function save() {
    try {
      const { engines, agyPlus } = latestNeeds;
      writeFileAtomic(file, JSON.stringify({ source: LATEST_URL, latest, node: engines.node, loginItem: agyPlus.loginItem, checkedAt }));
    } catch (err) {
      log(`update check: could not save the answer (${err?.message || err})`);
    }
  }

  function answered(manifest) {
    latest = manifest.version;
    latestNeeds = manifestOf(manifest);
    checkedAt = now();
    failure = null;
    save();
    log(`update check: the newest version is ${latest}, this is ${current}`);
    return { ok: true };
  }

  function failed(err) {
    const error = reasonOf(err);
    if (failure?.error !== error) log(`update check: failed (${error})`);
    failure = { at: now(), error };
    return { ok: false, error };
  }

  /** Ask now. One check at a time; a second caller gets the same result. */
  function check() {
    // The check starts in a later turn, so the promise is in place before it can end.
    inflight ||= Promise.resolve()
      .then(async () => {
        const manifest = await fetchLatest();
        if (!parseVersion(manifest?.version)) throw new Error('the answer has no version number');
        return manifest;
      })
      .then(answered, failed)
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  /**
   * Ask when there is no answer yet, the last one is old, or the last check failed (also one
   * asked for by hand). A failure is tried again after `retryMs`. A time in the future (the
   * clock was put back) counts as old.
   */
  function checkIfStale() {
    if (inflight) return;
    const at = now();
    const stale = checkedAt === null || failure !== null || at - checkedAt > maxAgeMs || at < checkedAt;
    if (!stale) return;
    if (failure && at - failure.at < retryMs && at >= failure.at) return;
    check();
  }

  /**
   * For the settings page and `status`. `enabled`: the daemon looks by itself once a day.
   * `installable`: the update button can install the newer version; else `needs` says why
   * not ('node', 'login-item'), or it is null where the button cannot work at all.
   */
  function view(enabled) {
    const available = isNewer(latest, current);
    const needs = available ? installerNeed(latestNeeds, { loginItem, nodeVersion }) : null;
    return {
      enabled,
      current,
      latest,
      available,
      installable: available && selfInstall && needs === null,
      needs,
      checkedAt,
      checking: inflight !== null,
      error: failure?.error ?? null,
      errorAt: failure?.at ?? null,
      platform,
      command: updateCommand(platform),
      changelog: CHANGELOG_URL,
    };
  }

  return { check, checkIfStale, view };
}
