// What a TikZ picture is given of the preamble (src/webview/latex.js): the engine that draws it has a format of
// its own, with fewer packages than the document, so what is sent has to hold there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { scan } from '../src/webview/latex.js';
import { TikzWidget, tikzRefresh, disableTikz } from '../src/webview/tikz.js';
import { focusField, externalField, modeField, parseField, decoField, setFocus } from '../src/webview/decorate.js';

const setup = (...preamble) => scan(['\\documentclass{article}', ...preamble, '\\begin{document}', 'x', ''].join('\n')).meta;
const lines = (s) => s.split('\n');
const mockModule = 'data:text/javascript,' + encodeURIComponent(
  'export const render = (...a) => globalThis.__tikzMockRender(...a); export const stop = () => {};',
);

function collectDecos(state) {
  const out = [];
  for (let c = state.field(decoField).iter(); c.value; c.next()) out.push({ from: c.from, to: c.to, spec: c.value.spec });
  return out;
}

test('a definition holds whether or not the engine knows the command', () => {
  const m = setup(
    '\\usepackage{fancyhdr}',
    '\\renewcommand{\\headrulewidth}{0pt}',            // fancyhdr's: undefined in the engine
    '\\newcommand*{\\E}[1][X]{\\mathbb{E}[#1]}',       // or one it may already have
    '\\newcommand\\bare{b}',
    '\\providecommand{\\keep}{k}',
    '\\def\\d#1{\\mathrm{d}#1}',
  );
  assert.deepEqual(lines(m.tikzSetup), [
    '\\providecommand{\\headrulewidth}{}\\renewcommand{\\headrulewidth}{0pt}',
    '\\providecommand{\\E}{}\\renewcommand*{\\E}[1][X]{\\mathbb{E}[#1]}',
    '\\providecommand{\\bare}{}\\renewcommand{\\bare}{b}',
    '\\providecommand{\\keep}{k}',
    '\\def\\d#1{\\mathrm{d}#1}',
  ]);
});

test('the packages the engine has are loaded, once, and the others left out', () => {
  const m = setup(
    '\\usepackage{amsmath, amssymb}',
    '\\usepackage[margin=1in]{geometry}',
    '\\usepackage{mathtools,booktabs}',                // mathtools loads amsmath: already there
    '\\usepackage{tikz-cd}',
    '\\usetikzlibrary{positioning,calc}',
    '\\DeclareMathOperator*{\\argmax}{arg\\,max}',
  );
  assert.deepEqual(lines(m.tikzSetup), [
    '\\usepackage{amsmath}', '\\usepackage{amssymb}', '\\usepackage{tikz-cd}',
    '\\usetikzlibrary{positioning,calc}',
    '\\providecommand{\\argmax}{}\\renewcommand{\\argmax}{\\mathop{\\mathrm{arg\\,max}}}',
  ]);
});

test('pgfplots is kept apart, for the pictures that draw an axis', () => {
  const m = setup('\\usepackage{tikz}', '\\pgfplotsset{compat=1.18}', '\\usepackage{pgfplots}', '\\usepgfplotslibrary{fillbetween}', '\\tikzset{box/.style={draw=#1}}');
  assert.equal(m.tikzSetup, '\\tikzset{box/.style={draw=#1}}');
  assert.deepEqual(lines(m.tikzPlots), ['\\usepackage{pgfplots}', '\\pgfplotsset{compat=1.18}', '\\usepgfplotslibrary{fillbetween}']);
  assert.equal(setup().tikzPlots, '\\usepackage{pgfplots}', 'an axis in a document that loads pgfplots some other way still gets it');
});

test('a color defined inside a macro, in terms of its arguments, is not sent on its own', () => {
  const m = setup('\\definecolor{taskH}{HTML}{1D6F82}', '\\def\\taskcolor#1#2\\relax{\\colorlet{tc}{task#1}}');
  assert.equal(m.tikzSetup, '\\definecolor{taskH}{HTML}{1D6F82}');
  assert.ok(m.colors.taskH, 'the editor itself still knows the color');
});

test('failed TikZ shows a muted note above editable source and hides while editing', async () => {
  const prevWin = globalThis.window;
  const prevMock = globalThis.__tikzMockRender;
  const blockSrc = '\\begin{tikzpicture}\n  \\badcommand\n\\end{tikzpicture}';
  const inlineSrc = '\\begin{tikzpicture}\\badinline\\end{tikzpicture}';
  const doc = `Intro paragraph.\n\n  ${blockSrc}\n\nInline ${inlineSrc} text.\n`;
  let state = EditorState.create({
    doc,
    extensions: [
      focusField,
      externalField,
      modeField.init(() => ({ source: false, preambleOpen: false, tikzPreview: true })),
      parseField,
      decoField,
    ],
  });
  const blockLineFrom = doc.indexOf(`  ${blockSrc}`);
  const blockEnd = blockLineFrom + 2 + blockSrc.length;
  const inlineFrom = doc.indexOf(inlineSrc);
  const inlineEnd = inlineFrom + inlineSrc.length;

  try {
    disableTikz();
    globalThis.window = { __TV__: { tikzModule: mockModule, tikzRoot: '/tikz' } };
    globalThis.__tikzMockRender = async () => { throw Error('! Undefined control sequence.'); };

    // Before render finishes: TikZ markers sit at the picture ends, no note yet.
    const initial = collectDecos(state);
    const blockPic = initial.find((d) => d.from === blockLineFrom + 2 && d.spec.widget instanceof TikzWidget)?.spec.widget;
    const inlinePic = initial.find((d) => d.from === inlineFrom && d.spec.widget instanceof TikzWidget)?.spec.widget;
    assert.ok(blockPic && inlinePic);
    assert.equal(initial.some((d) => d.spec.widget?.cls === 'tv-tikz-note'), false);

    let refreshes = 0;
    const fakeView = { dispatch: ({ effects }) => { if (effects?.is?.(tikzRefresh)) refreshes++; } };
    await blockPic.render(fakeView, { isConnected: true });
    await inlinePic.render(fakeView, { isConnected: true });
    assert.equal(refreshes, 2);
    assert.equal(new TikzWidget(blockSrc, '', true).failed, true);

    state = state.update({ effects: tikzRefresh.of(null) }).state;
    const failed = collectDecos(state);
    const notes = failed.filter((d) => d.spec.widget?.cls === 'tv-tikz-note');
    assert.equal(notes.length, 2);
    assert.deepEqual(
      { from: notes[0].from, to: notes[0].to, block: !!notes[0].spec.block, side: notes[0].spec.side },
      { from: blockLineFrom, to: blockLineFrom, block: true, side: -1 },
    );
    assert.deepEqual(
      { from: notes[1].from, to: notes[1].to, block: !!notes[1].spec.block, side: notes[1].spec.side },
      { from: inlineFrom, to: inlineFrom, block: false, side: -1 },
    );
    // Source remains unreplaced and styled as normal source lines (never red/error).
    assert.equal(failed.some((d) => d.to > d.from && d.from <= blockLineFrom + 2 && d.to >= blockEnd && d.spec.widget), false);
    assert.equal(failed.some((d) => d.to > d.from && d.from <= inlineFrom && d.to >= inlineEnd && d.spec.widget), false);
    assert.equal(failed.some((d) => d.from === blockLineFrom && d.spec.attributes?.class?.includes('tv-src-line')), true);

    // Touching the block while focused hides its note; leaving shows it again.
    state = state.update({ effects: setFocus.of(true), selection: { anchor: blockLineFrom + 6 } }).state;
    assert.deepEqual(collectDecos(state).filter((d) => d.spec.widget?.cls === 'tv-tikz-note').map((d) => d.from), [inlineFrom]);
    state = state.update({ selection: { anchor: 0 } }).state;
    assert.deepEqual(collectDecos(state).filter((d) => d.spec.widget?.cls === 'tv-tikz-note').map((d) => d.from), [blockLineFrom, inlineFrom]);
  } finally {
    disableTikz();
    globalThis.window = prevWin;
    globalThis.__tikzMockRender = prevMock;
  }
});

test('transient TikZ failures retry once and then fall back cleanly without looping', async () => {
  const prevWin = globalThis.window;
  const prevMock = globalThis.__tikzMockRender;
  const prevSetTimeout = globalThis.setTimeout;
  const timers = [];
  let calls = 0, refreshes = 0;
  const fakeView = { dispatch: ({ effects }) => { if (effects?.is?.(tikzRefresh)) refreshes++; } };
  const marker = { isConnected: true };

  try {
    disableTikz();
    // Missing boot metadata falls back cleanly without rejecting.
    globalThis.window = undefined;
    const noBoot = new TikzWidget('\\begin{tikzpicture}\\end{tikzpicture}', 'noboot', true);
    await noBoot.render(fakeView, marker);
    assert.equal(new TikzWidget('\\begin{tikzpicture}\\end{tikzpicture}', 'noboot', true).failed, true);
    assert.equal(refreshes, 1);

    globalThis.setTimeout = (fn) => { timers.push(fn); return timers.length; };
    globalThis.window = { __TV__: { tikzModule: mockModule, tikzRoot: '/tikz' } };
    globalThis.__tikzMockRender = async () => {
      calls++;
      throw Object.assign(Error('TikZ worker error'), { transient: true });
    };

    const src = '\\begin{tikzpicture}\\node{x};\\end{tikzpicture}';
    const pic = new TikzWidget(src, '', true);
    await pic.render(fakeView, marker);
    assert.equal(calls, 1);
    assert.equal(timers.length, 1, 'first transient error schedules one retry');
    assert.equal(new TikzWidget(src, '', true).failed, false);

    timers.shift()();
    await new Promise((r) => prevSetTimeout(r, 0));
    assert.equal(calls, 2);
    assert.equal(timers.length, 0, 'failed retry does not loop');
    assert.equal(new TikzWidget(src, '', true).failed, true, 'failed retry falls back to cached failure');
    assert.equal(refreshes, 2);
  } finally {
    disableTikz();
    globalThis.setTimeout = prevSetTimeout;
    globalThis.window = prevWin;
    globalThis.__tikzMockRender = prevMock;
  }
});
