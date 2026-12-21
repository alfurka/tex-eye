// The committed text the view of changes compares with (lib/git.js), against real repositories.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import git from '../lib/git.js';

const sh = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString();
function repo(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tv-git-')));
  sh(dir, 'init', '-q', '-b', 'main');
  for (const rel in files) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), files[rel]); }
  sh(dir, 'add', '-A'); sh(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

test('the text of the last commit, whatever the file holds now', async () => {
  const dir = repo({ 'paper.tex': 'The intervention significantly improves outcomes.\n' });
  fs.writeFileSync(path.join(dir, 'paper.tex'), 'The intervention is positively associated with outcomes.\n');
  assert.deepEqual(await git.baseText(path.join(dir, 'paper.tex')), { text: 'The intervention significantly improves outcomes.\n' });
});

test('a file in a folder of the repository, with a space in its name; line ends as \\n', async () => {
  const dir = repo({ 'sections/my intro.tex': 'one\r\ntwo\r\n' });
  assert.deepEqual(await git.baseText(path.join(dir, 'sections', 'my intro.tex')), { text: 'one\ntwo\n' });
});

test('an earlier commit, a branch, and a name that is neither', async () => {
  const dir = repo({ 'a.tex': 'first\n' });
  fs.writeFileSync(path.join(dir, 'a.tex'), 'second\n');
  sh(dir, 'commit', '-q', '-am', 'second');
  assert.equal((await git.baseText(path.join(dir, 'a.tex'), 'HEAD')).text, 'second\n');
  assert.equal((await git.baseText(path.join(dir, 'a.tex'), 'HEAD~1')).text, 'first\n');
  assert.equal((await git.baseText(path.join(dir, 'a.tex'), 'main')).text, 'second\n');
  assert.deepEqual(await git.baseText(path.join(dir, 'a.tex'), 'no-such-branch'), { text: null, why: 'commit' });
  assert.deepEqual(await git.baseText(path.join(dir, 'a.tex'), '--output=/tmp/x'), { text: null, why: 'ref' });
  assert.deepEqual(await git.baseText(path.join(dir, 'a.tex'), 'HEAD:../other'), { text: null, why: 'ref' });
});

test('a new file, a folder that is no repository, and no git at all', async () => {
  const dir = repo({ 'a.tex': 'a\n' });
  fs.writeFileSync(path.join(dir, 'new.tex'), 'not committed\n');
  assert.deepEqual(await git.baseText(path.join(dir, 'new.tex')), { text: null, why: 'file' });
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-nogit-'));
  fs.writeFileSync(path.join(plain, 'a.tex'), 'a\n');
  // a temporary folder can sit inside somebody's repository; only then is the answer another one
  const why = (await git.baseText(path.join(plain, 'a.tex'))).why;
  assert.ok(why === 'repo' || why === 'file', why);
  assert.deepEqual(await git.baseText(path.join(dir, 'a.tex'), 'HEAD', path.join(plain, 'no-git-here')), { text: null, why: 'git' });
});

test('a repository with no commit yet', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tv-git-')));
  sh(dir, 'init', '-q');
  fs.writeFileSync(path.join(dir, 'a.tex'), 'a\n');
  assert.deepEqual(await git.baseText(path.join(dir, 'a.tex')), { text: null, why: 'commit' });
});

test('the directory to watch for commits', async () => {
  const dir = repo({ 'sub/a.tex': 'a\n' });
  assert.equal(await git.gitDir(path.join(dir, 'sub', 'a.tex')), path.join(dir, '.git'));
  assert.ok(fs.existsSync(path.join(dir, '.git', 'logs', 'HEAD')), 'which holds the log that every commit adds to');
  assert.deepEqual(await git.gitDirs(path.join(dir, 'sub', 'a.tex')), [path.join(dir, '.git')]);
  // in a worktree, gitDirs includes both the worktree metadata dir and the shared common .git dir
  const wt = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tv-wt-'))), 'tree');
  sh(dir, 'worktree', 'add', '-q', '-b', 'wt-branch', wt);
  const dirs = await git.gitDirs(path.join(wt, 'sub', 'a.tex'));
  assert.equal(dirs.length, 2, JSON.stringify(dirs));
  assert.ok(dirs.includes(path.join(dir, '.git')), 'includes common .git dir: ' + JSON.stringify(dirs));
});

test('validRef accepts valid git revisions and rejects malformed ref names', () => {
  for (const ok of ['HEAD', 'HEAD~3', 'HEAD^2', 'origin/main', 'v0.7.0', 'release/0.8.0', 'HEAD@{1}', '@{u}', 'v0.7.0^{}']) {
    assert.equal(git.validRef(ok), true, ok);
  }
  for (const bad of ['', null, '--opt', 'a..b', 'a:b', '/main', 'main/', 'a//b', '.a', 'a.', 'a/.b', 'a.lock', 'a.lock/b', 'HEAD@{1', 'HEAD@1}', 'HEAD}{']) {
    assert.equal(git.validRef(bad), false, String(bad));
  }
});

test('nonexistent dir reports repo; LC_MESSAGES=C, signal kill, and maxBuffer are handled cleanly', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-git-edge-'));
  try {
    assert.deepEqual(await git.baseText(path.join(tmp, 'no-such-dir', 'a.tex')), { text: null, why: 'repo' });
    const fake = (name, js) => {
      const bin = path.join(tmp, name), s = bin + '.js';
      fs.writeFileSync(s, js);
      fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${s}" "$@"\n`, { mode: 0o755 });
      return bin;
    };
    assert.deepEqual(await git.baseText(path.join(tmp, 'a.tex'), 'HEAD', fake('env', 'process.stdout.write(process.env.LC_MESSAGES || "");')), { text: 'C' });
    assert.deepEqual(await git.baseText(path.join(tmp, 'a.tex'), 'HEAD', fake('sig', 'process.kill(process.pid, "SIGTERM");')), { text: null, why: 'git' });
    assert.deepEqual(await git.baseText(path.join(tmp, 'a.tex'), 'HEAD', fake('big', 'process.stdout.write("x".repeat(33 * 1024 * 1024));')), { text: null, why: 'git' });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('baseText strips a leading UTF-8 BOM along with CRLF line endings', async () => {
  const dir = repo({ 'bom.tex': '\uFEFFhello\r\nworld\r\n' });
  try {
    assert.deepEqual(await git.baseText(path.join(dir, 'bom.tex')), { text: 'hello\nworld\n' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
