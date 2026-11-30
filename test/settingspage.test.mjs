import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { SETTINGS_SCREEN, patchSettingsPage, settingsPageFactory } from '../src/settingspage.mjs';
import { fakeSettingsScript } from './helpers.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OPTIONS = { api: '/__agy_plus/' };

// ---- a React that is just enough to draw the page once ------------------------------------

/**
 * `states` are the values that the state hooks of the page give out, in the order in which
 * the page asks for them: data, failure, mistake, asking, restarting. A value that is left
 * out is the one the page starts with.
 */
function fakeReact(states = []) {
  let asked = 0;
  return {
    Component: class {
      constructor(props) {
        this.props = props;
      }
    },
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (first) => {
      const i = asked++;
      return [i < states.length && states[i] !== undefined ? states[i] : first, () => {}];
    },
    useRef: (current) => ({ current }),
    useCallback: (fn) => fn,
    useEffect: () => {},
  };
}

/** Draw an element: every component is called, and what is left are tags and texts. */
function draw(node) {
  if (node === null || node === undefined || node === false || node === true) return [];
  if (Array.isArray(node)) return node.flatMap(draw);
  if (typeof node !== 'object') return [String(node)];
  const props = { ...node.props, children: node.children.length === 1 ? node.children[0] : node.children };
  if (typeof node.type === 'function') {
    if (node.type.prototype && typeof node.type.prototype.render === 'function') return draw(new node.type(props).render());
    return draw(node.type(props));
  }
  return [{ tag: node.type, props: node.props, children: node.children.flatMap(draw) }];
}

const walk = (nodes, visit) => {
  for (const node of nodes) {
    if (typeof node === 'string') continue;
    visit(node);
    walk(node.children, visit);
  }
};
const textOf = (nodes) => nodes.map((node) => (typeof node === 'string' ? node : textOf(node.children))).join('');
const all = (nodes, test) => {
  const out = [];
  walk(nodes, (node) => {
    if (test(node)) out.push(node);
  });
  return out;
};
const switches = (nodes) => all(nodes, (node) => node.props.role === 'switch');
const buttons = (nodes) => all(nodes, (node) => node.tag === 'button' && node.props.role !== 'switch');
const notices = (nodes) => all(nodes, (node) => node.props.role === 'status').map((node) => textOf([node]));
const headings = (nodes) => all(nodes, (node) => node.tag === 'h3').map((node) => textOf([node]));

const CATALOG = {
  sections: [
    { id: 'a', title: { zh: '界面', en: 'Interface' } },
    { id: 'b', title: { zh: '代理', en: 'Agents' } },
    { id: 'empty', title: { zh: '空', en: 'Empty' } },
  ],
  groups: [
    { id: 'plain', section: 'a', flags: ['p1', 'p2'], tested: '2.35.2', title: { zh: '普通', en: 'Plain' }, description: { zh: '普通的说明。', en: 'A plain one.' } },
    {
      id: 'risky',
      section: 'b',
      flags: ['r1'],
      requires: ['p1'],
      tested: null,
      title: { zh: '有风险', en: 'Risky' },
      description: { zh: '有风险的说明。', en: 'A risky one.' },
      riskLabel: { zh: '消耗配额', en: 'uses quota' },
      risk: { zh: '配额会成倍消耗。', en: 'Uses quota many times faster.' },
    },
    { id: 'zh', section: 'b', flags: [], feature: 'uiChinese', uiPatch: 'l10n', status: 'l10n', tested: '2.35.2', title: { zh: '界面汉化', en: 'Chinese interface' } },
    { id: 'costs', flags: [], feature: 'costPrices', requires: ['cost-on'], uiPatch: 'costPrices', status: 'prices', tested: '2.35.1', title: { zh: '估算费用', en: 'Estimated costs' } },
  ],
};

function makeState(change = {}) {
  return {
    version: '0.3.0',
    enabled: true,
    overrides: {},
    features: { costPrices: false, uiChinese: true, chineseTitles: false },
    pageLanguage: 'zh',
    pendingRestart: false,
    pendingReason: null,
    restarting: false,
    warnings: [],
    app: { version: '2.35.2' },
    client: { running: true, routed: true },
    lastInjection: {},
    server: { version: 1, count: 0 },
    page: { script: { parts: {} } },
    prices: { error: null, fetchedAt: null },
    l10n: { ready: true },
    titles: { changed: 0 },
    traffic: { byClient: { desktop: 0, cli: 0, other: 0 } },
    ...change,
  };
}

const SERVER = { version: 1, flags: {} };

function page(states, props = { active: true }) {
  const React = fakeReact(states);
  const Page = settingsPageFactory(React, OPTIONS);
  return draw(React.createElement(Page, props));
}

const shown = (state, extra = [], server = SERVER) => page([{ state, server, catalog: CATALOG }, ...extra]);

// ---- what is on ---------------------------------------------------------------------------

const { helpers } = settingsPageFactory(fakeReact(), OPTIONS);

test('an entry is on when all its flags are, by an override or because the server sends them', () => {
  const [plain, risky] = CATALOG.groups;
  const state = (overrides) => makeState({ overrides });
  assert.deepEqual(helpers.groupState(plain, state({}), SERVER), { on: false, partial: false, serverOnly: false });
  assert.deepEqual(helpers.groupState(plain, state({ p1: true }), SERVER), { on: false, partial: true, serverOnly: false });
  assert.deepEqual(helpers.groupState(plain, state({ p1: true, p2: true }), SERVER), { on: true, partial: false, serverOnly: false });
  // The server turns both on: there is nothing to choose here.
  const server = { version: 2, flags: { p1: { type: 'boolValue', value: true }, p2: { type: 'boolValue', value: true }, n: { type: 'intValue', value: '1' } } };
  assert.deepEqual(helpers.groupState(plain, state({}), server), { on: true, partial: false, serverOnly: true });
  assert.deepEqual(helpers.groupState(plain, state({ p2: true }), server), { on: true, partial: false, serverOnly: false });
  // An override that says "off" wins over the server.
  assert.deepEqual(helpers.groupState(plain, state({ p1: false }), server), { on: false, partial: true, serverOnly: false });

  // An entry that needs the flag of another one is only a part without it.
  assert.deepEqual(helpers.groupState(risky, state({ r1: true }), SERVER), { on: false, partial: true, serverOnly: false });
  assert.deepEqual(helpers.groupState(risky, state({ r1: true, p1: true }), SERVER), { on: true, partial: false, serverOnly: false });
});

test('a feature of agy-plus is on with its own switch and the flags it needs', () => {
  const costs = CATALOG.groups[3];
  const state = (costPrices, overrides = {}) => makeState({ overrides, features: { costPrices, uiChinese: false, chineseTitles: false } });
  assert.deepEqual(helpers.groupState(costs, state(false), SERVER), { on: false, partial: false, serverOnly: false });
  assert.deepEqual(helpers.groupState(costs, state(true), SERVER), { on: false, partial: true, serverOnly: false });
  assert.deepEqual(helpers.groupState(costs, state(true, { 'cost-on': true }), SERVER), { on: true, partial: false, serverOnly: false });
  // The flag alone turns nothing on, and the server cannot turn a feature of ours on.
  assert.deepEqual(helpers.groupState(costs, state(false, { 'cost-on': true }), SERVER), { on: false, partial: false, serverOnly: false });
});

test('the change for a switch: its flags, and what it needs when it goes on', () => {
  const [plain, risky, , costs] = CATALOG.groups;
  const state = makeState({ overrides: { p1: true } });
  assert.deepEqual(helpers.changeFor(plain, true, state, SERVER), { path: 'flags', body: { changes: { p1: true, p2: true } } });
  // Off is "what the server sends", not "forced off".
  assert.deepEqual(helpers.changeFor(plain, false, state, SERVER), { path: 'flags', body: { changes: { p1: null, p2: null } } });
  // What it needs is already on: it is left alone. Off never touches it.
  assert.deepEqual(helpers.changeFor(risky, true, state, SERVER), { path: 'flags', body: { changes: { r1: true } } });
  assert.deepEqual(helpers.changeFor(risky, true, makeState(), SERVER), { path: 'flags', body: { changes: { p1: true, r1: true } } });
  assert.deepEqual(helpers.changeFor(risky, false, state, SERVER), { path: 'flags', body: { changes: { r1: null } } });
  assert.deepEqual(helpers.changeFor(costs, true, state, SERVER), { path: 'features', body: { changes: { costPrices: true }, flags: { 'cost-on': true } } });
  assert.deepEqual(helpers.changeFor(costs, false, state, SERVER), { path: 'features', body: { changes: { costPrices: false } } });
});

test('an entry can turn flags off: it is on while they are off, and turned off they go back to the server', () => {
  const quiet = { id: 'quiet', section: 'b', flags: [], flagsOff: ['q1'], tested: null, title: { zh: '安静', en: 'Quiet' } };
  const state = (overrides) => makeState({ overrides });
  const serverOn = { version: 2, flags: { q1: { type: 'boolValue', value: true } } };
  const serverOff = { version: 3, flags: { q1: { type: 'boolValue', value: false } } };
  assert.deepEqual(helpers.groupState(quiet, state({}), serverOn), { on: false, partial: false, serverOnly: false });
  assert.deepEqual(helpers.groupState(quiet, state({ q1: false }), serverOn), { on: true, partial: false, serverOnly: false });
  // A flag the server leaves out can be on by a default of the client: it is not known to be off.
  assert.deepEqual(helpers.groupState(quiet, state({}), SERVER), { on: false, partial: false, serverOnly: false });
  // The server turns it off: there is nothing to choose here.
  assert.deepEqual(helpers.groupState(quiet, state({}), serverOff), { on: true, partial: false, serverOnly: true });
  assert.deepEqual(helpers.groupState(quiet, state({ q1: true }), serverOff), { on: false, partial: false, serverOnly: false });
  assert.deepEqual(helpers.changeFor(quiet, true, state({}), serverOn), { path: 'flags', body: { changes: { q1: false } } });
  assert.deepEqual(helpers.changeFor(quiet, false, state({ q1: false }), serverOn), { path: 'flags', body: { changes: { q1: null } } });
  // Both kinds in one entry: it is on only when every flag is the way the entry wants it.
  const mixed = { ...quiet, flags: ['p1'] };
  assert.deepEqual(helpers.groupState(mixed, state({ q1: false }), serverOn), { on: false, partial: true, serverOnly: false });
  assert.deepEqual(helpers.groupState(mixed, state({ q1: false, p1: true }), serverOn), { on: true, partial: false, serverOnly: false });
  assert.deepEqual(helpers.changeFor(mixed, true, state({}), serverOn), { path: 'flags', body: { changes: { p1: true, q1: false } } });
});

test('the problems of a feature that is on', () => {
  const [, , zh, costs] = CATALOG.groups;
  assert.deepEqual(helpers.groupProblems(zh, makeState()), []);
  assert.deepEqual(helpers.groupProblems(zh, makeState({ l10n: { ready: false } })), [['l10nMissing', {}]]);
  const failed = makeState({ page: { script: { parts: { l10n: { ok: false, reason: 'no place' } } } } });
  assert.deepEqual(helpers.groupProblems(zh, failed), [['pageScriptFail', { reason: 'no place' }]]);
  assert.deepEqual(helpers.groupProblems(costs, makeState({ prices: { error: 'offline', fetchedAt: null } })), [['pricesErrorNone', { error: 'offline' }]]);
  assert.deepEqual(helpers.groupProblems(costs, makeState({ prices: { error: 'offline', fetchedAt: 5 } })), [['pricesError', { error: 'offline' }]]);
  const tplGroup = { id: 'tpl', feature: 'guidelinesOverride', status: 'templates', flags: [] };
  assert.deepEqual(helpers.groupProblems(tplGroup, makeState({ templates: { missing: 2 } })), [['templatesMissing', { count: 2 }]]);
});

test('the page has the language chosen on it, else the language of the system', () => {
  // The Chinese interface of the client does not decide the language of this page.
  assert.equal(helpers.pickLang(makeState({ pageLanguage: 'auto' }), 'en-US'), 'en');
  assert.equal(helpers.pickLang(makeState({ pageLanguage: 'auto' }), 'zh-CN'), 'zh');
  assert.equal(helpers.pickLang(makeState({ pageLanguage: 'auto' }), 'zh-TW'), 'zh');
  assert.equal(helpers.pickLang(makeState({ pageLanguage: 'en' }), 'zh-CN'), 'en');
  assert.equal(helpers.pickLang(makeState({ pageLanguage: 'zh' }), 'en-US'), 'zh');
  assert.equal(helpers.pickLang(makeState({ pageLanguage: 'fr' }), 'en-US'), 'en');
  assert.equal(helpers.pickLang(null, undefined), 'en');
  // Both languages have every text.
  const keys = (texts) => Object.keys(texts).filter((key) => key !== 'warn').sort();
  assert.deepEqual(keys(helpers.TEXT.zh), keys(helpers.TEXT.en));
  assert.deepEqual(Object.keys(helpers.TEXT.zh.warn).sort(), Object.keys(helpers.TEXT.en.warn).sort());
});

test('the shipped catalog puts every feature under a heading', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'catalog.json'), 'utf8'));
  const ids = catalog.sections.map((section) => section.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const section of catalog.sections) assert.ok(section.title.zh && section.title.en, section.id);
  for (const group of catalog.groups) {
    assert.ok(ids.includes(group.section), `${group.id} has no heading`);
    const flags = [...(group.flags || []), ...(group.flagsOff || [])];
    assert.ok(flags.length > 0 || group.feature, `${group.id} changes nothing`);
    assert.equal(new Set(flags).size, flags.length, `${group.id} names a flag twice`);
  }
  const sections = helpers.sectionsOf(catalog);
  assert.deepEqual(sections.map((section) => section.id), ids);
  assert.equal(sections.reduce((n, section) => n + section.groups.length, 0), catalog.groups.length);
});

// ---- what the page shows --------------------------------------------------------------------

test('before the first answer the page says that it is loading', () => {
  const tree = page([]);
  assert.match(textOf(tree), /AGY Plus/);
  assert.match(textOf(tree), /Loading…|正在读取…/);
  assert.equal(switches(tree).length, 0);
  // The daemon does not answer: the page says so.
  assert.match(notices(page([undefined, { kind: 'offline' }]))[0], /daemon cannot be reached|连不上/);
  assert.match(notices(page([undefined, { kind: 'refused', data: { error: 'caller not recognized' } }]))[0], /caller not recognized/);
});

test('the features stand under their headings, each with one switch', () => {
  const tree = shown(makeState({ overrides: { p1: true, p2: true } }));
  // A heading without a feature is left out; a feature without a heading comes last.
  assert.deepEqual(headings(tree), ['界面', '代理', '其他', '关于']);
  const list = switches(tree);
  assert.deepEqual(list.map((node) => node.props['aria-label']), ['启用 agy-plus', '普通', '有风险', '界面汉化', '估算费用']);
  assert.deepEqual(list.map((node) => node.props['aria-checked']), [true, true, false, true, false]);
  assert.ok(list.every((node) => node.props.disabled !== true));
  const text = textOf(tree);
  assert.match(text, /普通的说明。/);
  // Only what is unusual gets a mark: not seen working, and a risk.
  assert.match(text, /未实测/);
  assert.match(text, /消耗配额/);
  assert.equal(text.includes('2.35.2 · 经过 agy-plus'), true);
  assert.deepEqual(notices(tree), []);
  // The version it was seen on is in the tip of the name.
  assert.equal(all(tree, (node) => node.props.title === '已在 Antigravity 2.35.2 上实测').length, 2);
});

test('the page is English without the Chinese interface on an English system', () => {
  const tree = shown(makeState({ features: { costPrices: false, uiChinese: false, chineseTitles: false } }));
  // The test runs with the language of this machine, so only one of the two is checked.
  const lang = helpers.pickLang(makeState({ features: {} }), globalThis.navigator?.language);
  assert.deepEqual(headings(tree), lang === 'zh' ? ['界面', '代理', '其他', '关于'] : ['Interface', 'Agents', 'Other', 'About']);
});

test('with rewriting off the features cannot be changed, and the page says what a restart does', () => {
  const tree = shown(makeState({ enabled: false, pendingRestart: true, pendingReason: 'still-routed' }));
  const list = switches(tree);
  assert.equal(list[0].props['aria-checked'], false);
  assert.equal(list[0].props.disabled, undefined);
  assert.ok(list.slice(1).every((node) => node.props.disabled === true));
  assert.deepEqual(notices(tree), ['改写已关闭，重启 Antigravity 后恢复为直连 Google。重启 Antigravity']);
});

test('a switch that the server already turned on cannot be turned off here', () => {
  const server = { version: 2, flags: { p1: { type: 'boolValue', value: true }, p2: { type: 'boolValue', value: true } } };
  const tree = shown(makeState(), [], server);
  const plain = switches(tree)[1];
  assert.equal(plain.props['aria-checked'], true);
  assert.equal(plain.props.disabled, true);
  assert.match(textOf(tree), /服务端已开启/);
});

test('warnings, a refused change and the problems of a feature are shown as lines', () => {
  const state = makeState({
    warnings: [{ code: 'upstream-failed', detail: 'aicode: timeout' }, { code: 'new-code', detail: 'x' }],
    l10n: { ready: false },
  });
  const tree = shown(state, [undefined, { kind: 'failed', data: { error: 'server-type', name: 'n' } }]);
  assert.deepEqual(notices(tree), [
    'n 在服务端不是布尔开关，不能改。',
    '最近有请求转发失败（aicode: timeout）。',
    'new-code: x',
    '词条表读不出来，界面仍是英文，请重新安装本工具。',
  ]);
});

test('a risky feature asks before it is turned on', async (t) => {
  const sent = [];
  const before = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push([url, init.method, init.body]);
    return { ok: false, status: 500, json: async () => null };
  };
  t.after(() => {
    globalThis.fetch = before;
  });

  // A click on the switch only asks.
  let tree = shown(makeState());
  switches(tree)[2].props.onClick();
  assert.deepEqual(sent, []);

  // The question is open: the risk in words, and two buttons.
  tree = shown(makeState(), [undefined, undefined, 'risk:risky']);
  assert.deepEqual(notices(tree), ['配额会成倍消耗。仍要开启取消']);
  const yes = buttons(tree).find((node) => textOf([node]) === '仍要开启');
  yes.props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent[0], ['/__agy_plus/flags.json', 'POST', '{"changes":{"p1":true,"r1":true}}']);

  // A feature without a risk is changed at once, and off needs no question.
  const allOn = makeState({ overrides: { p1: true, p2: true, r1: true } });
  sent.length = 0;
  tree = shown(allOn);
  switches(tree)[1].props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent[0], ['/__agy_plus/flags.json', 'POST', '{"changes":{"p1":null,"p2":null}}']);
  sent.length = 0;
  tree = shown(allOn);
  switches(tree)[2].props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent[0], ['/__agy_plus/flags.json', 'POST', '{"changes":{"r1":null}}']);
});

test('the restart is asked about first, in the place where it was clicked', async (t) => {
  const sent = [];
  const before = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push([url, init.method, init.body]);
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  t.after(() => {
    globalThis.fetch = before;
  });
  const pending = makeState({ pendingRestart: true, pendingReason: 'flags-changed' });
  let tree = shown(pending);
  assert.deepEqual(notices(tree), ['你改了开关，重启 Antigravity 后生效。重启 Antigravity']);
  buttons(tree).find((node) => textOf([node]) === '重启 Antigravity').props.onClick();
  assert.deepEqual(sent, []);

  tree = shown(pending, [undefined, undefined, 'restart:top']);
  assert.deepEqual(notices(tree), ['这会退出并重新打开 Antigravity，正在运行的任务会中断。重启取消']);
  // The row at the end of the page still shows its own button, not a second question.
  assert.equal(buttons(tree).filter((node) => textOf([node]) === '重启').length, 2);
  buttons(tree).find((node) => textOf([node]) === '重启').props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent[0], ['/__agy_plus/restart-client.json', 'POST', '{}']);

  // While the client restarts, there is nothing to click.
  tree = shown(makeState({ restarting: true }));
  assert.deepEqual(notices(tree), ['正在重启…正在重启…']);
  assert.ok(buttons(tree).every((node) => node.props.disabled === true));
});

test('no click is lost while an earlier change is on its way, and a restart does not wait for it', async (t) => {
  // The first change gets its answer only when the test gives it.
  const sent = [];
  const answer = [];
  const before = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    if (init.method !== 'POST') return Promise.resolve({ ok: true, status: 200, json: async () => ({ server: { version: 1 } }) });
    sent.push([url.replace(OPTIONS.api, ''), init.body]);
    return new Promise((resolve) => answer.push(() => resolve({ ok: true, status: 200, json: async () => ({ ok: true }) })));
  };
  t.after(() => {
    globalThis.fetch = before;
  });
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  // The question about the restart is open, so its button is on the page too.
  const tree = shown(makeState({ pendingRestart: true, pendingReason: 'flags-changed' }), [undefined, undefined, 'restart:top']);
  switches(tree)[0].props.onClick();
  switches(tree)[1].props.onClick();
  await tick();
  // The second click waits for the first one: the daemon gets the changes in the order of the clicks.
  assert.deepEqual(sent, [['enabled.json', '{"enabled":false}']]);

  // A restart is sent at once, also while a change is still on its way.
  buttons(tree).find((node) => textOf([node]) === '重启').props.onClick();
  await tick();
  assert.deepEqual(sent.map(([path]) => path), ['enabled.json', 'restart-client.json']);

  // The first change is answered: now the second one goes out. It was not dropped.
  answer[0]();
  await tick();
  await tick();
  assert.deepEqual(sent.map(([path]) => path), ['enabled.json', 'restart-client.json', 'flags.json']);
  assert.equal(sent[2][1], '{"changes":{"p1":true,"p2":true}}');
});

test('the page language is chosen with three buttons at the top of the page', async (t) => {
  const sent = [];
  const before = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push([url, init.method, init.body]);
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  t.after(() => {
    globalThis.fetch = before;
  });
  const tree = shown(makeState());
  // The interface translation leaves the page alone: it is already in the chosen language.
  assert.equal(all(tree, (node) => node.props['data-agy-plus'] === 'settings-page')[0].props.translate, 'no');
  const group = all(tree, (node) => node.props.role === 'group')[0];
  assert.equal(group.props['aria-label'], '页面语言');
  // They come before every section of the page.
  assert.deepEqual(buttons(tree).slice(0, 3).map((node) => textOf([node])), ['跟随系统', '中文', 'English']);
  const choices = buttons([group]);
  assert.deepEqual(choices.map((node) => textOf([node])), ['跟随系统', '中文', 'English']);
  // The language in use is marked and cannot be clicked.
  assert.equal(choices[1].props.onClick, undefined);
  choices[2].props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent[0], ['/__agy_plus/page-language.json', 'POST', '{"language":"en"}']);
});

test('builtin skills are listed with switches and post to skills.json', async (t) => {
  const sent = [];
  const before = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push([url, init.method, init.body]);
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
  t.after(() => {
    globalThis.fetch = before;
  });
  const tree = shown(
    makeState({
      templates: { customCount: 2, missing: 0 },
      skills: {
        items: [
          { name: 'antigravity_guide', enabled: true, description: { zh: '指南说明', en: 'Guide desc' } },
          { name: 'automation', enabled: false, description: { zh: '定时说明', en: 'Auto desc' } },
        ],
      },
    })
  );
  assert.deepEqual(headings(tree), ['界面', '代理', '其他', '内置技能', '关于']);
  assert.match(textOf(tree), /指南说明/);
  assert.match(textOf(tree), /已配置 2 条规则/);
  const guideSwitch = switches(tree).find((node) => node.props['aria-label'] === 'antigravity_guide');
  const autoSwitch = switches(tree).find((node) => node.props['aria-label'] === 'automation');
  assert.equal(guideSwitch.props['aria-checked'], true);
  assert.equal(autoSwitch.props['aria-checked'], false);
  guideSwitch.props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent[0], ['/__agy_plus/skills.json', 'POST', '{"changes":{"antigravity_guide":false}}']);
});

test('a mistake while the page is drawn leaves a short note, not a broken window', () => {
  const React = fakeReact();
  const Page = settingsPageFactory(React, OPTIONS);
  // The page is wrapped in a part that catches such mistakes.
  const wrapper = Page({ active: true });
  assert.equal(typeof wrapper.type.getDerivedStateFromError, 'function');
  assert.deepEqual(wrapper.type.getDerivedStateFromError(new Error('x')), { failed: true });
  const boundary = new wrapper.type({ compact: false, children: 'page' });
  boundary.state = { failed: true };
  assert.match(textOf(draw(boundary.render())), /This page failed|这一页出错了/);
});

// ---- a newer agy-plus ------------------------------------------------------------------------

const MAC_COMMAND = 'curl -fsSL https://raw.githubusercontent.com/prefusify/agy-plus/main/install.sh | bash';
const UPDATE = {
  enabled: true,
  current: '0.4.0',
  latest: '0.4.1',
  available: true,
  checkedAt: Date.UTC(2026, 10, 29, 8, 5),
  checking: false,
  error: null,
  errorAt: null,
  platform: 'darwin',
  command: MAC_COMMAND,
  changelog: 'https://github.com/prefusify/agy-plus/blob/main/CHANGELOG.md',
};
const withUpdate = (change = {}, state = {}) => makeState({ version: '0.4.0', update: { ...UPDATE, ...change }, ...state });
const buttonNamed = (tree, name) => buttons(tree).find((node) => textOf([node]) === name);

/** Stand-ins for what the page window has; each is put back after the test. */
function fakeGlobal(t, name, value) {
  const before = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, name, before);
    else delete globalThis[name];
  });
}

test('a newer version is shown at the top, with its command, a copy button and what is new', () => {
  const tree = shown(withUpdate());
  assert.deepEqual(notices(tree), [
    `agy-plus 有新版本 0.4.1（当前是 0.4.0）。在「终端」里运行下面这条命令即可更新，正在生成的回复会中断；更新后重启 Antigravity。${MAC_COMMAND}复制命令更新内容`,
  ]);
  // The command stands on a line of its own, to be read and selected as it is.
  const code = all(tree, (node) => node.tag === 'code');
  assert.equal(code.length, 1);
  assert.equal(textOf(code), MAC_COMMAND);
  assert.equal(code[0].props.style.userSelect, 'all');
  // What is new is a link that opens a window of its own.
  const links = all(tree, (node) => node.tag === 'a');
  assert.equal(links.length, 1);
  assert.deepEqual([links[0].props.href, links[0].props.target, links[0].props.rel], [UPDATE.changelog, '_blank', 'noopener noreferrer']);
  // The row of agy-plus points there, next to its version and a button to look again.
  assert.match(textOf(tree), /有新版本 0\.4\.1，更新方法见本页顶部。/);
  assert.ok(buttonNamed(tree, '检查更新'));
  // The switch of the daily look comes last.
  const last = switches(tree).at(-1);
  assert.deepEqual([last.props['aria-label'], last.props['aria-checked']], ['自动检查更新', true]);

  // On Windows the command is the one for PowerShell.
  const windows = shown(withUpdate({ platform: 'win32', command: 'irm https://raw.githubusercontent.com/prefusify/agy-plus/main/install.ps1 | iex' }));
  assert.match(notices(windows)[0], /在 PowerShell 里运行下面这条命令/);
  assert.match(notices(windows)[0], /install\.ps1 \| iex/);
  // A newer version that is known is shown also while the daily look is off.
  assert.equal(notices(shown(withUpdate({ enabled: false }))).length, 1);
});

test('the row of agy-plus says what the last look found', () => {
  const line = (change) => textOf(shown(withUpdate({ available: false, ...change })));
  // Nothing newer: no line at the top.
  assert.deepEqual(notices(shown(withUpdate({ latest: '0.4.0', available: false }))), []);
  assert.match(line({ latest: '0.4.0' }), /已是最新版本（11月\d+日 \d\d:\d\d 检查）。/);
  assert.match(line({ latest: null, checkedAt: null }), /还没有检查过新版本。/);
  assert.match(line({ error: 'fetch failed (ENOTFOUND)' }), /检查新版本失败（fetch failed \(ENOTFOUND\)），一小时后自动再试。/);
  // Off, nothing is tried again by itself.
  assert.match(line({ enabled: false, error: 'offline' }), /检查新版本失败（offline）。/);
  assert.doesNotMatch(line({ enabled: false, error: 'offline' }), /一小时后/);
  // While a look runs, its button waits.
  const checking = shown(withUpdate({ available: false, checking: true }));
  assert.match(textOf(checking), /正在检查新版本…/);
  assert.equal(buttonNamed(checking, '正在检查…').props.disabled, true);
  // A daemon that says nothing about updates gets neither the button nor the switch.
  const none = shown(makeState());
  assert.equal(buttonNamed(none, '检查更新'), undefined);
  assert.equal(switches(none).some((node) => node.props['aria-label'] === '自动检查更新'), false);
  // While the client restarts, there is nothing to click here either.
  const restarting = shown(withUpdate({}, { restarting: true }));
  assert.ok(buttons(restarting).every((node) => node.props.disabled === true));
});

test('the switch and the button of the update check send their changes, and a failed look is told', async (t) => {
  const sent = [];
  fakeGlobal(t, 'fetch', async (url, init) => {
    sent.push([url, init.method, init.body]);
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  });
  const tree = shown(withUpdate());
  switches(tree).at(-1).props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent[0], ['/__agy_plus/update-check.json', 'POST', '{"enabled":false}']);
  buttonNamed(tree, '检查更新').props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent.find(([url]) => url.includes('update-refresh')), ['/__agy_plus/update-refresh.json', 'POST', '{}']);

  const refused = shown(withUpdate({ available: false }), [undefined, { kind: 'failed', data: { ok: false, error: 'check-failed', detail: 'offline' } }]);
  assert.deepEqual(notices(refused), ['检查更新失败：offline']);
});

test('the copy button copies the command, and selects it when the page may not use the clipboard', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const copied = [];
  const nav = { language: 'zh-CN', clipboard: { writeText: async (text) => copied.push(text) } };
  fakeGlobal(t, 'navigator', nav);
  buttonNamed(shown(withUpdate()), '复制命令').props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(copied, [MAC_COMMAND]);
  // Copied a moment ago: the button says so.
  assert.ok(buttonNamed(shown(withUpdate(), [undefined, undefined, undefined, undefined, true]), '已复制'));

  // The clipboard is refused: the line of the command is selected and copied the old way.
  const selected = [];
  const commands = [];
  nav.clipboard = { writeText: async () => Promise.reject(new Error('denied')) };
  fakeGlobal(t, 'window', { getSelection: () => ({ selectAllChildren: (node) => selected.push(node) }) });
  fakeGlobal(t, 'document', { execCommand: (name) => commands.push(name) > 0 });
  buttonNamed(shown(withUpdate()), '复制命令').props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(selected.length, 1);
  assert.deepEqual(commands, ['copy']);
});

// ---- the update button ------------------------------------------------------------------------

const installable = (change = {}, state = {}) => withUpdate({ installable: true, needs: null, installing: false, ...change }, state);
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** The page as the daemon of `version` made it, with the states of its hooks. */
function pageOf(version, states) {
  const React = fakeReact(states);
  const Page = settingsPageFactory(React, { ...OPTIONS, version });
  return draw(React.createElement(Page, { active: true }));
}

test('where the button can install the newer version it comes first, and it asks before it acts', async (t) => {
  const sent = [];
  fakeGlobal(t, 'fetch', async (url, init) => {
    sent.push([url, init.method, init.body]);
    return { ok: true, status: 200, json: async () => ({ ok: true, version: '0.4.1' }) };
  });
  let tree = shown(installable());
  assert.deepEqual(notices(tree), [
    `agy-plus 有新版本 0.4.1（当前是 0.4.0）。点「立即更新」，agy-plus 会自己下载并换上新版，正在生成的回复会中断；也可以在「终端」里运行下面这条命令。${MAC_COMMAND}立即更新复制命令更新内容`,
  ]);
  assert.match(buttonNamed(tree, '立即更新').props.className, /bg-primary/);
  assert.doesNotMatch(buttonNamed(tree, '复制命令').props.className, /bg-primary/);
  buttonNamed(tree, '立即更新').props.onClick();
  await tick();
  assert.deepEqual(sent, []);

  tree = shown(installable(), [undefined, undefined, 'install']);
  assert.deepEqual(notices(tree), [`更新会下载新版并重启 agy-plus 的常驻进程，正在生成的回复会中断。${MAC_COMMAND}更新取消`]);
  buttonNamed(tree, '更新').props.onClick();
  await tick();
  assert.deepEqual(sent[0], ['/__agy_plus/update-install.json', 'POST', '{}']);
});

test('while the update runs and the daemon restarts, the page says so', () => {
  // Started here, or in another window (the daemon says so).
  for (const tree of [shown(installable(), [undefined, undefined, undefined, undefined, undefined, 'running']), shown(installable({ installing: true }))]) {
    assert.deepEqual(notices(tree), [`正在下载并换上新版…${MAC_COMMAND}正在更新…复制命令更新内容`]);
    assert.equal(buttonNamed(tree, '正在更新…').props.disabled, true);
    assert.equal(buttonNamed(tree, '检查更新').props.disabled, true);
  }
  // The daemon cannot be reached while it restarts with the new version.
  const restarting = shown(installable(), [{ kind: 'offline' }, undefined, undefined, undefined, undefined, 'restarting']);
  assert.deepEqual(notices(restarting), ['agy-plus 正在用新版重启。如果一分钟后这里还连不上，请运行安装命令重新安装。']);
  // Without an update just made, a daemon out of reach is the usual failure.
  assert.match(notices(shown(installable(), [{ kind: 'offline' }]))[0], /连不上 agy-plus 的常驻进程/);
  // While the client restarts, nothing here can be clicked.
  assert.ok(buttons(shown(installable({}, { restarting: true }))).every((node) => node.props.disabled === true));
});

test('a version that only the installers can bring offers the command, and says why', () => {
  for (const [needs, why] of [
    ['node', '这个版本需要更新的 Node.js，只能用这条命令更新。'],
    ['login-item', '这个版本改了开机启动的设置，只能用这条命令更新。'],
  ]) {
    const tree = shown(withUpdate({ installable: false, needs }));
    assert.ok(notices(tree)[0].startsWith(`agy-plus 有新版本 0.4.1（当前是 0.4.0）。在「终端」里运行下面这条命令即可更新，正在生成的回复会中断；更新后重启 Antigravity。${why}`), needs);
    assert.equal(buttonNamed(tree, '立即更新'), undefined);
    assert.match(buttonNamed(tree, '复制命令').props.className, /bg-primary/);
  }
});

test('a page older than its daemon asks for a restart of Antigravity', () => {
  const data = { state: makeState({ version: '0.4.1' }), server: SERVER, catalog: CATALOG };
  assert.deepEqual(notices(pageOf('0.4.0', [data])), ['agy-plus 已更新到 0.4.1。重启 Antigravity 后，设置页和界面改动才会换成新版。重启 Antigravity']);
  assert.deepEqual(notices(pageOf('0.4.0', [data, undefined, undefined, 'restart:updated'])), ['这会退出并重新打开 Antigravity，正在运行的任务会中断。重启取消']);
  // The same version, or a page that does not know its version: nothing to say.
  assert.deepEqual(notices(pageOf('0.4.1', [data])), []);
  assert.deepEqual(notices(shown(makeState({ version: '0.4.1' }))), []);
});

test('an update that fails is told in words', () => {
  for (const [error, text] of [
    ['update-download-failed', '下载新版失败：offline'],
    ['update-bad-archive', '下载到的文件不能用，没有换上新版：offline'],
    ['update-not-newer', 'GitHub 上没有比现在更新的版本（offline）。'],
    ['update-needs-installer', '这个版本只能用安装命令更新，命令见本页顶部。'],
    ['update-failed', '换上新版失败，仍在用原来的版本：offline'],
  ]) {
    assert.deepEqual(notices(shown(makeState(), [undefined, { kind: 'failed', data: { ok: false, error, detail: 'offline' } }])), [text], error);
  }
});

// ---- the changes to the page script ---------------------------------------------------------

/** A script with the shapes of the real one, and a React that keeps what it is asked to make. */
function script(react = 'Q') {
  return `var ${react}={createElement:(type,props,...children)=>({type,props:props||{},children}),Component:class{}};${fakeSettingsScript(react)}`;
}

function run(source) {
  const context = vm.createContext({ console: { error() {} } });
  vm.runInContext(source, context);
  return context;
}

test('the page is added to the three places, and the script still runs', () => {
  const source = script();
  const result = patchSettingsPage(source, OPTIONS);
  assert.equal(result.ok, true);
  assert.equal(result.reported, false);
  const context = run(result.source);

  // The navigation: one more page, at the end.
  assert.equal(vm.runInContext('navTable.map((entry) => entry.screen).join()', context), `General,App,Developer,Running,${SETTINGS_SCREEN}`);
  assert.equal(vm.runInContext('navTable[1].label', context), 'Application');
  assert.equal(typeof context.__agyPlusSettings, 'function');

  // The settings window: the page is there, and shown when it is the chosen one.
  const pages = (name) => vm.runInContext(`settingsWindow(${JSON.stringify(name)}).children`, context);
  const ours = pages(SETTINGS_SCREEN)[2];
  assert.equal(ours.props.style.display, 'block');
  assert.equal(ours.children[0].props.active, true);
  assert.equal(typeof ours.children[0].type, 'function');
  assert.equal(pages('General')[2].props.style.display, 'none');
  assert.equal(pages('General')[2].children[0].props.active, false);
  // The pages of the client stay where they were.
  assert.equal(pages('General')[0].props.style.display, 'block');
  assert.equal(pages('Developer')[1].props.style.display, 'block');

  // The narrow layout: one more case.
  const single = vm.runInContext(`settingsPage(${JSON.stringify(SETTINGS_SCREEN)})`, context);
  assert.deepEqual({ ...single.props }, { active: true, compact: true });
  assert.equal(single.type, ours.children[0].type);
  assert.equal(vm.runInContext('settingsPage("Running").type === Dev', context), true);
  assert.equal(vm.runInContext('settingsPage("nothing")', context), null);

  // The name of this page is not reported; every other page is, as before.
  const reports = vm.runInContext(
    `(() => { const seen = []; const w = { fireEvent: (name, data) => seen.push([name, data.extra.screen]) }; viewed(w, ${JSON.stringify(SETTINGS_SCREEN)}); viewed(w, "General"); return seen; })()`,
    context
  );
  assert.deepEqual(JSON.parse(JSON.stringify(reports)), [['settings_page_viewed', 'General']]);
});

test('the places are found whatever React is called', () => {
  const result = patchSettingsPage(script('$e'), OPTIONS);
  assert.equal(result.ok, true);
  const context = run(result.source);
  assert.equal(vm.runInContext(`settingsWindow(${JSON.stringify(SETTINGS_SCREEN)}).children[2].props.style.display`, context), 'block');
});

test('the component is made once, and a failure while it is made leaves an empty page', () => {
  const context = run(patchSettingsPage(script(), OPTIONS).source);
  // This React has no hooks, but making the component does not need them.
  const first = vm.runInContext('__agyPlusSettings(Q)', context);
  assert.equal(vm.runInContext('__agyPlusSettings(Q)', context), first);
  // A React without the Component class: the page cannot be made.
  const broken = run(patchSettingsPage(script(), OPTIONS).source.replace(',Component:class{}', ''));
  const empty = vm.runInContext('__agyPlusSettings(Q)', broken);
  assert.equal(empty(), null);
});

test('a script without one of the places is left alone, with the reason', () => {
  const source = script();
  const without = (text) => {
    assert.ok(source.includes(text), text);
    return patchSettingsPage(source.replace(text, ''), OPTIONS);
  };
  assert.match(without('{screen:"General"},').reason, /list of setting pages was found 0 times/);
  assert.match(without('==="Developer"?"block":"none"').reason, /pages of the settings window were found 0 times/);
  assert.match(without('case "Developer":return Q.createElement(Dev,null);').reason, /single setting page was found 0 times/);
  assert.match(patchSettingsPage(`${source}var again=[{screen:"General"},{screen:"Other"}];`, OPTIONS).reason, /found 2 times/);
  assert.match(patchSettingsPage(source.replace('case "Developer":return Q.', 'case "Developer":return Z.'), OPTIONS).reason, /same React/);
  // A second run changes nothing more.
  const once = patchSettingsPage(source, OPTIONS);
  assert.match(patchSettingsPage(once.source, OPTIONS).reason, /already have a page/);
});

test('without the place of the report the page is still added, and the result says so', () => {
  const source = script().replace('.fireEvent("settings_page_viewed"', '.fireEvent("something_else"');
  const result = patchSettingsPage(source, OPTIONS);
  assert.equal(result.ok, true);
  assert.equal(result.reported, true);
  assert.equal(vm.runInContext('navTable.at(-1).screen', run(result.source)), SETTINGS_SCREEN);
});
