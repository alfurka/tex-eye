// What counts as a change since the commit, and where it begins and ends (src/webview/changes.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { diffField, setDiffBase, changeList, changedLines, removedHtml, oldLineFor } from '../src/webview/changes.js';

/** The changes from `before` (committed) to `after` (in the editor), as [removed, added] pairs. */
function state(before, after) {
  return EditorState.create({ doc: after, extensions: [diffField] }).update({ effects: setDiffBase.of(before) }).state;
}
const pairs = (before, after) => changeList(state(before, after)).map((c) => [c.del, c.ins]);

test('words that were replaced, as words', () => {
  assert.deepEqual(pairs('The intervention significantly improves outcomes.\n', 'The intervention is positively associated with outcomes.\n'),
    [['significantly improves', 'is positively associated with']]);
  // the differ keeps the A of "A sentence" for "And": a reader wants the words
  assert.deepEqual(pairs('Keep. A sentence that will go. Last.\n', 'Keep. And a new one. Last.\n'), [['A sentence that will go', 'And a new one']]);
  assert.deepEqual(pairs('It improve outcomes.\n', 'It improves outcomes.\n'), [['improve', 'improves']]);
});

test('a number and a command are each one word', () => {
  assert.deepEqual(pairs('The effect is 0.12 here.\n', 'The effect is 0.15 here.\n'), [['0.12', '0.15']]);
  assert.deepEqual(pairs('We find \\textbf{this}.\n', 'We find \\textit{this}.\n'), [['\\textbf', '\\textit']]);
  assert.deepEqual(pairs('As in \\citet{card1994}.\n', 'As in \\citet{card1995}.\n'), [['card1994', 'card1995']]);
});

test('text that was only added or only removed', () => {
  assert.deepEqual(pairs('One. Three.\n', 'One. Two. Three.\n'), [['', 'Two. ']]);
  assert.deepEqual(pairs('One. Two. Three.\n', 'One. Three.\n'), [['Two. ', '']]);
  const c = changeList(state('First.\n\nThird.\n', 'First.\n\nSecond.\n\nThird.\n'));
  assert.equal(c.length, 1);
  assert.equal(c[0].del, '');
  assert.match(c[0].ins, /Second\./);
});

test('a paragraph wrapped or indented another way has not changed; one split in two has', () => {
  const before = 'A last sentence\nthat is wrapped over\nthree lines of the source.\n';
  assert.deepEqual(pairs(before, 'A last sentence that is\nwrapped over three lines\nof the source.\n'), []);
  assert.deepEqual(pairs('\\begin{itemize}\n\\item one\n\\end{itemize}\n', '\\begin{itemize}\n  \\item one\n\\end{itemize}\n'), []);
  const split = changeList(state(before, 'A last sentence\nthat is wrapped over\n\nthree lines of the source.\n'));
  assert.deepEqual(split.map((c) => c.para), ['split'], JSON.stringify(split));
  assert.deepEqual(changeList(state('One.\n\nTwo.\n', 'One.\nTwo.\n')).map((c) => c.para), ['join']);
});

test('the changes follow the typing, and a new commit starts them over', () => {
  let s = state('alpha beta gamma\n', 'alpha beta gamma\n');
  assert.deepEqual(changeList(s), []);
  s = s.update({ changes: { from: 6, to: 10, insert: 'BETA' } }).state;
  assert.deepEqual(changeList(s).map((c) => [c.from, c.to, c.del, c.ins]), [[6, 10, 'beta', 'BETA']]);
  s = s.update({ changes: { from: 0, insert: 'new ' } }).state;
  assert.deepEqual(changeList(s).map((c) => [c.from, c.to, c.del, c.ins]), [[0, 4, '', 'new '], [10, 14, 'beta', 'BETA']]);
  s = s.update({ effects: setDiffBase.of(s.doc.toString()) }).state;
  assert.deepEqual(changeList(s), []);
  s = s.update({ effects: setDiffBase.of(null) }).state;
  assert.deepEqual(changeList(s.update({ changes: { from: 0, insert: 'x' } }).state), [], 'off: nothing is compared');
});

test('the lines the margin marks: new, changed, and where lines went', () => {
  const lines = (before, after) => [...changedLines(state(before, after))].map(([n, k]) => n + ':' + k).join(' ');
  assert.equal(lines('one\ntwo\nthree\n', 'one\ntwo and a half\nthree\n'), '2:mod');
  assert.equal(lines('one\n\nthree\n', 'one\n\ntwo\n\nthree\n'), '3:add');
  assert.equal(lines('one\n\ntwo\n\nthree\n', 'one\n\nthree\n'), '3:del');
  assert.equal(lines('one\ntwo\n', 'one\ntwo\n'), '');
});

test('versions that are far apart are still compared passage by passage', () => {
  // forty paragraphs, a third of them rewritten, one removed, two added: unchanged lines hold the rest in place
  const para = (i, words) => `Paragraph ${i} is about ${words} and it runs on for a while so that it has some length to it.`;
  const before = [], after = [];
  for (let i = 0; i < 40; i++) {
    before.push(para(i, 'wages and employment'));
    if (i === 20) continue;                                          // removed
    after.push(i % 3 === 0 ? `Section ${i} now says something else entirely, in other words and at another length.` : para(i, 'wages and employment'));
    if (i === 7 || i === 31) after.push(`An added paragraph after number ${i}.`);
  }
  const list = changeList(state(before.join('\n\n') + '\n', after.join('\n\n') + '\n'));
  assert.ok(list.length >= 14 && list.length <= 20, 'one change for each passage, not one for the whole file: ' + list.length);
  assert.ok(list.every((c) => c.del.length + c.ins.length < 400), 'none of them the whole file');
  const rewritten = list.find((c) => c.ins.includes('Section 3 now says'));
  assert.ok(rewritten && rewritten.del.includes('Paragraph 3 is about wages and employment') && rewritten.ins.includes('at another length'),
    'a rewritten passage is the old one for the new one, not shreds of both: ' + JSON.stringify(rewritten));
});

test('multiple small edits in a paragraph stay separate', () => {
  const before = 'Human working memory has stayed fixed. We show how this cognitive limit complements network, ecosystem, and data lock-in. Mastered defaults run effortlessly, whereas new tools share one budget.\n';
  const after = 'Human working memory has a bounded capacity. We show how human cognitive boundary[note: working memory is bounded rather than fixed] complements network, ecosystem, and data lock-in[note: clarify what complement means here]. Mastered defaults run effortlessly[note: rephrase mastered defaults for clarity], whereas new tools share one budget.\n';
  assert.deepEqual(pairs(before, after), [
    ['stayed fixed', 'a bounded capacity'],
    ['this', 'human'],
    ['limit', 'boundary[note: working memory is bounded rather than fixed]'],
    ['', '[note: clarify what complement means here]'],
    ['', '[note: rephrase mastered defaults for clarity]'],
  ]);
  assert.deepEqual(pairs('The first sentence has an old\nword in the middle of\na wrapped paragraph here.\n', 'The first sentence has a new word\nin the middle of a\nwrapped paragraph here.\n'),
    [['an old', 'a new']]);
  assert.deepEqual(pairs('The big the cat.\n', 'The red the dog.\n'), [['big', 'red'], ['cat', 'dog']]);
  assert.deepEqual(pairs('We show this\\footnote{a}.\n', 'We show that\\footnote{a}.\n'), [['this', 'that']]);
});

test('removed fragments with unclosed braces still render', () => {
  assert.equal(removedHtml('\\textbf{very strong ', {}), '<strong>very strong </strong>');
  assert.equal(removedHtml('strong} and \\emph{clear}', {}), 'strong and <em>clear</em>');
  assert.equal(removedHtml('\\textbf{', {}), '\\textbf{');
  assert.equal(removedHtml('}', {}), '}');
  assert.equal(removedHtml('foo $x + 1', {}), 'foo $x + 1');
  assert.equal(removedHtml('\\begin{itemize} a', {}), '\\begin{itemize} a');
});

test('adding or removing a command after a word does not mark the word before it', () => {
  assert.deepEqual(pairs('We show this.\n', 'We show this\\footnote{note}.\n'), [['', '\\footnote{note}']]);
  assert.deepEqual(pairs('We show this\\footnote{note}.\n', 'We show this.\n'), [['\\footnote{note}', '']]);
  assert.deepEqual(pairs('We get 2\\pi here.\n', 'We get 2\\tau here.\n'), [['\\pi', '\\tau']]);
});

test('changes never merge across math delimiters, LaTeX commands, braces, or sentences', () => {
  assert.deepEqual(pairs('estimated $\\beta_1$ here.\n', 'computed $\\gamma_2$ here.\n'), [['estimated', 'computed'], ['\\beta_1', '\\gamma_2']]);
  assert.deepEqual(pairs('equation \\ref{eq:first} holds.\n', 'identity \\ref{eq:second} holds.\n'), [['equation', 'identity'], ['first', 'second']]);
  assert.deepEqual(pairs('important \\emph{positive} results.\n', 'significant \\emph{negative} results.\n'), [['important', 'significant'], ['positive', 'negative']]);
  assert.deepEqual(pairs('Old. Bad.\n', 'New. Good.\n'), [['Old', 'New'], ['Bad', 'Good']]);
  assert.deepEqual(pairs('First.\n\nOld sentence.\n', 'First.\n  \nNew sentence.\n'), [['Old', 'New']]);
});

test('live incremental edits stay identical to a fresh diff even after upstream whitespace changes', () => {
  const filler = 'An unchanged sentence filling up space in this paper so that downstream edits cross the incremental window.\n'.repeat(15);
  const base = 'First line\n  indented continuation.\n\n' + filler + '\nThe effect is 0.12 in the baseline.\n';
  const start = 'First line indented continuation.\n\n' + filler + '\nThe effect is 0.12 in the baseline.\n';
  let s = state(base, start);
  assert.deepEqual(changeList(s), []);
  const at = start.indexOf('0.12');
  s = s.update({ changes: { from: at, to: at + 4, insert: '0.15' } }).state;
  const live = changeList(s).map((c) => [c.from, c.to, c.del, c.ins]);
  const fresh = changeList(state(base, s.doc.toString())).map((c) => [c.from, c.to, c.del, c.ins]);
  assert.deepEqual(live, fresh);
  assert.deepEqual(live.map((x) => [x[2], x[3]]), [['0.12', '0.15']]);

  // Also exercise the large-document (>80 KB) windowed incremental update path and verify byte-identical gaps.
  const bigFiller = 'A standard paragraph discussing wages, employment, and robustness checks across subsamples.\n'.repeat(600);
  const bigBase = 'Top line\n  wrapped continuation.\n\n' + bigFiller + '\nBottom coefficient is 0.42.\n';
  const bigStart = 'Top line wrapped continuation.\n\n' + bigFiller + '\nBottom coefficient is 0.42.\n';
  let bs = state(bigBase, bigStart);
  const bat = bigStart.indexOf('0.42');
  bs = bs.update({ changes: { from: bat, to: bat + 4, insert: '0.99' } }).state;
  // Verify exact byte-identity invariant on every gap of diffField.changes
  const d = bs.field(diffField);
  let pa = 0, pb = 0;
  for (const ch of d.changes) {
    assert.equal(d.base.sliceString(pa, ch.fromA), bs.doc.sliceString(pb, ch.fromB), 'gap must be byte-identical');
    pa = ch.toA; pb = ch.toB;
  }
  assert.equal(d.base.sliceString(pa), bs.doc.sliceString(pb), 'trailing gap must be byte-identical');
  assert.deepEqual(changeList(bs).map((c) => [c.del, c.ins]), [['0.42', '0.99']]);
});

test('oldLineFor maps current lines back to committed line numbers accurately', () => {
  const mapAll = (before, after) => {
    const s = state(before, after), d = s.field(diffField);
    return Array.from({ length: s.doc.lines }, (_, i) => oldLineFor(d, s.doc, s.doc.line(i + 1)));
  };
  // 1 line replaced by 3 lines
  assert.deepEqual(mapAll('Keep.\nOld one.\nTail.', 'Keep.\nNew one.\nNew two.\nNew three.\nTail.'), [1, 2, null, null, 3]);
  // pure insertion of a new line
  assert.deepEqual(mapAll('A\nB\n', 'A\nNEW\nB\n'), [1, null, 2, 3]);
  // pure deletion of 2 lines
  assert.deepEqual(mapAll('A\nB\nC\nD\n', 'A\nD\n'), [1, 4, 5]);
  // insertion at the start of an existing line keeps its old line number
  assert.deepEqual(mapAll('hello world\n', 'oh hello world\n'), [1, 2]);
  // wrapped paragraph shifts downstream old line numbers accurately
  assert.deepEqual(mapAll('First line\nsecond line.\nNext.\n', 'First line second line.\nNext.\n'), [1, 3, 4]);
});
