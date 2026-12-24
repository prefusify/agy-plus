// Where agy-plus keeps its files, and how the config file is read and written.
//
// config.json is the single source of truth for which flags are overridden. The daemon
// re-reads it when its modification time changes, so editing it by hand also works.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isValidFlagName, isValidFlagValue, normalizeTemplateTarget } from './patch.mjs';
import { isValidSkillName } from './skills.mjs';
import { defaultAppPath, isValidAppPath, localAppData } from './platform.mjs';
import { writeFileAtomic } from './run.mjs';

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  flags: {},
  features: { costPrices: false, uiChinese: false, chineseTitles: false, guidelinesOverride: false, slashCommandsOverride: false, progressNotes: false, videoAttachments: false },
  templates: [],
  disabledSkills: [],
  pageLanguage: 'auto',
  updateCheck: true,
  flagsChangedAt: 0,
  ports: { cloudcode: 47931, aicode: 47932, devui: 47933 },
  upstreams: {
    cloudcode: 'https://daily-cloudcode-pa.googleapis.com',
    aicode: 'https://aicode.googleapis.com',
  },
  appPath: defaultAppPath(),
});

/** AGY_PLUS_HOME overrides the location (the tests use it). */
export function dataDir() {
  if (process.env.AGY_PLUS_HOME) return process.env.AGY_PLUS_HOME;
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'agy-plus');
  }
  if (process.platform === 'win32') return path.join(localAppData(), 'agy-plus');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'agy-plus');
}

export function ensureDataDir() {
  const dir = dataDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // best effort
  }
  return dir;
}

/**
 * Features of agy-plus itself that no flag of the client stands for. They are kept apart
 * from `flags`, because everything in `flags` is sent to the client.
 */
export const FEATURE_NAMES = Object.freeze(['costPrices', 'uiChinese', 'chineseTitles', 'guidelinesOverride', 'slashCommandsOverride', 'progressNotes', 'videoAttachments']);

/** The language of the AGY Plus page: `auto` follows the language of the system. */
export const PAGE_LANGUAGES = Object.freeze(['auto', 'zh', 'en']);

export const files = {
  prices: () => path.join(dataDir(), 'prices.json'),
  update: () => path.join(dataDir(), 'update.json'),
  config: () => path.join(dataDir(), 'config.json'),
  state: () => path.join(dataDir(), 'state.json'),
  log: () => path.join(dataDir(), 'daemon.log'),
  skillsBackup: () => path.join(dataDir(), 'skills-backup'),
};

function validPort(value, fallback) {
  return Number.isInteger(value) && value >= 1024 && value <= 65535 ? value : fallback;
}

function validUpstream(value, fallback) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin;
  } catch {
    // fall through
  }
  return fallback;
}

/** Turn whatever is in the file into a complete, safe config object. */
export function normalizeConfig(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const flags = {};
  if (input.flags && typeof input.flags === 'object' && !Array.isArray(input.flags)) {
    for (const [name, value] of Object.entries(input.flags)) {
      if (isValidFlagName(name) && isValidFlagValue(value)) flags[name] = value;
    }
  }
  const ports = input.ports && typeof input.ports === 'object' ? input.ports : {};
  const upstreams = input.upstreams && typeof input.upstreams === 'object' ? input.upstreams : {};
  const features = {};
  for (const name of FEATURE_NAMES) features[name] = input.features?.[name] === true;
  const templates = Array.isArray(input.templates)
    ? input.templates.slice(0, 100).map(normalizeTemplateTarget).filter(Boolean)
    : [];
  const disabledSkills = Array.isArray(input.disabledSkills)
    ? [...new Set(input.disabledSkills.slice(0, 200).filter(isValidSkillName))]
    : [];
  return {
    enabled: input.enabled !== false,
    flags,
    features,
    templates,
    disabledSkills,
    pageLanguage: PAGE_LANGUAGES.includes(input.pageLanguage) ? input.pageLanguage : 'auto',
    // The daily look for a newer version (update.mjs). Only an explicit false turns it off.
    updateCheck: input.updateCheck !== false,
    flagsChangedAt: Number.isFinite(input.flagsChangedAt) ? input.flagsChangedAt : 0,
    ports: {
      cloudcode: validPort(ports.cloudcode, DEFAULT_CONFIG.ports.cloudcode),
      aicode: validPort(ports.aicode, DEFAULT_CONFIG.ports.aicode),
      devui: validPort(ports.devui, DEFAULT_CONFIG.ports.devui),
    },
    upstreams: {
      cloudcode: validUpstream(upstreams.cloudcode, DEFAULT_CONFIG.upstreams.cloudcode),
      aicode: validUpstream(upstreams.aicode, DEFAULT_CONFIG.upstreams.aicode),
    },
    appPath: isValidAppPath(input.appPath) ? input.appPath : DEFAULT_CONFIG.appPath,
  };
}

/**
 * A JSON file as text editors on Windows may have saved it: with a byte-order mark, or in
 * UTF-16 (what `>` writes in Windows PowerShell).
 */
function readJsonFile(file) {
  const raw = fs.readFileSync(file);
  const text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8');
  return JSON.parse(text.replace(/^\uFEFF/, ''));
}

/**
 * config.json as it is now: { config, status }. `status` is 'ok', 'missing', or 'invalid'
 * when the file is there but does not hold a JSON object. `config` is then the default one,
 * with the ports the daemon last ran on (it notes them in state.json): a slip in the file
 * must not send the daemon, or a command that looks for it, to other ports.
 */
export function readConfig() {
  let raw = null;
  let status = 'ok';
  try {
    raw = readJsonFile(files.config());
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) status = 'invalid';
  } catch (err) {
    status = err?.code === 'ENOENT' ? 'missing' : 'invalid';
  }
  if (status === 'invalid') raw = { ports: loadState().ports };
  return { config: normalizeConfig(status === 'missing' ? null : raw), status };
}

export const loadConfig = () => readConfig().config;

/**
 * Write config.json. A file that could not be read (a slip while editing it by hand) is kept
 * as config.json.invalid first, so that what was in it is not lost.
 */
export function saveConfig(config) {
  ensureDataDir();
  const file = files.config();
  if (readConfig().status === 'invalid') {
    try {
      fs.copyFileSync(file, `${file}.invalid`);
    } catch {
      // best effort
    }
  }
  writeFileAtomic(file, `${JSON.stringify(normalizeConfig(config), null, 2)}\n`);
}

export function configMtime() {
  try {
    return fs.statSync(files.config()).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Versions up to 0.2 had a web page of their own, which had to present a secret from a file
 * in the data directory. Nothing reads that file any more.
 */
export function removeObsoleteFiles() {
  fs.rmSync(path.join(dataDir(), 'token'), { force: true });
}

export function loadState() {
  try {
    const state = JSON.parse(fs.readFileSync(files.state(), 'utf8'));
    return state && typeof state === 'object' ? state : {};
  } catch {
    return {};
  }
}

export function saveState(state) {
  try {
    ensureDataDir();
    writeFileAtomic(files.state(), JSON.stringify(state));
  } catch {
    // state is a cache; losing it is harmless
  }
}
