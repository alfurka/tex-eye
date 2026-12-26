// What changed since a commit, shown where it stands, as a word processor tracks changes: text that was added is
// colored, text that was removed is struck through at the place it had, and a bar in the margin marks every
// line that differs. The host sends the committed text (lib/git.js); the rest happens here, as the file is typed in.
//
// The marks are laid over the page from outside decorate.js: what the page shows as source or as plain text
// takes them as they are. A change inside something drawn (a formula, a citation, or a hidden formatting command)
// marks the drawn thing as a whole; inside a table or a figure, the bar in the margin is what tells. Hovering a
// change, jumping to it, or clicking a margin bar offers a one-click Revert for that change alone.
import { StateField, StateEffect, Text } from '@codemirror/state';
import { Decoration, WidgetType, EditorView, ViewPlugin, layer, BlockType, showTooltip } from '@codemirror/view';
import { decoField, parseField, focusField, externalField, modeField, HIDE_INLINE } from './decorate.js';
import { texToHtml, esc, renderGen } from './render.js';
import { textDiff } from './textdiff.js';

export const setDiffBase = StateEffect.define();    // the committed text; null when there is none or the view is off
const setPopover = StateEffect.define();            // { anchor, changes, label, pinned, groupIdx } | null

// ------------------------------------------------------------------ exact diff state

const FULL_DIFF_LIMIT = 80000;
const UPDATE_MARGIN = 2000;

/**
 * Map a document position `posB` in `oldDoc` to a gap boundary `[posA, posB']` outside all changes.
 * Because textDiff guarantees every gap between changes is strictly byte-identical in base and doc,
 * `posA` is always exact. `dir < 0` snaps before an overlapping change, `dir > 0` snaps after it.
 */
function snapGap(changes, posB, dir) {
  let delta = 0;
  for (const c of changes) {
    if (posB < c.fromB) return [posB - delta, posB];
    if (posB <= c.toB) return dir < 0 ? [c.fromA, c.fromB] : [c.toA, c.toB];
    delta += (c.toB - c.fromB) - (c.toA - c.fromA);
  }
  return [posB - delta, posB];
}

function snapLineStart(changes, doc, pos) {
  for (;;) {
    const [a, b] = snapGap(changes, pos, -1);
    const ls = doc.lineAt(b).from;
    if (ls === b) return [a, b];
    pos = ls;
  }
}

function snapLineEnd(changes, doc, pos) {
  const l0 = doc.lineAt(pos);
  pos = l0.to < doc.length ? l0.to + 1 : l0.to;
  for (;;) {
    const [a, b] = snapGap(changes, pos, 1);
    if (b === doc.length || doc.lineAt(b).from === b) return [a, b];
    const l = doc.lineAt(b);
    pos = l.to < doc.length ? l.to + 1 : l.to;
  }
}

/**
 * Update the exact change list after an edit to `doc`, maintaining the byte-identity invariant across all gaps.
 * Re-diffs the whole file for typical papers (fast due to prefix/suffix line trimming), and re-diffs a line-aligned
 * byte-identical window around the edit for very large documents.
 */
function updateDiff(prev, base, baseStr, oldDoc, newDoc, trChanges) {
  if (base.length + newDoc.length <= FULL_DIFF_LIMIT) return textDiff(baseStr, newDoc.toString());
  let eFrom = oldDoc.length, eTo = 0;
  trChanges.iterChangedRanges((fromA, toA) => { if (fromA < eFrom) eFrom = fromA; if (toA > eTo) eTo = toA; });
  if (eFrom > eTo) return prev;
  const docDelta = newDoc.length - oldDoc.length;
  if (eTo - eFrom > 20000 || Math.abs(docDelta) > 4000) return textDiff(baseStr, newDoc.toString());
  const [loA, loB] = snapLineStart(prev, oldDoc, Math.max(0, eFrom - UPDATE_MARGIN));
  const [hiA, hiBOld] = snapLineEnd(prev, oldDoc, Math.min(oldDoc.length, eTo + UPDATE_MARGIN));
  const hiB = hiBOld + docDelta;
  const mid = textDiff(base.sliceString(loA, hiA), newDoc.sliceString(loB, hiB));
  const out = [];
  let i = 0;
  for (; i < prev.length; i++) {
    const c = prev[i];
    if (c.toA <= loA && c.toB <= loB) out.push(c);
    else break;
  }
  for (const c of mid) out.push(c.offset(loA, loB));
  for (; i < prev.length; i++) {
    const c = prev[i];
    if (c.fromA >= hiA && c.fromB >= hiBOld) out.push(c.offset(0, docDelta));
  }
  return out;
}

export const diffField = StateField.define({
  create: () => ({ base: null, baseStr: null, changes: [] }),
  update(v, tr) {
    let { base, baseStr, changes } = v, fresh = false;
    for (const e of tr.effects) {
      if (!e.is(setDiffBase)) continue;
      baseStr = e.value == null ? null : e.value.replace(/^\uFEFF/, '');
      base = baseStr == null ? null : Text.of(baseStr.split('\n'));
      changes = base ? textDiff(baseStr, tr.newDoc.toString()) : [];
      fresh = true;
    }
    if (!fresh && tr.docChanged && base) changes = updateDiff(changes, base, baseStr, tr.startState.doc, tr.newDoc, tr.changes);
    return fresh || (tr.docChanged && base) ? { base, baseStr, changes } : v;
  },
});

const BLANK = /^\s*$/;
const squeeze = (s) => s.replace(/\s+/g, ' ').trim();
const breaks = (s) => /\n[ \t]*\r?\n/.test(s);          // holds the blank line that ends a paragraph

// A word, as a reader of the source sees one: a command with its backslash, a number with its decimal point.
const WORD = /[\p{L}\p{N}\\@_]/u, DIGIT = /\d/;
const wordAt = (s, i) => i >= 0 && i < s.length && (WORD.test(s[i]) || ((s[i] === '.' || s[i] === ',') && DIGIT.test(s[i - 1] || '') && DIGIT.test(s[i + 1] || '')));

/**
 * The differ answers in characters on fallback: "A sentence" against "And" keeps the A and changes the rest.
 * A reader wants the words. A change that begins or ends inside a word, on either side, takes the whole word;
 * changes that then overlap become one. Commands starting with '\' never swallow the word before or after them.
 */
export function wholeWords(changes, a, b) {
  const out = [];
  for (let i = 0; i < changes.length; i++) {
    let { fromA, toA, fromB, toB } = changes[i];
    const prev = out[out.length - 1];
    const floorA = prev ? prev.toA : 0, floorB = prev ? prev.toB : 0;
    const ceilA = i + 1 < changes.length ? changes[i + 1].fromA : a.length;
    const ceilB = i + 1 < changes.length ? changes[i + 1].fromB : b.length;
    if (a[fromA] !== '\\' && b[fromB] !== '\\' && fromA > floorA && fromB > floorB && a[fromA - 1] === b[fromB - 1] && wordAt(a, fromA - 1) && ((toA > fromA && wordAt(a, fromA)) || (toB > fromB && wordAt(b, fromB)))) {
      while (fromA > floorA && fromB > floorB && a[fromA - 1] === b[fromB - 1] && wordAt(a, fromA - 1)) { fromA--; fromB--; if (a[fromA] === '\\') break; }
    }
    if (a[toA] !== '\\' && b[toB] !== '\\' && toA < ceilA && toB < ceilB && a[toA] === b[toB] && wordAt(a, toA) && ((toA > fromA && wordAt(a, toA - 1)) || (toB > fromB && wordAt(b, toB - 1)))) {
      while (toA < ceilA && toB < ceilB && a[toA] === b[toB] && a[toA] !== '\\' && wordAt(a, toA)) { toA++; toB++; }
    }
    if (prev && fromA <= prev.toA && fromB <= prev.toB) { prev.toA = Math.max(prev.toA, toA); prev.toB = Math.max(prev.toB, toB); }
    else out.push({ fromA, toA, fromB, toB });
  }
  return out;
}

const lists = new WeakMap();
const lineMaps = new WeakMap();
const REMOVED_CACHE_MAX = 500;
const removedCache = new Map();
let removedCacheSig = null;
/** [from, to) of a text with the white space around it: one line break does not tell whether a blank line stands there. */
function spaceAround(text, from, to) {
  const lo = Math.max(0, from - 80), s = text.sliceString(lo, Math.min(text.length, to + 80));
  let a = from - lo, b = Math.min(to - lo, s.length);
  while (a > 0 && /\s/.test(s[a - 1])) a--;
  while (b < s.length && /\s/.test(s[b])) b++;
  return s.slice(a, b);
}

/**
 * The changes to show, in the document's positions: { from, to, fromA, toA, ins, del, para }, where [from, to)
 * is what was added (empty when text was only removed), [fromA, toA) is its range in diff.base, and del is what
 * stood there before. A paragraph wrapped or indented another way is the same paragraph: the same words with
 * other space between them are no change, unless a paragraph was split ('split' in para) or two were joined ('join').
 */
export function changeList(state) {
  const diff = state.field(diffField, false);
  if (!diff || !diff.base) return [];
  let list = lists.get(diff);
  if (list) return list;
  list = [];
  if (!diff.changes.length) { lists.set(diff, list); return list; }
  const doc = state.doc, base = diff.base;
  // Drop pure non-paragraph whitespace diffs before wholeWords so they never merge into adjacent word changes.
  const significant = [];
  for (const ch of diff.changes) {
    const del = base.sliceString(ch.fromA, ch.toA), ins = doc.sliceString(ch.fromB, ch.toB);
    if (squeeze(del) === squeeze(ins)) {
      const was = breaks(spaceAround(base, ch.fromA, ch.toA)), is = breaks(spaceAround(doc, ch.fromB, ch.toB));
      if (was === is) continue;
    }
    significant.push(ch);
  }
  if (!significant.length) { lists.set(diff, list); return list; }
  const aStr = diff.baseStr != null ? diff.baseStr : base.toString(), bStr = doc.toString();
  for (const ch of wholeWords(significant, aStr, bStr)) {
    const del = aStr.slice(ch.fromA, ch.toA), ins = bStr.slice(ch.fromB, ch.toB);
    let para = null;
    if (squeeze(del) === squeeze(ins)) {
      const was = breaks(spaceAround(base, ch.fromA, ch.toA)), is = breaks(spaceAround(doc, ch.fromB, ch.toB));
      if (was === is) continue;
      para = is ? 'split' : 'join';
    }
    list.push({ from: ch.fromB, to: ch.toB, fromA: ch.fromA, toA: ch.toA, ins, del, para });
  }
  lists.set(diff, list);
  return list;
}

/**
 * The 1-based line number in diff.base that corresponds to `line` (a CodeMirror Line of `doc`),
 * or null when `line` was purely added since the commit. Passing a shared `{ ci: 0, delta: 0 }`
 * `cursor` advances monotonically in O(N + C) across sorted lines.
 */
export function oldLineFor(diff, doc, line, cursor) {
  if (!diff || !diff.base || diff.base.length === 0) return null;
  const base = diff.base, chs = diff.changes;
  let i = cursor ? cursor.ci : 0, delta = cursor ? cursor.delta : 0;
  const mapBase = (posA, refPosB, refLineNum) => {
    const bl = base.lineAt(Math.max(0, Math.min(base.length, posA)));
    if (posA > bl.from && i > 0) {
      const prev = chs[i - 1];
      if (prev.toB === refPosB && prev.fromB < refPosB) {
        if (prev.fromA === prev.toA) return null;
        const docStartLine = doc.lineAt(prev.fromB);
        const baseStart = base.lineAt(Math.min(prev.fromA, base.length)).number;
        if (prev.fromB > docStartLine.from) {
          const prevMapped = oldLineFor(diff, doc, docStartLine);
          if (prevMapped != null && prevMapped >= bl.number) return null;
          if (refLineNum - 1 > docStartLine.number && baseStart < bl.number && baseStart + (refLineNum - 1 - docStartLine.number) >= bl.number) return null;
        } else if (baseStart + (refLineNum - 1 - docStartLine.number) >= bl.number) {
          return null;
        }
      }
    }
    return bl.number;
  };
  for (; i < chs.length; i++) {
    const c = chs[i];
    if (c.toB < line.from || (c.toB === line.from && (c.fromB < line.from || c.toA > c.fromA))) {
      delta += (c.toB - c.fromB) - (c.toA - c.fromA);
      continue;
    }
    if (cursor) { cursor.ci = i; cursor.delta = delta; }
    if (c.fromB > line.from) return mapBase(line.from - delta, line.from, line.number);
    // c.fromB <= line.from <= c.toB
    if (c.fromA === c.toA) {
      if (line.to <= c.toB && (line.to < c.toB || line.from > c.fromB)) return null;
      if (line.from > c.fromB && c.fromB > doc.lineAt(c.fromB).from) return null;
      const refLine = line.from === c.fromB ? line.number : doc.lineAt(c.fromB).number;
      return mapBase(c.fromA, c.fromB, refLine);
    }
    const baseStart = base.lineAt(Math.min(c.fromA, base.length)).number;
    const baseEnd = base.lineAt(Math.min(Math.max(c.fromA, c.toA - 1), base.length)).number;
    const docStart = doc.lineAt(c.fromB).number;
    const start = mapBase(c.fromA, c.fromB, docStart) == null ? baseStart + 1 : baseStart;
    const mapped = start + (line.number - docStart);
    return mapped <= baseEnd ? mapped : null;
  }
  if (cursor) { cursor.ci = i; cursor.delta = delta; }
  return mapBase(line.from - delta, line.from, line.number);
}

/**
 * The lines that differ from the commit, for the bar in the margin: line number -> 'add' for a line that is new
 * as a whole, 'del' for one where lines were taken out and nothing else changed, 'mod' for the rest.
 */
export function changedLines(state) {
  const diff = state.field(diffField, false);
  if (!diff || !diff.base) return new Map();
  let out = lineMaps.get(diff);
  if (out) return out;
  out = new Map();
  const doc = state.doc;
  for (const c of changeList(state)) {
    let a = doc.lineAt(c.from);
    if (c.to > c.from && !c.para && c.del === '' && c.ins.startsWith('\n') && c.from === a.to) {
      a = doc.lineAt(c.from + 1);
    }
    const b = c.to > c.from ? doc.lineAt(c.to - 1) : a;      // an added stretch that ends with a line break stops there
    for (let n = a.number; n <= b.number; n++) {
      const line = n === a.number ? a : n === b.number ? b : doc.line(n);
      if (a.number !== b.number && BLANK.test(line.text)) continue;        // the blank lines of a stretch that was added: nothing to stand beside
      const pre = c.from > line.from ? doc.sliceString(line.from, Math.min(c.from, line.to)) : '';
      const post = c.to < line.to ? doc.sliceString(Math.max(c.to, line.from), line.to) : '';
      const kind = c.para ? 'mod' : BLANK.test(c.del) && BLANK.test(pre) && BLANK.test(post) ? 'add' : BLANK.test(c.ins) && c.del.includes('\n') ? 'del' : 'mod';
      const was = out.get(n);
      out.set(n, was && was !== kind ? 'mod' : kind);
    }
  }
  lineMaps.set(diff, out);
  return out;
}

// ------------------------------------------------------------------ on the page

/** Close unclosed groups and drop stray '}' so a fragment can be drawn; null for environments or unclosed math. */
function whole(s) {
  if (/\\(begin|end)\b/.test(s)) return null;
  let depth = 0, math = 0, paren = 0, bracket = 0, out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') {
      const next = s[i + 1];
      if (next === undefined) {
        if (depth > 0) return null;            // trailing backslash would escape an appended '}'
        out += ch;
        continue;
      }
      if (next === '(') paren++;
      else if (next === ')') { if (paren === 0) return null; paren--; }
      else if (next === '[') bracket++;
      else if (next === ']') { if (bracket === 0) return null; bracket--; }
      out += s.slice(i, i + 2);
      i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') { if (depth === 0) continue; depth--; }
    else if (ch === '$') math++;
    out += ch;
  }
  return math % 2 === 0 && paren === 0 && bracket === 0 ? out + '}'.repeat(depth) : null;
}

/** Text that was removed, as it would have read; as source when it is a fragment that cannot be drawn. */
export function removedHtml(text, ctx) {
  if (text.length > 4000) {
    const head = text.slice(0, 1800).replace(/[ \t]*\r?\n[ \t]*\r?\n\s*/g, ' ¶ ').replace(/\s+/g, ' ');
    const tail = text.slice(-900).replace(/[ \t]*\r?\n[ \t]*\r?\n\s*/g, ' ¶ ').replace(/\s+/g, ' ');
    return esc(head.slice(0, 900) + ' … ' + tail.slice(-400));
  }
  const withPara = text.replace(/[ \t]*\r?\n[ \t]*\r?\n\s*/g, ' ¶ ');
  let t = withPara.replace(/\s+/g, ' ');
  if (t.length > 1500) t = t.slice(0, 900) + ' … ' + t.slice(-400);       // a section that went: its start and its end
  else {
    if (ctx && ctx.lang === 'md' && ctx.mdInlineToHtml) {
      const html = ctx.mdInlineToHtml(t);
      if (html && /\S/.test(html.replace(/<[^>]*>/g, ''))) return html;
    } else {
      // Keep single newlines when an unescaped '%' appears so comments terminate at EOL instead of swallowing later text.
      const candidate = /(?:^|[^\\])(?:\\\\)*%/.test(withPara) ? withPara.replace(/[ \t]+/g, ' ') : t;
      const src = whole(candidate);
      if (src) {
        try {
          const html = texToHtml(src, ctx);
          if (html && /\S/.test(html.replace(/<[^>]*>/g, ''))) return html.includes('\n') ? html.replace(/\s*\n\s*/g, ' ') : html;
        } catch (_e) { /* as source, below */ }
      }
    }
  }
  return esc(t);
}

function cachedRemovedHtml(text, ctx, sig) {
  if (sig !== removedCacheSig) {
    removedCache.clear();
    removedCacheSig = sig;
  }
  let html = removedCache.get(text);
  if (html === undefined) {
    html = removedHtml(text, ctx);
    if (removedCache.size >= REMOVED_CACHE_MAX) removedCache.delete(removedCache.keys().next().value);
    removedCache.set(text, html);
  }
  return html;
}

/** Format a whole-line deleted chunk as block lines (preserving paragraphs and list bullets). */
function removedBlockHtml(text, ctx, indent, isSource, sig) {
  const wrap = (html, cls = 'tv-del-line', style = '') => `<div class="${cls}"${style}><span class="tv-del-text">${html}</span></div>`;
  if (isSource || text.length > 4000 || /\\(begin|end)\b/.test(text)) {
    return wrap(cachedRemovedHtml(text, ctx, sig));
  }
  const md = !!(ctx && ctx.lang === 'md');
  const trimmed = text.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, '');
  const paras = trimmed.split(/\r?\n[ \t]*\r?\n/);
  const rows = [];
  for (let pi = 0; pi < paras.length; pi++) {
    const items = paras[pi].split(md ? /(?=\r?\n[ \t]*(?:[-+*]|\d+[.)])[ \t]+)/ : /(?=\r?\n[ \t]*\\item(?:\b|\[))/);
    for (let ii = 0; ii < items.length; ii++) {
      const raw = items[ii].replace(/^\r?\n/, '');
      const piece = raw.trim();
      if (!piece) continue;
      const paraCls = pi > 0 && ii === 0 ? ' tv-del-para' : '';
      if (md) {
        const m = raw.match(/^([ \t]*)(?:([-+*])|(\d+[.)]))[ \t]+/);
        if (m) {
          const rowIndent = Math.floor(m[1].replace(/\t/g, '  ').length / 2) + 1;
          const bullet = m[3] ? esc(m[3]) : ['•', '–', '∗', '·'][(rowIndent - 1) % 4];
          const rest = raw.slice(m[0].length).trim();
          const body = rest ? cachedRemovedHtml(rest, ctx, sig) : '';
          rows.push(`<div class="tv-del-line tv-li-first${paraCls}" style="--tv-indent:${rowIndent}"><span class="tv-bullet">${bullet}</span><span class="tv-del-text">${body}</span></div>`);
          continue;
        }
      } else {
        const m = piece.match(/^\\item(?:\[([^\]]*)\])?[ \t]*/);
        if (m) {
          const custom = m[1] !== undefined;
          const bullet = custom ? texToHtml(m[1], ctx) : '•';
          const rest = piece.slice(m[0].length);
          const body = rest ? cachedRemovedHtml(rest, ctx, sig) : '';
          const rowIndent = Math.max(1, indent);
          rows.push(`<div class="tv-del-line tv-li-first${paraCls}" style="--tv-indent:${rowIndent}"><span class="tv-bullet${custom ? ' tv-bullet-custom' : ''}">${bullet}</span><span class="tv-del-text">${body}</span></div>`);
          continue;
        }
      }
      const style = indent ? ` style="--tv-indent:${indent}"` : '';
      rows.push(wrap(cachedRemovedHtml(piece, ctx, sig), 'tv-del-line' + paraCls, style));
    }
  }
  return rows.length ? rows.join('') : wrap(cachedRemovedHtml(text, ctx, sig));
}

class Removed extends WidgetType {
  constructor(html, sep = false, chg = -1, block = false) { super(); this.html = html; this.sep = sep; this.chg = chg; this.block = block; }
  eq(o) { return o.html === this.html && o.sep === this.sep && o.chg === this.chg && o.block === this.block; }
  toDOM() {
    const el = document.createElement('del');
    el.className = this.block ? 'tv-del tv-del-block' : (this.sep ? 'tv-del tv-del-sep' : 'tv-del');
    if (this.chg >= 0) el.dataset.chg = String(this.chg);
    el.innerHTML = this.html;
    return el;
  }
  ignoreEvent() { return true; }
}

/** A paragraph that was split shows where: there is no text to color. */
class Break extends WidgetType {
  constructor(chg = -1) { super(); this.chg = chg; }
  eq(o) { return o.chg === this.chg; }
  toDOM() {
    const el = document.createElement('ins');
    el.className = 'tv-ins tv-ins-break';
    el.title = 'A paragraph starts here since the commit';
    if (this.chg >= 0) el.dataset.chg = String(this.chg);
    el.textContent = '¶';
    return el;
  }
  ignoreEvent() { return true; }
}

const brief = (s) => { s = squeeze(s); return s.length > 240 ? s.slice(0, 240) + '…' : s; };
const describeChange = (c) => (c.para === 'split' ? 'paragraph split'
  : c.para === 'join' ? 'paragraphs joined'
  : (BLANK.test(c.del) ? '' : 'was: ' + brief(c.del)) + (BLANK.test(c.ins) ? '' : (BLANK.test(c.del) ? 'added: ' : '  →  ') + brief(c.ins)));

/** Find the visible content range of a style/section/colorsw token whose hidden command syntax covers [from, to). */
function ownerSpan(tokens, from, to) {
  if (!tokens) return null;
  for (const t of tokens) {
    // colorsw may start its hidden opening brace 1 char before t.from (`t.open.from === t.from - 1`)
    if (t.from > from + 1) break;
    if ((t.type === 'style' || t.type === 'section' || t.type === 'md-heading' || t.type === 'md-link') && t.inner && t.inner.to > t.inner.from) {
      if (t.to < to) continue;
      const inOpen = t.open && t.open.from <= from && to <= t.open.to;
      const inClose = t.close && t.close.from <= from && to <= t.close.to;
      if (inOpen || inClose) return [t.inner.from, t.inner.to];
    } else if (t.type === 'colorsw' && t.scopeTo > t.to) {
      const lo = t.open ? t.open.from : t.from;
      const cmdEnd = t.to + 1;           // decorate.js may extend HIDE_INLINE over a trailing space
      const inCmd = lo <= from && to <= cmdEnd;
      const inClose = t.close && t.close.from <= from && to <= t.close.to;
      if (inCmd || inClose) return [t.to, t.scopeTo];
    }
  }
  return null;
}

/** Build both the inline decorations and the revertible change groups for `state`. */
function buildDecoAndGroups(state) {
  const list = changeList(state);
  if (!list.length) return { deco: Decoration.none, groups: [], blockDelOnly: new Set(), blockDels: new Set() };
  const doc = state.doc;
  const page = state.field(decoField, false) || Decoration.none;
  const parsed = state.field(parseField, false);
  const ext = state.field(externalField, false);
  const isSource = !!(state.field(modeField, false)?.source);
  const ctx = parsed ? parsed.ctx : {};
  const ctxSig = `${ctx.lang || 'tex'}\0${parsed ? parsed.pre.macroMetaSig : ''}\0${parsed ? parsed.labelSig : ''}\0${parsed && parsed.sc ? parsed.sc.meta.colorSig || '' : ''}\0${renderGen}\0${ext ? ext.gen : 0}`;
  const tokens = parsed ? parsed.sc.tokens : null;
  const out = [];
  const groups = [];                         // index -> { from, to, anchor, changes, summary }
  const marked = new Map();                  // "from,to" -> { f, t, say: [], changes: [], gi }
  const blockDelLines = new Set();
  const blockDels = new Set();
  const nonBlockLines = new Set();
  const markNonBlock = (from, to) => {
    const a = doc.lineAt(from).number, b = to > from ? doc.lineAt(to - 1).number : a;
    for (let n = a; n <= b; n++) nonBlockLines.add(n);
  };

  // The drawn or hidden inline decoration a change lies inside, where an <ins> mark would not show.
  const drawnAround = (from, to) => {
    let hit = null;
    page.between(from, Math.max(from, to), (f, t, d) => {
      if (t <= f || d.spec.block) return undefined;
      if (d.spec.widget) {
        const inside = to > from ? (f <= from && to <= t && !(f === from && t === to)) : (f < from && from < t);
        if (inside) { hit = { f, t, kind: 'widget' }; return false; }
      } else if (d === HIDE_INLINE) {
        const inside = to > from ? (f <= from && to <= t) : (f < from && from < t);
        if (inside) { hit = { f, t, kind: 'hidden' }; return false; }
      }
      return undefined;
    });
    return hit;
  };

  // Block widgets cannot sit inside any replace range or across a flowed paragraph newline.
  const canBlock = (pos, side) => {
    let blocked = false;
    page.between(Math.max(0, pos - 1), Math.min(doc.length, pos + 1), (f, t, d) => {
      if (t <= f || !(d.spec.block || d.spec.widget || d === HIDE_INLINE)) return undefined;
      if (f < pos && t > pos) { blocked = true; return false; }
      if (side < 0 && !d.spec.block && f < pos && t === pos) { blocked = true; return false; }
      if (side > 0 && !d.spec.block && f === pos && t > pos) { blocked = true; return false; }
      return undefined;
    });
    return !blocked;
  };

  for (const c of list) {
    const around = drawnAround(c.from, c.to);
    if (around) {
      markNonBlock(c.from, c.to);
      let span = null;
      if (around.kind === 'widget') span = [around.f, around.t];
      else span = ownerSpan(tokens, c.from, c.to);
      if (span) {
        const key = span.join(',');
        const say = describeChange(c);
        let m = marked.get(key);
        if (!m) {
          const gi = groups.length;
          m = { f: span[0], t: span[1], say: [], changes: [], gi };
          groups.push({ from: span[0], to: span[1], anchor: span[0], changes: m.changes, summary: '' });
          marked.set(key, m);
        }
        m.say.push(say);
        m.changes.push(c);
        groups[m.gi].summary = m.say.join('\n');
      }
      continue;
    }
    const gi = groups.length;
    groups.push({ from: c.from, to: c.to, anchor: c.from, changes: [c], summary: '' });
    if (c.para) {       // the words are the same; the paragraphs are not
      markNonBlock(c.from, c.to);
      out.push(Decoration.widget({ widget: c.para === 'split' ? new Break(gi) : new Removed(cachedRemovedHtml('\n\n', ctx, ctxSig), false, gi), side: -1 }).range(c.from));
      continue;
    }
    const hasIns = c.to > c.from && !BLANK.test(c.ins);
    if (!hasIns && !BLANK.test(c.del)) {
      const line = doc.lineAt(c.from);
      let blockSide = 0;
      if (c.from === line.from && /\r?\n[ \t]*$/.test(c.del) && canBlock(c.from, -1)) blockSide = -1;
      else if (c.from === line.to && /^\r?\n/.test(c.del) && canBlock(c.from, 1)) blockSide = 1;
      if (blockSide) {
        const listDepth = !isSource && parsed && parsed.pre
          ? parsed.pre.listRanges.reduce((d, r) => d + (c.from > r[0] && c.from < r[1] ? 1 : 0), 0)
          : 0;
        out.push(Decoration.widget({ widget: new Removed(removedBlockHtml(c.del, ctx, listDepth, isSource, ctxSig), false, gi, true), side: blockSide, block: true }).range(c.from));
        blockDelLines.add(line.number);
        blockDels.add(c);
        continue;
      }
    }
    markNonBlock(c.from, c.to);
    // CodeMirror puts a cm-widgetBuffer between <del> and <ins>, so the gap lives on <del> itself
    if (!BLANK.test(c.del)) {
      const sep = hasIns && !/\s$/.test(c.del) && !/^\s/.test(c.ins);
      out.push(Decoration.widget({ widget: new Removed(cachedRemovedHtml(c.del, ctx, ctxSig), sep, gi), side: -1 }).range(c.from));
    }
    if (hasIns) {
      // If an insertion starts or ends strictly inside an inline replace widget (e.g. punctuation glued onto
      // inline math), mark that widget as changed too so the overlapped prefix/suffix isn't silently unstyled.
      page.between(c.from, c.to, (f, t, d) => {
        if (t <= f || d.spec.block || !d.spec.widget) return undefined;
        if ((f < c.from && c.from < t && c.to > t) || (c.from < f && f < c.to && c.to < t)) {
          const key = `${f},${t}`;
          const say = describeChange(c);
          let m = marked.get(key);
          if (!m) {
            m = { f, t, say: [], changes: [c], gi };
            marked.set(key, m);
          }
          m.say.push(say);
        }
        return undefined;
      });
      // inclusive, to open before whatever starts at the same place: a formula that is new as a whole is then inside the mark
      out.push(Decoration.mark({ tagName: 'ins', class: 'tv-ins', inclusive: true, attributes: { 'data-chg': String(gi) } }).range(c.from, c.to));
    }
  }
  for (const m of marked.values()) {
    out.push(Decoration.mark({
      class: 'tv-mod', inclusive: true,
      attributes: { title: 'Changed since the commit\n' + m.say.join('\n'), 'data-chg': String(m.gi) },
    }).range(m.f, m.t));
  }
  const blockDelOnly = new Set();
  for (const n of blockDelLines) if (!nonBlockLines.has(n)) blockDelOnly.add(n);
  return { deco: Decoration.set(out, true), groups, blockDelOnly, blockDels };
}

const changesDeco = StateField.define({
  create: buildDecoAndGroups,
  update(v, tr) {
    if (tr.docChanged || tr.startState.field(diffField) !== tr.state.field(diffField) ||
        tr.startState.field(decoField) !== tr.state.field(decoField) ||
        tr.startState.field(modeField, false) !== tr.state.field(modeField, false) ||
        tr.startState.field(externalField, false) !== tr.state.field(externalField, false)) {
      return buildDecoAndGroups(tr.state);
    }
    return v;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

// ------------------------------------------------------------------ the bar in the margin

class Bar {
  constructor(kind, x, y, h, from, to, chg = -1) { this.kind = kind; this.x = x; this.y = y; this.h = h; this.from = from; this.to = to; this.chg = chg; }
  eq(o) { return o.kind === this.kind && o.x === this.x && o.y === this.y && o.h === this.h && o.from === this.from && o.to === this.to && o.chg === this.chg; }
  draw() { return this.place(document.createElement('div')); }
  update(el) { this.place(el); return true; }
  place(el) {
    el.className = 'tv-chgbar tv-chgbar-' + this.kind;
    el.title = 'Click to review or revert this change';
    el.dataset.from = String(this.from);
    el.dataset.to = String(this.to);
    if (this.chg >= 0) el.dataset.barChg = String(this.chg);
    else delete el.dataset.barChg;
    el.style.left = this.x + 'px';
    el.style.top = this.y + 'px';
    el.style.height = this.h + 'px';
    return el;
  }
}

function bars(view) {
  const { state } = view, doc = state.doc;
  const lines = changedLines(state);
  if (!lines.size) return [];
  const { blockDelOnly } = state.field(changesDeco, false) || { blockDelOnly: new Set() };
  const round = (v) => Math.round(v * 10) / 10;
  // laid out as the line numbers are (lines.js): in the scroller's coordinates, in the gap left of the text
  const sr = view.scrollDOM.getBoundingClientRect();
  const left0 = sr.left - view.scrollDOM.scrollLeft * view.scaleX;
  const top0 = sr.top - view.scrollDOM.scrollTop * view.scaleY;
  const content = view.contentDOM.getBoundingClientRect();
  const x = round(content.left + parseFloat(getComputedStyle(view.contentDOM).paddingLeft) * view.scaleX - left0 - 7 * view.scaleX);
  const out = [];
  const pushBar = (kind, y, h, from, to, chg = -1) => {
    const prev = out[out.length - 1];
    // Merge overlapping bars (e.g. flowed source lines sharing a visual row) so two bars never stack on top of each other.
    if (prev && y < prev.y + prev.h - 1 && prev.y < y + h - 1) {
      const top = Math.min(prev.y, y);
      const bottom = Math.max(prev.y + prev.h, y + h);
      prev.y = top;
      prev.h = round(bottom - top);
      if (prev.kind !== kind) prev.kind = 'mod';
      prev.from = Math.min(prev.from, from);
      prev.to = Math.max(prev.to, to);
      prev.chg = -1;
      return;
    }
    out.push(new Bar(kind, x, y, h, from, to, chg));
  };
  for (const block of view.viewportLineBlocks) {
    for (const b of Array.isArray(block.type) ? block.type : [block]) {
      if (b.type === BlockType.Text) {
        const single = doc.lineAt(b.from).to >= b.to;
        for (let pos = b.from; pos <= b.to;) {
          const line = doc.lineAt(pos);
          pos = line.to + 1;
          const kind = lines.get(line.number);
          if (!kind || (kind === 'del' && blockDelOnly.has(line.number))) continue;
          if (single) {
            // A standalone line's block height already covers any inline <del> widgets on it.
            const y = round(view.documentTop + b.top * view.scaleY - top0);
            const h = round(Math.max(4, b.height * view.scaleY));
            pushBar(kind, y, h, line.from, line.to);
            continue;
          }
          const a = view.coordsAtPos(line.from, 1), z = view.coordsAtPos(line.to, -1);
          if (!a) continue;
          pushBar(kind, round(a.top - top0), round(Math.max(4, (z ? Math.max(z.bottom, a.bottom) : a.bottom) - a.top)), line.from, line.to);
        }
      } else if (b.widget instanceof Removed && b.height > 0) {
        const y = round(view.documentTop + b.top * view.scaleY - top0);
        const h = round(Math.max(4, b.height * view.scaleY));
        pushBar('del', y, h, b.from, b.to, b.widget.chg);
      } else if (b.widget && b.length > 0 && b.height > 0) {
        // a table, a figure, a display: one bar for the lines it stands for
        let kind = null;
        for (let n = doc.lineAt(b.from).number, e = doc.lineAt(b.to).number; n <= e; n++) {
          const k = lines.get(n);
          if (k && !(k === 'del' && blockDelOnly.has(n))) kind = kind && kind !== k ? 'mod' : k;
        }
        if (kind) pushBar(kind === 'del' ? 'mod' : kind, round(view.documentTop + (b.top + 3) * view.scaleY - top0), round(Math.max(4, (b.height - 6) * view.scaleY)), b.from, b.to);
      }
    }
  }
  return out;
}

const barLayer = layer({
  above: true,
  class: 'tv-chgbars',
  update: (u) => u.docChanged || u.viewportChanged || u.geometryChanged ||
    u.startState.field(diffField) !== u.state.field(diffField) ||
    u.startState.field(decoField) !== u.state.field(decoField) ||
    u.startState.field(focusField) !== u.state.field(focusField),
  markers: bars,
});

// ------------------------------------------------------------------ per-change Revert popover

/** Collect all changes in `changeList(state)` that overlap [from, to], excluding standalone block deletions. */
function changesInRange(state, from, to) {
  const list = changeList(state);
  const blockDels = state.field(changesDeco, false)?.blockDels;
  return list.filter((c) => !(blockDels && blockDels.has(c)) && (c.to > c.from
    ? (c.from <= to && c.to > from)
    : (c.from >= from && c.from <= to)));
}

/** Find the revertible group at a document position (used by Revert Change command and gotoChange). */
function groupAtPos(state, pos) {
  const { groups } = state.field(changesDeco, false) || { groups: [] };
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (pos >= g.from && pos <= g.to) return { group: g, index: i, total: groups.length };
  }
  // Fall back to changes on the same line (e.g. cursor inside a modified table or display block)
  const line = state.doc.lineAt(pos);
  const hits = changesInRange(state, line.from, line.to);
  if (!hits.length) return null;
  return {
    group: { from: hits[0].from, to: hits[hits.length - 1].to, anchor: hits[0].from, changes: hits, summary: hits.map(describeChange).join('\n') },
    index: -1, total: groups.length,
  };
}

/** Revert a list of change entries in a single undoable transaction. */
function applyRevert(view, list) {
  if (!list || !list.length) return false;
  const sorted = list.length > 1 ? [...list].sort((a, b) => a.from - b.from) : list;
  const edits = sorted.map((c) => ({ from: c.from, to: c.to, insert: c.del }));
  const delta = sorted.reduce((s, c) => s + c.del.length - (c.to - c.from), 0);
  const newLen = Math.max(0, view.state.doc.length + delta);
  view.dispatch({
    changes: edits,
    selection: { anchor: Math.min(sorted[0].from, newLen) },
    effects: setPopover.of(null),
    userEvent: 'input',
  });
  view.focus();
  return true;
}

/** Revert the change at the active popover or at the cursor. */
export function revertChange(view) {
  const pop = view.state.field(popoverField, false);
  if (pop && pop.changes && pop.changes.length) return applyRevert(view, pop.changes);
  const hit = groupAtPos(view.state, view.state.selection.main.head);
  return hit ? applyRevert(view, hit.group.changes) : false;
}

const hoverStates = new WeakMap();
function hoverOf(view) {
  let hs = hoverStates.get(view);
  if (!hs) hoverStates.set(view, hs = { showTimer: null, hideTimer: null, tipHovered: false });
  return hs;
}
function clearHoverTimers(view) {
  const hs = hoverStates.get(view);
  if (!hs) return;
  if (hs.showTimer) { clearTimeout(hs.showTimer); hs.showTimer = null; }
  if (hs.hideTimer) { clearTimeout(hs.hideTimer); hs.hideTimer = null; }
}

function makePopoverTooltip(pop) {
  return {
    pos: pop.anchor,
    above: true,
    arrow: false,
    create(view) {
      const hs = hoverOf(view);
      const dom = document.createElement('div');
      dom.className = 'tv-chg-tip';
      dom.addEventListener('mouseenter', () => { hs.tipHovered = true; clearHoverTimers(view); });
      dom.addEventListener('mouseleave', () => {
        hs.tipHovered = false;
        const cur = view.state.field(popoverField, false);
        if (cur && !cur.pinned) {
          clearHoverTimers(view);
          hs.hideTimer = setTimeout(() => { hs.hideTimer = null; if (!hs.tipHovered) view.dispatch({ effects: setPopover.of(null) }); }, 220);
        }
      });

      const info = document.createElement('div');
      info.className = 'tv-chg-summary';
      const row = document.createElement('div');
      row.className = 'tv-chg-actions';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tv-chg-btn tv-chg-revert';
      btn.textContent = '↺ Revert';
      btn.title = 'Revert this change back to the committed version (Cmd/Ctrl+Z to undo)';
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearHoverTimers(view);
        hs.tipHovered = false;
        const cur = view.state.field(popoverField, false);
        if (cur) applyRevert(view, cur.changes);
      });
      row.appendChild(btn);

      const nav = document.createElement('span');
      nav.className = 'tv-chg-nav';
      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'tv-chg-btn';
      prevBtn.textContent = '↑';
      prevBtn.title = 'Previous change (Shift+Alt+F5)';
      prevBtn.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); gotoChange(view, -1); });
      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'tv-chg-btn';
      nextBtn.textContent = '↓';
      nextBtn.title = 'Next change (Alt+F5)';
      nextBtn.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); gotoChange(view, 1); });
      nav.appendChild(prevBtn);
      nav.appendChild(nextBtn);
      row.appendChild(nav);
      dom.appendChild(info);
      dom.appendChild(row);

      const fill = (state) => {
        const cur = state.field(popoverField, false);
        if (!cur) return;
        info.textContent = cur.summary || '';
        info.style.display = cur.summary ? '' : 'none';
        nav.style.display = changeList(state).length > 1 ? '' : 'none';
      };
      fill(view.state);
      return {
        dom,
        update(u) { if (u.startState.field(popoverField) !== u.state.field(popoverField)) fill(u.state); },
        destroy() { hs.tipHovered = false; },
      };
    },
  };
}

const popoverField = StateField.define({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) {
      if (e.is(setPopover)) {
        const next = e.value;
        if (!next) return null;
        return Object.assign({}, next, { tooltip: v && v.anchor === next.anchor ? v.tooltip : makePopoverTooltip(next) });
      }
      if (e.is(setDiffBase)) return null;
    }
    // Typing or moving the cursor away closes the popover so it never gets in the way while writing.
    if (tr.docChanged) return null;
    if (v && tr.selection && !v.keepOnSelect) return null;
    return v;
  },
  provide: (f) => showTooltip.from(f, (v) => (v ? v.tooltip : null)),
});

const popoverEvents = EditorView.domEventHandlers({
  mousedown(e, view) {
    const inTip = e.target instanceof Element && e.target.closest('.tv-chg-tip');
    if (!inTip && view.state.field(popoverField)) view.dispatch({ effects: setPopover.of(null) });
    return false;
  },
  keydown(e, view) {
    if (e.key === 'Escape' && view.state.field(popoverField)) {
      clearHoverTimers(view);
      hoverOf(view).tipHovered = false;
      view.dispatch({ effects: setPopover.of(null) });
      return true;
    }
    return false;
  },
});

// Listen on scrollDOM rather than contentDOM domEventHandlers so widgets with ignoreEvent() === true
// (<del class="tv-del">, <ins class="tv-ins-break">) and layer bars (.tv-chgbar) all trigger the Revert popover.
const popoverDomPlugin = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.suppressHover = false;
    this.lastX = null;
    this.lastY = null;
    this.scheduleHover = (e) => {
      if (this.suppressHover || !this.view.state.field(diffField).base) return;
      const el = e.target instanceof Element ? e.target.closest('[data-chg]') : null;
      if (!el || !this.view.dom.contains(el)) return;
      const gi = Number(el.dataset.chg);
      const { groups } = this.view.state.field(changesDeco);
      if (!groups[gi]) return;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      const hs = hoverOf(this.view);
      clearHoverTimers(this.view);
      const cur = this.view.state.field(popoverField);
      if (cur && (cur.pinned || cur.groupIdx === gi)) return;
      hs.showTimer = setTimeout(() => {
        hs.showTimer = null;
        if (this.suppressHover) return;
        const active = this.view.state.field(popoverField);
        if (active && active.pinned) return;
        const now = this.view.state.field(changesDeco).groups[gi];
        if (!now) return;
        this.view.dispatch({ effects: setPopover.of({ anchor: now.anchor, changes: now.changes, summary: now.summary, pinned: false, groupIdx: gi }) });
      }, 140);
    };
    this.onMouseMove = (e) => {
      if (e.clientX === this.lastX && e.clientY === this.lastY) return;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      const wasSuppressed = this.suppressHover;
      this.suppressHover = false;
      if (wasSuppressed) this.scheduleHover(e);
    };
    this.onMouseOver = (e) => this.scheduleHover(e);
    this.onMouseOut = (e) => {
      const from = e.target instanceof Element ? e.target.closest('[data-chg]') : null;
      if (!from) return;
      const to = e.relatedTarget instanceof Element ? e.relatedTarget : null;
      if (to && (to.closest('[data-chg]') === from || to.closest('.tv-chg-tip'))) return;
      const hs = hoverOf(this.view);
      if (hs.showTimer) { clearTimeout(hs.showTimer); hs.showTimer = null; }
      const cur = this.view.state.field(popoverField);
      if (cur && !cur.pinned) {
        if (hs.hideTimer) clearTimeout(hs.hideTimer);
        hs.hideTimer = setTimeout(() => {
          hs.hideTimer = null;
          if (!hs.tipHovered) this.view.dispatch({ effects: setPopover.of(null) });
        }, 240);
      }
    };
    this.onMouseDown = (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      const bar = target.closest('.tv-chgbar');
      if (bar) {
        e.preventDefault();
        e.stopPropagation();
        clearHoverTimers(this.view);
        if (bar.dataset.barChg != null) {
          const gi = Number(bar.dataset.barChg);
          const g = this.view.state.field(changesDeco).groups[gi];
          if (g) {
            const summary = g.summary || g.changes.map(describeChange).filter(Boolean).join('\n');
            this.view.dispatch({ effects: setPopover.of({ anchor: g.anchor, changes: g.changes, summary, pinned: true, groupIdx: gi }) });
            return;
          }
        }
        const from = Number(bar.dataset.from), to = Number(bar.dataset.to);
        const hits = changesInRange(this.view.state, from, to);
        if (!hits.length) return;
        const summary = hits.length > 3
          ? `${hits.length} changes in this block`
          : hits.map(describeChange).filter(Boolean).join('\n');
        this.view.dispatch({ effects: setPopover.of({ anchor: from, changes: hits, summary, pinned: true, groupIdx: -1 }) });
        return;
      }
      const del = target.closest('del.tv-del[data-chg], ins.tv-ins-break[data-chg]');
      if (del) {
        const gi = Number(del.dataset.chg);
        const g = this.view.state.field(changesDeco).groups[gi];
        if (!g) return;
        e.preventDefault();
        e.stopPropagation();
        clearHoverTimers(this.view);
        this.view.dispatch({ effects: setPopover.of({ anchor: g.anchor, changes: g.changes, summary: g.summary, pinned: true, groupIdx: gi }) });
      }
    };
    view.scrollDOM.addEventListener('mousemove', this.onMouseMove);
    view.scrollDOM.addEventListener('mouseover', this.onMouseOver);
    view.scrollDOM.addEventListener('mouseout', this.onMouseOut);
    view.scrollDOM.addEventListener('mousedown', this.onMouseDown);
  }
  update(u) {
    if (u.docChanged) {
      // Editing rebuilds <ins> nodes under a stationary pointer; wait for real pointer movement before re-opening on hover.
      this.suppressHover = true;
      clearHoverTimers(this.view);
    }
  }
  destroy() {
    clearHoverTimers(this.view);
    const hs = hoverStates.get(this.view);
    if (hs) hs.tipHovered = false;
    this.view.scrollDOM.removeEventListener('mousemove', this.onMouseMove);
    this.view.scrollDOM.removeEventListener('mouseover', this.onMouseOver);
    this.view.scrollDOM.removeEventListener('mouseout', this.onMouseOut);
    this.view.scrollDOM.removeEventListener('mousedown', this.onMouseDown);
  }
});

export const changes = [diffField, changesDeco, barLayer, popoverField, popoverEvents, popoverDomPlugin];

// ------------------------------------------------------------------ from one change to the next

/** Put the cursor on the next change (dir 1) or the one before (dir -1), around the ends of the document. */
export function gotoChange(view, dir) {
  const list = changeList(view.state);
  if (!list.length) return false;
  const head = view.state.selection.main.head;
  let i;
  if (dir > 0) { i = list.findIndex((c) => c.from > head); if (i < 0) i = 0; }
  else { i = list.length - 1; for (let k = list.length - 1; k >= 0; k--) if (list[k].from < head) { i = k; break; } }
  const target = list[i];
  view.dispatch({ selection: { anchor: target.from }, effects: [EditorView.scrollIntoView(target.from, { y: 'center' })] });
  view.focus();
  // Resolve the group after selection + focus so revealed tv-mod widgets reflect their live source groups.
  const hit = groupAtPos(view.state, target.from);
  if (hit) {
    view.dispatch({
      effects: [setPopover.of({
        anchor: hit.group.anchor, changes: hit.group.changes, summary: hit.group.summary,
        pinned: true, groupIdx: hit.index,
      })],
    });
  }
  return true;
}
