// TeX Eye: an Overleaf-style visual editor for .tex files (forked from TeX Visual).
// The webview (media/main.js) renders the document with CodeMirror + KaTeX; this file keeps
// it in sync with the VS Code text document, which stays the single source of truth.
const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const project = require('./lib/project');
const build = require('./lib/build');
const git = require('./lib/git');

const VIEW_TYPE = 'texEye.editor';
const ASSET_EXTS = 'pdf,png,jpg,jpeg,svg,gif,webp,bmp,PDF,PNG,JPG,JPEG,SVG,GIF,WEBP,BMP';
const PROJ_EXTS = 'aux,bib,tex,sty,cls,txt,AUX,BIB,TEX,STY,CLS,TXT';
const hasOwn = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
const stripComments = (s) => s.replace(/((?:^|[^\\])(?:\\\\)*)%[^\r\n]*/gm, '$1');

function isInsideDir(filePath, rootDir) {
  if (!rootDir) return false;
  const rel = path.relative(path.resolve(rootDir), path.resolve(filePath));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

const pathKey = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
const isMarkdown = (document) => /\.(?:md|markdown)$/i.test((document.uri && document.uri.fsPath) || document.fileName || '');

let activeProvider = null;

function activate(context) {
  const provider = activeProvider = new TexEyeProvider(context);
  const openWith = (uri, side) => {
    const target = uri instanceof vscode.Uri ? uri
      : vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document.uri
        : activeTabUri();
    if (!target) { vscode.window.showInformationMessage('TeX Eye: open a .tex file first.'); return undefined; }
    return vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE, side ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active);
  };
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    }),
    vscode.commands.registerCommand('texEye.open', (uri) => openWith(uri, false)),
    vscode.commands.registerCommand('texEye.openToSide', (uri) => openWith(uri, true)),
    vscode.commands.registerCommand('texEye.toggleSource', () => provider.command('toggleSource')),
    vscode.commands.registerCommand('texEye.toggleSourceActive', () => provider.command('toggleSource')),
    vscode.commands.registerCommand('texEye.togglePreamble', () => provider.command('togglePreamble')),
    vscode.commands.registerCommand('texEye.showSource', () => provider.showSource()),
    vscode.commands.registerCommand('texEye.editAsText', () => vscode.commands.executeCommand('workbench.action.reopenTextEditor')),
    vscode.commands.registerCommand('texEye.build', () => provider.buildCommand()),
    vscode.commands.registerCommand('texEye.toggleChanges', () => provider.toggleChanges()),
    vscode.commands.registerCommand('texEye.toggleChangesActive', () => provider.toggleChanges()),
    vscode.commands.registerCommand('texEye.nextChange', () => provider.command('nextChange')),
    vscode.commands.registerCommand('texEye.previousChange', () => provider.command('previousChange')),
    vscode.commands.registerCommand('texEye.revertChange', () => provider.command('revertChange')),
    vscode.workspace.onDidChangeTextDocument((e) => provider.onDocChange(e)),
    vscode.workspace.onDidSaveTextDocument((d) => provider.onDocSaved(d)),
    vscode.window.onDidChangeTextEditorSelection((e) => provider.onTextSelection(e)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('texEye')) return;
      provider.pushConfig();
      if (e.affectsConfiguration('texEye.showChanges') || e.affectsConfiguration('texEye.changesBase')) provider.refreshBases();
    }),
    // a commit made in a terminal while the window was away: the watcher on the repository usually tells, this always does
    vscode.window.onDidChangeWindowState((w) => { if (w.focused) provider.refreshBases(); }),
  );
  if (!vscode.ExtensionMode || context.extensionMode !== vscode.ExtensionMode.Production) {
    context.subscriptions.push(vscode.commands.registerCommand('texEye._debug', (payload) => provider.debug(payload)));
  }
}

function deactivate() {
  if (activeProvider) { activeProvider.dispose(); activeProvider = null; }
}

/** The git the user has pointed VS Code at (git.path), or the one on the PATH. */
function gitBin() {
  const p = vscode.workspace.getConfiguration('git').get('path');
  if (Array.isArray(p)) return p.find((x) => typeof x === 'string' && x && fs.existsSync(x));
  return typeof p === 'string' && p ? p : undefined;
}

function activeTabUri() {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  const input = tab && tab.input;
  return input && input.uri instanceof vscode.Uri ? input.uri : undefined;
}

// ---------------------------------------------------------------- text helpers
// The webview works in LF-normalized offsets; these map them onto the document.

function normText(document) {
  const t = document.getText();
  return document.eol === vscode.EndOfLine.CRLF ? t.replace(/\r\n/g, '\n') : t;
}

function positioner(document, norm) {
  if (document.eol !== vscode.EndOfLine.CRLF) return (off) => document.positionAt(off);
  const starts = [0];
  for (let i = norm.indexOf('\n'); i >= 0; i = norm.indexOf('\n', i + 1)) starts.push(i + 1);
  return (off) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; }
    return new vscode.Position(lo, off - starts[lo]);
  };
}

function normOffset(document, pos) {
  const off = document.offsetAt(pos);
  if (off === 0 || document.eol !== vscode.EndOfLine.CRLF) return off;
  const prefix = document.getText(new vscode.Range(new vscode.Position(0, 0), pos));
  let crlf = 0;
  for (let i = prefix.indexOf('\r\n'); i >= 0; i = prefix.indexOf('\r\n', i + 2)) crlf++;
  return off - crlf;
}

// ---------------------------------------------------------------- project files (aux, bib, inputs, root preamble)

async function gatherExternal(document) {
  if (document.uri.scheme !== 'file' || isMarkdown(document)) return { aux: {}, bib: {}, rootPreamble: '', inputs: {}, inputFiles: {}, preambleFiles: [], rootDir: null };
  const file = document.uri.fsPath, text = document.getText();
  const lw = vscode.workspace.getConfiguration('latex-workshop', document.uri);
  const rawOut = lw.get('latex.outDir');
  const rawAux = lw.get('latex.auxDir');
  const ws = vscode.workspace.getWorkspaceFolder(document.uri);
  const outDir = typeof rawOut === 'string' && rawOut.trim() ? rawOut.trim() : null;
  const auxDir = typeof rawAux === 'string' && rawAux.trim() ? rawAux.trim() : null;
  const workspaceDir = ws ? ws.uri.fsPath : '';
  // tables being edited in another tab are read from there, not from the file on disk
  const open = new Map();
  for (const x of vscode.workspace.textDocuments) if (x.uri.scheme === 'file') open.set(pathKey(x.uri.fsPath), x);
  const overlay = (p) => {
    const d = open.get(pathKey(p));
    return d ? d.getText() : null;
  };
  return project.gatherExternal(file, text, { outDir, auxDir, workspaceDir, overlay });
}

// ---------------------------------------------------------------- provider

class TexEyeProvider {
  constructor(context) {
    this.context = context;
    this.panels = new Set();
    this.docQueues = new Map();
    this.lastActive = null;
    this.debugWaiters = new Map();
    this.debugId = 0;
    this.log = vscode.window.createOutputChannel('TeX Eye');
    this.disposed = false;
    this.building = null;        // the panel whose project is being compiled
    this.buildAgain = null;      // { st, auto } saved/requested again while that ran: compile once more afterwards
    this.buildTimer = null;      // deferred build-on-save scheduled inside latex.autoBuild.interval
    this.buildChild = null;
    this.lastBuild = 0;
    this.buildFailed = false;
    this.quietSave = false;
    context.subscriptions.push(this.log, { dispose: () => this.dispose() });
  }

  writeLog(text, line = true) { if (!this.disposed) this.log[line ? 'appendLine' : 'append'](text); }

  docKey(uri) { return uri.scheme === 'file' ? pathKey(uri.fsPath) : uri.toString(); }

  enqueueDoc(uri, fn) {
    const key = this.docKey(uri);
    const prev = this.docQueues.get(key) || Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    this.docQueues.set(key, tail);
    tail.then(() => { if (this.docQueues.get(key) === tail) this.docQueues.delete(key); });
    return next;
  }

  syncSourceContext(st) {
    if (!vscode.commands || typeof vscode.commands.executeCommand !== 'function') return;
    Promise.resolve(vscode.commands.executeCommand('setContext', 'texEye.sourceMode', !!(st && st.source))).catch(() => {});
  }

  disposePanel(st) {
    this.panels.delete(st);
    if (this.lastActive === st) {
      this.lastActive = null;
      this.syncSourceContext(null);
    }
    for (const t of [st.refreshTimer, st.assetTimer, st.followTimer, st.baseTimer]) if (t) clearTimeout(t);
    st.refreshTimer = st.assetTimer = st.followTimer = st.baseTimer = null;
    for (const d of st.disposables.splice(0)) d.dispose();
    if (st.gitWatch) { st.gitWatch.dispose(); st.gitWatch = null; }
    if (st.rootWatch) { st.rootWatch.dispose(); st.rootWatch = null; st.rootWatchDir = null; }
    for (const [id, w] of this.debugWaiters) if (w.st === st) { this.debugWaiters.delete(id); w.finish(null); }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.buildTimer) { clearTimeout(this.buildTimer); this.buildTimer = null; }
    if (this.buildChild) { this.buildChild.kill(); this.buildChild = null; }
    this.buildAgain = null;
    for (const st of [...this.panels]) this.disposePanel(st);
    for (const [id, w] of this.debugWaiters) { this.debugWaiters.delete(id); w.finish(null); }
  }

  config() {
    const c = vscode.workspace.getConfiguration('texEye');
    return {
      tikzPreview: c.get('tikzPreview', true),
      fontSize: c.get('fontSize', 16),
      fontFamily: c.get('fontFamily', ''),
      maxWidth: c.get('maxWidth', 46),
      followCursor: c.get('followCursor', true),
      lineNumbers: c.get('lineNumbers', true),
    };
  }

  pushConfig() {
    const cfg = this.config();
    for (const st of this.panels) st.panel.webview.postMessage({ type: 'config', data: cfg });
  }

  watchDir(st, dirUri, md) {
    const pattern = md ? `**/*.{${ASSET_EXTS}}` : `**/*.{${PROJ_EXTS},${ASSET_EXTS}}`;
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(dirUri, pattern));
    const onFile = (uri) => {
      const rel = path.relative(dirUri.fsPath, uri.fsPath).split(path.sep).join('/');
      const fk = pathKey(uri.fsPath);
      // a .txt counts when the preamble pulls it in: macros written out by a statistics script
      if (!md && (/\.(aux|bib|tex|sty|cls)$/i.test(rel) || st.preambleFileSet.has(fk) || st.inputFileSet.has(fk))) this.scheduleRefresh(st, 400);
      else if (/\.txt$/i.test(rel)) return;
      else {
        st.changedAssets.add(rel);
        if (st.assetTimer) clearTimeout(st.assetTimer);
        st.assetTimer = setTimeout(() => {
          st.assetTimer = null;
          const paths = [...st.changedAssets];
          st.changedAssets.clear();
          if (st.ready && this.panels.has(st)) st.panel.webview.postMessage({ type: 'assets', paths });
        }, 500);
      }
    };
    watcher.onDidChange(onFile); watcher.onDidCreate(onFile); watcher.onDidDelete(onFile);
    return watcher;
  }

  async resolveCustomTextEditor(document, panel) {
    const docDir = vscode.Uri.joinPath(document.uri, '..');
    const roots = [vscode.Uri.joinPath(this.context.extensionUri, 'media'), docDir];
    for (const f of vscode.workspace.workspaceFolders || []) roots.push(f.uri);
    panel.webview.options = { enableScripts: true, localResourceRoots: roots };

    const st = {
      document, panel, applying: 0, queue: Promise.resolve(), cursor: null, ready: false, source: false,
      disposables: [], refreshTimer: null, refreshSeq: 0, assetTimer: null, changedAssets: new Set(), followTimer: null,
      base: undefined, baseWhy: null, baseSeq: 0, baseTimer: null, basePromise: null, gitWatch: null, rootWatch: null, rootWatchDir: null,
      inputFiles: {}, inputFileSet: new Set(), preambleFileSet: new Set(), readOnlyWarned: false,
      rootDir: document.uri.scheme === 'file' ? path.dirname(document.uri.fsPath) : null,
    };
    this.panels.add(st);
    if (panel.active) { this.lastActive = st; this.syncSourceContext(st); }

    st.disposables.push(
      panel.webview.onDidReceiveMessage((m) => this.onMessage(st, m)),
      panel.onDidChangeViewState(() => { if (panel.active) { this.lastActive = st; this.syncSourceContext(st); } }),
    );

    if (document.uri.scheme === 'file') {
      st.disposables.push(this.watchDir(st, docDir, isMarkdown(document)));
    }

    panel.onDidDispose(() => this.disposePanel(st));
    panel.webview.html = this.html(panel.webview);
  }

  html(webview) {
    const media = (f) => webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', f)).toString();
    const rawMedia = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media')).toString();
    const mediaRoot = /[?#]/.test(rawMedia)
      ? webview.cspSource
      : rawMedia.replace(/\/?$/, '/').replace(/[\s,;'"<>]/g, encodeURIComponent);
    const nonce = crypto.randomBytes(16).toString('base64');
    const csp = webview.cspSource;
    const boot = JSON.stringify({ tikzModule: media('tikz-render.mjs'), tikzRoot: media('tikz'), pdfModule: media('pdf.mjs'), standardFonts: media('standard_fonts') + '/', config: this.config() })
      .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${csp} data: blob:; style-src ${csp} 'unsafe-inline'; font-src ${csp} data:; worker-src blob:; script-src 'wasm-unsafe-eval' 'nonce-${nonce}' ${mediaRoot}; connect-src ${csp} data: blob:;">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${media('katex.min.css')}">
<link rel="stylesheet" href="${media('app.css')}">
</head><body><div id="editor"></div>
<script nonce="${nonce}">window.__TV__ = ${boot};</script>
<script nonce="${nonce}" src="${media('main.js')}"></script>
</body></html>`;
  }

  // ---- messages from the webview

  onMessage(st, m) {
    switch (m && m.type) {
      case 'ready': {
        st.ready = true;
        const { document, panel } = st;
        const md = isMarkdown(document);
        let cursor = null;
        const ed = vscode.window.visibleTextEditors.find((e) => e.document === document);
        if (ed) {
          const off = normOffset(document, ed.selection.active);
          if (off > 0) cursor = off;
        }
        panel.webview.postMessage({
          type: 'init', lang: md ? 'md' : 'tex', externalPending: !md, text: normText(document), version: document.version, cursor,
          baseUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(document.uri, '..')).toString(),
          aux: {}, bib: {}, rootPreamble: '', inputs: {},
        });
        st.externalSig = null;               // a reloaded page starts without external data or git base
        if (!md) this.scheduleRefresh(st, 0);
        st.base = undefined;
        this.refreshBase(st);
        break;
      }
      case 'edit': {
        const p = this.enqueueDoc(st.document.uri, () => this.applyEdit(st, m))
          .catch((e) => this.writeLog('edit failed: ' + (e && e.stack || e)));
        st.queue = st.queue.then(() => p);
        break;
      }
      case 'cursor':
        if (!Number.isFinite(m.offset)) break;
        st.cursor = m.offset;
        if (st.panel.active && vscode.workspace.getConfiguration('texEye').get('followCursor', true)) this.revealInTextEditors(st, m.offset);
        break;
      case 'sourceState':
        st.source = !!m.source;
        if (st.panel.active || this.lastActive === st) this.syncSourceContext(st);
        break;
      case 'setMaxWidth': {
        const w = Math.round(Number(m.maxWidth));
        if (!Number.isFinite(w) || w < 20 || w > 200) break;
        const c = vscode.workspace.getConfiguration('texEye', st.document.uri);
        const at = c.inspect && c.inspect('maxWidth');
        const target = at && at.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
          : at && at.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
        Promise.resolve(c.update('maxWidth', w, target)).catch((e) => this.writeLog('setMaxWidth failed: ' + (e && e.stack || e)));
        break;
      }
      case 'open':
        this.openRelative(st, m.path).catch((e) => this.writeLog('open failed: ' + (e && e.stack || e)));
        break;
      case 'openExternal':
        if (typeof m.url === 'string' && /^(?:https?:\/\/|mailto:)/i.test(m.url)) {
          vscode.env.openExternal(vscode.Uri.parse(m.url));
        }
        break;
      case 'editInput': {
        const target = typeof m.path === 'string' && hasOwn(st.inputFiles, m.path)
          ? vscode.Uri.file(st.inputFiles[m.path]) : st.document.uri;
        const p = this.enqueueDoc(target, () => this.editInput(st, m))
          .catch((e) => this.writeLog('table edit failed: ' + (e && e.stack || e)));
        st.queue = st.queue.then(() => p);
        break;
      }
      case 'debug': {
        const w = this.debugWaiters.get(m.id);
        if (w && w.st === st) { this.debugWaiters.delete(m.id); w.finish(m.result); }
        break;
      }
      case 'log': this.writeLog(`[webview ${m.level || 'info'}] ${m.text}`); break;
      default:
    }
  }

  async applyEdit(st, m) {
    const { document, panel } = st;
    const reject = (text, fatal = false) => {
      if (this.panels.has(st)) {
        panel.webview.postMessage(Object.assign(
          { type: 'reject', seq: m.seq, version: document.version, text: text !== undefined ? text : normText(document) },
          fatal ? { fatal: true } : {},
        ));
      }
    };
    try {
      if (document.isClosed || !Array.isArray(m.changes)) { reject(undefined, true); return; }
      if (m.baseVersion !== document.version) { reject(); return; }
      const before = normText(document);
      const posAt = positioner(document, before);
      const edit = new vscode.WorkspaceEdit();
      let expected = '', at = 0;
      for (const c of m.changes) {
        if (!c || !Number.isInteger(c.from) || !Number.isInteger(c.to) || typeof c.insert !== 'string'
          || c.from < at || c.to < c.from || c.to > before.length) { reject(before, true); return; }
        edit.replace(document.uri, new vscode.Range(posAt(c.from), posAt(c.to)), c.insert);
        expected += before.slice(at, c.from) + c.insert;
        at = c.to;
      }
      expected += before.slice(at);
      st.applying++;
      let ok = false;
      try { ok = await vscode.workspace.applyEdit(edit); } finally { st.applying--; }
      if (!ok) {
        const fatal = document.version === m.baseVersion;
        if (fatal && !st.readOnlyWarned) {
          st.readOnlyWarned = true;
          vscode.window.showWarningMessage(`TeX Eye: cannot edit ${path.basename(document.fileName || 'this file')} (read-only or protected).`);
        }
        reject(undefined, fatal);
        return;
      }
      st.readOnlyWarned = false;
      if (!this.panels.has(st)) return;
      const now = normText(document);
      // If something else changed the document while the edit was in flight, send the real text along.
      panel.webview.postMessage(now === expected
        ? { type: 'ack', seq: m.seq, version: document.version }
        : { type: 'ack', seq: m.seq, version: document.version, text: now });
    } catch (e) {
      this.writeLog('edit failed: ' + (e && e.stack || e));
      try { reject(); } catch { /* panel disposed */ }
    }
  }

  onDocChange(e) {
    if (e.contentChanges.length === 0) return;
    const fk = e.document.uri.scheme === 'file' ? pathKey(e.document.uri.fsPath) : null;
    for (const st of this.panels) {
      if (st.document !== e.document) {
        // a file this document \\input's, or one its preamble pulls in, is being edited elsewhere: redraw as it changes
        if (fk && st.ready && (st.inputFileSet.has(fk) || st.preambleFileSet.has(fk))) this.scheduleRefresh(st, 150);
        continue;
      }
      if (!st.ready || st.applying) continue;
      st.panel.webview.postMessage({ type: 'sync', version: e.document.version, text: normText(e.document) });
    }
  }

  /** A cell of a table kept in another file was edited in the visual editor: write it there. */
  async editInput(st, m) {
    const refuse = (why) => {
      vscode.window.showWarningMessage(`TeX Eye: ${typeof m.path === 'string' ? m.path : 'input file'} was not changed (${why}).`);
      st.externalSig = null;                 // send the real content back
      this.scheduleRefresh(st, 0);
    };
    if (typeof m.path !== 'string' || !hasOwn(st.inputFiles, m.path)) { refuse('file not found'); return; }
    if (!Number.isInteger(m.from) || !Number.isInteger(m.to) || m.from < 0 || m.to < m.from
      || typeof m.expect !== 'string' || typeof m.insert !== 'string') { refuse('invalid edit'); return; }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(st.inputFiles[m.path]));
    const text = doc.getText();
    if (m.to > text.length || text.slice(m.from, m.to) !== m.expect) { refuse('it changed on disk in the meantime'); return; }
    const wasDirty = doc.isDirty;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, new vscode.Range(doc.positionAt(m.from), doc.positionAt(m.to)), m.insert);
    if (!(await vscode.workspace.applyEdit(edit))) { refuse('the edit was rejected'); return; }
    // nobody is looking at that file to save it; leave it alone only if it already had unsaved work
    if (!wasDirty) await doc.save();
    this.scheduleRefresh(st, 50);
  }

  onDocSaved(document) {
    if (isMarkdown(document)) return;
    const file = document.uri.scheme === 'file' ? document.uri.fsPath : null;
    const fk = file ? pathKey(file) : null;
    const savedDir = file ? path.dirname(file) : null;
    const isTexLike = /\.(tex|ltx|bib|sty|cls)$/i.test(document.fileName);
    for (const st of this.panels) {
      if (isMarkdown(st.document)) continue;
      if (st.document === document) { this.scheduleRefresh(st, 300); continue; }
      if (!file) continue;
      if (st.inputFileSet.has(fk) || st.preambleFileSet.has(fk)) { this.scheduleRefresh(st, 300); continue; }
      if (!isTexLike) continue;
      const docDir = st.document.uri.scheme === 'file' ? path.dirname(st.document.uri.fsPath) : null;
      const related = (st.rootDir && (isInsideDir(file, st.rootDir) || isInsideDir(st.rootDir, savedDir)))
        || (docDir && (isInsideDir(file, docDir) || isInsideDir(docDir, savedDir)));
      if (related) this.scheduleRefresh(st, 300);
    }
    this.buildOnSave(document);
  }

  // ---- compiling
  //
  // LaTeX Workshop compiles on save only while a text editor is the active editor; with the visual
  // editor in front it logs "Cannot start to build because the active editor is undefined" and
  // stops. In exactly that case its recipe is run from here (lib/build.js).

  buildOnSave(document) {
    if (this.quietSave || vscode.window.activeTextEditor?.document === document) return; // LaTeX Workshop takes this save itself
    if (!vscode.workspace.getConfiguration('texEye').get('buildOnSave', true)) return;
    const st = [...this.panels].find((s) => s.panel.active);
    if (!st || st.document.uri.scheme !== 'file' || isMarkdown(st.document)) return;
    // the file in the visual editor, or one it \input's (a table cell edited there is saved to its own file)
    if (st.document !== document && !(document.uri.scheme === 'file' && st.inputFileSet.has(pathKey(document.uri.fsPath)))) return;
    const lw = vscode.workspace.getConfiguration('latex-workshop', st.document.uri);
    if (lw.get('latex.autoBuild.run', 'onFileChange') === 'never') return;
    const wait = lw.get('latex.autoBuild.interval', 1000) - (Date.now() - this.lastBuild);
    if (wait > 0 && !this.building) {
      if (this.buildTimer) clearTimeout(this.buildTimer);
      this.buildTimer = setTimeout(() => {
        this.buildTimer = null;
        if (!this.disposed && this.panels.has(st)) this.build(st, true);
      }, wait);
      return;
    }
    this.build(st, true);
  }

  async buildCommand() {
    const st = this.activePanel();
    if (!st || st.document.uri.scheme !== 'file') return;
    if (isMarkdown(st.document)) {
      vscode.window.showInformationMessage('TeX Eye: build is only available for LaTeX (.tex) files.');
      return;
    }
    await st.queue;
    await this.docQueues.get(this.docKey(st.document.uri));
    if (!this.panels.has(st) || st.document.isClosed) return;
    if (st.document.isDirty) {
      this.quietSave = true;                 // this save is followed by the build asked for, not by one of its own
      let saved = false;
      try { saved = await st.document.save(); } finally { this.quietSave = false; }
      if (!saved && st.document.isDirty) return;
    }
    await this.build(st, false);
  }

  async build(st, auto) {
    if (this.building) {
      if (!this.buildAgain || this.buildAgain.auto || !auto) {
        this.buildAgain = { st, auto: this.buildAgain && this.buildAgain.st === st ? this.buildAgain.auto && auto : auto };
      }
      return;
    }
    if (this.buildTimer) { clearTimeout(this.buildTimer); this.buildTimer = null; }
    this.building = st;
    this.lastBuild = Date.now();
    const complain = (text) => {
      this.writeLog('[build] ' + text);
      // while typing with auto-save a broken state comes and goes: say it once, then stay in the status bar
      if (auto && this.buildFailed) { vscode.window.setStatusBarMessage('$(warning) TeX Eye: ' + text, 6000); return; }
      vscode.window.showWarningMessage('TeX Eye: ' + text, 'Show Log').then((pick) => { if (pick && !this.disposed) this.log.show(true); });
    };
    try {
      const file = st.document.uri.fsPath, text = st.document.getText();
      const rootFile = (await project.findRoot(file, text)) || file;
      const rootText = rootFile === file ? text : await fs.promises.readFile(rootFile, 'utf8').catch(() => '');
      if (!/\\documentclass\s*[\[{]/.test(stripComments(rootText))) {
        if (!auto) complain(`cannot find the root file of ${path.basename(file)}.`);
        return;
      }
      const uri = vscode.Uri.file(rootFile);
      const lw = vscode.workspace.getConfiguration('latex-workshop', uri);
      const folder = vscode.workspace.getWorkspaceFolder(uri);
      const fromFolder = lw.get('latex.build.fromFolder', '');
      const plan = build.plan(rootFile, {
        recipes: lw.get('latex.recipes'), tools: lw.get('latex.tools'), recipeDefault: lw.get('latex.recipe.default', 'first'),
        magic: lw.get('latex.build.enableMagicComments', true), outDir: lw.get('latex.outDir'), auxDir: lw.get('latex.auxDir'),
        workspaceDir: folder ? folder.uri.fsPath : '',
        cwd: fromFolder ? path.resolve(folder ? folder.uri.fsPath : path.dirname(rootFile), fromFolder) : path.dirname(rootFile),
      }, rootText);
      if (plan.error) {
        if (!auto) complain(plan.error + ' (TeX Eye compiles with the recipes of the LaTeX Workshop extension).');
        return;
      }
      this.writeLog(`\n[build] ${rootFile} · recipe "${plan.recipe}"`);
      const res = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: `TeX Eye: building ${path.basename(rootFile)}` },
        () => build.run(plan, (s) => this.writeLog(s, false), { onSpawn: (child) => { this.buildChild = child; } }));
      if (this.disposed) return;
      if (res.ok) {
        this.buildFailed = false;
        this.writeLog('[build] done');
        vscode.window.setStatusBarMessage(`$(check) TeX Eye: built ${path.basename(rootFile)}`, 4000);
      } else {
        complain(`the build of ${path.basename(rootFile)} failed at ${res.step} (${res.error || 'exit code ' + res.code}).`);
        this.buildFailed = true;
      }
      const rootDir = path.dirname(rootFile);
      const rootDirKey = pathKey(rootDir);
      for (const s of this.panels) {
        const p = s.document.uri.scheme === 'file' ? s.document.uri.fsPath : null;
        const pk = p ? pathKey(p) : null;
        if (s === st || (p && ((s.rootDir && pathKey(s.rootDir) === rootDirKey) || isInsideDir(p, rootDir) || isInsideDir(rootFile, s.rootDir)
          || st.inputFileSet.has(pk) || st.preambleFileSet.has(pk)))) this.scheduleRefresh(s, 200);      // new .aux: numbers the editor could not work out itself
      }
    } catch (e) {
      this.writeLog('build failed: ' + (e && e.stack || e));
    } finally {
      this.buildChild = null;
      this.building = null;
      const again = this.buildAgain;
      this.buildAgain = null;
      if (again && !this.disposed && this.panels.has(again.st)) this.build(again.st, again.auto);
    }
  }

  scheduleRefresh(st, delay) {
    if (!this.panels.has(st)) return;
    if (st.refreshTimer) clearTimeout(st.refreshTimer);
    st.refreshTimer = setTimeout(() => { st.refreshTimer = null; this.refreshExternal(st); }, delay);
  }

  async refreshExternal(st) {
    if (!this.panels.has(st)) return;
    const seq = ++st.refreshSeq;
    try {
      const data = await gatherExternal(st.document);
      if (seq !== st.refreshSeq || !this.panels.has(st)) return;
      st.inputFiles = data.inputFiles;
      st.inputFileSet = new Set(Object.values(data.inputFiles).map(pathKey));
      st.preambleFileSet = new Set(data.preambleFiles.map(pathKey));
      st.rootDir = data.rootDir;
      const docDir = st.document.uri.scheme === 'file' ? path.dirname(st.document.uri.fsPath) : null;
      const diffRoot = !!(data.rootDir && docDir && pathKey(data.rootDir) !== pathKey(docDir));
      if (diffRoot) {
        const curRoots = (st.panel.webview.options && st.panel.webview.options.localResourceRoots) || [];
        if (!curRoots.some((u) => u && u.scheme === 'file' && isInsideDir(data.rootDir, u.fsPath))) {
          st.panel.webview.options = Object.assign({}, st.panel.webview.options, {
            localResourceRoots: [...curRoots, vscode.Uri.file(data.rootDir)],
          });
        }
        data.rootBaseUri = st.panel.webview.asWebviewUri(vscode.Uri.file(data.rootDir)).toString();
        const rk = pathKey(data.rootDir);
        if (!st.rootWatch || st.rootWatchDir !== rk) {
          if (st.rootWatch) st.rootWatch.dispose();
          st.rootWatch = this.watchDir(st, vscode.Uri.file(data.rootDir), isMarkdown(st.document));
          st.rootWatchDir = rk;
        }
      } else {
        data.rootBaseUri = '';
        if (st.rootWatch) { st.rootWatch.dispose(); st.rootWatch = null; st.rootWatchDir = null; }
      }
      delete data.inputFiles;
      delete data.preambleFiles;
      delete data.rootDir;
      const sig = JSON.stringify(data);
      if (sig === st.externalSig) return;
      st.externalSig = sig;
      st.panel.webview.postMessage({ type: 'external', data });
    } catch (e) { this.writeLog('refresh failed: ' + (e && e.stack || e)); }
  }

  // ---- changes since a commit
  //
  // The page compares what is typed with the text the file had at a commit (texEye.changesBase, HEAD unless
  // set) and marks the difference. Here that text is read with git and sent, again whenever the commit it names
  // may have moved: something in the repository's own directory changed, or the window came back.

  /** Send a panel the committed text of its file, or null when the view of changes is off or there is none. */
  refreshBase(st) {
    if (!st.ready || !this.panels.has(st)) return Promise.resolve();
    const c = vscode.workspace.getConfiguration('texEye', st.document.uri);
    const seq = ++st.baseSeq;
    const p = (async () => {
      const show = c.get('showChanges', false);
      let text = null, why = 'off';
      if (show) {
        if (st.document.uri.scheme !== 'file') why = 'repo';
        else ({ text, why } = await git.baseText(st.document.uri.fsPath, c.get('changesBase', 'HEAD') || 'HEAD', gitBin()));
      } else if (st.gitWatch) { st.gitWatch.dispose(); st.gitWatch = null; }
      if (seq !== st.baseSeq || !this.panels.has(st)) return;        // asked again meanwhile: that answer is the one
      if (show && st.document.uri.scheme === 'file' && why !== 'repo' && why !== 'git' && why !== 'trust'
        && vscode.workspace.getConfiguration('texEye', st.document.uri).get('showChanges', false)) this.watchRepository(st);
      st.baseWhy = text == null ? why : null;
      if (text === st.base) return;
      st.base = text;
      st.panel.webview.postMessage({ type: 'diffBase', text });
    })().finally(() => { if (st.basePromise === p) st.basePromise = null; });
    st.basePromise = p;
    return p;
  }

  refreshBases() { for (const st of this.panels) this.refreshBase(st); }

  /** Commits, checkouts, pulls and resets all write in the repository's directory: look again when it changes. */
  async watchRepository(st) {
    if (st.gitWatch) return;
    const taken = st.gitWatch = { dispose() {} };          // held, while git is asked where the repository is
    const dirs = await git.gitDirs(st.document.uri.fsPath, gitBin());
    if (!this.panels.has(st) || st.gitWatch !== taken) return;      // closed, or the view turned off, meanwhile
    if (!dirs.length || !vscode.workspace.getConfiguration('texEye', st.document.uri).get('showChanges', false)) { st.gitWatch = null; return; }
    const again = () => {
      if (st.baseTimer) clearTimeout(st.baseTimer);
      st.baseTimer = setTimeout(() => { st.baseTimer = null; this.refreshBase(st); }, 300);
    };
    const watchers = dirs.map((dir) => {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), '{HEAD,packed-refs,logs/HEAD,refs/**}'));
      w.onDidChange(again); w.onDidCreate(again); w.onDidDelete(again);
      return w;
    });
    st.gitWatch = { dispose() { if (st.baseTimer) { clearTimeout(st.baseTimer); st.baseTimer = null; } for (const w of watchers) w.dispose(); } };
  }

  async toggleChanges() {
    const st = this.activePanel();
    const c = vscode.workspace.getConfiguration('texEye', st ? st.document.uri : undefined);
    const on = !c.get('showChanges', false);
    const at = c.inspect('showChanges');
    const target = at && at.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
      : at && at.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
    const prevSeq = st ? st.baseSeq : 0;
    await c.update('showChanges', on, target);
    if (!on || !st || !st.ready || !this.panels.has(st)) return;
    if (st.baseSeq === prevSeq) this.refreshBase(st);
    while (st.basePromise) await st.basePromise;
    if (!this.panels.has(st)) return;
    // nothing on the page to say why nothing is marked: say it here
    const rawRef = c.get('changesBase', 'HEAD');
    const name = path.basename(st.document.uri.fsPath), ref = (typeof rawRef === 'string' ? rawRef.trim() : rawRef) || 'HEAD';
    const commit = ref === 'HEAD' ? 'the last commit' : ref;
    const why = {
      repo: `${name} is not in a git repository, so there is no commit to compare it with.`,
      git: 'git was not found, so there is no commit to compare with.',
      trust: 'git refused to read this repository (dubious ownership; add it to safe.directory).',
      ref: `"${ref}" (texEye.changesBase) is not a revision git can read.`,
      commit: ref === 'HEAD' ? 'This repository has no commit yet.' : `This repository has no commit named ${ref}.`,
      file: `${name} is not in ${commit}: all of it is new.`,
    }[st.baseWhy] || (st.base === normText(st.document) ? `${name} is as it was at ${commit}.` : null);
    if (why) vscode.window.setStatusBarMessage('TeX Eye: ' + why, 8000);
  }

  // ---- keeping the visual pane and a text editor on the same document aligned

  onTextSelection(e) {
    if (!e.selections.length || e.textEditor !== vscode.window.activeTextEditor) return;
    if (!vscode.workspace.getConfiguration('texEye').get('followCursor', true)) return;
    for (const st of this.panels) {
      if (st.document !== e.textEditor.document || !st.ready || st.panel.active || !st.panel.visible) continue;
      const offset = normOffset(st.document, e.selections[0].active);
      if (st.followTimer) clearTimeout(st.followTimer);
      st.followTimer = setTimeout(() => { st.followTimer = null; if (this.panels.has(st)) st.panel.webview.postMessage({ type: 'command', name: 'follow', offset }); }, 80);
    }
  }

  revealInTextEditors(st, offset) {
    if (!Number.isFinite(offset)) return;
    const editors = vscode.window.visibleTextEditors.filter((ed) => ed.document === st.document);
    if (!editors.length) return;
    const norm = normText(st.document);
    const pos = positioner(st.document, norm)(Math.max(0, Math.min(Math.floor(offset), norm.length)));
    const range = new vscode.Range(pos, pos);
    for (const ed of editors) ed.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  async showSource() {
    const st = this.activePanel();
    if (!st) return;
    const norm = normText(st.document);
    const raw = Number.isFinite(st.cursor) ? st.cursor : 0;
    const pos = positioner(st.document, norm)(Math.max(0, Math.min(Math.floor(raw), norm.length)));
    await vscode.window.showTextDocument(st.document, { viewColumn: vscode.ViewColumn.Beside, selection: new vscode.Range(pos, pos) });
  }

  async openRelative(st, rel) {
    if (typeof rel !== 'string' || !rel || st.document.uri.scheme !== 'file') return;
    const dir = path.dirname(st.document.uri.fsPath);
    const roots = [st.rootDir, dir, ...(vscode.workspace.workspaceFolders || []).map((f) => (f.uri.scheme === 'file' ? f.uri.fsPath : null))].filter(Boolean);
    const cands = [];
    if (hasOwn(st.inputFiles, rel)) cands.push(st.inputFiles[rel]);
    for (const base of st.rootDir && pathKey(st.rootDir) !== pathKey(dir) ? [st.rootDir, dir] : [dir]) {
      for (const name of [rel, rel + '.tex']) cands.push(path.resolve(base, name));
    }
    for (const p of new Set(cands)) {
      const pk = pathKey(p);
      const known = st.inputFileSet.has(pk) || st.preambleFileSet.has(pk);
      if (!known && !roots.some((r) => isInsideDir(p, r)) && (path.isAbsolute(rel) || !/\.tex$/i.test(p))) continue;
      try { if (!(await fs.promises.stat(p)).isFile()) continue; } catch { continue; }
      const uri = vscode.Uri.file(p);
      if (/\.(?:tex|md|markdown)$/i.test(p)) await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE);
      else await vscode.commands.executeCommand('vscode.open', uri);
      return;
    }
    vscode.window.showWarningMessage(`TeX Eye: cannot find ${rel}`);
  }

  activePanel() {
    for (const st of this.panels) if (st.panel.active) return st;
    return this.lastActive && this.panels.has(this.lastActive) ? this.lastActive : [...this.panels][0];
  }

  command(name) {
    const st = this.activePanel();
    if (st) st.panel.webview.postMessage({ type: 'command', name });
  }

  debug(payload) {
    const st = this.activePanel();
    if (!st || !st.ready) return Promise.resolve(null);
    const id = ++this.debugId;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.debugWaiters.delete(id); resolve(null); }, 8000);
      this.debugWaiters.set(id, { st, finish: (r) => { clearTimeout(timer); resolve(r); } });
      st.panel.webview.postMessage(Object.assign({ type: 'debug', id }, payload));
    });
  }
}

module.exports = { activate, deactivate };
