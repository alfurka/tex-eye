// Rendering helpers: KaTeX with the document's macros, a small LaTeX-text-to-HTML
// converter for widgets (title block, table cells, item labels), and tabular rendering.
import katex from 'katex';
import { scan, matchBrace, today } from './latex.js';
import { cssColor } from './color.js';

// Fallback shims for common LaTeX math commands that KaTeX omits; document \newcommand/\renewcommand still override them.
const BASE_MACROS = {
  '\\textsc': '\\text{\\small #1}',
  '\\textsl': '\\textit{#1}',
  '\\mathds': '\\mathbb{#1}',
  '\\mathbbm': '\\mathbb{#1}',
};
let macros = { ...BASE_MACROS };
let macroSig = null;
let colorMeta = null;      // the document's colors, for the ones math names
let cache = new Map(), cacheChars = 0;
const CACHE_MAX = 4000, CACHE_CHARS = 20_000_000;
export let renderGen = 0; // bumps whenever macros change, so widgets know to re-render

const MISSING_ARG_RE = /Unexpected end of input in a macro argument|Expected group/;

export function setMacros(defs, meta = null) {
  const cSig = !meta ? '' : (meta.colors !== undefined || meta.svgnames !== undefined) ? [meta.colors || null, !!meta.svgnames] : (meta.colorSig || '');
  const sig = JSON.stringify([defs.map((d) => d.tex), cSig]);
  colorMeta = meta;
  if (sig === macroSig) return false;
  macroSig = sig;
  macros = { ...BASE_MACROS };
  const opts = { macros, globalGroup: true, throwOnError: true, strict: 'ignore' };
  const redefs = [];
  for (const d of defs) {
    const tex = mathColors(d.tex, /^\{[^{}]*\}\[[1-9]\]/.test(d.tex));
    const was = macros[d.name];
    for (const cmd of ['\\newcommand', '\\renewcommand']) {
      try {
        katex.renderToString(cmd + tex, opts);
        if (cmd === '\\renewcommand') redefs.push({ name: d.name, tex: d.tex, was, def: macros[d.name] });
        break;
      } catch (e) { /* try \renewcommand, else skip this definition */ }
    }
  }
  // What replaces a command KaTeX knows has to run here too: \renewcommand{\epsilon}{\varepsilon}
  // does. A package's \renewcommand{\small}{\fontsize{9}{11}\selectfont} does not, and with it
  // every formula that says \small would be an error; then what was there stays.
  for (let i = redefs.length - 1; i >= 0; i--) {
    const r = redefs[i];
    if (macros[r.name] !== r.def) continue;
    const m = /^\{[^{}]*\}\[(\d)\]/.exec(r.tex);
    const n = m ? Number(m[1]) : 0;
    let ok = false;
    for (let k = n; k <= (n === 0 ? 2 : n); k++) {
      try {
        katex.renderToString(r.name + '{x}'.repeat(k), {
          macros: Object.assign({}, macros), throwOnError: true, strict: 'ignore',
        });
        ok = true;
        break;
      } catch (e) {
        if (n > 0 || !MISSING_ARG_RE.test(String(e && e.message || e))) break;
      }
    }
    if (!ok) {
      if (r.was === undefined) delete macros[r.name]; else macros[r.name] = r.was;
    }
  }
  cache = new Map();
  cacheChars = 0;
  renderGen++;
  return true;
}

// KaTeX takes CSS colors only: give it the color that an xcolor name, a color of the document's
// or a mix (red!60!black) stands for.
const mathColors = (tex, escapeHash = false) => (tex.includes('color')
  ? tex.replace(/\\(textcolor|color|colorbox)\s*(?:\[([^\]]*)\]\s*)?\{([^{}#]*)\}/g, (m, cmd, model, spec, off, s) => {
    let bs = 0;
    while (off - 1 - bs >= 0 && s[off - 1 - bs] === '\\') bs++;
    if (bs & 1) return m;
    const c = cssColor(spec, model, colorMeta);
    return c ? `\\${cmd}{${escapeHash ? c.replace('#', '##') : c}}` : m;
  })
  : tex);
// …and its colors go through --tv-c like the colors of text, so a dark theme can lift them (app.css)
const themedColors = (html) => (html.includes('#')
  ? html.replace(/(style="(?:[^"]*;)?)color:(#[0-9a-f]{6});/gi, '$1--tv-c:$2;')
  : html);

export function renderMath(tex, display) {
  const key = (display ? 'D' : 'I') + tex;
  let html = cache.get(key);
  if (html !== undefined) { cache.delete(key); cache.set(key, html); return html; }
  tex = mathColors(tex);
  try {
    html = katex.renderToString(tex, {
      displayMode: display, throwOnError: true, strict: 'ignore', output: 'html', macros: Object.assign({}, macros), trust: false,
    });
  } catch (e) {
    const msg = String(e && e.message || e).replace(/^KaTeX parse error: /, '');
    try {
      html = katex.renderToString(tex, {
        displayMode: display, throwOnError: false, strict: 'ignore', output: 'html', macros: Object.assign({}, macros), trust: false,
      });
      html = `<span class="tv-math-err" title="${esc(msg)}">${html}</span>`;
    } catch (e2) {
      html = `<span class="tv-math-err" title="${esc(msg)}">${esc(tex)}</span>`;
    }
  }
  html = themedColors(html);
  const sz = key.length + html.length;
  if (sz <= CACHE_CHARS) {
    while (cache.size >= CACHE_MAX || (cacheChars + sz > CACHE_CHARS && cache.size)) {
      const [k, v] = cache.entries().next().value;
      cache.delete(k); cacheChars -= k.length + v.length;
    }
    cache.set(key, html); cacheChars += sz;
  }
  return html;
}

/** True when renderMath() had to fall back to KaTeX's error output. */
export const isMathError = (html) => html.startsWith('<span class="tv-math-err"');

export function esc(s) {
  // U+00A0 is drawn as an ordinary space: the text font's no-break glyph is twice as wide.
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\u00A0/g, ' ');
}

const KATEX_TAIL = '</span></span></span>';
const KATEX_HEAD = '<span class="base">';
/** Attach adjacent punctuation to the formula so a line never breaks between them. */
export function withGlue(html, before, after) {
  if (!before && !after) return html;
  const g = (t) => `<span class="tv-glue">${esc(t)}</span>`;
  const h = html.indexOf(KATEX_HEAD);
  if (!isMathError(html) && html.endsWith(KATEX_TAIL) && h >= 0) {
    let out = html;
    if (after) out = out.slice(0, -KATEX_TAIL.length) + g(after) + KATEX_TAIL;
    if (before) out = out.slice(0, h + KATEX_HEAD.length) + g(before) + out.slice(h + KATEX_HEAD.length);
    return out;
  }
  return `<span class="tv-nowrap">${before ? g(before) : ''}${html}${after ? g(after) : ''}</span>`;
}

const STYLE_TAG = {
  em: ['<em>', '</em>'], b: ['<strong>', '</strong>'], sc: ['<span class="tv-sc">', '</span>'],
  tt: ['<code>', '</code>'], u: ['<u>', '</u>'], rm: ['<span class="tv-rm">', '</span>'],
  sf: ['<span class="tv-sf">', '</span>'], fn: ['<span class="tv-fn-inline"> (', ')</span>'],
  sup: ['<sup>', '</sup>'], sub: ['<sub>', '</sub>'], caption: ['', ''], href: ['<span class="tv-link">', '</span>'],
  color: ['', ''], strike: ['<s>', '</s>'],
};

/**
 * The class and style that put a token's color and background on screen (and the strike-through
 * a macro like \cut brings with its color), or null when it has none of them.
 */
export function colorAttrs(t) {
  if (!t.color && !t.bg && !t.strike) return null;
  return {
    class: [t.color && 'tv-color', t.bg && 'tv-bgc', t.strike && 'tv-strike'].filter(Boolean).join(' '),
    style: (t.color ? `--tv-c:${t.color};` : '') + (t.bg ? `--tv-b:${t.bg};` : ''),
  };
}

const NO_PARTS = ['', ''];
const VOID_TAG = new Set(['br', 'hr', 'img', 'input', 'wbr']);
const REF_CITE = /\\(?:ref|eqref|cref|Cref|autoref|pageref|nameref|vref|subref|cite[a-z]*|Citet|Citep|(?:[tT]ext|[pP]aren|[fF]oot|[aA]uto|no)cite|citenum|thanks)\b/;
const partsOf = new WeakMap();  // meta or ctx -> { gen, map }
const macroOf = new WeakMap();  // meta -> { gen, map }

function genMap(wm, key) {
  let box = wm.get(key);
  if (!box || box.gen !== renderGen) wm.set(key, box = { gen: renderGen, map: new Map() });
  return box.map;
}

/**
 * What a macro of the document's own writes around its argument, as [before, after] HTML: the
 * "[Hugo: " and "]" of \newcommand{\hugo}[1]{\textcolor{red}{\textbf{[Hugo: #1]}}}, each in the
 * color and font the body gives it. Empty strings for a macro that writes nothing there.
 */
export function wrapParts(t, ctx = {}, depth = 0, budget = null) {
  if (!t.tmpl) return NO_PARTS;
  const cacheKey = depth === 0 ? (ctx.meta && !REF_CITE.test(t.tmpl) ? ctx.meta : (!ctx.thanks ? ctx : null)) : null;
  const made = cacheKey && genMap(partsOf, cacheKey);
  if (made && made.has(t.tmpl)) return made.get(t.tmpl);
  const st = budget || { n: 0, dyn: false };
  const wasDyn = st.dyn; st.dyn = false;
  const parts = splitBody(t.tmpl, ctx, depth, st);
  const dyn = st.dyn; st.dyn = wasDyn || dyn;
  if (made && !dyn && st.n < 256) made.set(t.tmpl, parts);
  return parts;
}

function splitBody(body, ctx, depth, budget) {
  if (depth > 4 || ++budget.n > 256) return NO_PARTS;
  let slot = '\uE000\uE001';
  while (body.includes(slot)) slot += '\uE001';
  let sub = '', hits = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') { sub += body.slice(i, i + 2); i++; }
    else if (body[i] === '#' && body[i + 1] === '#') { sub += '##'; i++; }
    else if (body[i] === '#' && body[i + 1] === '1') { sub += slot; hits++; i++; }
    else sub += body[i];
  }
  if (hits !== 1) return NO_PARTS;
  const html = texToHtml(sub, ctx, depth + 1, budget);
  const at = html.indexOf(slot);
  if (at < 0 || html.includes(slot, at + slot.length)) return NO_PARTS;
  // the elements open where the argument goes are closed after what comes before it, and opened again for what follows
  const open = [];
  for (const m of html.slice(0, at).matchAll(/<(\/?)([a-zA-Z][\w-]*)[^>]*?(\/?)>/g)) {
    if (m[1]) open.pop();
    else if (!m[3] && !VOID_TAG.has(m[2])) open.push(m);
  }
  const shown = (h) => (/\S/.test(h.replace(/<[^>]*>/g, '')) ? h : '');
  return [
    shown(html.slice(0, at) + open.map((m) => `</${m[2]}>`).reverse().join('')),
    shown(open.map((m) => m[0]).join('') + html.slice(at + slot.length)),
  ];
}

/**
 * Convert a short run of LaTeX text to HTML. ctx may provide refText(key, name) and
 * citeText(token) for cross references.
 */
export function texToHtml(src, ctx = {}, depth = 0, budget = null) {
  if (!src) return '';
  const st = budget || { n: 0, dyn: false };
  const { tokens } = scan(src, { fragment: true, meta: ctx.meta });
  const ev = [];
  let needSort = false, prevFrom = -1, prevTo = -1, thanksUntil = -1;
  const push = (e) => {
    if (e.from < prevFrom || (e.from === prevFrom && e.to < prevTo)) needSort = true;
    prevFrom = e.from; prevTo = e.to;
    ev.push(e);
  };
  for (const t of tokens) {
    if (t.from < thanksUntil) continue;
    switch (t.type) {
      case 'math':
        push({ from: t.from, to: t.to, html: renderMath(src.slice(t.body.from, t.body.to).replace(/\\label\s*\{[^{}]*\}/g, ''), t.display) });
        break;
      case 'sym': push({ from: t.from, to: t.to, html: esc(t.text) }); break;
      case 'style': case 'section': {
        if (t.name === 'thanks') {
          st.dyn = true;
          if (ctx.thanks) {
            // title block: the note moves under the block, a mark stays behind
            thanksUntil = t.to;
            ctx.thanks.push(src.slice(t.inner.from, t.inner.to));
            push({ from: t.from, to: t.to, html: `<sup class="tv-thanks">${thanksMark(ctx.thanks.length - 1)}</sup>` });
            break;
          }
        }
        const tag = t.type === 'section' ? STYLE_TAG.b : STYLE_TAG[t.kind] || ['', ''];
        const c = colorAttrs(t);
        // a macro of the document's: the fonts it sets its argument in, and what it writes around it
        const font = (t.font || []).map((k) => STYLE_TAG[k]);
        const [before, after] = wrapParts(t, ctx, depth, st);
        push({ from: t.open.from, to: t.open.to, html: before + (c ? `<span class="${c.class}" style="${c.style}">` : '') + tag[0] + font.map((f) => f[0]).join('') });
        push({ from: t.close.from, to: t.close.to, html: font.map((f) => f[1]).reverse().join('') + tag[1] + (c ? '</span>' : '') + after });
        break;
      }
      case 'colorsw': {          // \color{…}: a span from the command to the end of its group
        const c = colorAttrs(t);
        if (c) {
          const sw = { open: false };
          push({ from: t.from, to: t.to, html: `<span class="${c.class}" style="${c.style}">`, sw, swOpen: true });
          push({ from: t.scopeTo, to: t.scopeTo, html: '</span>', sw, swOpen: false });
        } else {
          push({ from: t.from, to: t.to, html: '' });
        }
        break;
      }
      case 'ref': st.dyn = true; push({ from: t.from, to: t.to, html: esc(ctx.refText ? ctx.refText(t) : t.keys.join(', ')) }); break;
      case 'cite': st.dyn = true; push({ from: t.from, to: t.to, html: esc(ctx.citeText ? ctx.citeText(t) : t.keys.join(', ')) }); break;
      case 'url': push({ from: t.from, to: t.to, html: `<span class="tv-link">${esc(t.url)}</span>` }); break;
      case 'cs':
        if (t.br) push({ from: t.from, to: t.to, html: '<br>' });
        else if (t.name === 'and') push({ from: t.from, to: t.to, html: ' &nbsp;·&nbsp; ' });
        else push({ from: t.from, to: t.to, html: macroHtml(t.name, ctx, depth, st) || '' });
        break;
      case 'item': push({ from: t.from, to: t.to, html: '• ' }); break;
      case 'verb': push({ from: t.from, to: t.to, html: `<code>${esc(src.slice(t.from, t.to))}</code>` }); break;
      default: push({ from: t.from, to: t.to, html: '' });
    }
  }
  if (needSort) ev.sort((a, b) => a.from - b.from || a.to - b.to);
  let out = '', pos = 0, openSw = 0;
  const plain = (s) => esc(s.replace(/[{}]/g, ''));
  for (const e of ev) {
    if (e.from < pos) {
      if (e.sw && !e.swOpen && e.sw.open) { e.sw.open = false; openSw--; out += '</span>'; }
      continue;
    }
    if (e.sw && !e.swOpen && !e.sw.open) continue;
    out += plain(src.slice(pos, e.from)) + e.html;
    if (e.sw) {
      if (e.swOpen) { e.sw.open = true; openSw++; }
      else { e.sw.open = false; openSw--; }
    }
    pos = e.to;
  }
  return out + plain(src.slice(pos)) + (openSw > 0 ? '</span>'.repeat(openSw) : '');
}

const THANKS = ['*', '†', '‡', '§', '¶', '‖'];
const thanksMark = (i) => THANKS[i % THANKS.length].repeat(Math.floor(i / THANKS.length) + 1);

const MATHY_CMD = /\\(math[a-z]+|operatorname|frac|hat|bar|tilde|widehat|overline|mathbb|mathcal)\b/;
const NON_MATH_CMD = /\\(?:url|href|verb)\b/;

function isPureMath(body) {
  const s = body.trim();
  if (!s || NON_MATH_CMD.test(s) || REF_CITE.test(s) || /(?:^|[^\\])(?:\\\\)*\$/.test(s)) return false;
  if (/\\ensuremath\b/.test(s)) {
    let rem = '', i = 0;
    for (let m; (m = /\\ensuremath\b\s*/.exec(s.slice(i)));) {
      rem += s.slice(i, i + m.index);
      const r = i + m.index + m[0].length;
      if (r >= s.length) return false;
      if (s[r] === '{') {
        const e = matchBrace(s, r);
        if (e < 0) return false;
        i = e + 1;
      } else if (s[r] === '\\') {
        const cmd = /^\\[a-zA-Z]+/.exec(s.slice(r));
        i = r + (cmd ? cmd[0].length : 1);
      } else i = r + 1;
    }
    rem += s.slice(i);
    return !/[a-zA-Z]{2,}/.test(rem.replace(/\\(?!text|emph)[a-zA-Z]+/g, ''));
  }
  return MATHY_CMD.test(s) || /(?:^|[^\\])(?:\\\\)*[_^]/.test(s);
}

/** A macro of the document's own used in running text (\\newcommand{\\nObs}{11,672}), or null. */
export function macroHtml(name, ctx = {}, depth = 0, budget = null) {
  const defs = ctx.meta && ctx.meta.textMacros;
  if (!defs || !Object.prototype.hasOwnProperty.call(defs, name)) return null;
  const body = defs[name];
  if (!body.trim() || depth > 4) return null;
  const st = budget || { n: 0, dyn: false };
  if (++st.n > 256) return null;
  const made = depth === 0 && ctx.meta && !REF_CITE.test(body) ? genMap(macroOf, ctx.meta) : null;
  if (made && made.has(body)) return made.get(body);
  if (isPureMath(body)) {
    const out = renderMath(body.replace(/\\ensuremath\b/g, ''), false);
    if (made) made.set(body, out);
    return out;
  }
  const wasDyn = st.dyn; st.dyn = false;
  const out = texToHtml(body, ctx, depth + 1, st);
  const dyn = st.dyn; st.dyn = wasDyn || dyn;
  if (made && !dyn && st.n < 256) made.set(body, out);
  return out;
}

export function titleHtml(meta, ctx) {
  let h = '';
  const notes = [], owner = [];
  const c = Object.assign({}, ctx, { thanks: notes });
  // data-meta names the command a part comes from, so a click on it can go to where it is written
  const part = (name, tex) => {
    h += `<div class="tv-${name}" data-meta="${name}">${texToHtml(tex, c)}</div>`;
    while (owner.length < notes.length) owner.push(name);
  };
  if (meta.title) part('title', meta.title);
  if (meta.author && meta.author.trim()) part('author', meta.author);
  const date = meta.date === undefined ? today() : meta.date;
  if (date) part('date', date);
  // \thanks notes, in the order LaTeX numbers them
  if (notes.length) {
    const nth = {};
    h += '<div class="tv-title-notes">' + notes.map((n, i) => {
      const k = nth[owner[i]] = (nth[owner[i]] || 0) + 1;
      return `<div class="tv-title-note" data-meta="${owner[i]}" data-note="${k - 1}"><sup class="tv-thanks">${thanksMark(i)}</sup>${texToHtml(n, ctx)}</div>`;
    }).join('') + '</div>';
  }
  return h || '<div class="tv-date">\\maketitle</div>';
}

/** A file pulled in with \input: its tables (and their captions), or null if it holds none. */
export function inputHtml(src, ctx = {}, sub = null) {
  const { tokens } = sub || scan(src, { fragment: true, meta: ctx.meta });
  let html = '', n = 0;
  for (const t of tokens) {
    if (t.type === 'tabular') {
      const h = tabularHtml(src.slice(t.from, t.to), ctx, t.from);
      if (h) { html += `<div class="tv-input-table">${h}</div>`; n++; }
    } else if (t.type === 'style' && t.kind === 'caption' && !t.star) {
      const label = t.num ? `<span class="tv-caption-label">${t.floatName} ${esc(t.num)}:&nbsp;</span>` : '';
      html += `<div class="tv-input-caption">${label}${texToHtml(src.slice(t.inner.from, t.inner.to), ctx)}</div>`;
    }
  }
  return n ? html : null;
}

const collator = new Intl.Collator('en', { sensitivity: 'base' });

/** The reference list: entries is [{ key, r }] with r a line of LaTeX text. */
export function referencesHtml(entries, ctx = {}) {
  const rows = entries.map((e) => {
    const html = texToHtml(e.r, ctx);
    return { key: e.key, html, sort: html.replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, ' ') };
  });
  rows.sort((a, b) => collator.compare(a.sort, b.sort));
  return '<div class="tv-h tv-h1 tv-bib-head">References</div>' +
    rows.map((r) => `<div class="tv-refs-entry" data-bibkey="${esc(r.key)}">${r.html}</div>`).join('');
}

// ---------------------------------------------------------------- tabular

const MAX_COLS = 256;
const isSpace = (c) => c === ' ' || c === '\n' || c === '\t' || c === '\r';
const skipWS = (s, i) => { while (i < s.length && isSpace(s[i])) i++; return i; };

function verbEnd(src, p, limit) {
  if (!src.startsWith('\\verb', p)) return -1;
  let j = p + 5;
  if (j < limit && src[j] === '*') j++;
  else if (j < limit && /[a-zA-Z@]/.test(src[j])) return -1;
  if (j >= limit || src[j] === '\n' || src[j] === '\r') return -1;
  const e = src.indexOf(src[j], j + 1), nl = src.indexOf('\n', j + 1);
  return e < 0 || e >= limit || (nl >= 0 && e > nl) ? -1 : e;
}

function parseColSpec(spec, depth = 0) {
  const cols = [];
  const skipArg = (i, opt) => {
    const j = skipWS(spec, i + 1);
    if (spec[j] === '{') return matchBrace(spec, j);
    return opt && spec[j] === '[' ? spec.indexOf(']', j + 1) : -1;
  };
  for (let i = 0; i < spec.length && cols.length < MAX_COLS; i++) {
    const c = spec[i];
    if (c === '@' || c === '!' || c === '>' || c === '<') { const k = skipArg(i); if (k >= 0) i = k; }
    else if (c === '*') {
      const j = skipWS(spec, i + 1), k = spec[j] === '{' ? matchBrace(spec, j) : -1;
      const j2 = k >= 0 ? skipWS(spec, k + 1) : -1, k2 = j2 >= 0 && spec[j2] === '{' ? matchBrace(spec, j2) : -1;
      if (k2 < 0) continue;
      const n = parseInt(spec.slice(j + 1, k), 10);
      const rep = Number.isFinite(n) ? Math.max(0, Math.min(n, MAX_COLS - cols.length)) : 0;
      if (rep > 0 && depth < 16) {
        const sub = parseColSpec(spec.slice(j2 + 1, k2), depth + 1);
        for (let r = 0; r < rep && sub.length && cols.length < MAX_COLS; r++) cols.push(...sub.slice(0, MAX_COLS - cols.length));
      }
      i = k2;
    } else if (c === 'l' || c === 'c' || c === 'r') cols.push(c === 'l' ? 'left' : c === 'c' ? 'center' : 'right');
    else if (c === 'p' || c === 'm' || c === 'b' || c === 'X' || c === 'L') { cols.push('para'); const k = skipArg(i); if (k >= 0) i = k; }
    else if (c === 'S' || c === 'D' || c === 'd' || c === 'R') {
      cols.push('right');
      for (let a = 0, lim = c === 'D' ? 3 : 1; a < lim; a++) { const k = skipArg(i, c !== 'D'); if (k < 0) break; i = k; }
    } else if (c === 'C') { cols.push('center'); const k = skipArg(i); if (k >= 0) i = k; }
  }
  return cols;
}

const RULE_RE = /^\\(?:(toprule|midrule|bottomrule|addlinespace)\b(?:[ \t]*\[[^\]]*\])?|(hline|morecmidrules|endhead|endfirsthead|endfoot|endlastfoot)\b|(cmidrule)\b(?:[ \t]*(?:\[[^\]]*\]|\([^)]*\))){0,2}(?:\s*\{[^{}]*\})?|(cline|noalign)\b(?:\s*\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})?|(specialrule)\b(?:\s*\{[^{}]*\}){0,3})/;
const RULE_END_RE = /\\(toprule|midrule|bottomrule|hline)\b(?:[ \t]*\[[^\]]*\])?\s*$/;
const SKIP_RE = /^(?:\s+|%[^\n]*(?:\n|$))+/;      // whitespace and comments between rules

/** The content of a cell: [from, to) without surrounding whitespace, leading comments, or a comment that ends it. */
function trimCell(src, a, b) {
  const sk = SKIP_RE.exec(src.slice(a, b));
  if (sk) a += sk[0].length;
  for (;;) {
    while (b > a && isSpace(src[b - 1])) b--;
    let pc = -1;
    for (let p = Math.max(a, src.lastIndexOf('\n', b - 1) + 1); p < b; p++) {
      if (src[p] === '\\') {
        const ve = verbEnd(src, p, b);
        p = ve >= 0 ? ve : p + 1;
        continue;
      }
      if (src[p] === '%') { pc = p; break; }
    }
    if (pc < 0) break;
    b = pc;
  }
  return [a, Math.max(a, b)];
}

/**
 * Rows and cells of a \begin{tabular}...\end{tabular} source, each cell with the range of its
 * content in src, so a cell can be edited in place. Returns
 * { cols, rows: [{ rule, end, cells: [{ from, to, span, align, para }] }], bottom } or null.
 */
// ---- rows that a macro of the document writes
//
// \newcommand{\trow}[3]{\taskbox{#1} & #2 & #3 \\} and a table of \trow{…}{…}{…} lines: to the table those calls are
// cells and rows. They are read as TeX reads them, in a copy of the source with the calls written out, and every
// stretch of that copy remembers where it came from: text of the table itself, text an argument brought, or text
// of the macro. A cell is then edited where its content is written: in the table, or in the argument.

const rowMacroCache = new WeakMap();

function parseRowBody(body, n) {
  const parts = [];
  let lit = '';
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') { lit += body.slice(i, i + 2); i++; }
    else if (body[i] === '#' && body[i + 1] === '#') { lit += '#'; i++; }
    else if (body[i] === '#' && body[i + 1] >= '1' && body[i + 1] <= '9') {
      const d = Number(body[++i]);
      if (d <= n) { if (lit) { parts.push(lit); lit = ''; } parts.push(d); }
      else lit += '#' + d;
    } else lit += body[i];
  }
  if (lit) parts.push(lit);
  return parts;
}

function compileRowMacros(macros) {
  if (!macros) return null;
  let c = rowMacroCache.get(macros);
  if (c !== undefined) return c;
  const names = Object.keys(macros).sort((a, b) => b.length - a.length);
  if (!names.length) { rowMacroCache.set(macros, null); return null; }
  const re = new RegExp('\\\\(' + names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?![a-zA-Z@])', 'g');
  const parts = Object.create(null);
  for (const n of names) parts[n] = parseRowBody(macros[n].body, macros[n].n);
  rowMacroCache.set(macros, c = { re, parts });
  return c;
}

function inCommentOrVerb(src, ls, pos) {
  for (let p = ls; p < pos; p++) {
    if (src[p] === '%') return true;
    if (src[p] === '\\') {
      const ve = verbEnd(src, p, src.length);
      if (ve >= 0) { if (pos <= ve) return true; p = ve; continue; }
      p++;
    }
  }
  return false;
}

/** The source with its row macros written out, or null when it calls none. */
function expandRows(src, macros) {
  const c = compileRowMacros(macros);
  if (!c) return null;
  const { re, parts } = c;
  re.lastIndex = 0;
  const segs = [];
  let text = '', last = 0, calls = 0, m;
  const put = (str, s0, call, arg) => { segs.push({ x0: text.length, x1: text.length + str.length, s0, call, arg }); text += str; };
  while ((m = re.exec(src))) {
    let bs = 0;
    while (m.index - 1 - bs >= 0 && src[m.index - 1 - bs] === '\\') bs++;
    if ((bs & 1) || inCommentOrVerb(src, src.lastIndexOf('\n', m.index) + 1, m.index)) continue;
    const mac = macros[m[1]], args = [];
    let q = m.index + m[0].length;
    for (let k = 0; k < mac.n; k++) {
      const a = skipWS(src, q), e = src[a] === '{' ? matchBrace(src, a) : -1;
      if (e < 0) break;
      args.push({ from: a + 1, to: e });
      q = e + 1;
    }
    if (args.length < mac.n) continue;                                   // not a call the table can read: left as it is
    const call = { name: m[1], n: mac.n, from: m.index, to: q };
    put(src.slice(last, m.index), last);
    for (const piece of parts[m[1]]) {
      if (typeof piece === 'string') put(piece, -1, call);
      else if (args[piece - 1]) put(src.slice(args[piece - 1].from, args[piece - 1].to), args[piece - 1].from, call, piece);
    }
    last = q;
    re.lastIndex = q;
    calls++;
  }
  if (!calls) return null;
  put(src.slice(last), last);
  return { text, segs };
}

/** First index k in segs with segs[k].x1 >= pos (or segs.length). */
function segIndex(segs, pos, cur = 0) {
  const n = segs.length;
  if (cur < n && (cur === 0 || segs[cur - 1].x1 < pos)) {
    while (cur < n && segs[cur].x1 < pos) cur++;
    return cur;
  }
  let lo = 0, hi = Math.min(cur, n);
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].x1 < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Where [a, b) of the written-out copy stands in the source: { from, to, own } or null when it is nowhere a cell could be edited. */
function sourceOf(x, a, b, raw, cur = 0) {
  const plain = [], args = [], calls = new Set();
  let inMacroLit = false;
  for (let k = segIndex(x.segs, a, cur); k < x.segs.length; k++) {
    const g = x.segs[k];
    if (g.x0 > b) break;
    if (a === b) {
      if (g.x1 < a) continue;
      if (g.s0 < 0) { if (g.x0 < a && a < g.x1) inMacroLit = true; continue; }
    } else {
      if (g.arg && g.x0 === g.x1 ? (g.x0 < a || g.x0 > b) : (g.x1 <= a || g.x0 >= b)) continue;
      if (g.s0 < 0) { if (g.call) calls.add(g.call); continue; }
    }
    (g.arg ? args : plain).push(g);
  }
  if (args.length) {
    // one argument, however often the macro uses it in the cell (\taskbox{#1}\label{guide:#1}); nothing of the table's own beside it
    const g = args[0];
    if (args.some((o) => o.call !== g.call || o.arg !== g.arg)) return null;
    if (a !== b && (plain.some((o) => o.x1 > a && o.x0 < b && o.x1 > o.x0) || (calls.size && (calls.size > 1 || !calls.has(g.call))))) return null;
    return { from: g.s0 + Math.max(a, g.x0) - g.x0, to: g.s0 + Math.min(b, g.x1) - g.x0, own: false };
  }
  if (a === b && raw) {
    const rArgs = [];
    for (let k = segIndex(x.segs, raw.from, cur); k < x.segs.length; k++) {
      const g = x.segs[k];
      if (g.x0 > raw.to) break;
      if (g.arg && g.x0 >= raw.from && g.x1 <= raw.to) rArgs.push(g);
    }
    if (rArgs.length) {
      const g = rArgs[0];
      if (rArgs.some((o) => o.call !== g.call || o.arg !== g.arg)) return null;
      return { from: g.s0, to: g.s0 + (g.x1 - g.x0), own: false };
    }
  }
  if (inMacroLit) return null;
  const g = plain.find((o) => o.x0 <= a && b <= o.x1);
  return g ? { from: g.s0 + a - g.x0, to: g.s0 + b - g.x0, own: true } : null;
}

/**
 * The model of a tabular: its columns and its rows of cells. A cell is { from, to, span, align, para }, with
 * [from, to) the range of its content in the source. In a row that a macro of the document writes (`macros`:
 * name -> { n, body }), a cell also has `tex`, what it shows, and its range is the argument that holds its
 * content, or null when it has none of its own to edit.
 */
export function tabularModel(src, macros) {
  const x = expandRows(src, macros);
  if (!x) return modelOf(src);
  const model = modelOf(x.text, true);
  if (!model) return null;
  let cur = 0;
  for (const row of model.rows) {
    for (const c of row.cells) {
      const raw = c._raw;
      cur = segIndex(x.segs, raw ? raw.from : c.from, cur);
      const at = sourceOf(x, c.from, c.to, raw, cur);
      delete c._raw;
      if (!at || !at.own) c.tex = x.text.slice(c.from, c.to);
      if (at && !at.own) {          // the argument without the space around it
        while (at.from < at.to && /\s/.test(src[at.from])) at.from++;
        while (at.to > at.from && /\s/.test(src[at.to - 1])) at.to--;
      }
      c.from = at ? at.from : null;
      c.to = at ? at.to : null;
    }
    if (row.end == null) continue;
    // the \\ that ends the row: the table's own, or the macro's; then a row is added after the call, as another call
    cur = segIndex(x.segs, row.end, cur);
    const g = cur < x.segs.length && x.segs[cur].x0 < row.end ? x.segs[cur] : null;
    if (g && g.s0 >= 0 && !g.arg) row.end = g.s0 + row.end - g.x0;
    else if (g && g.call) { row.end = g.call.to; row.add = '\\' + g.call.name + '{}'.repeat(g.call.n); }
    else row.end = null;
  }
  return model;
}

function scanMath(src, p, end, close) {
  const dbl = !close && src[p + 1] === '$';
  let depth = 0, fb = -1;
  for (let q = p + (close || dbl ? 2 : 1); q < end; q++) {
    const c = src[q];
    if (c === '%') { const nl = src.indexOf('\n', q); if (nl < 0 || nl >= end) return fb; q = nl; }
    else if (c === '\\') {
      if (close && src[q + 1] === close) {
        if (depth === 0) return q + 1;
        if (fb < 0) fb = q + 1;
      }
      q++;
    } else if (c === '{') depth++;
    else if (c === '}') { if (depth > 0) depth--; }
    else if (!close && c === '$' && (!dbl || src[q + 1] === '$')) {
      const hit = q + (dbl ? 1 : 0);
      if (depth === 0) return hit;
      if (fb < 0) fb = hit;
      if (dbl) q++;
    }
  }
  return fb;
}

function modelOf(src, keepRaw = false) {
  const m = /^\\begin\s*\{([a-zA-Z*]+)\}/.exec(src);
  if (!m) return null;
  let i = m[0].length;
  const end = src.lastIndexOf('\\end{' + m[1] + '}');
  if (end < 0) return null;
  const skip = (pos) => { const sk = SKIP_RE.exec(src.slice(pos, end)); return pos + (sk ? sk[0].length : 0); };
  if (m[1] === 'tabular*' || m[1] === 'tabularx' || m[1] === 'tabulary') {
    const j = skip(i), k = src[j] === '{' ? matchBrace(src, j, end) : -1;
    if (k >= 0) i = k + 1;
  }
  let j = skip(i);
  if (src[j] === '[') { const k = src.indexOf(']', j); if (k >= 0 && k < end) i = k + 1; }
  let spec = '';
  j = skip(i);
  if (src[j] === '{') {
    const k = matchBrace(src, j, end);
    if (k < 0) return null;
    spec = src.slice(j + 1, k);
    i = k + 1;
  }
  const cols = parseColSpec(spec);

  // split [i, end) at top-level \\ into rows and at top-level & into cells, keeping offsets
  const raw = [];
  let depth = 0, env = 0, cellFrom = i, cur = { cells: [], end: null };
  for (let p = i; p < end; p++) {
    const c = src[p];
    if (c === '%') { const nl = src.indexOf('\n', p); p = nl < 0 || nl >= end ? end : nl; continue; }
    if (c === '\\') {
      if (src[p + 1] === '\\' && depth === 0 && env === 0) {
        cur.cells.push({ from: cellFrom, to: p });
        let q = p + 2;
        if (src[q] === '*') q++;
        const o = /^[ \t]*\[[^\]\n]*\]/.exec(src.slice(q, Math.min(end, q + 30)));
        if (o) q += o[0].length;
        cur.end = q;
        raw.push(cur);
        cur = { cells: [], end: null };
        cellFrom = q; p = q - 1;
        continue;
      }
      const ve = verbEnd(src, p, end);
      if (ve >= 0) { p = ve; continue; }
      if (src.startsWith('\\begin{', p)) env++;
      else if (src.startsWith('\\end{', p) && env > 0) env--;
      else if (src[p + 1] === '(' || src[p + 1] === '[') {
        const e = scanMath(src, p, end, src[p + 1] === '(' ? ')' : ']');
        if (e >= 0) { p = e; continue; }
      }
      p++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') { if (depth > 0) depth--; }
    else if (c === '$') { const e = scanMath(src, p, end); if (e >= 0) p = e; }
    else if (c === '&' && depth === 0 && env === 0) { cur.cells.push({ from: cellFrom, to: p }); cellFrom = p + 1; }
  }
  cur.cells.push({ from: cellFrom, to: end });
  raw.push(cur);

  const rows = [];
  let pending = null;
  for (const r of raw) {
    let rule = pending;
    pending = null;
    // rules in front of the row belong to its top edge
    let at = r.cells[0].from;
    const stop = r.cells[0].to;
    for (;;) {
      const sk = SKIP_RE.exec(src.slice(at, stop));
      const q = at + (sk ? sk[0].length : 0);
      const mm = RULE_RE.exec(src.slice(q, stop));
      if (!mm) break;
      const name = mm[1] || mm[2] || mm[3] || mm[4] || mm[5];
      if (name === 'toprule' || name === 'bottomrule') rule = 'heavy';
      else if (name === 'midrule' || name === 'hline' || name === 'specialrule') rule = rule === 'heavy' ? 'heavy' : 'light';
      else if ((name === 'cmidrule' || name === 'cline') && !rule) rule = 'partial';
      at = q + mm[0].length;
    }
    r.cells[0].from = at;
    // A rule after the last cell of a row that does not end in \\ (the last row, written "…text\bottomrule") is that
    // row's bottom edge. Left in the cell, it is drawn nowhere and stands in the text of the cell when it is edited.
    let under = null;
    if (r.end == null) {
      for (const last = r.cells[r.cells.length - 1]; ;) {
        const [ta, tb] = trimCell(src, last.from, last.to);
        if (ta >= tb) break;
        const mm = RULE_END_RE.exec(src.slice(ta, tb));
        if (!mm || !src.slice(ta, ta + mm.index).trim()) break;      // a row of nothing but rules is read above
        let bs = 0;
        while (ta + mm.index - 1 - bs >= ta && src[ta + mm.index - 1 - bs] === '\\') bs++;
        if (bs & 1) break;
        under = mm[1] === 'toprule' || mm[1] === 'bottomrule' || under === 'heavy' ? 'heavy' : 'light';
        last.to = ta + mm.index;
      }
    }
    const cells = [];
    let ci = 0, any = false;
    for (let idx = 0; idx < r.cells.length; idx++) {
      const c = r.cells[idx];
      let [a, b] = trimCell(src, c.from, c.to);
      let span = 1, align = cols[ci] || 'left', rawRange = c;
      const mc = /^\\multicolumn\s*\{(\d+)\}\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}\s*\{/.exec(src.slice(a, b));
      if (mc) {
        span = parseInt(mc[1], 10) || 1;
        const al = parseColSpec(mc[2])[0];
        if (al) align = al;
        const open = a + mc[0].length - 1, k = matchBrace(src, open, b);
        rawRange = { from: open + 1, to: k >= 0 ? k : b };
        [a, b] = trimCell(src, rawRange.from, rawRange.to);
      }
      if (a < b) any = true;
      else if (!mc) {
        // an empty cell: new text goes one space in. When the gap runs over a line break or a
        // comment (the first cell of a row), it goes at the end of the gap, in front of the &.
        const gap = src.slice(c.from, c.to);
        const sameLine = idx > 0 && idx === r.cells.length - 1;
        a = b = !sameLine && /[\n%]/.test(gap) ? c.to : c.from + (gap[0] === ' ' ? 1 : 0);
      }
      const para = align === 'para';
      const cell = { from: a, to: b, span, align: para ? 'left' : align, para };
      if (keepRaw) cell._raw = rawRange;
      cells.push(cell);
      ci += span;
    }
    if (!any && cells.length === 1) { if (rule) pending = rule; continue; }   // nothing but rules
    rows.push({ rule, end: r.end, cells });
    if (under) pending = under;
  }
  return { cols, rows, bottom: pending };
}

/**
 * HTML for a tabular. Every cell carries data-c="from:to", the range of its content in the
 * text the table came from (base is where src starts in that text).
 */
export function tabularHtml(src, ctx = {}, base = 0) {
  const model = tabularModel(src, ctx.meta && ctx.meta.rowMacros);
  if (!model) return null;
  const { rows, bottom } = model;
  const width = Math.max(model.cols.length, ...rows.map((r) => r.cells.reduce((n, c) => n + c.span, 0)));
  let html = '<table class="tv-table"><tbody>';
  rows.forEach((row, ri) => {
    const cls = [];
    if (row.rule === 'heavy') cls.push('tv-rule-heavy');
    else if (row.rule === 'light') cls.push('tv-rule-light');
    if (ri === rows.length - 1 && bottom) cls.push(bottom === 'heavy' ? 'tv-rule-bottom-heavy' : 'tv-rule-bottom-light');
    html += `<tr class="${cls.join(' ')}"${row.end != null ? ` data-end="${base + row.end}"` : ''}${row.add ? ` data-add="${esc(row.add)}"` : ''} data-n="${width}">`;
    for (const c of row.cells) {
      // a cell of a row that a macro writes shows what the macro makes of it, and is edited in the argument it came from
      const at = c.from != null ? ` data-c="${base + c.from}:${base + c.to}"` : '';
      html += `<td style="text-align:${c.align}"${at}${c.para ? ' class="tv-para"' : ''}${c.span > 1 ? ` colspan="${c.span}"` : ''}>${texToHtml(c.tex != null ? c.tex : src.slice(c.from, c.to), ctx)}</td>`;
    }
    html += '</tr>';
  });
  return html + '</tbody></table>';
}
