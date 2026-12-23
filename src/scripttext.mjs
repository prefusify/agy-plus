// Finding places in Antigravity's page script, and changing them.
//
// The script is minified, and its build breaks a line every few hundred characters, between
// any two tokens. Where the breaks fall changes with every version: 2.42 broke the table of
// the settings, 2.43 broke a line in the settings window, and each time the place was not
// found any more. So a place is looked for in the script without its line breaks, and only
// the change itself is made in the script as it is: a break inside a text of the client must
// stay.

/** The name of a variable. */
export const IDENT = '[A-Za-z_$][\\w$]*';

/** Every position of `mark` in `text`. */
export function positions(text, mark) {
  const out = [];
  for (let at = text.indexOf(mark); at !== -1; at = text.indexOf(mark, at + 1)) out.push(at);
  return out;
}

/**
 * The script without its line breaks, to look for places in.
 * @param {string} source
 * @returns {{ text: string, change(edits: { start: number, end: number, text: string }[]): string }}
 *          `change` takes positions in `text`, which must not overlap, and returns `source`
 *          with these parts replaced. A line break at the edge of a part stays.
 */
export function joinLines(source) {
  const lines = source.split('\n');
  const text = lines.join('');
  // Where each line starts in `text`.
  const starts = new Array(lines.length);
  let length = 0;
  for (let i = 0; i < lines.length; i += 1) {
    starts[i] = length;
    length += lines[i].length;
  }
  /** Where the character at `at` of `text` stands in `source`: one further for each break before it. */
  const inSource = (at) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= at) low = middle;
      else high = middle - 1;
    }
    return at + low;
  };
  const behind = (at) => (at === 0 ? 0 : inSource(at - 1) + 1);
  return {
    text,
    change(edits) {
      let out = source;
      for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
        const end = behind(edit.end);
        const start = edit.start === edit.end ? end : inSource(edit.start);
        out = out.slice(0, start) + edit.text + out.slice(end);
      }
      return out;
    },
  };
}
