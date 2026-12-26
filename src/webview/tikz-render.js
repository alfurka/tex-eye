// Loaded on first use. Serialize jobs because the TeX worker has one virtual filesystem.
import { spawn } from 'threads';

let session;
let queue = Promise.resolve();
const fonts = new Map();
const assets = new Map();
let generation = 0;

const transient = (msg) => Object.assign(Error(msg), { transient: true });
const revoke = (c) => { if (!c?.url) return; try { URL.revokeObjectURL(c.url); } catch {} c.url = null; };

// VS Code's resource service is attached to the webview document. Read worker
// assets through that document, restricted to named files in the bundled runtime.
function workerFetch() {
  self.fetch = url => new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) => {
      channel.port1.close();
      if (data instanceof ArrayBuffer) resolve(new Response(data));
      else reject(Error('Unavailable TikZ resource'));
    };
    self.postMessage({ tikzAsset: String(url) }, [channel.port2]);
  });
}

async function start(current, root) {
  try {
    const response = await fetch(root + '/run-tex.js', { signal: current.abort.signal });
    if (!response.ok) throw transient('Missing TikZ worker');
    const bundle = await response.blob();
    current.abort.signal.throwIfAborted();
    const guard = '(' + workerFetch.toString() + ')();\n';
    current.url = URL.createObjectURL(new Blob([guard, bundle], { type: 'text/javascript' }));
    try { current.worker = new Worker(current.url); }
    catch (error) { revoke(current); throw error; }
    current.worker.addEventListener('error', (event) => {
      event?.preventDefault?.();
      const err = transient('TikZ worker error' + (event?.message ? ': ' + event.message : ''));
      current.workerError = err;
      if (current.onError) current.onError(err);
      else release(current);
    });
    current.worker.addEventListener('message', async ({ data, ports }) => {
      if (typeof data === 'string' && data.startsWith('!')) current.texError ||= data;
      if (!ports?.[0] || typeof data?.tikzAsset !== 'string') return;
      const file = data.tikzAsset.slice(root.length + 1);
      try {
        if (!data.tikzAsset.startsWith(root + '/') || !/^(?:core[.]dump[.]gz|tex[.]wasm[.]gz|tex_files\/[a-zA-Z0-9_.+-]+[.]gz)$/.test(file)) throw Error();
        let bytes = assets.get(file);
        if (!bytes) {
          const asset = await fetch(data.tikzAsset, { signal: current.abort.signal });
          if (!asset.ok) throw Error();
          bytes = await asset.arrayBuffer();
          if (file.startsWith('tex_files/') && !current.abort.signal.aborted) assets.set(file, bytes);
        }
        const copy = file.startsWith('tex_files/') ? bytes.slice(0) : bytes;
        ports[0].postMessage(copy, [copy]);
      } catch { try { ports[0].postMessage(null); } catch {} }
      finally { try { ports[0].close(); } catch {} }
    });
    const api = await spawn(current.worker, { timeout: 20000 }).finally(() => revoke(current));
    await api.load(root);
    return api;
  } catch (error) {
    revoke(current);
    throw error && typeof error === 'object' ? Object.assign(error, { transient: true }) : transient(String(error));
  }
}

async function fontData(root, name, signal, active) {
  if (active !== generation || signal?.aborted) throw transient('TikZ preview disabled');
  if (!fonts.has(name)) {
    const p = fetch(root + '/fonts/' + name + '.woff2', { signal }).then(async response => {
      if (active !== generation || signal?.aborted) throw transient('TikZ preview disabled');
      if (response.status === 404) return null;
      if (!response.ok) throw transient('Missing font ' + name);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (active !== generation || signal?.aborted) throw transient('TikZ preview disabled');
      return 'data:font/woff2;base64,' + btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
    }).catch(error => {
      if (fonts.get(name) === p) fonts.delete(name);
      if (error && typeof error === 'object') error.transient = true;
      throw error;
    });
    if (active === generation && !signal?.aborted) fonts.set(name, p);
    return p;
  }
  return fonts.get(name);
}

async function imageData(svgText, root, signal, active) {
  if (typeof svgText !== 'string') throw Error('Invalid TikZ image');
  const svg = new DOMParser().parseFromString(svgText, 'image/svg+xml').documentElement;
  if (!svg || svg.localName !== 'svg' || svg.querySelector('parsererror')) throw Error('Invalid TikZ image');
  // An SVG loaded as <img> has no ambient page fonts. Embed only the faces this picture uses.
  const names = new Set(Array.from(svg.querySelectorAll('[font-family]'), el => el.getAttribute('font-family')));
  const rules = (await Promise.all([...names].filter(name => /^[a-z0-9]+$/i.test(name)).map(async name => {
    const data = await fontData(root, name, signal, active);
    return data ? '@font-face{font-family:' + name + ';src:url(' + data + ')}' : null;
  }))).filter(Boolean);
  if (rules.length) {
    const style = svg.ownerDocument.createElementNS(svg.namespaceURI, 'style');
    style.textContent = rules.join('\n');
    svg.prepend(style);
  }
  const px = (s) => {
    const m = /^([\d.]+)\s*(pt|px)?$/i.exec((s || '').trim());
    if (!m) return 0;
    const v = parseFloat(m[1]);
    return Number.isFinite(v) ? v * (m[2] && m[2].toLowerCase() === 'pt' ? 96 / 72 : 1) : 0;
  };
  const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const w = px(svg.getAttribute('width')) || (vb.length === 4 && vb[2] > 0 ? vb[2] : 0);
  const h = px(svg.getAttribute('height')) || (vb.length === 4 && vb[3] > 0 ? vb[3] : 0);
  return { url: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg)), w, h };
}

// This TeX format accepts 7-bit input. Translate Nordic text only in the rendering copy.
const nordic = { 'ø': '{\\o}', 'Ø': '{\\O}', 'æ': '{\\ae}', 'Æ': '{\\AE}', 'å': '{\\aa}', 'Å': '{\\AA}' };
const texText = value => value.replace(/[øØæÆåÅ]/g, c => nordic[c]);

// What the engine's format gets wrong, put right before the document's own setup:
// - `~` expands to \ifincsname, a primitive this e-TeX lacks, so every tie was an undefined control sequence;
// - \$ and a few text symbols default to the TS1 fonts, which are not there: TeX stops to ask for a font and the
//   picture hangs until the timeout. Take them from the fonts that are (the dollar upright: the italic one is a pound).
// The document's setup is read with @ a letter: a package of the project's own is part of it.
const PRELUDE = String.raw`\makeatletter\def~{\nobreakspace{}}`
  + String.raw`\DeclareTextCommandDefault{\textdollar}{{\upshape\char36\relax}}`
  + [['bullet', '\\bullet'], ['section', '\\mathsection'], ['dagger', '\\dagger'], ['daggerdbl', '\\ddagger'], ['paragraph', '\\mathparagraph'],
    ['periodcentered', '\\cdot'], ['degree', '{}^{\\circ}']].map(([name, math]) => `\\DeclareTextCommandDefault{\\text${name}}{\\ensuremath{${math}}}`).join('') + '\n';
const preamble = setup => PRELUDE + texText(setup) + '\n\\makeatother';

function release(current) {
  if (!current) return;
  current.abort.abort();
  revoke(current);
  current.worker?.terminate();
  if (session === current) session = null;
}

export function stop() {
  generation++;
  release(session);
  fonts.clear();
  assets.clear();
}

function race(current, ms, msg, fn, isTransient = true) {
  if (current.workerError) return Promise.reject(current.workerError);
  if (current.abort.signal.aborted) return Promise.reject(transient('TikZ preview disabled'));
  let timer, cancel;
  const guard = new Promise((_, reject) => {
    cancel = () => reject(transient('TikZ preview disabled'));
    current.abort.signal.addEventListener('abort', cancel, { once: true });
    current.onError = reject;
    timer = setTimeout(() => reject(isTransient ? transient(msg) : Error(msg)), ms);
  });
  return Promise.race([Promise.resolve().then(fn), guard]).finally(() => {
    clearTimeout(timer);
    current.abort.signal.removeEventListener('abort', cancel);
    current.onError = null;
  });
}

async function renderOne(source, setup, root, active) {
  const current = session ||= { abort: new AbortController() };
  let svg;
  try {
    const api = await race(current, 20000, 'TikZ engine timed out', () => current.ready ||= start(current, root));
    svg = await race(current, 12000, 'TikZ timed out', async () => {
      current.texError = false;
      const out = await api.texify(texText(source), { addToPreamble: preamble(setup), showConsole: 'true' })
        .catch(error => { throw current.texError ? Error(current.texError) : error; });
      if (current.texError) throw Error(current.texError);
      return out;
    }, false);
  } catch (error) {
    release(current);
    throw error;
  }
  return await race(current, 12000, 'TikZ timed out', () => imageData(svg, root, current.abort.signal, active))
    .catch((err) => { if (current.workerError) release(current); throw err; });
}

export function render(source, setup, root) {
  const active = generation;
  const next = queue.then(() => active === generation ? renderOne(source, setup, root, active) : null);
  queue = next.catch(() => {});
  return next;
}
