// The Windows parts that can be checked on any system: parsers of program output, the
// scripts that are handed to PowerShell, and the paths of an installation.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import vm from 'node:vm';
import path from 'node:path';
import test from 'node:test';
import { launchEnv, openClient, parseDetails, pickProcesses, readAsarVersion } from '../src/client-windows.mjs';
import { parseRegQuery, sessionEnvRunner } from '../src/env.mjs';
import { judge, parseNetstat, sameSession } from '../src/peer.mjs';
import { defaultAppPath, isValidAppPath, languageServerCandidates, mainExecutable } from '../src/platform.mjs';
import { RESTART_HELPER, TASK_NAME, buildAction, buildRegisterScript, buildRemoveScript, buildRestartScript, explainTaskError, restartSoon } from '../src/taskscheduler.mjs';
import { encodeCommand, parseTasklist, psQuote } from '../src/winshell.mjs';

const APP = 'C:\\Users\\Ann\\AppData\\Local\\Programs\\Antigravity';

test('the installation paths on Windows', () => {
  assert.equal(defaultAppPath('win32', { LOCALAPPDATA: 'C:\\Users\\Ann\\AppData\\Local' }), APP);
  assert.equal(defaultAppPath('darwin'), '/Applications/Antigravity.app');
  assert.equal(mainExecutable(APP, 'win32'), `${APP}\\Antigravity.exe`);
  assert.deepEqual(languageServerCandidates(APP, 'win32'), [`${APP}\\resources\\bin\\language_server.exe`]);
  assert.deepEqual(languageServerCandidates('/Applications/Antigravity.app', 'darwin'), [
    '/Applications/Antigravity.app/Contents/Resources/bin/language_server.real',
    '/Applications/Antigravity.app/Contents/Resources/bin/language_server',
  ]);
});

test('an app path from the config file must have the shape of an installation', () => {
  assert.equal(isValidAppPath(APP, 'win32'), true);
  assert.equal(isValidAppPath('D:\\Apps\\Antigravity', 'win32'), true);
  assert.equal(isValidAppPath('Programs\\Antigravity', 'win32'), false);
  // A network share is not where the per-user installer puts the app.
  assert.equal(isValidAppPath('\\\\server\\share\\Antigravity', 'win32'), false);
  assert.equal(isValidAppPath('/Applications/Antigravity.app', 'darwin'), true);
  assert.equal(isValidAppPath('/Applications/Antigravity', 'darwin'), false);
  assert.equal(isValidAppPath(APP, 'darwin'), false);
  assert.equal(isValidAppPath(42, 'win32'), false);
});

test('reg query output gives the value of the variable', () => {
  const text = '\r\nHKEY_CURRENT_USER\\Environment\r\n    CLOUD_CODE_URL    REG_SZ    http://127.0.0.1:47931\r\n\r\n';
  assert.equal(parseRegQuery(text, 'CLOUD_CODE_URL'), 'http://127.0.0.1:47931');
  // Windows does not tell names apart by case.
  assert.equal(parseRegQuery(text, 'cloud_code_url'), 'http://127.0.0.1:47931');
  assert.equal(parseRegQuery(text, 'AGY_DEV_UI_URL'), '');
  assert.equal(parseRegQuery('\r\nHKEY_CURRENT_USER\\Environment\r\n    X    REG_EXPAND_SZ    %USERPROFILE%\\x\r\n', 'X'), '%USERPROFILE%\\x');
  assert.equal(parseRegQuery('\r\nHKEY_CURRENT_USER\\Environment\r\n    EMPTY    REG_SZ\r\n', 'EMPTY'), '');
});

test('the environment runner is chosen by system', async () => {
  for (const method of ['get', 'set', 'unset']) {
    assert.equal(typeof sessionEnvRunner('win32')[method], 'function');
    assert.equal(typeof sessionEnvRunner('darwin')[method], 'function');
  }
  await assert.rejects(sessionEnvRunner('linux').get('CLOUD_CODE_URL'), /macOS and Windows only/);
});

test('tasklist CSV output gives process ids and sessions', () => {
  const text = [
    '"System Idle Process","0","Services","0","8 K"',
    '"sshd.exe","5624","Services","0","10,296 K"',
    '"explorer.exe","10612","Console","1","327,640 K"',
    '"language_server.exe","3384","Console","1","1,204,112 K"',
    '"odd ""name"".exe","77","RDP-Tcp#3","2","1 K"',
    'INFO: No tasks are running which match the specified criteria.',
    '',
  ].join('\r\n');
  assert.deepEqual(parseTasklist(text), [
    { image: 'System Idle Process', pid: 0, session: 0 },
    { image: 'sshd.exe', pid: 5624, session: 0 },
    { image: 'explorer.exe', pid: 10612, session: 1 },
    { image: 'language_server.exe', pid: 3384, session: 1 },
    { image: 'odd "name".exe', pid: 77, session: 2 },
  ]);
});

// What `netstat -ano` prints, shortened: the window (pid 200) asked the language server
// (pid 300), which passes the request to us (pid 100).
const NETSTAT = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:22             0.0.0.0:0              LISTENING       5624
  TCP    127.0.0.1:47933        0.0.0.0:0              LISTENING       100
  TCP    127.0.0.1:62147        0.0.0.0:0              LISTENING       300
  TCP    127.0.0.1:50001        127.0.0.1:62147        ESTABLISHED     200
  TCP    127.0.0.1:62147        127.0.0.1:50001        ESTABLISHED     300
  TCP    127.0.0.1:50002        127.0.0.1:47933        ESTABLISHED     300
  TCP    127.0.0.1:47933        127.0.0.1:50002        ESTABLISHED     100
  TCP    127.0.0.1:50003        127.0.0.1:47933        TIME_WAIT       0
  TCP    [::]:135               [::]:0                 LISTENING       2052
  TCP    [::1]:49700            [::1]:62148            ABGEBAUT        200
  UDP    127.0.0.1:53471        127.0.0.1:53471                        5460
  UDP    0.0.0.0:5353           *:*                                    3000
`;

test('netstat output gives the sockets with their processes, whatever the language of the state', () => {
  const sockets = parseNetstat(NETSTAT);
  assert.deepEqual(sockets, [
    { pid: 5624, local: '0.0.0.0:22', remote: null },
    { pid: 100, local: '127.0.0.1:47933', remote: null },
    { pid: 300, local: '127.0.0.1:62147', remote: null },
    { pid: 200, local: '127.0.0.1:50001', remote: '127.0.0.1:62147' },
    { pid: 300, local: '127.0.0.1:62147', remote: '127.0.0.1:50001' },
    { pid: 300, local: '127.0.0.1:50002', remote: '127.0.0.1:47933' },
    { pid: 100, local: '127.0.0.1:47933', remote: '127.0.0.1:50002' },
    { pid: 2052, local: '[::]:135', remote: null },
    { pid: 200, local: '[::1]:49700', remote: '[::1]:62148' },
  ]);
});

test('only the processes of our desktop session count as ours', () => {
  const sockets = parseNetstat(NETSTAT);
  const processes = [
    { pid: 100, session: 1 },
    { pid: 200, session: 1 },
    { pid: 300, session: 1 },
    { pid: 2052, session: 0 },
    { pid: 5624, session: 0 },
  ];
  const ours = sameSession(sockets, processes, 100);
  assert.equal(
    ours.every((s) => [100, 200, 300].includes(s.pid)),
    true
  );
  // The relayed request of the window is accepted.
  assert.equal(judge(ours, 47933, 50002), 'relayed');
  // A window of another user (session 2) behind the same language server is not.
  const stranger = sameSession(sockets, processes.map((p) => (p.pid === 200 ? { ...p, session: 2 } : p)), 100);
  assert.equal(judge(stranger, 47933, 50002), 'unknown-sender');
  // A daemon in session 0 shares it with the services and SSH logins of every user.
  assert.deepEqual(sameSession(sockets, processes.map((p) => ({ ...p, session: 0 })), 100), []);
  // A daemon that is missing from the process list trusts nobody.
  assert.deepEqual(sameSession(sockets, processes, 999), []);
});

/** A minimal asar archive with the given files. */
function makeAsar(filesInArchive) {
  const files = {};
  const bodies = [];
  let offset = 0;
  for (const [name, content] of Object.entries(filesInArchive)) {
    const body = Buffer.from(content);
    files[name] = { size: body.length, offset: String(offset) };
    bodies.push(body);
    offset += body.length;
  }
  const json = Buffer.from(JSON.stringify({ files }));
  const padded = Math.ceil(json.length / 4) * 4;
  const header = Buffer.alloc(8 + padded);
  header.writeUInt32LE(4 + padded, 0);
  header.writeUInt32LE(json.length, 4);
  json.copy(header, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(header.length, 4);
  return Buffer.concat([size, header, ...bodies]);
}

test('the version of the app comes from package.json inside app.asar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-asar-'));
  try {
    const file = path.join(dir, 'app.asar');
    fs.writeFileSync(file, makeAsar({ 'main.js': 'x'.repeat(13), 'package.json': JSON.stringify({ name: 'antigravity', version: '2.36.0' }) }));
    assert.equal(readAsarVersion(file), '2.36.0');
    fs.writeFileSync(file, makeAsar({ 'main.js': '1' }));
    assert.equal(readAsarVersion(file), null);
    fs.writeFileSync(file, 'not an archive');
    assert.equal(readAsarVersion(file), null);
    assert.equal(readAsarVersion(path.join(dir, 'missing.asar')), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the process details from PowerShell, and which of them are the app', () => {
  const list = parseDetails(
    JSON.stringify([
      { pid: 22416, name: 'Antigravity.exe', path: `${APP}\\Antigravity.exe`, command: `"${APP}\\Antigravity.exe" --remote-debugging-port=9333`, started: 1764444852000 },
      { pid: 3392, name: 'Antigravity.exe', path: `${APP}\\Antigravity.exe`, command: `"${APP}\\Antigravity.exe" --type=gpu-process`, started: 1764444853000 },
      { pid: 3384, name: 'language_server.exe', path: `${APP}\\resources\\bin\\language_server.exe`, command: `${APP}\\resources\\bin\\language_server.exe --standalone --cloud_code_endpoint https://daily-cloudcode-pa.googleapis.com`, started: 1764444854000 },
      { pid: 9000, name: 'Antigravity.exe', path: 'C:\\Users\\Ann\\AppData\\Local\\Programs\\Antigravity IDE\\Antigravity.exe', command: '', started: null },
      { pid: 9100, name: 'Antigravity.exe', path: null, command: `"${APP.toUpperCase()}\\ANTIGRAVITY.EXE"`, started: 1 },
      // A plugin runtime: the app's program run as Node, below the language server.
      { pid: 13044, name: 'Antigravity.exe', path: `${APP}\\Antigravity.exe`, command: `"${APP}\\Antigravity.exe" --import=file:///C:/x/register_loader.js main.mjs`, started: 2, nested: true },
    ])
  );
  assert.equal(list.length, 6);
  assert.equal(list[5].nested, true);
  assert.equal(list[0].nested, false);
  const { mains, ls } = pickProcesses(list, APP);
  assert.deepEqual(mains.map((p) => p.pid), [22416, 9100]);
  assert.equal(ls.pid, 3384);
  assert.equal(ls.started, 1764444854000);
  // ConvertTo-Json prints a single object without the brackets of a list.
  assert.deepEqual(parseDetails(JSON.stringify({ pid: 1, name: 'a', path: 'p', command: 'c', started: 2 })), [
    { pid: 1, name: 'a', path: 'p', command: 'c', started: 2, nested: false },
  ]);
  assert.deepEqual(parseDetails(''), []);
  assert.equal(parseDetails('Get-CimInstance : error'), null);
});

test('a client that we start gets our variables as the user environment has them now', () => {
  const base = { Path: 'C:\\x', cloud_code_url: 'stale', AGY_DEV_UI_URL: 'http://127.0.0.1:1', OPENSSL_CONF: 'C:\\gone.cnf' };
  const env = launchEnv(base, { CLOUD_CODE_URL: 'http://127.0.0.1:47931', AICODE_ENDPOINT_URL: 'http://127.0.0.1:47932', AGY_DEV_UI_URL: '' });
  assert.deepEqual(env, {
    Path: 'C:\\x',
    OPENSSL_CONF: 'C:\\gone.cnf',
    CLOUD_CODE_URL: 'http://127.0.0.1:47931',
    AICODE_ENDPOINT_URL: 'http://127.0.0.1:47932',
  });
  assert.equal(base.cloud_code_url, 'stale');
});

test('the app is started by Explorer, and by us only as a second choice and never with raised rights', async () => {
  const attempt = async ({ appears, elevated, direct = true }) => {
    const steps = [];
    const result = await openClient(APP, {
      viaExplorer: async (exe) => void steps.push(`explorer ${exe}`),
      appeared: async () => appears,
      elevated: async () => elevated,
      directly: async () => {
        steps.push('direct');
        return direct;
      },
    });
    return { result, steps };
  };
  // Explorer starts it: the environment is the one of the desktop now, the rights are normal.
  assert.deepEqual(await attempt({ appears: true, elevated: true }), { result: { ok: true, how: 'explorer' }, steps: [`explorer ${APP}\\Antigravity.exe`] });
  // Explorer did not: the daemon (which never has raised rights) starts it itself.
  const second = await attempt({ appears: false, elevated: false });
  assert.deepEqual(second.result, { ok: true, how: 'direct' });
  assert.deepEqual(second.steps, [`explorer ${APP}\\Antigravity.exe`, 'direct']);
  assert.deepEqual((await attempt({ appears: false, elevated: false, direct: false })).result, { ok: false, error: 'could not start the app' });
  // From an administrator terminal, or when the rights are not known, we do not start it.
  for (const elevated of [true, null]) {
    const refused = await attempt({ appears: false, elevated });
    assert.equal(refused.result.ok, false);
    assert.match(refused.result.error, /open it yourself/);
    assert.equal(refused.steps.includes('direct'), false);
  }
});

test('the login task runs node through conhost without a window and ignores a broken OPENSSL_CONF', () => {
  const action = buildAction({
    node: 'C:\\Program Files\\nodejs\\node.exe',
    script: 'C:\\Users\\Ann\\AppData\\Local\\agy-plus\\app\\bin\\agy-plus.mjs',
    opensslConfig: 'C:\\Users\\Ann\\AppData\\Local\\agy-plus\\openssl.cnf',
    conhost: 'C:\\Windows\\System32\\conhost.exe',
  });
  assert.equal(action.execute, 'C:\\Windows\\System32\\conhost.exe');
  assert.equal(
    action.arguments,
    '--headless "C:\\Program Files\\nodejs\\node.exe" --openssl-config="C:\\Users\\Ann\\AppData\\Local\\agy-plus\\openssl.cnf" "C:\\Users\\Ann\\AppData\\Local\\agy-plus\\app\\bin\\agy-plus.mjs" daemon'
  );
  const withHome = buildAction({ node: 'n', script: 's', opensslConfig: 'o', home: 'D:\\test home', conhost: 'c' });
  assert.match(withHome.arguments, / daemon --home="D:\\test home"$/);
  // A backslash before the closing quote would make the quote a part of the value.
  assert.match(buildAction({ node: 'n', script: 's', opensslConfig: 'o', home: 'D:\\data\\', conhost: 'c' }).arguments, / --home="D:\\data\\\\"$/);

  const script = buildRegisterScript({ action, workingDirectory: "C:\\Users\\O'Neil\\app" });
  assert.match(script, /-LogonType Interactive -RunLevel Limited/);
  assert.match(script, /-ExecutionTimeLimit \(\[TimeSpan\]::Zero\)/);
  assert.match(script, /New-ScheduledTaskTrigger -AtLogOn -User \$user/);
  // Task Scheduler does not start a daemon again that died: a trigger every minute does.
  assert.match(script, /-RepetitionInterval \(New-TimeSpan -Minutes 1\)/);
  assert.match(script, /-Trigger @\(\$logon, \$watch\)/);
  assert.match(script, /-MultipleInstances IgnoreNew/);
  // Values are single-quoted PowerShell strings.
  assert.match(script, /-WorkingDirectory 'C:\\Users\\O''Neil\\app'/);
  assert.match(script, new RegExp(`Start-ScheduledTask -TaskName '${TASK_NAME}'`));
  // The user gets full control of the task, also when it was registered from an administrator terminal.
  assert.match(script, /SetSecurityDescriptor\("D:\(A;;FA;;;BA\)\(A;;FA;;;SY\)\(A;;FA;;;\$sid\)", 0\)/);
  assert.match(explainTaskError('Access denied. [HRESULT 0x80070005,Unregister-ScheduledTask]'), /administrator terminal/);
  assert.equal(explainTaskError(' other error \n'), 'other error');
  const remove = buildRemoveScript({ root: 'C:\\Users\\Ann\\AppData\\Local\\agy-plus\\app' });
  assert.match(remove, /Unregister-ScheduledTask -TaskName 'agy-plus' -Confirm:\$false/);
  assert.match(remove, /\$root = 'C:\\Users\\Ann\\AppData\\Local\\agy-plus\\app'/);
  // Switched off before it is stopped, so that the trigger of every minute cannot start it in between.
  assert.ok(remove.indexOf('Disable-ScheduledTask') < remove.indexOf('Stop-ScheduledTask'));
  assert.ok(remove.indexOf('Stop-ScheduledTask') < remove.indexOf('Unregister-ScheduledTask'));
  // After the task is removed, nothing may end the script with an error.
  assert.match(remove, /Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue/);
  assert.match(remove, /\$gone -lt 3/);
});

test('PowerShell strings and encoded commands', () => {
  assert.equal(psQuote("it's"), "'it''s'");
  assert.equal(psQuote('$env:X `n'), "'$env:X `n'");
  assert.equal(Buffer.from(encodeCommand('Write-Output "ä"'), 'base64').toString('utf16le'), 'Write-Output "ä"');
});

// install.ps1 is read as UTF-8 through "irm | iex", but in the legacy code page when Windows
// PowerShell 5.1 runs it as a file. See the note at the top of the script.
const installer = fs.readFileSync(new URL('../install.ps1', import.meta.url));
const installerLines = installer.toString('utf8').split(/\r?\n/);

function hereString(name) {
  const start = installerLines.indexOf(`  $${name} = @'`);
  const end = installerLines.indexOf("'@", start);
  assert.ok(start > 0 && end > start, `the here-string $${name}`);
  return { start, end, lines: installerLines.slice(start + 1, end) };
}

function messageNames(name) {
  return hereString(name).lines.map((line) => line.slice(0, line.indexOf('='))).sort();
}

test('install.ps1 has no byte-order mark and keeps every character outside ASCII in $ZhText', () => {
  assert.notDeepEqual([...installer.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const zh = hereString('ZhText');
  installerLines.forEach((line, i) => {
    if (i > zh.start && i < zh.end) return;
    assert.match(line, /^[\x00-\x7f]*$/, `line ${i + 1} of install.ps1 is ASCII`);
  });
  // Read in the right encoding, the first message says so.
  assert.equal(zh.lines[0], 'check=中文');
  for (const line of zh.lines) assert.match(line, /^[a-z0-9-]+=/, 'every line is a message, and none ends the here-string');
});

test('install.ps1 has every message in both languages', () => {
  const zh = messageNames('ZhText').filter((name) => name !== 'check');
  const en = messageNames('EnText');
  assert.deepEqual(zh, en);
  const used = new Set();
  for (const match of installer.toString('utf8').matchAll(/(?:Say|Stop-Here|Get-Message) '([a-z0-9-]+)'/g)) used.add(match[1]);
  for (const name of used) assert.ok(en.includes(name), `the message ${name} is used and exists`);
  for (const name of en) assert.ok(used.has(name), `the message ${name} exists and is used`);
});

test('install.ps1 and install.sh download the same Node.js version', () => {
  const sh = fs.readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
  const ps = installer.toString('utf8');
  assert.equal(ps.match(/\$NodeVersion = '([\d.]+)'/)[1], sh.match(/NODE_VERSION="([\d.]+)"/)[1]);
});

test('after an update the task is started again as soon as the old daemon and its run have ended', () => {
  const script = buildRestartScript({ pid: 4242 });
  // First the old daemon must be gone, then the old run of the task (IgnoreNew would skip a start).
  assert.ok(script.indexOf('Wait-Process -Id 4242') < script.indexOf('Start-ScheduledTask'));
  assert.match(script, /\$task\.State -ne 'Running'\) \{ Start-ScheduledTask -TaskName 'agy-plus'; break \}/);
  // A task that was removed or switched off meanwhile is not started.
  assert.match(script, /if \(-not \$task -or \$task\.State -eq 'Disabled'\) \{ break \}/);
  // Only a number gets into the script.
  assert.match(buildRestartScript({ pid: '1; Remove-Item C:\\' }), /Wait-Process -Id NaN/);
  assert.equal(/[^\x00-\x7f]/.test(script), false);
});

test('the restart helper is a detached Node.js process with the options of the daemon, and it runs PowerShell only after the daemon ended', () => {
  const started = [];
  const fake = { on() {}, unref() { started.push('unref'); } };
  restartSoon({ pid: 4242, spawnImpl: (file, args, options) => (started.push({ file, args, options }), fake) });
  const [{ file, args, options }, last] = started;
  assert.equal(file, process.execPath);
  assert.deepEqual(args.slice(0, process.execArgv.length + 2), [...process.execArgv, '-e', RESTART_HELPER]);
  assert.equal(args.at(-3), '4242');
  assert.match(args.at(-2), /powershell\.exe$/i);
  assert.equal(Buffer.from(args.at(-1), 'base64').toString('utf16le'), buildRestartScript({ pid: 4242 }));
  assert.deepEqual(options, { detached: true, stdio: 'ignore', windowsHide: true });
  assert.equal(last, 'unref');
  // The helper is a whole program that compiles, and it gives up waiting after 30 seconds.
  assert.doesNotThrow(() => new vm.Script(RESTART_HELPER));
  assert.match(RESTART_HELPER, /Date\.now\(\) - started < 30000/);
  // A helper that cannot start is only noted: the task still starts again within a minute.
  const logs = [];
  restartSoon({ log: (m) => logs.push(m), spawnImpl: () => { throw new Error('ENOENT'); } });
  assert.deepEqual(logs, ['restart: could not start the helper (ENOENT); the task starts again within a minute']);
});

