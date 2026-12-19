// Loaded on demand (as an ES module) the first time a PDF figure needs rendering.
// The worker code is bundled in and run on the main thread, so no Worker/blob URLs
// are needed inside the webview sandbox.
import * as pdfjs from 'pdfjs-dist/build/pdf.mjs';
import * as pdfWorker from 'pdfjs-dist/build/pdf.worker.mjs';

globalThis.pdfjsWorker = pdfWorker;

const MAX_DIM = 4096, MAX_PIXELS = 16_000_000;

export async function renderPdf(data, targetWidthPx, opts = {}) {
  const task = pdfjs.getDocument({
    data,
    standardFontDataUrl: opts.fonts,
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: false,
    verbosity: 0,
  });
  let page, canvas;
  try {
    const doc = await task.promise;
    page = await doc.getPage(1);
    const vp1 = page.getViewport({ scale: 1 });
    if (!(vp1.width > 0 && vp1.height > 0 && Number.isFinite(vp1.width) && Number.isFinite(vp1.height))) {
      throw new Error('Invalid PDF page dimensions');
    }
    const scale = Math.min(
      Math.max(1, Math.min(5, targetWidthPx / vp1.width)),
      MAX_DIM / vp1.width, MAX_DIM / vp1.height,
      Math.sqrt(MAX_PIXELS / (vp1.width * vp1.height)),
    );
    const vp = page.getViewport({ scale });
    canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.min(MAX_DIM, Math.ceil(vp.width)));
    canvas.height = Math.max(1, Math.min(MAX_DIM, Math.ceil(vp.height)));
    const g = canvas.getContext('2d');
    if (!g) throw new Error('2D canvas unavailable');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: g, viewport: vp }).promise;
    return { url: canvas.toDataURL('image/png'), w: vp1.width, h: vp1.height };
  } finally {
    try { page?.cleanup(); } catch {}
    if (canvas) canvas.width = canvas.height = 0;
    try { await task.destroy(); } catch {}
  }
}
