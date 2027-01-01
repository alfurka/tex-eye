// What counts as a change since the commit, and where it begins and ends (src/webview/changes.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { diffField, setDiffBase, changeList, changedLines, removedHtml, oldLineFor, revertChange } from '../src/webview/changes.js';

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

test('repeated phrases stay anchored stably while typing instead of jumping', () => {
  const before = 'classical measurement error under any social norm function, so only the gap between the true norm and the peer mean enters the moments. Under tail-sensitive social norms, however, larger peer groups contain more extreme outcomes, so this gap correlates with individual degree even without measurement error. To evaluate finite-sample sensitivity, I calibrate the baseline simulation design to published social-norm estimates.';
  const prefix = 'classical measurement error under any social norm function. Under tail-sensitive social norms, however, larger peer groups contain more extreme outcomes, so the norm misspecification gap correlates with individual degree even when covariates do not have measurement error ';
  const tail = '. To evaluate finite-sample sensitivity, I calibrate the baseline simulation design to published social-norm estimates.';
  const noteSteps = [
    '[so these instruments are useful even if there is not measurement error right? there will be a stronger first stage compared to Bramoullé et al. (2009). this might be another reason why ]',
    '[so these instruments are useful even if there is not measurement error right? there will be a stronger first stage compared to Bramoullé et al. (2009). this might be another reason why w]',
    '[so these instruments are useful even if there is not measurement error right? there will be a stronger first stage compared to Bramoullé et al. (2009). this might be another reason why we care about this. similarly, dfe cov gmm could be useful even if there is no measurement error]',
    '[so these instruments are useful even if there is not measurement error right? there will be a stronger first stage compared to Bramoullé et al. (2009). this might be another reason why we care about this. similarly, dfe cov gmm could be useful even if there is no measurement error?]',
    '[so these instruments are useful even if there is not measurement error right? there will be a stronger first stage compared to \\citet{bramoulle2009}. this might be another reason why ]',
    '[so these instruments are useful even if there is not measurement error right? there will be a stronger first stage compared to \\citet{bramoulle2009}. this might be another reason why w]',
    '[so these instruments are useful even if there is not measurement error right? there will be a stronger first stage compared to \\citet{bramoulle2009}. this might be another reason why we care about this. similarly, dfe cov gmm could be useful even if there is no measurement error]',
    '[so these instruments are useful even if there is not measurement error right? there will be a stronger first stage compared to \\citet{bramoulle2009}. this might be another reason why we care about this. similarly, dfe cov gmm could be useful even if there is no measurement error?]',
  ];
  for (const note of noteSteps) {
    const after = prefix + note + tail;
    const s = state(before, after);
    const got = changeList(s).map((c) => [c.del, c.ins]);
    assert.deepEqual(got, [
      [', so only the gap between the true norm and the peer mean enters the moments', ''],
      ['this', 'the norm misspecification'],
      ['without', 'when covariates do not have'],
      ['', ' ' + note],
    ], 'failed for note: ' + note);
    // verify byte-identity invariant on every gap of diffField.changes
    const d = s.field(diffField);
    let pa = 0, pb = 0;
    for (const ch of d.changes) {
      assert.equal(d.base.sliceString(pa, ch.fromA), s.doc.sliceString(pb, ch.fromB), 'gap must be byte-identical');
      pa = ch.toA; pb = ch.toB;
    }
    assert.equal(d.base.sliceString(pa), s.doc.sliceString(pb), 'trailing gap must be byte-identical');
  }

  // Typing character-by-character inside the bracketed note keeps the exact same anchor throughout.
  const typedNote = '[so these instruments are useful even if there is not measurement error right? there will be a stronger first stage compared to \\citet{bramoulle2009}. this might be another reason why we care about this. similarly, dfe cov gmm could be useful even if there is no measurement error?';
  let live = state(before, prefix + '[]' + tail);
  const baseAt = (prefix + '[').length;
  for (let i = 1; i < typedNote.length; i++) {
    live = live.update({ changes: { from: baseAt + i - 1, insert: typedNote[i] } }).state;
    const got = changeList(live).map((c) => [c.del, c.ins]);
    assert.equal(got.length, 4, `unexpected split at char ${i}: ${typedNote.slice(0, i + 1)}`);
    assert.deepEqual(got[2], ['without', 'when covariates do not have']);
    assert.equal(got[3][0], '');
  }

  // Pure insertion on the left + replacement on the right anchors the shared phrase toward the replaced word.
  assert.deepEqual(
    pairs('measurement error is bad.\n', '[note on measurement error] measurement error may be bad.\n'),
    [['', '[note on measurement error] '], ['is', 'may be']],
  );

  // Pure insertions on both sides stay anchored left while typing downstream.
  assert.deepEqual(
    pairs('measurement error.\n', 'Note: measurement error [about measurement error].\n'),
    [['', 'Note: '], ['', ' [about measurement error]']],
  );
  assert.deepEqual(
    pairs('measurement error.\n', 'Note: measurement error [about measurement error?].\n'),
    [['', 'Note: '], ['', ' [about measurement error?]']],
  );

  // Symmetric deletion case anchors stably on the earliest match.
  assert.deepEqual(
    pairs('foo measurement error bar measurement error baz.\n', 'FOO measurement error qux.\n'),
    [['foo', 'FOO'], ['bar measurement error baz', 'qux']],
  );

  // Do not jump a repeated phrase across a paragraph break.
  const paraBefore = 'even without measurement error.\n\nAnother line.\n';
  const paraAfter = 'even when replaced with measurement error.\n\nSome text without measurement error?\n';
  const paraChanges = changeList(state(paraBefore, paraAfter));
  assert.ok(paraChanges.every((c) => !(c.del.includes('\n\n') && !c.ins.includes('\n\n'))), 'match must not cross paragraph break');

  // Line-level duplicate stabilization: inserting a duplicate line keeps the first occurrence unchanged.
  const linesBefore = 'head\nalpha\nbeta\ngamma\nmid\nfoo\nend\n';
  const linesAfter = 'head\nnew1\nnew2\nmid\nnew3\nmid\nnew4\nnew5\nnew6\nnew7\nend\n';
  const lineChanges = changeList(state(linesBefore, linesAfter));
  assert.equal(lineChanges.filter((c) => c.del.includes('alpha')).length, 1);
  assert.ok(!lineChanges[0].ins.includes('mid\nnew3'), 'line diff should anchor on the first duplicate line');
});

test('wholeWords preserves lockstep alignment across dropped whitespace diffs, and removedHtml handles comments/backslashes', () => {
  // 'a1,2b' -> 'a1, 2c': dropping '' -> ' ' must never make wholeWords drift across mismatched characters.
  const s = state('a1,2b\n', 'a1, 2c\n');
  const cs = changeList(s);
  assert.deepEqual(cs.map((c) => [c.del, c.ins]), [['2b', '2c']]);
  let doc = s.doc.toString();
  for (const c of [...cs].reverse()) doc = doc.slice(0, c.from) + c.del + doc.slice(c.to);
  assert.equal(doc, 'a1, 2b\n');

  // Multi-line comment deletion must not swallow text after the comment line.
  assert.match(removedHtml('before\n% comment\nafter', {}), /before.*after/);
  // Trailing odd backslash with unclosed brace falls back to raw source instead of escaping '}'.
  assert.equal(removedHtml('\\textbf{foo\\', {}), '\\textbf{foo\\');
  // Unclosed \( falls back to raw source.
  assert.equal(removedHtml('foo \\( x + 1', {}), 'foo \\( x + 1');
  // Huge deletions truncate cleanly without scanning the whole middle.
  const huge = 'word '.repeat(2000);
  const rh = removedHtml(huge, {});
  assert.ok(rh.includes(' … ') && rh.length < 1500);
});

test('oldLineFor shared cursor matches single-call results, and windowed updateDiff stays fast on large docs', () => {
  const before = 'Keep.\nOld one.\nOld two.\nTail.\n'.repeat(20);
  const after = 'Keep.\nNew one.\nExtra.\nTail.\n'.repeat(20);
  const s = state(before, after), d = s.field(diffField);
  const cur = { ci: 0, delta: 0 };
  for (let n = 1; n <= s.doc.lines; n++) {
    const line = s.doc.line(n);
    assert.equal(oldLineFor(d, s.doc, line, cur), oldLineFor(d, s.doc, line));
  }

  // >80 KB doc with scattered changes: editing near the top must keep byte-identical gaps and exact downstream changes.
  const para = (i) => `Paragraph ${i} discusses peer effects, social norms, and identification across networks.\n`;
  const bigBase = Array.from({ length: 1100 }, (_, i) => para(i)).join('');
  const bigStart = bigBase.replace('Paragraph 900 discusses', 'Paragraph 900 examines');
  let bs = state(bigBase, bigStart);
  const at = bigStart.indexOf('peer effects');
  bs = bs.update({ changes: { from: at, to: at + 4, insert: 'group' } }).state;
  const bd = bs.field(diffField);
  let pa = 0, pb = 0;
  for (const ch of bd.changes) {
    assert.equal(bd.base.sliceString(pa, ch.fromA), bs.doc.sliceString(pb, ch.fromB));
    pa = ch.toA; pb = ch.toB;
  }
  assert.equal(bd.base.sliceString(pa), bs.doc.sliceString(pb));
  assert.deepEqual(changeList(bs).map((c) => [c.del, c.ins]), [['peer', 'group'], ['discusses', 'examines']]);
});

test('revertChange handles paragraph splits and EOF appends on line boundaries without pulling preceding lines', () => {
  const runRevert = (before, after, pos) => {
    let st = state(before, after).update({ selection: { anchor: pos } }).state;
    const view = { get state() { return st; }, dispatch(tr) { st = st.update(tr).state; }, focus() {} };
    return { ok: revertChange(view), text: st.doc.toString() };
  };
  // Paragraph split starting at line 1's end (pos 6): cursor on line 1 reverts it cleanly
  const split = runRevert('Hello. World.', 'Hello.\n\nWorld.', 3);
  assert.equal(split.ok, true);
  assert.equal(split.text, 'Hello. World.');

  // EOF append starting at line 1's end: cursor on line 1 reverts it cleanly
  const eof = runRevert('Hello.', 'Hello.\nAdded', 2);
  assert.equal(eof.ok, true);
  assert.equal(eof.text, 'Hello.');

  // Unchanged line 2 after an added line 1: cursor on line 2 must NOT revert line 1
  const nextLine = runRevert('Second.', 'First.\nSecond.', 10);
  assert.equal(nextLine.ok, false);
  assert.equal(nextLine.text, 'First.\nSecond.');
});

test('setDiffBase strips leading UTF-8 BOM so line 1 is clean and Revert never writes U+FEFF', () => {
  assert.deepEqual(changeList(state('\uFEFFhello\n', 'hello\n')), []);
  let st = state('\uFEFFhello\n', 'hi\n').update({ selection: { anchor: 1 } }).state;
  const view = { get state() { return st; }, dispatch(tr) { st = st.update(tr).state; }, focus() {} };
  assert.equal(revertChange(view), true);
  assert.equal(st.doc.toString(), 'hello\n');
  assert.equal(st.doc.toString().charCodeAt(0) === 0xFEFF, false);
});

test('deleting a line and adding one nearby keeps the unchanged middle line and its old line number', () => {
  const cases = [
    ['short middle', 'a\nold long deleted line here\nfoo\nb\n', 'a\nfoo\nnew long inserted line here\nb\n', 'foo', 3, 2],
    ['shared word middle', 'a\nThe old model fails.\nResults follow.\nb\n', 'a\nResults follow.\nThe new model works.\nb\n', 'Results follow.', 3, 2],
    ['2 del, 1 stays, 2 ins', 'a\nold1\nold2\nstays\nb\n', 'a\nstays\nnew1\nnew2\nb\n', 'stays', 4, 2],
  ];
  for (const [label, before, after, mid, oldLn, newLn] of cases) {
    const s = state(before, after);
    const cs = changeList(s);
    assert.ok(cs.every((c) => !c.del.includes(mid) && !c.ins.includes(mid)), `${label}: middle line changed in ${JSON.stringify(cs)}`);
    assert.equal(oldLineFor(s.field(diffField), s.doc, s.doc.line(newLn)), oldLn, `${label}: oldLineFor`);
  }
});

test('textDiff with zero budget returns valid changes with byte-identical gaps', async () => {
  const { textDiff } = await import('../src/webview/textdiff.js');
  const a = Array.from({ length: 40 }, (_, i) => `Line ${i} original alpha beta gamma.\n`).join('');
  const b = Array.from({ length: 40 }, (_, i) => (i % 5 === 0 ? `Line ${i} modified delta epsilon zeta.\n` : `Line ${i} original alpha beta gamma.\n`)).join('');
  const cs = textDiff(a, b, 0);
  assert.ok(cs.length > 0);
  let pa = 0, pb = 0;
  for (const c of cs) {
    assert.equal(a.slice(pa, c.fromA), b.slice(pb, c.fromB));
    pa = c.toA; pb = c.toB;
  }
  assert.equal(a.slice(pa), b.slice(pb));
});

test('paragraph split gets mod margin bar; trailing append does not mark unchanged last line mod', () => {
  // Paragraph split: blank-line insertion at end of line 1 must still mark a margin bar ('mod').
  const splitMap = changedLines(state('Alpha. Beta.\n', 'Alpha.\n\nBeta.\n'));
  assert.equal(splitMap.get(1), 'mod');

  // Trailing append (`\nNew`) after an unchanged last line must mark only the appended line as 'add'.
  const appMap = changedLines(state('First.\nSecond.', 'First.\nSecond.\nAdded.'));
  assert.equal(appMap.get(2), undefined);
  assert.equal(appMap.get(3), 'add');
});

test('oldLineFor stays monotonic on mid-line multi-line insert and trailing EOF newline', () => {
  const cases = [
    ['mid-line multi-line insert', 'alpha beta\ngamma\n', 'alpha\ninserted1\ninserted2\nbeta\ngamma\n'],
    ['trailing EOF newline', 'line one\nline two', 'line one\nline two\n'],
    ['trailing EOF newline + added line', 'line one\nline two', 'line one\nline two\nline three\n'],
  ];
  for (const [label, before, after] of cases) {
    const s = state(before, after), d = s.field(diffField);
    const cur = { ci: 0, delta: 0 };
    let prev = 0;
    for (let n = 1; n <= s.doc.lines; n++) {
      const line = s.doc.line(n);
      const mapped = oldLineFor(d, s.doc, line, cur);
      assert.equal(mapped, oldLineFor(d, s.doc, line), `${label} line ${n}: cursor parity`);
      if (mapped != null) {
        assert.ok(mapped > prev, `${label} line ${n}: expected > ${prev}, got ${mapped}`);
        prev = mapped;
      }
    }
  }
});

test('blockDels are not swept by changesInRange/revertChange, and nested MD deleted list item keeps indentation', async () => {
  const { changes } = await import('../src/webview/changes.js');
  const { focusField, externalField, modeField, parseField, decoField } = await import('../src/webview/decorate.js');

  // Deleting an \item right above a modified line: reverting the modified line must leave the deleted \item deleted.
  const before = '\\begin{itemize}\n\\item First removed bullet point.\n\\item The second bullet keeps most words old.\n\\end{itemize}\n';
  const after = '\\begin{itemize}\n\\item The second bullet keeps most words new.\n\\end{itemize}\n';
  let st = EditorState.create({
    doc: after,
    extensions: [focusField, externalField, modeField, parseField, decoField, changes],
  }).update({ effects: setDiffBase.of(before) }).state;
  assert.equal(st.field(changes[1]).blockDels.size, 1, 'deleted item must be classified as a standalone blockDel');
  const modLinePos = after.indexOf('second');
  st = st.update({ selection: { anchor: modLinePos } }).state;
  const view = { get state() { return st; }, dispatch(tr) { st = st.update(tr).state; }, focus() {} };
  assert.equal(revertChange(view), true);
  assert.equal(st.doc.toString(), '\\begin{itemize}\n\\item The second bullet keeps most words old.\n\\end{itemize}\n');

  // Nested Markdown deleted list item preserves its `--tv-indent:2` in the block deletion widget HTML.
  const mdBefore = '- Parent\n  - Nested removed\n- Next\n';
  const mdAfter = '- Parent\n- Next\n';
  const mdSt = EditorState.create({
    doc: mdAfter,
    extensions: [focusField, externalField, modeField.init(() => ({ source: false, preambleOpen: false, lang: 'md' })), parseField, decoField, changes],
  }).update({ effects: setDiffBase.of(mdBefore) }).state;
  const blockWidgets = [];
  const decoSet = mdSt.field(changes[1]).deco;
  const it = decoSet.iter();
  while (it.value) {
    if (it.value.spec?.widget?.block) blockWidgets.push(it.value.spec.widget);
    it.next();
  }
  assert.equal(blockWidgets.length, 1);
  assert.match(blockWidgets[0].html, /--tv-indent:2/);
  assert.match(blockWidgets[0].html, /Nested removed/);
});

test('blank-only lines never anchor hunk splits across edited paragraphs (inserted multi-para block & paragraph split)', () => {
  // Case 1: inserting a multi-paragraph note above an edited paragraph while the following paragraph is also edited.
  const oldP = 'Because clinical trials, surgical registries, and claims record exact event dates. Let $D_i = \\min(C_i, T_{\\mathrm{death},i}) \\in (0, T]$ measure follow-up (compare Schmidli et al., 2023).';
  const a1 = 'denominators (Appendix S1.1).\n' + oldP + '\n\nBecause $N_i \\ge 1$ (Appendix S1.2). When same-day deaths.\n';
  const b1 = 'denominators (Appendix S1.1).\n[irrelevant question: {https://www.pymc.io/projects/examples/frailty.html}\n\nis there anything in this link?]\n\n' + oldP + '[do we need this citation?]\n\nBecause $N_i \\ge 1$ (Appendix S1.2)[do we need this ref?]. When same-day deaths.\n';
  const p1 = pairs(a1, b1);
  assert.equal(p1.length, 3, JSON.stringify(p1));
  assert.equal(p1[0][0], '');
  assert.match(p1[0][1], /^\[irrelevant question:.*is there anything in this link\?\]\n\n$/s);
  assert.deepEqual(p1[1], ['', '[do we need this citation?]']);
  assert.deepEqual(p1[2], ['', '[do we need this ref?]']);

  // Case 2: splitting a paragraph with a blank line while the following paragraph is also edited.
  const s1 = 'Under stationary rates, since $E[N] = D_i$.';
  const s2 = 'Risk-driven health plan switching provides a clear example.';
  const a2 = s1 + ' ' + s2 + '\n\nWhen hospitalizations trigger mortality.\n';
  const b2 = s1 + '\n\n' + s2 + '\n\nWhen hospitalizations trigger mortality[note].\n';
  const c2 = changeList(state(a2, b2));
  assert.equal(c2.length, 2, JSON.stringify(c2));
  assert.equal(c2[0].para, 'split');
  assert.equal(c2[1].del, '');
  assert.equal(c2[1].ins, '[note]');
});

test('inline math does not glue words/brackets after punctuation, and partial overlap marks widget as modified', async () => {
  const { changes } = await import('../src/webview/changes.js');
  const { focusField, externalField, modeField, parseField, decoField } = await import('../src/webview/decorate.js');

  // Inserting `[do we need bias ratio?]` directly after `($c = 100$).` (no space) must NOT be glued into MathWidget.
  const before = 'Results for ($c = 100$).\n';
  const after = 'Results for ($c = 100$).[do we need bias ratio?]\n';
  const st = EditorState.create({
    doc: after,
    extensions: [focusField, externalField, modeField, parseField, decoField, changes],
  }).update({ effects: setDiffBase.of(before) }).state;
  let mathRange = null;
  for (const it = st.field(decoField).iter(); it.value; it.next()) {
    if (it.value.spec?.widget?.cls === 'tv-math') mathRange = [it.from, it.to, it.value.spec.widget.after];
  }
  assert.deepEqual(mathRange, [after.indexOf('($c'), after.indexOf('['), ').']);

  // Legitimate glued punctuation (`,`) inserted together with trailing words (` bar`) marks MathWidget `.tv-mod` too.
  const before2 = 'Value $x$ here.\n';
  const after2 = 'Value $x$, bar here.\n';
  const st2 = EditorState.create({
    doc: after2,
    extensions: [focusField, externalField, modeField, parseField, decoField, changes],
  }).update({ effects: setDiffBase.of(before2) }).state;
  const classes = [];
  for (const it = st2.field(changes[1]).deco.iter(); it.value; it.next()) {
    if (it.value.spec?.class) classes.push([it.value.spec.class, after2.slice(it.from, it.to)]);
  }
  assert.ok(classes.some(([cls, txt]) => cls === 'tv-mod' && txt === '$x$,'), JSON.stringify(classes));
  assert.ok(classes.some(([cls, txt]) => cls === 'tv-ins' && txt === ', bar'), JSON.stringify(classes));
});

test('spaces never outvote real words or paragraph breaks, and typing downstream never flips upstream diffs', () => {
  // Space-only note with zero shared words must never steal \n\n + words from the next paragraph.
  const sa = 'End of para one.\n\nThe old computation is fast and deterministic: five scalar parameters.\n\nThe tail.\n';
  const sb = 'End of para one.[a b c d e f g h i j]\n\nThe old low scalar parameters.\n\nThe tail.\n';
  assert.deepEqual(pairs(sa, sb), [
    ['', '[a b c d e f g h i j]'],
    ['computation is fast and deterministic: five', 'low'],
  ]);

  // Typing character-by-character at the end of paragraph 2 must never jump the diff across \n\nComputation upstream.
  const a = 'S2 pairs the estimator with audits ($\\lambda \\le 20$; \\cite{lindsay1983}).\n\nComputation is fast and deterministic: five scalar parameters per family, one-dimensional posterior-mode quadrature, and exact analytical gradients. Optimization converges in 100 percent of cohorts in roughly one second per fit.\n';
  const makeB = (tail) => 'S2 pairs the estimator with audits ($\\lambda \\le 20$; \\cite{lindsay1983}).[do i need this paragraph for this audiance? if so, it can be written clearly. i feel like this is amazing advantage but not sure. i wanna keep and remove it equally. ]\n\nComputation burden of the estimator is low. Five scalar parameters per family, one-dimensional posterior-mode quadrature [what is this? do we need to use this term?], and exact analytical gradients. Optimization converges in 100 percent of cohorts in roughly one second per fit.[this paragrpah can be written ' + tail + ']\n';
  let ref = null;
  for (const tail of ['', ' ', 'd', 'di', 'di ', 'dif', 'diff', 'differently', 'a b c d e f g']) {
    const got = pairs(a, makeB(tail));
    const upstream = JSON.stringify(got.slice(0, -1));
    if (ref === null) ref = upstream;
    assert.equal(upstream, ref, `upstream diff jumped on tail=${JSON.stringify(tail)}`);
    assert.ok(!upstream.includes('Computation') && !upstream.includes('\\n\\n'), upstream);
  }
});


