// guard-bash source: Root and config: the project root, clockwork.json and its shape. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { offloadState } from './context.mjs';
import { parseShell } from './parse-shell.mjs';
import { base } from './normalize.mjs';
import { flatten } from './flatten.mjs';
import { git } from './git.mjs';
import { scriptsAt } from './production-helpers.mjs';
import { readSmall } from './guard-paths.mjs';
import { commandTexts } from './guard-writes.mjs';
import { RISKY_NAME, SHELL_FILE, scriptBodies } from './scripts.mjs';
import { evaluate } from './evaluate.mjs';

// ---------------------------------------------------------------- root + config (contract section 3)
// Real path first: git prints real paths (/private/var, not /var), and a mixed pair maps a worktree to nowhere.
function findUp(dir) {
  let start = path.resolve(dir); try { start = fs.realpathSync(start); } catch { /* keep as given */ }
  for (let d = start; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.claude', 'clockwork.json'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

export function resolveRoot(startDir) {
  if (process.env.CLOCKWORK_ROOT) return process.env.CLOCKWORK_ROOT;
  const found = findUp(startDir);
  if (!found) return null;
  const out = git(found, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir', '--show-toplevel']);
  if (!out) return found;
  const [common, gitdir, top] = out.split('\n');
  if (!common || common === gitdir) return found;
  const cand = path.join(path.dirname(common), path.relative(top, found));
  return fs.existsSync(path.join(cand, '.claude', 'clockwork.json')) ? cand : found;
}

// clockwork.json, or {} (the built-in defaults) when it is missing. A file that is there but cannot be read or is not
// valid JSON is an error, not "no rules" (cross-check A-5: one stray comma silently dropped the project's own
// production patterns): { [BROKEN]: { file, why } }. In the day every check runs with the defaults and every call says
// so; overnight every command is denied, since none can be cleared against rules nobody can read. An offloaded one is never read: the
// result is { [OFFLOADED]: <its path> } and main() says so in a one-line warning on every call until it is downloaded.
// What the defaults mean then (choose the safe side for each):
//  - In the day: fail OPEN. The config only adds project patterns to the ";"-chain check and names registryDir, so
//    every other check still runs; the command goes ahead with the warning.
//  - Overnight (OVERNIGHT=1): a broken file denies every command (main). An offloaded one fails CLOSED as far as it
//    can decide without the file: the built-in table, effect words, deploy-named scripts and every upload check still
//    deny; only the project's own lists cannot be matched, and the warning says so.
// A file that parses but holds a wrong type where a rule is read (productionPatterns: "x", [1, "x"], commands.* not
// a string, …) is broken too (verify-g1 N7: one wrong entry used to switch the project's whole list off silently).
// registryDir falls back to '.claude' either way.
const OFFLOADED = Symbol('clockwork.json offloaded');
const BROKEN = Symbol('clockwork.json broken');
export function loadConfig(startDir) {
  let root;
  try { root = resolveRoot(startDir); } catch { return {}; }
  if (!root) return {};
  const file = path.join(root, '.claude', 'clockwork.json');
  if (offloadState(file) === 'offloaded') return { [OFFLOADED]: file };
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? {} : { [BROKEN]: { file, why: e.code || e.message } }; }
  try {
    const j = JSON.parse(text);
    return j && typeof j === 'object' && !Array.isArray(j) ? j : { [BROKEN]: { file, why: 'not a JSON object' } };
  } catch (e) { return { [BROKEN]: { file, why: e.message } }; }
}
export const configOffloaded = (cfg) => (cfg && cfg[OFFLOADED]) || null;
export const configBroken = (cfg) => (cfg && cfg[BROKEN]) || null;
export const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const strList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
// The first wrong type in the keys the guards read, as a sentence, or null.
export function configShapeError(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  for (const k of ['productionPatterns', 'notProduction', 'productionBranches', 'deployRemotes']) {
    if (cfg[k] !== undefined && !strList(cfg[k])) return `"${k}" must be a list of strings, like ["…"]; it is ${JSON.stringify(cfg[k]).slice(0, 80)}`;
  }
  if (cfg.commands !== undefined) {
    if (!cfg.commands || typeof cfg.commands !== 'object' || Array.isArray(cfg.commands)) return '"commands" must be an object of command strings';
    for (const [k, v] of Object.entries(cfg.commands)) if (typeof v !== 'string') return `"commands.${k}" must be one command as a string; it is ${JSON.stringify(v).slice(0, 80)}`;
  }
  if (cfg.productionByDay !== undefined && typeof cfg.productionByDay !== 'boolean') return `"productionByDay" must be true or false; it is ${JSON.stringify(cfg.productionByDay)}`;
  if (cfg.registryDir !== undefined && typeof cfg.registryDir !== 'string') return '"registryDir" must be a folder name as a string';
  if (cfg.overnight !== undefined) {
    const o = cfg.overnight;
    if (!o || typeof o !== 'object' || Array.isArray(o)) return '"overnight" must be an object';
    if (o.mcpServers !== undefined && !strList(o.mcpServers)) return '"overnight.mcpServers" must be a list of server names';
    if (o.deny !== undefined && !strList(o.deny)) return '"overnight.deny" must be a list of permission rules';
    if (o.noDeployRoute !== undefined && typeof o.noDeployRoute !== 'boolean') return '"overnight.noDeployRoute" must be true or false';
  }
  return null;
}
// The 2.5 default; now built into the table. An exact match only earns a one-line notice (installer, doctor).
export const OLD_DEFAULT_PATTERNS = ['vercel --prod', 'vercel deploy --prod', 'gh pr merge', 'git push [^ ]+ [^ ]*:main'];
// The project's own production patterns: productionPatterns plus each command in commands.productionDeploy.
export function productionPatternsOf(cfg) {
  const list = strList(cfg.productionPatterns) ? [...cfg.productionPatterns] : [];
  const prodCmd = cfg.commands && typeof cfg.commands.productionDeploy === 'string' ? cfg.commands.productionDeploy : '';
  for (const t of commandTexts(prodCmd)) list.push(escRe(t) + '(?: |$)');
  return list;
}
export function previewTextsOf(cfg) {
  return commandTexts(cfg.commands && typeof cfg.commands.previewDeploy === 'string' ? cfg.commands.previewDeploy : '');
}
// The evaluate() context for a clockwork.json object (main, --explain and the overnight preflight use the same one).
export function ctxFromConfig(cfg, base) {
  const list = (k) => (strList(cfg[k]) ? cfg[k] : []);
  return {
    ...base,
    productionPatterns: () => productionPatternsOf(cfg),
    previewTexts: () => previewTextsOf(cfg),
    checkTexts: () => ['test', 'lint', 'build'].flatMap((k) => (cfg.commands && typeof cfg.commands[k] === 'string' ? commandTexts(cfg.commands[k]) : [])),
    notProduction: () => list('notProduction'),
    productionBranches: () => list('productionBranches'),
    deployRemotes: () => list('deployRemotes'),
    productionByDay: cfg.productionByDay !== false,
    registryDir: () => (typeof cfg.registryDir === 'string' ? cfg.registryDir : '.claude'),
    // the project's own registry files, each with the archive `registry.mjs rotate` writes beside it
    regNames: () => new Set(Object.values(cfg.idPrefixes && typeof cfg.idPrefixes === 'object' ? cfg.idPrefixes : {}).filter((x) => typeof x === 'string').flatMap((x) => [x, x.replace(/(?:-ARCHIVE)?\.md$/, '-ARCHIVE.md')])),
  };
}

// The overnight preflight (verify-g4 N6): every package.json script, make target and shell file in the project that
// deploys, by its name or by what it runs, with whether the guard refuses it overnight. { blocked: [cmd], open: [cmd] }.
export function deployScriptReport(root, cfg = {}) {
  const day = ctxFromConfig(cfg, { cwd: root, projectDir: root, overnight: false });
  const nightCtx = ctxFromConfig(cfg, { cwd: root, projectDir: root, overnight: true });
  const cands = new Set();
  const dirs = [...new Set([root, path.resolve(root, typeof cfg.siteDir === 'string' ? cfg.siteDir : '.')])];
  for (const dir of dirs) {
    const pre = dir === root ? '' : `cd ${JSON.stringify(path.relative(root, dir))} && `;
    const sc = scriptsAt(dir) || {};
    for (const [n, body] of Object.entries(sc)) if (typeof body === 'string') cands.add({ cmd: `${pre}npm run ${n}`, name: n, body, dir });
    const mf = ['GNUmakefile', 'makefile', 'Makefile'].map((x) => path.join(dir, x)).find((p) => offloadState(p) === 'local');
    if (mf) for (const m of (readSmall(mf) || '').matchAll(/^([A-Za-z0-9][\w.-]*)\s*::?(?!=)/gm)) cands.add({ cmd: `${pre}make ${m[1]}`, name: m[1], dir });
    for (const sub of ['.', 'scripts', 'bin', 'deploy']) {
      let es = []; try { es = fs.readdirSync(path.join(dir, sub), { withFileTypes: true }); } catch { continue; }
      for (const x of es) if (x.isFile() && SHELL_FILE.test(x.name)) { const rel = sub === '.' ? x.name : `${sub}/${x.name}`; cands.add({ cmd: `${pre}bash ${rel}`, name: x.name, dir }); }
    }
  }
  const blocked = [], open = [];
  const dayAsk = (t, dir) => evaluate(t, { ...day, cwd: dir }).findings.some((f) => f.ask || f.deny);
  for (const c of cands) {
    const bodies = c.body !== undefined ? [c.body] : (scriptBodies(flatOne(c.cmd.replace(/^cd "[^"]*" && /, ''), c.dir), { cwd: c.dir }) || { bodies: [] }).bodies.map((b) => b.text);
    const viaRule = () => evaluate(c.cmd, nightCtx).rules.some((x) => /^script \(overnight only\)/.test(x));
    const deploys = (RISKY_NAME.test(c.name) && !/preview|staging|dev\b|test|lint|build/i.test(c.name)) || bodies.some((t) => dayAsk(t, c.dir)) || viaRule();
    if (!deploys) continue;
    (evaluate(c.cmd, nightCtx).findings.some((f) => f.deny) ? blocked : open).push(c.cmd);
  }
  return { blocked, open };
}
function flatOne(text, cwd) { const res = []; flatten(parseShell(text), { cwd }, res, { vdir: null, values: [] }, 0); return res[0] || { prog: '', args: [] }; }

