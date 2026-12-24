// guard-bash source: Scripts run by name: package.json, make targets and shell files, read before they run. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { offloadState } from './context.mjs';
import { SHELLS, progName, shellOptions } from './normalize.mjs';
import { R } from './git.mjs';
import { S, prod, scriptsAt, valF } from './production-helpers.mjs';
import { RUNNERS, runnerScript } from './production-verdict.mjs';
import { readSmall } from './guard-paths.mjs';
import { cmdText } from './guard-writes.mjs';
import { evaluate } from './evaluate.mjs';
import { stateDir } from './main.mjs';

// ---------------------------------------------------------------- scripts run by name (verify-g4 N6)
// What `npm run x`, `pnpm x`, `make t`, `bash f.sh`, `./f.sh` run: the package.json script (with its pre/post scripts),
// the make target's recipe (with its prerequisites), the shell file. Read overnight only; null when the command runs no
// such script. When it cannot be read, a name that says it may deploy is refused instead (RISKY_NAME).
const SCRIPT_DEPTH = 3;
export const RISKY_NAME = /deploy|publish|release|promote|rollback|apply|destroy|upload|push|prod|ship|live/i;
function runnerDir(e, ctx) { const v = valF(e.args, '--prefix', '-C', '--dir', '--cwd'); const d = e.vdir || ctx.cwd; return v ? path.resolve(d, v) : d; }
function makeBodies(e, ctx) {
  const a = e.args; let dir = e.vdir || ctx.cwd, file = null; const targets = [];
  for (let k = 0; k < a.length; k++) {
    const x = a[k];
    if (x === '-C' || x === '--directory') { dir = path.resolve(dir, a[++k] || '.'); continue; }
    if (/^-C./.test(x)) { dir = path.resolve(dir, x.slice(2)); continue; }
    if (x.startsWith('--directory=')) { dir = path.resolve(dir, x.slice(12)); continue; }
    if (x === '-f' || x === '--file' || x === '--makefile') { file = a[++k]; continue; }
    if (/^--(file|makefile)=/.test(x)) { file = x.slice(x.indexOf('=') + 1); continue; }
    if ((x === '-j' || x === '-l') && /^\d+$/.test(a[k + 1] || '')) { k++; continue; }
    if (x === '-I' || x === '-W' || x === '-o') { k++; continue; }
    if (x.startsWith('-') || x.includes('=')) continue;
    targets.push(x);
  }
  const mf = file ? path.resolve(dir, file) : ['GNUmakefile', 'makefile', 'Makefile'].map((n) => path.join(dir, n)).find((p) => offloadState(p) !== 'missing');
  const label = `make ${targets.join(' ')}`.trim();
  const name = targets.join(' ') || 'the default target';
  if (!mf) return null; // no Makefile: make itself fails
  const text = readSmall(mf);
  if (!text) return { label, name, bodies: [], unreadable: `${mf} could not be read` };
  const lines = text.replace(/\\\r?\n/g, ' ').split(/\r?\n/);
  const vars = {}, rules = new Map(); let cur = null, first = null;
  for (const ln of lines) {
    if (/^\t/.test(ln)) { if (cur) for (const t of cur) rules.get(t).recipe.push(ln.slice(1)); continue; }
    if (/^\s*(#|$)/.test(ln)) continue;
    const v = /^(?:export\s+|override\s+)?([A-Za-z_][\w.]*)\s*(?::{1,3}=|\?=|\+=|!=|=)\s*(.*)$/.exec(ln);
    if (v) { vars[v[1]] = (/\+=/.test(ln) && vars[v[1]] ? `${vars[v[1]]} ` : '') + v[2]; cur = null; continue; }
    const m = /^([^:#=\t][^:#=]*?)\s*::?(?!=)\s*([^;#]*)(?:;(.*))?$/.exec(ln);
    if (!m) { cur = null; continue; }
    cur = m[1].trim().split(/\s+/);
    for (const t of cur) {
      if (!rules.has(t)) rules.set(t, { pre: [], recipe: [] });
      const r0 = rules.get(t);
      r0.pre.push(...m[2].trim().split(/\s+/).filter(Boolean));
      if (m[3] && m[3].trim()) r0.recipe.push(m[3].trim());
      if (!first && !t.startsWith('.') && !t.includes('%')) first = t;
    }
  }
  const expand = (s, t, depth = 0) => s.replace(/\$\$/g, '\u0001').replace(/\$[({]shell ([^)}]*)[)}]/g, '$($1)')
    .replace(/\$[({]([A-Za-z_][\w.]*)[)}]/g, (m0, n) => (n === 'MAKE' ? 'make' : vars[n] !== undefined && depth < 4 ? expand(vars[n], t, depth + 1) : `\${${n}}`))
    .replace(/\$@/g, t).replace(/\u0001/g, '$');
  const bodies = [], seen = new Set();
  const visit = (t, d) => {
    if (seen.has(t) || d > 8 || !rules.has(t)) return;
    seen.add(t);
    const r0 = rules.get(t);
    for (const p of r0.pre) visit(p, d + 1);
    for (const ln of r0.recipe) bodies.push({ text: expand(ln.replace(/^[@+-]+/, ''), t), cwd: dir, bid: `${mf}#${t}#${bodies.length}` });
  };
  for (const t of targets.length ? targets : [first].filter(Boolean)) visit(t, 0);
  return { label, name, bodies };
}
export const SHELL_FILE = /\.(sh|bash|zsh|ksh)$/i;
export function scriptBodies(e, ctx) {
  if (RUNNERS.has(e.prog)) {
    const name = runnerScript(e);
    if (!name) return null;
    const dir = runnerDir(e, ctx);
    const label = `${e.prog} run ${name}`;
    if (e.args.some((x) => /^(-w|--workspace|--workspaces|-ws|--filter|-F|-r|--recursive)(=|$)/.test(x))) return { label, name, bodies: [], unreadable: 'it runs the script in other workspace packages' };
    const sc = scriptsAt(dir);
    if (sc === null) return { label, name, bodies: [], unreadable: `${path.join(dir, 'package.json')} could not be read` };
    if (!Object.hasOwn(sc, name)) return null; // not a script: a bin (pnpm x) or an error (npm run x)
    return { label, name, bodies: [`pre${name}`, name, `post${name}`].filter((n) => typeof sc[n] === 'string').map((n) => ({ text: sc[n], cwd: dir, bid: `${dir}#${n}` })) };
  }
  if (e.prog === 'make' || e.prog === 'gmake') return makeBodies(e, ctx);
  let file = null;
  if (SHELLS.has(e.prog)) file = e.args[shellOptions(e.args.map((s) => ({ s }))).at];
  else if (e.prog === 'source' || e.prog === '.') file = e.args.find((a) => !a.startsWith('-') && !a.startsWith('+'));
  else if (e.raw && /[\\/]/.test(e.raw) && !/(^|[\\/])node_modules[\\/]/.test(e.raw)) file = e.raw;
  else if (e.raw && SHELL_FILE.test(e.raw)) file = e.raw;
  if (!file) return null;
  if (/[$`]/.test(file)) return { label: `${e.prog} ${file}`, name: file, bodies: [], unreadable: 'its file is named by a variable' };
  const p = path.resolve(e.vdir || ctx.cwd, file.startsWith('~') ? path.join(os.homedir(), file.slice(1)) : file);
  const label = SHELLS.has(e.prog) ? `${e.prog} ${file}` : file;
  const text = readSmall(p);
  if (text === null) return null; // not there: the command fails on its own
  if (text === false) return { label, name: file, bodies: [], unreadable: `${p} could not be read` };
  const shebang = /^#!\s*(\S+)(?:\s+(\S+))?/.exec(text);
  const interp = shebang ? progName(/(^|\/)env$/.test(shebang[1]) ? shebang[2] || '' : shebang[1]) : '';
  if (!SHELLS.has(e.prog) && !['source', '.'].includes(e.prog) && !(SHELLS.has(interp) || (!shebang && SHELL_FILE.test(file)))) return null; // a python/node file run by name
  return { label, name: file, bodies: [{ text, cwd: e.vdir || ctx.cwd, bid: p }] };
}
export function viaScript(e, ctx) {
  const depth = ctx.scriptDepth || 0;
  const sb = scriptBodies(e, ctx);
  if (!sb) return null;
  const risky = RISKY_NAME.test(sb.name) && !/preview|staging|dev\b/i.test(sb.name);
  if (sb.unreadable) return risky ? { why: `${sb.label}: ${sb.unreadable}, and its name says it may deploy`, rule: `${sb.label}: ${sb.unreadable}` } : null;
  if (depth >= SCRIPT_DEPTH && sb.bodies.length) return { why: `${sb.label} runs scripts nested more than ${SCRIPT_DEPTH} deep, which were not read`, rule: `${sb.label}: nested past ${SCRIPT_DEPTH}` };
  for (const b of sb.bodies) {
    if (ctx.seen && ctx.seen.has(b.bid)) continue;
    const sub = evaluate(b.text, { ...ctx, cwd: b.cwd, scriptDepth: depth + 1, seen: new Set([...(ctx.seen || []), b.bid]) });
    const d = sub.findings.find((f) => f.deny);
    if (d) {
      const shown = b.text.replace(/\s+/g, ' ').trim();
      const rule = sub.rules.find((x) => !/^cleared|a preview, dry run or read$/.test(x)) || d.deny;
      return { why: R.viaScript(sb.label, `"${shown.length > 120 ? `${shown.slice(0, 117)}…` : shown}"`), rule: `${sb.label} -> ${rule.slice(0, 200)}` };
    }
  }
  return null;
}
// RAILS_ENV=production rails db:migrate, php artisan migrate --force: a migration with production named (overnight).
const PROD_ENV = /^(RAILS_ENV|RACK_ENV|APP_ENV|NODE_ENV|MIX_ENV|FLASK_ENV|DJANGO_ENV|DJANGO_SETTINGS_MODULE|ENVIRONMENT|STAGE|ENV)=.*\b(production|prod|live)\b/i;
export function prodEnvMigrate(e) {
  if ((e.assigns || []).some((a) => PROD_ENV.test(a)) && [e.prog, ...e.args].some((x) => /migrat|db:|deploy|seed|release/i.test(x))) return 'a database or deploy command with the environment set to production';
  if (e.prog === 'php' && e.args[0] === 'artisan' && /^migrate/.test(e.args[1] || '') && e.args.includes('--force')) return 'php artisan migrate --force (--force is how Laravel runs migrations in production)';
  return null;
}
// Overnight: a kill of the launcher's helpers (the heartbeat that writes the stop file, caffeinate / systemd-inhibit).
// Their pids are in .claude/.state/overnight.lock; their names and command lines are known.
const HELPER_TEXT = /_heartbeat|overnight\.sh|overnight-launch|overnight\.lock|caffeinate|systemd-inhibit/i;
export function killsNightHelper(e, ctx, command) {
  if (!['kill', 'pkill', 'killall', 'stop-process', 'spps', 'taskkill'].includes(e.prog)) return null;
  const args = e.args, dyn = (e.argw || []).some((w) => w.dyn);
  let pids = [];
  try { const t = fs.readFileSync(path.join(ctx.stateDir || stateDir(ctx.cwd), 'overnight.lock'), 'utf8'); pids = [...t.matchAll(/^(?:pid|caffeinate_pid|inhibit_pid)=(\d+)$/gm)].map((m) => m[1]); } catch { /* no lock */ }
  if (dyn && HELPER_TEXT.test(command)) return 'the overnight heartbeat or caffeinate (a pid found by name)';
  if (e.prog === 'kill' || e.prog === 'stop-process' || e.prog === 'spps' || e.prog === 'taskkill') {
    const targets = []; let opts = true;
    for (let k = 0; k < args.length; k++) {
      const x = args[k];
      if (opts && x === '--') { opts = false; continue; }
      if (opts && ['-s', '-n', '--signal', '-Signal', '-Id', '/PID', '/pid'].includes(x)) { if (!['-Id', '/PID', '/pid'].includes(x)) k++; continue; }
      if (opts && k === 0 && x.startsWith('-')) continue; // the signal (kill -9, kill -TERM)
      if (/^-?\d+$/.test(x)) targets.push(x);
    }
    if (targets.includes('-1') || targets.includes('0')) return 'every process you own (kill -1 or 0), the overnight heartbeat among them';
    const hit = targets.find((n) => pids.includes(n));
    return hit ? `process ${hit}, the overnight heartbeat or caffeinate (.claude/.state/overnight.lock)` : null;
  }
  const full = args.some((x) => x === '-f' || x === '--full' || (e.prog === 'pkill' && /^-[a-z]*f[a-z]*$/.test(x)));
  const vf = new Set(['-u', '-U', '-g', '-G', '-P', '-s', '-t', '--signal', '-F', '--pidfile', '-o', '--older-than', '-y', '--younger-than']);
  const pats = [];
  for (let k = 0; k < args.length; k++) { if (vf.has(args[k])) { k++; continue; } if (!args[k].startsWith('-')) pats.push(args[k]); }
  const samples = full ? ['bash /x/.claude/tools/overnight.sh --_heartbeat --_pid 1 --_stop 1 --_log /x/.claude/.state/overnight.log', 'caffeinate -i -s -w 1', 'systemd-inhibit --what=idle:sleep'] : ['bash', 'caffeinate', 'systemd-inhibit', 'overnight.sh'];
  for (const p of pats) {
    let re;
    try { re = e.prog === 'killall' ? new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) : new RegExp(p); } catch { re = null; }
    if (!re ? HELPER_TEXT.test(p) : samples.some((x) => re.test(x))) return `the processes "${p}" matches, the overnight heartbeat or caffeinate among them`;
  }
  return null;
}
// git worktree remove --force <path>: a worktree gone with its uncommitted work, without cleanup's checks (N20).
export function worktreeForce(e, g, ctx) {
  if (g && g.sub === 'worktree' && g.rest[0] === 'remove' && g.rest.some((x) => x === '-f' || x === '--force' || /^-[a-z]*f[a-z]*$/.test(x))) return cmdText(e, g);
  return null;
}

