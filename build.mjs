import { build } from 'esbuild';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const req = createRequire(import.meta.url);
function pkgDir(fromReq, name) {
  try { return path.dirname(fromReq.resolve(`${name}/package.json`)); } catch {}
  for (let dir = path.dirname(fromReq.resolve(name)); ; dir = path.dirname(dir)) {
    const pkg = path.join(dir, 'package.json');
    if (fs.existsSync(pkg) && JSON.parse(fs.readFileSync(pkg, 'utf8')).name === name) return dir;
    if (dir === path.dirname(dir)) throw new Error(`Package root not found: ${name}`);
  }
}

const media = path.join(root, 'media');
fs.rmSync(media, { recursive: true, force: true });
fs.mkdirSync(path.join(media, 'fonts'), { recursive: true });

await build({
  entryPoints: [path.join(root, 'src/webview/main.js')],
  outfile: path.join(media, 'main.js'),
  bundle: true, format: 'iife', minify: true, target: 'es2022', logLevel: 'warning',
});
await build({
  entryPoints: [path.join(root, 'src/webview/pdf.js')],
  outfile: path.join(media, 'pdf.mjs'),
  bundle: true, format: 'esm', minify: true, target: 'es2022', logLevel: 'error',
});

await build({
  entryPoints: [path.join(root, 'src/webview/tikz-render.js')],
  outfile: path.join(media, 'tikz-render.mjs'),
  bundle: true, format: 'esm', minify: true, target: 'es2022',
});
const tikzDir = pkgDir(req, '@drgrice1/tikzjax');
const tikzDist = path.join(tikzDir, 'dist');
const tikzOut = path.join(media, 'tikz');
for (const file of ['core.dump.gz', 'tex.wasm.gz', 'tex_files', 'fonts']) {
  fs.cpSync(path.join(tikzDist, file), path.join(tikzOut, file), { recursive: true });
}
const runTex = fs.readFileSync(path.join(tikzDist, 'run-tex.js'), 'utf8')
  .replace(/(?:\r?\n)?\/\/# sourceMappingURL=run-tex\.js\.map\s*$/, '\n');
fs.writeFileSync(path.join(tikzOut, 'run-tex.js'), runTex);

const threadsDir = pkgDir(req, 'threads');
const threadsReq = createRequire(path.join(threadsDir, 'package.json'));
const tikzReq = createRequire(path.join(tikzDir, 'package.json'));
const licenseDir = path.join(tikzOut, 'licenses');
fs.cpSync(path.join(root, 'docs/tikz-licenses'), licenseDir, { recursive: true });
for (const [name, dir] of [
  ['threads', threadsDir],
  ['observable-fns', pkgDir(threadsReq, 'observable-fns')],
  ['pako', pkgDir(tikzReq, 'pako')],
]) {
  fs.copyFileSync(path.join(dir, 'LICENSE'), path.join(licenseDir, name + '.txt'));
}

const katexDist = path.join(root, 'node_modules/katex/dist');
fs.copyFileSync(path.join(katexDist, 'katex.min.css'), path.join(media, 'katex.min.css'));
for (const f of fs.readdirSync(path.join(katexDist, 'fonts'))) {
  if (f.endsWith('.woff2')) fs.copyFileSync(path.join(katexDist, 'fonts', f), path.join(media, 'fonts', f));
}
fs.copyFileSync(path.join(root, 'src/webview/app.css'), path.join(media, 'app.css'));
fs.cpSync(path.join(root, 'node_modules/pdfjs-dist/standard_fonts'), path.join(media, 'standard_fonts'), { recursive: true });

const size = (f) => (fs.statSync(path.join(media, f)).size / 1024).toFixed(0) + ' KB';
console.log(`built media/main.js ${size('main.js')}, media/pdf.mjs ${size('pdf.mjs')}`);
