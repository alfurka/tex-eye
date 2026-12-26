import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FigureWidget, invalidateAssets, figureStats, normPath, candidates, assetUrl, widthFromOpt, estimateFigureHeight } from '../src/webview/figures.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tick = () => new Promise((r) => setTimeout(r, 0));

function withMocks(fn) {
  const prev = { document: globalThis.document, Image: globalThis.Image, fetch: globalThis.fetch };
  globalThis.document = {
    createElement: (tag) => ({
      tagName: tag.toUpperCase(), className: '', innerHTML: '', style: {}, children: [], isConnected: true,
      replaceChildren(...nodes) { this.children = nodes; this.innerHTML = ''; },
    }),
  };
  return Promise.resolve().then(fn).finally(() => Object.assign(globalThis, prev));
}

test('normPath, candidates, and assetUrl', () => {
  assert.equal(normPath('./figs//./sub/../plot.png'), 'figs/plot.png');
  assert.equal(normPath('figs\\sub\\..\\plot.png'), 'figs/plot.png');
  assert.equal(normPath('./../../shared/plot.pdf'), '../../shared/plot.pdf');
  assert.equal(normPath('/abs/a/../b//c.png'), '/abs/b/c.png');
  assert.equal(normPath('.'), '');

  assert.deepEqual(candidates('./plot', ['./', 'figs/', './figs//']), [
    'plot.pdf', 'plot.png', 'plot.jpg', 'plot.jpeg', 'plot.svg', 'plot.gif', 'plot.webp', 'plot.bmp',
    'figs/plot.pdf', 'figs/plot.png', 'figs/plot.jpg', 'figs/plot.jpeg', 'figs/plot.svg', 'figs/plot.gif', 'figs/plot.webp', 'figs/plot.bmp',
  ]);
  assert.deepEqual(candidates('diagram.webp', ['figs/']), ['diagram.webp', 'figs/diagram.webp']);

  assert.equal(assetUrl('/doc/', './figs/a b.png', 2), '/doc/figs/a%20b.png?v=2');
  assert.equal(assetUrl('', 'figs/plot.png', 0), 'figs/plot.png');
  assert.equal(assetUrl('', 'figs/plot.png', 3), 'figs/plot.png?v=3');
  assert.equal(assetUrl('/', 'plot.png', 0), '/plot.png');
  assert.equal(assetUrl('https://host/dir/?token=abc#sec', 'plot.png', 5), 'https://host/dir/plot.png?token=abc&v=5#sec');
  assert.equal(assetUrl('https://host/dir#frag', 'plot.png', 1), 'https://host/dir/plot.png?v=1#frag');
});

test('widthFromOpt parses valid values and rejects malformed edge cases', () => {
  assert.deepEqual(widthFromOpt('width=\\textwidth'), { frac: 1 });
  assert.deepEqual(widthFromOpt('width=0.6\\textwidth'), { frac: 0.6 });
  assert.deepEqual(widthFromOpt('width=.5\\linewidth'), { frac: 0.5 });
  assert.deepEqual(widthFromOpt('width=1.\\columnwidth'), { frac: 1 });
  assert.equal(widthFromOpt('width=234pt').frac, 0.5);
  assert.equal(widthFromOpt('width=100in').frac, 1);
  assert.deepEqual(widthFromOpt('scale=.5,angle=90'), { scale: 0.5 });

  for (const bad of ['', null, 'width=.\\textwidth', 'width=1.2.3\\textwidth', 'width=0\\textwidth', 'width=.cm', 'width=1.2.3cm', 'scale=.', 'scale=1.2.3', 'scale=0', 'maxwidth=0.5\\textwidth']) {
    assert.deepEqual(widthFromOpt(bad), {}, `expected {} for ${JSON.stringify(bad)}`);
  }
});

test('estimateFigureHeight computes aspect-ratio height with opt, fallback, and clamping', () => {
  // Missing info or unavailable dimensions fall back cleanly
  assert.equal(estimateFigureHeight(null, ''), 60);
  assert.equal(estimateFigureHeight(undefined, 'width=0.5\\textwidth'), 60);
  assert.equal(estimateFigureHeight({ w: 0, h: 0 }, ''), 360);
  assert.equal(estimateFigureHeight({ w: 200, h: 0 }, ''), 360);
  assert.equal(estimateFigureHeight({}, ''), 360);

  // Aspect ratio using full column width when natural width >= TEXTWIDTH_PT (468)
  assert.equal(estimateFigureHeight({ w: 600, h: 300 }, ''), 384);
  assert.equal(estimateFigureHeight({ w: 600, h: 300 }, '', 500), 266);

  // Natural width smaller than TEXTWIDTH_PT scales proportionally
  assert.equal(estimateFigureHeight({ w: 234, h: 234 }, ''), 384);

  // Explicit width=0.5\textwidth
  assert.equal(estimateFigureHeight({ w: 600, h: 300 }, 'width=0.5\\textwidth'), 200);
  assert.equal(estimateFigureHeight({ w: 200, h: 400 }, 'width=0.5\\textwidth'), 752);

  // scale option (capped at full column width)
  assert.equal(estimateFigureHeight({ w: 234, h: 234 }, 'scale=0.5'), 200);
  assert.equal(estimateFigureHeight({ w: 468, h: 234 }, 'scale=2'), 384);

  // Clamping to [40, 1200]
  assert.equal(estimateFigureHeight({ w: 1000, h: 10 }, 'width=0.5\\textwidth'), 40);
  assert.equal(estimateFigureHeight({ w: 100, h: 1000 }, 'width=\\textwidth'), 1200);
});

test('FigureWidget.estimatedHeight caches measured DOM height and clears on invalidation', () => withMocks(async () => {
  globalThis.Image = class {
    set src(_) { queueMicrotask(() => { this.naturalWidth = 400; this.naturalHeight = 200; this.onload?.(); }); }
  };
  const reads = [];
  const view = { requestMeasure(req) { if (req && req.read) reads.push(req.read); } };

  const inlineFig = new FigureWidget('est-height.png', '', '/doc', [], 0, false);
  assert.equal(inlineFig.estimatedHeight, -1);

  const fig = new FigureWidget('est-height.png', 'width=0.5\\textwidth', '/doc', [], 0, true);
  assert.equal(fig.estimatedHeight, 60);

  const el = fig.toDOM(view);
  await tick();
  // Loaded into done with w=300, h=150 -> estimateFigureHeight = 200 before DOM measurement runs
  assert.equal(fig.estimatedHeight, 200);
  assert.equal(reads.length, 1);

  // Running the scheduled measure read caches rounded offsetHeight
  el.offsetHeight = 213.4;
  reads.pop()();
  assert.equal(fig.estimatedHeight, 213);
  assert.equal(new FigureWidget('est-height.png', 'width=0.5\\textwidth', '/doc', [], 0, true).estimatedHeight, 213);
  // Different opt uses its own estimate rather than the other opt's measured height
  assert.equal(new FigureWidget('est-height.png', 'width=\\textwidth', '/doc', [], 0, true).estimatedHeight, 384);

  // Sync done-hit path also schedules measurement update
  const cachedFig = new FigureWidget('est-height.png', 'width=\\textwidth', '/doc', [], 0, true);
  const elCached = cachedFig.toDOM(view);
  assert.equal(reads.length, 1);
  elCached.offsetHeight = 391.2;
  reads.pop()();
  assert.equal(cachedFig.estimatedHeight, 391);

  // Invalidation clears both done and measuredHeights for matching assets
  assert.equal(invalidateAssets(['est-height.png']), true);
  assert.equal(fig.estimatedHeight, 60);
  assert.equal(cachedFig.estimatedHeight, 60);
  assert.equal(new FigureWidget('est-height.png', 'width=0.5\\textwidth', '/doc', [], 1, true).estimatedHeight, 60);
}));

test('candidate priority shadowing, per-figure eq, and pending cleanup', () => withMocks(async () => {
  const existing = new Set(['/doc/figs/dir-plot.png', '/doc/other-static.png']);
  globalThis.fetch = async () => ({ ok: false });
  globalThis.Image = class {
    set src(url) {
      queueMicrotask(() => {
        if (existing.has(url.split('?')[0])) { this.naturalWidth = 200; this.naturalHeight = 100; this.onload?.(); }
        else this.onerror?.();
      });
    }
  };
  const view = { measures: 0, requestMeasure() { this.measures++; } };
  const figA = new FigureWidget('dir-plot', 'width=0.5\\textwidth', '/doc', ['./figs/'], 0, true);
  const figB = new FigureWidget('other-static.png', '', '/doc', [], 0, true);
  const elA = figA.toDOM(view);
  figB.toDOM(view);
  assert.equal(figureStats().pending, 2);
  await tick(); await tick();
  assert.equal(figureStats().pending, 0);
  assert.equal(elA.children[0].src, '/doc/figs/dir-plot.png');

  // Creating a higher-priority candidate invalidates cached figs/dir-plot.png without affecting figB
  existing.add('/doc/dir-plot.png');
  assert.equal(invalidateAssets(['./sub/../dir-plot.pdf']), true);
  const figA2 = new FigureWidget('dir-plot', 'width=0.5\\textwidth', '/doc', ['./figs/'], 1, true);
  const figB2 = new FigureWidget('other-static.png', '', '/doc', [], 1, true);
  assert.equal(figA2.eq(figA), false);
  assert.equal(figB2.eq(figB), true);
  const elA2 = figA2.toDOM(view);
  await tick(); await tick();
  assert.equal(elA2.children[0].src, '/doc/dir-plot.png?v=1');
}));

test('in-flight pending invalidation, stale-promise guard, and detached DOM guard', () => withMocks(async () => {
  const loaders = [];
  globalThis.Image = class { set src(url) { this._url = url; loaders.push(this); } };
  const view = { measures: 0, requestMeasure() { this.measures++; } };

  const w1 = new FigureWidget('race-fig.png', '', '/doc', [], 0, true);
  const el1 = w1.toDOM(view);
  assert.equal(figureStats().pending, 1);
  assert.equal(invalidateAssets(['./a/../race-fig.png']), true);
  assert.equal(figureStats().pending, 0);

  const w2 = new FigureWidget('race-fig.png', '', '/doc', [], 1, true);
  const el2 = w2.toDOM(view);
  assert.equal(loaders[1]._url, '/doc/race-fig.png?v=1');

  // Stale load settles first — must not overwrite cache, pending, or DOM
  loaders[0].naturalWidth = 100; loaders[0].naturalHeight = 100; loaders[0].onload();
  await tick();
  assert.equal(el1.children.length, 0);
  assert.equal(view.measures, 0);
  assert.equal(figureStats().pending, 1);

  // Fresh load settles
  loaders[1].naturalWidth = 300; loaders[1].naturalHeight = 150; loaders[1].onload();
  await tick();
  assert.equal(figureStats().pending, 0);
  assert.equal(el2.children[0].src, '/doc/race-fig.png?v=1');
  assert.equal(view.measures, 1);

  // Detached element skips DOM mutation and requestMeasure
  const el3 = new FigureWidget('detached-fig.png', '', '/doc', [], 0, true).toDOM(view);
  el3.isConnected = false;
  loaders[2].naturalWidth = 100; loaders[2].naturalHeight = 100; loaders[2].onload();
  await tick();
  assert.equal(el3.children.length, 0);
  assert.equal(view.measures, 1);
}));

test('failed entry isolation and info.w === 0 guard', () => withMocks(async () => {
  let probes = 0;
  const okUrls = new Set(['/doc/unsized.svg']);
  globalThis.fetch = async () => ({ ok: false });
  globalThis.Image = class {
    set src(url) {
      probes++;
      queueMicrotask(() => {
        if (okUrls.has(url.split('?')[0])) { this.naturalWidth = 0; this.naturalHeight = 0; this.onload?.(); }
        else this.onerror?.();
      });
    }
  };
  const view = { measures: 0, requestMeasure() { this.measures++; } };
  const wA = new FigureWidget('missing-a.png', '', '/doc', [], 0, true);
  const wB = new FigureWidget('missing-b.png', '', '/doc', [], 0, true);
  const elSvg = new FigureWidget('unsized.svg', '', '/doc', [], 0, true).toDOM(view);
  wA.toDOM(view); wB.toDOM(view);
  await tick(); await tick();

  assert.equal(elSvg.children[0].style.width, undefined);
  assert.equal(elSvg.children[0].style.aspectRatio, undefined);
  assert.equal(invalidateAssets(['unrelated.png']), false);
  assert.equal(invalidateAssets(['./missing-a.png']), true);

  // missing-b stays failed without re-probing
  const before = probes;
  const wB2 = new FigureWidget('missing-b.png', '', '/doc', [], 1, true);
  assert.equal(wB2.eq(wB), true);
  assert.match(wB2.toDOM(view).innerHTML, /tv-missing/);
  assert.equal(probes, before);

  // missing-a retries and succeeds once created
  okUrls.add('/doc/missing-a.png');
  const elA2 = new FigureWidget('missing-a.png', '', '/doc', [], 1, true).toDOM(view);
  await tick();
  assert.equal(elA2.children[0].src, '/doc/missing-a.png?v=1');
}));

test('done cache enforces bounded LRU (max 64) with refresh on hit', () => withMocks(async () => {
  let probes = 0;
  globalThis.Image = class {
    set src(_) { probes++; queueMicrotask(() => { this.naturalWidth = 100; this.naturalHeight = 100; this.onload?.(); }); }
  };
  const view = { requestMeasure() {} };
  for (let i = 0; i < 64; i++) new FigureWidget(`lru-${i}.png`, '', '/doc', [], 0, true).toDOM(view);
  await tick();
  assert.equal(figureStats().rendered, 64);

  const beforeHit = probes;
  new FigureWidget('lru-0.png', '', '/doc', [], 0, true).toDOM(view);
  assert.equal(probes, beforeHit);

  new FigureWidget('lru-64.png', '', '/doc', [], 0, true).toDOM(view);
  await tick();
  assert.equal(figureStats().rendered, 64);

  const after64 = probes;
  new FigureWidget('lru-0.png', '', '/doc', [], 0, true).toDOM(view);
  assert.equal(probes, after64, 'lru-0 kept after hit refresh');
  const evictedBefore = new FigureWidget('lru-1.png', '', '/doc', [], 0, true);
  // Even after eviction from done, invalidateAssets still matches (case-insensitively) and bumps version
  assert.equal(invalidateAssets(['LRU-1.PNG']), true);
  const evictedAfter = new FigureWidget('lru-1.png', '', '/doc', [], 1, true);
  assert.equal(evictedAfter.eq(evictedBefore), false);
  evictedAfter.toDOM(view);
  assert.equal(probes, after64 + 1, 'lru-1 re-probes with bumped version');
  await tick();
}));

test('release-notes.awk handles fenced ## lines, trailing space, and parenthetical dates', () => {
  const script = path.join(root, 'scripts/release-notes.awk');
  const real = execFileSync('awk', ['-v', 'v=0.7.1', '-f', script, path.join(root, 'CHANGELOG.md')], { encoding: 'utf8' });
  assert.match(real, /Fixed inline git diff highlighting/);
  assert.doesNotMatch(real, /0\.7\.0/);

  const sample = [
    '## 0.9.0', '```md', '## 0.8.0', 'ignored', '```', '',
    '## 0.8.0 (2026-12-19)  ', '', '- Wrapped', '  item.', '',
    '```sh', '## comment in fence', '```', '', 'After fence.', '',
    '## 0.8.00', '- wrong', '## 0X8Y0', '- wrong dot', '## 0.7.9   ', '- trailing ws',
  ].join('\n');

  const out = execFileSync('awk', ['-v', 'v=0.8.0', '-f', script], { input: sample, encoding: 'utf8' });
  assert.match(out, /- Wrapped item\./);
  assert.match(out, /## comment in fence/);
  assert.match(out, /After fence\./);
  assert.doesNotMatch(out, /ignored|wrong/);
  assert.match(execFileSync('awk', ['-v', 'v=0.7.9', '-f', script], { input: sample, encoding: 'utf8' }), /- trailing ws/);
  assert.equal(execFileSync('awk', ['-v', 'v=9.9.9', '-f', script], { input: sample, encoding: 'utf8' }).trim(), '');
});

test('FigureWidget falls back to rootBaseUri and sub=true skips measuredHeights recording', () => withMocks(async () => {
  const seen = [];
  globalThis.fetch = async () => ({ ok: false });
  globalThis.Image = class {
    set src(url) {
      seen.push(url);
      queueMicrotask(() => {
        if (url === '/proj/fig.png') { this.naturalWidth = 600; this.naturalHeight = 300; this.onload?.(); }
        else this.onerror?.();
      });
    }
  };
  const measureCalls = [];
  const view = {
    requestMeasure(arg) {
      measureCalls.push(arg);
      if (arg && arg.read) arg.read();
    },
  };

  // Child .tex in /proj/sections falls back to rootBaseUri /proj when local path fails.
  const subW = new FigureWidget('fig.png', '', '/proj/sections', [], 0, true, '/proj', true);
  const el = subW.toDOM(view);
  el.offsetHeight = 123;
  await tick();
  await tick();
  assert.deepEqual(seen, ['/proj/sections/fig.png', '/proj/fig.png']);
  assert.equal(el.children[0].src, '/proj/fig.png');
  // sub=true must pass undefined to requestMeasure (never recording a subfigure's height into measuredHeights).
  assert.equal(measureCalls.length, 1);
  assert.equal(measureCalls[0], undefined);

  // A subsequent cached sub=true toDOM also avoids recording measuredHeights; non-sub block widget records normally.
  measureCalls.length = 0;
  subW.toDOM(view);
  assert.equal(measureCalls.length, 0);

  const blockW = new FigureWidget('fig.png', '', '/proj/sections', [], 0, true, '/proj', false);
  const bEl = blockW.toDOM(view);
  bEl.offsetHeight = 345;
  assert.equal(measureCalls.length, 1);
  assert.ok(measureCalls[0] && typeof measureCalls[0].read === 'function');
  measureCalls[0].read();
  assert.equal(blockW.estimatedHeight, 345);
}));
