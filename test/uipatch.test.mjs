import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {
  PART_COSTS,
  PART_DRAFTS,
  PART_L10N,
  PART_VIDEOS,
  costRepricerFactory,
  isPriceTable,
  modelKey,
  patchCostSummary,
  patchDraftCheck,
  patchMainJs,
  patchVideoAttachments,
} from '../src/uipatch.mjs';
import { fakePageScript } from './helpers.mjs';

function run(source) {
  const context = vm.createContext({ console: { error() {} } });
  vm.runInContext(source, context);
  return context;
}

// ---- costs ---------------------------------------------------------------------------

const TABLE = { 'gemini-4-neon': [3, 15, 0.15], 'gemini-3-8-flash': [0.75, 3.75, 0.075], 'claude-sonnet-5-5': [2, 10, 0.1] };
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

/** A section as the language server of 2.35.1 sends it: token counts, and every cost and price 0. */
function section(modelName, { input = 0, cache = 0, thinking = 0, response = 0, generations = 1 } = {}) {
  const category = (tokens) => ({ tokens: BigInt(tokens), estimatedCostUsd: 0 });
  return {
    input: category(input),
    cacheRead: category(cache),
    output: category(thinking + response),
    thinking: category(thinking),
    response: category(response),
    generationCount: generations,
    estimatedCostUsd: 0,
    pricing: {
      inputPricePerMillionTokens: 0,
      outputPricePerMillionTokens: 0,
      cacheReadPricePerMillionTokens: 0,
      modelName,
      isEstimated: true,
    },
  };
}

/** The four turns that were measured in the client: two models after the first two turns. */
function measuredSummary() {
  return {
    turnCosts: {
      // Not in the order of the conversation: the map of the client has no order.
      c: { turn: section('Gemini 3.8 Flash (Medium)', { input: 17000, response: 1 }), cumulativeTotal: section('Gemini 3.8 Flash (Medium)', { input: 35900, cache: 14700, thinking: 42, response: 5, generations: 3 }) },
      a: { turn: section('Gemini 4 Neon (XHigh)', { input: 16700, thinking: 22, response: 2 }), cumulativeTotal: section('Gemini 4 Neon (XHigh)', { input: 16700, thinking: 22, response: 2 }) },
      d: { turn: section('Claude Sonnet 5.5 (Medium)', { input: 26100, response: 4 }), cumulativeTotal: section('Claude Sonnet 5.5 (Medium)', { input: 62000, cache: 14700, thinking: 42, response: 9, generations: 4 }) },
      b: { turn: section('Gemini 4 Neon (XHigh)', { input: 2200, cache: 14700, thinking: 20, response: 2 }), cumulativeTotal: section('Gemini 4 Neon (XHigh)', { input: 18900, cache: 14700, thinking: 42, response: 4, generations: 2 }) },
    },
    total: { cumulativeTotal: section('Claude Sonnet 5.5 (Medium)', { input: 62000, cache: 14700, thinking: 42, response: 9, generations: 4 }) },
  };
}

test('one spelling for a model, whatever the source calls it', () => {
  assert.equal(modelKey('Gemini 4 Neon (XHigh)'), 'gemini-4-neon');
  assert.equal(modelKey('gemini-4-neon'), 'gemini-4-neon');
  assert.equal(modelKey('Claude Opus 5.5 (High)'), 'claude-opus-5-5');
  assert.equal(modelKey('claude-opus-5-5@default'), 'claude-opus-5-5');
  assert.equal(modelKey('openai/gpt-oss-120b-maas'), 'gpt-oss-120b');
  assert.equal(modelKey('GPT-OSS 120B (Medium)'), 'gpt-oss-120b');
  assert.equal(modelKey('MODEL_GOOGLE_GEMINI_2_5_PRO'), 'gemini-2-5-pro');
  // Not a model of the price list: it must not become one by losing its brackets.
  assert.equal(modelKey('Orchestrator (Neon)'), 'orchestrator');
  for (const bad of [undefined, null, 7, {}, '', 'x'.repeat(201)]) assert.equal(modelKey(bad), '');
});

test('a turn is paid at the prices of its model: input, cache read and output', () => {
  const summary = measuredSummary();
  const reprice = costRepricerFactory(TABLE);
  assert.equal(reprice(summary), summary);
  const second = summary.turnCosts.b.turn;
  near(second.input.estimatedCostUsd, (2200 * 3) / 1e6);
  near(second.cacheRead.estimatedCostUsd, (14700 * 0.15) / 1e6);
  near(second.output.estimatedCostUsd, (22 * 15) / 1e6);
  near(second.thinking.estimatedCostUsd, (20 * 15) / 1e6);
  near(second.response.estimatedCostUsd, (2 * 15) / 1e6);
  // Output already holds thinking and response: they are not added a second time.
  near(second.estimatedCostUsd, (2200 * 3 + 14700 * 0.15 + 22 * 15) / 1e6);
  assert.deepEqual(
    { ...second.pricing },
    { inputPricePerMillionTokens: 3, outputPricePerMillionTokens: 15, cacheReadPricePerMillionTokens: 0.15, modelName: 'Gemini 4 Neon (XHigh)', isEstimated: false }
  );
  // The token counts are not touched.
  assert.equal(second.input.tokens, 2200n);
  assert.equal(second.generationCount, 1);
});

test('a running total is the sum of the turns, each at the prices of its own model', () => {
  const summary = measuredSummary();
  costRepricerFactory(TABLE)(summary);
  const cost = (id) => summary.turnCosts[id].turn.estimatedCostUsd;
  near(summary.turnCosts.a.cumulativeTotal.estimatedCostUsd, cost('a'));
  near(summary.turnCosts.b.cumulativeTotal.estimatedCostUsd, cost('a') + cost('b'));
  near(summary.turnCosts.c.cumulativeTotal.estimatedCostUsd, cost('a') + cost('b') + cost('c'));
  near(summary.turnCosts.d.cumulativeTotal.estimatedCostUsd, cost('a') + cost('b') + cost('c') + cost('d'));
  near(summary.total.cumulativeTotal.estimatedCostUsd, cost('a') + cost('b') + cost('c') + cost('d'));
  // The whole total at the prices of the last model would be another number.
  const third = summary.turnCosts.c.cumulativeTotal;
  near(third.input.estimatedCostUsd, (18900 * 3 + 17000 * 0.75) / 1e6);
  assert.ok(Math.abs(third.estimatedCostUsd - (35900 * 0.75 + 14700 * 0.075 + 47 * 3.75) / 1e6) > 0.01);
  assert.equal(third.pricing.isEstimated, false);
});

test('a model without a price stays as the client sent it', () => {
  const summary = {
    turnCosts: {
      a: { turn: section('Gemini 4 Neon (High)', { input: 1000 }), cumulativeTotal: section('Gemini 4 Neon (High)', { input: 1000 }) },
      b: { turn: section('Orchestrator (Neon)', { input: 5000 }), cumulativeTotal: section('Orchestrator (Neon)', { input: 6000 }) },
    },
  };
  const before = structuredClone(summary.turnCosts.b.turn);
  costRepricerFactory(TABLE)(summary);
  assert.deepEqual(summary.turnCosts.b.turn, before);
  // Its turn adds nothing to the running total, as its own row shows nothing.
  near(summary.turnCosts.b.cumulativeTotal.estimatedCostUsd, (1000 * 3) / 1e6);
  assert.equal(summary.turnCosts.b.cumulativeTotal.pricing.inputPricePerMillionTokens, 0);
});

test('a section that the client priced itself is not changed', () => {
  const own = section('Gemini 4 Neon (High)', { input: 1000 });
  own.pricing.inputPricePerMillionTokens = 9;
  own.input.estimatedCostUsd = 0.009;
  own.estimatedCostUsd = 0.009;
  const summary = { turnCosts: { a: { turn: own, cumulativeTotal: structuredClone(own) } }, total: { cumulativeTotal: structuredClone(own) } };
  const before = structuredClone(summary);
  costRepricerFactory(TABLE)(summary);
  assert.deepEqual(summary, before);
});

test('subagents are paid at their own model and are part of the grand total', () => {
  // The shape that was measured on 2.35.1: the turns do not hold the subagents. They are in
  // a list, in a sum that names no model, and in the grand total.
  const sum = section('unused', { input: 8000, cache: 600, response: 40, generations: 4 });
  delete sum.pricing;
  const summary = {
    turnCosts: {
      a: { turn: section('Claude Sonnet 5.5 (Medium)', { input: 1000, response: 10 }), cumulativeTotal: section('Claude Sonnet 5.5 (Medium)', { input: 1000, response: 10 }) },
    },
    subagentCosts: {
      one: section('Gemini 3.8 Flash (Low)', { input: 4000, cache: 300, response: 20, generations: 2 }),
      two: section('Claude Sonnet 5.5 (Medium)', { input: 4000, cache: 300, response: 20, generations: 2 }),
    },
    total: {
      turn: section('Claude Sonnet 5.5 (Medium)', { input: 1000, response: 10 }),
      subagent: sum,
      cumulativeTotal: section('Claude Sonnet 5.5 (Medium)', { input: 9000, cache: 600, response: 50, generations: 5 }),
    },
  };
  costRepricerFactory(TABLE)(summary);
  const turn = (1000 * 2 + 10 * 10) / 1e6;
  const one = (4000 * 0.75 + 300 * 0.075 + 20 * 3.75) / 1e6;
  const two = (4000 * 2 + 300 * 0.1 + 20 * 10) / 1e6;
  near(summary.subagentCosts.one.estimatedCostUsd, one);
  near(summary.subagentCosts.two.estimatedCostUsd, two);
  near(summary.turnCosts.a.cumulativeTotal.estimatedCostUsd, turn);
  near(summary.total.turn.estimatedCostUsd, turn);
  // The sum has no model: it gets the sum of the list, and no prices.
  near(summary.total.subagent.estimatedCostUsd, one + two);
  near(summary.total.subagent.input.estimatedCostUsd, (4000 * 0.75 + 4000 * 2) / 1e6);
  assert.equal(Object.hasOwn(summary.total.subagent, 'pricing'), false);
  near(summary.total.cumulativeTotal.estimatedCostUsd, turn + one + two);
  assert.equal(summary.total.cumulativeTotal.pricing.isEstimated, false);
});

/** A section that the language server has priced itself: its own costs and prices are in it. */
function pricedSection(modelName, tokens, [inputPrice, outputPrice, cachePrice]) {
  const out = section(modelName, tokens);
  const cost = (category, price) => (out[category].estimatedCostUsd = (Number(out[category].tokens) * price) / 1e6);
  out.estimatedCostUsd = cost('input', inputPrice) + cost('cacheRead', cachePrice) + cost('output', outputPrice);
  cost('thinking', outputPrice);
  cost('response', outputPrice);
  Object.assign(out.pricing, { inputPricePerMillionTokens: inputPrice, outputPricePerMillionTokens: outputPrice, cacheReadPricePerMillionTokens: cachePrice, isEstimated: false });
  return out;
}

test('a turn that the client has priced itself counts in the running totals', () => {
  // The client knows the price of the first model and not of the second.
  const own = [9, 0, 0];
  const first = pricedSection('Some Model', { input: 1000 }, own);
  const summary = {
    turnCosts: {
      b: { turn: section('Gemini 4 Neon (Low)', { input: 1000, response: 100 }), cumulativeTotal: section('Gemini 4 Neon (Low)', { input: 2000, response: 100 }) },
      a: { turn: first, cumulativeTotal: pricedSection('Some Model', { input: 1000 }, own) },
    },
    subagentCosts: { one: pricedSection('Some Model', { input: 500 }, own), two: section('Gemini 3.8 Flash (Low)', { input: 4000 }) },
    total: {
      subagent: (() => {
        const sum = section('unused', { input: 4500 });
        delete sum.pricing;
        return sum;
      })(),
      cumulativeTotal: section('Gemini 4 Neon (Low)', { input: 6500, response: 100 }),
    },
  };
  const before = JSON.stringify(first, (key, value) => (typeof value === 'bigint' ? String(value) : value));
  costRepricerFactory(TABLE)(summary);
  // What the client priced is left as it is.
  assert.equal(JSON.stringify(first, (key, value) => (typeof value === 'bigint' ? String(value) : value)), before);
  const a = (1000 * 9) / 1e6;
  const b = (1000 * 3 + 100 * 15) / 1e6;
  near(summary.turnCosts.b.turn.estimatedCostUsd, b);
  // The second running total is the first turn plus the second, and it is no estimate.
  near(summary.turnCosts.b.cumulativeTotal.estimatedCostUsd, a + b);
  near(summary.turnCosts.b.cumulativeTotal.input.estimatedCostUsd, (1000 * 9 + 1000 * 3) / 1e6);
  assert.equal(summary.turnCosts.b.cumulativeTotal.pricing.isEstimated, false);
  // The same for the subagents: one priced by the client, one from the price list.
  const subagents = (500 * 9 + 4000 * 0.75) / 1e6;
  near(summary.total.subagent.estimatedCostUsd, subagents);
  near(summary.total.cumulativeTotal.estimatedCostUsd, a + b + subagents);
});

test('a turn without tokens does not take the place of the turn before it', () => {
  // Both running totals are the same; the map of the client lists the empty turn first.
  const summary = {
    turnCosts: {
      x: { turn: section('Gemini 4 Neon (Low)', {}), cumulativeTotal: section('Gemini 4 Neon (Low)', { input: 1000 }) },
      y: { turn: section('Claude Sonnet 5.5 (Medium)', { input: 1000 }), cumulativeTotal: section('Claude Sonnet 5.5 (Medium)', { input: 1000 }) },
    },
  };
  costRepricerFactory(TABLE)(summary);
  const y = (1000 * 2) / 1e6;
  near(summary.turnCosts.y.cumulativeTotal.estimatedCostUsd, y);
  near(summary.turnCosts.x.cumulativeTotal.estimatedCostUsd, y);
  assert.equal(summary.turnCosts.y.cumulativeTotal.pricing.isEstimated, false);
  assert.equal(summary.turnCosts.x.cumulativeTotal.pricing.isEstimated, false);
});

test('a sum of subagents that the list does not explain stays empty', () => {
  const sum = section('unused', { input: 9999, response: 40 });
  delete sum.pricing;
  const summary = {
    turnCosts: { a: { turn: section('Gemini 4 Neon (Low)', { input: 1000 }), cumulativeTotal: section('Gemini 4 Neon (Low)', { input: 1000 }) } },
    subagentCosts: { one: section('Gemini 3.8 Flash (Low)', { input: 4000, response: 20 }) },
    total: { subagent: sum, cumulativeTotal: section('Gemini 4 Neon (Low)', { input: 10999, response: 40 }) },
  };
  costRepricerFactory(TABLE)(summary);
  assert.equal(summary.total.subagent.estimatedCostUsd, 0);
  // It adds nothing to the grand total, as its own row shows nothing.
  near(summary.total.cumulativeTotal.estimatedCostUsd, (1000 * 3) / 1e6);
});

test('subagents inside the turns are counted once', () => {
  // Another possible shape: each turn carries its subagents, and the running totals hold them.
  const summary = {
    turnCosts: {
      a: {
        turn: section('Claude Sonnet 5.5 (Medium)', { input: 1000, response: 10 }),
        subagent: section('Gemini 3.8 Flash (Low)', { input: 4000, response: 20 }),
        cumulativeTotal: section('Claude Sonnet 5.5 (Medium)', { input: 5000, response: 30 }),
      },
    },
    total: {
      subagent: section('Gemini 3.8 Flash (Low)', { input: 4000, response: 20 }),
      cumulativeTotal: section('Claude Sonnet 5.5 (Medium)', { input: 5000, response: 30 }),
    },
  };
  costRepricerFactory(TABLE)(summary);
  const turn = (1000 * 2 + 10 * 10) / 1e6;
  const sub = (4000 * 0.75 + 20 * 3.75) / 1e6;
  near(summary.turnCosts.a.subagent.estimatedCostUsd, sub);
  near(summary.total.subagent.estimatedCostUsd, sub);
  near(summary.turnCosts.a.cumulativeTotal.estimatedCostUsd, turn + sub);
  near(summary.total.cumulativeTotal.estimatedCostUsd, turn + sub);
  assert.equal(summary.total.cumulativeTotal.pricing.isEstimated, false);
});

test('growth that the listed turns do not explain is paid at the model of that turn, as an estimate', () => {
  // Older turns are in the total but are not listed any more.
  const summary = {
    turnCosts: { z: { turn: section('Gemini 4 Neon (High)', { input: 1000 }), cumulativeTotal: section('Gemini 4 Neon (High)', { input: 51000, cache: 2000 }) } },
    total: { cumulativeTotal: section('Gemini 4 Neon (High)', { input: 51000, cache: 2000 }) },
  };
  costRepricerFactory(TABLE)(summary);
  const total = summary.total.cumulativeTotal;
  near(total.estimatedCostUsd, (51000 * 3 + 2000 * 0.15) / 1e6);
  assert.equal(total.pricing.isEstimated, true);
  assert.equal(summary.turnCosts.z.turn.pricing.isEstimated, false);
});

test('a summary is filled in once, and anything else comes back as it is', () => {
  const reprice = costRepricerFactory(TABLE);
  const summary = measuredSummary();
  reprice(summary);
  const once = structuredClone(summary);
  reprice(summary);
  assert.deepEqual(summary, once);

  for (const odd of [undefined, null, 5, 'text', {}, { turnCosts: null }, { turnCosts: { a: null, b: 7, c: {} }, total: {} }]) {
    assert.equal(reprice(odd), odd);
  }
  // A total without any listed turn is paid at its own model.
  const alone = { total: { cumulativeTotal: section('Gemini 4 Neon (Low)', { input: 1e6 }) } };
  reprice(alone);
  near(alone.total.cumulativeTotal.estimatedCostUsd, 3);
  // Every number the page formats with toFixed stays a number.
  const broken = { turnCosts: { a: { turn: { ...section('Gemini 4 Neon (Low)'), input: { tokens: 'many' } }, cumulativeTotal: section('Gemini 4 Neon (Low)') } } };
  reprice(broken);
  assert.equal(broken.turnCosts.a.turn.input.estimatedCostUsd, 0);
  assert.equal(broken.turnCosts.a.turn.estimatedCostUsd, 0);
  // A frozen summary cannot be filled in; it must not throw.
  const frozen = measuredSummary();
  const freeze = (value) => {
    if (value && typeof value === 'object') Object.values(Object.freeze(value)).forEach(freeze);
    return value;
  };
  const error = console.error;
  const said = [];
  console.error = (...args) => said.push(args);
  try {
    assert.equal(costRepricerFactory(TABLE)(freeze(frozen)), frozen);
  } finally {
    console.error = error;
  }
  assert.equal(said.length, 1);
});

test('a table of prices is nothing but keys and three numbers', () => {
  assert.equal(isPriceTable(TABLE), true);
  for (const bad of [
    null,
    [],
    {},
    { 'Gemini 4': [1, 2, 3] },
    { 'a"b': [1, 2, 3] },
    { a: [1, 2] },
    { a: [1, 2, '3'] },
    { a: [1, 2, -1] },
    { a: [1, 2, Infinity] },
    { a: { 0: 1, 1: 2, 2: 3 } },
  ]) {
    assert.equal(isPriceTable(bad), false, JSON.stringify(bad));
  }
});

/** The place where the summary enters the page state, as in the real script, under other names. */
const COST_PLACE = 'q.costSummary!==void 0&&(r.costSummary=q.costSummary);';
const costScript = () => `function take(q,r){${COST_PLACE}return r}var bindings={cider:void 0,contextWindow:void 0};`;

test('the call that fills in the costs goes around the one place of the summary', () => {
  const source = costScript();
  const result = patchCostSummary(source, TABLE);
  assert.equal(result.ok, true);
  const at = source.indexOf(COST_PLACE);
  assert.equal(result.source.slice(0, at), source.slice(0, at));
  assert.ok(result.source.endsWith(source.slice(at + COST_PLACE.length - 1)));

  const context = run(result.source);
  const summary = measuredSummary();
  const state = context.take({ costSummary: summary }, {});
  assert.equal(state.costSummary, summary);
  near(summary.turnCosts.a.turn.estimatedCostUsd, (16700 * 3 + 24 * 15) / 1e6);
  // An update without a summary leaves the state alone, as before.
  assert.deepEqual({ ...context.take({}, { costSummary: 1 }) }, { costSummary: 1 });

  assert.match(patchCostSummary('var a=1;', TABLE).reason, /found 0 times/);
  // Other names, as after an update of the client. A place that only looks alike does not count.
  const renamed = 'function take($a,b_2){$a.costSummary!==void 0&&(b_2.costSummary=$a.costSummary);return b_2}';
  assert.equal(patchCostSummary(renamed, TABLE).ok, true);
  assert.equal(typeof run(patchCostSummary(renamed, TABLE).source).take({ costSummary: {} }, {}).costSummary, 'object');
  for (const other of [
    'q.costSummary!==void 0&&(r.costSummary=z.costSummary);',
    'q.costSummary!==void 0&&(r.costSummary=q.costSummary2);',
    'q.costSummary!==void 0&&(r.other=q.costSummary);',
    '.costSummary!==void 0&&(r.costSummary=q.costSummary);',
  ]) {
    assert.match(patchCostSummary(`function f(q,r,z){${other}}`, TABLE).reason, /found 0 times/, other);
  }
  assert.match(patchCostSummary(source + source, TABLE).reason, /found 2 times/);
  assert.match(patchCostSummary(source, {}).reason, /no price list/);
  assert.match(patchCostSummary(source, { 'x");alert(1);("': [1, 2, 3] }).reason, /no price list/);
});

test('the place of the costs is found fast in a large script', () => {
  // A pattern that starts with a free name took seconds over the real script (8 MB), and
  // the daemon forwards nothing while it runs.
  const filler = 'var filler=[' + 'aaa.bbb(ccc,ddd)&&eee.fff,'.repeat(300_000) + '0];';
  const large = filler + costScript() + filler;
  const started = process.hrtime.bigint();
  const result = patchCostSummary(large, TABLE);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(result.ok, true);
  assert.ok(ms < 1000, `took ${ms} ms`);
});

test('a script that cannot be changed safely comes back unchanged', () => {
  const missing = 'var a=1;';
  const result = patchMainJs(missing, { prices: TABLE });
  assert.equal(result.ok, false);
  assert.equal(result.source, missing);
  assert.match(result.reason, /found 0 times/);
  assert.deepEqual(Object.keys(result.parts), [PART_COSTS]);
  const broken = `${costScript()}var bad=(;`;
  const parsed = patchMainJs(broken, { prices: TABLE });
  assert.equal(parsed.ok, false);
  assert.match(parsed.reason, /does not parse/);
  assert.equal(parsed.source, broken);
  assert.equal(patchMainJs(undefined).ok, false);
});

// The place on 2.40.0: the page asks once, after the first answer of the language server.
const DRAFT_SCRIPT = 'async function boot(c,d,T,B,V,x){d(await c(T.initPromise)),Ek(T,"enable-input-draft-persistence")&&B.dispatch(h5a(V,x))}';

test('the page keeps drafts without asking for the flag', () => {
  const result = patchDraftCheck(DRAFT_SCRIPT);
  assert.equal(result.ok, true);
  assert.equal(result.source, 'async function boot(c,d,T,B,V,x){d(await c(T.initPromise)),!0&&B.dispatch(h5a(V,x))}');
  // Missing, or more than once: nothing is changed.
  assert.match(patchDraftCheck('var a=1;').reason, /drafts was found 0 times/);
  assert.match(patchDraftCheck(DRAFT_SCRIPT + DRAFT_SCRIPT).reason, /found 2 times/);
  // The name of the flag in another place is not the question.
  assert.match(patchDraftCheck('var a=["x","enable-input-draft-persistence")&&1];').reason, /found 0 times/);
  // Neither is a part of a longer call, nor its opposite.
  assert.match(patchDraftCheck('a().Ek(T,"enable-input-draft-persistence")&&1;').reason, /found 0 times/);
  assert.match(patchDraftCheck('!Ek(T,"enable-input-draft-persistence")&&1;').reason, /found 0 times/);

  const page = patchMainJs(DRAFT_SCRIPT, { drafts: true });
  assert.equal(page.ok, true);
  assert.deepEqual(page.parts, { [PART_DRAFTS]: { ok: true, reason: null } });
  assert.equal(page.source, result.source);
});

test('from 2.43 the page asks for the flag of the drafts with a method', () => {
  const source = DRAFT_SCRIPT.replace('Ek(T,"', 'T.getExperimentEnabled("');
  assert.notEqual(source, DRAFT_SCRIPT);
  assert.equal(patchDraftCheck(source).source, patchDraftCheck(DRAFT_SCRIPT).source);
  assert.equal(patchDraftCheck('x=1,a.b.on("enable-input-draft-persistence")&&1;').source, 'x=1,!0&&1;');
});

// The end of the function that adds a file to the message, as on 2.43.1.
const ATTACH_SCRIPT =
  'async function add(r,a,cP){if(!["image/png","image/jpeg","image/gif","image/svg+xml","image/webp"].includes(r.type.toLowerCase())){' +
  'if(r.size>20971520)throw Error("File size exceeds 20MB limit");a([await cP(r,"application/octet-stream")])}else a(["picture"])}';

test('a video keeps its type when it is added to a message', async () => {
  const result = patchVideoAttachments(ATTACH_SCRIPT);
  assert.equal(result.ok, true, result.reason);
  const { add } = run(result.source);
  const typeOf = async (type, size = 1) => {
    let added;
    await add({ type, size }, ([item]) => (added = item), async (_file, mime) => mime);
    return added;
  };
  assert.equal(await typeOf('video/mp4'), 'video/mp4');
  assert.equal(await typeOf('Video/WebM'), 'video/webm');
  assert.equal(await typeOf('video/quicktime'), 'video/quicktime');
  // Every other file stays as it was, and so do the pictures and the size limit.
  for (const type of ['', 'video/x-msvideo', 'video/mp4x', 'application/x-sqlite3']) assert.equal(await typeOf(type), 'application/octet-stream', type);
  assert.equal(await typeOf('image/png'), 'picture');
  await assert.rejects(typeOf('video/mp4', 20971521), /20MB/);

  // Missing, or more than once: nothing is changed.
  assert.match(patchVideoAttachments('var a=1;').reason, /added files was found 0 times/);
  assert.match(patchVideoAttachments(ATTACH_SCRIPT + ATTACH_SCRIPT).reason, /found 2 times/);
  // The same words without the check for pictures before them, or with one for another file.
  assert.match(patchVideoAttachments('x=cP(r,"application/octet-stream")').reason, /found 0 times/);
  assert.match(patchVideoAttachments(ATTACH_SCRIPT.replace('cP(r,', 'cP(q,')).reason, /found 0 times/);

  const page = patchMainJs(ATTACH_SCRIPT, { videos: true });
  assert.deepEqual(page.parts, { [PART_VIDEOS]: { ok: true, reason: null } });
  assert.equal(page.source, result.source);
});

test('every place is found wherever the script breaks its lines', () => {
  const words = { exact: { Settings: '设置' }, patterns: [] };
  const source =
    fakePageScript() +
    'function cost(a,b){a.costSummary!==void 0&&(b.costSummary=a.costSummary)}' +
    'function menu(a){return window.electronNative?.showContextMenu?.(a)}' +
    'class Sender{constructor(){this.bridge=window.nativeNotifications}go(a){this.bridge.send(a)}}';
  const options = { prices: TABLE, drafts: true, videos: true, l10n: words, settings: { api: '/x/', version: '1' } };
  const marks = ['{screen:"AGY Plus"}', '==="AGY Plus"?"block"', 'case "AGY Plus":return', '__agyPlusCost||', '!0&&B.dispatch', 'cP(r,/^video', 'wrapContextMenu?.(', 'wrapNotificationSend?.('];
  const count = (text) => marks.map((mark) => text.replaceAll('\n', '').split(mark).length);
  const plain = patchMainJs(source, options);
  assert.equal(plain.ok, true, plain.reason);
  // A break behind every token after which a build can break a line.
  const broken = patchMainJs(source.replace(/[,;:?(){}[\]=&|]+/g, '$&\n'), options);
  assert.equal(broken.ok, true, broken.reason);
  assert.deepEqual(count(broken.source), count(plain.source));
});

test('the changes do not depend on each other', () => {
  const words = { exact: { Settings: '设置' }, patterns: [] };
  const all = patchMainJs(costScript(), { prices: TABLE, l10n: words });
  assert.equal(all.ok, true);
  assert.deepEqual(all.parts, { [PART_COSTS]: { ok: true, reason: null }, [PART_L10N]: { ok: true, reason: null } });
  assert.equal(typeof run(all.source).take({ costSummary: {} }, {}).costSummary, 'object');

  // The place of one is missing: the other is still made, and the answer says which one failed.
  const noCosts = patchMainJs('var a=1;', { prices: TABLE, l10n: words });
  assert.equal(noCosts.ok, false);
  assert.match(noCosts.parts[PART_COSTS].reason, /found 0 times/);
  assert.equal(noCosts.parts[PART_L10N].ok, true);
  assert.ok(noCosts.source.includes('__agyPlusL10n'));

  // Nothing asked for: nothing changes.
  assert.deepEqual(patchMainJs(costScript()), { ok: true, source: costScript(), parts: {} });
});

