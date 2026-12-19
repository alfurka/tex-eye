// Source line numbers in the left margin of the page, as on a manuscript set with lineno.
//
// A gutter numbers blocks, and here a block is not a line: a paragraph is filled from several
// source lines, a heading sits below the top of its own block, a table stands for forty lines.
// So the numbers are measured instead. Each source line is numbered beside the row of text it
// begins on; where two begin on one row the first is shown, unless the cursor is in the other.
// When the view of changes is on, a second column to the left shows the committed line number
// (blank for purely added lines), matching a unified diff gutter.
import { EditorView, layer, BlockType } from '@codemirror/view';
import { focusField, decoField } from './decorate.js';
import { diffField, oldLineFor } from './changes.js';

const PAD = 8;          // what a table, a figure or a display leaves above its first row

class LineNo {
  constructor(n, x, y, active, old = false) { this.n = n; this.x = x; this.y = y; this.active = active; this.old = old; }
  eq(o) { return o.n === this.n && o.x === this.x && o.y === this.y && o.active === this.active && o.old === this.old; }
  draw() { return this.place(document.createElement('div')); }
  update(el) { this.place(el); return true; }
  place(el) {
    el.className = this.old
      ? (this.active ? 'tv-lineno-old tv-lineno-active' : 'tv-lineno-old')
      : (this.active ? 'tv-lineno tv-lineno-active' : 'tv-lineno');
    el.textContent = this.n;
    el.style.left = this.x + 'px';
    el.style.top = this.y + 'px';
    return el;
  }
}

function markers(view) {
  const { state } = view, doc = state.doc;
  const diff = state.field(diffField, false);
  const hasDiff = !!(diff && diff.base);
  const round = (v) => Math.round(v * 10) / 10;
  // the layer is laid out in the scroller's own coordinates
  const sr = view.scrollDOM.getBoundingClientRect();
  const left0 = sr.left - view.scrollDOM.scrollLeft * view.scaleX;
  const top0 = sr.top - view.scrollDOM.scrollTop * view.scaleY;
  // the numbers end where the lines of text begin; the gap between them is the stylesheet's
  const content = view.contentDOM.getBoundingClientRect();
  const x = round(content.left + parseFloat(getComputedStyle(view.contentDOM).paddingLeft) * view.scaleX - left0);
  const fs = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tv-size')) || 16;
  const digits = Math.max(2, String(Math.max(doc.lines, hasDiff ? diff.base.lines : 0)).length);
  const oldX = hasDiff ? round(x - (14 + digits * fs * 0.42 + 8) * view.scaleX) : 0;
  const active = state.field(focusField) ? doc.lineAt(state.selection.main.head).number : 0;
  const rowHeight = view.defaultLineHeight * view.scaleY;
  const rows = [];

  const text = (b) => {
    let row = null;       // the row of text the last number of this block is on
    for (let pos = b.from; pos <= b.to;) {
      const line = doc.lineAt(pos);
      pos = line.to + 1;
      const r = view.coordsAtPos(line.from, 1);
      if (!r) continue;
      const mid = (r.top + r.bottom) / 2;
      if (row && mid > row.top && mid < row.bottom) {
        if (line.number === active) rows[rows.length - 1] = { line, y: rows[rows.length - 1].y, active: true };
        continue;
      }
      row = r;
      rows.push({ line, y: round(mid - top0), active: line.number === active });
    }
  };
  // a widget that stands for source lines carries the number of the first: beside its middle
  // when it is a row or two (a display, the folded preamble), beside its first row otherwise
  const widget = (b) => {
    const top = view.documentTop + b.top * view.scaleY, h = b.height * view.scaleY;
    const mid = top + (h <= 3.2 * rowHeight ? h / 2 : PAD + rowHeight / 2);
    rows.push({ line: doc.lineAt(b.from), y: round(mid - top0), active: false });
  };
  for (const block of view.viewportLineBlocks) {
    for (const b of Array.isArray(block.type) ? block.type : [block]) {
      if (b.type === BlockType.Text) text(b);
      else if (b.widget && b.length > 0 && b.height > 0) widget(b);
    }
  }

  const out = [];
  const cur = hasDiff ? { ci: 0, delta: 0 } : null;
  for (const r of rows) {
    if (cur) {
      const old = oldLineFor(diff, doc, r.line, cur);
      if (old != null) out.push(new LineNo(old, oldX, r.y, r.active, true));
    }
    out.push(new LineNo(r.line.number, x, r.y, r.active, false));
  }
  return out;
}

export const lineNumbers = [
  layer({
    above: false,
    class: 'tv-linenos',
    update: (u) => {
      if (u.docChanged || u.viewportChanged || u.geometryChanged ||
          u.startState.field(focusField) !== u.state.field(focusField) ||
          u.startState.field(diffField, false) !== u.state.field(diffField, false) ||
          u.startState.field(decoField, false) !== u.state.field(decoField, false)) return true;
      if (!u.selectionSet || !u.state.field(focusField)) return false;
      return u.startState.doc.lineAt(u.startState.selection.main.head).number !== u.state.doc.lineAt(u.state.selection.main.head).number;
    },
    markers,
  }),
  EditorView.editorAttributes.compute(['doc', diffField], (s) => {
    const diff = s.field(diffField, false);
    const hasDiff = !!(diff && diff.base);
    const maxLines = Math.max(s.doc.lines, hasDiff ? diff.base.lines : 0);
    const cls = ['tv-numbered'];
    if (hasDiff) cls.push('tv-diff-numbered');
    if (maxLines >= 1000) cls.push('tv-wide-numbered');
    return { class: cls.join(' ') };
  }),
];
