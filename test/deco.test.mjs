// Decoration field regression tests: per-state remapped display-math last-good previews.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { externalField, modeField, parseField, decoField, focusField, setFocus } from '../src/webview/decorate.js';

function previewHtml(state) {
  const deco = state.field(decoField);
  let hit = null;
  deco.between(0, state.doc.length, (_f, _t, d) => {
    const w = d.spec.widget;
    if (w && w.cls && w.cls.includes('tv-preview')) hit = w;
  });
  return hit;
}

test('display-math last-good preview follows edits and never bleeds to another equation shifted into its old offset', () => {
  const doc = [
    '\\documentclass{article}',
    '\\begin{document}',
    'Intro line.',
    '\\begin{equation}',
    'a + b',
    '\\end{equation}',
    'Gap.',
    '\\begin{equation}',
    'x + y',
    '\\end{equation}',
    '\\end{document}',
  ].join('\n');
  const eqAStart = doc.indexOf('a + b');
  let st = EditorState.create({ doc, extensions: [focusField, externalField, modeField, parseField, decoField] })
    .update({ effects: setFocus.of(true), selection: { anchor: eqAStart } }).state;

  const goodA = previewHtml(st);
  assert.ok(goodA && !goodA.cls.includes('tv-stale'), 'valid equation A preview');
  assert.ok(goodA.html.includes('a') && goodA.html.includes('b'));

  // Break equation A: preview should keep A's last good HTML with tv-stale.
  st = st.update({ changes: { from: eqAStart, to: eqAStart + 5, insert: '\\badcmd' }, selection: { anchor: eqAStart } }).state;
  const staleA = previewHtml(st);
  assert.ok(staleA && staleA.cls.includes('tv-stale'), 'broken A keeps stale preview');
  assert.equal(staleA.html, goodA.html);

  // Delete A through B and break B in one step so B lands at A's exact old offset without ever being revealed valid.
  const bPos = st.doc.toString().indexOf('x + y');
  const eqB = st.doc.toString().indexOf('\\begin{equation}', bPos - 20);
  const eqA = st.doc.toString().indexOf('\\begin{equation}');
  st = st.update({
    changes: [
      { from: eqA, to: eqB },
      { from: bPos, to: bPos + 5, insert: '\\badcmd2' },
    ],
    selection: { anchor: eqA + '\\begin{equation}\n'.length },
  }).state;
  const brokenB = previewHtml(st);
  assert.ok(brokenB, 'broken B has a preview');
  assert.ok(!brokenB.cls.includes('tv-stale'), 'broken B must not reuse A stale preview');
  assert.ok(brokenB.html.includes('tv-math-err'), 'broken B shows its own error');
});
