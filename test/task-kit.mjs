// What the task-record tests share: a git project with task rows and worktrees, one command of the built tool, and the
// test's hand on the clock (files set back; the shipped code fakes no clock). Test code only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
export const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TOOL = path.join(KIT, 'plugin', 'templates', 'claude', 'tools', 'registry.mjs');
export const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-attempts-')));
export const cleanup = () => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 });

export const ENV = { ...process.env };
for (const k of Object.keys(ENV)) if (/^(CLAUDE_|CLAUDECODE$|CLOCKWORK_|OVERNIGHT$|GIT_)/.test(k)) delete ENV[k];
Object.assign(ENV, { GIT_AUTHOR_NAME: 'attempts-test', GIT_AUTHOR_EMAIL: 'attempts@example.invalid', GIT_COMMITTER_NAME: 'attempts-test', GIT_COMMITTER_EMAIL: 'attempts@example.invalid', GIT_CONFIG_NOSYSTEM: '1' });
export const sh = (cwd, cmd, args) => { const r = spawnSync(cmd, args, { cwd, env: ENV, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stdout}${r.stderr}`); return r.stdout.trim(); };
// This copy's machine id, as the tool writes it once to .claude/.state/machine-id; every fixture gets this one.
export const HOST = 'm-0123456789abcdef', OTHER = 'm-ffffffffffffffff', NAMED = 'an-old-host-name.invalid';
export const MIN = 60_000;
export const iso = (ms) => new Date(ms).toISOString();

let count = 0;
export const nextNumber = () => ++count;
// A git project with task rows T-1… (one per status text) and the kit's config. git: false leaves it a plain folder.
export function project(rows = ['⬜ OPEN'], { git = true, config = {} } = {}) {
  const dir = path.join(TMP, `p${++count}`), root = path.join(dir, 'main');
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(root, 'PM', 'overnight'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ project: 'x', registryDir: '.claude', siteDir: '.', ...config }));
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), `# TASKS\n**Last updated:** 2026-12-01\n> **ID counter — next free: \`T-${rows.length + 1}\`**\n\n## Open\n| ID | Task | Status |\n|---|---|---|\n${rows.map((s, i) => `| T-${i + 1} | task ${i + 1} | ${s} |`).join('\n')}\n`);
  fs.writeFileSync(path.join(root, '.gitignore'), '.claude/.state/\n');
  fs.writeFileSync(path.join(root, 'app.txt'), 'base\n');
  fs.mkdirSync(path.join(root, '.claude', '.state'), { recursive: true }); fs.writeFileSync(path.join(root, '.claude', '.state', 'machine-id'), `${HOST}\n`);
  const p = { dir, root, state: path.join(root, '.claude', '.state'), g: (...a) => sh(root, 'git', a) };
  if (git) { p.g('init', '-q', '-b', 'main'); p.g('add', '-A'); p.g('commit', '-q', '-m', 'Start'); p.base = p.g('rev-parse', 'HEAD'); }
  p.row = (id) => fs.readFileSync(path.join(root, '.claude', 'TASKS.md'), 'utf8').split('\n').find((l) => l.startsWith(`| ${id} |`)) || '';
  p.file = (id) => path.join(p.state, 'tasks', `${id}.json`);
  p.rec = (id) => JSON.parse(fs.readFileSync(p.file(id), 'utf8'));
  // a linked worktree on its own branch, from `base` (default: main's HEAD)
  p.wt = (name, base = 'HEAD') => { const w = path.join(dir, name); p.g('worktree', 'add', '-q', '-b', name, w, base); return fs.realpathSync(w); };
  p.commit = (wt, file, text, msg = `change ${file}`) => { fs.writeFileSync(path.join(wt, file), text); sh(wt, 'git', ['add', '--', file]); sh(wt, 'git', ['commit', '-q', '-m', msg]); return sh(wt, 'git', ['rev-parse', 'HEAD']); };
  // the night's launch record, as overnight.sh writes it; returns the night (its stop time)
  p.night = ({ stopIn = 8 * 3600, plan = '' } = {}) => {
    const now = Math.floor(Date.now() / 1000);
    fs.mkdirSync(path.join(p.state, 'night', 'activity'), { recursive: true });
    fs.writeFileSync(path.join(p.state, 'overnight-limits.json'), JSON.stringify({ launchCap: 20, stopEpoch: now + stopIn, startEpoch: now - 60 }) + '\n');
    fs.writeFileSync(path.join(root, 'PM', 'overnight', 'OVERNIGHT-PLAN.md'), `# Overnight plan\n\nStop time: 06:00\n${plan}\n## Bucket 1: has a pass/fail\n- T-1\n`);
    return now + stopIn;
  };
  return p;
}
// One command. Always --json: the last line is the tool's answer. night: OVERNIGHT=1.
export function reg(cwd, args, { night = false, env = {} } = {}) {
  const r = spawnSync(process.execPath, [TOOL, ...args, '--json'], { cwd, env: { ...ENV, ...(night ? { OVERNIGHT: '1' } : {}), ...env }, encoding: 'utf8' });
  const lines = (r.stdout || '').trim().split('\n');
  let j = {}; try { j = JSON.parse(lines.at(-1)); } catch { /* a crash prints no JSON */ }
  return { code: r.status, j, lines: lines.slice(0, -1), out: (r.stdout || '') + (r.stderr || ''), tag: `${r.status}${j.error?.reason ? ` ${j.error.reason}` : ''}`, result: typeof j.result === 'string' ? j.result : '' };
}
// The activity mark of a worktree, as the guards set it (letter case ignored where the disk ignores it).
export const markOf = (p, wt) => path.join(p.state, 'night', 'activity', crypto.createHash('sha256').update(['darwin', 'win32'].includes(process.platform) ? wt.toLowerCase() : wt).digest('hex').slice(0, 16));
export const setTime = (f, ms) => { try { fs.utimesSync(f, new Date(ms), new Date(ms)); } catch { /* no such file */ } };
export const touch = (f, ms = Date.now()) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.closeSync(fs.openSync(f, 'a')); setTime(f, ms); };
// "The builder in `wt` has been silent for `min` minutes": its attempt's start, its activity mark and git's own files.
export function silent(p, wt, min, ids = []) {
  const t = Date.now() - min * MIN;
  for (const id of ids) { const st = p.rec(id); for (const a of st.attempts) if (a.worktree === wt && !a.end) a.started = iso(Math.min(Date.parse(a.started), t)); fs.writeFileSync(p.file(id), JSON.stringify(st)); }
  setTime(markOf(p, wt), t);
  if (fs.existsSync(wt)) { const gd = sh(wt, 'git', ['rev-parse', '--absolute-git-dir']); for (const f of ['HEAD', 'index', 'logs/HEAD']) setTime(path.join(gd, f), t); }
}
export const attempt = (o) => ({ n: 1, started: iso(Date.now()), night: null, host: HOST, worktree: '', branch: 'b', commonDir: '', base: '', sha: null, patches: null, print: null, landed: [], takeover: false, end: null, left: null, ...o });
export const record = (id, attempts, more = {}) => ({ v: 1, id, legacy: false, attempts, checks: [], floor: 0, pass: null, needsUser: null, pending: null, ...more });
export function craft(p, st) { fs.mkdirSync(path.dirname(p.file(st.id)), { recursive: true }); fs.writeFileSync(p.file(st.id), JSON.stringify(st, null, 1) + '\n'); fs.writeFileSync(path.join(p.state, 'tasks', '.upgraded'), '{}\n'); }
export { verifierWrote } from './verifier-wrote.mjs';
// The project's checks as a test configures them (never run: the tests craft the tool's record), and one run of them as
// `isolate.mjs check` records it: .claude/.state/tasks/checks/<sha>.json. exits: { build: 0, test: 1 }; a failed one
// with what its output said: { test: { exit: 1, fails: ['not ok - old'], total: 3, missing: true, timedOut: true } }.
export const CMDS = { build: 'node build.mjs', test: 'node test.mjs' };
// ranMain: a run in the main checkout with nothing uncommitted, which `check` also keeps as base-<sha>.json: the only
// kind of run that says what was failing before a task.
export const ranMain = (p, sha, exits, more = {}) => ran(p, fs.realpathSync(p.root), sha, exits, more, 'base-');
export function ran(p, wt, sha, exits = { build: 0, test: 0 }, more = {}, prefix = '') {
  const dir = path.join(p.state, 'tasks', 'checks');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${prefix}${sha}.json`), JSON.stringify({ v: 1, head: sha, worktree: wt, clean: true, dirty: [], at: iso(Date.now()),
    runs: Object.entries(exits).map(([name, e]) => ({ name, cmd: CMDS[name], secs: 1, timedOut: false, ...(typeof e === 'object' ? e : { exit: e }), log: path.join(dir, `${sha.slice(0, 12)}-${name}.log`) })), ...more }) + '\n');
}
export const common = (p) => fs.realpathSync(path.join(p.root, '.git'));
