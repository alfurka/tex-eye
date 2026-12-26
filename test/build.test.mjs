// The recipe runner behind build-on-save (lib/build.js): which commands LaTeX Workshop's
// settings turn into for a root file, and how they are run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import build from '../lib/build.js';

const tools = [
  { name: 'latexmk', command: '/Library/TeX/texbin/latexmk', args: ['-xelatex', '-synctex=1', '-interaction=nonstopmode', '-file-line-error', '%DOC%'] },
  { name: 'xelatex', command: 'xelatex', args: ['-synctex=1', '-output-directory=%OUTDIR%', '%DOCFILE_EXT%'], env: { TEXINPUTS: '%DIR%/sty:' } },
  { name: 'biber', command: 'biber', args: ['%DOCFILE%'] },
];
const recipes = [
  { name: 'latexmk (xelatex)', tools: ['latexmk'] },
  { name: 'by hand', tools: ['xelatex', 'biber', 'xelatex'] },
];
const root = path.join(path.sep, 'p', 'paper', 'main.tex');
const dir = path.dirname(root);

test('the first recipe by default; "lastUsed" cannot be known here and means the first too', () => {
  for (const recipeDefault of [undefined, 'first', 'lastUsed']) {
    const p = build.plan(root, { recipes, tools, recipeDefault });
    assert.equal(p.recipe, 'latexmk (xelatex)');
    assert.equal(p.cwd, dir);
    assert.deepEqual(p.steps, [{ name: 'latexmk', command: '/Library/TeX/texbin/latexmk', env: {},
      args: ['-xelatex', '-synctex=1', '-interaction=nonstopmode', '-file-line-error', path.join(dir, 'main').split(path.sep).join('/')] }]);
  }
});

test('a recipe named by latex.recipe.default or by a magic comment; placeholders in arguments and environment', () => {
  const named = build.plan(root, { recipes, tools, recipeDefault: 'by hand', outDir: '%DIR%/build' });
  const out = dir.split(path.sep).join('/') + '/build';
  assert.deepEqual(named.steps.map((s) => s.name), ['xelatex', 'biber', 'xelatex']);
  assert.deepEqual(named.steps[0].args, ['-synctex=1', '-output-directory=' + out, 'main.tex']);
  assert.deepEqual(named.steps[0].env, { TEXINPUTS: dir.split(path.sep).join('/') + '/sty:' });
  assert.deepEqual(named.steps[1].args, ['main']);
  const magic = '% !TEX root = main.tex\n%!LW recipe = by hand\n\\documentclass{article}\n% !LW recipe = ignored, too late\n';
  assert.equal(build.plan(root, { recipes, tools }, magic).recipe, 'by hand');
  assert.equal(build.plan(root, { recipes, tools, magic: false }, magic).recipe, 'latexmk (xelatex)');
  const ex = build.expander(root, { outDir: '%DIR%/out', auxDir: '%OUTDIR%/aux', workspaceDir: path.join(path.sep, 'p') });
  assert.equal(ex('%AUXDIR%|%OUTDIR%|%RELATIVE_DOC%|%UNKNOWN%'), `${dir.split(path.sep).join('/')}/out/aux|${dir.split(path.sep).join('/')}/out|paper/main|%UNKNOWN%`);
});

test('settings that do not describe a build are reported, not run', () => {
  assert.match(build.plan(root, {}).error, /no LaTeX Workshop recipe/);
  assert.match(build.plan(root, { recipes: [{ name: 'r', tools: ['nope'] }], tools }).error, /not defined: nope/);
});

test('steps run in order in the working folder and stop at the first failure', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-build-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const node = (code) => ({ name: 'node', command: process.execPath, args: ['-e', code], env: { TV_MARK: 'x' } });
  const log = [];
  const ok = await build.run({ cwd: tmp, steps: [
    node("require('fs').writeFileSync('a.txt', process.env.TV_MARK); console.log('one')"),
    node("require('fs').appendFileSync('a.txt', 'y'); console.log('two')"),
  ] }, (s) => log.push(s));
  assert.deepEqual(ok, { ok: true });
  assert.equal(fs.readFileSync(path.join(tmp, 'a.txt'), 'utf8'), 'xy');
  assert.ok(log.join('').includes('one') && log.join('').includes('two'));
  const bad = await build.run({ cwd: tmp, steps: [
    node('process.exit(3)'),
    node("require('fs').writeFileSync('never.txt', '')"),
  ] });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 3);
  assert.ok(!fs.existsSync(path.join(tmp, 'never.txt')));
  const missing = await build.run({ cwd: tmp, steps: [{ name: 'ghost', command: path.join(tmp, 'no-such-program'), args: [], env: {} }] });
  assert.equal(missing.ok, false);
  assert.equal(missing.step, 'ghost');
  assert.ok(missing.error);
});

test('expander handles relative auxDir, single-pass substitution, same-dir RELATIVE_DIR, and empty workspaceDir', () => {
  const dirSlash = dir.split(path.sep).join('/');
  assert.equal(build.expander(root, { outDir: '%DIR%/build/out', auxDir: '%OUTDIR%/../aux' })('%OUTDIR%|%AUXDIR%'), `${dirSlash}/build/out|${dirSlash}/build/aux`);
  const noWs = build.expander(root, { outDir: '%WORKSPACE_FOLDER%/build', workspaceDir: '' });
  assert.equal(noWs('%OUTDIR%|%RELATIVE_DIR%|%RELATIVE_DOC%'), `${dirSlash}/build|.|main`);
  const sameDir = build.expander(root, { workspaceDir: dir, cwd: dir });
  assert.equal(sameDir('%RELATIVE_DIR%|%RELATIVE_CWD_DIR%'), '.|.');
  const tricky = build.expander(path.join(path.sep, 'p', '%OUTDIR%', 'main.tex'), { outDir: '/tmp/out' });
  assert.equal(tricky('%DIR%|%OUTDIR%'), '/p/%OUTDIR%|/tmp/out');
});

test('magicRecipe handles leading UTF-8 BOM and indented comments', () => {
  assert.equal(build.magicRecipe('\uFEFF% !LW recipe = by hand\n\\documentclass{article}\n'), 'by hand');
  assert.equal(build.magicRecipe('\n  % intro\n\t% !LW recipe = by hand  \r\n\\documentclass{article}\n'), 'by hand');
  assert.equal(build.magicRecipe('\\documentclass{article}\n% !LW recipe = late\n'), undefined);
});

test('run deletes nullish env vars, decodes split UTF-8, guards throwing write, and supports timeout', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-build-edge-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const prev = process.env.TV_DROP_ME;
  process.env.TV_DROP_ME = 'inherited';
  try {
    const p = build.plan(root, {
      recipes: [{ name: 'r', tools: ['t'] }],
      tools: [{ name: 't', command: process.execPath, args: ['-e', 'process.stdout.write(`${"TV_DROP_ME" in process.env}|${"TV_UNDEF" in process.env}|${process.env.TV_KEEP}`)'], env: { TV_DROP_ME: null, TV_UNDEF: undefined, TV_KEEP: '%DOCFILE%' } }],
      cwd: tmp,
    });
    assert.deepEqual(p.steps[0].env, { TV_DROP_ME: null, TV_UNDEF: null, TV_KEEP: 'main' });
    const out = [];
    assert.deepEqual(await build.run(p, (s) => out.push(s)), { ok: true });
    assert.ok(out.join('').includes('false|false|main'), out.join(''));

    const utf8 = [];
    await build.run({ cwd: tmp, steps: [{ name: 'u', command: process.execPath, args: ['-e', 'const b = Buffer.from("€"); process.stdout.write(b.subarray(0, 1)); setTimeout(() => process.stdout.write(b.subarray(1)), 20);'], env: {} }] }, (s) => utf8.push(s));
    assert.ok(utf8.join('').includes('€') && !utf8.join('').includes('\uFFFD'), JSON.stringify(utf8));

    assert.deepEqual(await build.run({ cwd: tmp, steps: [{ name: 'e', command: process.execPath, args: ['-e', 'console.log("hi")'], env: {} }] }, () => { throw new Error('boom'); }), { ok: true });

    const slow = await build.run({ cwd: tmp, steps: [{ name: 'slow', command: process.execPath, args: ['-e', 'setTimeout(() => {}, 10000)'], env: {} }] }, () => {}, { timeout: 100 });
    assert.equal(slow.ok, false);
    assert.equal(slow.step, 'slow');
    assert.match(slow.error, /timed out/i);
  } finally {
    if (prev === undefined) delete process.env.TV_DROP_ME; else process.env.TV_DROP_ME = prev;
  }
});

test('spawnSpec wraps Windows .cmd/.bat tools via cmd.exe with quoted arguments', () => {
  const exe = { command: 'pdflatex.exe', args: ['-interaction=nonstopmode', 'my file.tex'] };
  assert.deepEqual(build.spawnSpec(exe, 'win32'), [exe.command, exe.args, {}]);
  const cmd = { command: 'C:\\Program Files\\TeX\\latexmk.cmd', args: ['-pdf', 'a & b.tex', 'say "hi"', ''] };
  assert.deepEqual(build.spawnSpec(cmd, 'linux'), [cmd.command, cmd.args, {}]);
  const [line, args, extra] = build.spawnSpec(cmd, 'win32');
  assert.equal(line, '"C:\\Program Files\\TeX\\latexmk.cmd" -pdf "a & b.tex" "say ""hi""" ""');
  assert.deepEqual(args, []);
  assert.deepEqual(extra, { shell: true, windowsVerbatimArguments: true });
  const bat = { command: 'build.BAT', args: ['%DOC%'] };
  assert.equal(build.spawnSpec(bat, 'win32')[0], 'build.BAT "%DOC%"');
  assert.equal(build.winQuote('plain-arg.tex'), 'plain-arg.tex');
  assert.equal(build.winQuote(''), '""');
  assert.equal(build.winQuote('C:\\my dir\\'), '"C:\\my dir\\\\"');
  assert.equal(build.winQuote('a \\"b\\'), '"a \\\\""b\\\\"');
  assert.equal(build.winQuote('a\r\nb c'), '"ab c"');
});
