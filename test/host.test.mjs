// Host-side regression tests (extension.js) against a minimal vscode stand-in:
// overlapping refreshExternal, deferred buildOnSave, fatal applyEdit rejects, and onDocSaved filtering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const cfg = { texEye: {}, 'latex-workshop': {} };
const warnings = [];
let applyEditResult = true;

class Uri {
  constructor(scheme, p) { this.scheme = scheme; this.fsPath = p; this.path = p; }
  static file(p) { return new Uri('file', p); }
  static joinPath(u, ...s) { return new Uri(u.scheme, path.join(u.fsPath, ...s)); }
  toString() { return `${this.scheme}://${this.fsPath}`; }
}
class Position { constructor(line, character) { this.line = line; this.character = character; } }
const vscode = {
  Uri, Position,
  Range: class { constructor(a, b) { this.start = a; this.end = b; } },
  WorkspaceEdit: class { replace() {} },
  RelativePattern: class { constructor(b, p) { this.base = b; this.pattern = p; } },
  EndOfLine: { LF: 1, CRLF: 2 }, ViewColumn: {}, ProgressLocation: { Window: 1 }, ConfigurationTarget: {}, TextEditorRevealType: {},
  window: {
    createOutputChannel: () => ({ appendLine() {}, append() {}, show() {}, dispose() {} }),
    visibleTextEditors: [], activeTextEditor: undefined, tabGroups: { activeTabGroup: {} },
    showWarningMessage: async (m) => { warnings.push(m); }, setStatusBarMessage() {}, showInformationMessage() {},
    registerCustomEditorProvider: (_t, p) => { vscode._provider = p; },
    onDidChangeTextEditorSelection() {}, onDidChangeWindowState() {},
  },
  workspace: {
    getConfiguration: (s) => ({ get: (k, d) => (cfg[s] && k in cfg[s] ? cfg[s][k] : d), inspect: () => ({}) }),
    createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, onDidDelete() {}, dispose() {} }),
    getWorkspaceFolder: () => undefined, workspaceFolders: [], textDocuments: [],
    applyEdit: async () => applyEditResult,
    onDidChangeTextDocument() {}, onDidSaveTextDocument() {}, onDidChangeConfiguration() {},
  },
  commands: { registerCommand() {}, executeCommand: async () => {} },
};

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) { return req === 'vscode' ? 'vscode' : origResolve.call(this, req, ...rest); };
require.cache.vscode = { id: 'vscode', filename: 'vscode', loaded: true, exports: vscode };

const project = require(path.join(repo, 'lib/project.js'));
const ext = require(path.join(repo, 'extension.js'));
ext.activate({ subscriptions: { push() {} }, extensionUri: Uri.file(repo) });
const provider = vscode._provider;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function makeDoc(file, text) {
  return {
    uri: Uri.file(file), version: 1, eol: 1, isClosed: false, isDirty: false, fileName: file,
    getText: () => text, positionAt: (o) => new Position(0, o), offsetAt: (p) => p.character,
  };
}
async function openPanel(file, text) {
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
  const d = makeDoc(file, text);
  await provider.resolveCustomTextEditor(d, panel);
  const st = [...provider.panels].find((s) => s.panel === panel);
  st.ready = true;
  return { st, doc: d, out, close: () => panel.close() };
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
