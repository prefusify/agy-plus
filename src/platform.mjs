// What differs between the systems agy-plus runs on: where Antigravity is installed and
// where its language server lies inside the installation.
//
// macOS: /Applications/Antigravity.app, an app bundle.
// Windows: %LOCALAPPDATA%\Programs\Antigravity, a folder with Antigravity.exe in it (the
// per-user installer puts it there).

import os from 'node:os';
import path from 'node:path';

export const SUPPORTED_PLATFORMS = Object.freeze(['darwin', 'win32']);

export const isSupported = (platform = process.platform) => SUPPORTED_PLATFORMS.includes(platform);

/** %LOCALAPPDATA%, also when the variable is missing. */
export function localAppData(env = process.env) {
  return env.LOCALAPPDATA || path.win32.join(os.homedir(), 'AppData', 'Local');
}

export function defaultAppPath(platform = process.platform, env = process.env) {
  if (platform === 'win32') return path.win32.join(localAppData(env), 'Programs', 'Antigravity');
  return '/Applications/Antigravity.app';
}

/** An app path from config.json is used only when it has the shape of an installation. */
export function isValidAppPath(value, platform = process.platform) {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (platform === 'win32') return path.win32.isAbsolute(value) && !value.startsWith('\\\\');
  return path.posix.isAbsolute(value) && value.endsWith('.app');
}

/**
 * The language server program, which carries the page files of the client. On macOS a
 * renamed original (language_server.real) behind a wrapper script is preferred.
 */
export function languageServerCandidates(appPath, platform = process.platform) {
  if (platform === 'win32') return [path.win32.join(appPath, 'resources', 'bin', 'language_server.exe')];
  const bin = path.posix.join(appPath, 'Contents', 'Resources', 'bin');
  return [path.posix.join(bin, 'language_server.real'), path.posix.join(bin, 'language_server')];
}

/** The main program of the client. */
export function mainExecutable(appPath, platform = process.platform) {
  if (platform === 'win32') return path.win32.join(appPath, 'Antigravity.exe');
  return path.posix.join(appPath, 'Contents', 'MacOS', 'Antigravity');
}
