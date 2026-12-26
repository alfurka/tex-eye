// \includegraphics widgets. Raster/SVG files load directly; PDFs are rasterized once with
// pdf.js (loaded lazily) and cached as PNG data URLs.
import { WidgetType } from '@codemirror/view';
import { esc } from './render.js';

const pending = new Map();
const done = new Map();
const failed = new Map();
const versions = new Map();
const knownCands = new Map();
const measuredHeights = new Map();
const measuredOwners = new Map();
const RASTER = /\.(png|jpe?g|gif|svg|webp|bmp)$/i;
const TEXTWIDTH_PT = 468;
const MAX_DONE = 64;
const MAX_KNOWN = 512;
const MAX_MEASURED = 128;

function recordMeasured(key, cacheKey, h) {
  if (measuredHeights.size >= MAX_MEASURED && !measuredHeights.has(key)) {
    const oldest = measuredHeights.keys().next().value;
    measuredHeights.delete(oldest);
    measuredOwners.delete(oldest);
  }
  measuredHeights.delete(key);
  measuredHeights.set(key, h);
  measuredOwners.set(key, cacheKey);
}

let pdfP = null;
function pdfModule() {
  return pdfP ||= import(window.__TV__.pdfModule).catch((e) => { pdfP = null; throw e; });
}

export function normPath(p) {
  const s = String(p || '').replace(/\\/g, '/'), abs = s.startsWith('/'), out = [];
  for (const part of s.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' && out.length && out[out.length - 1] !== '..') out.pop();
    else if (part !== '..' || !abs) out.push(part);
  }
  return (abs ? '/' : '') + out.join('/');
}

export function candidates(path, dirs = []) {
  const exts = /\.(pdf|png|jpe?g|gif|svg|webp|bmp|eps)$/i.test(path) ? [''] : ['.pdf', '.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp', '.bmp'];
  const out = [];
  for (const d of ['', ...(dirs || [])]) for (const e of exts) {
    const c = normPath(d + path + e);
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

export function assetUrl(base, c, gen) {
  const [, prefix = '', q = '', hash = ''] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/.exec(base || '') || [];
  const rel = normPath(c).split('/').map(encodeURIComponent).join('/');
  const joined = prefix ? prefix.replace(/\/+$/, '') + '/' + rel.replace(/^\/+/, '') : rel;
  const qs = [q, gen ? 'v=' + gen : ''].filter(Boolean).join('&');
  return joined + (qs ? '?' + qs : '') + hash;
}

function probeImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ url, w: img.naturalWidth * 0.75, h: img.naturalHeight * 0.75 });
    img.onerror = () => reject(new Error('not found'));
    img.src = url;
  });
}

async function load(base, cands, gen, rootBase) {
  const bases = rootBase && rootBase !== base ? [base, rootBase] : [base];
  let last = new Error('file not found');
  for (const b of bases) {
    for (const c of cands) {
      const url = assetUrl(b, c, gen);
      try {
        if (RASTER.test(c)) return Object.assign(await probeImage(url), { file: c });
        if (/\.pdf$/i.test(c)) {
          const res = await fetch(url);
          if (!res.ok) { last = new Error('file not found'); continue; }
          const data = new Uint8Array(await res.arrayBuffer());
          const mod = await pdfModule();
          return Object.assign(await mod.renderPdf(data, 1700, { fonts: window.__TV__.standardFonts }), { file: c });
        }
        last = new Error('unsupported format');
      } catch (e) { last = e; }
    }
  }
  throw last;
}

export function widthFromOpt(opt) {
  const s = String(opt || '');
  let m = /(?<![a-zA-Z])width\s*=\s*(\d+(?:\.\d*)?|\.\d+)?\s*\\(textwidth|linewidth|columnwidth|hsize)\b/.exec(s);
  if (m) { const v = m[1] == null ? 1 : parseFloat(m[1]); if (Number.isFinite(v) && v > 0) return { frac: v }; }
  m = /(?<![a-zA-Z])width\s*=\s*(\d+(?:\.\d*)?|\.\d+)\s*(cm|in|pt|mm)\b/.exec(s);
  if (m) { const v = parseFloat(m[1]); if (Number.isFinite(v) && v > 0) return { frac: Math.min(1, v * { cm: 28.45, in: 72.27, pt: 1, mm: 2.845 }[m[2]] / TEXTWIDTH_PT) }; }
  m = /(?<![a-zA-Z])scale\s*=\s*(\d+(?:\.\d*)?|\.\d+)(?![\d.])/.exec(s);
  if (m) { const v = parseFloat(m[1]); if (Number.isFinite(v) && v > 0) return { scale: v }; }
  return {};
}

export function estimateFigureHeight(info, opt, colWidth = 736) {
  if (!info) return 60;
  if (!(info.w > 0 && info.h > 0)) return 360;
  const w = widthFromOpt(opt);
  const frac = w.frac != null ? w.frac : Math.min(1, (info.w * (w.scale || 1)) / TEXTWIDTH_PT);
  const est = Math.round(colWidth * frac * (info.h / info.w)) + 16;
  return Math.max(40, Math.min(1200, est));
}

export class FigureWidget extends WidgetType {
  constructor(path, opt, base, dirs, gen, block, rootBase = '', sub = false) {
    super();
    this.path = path; this.opt = opt || ''; this.base = base || ''; this.dirs = dirs || [];
    this.rootBase = rootBase && rootBase !== this.base ? rootBase : '';
    this.gen = gen; this.block = block; this.sub = !!sub;
    this.cacheKey = [this.base, this.rootBase, path, ...this.dirs].join('\0');
    this.ver = versions.get(this.cacheKey) || 0;
    this.key = [path, this.opt, this.base, this.rootBase, ...this.dirs, this.ver, block ? 1 : 0, this.sub ? 1 : 0].join('\0');
  }
  eq(o) { return o instanceof FigureWidget && o.key === this.key; }
  toDOM(view) {
    const el = document.createElement(this.block ? 'div' : 'span');
    el.className = 'tv-figure';
    const w = widthFromOpt(this.opt), k = this.cacheKey;
    const measureHeight = () => {
      if (!this.block || this.sub || !el.isConnected || (versions.get(k) || 0) !== this.ver) return;
      const h = Math.round(el.offsetHeight);
      if (h > 0) recordMeasured(this.key, k, h);
    };
    const show = (info) => {
      const img = document.createElement('img');
      img.src = info.url; img.alt = this.path;
      const frac = w.frac != null ? w.frac : (info.w > 0 ? Math.min(1, (info.w * (w.scale || 1)) / TEXTWIDTH_PT) : null);
      if (frac != null) img.style.width = Math.round(frac * 1000) / 10 + '%';
      if (info.w > 0 && info.h > 0) img.style.aspectRatio = `${info.w} / ${info.h}`;
      el.replaceChildren(img);
    };
    const touchKnown = (cands) => {
      const low = knownCands.get(k) || cands.map((c) => c.toLowerCase());
      if (knownCands.size >= MAX_KNOWN && !knownCands.has(k)) knownCands.delete(knownCands.keys().next().value);
      knownCands.delete(k); knownCands.set(k, low);
    };
    const info = done.get(k);
    if (info) {
      done.delete(k); done.set(k, info);
      if (knownCands.has(k)) touchKnown();
      show(info);
      if (this.block && !this.sub && view && view.requestMeasure) view.requestMeasure({ key: 'tv-fig:' + this.key, read: measureHeight });
      return el;
    }
    const fail = failed.get(k);
    if (fail) { el.innerHTML = `<span class="tv-figure-ph tv-missing">${esc(this.path)} — ${esc(fail)}</span>`; return el; }
    el.innerHTML = `<span class="tv-figure-ph">${esc(this.path)}</span>`;
    let entry = pending.get(k);
    if (!entry) {
      const ver = versions.get(k) || 0, cands = candidates(this.path, this.dirs);
      touchKnown(cands);
      entry = { ver, p: null };
      pending.set(k, entry);
      entry.p = load(this.base, cands, ver, this.rootBase).then((res) => {
        if (pending.get(k) === entry && (versions.get(k) || 0) === ver) {
          if (done.size >= MAX_DONE && !done.has(k)) done.delete(done.keys().next().value);
          done.delete(k); done.set(k, res); failed.delete(k);
        }
        return res;
      }, (err) => {
        if (pending.get(k) === entry && (versions.get(k) || 0) === ver) {
          if (failed.size >= 128 && !failed.has(k)) failed.delete(failed.keys().next().value);
          failed.set(k, err && err.message || String(err));
        }
        throw err;
      }).finally(() => { if (pending.get(k) === entry) pending.delete(k); });
    }
    entry.p.then((res) => {
      if ((versions.get(k) || 0) !== entry.ver || !el.isConnected) return;
      show(res);
      view.requestMeasure(this.block && !this.sub ? { key: 'tv-fig:' + this.key, read: measureHeight } : undefined);
    }, (err) => {
      if ((versions.get(k) || 0) !== entry.ver || !el.isConnected) return;
      el.innerHTML = `<span class="tv-figure-ph tv-missing">${esc(this.path)} — ${esc(err && err.message || err)}</span>`;
      view.requestMeasure();
    });
    return el;
  }
  get estimatedHeight() {
    if (!this.block) return -1;
    if (measuredHeights.has(this.key)) return measuredHeights.get(this.key);
    return estimateFigureHeight(done.get(this.cacheKey), this.opt);
  }
  ignoreEvent() { return false; }
}

/** Files changed on disk (paths relative to the document). Returns true if any figure must reload. */
export function invalidateAssets(paths) {
  const changed = new Set((paths || []).map((p) => normPath(p).toLowerCase()).filter(Boolean));
  if (!changed.size) return false;
  const keys = new Set();
  for (const [k, cands] of knownCands) if (cands.some((c) => changed.has(c))) keys.add(k);
  for (const k of keys) { done.delete(k); pending.delete(k); failed.delete(k); versions.set(k, (versions.get(k) || 0) + 1); }
  if (keys.size) {
    for (const [mk, ck] of measuredOwners) {
      if (keys.has(ck)) { measuredHeights.delete(mk); measuredOwners.delete(mk); }
    }
  }
  return keys.size > 0;
}

export function clearFigureHeights() {
  measuredHeights.clear();
  measuredOwners.clear();
}

export function figureStats() {
  return { rendered: done.size, pending: pending.size };
}
