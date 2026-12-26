// Table model: every cell must own exactly the characters of its content, so an edit of one
// cell changes nothing else in the source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tabularModel, tabularHtml } from '../src/webview/render.js';

const cellsOf = (src) => tabularModel(src).rows.map((r) => r.cells.map((c) => src.slice(c.from, c.to)));

test('cells of a generated regression table', () => {
  const src = fs.readFileSync(new URL('../examples/tables/teens.tex', import.meta.url), 'utf8').trim();
  const m = tabularModel(src);
  assert.equal(m.rows.length, 7);
  assert.deepEqual(cellsOf(src)[2], ['Log minimum wage', '-0.112**', '-0.041', '-0.058*']);
  assert.deepEqual(m.rows.map((r) => r.rule), ['heavy', null, 'light', null, 'light', null, null]);
  assert.equal(m.bottom, 'heavy');
  // the end of a row is where a new row would go: right after its \\
  assert.equal(src.slice(m.rows[2].end - 2, m.rows[2].end), '\\\\');
});

test('comments, multicolumn, math with &, escaped &, empty cells', () => {
  const src = [
    '\\begin{tabular}{l p{3cm} c}', '\\toprule % top', ' & \\multicolumn{2}{c}{ Both } \\\\', '\\cmidrule(lr){2-3}',
    'A & b \\& c % note', ' & $x & y$ \\\\[2pt]', '\\midrule', ' & & 3', '\\\\ \\bottomrule', '\\end{tabular}',
  ].join('\n');
  const m = tabularModel(src);
  assert.deepEqual(cellsOf(src), [['', 'Both'], ['A', 'b \\& c', '$x & y$'], ['', '', '3']]);
  assert.deepEqual(m.rows[0].cells.map((c) => c.span), [1, 2]);
  assert.equal(m.rows[1].cells[1].para, true);
  assert.deepEqual(m.rows.map((r) => r.rule), ['heavy', 'partial', 'light']);
});

test('replacing a cell range changes that cell and nothing else', () => {
  const src = '\\begin{tabular}{lcc}\n\\toprule\n & (1) & (2) \\\\\n\\midrule\nEffect & -0.193** & -0.141* \\\\\n & (0.076) &  \\\\\n\\bottomrule\n\\end{tabular}';
  const m = tabularModel(src);
  const edit = (r, c, text) => { const cell = m.rows[r].cells[c]; return src.slice(0, cell.from) + text + src.slice(cell.to); };
  assert.equal(edit(1, 1, '-0.2'), src.replace('-0.193**', '-0.2'));
  assert.deepEqual(cellsOf(edit(2, 2, '(0.08)'))[2], ['', '(0.076)', '(0.08)']);       // into an empty cell
  assert.deepEqual(cellsOf(edit(0, 0, 'Outcome'))[0], ['Outcome', '(1)', '(2)']);
  assert.match(edit(0, 0, 'Outcome'), /\\toprule\n Outcome& \(1\)/);      // on the row's own line, not after the rule
  assert.match(edit(2, 0, 'SE'), /\\\\\n SE& \(0\.076\)/);               // nor glued to the previous row's \\\\
  const last = '\\begin{tabular}{lc}\nA & \n\\\\\n\\end{tabular}';
  const lm = tabularModel(last).rows[0].cells[1];
  assert.equal(last.slice(0, lm.from) + 'x' + last.slice(lm.to), '\\begin{tabular}{lc}\nA & x\n\\\\\n\\end{tabular}');
});

test('html carries the ranges, shifted by where the table starts in its file', () => {
  const src = '\\begin{tabular}{lc}\nA & 1 \\\\\n\\end{tabular}';
  const at = src.indexOf('A');
  assert.match(tabularHtml(src, {}, 0), new RegExp(`data-c="${at}:${at + 1}"`));
  assert.match(tabularHtml(src, {}, 500), new RegExp(`data-c="${at + 500}:${at + 501}"`));
  assert.match(tabularHtml(src, {}, 500), /data-end="5\d\d"/);
});

test('a rule after the last row, written without \\\\, is the bottom edge and not text of the last cell', () => {
  const src = '\\begin{tabular}{p{9cm}}\n\\toprule\n\\textbf{Head} \\\\\n\\midrule\nA long cell on\ntwo lines of source.\\bottomrule\n\\end{tabular}';
  const m = tabularModel(src);
  assert.deepEqual(cellsOf(src), [['\\textbf{Head}'], ['A long cell on\ntwo lines of source.']]);
  assert.equal(m.bottom, 'heavy');
  assert.ok(!tabularHtml(src).includes('bottomrule') && tabularHtml(src).includes('tv-rule-bottom-heavy'));
  // \hline the same; and a last row that does end in \\ is read as before
  const plain = '\\begin{tabular}{l}\na \\\\\nb\\hline\n\\end{tabular}';
  assert.deepEqual(cellsOf(plain), [['a'], ['b']]);
  assert.equal(tabularModel(plain).bottom, 'light');
  const usual = '\\begin{tabular}{l}\n\\hline\na \\\\\nb \\\\\n\\hline\n\\end{tabular}';
  assert.deepEqual(cellsOf(usual), [['a'], ['b']]);
  assert.equal(tabularModel(usual).bottom, 'light');
});

test('rows that a macro of the document writes: each call a row, each argument a cell', async () => {
  const { scan } = await import('../src/webview/latex.js');
  const meta = scan('\\newcommand{\\trow}[3]{\\taskbox{#1}\\label{guide:#1} & #2 & #3 \\\\}\n\\newcommand{\\note}[1]{\\emph{#1}}\n\\newcommand{\\gap}{ & & \\\\}\n\\begin{document}\n').meta;
  assert.deepEqual(Object.keys(meta.rowMacros).sort(), ['gap', 'trow'], 'a macro that writes no & and no \\\\ is not one of them');
  const src = '\\begin{tabular}{lll}\n\\toprule\nA & B & C \\\\\n\\midrule\n\\trow{H1}{where, \\note{x}}{ what to do }\n% \\trow{no}{no}{no}\n\\trow{H2}{}{two}\\gap\n\\bottomrule\n\\end{tabular}';
  const m = tabularModel(src, meta.rowMacros);
  const at = (c) => (c.from == null ? null : src.slice(c.from, c.to));
  assert.deepEqual(m.rows.map((r) => r.cells.map(at)), [['A', 'B', 'C'], ['H1', 'where, \\note{x}', 'what to do'], ['H2', '', 'two'], [null, null, null]]);
  assert.deepEqual(m.rows[1].cells.map((c) => c.tex), ['\\taskbox{H1}\\label{guide:H1}', 'where, \\note{x}', 'what to do']);
  assert.equal(m.rows[0].cells[0].tex, undefined, 'a row written in the table is read as before');
  assert.equal(m.bottom, 'heavy');
  // a row is added after the call that wrote the one above, as another call; after a row of the table's own, as before
  assert.equal(src.slice(0, m.rows[1].end).endsWith('{ what to do }'), true);
  assert.equal(m.rows[1].add, '\\trow{}{}{}');
  assert.equal(m.rows[0].add, undefined);
  assert.equal(src.slice(0, m.rows[0].end).endsWith('A & B & C \\\\'), true);
  const html = tabularHtml(src, { meta });
  assert.equal((html.match(/<tr/g) || []).length, 4);
  assert.equal((html.match(/data-c=/g) || []).length, 9, 'the cells of a macro without arguments have nothing to edit');
  assert.ok(!html.replace(/<[^>]*>/g, '').includes('trow'), 'no call is left as text');
  assert.ok(html.includes('data-add="\\trow{}{}{}"'));
  assert.equal(tabularModel(src).rows.length, 2, 'without the macros the table is read as it was');
});

test('column specs: cap repeats, zero repeats, and immediate brace args', () => {
  const huge = tabularModel('\\begin{tabular}{*{999999}{l}}\na \\\\\n\\end{tabular}');
  assert.equal(huge.cols.length, 256);
  const zero = tabularModel('\\begin{tabular}{*{0}{l}c}\na \\\\\n\\end{tabular}');
  assert.deepEqual(zero.cols, ['center']);
  const spaced = tabularModel('\\begin{tabular}{@ l p {3cm} c}\na & b & c \\\\\n\\end{tabular}');
  assert.deepEqual(spaced.cols, ['left', 'para', 'center']);
});

test('modelOf: header whitespace, math delimiters, stray braces, booktabs rules, and \\verb in cells', () => {
  const spaced = '\\begin{tabularx} {\\textwidth} [t] {l X}\nA & B \\\\\n\\end{tabularx}';
  const sm = tabularModel(spaced);
  assert.deepEqual(sm.cols, ['left', 'para']);
  assert.deepEqual(cellsOf(spaced), [['A', 'B']]);

  const mathSrc = [
    '\\begin{tabular}{ll}',
    '$$a & b$$ & $\\$5 & x$ \\\\',
    '\\(u & v\\) & \\[p & q \\\\ r & s\\] \\\\',
    'a} & \\verb|50%| \\\\',
    '\\cmidrule[0.5pt](lr){1-2}',
    '\\specialrule{1pt}{2pt}{3pt}',
    '{Header} & Val',
    '% \\bottomrule',
    '\\end{tabular}',
  ].join('\n');
  const mm = tabularModel(mathSrc);
  assert.deepEqual(cellsOf(mathSrc), [
    ['$$a & b$$', '$\\$5 & x$'],
    ['\\(u & v\\)', '\\[p & q \\\\ r & s\\]'],
    ['a}', '\\verb|50%|'],
    ['{Header}', 'Val'],
  ]);
  assert.equal(mm.rows[3].rule, 'light');
  assert.equal(mm.bottom, null, 'commented \\bottomrule is ignored');

  const notEnd = '\\begin{tabular}{ll}\na & b\\bottomrule \\\\\nc & d\\bottomrule % note\n\\end{tabular}';
  const nm = tabularModel(notEnd);
  assert.equal(cellsOf(notEnd)[0][1], 'b\\bottomrule', 'RULE_END_RE does not run on rows ending in \\\\');
  assert.equal(cellsOf(notEnd)[1][1], 'd');
  assert.equal(nm.bottom, 'heavy');
});

test('row macros: escapes, comments, \\verb, and editable empty first cell', () => {
  const macros = {
    trow: { n: 2, body: '#1 & #2 \\\\' },
    esc: { n: 1, body: '\\#1 & ##1 & #0 & #1 \\\\' },
  };
  const src = [
    '\\begin{tabular}{ll}',
    '\\toprule',
    '\\trow{}{b}',
    'x & y \\\\trow{no}{no} \\\\\\trow{p}{q}',
    '\\verb|\\trow{no}{no}| & z \\\\',
    '50\\% \\trow{ok}{yes}',
    '50\\\\% \\trow{no}{no}',
    '\\verb|%| \\trow{after}{verb}',
    '\\bottomrule',
    '\\end{tabular}',
  ].join('\n');
  const m = tabularModel(src, macros);
  const c0 = m.rows[0].cells[0];
  assert.notEqual(c0.from, null, 'empty first cell of \\trow{}{b} is editable');
  assert.equal(src.slice(0, c0.from) + 'a' + src.slice(c0.to), src.replace('\\trow{}{b}', '\\trow{a}{b}'));
  assert.deepEqual(m.rows.map((r) => r.cells.map((c) => c.tex ?? src.slice(c.from, c.to))), [
    ['', 'b'],
    ['x', 'y'],
    ['trow{no}{no}'],
    ['p', 'q'],
    ['\\verb|\\trow{no}{no}|', 'z'],
    ['50\\% ok', 'yes'],
    ['50'],
    ['\\verb|%| after', 'verb'],
  ]);

  const escSrc = '\\begin{tabular}{llll}\n\\esc{val}\n\\end{tabular}';
  const em = tabularModel(escSrc, macros);
  assert.deepEqual(em.rows[0].cells.map((c) => c.tex), ['\\#1', '#1', '#0', 'val']);
  assert.equal(escSrc.slice(em.rows[0].cells[3].from, em.rows[0].cells[3].to), 'val');
});

test('nested tabular, nested $ inside \\text{...}, and \\verb|\\end{tabular}| stay intact in cells', () => {
  const src = [
    '\\begin{tabular}{ll}',
    '\\begin{tabular}{cc} a & b \\\\ c & d \\end{tabular} & right \\\\',
    '$x \\text{ for $y & z$}$ & after \\\\',
    '\\verb|\\end{tabular}| & last \\\\',
    '\\end{tabular}',
  ].join('\n');
  const m = tabularModel(src);
  assert.equal(m.rows.length, 3);
  assert.deepEqual(m.rows.map((r) => r.cells.map((c) => src.slice(c.from, c.to).trim())), [
    ['\\begin{tabular}{cc} a & b \\\\ c & d \\end{tabular}', 'right'],
    ['$x \\text{ for $y & z$}$', 'after'],
    ['\\verb|\\end{tabular}|', 'last'],
  ]);
});
