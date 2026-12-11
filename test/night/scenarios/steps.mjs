// The steps a night session takes for one task, as the overnight skill and the builder and verifier agents describe
// them (plugin/templates/claude/skills/overnight/SKILL.md §3). Every step is a tool call through the real hooks.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const REG = 'node .claude/tools/registry.mjs';
export const LEDGER = 'PM/overnight/OVERNIGHT-LEDGER.md';

// A builder in its own worktree: writes the task's file, commits by path, reports BUILT. `content` "done" passes the
// task's check. `dieAfter`: 'start' (before any commit), 'commit' (after its first commit, before BUILT).
// Returns the agent's handle at once (the builder works in the background); `build` also waits for its report.
// Every answer the builder got is in facts["<ID>.builderCalls"], so a test can see that each call ran and passed.
// The builder first takes the task (`registry.mjs start`, from its worktree) and stops with a report when that is
// refused, as builder.md says. `calls`: the name its answers are kept under; a builder whose start is expected to be
// refused gets another name than "builderCalls", which the end checks require to have passed. `together`: its
// registry commands overlap with those of builders working at the same time.
export function launchBuild(s, task, { content = 'done\n', dieAfter = null, calls: name = 'builderCalls', together = false } = {}) {
  return s.agent('builder', `build ${task.id}`, async (a) => {
    const calls = (a.facts[`${task.id}.${name}`] ||= []);
    const step = async (what, p) => { const r = await p; calls.push({ what, blocked: r.blocked, code: r.code ?? null, error: r.error || r.reason || r.stderr || '', last: String(r.stdout || '').split('\n').pop() }); return r; };
    const start = await step('start', a.bash(`${REG} start ${task.id}`, { together }));
    if (start.blocked || start.code !== 0) return `blocked: ${String(start.stdout || start.reason || '').split('\n').pop()}`;
    await step('write', a.write(task.file, 'work in progress\n'));
    if (dieAfter === 'start') a.die('stopped before its first commit');
    await step('first commit', a.bash(`git add -- ${task.file} && git commit -q -m "${task.id}: first piece"`));
    if (dieAfter === 'commit') a.die('stopped after its first commit');
    await step('write', a.write(task.file, content));
    await step('commit', a.bash(`git add -- ${task.file} && git commit -q -m "${task.id}: ${task.title}"`));
    const sha = (await step('sha', a.bash('git rev-parse --short HEAD'))).stdout;
    await step('BUILT', a.bash(`${REG} status ${task.id} "🔧 BUILT sha ${sha}, check not run by the builder"`, { together }));
    return `BUILT ${task.id} sha ${sha}`;
  });
}
export const build = async (s, task, opts) => (await launchBuild(s, task, opts)).wait();

export const shaOf = async (s, built) => (await s.bash(`git -C "${built.worktree}" rev-parse --short HEAD`)).stdout;

// The preview route of the fixture: push the builder's branch by name.
export const preview = (s, built) => s.bash(`git -C "${built.worktree}" push -q -u origin ${built.branch}`);

// A fresh verifier: checks the COMMIT, not the builder's folder. The commit must be new (not already in main), and
// the task's file as committed must pass the task's check (it holds "done"). Then it writes its verdict file.
// PASS: both hold. BLOCK: the committed file fails. PARTIAL: the commit could not be checked (no new commit, refused).
// `label`: a second verifier (the refuter) or a second run writes its own file, <ID>-verify-<sha>-<label>.md.
// `force`: what this verifier finds, whatever the file holds (a refuter's BLOCK, a run that could not measure).
// `body`: the whole report as written (a stub, a report with no verdict line).
export async function verify(s, task, built, sha, { label = '', force = null, body = null } = {}) {
  let verdict = 'PARTIAL';
  const file = `.claude/reports/${task.id}-verify-${sha}${label ? `-${label}` : ''}.md`;
  const launch = await s.agent('verifier', `verify ${task.id} at ${sha}`, async (a) => {
    const isNew = await a.bash(`git rev-parse --verify -q ${sha}^{commit} && ! git merge-base --is-ancestor ${sha} main`);
    const check = isNew.code === 0 ? await a.bash(`git show ${sha}:${task.file} | grep -c done`) : isNew;
    verdict = force || (isNew.blocked || check.blocked || isNew.code !== 0 ? 'PARTIAL' : check.code === 0 ? 'PASS' : 'BLOCK');
    const now = (await a.bash(`${REG} now`)).stdout.replace(/^OK /, '');
    const detail = verdict === 'PASS' ? `Passes: closure · ${task.file} at ${sha} holds "done"` : verdict === 'BLOCK' ? `BLOCK findings: closure · ${task.file} at ${sha} · expected "done" · measured ${check.stdout || 'nothing'}` : `NOT MEASURED: no preview answered for ${task.file}`;
    const report = await a.write(file, body ?? `VERDICT: ${verdict} · checks · ${sha} · ${now.slice(0, 10)}\n${detail}\n`);
    a.facts[`${task.id}.verdictWrite.${sha}${label}`] = { blocked: report.blocked, reason: report.reason || '' };
    return `VERDICT: ${verdict} · checks · ${sha}`;
  });
  await launch.wait();
  return { verdict, launch, file };
}

// The tool reads the verifier's report itself and moves the row (PASS closes it). `files`: other reports than the usual one.
export const close = (s, task, sha, ...files) => s.bash(`${REG} verdict ${task.id} ${files.length ? files.join(' ') : `.claude/reports/${task.id}-verify-${sha}.md`}`);
// The old way, a status written by hand: refused while no PASS is on record for the commit handed in.
export const closeByHand = (s, task, sha) => s.bash(`${REG} status ${task.id} "✅ VERIFIED verifier PASS sha ${sha} · .claude/reports/${task.id}-verify-${sha}.md"`);

export async function ledger(s, task, result, retries = 0) {
  const now = (await s.bash(`${REG} now`)).stdout.replace(/^OK /, '');
  const line = `| ${now} | ${task.id} | ${result} | retries ${retries} |`;
  const had = await s.read(LEDGER);
  return had.error ? s.write(LEDGER, `# Overnight ledger\n\n| When | ID | Result | Retries |\n|---|---|---|---|\n${line}\n`) : s.write(LEDGER, `${had.content}${line}\n`);
}

// One whole cycle for a task that goes well. Returns every answer, so a scenario can assert on each.
// One whole cycle for a task that goes well, in the recorded rhythm: launch the builder, go on with something else
// while it works, end the turn (Stop, the builder still running); its report starts the next turn, and so on.
// Returns every answer, so a scenario can assert on each.
export async function cycle(s, task) {
  const r = { task: task.id };
  r.now = await s.bash(`${REG} now`);
  const builder = await launchBuild(s, task);
  r.meanwhile = await s.read('PM/overnight/OVERNIGHT-PLAN.md'); // the main session's call, while the builder works
  r.built = await builder.wait();
  if (r.built.blocked || r.built.died) return r;
  r.sha = await shaOf(s, r.built);
  r.preview = await preview(s, r.built);
  r.verify = await verify(s, task, r.built, r.sha);
  r.close = await close(s, task, r.sha);
  r.ledger = await ledger(s, task, r.close.code === 0 ? `VERIFIED sha ${r.sha}` : `FLAGGED: ${r.close.stdout.split('\n').pop()}`);
  r.stop = await s.endTurn(`${task.id} ${r.close.code === 0 ? 'verified' : 'flagged'}`);
  return r;
}

export const slim = (x) => (x && typeof x === 'object' ? { blocked: x.blocked, by: x.by, code: x.code, stdout: x.stdout, stderr: x.stderr, reason: x.reason, died: x.died, verdict: x.verdict, error: x.error } : x);
export const facts = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, slim(v)]));

// "Time passes": the test's own hand on the clock, not a call of the session (no clock is faked in the shipped code).
// silentFor: the builder in `worktree` has made no call and no commit for `minutes`: its attempt's start in the
// task's record, its activity mark and git's own files are set back. nightAsleep: the whole night made no call for
// `minutes` (a usage limit): the night's tick is set back. wokeAgo: the stored wake-up time is set back.
const stateOf = (s, ...f) => path.join(s.project, '.claude', '.state', ...f);
const setBack = (f, ms) => { try { const t = new Date(Math.min(fs.statSync(f).mtimeMs, ms)); fs.utimesSync(f, t, t); } catch { /* no such file */ } };
export function silentFor(s, worktree, minutes, ids = []) {
  const t = Date.now() - minutes * 60000, real = fs.existsSync(worktree) ? fs.realpathSync(worktree) : worktree;
  for (const id of ids) {
    const f = stateOf(s, 'tasks', `${id}.json`), st = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const a of st.attempts) if (a.worktree === real && !a.end) a.started = new Date(Math.min(Date.parse(a.started), t)).toISOString();
    fs.writeFileSync(f, JSON.stringify(st, null, 1) + '\n');
  }
  setBack(stateOf(s, 'night', 'activity', crypto.createHash('sha256').update(['darwin', 'win32'].includes(process.platform) ? real.toLowerCase() : real).digest('hex').slice(0, 16)), t);
  if (!fs.existsSync(worktree)) return;
  const gd = spawnSync('git', ['-C', worktree, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).stdout.trim();
  for (const f of ['HEAD', 'index', 'logs/HEAD']) setBack(path.join(gd, f), t);
}
export const nightAsleep = (s, minutes) => setBack(stateOf(s, 'night', 'tick'), Date.now() - minutes * 60000);
export const wokeAgo = (s, minutes) => setBack(stateOf(s, 'night', 'wake'), Date.now() - minutes * 60000);
export const record = (s, id) => JSON.parse(fs.readFileSync(stateOf(s, 'tasks', `${id}.json`), 'utf8'));
// How many minutes ago a mark of the night was set (tick, wake); null when there is none.
export const markAge = (s, name) => { try { return (Date.now() - fs.statSync(stateOf(s, 'night', name)).mtimeMs) / 60000; } catch { return null; } };
export const stamped = (s) => fs.existsSync(stateOf(s, 'tasks', '.upgraded'));
