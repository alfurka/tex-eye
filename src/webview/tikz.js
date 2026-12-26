// Leave the normal editable source on screen until a visible picture finishes rendering.
import { WidgetType } from '@codemirror/view';
import { StateEffect } from '@codemirror/state';

export const tikzRefresh = StateEffect.define();
const cache = new Map();
const pending = new Map();
let runtime;
export let tikzError = null;
let generation = 0;

export function disableTikz() {
  generation++;
  cache.clear();
  pending.clear();
  tikzError = null;
  runtime?.then(module => module.stop()).catch(() => {});
}

export class TikzWidget extends WidgetType {
  constructor(source, setup, block) {
    super();
    this.source = source;
    this.setup = setup;
    this.block = block;
    this.key = JSON.stringify([setup, source]);
    this.image = cache.get(this.key);
    if (cache.has(this.key)) { cache.delete(this.key); cache.set(this.key, this.image); }
  }

  eq(other) { return this.key === other.key && this.image === other.image && this.block === other.block; }
  get ready() { return !!this.image; }
  get failed() { return this.image === null; }
  get estimatedHeight() {
    if (!this.block || !this.image || typeof this.image !== 'object' || !(this.image.h > 0)) return -1;
    const scale = this.image.w > 700 ? 700 / this.image.w : 1;
    return Math.max(24, Math.min(1200, Math.round(this.image.h * scale) + 14));
  }

  toDOM(view) {
    if (this.ready) {
      const image = document.createElement('img');
      image.className = 'tv-tikz';
      image.alt = 'TikZ diagram (click to edit source)';
      image.src = typeof this.image === 'string' ? this.image : this.image.url;
      // A picture on lines of its own stands in the middle of the column, as a figure does.
      const dom = this.block ? document.createElement('div') : image;
      if (this.block) { dom.className = 'tv-tikz-block'; dom.append(image); }
      image.addEventListener('mousedown', event => {
        if (event.button !== 0) return;
        event.preventDefault();
        // into the source, past any indentation the widget stands for
        const from = view.posAtDOM(dom), at = view.state.doc.sliceString(from, from + 200).indexOf('\\begin{tikzpicture}');
        const anchor = Math.min(from + Math.max(at, 0) + 1, view.state.doc.length);
        view.dispatch({ selection: { anchor } });
        view.focus();
      });
      image.onload = () => view.requestMeasure();
      image.onerror = () => {
        if (cache.get(this.key) !== this.image) return;
        cache.set(this.key, null);
        if (dom.isConnected) view.dispatch({ effects: tikzRefresh.of(null) });
      };
      return dom;
    }
    const marker = document.createElement('span');
    marker.className = 'tv-tikz-marker';
    // Draw a picture as it comes near the screen, not only once it is on it: the source is then replaced before it is
    // read, and the page does not jump under the reader. The scroller is named as the root because a margin around the
    // implicit one is ignored inside a webview's frame.
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      this.render(view, marker);
    }, { root: view.scrollDOM, rootMargin: '60% 0px' });
    marker.observer = observer;
    observer.observe(marker);
    return marker;
  }

  async render(view, marker) {
    if (cache.has(this.key)) { if (marker.isConnected) view.dispatch({ effects: tikzRefresh.of(null) }); return; }
    const active = generation;
    const retried = !!this.retried;
    let task = pending.get(this.key);
    let result = null, error = null;
    try {
      if (!task) {
        const boot = globalThis.window?.__TV__;
        if (!boot?.tikzModule || !boot?.tikzRoot) throw Error('TikZ preview unavailable');
        runtime ||= import(boot.tikzModule).catch(e => { runtime = null; if (e && typeof e === 'object') e.transient = true; throw e; });
        task = runtime.then(module => active === generation ? module.render(this.source, this.setup, boot.tikzRoot) : null);
        pending.set(this.key, task);
      }
      result = await task;
    } catch (e) { error = e || Error('TikZ render failed'); }
    if (generation !== active) return;
    const transient = !!(error && (error.transient || error.name === 'AbortError'));
    const retry = transient && !retried;
    let cached = false;
    if (pending.get(this.key) === task) {            // the first of the picture's two markers to hear of it
      pending.delete(this.key);
      if (error) { tikzError = String(error); console.debug('TikZ preview:', tikzError); }
      else if (result) tikzError = null;
      if (!retry && (result || error)) {
        if (cache.size >= 32 && !cache.has(this.key)) cache.delete(cache.keys().next().value);
        cache.delete(this.key);
        cache.set(this.key, result);
        cached = true;
      }
    }
    if (!retry && (cached || marker.isConnected)) {
      if (!view.dom || view.dom.isConnected) view.dispatch({ effects: tikzRefresh.of(null) });
    } else if (retry && !this.retried && marker.isConnected) {
      this.retried = true;
      setTimeout(() => { if (generation === active && marker.isConnected) this.render(view, marker); }, 1000);
    }
  }

  destroy(dom) { dom.observer?.disconnect(); }
}
