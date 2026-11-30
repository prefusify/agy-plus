// The login item that starts the daemon at every login: a launchd LaunchAgent on macOS
// (launchd.mjs), a Task Scheduler task on Windows (taskscheduler.mjs). Both offer the same
// functions.

const impl = process.platform === 'win32' ? await import('./taskscheduler.mjs') : await import('./launchd.mjs');

export const { isLoaded, unload, load, removeFiles, installedRoot, location, restartSoon } = impl;
