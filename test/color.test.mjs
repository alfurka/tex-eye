// Colors: xcolor's names, the colors a document defines, and what the scanner, the HTML
// converter and KaTeX are handed for \textcolor, \color, \hl and \colorbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scan } from '../src/webview/latex.js';
import { cssColor, findColor } from '../src/webview/color.js';
import { texToHtml, renderMath, setMacros, isMathError, withGlue, macroHtml, wrapParts, titleHtml, referencesHtml, renderGen } from '../src/webview/render.js';

test('named colors, models and mixes', () => {
  const css = (spec, model = null, meta = null) => cssColor(spec, model, meta);
  assert.equal(css('red'), '#ff0000');
  assert.equal(css('green'), '#00ff00');                 // xcolor's green, not the darker CSS one
  assert.equal(css('gray'), '#808080');
  assert.notEqual(css('Gray'), css('gray'));             // dvipsnames' Gray is 50% black ink: names are case-sensitive
  // dvipsnames are cmyk, drawn as a PDF viewer draws them rather than as 1 - c - k
  assert.equal(css('ForestGreen'), '#129f57');
  assert.equal(css('ForestGreen', null, { colors: {}, svgnames: true }), '#228b22');
  assert.equal(css('Crimson'), '#dc143c');               // svgnames only
  assert.equal(css('31,78,121', 'RGB'), '#1f4e79');
  assert.equal(css('1F4E79', 'HTML'), '#1f4e79');
  assert.equal(css('0, 0.5, 1', 'rgb'), '#0080ff');
  assert.equal(css('0.5', 'gray'), '#808080');
  assert.equal(css('0.6,1,1', 'hsb'), '#0066ff');
  assert.equal(css('red!50'), '#ff8080');                // with white
  assert.equal(css('red!60!black'), '#990000');
  assert.equal(css('accent!50', null, { colors: { accent: [0, 0, 1] } }), '#8080ff');
  for (const bad of [css('nosuchcolor'), css('red!x'), css('1,2', 'RGB'), css('xyz', 'HTML'), css('500', 'wave')]) assert.equal(bad, null);
});

const DOC = [
  '\\documentclass{article}', '\\usepackage[dvipsnames]{xcolor}',
  '\\newcommand{\\response}[1]{\\textcolor{responsecolor}{#1}}',     // the color is defined after the macro
  '\\newcommand{\\hugo}[1]{{\\color{uabgreen}\\bfseries #1}}',
  '\\newcommand{\\plain}[1]{\\textbf{#1}}',
  '\\definecolor{responsecolor}{RGB}{0, 90, 160}', '\\definecolor{uabgreen}{HTML}{1E6B52}', '\\colorlet{soft}{uabgreen!30}',
  '\\begin{document}',
  '\\textcolor{red}{a} \\textcolor[rgb]{0,0,1}{b} \\textcolor{BrickRed}{c} \\textcolor{nosuchcolor}{d}',
  '\\response{e} \\hugo{f} \\plain{g} \\hl{h} \\colorbox{soft}{i}',
  '{\\color{red} group} \\textbf{\\color{blue} arg} tail',
  '\\begin{quote}\\color{teal} quoted\\end{quote} after',
  '\\definecolor{late}{gray}{0.5}\\textcolor{late}{j} \\sethlcolor{pink}\\hl{k}',
  '\\end{document}', '',
].join('\n');

test('scanner: \\textcolor, the document\'s colors, and macros that color their argument', () => {
  const s = scan(DOC);
  const by = (name) => s.tokens.filter((t) => t.type === 'style' && t.name === name);
  assert.deepEqual(by('textcolor').map((t) => t.color), ['#ff0000', '#0000ff', '#c43119', null, '#808080']);
  assert.equal(DOC.slice(by('textcolor')[1].inner.from, by('textcolor')[1].inner.to), 'b');   // past the [rgb]
  assert.equal(by('response')[0].color, '#005aa0');
  assert.equal(by('hugo')[0].color, '#1e6b52');
  assert.equal(by('plain')[0].color, undefined);
  assert.deepEqual(by('hl').map((t) => t.bg), ['#ffff00', '#ffbfbf']);      // yellow, then \sethlcolor{pink}
  assert.equal(by('colorbox')[0].bg, cssColor('uabgreen!30', null, s.meta));
  assert.equal(DOC.slice(by('colorbox')[0].inner.from, by('colorbox')[0].inner.to), 'i');
});

test('scanner: \\color reaches the end of its group or environment', () => {
  const s = scan(DOC);
  const sw = s.tokens.filter((t) => t.type === 'colorsw');
  assert.deepEqual(sw.map((t) => [t.color, DOC.slice(t.to, t.scopeTo)]), [['#ff0000', ' group'], ['#0000ff', ' arg'], ['#008080', ' quoted']]);
  // {\color{red} group}: the braces belong to the command. \textbf{\color{blue} arg}: they are \textbf's.
  assert.equal(DOC.slice(sw[0].open.from, sw[0].close.to), '{\\color{red} group}');
  assert.equal(sw[1].open, undefined);
  assert.equal(sw[2].open, undefined);
  // without a group it runs to the end
  const f = scan('a \\color{red} b', { fragment: true });
  assert.equal(f.tokens[0].scopeTo, 15);
});

test('a document\'s own \\hl wins over soul\'s', () => {
  const s = scan('\\newcommand{\\hl}[1]{\\textcolor{purple}{#1}}\n\\begin{document}\n\\hl{x}\n');
  const t = s.tokens.find((u) => u.name === 'hl');
  assert.equal(t.color, '#bf0040');
  assert.equal(t.bg, undefined);
});

test('\\sout and \\st strike text through, and so does a macro built on them', () => {
  const src = '\\newcommand{\\cut}[1]{\\textcolor{red}{\\sout{#1}}}\n\\begin{document}\n\\sout{a} \\st{b} \\cut{c}\n';
  const s = scan(src);
  const by = (name) => s.tokens.find((t) => t.type === 'style' && t.name === name);
  assert.equal(by('sout').kind, 'strike');
  assert.equal(by('st').kind, 'strike');
  assert.deepEqual([by('cut').color, by('cut').strike], ['#ff0000', true]);
  assert.equal(texToHtml('\\sout{a} \\cut{c}', { meta: s.meta }), '<s>a</s> <span class="tv-color tv-strike" style="--tv-c:#ff0000;">c</span>');
  // \st defined by the document as "subject to" is that, not soul's strike-through
  const own = scan('\\newcommand{\\st}{s.t.}\n\\begin{document}\nmax \\st{} x\n');
  assert.equal(own.tokens.some((t) => t.kind === 'strike'), false);
  assert.equal(texToHtml('max \\st{} x', { meta: own.meta }), 'max s.t. x');
});

test('HTML for widgets: spans that nest, and close where the group does', () => {
  const span = (c) => `<span class="tv-color" style="--tv-c:${c};">`;
  assert.equal(texToHtml('a \\textcolor{red}{b \\textbf{c}} d'), `a ${span('#ff0000')}b <strong>c</strong></span> d`);
  assert.equal(texToHtml('{\\color{blue} d \\color{teal} e} f'), `${span('#0000ff')} d ${span('#008080')} e</span></span> f`);
  assert.equal(texToHtml('\\textbf{\\color{red} g} h'), `<strong>${span('#ff0000')} g</span></strong> h`);
  assert.equal(texToHtml('\\hl{x} \\colorbox{red}{y}'), '<span class="tv-bgc" style="--tv-b:#ffff00;">x</span> <span class="tv-bgc" style="--tv-b:#ff0000;">y</span>');
  assert.equal(texToHtml('\\textcolor{nosuchcolor}{x}'), 'x');
  const s = scan(DOC);
  assert.equal(texToHtml('\\response{x}', { meta: s.meta }), `${span('#005aa0')}x</span>`);
});

test('a comment macro shows what it prints: its font, and the text it writes around its argument', () => {
  const s = scan([
    '\\definecolor{ugared}{HTML}{BA0C2F}',
    '\\newcommand{\\hugo}[1]{\\textcolor{ugared}{\\textbf{[Hugo: #1]}}}',
    '\\newcommand{\\sw}[1]{{\\color{blue}\\bfseries [SW: #1]}}',      // a font switch reaches the end of its group
    '\\newcommand{\\todo}[1]{\\textbf{TODO:} #1}',
    '\\newcommand{\\via}[1]{\\hugo{#1}}',                            // a macro built on another one
    '\\newcommand{\\figref}[1]{Figure~\\ref{fig:#1}}',               // the argument is a key, not text
    '\\newcommand{\\twice}[1]{#1 and #1}',
    '\\begin{document}', '\\hugo{note} \\sw{note}', '',
  ].join('\n'));
  const by = (name) => s.tokens.find((t) => t.type === 'style' && t.name === name);
  assert.deepEqual([by('hugo').color, by('hugo').font], ['#ba0c2f', ['b']]);
  assert.deepEqual([by('sw').color, by('sw').font], ['#0000ff', ['b']]);
  const html = (tex) => texToHtml(tex, { meta: s.meta });
  const red = (x) => `<span class="tv-color" style="--tv-c:#ba0c2f;"><strong>${x}</strong></span>`;
  const blue = (x) => `<span class="tv-color" style="--tv-c:#0000ff;"><strong>${x}</strong></span>`;
  assert.equal(html('a \\hugo{note} b'), `a ${red('[Hugo: ')}${red('note')}${red(']')} b`);
  assert.equal(html('\\sw{note}'), `${blue('[SW: ')}${blue('note')}${blue(']')}`);
  assert.equal(html('\\todo{fix}'), '<strong>TODO:</strong> fix');
  assert.equal(html('\\via{note}').replace(/<[^>]*>/g, ''), '[Hugo: note]');
  assert.equal(html('\\figref{map} \\twice{x}'), 'map x');
  assert.equal(s.meta.wrapMacros.figref.tmpl, undefined);
});

test('math: KaTeX is given the color an xcolor name or a mix stands for', () => {
  const s = scan(DOC);
  setMacros(s.meta.defs, s.meta);
  const html = renderMath('\\textcolor{BrickRed}{a} + {\\color{uabgreen} b} + \\textcolor{red!60!black}{c}', false);
  assert.ok(!html.includes('tv-math-err'), 'a mix is not a KaTeX error');
  for (const c of ['#c43119', '#1e6b52', '#990000']) assert.ok(html.includes(`--tv-c:${c};`), c);
  setMacros([], null);
});

test('color models reject non-finite values, clamp outputs, and handle negative hsb hues', () => {
  for (const bad of [
    cssColor('Infinity,0,0', 'rgb'), cssColor('0,Infinity,0', 'RGB'), cssColor('-Infinity', 'gray'),
    cssColor('Infinity,0,0,0', 'cmyk'), cssColor('Infinity,1,1', 'hsb'),
    cssColor('red!Infinity!black'), cssColor('bad', null, { colors: { bad: [Infinity, 0, 0] } }),
  ]) assert.equal(bad, null);
  assert.deepEqual(findColor('2,-1,0.5', 'rgb'), [1, 0, 0.5]);
  assert.deepEqual(findColor('300,-5,0', 'RGB'), [1, 0, 0]);
  assert.deepEqual(findColor('2', 'gray'), [1, 1, 1]);
  // SWOP polynomial on pure yellow overshoots 255 in red unless clamped to [0, 1]
  assert.ok(findColor('0,0,1,0', 'cmyk').every((x) => x >= 0 && x <= 1));
  assert.equal(cssColor('-0.4,1,1', 'hsb'), cssColor('0.6,1,1', 'hsb'));
  assert.equal(cssColor('-0.9,1,1', 'hsb'), cssColor('0.1,1,1', 'hsb'));
  assert.equal(cssColor('0,2,-1', 'hsb'), '#000000');
});

test('renderMath isolates macros, handles color spacing/backslashes, and withGlue skips error spans', () => {
  setMacros([], null);
  renderMath('\\gdef\\leaked{99}\\leaked', false);
  assert.ok(isMathError(renderMath('\\leaked', false)), '\\gdef in renderMath must not leak');
  setMacros([{ name: '\\epsilon', tex: '{\\epsilon}{\\gdef\\leakedtwo{1}\\varepsilon}' }], null);
  assert.ok(isMathError(renderMath('\\leakedtwo', false)), '\\renewcommand test render must not leak');

  // signature: no newline collision, ignores hlColor/wrapMacros, falls back to colorSig
  assert.equal(setMacros([{ name: '\\a', tex: '{\\a}{1\n2}' }], null), true);
  assert.equal(setMacros([{ name: '\\a', tex: '{\\a}{1}' }, { name: '\\b', tex: '{\\b}{2}' }], null), true);
  const meta1 = { colors: { c: [1, 0, 0] }, svgnames: false, hlColor: '#ffff00', wrapMacros: { w: {} }, colorSig: 's1' };
  const meta2 = { colors: { c: [1, 0, 0] }, svgnames: false, hlColor: '#00ff00', wrapMacros: { w: { color: '#ff0000' } }, colorSig: 's2' };
  assert.equal(setMacros([], meta1), true);
  const g = renderGen;
  assert.equal(setMacros([], meta2), false);
  assert.equal(renderGen, g);
  assert.equal(setMacros([], { colorSig: 'a' }), true);
  assert.equal(setMacros([], { colorSig: 'b' }), true);

  setMacros([], null);
  assert.ok(renderMath('\\textcolor {red}{x}', false).includes('--tv-c:#ff0000;'));
  assert.ok(!renderMath('a \\\\textcolor{red}{x}', false).includes('--tv-c:#ff0000;'));
  assert.ok(renderMath('a \\\\\\textcolor{red}{x}', false).includes('--tv-c:#ff0000;'));

  const errHtml = renderMath('\\noSuchKatexCmd', false);
  assert.ok(isMathError(errHtml));
  const glued = withGlue(errHtml, '(', ').');
  assert.ok(glued.startsWith('<span class="tv-nowrap"><span class="tv-glue">(</span><span class="tv-math-err"'));
});

test('macroHtml, wrapParts, texToHtml, titleHtml, referencesHtml edge cases', () => {
  // Exponential expansion budget stops DoS bomb
  const bomb = Object.assign(scan('').meta, {
    textMacros: { a: '\\b'.repeat(8), b: '\\c'.repeat(8), c: '\\d'.repeat(8), d: '\\e'.repeat(8), e: 'x' },
  });
  const out = macroHtml('a', { meta: bomb });
  assert.ok(typeof out === 'string' && out.length <= 256);

  // MATHY / macroHtml: don't treat \_, \url, \ref, \cite, or prose+\ensuremath as pure math
  const meta = Object.assign(scan('').meta, {
    textMacros: {
      pkg: 'my\\_package',
      repo: '\\url{https://example.com/a_b}',
      eq: 'Eq.~\\ref{eq_1}',
      cit: '\\cite{doe_2024}',
      tcit: '\\textcite{smith_2020}',
      pval: 'The \\ensuremath{p}-value',
      pure: '\\ensuremath{\\mathbb{R}^n}',
      rplus: '\\ensuremath{\\mathbb{R}}_+',
      sum: '\\ensuremath{\\alpha} + \\ensuremath{\\beta}',
      plus1: '\\ensuremath{x} + 1',
      braced: '{\\ensuremath{\\mathbb{R}}}',
      stat: '11,672',
    },
  });
  assert.equal(macroHtml('pkg', { meta }), 'my_package');
  assert.equal(macroHtml('repo', { meta }), '<span class="tv-link">https://example.com/a_b</span>');
  assert.equal(macroHtml('eq', { meta, refText: () => '1' }), 'Eq. 1');
  assert.equal(macroHtml('eq', { meta, refText: () => '2' }), 'Eq. 2');       // dynamic macro not cached across ctx
  assert.equal(macroHtml('cit', { meta, citeText: () => '[1]' }), '[1]');
  assert.equal(macroHtml('tcit', { meta, citeText: () => 'Smith (2020)' }), 'Smith (2020)');
  assert.equal(macroHtml('tcit', { meta, citeText: () => 'Smith (2021)' }), 'Smith (2021)');
  const pval = macroHtml('pval', { meta });
  assert.ok(!pval.includes('katex') && pval.includes('The') && pval.includes('value'));
  for (const k of ['pure', 'rplus', 'sum', 'plus1', 'braced']) assert.ok(macroHtml(k, { meta }).includes('katex'), k);
  assert.equal(macroHtml('stat', { meta }), '11,672');
  assert.equal(macroHtml('stat', { meta }), '11,672');

  // wrapParts: unescaped #1 (skips \#1 and ##1) and safe sentinel when body has U+E000
  assert.deepEqual(wrapParts({ tmpl: '\\textbf{Item \\#1: #1}' }, { meta }), ['<strong>Item #1: </strong>', '']);
  assert.deepEqual(wrapParts({ tmpl: '\\textbf{\uE000: #1}' }, { meta }), ['<strong>\uE000: </strong>', '']);

  // texToHtml: closes unclosed colorsw when a token spans past scopeTo, and doesn't duplicate nested \thanks
  const sw = texToHtml('{\\color{red} $a}b$}');
  assert.equal((sw.match(/<span /g) || []).length, (sw.match(/<\/span>/g) || []).length);
  assert.ok(sw.endsWith('</span>'));
  const title = titleHtml({ author: 'Alice\\thanks{Dept\\thanks{Grant}}' }, {});
  assert.equal((title.match(/tv-title-note"/g) || []).length, 1);

  // referencesHtml sorts case-insensitively
  const refs = referencesHtml([{ key: 'b', r: 'zeta' }, { key: 'a', r: 'Alpha' }]);
  assert.ok(refs.indexOf('Alpha') < refs.indexOf('zeta'));
});

test('colorScopeEnd matches exact scopes across nested groups, quote env, \\verb|}|, and 200 top-level switches', () => {
  const src = [
    '\\begin{document}',
    '{\\color{red} outer \\verb|}| {\\color{blue} inner } still red}',
    '\\begin{quote}\\color{green} quoted \\color{red} still quoted\\end{quote}',
    ...Array.from({ length: 200 }, (_, i) => `\\color{blue} paragraph ${i} text.`),
    'x'.repeat(20000),
    '\\end{document}',
  ].join('\n');
  const t0 = performance.now();
  const sc = scan(src);
  const dt = performance.now() - t0;
  const sw = sc.tokens.filter((t) => t.type === 'colorsw');
  assert.equal(sw.length, 204);
  const endDoc = src.indexOf('\\end{document}');
  assert.equal(src.slice(sw[0].to, sw[0].scopeTo), ' outer \\verb|}| {\\color{blue} inner } still red');
  assert.equal(src.slice(sw[1].to, sw[1].scopeTo), ' inner ');
  const endQuote = src.indexOf('\\end{quote}');
  assert.equal(sw[2].scopeTo, endQuote);
  assert.equal(sw[3].scopeTo, endQuote);
  for (let i = 4; i < sw.length; i++) assert.equal(sw[i].scopeTo, endDoc);
  assert.ok(dt < 20, `200 top-level \\color scan took ${dt.toFixed(1)} ms`);
});
