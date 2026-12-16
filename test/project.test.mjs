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
function make(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-project-'));
  for (const rel in files) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, files[rel]);
  }
  return dir;
}
const gather = (dir, name = 'main.tex', opts) => project.gatherExternal(path.join(dir, name), fs.readFileSync(path.join(dir, name), 'utf8'), opts);
const rel = (dir, files) => files.map((f) => path.relative(dir, f).split(path.sep).join('/'));

test('an \\input in the preamble is followed into the files it names in turn', async () => {
  const main = '\\documentclass{article}\n\\input{macros/coefficients.tex}\n\\begin{document}\nOur estimate is \\CoefThree{}.\n\\end{document}\n';
  const dir = make({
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

test('a package kept beside the root file is read: its \\addbibresource and its macros', async () => {
  const main = '\\documentclass{article}\n\\usepackage{amsmath, style/references}\n\\usepackage[margin=1in]{geometry}\n\\begin{document}\n\\parencite{author2020} \\journal\n\\printbibliography\n\\end{document}\n';
  const dir = make({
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

test('a file stands where TeX reads it; one that pulls itself in is read once', async () => {
  const dir = make({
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

test('a chapter of a larger document sees what the root file\'s preamble pulls in', async () => {
  const dir = make({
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

test('a file open in the editor is read from there, unsaved changes included', async () => {
  const dir = make({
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

test('a file is not taken for a document of its own because a comment in it says \\documentclass', async () => {
  const dir = make({
    'main.tex': '\\documentclass{article}\n\\input{header}\n\\begin{document}\n\\input{tables/one}\n\\input{other}\n\\end{document}\n',
    'header.tex': '% Use with:\n%   \\documentclass[12pt]{article}\n\\newcommand{\\x}{1}\n',
    'tables/one.tex': '% \\documentclass{standalone} to compile alone\n\\begin{tabular}{l}\nA \\\\\n\\end{tabular}\n',
    'other.tex': '\\documentclass{article}\n\\begin{document}\nAnother paper.\n\\end{document}\n',
  });
  const ext = await gather(dir);
  assert.ok(ext.rootPreamble.includes('\\newcommand{\\x}{1}'));
  assert.deepEqual(Object.keys(ext.inputs), ['tables/one']);        // the other paper is not part of this one
});

test('a package that redefines \\documentclass in a macro of its own is still read', async () => {
  const dir = make({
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
