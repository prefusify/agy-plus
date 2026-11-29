// The Chinese interface of Antigravity's page.
//
// The page script of the client has no languages: every English text is written directly in
// its code. So the translation is made in the page, after the page has drawn its text. A
// translator is added to the end of the page script. It watches the page and replaces a text
// that the word list knows with its Chinese form. The code of the client is not changed,
// except the two calls that hand texts to Electron outside the page: the native context menu
// and the system notification (see `patchIpcCalls`). There the texts are looked up before the
// call, and nothing else is changed; a menu item is still known by its id. So a mistake in
// the word list can only show a wrong text; it cannot break a function.
//
// What is translated: a whole text node, a contiguous run of text nodes, an inline-slot
// sentence (modifying only existing text nodes in place — never adding, removing, or moving
// DOM nodes), a whole visible attribute value, a label of a native context menu, or the
// title or body of a system notification, when the word list has it. Nothing is translated
// in part.
//
// What is never translated: the text of the conversation (messages of the user and of the
// model, also the agent's question in a notification), code (including Shiki code/diff
// views), terminals, editors, PDF text layers, and input field values. The translator knows
// these places by the marks that the client itself puts on them (see `kindOf` below).

import fs from 'node:fs';
import crypto from 'node:crypto';

/** The attributes whose value the user can see or hear. */
export const L10N_ATTRIBUTES = Object.freeze([
  'title',
  'placeholder',
  'aria-label',
  'aria-description',
  'aria-placeholder',
  'aria-valuetext',
  'aria-roledescription',
  'alt',
  'data-tooltip',
  'data-slot-out',
]);

/**
 * The translator. It runs inside Antigravity's page, so it is plain JavaScript without
 * imports, and it writes text only with nodeValue and setAttribute.
 *
 * `data` is { exact: { english: chinese }, patterns: [[regexSource, replacement], ...], inline?: { template: chinese } }.
 * `keep` is { attribute: [values] }: the values that stay as the client wrote them (see `comparedValues`).
 * @returns {{ start(doc): void, stop(): void, lookup(text): string|null, modeOf(el): number,
 *   translateMenu(items): Array, translateNotification(options): object,
 *   wrapContextMenu(bridge): Function|undefined, wrapNotificationSend(bridge): Function|undefined }}
 */
export function l10nFactory(data, attrs, keep) {
  const exact = data && data.exact && typeof data.exact === 'object' ? data.exact : {};
  const inline = data && data.inline && typeof data.inline === 'object' && !Array.isArray(data.inline) ? data.inline : null;
  const own = Object.prototype.hasOwnProperty;
  const ATTRS =
    Array.isArray(attrs) && attrs.length > 0
      ? attrs
      : ['title', 'placeholder', 'aria-label', 'aria-description', 'aria-placeholder', 'aria-valuetext', 'aria-roledescription', 'alt', 'data-tooltip', 'data-slot-out'];
  const KEEP = keep && typeof keep === 'object' ? keep : {};
  const MAX_CHARS = 1000;
  const MAX_CACHE = 5000;

  // ---- punctuation normalization --------------------------------------------------------

  /** Normalize typographic quotes and ellipsis to ASCII equivalents without changing letter case. */
  function normPunct(text) {
    return text
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/\u2026/g, '...');
  }

  /** Normalize literal typographic quotes and ellipsis in a pattern source (outside character classes). */
  function normPatternSource(source) {
    if (!/[\u2018\u2019\u201C\u201D\u2026]/.test(source)) return source;
    let out = '';
    let inClass = false;
    for (let i = 0; i < source.length; i++) {
      const ch = source[i];
      if (ch === '\\') {
        out += ch + (source[i + 1] || '');
        i += 1;
      } else if (inClass) {
        if (ch === ']') inClass = false;
        out += ch;
      } else if (ch === '[') {
        inClass = true;
        out += ch;
      } else if (ch === '\u2018' || ch === '\u2019') {
        out += "'";
      } else if (ch === '\u201C' || ch === '\u201D') {
        out += '"';
      } else if (ch === '\u2026') {
        out += '\\.\\.\\.';
      } else {
        out += ch;
      }
    }
    return out;
  }

  const filled = (value) => typeof value === 'string' && value !== '';

  /** The entries of a table whose key has typographic marks, under the key with plain ones (where that key is free). */
  function plainKeys(table) {
    const out = Object.create(null);
    for (const key of Object.keys(table)) {
      const nk = normPunct(key);
      if (filled(table[key]) && nk !== key && !own.call(table, nk) && !(nk in out)) out[nk] = table[key];
    }
    return out;
  }
  const exactNorm = plainKeys(exact);
  const inlineNorm = plainKeys(inline || {});
  const hasInline = inline !== null && Object.keys(inline).some((key) => filled(inline[key]));

  /** The entry of a table for a key, as it is or with plain marks; null when there is none. */
  function entryOf(table, norm, key) {
    const nKey = normPunct(key);
    const out = own.call(table, key) ? table[key] : own.call(table, nKey) ? table[nKey] : norm[nKey];
    return filled(out) ? out : null;
  }

  // ---- the word list --------------------------------------------------------------------

  /**
   * The longest run of fixed letters and spaces that every match of a pattern must contain.
   * It is read from the top level of the pattern only, and never from a place that can
   * repeat or be left out. A text without it cannot match, and that is quick to see.
   */
  function fixedPart(source) {
    let best = '';
    let run = '';
    let depth = 0;
    let inClass = false;
    const end = () => {
      if (run.length > best.length) best = run;
      run = '';
    };
    for (let i = 0; i < source.length; i++) {
      const ch = source[i];
      if (ch === '\\') {
        i += 1;
        end();
      } else if (inClass) {
        if (ch === ']') inClass = false;
      } else if (ch === '[') {
        inClass = true;
        end();
      } else if (ch === '(') {
        depth += 1;
        end();
      } else if (ch === ')') {
        depth -= 1;
        end();
      } else if (ch === '{') {
        // A count such as {2,3}: nothing of it is text.
        const close = source.indexOf('}', i);
        if (close !== -1) i = close;
        end();
      } else if (ch === '|' && depth === 0) {
        // A choice at the top level: no part is in every match.
        return '';
      } else if (depth > 0 || !/[A-Za-z ]/.test(ch)) {
        end();
      } else if (/[?*+{]/.test(source[i + 1] || '')) {
        // This letter can repeat or be left out.
        end();
      } else {
        run += ch;
      }
    }
    end();
    return best;
  }

  /**
   * The fixed characters of a pattern outside its groups. More of them make a pattern more
   * particular: "^Error restarting (.+?): (.+?)$" has more than "^Error (.+?)$".
   * Required \s / \s+ counts as a space in both `text` (weight) and `wordsText` (word count);
   * optional \s* / \s? separates words in `wordsText` without inflating weight; single-char
   * optional literals (such as the `s` in `items?`) do not inflate weight.
   */
  function fixedText(source) {
    let text = '';
    let wordsText = '';
    let depth = 0;
    let inClass = false;
    for (let i = 0; i < source.length; i++) {
      const ch = source[i];
      if (ch === '\\') {
        const next = source[i + 1] || '';
        const quant = source[i + 2] || '';
        const optional = quant === '?' || quant === '*';
        i += 1;
        if (depth === 0 && !inClass) {
          if (next === 's') {
            wordsText += ' ';
            if (!optional) text += ' ';
          } else if (!/[0-9A-Za-z]/.test(next)) {
            if (!optional) text += next;
            wordsText += next;
          }
        }
      } else if (inClass) {
        if (ch === ']') inClass = false;
      } else if (ch === '[') {
        inClass = true;
        if (depth === 0) wordsText += ' ';
      } else if (ch === '(') {
        depth += 1;
        if (depth === 1) wordsText += ' ';
      } else if (ch === ')') {
        depth -= 1;
      } else if (ch === '{') {
        const close = source.indexOf('}', i);
        if (close !== -1) i = close;
      } else if (depth === 0 && !'^$.*+?|'.includes(ch)) {
        const quant = source[i + 1] || '';
        const optional = quant === '?' || quant === '*';
        if (!optional) text += ch;
        wordsText += ch;
      }
    }
    return { text, wordsText };
  }

  /** Number of unconstrained wildcard groups like (.+), (.+?), (.*), (.*?). */
  function wildcardCount(source) {
    return (source.match(/\((?:\?:)?\.[+*]\??\)/g) || []).length;
  }

  /**
   * Four or more plain English words, or three+ English words inside a 4+-token phrase
   * (e.g. "all 5 remaining items"): a sentence, not a name or a number.
   */
  function isProse(part) {
    if (typeof part !== 'string') return false;
    const words = (part.match(/(?:^|\s)[A-Za-z]+(?=[\s,.;:!?]|$)/g) || []).length;
    if (words >= 4) return true;
    return words >= 3 && part.trim().split(/\s+/).length >= 4;
  }

  // A pattern that starts with a fixed letter is tried only for a text that starts with the
  // same letter. The rest is tried for every text that holds the fixed part of the pattern.
  // The more particular patterns are tried first (more fixed chars, then fewer unconstrained
  // wildcards), so that a general one cannot hide them.
  const byFirstLetter = Object.create(null);
  const forAnyText = [];
  let index = 0;
  for (const row of Array.isArray(data && data.patterns) ? data.patterns : []) {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || typeof row[1] !== 'string') continue;
    const src = normPatternSource(row[0]);
    let re;
    try {
      re = new RegExp(src);
    } catch {
      continue;
    }
    const ft = fixedText(src);
    // A pattern with only one fixed word, such as "^Turn (.+?)$", would turn the first word of
    // any sentence into Chinese and leave the rest in English. It is used only for short parts,
    // except explicit structured UI patterns (colon prefixes, quoted captures, strong separators
    // like " — " / " · " / "- ", parenthesized status suffixes/wrappers, and numeric counters).
    const wordCount = (ft.wordsText.match(/[A-Za-z]{2,}/g) || []).length;
    const structured =
      /^\^[A-Za-z][A-Za-z-]*:(?: |\\s)/.test(src) ||
      /"\((?:\?:)?\.[+*]\??\)"/.test(src) ||
      / (?:—|·) /.test(src) ||
      /^\^[A-Za-z][A-Za-z-]* - /.test(src) ||
      /\\\([A-Za-z][A-Za-z-]*\\\)\$$/.test(src) ||
      /^\^[A-Za-z][A-Za-z-]* \\\(.+\\\)\$$/.test(src) ||
      /[:,](?: |\\s)\((?:\\d|\[\\d|\[0-9)/.test(src) ||
      /:\(\\d/.test(src);
    const loose = wordCount <= 1 && !structured;
    const item = {
      re,
      source: row[0],
      to: row[1],
      fixed: fixedPart(src),
      weight: ft.text.length,
      wildcards: wildcardCount(src),
      loose,
      index: index++,
    };
    const first = /^\^([A-Za-z])(?![?*+{])/.exec(src);
    if (first) (byFirstLetter[first[1]] || (byFirstLetter[first[1]] = [])).push(item);
    else forAnyText.push(item);
  }
  const moreParticular = (a, b) => b.weight - a.weight || a.wildcards - b.wildcards || a.index - b.index;
  forAnyText.sort(moreParticular);
  const forLetter = Object.create(null);
  for (const letter of Object.keys(byFirstLetter)) forLetter[letter] = byFirstLetter[letter].concat(forAnyText).sort(moreParticular);

  /**
   * The Chinese form of a text, or null. `raw` is the text as the page has it, without outer
   * spaces; `key` is the same with every run of spaces made one space.
   */
  function translate(key, raw) {
    const found = entryOf(exact, exactNorm, key);
    if (found !== null) return found;
    const nKey = normPunct(key);
    for (const item of forLetter[nKey[0]] || forAnyText) {
      if (item.fixed !== '' && nKey.indexOf(item.fixed) === -1) continue;
      let match = item.re.exec(nKey);
      if (!match || (item.loose && match.slice(1).some(isProse))) continue;
      // What a pattern takes out of the text (a command, a name) goes into the Chinese text as
      // the page has it, with its own spaces, line ends and quotes - when the text as it is
      // gives the same parts. Which pattern is used never depends on it.
      if (raw !== nKey) {
        const asIs = (item.raw || (item.raw = new RegExp(item.source, 's'))).exec(raw);
        const same = (part, i) => i === 0 || (part === undefined ? match[i] === undefined : normPunct(part.replace(/\s+/g, ' ')) === match[i]);
        if (asIs && asIs.every(same)) match = asIs;
      }
      // Every pattern matches the whole text, and a replacement holds only $1 to $9.
      return item.to.replace(/\$([1-9])/g, (_, n) => match[Number(n)] ?? '');
    }
    return null;
  }

  const cache = new Map();
  /** The Chinese form of `text`, with the spaces it had around it. null when the word list does not have it. */
  function lookup(text) {
    if (typeof text !== 'string' || text.length < 2 || text.length > MAX_CHARS) return null;
    // Without a Latin letter there is nothing to translate. This is also true for our own Chinese text.
    if (!/[A-Za-z]/.test(text)) return null;
    const raw = text.trim();
    const key = raw.replace(/\s+/g, ' ');
    if (key.length < 2) return null;
    let out = cache.get(raw);
    if (out === undefined) {
      out = translate(key, raw);
      if (cache.size >= MAX_CACHE) {
        let drop = MAX_CACHE >> 1;
        for (const k of cache.keys()) {
          cache.delete(k);
          if (--drop <= 0) break;
        }
      }
      cache.set(raw, out);
    }
    if (out === null || out === key) return null;
    return /^\s*/.exec(text)[0] + out + /\s*$/.exec(text)[0];
  }

  // ---- which places are translated --------------------------------------------------------

  const CLOSED = 0; // Nothing on or below this element is translated.
  const CONTENT = 1; // Text of the user or of the model. Below it, only controls are translated.
  const OPEN = 2; // No rule of its own.
  const CONTROL = 3; // A button, menu item, tab, switch, tooltip, or known UI chrome inside CONTENT.
  const CLOSED_CHILDREN = 4; // Textarea or contenteditable host: own attributes translate if parent is OPEN; children are CLOSED.
  const CONTENT_OWN_ATTRS = 5; // Own visible attributes translate unless inside CLOSED; text & children are CONTENT.

  const CLOSED_TAGS = {
    SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1, CODE: 1, PRE: 1, SAMP: 1, KBD: 1,
    VAR: 1, IFRAME: 1, CANVAS: 1, MATH: 1, SVG: 1, svg: 1, math: 1,
  };
  // Editors, terminals, formulas, Shiki code blocks and PDF text layers.
  const CLOSED_CLASSES = ['monaco-editor', 'xterm', 'katex', 'cm-editor', 'mermaid', 'code-block', 'textLayer'];
  const CLOSED_ATTRS = ['data-line-tokens'];
  const CLOSED_IDS = { 'pdf-text-layer': 1 };
  // Code/diff line content containers (keeps gutter tooltips & hover buttons translatable).
  const CONTENT_CLASSES = ['line-content'];
  // The marks the client puts on text that the user or the model wrote, and on names of things
  // (conversations, projects, branches, files, models). Verified on Antigravity 2.35.2.
  const CONTENT_IDS = {
    'user-message-bubble': 1,
    'planner-response-text': 1,
    'live-user-turn': 1,
    'live-agent-turn': 1,
    'transcript-line-text': 1,
    'conversation-row-sidebar': 1,
    'conversation-row-history': 1,
    'breadcrumb-segment': 1,
    'model-selector-item': 1,
    'model-selector-custom-item': 1,
    'model-selector-effort-group': 1,
    'orchestrator-picker-row': 1,
    'branch-pill-label': 1,
    'branch-option': 1,
    'branch-repo-label': 1,
    'file-title-name': 1,
    'changed-file-row': 1,
    'comment-card-text': 1,
    'webview-download-filename': 1,
    'ssh-config-file-name': 1,
    'sidebar-agent-hover-card-title': 1,
    'sidebar-agent-hover-card-description': 1,
    'automation-name': 1,
    'browser-url-display': 1,
    'url-security-host': 1,
    'webview-prompt-origin': 1,
    'webview-prompt-message': 1,
    'voice-transcript-summary-lead': 1,
    'voice-transcript-summary-point': 1,
    'markdown-frontmatter': 1,
    // What a browser subagent says it does and thinks, in its own words (2.36.0).
    'browser-subagent-step': 1,
    'browser-subagent-thinking': 1,
  };
  // Content containers whose own aria-label/title is fixed client UI (not raw user text).
  const CONTENT_OWN_ATTRS_IDS = {
    'user-message-content': 1,
    'side-question-tab-header-name': 1,
  };
  const CONTENT_ATTRS = [
    'data-markdown-root',
    'data-project-name',
    'data-repo-slug',
    'data-uri',
    'data-quotable-inline',
  ];
  // Built-in client UI chrome that sits inside CONTENT containers (never punches through CLOSED).
  const CONTROL_IDS = {
    'file-title-badge': 1,
    'conversation-row-draft': 1,
    'attention-count': 1,
    'plugin-card-fallback': 1,
    'plugin-suggestion-card': 1,
    'plugin-suggestion-card-unavailable': 1,
    'code-block-preview-toggle': 1,
  };
  const CONTROL_ROLES = {
    button: 1,
    tooltip: 1,
    menuitem: 1,
    menuitemcheckbox: 1,
    menuitemradio: 1,
    radio: 1,
    tab: 1,
    switch: 1,
    checkbox: 1,
  };
  const INLINE_TAGS = { SPAN: 1, STRONG: 1, B: 1, EM: 1, A: 1, CODE: 1, KBD: 1, BUTTON: 1 };

  function hasAncestor(el, maxDepth, test) {
    let cur = el.parentNode;
    for (let d = 0; d < maxDepth && cur && cur.nodeType === 1; d++, cur = cur.parentNode) {
      if (test(cur)) return true;
    }
    return false;
  }

  function kindOf(el) {
    if (CLOSED_TAGS[el.tagName] === 1) return CLOSED;
    for (let i = 0; i < CLOSED_ATTRS.length; i++) if (el.hasAttribute(CLOSED_ATTRS[i])) return CLOSED;
    // The web's own mark for "do not translate". The client does not use it (2.35.2); the
    // AGY Plus page does, because it is already in the language chosen on it.
    if (el.getAttribute('translate') === 'no') return CLOSED;
    const classes = el.classList;
    if (classes && classes.length > 0) {
      for (let i = 0; i < CLOSED_CLASSES.length; i++) if (classes.contains(CLOSED_CLASSES[i])) return CLOSED;
    }
    const id = el.getAttribute('data-testid');
    if (id !== null && CLOSED_IDS[id] === 1) return CLOSED;
    if (el.tagName === 'TEXTAREA') return CLOSED_CHILDREN;
    const editable = el.getAttribute('contenteditable');
    if (editable !== null && editable !== 'false') return CLOSED_CHILDREN;
    if (classes && classes.length > 0) {
      for (let i = 0; i < CONTENT_CLASSES.length; i++) if (classes.contains(CONTENT_CLASSES[i])) return CONTENT;
    }
    if (id === 'model-selector-trigger') {
      const ml = el.getAttribute('data-model-label');
      if (ml === 'No Model Selected' || ml === 'Orchestrator' || (ml !== null && (ml.startsWith('Orchestrator ') || /^\d+ models selected$/.test(ml)))) {
        return CONTROL;
      }
      return CONTENT_OWN_ATTRS;
    }
    if (id !== null && CONTENT_OWN_ATTRS_IDS[id] === 1) return CONTENT_OWN_ATTRS;
    if (id !== null && CONTENT_IDS[id] === 1) return CONTENT;
    for (let i = 0; i < CONTENT_ATTRS.length; i++) if (el.hasAttribute(CONTENT_ATTRS[i])) return CONTENT;
    // System sidebar groups (Needs Input/Running/Unread/Idle/This Computer/Remote) reuse
    // project-header with data-project-icon="custom"; user projects use folder/cloud/google3/archived.
    if (el.hasAttribute('data-project-label') && el.getAttribute('data-project-icon') !== 'custom') return CONTENT;
    // Narrow data-file-uri: protect FileTitle, changed-file-row, log_line, and any unknown file node,
    // while leaving virtualized diff wrappers (data-group-key), .code-line wrappers (inner .line-content
    // and data-line-tokens stay protected), and inline comment rows open for UI badges/placeholders/gutters.
    if (
      el.hasAttribute('data-file-uri') &&
      !el.hasAttribute('data-group-key') &&
      !(classes && classes.contains('code-line')) &&
      id !== 'comment-box-row' &&
      id !== 'comment-thread-row'
    ) {
      return CONTENT;
    }
    if (id !== null && CONTROL_IDS[id] === 1) return CONTROL;
    if (el.hasAttribute('data-screenshot-volatile')) return CONTROL;
    if (el.tagName === 'BUTTON') return CONTROL;
    const role = el.getAttribute('role');
    if (role !== null && CONTROL_ROLES[role] === 1) return CONTROL;
    // Surgical UI chrome exemptions inside specific CONTENT containers (never punch through CLOSED).
    if (classes && classes.length > 0) {
      // Model badge (G5: Leaving Soon / New / Beta) inside model-selector-item / custom-item.
      if (
        el.tagName === 'DIV' &&
        classes.contains('bg-secondary') &&
        classes.contains('rounded-full') &&
        hasAncestor(el, 3, (p) => {
          const tid = p.getAttribute('data-testid');
          return tid === 'model-selector-item' || tid === 'model-selector-custom-item';
        })
      ) {
        return CONTROL;
      }
      // Effort / planner secondary label (Low/Medium/High/Extra/Max, Default (Gemini Pro))
      // inside model-selector-trigger or orchestrator-picker-row.
      if (
        el.tagName === 'SPAN' &&
        classes.contains('opacity-70') &&
        hasAncestor(el, 3, (p) => {
          const tid = p.getAttribute('data-testid');
          return tid === 'model-selector-trigger' || tid === 'orchestrator-picker-row';
        })
      ) {
        return CONTROL;
      }
      // Secondary action/status description (Cloning locally…, Checked out in …) inside data-project-name / branch-option.
      if (
        el.tagName === 'SPAN' &&
        classes.contains('text-muted-foreground') &&
        hasAncestor(el, 3, (p) => p.hasAttribute('data-project-name') || p.getAttribute('data-testid') === 'branch-option')
      ) {
        return CONTROL;
      }
      // Mermaid render error banner inside data-markdown-root (raw diagram source stays protected).
      if (
        el.tagName === 'DIV' &&
        classes.contains('whitespace-pre-line') &&
        el.parentNode &&
        el.parentNode.nodeType === 1 &&
        el.parentNode.classList &&
        el.parentNode.classList.contains('mermaid-wrapper')
      ) {
        return CONTROL;
      }
      // Strict-mode blocked image card labels (jqc: Image rendering blocked / Alt text: / Image URL:)
      // inside data-markdown-root; user alt text & URL remain outside span.opacity-70 and stay protected.
      if (
        el.tagName === 'SPAN' &&
        classes.contains('opacity-70') &&
        hasAncestor(
          el,
          6,
          (p) => p.classList && p.classList.contains('bg-muted') && p.classList.contains('border-border') && p.classList.contains('my-2')
        )
      ) {
        return CONTROL;
      }
    }
    if (el.tagName === 'SPAN') {
      // Standalone conversation subtitle ("Outside of Project") inside conversation-row-*; title lives under <div>.
      if (
        el.parentNode &&
        el.parentNode.nodeType === 1 &&
        el.parentNode.tagName === 'SPAN' &&
        hasAncestor(el, 5, (p) => p.getAttribute('data-subtext') === 'Outside of Project')
      ) {
        return CONTROL;
      }
      // Media fallback "Preview unavailable" inside data-markdown-root (markdown HTML sanitizer strips span class).
      const cls = el.getAttribute('class');
      if (cls === 'text-base') return CONTROL;
      // "Commented on: " prefix inside user-message-content.
      if (
        cls === 'text-secondary-foreground' &&
        el.parentNode &&
        el.parentNode.parentNode &&
        el.parentNode.parentNode.nodeType === 1 &&
        el.parentNode.parentNode.getAttribute('data-testid') === 'user-message-content'
      ) {
        return CONTROL;
      }
    }
    return OPEN;
  }

  /** The mode below an element of kind `kind`, when the mode at its parent is `parentMode`. */
  const below = (parentMode, kind) =>
    parentMode === CLOSED || kind === CLOSED || kind === CLOSED_CHILDREN
      ? CLOSED
      : kind === OPEN
        ? parentMode
        : kind === CONTROL
          ? OPEN
          : CONTENT;

  /**
   * CLOSED, CONTENT or OPEN for the text and children of `el`, from `el` and everything above
   * it. `modes` keeps the answers; it is good for as long as the page does not change.
   */
  function modeOf(el, modes = new Map()) {
    const chain = [];
    let base = OPEN;
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentNode) {
      const known = modes.get(cur);
      if (known !== undefined) {
        base = known;
        break;
      }
      const kind = kindOf(cur);
      if (kind === CLOSED || kind === CLOSED_CHILDREN) {
        modes.set(cur, CLOSED);
        base = CLOSED;
        break;
      }
      chain.push([cur, kind]);
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      base = below(base, chain[i][1]);
      modes.set(chain[i][0], base);
    }
    return base;
  }

  // ---- writing --------------------------------------------------------------------------

  // The English text of every text node that was changed here. A later change by the page
  // brings new English; it is put here before anything else is done (see onRecords).
  const originals = new WeakMap();
  const englishOf = (node) => (originals.has(node) ? originals.get(node) : node.nodeValue);

  function translateText(node) {
    const english = englishOf(node);
    const out = lookup(english);
    const want = out === null ? english : out;
    if (node.nodeValue === want) return;
    originals.set(node, english);
    node.nodeValue = want;
  }

  /**
   * A contiguous run of text nodes is translated whole: the first part gets the Chinese
   * sentence and the others become empty. A sentence without an entry stays in English,
   * part by part; a translated part next to English parts would not make sense.
   */
  function translateGroup(nodes) {
    const english = nodes.map(englishOf);
    const out = lookup(english.join(''));
    for (let i = 0; i < nodes.length; i++) {
      const want = out === null ? english[i] : i === 0 ? out : '';
      if (nodes[i].nodeValue !== want) {
        originals.set(nodes[i], english[i]);
        nodes[i].nodeValue = want;
      }
    }
  }

  function flushRun(run, words) {
    if (words >= 2) translateGroup(run);
    else {
      for (let i = 0; i < run.length; i++) translateText(run[i]);
    }
  }

  /**
   * Translate a sentence split by 1..6 inline child elements in place using the `inline` table.
   * Only existing Text nodes' nodeValue is written; DOM structure and node references never change.
   */
  function translateInline(el) {
    if (!hasInline) return false;
    const segs = [[]];
    let slots = 0;
    let hasLetter = false;
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        segs[slots].push(child);
        if (!hasLetter && /[A-Za-z]/.test(englishOf(child))) hasLetter = true;
      } else if (child.nodeType === 8) {
        continue;
      } else if (child.nodeType === 1) {
        if (INLINE_TAGS[child.tagName] !== 1 || slots >= 6) return false;
        slots += 1;
        segs.push([]);
      } else {
        return false;
      }
    }
    if (slots === 0 || !hasLetter) return false;
    const rawParts = segs.map((run) => run.map(englishOf).join(''));
    let raw = rawParts[0];
    for (let i = 1; i <= slots; i++) raw += `{${i}}${rawParts[i]}`;
    if (raw.length > MAX_CHARS) return false;
    const key = raw.replace(/\s+/g, ' ').trim();
    const tpl = entryOf(inline, inlineNorm, key);
    if (tpl === null) return false;
    const found = [...tpl.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
    if (found.length !== slots || !found.every((n, i) => n === i + 1)) return false;
    const zhParts = tpl.split(/\{[1-6]\}/);
    if (zhParts.length !== slots + 1) return false;
    // Never create a Text node where the original DOM had none.
    for (let i = 0; i <= slots; i++) {
      if (segs[i].length === 0 && zhParts[i] !== '') return false;
    }
    const lead = /^\s*/.exec(raw)[0];
    const trail = /\s*$/.exec(raw)[0];
    if (segs[0].length > 0 && lead) zhParts[0] = lead + zhParts[0];
    if (segs[slots].length > 0 && trail) zhParts[slots] = zhParts[slots] + trail;
    for (let i = 0; i <= slots; i++) {
      const run = segs[i];
      for (let j = 0; j < run.length; j++) {
        const english = englishOf(run[j]);
        const want = j === 0 ? zhParts[i] : '';
        if (run[j].nodeValue !== want) {
          originals.set(run[j], english);
          run[j].nodeValue = want;
        }
      }
    }
    return true;
  }

  /** The text directly in `el`: try inline-slot template first, otherwise translate each contiguous text run. */
  function translateTextOf(el) {
    if (translateInline(el)) return;
    let run = [];
    let words = 0;
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        run.push(child);
        if (/\S/.test(englishOf(child))) words += 1;
      } else if (child.nodeType === 8) {
        continue;
      } else if (run.length > 0) {
        flushRun(run, words);
        run = [];
        words = 0;
      }
    }
    if (run.length > 0) flushRun(run, words);
  }

  function translateAttribute(el, name) {
    const value = el.getAttribute(name);
    // A value that the code of the client compares with a text stays as the client wrote it.
    if (value === null || (Array.isArray(KEEP[name]) && KEEP[name].indexOf(value) !== -1)) return;
    const out = lookup(value);
    if (out !== null) el.setAttribute(name, out);
  }

  function translateAttributesOf(el) {
    for (let i = 0; i < ATTRS.length; i++) if (el.hasAttribute(ATTRS[i])) translateAttribute(el, ATTRS[i]);
  }

  /** Translate `root` and everything below it. `parentMode` is the mode at the parent of `root`. */
  function walk(root, parentMode) {
    const stack = [[root, parentMode]];
    while (stack.length > 0) {
      const [el, above] = stack.pop();
      const kind = kindOf(el);
      if (kind === CLOSED) continue;
      if (kind === CLOSED_CHILDREN) {
        if (above === OPEN) translateAttributesOf(el);
        continue;
      }
      const mode = below(above, kind);
      if (mode === OPEN) {
        translateAttributesOf(el);
        translateTextOf(el);
      } else if (kind === CONTENT_OWN_ATTRS && above !== CLOSED) {
        translateAttributesOf(el);
      }
      for (let child = el.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 1) stack.push([child, mode]);
      }
    }
  }

  let observer = null;
  let failures = 0;

  function onRecords(records) {
    // The structure of the page does not change while this runs, so each ancestor mode is found once.
    const modes = new Map();
    const mode = (el) => modeOf(el, modes);
    const hasRelevantTextChild = (el) => {
      for (let c = el.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3 && (originals.has(c) || /[A-Za-z]/.test(c.nodeValue || ''))) return true;
      }
      return false;
    };
    // A text that the page changed is the new English of that node. Only record for nodes
    // that are tracked or live in an OPEN element (skip CLOSED/CONTENT streaming churn).
    for (const record of records) {
      if (record.type === 'characterData' && record.target.nodeType === 3) {
        const node = record.target;
        const parent = node.parentNode;
        if (originals.has(node) || (parent && parent.nodeType === 1 && mode(parent) === OPEN)) {
          originals.set(node, node.nodeValue);
        }
      }
    }
    // Each element is done once, however many of its parts changed.
    const done = new Set();
    const textChanged = (parent) => {
      if (done.has(parent) || mode(parent) !== OPEN) return;
      done.add(parent);
      translateTextOf(parent);
    };
    for (const record of records) {
      const target = record.target;
      if (record.type === 'characterData') {
        const parent = target.parentNode;
        if (target.nodeType === 3 && parent && parent.nodeType === 1) textChanged(parent);
      } else if (record.type === 'attributes') {
        if (target.nodeType === 1) {
          const kind = kindOf(target);
          const ok =
            kind === CLOSED_CHILDREN
              ? mode(target.parentNode) === OPEN
              : kind === CONTENT_OWN_ATTRS
                ? mode(target.parentNode) !== CLOSED
                : mode(target) === OPEN;
          if (ok) translateAttribute(target, record.attributeName);
        }
      } else {
        // A text or element child was removed: remaining text runs or inline templates may have merged.
        for (const node of record.removedNodes || []) {
          if (target.nodeType === 1 && (node.nodeType === 3 || (node.nodeType === 1 && hasRelevantTextChild(target)))) {
            textChanged(target);
          }
        }
        for (const node of record.addedNodes || []) {
          const parent = node.parentNode;
          // A node that was taken out again has no parent.
          if (!parent || parent.nodeType !== 1) continue;
          if (node.nodeType === 3) {
            textChanged(parent);
          } else if (node.nodeType === 1) {
            const above = mode(parent);
            if (above !== CLOSED) walk(node, above);
            if (above === OPEN && hasRelevantTextChild(parent)) textChanged(parent);
          }
        }
      }
    }
  }

  // A mistake here must never disturb the page. After some failures the translator stops.
  function safely(work) {
    if (!observer) return;
    try {
      work();
    } catch (error) {
      failures += 1;
      try {
        console.error('[agy-plus] the translation failed:', error);
      } catch {
        // nothing else to do
      }
      if (failures >= 5) stop();
    } finally {
      // What is waiting now are the changes that were made just above, also by a step that
      // failed half way. Taken for changes of the page, our Chinese would become its "English".
      if (observer) observer.takeRecords();
    }
  }

  // ---- Electron preload IPC translation (context menu & OS notifications) --------------

  /** Shallow-clone native context menu items, translating label/sublabel/toolTip recursively. */
  function translateMenu(items, depth = 0, seen = new WeakSet()) {
    if (!Array.isArray(items) || depth > 16 || seen.has(items)) return items;
    seen.add(items);
    try {
      return items.map((item) => {
        if (!item || typeof item !== 'object' || seen.has(item)) return item;
        seen.add(item);
        try {
          const next = Object.assign({}, item);
          for (const name of next.type === 'separator' ? [] : ['label', 'sublabel', 'toolTip']) {
            const out = lookup(next[name]);
            if (out !== null) next[name] = out;
          }
          if (Array.isArray(next.submenu)) next.submenu = translateMenu(next.submenu, depth + 1, seen);
          return next;
        } finally {
          seen.delete(item);
        }
      });
    } catch {
      return items;
    } finally {
      seen.delete(items);
    }
  }

  // Under these titles the body is the agent's own question (Antigravity 2.35.2), which stays as
  // the agent wrote it. Only the sentence the client shows when the question is empty is translated.
  const QUESTION_TITLES = { 'The agent has a question for you:': 1, 'The agent has questions for you:': 1 };
  const QUESTION_FALLBACKS = { 'Click to respond to the question.': 1, 'Click to respond to the questions.': 1 };

  /** Shallow-clone OS notification options, translating title/body while preserving id/silent/payload. */
  function translateNotification(options) {
    if (!options || typeof options !== 'object') return options;
    try {
      const next = Object.assign({}, options);
      const question = typeof next.title === 'string' && QUESTION_TITLES[next.title] === 1;
      for (const name of question && QUESTION_FALLBACKS[next.body] !== 1 ? ['title'] : ['title', 'body']) {
        const out = lookup(next[name]);
        if (out !== null) next[name] = out;
      }
      return next;
    } catch {
      return options;
    }
  }

  // The patched page calls these instead of the bridge methods (see `patchIpcCalls`). Electron's
  // contextBridge makes `window.electronNative` and `window.nativeNotifications` read-only and
  // frozen, so the bridges themselves cannot be replaced.

  // translateMenu and translateNotification give back what they got when they fail.
  function wrapContextMenu(nativeBridge) {
    if (!nativeBridge || typeof nativeBridge.showContextMenu !== 'function') return undefined;
    return (items, ...rest) => nativeBridge.showContextMenu(translateMenu(items), ...rest);
  }

  function wrapNotificationSend(notifBridge) {
    if (!notifBridge || typeof notifBridge.send !== 'function') return undefined;
    return (options, ...rest) => notifBridge.send(translateNotification(options), ...rest);
  }

  function start(doc) {
    if (observer || !doc || !doc.documentElement || typeof MutationObserver !== 'function') return;
    observer = new MutationObserver((records) => safely(() => onRecords(records)));
    observer.observe(doc.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS,
    });
    safely(() => walk(doc.documentElement, OPEN));
  }

  function stop() {
    if (observer) observer.disconnect();
    observer = null;
  }

  return { start, stop, lookup, modeOf, translateMenu, translateNotification, wrapContextMenu, wrapNotificationSend };
}

// ---- the word list file ---------------------------------------------------------------------

const MAX_ENTRIES = 20000;
const MAX_PATTERNS = 2000;
const MAX_INLINE = 2000;
const MAX_TEXT = 1000;

/** The place of the "]" that closes the character class opening at `open`. */
function classEnd(source, open) {
  let i = open + 1;
  if (source[i] === '^') i += 1;
  if (source[i] === ']') i += 1;
  while (i < source.length && source[i] !== ']') i += source[i] === '\\' ? 2 : 1;
  return i;
}

/**
 * A pattern must be simple enough that it cannot take long on any text. What takes long is a
 * text that can be cut in many ways between the parts of a pattern that repeat without a
 * limit ("+", "*", "{2,}"): the time grows with the length of the text to the power of their
 * number. So there are few of them, at most three that take nearly every character (a dot, a
 * negated class, \S \D \W); between every two something stands that must be there; and
 * where both take a space, that something is more than spaces.
 */
export function isSafePattern(source) {
  if (typeof source !== 'string' || source.length < 3 || source.length > 300) return false;
  if (!source.startsWith('^') || !source.endsWith('$') || source.endsWith('\\$')) return false;
  // Leading or trailing whitespace can never match trimmed lookup keys.
  if (/^\^\s|\s\$$/.test(source)) return false;
  // No repeated group ((a+)+ and its relatives), and no reference back.
  if (/\)[+*{]/.test(source) || /\\[1-9]/.test(source)) return false;
  try {
    new RegExp(source);
  } catch {
    return false;
  }
  // What must stand between the last repeat and the place we are at, on every way through
  // the pattern that leads here: nothing, only spaces, or text.
  const RANK = { nothing: 0, spaces: 1, text: 2 };
  let between = 'text';
  let lastTakesSpace = false;
  let repeats = 0;
  let wide = 0;
  const groups = [];
  for (let i = 1; i < source.length - 1; ) {
    const ch = source[i];
    if (ch === '(') {
      const mark = /^\((?:\?(?:[:=!]|<[=!]|<[A-Za-z_]\w*>))?/.exec(source.slice(i))[0];
      groups.push({ lookaround: /[=!]$/.test(mark), between, lastTakesSpace, ways: [] });
      i += mark.length;
    } else if (ch === '|') {
      // A choice outside every group would make the two ends of the pattern free.
      const group = groups[groups.length - 1];
      if (!group) return false;
      group.ways.push([between, lastTakesSpace]);
      ({ between, lastTakesSpace } = group);
      i += 1;
    } else if (ch === ')') {
      const group = groups.pop();
      const optional = source[i + 1] === '?';
      // A group that only looks ahead or back takes nothing of the text. Past another group,
      // every way through it counts, and the way around it when the text can do without it.
      if (group.lookaround) group.ways = [];
      else if (optional) group.ways.push([group.between, group.lastTakesSpace]);
      if (group.lookaround) ({ between, lastTakesSpace } = group);
      for (const [way, takes] of group.ways) {
        if (RANK[way] < RANK[between]) between = way;
        lastTakesSpace = lastTakesSpace || takes;
      }
      i += optional ? (source[i + 2] === '?' ? 3 : 2) : 1;
    } else if (ch === '^' || ch === '$') {
      i += 1;
    } else {
      // One part: an escape, a class or a character. Can it be a space? Nearly anything?
      let end = i + 1;
      let takesSpace = ch === ' ' || ch === '.';
      let isWide = ch === '.';
      if (ch === '\\') {
        end = i + 2;
        takesSpace = 'sDW'.includes(source[i + 1]);
        isWide = 'SDW'.includes(source[i + 1]);
      } else if (ch === '[') {
        end = classEnd(source, i) + 1;
        isWide = source[i + 1] === '^';
        takesSpace = / |\\s/.test(source.slice(i, end)) !== isWide;
      }
      const count = /^(?:[+*?]|\{(\d+)(,(\d*))?\})\??/.exec(source.slice(end));
      const sign = count ? count[0][0] : '';
      if (sign === '+' || sign === '*' || (sign === '{' && count[2] !== undefined && count[3] === '')) {
        if (between === 'nothing' || (between === 'spaces' && lastTakesSpace && takesSpace)) return false;
        repeats += 1;
        if (isWide) wide += 1;
        lastTakesSpace = takesSpace;
        between = 'nothing';
      } else if (sign !== '?' && !(sign === '{' && count[1] === '0')) {
        // It must be there. A part that can be a space counts as one.
        between = takesSpace && between !== 'text' ? 'spaces' : 'text';
      }
      i = end + (count ? count[0].length : 0);
    }
  }
  return repeats <= 6 && wide <= 3;
}

/** How many groups a pattern has. */
function groupCount(source) {
  return new RegExp(`${source}|`).exec('').length - 1;
}

/** Validate one inline-slot template entry (`{1}`..`{6}` strictly ascending, zero DOM additions). */
function isInlineEntry(from, to, plain) {
  if (!plain(from) || !plain(to) || from !== from.replace(/\s+/g, ' ').trim()) return false;
  if (!/[A-Za-z]/.test(from)) return false;
  const fromSlots = [...from.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
  if (fromSlots.length < 1 || fromSlots.length > 6) return false;
  if (!fromSlots.every((n, i) => n === i + 1)) return false;
  const toSlots = [...to.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
  if (toSlots.length !== fromSlots.length || !toSlots.every((n, i) => n === i + 1)) return false;
  const fromParts = from.split(/\{[1-6]\}/);
  const toParts = to.split(/\{[1-6]\}/);
  if (fromParts.length !== fromSlots.length + 1 || toParts.length !== toSlots.length + 1) return false;
  return fromParts.every((part, i) => part !== '' || toParts[i] === '');
}

/**
 * Is `data` a word list and nothing else? It is written into the page script.
 * { exact: { english: chinese }, patterns: [[regexSource, replacement], ...], inline?: { template: chinese } }
 */
export function isDictionary(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const { exact, patterns, inline } = data;
  if (!exact || typeof exact !== 'object' || Array.isArray(exact)) return false;
  const entries = Object.entries(exact);
  if (entries.length === 0 || entries.length > MAX_ENTRIES) return false;
  const plain = (text) => typeof text === 'string' && text.length > 0 && text.length <= MAX_TEXT && !/[\u0000-\u0008\u000b-\u001f]/.test(text);
  if (!entries.every(([from, to]) => plain(from) && plain(to) && from === from.replace(/\s+/g, ' ').trim())) return false;
  if (!Array.isArray(patterns) || patterns.length > MAX_PATTERNS) return false;
  const patternsOk = patterns.every((row) => {
    if (!Array.isArray(row) || row.length !== 2 || !isSafePattern(row[0]) || !plain(row[1])) return false;
    // In the replacement, a dollar sign may only name a group that the pattern has.
    const groups = groupCount(row[0]);
    const refs = row[1].match(/\$./g) || [];
    return !/\$$/.test(row[1]) && refs.every((ref) => /^\$[1-9]$/.test(ref) && Number(ref[1]) <= groups);
  });
  if (!patternsOk) return false;
  if (inline !== undefined) {
    if (!inline || typeof inline !== 'object' || Array.isArray(inline)) return false;
    const inlineEntries = Object.entries(inline);
    if (inlineEntries.length > MAX_INLINE) return false;
    if (!inlineEntries.every(([from, to]) => isInlineEntry(from, to, plain))) return false;
  }
  return true;
}

/**
 * Read a word list file.
 * @returns {{ version: string, data: object, count: number } | null} null when the file is not a word list.
 */
export function loadDictionary(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const data =
    parsed?.inline === undefined
      ? { exact: parsed?.exact, patterns: parsed?.patterns }
      : { exact: parsed?.exact, patterns: parsed?.patterns, inline: parsed.inline };
  if (!isDictionary(data)) return null;
  return {
    version: crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16),
    data,
    count: Object.keys(data.exact).length + data.patterns.length + (data.inline ? Object.keys(data.inline).length : 0),
  };
}

/**
 * The values of our attributes that the code of the client itself looks at: { attribute: [values] }.
 * The client compares what getAttribute gives with a text (2.36.0: a field asks whether the
 * focus went to the element with the aria-label "Cancel", and saves what was typed if not), or
 * finds elements by the value. Such a value must stay as the client wrote it, so the
 * translator leaves it alone. They are read from the script that is served, not from a list
 * of ours: the next version of the client may compare others.
 */
export function comparedValues(source) {
  const out = {};
  const add = (name, value) => {
    if (!L10N_ATTRIBUTES.includes(name) || !/[A-Za-z]/.test(value)) return;
    if (!out[name]) out[name] = [];
    if (!out[name].includes(value)) out[name].push(value);
  };
  const text = String.raw`(["'])((?:(?!\1)[^\\\n]){1,200})\1`;
  const after = new RegExp(String.raw`^\s*[!=]==?\s*${text}`);
  const before = new RegExp(String.raw`${text}\s*[!=]==?\s*[\w$.?]{1,60}$`);
  const call = /getAttribute\(\s*["']([a-z-]+)["']\s*\)/g;
  let m;
  while ((m = call.exec(source)) !== null) {
    const next = after.exec(source.slice(call.lastIndex, call.lastIndex + 220));
    if (next) add(m[1], next[2]);
    // `"Cancel"===a.getAttribute(...)`: the text stands before the call.
    const previous = before.exec(source.slice(Math.max(0, m.index - 280), m.index));
    if (previous) add(m[1], previous[2]);
  }
  // A selector such as [aria-label="Close"], in whatever quotes the script has it.
  const selector = new RegExp(String.raw`\[(${L10N_ATTRIBUTES.join('|')})[~|^$*]?=\\?["']?([^"'\]\\]{1,200})\\?["']?\]`, 'g');
  while ((m = selector.exec(source)) !== null) add(m[1], m[2]);
  return out;
}

/**
 * Wrap the single Electron preload IPC call sites for native context menus and OS notifications
 * when each anchor appears uniquely in `main.js`. Electron's `contextBridge.exposeInMainWorld`
 * defines `window.electronNative` and `window.nativeNotifications` non-writable/non-configurable
 * and deeply frozen, so wrapping the exact call sites in the page script is the zero-invasion
 * path. Missing or ambiguous anchors are silently skipped so DOM translation is never affected.
 */
function patchIpcCalls(source) {
  let out = source;
  const menuAnchor = 'window.electronNative?.showContextMenu?.(';
  const menuAt = out.indexOf(menuAnchor);
  if (menuAt !== -1 && out.indexOf(menuAnchor, menuAt + menuAnchor.length) === -1) {
    const menuWrap =
      '(globalThis.__agyPlusL10n?.wrapContextMenu?.(window.electronNative)??window.electronNative?.showContextMenu?.bind?.(window.electronNative))?.(';
    out = out.slice(0, menuAt) + menuWrap + out.slice(menuAt + menuAnchor.length);
  }
  const notifAnchor = 'this.bridge.send(';
  const notifAt = out.indexOf(notifAnchor);
  if (
    notifAt !== -1 &&
    out.indexOf(notifAnchor, notifAt + notifAnchor.length) === -1 &&
    out.slice(Math.max(0, notifAt - 2000), notifAt).includes('nativeNotifications')
  ) {
    const notifWrap = '(globalThis.__agyPlusL10n?.wrapNotificationSend?.(this.bridge)??this.bridge.send.bind(this.bridge))(';
    out = out.slice(0, notifAt) + notifWrap + out.slice(notifAt + notifAnchor.length);
  }
  return out;
}

/**
 * Add the translator to the end of the page script (and wrap unique Electron IPC menu/notification
 * call sites when present). The rest of the client script stays as it is.
 * @returns {{ ok: true, source: string } | { ok: false, reason: string }}
 */
export function patchL10n(source, data) {
  if (!isDictionary(data)) return { ok: false, reason: 'there is no word list' };
  const keep = comparedValues(source);
  const base = patchIpcCalls(source);
  // The translator is made once for each page load. A failure while it is made changes nothing.
  const code =
    '\n;(()=>{try{if(!globalThis.__agyPlusL10n){globalThis.__agyPlusL10n=(' +
    l10nFactory.toString() +
    `)(${JSON.stringify(data)},${JSON.stringify(L10N_ATTRIBUTES)},${JSON.stringify(keep)});globalThis.__agyPlusL10n.start(document)}}catch(e){try{console.error("[agy-plus]",e)}catch(_){}}})();\n`;
  return { ok: true, source: base + code };
}
