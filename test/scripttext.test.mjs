import assert from 'node:assert/strict';
import test from 'node:test';
import { joinLines, positions } from '../src/scripttext.mjs';

test('positions finds every place, also places that overlap', () => {
  assert.deepEqual(positions('aaa', 'aa'), [0, 1]);
  assert.deepEqual(positions('abc', 'x'), []);
});

test('a place is found across line breaks and changed in the script as it is', () => {
  const source = 'let t=`one\ntwo`;\n\nif(a===\n"x"?1:\n2)b();\nend';
  const joined = joinLines(source);
  assert.equal(joined.text, 'let t=`onetwo`;if(a==="x"?1:2)b();end');
  const place = (text) => ({ start: joined.text.indexOf(text), end: joined.text.indexOf(text) + text.length });
  // The breaks inside the part go with it; every other one stays, also the one in the text of the script.
  assert.equal(joined.change([{ ...place('a==="x"?1:2'), text: 'c' }]), 'let t=`one\ntwo`;\n\nif(c)b();\nend');
  // Something is only put in: right behind what stands before it. The order of the changes does not matter.
  const after = place('b();').end;
  assert.equal(
    joined.change([{ ...place('if('), text: 'IF(' }, { start: after, end: after, text: 'more();' }, { start: 0, end: 0, text: '!' }]),
    '!let t=`one\ntwo`;\n\nIF(a===\n"x"?1:\n2)b();more();\nend'
  );
  assert.equal(joined.change([]), source);
  assert.equal(joinLines('').change([{ start: 0, end: 0, text: 'x' }]), 'x');
});
