// registry source: The project root and clockwork.json. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULTS, TASK_LIMITS, refuse, say } from './defs.mjs';
import { exists, git, mustBeLocal, real } from './helpers.mjs';

// ---------- root + config (CONTRACT §3) ----------
export function resolveRoot(start = process.cwd(), { quiet = false } = {}) {
  const env = process.env.CLOCKWORK_ROOT;
  if (env) {
    const r = path.resolve(env);
    if (!exists(path.join(r, '.claude', 'clockwork.json'))) refuse(`CLOCKWORK_ROOT=${r} has no .claude/clockwork.json`);
    return r;
  }
  let d = real(start);
  while (!exists(path.join(d, '.claude', 'clockwork.json'))) {
    const up = path.dirname(d);
    if (up === d) refuse('no .claude/clockwork.json in this folder or any parent; run from inside a Clockwork project or set CLOCKWORK_ROOT');
    d = up;
  }
  let common, gitDir, top;
  try { [common, gitDir, top] = git(d, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir', '--show-toplevel']).split('\n').map(real); }
  catch { return d; } // not a git checkout: the folder itself is the only copy
  if (common === gitDir) return d;
  const main = /^worktree (.+)$/m.exec(git(d, ['worktree', 'list', '--porcelain']))?.[1];
  if (!main) refuse(`inside a git worktree but could not find the main worktree for ${d}`);
  const mapped = path.join(real(main), path.relative(top, d));
  if (!exists(path.join(mapped, '.claude', 'clockwork.json'))) refuse(`inside worktree ${top}; main copy ${mapped} has no .claude/clockwork.json`);
  if (!quiet) say(`NOTICE: running inside worktree ${top}; registry writes go to the main copy ${mapped}`);
  return mapped;
}

export function loadConfig(root) {
  let raw;
  const file = mustBeLocal(path.join(root, '.claude', 'clockwork.json'));
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { refuse(`.claude/clockwork.json is not readable JSON: ${e.message}`); }
  const cfg = { ...DEFAULTS, ...raw };
  if (!raw.idPrefixes || typeof raw.idPrefixes !== 'object') cfg.idPrefixes = DEFAULTS.idPrefixes;
  for (const k of ['rowBudget', 'headerBudget']) if (!Number.isFinite(cfg[k])) cfg[k] = DEFAULTS[k];
  const given = raw.tasks && typeof raw.tasks === 'object' ? raw.tasks : {};
  cfg.tasks = Object.fromEntries(Object.entries(TASK_LIMITS).map(([k, [def, lo, hi]]) => [k, Number.isInteger(given[k]) && given[k] >= lo && given[k] <= hi ? given[k] : def]));
  return cfg;
}

export const regPath = (ctx, f) => (f.includes('/') ? path.join(ctx.root, f) : path.join(ctx.root, ctx.cfg.registryDir, f));
export const archiveOf = (f) => f.replace(/\.md$/i, '') + '-ARCHIVE.md';

