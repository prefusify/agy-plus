// Shared helpers for the tests. Nothing here touches launchctl or the real data directory.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { TITLE_OLD } from '../src/forward.mjs';

export function listen(server, port = 0) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server.address().port));
  });
}

export function close(server) {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

export async function freePorts(count) {
  const servers = [];
  const ports = [];
  for (let i = 0; i < count; i += 1) {
    const server = http.createServer();
    ports.push(await listen(server));
    servers.push(server);
  }
  await Promise.all(servers.map(close));
  return ports;
}

/** The User-Agent values the real programs send. */
export const DESKTOP_AGENT = 'antigravity/hub/2.35.1 (aidev_client; os_type=darwin; arch=arm64; cl=1029194470)';
export const CLI_AGENT = 'antigravity/cli/1.5.17 (aidev_client; os_type=darwin; arch=arm64; cl=1029496841; auth_method=consumer)';

/**
 * One HTTP request. Resolves to { status, headers, body: Buffer }.
 * It is sent as the desktop app unless `as` says otherwise ('cli', or any other User-Agent text;
 * an empty string sends no User-Agent at all).
 */
export function request({ port, method = 'GET', path: pathname = '/', headers = {}, body, agent = false, as = 'desktop' }) {
  const sender = as === 'desktop' ? DESKTOP_AGENT : as === 'cli' ? CLI_AGENT : as;
  const all = sender ? { 'user-agent': sender, ...headers } : headers;
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: all, agent }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

export function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-plus-test-'));
}

/** Stands in for launchctl: the "login session environment" is a plain object. */
export function fakeRunner(initial = {}) {
  const vars = { ...initial };
  const calls = [];
  return {
    vars,
    calls,
    get: async (name) => vars[name] || '',
    set: async (name, value) => {
      calls.push(['set', name, value]);
      vars[name] = value;
    },
    unset: async (name) => {
      calls.push(['unset', name]);
      delete vars[name];
    },
  };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(check, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('waitFor: timed out');
    await sleep(20);
  }
}

/** Build a small ZIP archive by hand: [{ name, data, store }]. */
export function makeZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, store = false } of files) {
    const nameBytes = Buffer.from(name, 'utf8');
    const body = store ? data : zlib.deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(store ? 0 : 8, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/**
 * The settings of the client as the page script has them, under other names: the table of
 * the navigation, the pages of the settings window, the single page of the narrow layout,
 * and the report of the page that is looked at. `react` is the name of the React namespace.
 */
export function fakeSettingsScript(react = 'Q') {
  const page = (name) => `${react}.createElement("div",{style:{display:b==="${name}"?"block":"none"}},${react}.createElement(Dev,null))`;
  return [
    'var navTable=[{screen:"General"},{screen:"App",label:"Application"},{screen:"Developer"},{screen:"Running"}];',
    'function Dev(){return null}',
    `function settingsWindow(b){return ${react}.createElement("div",null,${page('General')},${page('Developer')},b==="Running"&&${react}.createElement(Dev,null))}`,
    `function settingsPage(a){switch(a){case "General":return ${react}.createElement(Dev,{isActive:!0});case "Developer":return ${react}.createElement(Dev,null);case "Running":return ${react}.createElement(Dev,null);default:return null}}`,
    'function viewed(w,b){w.fireEvent("settings_page_viewed",{extra:{screen:b}})}',
  ].join('');
}

/** A page script with the same shapes as the real one, under other names. */
export function fakePageScript({ anchor = 'contextUsageIndicator:void 0,', settings = true } = {}) {
  return [
    'var Q={useState(){},createElement(){},Component:class{}};',
    `var noise=[${Array.from({ length: 30 }, () => '(0,Q.useState)').join(',')}];`,
    'var x=Q.createElement("div");',
    'var rp=a=>a,zz9=(a,b)=>{var c=[],{optimisticState:d,trueState:f}=rp(a);return d};',
    `var bindings={cider:void 0,${anchor}contextWindow:void 0};`,
    settings ? fakeSettingsScript() : '',
  ].join('');
}

const fakeResources = (appPath) =>
  process.platform === 'win32' ? path.join(appPath, 'resources') : path.join(appPath, 'Contents', 'Resources');

/** The language server of an app made by fakeApp. */
export const fakeLanguageServer = (appPath) =>
  path.join(fakeResources(appPath), 'bin', process.platform === 'win32' ? 'language_server.exe' : 'language_server');

/**
 * A directory that looks like the app as far as its programs go: a "language server" that is
 * some bytes with a page archive inside, other programs in the same folder, and app.asar.
 * `unpacked` are files below app.asar.unpacked: { 'folder/name.js': text }.
 * The layout is the one of this system (see platform.mjs). Returns the app path.
 */
export function fakeApp(dir, files, { serverText = '', asar = 'asar', programs = {}, unpacked = {} } = {}) {
  const appPath = path.join(dir, 'Fake.app');
  const resources = fakeResources(appPath);
  const bin = path.join(resources, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const padding = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 31) % 251));
  fs.writeFileSync(fakeLanguageServer(appPath), Buffer.concat([padding, Buffer.from(serverText), makeZip(files), padding]));
  for (const [name, text] of Object.entries(programs)) fs.writeFileSync(path.join(bin, name), text);
  if (asar !== null) fs.writeFileSync(path.join(resources, 'app.asar'), asar);
  for (const [name, text] of Object.entries(unpacked)) {
    const file = path.join(resources, 'app.asar.unpacked', name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return appPath;
}

/** A title request as the desktop app 2.35.1 sends it, with made-up words. */
export function titleRequest({ message = 'make the tests pass', prompt } = {}) {
  const instruction =
    prompt ??
    `You are a conversation title generator. Read the USER's first message. ${TITLE_OLD} Do not answer the request itself.`;
  return Buffer.from(
    JSON.stringify({
      project: 'test-project',
      requestId: 'checkpoint/00000000-0000-4000-8000-000000000001',
      request: {
        contents: [{ role: 'user', parts: [{ text: message }] }],
        systemInstruction: { role: 'user', parts: [{ text: instruction }] },
        generationConfig: { thinkingConfig: { includeThoughts: true, thinkingLevel: 'LOW' } },
        sessionId: 's-1',
      },
      model: 'test-model',
      userAgent: 'antigravity',
      requestType: 'checkpoint',
    })
  );
}

/** One header block of a tar archive in the ustar format. */
function tarHeader({ name, size, type, mode = 0o644, prefix = '' }) {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100, 'utf8');
  block.write(`${mode.toString(8).padStart(7, '0')}\0`, 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  block.write('00000000000\0', 136);
  block.write('        ', 148);
  block.write(type, 156);
  block.write('ustar\0', 257);
  block.write('00', 263);
  block.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

/** The records of a pax header: "<length> <key>=<value>\n", the length counting itself. */
function paxBody(records) {
  return Buffer.from(
    Object.entries(records)
      .map(([key, value]) => {
        const line = ` ${key}=${value}\n`;
        let length = Buffer.byteLength(line) + 1;
        while (String(length).length + Buffer.byteLength(line) !== length) length = String(length).length + Buffer.byteLength(line);
        return `${length}${line}`;
      })
      .join('')
  );
}

/**
 * A .tar.gz the way GitHub makes them: a global pax header first, then the entries.
 * entries: [{ name, data, type = '0', mode, long, prefix }]. `long` writes the name in a pax
 * header; `prefix` splits it into the ustar prefix and name.
 */
export function makeTarGz(entries, { globalHeader = true } = {}) {
  const blocks = [];
  const pad = (buffer) => Buffer.concat([buffer, Buffer.alloc((512 - (buffer.length % 512)) % 512)]);
  if (globalHeader) {
    const body = paxBody({ comment: '0123456789abcdef0123456789abcdef01234567' });
    blocks.push(tarHeader({ name: 'pax_global_header', size: body.length, type: 'g' }), pad(body));
  }
  for (const { name, data = '', type = '0', mode = 0o644, long = false, prefix = '' } of entries) {
    const bytes = Buffer.from(data);
    if (long) {
      const body = paxBody({ path: name });
      blocks.push(tarHeader({ name: 'PaxHeader', size: body.length, type: 'x' }), pad(body));
    }
    blocks.push(tarHeader({ name: long ? name.slice(0, 99) : name, size: bytes.length, type, mode, prefix }));
    if (bytes.length > 0) blocks.push(pad(bytes));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks));
}

/**
 * The archive of the main branch of a made-up agy-plus `version`: the program parts, and
 * files around them that an install does not copy. `pkg` goes into package.json.
 */
export function programArchive({ version, node = '>=18', loginItem = 1, name = 'agy-plus', top = 'agy-plus-main', files = {} }) {
  // loginItem null: a package.json without agyPlus.
  const pkg = { name, version, engines: { node }, ...(loginItem === null ? {} : { agyPlus: { loginItem } }) };
  const all = {
    'package.json': JSON.stringify(pkg),
    'bin/agy-plus.mjs': `// agy-plus ${version}\n`,
    'src/daemon.mjs': `export const made = '${version}';\n`,
    'src/l10n/zh-CN.json': '{}',
    LICENSE: 'MIT',
    'README.md': `# agy-plus ${version}`,
    'test/daemon.test.mjs': 'not a part of the program',
    'assets/settings.png': 'png',
    ...files,
  };
  return makeTarGz([
    { name: `${top}/`, type: '5', mode: 0o755 },
    ...Object.entries(all).map(([file, data]) => ({ name: `${top}/${file}`, data, mode: file.startsWith('bin/') ? 0o755 : 0o644 })),
  ]);
}
