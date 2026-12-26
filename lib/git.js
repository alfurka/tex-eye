// What a file was at a commit, for the view of changes. Plain git, run where the file is: no VS Code here, so
// it is tested from the command line (test/git.test.mjs).
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const LIMIT = 32 * 1024 * 1024;

/** Run git in a directory. Resolves to { out } or to { error, stderr }; never rejects. */
function git(cwd, args, bin) {
  const env = Object.assign({}, process.env, { GIT_OPTIONAL_LOCKS: '0', LC_MESSAGES: 'C' });
  if (env.LC_ALL) { if (!env.LC_CTYPE) env.LC_CTYPE = env.LC_ALL; delete env.LC_ALL; }
  delete env.LANGUAGE;
  return new Promise((resolve) => {
    execFile(bin || 'git', args, { cwd, maxBuffer: LIMIT, timeout: 8000, windowsHide: true, env },
      (error, stdout, stderr) => resolve(error ? { error, stderr: String(stderr || '') } : { out: stdout }));
  });
}

/** A revision as git reads one, and nothing that it would take for an option or that names a path. */
function validRef(ref) {
  if (typeof ref !== 'string' || !/^[A-Za-z0-9_@{}~^./-]+$/.test(ref)) return false;
  if (/^[-/.]|[/.]$|\.\.|\/\/|\/\.|\.lock(?:\/|$)/.test(ref)) return false;
  let d = 0;
  for (const c of ref) if (c === '{') d++; else if (c === '}' && --d < 0) return false;
  return d === 0;
}

/**
 * The text of `file` at `ref` (HEAD by default), line ends as \n.
 * Resolves to { text } or to { text: null, why }, where why is one of:
 *   'ref'      the revision is not one (texEye.changesBase holds something else)
 *   'git'      git could not be run
 *   'repo'     the file is not in a repository
 *   'commit'   the repository has no such commit (none at all yet, or the name is unknown)
 *   'file'     the file is not in that commit: it is new
 *   'trust'    git refused to read the repository (dubious ownership)
 */
async function baseText(file, ref, bin) {
  ref = (typeof ref === 'string' ? ref.trim() : ref) || 'HEAD';
  if (!validRef(ref)) return { text: null, why: 'ref' };
  const dir = path.dirname(file);
  // "./name" is read from the directory git runs in, wherever in the repository that is
  const r = await git(dir, ['show', `${ref}:./${path.basename(file)}`], bin);
  if (!r.error) return { text: r.out.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n') };
  if (r.error.code === 'ENOENT') return { text: null, why: fs.existsSync(dir) ? 'git' : 'repo' };
  if (r.error.killed || r.error.signal || r.error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { text: null, why: 'git' };
  if (/dubious ownership/i.test(r.stderr)) return { text: null, why: 'trust' };
  if (/not a git repository/i.test(r.stderr)) return { text: null, why: 'repo' };
  if (/exists on disk, but not in|does not exist in|path .* does not exist/i.test(r.stderr)) return { text: null, why: 'file' };
  return { text: null, why: 'commit' };
}

/** The repository's own directory (.git, or a worktree's), to watch for commits. Null outside one. */
async function gitDir(file, bin) {
  const r = await git(path.dirname(file), ['rev-parse', '--absolute-git-dir'], bin);
  return r.error ? null : r.out.trim() || null;
}

/** All git metadata directories to watch (adds the common .git dir for worktrees, where refs/ live). */
async function gitDirs(file, bin) {
  const cwd = path.dirname(file);
  const r = await git(cwd, ['rev-parse', '--absolute-git-dir', '--git-common-dir'], bin);
  if (r.error) return [];
  const seen = new Set(), out = [];
  for (const line of r.out.trim().split(/\r?\n/)) {
    if (!line) continue;
    const p = path.resolve(cwd, line);
    const k = process.platform === 'win32' ? p.toLowerCase() : p;
    if (!seen.has(k)) { seen.add(k); out.push(p); }
  }
  return out;
}

module.exports = { baseText, gitDir, gitDirs, validRef };
