// Decoration field regression tests: per-state remapped display-math last-good previews,
// lazy MathWidget, citation author caching, decoupled table caches, and Markdown TableWidget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import {
  externalField, modeField, parseField, decoField, focusField,
  setFocus, setExternal,
  MathWidget, TableWidget, commitCell, _perfCounters,
} from '../src/webview/decorate.js';

const EXTS = [focusField, externalField, modeField, parseField, decoField];

function widgetsOf(state) {
  const out = [];
  state.field(decoField).between(0, state.doc.length, (from, to, d) => {
    if (d.spec.widget) out.push({ from, to, widget: d.spec.widget, spec: d.spec });
  });
  return out;
}

function previewHtml(state) {
  const hit = widgetsOf(state).find((x) => x.widget.cls && x.widget.cls.includes('tv-preview'));
  return hit ? hit.widget : null;
}

test('display-math last-good preview follows edits and never bleeds to another equation shifted into its old offset', () => {
  const doc = [
    '\\documentclass{article}',
    '\\begin{document}',
    'Intro line.',
    '\\begin{equation}',
    'a + b',
    '\\end{equation}',
    'Gap.',
    '\\begin{equation}',
    'x + y',
    '\\end{equation}',
    '\\end{document}',
  ].join('\n');
  const eqAStart = doc.indexOf('a + b');
  let st = EditorState.create({ doc, extensions: EXTS })
    .update({ effects: setFocus.of(true), selection: { anchor: eqAStart } }).state;

  const goodA = previewHtml(st);
  assert.ok(goodA && !goodA.cls.includes('tv-stale'), 'valid equation A preview');
  assert.ok(goodA.html.includes('a') && goodA.html.includes('b'));

  // Break equation A: preview should keep A's last good HTML with tv-stale.
  st = st.update({ changes: { from: eqAStart, to: eqAStart + 5, insert: '\\badcmd' }, selection: { anchor: eqAStart } }).state;
  const staleA = previewHtml(st);
  assert.ok(staleA && staleA.cls.includes('tv-stale'), 'broken A keeps stale preview');
  assert.equal(staleA.html, goodA.html);

  // Delete A through B and break B in one step so B lands at A's exact old offset without ever being revealed valid.
  const bPos = st.doc.toString().indexOf('x + y');
  const eqB = st.doc.toString().indexOf('\\begin{equation}', bPos - 20);
  const eqA = st.doc.toString().indexOf('\\begin{equation}');
  st = st.update({
    changes: [
      { from: eqA, to: eqB },
      { from: bPos, to: bPos + 5, insert: '\\badcmd2' },
    ],
    selection: { anchor: eqA + '\\begin{equation}\n'.length },
  }).state;
  const brokenB = previewHtml(st);
  assert.ok(brokenB, 'broken B has a preview');
  assert.ok(!brokenB.cls.includes('tv-stale'), 'broken B must not reuse A stale preview');
  assert.ok(brokenB.html.includes('tv-math-err'), 'broken B shows its own error');
});

test('decoField uses lazy MathWidget without pre-rendering HTML and supports cheap eq() + overflow ignoreEvent()', () => {
  const doc = [
    '\\documentclass{article}',
    '\\begin{document}',
    'Inline ($x^2 + 1$).',
    '\\[',
    '\\int_0^1 f(x)\\,dx',
    '\\]',
    '\\end{document}',
  ].join('\n');
  const st1 = EditorState.create({ doc, extensions: EXTS });
  const maths1 = widgetsOf(st1).map((x) => x.widget).filter((w) => w instanceof MathWidget);
  assert.equal(maths1.length, 2, 'inline and display math produce MathWidget instances');
  for (const w of maths1) {
    assert.equal(w.html, undefined, 'MathWidget does not eagerly store rendered KaTeX HTML');
  }
  const [inlineW, displayW] = maths1;
  assert.equal(inlineW.display, false);
  assert.equal(inlineW.before, '(');
  assert.equal(inlineW.after, ').');
  assert.equal(displayW.display, true);
  assert.equal(displayW.tag, 'div');

  // Identical keys compare equal via primitive fields and propagate dom to the new instance.
  const st2 = EditorState.create({ doc, extensions: EXTS });
  const maths2 = widgetsOf(st2).map((x) => x.widget).filter((w) => w instanceof MathWidget);
  const fakeDom = { tagName: 'DIV' };
  displayW.dom = fakeDom;
  assert.equal(maths2[1].dom, null);
  assert.ok(inlineW.eq(maths2[0]), 'inline MathWidget eq() returns true for identical keys');
  assert.ok(displayW.eq(maths2[1]), 'display MathWidget eq() returns true for identical keys');
  assert.equal(maths2[1].dom, fakeDom, 'MathWidget.eq() propagates dom to equal replacement widget');
  assert.ok(!inlineW.eq(displayW), 'inline and display MathWidget are not equal');

  // MathWidget.destroy(dom) invokes dom._cleanupScroll() when present and ignores missing cleanup safely.
  let cleaned = 0;
  displayW.destroy({ _cleanupScroll: () => { cleaned++; } });
  displayW.destroy({});
  displayW.destroy(null);
  assert.equal(cleaned, 1, 'MathWidget.destroy(dom) invokes dom._cleanupScroll()');

  // Overflowing display math ignores primary mousedown so horizontal scrollbars can be dragged;
  // contextmenu, non-primary/shift mousedown, non-overflowing display math, and inline math return false.
  const wideEl = { scrollWidth: 800, clientWidth: 400, closest: () => wideEl };
  const narrowEl = { scrollWidth: 300, clientWidth: 400, closest: () => narrowEl };
  assert.equal(displayW.ignoreEvent({ type: 'mousedown', button: 0, target: wideEl }), true);
  assert.equal(displayW.ignoreEvent({ type: 'mousedown', button: 2, target: wideEl }), false);
  assert.equal(displayW.ignoreEvent({ type: 'mousedown', button: 0, shiftKey: true, target: wideEl }), false);
  assert.equal(displayW.ignoreEvent({ type: 'contextmenu', target: wideEl }), false);
  assert.equal(displayW.ignoreEvent({ type: 'mousedown', button: 0, target: narrowEl }), false);
  assert.equal(inlineW.ignoreEvent({ type: 'mousedown', button: 0, target: wideEl }), false);

  // selectionchange inside an overflowing display widget must also be ignored so DOMObserver
  // does not reveal source on mousedown before click/scroll/drag completes.
  const prevDoc = globalThis.document;
  try {
    globalThis.document = { getSelection: () => ({ anchorNode: { nodeType: 3, parentElement: wideEl } }) };
    assert.equal(displayW.ignoreEvent({ type: 'selectionchange' }), true);
    assert.equal(inlineW.ignoreEvent({ type: 'selectionchange' }), false);
    globalThis.document = { getSelection: () => ({ anchorNode: { nodeType: 3, parentElement: narrowEl } }) };
    assert.equal(displayW.ignoreEvent({ type: 'selectionchange' }), false);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('citeInfo renders accurately and caches rendered author HTML across rebuilds', () => {
  const doc = [
    '\\documentclass{article}',
    '\\begin{document}',
    'As shown by \\citet{muller2024} and \\citep[p.~5]{muller2024}, see \\citeauthor{muller2024}.',
    '\\end{document}',
  ].join('\n');
  const bib = {
    muller2024: { a: 'M\\"uller & S\\o rensen', y: '2024', r: 'M\\"uller, A. (2024).' },
  };
  const before = _perfCounters.bibAuthorRender;
  let st = EditorState.create({ doc, extensions: EXTS })
    .update({ effects: setExternal.of({ bib }) }).state;

  const cites = widgetsOf(st).map((x) => x.widget).filter((w) => w.cls && w.cls.includes('tv-cite'));
  assert.equal(cites.length, 3);
  assert.ok(cites[0].html.includes('Müller') && cites[0].html.includes('(2024)'), `citet output: ${cites[0].html}`);
  assert.ok(cites[1].html.startsWith('(') && cites[1].html.includes('2024') && cites[1].html.includes('p.'), `citep output: ${cites[1].html}`);
  assert.ok(cites[2].html.includes('Müller') && !cites[2].html.includes('2024'), `citeauthor output: ${cites[2].html}`);
  assert.equal(_perfCounters.bibAuthorRender - before, 1, 'author HTML rendered once across 3 citations');

  // Document edit that triggers decoField rebuild should hit bibAuthorCache.
  const endPos = doc.indexOf('\\end{document}');
  st = st.update({ changes: { from: endPos, to: endPos, insert: ' Extra text.\n' } }).state;
  assert.equal(_perfCounters.bibAuthorRender - before, 1, 'author HTML stays cached across document edits');
});

test('tableCache keeps ref-free tables cached when adding sections/labels, while updating tables with \\ref', () => {
  const doc = [
    '\\documentclass{article}',
    '\\begin{document}',
    '\\section{First}\\label{sec:first}',
    '\\begin{tabular}{ll}',
    'A & 1 \\\\',
    'B & 2 \\\\',
    '\\end{tabular}',
    '\\begin{tabular}{ll}',
    'See & \\ref{sec:first} \\\\',
    '\\end{tabular}',
    '\\end{document}',
  ].join('\n');

  const s0 = _perfCounters.tableStaticBuild;
  const r0 = _perfCounters.tableRefBuild;
  let st = EditorState.create({ doc, extensions: EXTS });

  const tables1 = widgetsOf(st).map((x) => x.widget).filter((w) => w instanceof TableWidget);
  assert.equal(tables1.length, 2);
  assert.equal(tables1[0].md, false, 'LaTeX TableWidget has md === false');
  assert.ok(!tables1[0].cls.includes('tv-md-wrap'), 'LaTeX TableWidget does not have tv-md-wrap');
  assert.ok(tables1[1].html.includes('>1<') || tables1[1].html.includes('1'), 'ref table resolves to section 1');
  const s1 = _perfCounters.tableStaticBuild;
  const r1 = _perfCounters.tableRefBuild;
  assert.equal(s1 - s0, 1, 'ref-free table built once initially');
  assert.equal(r1 - r0, 1, 'ref table built once initially');

  // Insert a new section + label before First so labelSig changes (sec:first becomes 2).
  const insertAt = doc.indexOf('\\section{First}');
  st = st.update({
    changes: { from: insertAt, to: insertAt, insert: '\\section{Zero}\\label{sec:zero}\n' },
  }).state;

  const tables2 = widgetsOf(st).map((x) => x.widget).filter((w) => w instanceof TableWidget);
  assert.equal(tables2.length, 2);
  assert.equal(_perfCounters.tableStaticBuild, s1, 'ref-free table cache survives labelSig change');
  assert.equal(_perfCounters.tableRefBuild, r1 + 1, 'ref-containing table rebuilds when labelSig changes');
  assert.ok(tables2[1].html.includes('2') && !tables2[1].html.includes('>1<'), 'ref table updated to section 2');
});

test('md-table creates TableWidget when unfocused, tv-preview when focused, and commitCell escapes pipes + pads empty cells', () => {
  const doc = [
    '# Heading',
    '',
    '| Name | Value |',
    '| :--- | ---: |',
    '| alpha ||',
  ].join('\n');
  const tableFrom = doc.indexOf('| Name |');
  const mdExts = [focusField, externalField, modeField.init(() => ({ source: false, preambleOpen: false, lang: 'md' })), parseField, decoField];
  let st = EditorState.create({ doc, extensions: mdExts });

  const unfocusedWidgets = widgetsOf(st).filter((x) => x.widget instanceof TableWidget);
  assert.equal(unfocusedWidgets.length, 1, 'unfocused md-table renders as TableWidget');
  assert.equal(unfocusedWidgets[0].from, tableFrom);
  assert.equal(unfocusedWidgets[0].widget.md, true, 'Markdown TableWidget has md === true');
  assert.ok(unfocusedWidgets[0].widget.cls.includes('tv-md-wrap'), 'Markdown TableWidget has tv-md-wrap class');
  assert.equal(
    unfocusedWidgets[0].widget.eq(new TableWidget(unfocusedWidgets[0].widget.html, unfocusedWidgets[0].widget.cls, 'div', -1, null, null, false)),
    false,
    'TableWidget.eq() compares md flag',
  );

  // Focusing inside the table reveals source and shows a tv-preview HtmlWidget.
  const focusedSt = st.update({ effects: setFocus.of(true), selection: { anchor: tableFrom + 2 } }).state;
  const focusedTables = widgetsOf(focusedSt).filter((x) => x.widget instanceof TableWidget);
  assert.equal(focusedTables.length, 0, 'focused md-table reveals source instead of TableWidget');
  assert.ok(previewHtml(focusedSt), 'focused md-table shows live preview');

  // Test commitCell on Markdown table: pipe escaping, newline collapsing, and empty cell padding.
  const mockView = {
    get state() { return st; },
    posAtDOM: () => tableFrom,
    dispatch(tr) { st = st.update(tr).state; },
    focus() {},
  };
  const wrap = { isConnected: true };
  // Cell 0 ("alpha") in row "| alpha ||"
  const alphaStart = doc.indexOf('alpha') - tableFrom;
  const alphaTd = { dataset: { c: `${alphaStart}:${alphaStart + 5}` } };
  commitCell(mockView, wrap, alphaTd, 'a||b\nc');
  assert.ok(st.doc.toString().includes('| a\\|\\|b c ||'), `escaped pipes + collapsed newline: ${st.doc.toString()}`);

  // Empty cell between "||" at the end of row "| a\|\|b c ||"
  const emptyAt = st.doc.toString().lastIndexOf('||') + 1 - tableFrom;
  const emptyTd = { dataset: { c: `${emptyAt}:${emptyAt}` } };
  commitCell(mockView, wrap, emptyTd, '42');
  assert.ok(st.doc.toString().includes('| a\\|\\|b c | 42 |'), `padded empty cell: ${st.doc.toString()}`);
});

test('commitCell preserves pipes inside inline backtick code spans and escapes pipes outside them', () => {
  const doc = [
    '| Expr | Note |',
    '| --- | --- |',
    '| `a|b` | plain |',
  ].join('\n');
  const tableFrom = 0;
  const mdExts = [focusField, externalField, modeField.init(() => ({ source: false, preambleOpen: false, lang: 'md' })), parseField, decoField];
  let st = EditorState.create({ doc, extensions: mdExts });
  let dispatches = 0;
  const mockView = {
    get state() { return st; },
    posAtDOM: () => tableFrom,
    dispatch(tr) { dispatches++; st = st.update(tr).state; },
    focus() {},
  };
  const wrap = { isConnected: true };

  // No-op commit on cell containing `a|b` must not escape the pipe or mutate the doc.
  const codeStart = doc.indexOf('`a|b`');
  const codeTd = { dataset: { c: `${codeStart}:${codeStart + 5}` } };
  commitCell(mockView, wrap, codeTd, '`a|b`');
  assert.equal(dispatches, 0, 'no-op commit on backtick pipe cell dispatches nothing');
  assert.equal(st.doc.toString(), doc, 'backtick pipe cell remains unmutated');

  // Editing cell to contain both inline code `a|b` and bare x|y preserves code pipe and escapes bare pipe.
  const plainStart = doc.indexOf('plain');
  const plainTd = { dataset: { c: `${plainStart}:${plainStart + 5}` } };
  commitCell(mockView, wrap, plainTd, '`a|b` and x|y');
  assert.equal(dispatches, 1, 'real edit dispatches once');
  assert.ok(
    st.doc.toString().includes('| `a|b` | `a|b` and x\\|y |'),
    `pipe inside backticks preserved, outside escaped: ${st.doc.toString()}`,
  );
});

test('commitCell pads trailing odd backslash in tight Markdown cell so closing pipe is not escaped', () => {
  const mdExts = [focusField, externalField, modeField.init(() => ({ source: false, preambleOpen: false, lang: 'md' })), parseField, decoField];
  const makeHarness = () => {
    const doc = [
      '|H1|H2|',
      '|---|---|',
      '|a|b|',
    ].join('\n');
    let st = EditorState.create({ doc, extensions: mdExts });
    const mockView = {
      get state() { return st; },
      posAtDOM: () => 0,
      dispatch(tr) { st = st.update(tr).state; },
      focus() {},
    };
    const aStart = doc.indexOf('|a|b|') + 1;
    const td = { dataset: { c: `${aStart}:${aStart + 1}` } };
    return { mockView, wrap: { isConnected: true }, td, text: () => st.doc.toString() };
  };

  // Single trailing backslash before tight `|` gets a trailing space: |foo\ |b|
  const h1 = makeHarness();
  commitCell(h1.mockView, h1.wrap, h1.td, 'foo\\');
  assert.ok(h1.text().includes('|foo\\ |b|'), `odd trailing backslash padded: ${h1.text()}`);

  // Even trailing backslashes (`foo\\`) do not escape `|` and stay unpadded: |foo\\|b|
  const h2 = makeHarness();
  commitCell(h2.mockView, h2.wrap, h2.td, 'foo\\\\');
  assert.ok(h2.text().includes('|foo\\\\|b|'), `even trailing backslashes stay tight: ${h2.text()}`);
});

test('cachedTable dynamically invalidates tables with ref-expanding custom macros or \\subref while keeping ref-free tables cached', () => {
  const doc = [
    '\\documentclass{article}',
    '\\newcommand{\\myref}{\\ref{sec:first}}',
    '\\begin{document}',
    '\\section{First}\\label{sec:first}',
    '\\begin{tabular}{ll}',
    'Static & 10 \\\\',
    '\\end{tabular}',
    '\\begin{tabular}{ll}',
    'Macro & \\myref \\\\',
    '\\end{tabular}',
    '\\begin{tabular}{ll}',
    'Sub & \\subref{sec:first} \\\\',
    '\\end{tabular}',
    '\\end{document}',
  ].join('\n');

  const s0 = _perfCounters.tableStaticBuild;
  const r0 = _perfCounters.tableRefBuild;
  let st = EditorState.create({ doc, extensions: EXTS });

  const tables1 = widgetsOf(st).map((x) => x.widget).filter((w) => w instanceof TableWidget);
  assert.equal(tables1.length, 3);
  assert.ok(tables1[1].html.includes('1'), `macro ref table initially resolves to 1: ${tables1[1].html}`);
  assert.ok(tables1[2].html.includes('1'), `subref table initially resolves to 1: ${tables1[2].html}`);

  const s1 = _perfCounters.tableStaticBuild;
  const r1 = _perfCounters.tableRefBuild;
  assert.equal(s1 - s0, 1, 'ref-free table classified into static cache');
  assert.equal(r1 - r0, 2, 'custom macro ref and \\subref tables both classified into ref cache');

  // Insert a new section before First so sec:first shifts from 1 to 2.
  const insertAt = doc.indexOf('\\section{First}');
  st = st.update({
    changes: { from: insertAt, to: insertAt, insert: '\\section{Zero}\\label{sec:zero}\n' },
  }).state;

  const tables2 = widgetsOf(st).map((x) => x.widget).filter((w) => w instanceof TableWidget);
  assert.equal(tables2.length, 3);
  assert.equal(_perfCounters.tableStaticBuild, s1, 'ref-free table stays cached after inserting a section');
  assert.equal(_perfCounters.tableRefBuild, r1 + 2, 'macro ref and \\subref tables both rebuild when labelSig changes');
  assert.ok(tables2[1].html.includes('2') && !tables2[1].html.includes('>1<'), `macro ref table updated to 2: ${tables2[1].html}`);
  assert.ok(tables2[2].html.includes('2') && !tables2[2].html.includes('>1<'), `subref table updated to 2: ${tables2[2].html}`);
});

test('CheckboxWidget uses relative offsets in eq(); MathWidget/HtmlWidget destroy() clears dom; SubRowWidget marks sub=true', () => {
  const mdExts = [focusField, externalField, modeField.init(() => ({ source: false, preambleOpen: false, lang: 'md' })), parseField, decoField];
  const cbOf = (doc) => widgetsOf(EditorState.create({ doc, extensions: mdExts }))
    .map((x) => x.widget).find((w) => w.constructor.name === 'CheckboxWidget');
  const cb1 = cbOf('- [ ] Task\n');
  const cb2 = cbOf('Inserted header line\n\n- [ ] Task\n');
  const cb3 = cbOf('- [x] Task\n');
  assert.ok(cb1 && cb2 && cb3);
  assert.equal(cb1.eq(cb2), true, 'shifting document offset above checkbox preserves widget equality');
  assert.equal(cb1.eq(cb3), false, 'checked state change invalidates widget equality');

  // MathWidget and HtmlWidget destroy() clear this.dom so detached nodes are not retained or copied.
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: (tag) => ({
      tagName: tag.toUpperCase(), className: '', innerHTML: '', isConnected: true,
      attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {},
    }),
  };
  try {
    const texSt = EditorState.create({ doc: '\\begin{document}\n$$x + 1$$\n\\end{document}\n', extensions: EXTS });
    const mathW = widgetsOf(texSt).map((x) => x.widget).find((w) => w instanceof MathWidget && w.display);
    assert.ok(mathW);
    const mDom = mathW.toDOM({});
    assert.equal(mathW.dom, mDom);
    mathW.destroy(mDom);
    assert.equal(mathW.dom, null);

    // Focused display math emits a tv-preview HtmlWidget with tv-display class.
    const focusedSt = EditorState.create({
      doc: '\\begin{document}\n$$x + 1$$\n\\end{document}\n',
      selection: { anchor: 20 },
      extensions: [focusField.init(() => true), externalField, modeField, parseField, decoField],
    });
    const htmlW = widgetsOf(focusedSt).map((x) => x.widget).find((w) => w.constructor.name === 'HtmlWidget' && w.cls.includes('tv-display'));
    assert.ok(htmlW);
    const hDom = htmlW.toDOM({});
    assert.equal(htmlW.dom, hDom);
    htmlW.destroy(hDom);
    assert.equal(htmlW.dom, null);
  } finally {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  }

  // SubRowWidget builds child FigureWidgets with sub=true so subfigures do not pollute measuredHeights.
  const subDoc = [
    '\\begin{document}',
    '\\begin{figure}',
    '\\begin{subfigure}{0.45\\textwidth}',
    '\\includegraphics{a.png}',
    '\\end{subfigure}',
    '\\begin{subfigure}{0.45\\textwidth}',
    '\\includegraphics{b.png}',
    '\\end{subfigure}',
    '\\end{figure}',
    '\\end{document}',
  ].join('\n');
  const subRow = widgetsOf(EditorState.create({ doc: subDoc, extensions: EXTS }))
    .map((x) => x.widget).find((w) => w.constructor.name === 'SubRowWidget');
  assert.ok(subRow && subRow.items.length === 2);
  assert.equal(subRow.items[0].fig.sub, true);
  assert.equal(subRow.items[1].fig.sub, true);
});

