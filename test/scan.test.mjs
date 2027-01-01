// Scanner and numbering against the demo paper. The expected numbers are what pdflatex
// writes to demo.aux, so this checks the live numbering against a real TeX run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { scan, number, splitRows } from '../src/webview/latex.js';

const text = fs.readFileSync(new URL('../examples/demo.tex', import.meta.url), 'utf8');
const sc = scan(text);
const num = number(text, sc);
const count = (type) => sc.tokens.filter((t) => t.type === type).length;

test('labels get the numbers LaTeX gives them', () => {
  const got = Object.fromEntries([...num.labels].map(([k, v]) => [k, v.text]));
  assert.deepEqual(got, {
    'eq:demand': '1', 'eq:profit': '2', 'def:eq': '1', 'lem:br': '1', 'eq:br': '3', 'prop:eq': '1',
    'eq:q': '4', 'eq:p': '5', 'eq:pi': '6', 'tab:n': '1', 'fig:br': '1',
  });
});

test('preamble: macros, theorem names, title block', () => {
  assert.deepEqual(sc.meta.defs.map((d) => d.name), ['\\R', '\\BR', '\\qstar', '\\argmax']);
  assert.match(sc.meta.defs[3].tex, /operatorname\*/);
  assert.equal(sc.meta.theorems.proposition.title, 'Proposition');
  assert.equal(sc.meta.theorems.proposition.style, 'plain');
  assert.equal(sc.meta.theorems.remark.style, 'definition');
  assert.equal(sc.meta.title, 'Cournot Competition in One Page');
});

test('structure tokens', () => {
  assert.equal(sc.tokens.filter((t) => t.type === 'section' && t.level === 1).length, 4);
  assert.equal(count('tabular'), 1);
  assert.equal(count('graphics'), 1);
  assert.equal(count('bibitem'), 2);
  assert.equal(count('cite'), 2);
  assert.equal(count('maketitle'), 1);
  assert.ok(count('math') > 40);
  assert.equal(sc.envs.filter((e) => e.name === 'proof').length, 2);
});

test('align rows are tagged individually and labels stripped', () => {
  const align = sc.tokens.find((t) => t.type === 'math' && t.env === 'align');
  assert.match(align.tex, /^\\begin\{align\*\}/);
  assert.deepEqual([...align.tex.matchAll(/\\tag\{(\d+)\}/g)].map((m) => m[1]), ['4', '5', '6']);
  assert.doesNotMatch(align.tex, /\\label/);
});

test('unfinished input never produces a token that runs past it', () => {
  for (const frag of ['$x', '\\begin{equation} a=b', '\\emph{open', '\\section{', '$$', '\\[ x', '\\( x', '\\begin{tabular}{ll} a & b']) {
    const s = scan('\\begin{document}\n' + frag + '\n\nNext paragraph with $y$ and \\[ z \\].\n');
    const math = s.tokens.filter((t) => t.type === 'math');
    assert.equal(math.length, 2, frag);
    assert.equal(math[0].to - math[0].from, 3, frag);
  }
  const s = scan('\\begin{document}\n\\[\n% \\] commented close\na + b\n\\]\n');
  const math = s.tokens.filter((t) => t.type === 'math');
  assert.equal(math.length, 1);
  assert.match(math[0].body ? '\\begin{document}\n\\[\n% \\] commented close\na + b\n\\]\n'.slice(math[0].body.from, math[0].body.to) : '', /a \+ b/);
});

test('splitRows ignores \\\\ inside nested environments and braces', () => {
  assert.equal(splitRows('a \\\\ \\begin{cases} x \\\\ y \\end{cases} \\\\ c').length, 3);
  assert.equal(splitRows('a & {b \\\\ c}').length, 1);
});

test('theorem counters: shared, numbered within sections, starred', () => {
  const src = [
    '\\documentclass{article}',
    '\\newtheorem{theorem}{Theorem}[section]',
    '\\newtheorem{lemma}[theorem]{Lemma}',
    '\\newtheorem*{claim}{Claim}',
    '\\numberwithin{equation}{section}',
    '\\begin{document}',
    '\\section{One}',
    '\\begin{theorem}\\label{a} x \\end{theorem}',
    '\\begin{lemma}\\label{b} x \\end{lemma}',
    '\\begin{claim} x \\end{claim}',
    '\\section{Two}\\label{s2}',
    '\\begin{lemma}\\label{c} x \\end{lemma}',
    '\\begin{equation}\\label{e} x \\end{equation}',
    '\\begin{enumerate} \\item one \\item two \\label{it} \\end{enumerate}',
    '\\end{document}',
  ].join('\n');
  const s2 = scan(src);
  const n2 = number(src, s2);
  const got = Object.fromEntries([...n2.labels].map(([k, v]) => [k, v.text]));
  assert.deepEqual(got, { a: '1.1', b: '1.2', s2: '2', c: '2.1', e: '2.1', it: '2' });
  assert.equal(s2.tokens.find((t) => t.type === 'begin' && t.env === 'claim').num, undefined);
});

// ---- examples/paper.tex: an applied paper with input tables, subfigures and an appendix.
// Expected numbers are again what pdflatex writes to paper.aux.
const paper = fs.readFileSync(new URL('../examples/paper.tex', import.meta.url), 'utf8');
const psc = scan(paper);
const pnum = number(paper, psc);

test('paper: floats, subfigures and the appendix are numbered as LaTeX numbers them', () => {
  const got = Object.fromEntries([...pnum.labels].map(([k, v]) => [k, v.text]));
  assert.deepEqual(got, {
    'sec:intro': '1', 'sec:results': '2', 'eq:main': '1', 'tab:main': '1', 'fig:trends_a': '1a',
    'fig:trends_b': '1b', 'fig:trends': '1', 'app:more': 'A', 'tab:robust': 'A1',
  });
  // a label after \caption inside threeparttable belongs to the table, not to the section
  assert.equal(pnum.labels.get('tab:main').name, 'Table');
  assert.equal(pnum.labels.get('app:more').name, 'Appendix');
});

test('paper: \\caption* is unnumbered, sub-captions get letters', () => {
  const caps = psc.tokens.filter((t) => t.type === 'style' && t.kind === 'caption');
  assert.deepEqual(caps.map((t) => t.num || t.sub || (t.star ? '*' : '?')), ['1', '(a)', '(b)', '1', '*', 'A1']);
});

test('paper: title block comes from the body, \\crefname from the preamble', () => {
  assert.match(psc.meta.title, /^Minimum Wages and Youth Employment\\thanks/);
  assert.match(psc.meta.author, /Jane Doe/);
  assert.equal(psc.meta.date, 'November 2026');
  assert.deepEqual(psc.meta.crefNames, { table: { c: 'Table' }, figure: { c: 'Figure' } });
});

test('paper: layout wrappers keep their text, table notes are not a bulleted list', () => {
  const s = scan('\\begin{document}\n\\multirow{2}{*}{Teen} \\parbox{5cm}{note} \\resizebox{\\textwidth}{!}{x}\n');
  const wraps = s.tokens.filter((t) => t.type === 'style');
  assert.deepEqual(wraps.map((t) => '\\begin{document}\n\\multirow{2}{*}{Teen} \\parbox{5cm}{note} \\resizebox{\\textwidth}{!}{x}\n'.slice(t.inner.from, t.inner.to)), ['Teen', 'note', 'x']);
  const item = psc.tokens.find((t) => t.type === 'item');
  assert.equal(item.notes, true);
});

test('counters: \\setcounter, \\addtocounter and \\the<counter> templates', () => {
  const src = [
    '\\begin{document}', '\\section{One}', '\\setcounter{equation}{4}',
    '\\begin{equation} a \\label{e5} \\end{equation}',
    '\\renewcommand{\\theequation}{S\\arabic{equation}}', '\\addtocounter{equation}{-5}',
    '\\begin{equation} b \\label{s1} \\end{equation}',
    '\\renewcommand{\\thefigure}{\\thesection.\\alph{figure}}',
    '\\begin{figure}\\caption{x}\\label{f}\\end{figure}', '',
  ].join('\n');
  const s = scan(src);
  const n = number(src, s);
  assert.deepEqual(Object.fromEntries([...n.labels].map(([k, v]) => [k, v.text])), { e5: '5', s1: 'S1', f: '1.a' });
});

test('numbering walks into \\input files; labels and citations in them count', () => {
  const src = [
    '\\documentclass{article}', '\\newcommand{\\nObs}{11,672}', '\\newcommand{\\edit}[1]{\\textcolor{blue}{#1}}',
    '\\renewcommand{\\thetable}{S\\arabic{table}}', '\\begin{document}',
    '\\input{sections/intro}', '\\begin{appendices}', '\\section{More}\\label{app}',
    '\\begin{table}\\caption{Here}\\label{t2}\\end{table}', '\\end{appendices}', 'We use \\nObs{} cells and \\edit{new text}.', '',
  ].join('\n');
  const inputs = { 'sections/intro': '\\section{Intro}\\label{sec}\nSee \\citet{k1}.\n\\input{tables/t1}\n', 'tables/t1': '\\begin{table}\\caption{There}\\label{t1}\\begin{tabular}{l}a\\end{tabular}\\end{table}' };
  const s = scan(src);
  const n = number(src, s, inputs);
  assert.deepEqual(Object.fromEntries([...n.labels].map(([k, v]) => [k, v.text])), { sec: '1', t1: 'S1', app: 'A', t2: 'S2' });
  assert.equal(n.labels.get('t1').pos, src.indexOf('\\input'));       // jumps to the \input line
  assert.deepEqual([...n.cited], ['k1']);
  assert.equal(s.meta.textMacros.nObs, '11,672');
  assert.equal(s.tokens.filter((t) => t.type === 'style' && t.name === 'edit').length, 1);
});

test('align: a commented-out \\nonumber does not count, a label waits for the next numbered row', () => {
  const src = '\\begin{document}\n\\begin{align}\n\\label{first} a &= b \\nonumber \\\\\n % &= c \\nonumber \\\\\n &= d \\\\\n e &= f \\label{second}\n\\end{align}\n';
  const s = scan(src);
  const n = number(src, s);
  assert.deepEqual(Object.fromEntries([...n.labels].map(([k, v]) => [k, v.text])), { first: '1', second: '2' });
});

test('title block: where \\title, \\author and \\date are written', () => {
  const at = (txt, s) => txt.slice(s.arg.from, s.arg.to);
  // demo.tex keeps them in the preamble, paper.tex after \begin{document}
  assert.equal(at(text, sc.titleSrc.title), 'Cournot Competition in One Page');
  assert.equal(at(text, sc.titleSrc.date), '\\today');
  assert.ok(sc.titleSrc.title.to <= sc.bodyFrom);
  assert.ok(psc.titleSrc.author.from >= psc.bodyFrom);
  assert.equal(at(paper, psc.titleSrc.date), 'November 2026');
  // a commented-out \title and \titleformat are not it; the optional argument is skipped
  const t2 = '% \\title{Old}\n\\title[Short]{New \\emph{one}}\n\\titleformat{x}\n\\begin{document}\n\\maketitle\n';
  const s2 = scan(t2);
  assert.equal(at(t2, s2.titleSrc.title), 'New \\emph{one}');
  assert.equal(s2.titleSrc.author, undefined);
});

test('expand() only expands known \\the<counter> names', () => {
  const src = [
    '\\begin{document}',
    '\\section{One}',
    '\\renewcommand{\\thetable}{\\textbf{S}\\theta\\arabic{table}}',
    '\\renewcommand{\\thefigure}{\\textnormal{F}\\therefore\\arabic{figure}}',
    '\\renewcommand{\\theequation}{\\thesection.\\arabic{equation}}',
    '\\begin{table}\\caption{T}\\label{t}\\end{table}',
    '\\begin{figure}\\caption{F}\\label{f}\\end{figure}',
    '\\begin{equation}x\\label{e}\\end{equation}',
    '\\end{document}',
  ].join('\n');
  const n = number(src, scan(src));
  assert.deepEqual(Object.fromEntries([...n.labels].map(([k, v]) => [k, v.text])), { t: 'S1', f: 'F1', e: '1.1' });
});

test('backslash parity in comments, \\begin{document}, bodyFrom, and env ends', () => {
  const doc = [
    '\\newcommand{\\keep}{ok}\\\\% \\newcommand{\\keep}{bad}',
    '\\\\% \\begin{document}',
    '\\% % \\begin{document}',
    '\\\\begin{document}',
    '\\% \\begin{document}',
    'Hello $x$',
    '\\begin{tabular}{l} \\verb|%| \\end{tabular}',
    '\\begin{equation}',
    '  % \\end{equation}',
    '  \\\\end{equation}',
    '  a = b \\\\% \\end{equation}',
    '\\end{equation}',
    '\\begin{tikzpicture}',
    '  % \\end{tikzpicture}',
    '  \\draw (0,0) -- (1,1);',
    '\\end{tikzpicture}',
    '\\begin{verbatim}',
    '% \\end{verbatim}',
    'after',
    '\\end{document}',
  ].join('\n');
  const s = scan(doc);
  assert.equal(s.meta.textMacros.keep, 'ok');
  const maths = s.tokens.filter((t) => t.type === 'math');
  assert.equal(maths.length, 2);
  assert.equal(doc.slice(maths[0].body.from, maths[0].body.to), 'x');
  assert.match(doc.slice(maths[1].body.from, maths[1].body.to), /a = b/);
  const tabs = s.tokens.filter((t) => t.type === 'tabular');
  assert.equal(tabs.length, 1);
  assert.match(doc.slice(tabs[0].from, tabs[0].to), /\\verb\|%\|.*\\end\{tabular\}$/);
  const verbs = s.tokens.filter((t) => t.type === 'verb');
  assert.equal(verbs.length, 2);
  assert.match(doc.slice(verbs[0].from, verbs[0].to), /\\draw/);
  assert.ok(!doc.slice(verbs[1].from, verbs[1].to).includes('after'), 'raw verbatim closes even after %');
});

test('math scanning: unclosed { mid-edit stays local, CRLF and \\\\\\n blank lines', () => {
  const s1 = scan('See $x^{2$ and $y = 1$ and $z = 2$.', { fragment: true });
  assert.deepEqual(
    s1.tokens.filter((t) => t.type === 'math').map((t) => 'See $x^{2$ and $y = 1$ and $z = 2$.'.slice(t.body.from, t.body.to)),
    ['x^{2', 'y = 1', 'z = 2'],
  );

  for (const frag of ['$x\\\n\nNext $y$', '$x\r\n  \r\nNext $y$', '\\[ x\\\n\nNext $y$', '\\[ x\r\n\r\nNext $y$']) {
    const s = scan(frag, { fragment: true });
    const m = s.tokens.filter((t) => t.type === 'math');
    assert.equal(m.length, 1, frag);
    assert.equal(frag.slice(m[0].body.from, m[0].body.to), 'y', frag);
  }
});

test('math \\tag (single & multi-row), parity, trailing \\\\[6pt], and eqnarray &', () => {
  const src = [
    '\\begin{document}',
    '\\begin{equation} a = b \\tag{\\text{A}} \\label{e1} \\end{equation}',
    '\\begin{equation*} c = d \\tag{B} \\label{e2} \\end{equation*}',
    '\\begin{multline*} e \\\\ f \\tag{\\text{M}} \\label{e3} \\end{multline*}',
    '\\begin{equation} g = h \\\\nonumber \\label{e4} \\end{equation}',
    '\\begin{align}',
    '  x &= 1 \\tag{\\text{T}} \\label{e5} \\\\[12pt]',
    '  y &= 2 \\\\[6pt]',
    '\\end{align}',
    '\\begin{equation} u = v \\tag{A \\end{equation}',
    '\\begin{eqnarray}',
    '  \\text{A \\& B} & = & \\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix} \\label{e6}',
    '\\end{eqnarray}',
    '\\end{document}',
  ].join('\n');
  const s = scan(src);
  const n = number(src, s);
  assert.deepEqual(Object.fromEntries([...n.labels].map(([k, v]) => [k, v.text])), {
    e1: 'A', e2: 'B', e3: 'M', e4: '1', e5: 'T', e6: '3',
  });
  const align = s.tokens.find((t) => t.type === 'math' && t.env === 'align');
  assert.deepEqual([...align.tex.matchAll(/\\tag\{(\d+)\}/g)].map((m) => m[1]), ['2']);
  assert.ok(align.tex.includes('\\\\[12pt]'), 'explicit vertical row spacing is preserved');
  const eqna = s.tokens.find((t) => t.type === 'math' && t.env === 'eqnarray');
  assert.match(eqna.tex, /A \\& B/);
  assert.match(eqna.tex, /1 & 2/);
  assert.equal(splitRows('a \\\\[6pt] b \\\\*[4pt]\n').length, 3);
  assert.equal(splitRows('\\end{x} a \\\\ b').length, 2);
});

test('\\input safety: prototype names, repeated includes, and metaSig invalidation', () => {
  const tbl = '\\begin{table}\\caption{T}\\begin{tabular}{l}a\\end{tabular}\\end{table}';
  const src = '\\begin{document}\n\\input{constructor}\n\\input{t}\n\\input{t}\n\\end{document}';
  const s = scan(src);
  number(src, s, { t: tbl });
  const ins = s.tokens.filter((t) => t.type === 'input');
  assert.equal(ins[0].sub, null);
  assert.equal(ins[1].sub.tokens.find((u) => u.kind === 'caption').num, '1');
  assert.equal(ins[2].sub.tokens.find((u) => u.kind === 'caption').num, '2');

  const frag = '\\st{x}';
  const d1 = '\\begin{document}\n\\input{f}\n\\end{document}';
  const d2 = '\\newcommand{\\st}{s.t.}\n\\begin{document}\n\\input{f}\n\\end{document}';
  const s1 = scan(d1), s2 = scan(d2);
  number(d1, s1, { f: frag });
  number(d2, s2, { f: frag });
  assert.equal(s1.tokens.find((t) => t.type === 'input').sub.tokens[0].kind, 'strike');
  assert.equal(s2.tokens.find((t) => t.type === 'input').sub.tokens[0].type, 'cs');
});

test('appendix restore, \\counterwithin*, \\numberwithin clearing \\the, \\subcaption, \\captionof', () => {
  const src = [
    '\\renewcommand{\\thesection}{\\Roman{section}}',
    '\\renewcommand{\\theequation}{S\\arabic{equation}}',
    '\\counterwithin*{equation}{section}',
    '\\begin{document}',
    '\\section{One}\\label{s1}',
    '\\begin{equation}a\\label{eq1}\\end{equation}',
    '\\begin{subappendices}',
    '\\section{App}\\label{a1}',
    '\\end{subappendices}',
    '\\section{Two}\\label{s2}',
    '\\begin{equation}b\\label{eq2}\\end{equation}',
    '\\numberwithin{equation}{section}',
    '\\renewcommand{\\theequation}[1]{#1}',
    '\\begin{equation}c\\label{eq3}\\end{equation}',
    '\\begin{figure}',
    '  \\caption{Main}',
    '  \\begin{minipage}{0.4\\textwidth}\\subcaption{Sub}\\label{sub}\\end{minipage}',
    '  \\captionof{listing}{Code}',
    '  \\label{main}',
    '\\end{figure}',
    '\\end{document}',
  ].join('\n');
  const s = scan(src);
  const n = number(src, s);
  assert.deepEqual(Object.fromEntries([...n.labels].map(([k, v]) => [k, v.text])), {
    s1: 'I', eq1: 'S1', a1: 'A', s2: 'II', eq2: 'S1', eq3: 'II.2', sub: '1a', main: '1',
  });
  assert.equal(n.labels.get('s2').name, 'Section');
  const listingCap = s.tokens.find((t) => t.name === 'captionof');
  assert.equal(listingCap.num, undefined);
});

test('scanner edge cases: RAW_ARGS, ENV_ARGS, verb in braces/scope, color parity, preamble cleanup', () => {
  const src = [
    '\\newcommand{\\foo}{old}',
    '\\renewcommand{\\foo}[1]{\\textbf{#1}}',
    '\\newcommand{\\opt}[2][X]{#1 + #2 + ##1 + #0}',
    '\\newcommand{\\vecp}[2]{\\begin{pmatrix}#1 \\\\ #2\\end{pmatrix}}',
    '\\newcommand{\\price}{$1 \\$ & 2$}',
    '\\newenvironment{myenv}{\\relax}{\\renewcommand{\\thesection}{BAD}}',
    '\\definecolor{c1}{HTML}{112233}',
    '\\providecolor{c1}{HTML}{FFFFFF}',
    '\\\\newcommand{\\ghost}{no}',
    '\\title@internal{No}',
    '\\begin{document}',
    '\\vspace{1em} [note]\\setcounter{table}{0} [x]',
    '\\begin{subfigure}[t][4cm]{0.45\\textwidth}\\end{subfigure}',
    '\\begin{multicols}{2}[Heading]\\end{multicols}',
    '\\textbf{a \\verb|}| b \\begin{verbatim} } \\end{verbatim} c}',
    '\\\\{\\color{c1} red \\verb|}| end}',
    '\\end{document}',
  ].join('\n');
  const s = scan(src);
  assert.equal(s.meta.textMacros.foo, undefined);
  assert.ok(s.meta.wrapMacros.foo);
  assert.equal(s.meta.defs.find((d) => d.name === '\\opt').tex, '{\\opt}[1]{X + #1 + ##1 + #0}');
  assert.equal(s.meta.rowMacros.vecp, undefined);
  assert.equal(s.meta.rowMacros.price, undefined);
  assert.equal(s.meta.the.section, undefined);
  assert.equal(s.meta.textMacros.ghost, undefined);
  assert.equal(s.meta.title, null);

  const vsp = s.tokens.find((t) => t.name === 'vspace');
  assert.equal(src.slice(vsp.from, vsp.to), '\\vspace{1em}');
  const sc2 = s.tokens.find((t) => t.name === 'setcounter');
  assert.equal(src.slice(sc2.from, sc2.to), '\\setcounter{table}{0}');
  assert.equal(sc2.target, 'table');

  const subf = s.tokens.find((t) => t.type === 'begin' && t.env === 'subfigure');
  assert.equal(subf.arg, '0.45\\textwidth');
  const mc = s.tokens.find((t) => t.type === 'begin' && t.env === 'multicols');
  assert.equal(src.slice(mc.from, mc.to), '\\begin{multicols}{2}');

  const bf = s.tokens.find((t) => t.name === 'textbf');
  assert.match(src.slice(bf.inner.from, bf.inner.to), /c$/);
  const cs = s.tokens.find((t) => t.type === 'colorsw');
  assert.equal(cs.color, '#112233');
  assert.ok(cs.open && cs.close);
  assert.equal(src.slice(cs.open.from, cs.close.to), '{\\color{c1} red \\verb|}| end}');

  // matchBracket skips % comments and bails on CRLF/indented blank lines; skipSpace handles CRLF
  const s3 = scan('\\section[a % ]\nb]\r\n{Title}\r\n\\section[unclosed\r\n  \r\n] next', { fragment: true });
  const secs = s3.tokens.filter((t) => t.type === 'section');
  assert.equal(secs.length, 1);
  assert.equal(secs[0].opt, 'a % ]\nb');
});

test('cached preamble does not leak body \\definecolor or \\title across scans', () => {
  const pre = '\\documentclass{article}\n\\definecolor{precol}{RGB}{1,2,3}\n\\begin{document}\n';
  const s1 = scan(pre + '\\definecolor{bodycol}{RGB}{9,8,7}\n\\title{Body Title}\nHi.\n\\end{document}');
  assert.ok(s1.meta.colors.precol);
  assert.ok(s1.meta.colors.bodycol);
  assert.equal(s1.meta.title, 'Body Title');
  const s2 = scan(pre + 'Plain.\n\\end{document}');
  assert.ok(s2.meta.colors.precol);
  assert.equal(s2.meta.colors.bodycol, undefined);
  assert.equal(s2.meta.title, null);
});

test('math scanning: nested $ inside \\text{...}, \\verb|\\end{tabular}|, and % comments in \\cite/\\cref/\\label', () => {
  const src = [
    '\\begin{document}',
    '$x = 1 \\text{ for $y > 0$}$ and \\(a \\text{ if \\(b\\)}\\).',
    '\\begin{tabular}{l}\\verb|\\end{tabular}| \\\\ next \\\\\\end{tabular}',
    '\\cite{k1, % old key\n k2} and \\cref{s1, % note\n s2}\\label{l1 % trailing\n}.',
    '\\end{document}',
  ].join('\n');
  const s = scan(src);
  const maths = s.tokens.filter((t) => t.type === 'math');
  assert.equal(maths.length, 2);
  assert.equal(src.slice(maths[0].from, maths[0].to), '$x = 1 \\text{ for $y > 0$}$');
  assert.equal(src.slice(maths[1].from, maths[1].to), '\\(a \\text{ if \\(b\\)}\\)');

  const tab = s.tokens.find((t) => t.type === 'tabular');
  assert.ok(tab && src.slice(tab.from, tab.to).includes('next'), src.slice(tab?.from, tab?.to));

  const cite = s.tokens.find((t) => t.type === 'cite');
  assert.deepEqual(cite.keys, ['k1', 'k2']);
  const ref = s.tokens.find((t) => t.type === 'ref');
  assert.deepEqual(ref.keys, ['s1', 's2']);
  const lbl = s.tokens.find((t) => t.type === 'label');
  assert.equal(lbl.key, 'l1');
});

test('child .tex file with rootPreamble does not apply late \\renewcommand{\\thetable} retroactively', () => {
  const child = [
    '\\begin{table}\\caption{First}\\label{t1}\\end{table}',
    '\\renewcommand{\\thetable}{A\\arabic{table}}',
    '\\begin{table}\\caption{Second}\\label{t2}\\end{table}',
  ].join('\n');
  for (const opts of [{ rootPreamble: '\\documentclass{article}' }, {}]) {
    const s = scan(child, opts);
    const n = number(child, s);
    assert.equal(n.labels.get('t1').text, '1');
    assert.equal(n.labels.get('t2').text, 'A2');
  }
});

test('\\renewcommand 0-arg alias (\\hat -> \\widehat) and colored parameterized math macros render cleanly', async () => {
  const { setMacros, renderMath, isMathError } = await import('../src/webview/render.js');
  const src = [
    '\\definecolor{navy}{HTML}{123456}',
    '\\renewcommand{\\hat}{\\widehat}',
    '\\newcommand{\\hi}[1]{\\textcolor{navy}{#1}}',
    '\\begin{document}x\\end{document}',
  ].join('\n');
  const s = scan(src);
  setMacros(s.meta.defs, s.meta);
  try {
    const hatHtml = renderMath('\\hat{xy}', false);
    assert.ok(!isMathError(hatHtml), hatHtml);
    assert.ok(hatHtml.includes('accent-body') || hatHtml.includes('svg'), hatHtml);
    const hiHtml = renderMath('\\hi{z}', false);
    assert.ok(!isMathError(hiHtml), hiHtml);
    assert.ok(hiHtml.includes('#123456'), hiHtml);
  } finally {
    setMacros([], null);
  }
});

test('KaTeX fallback shims render \\textsc, \\textsl, \\mathds, and \\mathbbm without error and allow document override', async () => {
  const { setMacros, renderMath, isMathError } = await import('../src/webview/render.js');
  setMacros([], null);
  const eq = '\\operatorname{MSE}(\\textsc{close-exog}) < \\operatorname{MSE}(\\textsc{close}) \\iff \\mathds{1} + \\mathbbm{1} + \\textsl{ok}';
  const html = renderMath(eq, true);
  assert.ok(!isMathError(html), html);
  assert.ok(html.includes('close-exog') && html.includes('ok'), html);

  const override = scan('\\renewcommand{\\textsc}[1]{\\mathbf{#1}}\n\\begin{document}x\\end{document}');
  setMacros(override.meta.defs, override.meta);
  try {
    const custom = renderMath('\\textsc{abc}', false);
    assert.ok(!isMathError(custom), custom);
    assert.ok(custom.includes('mathbf'), custom);
  } finally {
    setMacros([], null);
  }
});

