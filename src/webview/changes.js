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
import { decoField, parseField, focusField, externalField, HIDE_INLINE } from './decorate.js';
import { texToHtml, esc } from './render.js';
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
  for (;;) {
    const [a, b] = snapGap(changes, pos, 1);
    const l = doc.lineAt(b);
    const le = l.to < doc.length ? l.to + 1 : l.to;
    if (le === b) return [a, b];
    pos = le;
  }
}

/**
 * Update the exact change list after an edit to `doc`, maintaining the byte-identity invariant across all gaps.
 * Re-diffs the whole file for typical papers (fast due to prefix/suffix line trimming), and re-diffs a line-aligned
 * byte-identical window around the edit for very large documents.
 */
function updateDiff(prev, base, oldDoc, newDoc, trChanges) {
  if (base.length + newDoc.length <= FULL_DIFF_LIMIT) return textDiff(base.toString(), newDoc.toString());
  let eFrom = oldDoc.length, eTo = 0;
  trChanges.iterChangedRanges((fromA, toA) => { if (fromA < eFrom) eFrom = fromA; if (toA > eTo) eTo = toA; });
  if (eFrom > eTo) return prev;
  const docDelta = newDoc.length - oldDoc.length;
  if (eTo - eFrom > 20000 || Math.abs(docDelta) > 4000) return textDiff(base.toString(), newDoc.toString());
  const [loA, loB] = snapLineStart(prev, oldDoc, Math.max(0, eFrom - UPDATE_MARGIN));
  const [hiA, hiBOld] = snapLineEnd(prev, oldDoc, Math.min(oldDoc.length, eTo + UPDATE_MARGIN));
  const hiB = hiBOld + docDelta;
  const mid = textDiff(base.sliceString(loA, hiA), newDoc.sliceString(loB, hiB));
  const out = [];
  for (const c of prev) {
    if (c.toA <= loA && c.toB <= loB) out.push(c);
    else break;
  }
  for (const c of mid) out.push(c.offset(loA, loB));
  for (const c of prev) {
    if (c.fromA >= hiA && c.fromB >= hiBOld) out.push(c.offset(0, docDelta));
  }
  return out;
}

export const diffField = StateField.define({
  create: () => ({ base: null, changes: [] }),
  update(v, tr) {
    let { base, changes } = v, fresh = false;
    for (const e of tr.effects) {
      if (!e.is(setDiffBase)) continue;
      base = e.value == null ? null : Text.of(e.value.split('\n'));
      changes = base ? textDiff(base.toString(), tr.newDoc.toString()) : [];
      fresh = true;
    }
    if (!fresh && tr.docChanged && base) changes = updateDiff(changes, base, tr.startState.doc, tr.newDoc, tr.changes);
    return fresh || (tr.docChanged && base) ? { base, changes } : v;
  },
});

const BLANK = /^\s*$/;
const squeeze = (s) => s.replace(/\s+/g, ' ').trim();
const breaks = (s) => /\n[ \t]*\n/.test(s);            // holds the blank line that ends a paragraph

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
    if (a[fromA] !== '\\' && b[fromB] !== '\\' && wordAt(a, fromA - 1) && ((toA > fromA && wordAt(a, fromA)) || (toB > fromB && wordAt(b, fromB)))) {
      while (fromA > floorA && fromB > floorB && wordAt(a, fromA - 1)) { fromA--; fromB--; if (a[fromA] === '\\') break; }
    }
    if (a[toA] !== '\\' && b[toB] !== '\\' && wordAt(a, toA) && ((toA > fromA && wordAt(a, toA - 1)) || (toB > fromB && wordAt(b, toB - 1)))) {
      while (toA < ceilA && toB < ceilB && a[toA] !== '\\' && b[toB] !== '\\' && wordAt(a, toA)) { toA++; toB++; }
    }
    if (prev && fromA <= prev.toA && fromB <= prev.toB) { prev.toA = Math.max(prev.toA, toA); prev.toB = Math.max(prev.toB, toB); }
    else out.push({ fromA, toA, fromB, toB });
  }
  return out;
}

const lists = new WeakMap();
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
  const aStr = base.toString(), bStr = doc.toString();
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
 * or null when `line` was purely added since the commit.
 */
export function oldLineFor(diff, doc, line) {
  if (!diff || !diff.base || diff.base.length === 0) return null;
  const base = diff.base;
  let delta = 0;
  for (const c of diff.changes) {
    if (c.toB < line.from || (c.toB === line.from && (c.fromB < line.from || c.toA > c.fromA))) {
      delta += (c.toB - c.fromB) - (c.toA - c.fromA);
      continue;
    }
    if (c.fromB > line.from) {
      const posA = Math.max(0, Math.min(base.length, line.from - delta));
      return base.lineAt(posA).number;
    }
    // c.fromB <= line.from <= c.toB
    if (c.fromA === c.toA) {
      if (line.to <= c.toB && (line.to < c.toB || line.from > c.fromB)) return null;
      return base.lineAt(Math.min(c.fromA, base.length)).number;
    }
    const baseStart = base.lineAt(Math.min(c.fromA, base.length)).number;
    const baseEnd = base.lineAt(Math.min(Math.max(c.fromA, c.toA - 1), base.length)).number;
    const docStart = doc.lineAt(c.fromB).number;
    const mapped = baseStart + (line.number - docStart);
    return mapped <= baseEnd ? mapped : null;
  }
  const posA = Math.max(0, Math.min(base.length, line.from - delta));
  return base.lineAt(posA).number;
}

/**
 * The lines that differ from the commit, for the bar in the margin: line number -> 'add' for a line that is new
 * as a whole, 'del' for one where lines were taken out and nothing else changed, 'mod' for the rest.
 */
export function changedLines(state) {
  const out = new Map(), doc = state.doc;
  for (const c of changeList(state)) {
    const a = doc.lineAt(c.from), b = c.to > c.from ? doc.lineAt(c.to - 1) : a;      // an added stretch that ends with a line break stops there
    for (let n = a.number; n <= b.number; n++) {
      const line = n === a.number ? a : n === b.number ? b : doc.line(n);
      if (a !== b && BLANK.test(line.text)) continue;        // the blank lines of a stretch that was added: nothing to stand beside
      const rest = doc.sliceString(line.from, Math.max(line.from, Math.min(c.from, line.to))) + doc.sliceString(Math.min(Math.max(c.to, line.from), line.to), line.to);
      const kind = c.para ? 'mod' : BLANK.test(c.del) && BLANK.test(rest) ? 'add' : BLANK.test(c.ins) && c.del.includes('\n') ? 'del' : 'mod';
      const was = out.get(n);
      out.set(n, was && was !== kind ? 'mod' : kind);
    }
  }
  return out;
}

// ------------------------------------------------------------------ on the page

/** Close unclosed groups and drop stray '}' so a fragment can be drawn; null for environments or unclosed math. */
function whole(s) {
  if (/\\(begin|end)\b/.test(s)) return null;
  let depth = 0, math = 0, out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') { out += s.slice(i, i + 2); i++; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { if (depth === 0) continue; depth--; }
    else if (ch === '$') math++;
    out += ch;
  }
  return math % 2 === 0 ? out + '}'.repeat(depth) : null;
}

/** Text that was removed, as it would have read; as source when it is a fragment that cannot be drawn. */
export function removedHtml(text, ctx) {
  let t = text.replace(/[ \t]*\n[ \t]*\n\s*/g, ' ¶ ').replace(/\s+/g, ' ');
  if (t.length > 1500) t = t.slice(0, 900) + ' … ' + t.slice(-400);       // a section that went: its start and its end
  else {
    const src = whole(t);
    if (src) {
      try { const html = texToHtml(src, ctx); if (html && /\S/.test(html.replace(/<[^>]*>/g, ''))) return html; } catch (_e) { /* as source, below */ }
    }
  }
  return esc(t);
}

class Removed extends WidgetType {
  constructor(html, sep = false, chg = -1) { super(); this.html = html; this.sep = sep; this.chg = chg; }
  eq(o) { return o.html === this.html && o.sep === this.sep && o.chg === this.chg; }
  toDOM() {
    const el = document.createElement('del');
    el.className = this.sep ? 'tv-del tv-del-sep' : 'tv-del';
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
    if (t.from > from) break;
    if (t.to < to) continue;
    if ((t.type === 'style' || t.type === 'section') && t.inner && t.inner.to > t.inner.from) {
      const inOpen = t.open && t.open.from <= from && to <= t.open.to;
      const inClose = t.close && t.close.from <= from && to <= t.close.to;
      if (inOpen || inClose) return [t.inner.from, t.inner.to];
    } else if (t.type === 'colorsw' && t.scopeTo > t.to) {
      const lo = t.open ? t.open.from : t.from, hi = t.close ? t.close.to : t.to;
      if ((lo <= from && to <= t.to) || (t.close && t.close.from <= from && to <= hi)) return [t.to, t.scopeTo];
    }
  }
  return null;
}

/** Build both the inline decorations and the revertible change groups for `state`. */
function buildDecoAndGroups(state) {
  const list = changeList(state);
  if (!list.length) return { deco: Decoration.none, groups: [] };
  const page = state.field(decoField, false) || Decoration.none;
  const parsed = state.field(parseField, false);
  const ctx = parsed ? parsed.ctx : {};
  const tokens = parsed ? parsed.sc.tokens : null;
  const out = [];
  const groups = [];                         // index -> { from, to, anchor, changes, summary }
  const marked = new Map();                  // "from,to" -> { f, t, say: [], changes: [], gi }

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

  for (const c of list) {
    const around = drawnAround(c.from, c.to);
    if (around) {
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
      out.push(Decoration.widget({ widget: c.para === 'split' ? new Break(gi) : new Removed(removedHtml('\n\n', ctx), false, gi), side: -1 }).range(c.from));
      continue;
    }
    const hasIns = c.to > c.from && !BLANK.test(c.ins);
    // CodeMirror puts a cm-widgetBuffer between <del> and <ins>, so the gap lives on <del> itself
    if (!BLANK.test(c.del)) {
      const sep = hasIns && !/\s$/.test(c.del) && !/^\s/.test(c.ins);
      out.push(Decoration.widget({ widget: new Removed(removedHtml(c.del, ctx), sep, gi), side: -1 }).range(c.from));
    }
    if (hasIns) {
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
  return { deco: Decoration.set(out, true), groups };
}

const changesDeco = StateField.define({
  create: buildDecoAndGroups,
  update(v, tr) {
    if (tr.docChanged || tr.startState.field(diffField) !== tr.state.field(diffField) ||
        tr.startState.field(decoField) !== tr.state.field(decoField) ||
        tr.startState.field(externalField, false) !== tr.state.field(externalField, false)) {
      return buildDecoAndGroups(tr.state);
    }
    return v;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

// ------------------------------------------------------------------ the bar in the margin

class Bar {
  constructor(kind, x, y, h, from, to) { this.kind = kind; this.x = x; this.y = y; this.h = h; this.from = from; this.to = to; }
  eq(o) { return o.kind === this.kind && o.x === this.x && o.y === this.y && o.h === this.h && o.from === this.from && o.to === this.to; }
  draw() { return this.place(document.createElement('div')); }
  update(el) { this.place(el); return true; }
  place(el) {
    el.className = 'tv-chgbar tv-chgbar-' + this.kind;
    el.title = 'Click to review or revert this change';
    el.dataset.from = String(this.from);
    el.dataset.to = String(this.to);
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
  const round = (v) => Math.round(v * 10) / 10;
  // laid out as the line numbers are (lines.js): in the scroller's coordinates, in the gap left of the text
  const sr = view.scrollDOM.getBoundingClientRect();
  const left0 = sr.left - view.scrollDOM.scrollLeft * view.scaleX;
  const top0 = sr.top - view.scrollDOM.scrollTop * view.scaleY;
  const content = view.contentDOM.getBoundingClientRect();
  const x = round(content.left + parseFloat(getComputedStyle(view.contentDOM).paddingLeft) * view.scaleX - left0 - 7);
  const out = [];
  const pushBar = (kind, y, h, from, to) => {
    const prev = out[out.length - 1];
    // Merge overlapping bars (e.g. flowed source lines sharing a visual row) so two bars never stack on top of each other.
    if (prev && y < prev.y + prev.h - 1) {
      const bottom = Math.max(prev.y + prev.h, y + h);
      prev.h = round(bottom - prev.y);
      if (prev.kind !== kind) prev.kind = 'mod';
      prev.to = Math.max(prev.to, to);
      return;
    }
    out.push(new Bar(kind, x, y, h, from, to));
  };
  for (const block of view.viewportLineBlocks) {
    for (const b of Array.isArray(block.type) ? block.type : [block]) {
      if (b.type === BlockType.Text) {
        const single = doc.lineAt(b.from).to >= b.to;
        for (let pos = b.from; pos <= b.to;) {
          const line = doc.lineAt(pos);
          pos = line.to + 1;
          const kind = lines.get(line.number);
          if (!kind) continue;
          if (single) {
            // A standalone line's block height already covers any <del> block widgets on it.
            const y = round(view.documentTop + b.top * view.scaleY - top0);
            const h = round(Math.max(4, b.height * view.scaleY));
            pushBar(kind, y, h, line.from, line.to);
            continue;
          }
          const a = view.coordsAtPos(line.from, 1), z = view.coordsAtPos(line.to, -1);
          if (!a) continue;
          pushBar(kind, round(a.top - top0), round(Math.max(4, (z ? Math.max(z.bottom, a.bottom) : a.bottom) - a.top)), line.from, line.to);
        }
      } else if (b.widget && b.length > 0 && b.height > 0) {
        // a table, a figure, a display: one bar for the lines it stands for
        let kind = null;
        for (let n = doc.lineAt(b.from).number, e = doc.lineAt(b.to).number; n <= e; n++) {
          const k = lines.get(n);
          if (k) kind = kind && kind !== k ? 'mod' : k;
        }
        if (kind) pushBar(kind === 'del' ? 'mod' : kind, round(view.documentTop + b.top * view.scaleY - top0 + 3), round(Math.max(4, b.height * view.scaleY - 6)), b.from, b.to);
      }
    }
  }
  return out;
}

const barLayer = layer({
  above: true,
  class: 'tv-chgbars',
  update: (u) => u.docChanged || u.selectionSet || u.viewportChanged || u.geometryChanged ||
    u.startState.field(diffField) !== u.state.field(diffField) ||
    u.startState.field(decoField) !== u.state.field(decoField) ||
    u.startState.field(focusField) !== u.state.field(focusField),
  markers: bars,
});

// ------------------------------------------------------------------ per-change Revert popover

/** Collect all changes in `changeList(state)` that overlap [from, to]. */
function changesInRange(state, from, to) {
  const list = changeList(state);
  const hits = list.filter((c) => (c.to > c.from ? c.from <= to && c.to >= from : c.from >= from && c.from <= to));
  return hits;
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
  const edits = list.map((c) => ({ from: c.from, to: c.to, insert: c.del }));
  view.dispatch({
    changes: edits,
    selection: { anchor: Math.min(list[0].from, view.state.doc.length) },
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

let hoverShowTimer = null, hoverHideTimer = null, tipHovered = false;
const clearHoverTimers = () => {
  if (hoverShowTimer) { clearTimeout(hoverShowTimer); hoverShowTimer = null; }
  if (hoverHideTimer) { clearTimeout(hoverHideTimer); hoverHideTimer = null; }
};

function makePopoverTooltip(pop) {
  return {
    pos: pop.anchor,
    above: true,
    arrow: false,
    create(view) {
      const dom = document.createElement('div');
      dom.className = 'tv-chg-tip';
      dom.addEventListener('mouseenter', () => { tipHovered = true; clearHoverTimers(); });
      dom.addEventListener('mouseleave', () => {
        tipHovered = false;
        const cur = view.state.field(popoverField, false);
        if (cur && !cur.pinned) {
          hoverHideTimer = setTimeout(() => { if (!tipHovered) view.dispatch({ effects: setPopover.of(null) }); }, 220);
        }
      });

      const fill = (state) => {
        const cur = state.field(popoverField, false);
        if (!cur) return;
        dom.replaceChildren();
        if (cur.summary) {
          const info = document.createElement('div');
          info.className = 'tv-chg-summary';
          info.textContent = cur.summary;
          dom.appendChild(info);
        }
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
          clearHoverTimers();
          tipHovered = false;
          applyRevert(view, cur.changes);
        });
        row.appendChild(btn);

        const total = changeList(state).length;
        if (total > 1) {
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
        }
        dom.appendChild(row);
      };
      fill(view.state);
      return { dom, update(u) { if (u.startState.field(popoverField) !== u.state.field(popoverField)) fill(u.state); } };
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
      clearHoverTimers();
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
      clearHoverTimers();
      const cur = this.view.state.field(popoverField);
      if (cur && cur.groupIdx === gi) return;
      hoverShowTimer = setTimeout(() => {
        hoverShowTimer = null;
        if (this.suppressHover) return;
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
      if (hoverShowTimer) { clearTimeout(hoverShowTimer); hoverShowTimer = null; }
      const cur = this.view.state.field(popoverField);
      if (cur && !cur.pinned) {
        if (hoverHideTimer) clearTimeout(hoverHideTimer);
        hoverHideTimer = setTimeout(() => {
          hoverHideTimer = null;
          if (!tipHovered) this.view.dispatch({ effects: setPopover.of(null) });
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
        clearHoverTimers();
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
        clearHoverTimers();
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
      clearHoverTimers();
    }
  }
  destroy() {
    clearHoverTimers();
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
  const hit = groupAtPos(view.state, target.from);
  const effects = [EditorView.scrollIntoView(target.from, { y: 'center' })];
  if (hit) {
    effects.push(setPopover.of({
      anchor: hit.group.anchor, changes: hit.group.changes, summary: hit.group.summary,
      pinned: true, groupIdx: hit.index,
    }));
  }
  view.dispatch({ selection: { anchor: target.from }, effects });
  view.focus();
  return true;
}
