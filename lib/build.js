// Compiling from the visual editor. LaTeX Workshop builds only while a text editor is the active
// editor ("Cannot start to build because the active editor is undefined"), so a save made from the
// visual editor would compile nothing. This runs the recipe it would have run: its configured
// tools, one after another, with its %PLACEHOLDERS%. No VS Code dependency.
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const slash = (s) => s.split(path.sep).join('/');
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const sub = (s, map) => String(s).replace(/%([A-Z0-9_]+)%/g, (m, k) => (has(map, k) ? map[k] : m));

/**
 * LaTeX Workshop's placeholders for one root file, as a function that expands them in a string.
 * cfg: { outDir, auxDir, workspaceDir, cwd, tmpDir } (its latex.outDir / latex.auxDir settings).
 */
function expander(rootFile, cfg = {}) {
  const p = path.parse(rootFile);
  const dirW32 = path.normalize(p.dir), dir = slash(dirW32);
  const docW32 = path.join(dirW32, p.name), doc = slash(docW32);
  const docExtW32 = path.join(dirW32, p.base);
  const wsW32 = cfg.workspaceDir ? path.normalize(cfg.workspaceDir) : dirW32;
  const cwd = cfg.cwd || dirW32;
  const base = {
    DOC: doc, DOC_W32: docW32, DOC_EXT: slash(docExtW32), DOC_EXT_W32: docExtW32,
    DOCFILE_EXT: p.base, DOCFILE: p.name, DIR: dir, DIR_W32: dirW32,
    TMPDIR: cfg.tmpDir || os.tmpdir(), WORKSPACE_FOLDER: slash(wsW32),
    RELATIVE_DIR: cfg.workspaceDir ? (slash(path.relative(wsW32, dirW32)) || '.') : '.',
    RELATIVE_DOC: cfg.workspaceDir ? slash(path.relative(wsW32, docW32)) : p.name,
    RELATIVE_CWD_DIR: slash(path.relative(cwd, dirW32)) || '.', RELATIVE_CWD_DOC: slash(path.relative(cwd, docW32)),
  };
  // the output directory is itself written with placeholders; the aux directory defaults to it
  const outDirW32 = path.normalize(sub(cfg.outDir || '%DIR%', base));
  const out = Object.assign({}, base, { OUTDIR: slash(outDirW32), OUTDIR_W32: outDirW32 });
  const all = Object.assign({}, out, { AUXDIR: slash(path.normalize(sub(cfg.auxDir || '%OUTDIR%', out))) });
  return (arg) => sub(arg, all);
}

/** `% !LW recipe = name` in the comment lines that open the root file, or undefined. */
function magicRecipe(rootText) {
  const s = String(rootText || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length;) {
    const nl = s.indexOf('\n', i), line = s.slice(i, nl < 0 ? s.length : nl).trim();
    if (line && !line.startsWith('%')) break;
    const m = /^%\s*!\s*LW\s+recipe\s*=\s*(.+)$/i.exec(line);
    if (m) return m[1];
    if (nl < 0) break;
    i = nl + 1;
  }
  return undefined;
}

/**
 * The recipe LaTeX Workshop would pick: the one a magic comment or latex.recipe.default names,
 * else the first. (Its "lastUsed" lives in its own memory; here that means the first one.)
 */
function pickRecipe(cfg, rootText) {
  const recipes = Array.isArray(cfg.recipes) ? cfg.recipes : [];
  let name = cfg.magic !== false ? magicRecipe(rootText) : undefined;
  if (!name && cfg.recipeDefault && cfg.recipeDefault !== 'first' && cfg.recipeDefault !== 'lastUsed') name = cfg.recipeDefault;
  return (name && recipes.find((r) => r && r.name === name)) || recipes[0] || null;
}

/**
 * The commands to run for `rootFile`: { recipe, cwd, steps: [{ name, command, args, env }] },
 * or { error } when the settings do not describe a build.
 * cfg: { recipes, tools, recipeDefault, magic, outDir, auxDir, workspaceDir, cwd }.
 */
function plan(rootFile, cfg = {}, rootText = '') {
  const recipe = pickRecipe(cfg, rootText);
  if (!recipe || !Array.isArray(recipe.tools) || !recipe.tools.length) return { error: 'no LaTeX Workshop recipe is configured' };
  const cwd = cfg.cwd || path.dirname(rootFile);
  const expand = expander(rootFile, Object.assign({}, cfg, { cwd }));
  const tools = Array.isArray(cfg.tools) ? cfg.tools : [];
  const steps = [];
  for (const t of recipe.tools) {
    const tool = typeof t === 'string' ? tools.find((x) => x && x.name === t) : t;
    if (!tool || !tool.command) return { error: `recipe "${recipe.name}" names a tool that is not defined: ${typeof t === 'string' ? t : JSON.stringify(t)}` };
    const env = {};
    for (const k of Object.keys(tool.env || {})) env[k] = tool.env[k] == null ? null : expand(tool.env[k]);
    steps.push({ name: tool.name || tool.command, command: expand(tool.command), args: (tool.args || []).map(expand), env });
  }
  return { recipe: recipe.name, cwd, steps };
}

function winQuote(a) {
  const s = String(a).replace(/[\r\n]/g, '');
  if (s !== '' && !/[\s"&|<>^(),;=!%]/.test(s)) return s;
  return `"${s.replace(/(\\*)"/g, '$1$1""').replace(/(\\+)$/, '$1$1')}"`;
}

function spawnSpec(s, platform = process.platform) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(s.command)) return [s.command, s.args, {}];
  return [[s.command, ...s.args].map(winQuote).join(' '), [], { shell: true, windowsVerbatimArguments: true }];
}

/**
 * Run the steps in order and stop at the first that fails.
 * Resolves to { ok, step, code, error }; `write` receives what the tools print.
 */
async function run(p, write = () => {}, hooks = {}) {
  const emit = (s) => { try { write(s); } catch (e) {} };
  const timeout = hooks.timeout > 0 ? hooks.timeout : 0;
  for (const s of p.steps) {
    emit(`\n> ${s.command} ${s.args.join(' ')}\n`);
    const env = Object.assign({}, process.env);
    for (const k of Object.keys(s.env || {})) if (s.env[k] == null) delete env[k]; else env[k] = String(s.env[k]);
    const res = await new Promise((resolve) => {
      let child, timer, timedOut = false;
      const done = (v) => { clearTimeout(timer); resolve(v); };
      try {
        const [command, args, extra] = spawnSpec(s);
        child = spawn(command, args, Object.assign({ cwd: p.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }, extra));
      } catch (e) { done({ error: e }); return; }
      if (hooks.onSpawn) hooks.onSpawn(child);
      child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
      child.stdout.on('data', emit); child.stderr.on('data', emit);
      if (timeout) timer = setTimeout(() => { timedOut = true; child.kill(); }, timeout);
      child.on('error', (error) => done({ error }));
      child.on('close', (code, signal) => done(timedOut ? { error: `timed out after ${timeout}ms` } : { code, signal }));
    });
    if (res.error) return { ok: false, step: s.name, error: res.error.message || String(res.error) };
    if (res.code !== 0) return { ok: false, step: s.name, code: res.code, signal: res.signal };
  }
  return { ok: true };
}

module.exports = { expander, magicRecipe, pickRecipe, plan, run, spawnSpec, winQuote };
