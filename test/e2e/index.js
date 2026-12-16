// Runs inside a throwaway VS Code instance (see run.sh). Exercises the custom editor end to end.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dbg = (payload) => vscode.commands.executeCommand('texEye._debug', payload);

async function run() {
  const out = process.env.TV_E2E_OUT;
  const results = [];
  const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); };
  let fatal = null;
  try {
    const file = process.env.TV_E2E_FILE;
    const uri = vscode.Uri.file(file);
    const original = fs.readFileSync(file, 'utf8');
    const pkg = require('../../package.json');
    const ext = vscode.extensions.getExtension(`${pkg.publisher}.${pkg.name}`);
    check('extension found', !!ext);
    await ext.activate();
    await vscode.commands.executeCommand('vscode.openWith', uri, 'texEye.editor');
    const doc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === uri.fsPath);
    check('document opened', !!doc);

    let st = null;
    for (let i = 0; i < 60 && !(st && st.math > 0); i++) { await sleep(500); st = await dbg({ op: 'state' }); }
    check('webview ready and math rendered', st && st.math > 0, st && { math: st.math, katex: st.katex, mathErrors: st.mathErrors, fonts: st.fontsLoaded, errors: st.errors });
    check('KaTeX fonts loaded', st && st.fontsLoaded > 0, st && st.fontsLoaded);
    check('no script errors', st && st.errors.length === 0, st && st.errors);
    check('webview text equals document', st && st.text === doc.getText());

    // figure (PDF through pdf.js inside the real webview sandbox)
    const figAt = original.indexOf('\\includegraphics');
    if (figAt >= 0) {
      const near = original.lastIndexOf('\n\n', figAt);
      await dbg({ op: 'select', at: near });
      let fs2 = null;
      for (let i = 0; i < 30; i++) { await sleep(500); fs2 = await dbg({ op: 'state' }); if (fs2 && (fs2.figures > 0 || fs2.figureErrors.length)) break; }
      check('PDF figure rendered', fs2 && fs2.figures > 0, fs2 && { figures: fs2.figures, figureErrors: fs2.figureErrors, stats: fs2.figureStats, errors: fs2.errors });
    }

    // typing in the visual editor reaches the document
    const at = original.indexOf('There are $n');
    st = await dbg({ op: 'type', at, text: 'ZZZ ', flush: true, wait: 400 });
    check('typed text reaches document', doc.getText().slice(at, at + 4) === 'ZZZ ' && doc.getText().length === original.length + 4);
    check('document is dirty after edit', doc.isDirty);
    check('webview in sync after typing', st && !st.pending && st.text === doc.getText());

    // undo goes through VS Code's undo stack and comes back to the webview
    await vscode.commands.executeCommand('undo');
    await sleep(400);
    st = await dbg({ op: 'state' });
    check('undo restores document', doc.getText() === original, { len: doc.getText().length, want: original.length });
    check('webview follows undo', st && st.text === original);
    await vscode.commands.executeCommand('redo');
    await sleep(400);
    st = await dbg({ op: 'state' });
    check('redo reapplies', doc.getText().slice(at, at + 4) === 'ZZZ ' && st && st.text === doc.getText());
    await vscode.commands.executeCommand('undo');
    await sleep(300);

    // an edit made elsewhere (text editor, Claude, git) shows up in the visual editor
    const e1 = new vscode.WorkspaceEdit();
    e1.insert(uri, doc.positionAt(at), 'REMOTE ');
    await vscode.workspace.applyEdit(e1);
    await sleep(400);
    st = await dbg({ op: 'state' });
    check('remote edit reaches webview', st && st.text === doc.getText() && st.text.includes('REMOTE There are $n'));

    // concurrent: unsent local typing + a remote edit elsewhere; both must land exactly once
    const tailAt = doc.getText().indexOf('\\section{What to try in the editor}');
    dbg({ op: 'type', at: tailAt, text: 'LOCAL' }); // not flushed: sits in the 250 ms batch window
    await sleep(30);
    const e2 = new vscode.WorkspaceEdit();
    e2.insert(uri, doc.positionAt(10), 'XY');
    await vscode.workspace.applyEdit(e2);
    await sleep(1500);
    st = await dbg({ op: 'state' });
    const t = doc.getText();
    const count = (s, n) => s.split(n).length - 1;
    check('concurrent edits merge exactly once', count(t, 'LOCAL') === 1 && count(t, 'XY') >= 1 && t.slice(10, 12) === 'XY' && t.includes('LOCAL\\section{What to try in the editor}'),
      { local: count(t, 'LOCAL'), at10: t.slice(10, 12) });
    check('webview in sync after concurrent edits', st && !st.pending && st.text === t);

    // rapid typing: many small edits in a row, then compare
    const base = doc.getText().indexOf('LOCAL') + 5;
    for (let i = 0; i < 25; i++) { dbg({ op: 'type', text: String(i % 10), at: base + i }); await sleep(15); }
    await sleep(1200);
    st = await dbg({ op: 'state' });
    check('rapid typing arrives intact', doc.getText().includes('LOCAL0123456789012345678901234\\section'), doc.getText().slice(base - 5, base + 40));
    check('webview in sync after rapid typing', st && !st.pending && st.text === doc.getText());

    // source-mode toggle
    await vscode.commands.executeCommand('texEye.toggleSource');
    await sleep(300);
    st = await dbg({ op: 'state' });
    check('source mode hides widgets', st && st.source === true && st.math === 0);
    await vscode.commands.executeCommand('texEye.toggleSource');

    // revert: file on disk must be untouched by all of the above
    await vscode.commands.executeCommand('workbench.action.files.revert');
    await sleep(500);
    st = await dbg({ op: 'state' });
    check('revert restores original', doc.getText() === original && !doc.isDirty);
    check('webview follows revert', st && st.text === original);
    check('file on disk unchanged', fs.readFileSync(file, 'utf8') === original);

    // changes since the last commit, against a real repository (run.sh commits the file): the committed text is
    // read with git, typing is marked against it, and a commit made outside VS Code moves the comparison along
    const commit = (msg) => require('child_process').execFileSync('git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-a', '-m', msg], { cwd: path.dirname(file) });
    check('changes: off until asked for', st && st.changes && !st.changes.base, st && st.changes);
    await vscode.commands.executeCommand('texEye.toggleChanges');
    for (let i = 0; i < 30; i++) { await sleep(300); st = await dbg({ op: 'state' }); if (st && st.changes.base) break; }
    check('changes: the command turns the setting on', vscode.workspace.getConfiguration('texEye').get('showChanges') === true);
    check('changes: the committed text is read, and the file does not differ from it', st && st.changes.base && st.changes.count === 0, st && st.changes);
    st = await dbg({ op: 'type', at, text: 'NEWWORD ', flush: true, wait: 500 });
    check('changes: what is typed is marked as added', st && st.changes.count === 1 && st.changes.ins.join('').includes('NEWWORD') && st.changes.bars.length === 1, st && st.changes);
    await doc.save();
    commit('second');
    for (let i = 0; i < 40; i++) { await sleep(300); st = await dbg({ op: 'state' }); if (st && st.changes.count === 0) break; }
    check('changes: after a commit made outside, nothing is marked', st && st.changes.base && st.changes.count === 0 && st.changes.ins.length === 0, st && st.changes);
    st = await dbg({ op: 'type', at, to: at + 8, text: '', flush: true, wait: 500 });
    check('changes: what is taken out is struck through where it stood', st && st.changes.count === 1 && st.changes.del.join('').includes('NEWWORD'), st && st.changes);
    await vscode.workspace.getConfiguration('texEye').update('changesBase', 'HEAD~1', vscode.ConfigurationTarget.Global);
    for (let i = 0; i < 30; i++) { await sleep(300); st = await dbg({ op: 'state' }); if (st && st.changes.count === 0) break; }
    check('changes: compared with the commit before instead, the file is as it was', st && st.changes.base && st.changes.count === 0, st && st.changes);
    await vscode.workspace.getConfiguration('texEye').update('changesBase', undefined, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('texEye.toggleChanges');
    for (let i = 0; i < 20; i++) { await sleep(300); st = await dbg({ op: 'state' }); if (st && !st.changes.base) break; }
    check('changes: the command turns it off again', st && !st.changes.base && st.changes.del.length === 0 && vscode.workspace.getConfiguration('texEye').get('showChanges') === false, st && st.changes);
    await doc.save();          // the file is as it started; the later checks build on that
    check('changes: the file itself was never touched by the view', fs.readFileSync(file, 'utf8') === original);

    // a sub-file gets macros from its root's preamble, labels from the .aux, citations from the .bib
    const dir = path.dirname(file);
    fs.writeFileSync(path.join(dir, 'root.tex'), '\\documentclass{article}\n\\newcommand{\\foo}{\\alpha^{2}}\n\\begin{document}\n\\input{sub}\n\\bibliography{refs}\n\\end{document}\n');
    fs.writeFileSync(path.join(dir, 'root.aux'), '\\relax\n\\newlabel{eq:elsewhere}{{7}{1}{}{equation.7}{}}\n');
    fs.writeFileSync(path.join(dir, 'refs.bib'), '@book{knuth1984,\n  author = {Knuth, Donald E.},\n  title = {The {\\TeX}book},\n  year = 1984\n}\n@article{ab2020, author = "Ann Able and Bo von Baker and Cy Chan", year = {2020}}\n');
    const sub = path.join(dir, 'sub.tex');
    fs.writeFileSync(sub, 'A formula $\\foo + 1$, a reference \\eqref{eq:elsewhere}, and \\citet{knuth1984} with \\citep{ab2020}.\n');
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(sub), 'texEye.editor');
    let ss = null;
    for (let i = 0; i < 30; i++) {
      await sleep(400);
      ss = await dbg({ op: 'state' });
      if (ss && ss.text.startsWith('A formula') && ss.math === 1 && ss.mathErrors === 0 && ss.refs[0] === '(7)' && ss.cites.length === 2 && !ss.cites.includes('knuth1984')) break;
    }
    check('sub-file: macro from the root preamble', ss && ss.math === 1 && ss.mathErrors === 0, ss && { math: ss.math, mathErrors: ss.mathErrors });
    check('sub-file: label resolved from .aux', ss && ss.refs[0] === '(7)', ss && ss.refs);
    check('sub-file: citations resolved from .bib', ss && ss.cites[0] === 'Knuth (1984)' && ss.cites[1] === '(Able et al., 2020)', ss && ss.cites);

    // a preamble split over files: a macro two \\input's away, a bibliography named in a package
    // kept beside the document, and the view following the macro file as a script rewrites it
    fs.mkdirSync(path.join(dir, 'macros'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'style'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'macros', 'coefficients.tex'), '\\input{macros/reg_coef.txt}\n');
    const coef = path.join(dir, 'macros', 'reg_coef.txt');
    fs.writeFileSync(coef, '\\newcommand{\\CoefThree}{$0.191$}\n');
    fs.writeFileSync(path.join(dir, 'style', 'references.sty'), '\\RequirePackage[style=apa]{biblatex}\n\\addbibresource{refs.bib}\n');
    const split = path.join(dir, 'split.tex');
    fs.writeFileSync(split, '\\documentclass{article}\n\\usepackage{style/references}\n\\input{macros/coefficients.tex}\n\\begin{document}\nOur estimate is \\CoefThree{} \\parencite{knuth1984}.\n\\end{document}\n');
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(split), 'texEye.editor');
    let ps = null;
    for (let i = 0; i < 30; i++) {
      await sleep(400);
      ps = await dbg({ op: 'state' });
      if (ps && ps.text.includes('\\CoefThree') && ps.katex === 1 && ps.cites[0] === '(Knuth, 1984)') break;
    }
    check('split preamble: macro from a nested \\input', ps && ps.katex === 1 && ps.mathErrors === 0, ps && { katex: ps.katex, mathErrors: ps.mathErrors });
    check('split preamble: bibliography named in a local package', ps && ps.cites[0] === '(Knuth, 1984)', ps && ps.cites);
    fs.writeFileSync(coef, '\\newcommand{\\CoefThree}{$0.191$ ($0.02$)}\n');
    for (let i = 0; i < 30 && !(ps && ps.katex === 2); i++) { await sleep(400); ps = await dbg({ op: 'state' }); }
    check('split preamble: the view follows the macro file as it is rewritten', ps && ps.katex === 2, ps && ps.katex);

    // a TikZ picture, drawn by the bundled engine inside the real webview: its sandbox, its content-security policy
    // and its resource service are what the headless run cannot stand in for. Off until the setting says so.
    const tikz = path.join(dir, 'tikz.tex');
    fs.writeFileSync(path.join(dir, 'house.sty'), '\\usetikzlibrary{positioning}\n\\definecolor{houseblue}{RGB}{0,57,90}\n');
    fs.writeFileSync(tikz, '\\documentclass{article}\n\\usepackage{tikz,fancyhdr}\n\\usepackage{house}\n\\renewcommand{\\headrulewidth}{0pt}\n\\begin{document}\nA diagram.\n\n'
      + '\\begin{figure}\n  \\centering\n  \\begin{tikzpicture}\n    \\node[draw=houseblue] (a) {Price~up: \\$5};\n    \\node[draw, right=1cm of a] (b) {End};\n    \\draw[->] (a) -- (b);\n  \\end{tikzpicture}\n  \\caption{Route}\n\\end{figure}\n\nAfter it.\n\\end{document}\n');
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(tikz), 'texEye.editor');
    let ts = null;
    for (let i = 0; i < 20; i++) { await sleep(400); ts = await dbg({ op: 'state' }); if (ts && ts.text.includes('Price~up') && ts.captions.length) break; }
    await sleep(1500);
    ts = await dbg({ op: 'state' });
    check('TikZ: nothing is drawn while the setting is off', ts && ts.tikzPreview === false && ts.tikzPictures === 0, ts && { on: ts.tikzPreview, pictures: ts.tikzPictures });
    await vscode.workspace.getConfiguration('texEye').update('tikzPreview', true, vscode.ConfigurationTarget.Global);
    for (let i = 0; i < 60; i++) { await sleep(500); ts = await dbg({ op: 'state' }); if (ts && (ts.tikzPictures > 0 || ts.tikzError)) break; }
    check('TikZ: a picture is drawn in the webview, with a library and a color from a local package', ts && ts.tikzPictures === 1 && !ts.tikzError,
      ts && { on: ts.tikzPreview, pictures: ts.tikzPictures, error: ts.tikzError, errors: ts.errors });
    await vscode.workspace.getConfiguration('texEye').update('tikzPreview', undefined, vscode.ConfigurationTarget.Global);
    for (let i = 0; i < 10 && ts && ts.tikzPictures > 0; i++) { await sleep(300); ts = await dbg({ op: 'state' }); }
    check('TikZ: turning the setting off shows the source again', ts && ts.tikzPictures === 0, ts && ts.tikzPictures);

    // a table kept in its own file is drawn in place, numbered, and redrawn when the file changes;
    // \\bibliography lists the cited entries
    fs.mkdirSync(path.join(dir, 'tables'), { recursive: true });
    const tbl = path.join(dir, 'tables', 'one.tex');
    fs.writeFileSync(tbl, '\\begin{tabular}{lc}\n\\toprule\nA & B \\\\\n\\midrule\n1 & 2 \\\\\n\\bottomrule\n\\end{tabular}\n');
    const host = path.join(dir, 'host.tex');
    fs.writeFileSync(host, '\\documentclass{article}\n\\begin{document}\nSee \\citet{knuth1984}.\n\\appendix\n\\renewcommand{\\thetable}{A\\arabic{table}}\n\\begin{table}\n\\caption{One}\n\\input{tables/one}\n\\end{table}\n\n\\bibliography{refs}\n\\end{document}\n');
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(host), 'texEye.editor');
    let hs = null;
    for (let i = 0; i < 30; i++) {
      await sleep(400);
      hs = await dbg({ op: 'state' });
      if (hs && hs.text.startsWith('\\documentclass') && hs.text.includes('tables/one') && hs.inputTables === 1 && hs.references === 1) break;
    }
    check('\\input table drawn in place', hs && hs.inputTables === 1, hs && { inputTables: hs.inputTables, errors: hs.errors });
    check('caption follows \\appendix and \\thetable', hs && hs.captions[0] === 'Table A1:', hs && hs.captions);
    check('reference list from the .bib file', hs && hs.references === 1, hs && hs.references);
    fs.writeFileSync(tbl, '\\begin{tabular}{lc}\nA & B \\\\\n1 & 2 \\\\\n3 & 4 \\\\\n\\end{tabular}\n');
    let rows = 0;
    for (let i = 0; i < 30 && rows !== 3; i++) {
      await sleep(400);
      rows = (await vscode.commands.executeCommand('texEye._debug', { op: 'state' }) || {}).inputRows || 0;
    }
    check('table redrawn when its file changes on disk', rows === 3, rows);

    // editing a cell of that table writes the other file (and saves it: no editor is open on it)
    await dbg({ op: 'cell', table: 0, row: 1, col: 1, text: '42' });
    let onDisk = '';
    for (let i = 0; i < 30 && !onDisk.includes('1 & 42'); i++) { await sleep(300); onDisk = fs.readFileSync(tbl, 'utf8'); }
    check('cell edit written to the \\input file', onDisk === '\\begin{tabular}{lc}\nA & B \\\\\n1 & 42 \\\\\n3 & 4 \\\\\n\\end{tabular}\n', onDisk);
    const tdoc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === tbl);
    check('the table file is saved, not left dirty', !tdoc || !tdoc.isDirty);
    const hdoc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === host);
    check('the document that \\inputs it is untouched', hdoc && !hdoc.isDirty && hdoc.getText() === fs.readFileSync(host, 'utf8'));
    let cells = [];
    for (let i = 0; i < 20 && !cells.includes('42'); i++) { await sleep(300); cells = ((await dbg({ op: 'state' })) || {}).cells || []; }
    check('the table shows the new value', cells.includes('42') && !cells.includes('2'), cells);
    // a tabular written in the document: the cell edit is an ordinary edit of the document
    const inl = path.join(dir, 'inline.tex');
    fs.writeFileSync(inl, '\\documentclass{article}\n\\begin{document}\n\\begin{tabular}{lc}\nA & B \\\\\n1 & 2 \\\\\n\\end{tabular}\n\\end{document}\n');
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(inl), 'texEye.editor');
    let is = null;
    for (let i = 0; i < 30; i++) { await sleep(300); is = await dbg({ op: 'state' }); if (is && is.text.includes('1 & 2') && is.cells.length === 4) break; }
    await dbg({ op: 'cell', table: 0, row: 1, col: 1, text: '$\\beta$', flush: true, wait: 500 });
    const idoc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === inl);
    check('cell edit of a tabular in the document reaches the document', idoc && idoc.getText().includes('1 & $\\beta$ \\\\') && idoc.isDirty, idoc && idoc.getText());
    await vscode.commands.executeCommand('undo');
    await sleep(400);
    check('undo takes the cell edit back', idoc && idoc.getText().includes('1 & 2 \\\\'), idoc && idoc.getText());
    await vscode.commands.executeCommand('workbench.action.files.revert');

    // saving from the visual editor compiles. LaTeX Workshop builds only while a text editor is the
    // active editor, so TeX Eye runs its recipe (a stand-in that leaves a file, see run.sh)
    const built = path.join(dir, 'tv-built.txt');
    await sleep(1200);
    try { fs.unlinkSync(built); } catch (e) { /* not there */ }
    check('no text editor is active while the visual editor is', vscode.window.activeTextEditor === undefined);
    await dbg({ op: 'type', at: idoc.getText().indexOf('A & B'), text: 'X', flush: true, wait: 400 });
    await idoc.save();
    for (let i = 0; i < 40 && !fs.existsSync(built); i++) await sleep(250);
    const mark = fs.existsSync(built) ? fs.readFileSync(built, 'utf8').trim() : null;
    check('a save from the visual editor runs the LaTeX Workshop recipe', mark === 'inline', mark);
  } catch (e) {
    fatal = String(e && e.stack || e);
  }
  fs.writeFileSync(out, JSON.stringify({ fatal, results }, null, 2));
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  if (fatal || results.some((r) => !r.ok)) throw new Error('e2e failed');
}

module.exports = { run };
