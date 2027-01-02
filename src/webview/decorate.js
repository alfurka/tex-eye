// Turns the scanned token list into CodeMirror decorations: rendered math, headings,
// reference chips, tables, list bullets. Anything the cursor touches falls back to source.
import { Decoration, WidgetType, EditorView, showTooltip } from '@codemirror/view';
import { StateField, StateEffect, MapMode } from '@codemirror/state';
import { scan, number, softBreaks, LIST_ENVS, HIDE, HIDE_RAW, FLOATS, SUBFLOATS } from './latex.js';
import { renderMath, texToHtml, tabularHtml, titleHtml, inputHtml, referencesHtml, macroHtml, wrapParts, setMacros, esc, withGlue, isMathError, colorAttrs, renderGen } from './render.js';
import { TikzWidget, tikzRefresh } from './tikz.js';
import { FigureWidget } from './figures.js';
import {
  scanMarkdown, mdTableHtml, mdInlineToHtml,
  mdTableInsertRow, mdTableDeleteRow, mdTableInsertCol, mdTableDeleteCol,
} from './markdown.js';

// ------------------------------------------------------------------ state

export const setExternal = StateEffect.define();   // { aux, bib, rootPreamble, inputs, baseUri, rootBaseUri }
export const setMode = StateEffect.define();       // { source?, preambleOpen? }
export const assetsChanged = StateEffect.define();
export const setFocus = StateEffect.define();

// Source is revealed around the cursor only while the editor has focus, so an unfocused
// pane (e.g. next to the text editor) always shows the fully rendered document.
export const focusField = StateField.define({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setFocus)) v = e.value;
    return v;
  },
});

export const externalField = StateField.define({
  create: () => ({ aux: {}, bib: {}, rootPreamble: '', inputs: {}, baseUri: '', rootBaseUri: '', gen: 0, assetGen: 0 }),
  update(v, tr) {
    for (const e of tr.effects) {
      if (e.is(setExternal)) v = Object.assign({}, v, e.value, { gen: v.gen + 1, externalPending: false });
      if (e.is(assetsChanged)) v = Object.assign({}, v, { assetGen: v.assetGen + 1 });
    }
    return v;
  },
});

export const modeField = StateField.define({
  create: () => ({ source: false, preambleOpen: false, lang: 'tex' }),
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setMode)) v = Object.assign({}, v, e.value);
    return v;
  },
});

const has = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);

function sameRecord(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    const k = ka[i];
    if (!Object.prototype.hasOwnProperty.call(b, k) || a[k] !== b[k]) return false;
  }
  return true;
}

function precompute(sc) {
  const thmRanges = [], listRanges = [], floatRanges = [], floatSubs = [];
  const thmOpenPos = new Set(), thmClosePos = new Set();
  const openFloats = [];
  for (const e of sc.envs) {
    while (openFloats.length && openFloats[openFloats.length - 1].env.to <= e.from) openFloats.pop();
    if (e.begin.thm) {
      thmRanges.push([e.from, e.to]);
      if (e.begin.opt) {
        thmOpenPos.add(e.begin.opt.from);
        thmClosePos.add(e.begin.opt.to - 1);
      }
    }
    if (LIST_ENVS.has(e.name)) listRanges.push([e.from, e.to]);
    if (FLOATS[e.name]) {
      floatRanges.push([e.from, e.to]);
      const g = { env: e, subs: [] };
      openFloats.push(g);
      floatSubs.push(g);
    } else if (SUBFLOATS.has(e.name)) {
      for (const f of openFloats) if (e.from > f.env.from && e.to < f.env.to) f.subs.push(e);
    }
  }
  const subfloatGroups = floatSubs.filter((g) => g.subs.length >= 2);
  const hasMaketitle = sc.tokens.some((t) => t.type === 'maketitle');
  const macroMetaSig = JSON.stringify([sc.meta.rowMacros, sc.meta.textMacros, sc.meta.crefNames]);
  return { thmRanges, listRanges, floatRanges, subfloatGroups, thmOpenPos, thmClosePos, hasMaketitle, macroMetaSig };
}

function makeLabelSig(num) {
  let s = '';
  for (const [k, v] of num.labels) s += k + '=' + (v.text == null ? '' : v.text) + ':' + (v.name || '') + ';';
  for (const [k, v] of num.bibitems) s += '!' + k + '=' + (v || '') + ';';
  return s;
}

function parse(state, prev, prevExt) {
  const mode = state.field(modeField, false);
  if (mode && mode.lang === 'md') {
    const text = state.doc.toString();
    const sc = scanMarkdown(text);
    const num = { labels: new Map(), bibitems: new Map(), cited: new Set() };
    const pre = { thmRanges: [], listRanges: [], floatRanges: [], subfloatGroups: [], thmOpenPos: new Set(), thmClosePos: new Set(), hasMaketitle: false, macroMetaSig: '' };
    const ctx = { lang: 'md', meta: sc.meta, mdInlineToHtml };
    return { sc, num, ctx, flow: [], pre, labelSig: '' };
  }
  const ext = state.field(externalField);
  if (prev && prevExt && ext.rootPreamble === prevExt.rootPreamble && sameRecord(ext.inputs, prevExt.inputs)) {
    return { sc: prev.sc, num: prev.num, ctx: makeCtx(prev.sc, prev.num, ext), flow: prev.flow, pre: prev.pre, labelSig: prev.labelSig };
  }
  const text = state.doc.toString();
  const sc = scan(text, { rootPreamble: ext.rootPreamble });
  setMacros(sc.meta.defs, sc.meta);
  // the line breaks that are a space to TeX; an environment the view does not know keeps its lines
  const flow = softBreaks(text, sc, (e) => envKind(e.name, e.begin) === 'other');
  const pre = precompute(sc);
  const num = number(text, sc, ext.inputs || {});
  const labelSig = makeLabelSig(num);
  return { sc, num, ctx: makeCtx(sc, num, ext), flow, pre, labelSig };
}

export const parseField = StateField.define({
  create: (state) => parse(state, null, null),
  update(v, tr) {
    const prevExt = tr.startState.field(externalField);
    const ext = tr.state.field(externalField);
    if (tr.docChanged || ext.gen !== prevExt.gen) return parse(tr.state, tr.docChanged ? null : v, prevExt);
    return v;
  },
});

// ------------------------------------------------------------------ references and citations

const CREF_SHORT = { Equation: 'eq.', Figure: 'fig.' };
const UNESC = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
const htmlToText = (html) => html.replace(/<[^>]+>/g, '').replace(/&(?:amp|lt|gt|quot|#39);/g, (m) => UNESC[m]);

function makeCtx(sc, num, ext) {
  const bibInfo = (key) => {
    const b = has(ext.bib, key) ? ext.bib[key] : null;
    if (b) return b;
    const label = num.bibitems.get(key);
    if (label) {
      const m = /^\s*\{?(.*?)\((\d{4}[a-z]?|[^)]*)\)/.exec(label);
      if (m) return { a: m[1].trim(), y: m[2] };
      return { a: label, y: '' };
    }
    return null;
  };
  const ctx = {
    meta: sc.meta,
    refInfo(t) {
      let missing = false;
      const parts = t.keys.map((k) => {
        const l = num.labels.get(k);
        const txt = l && l.text != null ? l.text : (has(ext.aux, k) ? ext.aux[k] : null);
        if (txt == null) { missing = true; return k; }
        if (t.name === 'eqref') return '(' + txt + ')';
        if (t.name === 'cref' || t.name === 'Cref' || t.name === 'autoref') {
          let nm = l && l.name;
          if (!nm) return txt;
          // \\crefname{table}{Table}{Tables} in the preamble wins over cleveref's defaults
          const type = l.kind === 'eq' ? 'equation' : l.kind === 'sec' ? nm.toLowerCase() : l.kind === 'thm' ? nm.toLowerCase() : l.kind;
          const own = sc.meta.crefNames[type];
          const cap = (s, up) => (s ? (up ? s[0].toUpperCase() : s[0].toLowerCase()) + s.slice(1) : s);
          if (own && t.name !== 'autoref') nm = t.name === 'Cref' ? (own.C || cap(own.c, true)) : (own.c || cap(own.C, false));
          else if (t.name === 'cref') nm = CREF_SHORT[nm] || nm.toLowerCase();
          return nm + ' ' + (l.kind === 'eq' && t.name !== 'autoref' ? '(' + txt + ')' : txt);
        }
        return String(txt);
      });
      return { text: parts.join(', '), missing };
    },
    refText: (t) => ctx.refInfo(t).text,
    citeInfo(t) {
      syncBibCaches(ext, sc);
      let missing = false;
      const base = t.name.replace(/^C/, 'c').replace(/^(P|T)/, (c) => c.toLowerCase());
      const paren = base === 'citep' || base === 'parencite' || base === 'autocite' || base === 'citeyearpar';
      const items = t.keys.map((k) => {
        const b = bibInfo(k);
        if (!b) { missing = true; return esc(k); }
        let a = bibAuthorCache.get(b.a);
        if (a === undefined) {
          _perfCounters.bibAuthorRender++;
          a = texToHtml(b.a, { meta: sc.meta });
          if (bibAuthorCache.size >= 2000) bibAuthorCache.clear();
          bibAuthorCache.set(b.a, a);
        }
        const y = esc(b.y);
        switch (base) {
          case 'citet': case 'cite': case 'textcite':
            return `${a} (${y}${t.post && t.keys.length === 1 ? ', ' + texToHtml(t.post, { meta: sc.meta }) : ''})`;
          case 'citeauthor': return a;
          case 'citeyear': case 'citeyearpar': return y;
          case 'citealt': return `${a} ${y}`;
          default: return `${a}, ${y}`;
        }
      });
      const textual = base === 'citet' || base === 'cite' || base === 'textcite';
      let html = items.join('; ');
      if (!textual && t.post) html += ', ' + texToHtml(t.post, { meta: sc.meta });
      if (t.pre) html = texToHtml(t.pre, { meta: sc.meta }) + ' ' + html;
      if (paren) html = '(' + html + ')';
      return { html, missing };
    },
    citeText: (t) => htmlToText(ctx.citeInfo(t).html),
    /** The list \\bibliography / \\printbibliography prints: the cited entries of the .bib files. */
    referencesHtml() {
      const keys = num.cited;                     // also the \\cite's in files the document \\input's
      const all = keys.has('*');
      const entries = [];
      for (const k of all ? Object.keys(ext.bib) : keys) if (has(ext.bib, k) && ext.bib[k] && ext.bib[k].r) entries.push({ key: k, r: ext.bib[k].r });
      if (!entries.length) return null;
      const sig = `${ext.gen}|${renderGen}|${sc.meta.colorSig}|${entries.map((e) => e.key).join(',')}`;
      if (refsCache.sig !== sig) { refsCache.sig = sig; refsCache.html = referencesHtml(entries, { meta: sc.meta }); }
      return refsCache.html;
    },
  };
  return ctx;
}
const refsCache = { sig: null, html: null };
const bibTipCache = new Map();
const bibAuthorCache = new Map();
let bibTipSig = null;       // signature of state the cached .bib tooltips & authors were drawn with
export const _perfCounters = { tableStaticBuild: 0, tableRefBuild: 0, bibAuthorRender: 0 };

function syncBibCaches(ext, sc) {
  const sig = `${ext.gen}|${renderGen}|${sc.meta.colorSig}`;
  if (bibTipSig !== sig) {
    bibTipSig = sig;
    bibTipCache.clear();
    bibAuthorCache.clear();
  }
}

// ------------------------------------------------------------------ widgets

const blockHeights = new Map();
const BLOCK_HEIGHTS_MAX = 200;

function shortHash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

export function clearMeasuredHeights() {
  blockHeights.clear();
}

function rememberHeight(key, el) {
  if (!key || typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => {
    if (!el.isConnected) return;
    const h = el.offsetHeight;
    if (h > 0) {
      if (blockHeights.size >= BLOCK_HEIGHTS_MAX && !blockHeights.has(key)) {
        blockHeights.delete(blockHeights.keys().next().value);
      }
      blockHeights.delete(key);
      blockHeights.set(key, h);
    }
  });
}

function ignoreScrollableEvent(e, fallbackEl = null) {
  if (e.type === 'contextmenu') return false;
  if (e.type === 'mousedown' && (e.button !== 0 || e.shiftKey)) return false;
  const raw = e.type === 'selectionchange'
    ? (typeof document !== 'undefined' && document.getSelection ? document.getSelection()?.anchorNode : null)
    : e.target;
  const t = raw && raw.nodeType === 3 ? raw.parentElement : raw;
  const el = (t && typeof t.closest === 'function' ? t.closest('.tv-display, .tv-tablewrap') : null) || fallbackEl;
  return !!(el && el.scrollWidth > el.clientWidth);
}

function isScrollbarHit(el, view, e) {
  const rect = el.getBoundingClientRect();
  const sy = view.scaleY || 1;
  if (e.clientY - rect.top - (el.clientTop || 0) * sy >= el.clientHeight * sy) return true;
  const kd = el.querySelector('.katex-display');
  if (kd && e.clientY > kd.getBoundingClientRect().bottom + 2) return true;
  if (e.target === el && e.clientY >= rect.bottom - 18 * sy) return true;
  return false;
}

// Allows dragging/clicking horizontal scrollbars on overflowing display math / table containers across
// classic (Win/Linux) and overlay (Windows 11 Fluent / macOS) scrollbars and any zoom level, while
// still opening raw source on an ordinary click on the rendered formula itself (when `reveal` is true).
function attachScrollReveal(el, view, reveal = true) {
  let down = false, startScroll = 0, scrolled = false, downX = 0, downY = 0;
  let releaseGuard = null, bumpGuard = null;

  const guardSelection = () => {
    if (releaseGuard) releaseGuard();
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    let timer = null;
    const clear = () => {
      if (timer != null) { clearTimeout(timer); timer = null; }
      document.removeEventListener('selectionchange', stopSel, true);
      window.removeEventListener('mouseup', onEnd, true);
      window.removeEventListener('pointerup', onEnd, true);
      window.removeEventListener('pointercancel', onEnd, true);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('blur', clear);
      if (releaseGuard === clear) { releaseGuard = null; bumpGuard = null; }
    };
    const arm = (ms) => {
      if (timer != null) clearTimeout(timer);
      timer = setTimeout(clear, ms);
    };
    const stopSel = (ev) => {
      if (!el.isConnected) { clear(); return; }
      ev.stopImmediatePropagation();
    };
    const onEnd = () => arm(0);
    // Native scrollbar drags in Chromium do not fire DOM mouseup; keep armed while buttons !== 0,
    // clear immediately on buttons === 0 / pointerup / blur / destroy, with a generous failsafe.
    const onMove = (ev) => { if (ev.buttons === 0) clear(); else arm(15000); };
    document.addEventListener('selectionchange', stopSel, true);
    window.addEventListener('mouseup', onEnd, true);
    window.addEventListener('pointerup', onEnd, true);
    window.addEventListener('pointercancel', onEnd, true);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('blur', clear);
    releaseGuard = clear;
    bumpGuard = () => arm(15000);
    arm(15000);
  };

  el._cleanupScroll = () => { if (releaseGuard) releaseGuard(); };
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.shiftKey || el.scrollWidth <= el.clientWidth) { down = false; return; }
    e.stopPropagation();
    guardSelection();
    if (!reveal || isScrollbarHit(el, view, e)) {
      down = false;
      return;
    }
    down = true;
    startScroll = el.scrollLeft;
    scrolled = false;
    downX = e.clientX;
    downY = e.clientY;
  });
  el.addEventListener('scroll', () => {
    scrolled = true;
    if (bumpGuard) bumpGuard();
  }, { passive: true });
  if (reveal) {
    el.addEventListener('click', (e) => {
      const wasDown = down;
      down = false;
      if (!wasDown || !el.isConnected || el.scrollWidth <= el.clientWidth) return;
      if (scrolled || el.scrollLeft !== startScroll || isScrollbarHit(el, view, e)) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
      if (releaseGuard) releaseGuard();
      let pos;
      try { pos = view.posAtDOM(el); } catch { return; }
      if (pos == null) return;
      view.dispatch({ selection: { anchor: Math.min(pos + 1, view.state.doc.length) } });
      view.focus();
    });
  }
}

export class MathWidget extends WidgetType {
  constructor(tex, display, gen, cls, tag = 'span', est = -1, attrs = null, before = '', after = '') {
    super();
    this.tex = tex; this.display = display; this.gen = gen;
    this.cls = cls; this.tag = tag; this.est = est; this.attrs = attrs;
    this.before = before; this.after = after;
    this.heightKey = tag === 'div' ? `M|${display}|${tex}|${gen}` : null;
    this.dom = null;
  }
  eq(o) {
    const same = o instanceof MathWidget &&
      o.tex === this.tex && o.display === this.display && o.gen === this.gen &&
      o.cls === this.cls && o.tag === this.tag &&
      o.before === this.before && o.after === this.after &&
      sameRecord(o.attrs, this.attrs);
    if (same && this.dom && this.dom.isConnected !== false && !o.dom) o.dom = this.dom;
    return same;
  }
  toDOM(view) {
    const el = document.createElement(this.tag);
    el.className = this.cls;
    let html = renderMath(this.tex, this.display);
    if (!this.display) html = withGlue(html, this.before, this.after);
    el.innerHTML = html;
    if (this.attrs) for (const k in this.attrs) el.setAttribute(k, this.attrs[k]);
    if (this.display) {
      this.dom = el;
      attachScrollReveal(el, view);
    } else if (this.before || this.after) {
      el.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        let pos;
        try { pos = view.posAtDOM(el); } catch { return; }
        if (pos == null) return;
        e.preventDefault();
        view.dispatch({ selection: { anchor: Math.min(pos + this.before.length, view.state.doc.length) } });
        view.focus();
      });
    }
    if (this.heightKey) rememberHeight(this.heightKey, el);
    return el;
  }
  destroy(dom) {
    if (dom && dom._cleanupScroll) dom._cleanupScroll();
    if (this.dom === dom) this.dom = null;
  }
  get estimatedHeight() {
    if (this.heightKey) {
      const h = blockHeights.get(this.heightKey);
      if (h !== undefined) return h;
    }
    return this.est;
  }
  ignoreEvent(e) {
    return this.display ? ignoreScrollableEvent(e, this.dom) : false;
  }
}

class HtmlWidget extends WidgetType {
  constructor(html, cls, tag = 'span', est = -1, attrs = null) {
    super();
    this.html = html; this.cls = cls; this.tag = tag; this.est = est; this.attrs = attrs;
    this.dom = null;
  }
  eq(o) {
    const same = o instanceof HtmlWidget && o.html === this.html && o.cls === this.cls && o.tag === this.tag && sameRecord(o.attrs, this.attrs);
    if (same && this.dom && this.dom.isConnected !== false && !o.dom) o.dom = this.dom;
    return same;
  }
  toDOM(view) {
    const el = document.createElement(this.tag);
    el.className = this.cls;
    el.innerHTML = this.html;
    if (this.attrs) for (const k in this.attrs) el.setAttribute(k, this.attrs[k]);
    if (this.cls.includes('tv-display') || this.cls.includes('tv-tablewrap')) {
      this.dom = el;
      attachScrollReveal(el, view, !this.cls.includes('tv-preview'));
    }
    return el;
  }
  updateDOM(dom) {
    if (dom.tagName.toLowerCase() !== this.tag) return false;
    if (!dom.className.includes('tv-preview') || !this.cls.includes('tv-preview')) return false;
    dom.className = this.cls;
    dom.innerHTML = this.html;
    if (this.attrs && has(this.attrs, 'style')) dom.setAttribute('style', this.attrs.style);
    else dom.removeAttribute('style');
    if (this.attrs && has(this.attrs, 'data-input')) dom.setAttribute('data-input', this.attrs['data-input']);
    else dom.removeAttribute('data-input');
    if (this.attrs) {
      for (const k in this.attrs) if (k !== 'style' && k !== 'data-input') dom.setAttribute(k, this.attrs[k]);
    }
    this.dom = dom;
    return true;
  }
  destroy(dom) {
    if (dom && dom._cleanupScroll) dom._cleanupScroll();
    if (this.dom === dom) this.dom = null;
  }
  get estimatedHeight() { return this.est; }
  ignoreEvent(e) {
    return (this.cls.includes('tv-display') || this.cls.includes('tv-tablewrap')) ? ignoreScrollableEvent(e, this.dom) : false;
  }
}

class PreambleWidget extends WidgetType {
  constructor(lines, open, label = 'Preamble') { super(); this.lines = lines; this.open = open; this.label = label; }
  eq(o) { return o.lines === this.lines && o.open === this.open && o.label === this.label; }
  toDOM(view) {
    const el = document.createElement('div');
    el.className = 'tv-preamble-row';
    const b = document.createElement('span');
    b.className = 'tv-preamble';
    b.textContent = this.open ? `▾ ${this.label} — click to collapse` : `▸ ${this.label} · ${this.lines} lines`;
    b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      togglePreamble(view, !this.open);
    });
    el.appendChild(b);
    return el;
  }
  get estimatedHeight() { return 30; }
  ignoreEvent() { return true; }
}

class CheckboxWidget extends WidgetType {
  constructor(checked, relFrom, relTo) {
    super();
    this.checked = checked; this.relFrom = relFrom; this.relTo = relTo;
  }
  eq(o) { return o instanceof CheckboxWidget && o.checked === this.checked && o.relFrom === this.relFrom && o.relTo === this.relTo; }
  toDOM(view) {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'tv-md-check';
    cb.checked = this.checked;
    cb.tabIndex = -1;
    cb.setAttribute('aria-label', this.checked ? 'Checked task item' : 'Unchecked task item');
    const toggle = () => {
      let pos;
      try { pos = view.posAtDOM(cb); } catch { return; }
      if (pos == null) return;
      const from = pos + this.relFrom, to = pos + this.relTo;
      if (from < 0 || to > view.state.doc.length) return;
      view.dispatch({
        changes: { from, to, insert: this.checked ? ' ' : 'x' },
        userEvent: 'input',
      });
    };
    cb.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      toggle();
    });
    cb.addEventListener('change', () => {
      cb.checked = this.checked;
      toggle();
    });
    return cb;
  }
  ignoreEvent() { return true; }
}

// ------------------------------------------------------------------ editable tables
//
// A rendered table is edited cell by cell. Every <td> carries data-c="from:to", the range of
// its content: in the document for a tabular written there, in the other file for a table
// pulled in with \input. Committing a cell is an ordinary edit of that range, so undo, sync
// and source control see nothing special.

/** Where the table drawn in `wrap` comes from: { kind: 'doc', base, md? } or { kind: 'input', path, src }. */
function tableOrigin(view, wrap) {
  if (!wrap || !wrap.isConnected) return null;
  const pos = view.posAtDOM(wrap);
  const { sc } = view.state.field(parseField);
  const ext = view.state.field(externalField);
  const lineTo = view.state.doc.lineAt(pos).to;
  let lo = 0, hi = sc.tokens.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sc.tokens[mid].from < pos) lo = mid + 1; else hi = mid; }
  for (let k = lo; k < sc.tokens.length && sc.tokens[k].from <= lineTo; k++) {
    const t = sc.tokens[k];
    if (t.type === 'tabular') return { kind: 'doc', base: t.from, pos };
    if (t.type === 'md-table') return { kind: 'doc', base: t.from, pos, md: true };
    if (t.type === 'input' && has(ext.inputs, t.path) && ext.inputs[t.path] != null) return { kind: 'input', path: t.path, src: ext.inputs[t.path], pos };
  }
  return null;
}

const cellRange = (td) => td.dataset.c.split(':').map(Number);
const hostPost = (view, message) => view.dom.dispatchEvent(new CustomEvent('tv-post', { bubbles: true, detail: message }));

function cellSource(view, origin, td) {
  const [from, to] = cellRange(td);
  return origin.kind === 'doc' ? view.state.doc.sliceString(origin.base + from, origin.base + to) : origin.src.slice(from, to);
}

/** Replace [from, to) of the table's text (offsets as in data-c / data-end). */
function applyTableEdit(view, origin, from, to, insert, expect = null) {
  if (origin.kind === 'doc') {
    view.dispatch({ changes: { from: origin.base + from, to: origin.base + to, insert }, userEvent: 'input' });
    return;
  }
  // a table kept in another file: the host writes it there; show the result right away
  const cur = origin.src.slice(from, to);
  if (expect != null && cur !== expect) return;
  const next = origin.src.slice(0, from) + insert + origin.src.slice(to);
  hostPost(view, { type: 'editInput', path: origin.path, from, to, insert, expect: expect != null ? expect : cur });
  const inputs = Object.assign({}, view.state.field(externalField).inputs, { [origin.path]: next });
  view.dispatch({ effects: setExternal.of({ inputs }) });
}

/** The table widget now drawn where `origin` was (the DOM is rebuilt after an edit). */
function findTableWrap(view, origin) {
  for (const el of view.dom.querySelectorAll('.tv-tablewrap.tv-editable')) {
    try { if (view.posAtDOM(el) === origin.pos) return el; } catch (e) { /* detached */ }
  }
  return null;
}

function cellAt(wrap, ti, r, c) {
  const table = wrap && wrap.querySelectorAll('table.tv-table')[ti];
  const row = table && table.rows[r];
  if (!row) return null;
  const td = row.cells[Math.min(c, row.cells.length - 1)];
  return td && td.dataset.c ? td : null;
}

/** Escape unescaped `|` in a Markdown table cell without touching inline backtick code spans. */
function escapeMdCellPipes(s) {
  let out = '', i = 0;
  while (i < s.length) {
    if (s[i] === '`') {
      let run = 1;
      while (i + run < s.length && s[i + run] === '`') run++;
      let j = i + run, close = -1;
      while (j < s.length) {
        if (s[j] === '`') {
          let r2 = 1;
          while (j + r2 < s.length && s[j + r2] === '`') r2++;
          if (r2 === run) { close = j + r2; break; }
          j += r2;
        } else j++;
      }
      if (close >= 0) { out += s.slice(i, close); i = close; continue; }
      out += s.slice(i, i + run); i += run; continue;
    }
    if (s[i] === '\\' && i + 1 < s.length) { out += s.slice(i, i + 2); i += 2; continue; }
    if (s[i] === '|') { out += '\\|'; i++; continue; }
    out += s[i++];
  }
  return out;
}

/** Commit any in-progress table cell edit cleanly (e.g. before source toggle, save, or hide). */
export function commitOpenCell(view) {
  const open = view && view.dom && view.dom.querySelector('.tv-cell-input');
  if (!open) return;
  if (typeof open.blur === 'function') open.blur();
  if (open._commit) open._commit();
}

function restoreTableScroll(view, origin, sl) {
  if (!sl || !view || !view.dom) return;
  const nextWrap = findTableWrap(view, origin);
  if (nextWrap) nextWrap.scrollLeft = sl;
}

/** Count unescaped `|` characters outside inline backtick code spans in a Markdown table line. */
function countMdPipes(line) {
  let count = 0, ticks = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\' && ticks === 0) { i++; continue; }
    if (c === '`') {
      let n = 1;
      while (i + n < line.length && line[i + n] === '`') n++;
      if (ticks === 0) {
        let j = i + n, found = false;
        while (j < line.length) {
          if (line[j] === '`') {
            let m = 1;
            while (j + m < line.length && line[j + m] === '`') m++;
            if (m === n) { found = true; break; }
            j += m; continue;
          }
          j++;
        }
        if (found) ticks = n;
      } else if (n === ticks) ticks = 0;
      i += n - 1;
      continue;
    }
    if (c === '|' && ticks === 0) count++;
  }
  return count;
}

/**
 * When clearing the first or last header cell of a pipe-less Markdown table, promote the missing
 * outer pipe(s) across all lines of the table so the column count does not collapse.
 */
function promoteMdOuterPipes(tableSrc, from, to, isFirstHeader, isLastHeader, cols) {
  const origHeader = tableSrc.split(/\r\n|\n/, 1)[0];
  const headerTrim = origHeader.trim();
  const hasLeadPipe = headerTrim.startsWith('|');
  const hasTrailPipe = headerTrim.length > (hasLeadPipe ? 1 : 0) &&
    headerTrim.endsWith('|') && !/(?<!\\)(?:\\\\)*\\\|$/.test(headerTrim);
  const needLead = isFirstHeader && !hasLeadPipe;
  const needTrail = isLastHeader && !hasTrailPipe;
  if (!needLead && !needTrail) return null;
  const cleared = tableSrc.slice(0, from) + tableSrc.slice(to);
  const parts = cleared.split(/(\r\n|\n)/);
  const indentLen = /^[ \t]*/.exec(origHeader)[0].length;
  for (let i = 0; i < parts.length; i += 2) {
    let line = parts[i];
    if (i === parts.length - 1 && line === '') break;
    const trim = line.trim();
    let pipes = i > 0 ? countMdPipes(line) : 0;
    const lineHasTrail = trim.endsWith('|') && !/(?<!\\)(?:\\\\)*\\\|$/.test(trim);
    let lineHasLead = i === 0 ? hasLeadPipe : (trim.startsWith('|') && pipes >= cols + (hasTrailPipe && lineHasTrail ? 1 : 0));
    if (needLead && !lineHasLead) {
      let lead = 0;
      while (lead < indentLen && lead < line.length && (line[lead] === ' ' || line[lead] === '\t')) lead++;
      const rest = line.slice(lead);
      line = line.slice(0, lead) + (rest.startsWith(' ') || rest.startsWith('\t') ? '|' : '| ') + rest;
      lineHasLead = true;
      pipes++;
    }
    if (needTrail) {
      const alreadyTrail = i > 0 && lineHasTrail && pipes >= cols + ((hasLeadPipe || needLead) && lineHasLead ? 1 : 0);
      if (!alreadyTrail) line = line.replace(/[ \t]+$/, '') + ' |';
    }
    parts[i] = line;
  }
  return parts.join('');
}

function commitCellWithOrigin(view, origin, from, to, value, expect = null, scrollLeft = 0) {
  let curOrigin = origin;
  if (origin.kind === 'input') {
    const ext = view.state.field(externalField);
    if (!has(ext.inputs, origin.path) || ext.inputs[origin.path] == null) return false;
    curOrigin = Object.assign({}, origin, { src: ext.inputs[origin.path] });
  } else if (origin.base + from < 0 || origin.base + to > view.state.doc.length) {
    return false;
  }
  const old = curOrigin.kind === 'doc'
    ? view.state.doc.sliceString(curOrigin.base + from, curOrigin.base + to)
    : curOrigin.src.slice(from, to);
  const base = expect != null ? expect : old;
  const crlf = curOrigin.kind === 'input' ? curOrigin.src.includes('\r\n') : base.includes('\r\n');
  const baseNorm = base.includes('\r\n') ? base.replace(/\r\n/g, '\n') : base;
  if (curOrigin.md) {
    // Markdown pipe table cells are single-line and must escape unescaped pipes outside code spans.
    value = escapeMdCellPipes(value.replace(/\r\n?|\n/g, ' ').trim());
  } else {
    // a cell keeps the line breaks of its source; a blank line would end the paragraph, which a cell cannot hold
    value = value.replace(/\r\n?/g, '\n').replace(/[ \t]*\n(?:[ \t]*\n)+/g, '\n').trim();
  }
  if (value === baseNorm) return true;
  if (expect != null && old !== expect) return false;
  let ins = crlf ? value.replace(/\n/g, '\r\n') : value;
  // keep the source readable when text lands in a cell that was empty
  if (curOrigin.md) {
    if (ins === '') {
      const tok = view.state.field(parseField).sc.tokens.find((t) => t.type === 'md-table' && t.from === curOrigin.base);
      const hc = tok && tok.headerCells;
      if (hc && hc.length > 0) {
        const isFirst = hc[0].from === from && hc[0].to === to;
        const isLast = hc[hc.length - 1].from === from && hc[hc.length - 1].to === to;
        if (isFirst || isLast) {
          const tableSrc = view.state.doc.sliceString(tok.from, tok.to);
          const promoted = promoteMdOuterPipes(tableSrc, from, to, isFirst, isLast, hc.length);
          if (promoted != null) {
            applyTableEdit(view, curOrigin, 0, tableSrc.length, promoted);
            restoreTableScroll(view, curOrigin, scrollLeft);
            return true;
          }
        }
      }
    }
    const nextCh = view.state.doc.sliceString(curOrigin.base + to, curOrigin.base + to + 1);
    if (from === to && ins) {
      const prev = curOrigin.base + from > 0 ? view.state.doc.sliceString(curOrigin.base + from - 1, curOrigin.base + from) : '';
      if (prev === '|') ins = ' ' + ins;
      if (nextCh === '|') ins = ins + ' ';
    } else if (ins && nextCh === '|' && /(?<!\\)(?:\\\\)*\\$/.test(ins)) {
      // Prevent a trailing odd backslash from escaping the closing column pipe.
      ins = ins + ' ';
    }
    applyTableEdit(view, curOrigin, from, to, ins, base);
  } else {
    const text = curOrigin.kind === 'doc' ? view.state.doc.sliceString(curOrigin.base + to, curOrigin.base + to + 1) : curOrigin.src.slice(to, to + 1);
    const pad = from === to && ins && (text === '&' || text === '\\') ? ' ' : '';
    applyTableEdit(view, curOrigin, from, to, ins + pad, base);
  }
  restoreTableScroll(view, curOrigin, scrollLeft);
  return true;
}

/** Commit `value` into a cell. `then` (optional) names the cell to open next: { ti, r, c }. */
export function commitCell(view, wrap, td, value, then, expect = null) {
  const origin = tableOrigin(view, wrap);
  if (!origin) { if (then) view.focus(); return; }
  const [from, to] = cellRange(td);
  const sl = wrap ? wrap.scrollLeft || 0 : 0;
  const ok = commitCellWithOrigin(view, origin, from, to, value, expect, sl);
  if (!ok) { if (then) view.focus(); return; }
  if (then) requestAnimationFrame(() => {
    const td2 = cellAt(findTableWrap(view, origin), then.ti, then.r, then.c);
    if (td2) editCell(view, td2.closest('.tv-tablewrap'), td2);
    else view.focus();
  });
}

/** Add an empty row under the row of `td` and start typing in it. */
function addRowBelow(view, wrap, td) {
  const origin = tableOrigin(view, wrap);
  const tr = td && td.parentElement;
  if (!origin || !tr || tr.dataset.end == null) { view.focus(); return; }
  const at = Number(tr.dataset.end), n = Math.max(1, Number(tr.dataset.n) || tr.cells.length);
  const table = td.closest('table');
  const ti = [...wrap.querySelectorAll('table.tv-table')].indexOf(table), r = tr.rowIndex;
  const nl = origin.kind === 'input' && origin.src.includes('\r\n') ? '\r\n' : '\n';
  // under a row that a macro of the document writes (\trow{…}{…}{…}), another call of it
  const fallback = origin.md ? '| ' + new Array(n).fill('').join(' | ') + ' |' : new Array(n).fill('').join(' & ') + ' \\\\';
  const sl = wrap ? wrap.scrollLeft || 0 : 0;
  applyTableEdit(view, origin, at, at, nl + (tr.dataset.add || fallback), '');
  restoreTableScroll(view, origin, sl);
  requestAnimationFrame(() => {
    const td2 = cellAt(findTableWrap(view, origin), ti, r + 1, 0);
    if (td2) editCell(view, td2.closest('.tv-tablewrap'), td2);
    else view.focus();
  });
}

/**
 * Open the editor on one cell: its LaTeX source in a text field, all of it in view. A number gets a field its
 * own size; a cell that holds a paragraph gets one as wide as the cell was, on as many rows as the text takes.
 */
export function editCell(view, wrap, td) {
  if (td.classList.contains('tv-cell-editing')) return;
  const origin = tableOrigin(view, wrap);
  if (!origin) return;
  const openDoc = view.state.doc;
  const table = td.closest('table');
  const ti = [...wrap.querySelectorAll('table.tv-table')].indexOf(table);
  const r = td.parentElement.rowIndex, c = td.cellIndex;
  const [cellFrom, cellTo] = cellRange(td);
  const source = cellSource(view, origin, td);
  const shown = td.innerHTML;
  // As wide as the cell it stands in, so that the table keeps its columns while one of them is edited. A narrow
  // cell may widen for what is typed into it, up to a few words; beyond that the text takes another row.
  const sx = view.scaleX || 1;
  const cellWidth = Math.max(0, td.getBoundingClientRect().width / sx - 6);   // less the padding of a cell being edited
  const room = Math.max(0, Math.min(wrap.clientWidth - 8, window.innerWidth * 0.6) - 6);
  const inp = document.createElement('textarea');
  inp.className = 'tv-cell-input';
  inp.spellcheck = false;
  inp.rows = 1;
  inp.value = source;
  inp.style.minWidth = cellWidth + 'px';
  inp.style.maxWidth = `max(${cellWidth}px, min(${room}px, 28ch))`;
  const fit = () => {
    const longest = inp.value.split('\n').reduce((m, l) => Math.max(m, l.length), 0);
    inp.style.width = `calc(${Math.max(4, longest + 1)}ch + 0.8em + 2px)`;      // the text, the padding, the border
    inp.style.height = 'auto';
    inp.style.height = (inp.scrollHeight + 2) + 'px';
  };
  // on one row of the field: the keys that go up and down have nowhere to go in it, so they change cells
  const oneRow = () => !inp.value.includes('\n') && inp.scrollHeight < 1.7 * parseFloat(getComputedStyle(inp).lineHeight || '0');
  td.classList.add('tv-cell-editing');
  td.replaceChildren(inp);
  fit();
  if (wrap._syncPills) wrap._syncPills(r, c);
  let done = false;
  const close = (commit, then) => {
    if (done) return;
    done = true;
    const value = inp.value;
    td.classList.remove('tv-cell-editing');
    td.innerHTML = shown;
    if (wrap._hidePills) wrap._hidePills();
    if (commit) commitCell(view, wrap, td, value, then, source);
    else if (then) {
      const td2 = cellAt(wrap, then.ti, then.r, then.c);
      if (td2) editCell(view, wrap, td2);
      else view.focus();
    }
  };
  inp._commit = () => close(true);
  inp._commitOnDestroy = () => {
    if (done) return;
    done = true;
    const value = inp.value;
    const sl = wrap ? wrap.scrollLeft || 0 : 0;
    queueMicrotask(() => {
      if (view.dom && !view.dom.isConnected) return;
      if (origin.kind === 'doc' && view.state.doc !== openDoc) return;
      commitCellWithOrigin(view, origin, cellFrom, cellTo, value, source, sl);
    });
  };
  const rowCount = table.rows.length;
  const step = (dr, dc) => {
    let rr = r, cc = c + dc;
    if (dr) return rr + dr >= 0 && rr + dr < rowCount ? { ti, r: rr + dr, c } : null;
    if (cc >= table.rows[rr].cells.length) { rr++; cc = 0; }
    else if (cc < 0) { rr--; cc = rr >= 0 ? table.rows[rr].cells.length - 1 : 0; }
    return rr >= 0 && rr < rowCount ? { ti, r: rr, c: cc } : null;
  };
  inp.addEventListener('input', () => {
    fit();
    if (wrap._syncPills) wrap._syncPills(r, c);
  });
  inp.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') {
      inp.blur();
      close(true);
      return;
    }
    const leave = (commit, then) => { e.preventDefault(); close(commit, then); if (!then) view.focus(); };
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {       // commit, then a new row under this one
      e.preventDefault();
      close(true);
      const now = findTableWrap(view, origin) || wrap;
      addRowBelow(view, now, cellAt(now, ti, r, c) || td);
    } else if (e.key === 'Enter' && e.altKey) {                // a line break in the source of the cell
      e.preventDefault();
      if (!origin.md) {
        inp.setRangeText('\n', inp.selectionStart, inp.selectionEnd, 'end');
        fit();
      }
    } else if (e.key === 'Enter') leave(true, step(e.shiftKey ? -1 : 1, 0));
    else if (e.key === 'Tab') leave(true, step(0, e.shiftKey ? -1 : 1));
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      // in a text of several rows the keys move through it first, and leave the cell from its first or last place
      const down = e.key === 'ArrowDown';
      if (oneRow() || (down ? inp.selectionEnd === inp.value.length : inp.selectionStart === 0)) {
        const t = step(down ? 1 : -1, 0);
        if (t) leave(true, t);
      }
    } else if (e.key === 'Escape') leave(false, null);
    e.stopPropagation();
  });
  inp.addEventListener('blur', () => close(true));
  inp.focus();
  // a number is typed over; a paragraph is added to, or clicked into
  if (oneRow()) inp.select();
  else inp.setSelectionRange(inp.value.length, inp.value.length);
}

/** A rendered table whose cells can be edited where they are. */
export class TableWidget extends WidgetType {
  constructor(html, cls, tag = 'div', est = -1, attrs = null, heightKey = null, md = false) {
    super();
    this.html = html; this.cls = cls; this.tag = tag; this.est = est; this.attrs = attrs;
    this.md = !!md;
    this.heightKey = tag === 'div' ? (heightKey || `T|${cls}|${attrs && attrs.style || ''}|${html.length}|${shortHash(html)}`) : null;
  }
  eq(o) {
    return o instanceof TableWidget && o.html === this.html && o.cls === this.cls && o.tag === this.tag && o.md === this.md && sameRecord(o.attrs, this.attrs);
  }
  toDOM(view) {
    const el = document.createElement(this.tag);
    el.className = this.cls + ' tv-editable';
    el.innerHTML = this.html;
    if (this.attrs) for (const k in this.attrs) el.setAttribute(k, this.attrs[k]);
    if (this.tag === 'div') {            // a table on its own lines gets a way back to its source
      const tools = document.createElement('span');
      tools.className = 'tv-table-tools';
      tools.innerHTML = '<button type="button" data-act="source" title="Edit the source of this table">&lt;/&gt;</button>';
      el.appendChild(tools);
    }
    let colPill = null, rowPill = null;
    if (this.md && this.tag === 'div') {
      colPill = document.createElement('div');
      colPill.className = 'tv-tbl-pill tv-tbl-col-pill';
      colPill.innerHTML =
        '<button type="button" data-act="add-col-left" title="Insert column left">+←</button>' +
        '<button type="button" data-act="del-col" title="Delete column">×</button>' +
        '<button type="button" data-act="add-col-right" title="Insert column right">+→</button>';
      rowPill = document.createElement('div');
      rowPill.className = 'tv-tbl-pill tv-tbl-row-pill';
      rowPill.innerHTML =
        '<button type="button" data-act="add-row-above" title="Insert row above">+↑</button>' +
        '<button type="button" data-act="del-row" title="Delete row">×</button>' +
        '<button type="button" data-act="add-row-below" title="Insert row below">+↓</button>';
      el.appendChild(colPill);
      el.appendChild(rowPill);
      const delColBtn = colPill.querySelector('[data-act="del-col"]');
      const addRowAboveBtn = rowPill.querySelector('[data-act="add-row-above"]');
      const delRowBtn = rowPill.querySelector('[data-act="del-row"]');
      const toolsEl = el.querySelector('.tv-table-tools');
      const table = el.querySelector('table.tv-table');
      let hideTimer = null;
      let overZone = null; // null | 'colPill' | 'rowPill' | 'th' | 'td0'
      let shownCol = -1, shownRow = -1;
      const cancelHide = () => { if (hideTimer != null) { clearTimeout(hideTimer); hideTimer = null; } };
      el._cleanupTable = cancelHide;
      const hideCol = () => { shownCol = -1; colPill.classList.remove('tv-pill-show'); };
      const hideRow = () => { shownRow = -1; rowPill.classList.remove('tv-pill-show'); };
      const hidePills = () => { cancelHide(); hideCol(); hideRow(); };
      const scheduleHide = () => {
        if (hideTimer != null) return;
        hideTimer = setTimeout(() => {
          hideTimer = null;
          if (!el.isConnected) return;
          if (!el.querySelector('.tv-cell-input')) hidePills();
        }, 140);
      };
      const activeCell = () => {
        const inp = el.querySelector('.tv-cell-input');
        const cell = inp && inp.closest('td, th');
        if (!cell || !el.contains(cell) || !cell.parentElement) return null;
        return { r: cell.parentElement.rowIndex, c: cell.cellIndex };
      };
      const showCol = (c, force = false) => {
        const th = table && table.rows[0] && table.rows[0].cells[c];
        if (!th) return;
        if (!force && shownCol === c && colPill.classList.contains('tv-pill-show')) return;
        shownCol = c;
        if (delColBtn) delColBtn.disabled = table.rows[0].cells.length <= 1;
        colPill.dataset.c = String(c);
        colPill.classList.add('tv-pill-show');
        const sx = view.scaleX || 1, sy = view.scaleY || 1;
        const er = el.getBoundingClientRect();
        const cr = th.getBoundingClientRect();
        const cellLeft = (cr.left - er.left) / sx + el.scrollLeft;
        const cellTop = (cr.top - er.top) / sy + el.scrollTop;
        const cellW = cr.width / sx;
        const pw = colPill.offsetWidth || 64;
        const ph = colPill.offsetHeight || 20;
        let left = Math.max(2, Math.min(el.scrollWidth - pw - 2, cellLeft + cellW / 2 - pw / 2));
        if (toolsEl) {
          const tLeft = toolsEl.offsetLeft - 4;
          const tRight = toolsEl.offsetLeft + (toolsEl.offsetWidth || 28) + 4;
          if (left < tRight && left + pw > tLeft) {
            const leftOpt = Math.max(2, tLeft - pw);
            const rightOpt = tRight;
            left = (rightOpt + pw <= el.scrollWidth - 2 && Math.abs(rightOpt - left) < Math.abs(leftOpt - left))
              ? rightOpt
              : leftOpt;
          }
        }
        const top = Math.max(2, cellTop - ph - 3);
        colPill.style.left = left + 'px';
        colPill.style.top = top + 'px';
      };
      const showRow = (r, force = false) => {
        const headerOnly = !!(table && table.rows.length === 1);
        if (r < 1 && !(headerOnly && r === 0)) { hideRow(); return; }
        const td = table && table.rows[r] && table.rows[r].cells[0];
        if (!td) return;
        if (!force && shownRow === r && rowPill.classList.contains('tv-pill-show')) return;
        shownRow = r;
        const isHeader = r === 0;
        if (addRowAboveBtn) addRowAboveBtn.disabled = isHeader;
        if (delRowBtn) delRowBtn.disabled = isHeader;
        rowPill.dataset.r = String(r);
        rowPill.classList.add('tv-pill-show');
        const sx = view.scaleX || 1, sy = view.scaleY || 1;
        const er = el.getBoundingClientRect();
        const cr = td.getBoundingClientRect();
        const cellLeft = (cr.left - er.left) / sx + el.scrollLeft;
        const cellTop = (cr.top - er.top) / sy + el.scrollTop;
        const cellH = cr.height / sy;
        const pw = rowPill.offsetWidth || 64;
        const ph = rowPill.offsetHeight || 20;
        const left = Math.max(2, cellLeft - pw - 4);
        const top = Math.max(2, cellTop + cellH / 2 - ph / 2);
        rowPill.style.left = left + 'px';
        rowPill.style.top = top + 'px';
      };
      const syncToActiveCell = (force = false) => {
        const act = activeCell();
        if (!act) return false;
        cancelHide();
        showCol(act.c, force);
        if (act.r >= 1 || (table && table.rows.length === 1)) showRow(act.r, force);
        else hideRow();
        return true;
      };
      el._hidePills = () => {
        if (overZone === 'colPill' || overZone === 'th') { hideRow(); return; }
        if (overZone === 'rowPill' || overZone === 'td0') { hideCol(); return; }
        scheduleHide();
      };
      el._syncPills = (r, c) => {
        if (r == null || c == null) { el._hidePills(); return; }
        cancelHide();
        showCol(c, true);
        if (r >= 1 || (table && table.rows.length === 1)) showRow(r, true);
        else hideRow();
      };
      const onHover = (e) => {
        const t = e.target instanceof Element ? e.target : null;
        if (!t) return;
        if (colPill.contains(t)) {
          overZone = 'colPill';
          cancelHide();
          return;
        }
        if (rowPill.contains(t)) {
          overZone = 'rowPill';
          cancelHide();
          return;
        }
        const th = t.closest('th');
        if (th && el.contains(th) && th.parentElement && th.parentElement.rowIndex === 0) {
          overZone = 'th';
          cancelHide();
          showCol(th.cellIndex);
          if (table && table.rows.length === 1 && th.cellIndex === 0) showRow(0);
          else {
            const act = activeCell();
            if (!act || act.r < 1) hideRow();
          }
          return;
        }
        const td = t.closest('td');
        if (td && el.contains(td) && td.cellIndex === 0 && td.parentElement && td.parentElement.rowIndex >= 1) {
          overZone = 'td0';
          cancelHide();
          showRow(td.parentElement.rowIndex);
          if (!activeCell()) hideCol();
          return;
        }
        overZone = null;
        if (syncToActiveCell()) return;
        scheduleHide();
      };
      el.addEventListener('mousemove', onHover);
      el.addEventListener('mouseover', onHover);
      el.addEventListener('mouseleave', () => {
        overZone = null;
        if (!syncToActiveCell()) scheduleHide();
      });
    }
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || (e.target instanceof Element && e.target.closest('.tv-cell-input'))) return;
      if (el.scrollWidth > el.clientWidth && isScrollbarHit(el, view, e)) return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      if (this.md && this.tag === 'div' && target.closest('.tv-tbl-pill')) {
        e.preventDefault();
        e.stopPropagation();
        const pillBtn = target.closest('.tv-tbl-pill button[data-act]');
        if (!pillBtn || !el.contains(pillBtn) || pillBtn.disabled) return;
        const act = pillBtn.dataset.act;
        const targetCol = colPill && colPill.dataset.c != null ? Number(colPill.dataset.c) : NaN;
        const targetRow = rowPill && rowPill.dataset.r != null ? Number(rowPill.dataset.r) : NaN;
        const open = view.dom.querySelector('.tv-cell-input');
        const wasEditing = !!(open && el.contains(open));
        const openCell = wasEditing ? open.closest('td, th') : null;
        const activeRow = openCell && openCell.parentElement ? openCell.parentElement.rowIndex : 0;
        const prevPos = el.isConnected ? view.posAtDOM(el) : null;
        const openPos = open && open.isConnected ? view.posAtDOM(open) : Infinity;
        const len0 = view.state.doc.length;
        if (open) open.blur();                         // commits; may redraw this table or shift positions
        const shifted = prevPos != null ? (openPos < prevPos ? prevPos + (view.state.doc.length - len0) : prevPos) : null;
        const wrap = el.isConnected ? el : (shifted != null ? findTableWrap(view, { pos: shifted }) : null);
        const origin = tableOrigin(view, wrap);
        if (!origin) { if (open) view.focus(); return; }
        const tok = view.state.field(parseField).sc.tokens.find((t) => t.type === 'md-table' && t.from === origin.base);
        if (!tok) { if (open) view.focus(); return; }
        const tableSrc = view.state.doc.sliceString(tok.from, tok.to);
        let res = null;
        switch (act) {
          case 'add-col-left': res = mdTableInsertCol(tableSrc, tok, targetCol, 'left', activeRow); break;
          case 'add-col-right': res = mdTableInsertCol(tableSrc, tok, targetCol, 'right', activeRow); break;
          case 'del-col': res = mdTableDeleteCol(tableSrc, tok, targetCol, activeRow); break;
          case 'add-row-above': res = mdTableInsertRow(tableSrc, tok, targetRow, 'above'); break;
          case 'add-row-below': res = mdTableInsertRow(tableSrc, tok, targetRow, 'below'); break;
          case 'del-row': res = mdTableDeleteRow(tableSrc, tok, targetRow); break;
        }
        if (res) {
          const sl = wrap ? wrap.scrollLeft || 0 : 0;
          applyTableEdit(view, origin, res.from, res.to, res.insert);
          restoreTableScroll(view, origin, sl);
          if (act.startsWith('add-') || wasEditing) {
            requestAnimationFrame(() => {
              const td2 = res.focus ? cellAt(findTableWrap(view, origin), 0, res.focus.r, res.focus.c) : null;
              if (td2) editCell(view, td2.closest('.tv-tablewrap'), td2);
              else view.focus();
            });
          } else {
            view.focus();
          }
        } else if (open) {
          view.focus();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey) {
        const link = target.closest('td [data-href], th [data-href], td [data-input], th [data-input]');
        if (link && el.contains(link)) {
          e.preventDefault();
          if (link.dataset.href) {
            hostPost(view, { type: 'openExternal', url: link.dataset.href });
          } else if (link.dataset.input) {
            const dest = link.dataset.input;
            if (dest.startsWith('#')) {
              let want = dest.slice(1);
              try { want = decodeURIComponent(want); } catch { /* keep raw */ }
              want = want.toLowerCase();
              const { sc } = view.state.field(parseField);
              const seen = new Map();
              for (const t of sc.tokens) {
                if (t.type !== 'md-heading' || !t.inner) continue;
                const clean = view.state.sliceDoc(t.inner.from, t.inner.to).trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '');
                const gh = clean.replace(/\s/g, '-');
                const flat = clean.replace(/\s+/g, '-');
                const n = seen.get(gh) || 0;
                seen.set(gh, n + 1);
                if ((n ? `${gh}-${n}` : gh) === want || (n ? `${flat}-${n}` : flat) === want) {
                  const fromPos = el.isConnected ? view.posAtDOM(el) : view.state.selection.main.head;
                  const ev = new CustomEvent('tv-jump', { cancelable: true, detail: { pos: t.inner.from, fromPos } });
                  if (window.dispatchEvent(ev)) {
                    view.dispatch({ selection: { anchor: t.inner.from }, effects: EditorView.scrollIntoView(t.inner.from, { y: 'center' }) });
                    view.focus();
                  }
                  break;
                }
              }
            } else {
              hostPost(view, { type: 'open', path: dest });
            }
          }
          return;
        }
      }
      const wantsSource = !!(target.closest('[data-act="source"]') || e.metaKey || e.ctrlKey);
      const td = wantsSource ? null : target.closest('td[data-c], th[data-c]');
      const where = td && el.contains(td)
        ? { ti: [...el.querySelectorAll('table.tv-table')].indexOf(td.closest('table')), r: td.parentElement.rowIndex, c: td.cellIndex }
        : null;
      if (!wantsSource && !where) {
        const open = view.dom.querySelector('.tv-cell-input');
        if (open) open.blur();
        return;
      }
      e.preventDefault();
      const open = view.dom.querySelector('.tv-cell-input');
      const prevPos = el.isConnected ? view.posAtDOM(el) : null;
      const openPos = open && open.isConnected ? view.posAtDOM(open) : Infinity;
      const len0 = view.state.doc.length;
      if (open) open.blur();                         // commits; may redraw this table or shift positions
      const shifted = prevPos != null ? (openPos < prevPos ? prevPos + (view.state.doc.length - len0) : prevPos) : null;
      const wrap = el.isConnected ? el : (shifted != null ? findTableWrap(view, { pos: shifted }) : null);
      const origin = tableOrigin(view, wrap);
      if (!origin) { if (open) view.focus(); return; }
      if (wantsSource) {
        if (origin.kind === 'input') hostPost(view, { type: 'open', path: origin.path });
        else { view.dispatch({ selection: { anchor: origin.base + 1 }, scrollIntoView: true }); view.focus(); }
        return;
      }
      const td2 = cellAt(wrap, where.ti, where.r, where.c);
      if (td2) editCell(view, wrap, td2);
      else view.focus();
    });
    if (this.heightKey) rememberHeight(this.heightKey, el);
    return el;
  }
  destroy(dom) {
    if (!dom) return;
    if (dom._cleanupTable) dom._cleanupTable();
    const open = dom.querySelector && dom.querySelector('.tv-cell-input');
    if (open && open._commitOnDestroy) open._commitOnDestroy();
  }
  get estimatedHeight() {
    if (this.heightKey) {
      const h = blockHeights.get(this.heightKey);
      if (h !== undefined) return h;
    }
    return this.est;
  }
  ignoreEvent() { return true; }      // the table handles its own mouse and keys; the cursor stays put
}

/** A line break inside a paragraph, drawn as the space TeX makes of it. */
class JoinWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'tv-join';
    el.textContent = ' ';
    return el;
  }
  ignoreEvent() { return false; }
}

/** Subfigures of one float, side by side. */
class SubRowWidget extends WidgetType {
  constructor(items) {
    super();
    this.items = items;
    this.key = items.map((it) => [it.fig.key, it.caption, it.width].join('~')).join('||');
  }
  eq(o) { return o.key === this.key; }
  toDOM(view) {
    const el = document.createElement('div');
    el.className = 'tv-subrow';
    for (const it of this.items) {
      const cell = document.createElement('div');
      cell.className = 'tv-subcell';
      cell.style.flexBasis = `calc(${it.width}% - 1%)`;
      cell.appendChild(it.fig.toDOM(view));
      if (it.caption) {
        const c = document.createElement('div');
        c.className = 'tv-subcaption';
        c.innerHTML = it.caption;
        cell.appendChild(c);
      }
      el.appendChild(cell);
    }
    return el;
  }
  get estimatedHeight() { return 260; }
  ignoreEvent() { return false; }
}

// ------------------------------------------------------------------ builder

const LAYOUT_ENVS = new Set([
  'figure', 'figure*', 'table', 'table*', 'center', 'flushleft', 'flushright', 'quote', 'quotation',
  'minipage', 'subfigure', 'subtable', 'spacing', 'singlespace', 'landscape', 'sidewaystable',
  'sidewaysfigure', 'threeparttable', 'titlepage', 'small', 'footnotesize', 'frame',
  'sidewaystable*', 'sidewaysfigure*', 'wrapfigure', 'wraptable', 'adjustbox', 'adjustwidth',
  'doublespace', 'onehalfspace', 'singlespacing', 'onehalfspacing', 'doublespacing', 'multicols',
  'scriptsize', 'tiny', 'large', 'Large', 'normalsize', 'samepage', 'appendices', 'refsection',
  'threeparttablex', 'measuredfigure', 'subappendices', 'raggedright', 'sloppypar', 'appendix', 'justify',
]);
const CENTERED = new Set([
  'figure', 'figure*', 'table', 'table*', 'center', 'sidewaystable', 'sidewaysfigure',
  'sidewaystable*', 'sidewaysfigure*', 'titlepage',
]);
// \\renewcommand targets that only steer numbering or spacing: hidden like other layout commands.
const LAYOUT_MACRO = /^\\(the[A-Za-z]+|arraystretch|baselinestretch|tabcolsep|headrulewidth|footrulewidth)$/;
const FONT_SIZE = { tiny: 0.5, scriptsize: 0.7, footnotesize: 0.8, small: 0.9, normalsize: 1, large: 1.2, Large: 1.44 };
const LONG_CAPTION = 110; // characters; longer captions are set flush left like TeX's multi-line ones
const STYLE_CLASS = {
  em: 'tv-em', b: 'tv-b', bi: 'tv-b tv-em', sc: 'tv-sc', tt: 'tv-tt', u: 'tv-u', rm: 'tv-rm', sf: 'tv-sf',
  fn: 'tv-fn', caption: 'tv-caption-text', href: 'tv-link', sup: 'tv-sup', sub: 'tv-sub',
  strike: 'tv-strike', 'md-code': 'tv-md-code',
};
export const HIDE_INLINE = Decoration.replace({});
const HIDE_BLOCK = Decoration.replace({ block: true });
const JOIN = Decoration.replace({ widget: new JoinWidget() });
const THM_JOIN = Decoration.replace({ widget: new HtmlWidget(' ', 'tv-sym') });
const TIKZ_NOTE = "TeX Eye couldn't render this TikZ — showing source";
const TIKZ_NOTE_BLOCK = Decoration.widget({ widget: new HtmlWidget(TIKZ_NOTE, 'tv-tikz-note', 'div', 24), block: true, side: -1 });
const TIKZ_NOTE_INLINE = Decoration.widget({ widget: new HtmlWidget(TIKZ_NOTE, 'tv-tikz-note'), side: -1 });
// CodeMirror measures its default line height by picking the first short plain-text .cm-line in
// the viewport. Wrapping text on styled lines keeps it from mistaking a heading, note or abstract
// line for body text, which would otherwise reset the height map and jump the scroll position.
const STYLED_LINE = Decoration.mark({ tagName: 'span' });
const OWN_LINE = /(^| )tv-(src-line|pre|comment-line|h)[ |]/;   // line classes (in a lineKey) that never run into their neighbours
const SUB_GAP = /^(?:\s|~|%[^\n]*|\\(?:hfil|hfill|quad|qquad|smallskip|medskip|bigskip|par|newline|centering)\b|\\(?:hspace|vspace)\*?\s*\{[^{}]*\}|\\\\(?:\*?\s*(?:\[[^\]]*\])?)?)*$/;
const markCache = Object.create(null);
const markDeco = (cls) => markCache[cls] || (markCache[cls] = Decoration.mark({ class: cls, inclusive: true }));
const colorCache = Object.create(null);
const colorDeco = (a) => colorCache[a.class + a.style] || (colorCache[a.class + a.style] = Decoration.mark({ attributes: a, inclusive: true }));
const tableStaticCache = new Map();
let tableStaticSig = null;  // signature for ref-free tables (independent of labelSig)
const tableRefCache = new Map();
let tableRefSig = null;     // signature for tables whose render accessed refInfo/citeInfo
const decoGood = new WeakMap(); // DecorationSet -> Map<pos, { html, gen }> for display-math previews
const decoMeta = new WeakMap(); // DecorationSet -> { preambleKey, checks } for selection-only skip

function envKind(name, tok) {
  if (tok && tok.thm) return 'thm';
  if (LIST_ENVS.has(name)) return 'list';
  if (LAYOUT_ENVS.has(name)) return 'layout';
  if (name === 'tablenotes') return 'notes';
  if (name === 'abstract') return 'abstract';
  if (name === 'thebibliography') return 'bib';
  return 'other';
}

function touchSel(sel, from, to) {
  for (let i = 0; i < sel.length; i++) {
    const r = sel[i];
    if (r.empty) { if (r.head >= from && r.head <= to) return true; }
    else if ((r.anchor > from && r.anchor < to) || (r.head > from && r.head < to)) return true;
  }
  return false;
}

function preambleState(state, sc, mode, focused) {
  if (sc.bodyFrom <= 0) return { key: '', inside: false, part: null, pl: null };
  const doc = state.doc;
  const pl = doc.lineAt(Math.max(0, Math.min(doc.length, sc.bodyFrom - 1)));
  const main = state.selection.main;
  const sel = state.selection.ranges;
  const inside = focused && main.head <= pl.to;
  let part = null, partKey = '';
  if (inside && !mode.preambleOpen && sel.length === 1) {
    for (const k in sc.titleSrc) {
      const s = sc.titleSrc[k];
      if (s.to <= pl.from && main.from >= s.from && main.to <= s.to) { part = s; partKey = k; }
    }
  }
  const key = part ? 'p:' + partKey : (mode.preambleOpen || inside ? 'o' : 'c');
  return { key, inside, part, pl };
}

function sameTouch(state, meta) {
  const { sc } = state.field(parseField);
  const mode = state.field(modeField);
  const focused = state.field(focusField);
  if (preambleState(state, sc, mode, focused).key !== meta.preambleKey) return false;
  const sel = state.selection.ranges;
  const checks = meta.checks;
  for (let i = 0; i < checks.length; i += 3) {
    if (touchSel(sel, checks[i], checks[i + 1]) !== Boolean(checks[i + 2])) return false;
  }
  return true;
}

function build(state, prevGood = null) {
  const mode = state.field(modeField);
  if (mode.source) return Decoration.none;
  const { sc, ctx, flow, pre, labelSig } = state.field(parseField);
  const ext = state.field(externalField);
  const doc = state.doc;
  const sel = state.selection.ranges;
  const joined = new Set();  // line breaks drawn as a space

  const marks = [];          // mark + line decorations
  const reps = [];           // replace / widget decorations: {from, to, deco}
  const lines = new Map();   // line.from -> { cls: [], indent, style }
  let nextGood = null;       // display-math last-good HTML map, created only when a display formula is touched

  const focused = state.field(focusField);
  const checks = [];
  const touch = (from, to) => {
    const hit = focused && touchSel(sel, from, to);
    if (focused) checks.push(from, to, hit ? 1 : 0);
    return hit;
  };
  const mark = (from, to, cls) => { if (to > from) marks.push(markDeco(cls).range(from, to)); };
  // the color and background a token gives the text in [from, to)
  const paint = (from, to, t) => { const a = colorAttrs(t); if (a && to > from) marks.push(colorDeco(a).range(from, to)); };
  const rep = (from, to, deco) => { reps.push({ from, to, deco }); };
  const hidden = [];         // inline-hidden ranges, to collapse lines that show nothing at all
  const hide = (from, to) => { if (to > from) { rep(from, to, HIDE_INLINE); hidden.push({ from, to }); } };
  const widget = (from, to, w, block) => rep(from, to, Decoration.replace({ widget: w, block: !!block }));
  const lineInfo = (from) => {
    let li = lines.get(from);
    if (!li) lines.set(from, li = { cls: [], indent: 0 });
    return li;
  };
  const addLine = (from, cls) => { lineInfo(from).cls.push(cls); };
  const eachLine = (from, to, f) => {
    const a = doc.lineAt(from).number, b = doc.lineAt(Math.min(to, doc.length)).number;
    for (let n = a; n <= b; n++) f(doc.line(n));
  };
  const own = (from, to) => {
    const l1 = doc.lineAt(from), l2 = to <= l1.to ? l1 : doc.lineAt(to);
    if (/\S/.test(doc.sliceString(l1.from, from)) || /\S/.test(doc.sliceString(to, l2.to))) return null;
    return { from: l1.from, to: l2.to };
  };
  const next = (pos) => doc.sliceString(pos, pos + 1);

  // Precomputed environment ranges (theorem bars, list depth, floats, maketitle).
  const { thmRanges, listRanges, floatRanges, subfloatGroups, thmOpenPos, thmClosePos, hasMaketitle, macroMetaSig } = pre;
  const inThm = (pos) => thmRanges.some((r) => pos > r[0] && pos < r[1]);
  const listDepthAt = (pos) => listRanges.reduce((d, r) => d + (pos > r[0] && pos < r[1] ? 1 : 0), 0);
  const ctxClass = (pos) => (inThm(pos) ? ' tv-in-thm' : '');
  const ctxAttrs = (pos) => { const d = listDepthAt(pos); return d ? { style: `--tv-indent:${d}` } : null; };
  const inFloat = (pos) => floatRanges.some((r) => pos > r[0] && pos < r[1]);
  const firstTokenAt = (pos) => {       // index of the first token starting at or after pos
    let lo = 0, hi = sc.tokens.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sc.tokens[mid].from < pos) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const sizeAt = (pos) => {             // \\small, \\scriptsize… in force where a table starts
    const r = floatRanges.find((x) => pos > x[0] && pos < x[1]);
    if (!r) return null;
    let fs = null;
    for (let k = firstTokenAt(r[0]); k < sc.tokens.length && sc.tokens[k].from < pos; k++) {
      const u = sc.tokens[k];
      if (u.type === 'cs' && FONT_SIZE[u.name] != null) fs = FONT_SIZE[u.name];
    }
    return fs && fs !== 1 ? { style: `--tv-fs:${fs}` } : null;
  };
  const curTableStaticSig = `${ext.gen}|${renderGen}|${sc.meta.colorSig}|${macroMetaSig}`;
  if (tableStaticSig !== curTableStaticSig) { tableStaticSig = curTableStaticSig; tableStaticCache.clear(); }
  const curTableRefSig = `${curTableStaticSig}|${labelSig}`;
  if (tableRefSig !== curTableRefSig) { tableRefSig = curTableRefSig; tableRefCache.clear(); }
  syncBibCaches(ext, sc);
  const cachedTable = (key, make) => {
    let html = tableStaticCache.get(key);
    if (html !== undefined) return html;
    html = tableRefCache.get(key);
    if (html !== undefined) return html;
    let usedRef = false;
    const trackedCtx = ctx && ctx.refInfo ? Object.assign({}, ctx, {
      refInfo: (t) => { usedRef = true; return ctx.refInfo(t); },
      refText: (t) => { usedRef = true; return ctx.refText(t); },
      citeInfo: (t) => { usedRef = true; return ctx.citeInfo(t); },
      citeText: (t) => { usedRef = true; return ctx.citeText(t); },
    }) : ctx;
    html = make(trackedCtx);
    const cache = usedRef ? tableRefCache : tableStaticCache;
    if (usedRef) _perfCounters.tableRefBuild++;
    else _perfCounters.tableStaticBuild++;
    if (cache.size > 200) cache.clear();
    cache.set(key, html);
    return html;
  };

  // ---- preamble / frontmatter
  const preState = preambleState(state, sc, mode, focused);
  const preLabel = mode.lang === 'md' ? 'Frontmatter' : 'Preamble';
  if (sc.bodyFrom > 0) {
    const { inside, part, pl } = preState;
    const open = mode.preambleOpen || inside;
    if (part) {
      const a = doc.lineAt(part.from), b = doc.lineAt(part.to);
      const chip = new PreambleWidget(pl.number, false, preLabel);
      if (a.from > 0) widget(0, a.from - 1, chip, true);
      else rep(0, 0, Decoration.widget({ widget: chip, block: true, side: -1 }));
      eachLine(a.from, b.to, (l) => addLine(l.from, 'tv-pre'));
      if (b.to < pl.to) rep(b.to + 1, pl.to, HIDE_BLOCK);
    } else if (!open) {
      widget(0, pl.to, new PreambleWidget(pl.number, false, preLabel), true);
    } else {
      rep(0, 0, Decoration.widget({ widget: new PreambleWidget(pl.number, true, preLabel), block: true, side: -1 }));
      eachLine(0, pl.to, (l) => addLine(l.from, 'tv-pre'));
    }
  }

  let skip = 0;
  for (const t of sc.tokens) {
    if (t.from < skip) continue;
    switch (t.type) {
      case 'comment': {
        if (t.full) {
          const l = doc.lineAt(t.from);
          if (t.sep && !touch(l.from, l.to)) rep(l.from, l.to, HIDE_BLOCK);
          else addLine(l.from, 'tv-comment-line');
        } else mark(t.from, t.to, 'tv-comment');
        break;
      }

      case 'math': {
        skip = t.to;
        if (!t.display) {
          // Glue neighbouring punctuation to the formula so lines never break between them.
          let after = '';
          const tailSrc = doc.sliceString(t.to, t.to + 8);
          const gm = mode.lang === 'md'
            ? (/^(?:[.,;:!?)'"\u2019]+|['\u2019]s|-[a-zA-Z]{1,4})(?=\s|$)/.exec(tailSrc) || /^[.,;:!?)]{1,3}/.exec(tailSrc))
            : (/^(?:[.,;:!?)'"\u2019\]]+|['\u2019]s|-[a-zA-Z]{1,4})(?=\s|$)/.exec(tailSrc) || /^[.,;:!?)\]]{1,3}/.exec(tailSrc));
          if (gm && !/''|--/.test(gm[0])) after = gm[0];
          if (after && thmClosePos.size) {
            for (let k = 0; k < after.length; k++) {
              if (thmClosePos.has(t.to + k)) { after = after.slice(0, k); break; }
            }
          }
          let before = '';
          const pc = t.from > 0 ? doc.sliceString(t.from - 1, t.from) : '';
          if ((pc === '(' || (mode.lang !== 'md' && pc === '[')) && (t.from < 2 || /\s/.test(doc.sliceString(t.from - 2, t.from - 1)))) {
            if (!thmOpenPos.has(t.from - 1)) before = pc;
          }
          if (touch(t.from, t.to + Math.max(0, after.length - 1))) mark(t.from, t.to, 'tv-src tv-math-src');
          else widget(t.from - before.length, t.to + after.length, new MathWidget(t.tex, false, renderGen, 'tv-math', 'span', -1, null, before, after));
          break;
        }
        const o = own(t.from, t.to);
        const rev = touch(o ? o.from : t.from, o ? o.to : t.to);
        const rows = (t.tex.match(/\\\\/g) || []).length + 1;
        const est = 34 + rows * 30;
        if (!rev) {
          if (o) widget(o.from, o.to, new MathWidget(t.tex, true, renderGen, 'tv-display' + ctxClass(t.from), 'div', est, ctxAttrs(t.from)), true);
          else widget(t.from, t.to, new MathWidget(t.tex, true, renderGen, 'tv-display tv-display-inline'));
        } else {
          const html = renderMath(t.tex, true);
          let preview = html, stale = '';
          if (isMathError(html)) {
            const g = prevGood && prevGood.get(t.from);
            if (g && g.gen === renderGen) {
              preview = g.html;
              stale = ' tv-stale';
              (nextGood || (nextGood = new Map())).set(t.from, g);
            }
          } else {
            (nextGood || (nextGood = new Map())).set(t.from, { html, gen: renderGen });
          }
          const l2 = doc.lineAt(t.to);
          if (o) eachLine(t.from, t.to, (l) => addLine(l.from, 'tv-src-line'));
          else mark(t.from, t.to, 'tv-src tv-math-src');
          rep(l2.to, l2.to, Decoration.widget({
            widget: new HtmlWidget(preview, 'tv-display tv-preview' + stale + ctxClass(t.from), 'div', est, ctxAttrs(t.from)), block: true, side: 1,
          }));
        }
        break;
      }

      case 'tabular': {
        skip = t.to;
        const src = doc.sliceString(t.from, t.to);
        const html = cachedTable(src, (c) => tabularHtml(src, c));
        let o = own(t.from, t.to);
        if (!o) {
          // A table wrapped on its own line in \resizebox{…}{…}{\begin{tabular}…\end{tabular}} is still a block table.
          const lineStart = doc.lineAt(t.from).from;
          let wrap = null;
          for (let k = firstTokenAt(lineStart); k < sc.tokens.length && sc.tokens[k].from <= t.from; k++) {
            const u = sc.tokens[k];
            if (u.type === 'style' && u.inner && u.inner.from <= t.from && t.to <= u.inner.to &&
                !/\S/.test(doc.sliceString(u.inner.from, t.from)) && !/\S/.test(doc.sliceString(t.to, u.inner.to))) {
              wrap = u;
              break;
            }
          }
          if (wrap) o = own(wrap.from, wrap.to);
        }
        if (!html) { eachLine(t.from, t.to, (l) => addLine(l.from, 'tv-src-line')); break; }
        if (!o) { // shares its line with other material (a panel heading, a box around it): draw it in place
          if (touch(t.from, t.to)) mark(t.from, t.to, 'tv-src');
          else widget(t.from, t.to, new TableWidget(html, 'tv-tablewrap tv-table-inline', 'span', -1, sizeAt(t.from)));
          break;
        }
        const fsAttrs = sizeAt(t.from);
        const est = 30 + src.split('\\\\').length * 26;
        if (!touch(o.from, o.to)) {
          widget(o.from, o.to, new TableWidget(html, 'tv-tablewrap', 'div', est, fsAttrs), true);
        } else {
          eachLine(o.from, o.to, (l) => addLine(l.from, 'tv-src-line'));
          rep(o.to, o.to, Decoration.widget({ widget: new HtmlWidget(html, 'tv-tablewrap tv-preview', 'div', est, fsAttrs), block: true, side: 1 }));
        }
        break;
      }

      case 'verb': {
        skip = t.to;
        // a picture on lines of its own takes them whole, indentation included: left out, that is an empty row above it
        const o = own(t.from, t.to), from = o ? o.from : t.from, to = o ? o.to : t.to;
        if (mode.tikzPreview && !ext.externalPending && t.env === 'tikzpicture' && !touch(from, to)) {
          const src = doc.sliceString(t.from, t.to);
          // pgfplots only for a picture that draws an axis: loading it makes every picture several times slower
          const plots = /\\begin\{[a-z]*axis\*?\}|\\addplot|\\pgfplots/.test(src);
          const picture = new TikzWidget(src, (plots ? sc.meta.tikzPlots + '\n' : '') + sc.meta.tikzSetup, !!o);
          if (picture.ready) {
            widget(from, to, picture, !!o);
            break;
          }
          if (picture.failed) {
            rep(from, from, o ? TIKZ_NOTE_BLOCK : TIKZ_NOTE_INLINE);
          } else {
            // watched at both ends: a tall picture scrolled to from below, or jumped into, shows its last lines first
            rep(t.from, t.from, Decoration.widget({ widget: picture, side: -1 }));
            rep(t.to, t.to, Decoration.widget({ widget: picture, side: 1 }));
          }
        }
        if (t.inline) mark(t.from, t.to, 'tv-src');
        else eachLine(t.from, t.to, (l) => addLine(l.from, 'tv-src-line'));
        break;
      }

      case 'section': {
        const rev = touch(t.from, t.to);
        if (t.level <= 3) eachLine(t.from, t.to, (l) => addLine(l.from, 'tv-h tv-h' + t.level));
        else mark(t.inner.from, t.inner.to, 'tv-run-head');
        if (rev) {
          mark(t.open.from, t.open.to, 'tv-cs');
          mark(t.close.from, t.close.to, 'tv-cs');
        } else {
          if (t.num && t.level <= 3) widget(t.open.from, t.open.to, new HtmlWidget(esc(t.num), 'tv-secnum'));
          else hide(t.open.from, t.open.to);
          hide(t.close.from, t.close.to);
        }
        break;
      }

      case 'style': {
        const rev = touch(t.from, t.to);
        const cls = STYLE_CLASS[t.kind];
        if (cls) mark(t.inner.from, t.inner.to, cls);
        if (t.font) for (const k of t.font) mark(t.inner.from, t.inner.to, STYLE_CLASS[k]);   // a macro of the document's that sets its argument in bold
        paint(t.inner.from, t.inner.to, t);
        if (t.kind === 'caption') {
          const cls = 'tv-caption' + (t.inner.to - t.inner.from > LONG_CAPTION ? ' tv-caption-long' : '');
          eachLine(t.from, t.to, (l) => addLine(l.from, cls));
        } else if (t.kind === 'notes' && inFloat(t.from)) {
          eachLine(t.inner.from, t.inner.to, (l) => addLine(l.from, 'tv-notes'));
        }
        if (rev) {
          mark(t.open.from, t.open.to, 'tv-cs');
          mark(t.close.from, t.close.to, 'tv-cs');
        } else {
          // what a macro of the document's writes around its argument: the "[Hugo: " and "]" of \hugo{…}
          const [before, after] = wrapParts(t, ctx);
          if (t.kind === 'caption' && t.num) widget(t.open.from, t.open.to, new HtmlWidget(`${t.floatName} ${esc(t.num)}:&nbsp;`, 'tv-caption-label'));
          else if (t.kind === 'caption' && t.sub) widget(t.open.from, t.open.to, new HtmlWidget(`${esc(t.sub)}&nbsp;`, 'tv-caption-label tv-subcaption-label'));
          else if (t.kind === 'fn') widget(t.open.from, t.open.to, new HtmlWidget('note', 'tv-fn-mark'));
          else if (before) widget(t.open.from, t.open.to, new HtmlWidget(before, 'tv-macro', 'span', -1, { title: '\\' + t.name }));
          else hide(t.open.from, t.open.to);
          if (after) widget(t.close.from, t.close.to, new HtmlWidget(after, 'tv-macro', 'span', -1, { title: '\\' + t.name }));
          else hide(t.close.from, t.close.to);
        }
        break;
      }

      case 'ref': {
        if (touch(t.from, t.to)) { mark(t.from, t.to, 'tv-src'); break; }
        const info = ctx.refInfo(t);
        widget(t.from, t.to, new HtmlWidget(esc(info.text), 'tv-ref' + (info.missing ? ' tv-missing' : ''), 'span', -1,
          { 'data-key': t.keys[0], title: `\\${t.name}{${t.keys.join(',')}} — ⌘-click to jump` }));
        break;
      }
      case 'cite': {
        if (touch(t.from, t.to)) { mark(t.from, t.to, 'tv-src'); break; }
        const info = ctx.citeInfo(t);
        const refs = t.keys.map((k) => {
          const r = has(ext.bib, k) && ext.bib[k] && ext.bib[k].r;
          if (!r) return null;
          let tip = bibTipCache.get(k);
          if (tip === undefined) {
            tip = htmlToText(texToHtml(r, { meta: sc.meta }));
            bibTipCache.set(k, tip);
          }
          return tip;
        }).filter(Boolean);
        const title = refs.length ? refs.join('\n') + `\n\\${t.name}{${t.keys.join(',')}}` : `\\${t.name}{${t.keys.join(',')}}`;
        widget(t.from, t.to, new HtmlWidget(info.html, 'tv-cite' + (info.missing ? ' tv-missing' : ''), 'span', -1,
          { 'data-cite': t.keys[0], title }));
        break;
      }
      case 'label': {
        if (touch(t.from, t.to)) mark(t.from, t.to, 'tv-src');
        else widget(t.from, t.to, new HtmlWidget(esc(t.key), 'tv-label'));
        break;
      }
      case 'input': {
        const src = has(ext.inputs, t.path) ? ext.inputs[t.path] : null;
        // the numbers its captions took are part of what is drawn
        const nums = t.sub ? t.sub.tokens.filter((u) => u.num && u.kind === 'caption').map((u) => u.num).join(',') : '';
        const html = src != null ? cachedTable(`\\input ${nums} ${src}`, (c) => inputHtml(src, c, t.sub)) : null;
        if (!html) {
          if (touch(t.from, t.to)) mark(t.from, t.to, 'tv-src');
          else widget(t.from, t.to, new HtmlWidget('↳ ' + esc(t.path), 'tv-input', 'span', -1, { 'data-input': t.path, title: '⌘-click to open' }));
          break;
        }
        const attrs = Object.assign({ 'data-input': t.path }, sizeAt(t.from));
        const o = own(t.from, t.to);
        const rev = touch(o ? o.from : t.from, o ? o.to : t.to);
        const est = 30 + src.split('\\\\').length * 26;
        if (!o) {
          if (rev) mark(t.from, t.to, 'tv-src');
          else widget(t.from, t.to, new TableWidget(html, 'tv-tablewrap tv-table-inline', 'span', -1, attrs));
        } else if (!rev) {
          widget(o.from, o.to, new TableWidget(html, 'tv-tablewrap', 'div', est, attrs), true);
        } else {
          mark(t.from, t.to, 'tv-src');
          rep(o.to, o.to, Decoration.widget({ widget: new HtmlWidget(html, 'tv-tablewrap tv-preview', 'div', est, attrs), block: true, side: 1 }));
        }
        break;
      }
      case 'url': {
        if (touch(t.from, t.to)) mark(t.from, t.to, 'tv-src');
        else widget(t.from, t.to, new HtmlWidget(esc(t.url), 'tv-link tv-tt'));
        break;
      }

      case 'item': {
        const l = doc.lineAt(t.from);
        const lead = /^\s*$/.test(doc.sliceString(l.from, t.from)) ? l.from : t.from;
        if (t.notes) {
          if (touch(lead, t.to)) { mark(t.from, t.to, 'tv-cs'); break; }
          const to = next(t.to) === ' ' ? t.to + 1 : t.to;
          if (t.custom) widget(lead, to, new HtmlWidget(texToHtml(t.label, ctx), 'tv-note-mark'));
          else hide(lead, to);
          break;
        }
        if (lead === l.from) addLine(l.from, 'tv-li-first');
        if (touch(lead, t.to)) { mark(t.from, t.to, 'tv-cs'); break; }
        const to = next(t.to) === ' ' ? t.to + 1 : t.to;
        const html = t.custom ? texToHtml(t.label, ctx) : esc(t.bullet == null ? '•' : t.bullet);
        widget(lead, to, new HtmlWidget(html, 'tv-bullet' + (t.custom ? ' tv-bullet-custom' : '')));
        break;
      }

      case 'begin': {
        if (!t.rec) { mark(t.from, t.to, 'tv-cs'); break; }
        const kind = envKind(t.env, t);
        if (kind === 'thm') {
          const headTo = t.opt ? t.opt.to : t.nameTo;
          if (touch(t.from, headTo)) { mark(t.from, t.nameTo, 'tv-cs'); break; }
          const proof = t.env === 'proof';
          const title = proof ? 'Proof' : esc(t.title) + (t.num ? ' ' + esc(t.num) : '');
          const sp = /\s/.test(next(headTo)) ? '' : ' ';
          if (t.opt) {
            widget(t.from, t.opt.from + 1, new HtmlWidget(proof ? '' : `<b>${title}</b> (`, 'tv-thm-head'));
            mark(t.opt.from + 1, t.opt.to - 1, proof ? 'tv-em' : 'tv-thm-note');
            widget(t.opt.to - 1, t.opt.to, new HtmlWidget(proof ? '.' + sp : ').' + sp, 'tv-thm-head'));
          } else {
            widget(t.from, t.nameTo, new HtmlWidget((proof ? `<em>${title}.</em>` : `<b>${title}.</b>`) + sp, 'tv-thm-head'));
          }
          // Run the heading into the first line of the body when it sits alone on its line.
          const hl = doc.lineAt(t.from);
          if (hl.number < doc.lines && !touch(hl.from, hl.to) && /^\s*$/.test(doc.sliceString(hl.from, t.from)) &&
              /^\s*(\\label\{[^{}]*\}\s*)*$/.test(doc.sliceString(headTo, hl.to))) {
            const nl = doc.line(hl.number + 1);
            if (nl.text.trim() !== '' && !/^\s*(\\begin\{|\\end\{|\\item\b|\\\[|\$\$)/.test(nl.text)) {
              rep(hl.to, hl.to + 1, THM_JOIN);
              joined.add(hl.to);
            }
          }
          break;
        }
        if (kind === 'other') { mark(t.from, t.to, 'tv-cs'); break; }
        const o = own(t.from, t.to);
        if (touch(o ? o.from : t.from, o ? o.to : t.to)) { mark(t.from, t.to, 'tv-cs'); break; }
        if (kind === 'abstract' && o) widget(o.from, o.to, new HtmlWidget('Abstract', 'tv-abstract-head', 'div', 30), true);
        else if (kind === 'bib' && o) widget(o.from, o.to, new HtmlWidget('References', 'tv-h tv-h1 tv-bib-head', 'div', 50), true);
        else if (o) rep(o.from, o.to, HIDE_BLOCK);
        else hide(t.from, t.to);
        break;
      }

      case 'end': {
        if (!t.rec) { mark(t.from, t.to, 'tv-cs'); break; }
        const kind = envKind(t.env, t.rec.begin);
        if (kind === 'other') { mark(t.from, t.to, 'tv-cs'); break; }
        const o = own(t.from, t.to);
        if (touch(o ? o.from : t.from, o ? o.to : t.to)) { mark(t.from, t.to, 'tv-cs'); break; }
        if (t.env === 'proof') {
          if (o) widget(o.from, o.to, new HtmlWidget('□', 'tv-qed tv-in-thm', 'div', 24), true);
          else widget(t.from, t.to, new HtmlWidget('□', 'tv-qed-inline'));
        } else if (o) rep(o.from, o.to, HIDE_BLOCK);
        else hide(t.from, t.to);
        break;
      }

      case 'bibitem': {
        const o = own(t.from, t.to);
        if (touch(o ? o.from : t.from, o ? o.to : t.to)) mark(t.from, t.to, 'tv-cs');
        else if (o) rep(o.from, o.to, HIDE_BLOCK);
        else hide(t.from, next(t.to) === ' ' ? t.to + 1 : t.to);
        break;
      }

      case 'graphics': {
        const o = own(t.from, t.to);
        if (touch(o ? o.from : t.from, o ? o.to : t.to)) { mark(t.from, t.to, 'tv-src'); break; }
        const w = new FigureWidget(t.path, t.opt, ext.baseUri, sc.meta.graphicsPaths, ext.assetGen, !!o, ext.rootBaseUri);
        if (o) widget(o.from, o.to, w, true);
        else widget(t.from, t.to, w);
        break;
      }

      case 'maketitle': {
        const o = own(t.from, t.to);
        if (!o) { mark(t.from, t.to, 'tv-cs'); break; }
        const html = titleHtml(sc.meta, ctx);
        if (!touch(o.from, o.to)) widget(o.from, o.to, new HtmlWidget(html, 'tv-titleblock', 'div', 130), true);
        else {
          // the cursor on \maketitle: the command, with the title block kept under it (and still clickable)
          mark(t.from, t.to, 'tv-cs');
          rep(o.to, o.to, Decoration.widget({ widget: new HtmlWidget(html, 'tv-titleblock tv-preview', 'div', 130), block: true, side: 1 }));
        }
        break;
      }

      case 'sym': {
        if (touch(t.from, t.to)) break;
        if (t.text === '') hide(t.from, t.to);
        else widget(t.from, t.to, new HtmlWidget(esc(t.text), 'tv-sym'));
        break;
      }

      case 'cs': {
        if (!t.br && !HIDE.has(t.name) && has(sc.meta.textMacros, t.name)) {
          // a macro the document defines for running text shows what it stands for
          const html = touch(t.from, t.to) ? null : macroHtml(t.name, ctx);
          if (html) {
            const to = doc.sliceString(t.to, t.to + 2) === '{}' ? t.to + 2 : t.to;
            widget(t.from, to, new HtmlWidget(html, 'tv-macro', 'span', -1, { title: '\\' + t.name }));
            break;
          }
        }
        if (t.br || !HIDE.has(t.name)) { mark(t.from, t.to, 'tv-cs'); break; }
        const o = own(t.from, t.to);
        if (touch(o ? o.from : t.from, o ? o.to : t.to)) mark(t.from, t.to, 'tv-cs');
        else if (o) rep(o.from, o.to, HIDE_BLOCK);
        else hide(t.from, next(t.to) === ' ' ? t.to + 1 : t.to);
        break;
      }

      case 'colorsw': {
        // \color{red}: what follows is red to the end of its group. In {\color{red} …} the braces
        // are part of the command, shown and hidden with it.
        paint(t.to, t.scopeTo, t);
        if (touch(t.open ? t.open.from : t.from, t.close ? t.close.to : t.to)) {
          mark(t.open ? t.open.from : t.from, t.to, 'tv-cs');
          if (t.close) mark(t.close.from, t.close.to, 'tv-cs');
        } else {
          hide(t.open ? t.open.from : t.from, next(t.to) === ' ' ? t.to + 1 : t.to);
          if (t.close) hide(t.close.from, t.close.to);
        }
        break;
      }

      case 'raw': {
        if (t.name === 'bibliography' || t.name === 'printbibliography') {
          const o = own(t.from, t.to);
          const html = o ? ctx.referencesHtml() : null;
          if (!html) { mark(t.from, t.to, 'tv-cs'); break; }
          const est = 60 + (html.split('tv-refs-entry').length - 1) * 52;
          if (!touch(o.from, o.to)) widget(o.from, o.to, new HtmlWidget(html, 'tv-refs', 'div', est), true);
          else {
            mark(t.from, t.to, 'tv-cs');
            rep(o.to, o.to, Decoration.widget({ widget: new HtmlWidget(html, 'tv-refs tv-preview', 'div', est), block: true, side: 1 }));
          }
          break;
        }
        const layout = HIDE_RAW.has(t.name) || (t.titlemeta && hasMaketitle) ||
          (t.name === 'renewcommand' && t.target != null && LAYOUT_MACRO.test(t.target));
        if (!layout) { mark(t.from, t.to, 'tv-cs'); break; }
        const o = own(t.from, t.to);
        if (touch(o ? o.from : t.from, o ? o.to : t.to)) mark(t.from, t.to, 'tv-cs');
        else if (o) rep(o.from, o.to, HIDE_BLOCK);
        else if (t.name === 'hspace' || t.name === 'hskip') widget(t.from, t.to, new HtmlWidget(' ', 'tv-sym'));
        else hide(t.from, t.to);
        break;
      }

      case 'enddoc': {
        eachLine(t.from, doc.length, (l) => addLine(l.from, 'tv-pre'));
        break;
      }

      case 'md-heading': {
        const rev = touch(t.from, t.to);
        if (t.level <= 4) eachLine(t.from, t.to, (l) => addLine(l.from, 'tv-h tv-h' + (t.level - 1)));
        else { eachLine(t.from, t.to, (l) => addLine(l.from, 'tv-h')); mark(t.inner.from, t.inner.to, 'tv-run-head'); }
        if (rev) {
          mark(t.open.from, t.open.to, 'tv-cs');
          if (t.close && t.close.to > t.close.from) mark(t.close.from, t.close.to, 'tv-cs');
        } else {
          hide(t.open.from, t.open.to);
          if (t.close && t.close.to > t.close.from) hide(t.close.from, t.close.to);
        }
        break;
      }

      case 'md-hr': {
        const lf = doc.lineAt(t.from).from;
        if (touch(t.from, t.to)) addLine(lf, 'tv-src-line');
        else if (t.from > lf) widget(t.from, t.to, new HtmlWidget('<hr class="tv-md-hr">', 'tv-md-hr-wrap', 'div', 22));
        else widget(t.from, t.to, new HtmlWidget('<hr class="tv-md-hr">', 'tv-md-hr-wrap', 'div', 22), true);
        break;
      }

      case 'md-quote': {
        addLine(t.lineFrom, 'tv-md-quote');
        if (t.depth > 1) lineInfo(t.lineFrom).indent += t.depth - 1;
        if (touch(t.lineFrom, t.lineTo)) mark(t.from, t.to, 'tv-cs');
        else hide(t.from, t.to);
        break;
      }

      case 'md-item': {
        const lf = doc.lineAt(t.from).from;
        lineInfo(lf).indent += t.indent;
        addLine(lf, 'tv-li-first');
        if (touch(t.from, t.to)) { mark(t.from, t.to, 'tv-cs'); break; }
        if (t.kind === 'task') widget(t.from, t.to, new CheckboxWidget(t.checked, t.checkFrom - t.from, t.checkTo - t.from));
        else if (t.kind === 'ol') widget(t.from, t.to, new HtmlWidget(esc(t.marker), 'tv-bullet'));
        else widget(t.from, t.to, new HtmlWidget(['•', '–', '∗', '·'][(t.indent - 1) % 4], 'tv-bullet'));
        break;
      }

      case 'md-codeblock': {
        skip = t.to;
        const rev = touch(t.from, t.to);
        eachLine(t.from, t.to, (l) => addLine(l.from, 'tv-md-code-line'));
        if (!rev) {
          if (t.lang) widget(t.openFrom, t.openTo, new HtmlWidget(esc(t.lang), 'tv-md-code-lang', 'div', 20), true);
          else rep(t.openFrom, t.openTo, HIDE_BLOCK);
          if (t.closeTo > t.closeFrom) rep(t.closeFrom, t.closeTo, HIDE_BLOCK);
        }
        break;
      }

      case 'md-table': {
        skip = t.to;
        const html = cachedTable('md:' + doc.sliceString(t.from, t.to), () => mdTableHtml(t));
        const est = 36 + (t.rows.length + 1) * 28;
        if (!touch(t.from, t.to)) {
          widget(t.from, t.to, new TableWidget(html, 'tv-tablewrap tv-md-wrap', 'div', est, null, null, true), true);
        } else {
          eachLine(t.from, t.to, (l) => addLine(l.from, 'tv-src-line'));
          rep(t.to, t.to, Decoration.widget({ widget: new HtmlWidget(html, 'tv-tablewrap tv-preview', 'div', est), block: true, side: 1 }));
        }
        break;
      }

      case 'md-link': {
        const isHttp = /^(?:https?:\/\/|mailto:)/i.test(t.url);
        const attrs = isHttp
          ? { 'data-href': t.url, title: `${t.url} — ⌘/Ctrl-click to open` }
          : { 'data-input': t.url, title: `${t.url} — ⌘/Ctrl-click to open` };
        if (t.inner.to > t.inner.from) marks.push(Decoration.mark({ class: 'tv-link', attributes: attrs, inclusive: true }).range(t.inner.from, t.inner.to));
        if (touch(t.from, t.to)) {
          mark(t.open.from, t.open.to, 'tv-cs');
          mark(t.close.from, t.close.to, 'tv-cs');
        } else {
          hide(t.open.from, t.open.to);
          hide(t.close.from, t.close.to);
        }
        break;
      }

      case 'md-autolink': {
        if (touch(t.from, t.to)) mark(t.from, t.to, 'tv-src');
        else widget(t.from, t.to, new HtmlWidget(esc(t.url), 'tv-link tv-tt', 'span', -1, { 'data-href': t.url, title: `${t.url} — ⌘/Ctrl-click to open` }));
        break;
      }

      case 'md-image': {
        const o = own(t.from, t.to);
        if (touch(o ? o.from : t.from, o ? o.to : t.to)) { mark(t.from, t.to, 'tv-src'); break; }
        if (/^https?:\/\//i.test(t.url)) {
          widget(t.from, t.to, new HtmlWidget('🖼 ' + esc(t.alt || t.url), 'tv-input', 'span', -1, { 'data-href': t.url, title: `${t.url} — ⌘/Ctrl-click to open` }));
        } else {
          let imgPath = t.url.replace(/[?#].*$/, '');
          try { imgPath = decodeURIComponent(imgPath); } catch {}
          const w = new FigureWidget(imgPath, '', ext.baseUri, [], ext.assetGen, !!o, ext.rootBaseUri);
          if (o) widget(o.from, o.to, w, true);
          else widget(t.from, t.to, w);
        }
        break;
      }

      case 'md-escape': {
        if (!touch(t.from, t.to)) hide(t.from, t.from + 1);
        break;
      }
      default:
    }
  }

  // ---- environment bodies
  for (const e of sc.envs) {
    const kind = envKind(e.name, e.begin);
    if (kind === 'thm') {
      const cls = e.name === 'proof' ? 'tv-thm tv-proof' : 'tv-thm';
      eachLine(e.from, e.to, (l) => addLine(l.from, cls));
    } else if (kind === 'list') {
      eachLine(e.from, e.to, (l) => { lineInfo(l.from).indent++; });
    } else if (kind === 'abstract') {
      eachLine(e.from, e.to, (l) => addLine(l.from, 'tv-abstract'));
    } else if (kind === 'bib') {
      eachLine(e.from, e.to, (l) => addLine(l.from, 'tv-bib'));
    } else if (kind === 'notes') {
      eachLine(e.from, e.to, (l) => addLine(l.from, 'tv-notes'));
    } else if (CENTERED.has(e.name)) {
      eachLine(e.from, e.to, (l) => addLine(l.from, 'tv-center'));
    } else if (e.name === 'quote' || e.name === 'quotation') {
      eachLine(e.from, e.to, (l) => addLine(l.from, 'tv-quote'));
    }
  }

  // ---- subfigures: consecutive subfigures separated only by layout/whitespace/comments form a row
  for (const g of subfloatGroups) {
    const subs = g.subs;
    let start = 0;
    while (start < subs.length) {
      let end = start + 1;
      while (end < subs.length && SUB_GAP.test(doc.sliceString(subs[end - 1].to, subs[end].from))) end++;
      const run = subs.slice(start, end);
      start = end;
      if (run.length < 2) continue;
      const items = [];
      for (const x of run) {
        let fig = null, caption = '', n = 0;
        for (let k = firstTokenAt(x.from); k < sc.tokens.length && sc.tokens[k].from < x.to; k++) {
          const u = sc.tokens[k];
          if (u.type === 'graphics') { n++; fig = fig || new FigureWidget(u.path, u.opt, ext.baseUri, sc.meta.graphicsPaths, ext.assetGen, true, ext.rootBaseUri, true); }
          else if (u.type === 'tabular' || u.type === 'math' && u.display) n = 9;
          else if (u.type === 'style' && u.kind === 'caption' && !caption) {
            caption = (u.sub ? `<span class="tv-subcaption-label">${esc(u.sub)}</span> ` : '') + texToHtml(doc.sliceString(u.inner.from, u.inner.to), ctx);
          }
        }
        if (n !== 1) { items.length = 0; break; }      // not a plain image per subfigure: leave it as lines
        const m = /([\d.]*)\s*\\(?:textwidth|linewidth|columnwidth|hsize)/.exec(x.begin.arg || '');
        const frac = m ? (m[1] === '' ? 1 : parseFloat(m[1])) : 1 / run.length;
        items.push({ fig, caption, width: Math.round(Math.min(1, Math.max(0.1, frac)) * 1000) / 10 });
      }
      if (!items.length) continue;
      const a = own(run[0].from, run[0].begin.to), b = own(run[run.length - 1].end.from, run[run.length - 1].to);
      if (!a || !b || touch(a.from, b.to)) continue;
      widget(a.from, b.to, new SubRowWidget(items), true);
    }
  }

  // ---- source indentation means nothing in the rendered view: hide it (LaTeX only; Markdown code/lists use indentation)
  if (mode.lang !== 'md') {
    const endPos = sc.tail >= 0 ? sc.tail : doc.length;
    for (let n = doc.lineAt(Math.min(doc.length, sc.bodyFrom)).number; n <= doc.lines; n++) {
      const l = doc.line(n);
      if (l.from > endPos) break;
      const c = l.text.charCodeAt(0);
      if (c !== 32 && c !== 9) continue;
      const ws = /^[ \t]+/.exec(l.text)[0].length;
      if (ws === l.length) continue;
      const li = lines.get(l.from);
      if (li && li.cls.some((k) => k === 'tv-src-line' || k === 'tv-pre')) continue;
      if (touch(l.from, l.from + ws - 1)) continue;
      hide(l.from, l.from + ws);
    }
  }

  // ---- a line on which everything is hidden takes no room at all
  if (hidden.length) {
    hidden.sort((a, b) => a.from - b.from);
    for (let k = 0; k < hidden.length;) {
      const l = doc.lineAt(hidden[k].from);
      let pos = l.from, ok = true, q = k;
      for (; q < hidden.length && hidden[q].from <= l.to; q++) {
        const h = hidden[q];
        if (h.from > pos && /\S/.test(doc.sliceString(pos, h.from))) ok = false;
        if (h.to > pos) pos = h.to;
      }
      if (pos > l.to || /\S/.test(doc.sliceString(pos, l.to))) ok = false;
      if (ok && !touch(l.from, l.to)) rep(l.from, l.to, HIDE_BLOCK);
      k = q;
    }
  }

  // ---- a line break inside a paragraph is a space, as it is to TeX: a paragraph fills its lines
  // the same way however its source is wrapped. The source keeps its line breaks.
  if (flow.length) {
    // whole lines taken by a block widget stay out of it
    const blocks = [];
    for (const r of reps) if (r.deco.spec.block) blocks.push([r.from, r.to]);
    blocks.sort((a, b) => a[0] - b[0]);
    let bi = 0, reach = -1;                 // reach: how far the blocks starting before `bi` extend
    const lineKey = (from, lead) => {
      const li = lines.get(from);
      if (!li) return '|0';
      const cls = (lead ? li.cls.filter((c) => c !== 'tv-li-first') : li.cls).slice().sort().join(' ');
      return cls + '|' + li.indent;
    };
    for (const b of flow) {
      if (b.after === 'label' && !joined.has(b.line - 1)) continue;
      while (bi < blocks.length && blocks[bi][0] <= b.at + 1) { if (blocks[bi][1] > reach) reach = blocks[bi][1]; bi++; }
      if (reach >= b.at) continue;
      const ka = lineKey(b.line, true), kb = lineKey(b.at + 1, false);
      if (ka !== kb || OWN_LINE.test(ka)) continue;
      // a space is already there when the line ends in one
      const c = b.at > b.line ? doc.sliceString(b.at - 1, b.at) : '';
      rep(b.at, b.at + 1, c === ' ' || c === '\t' ? HIDE_INLINE : JOIN);
      joined.add(b.at);
    }
  }

  // ---- assemble: drop replace ranges that start inside an earlier one
  reps.sort((a, b) => a.from - b.from || b.to - a.to);
  const out = marks;
  const blocks = [];
  let covered = -1;
  for (const r of reps) {
    if (r.from < covered) continue;
    if (r.to > r.from) {
      covered = r.to;
      if (r.deco.spec.block) blocks.push(r);
    }
    out.push(r.deco.range(r.from, r.to));
  }
  let bi = 0;
  const froms = [...lines.keys()].sort((a, b) => a - b);
  for (const from of froms) {
    while (bi < blocks.length && blocks[bi].to < from) bi++;
    if (bi < blocks.length && blocks[bi].from <= from) continue; // line is replaced by a block widget
    const li = lines.get(from);
    const attrs = {};
    if (li.cls.length) attrs.class = li.cls.join(' ');
    if (li.indent) attrs.style = `--tv-indent:${li.indent}`;
    out.push(Decoration.line({ attributes: attrs }).range(from));
    if (li.cls.length) {
      const l = doc.lineAt(from);
      if (l.to > l.from) out.push(STYLED_LINE.range(l.from, l.to));
    }
  }
  const deco = Decoration.set(out, true);
  if (focused && deco !== Decoration.none) decoMeta.set(deco, { preambleKey: preState.key, checks });
  if (nextGood && deco !== Decoration.none) decoGood.set(deco, nextGood);
  return deco;
}

export const decoField = StateField.define({
  create: build,
  update(v, tr) {
    const prevExt = tr.startState.field(externalField);
    const ext = tr.state.field(externalField);
    const mode = tr.state.field(modeField);
    const focused = tr.state.field(focusField);
    const needsRebuild = tr.docChanged ||
      tr.startState.field(parseField) !== tr.state.field(parseField) ||
      tr.startState.field(modeField) !== mode ||
      tr.startState.field(focusField) !== focused ||
      prevExt.assetGen !== ext.assetGen ||
      tr.effects.some((e) => e.is(tikzRefresh));
    if (!needsRebuild) {
      if (!tr.selection || mode.source || !focused) return v;
      const meta = decoMeta.get(v);
      if (meta && sameTouch(tr.state, meta)) return v;
    }
    let prevGood = decoGood.get(v) || null;
    if (prevGood && tr.docChanged) {
      const mapped = new Map();
      for (const [pos, entry] of prevGood) {
        const p = tr.changes.mapPos(pos, 1, MapMode.TrackAfter);
        if (p != null) mapped.set(p, entry);
      }
      prevGood = mapped.size ? mapped : null;
    }
    return build(tr.state, prevGood);
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ------------------------------------------------------------------ inline math preview tooltip

function mathAt(state) {
  if (state.field(modeField).source || !state.field(focusField)) return null;
  const main = state.selection.main;
  if (!main.empty) return null;
  const tokens = state.field(parseField).sc.tokens;
  const p = main.head;
  // Upper bound: first token starting strictly after p.
  let lo = 0, hi = tokens.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (tokens[mid].from <= p) lo = mid + 1; else hi = mid; }
  // Math tokens never contain nested tokens, so once a token starts before p no earlier math token can reach p.
  let hit = null;
  for (let k = lo - 1; k >= 0; k--) {
    const t = tokens[k];
    if (t.type === 'math' && !t.display && t.to >= p) hit = t;
    if (t.from < p && (k === 0 || tokens[k - 1].from < t.from)) break;
  }
  return hit;
}

export const mathTip = StateField.define({
  create: () => null,
  update(v, tr) {
    if (!tr.docChanged && !tr.selection &&
        tr.startState.field(parseField) === tr.state.field(parseField) &&
        tr.startState.field(modeField) === tr.state.field(modeField) &&
        tr.startState.field(focusField) === tr.state.field(focusField)) return v;
    const t = mathAt(tr.state);
    if (!t || !t.tex.trim()) return null;
    if (v && v.from === t.from) {
      if (v.tex === t.tex && v.gen === renderGen) return v;
      return { from: v.from, tex: t.tex, gen: renderGen, tooltip: v.tooltip };
    }
    const tooltip = {
      pos: t.from,
      above: true,
      arrow: false,
      create(view) {
        const dom = document.createElement('div');
        dom.className = 'tv-math-tip';
        let shown = null;
        const paint = (state) => {
          const cur = state.field(mathTip);
          if (!cur) return;
          const key = cur.gen + '\0' + cur.tex;
          if (key === shown) return;
          shown = key;
          const html = renderMath(cur.tex, false);
          // Mid-edit the formula is often unparsable: keep the last good rendering, dimmed.
          const bad = isMathError(html);
          dom.classList.toggle('tv-stale', bad);
          if (!bad || !dom.firstChild) dom.innerHTML = html;
        };
        paint(view.state);
        return { dom, update(u) { paint(u.state); } };
      },
    };
    return { from: t.from, tex: t.tex, gen: renderGen, tooltip };
  },
  provide: (f) => showTooltip.from(f, (v) => (v ? v.tooltip : null)),
});

/** Expand or collapse the preamble; collapsing moves the cursor out of it so it stays folded. */
export function togglePreamble(view, targetOpen) {
  const { sc } = view.state.field(parseField);
  const mode = view.state.field(modeField);
  const open = targetOpen != null
    ? !!targetOpen
    : preambleState(view.state, sc, mode, view.state.field(focusField)).key !== 'o';
  const spec = { effects: setMode.of({ preambleOpen: open }) };
  // folding takes the cursor out of the preamble, to a place where it opens nothing (the first
  // line of the body is usually \maketitle)
  if (!open && sc.bodyFrom > 0 && view.state.selection.main.head < sc.bodyFrom) {
    spec.selection = { anchor: neutralPos(view.state) };
  }
  view.dispatch(spec);
  view.focus();
}

/**
 * Where a part of the title block is written: inside \title{…}, \author{…} or \date{…}, or inside
 * its `note`-th \thanks{…}. Null when the command is not in this file.
 */
export function titlePartPos(state, name, note) {
  const src = state.field(parseField).sc.titleSrc[name];
  if (!src) return null;
  const text = state.doc.sliceString(src.arg.from, src.arg.to);
  if (note != null) {
    const re = /\\thanks\s*\{\s*/g;
    let m, k = Number(note);
    while ((m = re.exec(text))) if (k-- === 0) return src.arg.from + m.index + m[0].length;
  }
  return src.arg.from + /^\s*/.exec(text)[0].length;
}

/** A cursor position in the body that touches no token, so nothing is revealed on open. */
export function neutralPos(state) {
  const { sc } = state.field(parseField);
  const doc = state.doc;
  let ti = 0;
  for (let n = doc.lineAt(Math.min(doc.length, sc.bodyFrom)).number; n <= doc.lines; n++) {
    const l = doc.line(n);
    while (ti < sc.tokens.length && sc.tokens[ti].to < l.from) ti++;
    let hit = false;
    for (let k = ti; k < sc.tokens.length && sc.tokens[k].from <= l.from; k++) if (sc.tokens[k].to >= l.from) { hit = true; break; }
    if (!hit) return l.from;
  }
  return Math.min(doc.length, sc.bodyFrom);
}
