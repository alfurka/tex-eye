// What the preamble pulls in (lib/project.js): files named by \input, the files those name,
// and packages kept beside the root file. Macros and bibliographies in them reach the editor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import project from '../lib/project.js';
import { scan } from '../src/webview/latex.js';

/** A project in a fresh directory: files is { 'relative/path': text }. */
function make(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-project-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const rel in files) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, files[rel]);
  }
  return dir;
}
const gather = (dir, name = 'main.tex', opts) => project.gatherExternal(path.join(dir, name), fs.readFileSync(path.join(dir, name), 'utf8'), opts);
const rel = (dir, files) => files.map((f) => path.relative(dir, f).split(path.sep).join('/'));

test('an \\input in the preamble is followed into the files it names in turn', async (t) => {
  const main = '\\documentclass{article}\n\\input{macros/coefficients.tex}\n\\begin{document}\nOur estimate is \\CoefThree{}.\n\\end{document}\n';
  const dir = make(t, {
    'main.tex': main,
    'macros/coefficients.tex': '% collected by hand\n\\input{macros/reg_coef.txt}\n% \\input{macros/old.txt}\n',
    'macros/reg_coef.txt': '\\newcommand{\\CoefThree}{$0.191$}\n',
    'macros/old.txt': '\\newcommand{\\Old}{1}\n',
  });
  const ext = await gather(dir);
  assert.deepEqual(rel(dir, ext.preambleFiles), ['macros/coefficients.tex', 'macros/reg_coef.txt']);     // not the one commented out
  const s = scan(main, { rootPreamble: ext.rootPreamble });
  assert.equal(s.meta.textMacros.CoefThree, '$0.191$');
  assert.equal(s.meta.textMacros.Old, undefined);
  assert.ok(!ext.rootPreamble.includes('\\documentclass'), 'the preamble the editor already has is not sent twice');
});

test('a package kept beside the root file is read: its \\addbibresource and its macros', async (t) => {
  const main = '\\documentclass{article}\n\\usepackage{amsmath, style/references}\n\\usepackage[margin=1in]{geometry}\n\\begin{document}\n\\parencite{author2020} \\journal\n\\printbibliography\n\\end{document}\n';
  const dir = make(t, {
    'main.tex': main,
    'style/references.sty': '\\ProvidesPackage{style/references}\n\\RequirePackage[style=apa]{biblatex}\n\\RequirePackage{style/names}\n\\addbibresource{reference.bib}\n',
    'style/names.sty': '\\newcommand{\\journal}{Journal of Tests}\n',
    'reference.bib': '@article{author2020,\n  author = {Author, Ann},\n  title = {A Title},\n  journal = {Journal},\n  year = {2020}\n}\n',
  });
  const ext = await gather(dir);
  assert.deepEqual(rel(dir, ext.preambleFiles), ['style/references.sty', 'style/names.sty']);              // amsmath, geometry, biblatex: not here
  assert.deepEqual([ext.bib.author2020.a, ext.bib.author2020.y], ['Author', '2020']);
  assert.equal(scan(main, { rootPreamble: ext.rootPreamble }).meta.textMacros.journal, 'Journal of Tests');
});

test('a file stands where TeX reads it; one that pulls itself in is read once', async (t) => {
  const dir = make(t, {
    'main.tex': '\\documentclass{article}\n\\input{a}\n\\begin{document}\n\\who\n\\end{document}\n',
    'a.tex': '\\newcommand{\\who}{first}\n\\input{b}\n\\renewcommand{\\who}{last}\n',
    'b.tex': '\\renewcommand{\\who}{middle}\n\\input{a}\n',
  });
  const ext = await gather(dir);
  assert.deepEqual(rel(dir, ext.preambleFiles), ['a.tex', 'b.tex']);
  const at = (s) => ext.rootPreamble.indexOf(s);
  assert.ok(at('{first}') < at('{middle}') && at('{middle}') < at('{last}'), ext.rootPreamble);
  assert.equal(scan('\\begin{document}\n\\who\n', { rootPreamble: ext.rootPreamble }).meta.textMacros.who, 'last');
});

test('a chapter of a larger document sees what the root file\'s preamble pulls in', async (t) => {
  const dir = make(t, {
    'main.tex': '\\documentclass{article}\n\\usepackage{local}\n\\input{macros}\n\\begin{document}\n\\input{sections/intro}\n\\end{document}\n',
    'local.sty': '\\addbibresource{refs.bib}\n',
    'macros.tex': '\\input{numbers}\n',
    'numbers.tex': '\\newcommand{\\nObs}{11,672}\n',
    'refs.bib': '@book{key1, author = {Writer, W.}, title = {Book}, year = 1999}\n',
    'sections/intro.tex': 'We use \\nObs{} cells \\citep{key1}.\n',
  });
  const ext = await gather(dir, 'sections/intro.tex');
  assert.deepEqual(rel(dir, ext.preambleFiles), ['local.sty', 'macros.tex', 'numbers.tex']);
  assert.ok(ext.rootPreamble.includes('\\documentclass{article}'), 'the root file\'s own preamble comes along');
  assert.equal(scan('We use \\nObs{}.', { rootPreamble: ext.rootPreamble }).meta.textMacros.nObs, '11,672');
  assert.equal(ext.bib.key1.y, '1999');
});

test('a file open in the editor is read from there, unsaved changes included', async (t) => {
  const dir = make(t, {
    'main.tex': '\\documentclass{article}\n\\input{macros}\n\\begin{document}\n\\x\n\\end{document}\n',
    'macros.tex': '\\newcommand{\\x}{saved}\n',
  });
  const overlay = (p) => (p === path.join(dir, 'macros.tex') ? '\\newcommand{\\x}{typed}\n' : null);
  const ext = await gather(dir, 'main.tex', { overlay });
  assert.ok(ext.rootPreamble.includes('{typed}') && !ext.rootPreamble.includes('{saved}'));
});

test('a package\'s redefinition that KaTeX cannot run leaves the command it replaces working', async () => {
  const { setMacros, renderMath, isMathError } = await import('../src/webview/render.js');
  const s = scan([
    '\\renewcommand{\\small}{\\fontsize{9}{11}\\selectfont}',     // as in a poster package: nothing KaTeX knows
    '\\renewcommand{\\epsilon}{\\varepsilon}',                    // the usual one, and wanted
    '\\newcommand{\\R}{\\mathbb{R}}', '\\renewcommand{\\R}{\\mathcal{R}}',
    '\\begin{document}', 'x', '',
  ].join('\n'));
  setMacros(s.meta.defs, s.meta);
  assert.ok(!isMathError(renderMath('\\small x', false)), '\\small is still KaTeX\'s');
  assert.ok(renderMath('\\epsilon', false).includes('ε'), '\\epsilon is \\varepsilon');
  assert.ok(renderMath('\\R', false).includes('mathcal'), 'a macro redefined later is the later one');
  setMacros([], null);
});

test('a file is not taken for a document of its own because a comment in it says \\documentclass', async (t) => {
  const dir = make(t, {
    'main.tex': '\\documentclass{article}\n\\input{header}\n\\begin{document}\n\\input{tables/one}\n\\input{other}\n\\end{document}\n',
    'header.tex': '% Use with:\n%   \\documentclass[12pt]{article}\n\\newcommand{\\x}{1}\n',
    'tables/one.tex': '% \\documentclass{standalone} to compile alone\n\\begin{tabular}{l}\nA \\\\\n\\end{tabular}\n',
    'other.tex': '\\documentclass{article}\n\\begin{document}\nAnother paper.\n\\end{document}\n',
  });
  const ext = await gather(dir);
  assert.ok(ext.rootPreamble.includes('\\newcommand{\\x}{1}'));
  assert.deepEqual(Object.keys(ext.inputs), ['tables/one']);        // the other paper is not part of this one
});

test('a package that redefines \\documentclass in a macro of its own is still read', async (t) => {
  const dir = make(t, {
    'main.tex': '\\documentclass{article}\n\\usepackage{house}\n\\begin{document}\n\\who\n\\end{document}\n',
    'house.sty': '\\usetikzlibrary{arrows.meta}\n\\newcommand{\\who}{me}\n'
      + '\\newcommand{\\hiddeninput}[1]{\\setbox0=\\vbox{\\renewcommand{\\documentclass}[2][]{}\\input{#1}}}\n',
  });
  const ext = await gather(dir);
  assert.deepEqual(rel(dir, ext.preambleFiles), ['house.sty']);
  const meta = scan('\\begin{document}\n\\who\n', { rootPreamble: ext.rootPreamble }).meta;
  assert.equal(meta.textMacros.who, 'me');
  assert.ok(meta.tikzSetup.includes('\\usetikzlibrary{arrows.meta}'), 'and its TikZ libraries reach a picture');
});

test('corporate BibTeX authors in braces with "and" stay intact', () => {
  const bib = {};
  project.parseBib('@techreport{wb2024,\n  author = {{World Bank and IMF}},\n  title = {Outlook},\n  year = {2024}\n}\n', bib);
  assert.equal(bib.wb2024.a, 'World Bank and IMF');
});

test('BibTeX parser handles examples/refs.bib, @string/#, () entries, comments, names, and prevents shadowing/leakage', () => {
  const refs = {};
  project.parseBib(fs.readFileSync(new URL('../examples/refs.bib', import.meta.url), 'utf8'), refs);
  assert.deepEqual(Object.keys(refs), ['card1994', 'neumark2008', 'dube2010', 'cengiz2019', 'uncited2020']);
  assert.equal(refs.card1994.r, "Card, David, and Alan B. Krueger. 1994. ``Minimum Wages and Employment: A Case Study of the Fast-Food Industry in {New Jersey} and {Pennsylvania}.'' \\emph{American Economic Review} 84 (4): 772--793.");

  const out = {};
  project.parseBib([
    '% @article{ghost1, author = {G}, year = {1900}}',
    '@comment{ @article{ghost2, author = {G}, year = {1901}} }',
    '@comment( nested (parens) @article{ghost3, author = {G}, year = {1902}} )',
    '@preamble{"\\noop{}"}',
    '@string{p = {American }} @string{aer = p # "Economic Review"}',
    '@article{s24, abstract = {author = {Fake, X} and year = {1900}}, author = {Real, Alice}, title = {T}, journal = aer, year = {2024}}',
    'Stray prose: year = {1999}, journal = {Leak}',
    '@article(p22, author = "Kelly, Kelly and {Jean} {Dupont}", title = {Note (1)}, journal = "J. " # {Tests}, year = 2022)',
    '@article{Smith(2020), author = {Smith, S.}, title = {Parens Key}, year = {2020}}',
    '@misc{c23, author = {{Acme, Inc.} Research}, title = {R}, year = {2023}}',
  ].join('\n'), out);
  assert.deepEqual(Object.keys(out).sort(), ['Smith(2020)', 'c23', 'p22', 's24']);
  assert.deepEqual([out.s24.a, out.s24.y], ['Real', '2024']);
  assert.ok(out.s24.r.includes('\\emph{American Economic Review}') && !out.s24.r.includes('Leak'));
  assert.equal(out.p22.a, 'Kelly and {Dupont}');
  assert.ok(out.p22.r.startsWith('Kelly, Kelly, and {Jean} {Dupont}. 2022.') && out.p22.r.includes('\\emph{J. Tests}'));
  assert.equal(out.c23.a, 'Research');
  assert.equal(project.formatReference('book', 'title = {Solo}, publisher = {Press}', 'Ada Lovelace', '1843'), 'Lovelace, Ada. 1843. \\emph{Solo}. Press.');
});

test('parseAux handles nested braces and preserves \\nobreakspace and \\ ', () => {
  const aux = {};
  project.parseAux([
    '\\newlabel{sec:a}{{\\textbf{\\textit{1}}}{2}}',
    '\\newlabel{sec:a@cref}{{[section][1][]1}{[1][2][]2}}',
    '\\newlabel{eq:1}{{\\textup{\\tagform@{2.1}}}{4}{Eq}{equation.2.1}{}}',
    '\\newlabel{tab:1}{{A\\nobreakspace {}1}{3}}',
    '\\newlabel{sec:2}{{Section\\ 2}{5}}',
  ].join('\n'), aux);
  assert.deepEqual(aux, { 'sec:a': '1', 'eq:1': '2.1', 'tab:1': 'A 1', 'sec:2': 'Section 2' });
});

test('stripComments backslash parity, findRoot edge cases, and gatherInputs cycles/proto names', async (t) => {
  const dir = make(t, {
    'main.tex': '% !TEX root = main.tex\n\\documentclass{article}\n\\begin{document}\nLine \\\\% \\input{skip}\n100\\% \\input{constructor}\n\\input{a}\n\\input{a.tex}\n\\input{c}\n\\input{main}\n\\input{sections/a.ltx}\n\\end{document}\n',
    'decoy.tex': '\\documentclass{article}\n\\begin{document}\n\\input{data}\n\\end{document}\n',
    'skip.tex': 'Skip\n',
    'constructor.tex': 'Proto!\n',
    'a.tex': 'A \\input{b}\n',
    'b.tex': 'B \\input{./a}\n',
    'c.tex': 'C \\input{./b}\n',
    'sections/a.ltx': '% \\documentclass{article}\n% \\begin{document}\nChapter.\n',
    'sections/sub.tex': '% !TEX root = ../main.tex\n\\documentclass[../main.tex]{subfiles}\n\\begin{document}\nSub.\n\\end{document}\n',
    'sections/late.tex': '\\documentclass{article}\n\\begin{document}\n% !TEX root = ../main.tex\n\\end{document}\n',
    'sections/dir.tex': '% !TEX root = .\nText.\n',
  });
  const ext = await gather(dir);
  assert.deepEqual(Object.keys(ext.inputs).sort(), ['./b', 'a', 'a.tex', 'b', 'c', 'constructor', 'sections/a.ltx']);
  assert.equal(ext.inputs['a.tex'], 'A \\input{b}\n');
  assert.equal(ext.inputs['./b'], 'B \\input{./a}\n');
  assert.equal(ext.inputs.constructor, 'Proto!\n');
  const rootOf = (f) => project.findRoot(path.join(dir, f), fs.readFileSync(path.join(dir, f), 'utf8'));
  assert.equal(await rootOf('main.tex'), null);
  assert.equal(await rootOf('sections/a.ltx'), path.join(dir, 'main.tex'));
  assert.equal(await rootOf('sections/sub.tex'), path.join(dir, 'main.tex'));
  assert.equal(await rootOf('sections/late.tex'), null);
  assert.equal(await rootOf('sections/dir.tex'), null);
});

test('gatherExternal ignores commented \\begin{document}, consults overlay, breaks on first bib match, and caches aux/bib', async (t) => {
  const dir = make(t, {
    'main.tex': '\\documentclass{article}\n% \\begin{document}\n\\newcommand{\\disk}{1}\n\\addbibresource{refs.bib}\n\\begin{document}\n\\input{sections/ch1}\n\\end{document}\n',
    'sections/ch1.tex': 'Ch \\cite{k1}.\n',
    'refs.bib': '@article{k1, author = {Root, R.}, title = {Root}, year = {2020}}\n',
    'sections/refs.bib': '@article{k2, author = {Local, L.}, title = {Ignored}, year = {2021}}\n',
    'main.aux': '\\newlabel{sec:one}{{1}{1}}\n',
  });
  const ext1 = await gather(dir, 'sections/ch1.tex');
  assert.ok(ext1.rootPreamble.includes('\\disk'));
  assert.deepEqual([ext1.bib.k1.a, ext1.bib.k2, ext1.aux['sec:one']], ['Root', undefined, '1']);

  ext1.bib.k1.a = 'MUTATED';
  assert.equal((await gather(dir, 'sections/ch1.tex')).bib.k1.a, 'Root');

  const overlay = (p) => (p === path.join(dir, 'main.tex')
    ? '\\documentclass{article}\n\\newcommand{\\live}{1}\n\\addbibresource{refs.bib}\n\\begin{document}\n\\input{sections/ch1}\n\\end{document}\n'
    : p === path.join(dir, 'refs.bib') ? '@article{k1, author = {Overlay, O.}, title = {Live}, year = {2025}}\n' : null);
  const extOv = await gather(dir, 'sections/ch1.tex', { overlay });
  assert.ok(extOv.rootPreamble.includes('\\live'));
  assert.deepEqual([extOv.bib.k1.a, extOv.bib.k1.y], ['Overlay', '2025']);
  assert.equal((await gather(dir, 'sections/ch1.tex')).bib.k1.a, 'Root');

  fs.writeFileSync(path.join(dir, 'main.aux'), '\\newlabel{sec:one}{{99}{1}}\n');
  fs.writeFileSync(path.join(dir, 'refs.bib'), '@article{k1, author = {Updated, U.}, title = {Updated Entry}, year = {2026}}\n');
  const ext3 = await gather(dir, 'sections/ch1.tex');
  assert.deepEqual([ext3.aux['sec:one'], ext3.bib.k1.a, ext3.bib.k1.y], ['99', 'Updated', '2026']);

  // Same-size immediate rewrite (racy mtime) must not return stale cached values
  fs.writeFileSync(path.join(dir, 'main.aux'), '\\newlabel{sec:one}{{88}{1}}\n');
  const ext4 = await gather(dir, 'sections/ch1.tex');
  assert.equal(ext4.aux['sec:one'], '88');
});

test('gatherExternal expands placeholders in outDir and auxDir', async (t) => {
  const dir = make(t, {
    'paper/main.tex': '\\documentclass{article}\n\\begin{document}\nHi\n\\end{document}\n',
    'paper/build/out/main.aux': '\\newlabel{eq:out}{{4.1}{1}}\n',
    'aux-cache/main.aux': '\\newlabel{sec:aux}{{7}{2}}\n',
  });
  const ext = await gather(dir, 'paper/main.tex', {
    outDir: '%DIR%/build/out',
    auxDir: '%WORKSPACE_FOLDER%/aux-cache',
    workspaceDir: dir,
  });
  assert.deepEqual(ext.aux, { 'eq:out': '4.1', 'sec:aux': '7' });
});
