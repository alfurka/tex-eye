// Completion inside the visual editor: labels after \ref{, keys after \cite{, environment
// names after \begin{, and the common commands after a backslash.
import { snippetCompletion, insertCompletionText, pickedCompletion } from '@codemirror/autocomplete';
import { parseField, externalField, modeField } from './decorate.js';

const ENVS = [
  'equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'cases', 'matrix',
  'pmatrix', 'bmatrix', 'figure', 'table', 'tabular', 'threeparttable', 'tablenotes', 'subfigure',
  'itemize', 'enumerate', 'description', 'abstract', 'theorem', 'lemma', 'proposition',
  'corollary', 'definition', 'remark', 'example', 'proof', 'assumption', 'center', 'quote',
  'minipage', 'landscape', 'titlepage', 'verbatim', 'tikzpicture',
];

// [command, snippet tail, detail]: "#" marks a field to fill in.
const COMMANDS = [
  ['section', '{#}', 'heading'], ['subsection', '{#}', 'heading'], ['subsubsection', '{#}', 'heading'],
  ['paragraph', '{#}', 'heading'],
  ['textbf', '{#}', 'bold'], ['textit', '{#}', 'italic'], ['emph', '{#}', 'emphasis'],
  ['underline', '{#}', 'underline'], ['texttt', '{#}', 'monospace'], ['textsc', '{#}', 'small caps'],
  ['footnote', '{#}', 'footnote'], ['label', '{#}', 'label'], ['caption', '{#}', 'caption'],
  ['cite', '{#}', 'citation'], ['citet', '{#}', 'Author (year)'], ['citep', '{#}', '(Author, year)'],
  ['citeauthor', '{#}', 'Author'], ['citeyear', '{#}', 'year'], ['textcite', '{#}', 'Author (year)'],
  ['parencite', '{#}', '(Author, year)'],
  ['ref', '{#}', 'reference'], ['eqref', '{#}', '(equation)'], ['cref', '{#}', 'clever reference'],
  ['Cref', '{#}', 'clever reference'], ['autoref', '{#}', 'reference'],
  ['begin', '{#}', 'environment'], ['item', ' ', 'list item'], ['input', '{#}', 'file'],
  ['includegraphics', '[width=#]{#}', 'figure'], ['bibliography', '{#}', 'references'],
  ['printbibliography', '', 'references'], ['maketitle', '', ''], ['appendix', '', ''],
  ['centering', '', ''], ['clearpage', '', ''], ['newpage', '', ''], ['noindent', '', ''],
  ['toprule', '', 'booktabs'], ['midrule', '', 'booktabs'], ['bottomrule', '', 'booktabs'],
  ['multicolumn', '{#}{#}{#}', 'table cell'], ['multirow', '{#}{*}{#}', 'table cell'],
  ['frac', '{#}{#}', 'fraction'], ['dfrac', '{#}{#}', 'fraction'], ['sqrt', '{#}', 'root'],
  ['sum', '_{#}^{#}', 'sum'], ['prod', '_{#}^{#}', 'product'], ['int', '_{#}^{#}', 'integral'],
  ['lim', '_{#}', 'limit'], ['max', '', ''], ['min', '', ''], ['sup', '', ''], ['inf', '', ''],
  ['left', '', ''], ['right', '', ''], ['hat', '{#}', ''], ['bar', '{#}', ''], ['tilde', '{#}', ''],
  ['vec', '{#}', ''], ['dot', '{#}', ''], ['widehat', '{#}', ''], ['widetilde', '{#}', ''],
  ['overline', '{#}', ''], ['underbrace', '{#}_{#}', ''], ['overbrace', '{#}^{#}', ''],
  ['mathbb', '{#}', ''], ['mathbf', '{#}', ''], ['mathcal', '{#}', ''], ['mathrm', '{#}', ''],
  ['text', '{#}', 'text in math'], ['operatorname', '{#}', ''], ['partial', '', '∂'], ['nabla', '', '∇'],
  ['infty', '', '∞'], ['forall', '', '∀'], ['exists', '', '∃'], ['implies', '', '⟹'], ['iff', '', '⟺'],
  ['quad', '', ''], ['qquad', '', ''], ['cdot', '', '·'], ['cdots', '', '⋯'], ['ldots', '', '…'],
  ['times', '', '×'], ['leq', '', '≤'], ['geq', '', '≥'], ['neq', '', '≠'], ['approx', '', '≈'],
  ['sim', '', '∼'], ['equiv', '', '≡'], ['subset', '', '⊂'], ['subseteq', '', '⊆'], ['in', '', '∈'],
  ['notin', '', '∉'], ['cap', '', '∩'], ['cup', '', '∪'], ['to', '', '→'], ['rightarrow', '', '→'],
  ['leftarrow', '', '←'], ['Rightarrow', '', '⇒'], ['Leftarrow', '', '⇐'], ['mapsto', '', '↦'],
  ['alpha', '', 'α'], ['beta', '', 'β'], ['gamma', '', 'γ'], ['Gamma', '', 'Γ'], ['delta', '', 'δ'],
  ['Delta', '', 'Δ'], ['epsilon', '', 'ϵ'], ['varepsilon', '', 'ε'], ['zeta', '', 'ζ'], ['eta', '', 'η'],
  ['theta', '', 'θ'], ['Theta', '', 'Θ'], ['iota', '', 'ι'], ['kappa', '', 'κ'], ['lambda', '', 'λ'],
  ['Lambda', '', 'Λ'], ['mu', '', 'μ'], ['nu', '', 'ν'], ['xi', '', 'ξ'], ['pi', '', 'π'], ['Pi', '', 'Π'],
  ['rho', '', 'ρ'], ['sigma', '', 'σ'], ['Sigma', '', 'Σ'], ['tau', '', 'τ'], ['upsilon', '', 'υ'],
  ['phi', '', 'ϕ'], ['varphi', '', 'φ'], ['Phi', '', 'Φ'], ['chi', '', 'χ'], ['psi', '', 'ψ'],
  ['Psi', '', 'Ψ'], ['omega', '', 'ω'], ['Omega', '', 'Ω'],
  ['usepackage', '{#}', 'preamble'], ['newcommand', '{\\#}{#}', 'preamble'], ['renewcommand', '{\\#}{#}', 'preamble'],
];
const PACKAGES = [
  'amsmath', 'amssymb', 'amsthm', 'mathtools', 'graphicx', 'booktabs', 'threeparttable', 'multirow',
  'subcaption', 'caption', 'natbib', 'biblatex', 'hyperref', 'cleveref', 'geometry', 'setspace',
  'enumitem', 'xcolor', 'tikz', 'rotating', 'pdflscape', 'longtable', 'tabularx', 'siunitx',
  'microtype', 'fontspec', 'babel', 'inputenc', 'fontenc', 'float', 'placeins', 'appendix',
];
const CLASSES = ['article', 'report', 'book', 'beamer', 'standalone', 'memoir', 'scrartcl', 'IEEEtran'];

const has = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
const plain = (labels, type) => labels.map((label) => ({ label, type }));
const packageOptions = plain(PACKAGES, 'namespace');
const classOptions = plain(CLASSES, 'namespace');
const commandOptions = COMMANDS.map(([name, tail, detail]) => {
  const label = '\\' + name;
  if (!tail.includes('#')) return { label, apply: label + tail, detail, type: 'keyword' };
  let n = 0;
  const tpl = label + tail
    .replace(/\\#/g, () => '\\${' + (++n) + ':name}')
    .replace(/#/g, () => '${' + (++n) + '}') + '${}';
  const opt = snippetCompletion(tpl, { label, detail, type: 'keyword' });
  const open = tail[0];
  if (open === '{' || open === '[') {
    const run = opt.apply;
    opt.apply = (view, completion, from, to) => {
      if (view.state.sliceDoc(to, to + 1) === open) {
        view.dispatch({ ...insertCompletionText(view.state, label, from, to), annotations: pickedCompletion.of(completion) });
        return;
      }
      run(view, completion, from, to);
    };
  }
  return opt;
});
const NON_MATH_COMMANDS = new Set([
  '\\section', '\\subsection', '\\subsubsection', '\\paragraph', '\\textsc',
  '\\footnote', '\\label', '\\caption',
  '\\cite', '\\citet', '\\citep', '\\citeauthor', '\\citeyear', '\\textcite', '\\parencite',
  '\\ref', '\\eqref', '\\cref', '\\Cref', '\\autoref',
  '\\item', '\\input', '\\includegraphics', '\\bibliography', '\\printbibliography',
  '\\maketitle', '\\appendix', '\\centering', '\\clearpage', '\\newpage', '\\noindent',
  '\\toprule', '\\midrule', '\\bottomrule', '\\multicolumn', '\\multirow',
  '\\usepackage', '\\newcommand', '\\renewcommand',
]);
const mathCommandOptions = commandOptions.filter((o) => !NON_MATH_COMMANDS.has(o.label));
const builtinCommands = new Set(commandOptions.map((o) => o.label));

const bibCache = new WeakMap();
const auxCache = new WeakMap();
const ownCache = new WeakMap();

const cached = (map, obj, build) => {
  if (!obj || typeof obj !== 'object') return [];
  let v = map.get(obj);
  if (!v) map.set(obj, v = build(obj));
  return v;
};

const bibOptions = (bib) => cached(bibCache, bib, (o) => {
  const opts = [];
  for (const k in o) if (has(o, k)) {
    const b = o[k];
    opts.push({ label: k, detail: b ? `${b.a || ''} ${b.y || ''}`.replace(/[{}\\~]/g, ' ').trim() : '', type: 'text' });
  }
  return opts;
});

const auxOptions = (aux) => cached(auxCache, aux, (o) => {
  const opts = [];
  for (const k in o) if (has(o, k)) opts.push({ label: k, detail: o[k] != null ? String(o[k]) : '', type: 'variable' });
  return opts;
});

const ownOptions = (defs) => cached(ownCache, defs, (list) => {
  const seen = new Set(), own = [];
  for (const d of list) {
    if (/^\\[a-zA-Z]+$/.test(d.name) && !seen.has(d.name) && !builtinCommands.has(d.name)) {
      seen.add(d.name);
      own.push({ label: d.name, detail: 'macro', type: 'function' });
    }
  }
  return own.length ? [...own, ...commandOptions] : commandOptions;
});

function isEscaped(context, from) {
  const line = context.state.doc.lineAt(from);
  let n = 0;
  for (let i = from - 1; i >= line.from && line.text.charCodeAt(i - line.from) === 92; i--) n++;
  return (n & 1) === 1;
}

function argFrom(m) {
  let i = Math.max(m.text.lastIndexOf('{'), m.text.lastIndexOf(',')) + 1;
  while (i < m.text.length && (m.text[i] === ' ' || m.text[i] === '\t')) i++;
  return m.from + i;
}

const validWithExt = (re, gen) => (text, _from, _to, state) => state.field(externalField).gen === gen && re.test(text);

export function texComplete(context) {
  const st = context.state;
  const mode = st.field(modeField, false);
  if (mode && mode.lang === 'md') {
    const m = context.matchBefore(/\\[a-zA-Z]*$/);
    if (!m || isEscaped(context, m.from) || (!context.explicit && m.text.length < 3)) return null;
    const { sc } = st.field(parseField);
    const inMath = sc.tokens.some((t) => t.type === 'math' && (t.body ? (t.body.from <= m.from && m.to <= t.body.to) : (t.from < m.from && m.to <= t.to)));
    if (!inMath) return null;
    return { from: m.from, options: mathCommandOptions, validFor: /^\\[a-zA-Z]*$/ };
  }
  const ext = st.field(externalField);
  let m = context.matchBefore(/\\(?:eq|c|C|auto|page|name|v|sub)?ref\*?\{[^{}]*$/);
  if (m && !isEscaped(context, m.from)) {
    const { num } = st.field(parseField);
    const base = auxOptions(ext.aux);
    let options = base;
    if (num.labels.size) {
      options = [];
      for (const [k, v] of num.labels) {
        const txt = v && v.text != null ? v.text : (has(ext.aux, k) ? ext.aux[k] : null);
        options.push({ label: k, detail: txt != null ? `${(v && v.name) || ''} ${txt}`.trim() : '', type: 'variable' });
      }
      for (const o of base) if (!num.labels.has(o.label)) options.push(o);
    }
    return { from: argFrom(m), options, validFor: validWithExt(/^(?![ \t])[^{},]*$/, ext.gen) };
  }
  m = context.matchBefore(/\\(?:[cC]ite[a-zA-Z]*|(?:[tT]ext|[pP]aren|[fF]oot|[aA]uto|[fF]ull|[sS]mart|[sS]uper|no)cites?)\*?(?:\[[^\]]*\]){0,2}\{[^{}]*$/);
  if (m && !isEscaped(context, m.from)) {
    const { num } = st.field(parseField);
    const base = bibOptions(ext.bib);
    let options = base;
    if (num.bibitems.size) {
      options = base.slice();
      for (const [k, v] of num.bibitems) if (!has(ext.bib, k)) options.push({ label: k, detail: v || '', type: 'text' });
    }
    return { from: argFrom(m), options, validFor: validWithExt(/^(?![ \t])[^{},]*$/, ext.gen) };
  }
  m = context.matchBefore(/\\(?:begin|end)\{[a-zA-Z*]*$/);
  if (m && !isEscaped(context, m.from)) {
    // the document's own environments (theorem names from the preamble) come first
    const { sc } = st.field(parseField);
    const names = [...new Set([...Object.keys(sc.meta.theorems), ...ENVS])];
    return { from: m.from + m.text.indexOf('{') + 1, options: plain(names, 'type'), validFor: validWithExt(/^[a-zA-Z*]*$/, ext.gen) };
  }
  m = context.matchBefore(/\\usepackage(?:\[[^\]]*\])?\{[^{}]*$/);
  if (m && !isEscaped(context, m.from)) return { from: argFrom(m), options: packageOptions, validFor: /^[\w-]*$/ };
  m = context.matchBefore(/\\documentclass(?:\[[^\]]*\])?\{[^{}]*$/);
  if (m && !isEscaped(context, m.from)) return { from: argFrom(m), options: classOptions, validFor: /^[\w-]*$/ };
  // commands: once two letters are typed, or on request (Ctrl-Space)
  m = context.matchBefore(/\\[a-zA-Z]*$/);
  if (m && !isEscaped(context, m.from) && (context.explicit || m.text.length >= 3)) {
    const { sc } = st.field(parseField);
    return { from: m.from, options: ownOptions(sc.meta.defs), validFor: validWithExt(/^\\[a-zA-Z]*$/, ext.gen) };
  }
  return null;
}
