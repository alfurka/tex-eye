// Webview entry point: CodeMirror editor + sync with the VS Code text document.
import { EditorState, EditorSelection, Annotation, ChangeSet, Compartment } from '@codemirror/state';
import { EditorView, keymap, drawSelection, dropCursor, highlightSpecialChars } from '@codemirror/view';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap, search } from '@codemirror/search';
import { closeBrackets, closeBracketsKeymap, autocompletion, acceptCompletion } from '@codemirror/autocomplete';
import { StreamLanguage, syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { tags } from '@lezer/highlight';
import {
  externalField, modeField, parseField, decoField, mathTip, setExternal, setMode, assetsChanged,
  focusField, setFocus, neutralPos, commitCell, commitOpenCell, titlePartPos, togglePreamble, clearMeasuredHeights,
} from './decorate.js';
import { LIST_ENVS } from './latex.js';
import { figureStats, invalidateAssets, clearFigureHeights } from './figures.js';
import { texComplete } from './complete.js';
import { disableTikz, tikzError } from './tikz.js';
import { lineNumbers } from './lines.js';
import { changes, setDiffBase, diffField, changeList, changedLines, gotoChange, revertChange } from './changes.js';

const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
const post = (m) => { if (vscode) vscode.postMessage(m); };
const saved = (vscode && vscode.getState()) || {};

let view = null;
const errors = [];
const pushErr = (x) => { if (errors.length >= 50) errors.shift(); errors.push(String(x)); };
window.addEventListener('error', (e) => { pushErr(e.message); post({ type: 'log', level: 'error', text: String(e.message) }); });
window.addEventListener('unhandledrejection', (e) => pushErr(e.reason));

// ------------------------------------------------------------------ sync
//
// Invariant: editor doc == confirmedDoc ∘ inflight ∘ unsent.
// confirmedDoc mirrors the VS Code document at confirmedVersion. Local edits are batched,
// sent one at a time, and applied by the host only if the document is still at the
// version they were based on; otherwise they are rebased over the remote change.

const remote = Annotation.define();
let confirmedDoc = null;
let confirmedVersion = 0;
let inflight = null, inflightSeq = 0, seq = 0;
let unsent = null, unsentSince = 0, timer = null, rejectCount = 0;
const IDLE_MS = 250, MAX_WAIT_MS = 1500;

function schedule() {
  if (timer) clearTimeout(timer);
  const wait = Math.max(0, Math.min(IDLE_MS, unsentSince + MAX_WAIT_MS - Date.now()));
  timer = setTimeout(flush, wait);
}

function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (inflight || !unsent) return;
  if (unsent.empty) { unsent = null; return; }
  inflight = unsent; unsent = null; inflightSeq = ++seq;
  const changes = [];
  inflight.iterChanges((fromA, toA, _fromB, _toB, ins) => changes.push({ from: fromA, to: toA, insert: ins.toString() }));
  post({ type: 'edit', seq: inflightSeq, baseVersion: confirmedVersion, changes });
}

function onLocalChange(changes) {
  rejectCount = 0;
  if (!unsent) unsentSince = Date.now();
  unsent = unsent ? unsent.compose(changes) : changes;
  schedule();
}

function onAck(msg) {
  if (!inflight || msg.seq !== inflightSeq) return;
  rejectCount = 0;
  confirmedDoc = inflight.apply(confirmedDoc);
  confirmedVersion = msg.version;
  inflight = null;
  // The host attaches the full text when something else changed the document alongside our edit.
  if (typeof msg.text === 'string') applyRemote(msg.version, msg.text);
  if (unsent && !inflight) flush();
}

function diffChange(oldDoc, text) {
  const old = oldDoc.toString();
  if (old === text) return ChangeSet.empty(old.length);
  const max = Math.min(old.length, text.length);
  let p = 0;
  while (p < max && old.charCodeAt(p) === text.charCodeAt(p)) p++;
  if (p > 0 && old.charCodeAt(p - 1) >= 0xd800 && old.charCodeAt(p - 1) <= 0xdbff) p--;
  let s = 0;
  while (s < max - p && old.charCodeAt(old.length - 1 - s) === text.charCodeAt(text.length - 1 - s)) s++;
  if (s > 0 && old.charCodeAt(old.length - s) >= 0xdc00 && old.charCodeAt(old.length - s) <= 0xdfff) s--;
  return ChangeSet.of({ from: p, to: old.length - s, insert: text.slice(p, text.length - s) }, old.length);
}

function onSync(msg) {
  if (msg.version <= confirmedVersion) return; // nothing we have not already seen
  applyRemote(msg.version, msg.text);
}

function applyRemote(version, text) {
  if (version < confirmedVersion) return;
  const advanced = version > confirmedVersion;
  if (inflight) { // based on a version that no longer exists: the host rejects it; treat it as not yet sent
    unsent = unsent ? inflight.compose(unsent) : inflight;
    inflight = null;
  }
  const R = diffChange(confirmedDoc, text);
  confirmedDoc = R.apply(confirmedDoc);
  confirmedVersion = version;
  if (!unsent) {
    if (!R.empty) view.dispatch({ changes: R, annotations: remote.of(true) });
    return;
  }
  const Rp = R.map(unsent);
  const Lp = unsent.map(R, true);
  if (!Rp.empty) view.dispatch({ changes: Rp, annotations: remote.of(true) });
  unsent = Lp.empty ? null : Lp;
  if (!R.empty || advanced) {
    rejectCount = 0;
    if (unsent) flush();
  } else if (unsent && rejectCount < 3) {
    rejectCount++;
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, 500 * rejectCount);
  }
}

function onReject(msg) {
  // A rejection for an edit that was already folded back (after a sync) carries nothing new.
  if (!inflight || msg.seq !== inflightSeq || msg.version < confirmedVersion) return;
  if (msg.fatal) {
    if (timer) { clearTimeout(timer); timer = null; }
    inflight = null;
    unsent = null;
    rejectCount = 0;
    confirmedVersion = msg.version;
    const reset = diffChange(view.state.doc, msg.text);
    if (!reset.empty) view.dispatch({ changes: reset, annotations: remote.of(true) });
    confirmedDoc = view.state.doc;
    return;
  }
  applyRemote(msg.version, msg.text);
}

// ------------------------------------------------------------------ editing helpers

const wrapWith = (cmd) => (v) => {
  const isMd = v.state.field(modeField).lang === 'md';
  const open = isMd ? (cmd === 'textbf' ? '**' : '*') : `\\${cmd}{`;
  const close = isMd ? open : '}';
  const tr = v.state.changeByRange((r) => {
    const before = v.state.sliceDoc(Math.max(0, r.from - open.length), r.from);
    let wrapped = before === open && v.state.sliceDoc(r.to, r.to + close.length) === close;
    if (wrapped && isMd && open === '*') {
      let l = 0, ri = 0;
      while (r.from - l > 0 && v.state.sliceDoc(r.from - l - 1, r.from - l) === '*') l++;
      while (r.to + ri < v.state.doc.length && v.state.sliceDoc(r.to + ri, r.to + ri + 1) === '*') ri++;
      if ((l & 1) === 0 || (ri & 1) === 0) wrapped = false;
    }
    if (wrapped) {
      return {
        changes: [{ from: r.from - open.length, to: r.from }, { from: r.to, to: r.to + close.length }],
        range: EditorSelection.range(r.from - open.length, r.to - open.length),
      };
    }
    return {
      changes: [{ from: r.from, insert: open }, { from: r.to, insert: close }],
      range: EditorSelection.range(r.from + open.length, r.to + open.length),
    };
  });
  v.dispatch(tr, { userEvent: 'input', scrollIntoView: true });
  return true;
};

function smartEnter(v) {
  const { state } = v;
  const r = state.selection.main;
  const mode = state.field(modeField);
  if (!r.empty || mode.source) return false;
  const line = state.doc.lineAt(r.head);
  const before = line.text.slice(0, r.head - line.from);
  if (line.text.slice(r.head - line.from).trim() !== '') return false;
  const indent = /^\s*/.exec(line.text)[0];
  if (mode.lang === 'md') {
    const { sc } = state.field(parseField);
    if (r.head < sc.bodyFrom) return false;
    if (sc.tokens.some((t) => (t.type === 'md-codeblock' && t.from < r.head && r.head <= t.to)
      || (t.type === 'math' && (t.body ? (t.body.from <= r.head && r.head <= t.body.to) : (t.from < r.head && r.head < t.to))))) return false;
    if (/^[ \t]{0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/.test(line.text)) return false;
    const task = /^(\s*[-*+]\s+)\[[ xX]\]\s*(.*)$/.exec(before);
    if (task) {
      if (!task[2].trim()) {
        v.dispatch({ changes: { from: line.from, to: r.head }, selection: { anchor: line.from }, userEvent: 'delete', scrollIntoView: true });
        return true;
      }
      const ins = '\n' + task[1] + '[ ] ';
      v.dispatch({ changes: { from: r.head, insert: ins }, selection: { anchor: r.head + ins.length }, userEvent: 'input', scrollIntoView: true });
      return true;
    }
    const ul = /^(\s*[-*+]\s+)(.*)$/.exec(before);
    if (ul) {
      if (!ul[2].trim()) {
        v.dispatch({ changes: { from: line.from, to: r.head }, selection: { anchor: line.from }, userEvent: 'delete', scrollIntoView: true });
        return true;
      }
      const ins = '\n' + ul[1];
      v.dispatch({ changes: { from: r.head, insert: ins }, selection: { anchor: r.head + ins.length }, userEvent: 'input', scrollIntoView: true });
      return true;
    }
    const ol = /^(\s*)(\d+)([.)]\s+)(.*)$/.exec(before);
    if (ol) {
      if (!ol[4].trim()) {
        v.dispatch({ changes: { from: line.from, to: r.head }, selection: { anchor: line.from }, userEvent: 'delete', scrollIntoView: true });
        return true;
      }
      const ins = '\n' + ol[1] + (Number(ol[2]) + 1) + ol[3];
      v.dispatch({ changes: { from: r.head, insert: ins }, selection: { anchor: r.head + ins.length }, userEvent: 'input', scrollIntoView: true });
      return true;
    }
    return false;
  }
  if (/(?:^|[^\\])(?:\\\\)*%/.test(before)) return false;
  const m = /\\begin\{([^{}]+)\}(?:\[[^\]]*\])?(?:\{[^{}]*\})?\s*$/.exec(before);
  if (m && m[1] !== 'document') {
    const env = m[1];
    const text = state.doc.toString().replace(/((?:^|[^\\])(?:\\\\)*)%[^\r\n]*/gm, '$1');
    const opens = text.split('\\begin{' + env + '}').length - 1;
    const closes = text.split('\\end{' + env + '}').length - 1;
    if (opens <= closes) return false;
    const inner = indent + '  ' + (LIST_ENVS.has(env) ? '\\item ' : '');
    v.dispatch({
      changes: { from: r.head, insert: '\n' + inner + '\n' + indent + '\\end{' + env + '}' },
      selection: { anchor: r.head + 1 + inner.length }, userEvent: 'input', scrollIntoView: true,
    });
    return true;
  }
  const it = /^\s*\\item\b(.*)$/.exec(before);
  if (it && it[1].replace(/^\s*\[[^\]]*\]/, '').trim() !== '') {
    const ins = '\n' + indent + '\\item ';
    v.dispatch({ changes: { from: r.head, insert: ins }, selection: { anchor: r.head + ins.length }, userEvent: 'input', scrollIntoView: true });
    return true;
  }
  return false;
}

function onMouseDown(e, v) {
  if (!(e.metaKey || e.ctrlKey)) {
    // The title block stands where \maketitle is, but what it shows is written elsewhere: a click
    // on the title, the authors, the date or a \thanks note goes to that command.
    if (e.button !== 0 || e.shiftKey || e.altKey) return false;
    const part = e.target instanceof Element ? e.target.closest('.tv-titleblock [data-meta]') : null;
    const at = part ? titlePartPos(v.state, part.dataset.meta, part.dataset.note) : null;
    if (at == null) return false;
    e.preventDefault();
    v.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'nearest', yMargin: 120 }) });
    v.focus();
    return true;
  }
  const el = e.target instanceof Element ? e.target.closest('[data-key],[data-cite],[data-input],[data-href]') : null;
  if (!el) return false;
  if (el.dataset.href) {
    post({ type: 'openExternal', url: el.dataset.href });
    e.preventDefault();
    return true;
  }
  const { sc, num } = v.state.field(parseField);
  let pos = null;
  if (el.dataset.key) {
    const l = num.labels.get(el.dataset.key);
    if (l) pos = l.pos;
  } else if (el.dataset.cite) {
    const t = sc.tokens.find((x) => x.type === 'bibitem' && x.key === el.dataset.cite);
    if (t) pos = t.to;
  } else if (el.dataset.input) {
    const target = el.dataset.input;
    if (target.startsWith('#')) {
      let want = target.slice(1);
      try { want = decodeURIComponent(want); } catch { /* keep raw */ }
      want = want.toLowerCase();
      const seen = new Map();
      for (const t of sc.tokens) {
        if (t.type !== 'md-heading' || !t.inner) continue;
        const clean = v.state.sliceDoc(t.inner.from, t.inner.to).trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '');
        const gh = clean.replace(/\s/g, '-');
        const flat = clean.replace(/\s+/g, '-');
        const n = seen.get(gh) || 0;
        seen.set(gh, n + 1);
        const s1 = n ? `${gh}-${n}` : gh;
        const s2 = n ? `${flat}-${n}` : flat;
        if (s1 === want || s2 === want) { pos = t.inner.from; break; }
      }
    } else if (/^mailto:/i.test(target)) {
      post({ type: 'openExternal', url: target });
      e.preventDefault();
      return true;
    } else {
      post({ type: 'open', path: target });
      e.preventDefault();
      return true;
    }
  }
  if (pos == null) return false;
  e.preventDefault();
  let fromPos = null;
  try { fromPos = v.posAtDOM(el); } catch { fromPos = v.state.selection.main.head; }
  jumpTo(v, pos, fromPos);
  return true;
}

// ------------------------------------------------------------------ jump back/forth navigation history

const JUMP_MAX = 30;
const jumpBack = [];
const jumpFwd = [];
let jumpBar = null, jumpBackBtn = null, jumpFwdBtn = null;

function renderJumpBar() {
  if (!jumpBar || !view) return;
  const show = jumpBack.length > 0 || jumpFwd.length > 0;
  jumpBar.classList.toggle('tv-jump-show', show);
  if (!show) return;
  const len = view.state.doc.length;
  if (jumpBack.length) {
    const line = view.state.doc.lineAt(Math.max(0, Math.min(len, jumpBack[jumpBack.length - 1].pos))).number;
    jumpBackBtn.textContent = `← L${line}`;
    jumpBackBtn.disabled = false;
  } else {
    jumpBackBtn.textContent = '←';
    jumpBackBtn.disabled = true;
  }
  jumpFwdBtn.disabled = !jumpFwd.length;
}

function jumpTo(v, pos, fromPos = null) {
  const len = v.state.doc.length;
  const target = Math.max(0, Math.min(len, pos));
  const origin = Math.max(0, Math.min(len, fromPos == null ? v.state.selection.main.head : fromPos));
  const prev = jumpBack[jumpBack.length - 1];
  if (!prev || prev.pos !== origin) {
    jumpBack.push({ pos: origin, scrollTop: v.scrollDOM.scrollTop });
    if (jumpBack.length > JUMP_MAX) jumpBack.shift();
  }
  jumpFwd.length = 0;
  v.dispatch({ selection: { anchor: target }, effects: EditorView.scrollIntoView(target, { y: 'center' }) });
  v.focus();
  renderJumpBar();
}

function goJump(dir) {
  const src = dir < 0 ? jumpBack : jumpFwd;
  const dst = dir < 0 ? jumpFwd : jumpBack;
  if (!view || !src.length) return false;
  dst.push({ pos: view.state.selection.main.head, scrollTop: view.scrollDOM.scrollTop });
  if (dst.length > JUMP_MAX) dst.shift();
  const entry = src.pop();
  const pos = Math.max(0, Math.min(view.state.doc.length, entry.pos));
  view.dispatch({ selection: { anchor: pos } });
  view.scrollDOM.scrollTop = entry.scrollTop;
  requestAnimationFrame(() => {
    if (!view) return;
    const sr = view.scrollDOM.getBoundingClientRect();
    const cr = view.coordsAtPos(pos);
    if (!cr || cr.bottom < sr.top || cr.top > sr.bottom) {
      view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    }
  });
  view.focus();
  renderJumpBar();
  return true;
}

function mountJumpBar(host) {
  if (jumpBar) return;
  jumpBar = document.createElement('div');
  jumpBar.className = 'tv-jump-bar';
  jumpBar.setAttribute('role', 'toolbar');
  jumpBar.setAttribute('aria-label', 'Reference jump navigation');
  jumpBackBtn = document.createElement('button');
  jumpBackBtn.type = 'button';
  jumpBackBtn.dataset.act = 'back';
  jumpBackBtn.title = 'Jump back (Alt+←)';
  jumpBackBtn.textContent = '←';
  jumpFwdBtn = document.createElement('button');
  jumpFwdBtn.type = 'button';
  jumpFwdBtn.dataset.act = 'fwd';
  jumpFwdBtn.title = 'Jump forward (Alt+→)';
  jumpFwdBtn.textContent = '→';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.dataset.act = 'dismiss';
  closeBtn.title = 'Dismiss';
  closeBtn.setAttribute('aria-label', 'Dismiss jump bar');
  closeBtn.textContent = '×';
  jumpBar.append(jumpBackBtn, jumpFwdBtn, closeBtn);
  const runAct = (act) => {
    if (act === 'back') goJump(-1);
    else if (act === 'fwd') goJump(1);
    else if (act === 'dismiss') { jumpBack.length = 0; jumpFwd.length = 0; renderJumpBar(); if (view) view.focus(); }
  };
  let viaMouse = false;
  jumpBar.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const btn = e.target instanceof Element ? e.target.closest('button') : null;
    if (!btn || btn.disabled) return;
    e.preventDefault();
    viaMouse = true;
    runAct(btn.dataset.act);
  });
  jumpBar.addEventListener('click', (e) => {
    if (viaMouse) { viaMouse = false; return; }
    const btn = e.target instanceof Element ? e.target.closest('button') : null;
    if (!btn || btn.disabled) return;
    runAct(btn.dataset.act);
  });
  host.appendChild(jumpBar);
}

// ------------------------------------------------------------------ margin column-width drag rails

const DEFAULT_WIDTH_REM = 46;
const MIN_WIDTH_REM = 28;
const MAX_WIDTH_REM = 200;
let currentMaxWidth = DEFAULT_WIDTH_REM;
let railL = null, railR = null, widthBadge = null;

function positionRails() {
  if (!view || !railL || !railR) return;
  const scroller = view.scrollDOM;
  const sw = scroller.clientWidth;
  if (sw < 520) {
    railL.style.display = railR.style.display = 'none';
    return;
  }
  const sr = scroller.getBoundingClientRect();
  const cr = view.contentDOM.getBoundingClientRect();
  railL.style.display = railR.style.display = '';
  railL.style.left = Math.max(sr.left, cr.left - 6) + 'px';
  railR.style.left = Math.min(sr.left + sw - 12, cr.right - 6) + 'px';
  railL.style.top = railR.style.top = sr.top + 'px';
  railL.style.height = railR.style.height = sr.height + 'px';
}

function applyWidth(rem, persist = false) {
  const w = Math.max(MIN_WIDTH_REM, Math.min(MAX_WIDTH_REM, Math.round(rem)));
  currentMaxWidth = w;
  document.documentElement.style.setProperty('--tv-width', w + 'rem');
  if (view) view.requestMeasure();
  positionRails();
  if (persist) {
    clearMeasuredHeights();
    clearFigureHeights();
    if (view) view.requestMeasure();
    post({ type: 'setMaxWidth', maxWidth: w });
  }
}

function mountWidthRails(host) {
  if (railL) return;
  const make = (side) => {
    const el = document.createElement('div');
    el.className = `tv-width-rail tv-width-rail-${side}`;
    el.title = 'Drag to adjust column width · Double-click to toggle full/default';
    let dragging = false, moved = false, startX = 0, startW = currentMaxWidth;
    const onMove = (ev) => {
      if (!dragging || !view) return;
      if (Math.abs(ev.clientX - startX) > 2) moved = true;
      const scroller = view.scrollDOM;
      const sr = scroller.getBoundingClientRect();
      const sw = scroller.clientWidth;
      const rootRem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const rawPx = Math.abs(ev.clientX - (sr.left + sw / 2)) * 2;
      const full = rawPx >= sw - 24;
      const next = full ? MAX_WIDTH_REM : Math.max(MIN_WIDTH_REM, Math.min(MAX_WIDTH_REM, Math.round(rawPx / rootRem)));
      applyWidth(next, false);
      if (widthBadge) {
        widthBadge.textContent = full ? 'Full' : `${next} rem`;
        widthBadge.classList.add('tv-badge-show');
        const y = Math.max(12, Math.min(window.innerHeight - 36, ev.clientY - 12));
        const bx = side === 'l' ? Math.min(window.innerWidth - 72, Math.max(16, ev.clientX + 14)) : Math.max(12, ev.clientX - 68);
        widthBadge.style.top = y + 'px';
        widthBadge.style.left = bx + 'px';
      }
    };
    const onUp = (ev) => {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('tv-rail-active');
      if (widthBadge) widthBadge.classList.remove('tv-badge-show');
      if (el.releasePointerCapture) try { el.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (moved && currentMaxWidth !== startW) applyWidth(currentMaxWidth, true);
    };
    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !view) return;
      ev.preventDefault();
      dragging = true;
      moved = false;
      startX = ev.clientX;
      startW = currentMaxWidth;
      el.classList.add('tv-rail-active');
      if (el.setPointerCapture) try { el.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
    el.addEventListener('dblclick', (ev) => {
      if (!view) return;
      ev.preventDefault();
      const sw = view.scrollDOM.clientWidth;
      const cw = view.contentDOM.getBoundingClientRect().width;
      const isFull = currentMaxWidth >= 180 || cw >= sw - 16;
      applyWidth(isFull ? DEFAULT_WIDTH_REM : MAX_WIDTH_REM, true);
    });
    return el;
  };
  railL = make('l');
  railR = make('r');
  widthBadge = document.createElement('div');
  widthBadge.className = 'tv-width-badge';
  host.append(railL, railR, widthBadge);
}

// ------------------------------------------------------------------ highlighting (only visible where source shows)

const highlight = HighlightStyle.define([
  { tag: tags.tagName, class: 'tok-cmd' },
  { tag: tags.keyword, class: 'tok-cmd' },
  { tag: tags.atom, class: 'tok-atom' },
  { tag: tags.bracket, class: 'tok-bracket' },
  { tag: tags.comment, class: 'tok-comment' },
  { tag: tags.string, class: 'tok-string' },
  { tag: tags.number, class: 'tok-number' },
  { tag: tags.special(tags.variableName), class: 'tok-var' },
  { tag: tags.variableName, class: 'tok-var' },
  { tag: tags.invalid, class: 'tok-invalid' },
]);

// ------------------------------------------------------------------ setup

const darkCompartment = new Compartment();
const linesCompartment = new Compartment();
let tikzPreview = false;
let showLines = true;      // texEye.lineNumbers
const isDark = () => {
  const c = document.body.classList;
  return c.contains('vscode-dark') || (c.contains('vscode-high-contrast') && !c.contains('vscode-high-contrast-light')) || document.body.dataset.theme === 'dark';
};

let cursorTimer = null;

function create(msg) {
  const text = msg.text;
  const lang = msg.lang || 'tex';
  let dark = isDark();
  const state = EditorState.create({
    doc: text,
    extensions: [
      focusField,
      EditorView.focusChangeEffect.of((_s, focusing) => setFocus.of(focusing)),
      externalField.init(() => ({
        aux: msg.aux || {}, bib: msg.bib || {}, rootPreamble: msg.rootPreamble || '', inputs: msg.inputs || {},
        baseUri: msg.baseUri || '', rootBaseUri: msg.rootBaseUri || '', externalPending: !!msg.externalPending, gen: 0, assetGen: 0,
      })),
      modeField.init(() => ({ source: !!saved.source, preambleOpen: false, tikzPreview, lang })),
      parseField, decoField, mathTip, changes,
      EditorView.lineWrapping,
      EditorState.allowMultipleSelections.of(true),
      drawSelection(), dropCursor(), highlightSpecialChars(),
      ...(lang === 'tex' ? [StreamLanguage.define(stex)] : []),
      syntaxHighlighting(highlight),
      EditorState.languageData.of(() => [{ closeBrackets: { brackets: ['(', '[', '{', '$'], before: ')]}:;>$,.' } }]),
      EditorView.inputHandler.of((v, from, _to, ch, insert) => {
        if (ch.length !== 1 || !'([{$'.includes(ch)) return false;
        const line = v.state.doc.lineAt(from);
        let n = 0;
        for (let i = from - 1; i >= line.from && line.text.charCodeAt(i - line.from) === 92; i--) n++;
        if ((n & 1) === 0) return false;
        v.dispatch(insert());
        return true;
      }),
      closeBrackets(),
      autocompletion({ override: [texComplete], icons: false }),
      search({ top: true }),
      keymap.of([
        { key: 'Mod-b', run: wrapWith('textbf'), stopPropagation: true, preventDefault: true },
        { key: 'Mod-i', run: wrapWith('emph'), stopPropagation: true, preventDefault: true },
        { key: 'Alt-ArrowLeft', run: () => goJump(-1) },
        { key: 'Alt-ArrowRight', run: () => goJump(1) },
        { mac: 'Ctrl--', run: () => goJump(-1) },
        { mac: 'Ctrl-Shift--', run: () => goJump(1) },
        { key: 'Enter', run: smartEnter },
        ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, { key: 'Tab', run: acceptCompletion }, indentWithTab,
      ]),
      EditorView.editorAttributes.compute([modeField], (s) => ({ class: s.field(modeField).source ? 'tv-source-mode' : 'tv-visual-mode' })),
      darkCompartment.of(EditorView.darkTheme.of(dark)),
      linesCompartment.of(showLines ? lineNumbers : []),
      EditorView.contentAttributes.of({ spellcheck: 'true', autocorrect: 'off', autocapitalize: 'off' }),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) {
          for (const entry of jumpBack) entry.pos = u.changes.mapPos(entry.pos);
          for (const entry of jumpFwd) entry.pos = u.changes.mapPos(entry.pos);
          if (jumpBack.length || jumpFwd.length) renderJumpBar();
          for (const tr of u.transactions) if (tr.docChanged && !tr.annotation(remote)) onLocalChange(tr.changes);
        }
        if ((u.selectionSet || u.docChanged) && u.transactions.some((tr) => !tr.annotation(remote))) {
          if (cursorTimer) clearTimeout(cursorTimer);
          cursorTimer = setTimeout(() => { if (view) post({ type: 'cursor', offset: view.state.selection.main.head }); }, 150);
        }
      }),
      EditorView.domEventHandlers({
        mousedown: onMouseDown,
        keydown(e) { if (e.key === 'Meta' || e.key === 'Control' || ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's')) flush(); return false; },
        blur() { flush(); return false; },
      }),
    ],
  });
  confirmedDoc = state.doc;
  confirmedVersion = msg.version;
  const host = document.getElementById('editor');
  view = new EditorView({ state, parent: host });
  mountJumpBar(host);
  mountWidthRails(host);
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => positionRails());
    ro.observe(view.scrollDOM);
    ro.observe(view.contentDOM);
  }
  requestAnimationFrame(positionRails);
  const cursor = msg.cursor == null ? neutralPos(view.state) : Math.max(0, Math.min(text.length, msg.cursor));
  // Opened from a text editor: land where its cursor was. Otherwise start at the top.
  view.dispatch(msg.cursor == null
    ? { selection: { anchor: cursor } }
    : { selection: { anchor: cursor }, effects: EditorView.scrollIntoView(cursor, { y: 'center' }) });
  post({ type: 'sourceState', source: !!state.field(modeField).source });
  if (document.hasFocus()) view.focus();
  window.addEventListener('focus', () => { if (view && !view.dom.contains(document.activeElement)) view.focus(); });
  new MutationObserver(() => {
    const next = isDark();
    if (next !== dark) { dark = next; view.dispatch({ effects: darkCompartment.reconfigure(EditorView.darkTheme.of(dark)) }); }
  }).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });
}

function toggleSource() {
  if (view) commitOpenCell(view);
  const source = !view.state.field(modeField).source;
  view.dispatch({ effects: [setMode.of({ source }), EditorView.scrollIntoView(view.state.selection.main.head, { y: 'center' })] });
  if (vscode) vscode.setState(Object.assign({}, vscode.getState(), { source }));
  post({ type: 'sourceState', source });
}

function debugState() {
  const root = view.dom;
  return {
    text: view.state.doc.toString(),
    version: confirmedVersion,
    pending: !!(inflight || unsent),
    source: view.state.field(modeField).source,
    jumpBack: jumpBack.length,
    jumpFwd: jumpFwd.length,
    maxWidth: currentMaxWidth,
    math: root.querySelectorAll('.tv-math, .tv-display').length,
    katex: root.querySelectorAll('.katex').length,
    mathErrors: root.querySelectorAll('.tv-math-err').length,
    refs: [...root.querySelectorAll('.tv-ref')].map((n) => n.textContent),
    cites: [...root.querySelectorAll('.tv-cite')].map((n) => n.textContent),
    lineNumbers: [...root.querySelectorAll('.tv-lineno')].map((n) => Number(n.textContent)),
    oldLineNumbers: [...root.querySelectorAll('.tv-lineno-old')].map((n) => Number(n.textContent)),
    tikzError,
    tikzPreview,
    changes: {
      base: !!view.state.field(diffField).base,
      count: changeList(view.state).length,
      lines: [...changedLines(view.state)].map(([n, kind]) => n + ':' + kind),
      ins: [...root.querySelectorAll('ins.tv-ins')].map((n) => n.textContent),
      del: [...root.querySelectorAll('del.tv-del')].map((n) => n.textContent),
      mod: [...root.querySelectorAll('.tv-mod')].map((n) => n.getAttribute('title')),
      bars: [...root.querySelectorAll('.tv-chgbar')].map((n) => n.className.replace(/.*tv-chgbar-/, '')),
    },
    tikzPictures: Array.from(root.querySelectorAll('img.tv-tikz')).filter(img => img.complete && img.naturalWidth).length,
    figures: root.querySelectorAll('.tv-figure img').length,
    inputTables: root.querySelectorAll('.tv-tablewrap[data-input] .tv-table').length,
    references: root.querySelectorAll('.tv-refs-entry').length,
    inputRows: root.querySelectorAll('.tv-tablewrap[data-input] .tv-table tr').length,
    cells: [...root.querySelectorAll('.tv-tablewrap.tv-editable td[data-c], .tv-tablewrap.tv-editable th[data-c]')].slice(0, 400).map((n) => n.textContent),
    captions: [...root.querySelectorAll('.tv-caption-label')].map((n) => n.textContent.trim()),
    figureErrors: [...root.querySelectorAll('.tv-figure .tv-missing')].map((n) => n.textContent),
    figureStats: figureStats(),
    fontsLoaded: document.fonts ? [...document.fonts].filter((f) => f.status === 'loaded' && /KaTeX/.test(f.family)).length : -1,
    errors,
  };
}

window.addEventListener('message', (e) => {
  const msg = e.data;
  if (!msg || typeof msg.type !== 'string') return;
  switch (msg.type) {
    case 'init': if (!view) create(msg); else onSync(msg); break;
    case 'sync': if (view) onSync(msg); break;
    case 'ack': onAck(msg); break;
    case 'reject': if (view) onReject(msg); break;
    case 'external': if (view) view.dispatch({ effects: setExternal.of(msg.data) }); break;
    // the text of the commit to show changes against; null turns the view of changes off
    case 'diffBase': if (view) view.dispatch({ effects: setDiffBase.of(typeof msg.text === 'string' ? msg.text : null) }); break;
    case 'assets': if (view && invalidateAssets(msg.paths || [])) view.dispatch({ effects: assetsChanged.of(null) }); break;
    case 'config': applyConfig(msg.data); if (view) { view.requestMeasure(); positionRails(); } break;
    case 'command':
      if (!view) break;
      if (msg.name === 'toggleSource') toggleSource();
      else if (msg.name === 'nextChange') gotoChange(view, 1);
      else if (msg.name === 'previousChange') gotoChange(view, -1);
      else if (msg.name === 'revertChange') revertChange(view);
      else if (msg.name === 'togglePreamble') togglePreamble(view);
      else if (msg.name === 'follow') {
        // The cursor moved in a text editor showing the same file: keep that spot in view.
        if (view.hasFocus || !Number.isFinite(msg.offset)) break;
        const pos = Math.max(0, Math.min(view.state.doc.length, msg.offset));
        view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'nearest', yMargin: 140 }) });
      } else if (msg.name === 'reveal') {
        if (!Number.isFinite(msg.offset)) break;
        const pos = Math.max(0, Math.min(view.state.doc.length, msg.offset));
        view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
        view.focus();
      }
      break;
    case 'debug':
      if (!view) { post({ type: 'debug', id: msg.id, result: null }); break; }
      if (msg.op === 'type') {
        const at = msg.at == null ? view.state.selection.main.head : msg.at;
        view.dispatch({ changes: { from: at, to: msg.to == null ? at : msg.to, insert: msg.text }, selection: { anchor: at + msg.text.length }, userEvent: 'input' });
        if (msg.flush) flush();
      } else if (msg.op === 'select') {
        view.dispatch({ selection: { anchor: msg.at, head: msg.head == null ? msg.at : msg.head }, effects: EditorView.scrollIntoView(msg.at, { y: 'center' }) });
      } else if (msg.op === 'flush') flush();
      else if (msg.op === 'cell') {        // edit one table cell the way a click and typing would
        const wrap = view.dom.querySelectorAll('.tv-tablewrap.tv-editable')[msg.table || 0];
        const table = wrap && wrap.querySelector('table.tv-table');
        const td = table && table.rows[msg.row] && table.rows[msg.row].cells[msg.col];
        if (td) commitCell(view, wrap, td, msg.text);
        if (msg.flush) flush();
      }
      requestAnimationFrame(() => setTimeout(() => post({ type: 'debug', id: msg.id, result: debugState() }), msg.wait || 0));
      break;
    default:
  }
});

function applyConfig(cfg) {
  if (!cfg) return;
  const st = document.documentElement.style;
  if (cfg.fontSize) st.setProperty('--tv-size', cfg.fontSize + 'px');
  if (cfg.maxWidth) {
    currentMaxWidth = cfg.maxWidth;
    st.setProperty('--tv-width', cfg.maxWidth + 'rem');
  }
  if (cfg.fontFamily) st.setProperty('--tv-font', cfg.fontFamily);
  else st.removeProperty('--tv-font');
  clearMeasuredHeights();
  clearFigureHeights();
  if (tikzPreview !== !!cfg.tikzPreview) {
    tikzPreview = !!cfg.tikzPreview;
    if (!tikzPreview) disableTikz();
    if (view) view.dispatch({ effects: setMode.of({ tikzPreview }) });
  }
  const lines = cfg.lineNumbers !== false;
  if (lines !== showLines) {
    showLines = lines;
    if (view) view.dispatch({ effects: linesCompartment.reconfigure(showLines ? lineNumbers : []) });
  }
  positionRails();
}
applyConfig(window.__TV__ && window.__TV__.config);

// the table widgets talk to the host through the page (edits of \\input files, opening them)
window.addEventListener('tv-post', (e) => { if (!e.detail) return; if (e.detail.type === 'editInput') flush(); post(e.detail); });
window.addEventListener('tv-jump', (e) => { if (!view || !e.detail) return; e.preventDefault(); jumpTo(view, e.detail.pos, e.detail.fromPos); });
window.addEventListener('mousedown', (e) => { if (e.button === 3 || e.button === 4) e.preventDefault(); });
window.addEventListener('mouseup', (e) => {
  if (e.button === 3 && goJump(-1)) e.preventDefault();
  else if (e.button === 4 && goJump(1)) e.preventDefault();
});
const flushAll = () => { if (view) commitOpenCell(view); flush(); };
window.addEventListener('visibilitychange', flushAll);
window.addEventListener('pagehide', flushAll);
window.__tv = { get view() { return view; }, debugState, flush, toggleSource };
post({ type: 'ready' });
