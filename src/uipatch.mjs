// Pure functions that change Antigravity's own page script (main.js) as it is served.
//
// One change fills in the cost column of the cost summary. The client gets that summary
// from its language server, and on 2.35.1 the language server has no price list: every
// price is 0. One call is put around the single place where the summary enters the page
// state. It computes the costs from a price list that agy-plus provides.
//
// A second change adds a translator to the end of the script (see l10n.mjs). It shows the
// text of the page in Chinese.
//
// A third change adds the page of agy-plus to the settings of the client (see
// settingspage.mjs).
//
// A fourth change lets the page keep unsent drafts from its start. Since 2.40 the page asks
// once, right when it starts, whether the flag for that is on. At that moment the language
// server often has not fetched the flags yet, so after a start of the client nothing was kept.
//
// A fifth change lets a video that is added to a message go to the model with it. The page
// marks every file without a way of its own as unknown data, videos too, and the language
// server leaves unknown data out of the message.
//
// The changes do not depend on each other. Nothing else in the script changes. When the
// place for a change cannot be found, that change is left out.

import vm from 'node:vm';
import { patchL10n } from './l10n.mjs';
import { IDENT, joinLines, positions } from './scripttext.mjs';
import { patchSettingsPage } from './settingspage.mjs';

/**
 * The function that fills in the costs of a cost summary. It runs inside Antigravity's page,
 * so it is plain JavaScript without imports.
 *
 * `table` is { modelKey: [input, output, cacheRead] } in US dollars per million tokens.
 *
 * A section is filled in only when the client left it empty: its cost is 0 and none of its
 * three prices is set. A section of a model that the table does not have stays as it is, so
 * the client keeps showing "$0.0000" and "No rate card for this model" for it.
 *
 * Only numbers are written, and only into objects that are already there.
 */
export function costRepricerFactory(table) {
  const rows = table && typeof table === 'object' ? table : {};
  const done = new WeakSet();
  const PRICE_FIELDS = ['inputPricePerMillionTokens', 'outputPricePerMillionTokens', 'cacheReadPricePerMillionTokens'];
  // Each category of a section, and which price it is paid at (0 input, 1 output, 2 cache read).
  // Input does not include the tokens read from the cache. Output includes thinking and response.
  const CATEGORIES = [
    ['input', 0],
    ['cacheRead', 2],
    ['output', 1],
    ['thinking', 1],
    ['response', 1],
  ];

  /** A token count or a price as a number that is safe to calculate with. Token counts are BigInt. */
  const count = (value) => {
    let n = 0;
    try {
      n = Number(value ?? 0);
    } catch {
      n = 0;
    }
    return Number.isFinite(n) && n > 0 ? n : 0;
  };

  /**
   * One spelling for a model, whatever the source calls it:
   * "Gemini 4 Neon (XHigh)", "gemini-4-neon", "MODEL_GOOGLE_GEMINI_4_NEON" and
   * "claude-opus-5-5@default" style names all lose their decoration here.
   */
  const keyOf = (name) => {
    if (typeof name !== 'string' || name.length > 200) return '';
    let text = name.trim().toLowerCase();
    text = text.replace(/^.*\//, '').replace(/@.*$/, '');
    for (;;) {
      const shorter = text.replace(/\s*\([^()]*\)\s*$/, '');
      if (shorter === text) break;
      text = shorter;
    }
    text = text.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return text.replace(/^model-(?:google-)?/, '').replace(/-maas$/, '');
  };

  const hasOwnPrices = (pricing) => PRICE_FIELDS.some((field) => count(pricing?.[field]) > 0);
  /** The client left this section without a cost and without prices. */
  const isEmpty = (section) =>
    Boolean(section) && typeof section === 'object' && count(section.estimatedCostUsd) === 0 && !hasOwnPrices(section.pricing);

  /** The three prices for the model of a section, or null when the table does not have the model. */
  const rateOf = (section) => {
    const pricing = section?.pricing;
    if (!pricing || typeof pricing !== 'object' || hasOwnPrices(pricing)) return null;
    const key = keyOf(pricing.modelName);
    const row = key && Object.prototype.hasOwnProperty.call(rows, key) ? rows[key] : null;
    if (!Array.isArray(row) || row.length !== 3) return null;
    return row.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0) ? row : null;
  };

  const tokensOf = (section) => CATEGORIES.map(([name]) => count(section?.[name]?.tokens));
  const usd = (n) => (Number.isFinite(n) && n > 0 ? n : 0);
  const sameMain = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

  /** Write the cost of every category, and the total: input + cache read + output. */
  function writeCosts(section, costs) {
    CATEGORIES.forEach(([name], i) => {
      const category = section[name];
      if (category && typeof category === 'object') category.estimatedCostUsd = usd(costs[i]);
    });
    const output = section.output ? costs[2] : costs[3] + costs[4];
    section.estimatedCostUsd = usd(costs[0] + costs[1] + output);
  }

  function writePrices(section, rate, estimated) {
    const pricing = section.pricing;
    if (!rate || !pricing || typeof pricing !== 'object') return;
    pricing.inputPricePerMillionTokens = rate[0];
    pricing.outputPricePerMillionTokens = rate[1];
    pricing.cacheReadPricePerMillionTokens = rate[2];
    pricing.isEstimated = Boolean(estimated);
  }

  const costsAt = (tokens, rate) => CATEGORIES.map(([, price], i) => (tokens[i] * rate[price]) / 1e6);

  /** Fill one section from its own token counts. Returns its costs, or null when it was left alone. */
  function fill(section) {
    if (!isEmpty(section)) return null;
    const rate = rateOf(section);
    if (!rate) return null;
    const costs = costsAt(tokensOf(section), rate);
    writeCosts(section, costs);
    writePrices(section, rate, false);
    return costs;
  }

  /**
   * The costs of one section for a sum: filled in here, or the ones the client has put there
   * itself (it may know the price of one model and not of another). Null when it has neither.
   */
  function costsOf(section) {
    if (!section || typeof section !== 'object') return null;
    return isEmpty(section) ? fill(section) : CATEGORIES.map(([name]) => count(section[name]?.estimatedCostUsd));
  }

  function reprice(summary) {
    if (!summary || typeof summary !== 'object' || done.has(summary)) return summary;
    done.add(summary);

    // One entry for each execution: the cost of that turn, of its subagents, and the total of
    // the conversation up to that point.
    const steps = [];
    const turnCosts = summary.turnCosts && typeof summary.turnCosts === 'object' ? summary.turnCosts : {};
    for (const id of Object.keys(turnCosts)) {
      const entry = turnCosts[id];
      if (!entry || typeof entry !== 'object') continue;
      const total = entry.cumulativeTotal;
      const step = {
        total,
        open: isEmpty(total),
        ownRate: rateOf(total),
        totalTokens: tokensOf(total),
        rate: rateOf(entry.turn),
        turnTokens: tokensOf(entry.turn),
        subTokens: tokensOf(entry.subagent),
      };
      step.turnCosts = costsOf(entry.turn);
      step.subCosts = costsOf(entry.subagent);
      steps.push(step);
    }

    // A conversation can change its model, and a running total carries one model only. So a
    // running total is the sum of the steps before it, each at the prices of its own model.
    // The map has no order; the totals grow, so their size gives the order. A turn without
    // tokens has the total of the turn before it: the turn that brought the tokens goes first.
    const size = (tokens) => tokens[0] + tokens[1] + tokens[2];
    steps.sort((a, b) => size(a.totalTokens) - size(b.totalTokens) || size(b.turnTokens) - size(a.turnTokens));
    let before = [0, 0, 0, 0, 0];
    const sum = [0, 0, 0, 0, 0];
    let estimated = false;
    const add = (costs) => costs.forEach((cost, i) => (sum[i] += cost));
    for (const step of steps) {
      if (!step.total || typeof step.total !== 'object') continue;
      const grown = step.totalTokens.map((n, i) => Math.max(0, n - before[i]));
      const both = step.turnTokens.map((n, i) => n + step.subTokens[i]);
      if (step.turnCosts && sameMain(grown, step.turnTokens)) {
        add(step.turnCosts);
      } else if (step.turnCosts && sameMain(grown, both)) {
        // The subagents of a model without a price add nothing, as in their own row.
        add(step.turnCosts);
        if (step.subCosts) add(step.subCosts);
      } else if (step.rate) {
        // The growth is not this turn alone (subagents of another model, or older turns that
        // are no longer listed). It is paid at the prices of the model of this turn.
        add(costsAt(grown, step.rate));
        estimated = true;
      }
      before = step.totalTokens;
      if (step.open) {
        writeCosts(step.total, sum);
        writePrices(step.total, step.ownRate, estimated);
      }
    }

    // Each subagent has a model of its own. Measured on 2.35.1: the turns above do not hold
    // the subagents; they come in this list, in a sum without a model, and in the grand total.
    const subagents = summary.subagentCosts && typeof summary.subagentCosts === 'object' ? summary.subagentCosts : {};
    const listedTokens = [0, 0, 0, 0, 0];
    const listedCosts = [0, 0, 0, 0, 0];
    for (const id of Object.keys(subagents)) {
      tokensOf(subagents[id]).forEach((n, i) => (listedTokens[i] += n));
      const costs = costsOf(subagents[id]);
      if (costs) costs.forEach((cost, i) => (listedCosts[i] += cost));
    }

    const total = summary.total;
    if (total && typeof total === 'object') {
      // All subagents together: the sum of the list, when the list explains its tokens.
      const all = total.subagent;
      const allTokens = tokensOf(all);
      let allCosts = costsOf(all);
      if (!allCosts && isEmpty(all) && size(allTokens) > 0 && sameMain(allTokens, listedTokens)) {
        writeCosts(all, listedCosts);
        allCosts = listedCosts;
      }

      // All turns of the main agent together.
      const main = total.turn;
      if (isEmpty(main)) {
        if (steps.length > 0 && sameMain(tokensOf(main), before)) {
          writeCosts(main, sum);
          writePrices(main, rateOf(main), estimated);
        } else {
          fill(main);
        }
      }

      // Everything: the turns of the main agent and the subagents.
      const grand = total.cumulativeTotal;
      if (isEmpty(grand)) {
        const rate = rateOf(grand);
        const tokens = tokensOf(grand);
        if (steps.length === 0 && size(allTokens) === 0) {
          fill(grand);
        } else {
          const withSubagents = before.map((n, i) => n + allTokens[i]);
          if (sameMain(tokens, before)) {
            // The running totals already hold everything.
          } else if (sameMain(tokens, withSubagents)) {
            if (allCosts) add(allCosts);
          } else if (rate) {
            add(costsAt(tokens.map((n, i) => Math.max(0, n - before[i])), rate));
            estimated = true;
          }
          writeCosts(grand, sum);
          writePrices(grand, rate, estimated);
        }
      }
    }
    return summary;
  }

  // A mistake here must never keep the summary from reaching the page.
  function safeReprice(summary) {
    try {
      return reprice(summary);
    } catch (error) {
      try {
        console.error('[agy-plus] the costs were not filled in:', error);
      } catch {
        // nothing else to do
      }
      return summary;
    }
  }
  safeReprice.keyOf = keyOf;
  return safeReprice;
}

/** One spelling for a model name. The same function runs in the page and in the daemon. */
export const modelKey = costRepricerFactory({}).keyOf;

/** The fixed words in the middle of the place where the summary enters the page state. */
const COST_MARKER = '.costSummary!==void 0&&(';

/**
 * Every place of the form `X.costSummary!==void 0&&(Y.costSummary=X.costSummary)`.
 * The fixed words are searched for first, and the two names are read next to them: a
 * pattern that starts with a free name takes seconds over a script of this size.
 */
function costPlaces(source) {
  const places = [];
  const nameBefore = new RegExp(`(${IDENT})$`);
  const tail = new RegExp(`^(${IDENT})\\.costSummary=(${IDENT})\\.costSummary\\)`);
  for (const at of positions(source, COST_MARKER)) {
    const from = nameBefore.exec(source.slice(Math.max(0, at - 60), at));
    const rest = tail.exec(source.slice(at + COST_MARKER.length, at + COST_MARKER.length + 200));
    if (!from || !rest || rest[2] !== from[1]) continue;
    const start = at - from[1].length;
    places.push({ start, end: at + COST_MARKER.length + rest[0].length, from: from[1], to: rest[1] });
  }
  return places;
}

/** Is `table` { modelKey: [input, output, cacheRead] } and nothing else? It is written into the script. */
export function isPriceTable(table) {
  if (!table || typeof table !== 'object' || Array.isArray(table)) return false;
  const entries = Object.entries(table);
  if (entries.length === 0 || entries.length > 5000) return false;
  return entries.every(
    ([key, row]) =>
      /^[a-z0-9][a-z0-9-]{0,99}$/.test(key) &&
      Array.isArray(row) &&
      row.length === 3 &&
      row.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1e6)
  );
}

/**
 * Put the call that fills in the costs around the place where the summary enters the page state.
 * @returns {{ ok: true, source: string } | { ok: false, reason: string }}
 */
export function patchCostSummary(source, table) {
  if (!isPriceTable(table)) return { ok: false, reason: 'there is no price list yet' };
  const joined = joinLines(source);
  const places = costPlaces(joined.text);
  if (places.length !== 1) return { ok: false, reason: `the place for the costs was found ${places.length} times, not once` };
  const { start, end, from, to } = places[0];
  // The function is made once for each page load. A failure while it is made leaves the summary as it is.
  const call =
    '(globalThis.__agyPlusCost||(globalThis.__agyPlusCost=(()=>{try{return(' +
    costRepricerFactory.toString() +
    `)(${JSON.stringify(table)})}catch(e){try{console.error("[agy-plus]",e)}catch(_){}return a=>a}})()))`;
  const replacement = `${from}.costSummary!==void 0&&(${to}.costSummary=${call}(${from}.costSummary))`;
  return { ok: true, source: joined.change([{ start, end, text: replacement }]) };
}

/**
 * The fixed words of the one place where the page asks whether to keep drafts: `F(S,"…")&&`
 * up to 2.42, `S.getExperimentEnabled("…")&&` from 2.43.
 */
const DRAFT_MARKER = '"enable-input-draft-persistence")&&';

/**
 * Keep drafts without asking: the whole question becomes `!0`.
 * @returns {{ ok: true, source: string } | { ok: false, reason: string }}
 */
export function patchDraftCheck(source) {
  // The call from its first name on. Only a part of it (`a().F(S,`) or its opposite (`!F(S,`)
  // must not be replaced.
  const call = new RegExp(`(?<![\\w$.!])${IDENT}(?:\\.${IDENT})*\\((?:${IDENT},)?$`);
  const joined = joinLines(source);
  const places = [];
  for (const at of positions(joined.text, DRAFT_MARKER)) {
    const found = call.exec(joined.text.slice(Math.max(0, at - 120), at));
    // The "&&" after the question stays.
    if (found) places.push({ start: at - found[0].length, end: at + DRAFT_MARKER.length - 2 });
  }
  if (places.length !== 1) return { ok: false, reason: `the place for the drafts was found ${places.length} times, not once` };
  const { start, end } = places[0];
  return { ok: true, source: joined.change([{ start, end, text: '!0' }]) };
}

/** The one place where the page marks an added file as unknown data: `F(file,"…")`. */
const UNKNOWN_FILE_MARKER = ',"application/octet-stream")';
/** The page does this only after it has ruled out the pictures it can show. */
const PICTURES_RULED_OUT = '"image/svg+xml","image/webp"].includes(';

/**
 * Let videos keep their own type when they are added to a message. The size limit of the page
 * for other files (20 MB) stays. The page has a way for videos too, which is closed in the
 * released client: it is not used, because it drops a video without a word when the page
 * cannot play it, and records very short ones again without their sound.
 * @returns {{ ok: true, source: string } | { ok: false, reason: string }}
 */
export function patchVideoAttachments(source) {
  const call = new RegExp(`(?<![\\w$.])${IDENT}\\((${IDENT})$`);
  const joined = joinLines(source);
  const places = [];
  for (const at of positions(joined.text, UNKNOWN_FILE_MARKER)) {
    const found = call.exec(joined.text.slice(Math.max(0, at - 120), at));
    if (!found || !joined.text.slice(Math.max(0, at - 1200), at).includes(`${PICTURES_RULED_OUT}${found[1]}.type`)) continue;
    // Only the text between the comma and the bracket is replaced.
    places.push({ start: at + 1, end: at + UNKNOWN_FILE_MARKER.length - 1, file: found[1] });
  }
  if (places.length !== 1) return { ok: false, reason: `the place for added files was found ${places.length} times, not once` };
  const { start, end, file } = places[0];
  const text = `/^video\\/(?:mp4|webm|quicktime)$/i.test(${file}.type)?${file}.type.toLowerCase():"application/octet-stream"`;
  return { ok: true, source: joined.change([{ start, end, text }]) };
}

/** The names of the changes, as the catalog spells them in "uiPatch". */
export const PART_COSTS = 'costPrices';
export const PART_DRAFTS = 'inputDrafts';
export const PART_L10N = 'l10n';
export const PART_VIDEOS = 'videoAttachments';
/** The page of agy-plus in the settings. It belongs to no entry of the catalog. */
export const PART_SETTINGS = 'settingsPage';

/**
 * Change the page script.
 * @param {string} source
 * @param {object} [options]
 * @param {object|null} [options.prices=null] Fill in the costs from this price table.
 * @param {boolean} [options.drafts=false]    Keep unsent drafts from the start of the page.
 * @param {boolean} [options.videos=false]    Send videos that are added to a message as videos.
 * @param {object|null} [options.l10n=null]   Show the page in Chinese with this word list.
 * @param {{ api: string, version?: string|null }|null} [options.settings=null] Add the page of agy-plus to the settings.
 * @param {boolean} [options.check=true]     Parse the result before it is returned.
 * @returns {{ ok: boolean, source: string, reason?: string, parts: object }}
 *          `ok` is true when every change that was asked for was made. `parts` says for each
 *          of them { ok, reason }. One change that cannot be made does not stop the others.
 *          `source` holds the changes that were made; it is the unchanged input when there are none.
 */
export function patchMainJs(source, { check = true, prices = null, drafts = false, videos = false, l10n = null, settings = null } = {}) {
  if (typeof source !== 'string') return { ok: false, source, reason: 'not a script', parts: {} };
  const steps = [];
  if (settings) steps.push([PART_SETTINGS, (text) => patchSettingsPage(text, settings)]);
  if (prices) steps.push([PART_COSTS, (text) => patchCostSummary(text, prices)]);
  if (drafts) steps.push([PART_DRAFTS, (text) => patchDraftCheck(text)]);
  if (videos) steps.push([PART_VIDEOS, (text) => patchVideoAttachments(text)]);
  // The translator goes to the end, so it comes last.
  if (l10n) steps.push([PART_L10N, (text) => patchL10n(text, l10n)]);

  // Parse only. A script that does not parse would leave the window blank.
  const parseError = (text) => {
    try {
      new vm.Script(text, { filename: 'main.js' });
      return null;
    } catch (err) {
      return `the changed script does not parse: ${err?.message || err}`;
    }
  };
  const apply = (checkEach) => {
    const parts = {};
    let patched = source;
    for (const [part, change] of steps) {
      const result = change(patched);
      const reason = result.ok ? (checkEach ? parseError(result.source) : null) : result.reason;
      parts[part] = reason ? { ok: false, reason } : { ok: true, reason: null };
      if (reason) continue;
      patched = result.source;
    }
    return { parts, patched };
  };

  // The script is large, so it is parsed once with every change in it. Only when that fails
  // is each change parsed by itself, to keep the ones that are good.
  let done = apply(false);
  if (check && done.patched !== source && parseError(done.patched)) done = apply(true);
  const failed = Object.values(done.parts).filter((part) => !part.ok);
  const out = { ok: failed.length === 0, source: done.patched, parts: done.parts };
  if (failed.length > 0) out.reason = failed.map((part) => part.reason).join('; ');
  return out;
}
