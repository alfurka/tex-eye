// Host-side regression tests (extension.js) against a minimal vscode stand-in:
// overlapping refreshExternal, deferred buildOnSave, fatal applyEdit rejects, and onDocSaved filtering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const cfg = { texEye: {}, 'latex-workshop': {}, git: {} };
const warnings = [];
const openedExternal = [];
const executedCommands = [];
const registeredCommands = [];
const watchers = [];
let applyEditImpl = null;
let applyEditResult = true;

class Uri {
  constructor(scheme, p) { this.scheme = scheme; this.fsPath = p; this.path = p; }
  static file(p) { return new Uri('file', p); }
  static parse(s) { const i = s.indexOf(':'); return new Uri(i >= 0 ? s.slice(0, i) : 'file', s); }
  static joinPath(u, ...s) { return new Uri(u.scheme, path.join(u.fsPath, ...s)); }
  toString() { return this.path.startsWith(this.scheme + ':') ? this.path : `${this.scheme}://${this.fsPath}`; }
}
class Position { constructor(line, character) { this.line = line; this.character = character; } }
const vscode = {
  Uri, Position,
  Range: class { constructor(a, b) { this.start = a; this.end = b; } },
  WorkspaceEdit: class {
    constructor() { this.edits = []; }
    replace(uri, range, text) { this.edits.push({ uri, range, text }); }
  },
  RelativePattern: class { constructor(b, p) { this.base = b; this.pattern = p; } },
  EndOfLine: { LF: 1, CRLF: 2 }, ExtensionMode: { Production: 1, Development: 2, Test: 3 },
  ViewColumn: { Active: 1, Beside: 2 }, ProgressLocation: { Window: 1 },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  TextEditorRevealType: { InCenterIfOutsideViewport: 1 },
  env: { openExternal: async (u) => { openedExternal.push(u.toString()); return true; } },
  window: {
    createOutputChannel: () => ({ appendLine() {}, append() {}, show() {}, dispose() {} }),
    visibleTextEditors: [], activeTextEditor: undefined, tabGroups: { activeTabGroup: {} },
    showWarningMessage: async (m) => { warnings.push(m); }, setStatusBarMessage() {}, showInformationMessage() {},
    registerCustomEditorProvider: (_t, p) => { vscode._provider = p; },
    onDidChangeTextEditorSelection() {}, onDidChangeWindowState() {},
  },
  workspace: {
    getConfiguration: (s) => ({
      get: (k, d) => (cfg[s] && k in cfg[s] ? cfg[s][k] : d),
      inspect: (k) => (cfg._inspect && cfg._inspect[k]) || {},
      update: async (k, v, target) => { cfg._updates.push([s, k, v, target]); },
    }),
    createFileSystemWatcher: (pat) => {
      const w = { pat, disposed: false, onDidChange() {}, onDidCreate() {}, onDidDelete() {}, dispose() { w.disposed = true; } };
      watchers.push(w);
      return w;
    },
    getWorkspaceFolder: () => undefined, workspaceFolders: [], textDocuments: [],
    applyEdit: async (edit) => (applyEditImpl ? applyEditImpl(edit) : applyEditResult),
    onDidChangeTextDocument() {}, onDidSaveTextDocument() {}, onDidChangeConfiguration() {},
  },
  commands: {
    registerCommand(name) { registeredCommands.push(name); return { dispose() {} }; },
    executeCommand: async (name, ...args) => { executedCommands.push([name, ...args]); },
  },
};

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) { return req === 'vscode' ? 'vscode' : origResolve.call(this, req, ...rest); };
require.cache.vscode = { id: 'vscode', filename: 'vscode', loaded: true, exports: vscode };

const project = require(path.join(repo, 'lib/project.js'));
const git = require(path.join(repo, 'lib/git.js'));
const ext = require(path.join(repo, 'extension.js'));
ext.activate({ subscriptions: { push() {} }, extensionUri: Uri.file(repo), extensionMode: vscode.ExtensionMode.Development });
const provider = vscode._provider;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function makeDoc(file, text, eol = 1) {
  const lineStarts = (s) => {
    const out = [0];
    for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) out.push(i + 1);
    return out;
  };
  const doc = {
    uri: Uri.file(file), version: 1, eol, isClosed: false, isDirty: false, fileName: file, _text: text,
    getText(range) {
      if (!range) return doc._text;
      return doc._text.slice(doc.offsetAt(range.start), doc.offsetAt(range.end));
    },
    positionAt(off) {
      const starts = lineStarts(doc._text);
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; }
      return new Position(lo, off - starts[lo]);
    },
    offsetAt(p) {
      const starts = lineStarts(doc._text);
      return starts[Math.min(p.line, starts.length - 1)] + p.character;
    },
    save: async () => { doc.isDirty = false; return true; },
  };
  return doc;
}
async function openPanel(file, text, docArg = null) {
  const out = [];
  const panel = {
    active: true, visible: true,
    webview: {
      cspSource: 'x', asWebviewUri: (u) => u,
      postMessage: (m) => { out.push(m); return Promise.resolve(true); },
      onDidReceiveMessage: () => ({ dispose() {} }),
    },
    onDidChangeViewState: () => ({ dispose() {} }),
    onDidDispose: (f) => { panel.close = f; },
  };
  const d = docArg || makeDoc(file, text);
  await provider.resolveCustomTextEditor(d, panel);
  const st = [...provider.panels].find((s) => s.panel === panel);
  st.ready = true;
  return { st, doc: d, panel, out, close: () => panel.close() };
}

test('refreshExternal discards stale overlapping results', async () => {
  const orig = project.gatherExternal;
  const resolvers = [];
  project.gatherExternal = () => new Promise((resolve) => { resolvers.push(resolve); });
  const p = await openPanel('/tmp/overlap/main.tex', '\\documentclass{article}\\begin{document}\\end{document}');
  try {
    const r1 = provider.refreshExternal(p.st);
    const r2 = provider.refreshExternal(p.st);
    assert.equal(resolvers.length, 2);
    // Newer finishes first, older finishes second: only newer must be posted.
    resolvers[1]({ aux: { lbl: '2' }, bib: {}, rootPreamble: '', inputs: {}, inputFiles: {}, preambleFiles: [], rootDir: '/tmp/overlap' });
    await r2;
    resolvers[0]({ aux: { lbl: '1' }, bib: {}, rootPreamble: '', inputs: {}, inputFiles: {}, preambleFiles: [], rootDir: '/tmp/overlap' });
    await r1;
    const msgs = p.out.filter((m) => m.type === 'external');
    assert.equal(msgs.length, 1);
    assert.deepEqual(msgs[0].data.aux, { lbl: '2' });
  } finally {
    project.gatherExternal = orig;
    p.close();
  }
});

test('applyEdit marks read-only refusal fatal, warns once, and resets after success', async () => {
  warnings.length = 0;
  const p = await openPanel('/tmp/ro/main.tex', 'hello');
  try {
    applyEditResult = false;
    await provider.applyEdit(p.st, { seq: 1, baseVersion: 1, changes: [{ from: 0, to: 1, insert: 'H' }] });
    await provider.applyEdit(p.st, { seq: 2, baseVersion: 1, changes: [{ from: 0, to: 1, insert: 'H' }] });
    const rejs = p.out.filter((m) => m.type === 'reject');
    assert.equal(rejs.length, 2);
    assert.equal(rejs[0].fatal, true);
    assert.equal(rejs[1].fatal, true);
    assert.equal(warnings.length, 1);

    // Version mismatch is non-fatal (can be rebased).
    await provider.applyEdit(p.st, { seq: 3, baseVersion: 99, changes: [{ from: 0, to: 1, insert: 'H' }] });
    assert.equal(p.out.filter((m) => m.type === 'reject')[2].fatal, undefined);

    // Out-of-bounds range is fatal.
    await provider.applyEdit(p.st, { seq: 4, baseVersion: 1, changes: [{ from: 0, to: 999, insert: 'H' }] });
    assert.equal(p.out.filter((m) => m.type === 'reject')[3].fatal, true);

    // After a successful edit, readOnlyWarned resets.
    applyEditResult = true;
    await provider.applyEdit(p.st, { seq: 5, baseVersion: 1, changes: [{ from: 0, to: 1, insert: 'H' }] });
    applyEditResult = false;
    await provider.applyEdit(p.st, { seq: 6, baseVersion: 1, changes: [{ from: 0, to: 1, insert: 'H' }] });
    assert.equal(warnings.length, 2);
  } finally {
    applyEditResult = true;
    p.close();
  }
});

test('buildOnSave defers a build inside autoBuild.interval, and manual build clears the pending timer', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-host-build-'));
  const main = path.join(tmp, 'main.tex');
  const p = await openPanel(main, '\\documentclass{article}\\begin{document}x\\end{document}');
  const origBuild = provider.build.bind(provider);
  const builds = [];
  provider.build = async (st, auto) => { builds.push({ st, auto }); };
  cfg.texEye = { buildOnSave: true };
  cfg['latex-workshop'] = { 'latex.autoBuild.run': 'onFileChange', 'latex.autoBuild.interval': 120 };
  try {
    provider.lastBuild = Date.now();
    provider.building = null;
    provider.buildOnSave(p.doc);
    assert.equal(builds.length, 0);
    assert.ok(provider.buildTimer, 'deferred timer should be scheduled');
    await sleep(180);
    assert.equal(builds.length, 1);
    assert.equal(builds[0].auto, true);

    // A manual build clears any pending deferred timer.
    provider.lastBuild = Date.now();
    provider.buildOnSave(p.doc);
    assert.ok(provider.buildTimer);
    provider.build = origBuild;
    // Call real build() with missing recipe so it returns immediately after clearing buildTimer.
    cfg['latex-workshop'] = { 'latex.autoBuild.run': 'onFileChange', 'latex.autoBuild.interval': 120 };
    await provider.build(p.st, true);
    assert.equal(provider.buildTimer, null);
  } finally {
    if (provider.buildTimer) { clearTimeout(provider.buildTimer); provider.buildTimer = null; }
    provider.build = origBuild;
    cfg.texEye = {}; cfg['latex-workshop'] = {};
    p.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('onDocSaved refreshes only related panels (same project or \\input) and skips unrelated folders', async () => {
  const pA = await openPanel('/tmp/projA/main.tex', '');
  const pB = await openPanel('/tmp/projB/other.tex', '');
  pA.st.rootDir = '/tmp/projA';
  pB.st.rootDir = '/tmp/projB';
  pA.st.inputFileSet = new Set([path.resolve('/tmp/shared/tab.tex')]);
  const scheduled = [];
  const origSched = provider.scheduleRefresh.bind(provider);
  provider.scheduleRefresh = (st) => { scheduled.push(st); };
  cfg.texEye = { buildOnSave: false };
  try {
    provider.onDocSaved(makeDoc('/tmp/projA/sec/intro.tex', ''));
    assert.deepEqual(scheduled, [pA.st]);
    scheduled.length = 0;
    provider.onDocSaved(makeDoc('/tmp/shared/tab.tex', ''));
    assert.deepEqual(scheduled, [pA.st]);
    scheduled.length = 0;
    provider.onDocSaved(makeDoc('/tmp/unrelated/x.tex', ''));
    assert.deepEqual(scheduled, []);
  } finally {
    provider.scheduleRefresh = origSched;
    cfg.texEye = {};
    pA.close();
    pB.close();
  }
});

test('CRLF positioner and normOffset map LF webview offsets to and from CRLF positions', async () => {
  const doc = makeDoc('/tmp/crlf/main.tex', 'ab\r\ncd\r\nef', vscode.EndOfLine.CRLF);
  const p = await openPanel(doc.fileName, '', doc);
  const seenRanges = [];
  applyEditImpl = (edit) => {
    for (const e of edit.edits) {
      seenRanges.push(e.range);
      const from = doc.offsetAt(e.range.start), to = doc.offsetAt(e.range.end);
      doc._text = doc._text.slice(0, from) + e.text + doc._text.slice(to);
    }
    doc.version++;
    return true;
  };
  try {
    // LF string is "ab\ncd\nef": offset 3..5 is "cd", offset 6..8 is "ef".
    await provider.applyEdit(p.st, { seq: 1, baseVersion: 1, changes: [{ from: 3, to: 5, insert: 'CD' }] });
    assert.deepEqual([seenRanges[0].start.line, seenRanges[0].start.character], [1, 0]);
    assert.deepEqual([seenRanges[0].end.line, seenRanges[0].end.character], [1, 2]);
    assert.equal(doc._text, 'ab\r\nCD\r\nef');

    // normOffset via ready message with a visible text editor at line 2, char 1 ("f" -> LF offset 7).
    vscode.window.visibleTextEditors = [{ document: doc, selection: { active: new Position(2, 1) } }];
    p.out.length = 0;
    provider.onMessage(p.st, { type: 'ready' });
    const init = p.out.find((m) => m.type === 'init');
    assert.equal(init.cursor, 7);
    assert.equal(init.text, 'ab\nCD\nef');
  } finally {
    applyEditImpl = null;
    vscode.window.visibleTextEditors = [];
    p.close();
  }
});

test('openRelative guards path traversal outside project roots while allowing in-root and known inputs', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-host-open-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const proj = path.join(tmp, 'proj');
  fs.mkdirSync(proj, { recursive: true });
  const main = path.join(proj, 'main.tex');
  const inside = path.join(proj, 'note.txt');
  const outsideTxt = path.join(tmp, 'secret.txt');
  const outsideTex = path.join(tmp, 'shared.tex');
  fs.writeFileSync(main, '');
  fs.writeFileSync(inside, 'ok');
  fs.writeFileSync(outsideTxt, 'nope');
  fs.writeFileSync(outsideTex, 'tex');

  const p = await openPanel(main, '');
  p.st.rootDir = proj;
  warnings.length = 0;
  executedCommands.length = 0;
  try {
    // Non-tex file outside root via traversal is blocked.
    await provider.openRelative(p.st, '../secret.txt');
    assert.equal(executedCommands.length, 0);
    assert.equal(warnings.length, 1);

    // Absolute path outside root is blocked even for .tex.
    await provider.openRelative(p.st, outsideTex);
    assert.equal(executedCommands.length, 0);
    assert.equal(warnings.length, 2);

    // In-root non-tex file opens with vscode.open.
    await provider.openRelative(p.st, 'note.txt');
    assert.equal(executedCommands.length, 1);
    assert.equal(executedCommands[0][0], 'vscode.open');
    assert.equal(executedCommands[0][1].fsPath, inside);

    // Known input file outside root is allowed and opens with vscode.openWith.
    p.st.inputFiles = { '../shared.tex': outsideTex };
    p.st.inputFileSet = new Set([path.resolve(outsideTex)]);
    await provider.openRelative(p.st, '../shared.tex');
    assert.equal(executedCommands.length, 2);
    assert.equal(executedCommands[1][0], 'vscode.openWith');
    assert.equal(executedCommands[1][1].fsPath, outsideTex);
  } finally {
    p.close();
  }
});

test('openExternal allows https:// and mailto: and rejects javascript: and file:', async () => {
  const p = await openPanel('/tmp/ext/main.tex', '');
  openedExternal.length = 0;
  try {
    for (const url of ['https://example.com/a', 'mailto:hi@example.com', 'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x']) {
      provider.onMessage(p.st, { type: 'openExternal', url });
    }
    assert.deepEqual(openedExternal, ['https://example.com/a', 'mailto:hi@example.com']);
  } finally {
    p.close();
  }
});

test('refreshExternal sets rootBaseUri, extends localResourceRoots, and manages rootWatch lifecycle', async () => {
  const orig = project.gatherExternal;
  let nextRoot = '/tmp/proj';
  project.gatherExternal = async () => ({ aux: {}, bib: {}, rootPreamble: '', inputs: {}, inputFiles: {}, preambleFiles: [], rootDir: nextRoot });
  const p = await openPanel('/tmp/proj/sections/ch1.tex', '');
  try {
    await provider.refreshExternal(p.st);
    const msg1 = p.out.filter((m) => m.type === 'external').at(-1);
    assert.equal(msg1.data.rootBaseUri, Uri.file('/tmp/proj').toString());
    assert.ok(p.panel.webview.options.localResourceRoots.some((u) => u.fsPath === '/tmp/proj'));
    const firstWatch = p.st.rootWatch;
    assert.ok(firstWatch && !firstWatch.disposed);

    // Switching rootDir back to docDir clears rootBaseUri and disposes rootWatch.
    nextRoot = '/tmp/proj/sections';
    await provider.refreshExternal(p.st);
    const msg2 = p.out.filter((m) => m.type === 'external').at(-1);
    assert.equal(msg2.data.rootBaseUri, '');
    assert.equal(firstWatch.disposed, true);
    assert.equal(p.st.rootWatch, null);
  } finally {
    project.gatherExternal = orig;
    p.close();
  }
});

test('docQueues serializes edits across panels on the same doc and buildCommand drains pending edits', async () => {
  const doc = makeDoc('/tmp/q/main.tex', 'ab');
  const p1 = await openPanel(doc.fileName, '', doc);
  const p2 = await openPanel(doc.fileName, '', doc);
  const order = [];
  let releaseFirst;
  const firstHold = new Promise((r) => { releaseFirst = r; });
  applyEditImpl = async (edit) => {
    const text = edit.edits[0].text;
    order.push('start:' + text);
    if (text === 'A') await firstHold;
    doc._text = text + doc._text.slice(1);
    doc.version++;
    doc.isDirty = true;
    order.push('end:' + text);
    return true;
  };
  const origBuild = provider.build.bind(provider);
  provider.build = async () => { order.push('build:' + doc._text); };
  try {
    provider.onMessage(p1.st, { type: 'edit', seq: 1, baseVersion: 1, changes: [{ from: 0, to: 1, insert: 'A' }] });
    provider.onMessage(p2.st, { type: 'edit', seq: 1, baseVersion: 2, changes: [{ from: 0, to: 1, insert: 'B' }] });
    await sleep(10);
    // Second panel's edit must wait until first panel's edit finishes.
    assert.deepEqual(order, ['start:A']);
    const buildP = provider.buildCommand();
    releaseFirst();
    await buildP;
    assert.deepEqual(order, ['start:A', 'end:A', 'start:B', 'end:B', 'build:Bb']);
    assert.equal(doc.isDirty, false);
  } finally {
    applyEditImpl = null;
    provider.build = origBuild;
    p1.close();
    p2.close();
  }
});

test('git.path array picks the first existing binary', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-host-git-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const fakeGit = path.join(tmp, 'fake-git');
  fs.writeFileSync(fakeGit, '');
  const origBase = git.baseText;
  let seenBin = null;
  git.baseText = async (_file, _ref, bin) => { seenBin = bin; return { text: null, why: 'repo' }; };
  cfg.texEye = { showChanges: true };
  cfg.git = { path: [path.join(tmp, 'missing-git'), fakeGit] };
  const p = await openPanel(path.join(tmp, 'a.tex'), 'x');
  try {
    await provider.refreshBase(p.st);
    assert.equal(seenBin, fakeGit);
  } finally {
    git.baseText = origBase;
    cfg.texEye = {};
    cfg.git = {};
    p.close();
  }
});

test('CSP mediaRoot escapes commas and spaces in extension media URI', () => {
  const html = provider.html({
    cspSource: 'vscode-webview://origin',
    asWebviewUri: (u) => ({ toString: () => `https://file+.vscode-resource.vscode-cdn.net/Users/a,b c/${path.basename(u.fsPath)}` }),
  });
  const m = html.match(/script-src 'wasm-unsafe-eval' 'nonce-[^']+' ([^;]+);/);
  assert.ok(m, html);
  assert.equal(m[1], 'https://file+.vscode-resource.vscode-cdn.net/Users/a%2Cb%20c/media/');
  assert.ok(!m[1].includes(','));
});

test('texEye._debug command is registered in Development mode and omitted in Production mode', () => {
  const check = (mode) => {
    registeredCommands.length = 0;
    const subs = [];
    ext.activate({ subscriptions: subs, extensionUri: Uri.file(repo), extensionMode: mode });
    const has = registeredCommands.includes('texEye._debug');
    ext.deactivate();
    return has;
  };
  try {
    assert.equal(check(vscode.ExtensionMode.Production), false);
    assert.equal(check(vscode.ExtensionMode.Development), true);
  } finally {
    vscode._provider = provider;
  }
});

test('sourceState syncs texEye.sourceMode context key and active toolbar icon SVGs exist', () => {
  executedCommands.length = 0;
  const panel = { active: true };
  const doc = makeDoc('/tmp/source-toggle.tex', 'Hello\n');
  const st = { document: doc, panel, ready: true, source: false, disposables: [] };
  provider.panels.add(st);
  provider.lastActive = st;
  try {
    provider.onMessage(st, { type: 'sourceState', source: true });
    assert.equal(st.source, true);
    assert.deepEqual(executedCommands.at(-1), ['setContext', 'texEye.sourceMode', true]);
    provider.onMessage(st, { type: 'sourceState', source: false });
    assert.deepEqual(executedCommands.at(-1), ['setContext', 'texEye.sourceMode', false]);
    provider.onMessage(st, { type: 'sourceState', source: true });
    provider.disposePanel(st);
    assert.deepEqual(executedCommands.at(-1), ['setContext', 'texEye.sourceMode', false]);
  } finally {
    provider.panels.delete(st);
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  const cmds = new Map(pkg.contributes.commands.map((c) => [c.command, c]));
  for (const id of ['texEye.toggleChangesActive', 'texEye.toggleSourceActive']) {
    const c = cmds.get(id);
    assert.ok(c && c.icon && c.icon.light && c.icon.dark, `active icon missing for ${id}`);
    assert.ok(fs.existsSync(path.join(repo, c.icon.light)), c.icon.light);
    assert.ok(fs.existsSync(path.join(repo, c.icon.dark)), c.icon.dark);
    const pal = pkg.contributes.menus.commandPalette.find((m) => m.command === id);
    assert.equal(pal?.when, 'false', `${id} must be hidden from commandPalette`);
  }
});

test('setMaxWidth validates 20..200 and updates the active ConfigurationTarget scope', async () => {
  cfg._updates = [];
  cfg._inspect = {};
  const p = await openPanel('/tmp/width/main.tex', 'Hello\n');
  try {
    // Out-of-range and invalid values are ignored.
    for (const bad of [19, 201, NaN, null, 'wide', Infinity]) {
      provider.onMessage(p.st, { type: 'setMaxWidth', maxWidth: bad });
    }
    assert.deepEqual(cfg._updates, []);

    // Valid values round to integer and default to Global scope.
    provider.onMessage(p.st, { type: 'setMaxWidth', maxWidth: 58.4 });
    provider.onMessage(p.st, { type: 'setMaxWidth', maxWidth: 200 });
    assert.deepEqual(cfg._updates, [
      ['texEye', 'maxWidth', 58, vscode.ConfigurationTarget.Global],
      ['texEye', 'maxWidth', 200, vscode.ConfigurationTarget.Global],
    ]);

    // Existing workspace / workspace-folder overrides are updated in place.
    cfg._updates = [];
    cfg._inspect = { maxWidth: { workspaceValue: 50 } };
    provider.onMessage(p.st, { type: 'setMaxWidth', maxWidth: 64 });
    cfg._inspect = { maxWidth: { workspaceValue: 50, workspaceFolderValue: 52 } };
    provider.onMessage(p.st, { type: 'setMaxWidth', maxWidth: 72 });
    assert.deepEqual(cfg._updates, [
      ['texEye', 'maxWidth', 64, vscode.ConfigurationTarget.Workspace],
      ['texEye', 'maxWidth', 72, vscode.ConfigurationTarget.WorkspaceFolder],
    ]);
  } finally {
    cfg._updates = [];
    cfg._inspect = {};
    p.close();
  }
});

