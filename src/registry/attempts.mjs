// registry source: The record the tool keeps per task: who holds it, what was handed in, and who may write. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { Busy, NeedsHuman, Refusal } from './defs.mjs';
import { exists, git, offloadNote, offloadState, offloadedWords, real, sha, sleep } from './helpers.mjs';
import { classify, statusOf } from './parse.mjs';
import { putRow, withStatus } from './mint.mjs';
import { isTaskFile } from './status.mjs';

// ---------- the task record ----------
// One small file per task, <main copy>/.claude/.state/tasks/T-12.json, written only by this tool, under the registry
// lock, as a temp file that is renamed. It is git-ignored with the rest of .claude/.state/, so it stays on this machine.
// A row's text is for people and is never read back as state; the one exception is the row's status word on the day a
// record is first made (the table in newRecord).
//   { v: 1, id, legacy, attempts: [ { n, started, night, host, worktree, branch, commonDir, base, sha, patches, print,
//       landed, takeover, end, left } ], checks: [], floor: 0, pass: null, needsUser: null, pending: null }
//   attempt.night   the stop time of the night it started in (overnight-limits.json stopEpoch): how "per night" is
//                   counted, so a relaunch in the same night hands out no second retry. null: started by day.
//   attempt.sha     the builder's own HEAD when it handed in (status … "🔧 BUILT"), read from git, never from the row.
//   attempt.end     null while it is open; 'superseded' (another builder took over), 'stopped' (the task was parked
//                   with it), 'returned' (handed in, then the row went back to OPEN), 'reopened'.
//   attempt.left    for a replaced attempt: { at, head, own, why }. own = the commits it made itself.
//   needsUser       { why, since, question }: the task is parked and only the user's `reopen` (by day) clears it.
//   pending         { from, to }: the row text a two-file change was about to write (see commitTask).
//   checks, floor, pass: counted from the step that adds `verdict`; written empty here so the file's shape is final.
// A project that is not a git checkout keeps no records: there a builder has no place of its own to be known by.
const taskDir = (ctx) => path.join(ctx.root, '.claude', '.state', 'tasks');
export const taskFile = (ctx, key) => path.join(taskDir(ctx), `${key}.json`);
// Every record there is, by ID (check reads them all).
export const taskKeys = (ctx) => { try { return fs.readdirSync(taskDir(ctx)).filter((f) => /^[A-Z]+-\d+\.json$/.test(f)).map((f) => f.slice(0, -5)); } catch { return []; } };
export const isNightRun = () => process.env.OVERNIGHT === '1';
// A refusal with a reason word (--json: error.reason). exit 3: only the user can unblock it.
export function stop(reason, message, exit = 1) { const e = exit === 3 ? new NeedsHuman(message) : new Refusal(message); e.reason = reason; throw e; }
// A record that cannot be used is never overwritten silently: by day exit 1 naming the file, overnight exit 3 for
// that task only (the night goes on to the next).
const trouble = (reason, message) => stop(reason, message, isNightRun() ? 3 : 1);
export const nowIso = () => new Date().toISOString();

export function readTask(ctx, key) {
  const file = taskFile(ctx, key), rel = path.relative(ctx.root, file), st = offloadState(file);
  if (st === 'missing') return null;
  // an offloaded file is never read: the read could wait for ever
  if (st !== 'local') trouble('state-offloaded', `${key}: its record ${rel} is ${st === 'offloaded' ? offloadedWords() : 'not readable'}. ${st === 'offloaded' ? offloadNote(file) : 'Look at the file'}`);
  let j = null; try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* not JSON */ }
  if (!j || j.v !== 1 || j.id !== key || !Array.isArray(j.attempts)) trouble('state-corrupt', `${key}: its record ${rel} cannot be used (not JSON, or another version or ID). It is not overwritten: look at the file. By day, registry.mjs reopen ${key} --reason "<why>" moves it aside and starts a clean record`);
  return j;
}
export function writeTask(ctx, st) {
  const file = taskFile(ctx, st.id), text = JSON.stringify(st, null, 1) + '\n';
  fs.mkdirSync(taskDir(ctx), { recursive: true });
  const tmp = path.join(taskDir(ctx), `.${st.id}.json.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  try {
    fs.writeFileSync(tmp, text);
    for (let i = 0; ; i++) { try { fs.renameSync(tmp, file); break; } catch (e) { if (i >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; sleep(50 * (i + 1)); } }
  } finally { try { if (exists(tmp)) fs.unlinkSync(tmp); } catch { /* best effort */ } }
  if (fs.readFileSync(file, 'utf8') !== text) throw new Error(`${st.id}: the task record does not match what was written`);
}
// A record made from a row's status word. `sweep`: the one upgrade pass, where a row already past OPEN is `legacy`
// (it was built before the tool kept records, and is checked as before). Afterwards nothing is legacy.
//   ⏸ PARKED                          parked in the record too: only `reopen` by day clears it
//   ⬜ OPEN                            clean: needs `start`, then BUILT
//   🔧 BUILT, 🔎 VERIFYING, 🚀 LIVE    in the sweep: legacy. Later: no attempt and no hand-in
//   ✅ VERIFIED, ✖ VOID                closed: nothing to do
function newRecord(key, cls, { sweep = false, minted = false } = {}) {
  const st = { v: 1, id: key, legacy: sweep && ['BUILT', 'VERIFYING', 'LIVE-UNVERIFIED'].includes(cls), attempts: [], checks: [], floor: 0, pass: null, needsUser: null, pending: null };
  if (cls === 'PARKED') st.needsUser = minted ? { why: 'minted-parked', since: nowIso(), question: 'Minted parked: see the row. Reopen, or void it?' } : { why: 'parked-before', since: nowIso(), question: 'Parked before the tool kept state: see the row. Reopen, or void it?' };
  return st;
}

// A task's row: a T-prefixed ID, or any row in the task file however --file spells it.
export const isTaskId = (ctx, key, file) => { const prefix = String(key).split('-')[0]; return !!ctx.cfg.idPrefixes.T && (prefix === 'T' || isTaskFile(ctx, file || ctx.cfg.idPrefixes[prefix])); };

// ---------- places: a builder is known by where it runs ----------
// Paths compare without letter case on macOS and Windows, as claims do.
export const placeKey = (p) => (process.platform === 'darwin' || process.platform === 'win32' ? String(p).toLowerCase() : String(p));
// The checkout a folder is in: its real top folder, the repository's common dir, branch and HEAD. null: not in git.
function placeOf(dir) {
  try {
    const [top, common] = git(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']).split('\n').map(real);
    let branch = '', head = null;
    try { branch = git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']); } catch { /* no commit yet */ }
    try { head = git(dir, ['rev-parse', 'HEAD']); } catch { /* no commit yet */ }
    return { worktree: top, commonDir: common, branch, head, host: os.hostname() };
  } catch (e) {
    // "Not in git" is git saying so. A git that did not answer in time is not that: the command stops and is run
    // again (exit 4), or a slow moment would let a hand-in through with no record.
    if (e?.code === 'ETIMEDOUT' || e?.signal) throw new Busy(`git did not answer in time in ${dir}, so the task's record cannot be used right now. Run it again`);
    return null;
  }
}
// The project's own checkout (ctx.root is always the main copy). null: not a git project.
export function projectPlace(ctx) { if (ctx.place === undefined) ctx.place = placeOf(ctx.root); return ctx.place; }
// Where this command runs, when that is a checkout of this project (the main one or a linked worktree); else null.
function herePlace(ctx) {
  const proj = projectPlace(ctx), here = proj ? placeOf(process.cwd()) : null;
  if (!here || placeKey(here.commonDir) !== placeKey(proj.commonDir)) return null;
  return { ...here, main: placeKey(here.worktree) === placeKey(proj.worktree) };
}
export const samePlace = (a, b) => !!a && !!b && placeKey(a.worktree) === placeKey(b.worktree) && placeKey(a.commonDir) === placeKey(b.commonDir) && a.host === b.host;
export const openAttempt = (st) => st.attempts.filter((x) => x.end == null).at(-1) || null;
// HEAD of a worktree folder, only while that folder is still its own checkout (an emptied folder inside the main
// checkout would otherwise answer with the main checkout's HEAD). null: gone.
export function headIn(worktree) {
  try { return placeKey(real(git(worktree, ['rev-parse', '--show-toplevel']))) === placeKey(worktree) ? git(worktree, ['rev-parse', 'HEAD']) : null; } catch { return null; }
}
export const whereOf = (ctx, att) => { const rel = path.relative(ctx.root, att.worktree); return `${!rel ? 'the main checkout' : rel.startsWith('..') ? path.basename(att.worktree) : rel}${att.branch ? `, branch ${att.branch}` : ''}`; };

// ---------- the night, as a command sees it ----------
// on: OVERNIGHT=1. night: the night's stop time (0 when the launch record has none), null by day. stopped: the same
// test as the guard's (the heartbeat's stop file, or the clock past the stop time; an unreadable record counts as stopped).
export function nightNow(ctx) {
  const dir = path.join(ctx.root, '.claude', '.state'), on = isNightRun();
  let lim = null, bad = false;
  try { lim = JSON.parse(fs.readFileSync(path.join(dir, 'overnight-limits.json'), 'utf8')); } catch (e) { bad = e.code !== 'ENOENT'; }
  const stopAt = Number(lim?.stopEpoch) > 0 ? Number(lim.stopEpoch) : 0;
  return { on, night: on ? stopAt : null, stopped: on && (bad || exists(path.join(dir, 'overnight-stop')) || (stopAt > 0 && Date.now() / 1000 >= stopAt)) };
}

// ---------- every task write goes through here ----------
// The upgrade: the first task command of this version in a project writes a record for every task row that has none,
// then the stamp .upgraded. Only in that pass is a row past OPEN `legacy`. A record that goes missing later, or a new
// row, starts from the table in newRecord with nothing legacy, so a deleted file never un-parks a parked row.
function sweep(ctx, live, skip = '') {
  const stamp = path.join(taskDir(ctx), '.upgraded');
  if (exists(stamp)) return;
  for (const r of live.p.rows) if (r.full && r.key !== skip && !exists(taskFile(ctx, r.key))) writeTask(ctx, newRecord(r.key, classify(statusOf(r.text)?.text || ''), { sweep: true }));
  fs.mkdirSync(taskDir(ctx), { recursive: true });
  fs.writeFileSync(stamp, JSON.stringify({ at: nowIso(), format: 1, version: ctx.cfg.version || null }) + '\n');
}
const rowOf = (live, key) => live.p.rows.find((r) => r.key === key && r.full);
// Opens a task's record for a write, inside the lock: runs the upgrade, makes a missing record, finishes a change a
// crash left half done, and refuses a worktree whose attempt was replaced. Returns null when the row is not a task's
// or the project is not in git; else { st, here, row } (row: read again when a half-done change was finished).
// `fence: false` (reopen): the caller is the user putting things right.
export function openTask(ctx, a, live, row, { fence = true, minted = false } = {}) {
  if (!isTaskId(ctx, row.key, a.file) || !projectPlace(ctx)) return null;
  sweep(ctx, live, minted ? row.key : '');
  let st = readTask(ctx, row.key);
  if (!st) { st = newRecord(row.key, classify(statusOf(row.text)?.text || ''), { minted }); writeTask(ctx, st); }
  if (st.pending) {
    // The record was written, the row maybe not. The row is brought to the text the change meant, unless someone
    // has written it since; either way the change is then over.
    const cell = statusOf(row.text);
    if (cell && cell.text.trim() === st.pending.from) { putRow(live, row, withStatus(row.text, cell, st.pending.to)); row = rowOf(live, row.key); }
    st.pending = null; writeTask(ctx, st);
  }
  const here = herePlace(ctx);
  // The write fence: once an attempt is replaced, its worktree can no longer write the task, by day or overnight,
  // however late the old builder wakes. The main checkout is never fenced: the orchestrating session works there.
  if (fence && here && !here.main && !samePlace(here, openAttempt(st)) && st.attempts.some((x) => x.end === 'superseded' && samePlace(here, x)))
    stop('replaced', `${row.key}: your attempt was replaced by a new builder; stop and report. Nothing from this worktree is written to the task any more (its branch is left for the user)`, 3);
  return { st, here, row };
}
// Two files, one change: the record is written first, with `pending` (the row text it is about to write), then the
// row, then `pending` is cleared. A crash in between is finished by the next command on that ID (openTask).
// CLOCKWORK_REGISTRY_FAULT (the kit's tests only): task-after-state / task-after-row stop the change at that point.
export function commitTask(ctx, st, live, row, newLine) {
  const fault = process.env.CLOCKWORK_REGISTRY_FAULT || '', cell = statusOf(row.text);
  st.pending = { from: cell.text.trim(), to: statusOf(newLine).text.trim() };
  writeTask(ctx, st);
  if (fault === 'task-after-state') throw new Error(`injected fault after the record of ${st.id} was written, before its row`);
  putRow(live, row, newLine);
  if (fault === 'task-after-row') throw new Error(`injected fault after the row of ${st.id} was written, before the record was settled`);
  st.pending = null; writeTask(ctx, st);
}

// The patch-ids of a hand-in's commits (`git log -p --binary <base>..<sha> | git patch-id --stable`): the change's
// fingerprint, the same after a rebase. --binary makes a changed image change it. Best effort: null when it cannot
// be worked out (over 500 commits, a diff too large to hold); base and sha are in the record to work it out later.
function fingerprint(worktree, base, head) {
  try {
    if (Number(git(worktree, ['rev-list', '--count', `${base}..${head}`])) > 500) return null;
    const log = spawnSync('git', ['-C', worktree, 'log', '-p', '--binary', `${base}..${head}`], { maxBuffer: 256 * 1024 * 1024, timeout: 20_000 });
    if (log.status !== 0) return null;
    const ids = spawnSync('git', ['patch-id', '--stable'], { input: log.stdout, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 20_000 });
    if (ids.status !== 0) return null;
    const patches = ids.stdout.split('\n').map((l) => l.split(' ')[0]).filter(Boolean).sort();
    return { patches, print: sha(patches.join('\n')).slice(0, 12) };
  } catch { return null; }
}
export const isAncestor = (dir, a, b) => { try { execFileSync('git', ['-C', dir, 'merge-base', '--is-ancestor', a, b], { stdio: 'ignore', timeout: 10_000 }); return true; } catch { return false; } };

// Who may write (a `status` on a task row, after the move table has allowed it; `append` is anyone's):
//   to BUILT from OPEN or BUILT   the holder's worktree: the place equal to the open attempt's worktree, common dir and
//                                 host. Anyone else: by day with --reason (it is in the row), overnight exit 3.
//                                 The tool then records the commit itself: HEAD of the holder's worktree.
//   OPEN → BUILT with no attempt  exit 1, with the `start` command to run
//   a row back to OPEN            anyone's, as before. An attempt that had handed in ends there ('returned'): the next
//                                 builder runs `start` and gets a new attempt, not a takeover.
//   every other move              anyone's, by the move table.
// A task with no open attempt (a legacy row, or one whose attempt has ended) takes a BUILT note from anyone.
// Returns true when the record changed.
export function holderRule(ctx, a, t, id, from, to) {
  const st = t.st, open = openAttempt(st);
  if (to === 'BUILT' && (from === 'OPEN' || from === 'BUILT')) {
    const hint = ctx.next; ctx.next = null; // the move table's hint holds only if the hand-in is accepted
    if (!open) {
      ctx.next = hint;
      if (from === 'BUILT') return false;
      ctx.next = `registry.mjs start ${id}   (from the worktree the task is built in; then set 🔧 BUILT again)`;
      stop('no-attempt', `${id}: no attempt is open, so nobody holds this task. Whoever builds it first runs: registry.mjs start ${id}, from the checkout it is built in (overnight: a builder's worktree), then commits and sets 🔧 BUILT from there`);
    }
    if (!samePlace(t.here, open)) {
      const who = `${id} is held by attempt ${open.n} (${whereOf(ctx, open)}): 🔧 BUILT is set from that worktree, after its last commit`;
      ctx.next = `from ${whereOf(ctx, open).split(',')[0]}: registry.mjs status ${id} "🔧 BUILT"`;
      if (isNightRun()) stop('not-holder', `${who}. Overnight no exception is made`, 3);
      if (!(a.reason !== undefined && String(a.reason).trim())) stop('not-holder', `${who}. By day --reason "<why>" hands it in from here`);
      ctx.next = null;
    }
    const head = headIn(open.worktree);
    if (!head) stop('holder-gone', `${id}: the worktree of attempt ${open.n} (${whereOf(ctx, open)}) is gone, so its commit cannot be recorded. A new builder runs registry.mjs start ${id}${isNightRun() ? '' : ' --reason "<why>"'} from a fresh worktree`);
    const first = st.attempts[0]?.base, base = first && isAncestor(open.worktree, first, head) ? first : open.base;
    Object.assign(open, { sha: head, built: nowIso(), patches: null, print: null }, fingerprint(open.worktree, base, head) || {});
    ctx.next = hint;
    return true;
  }
  if (to === 'OPEN' && from !== 'OPEN' && open?.sha) {
    Object.assign(open, { end: 'returned', ended: nowIso() });
    ctx.next = `the builder that goes on with it first runs: registry.mjs start ${id} (from its worktree)`;
    return true;
  }
  return false;
}
