// Project files around a .tex document: labels from .aux, bibliography entries, the root
// file's preamble, and the tables it \input's. No VS Code dependency, so the test harness
// reads a project exactly the way the extension does.
const path = require('path');
const fs = require('fs');
const build = require('./build');

const fsp = fs.promises;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const pathKey = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const auxCache = new Map(), bibCache = new Map();

async function readSmall(file, limit = 4 * 1024 * 1024) {
  try {
    const st = await fsp.stat(file);
    if (!st.isFile() || st.size > limit) return null;
    const t = await fsp.readFile(file, 'utf8');
    return t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t;        // no byte-order mark: offsets must match the editor's
  } catch (e) { return null; }
}

async function readParsed(cache, file, limit, parse, overlay) {
  const ov = overlay(file);
  if (ov != null) { const d = Object.create(null); parse(ov, d); return d; }
  const key = pathKey(file);
  try {
    const now = Date.now();
    const st = await fsp.stat(file);
    if (!st.isFile() || st.size > limit) { cache.delete(key); return null; }
    const hit = cache.get(key);
    if (hit && hit.m === st.mtimeMs && hit.c === st.ctimeMs && hit.s === st.size && hit.i === st.ino) return hit.d;
    const t = await fsp.readFile(file, 'utf8');
    const d = Object.create(null);
    parse(t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t, d);
    if (now - st.mtimeMs >= 1500) {
      if (cache.size >= 200) cache.delete(cache.keys().next().value);
      cache.set(key, { m: st.mtimeMs, c: st.ctimeMs, s: st.size, i: st.ino, d });
    } else cache.delete(key);
    return d;
  } catch (e) { cache.delete(key); return null; }
}

/** Slice the {...} group starting at s[i] -> [content, afterIndex] or null. */
function braced(s, i) {
  if (s[i] !== '{') return null;
  for (let j = i, d = 0; j < s.length; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === '{') d++;
    else if (s[j] === '}' && --d === 0) return [s.slice(i + 1, j), j + 1];
  }
  return null;
}

function parseAux(text, out) {
  for (let pos = 0, idx; (idx = text.indexOf('\\newlabel', pos)) >= 0;) {
    let i = idx + 9;
    if (/[a-zA-Z@]/.test(text[i] || '')) { pos = i; continue; }
    while (/\s/.test(text[i] || '')) i++;
    const lbl = braced(text, i);
    if (!lbl) { pos = i; continue; }
    i = lbl[1];
    while (/\s/.test(text[i] || '')) i++;
    const outer = braced(text, i);
    if (!outer) { pos = i; continue; }
    pos = outer[1];
    if (!lbl[0] || lbl[0] === '__proto__' || lbl[0].endsWith('@cref')) continue;
    const inner = braced(outer[0].trimStart(), 0);
    if (inner) out[lbl[0]] = inner[0]
      .replace(/\\nobreakspace(?:\s*\{\}|\s+|(?![a-zA-Z@]))|\\ /g, ' ')
      .replace(/\\[a-zA-Z@]+\*?\s*/g, '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
  }
}

function splitTop(s, sep) {
  const parts = [];
  for (let i = 0, d = 0, start = 0; i <= s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') d++; else if (c === '}' && d > 0) d--;
    else if (i === s.length || (d === 0 && c === sep)) { parts.push(s.slice(start, i)); start = i + 1; }
  }
  return parts;
}

function splitName(n) {
  n = n.trim();
  const b = braced(n, 0);
  if (b && b[1] === n.length) return { last: b[0].trim(), first: '' };
  const commas = splitTop(n, ',');
  if (commas.length > 1) { const p = commas.map((x) => x.trim()); return { last: p[0], first: p[p.length - 1] }; }
  const parts = splitTop(n, ' ').filter(Boolean);
  let i = parts.length - 1;
  while (i > 0 && /^[a-z]/.test(parts[i - 1])) i--;
  return { last: parts.slice(i).join(' '), first: parts.slice(0, i).join(' ') };
}

function authorNames(a) {
  if (!a) return [];
  const s = a.replace(/\s+/g, ' ');
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') depth++;
    else if (c === '}' && depth > 0) depth--;
    else if (depth === 0 && /^ and /i.test(s.slice(i, i + 5))) {
      parts.push(s.slice(start, i));
      start = i + 5;
      i += 4;
    }
  }
  parts.push(s.slice(start));
  return parts.map(splitName).filter((n) => n.last);
}

function formatAuthors(a) {
  const names = authorNames(a).map((n) => n.last);
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return names[0] + ' and ' + names[1];
  return names[0] + ' et al.';
}

const BIB_HEAD = /@([A-Za-z0-9_]+)\s*([{(])/y;

function skipBalanced(s, i, close, quotes) {
  let bd = close === '}' ? 1 : 0, pd = close === ')' ? 1 : 0, q = false;
  for (; i < s.length && (bd > 0 || pd > 0); i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (quotes && c === '"' && bd === (close === '}' ? 1 : 0) && pd === (close === ')' ? 1 : 0)) q = !q;
    else if (c === '{') bd++;
    else if (c === '}' && bd > 0 && (bd > 1 || !q || close !== '}')) bd--;
    else if (close === ')' && bd === 0 && !q) {
      if (c === '(') pd++;
      else if (c === ')') pd--;
    }
  }
  return i;
}

function bibVal(s, i, strings) {
  const atom = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] === '{') {
      const b = braced(s, i);
      if (b) { i = b[1]; return b[0]; }
      const rest = s.slice(i + 1); i = s.length; return rest;
    }
    if (s[i] === '"') {
      const start = ++i;
      for (let d = 0; i < s.length; i++) {
        if (s[i] === '\\') i++;
        else if (s[i] === '{') d++;
        else if (s[i] === '}' && d > 0) d--;
        else if (s[i] === '"' && d === 0) return s.slice(start, i++);
      }
      return s.slice(start);
    }
    const start = i;
    while (i < s.length && !/[\s,#}"'()={}%]/.test(s[i])) i++;
    if (i === start) return null;
    const tok = s.slice(start, i), low = tok.toLowerCase();
    return strings && has(strings, low) ? strings[low] : tok;
  };
  let val = atom();
  if (val === null) return ['', i];
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] !== '#') break;
    i++;
    const p = atom();
    if (p !== null) val += p;
  }
  return [val, i];
}

function bibFields(s, i, close, strings) {
  const fields = Object.create(null);
  const skip = (comma) => {
    while (i < s.length) {
      if (/\s/.test(s[i]) || (comma && s[i] === ',')) { i++; continue; }
      if (s[i] === '%') { const nl = s.indexOf('\n', i); i = nl < 0 ? s.length : nl + 1; continue; }
      break;
    }
  };
  while (i < s.length) {
    skip(true);
    if (i >= s.length || (close && s[i] === close)) { if (close && s[i] === close) i++; break; }
    const ns = i;
    while (i < s.length && !/[\s=,}%"{}()]/.test(s[i])) i++;
    const name = s.slice(ns, i).toLowerCase();
    skip(false);
    if (i >= s.length || (close && s[i] === close)) { if (close && s[i] === close) i++; break; }
    if (s[i] !== '=') {
      if (i === ns) i++;
      while (i < s.length && s[i] !== ',' && (!close || s[i] !== close)) i = s[i] === '{' ? skipBalanced(s, i + 1, '}', false) : i + 1;
      continue;
    }
    const [val, next] = bibVal(s, i + 1, strings);
    i = next;
    if (name && !has(fields, name)) fields[name] = val;
  }
  return [fields, i];
}

/** One bibliography entry as a line of LaTeX text, author-year style. */
function formatReference(type, body, author, year) {
  const map = typeof body === 'string' ? bibFields(body, 0, '}', null)[0] : (body || {});
  const f = (name) => (has(map, name) && map[name] ? map[name].replace(/\s+/g, ' ').trim() : '');
  const names = authorNames(author).map((n, i) => (i === 0 ? (n.first ? `${n.last}, ${n.first}` : n.last) : (n.first ? `${n.first} ${n.last}` : n.last)));
  let who = names.length <= 1 ? names.join('') : names.length === 2 ? `${names[0]}, and ${names[1]}`
    : names.slice(0, -1).join(', ') + ', and ' + names[names.length - 1];
  if (who === '' && f('title')) who = '';
  const dot = (s) => (s && !/[.?!]$/.test(s.replace(/[}'"]+$/, '')) ? s + '.' : s);
  const parts = [];
  if (who) parts.push(dot(who));
  parts.push(dot(year || 'n.d.'));
  const title = f('title');
  const journal = f('journal') || f('journaltitle');
  const pages = f('pages').replace(/\s*-+\s*/g, '--');
  if (type === 'book' || type === 'phdthesis' || type === 'mastersthesis' || type === 'thesis') {
    if (title) parts.push(dot(`\\emph{${title}}`));
    const pub = [f('address') || f('location'), f('publisher') || f('school') || f('institution')].filter(Boolean).join(': ');
    if (pub) parts.push(dot(pub));
  } else if (journal) {
    if (title) parts.push(`\`\`${dot(title)}''`);
    let j = `\\emph{${journal}}`;
    const vol = f('volume'), no = f('number') || f('issue');
    if (vol) j += ` ${vol}`;
    if (no) j += ` (${no})`;
    if (pages) j += `${vol || no ? ': ' : ', '}${pages}`;
    parts.push(dot(j));
  } else {
    if (title) parts.push(`\`\`${dot(title)}''`);
    const book = f('booktitle');
    if (book) parts.push(dot(`In \\emph{${book}}${pages ? ', ' + pages : ''}`));
    const series = [f('type') || (type === 'techreport' || type === 'report' ? '' : ''), f('series'), f('number')].filter(Boolean).join(' ');
    const where = [f('institution') || f('organization') || f('publisher') || f('school'), series].filter(Boolean).join(' ');
    if (where) parts.push(dot(where));
    const how = f('howpublished') || f('note');
    if (how && !where && !book) parts.push(dot(how));
  }
  return parts.join(' ');
}

function parseBib(text, out) {
  const s = String(text || ''), strings = Object.create(null);
  for (let i = 0; i < s.length;) {
    if (s[i] === '%') { const nl = s.indexOf('\n', i); i = nl < 0 ? s.length : nl + 1; continue; }
    if (s[i] !== '@') {
      const a = s.indexOf('@', i + 1), p = s.indexOf('%', i + 1);
      if (a < 0) break;
      i = p >= 0 && p < a ? p : a; continue;
    }
    BIB_HEAD.lastIndex = i;
    const m = BIB_HEAD.exec(s);
    if (!m) { i++; continue; }
    const type = m[1].toLowerCase(), close = m[2] === '{' ? '}' : ')';
    let j = BIB_HEAD.lastIndex;
    if (type === 'comment' || type === 'preamble') { i = skipBalanced(s, j, close, type === 'preamble'); continue; }
    if (type === 'string') { const [f, next] = bibFields(s, j, close, strings); Object.assign(strings, f); i = next; continue; }
    while (j < s.length && /\s/.test(s[j])) j++;
    const ks = j;
    while (j < s.length && !/[\s,{}]/.test(s[j]) && s[j] !== close) j++;
    const key = s.slice(ks, j);
    while (j < s.length && /\s/.test(s[j])) j++;
    if (s[j] !== ',') { i = s[j] === close ? j + 1 : skipBalanced(s, j, close, true); continue; }
    const [fields, next] = bibFields(s, j + 1, close, strings);
    i = next;
    if (!key || key === '__proto__') continue;
    const author = fields.author || fields.editor || fields.institution || fields.organization || '';
    let year = fields.year || '';
    if (!year && fields.date) year = (/\d{4}/.exec(fields.date) || [''])[0];
    year = String(year).trim();
    out[key] = { a: formatAuthors(author), y: year, r: formatReference(type, fields, author, year) };
  }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const stripComments = (s) => s.replace(/((?:^|[^\\])(?:\\\\)*)%.*$/gm, '$1');
// \documentclass as a document says it, not as a package that redefines it does (\renewcommand{\documentclass}[2][]{})
const DOCCLASS = /\\documentclass\s*[[{]/;
const BEGIN_DOC = /\\begin\s*\{document\}/;

function magicRoot(text) {
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length;) {
    const nl = s.indexOf('\n', i), line = s.slice(i, nl < 0 ? s.length : nl).trim();
    if (line && !line.startsWith('%')) break;
    const m = /^%\s*!\s*TEX\s+root\s*=\s*(.+)$/i.exec(line);
    if (m) return m[1];
    if (nl < 0) break;
    i = nl + 1;
  }
  return null;
}

async function findRootWithText(file, text, bareText, overlay) {
  const self = path.resolve(file), selfKey = pathKey(self), dir = path.dirname(self);
  // Honor header-only `% !TEX root` even if the child itself has `\documentclass` (e.g. subfiles).
  const magic = magicRoot(text);
  if (magic) {
    const p = path.resolve(dir, magic);
    if (pathKey(p) !== selfKey) {
      const ov = overlay ? overlay(p) : null;
      if (ov != null) return { file: p, text: ov, bare: stripComments(ov) };
      try { if ((await fsp.stat(p)).isFile()) return { file: p, text: null, bare: null }; } catch (e) {}
    }
  }
  const bare = bareText != null ? bareText : stripComments(text);
  if (DOCCLASS.test(bare) && BEGIN_DOC.test(bare)) return null;
  const base = escapeRe(path.basename(self).replace(/\.(tex|ltx)$/i, ''));
  const ref = new RegExp('\\\\(?:input|include|subfile)\\s*\\{(?:[^}]*[/\\\\]|\\s*)' + base + '(?:\\.(?:[tT][eE][xX]|[lL][tT][xX]))?\\s*\\}');
  const seenDirs = new Set();
  for (const d of [dir, path.dirname(dir), path.dirname(path.dirname(dir))]) {
    const dk = pathKey(d);
    if (seenDirs.has(dk)) continue;
    seenDirs.add(dk);
    let names;
    try { names = await fsp.readdir(d); } catch (e) { continue; }
    for (const n of names) {
      if (!/\.(tex|ltx)$/i.test(n)) continue;
      const p = path.resolve(d, n);
      if (pathKey(p) === selfKey) continue;
      const ov = overlay ? overlay(p) : null;
      const t = ov != null ? ov : await readSmall(p, 2 * 1024 * 1024);
      if (!t) continue;
      const bareT = stripComments(t);
      if (DOCCLASS.test(bareT) && ref.test(bareT)) return { file: p, text: t, bare: bareT };
    }
  }
  return null;
}

async function findRoot(file, text) {
  const hit = await findRootWithText(file, text);
  return hit ? hit.file : null;
}

const INPUT_LIMIT = 512 * 1024, INPUT_TOTAL = 6 * 1024 * 1024, INPUT_COUNT = 300, INPUT_DEPTH = 4;

/**
 * The files the document pulls in with \input (and the files those pull in). Tables kept in
 * their own files are drawn in place of the command; sections and floats in them are counted.
 */
async function gatherInputs(text, dirs, overlay = () => null, seedFile = null, bareText = null) {
  const inputs = {}, files = {}, stack = new Set(), loaded = new Map();
  if (seedFile) stack.add(pathKey(seedFile));
  let total = 0, count = 0;
  // an open (possibly unsaved) document wins over the file on disk
  const read = async (p) => { const o = overlay(p); return o != null ? o : readSmall(p, INPUT_LIMIT); };
  const resolve = async (p) => {
    for (const cand of [p, p + '.tex']) {
      const ck = pathKey(cand);
      if (stack.has(ck)) return [cand, ck, null, true];
      const cached = loaded.get(ck);
      if (cached) return [cand, ck, cached, false];
      const t = await read(cand);
      if (t != null) return [cand, ck, { text: t, bare: null }, false];
    }
    return null;
  };
  const visit = async (bareSrc, depth) => {
    for (const m of bareSrc.matchAll(/\\input\s*\{([^{}]+)\}/g)) {
      if (count >= INPUT_COUNT) break;
      const name = m[1].trim();
      if (!name || name === '__proto__' || has(inputs, name)) continue;
      for (const base of dirs) {
        const hit = await resolve(path.resolve(base, name));
        if (!hit) continue;
        const [file, fileKey, entry, cyclic] = hit;
        if (cyclic) break;
        const isNew = !loaded.has(fileKey);
        if (isNew) {
          entry.bare = stripComments(entry.text);
          if (total + entry.text.length > INPUT_TOTAL || DOCCLASS.test(entry.bare)) break;
          loaded.set(fileKey, entry);
          total += entry.text.length;
        }
        inputs[name] = entry.text; files[name] = file; count++;
        if (isNew && depth < INPUT_DEPTH && count < INPUT_COUNT) {
          stack.add(fileKey);
          await visit(entry.bare, depth + 1);
          stack.delete(fileKey);
        }
        break;
      }
    }
  };
  const bare = bareText != null ? bareText : stripComments(text);
  const d = bare.search(BEGIN_DOC);
  await visit(d >= 0 ? bare.slice(d) : bare, 1);
  return { inputs, files };
}

/**
 * What a preamble pulls in: the files it \input's, the packages kept beside the root file
 * (\usepackage{style/macros} with a style/macros.sty there; a package of the TeX installation
 * is not looked for), and what those pull in in turn. Each file's text stands where TeX reads
 * it, after the command that names it, so a macro redefined later is the later one. This is
 * where macros, colors, theorem names and \addbibresource are found.
 */
async function gatherPreamble(head, rootDir, overlay = () => null, withHead = true, seedFile = null) {
  const files = [], seen = new Set();
  if (seedFile) seen.add(pathKey(seedFile));
  let total = 0;
  const load = async (candidates, limit) => {
    for (const p of candidates) {
      const pk = pathKey(p);
      if (seen.has(pk)) return null;                        // read already: a file that pulls itself in ends here
      const o = overlay(p);
      const t = o != null ? o : await readSmall(p, limit);
      if (t == null) continue;
      seen.add(pk);
      const bare = stripComments(t);                        // a \documentclass in a comment at the top of a header is not one
      if (files.length >= INPUT_COUNT || total + t.length > INPUT_TOTAL || DOCCLASS.test(bare)) return null;
      files.push(p); total += t.length;
      return bare;
    }
    return null;
  };
  // self: the text of `src` is kept around what it pulls in (not for a preamble the editor already has)
  const expand = async (src, depth, self = true) => {
    let out = '', pos = 0;
    for (const m of src.matchAll(/\\(input|include|usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g)) {
      if (files.length >= INPUT_COUNT) break;
      const pkg = m[1] === 'usepackage' || m[1] === 'RequirePackage';
      const local = !pkg
        ? (m[2].trim() ? [[path.resolve(rootDir, m[2].trim()), path.resolve(rootDir, m[2].trim() + '.tex')]] : [])
        : m[2].split(',').map((n) => n.trim()).filter(Boolean).map((n) => [path.resolve(rootDir, n + '.sty')]);
      for (const candidates of local) {
        if (files.length >= INPUT_COUNT) break;
        const t = await load(candidates, pkg ? INPUT_LIMIT : undefined);     // a package that large is not a file of macros
        if (t == null) continue;
        const end = m.index + m[0].length;
        out += (self ? src.slice(pos, end) : '') + '\n' + (depth < INPUT_DEPTH ? await expand(t, depth + 1) : t) + '\n';
        pos = end;
      }
    }
    return self ? out + src.slice(pos) : out;
  };
  return { text: await expand(head, 1, withHead), files };
}

/**
 * Everything the webview needs from the files around `file`.
 * opts.outDir / opts.auxDir: extra directories to search for .aux files (LaTeX Workshop's latex.outDir / latex.auxDir).
 * opts.workspaceDir: workspace folder path for expanding %WORKSPACE_FOLDER% in outDir / auxDir.
 * opts.overlay(path): text of a file that is open in the editor, or null.
 * inputFiles maps each \\input name to the file it resolved to; preambleFiles lists the files
 * the preamble pulls in.
 */
async function gatherExternal(file, text, opts = {}) {
  const self = path.resolve(file), dir = path.dirname(self);
  const overlay = opts.overlay || (() => null);
  const bareText = stripComments(text);
  const hit = await findRootWithText(self, text, bareText, overlay);
  const rootFile = hit ? hit.file : null;
  const rootDir = rootFile ? path.dirname(rootFile) : dir;
  let bareRoot = hit ? hit.bare : null;
  if (rootFile && bareRoot == null) {
    const ov = overlay(rootFile), t = ov != null ? ov : await readSmall(rootFile);
    bareRoot = t != null ? stripComments(t) : null;
  }

  // What the preamble pulls in, after the preamble of the root file itself for a sub-file (the
  // document's own preamble is already in the editor).
  const ownBare = bareRoot != null ? bareRoot : bareText;
  const d = ownBare.search(BEGIN_DOC);
  const head = d >= 0 ? ownBare.slice(0, d) : bareRoot != null ? ownBare : '';
  const pulled = await gatherPreamble(head, rootDir, overlay, bareRoot != null, rootFile || self);
  const preamble = pulled.text;

  // Labels from .aux files (fallback for references this file does not define itself).
  const aux = {};
  const auxDirs = [], seenAuxDirs = new Set();
  const addAuxDir = (ad) => {
    if (!ad) return;
    const r = path.resolve(rootDir, ad), k = pathKey(r);
    if (!seenAuxDirs.has(k)) { seenAuxDirs.add(k); auxDirs.push(r); }
  };
  addAuxDir(dir);
  addAuxDir(rootDir);
  const rawOut = typeof opts.outDir === 'string' && opts.outDir.trim() ? opts.outDir.trim() : '';
  const rawAux = typeof opts.auxDir === 'string' && opts.auxDir.trim() ? opts.auxDir.trim() : '';
  if (rawOut || rawAux) {
    const expand = build.expander(rootFile || self, {
      outDir: rawOut || undefined, auxDir: rawAux || undefined, workspaceDir: opts.workspaceDir || '',
    });
    if (rawOut) addAuxDir(expand('%OUTDIR%'));
    if (rawAux) addAuxDir(expand('%AUXDIR%'));
  }
  const mainAux = path.basename(rootFile || self).replace(/\.(tex|ltx)$/i, '') + '.aux';
  const isMainAux = (n) => (process.platform === 'win32' ? n.toLowerCase() === mainAux.toLowerCase() : n === mainAux);
  for (const ad of auxDirs) {
    let names;
    try { names = (await fsp.readdir(ad)).filter((n) => /\.aux$/i.test(n)); } catch (e) { continue; }
    names.sort((a, b) => isMainAux(a) - isMainAux(b));
    for (const n of names.slice(-40)) {
      const parsed = await readParsed(auxCache, path.join(ad, n), 4 * 1024 * 1024, parseAux, overlay);
      if (parsed) Object.assign(aux, parsed);
    }
  }

  // Bibliography databases.
  const bib = {};
  const all = bareText + '\n' + (bareRoot || '') + '\n' + preamble;
  const dirs = pathKey(rootDir) === pathKey(dir) ? [dir] : [rootDir, dir];
  const seenNames = new Set(), seenPaths = new Set();
  for (const m of all.matchAll(/\\(?:bibliography|addbibresource|addglobalbib)\s*(?:\[[^\]]*\])?\s*\{([^{}]+)\}/g)) {
    for (let name of m[1].split(',')) {
      name = name.trim();
      if (!name || seenNames.has(name)) continue;
      seenNames.add(name);
      for (const base of dirs) {
        const p = path.resolve(base, /\.bib$/i.test(name) ? name : name + '.bib');
        const pk = pathKey(p);
        if (seenPaths.has(pk)) break;
        const parsed = await readParsed(bibCache, p, 16 * 1024 * 1024, parseBib, overlay);
        if (parsed) { for (const k in parsed) bib[k] = Object.assign({}, parsed[k]); seenPaths.add(pk); break; }
      }
    }
  }

  const { inputs, files } = await gatherInputs(text, dirs, overlay, self, bareText);
  return { aux, bib, rootPreamble: preamble, inputs, inputFiles: files, preambleFiles: pulled.files, rootDir };
}

module.exports = { gatherExternal, gatherInputs, gatherPreamble, parseAux, parseBib, formatReference, findRoot };
