// Autocomplete regression tests (src/webview/complete.js):
// ensures NO LaTeX command completion emits doubled backslashes (\\footnote{}) and tests Markdown math-only mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { CompletionContext, nextSnippetField } from '@codemirror/autocomplete';
import { texComplete } from '../src/webview/complete.js';
import { externalField, modeField, parseField, setExternal } from '../src/webview/decorate.js';

function makeState(doc, { lang = 'tex', ext = null, cursor = doc.length } = {}) {
  let st = EditorState.create({
    doc,
    selection: { anchor: cursor },
    extensions: [
      externalField,
      modeField.init(() => ({ source: false, preambleOpen: false, lang })),
      parseField,
    ],
  });
  if (ext) st = st.update({ effects: setExternal.of(ext) }).state;
  return st;
}

function applyOption(st, res, opt) {
  let cur = st;
  const view = {
    get state() { return cur; },
    dispatch(tr) { cur = cur.update(tr).state; },
  };
  if (typeof opt.apply === 'function') opt.apply(view, opt, res.from, cur.selection.main.head);
  else if (typeof opt.apply === 'string') view.dispatch({ changes: { from: res.from, to: cur.selection.main.head, insert: opt.apply }, selection: { anchor: res.from + opt.apply.length } });
  else view.dispatch({ changes: { from: res.from, to: cur.selection.main.head, insert: opt.label }, selection: { anchor: res.from + opt.label.length } });
  return { text: cur.doc.toString(), from: cur.selection.main.from, to: cur.selection.main.to, view, get state() { return cur; } };
}

test('EVERY LaTeX command completion emits a single leading backslash (never \\\\command)', () => {
  const st = makeState('\\');
  const res = texComplete(new CompletionContext(st, 1, true));
  assert.ok(res && res.options.length > 80, 'should return all builtin commands');
  for (const opt of res.options) {
    const out = applyOption(st, res, opt);
    assert.ok(out.text.startsWith('\\') && !out.text.startsWith('\\\\'), `double backslash for ${opt.label}: ${JSON.stringify(out.text)}`);
  }
});

test('specific snippet completions place cursor inside arguments and handle \\newcommand/\\renewcommand cleanly', () => {
  const check = (input, label, expectedText, expectedFrom, expectedTo) => {
    const st = makeState(input);
    const res = texComplete(new CompletionContext(st, input.length, true));
    assert.ok(res, `no completion for ${input}`);
    const opt = res.options.find((o) => o.label === label);
    assert.ok(opt, `missing ${label} in ${input}`);
    const out = applyOption(st, res, opt);
    assert.equal(out.text, expectedText);
    assert.equal(out.from, expectedFrom);
    assert.equal(out.to, expectedTo);
  };
  check('\\foot', '\\footnote', '\\footnote{}', 10, 10);
  check('\\textb', '\\textbf', '\\textbf{}', 8, 8);
  check('\\sec', '\\section', '\\section{}', 9, 9);
  check('\\fra', '\\frac', '\\frac{}{}', 6, 6);
  check('\\inc', '\\includegraphics', '\\includegraphics[width=]{}', 23, 23);
  check('\\newc', '\\newcommand', '\\newcommand{\\name}{}', 13, 17);
  check('\\renewc', '\\renewcommand', '\\renewcommand{\\name}{}', 15, 19);
  check('\\alp', '\\alpha', '\\alpha', 6, 6);
  check('\\item', '\\item', '\\item ', 6, 6);
});

test('ref, cite, begin, usepackage, documentclass, and user macros complete cleanly', () => {
  const doc = '\\documentclass{article}\n\\newcommand{\\myMacro}{42}\n\\begin{document}\n\\label{eq:one}\n\\ref{e';
  const st = makeState(doc, { ext: { aux: { 'sec:intro': '1' }, bib: { doe2024: { a: 'Doe', y: '2024' } } } });
  const refRes = texComplete(new CompletionContext(st, doc.length, false));
  assert.ok(refRes && refRes.options.some((o) => o.label === 'eq:one') && refRes.options.some((o) => o.label === 'sec:intro'));

  const citeDoc = '\\cite{d';
  const citeSt = makeState(citeDoc, { ext: { bib: { doe2024: { a: 'Doe', y: '2024' } } } });
  const citeRes = texComplete(new CompletionContext(citeSt, citeDoc.length, false));
  assert.ok(citeRes && citeRes.options.some((o) => o.label === 'doe2024'));

  const beginDoc = '\\begin{e';
  const beginRes = texComplete(new CompletionContext(makeState(beginDoc), beginDoc.length, false));
  assert.ok(beginRes && beginRes.options.some((o) => o.label === 'equation'));

  const pkgDoc = '\\usepackage{a';
  const pkgRes = texComplete(new CompletionContext(makeState(pkgDoc), pkgDoc.length, false));
  assert.ok(pkgRes && pkgRes.options.some((o) => o.label === 'amsmath'));

  const clsDoc = '\\documentclass{a';
  const clsRes = texComplete(new CompletionContext(makeState(clsDoc), clsDoc.length, false));
  assert.ok(clsRes && clsRes.options.some((o) => o.label === 'article'));

  const macDoc = '\\documentclass{article}\n\\newcommand{\\myMacro}{42}\n\\begin{document}\n\\my';
  const macSt = makeState(macDoc);
  const macRes = texComplete(new CompletionContext(macSt, macDoc.length, false));
  const opt = macRes && macRes.options.find((o) => o.label === '\\myMacro');
  assert.ok(opt, 'should include user-defined macro');
  const out = applyOption(macSt, macRes, opt);
  assert.ok(out.text.endsWith('\\myMacro') && !out.text.endsWith('\\\\myMacro'));
});

test('Markdown mode filters math-only commands and guards closing \\) delimiter', () => {
  const prose = 'Hello \\fra world';
  const stProse = makeState(prose, { lang: 'md', cursor: 10 });
  assert.equal(texComplete(new CompletionContext(stProse, 10, false)), null);

  const math = 'Energy is $\\fra$ here.';
  const stMath = makeState(math, { lang: 'md', cursor: 15 });
  const res = texComplete(new CompletionContext(stMath, 15, true));
  assert.ok(res && res.options.some((o) => o.label === '\\frac'));
  assert.ok(!res.options.some((o) => o.label === '\\section' || o.label === '\\cite'), 'non-math commands excluded in Markdown math');
  const opt = res.options.find((o) => o.label === '\\frac');
  const out = applyOption(stMath, res, opt);
  assert.equal(out.text, 'Energy is $\\frac{}{}$ here.');

  // Cursor right after the backslash of closing `\)` is outside math body -> no completion.
  const paren = 'Value \\(x + 1\\) done';
  const closeSlash = paren.indexOf('\\)') + 1;
  const stClose = makeState(paren, { lang: 'md', cursor: closeSlash });
  assert.equal(texComplete(new CompletionContext(stClose, closeSlash, true)), null);
});

test('snippets include final ${} tabstop, deduplicate before existing {, fall back to ext.aux, and support BibLaTeX plural cites', () => {
  // Final ${} tabstop lands after the closing brace when tabbing through snippet fields.
  const stFrac = makeState('\\fra');
  const resFrac = texComplete(new CompletionContext(stFrac, 4, true));
  const outFrac = applyOption(stFrac, resFrac, resFrac.options.find((o) => o.label === '\\frac'));
  assert.equal(outFrac.text, '\\frac{}{}');
  assert.equal(outFrac.state.selection.main.head, 6);
  assert.equal(nextSnippetField(outFrac.view), true);
  assert.equal(outFrac.state.selection.main.head, 8);
  assert.equal(nextSnippetField(outFrac.view), true);
  assert.equal(outFrac.state.selection.main.head, 9, 'final ${} tabstop exits closing brace');

  // Brace deduplication when `{` already immediately follows cursor.
  const stDedup = makeState('\\textb{hello}', { cursor: 6 });
  const resDedup = texComplete(new CompletionContext(stDedup, 6, true));
  const outDedup = applyOption(stDedup, resDedup, resDedup.options.find((o) => o.label === '\\textbf'));
  assert.equal(outDedup.text, '\\textbf{hello}');

  // ext.aux fallback when num.labels has an entry with text == null.
  const refDoc = '\\begin{document}\n\\label{custom:x}\n\\ref{c';
  const stRef = makeState(refDoc, { ext: { aux: { 'custom:x': '9.2' } } });
  const resRef = texComplete(new CompletionContext(stRef, refDoc.length, false));
  const refOpt = resRef.options.find((o) => o.label === 'custom:x');
  assert.equal(refOpt.detail, '9.2');

  // BibLaTeX plural citations (\textcites, \parencites, \autocites).
  for (const cmd of ['\\textcites{d', '\\parencites{d', '\\autocites[p. 1]{d']) {
    const stC = makeState(cmd, { ext: { bib: { doe2024: { a: 'Doe', y: '2024' } } } });
    const resC = texComplete(new CompletionContext(stC, cmd.length, false));
    assert.ok(resC && resC.options.some((o) => o.label === 'doe2024'), `missing bib completion for ${cmd}`);
  }
});
