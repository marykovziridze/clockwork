// registry source: The record the tool keeps per task: who holds it, what was handed in, and who may write. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { Busy, Conflict, NeedsHuman, Refusal, say } from './defs.mjs';
import { cellText, exists, git, offloadNote, offloadState, offloadedWords, real, sha, sleep, stampNow } from './helpers.mjs';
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
//   attempt.host    this copy's machine id (.claude/.state/machine-id), not the host name: a Mac's name changes with
//                   the network it wakes on.
//   attempt.end     null while it is open; 'superseded' (another builder took over), 'stopped' (the task was parked
//                   with it), 'returned' (handed in, then the row went back to OPEN), 'reopened', 'blocked' (a check
//                   failed it), 'passed' (a PASS closed the task with it).
//   attempt.change  the fingerprint of the hand-in against the main checkout's HEAD: the same after a rebase onto a
//                   main branch that moved. A failed check is counted, and refused a second hand-in, by it.
//   attempt.left    for a replaced attempt: { at, head, own, why }. own = the commits it made itself.
//   attempt.fenceOff  set by the user's `reopen`: the write fence of this replaced or stopped attempt is lifted.
//   needsUser       { why, since, question }: the task is parked and only the user's `reopen` (by day) clears it.
//   pending         { from, to }: the row text a two-file change was about to write (see commitTask).
//   checks          one entry per verifier's report `verdict` has read: { attempt, sha, change, checked, verdict, report,
//                   file, night, at }. sha: the builder's own commit; checked: the commit the report names.
//   floor           how many checks the user's `reopen` has set aside: only later ones are counted.
//   pass            { attempt, sha, checked, report, file, at, night, lookOwed }: the PASS that closes, or closed, the task.
//   attempt.proof   what the tool's own run of the project's checks said about the commit handed in (proofOf).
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
export const writeTask = (ctx, st) => writeRecord(ctx, st.id, JSON.stringify(st, null, 1) + '\n');
function writeRecord(ctx, id, text) {
  const file = taskFile(ctx, id);
  fs.mkdirSync(taskDir(ctx), { recursive: true });
  const tmp = path.join(taskDir(ctx), `.${id}.json.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  try {
    fs.writeFileSync(tmp, text);
    for (let i = 0; ; i++) { try { fs.renameSync(tmp, file); break; } catch (e) { if (i >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e; sleep(50 * (i + 1)); } }
  } finally { try { if (exists(tmp)) fs.unlinkSync(tmp); } catch { /* best effort */ } }
  if (fs.readFileSync(file, 'utf8') !== text) throw new Error(`${id}: the task record does not match what was written`);
}
// A record that is there before its row is minted belongs to an earlier task of that number (the ID counter went back:
// a restored backup). It is moved aside, never inherited: its parked flag, fences and half-done change are not the new task's.
export function staleAside(ctx, key) {
  const file = taskFile(ctx, key);
  if (!isTaskId(ctx, key) || !projectPlace(ctx) || !exists(file)) return;
  let to = `${file}.stale-${stampNow()}`;
  for (let i = 2; exists(to); i++) to = `${file}.stale-${stampNow()}-${i}`;
  fs.renameSync(file, to);
  say(`NOTICE: ${key} had a record from an earlier task of that number; it was moved aside as ${path.relative(ctx.root, to)}`);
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
// One git question whose "no" is an answer: null when git says no (not a checkout, no such commit, a folder that is
// gone). A git that did not answer in time is not a "no": the command stops and is run again (exit 4). Otherwise a
// slow moment would read as "not a git project" (a hand-in with no record) or as "the worktree is gone" (a takeover).
export function gitTry(dir, args) {
  try { return git(dir, args); } catch (e) {
    if (e?.code === 'ETIMEDOUT' || e?.signal) throw new Busy(`git did not answer in time in ${dir}, so the task's record cannot be used right now. Run it again`);
    return null;
  }
}
function placeOf(dir) {
  // one git call when the checkout has a commit (nearly always); the three questions one by one when that says no
  // (no commit yet, or not a checkout at all)
  const all = gitTry(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', 'HEAD', '--abbrev-ref', 'HEAD'])?.split('\n');
  if (all?.length === 4 && /^[0-9a-f]{40,}$/.test(all[2])) return { worktree: real(all[0]), commonDir: real(all[1]), branch: all[3], head: all[2] };
  const out = gitTry(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']);
  if (out === null) return null;
  const [top, common] = out.split('\n').map(real);
  return { worktree: top, commonDir: common, branch: gitTry(dir, ['rev-parse', '--abbrev-ref', 'HEAD']) || '', head: gitTry(dir, ['rev-parse', 'HEAD']) };
}
// The project's own checkout (ctx.root is always the main copy). null: not a git project.
export function projectPlace(ctx) { if (ctx.place === undefined) ctx.place = placeOf(ctx.root); return ctx.place; }
// This copy of the project, as a machine: a random id written once to .claude/.state/machine-id. The folder is
// git-ignored, so every clone has its own. Not the host name: that changes when a Mac wakes on another network, and
// every builder would be locked out of its own task. create false (a read-only command): '' when there is none yet.
const MACHINE_RE = /^m-[0-9a-f]{16}$/;
function machineId(ctx, create = true) {
  if (ctx.machine) return ctx.machine;
  const file = path.join(ctx.root, '.claude', '.state', 'machine-id');
  if (offloadState(file) === 'offloaded') trouble('state-offloaded', `${path.relative(ctx.root, file)} is ${offloadedWords()}. ${offloadNote(file)}`);
  const read = () => { try { const t = fs.readFileSync(file, 'utf8').trim(); return MACHINE_RE.test(t) ? t : ''; } catch { return ''; } };
  let id = read();
  if (id || !create) return (ctx.machine = id);
  for (let i = 0; !id && exists(file) && i < 5; i++) { sleep(40); id = read(); } // a file with no id in it: give its writer a moment
  if (id) return (ctx.machine = id);
  // No id. A new one is written only while no record carries one: with records, a new id would make every builder a
  // stranger to its own task and lift every fence, so the command stops for the user instead (by day and overnight).
  const known = new Set();
  for (const key of taskKeys(ctx)) { try { if (offloadState(taskFile(ctx, key)) === 'local') for (const x of JSON.parse(fs.readFileSync(taskFile(ctx, key), 'utf8')).attempts) if (MACHINE_RE.test(x.host || '')) known.add(x.host); } catch { /* a record that cannot be read names no id */ } }
  if (known.size) stop('machine-id', `${path.relative(ctx.root, file)} ${exists(file) ? 'holds no machine id (it is empty or damaged)' : 'is missing'}, and the task records here carry ${[...known].join(', ')}. No new id is written: every builder would lose its own task. Put the id back by hand: the file holds one line, ${[...known][0]}${known.size > 1 ? ' (the id of this copy; another machine\'s attempts carry the other)' : ''}`, 3);
  // The file appears with its id in it (a temp file, hard-linked into place), so no reader ever finds it half written;
  // the first writer wins and everyone reads the winner's id.
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`, text = `m-${crypto.randomBytes(8).toString('hex')}\n`;
  try {
    fs.writeFileSync(tmp, text);
    if (exists(file)) fs.renameSync(tmp, file); // it held no id, and no record carries one
    else try { fs.linkSync(tmp, file); } catch (e) { if (e.code !== 'EEXIST') { try { fs.writeFileSync(file, text, { flag: 'wx' }); } catch (e2) { if (e2.code !== 'EEXIST') throw e2; } } } // a disk without hard links
  } finally { try { fs.unlinkSync(tmp); } catch { /* renamed, or never made */ } }
  for (let i = 0; !(id = read()) && i < 5; i++) sleep(40);
  return (ctx.machine = id);
}
// Is the attempt this machine's? Its id is ours; or it holds a host name (a record written before the id existed)
// and its worktree and repository are folders on this disk.
export const mine = (ctx, att) => (MACHINE_RE.test(att.host || '') ? att.host === machineId(ctx, false) : exists(att.worktree) && exists(att.commonDir));
// Where this command runs, when that is a checkout of this project (the main one or a linked worktree); else null.
// Asked once per command, and before the lock is taken: these git calls need nothing the lock protects.
function herePlace(ctx) {
  if (ctx.here !== undefined) return ctx.here;
  const proj = projectPlace(ctx), here = !proj ? null : placeKey(real(process.cwd())) === placeKey(proj.worktree) ? proj : placeOf(process.cwd()); // run from the main checkout's top folder: asked already
  if (!here || placeKey(here.commonDir) !== placeKey(proj.commonDir)) return (ctx.here = null);
  return (ctx.here = { ...here, host: machineId(ctx), main: placeKey(here.worktree) === placeKey(proj.worktree) });
}
export const samePlace = (ctx, here, att) => !!here && !!att && placeKey(here.worktree) === placeKey(att.worktree) && placeKey(here.commonDir) === placeKey(att.commonDir) && mine(ctx, att);
export const openAttempt = (st) => st.attempts.filter((x) => x.end == null).at(-1) || null;
// HEAD of a worktree folder, only while that folder is still its own checkout (an emptied folder inside the main
// checkout would otherwise answer with the main checkout's HEAD). null: gone, on git's own word.
export function headIn(worktree) {
  const top = gitTry(worktree, ['rev-parse', '--show-toplevel']);
  return top !== null && placeKey(real(top)) === placeKey(worktree) ? gitTry(worktree, ['rev-parse', 'HEAD']) : null;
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
  // The write fence: once an attempt is replaced, or the task was parked with it, its worktree can no longer write the
  // task, by day or overnight, however late the old builder wakes. The main checkout is never fenced: the
  // orchestrating session works there.
  // A folder is fenced only while it still holds that attempt: it is on the attempt's branch (a detached HEAD is no branch), or its HEAD holds the
  // attempt's own commits. A new worktree made later at the same path is nobody's old attempt. The user's `reopen`
  // lifts the fences of the attempts ended until then (fenceOff).
  const holds = (x) => !x.fenceOff && ((!!x.branch && x.branch !== 'HEAD' && here.branch === x.branch) || (x.left?.own?.length > 0 && !!here.head && isAncestor(ctx.root, x.left.head, here.head)));
  const over = fence && here && !here.main && !samePlace(ctx, here, openAttempt(st)) && st.attempts.find((x) => ['superseded', 'stopped'].includes(x.end) && samePlace(ctx, here, x) && holds(x));
  if (over) stop('replaced', `${row.key}: your attempt was ${over.end === 'stopped' ? 'stopped (the task is parked for the user)' : 'replaced by a new builder'}; stop and report. Nothing from this worktree is written to the task any more (its branch is left for the user)`, 3);
  return { st, here, row };
}
// Two files, one change: the record is written first, with `pending` (the row text it is about to write), then the
// row, then `pending` is cleared. A crash in between is finished by the next command on that ID (openTask).
// CLOCKWORK_REGISTRY_FAULT (the kit's tests only): task-after-state / task-after-row stop the change at that point; task-row-conflict(-once) refuses the row write.
// `pending` is for a crash only. When the row write is refused in this process (the registry changed under it, the
// disk said no), nothing was written to the row, so the record is put back as it was before the error goes on: a
// hand-in the caller was told failed must not go live with the next command.
let conflictedOnce = 0; // task-row-conflict-once: the row write is refused the first time only, so the lock's second try goes through
export function commitTask(ctx, st, live, row, newLine) {
  const fault = process.env.CLOCKWORK_REGISTRY_FAULT || '', cell = statusOf(row.text);
  let before = null; try { before = fs.readFileSync(taskFile(ctx, st.id), 'utf8'); } catch { /* no record yet */ }
  st.pending = { from: cell.text.trim(), to: statusOf(newLine).text.trim() };
  writeTask(ctx, st);
  if (fault === 'task-after-state') throw new Error(`injected fault after the record of ${st.id} was written, before its row`);
  try {
    if (fault === 'task-row-conflict' || (fault === 'task-row-conflict-once' && !conflictedOnce++)) throw new Conflict(`injected: ${live.name} changed on disk since it was read`);
    putRow(live, row, newLine);
  } catch (e) {
    if (e instanceof Refusal || e instanceof Conflict || ['EPERM', 'EACCES', 'EROFS', 'ENOSPC', 'EBUSY'].includes(e?.code)) { if (before === null) fs.rmSync(taskFile(ctx, st.id), { force: true }); else writeRecord(ctx, st.id, before); }
    throw e;
  }
  if (fault === 'task-after-row') throw new Error(`injected fault after the row of ${st.id} was written, before the record was settled`);
  st.pending = null; writeTask(ctx, st);
}

// The patch-ids of a hand-in's commits (`git log -p --binary <base>..<sha> | git patch-id --stable`): the change's
// fingerprint, the same after a rebase. --binary makes a changed image change it. Best effort: null when it cannot
// be worked out (over 500 commits, a diff too large to hold); base and sha are in the record to work it out later.
export function fingerprint(worktree, base, head) {
  try {
    if (Number(git(worktree, ['rev-list', '--count', `${base}..${head}`])) > 500) return null;
    const patches = patchIds(worktree, [`${base}..${head}`]);
    return patches && { patches, print: sha(patches.join('\n')).slice(0, 12) };
  } catch { return null; }
}
// The patch-ids of the commits `revs` names (a range, or --no-walk and a list of commits), sorted. null: not worked out.
export function patchIds(dir, revs) {
  try {
    const log = spawnSync('git', ['-C', dir, 'log', '-p', '--binary', ...revs], { maxBuffer: 256 * 1024 * 1024, timeout: 20_000 });
    if (log.status !== 0) return null;
    const ids = spawnSync('git', ['patch-id', '--stable'], { input: log.stdout, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 20_000 });
    return ids.status !== 0 ? null : ids.stdout.split('\n').map((l) => l.split(' ')[0]).filter(Boolean).sort();
  } catch { return null; }
}
// A fingerprint as an id of the change: none for an empty list of patches (a hand-in with no commit of its own since
// `start`): every such hand-in would carry the same id, and the second would read as "the same change".
export const printOf = (fp) => (fp?.patches?.length ? fp.print : null);
// The same change, measured against the main checkout's HEAD instead of the attempt's own base (see attempt.change).
function changeOf(ctx, dir, base, head, fp) {
  const main = projectPlace(ctx)?.head;
  if (!main || main === base || main === head || isAncestor(ctx.root, head, main)) return printOf(fp);
  return printOf(fingerprint(dir, main, head)) ?? printOf(fp);
}
// ---------- what the checks on record add up to (written by `verdict` only) ----------
// Failed checks: the different builder commits (by `change`, else by sha) with a BLOCK, after `floor`; two verifiers
// blocking one commit count once. Not measured: the different PARTIAL reports (path and content) on the commit `sha`.
const checkKey = (c) => c.change || c.sha;
export function checkCounts(st, sha) {
  const live = (st.checks || []).slice(st.floor || 0);
  return { failed: new Set(live.filter((c) => c.verdict === 'BLOCK').map(checkKey)).size, notMeasured: new Set(live.filter((c) => c.verdict === 'PARTIAL' && c.sha === sha).map((c) => c.file)).size };
}
// The BLOCK on record for one of these commits or for this change, if any. `floor` does not apply: the user's reopen
// resets the count, and a commit that failed stays refused.
// `changes`: the ids the change goes by (its `change`, and its own fingerprint: a check recorded before `change`
// existed carries that one).
export const blockedHit = (st, shas, changes = []) => (st.checks || []).find((c) => c.verdict === 'BLOCK' && (shas.includes(c.sha) || shas.includes(c.checked) || (!!c.change && changes.includes(c.change)))) || null;
export const isAncestor = (dir, a, b) => { if (gitTry(dir, ['merge-base', '--is-ancestor', a, b]) === null) return false; return true; };
// Before the lock: the places, and for the holder's own hand-in the fingerprint of its commits (the slow part: a
// `git log -p`). Inside the lock the hand-in reads HEAD again and uses this only when nothing moved meanwhile.
export function prepTask(ctx, key, file, to = '') {
  if (!isTaskId(ctx, key, file) || !projectPlace(ctx)) return;
  const here = herePlace(ctx);
  if (to !== 'BUILT' || !here?.head) return;
  let open = null; try { open = openAttempt(readTask(ctx, key) || { attempts: [] }); } catch { /* the command itself reports the record */ }
  if (open && holds(ctx, here, open)) { const fp = fingerprint(here.worktree, open.base, here.head); ctx.pre = { base: open.base, head: here.head, fp, change: changeOf(ctx, here.worktree, open.base, here.head, fp) }; }
}

// ---------- proof at hand-in ----------
// A builder's "build ok · test ok" is its own word. What the tool knows is what its own run says: `isolate.mjs check`
// runs commands.build, lint and test of clockwork.json (never the deploy commands) and writes, per commit,
// <main checkout>/.claude/.state/tasks/checks/<commit>.json. What holds after every command (test/task-routes-walk.mjs
// checks it on every route, point 7; test/task-proof.test.mjs one by one):
//   1. A commit goes on record as handed in (attempt.sha) only together with attempt.proof for exactly that commit.
//   2. proof.state is what the tool found, never what the caller typed: 'none' (no build, lint or test command is
//      configured), 'green' (its own run of every configured command, as it is configured now, on that commit, in
//      that worktree, with nothing uncommitted, each exit 0), else 'failed', 'not-run' or 'dirty'.
//   3. Not green is handed in only by day on the user's word (--reason): proof.waived, and the row says so. Else the
//      hand-in is refused, exit 1 (checks-failed, checks-not-run), row and record unchanged, NEXT the one command.
//   4. Overnight there is no waiver, so a task whose checks cannot be made green is never 🔧 BUILT. It stays ⬜ OPEN
//      with its attempt; `show` and the morning report print the tool's run (proofFacts); and the limits that were
//      there end it: the next builder's `start` waits, takes over once per night, then parks the task for the user.
//   5. Only a hand-in asks. A note on the commit already on record keeps its proof (the run's files are deleted after
//      a week); 🔎, 🚀, the verifier's 🔧, a legacy record, a row with no attempt and a project that is not in git
//      ask nothing. A hand-in recorded before this field existed has none, and `show` says that.
//   6. It is the builder's side only: `verdict` never reads it, and a verifier runs its own checks.
//   proof: { sha, state, runs: [{ name, state: 'ok' | 'failed' | 'stopped' | 'timeout' | 'not-run', exit, secs, cmd }],
//            ranAt, dirty, env, left, odd, waived: { reason, at }, before }
//   odd: "npm ran from /tmp/x/npm": named by day, and not green overnight.
//   env: the variables checks.env of clockwork.json set for the run; left: what the checks themselves left
//   uncommitted (not counted as dirty). Both are named in the row: what set a run apart is never silent.
// A healthy start: what was red before the work began is not held against the task, and is never called green.
//   7. The base is the commit where the work leaves the main branch (forkOf: the merge-base of the main checkout's
//      HEAD and the commit handed in), never a commit of the work itself (attempt.base is the builder's own commit
//      when it committed before `start`, or starts again after a rework). A hand-in of the main checkout's own HEAD
//      has no base. What the base was is said by one kind of run only: the main checkout's own, with nothing
//      uncommitted but the kit's own records (registry rows, reports, PM/, .claude/.state), on that commit or else on the nearest commit before it that has one (the night's launch makes
//      one). A worktree's run on the base excuses nothing: it may lack what the main checkout has, and it is the
//      builder's own. No such run: red is refused as in 3. `start` reads it and says what it found; it runs nothing.
//   8. A check that is not ok is 'red-before' (handed in without the user's word, by day and overnight) only when it
//      failed on the base too, with the same exit code, and either every failing line its output names now was named
//      then (was: 'same') or neither output names any ('cannot-tell'). The row, `show` and the morning report say
//      "was already failing before this task (base <sha7>)" and "not green: the verifier judges whether this change
//      made it worse". Ok on the base, no run on the base, a failing line more (or the same line more often), a
//      printed total that rose, another exit code, a run that was stopped or did not end, the last two runs of
//      the main checkout on the base disagreeing: refused as in 3, with which it was.
//   9. Ok now is green, whatever the base was (the change that fixes the old failure).
//   What the comparison cannot see: the same lines failing for a new reason; with 'cannot-tell' a new failure
//   behind the old one; and a failure the main branch fixed after the run that is used (the nearest run is older
//   than the task's start; the label says how many commits), broken again by the task in the same lines. That is why it is never green and why the label asks for the verifier's own run.
//   before: { sha, ranAt, runs: [{ name, state }] } for the base's run; null when none is on record.
const CHECK_NAMES = ['build', 'lint', 'test'];
const wantOf = (ctx) => CHECK_NAMES.map((name) => [name, typeof ctx.cfg.commands?.[name] === 'string' ? ctx.cfg.commands[name].trim() : '']).filter(([, cmd]) => cmd);
const stateOf = (x) => (x.exit === 0 ? 'ok' : x.stopped ? 'stopped' : x.timedOut ? 'timeout' : 'failed');
function runOn(ctx, sha, kind = '') {
  const file = path.join(taskDir(ctx), 'checks', `${kind}${sha}.json`);
  let r = null; try { if (offloadState(file) === 'local') r = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* no run on this commit */ }
  return r && r.v === 1 && r.head === sha && Array.isArray(r.runs) ? r : null;
}
export function forkOf(ctx, head) { const main = projectPlace(ctx)?.head, at = main && head ? gitTry(ctx.root, ['merge-base', main, head]) : null; return at && at !== head ? at : null; }
// The base's run (point 7): of the commits at and before `fork`, the nearest with a run the main checkout made with
// nothing uncommitted (isolate.mjs keeps those apart, as base-<sha>.json) and no program from an odd place. One git
// call, and none when no such file is there. null: no check, or no such run.
function baseRun(ctx, fork) {
  const want = wantOf(ctx), main = projectPlace(ctx);
  let kept = []; try { kept = fork && want.length ? fs.readdirSync(path.join(taskDir(ctx), 'checks')).filter((f) => f.startsWith('base-')) : []; } catch { /* no run yet */ }
  const line = kept.length ? (gitTry(ctx.root, ['rev-list', '--max-count=500', fork]) || '').split('\n') : [];
  for (const [back, sha] of line.entries()) {
    const r = kept.includes(`base-${sha}.json`) ? runOn(ctx, sha, 'base-') : null;
    if (!r || !r.clean || placeKey(real(String(r.worktree))) !== placeKey(main.worktree) || r.runs.some((x) => (Array.isArray(x.prog) ? x.prog : []).some((y) => y?.odd))) continue;
    return { sha, at: r.at, name: `${sha.slice(0, 7)}${back ? `, ${back} commit${back === 1 ? '' : 's'} before this task's start` : ''}`, disagree: Array.isArray(r.disagree) ? r.disagree : [], runs: want.map(([name, cmd]) => [name, r.runs.find((y) => y.name === name && y.cmd === cmd)]) };
  }
  return null;
}
// What `start` adds about the base. It reads; it never runs a check or asks for one.
export function baseWords(ctx, fork) {
  const b = baseRun(ctx, fork), red = (b?.runs || []).filter(([name, y]) => y && y.exit !== 0 && !b.disagree.includes(name)).map(([name]) => name);
  return red.length ? ` · on ${b.name.includes(',') ? `${b.name},` : `the base ${b.name}`} ${red.join(', ')} was already failing: not held against this task, never called green` : '';
}
function proofOf(ctx, head, dir, base = null) {
  const want = wantOf(ctx);
  const proof = { sha: head, state: 'none', runs: [], ranAt: null, dirty: [], before: null };
  if (!want.length) return proof;
  let r = runOn(ctx, head);
  if (r && placeKey(real(String(r.worktree))) !== placeKey(dir)) r = null;
  const b = baseRun(ctx, base), b7 = b?.name;
  if (b) proof.before = { sha: b.sha, ranAt: b.at || null, runs: b.runs.map(([name, y]) => ({ name, state: y ? stateOf(y) : 'not-run' })) };
  proof.runs = want.map(([name, cmd]) => {
    const x = r?.runs.find((y) => y.name === name && y.cmd === cmd);
    if (!x) return { name, state: 'not-run' };
    const run = { name, state: stateOf(x), exit: x.exit, secs: x.secs, cmd: cellText(cmd) }, y = b?.runs.find((z) => z[0] === name)?.[1];
    if (x.exit === 0 || !base) return run;
    // a failing line counts as often as it is printed, and a printed total that rose is a new failure whatever the lines say
    const now = Array.isArray(x.fails) ? x.fails : [], then = Array.isArray(y?.fails) ? y.fails : [], left = [...then], more = x.total > y?.total;
    const fresh = now.filter((l) => { const i = left.indexOf(l); if (i >= 0) left.splice(i, 1); return i < 0; });
    run.was = !y ? 'unknown' : b.disagree.includes(name) ? 'disagree' : y.exit === 0 ? 'ok'
      : y.exit !== x.exit || x.stopped || y.stopped || x.timedOut || y.timedOut || more || fresh.length || (then.length && !now.length) ? 'other' : now.length ? 'same' : 'cannot-tell';
    run.note = { unknown: '', ok: `, was ok on the base ${b7}`, disagree: `, the last two runs in the main checkout on ${b7} disagree`,
      other: `, fails differently than on the base ${b7}${fresh.length ? ` (new: ${fresh.slice(0, 3).map((l) => cellText(String(l)).slice(0, 80)).join('; ')})` : more ? ` (${x.total} failed, ${y.total} on the base)` : ''}`,
      same: `, was already failing before this task (base ${b7}), the same failing lines`, 'cannot-tell': `, was already failing before this task (base ${b7}), cannot tell whether it is the same failure` }[run.was];
    return run;
  });
  const setup = r?.runs.find((x) => x.name === 'setup' && x.exit !== 0); // commands.setup failed: no check ran on top of it
  if (setup) proof.setup = setup.timedOut ? 'did not end' : `failed (exit ${setup.exit})`;
  const names = (list) => (Array.isArray(list) ? list.slice(0, 20).map((l) => cellText(String(l)).trim()) : []);
  // a program that ran from a temp folder, the project, or another place than the launch check found it in (isolate.mjs, oddPlace)
  const odd = (r?.runs || []).flatMap((x) => (Array.isArray(x.prog) ? x.prog : []).filter((y) => y?.odd).map((y) => `${y.name} ran from ${y.path}`));
  if (r) Object.assign(proof, { ranAt: r.at || nowIso(), env: names(r.env), left: names((Array.isArray(r.left) ? r.left : []).map((x) => x?.s ?? x)), odd: names([...new Set(odd)]), dirty: r.clean ? [] : ['uncommitted changes', ...(Array.isArray(r.dirty) ? r.dirty : [])].slice(0, 4).map((l) => cellText(String(l))) });
  const red = proof.runs.filter((x) => x.state !== 'ok');
  proof.state = red.some((x) => x.state === 'not-run') ? 'not-run' : red.some((x) => !['same', 'cannot-tell'].includes(x.was)) ? 'failed' : proof.dirty.length ? 'dirty' : red.length ? 'red-before' : 'green';
  return proof;
}
// The one wording, for the row, `show`, the morning report and a refusal: "checks: build ok, test ok (tool ran them on abc1234)".
function proofWords(p) {
  if (p.state === 'none') return 'checks: none set up';
  const word = { ok: () => 'ok', failed: (x) => `failed (exit ${x.exit})`, stopped: () => 'stopped', timeout: () => 'did not end', 'not-run': () => 'not run' };
  const left = p.left?.length ? ` · left behind by the checks: ${p.left.slice(0, 3).join(', ')}${p.left.length > 3 ? ` and ${p.left.length - 3} more` : ''}` : '';
  return `checks: ${p.setup ? `setup ${p.setup}, ` : ''}${p.runs.map((x) => `${x.name} ${word[x.state](x)}${x.note || ''}`).join(', ')}${p.dirty.length ? ', with uncommitted changes' : ''} (${p.ranAt ? 'tool ran them' : 'no run'} on ${p.sha.slice(0, 7)}${p.env?.length ? `, checks.env ${p.env.join(', ')}` : ''}${p.odd?.length ? `, ${p.odd.join(', ')}` : ''})${left}${p.state === 'red-before' ? ' · not green: the verifier judges whether this change made it worse' : ''}${p.waived ? ' · handed in on the user\'s word' : ''}`;
}
// What `show` and the morning report add about the builder's checks, as [handed in?, words]: what a hand-in went on
// record with; with nothing handed in, the tool's run on the commit the attempt's worktree is at (or was left at),
// when there is one. null: nothing to say. The fourth is that run itself.
export function proofFacts(ctx, st) {
  const att = openAttempt(st) || st.attempts.at(-1);
  if (!att) return null;
  const ran = (p) => p.runs.filter((x) => x.cmd).map((x) => `${x.name} = ${x.cmd}`).join(' · ');
  if (att.sha) return [true, att.proof ? proofWords(att.proof) : 'checks not on record (handed in before the tool ran them)', att.proof ? ran(att.proof) : '', att.proof];
  const head = att.end ? att.left?.head : headIn(att.worktree), p = head ? proofOf(ctx, head, att.worktree, forkOf(ctx, head)) : null;
  return p?.ranAt ? [false, proofWords(p), ran(p), p] : null;
}

// The holder of an attempt: the command runs in the attempt's worktree (same folder, common dir and machine) and that
// folder is still on the attempt's branch; for an attempt with no branch (a detached HEAD), its HEAD still holds the
// commit the attempt started from. A folder that was removed and made again for another branch holds nothing.
const GATED = ['BUILT', 'VERIFYING', 'LIVE-UNVERIFIED'];
export function holds(ctx, here, att) {
  if (!samePlace(ctx, here, att)) return false;
  return att.branch && att.branch !== 'HEAD' ? here.branch === att.branch : !!here.head && (here.head === att.base || isAncestor(ctx.root, att.base, here.head));
}
// Who may write (a `status` on a task row, after the move table has allowed it; `append` is anyone's). The rule goes
// by the status a write lands on and by the record, so no chain of moves leads round it. "Handed in": the open
// attempt has a commit on record (sha). test/task-routes.test.mjs walks every route; keep it green.
//   to 🔧 BUILT, 🔎 VERIFYING or 🚀 LIVE-UNVERIFIED, each row the first that applies:
//     the record is legacy, or it has no open attempt and the row is one of the three already (its record was lost,
//     or the row was pulled in built)     anyone's, as before the tool kept records
//     🔎 and 🚀
//       handed in, or the row has that status already (a note)      anyone's
//       else                              exit 1 no-hand-in
//     🔧
//       no attempt open                   exit 1 no-attempt, with the command to run
//       from the holder (`holds`)         a hand-in: the tool records the commit itself, HEAD of that worktree
//       …every hand-in                    with the project's checks as the tool ran them on that commit (proofOf):
//                                         not green is exit 1 checks-failed or checks-not-run, by day and overnight;
//                                         by day --reason hands it in as it is, on record as the user's word.
//                                         A check that failed on the attempt's base in the same way is handed in as
//                                         'red-before', labelled, never green (points 7 to 9 at proofOf)
//       handed in, from the main checkout, or anywhere by day with --reason
//                                         a plain write, the commit on record kept (the verifier's PARTIAL). From
//                                         another builder's worktree it is refused: its work would not be recorded
//       nothing handed in, by day with --reason
//                                         a hand-in on the holder's behalf: HEAD of the holder's worktree; when that
//                                         is gone, HEAD of the checkout the command runs in (merged, worktree removed)
//       else                              not-holder (holder-gone when its worktree is), exit 1 by day, 3 overnight
//   to ✅ VERIFIED, with an attempt open   only after `verdict` recorded a PASS for the commit on record, and the
//                                         status names that report (how visual work is closed after the user's look);
//                                         else exit 1 no-verdict, with the `verdict` command. A legacy record, and a
//                                         built row with no attempt, are closed as before the tool kept records.
//   a row back to ⬜ OPEN                 anyone's. An attempt that had handed in ends there ('returned'): the next
//                                         builder runs `start` and gets a new attempt, not a takeover (the way a
//                                         rework after PARTIAL or BLOCK goes). A legacy record stops being legacy.
//   every other move                      anyone's, by the move table.
//   the task is parked (needsUser)        every status is refused, exit 3, by day and overnight; only a move to ✖ VOID
//                                         goes through, by day, and `reopen` by day un-parks.
// A refusal's NEXT is a command this row accepts, or none. Returns true when the record changed.
export function holderRule(ctx, a, t, id, from, to) {
  const st = t.st, open = openAttempt(st);
  if (st.needsUser && (to !== 'VOID' || isNightRun())) { ctx.next = null; stop('parked', `${id} is parked and waits for the user: ${st.needsUser.question} ${to === 'VOID' ? 'Voiding it is the user\'s answer to give, by day: overnight it is left as it is. Take the next item' : `Its status is not changed until then. By day: registry.mjs reopen ${id} --reason "<what the user said>" (or status ${id} "✖ VOID <why>")`}`, 3); }
  if (GATED.includes(to) && !st.legacy && (open || !GATED.includes(from))) {
    const reason = a.reason !== undefined && String(a.reason).trim() ? cellText(a.reason) : '', byReason = !!reason && !isNightRun();
    const start = from === 'OPEN' ? `registry.mjs start ${id}   (from the worktree the task is built in; then 🔧 BUILT from there)` : from === 'PARKED' ? `registry.mjs status ${id} "⬜ OPEN <why it goes on>"   (then registry.mjs start ${id} from the worktree it is built in, and 🔧 BUILT from there)` : null;
    if (to !== 'BUILT') {
      if (from === to || open?.sha) return false;
      ctx.next = open ? `from ${whereOf(ctx, open).split(',')[0]}, after its last commit: registry.mjs status ${id} "🔧 BUILT"` : start;
      stop('no-hand-in', `${id}: nothing was handed in, so there is nothing to ${to === 'VERIFYING' ? 'verify' : 'ship'}. ${open ? `Attempt ${open.n} (${whereOf(ctx, open)}) sets 🔧 BUILT first, from its worktree` : `A builder runs registry.mjs start ${id} from its worktree (the row is ⬜ OPEN then), commits, and sets 🔧 BUILT from there`}`);
    }
    if (!open) {
      ctx.next = start;
      stop('no-attempt', `${id}: no attempt is open, so nobody holds this task. ${from === 'OPEN' ? 'Whoever' : `It is ${from}: it is set ⬜ OPEN first. Then whoever`} builds it first runs: registry.mjs start ${id}, from the checkout it is built in (overnight: a builder's worktree), then commits and sets 🔧 BUILT from there`);
    }
    const holder = holds(ctx, t.here, open);
    let head = headIn(open.worktree);
    if (!holder && open.sha) {
      if (!t.here || t.here.main || byReason) return false;
      // A checkout made by isolate.mjs (clockwork-iso-<sha7>-…, deleted after the check) is nobody's place to build in.
      const check = /^clockwork-iso-/.test(path.basename(t.here.worktree));
      ctx.next = check ? null : `registry.mjs status ${id} "⬜ OPEN <why it is reworked>"   (then registry.mjs start ${id} from this worktree, and 🔧 BUILT from here)`;
      stop('not-holder', `${id} was handed in by attempt ${open.n} (${whereOf(ctx, open)}): a 🔧 BUILT from this worktree would record none of its work. ${check ? `This folder is a check's throwaway checkout (isolate.mjs): nothing is built or started in it. What the check found goes through registry.mjs verdict ${id} <its report>` : `A rework by a new builder: the row is set ⬜ OPEN first, then registry.mjs start ${id} from here`}`, isNightRun() ? 3 : 1);
    }
    if (holder || byReason) {
      let dir = open.worktree, by = null;
      if (!holder && head && placeKey(t.here?.worktree || '') === placeKey(open.worktree)) head = null; // the folder is another branch's now: the attempt's own worktree is gone
      if (!head) {
        // by day, with the user's reason: the work is where this command runs (its branch was merged, its worktree removed)
        if (!byReason || !t.here?.head) { ctx.next = null; stop('holder-gone', `${id}: the worktree of attempt ${open.n} (${whereOf(ctx, open)}) is gone, so its commit cannot be recorded${isNightRun() ? '' : `. By day, from the checkout that holds the work: registry.mjs status ${id} "🔧 BUILT" --reason "<why>"`}`); }
        head = t.here.head; dir = t.here.worktree; by = { from: t.here.worktree, reason, at: nowIso() };
      }
      // The fingerprint is of this attempt's own commits: from its own base. (An earlier attempt's base would count
      // every commit the main branch gained since as part of this change.)
      const pre = ctx.pre && ctx.pre.base === open.base && ctx.pre.head === head ? ctx.pre : null, fp = pre ? pre.fp : fingerprint(dir, open.base, head);
      const change = pre ? pre.change : changeOf(ctx, dir, open.base, head, fp), failed = blockedHit(st, [head], [change, printOf(fp)]);
      if (failed) { ctx.next = null; stop('already-failed', `${id}: this change already failed a check (${failed.report}${failed.sha === head ? '' : ': the same commits, rebased'}), so it is not handed in again. Commit the fix on top, then set 🔧 BUILT from this worktree`); }
      // Proof at hand-in (the list at proofOf): the tool's own run on exactly this commit, or by day the user's word.
      const fork = forkOf(ctx, head), proof = open.sha === head && open.proof ? open.proof : proofOf(ctx, head, dir, fork);
      const bent = proof.odd?.length > 0 && isNightRun();
      if (proof !== open.proof && (!['none', 'green', 'red-before'].includes(proof.state) || bent)) {
        if (!byReason) {
          // a worktree made before the upgrade holds an isolate.mjs without `check`: the main checkout's copy checks the worktree it is run from
          const own = path.join(dir, path.relative(projectPlace(ctx).worktree, ctx.root), '.claude', 'tools', 'isolate.mjs'), old = exists(own) && !/verb === 'check'/.test(fs.readFileSync(own, 'utf8'));
          ctx.next = `node ${old ? `"${path.join(ctx.root, '.claude', 'tools', 'isolate.mjs')}"` : '.claude/tools/isolate.mjs'} check   (from ${whereOf(ctx, open).split(',')[0]}${old ? ': this worktree\'s own isolate.mjs is older and has no check;' : ','} with everything committed; when it is green: registry.mjs status ${id} "🔧 BUILT")`;
          const tail = isNightRun() ? 'Overnight no exception is made: if they cannot be made green, leave the row as it is and report this line' : 'By day --reason "<what the user said>" hands it in as it is, on record as handed in on the user\'s word';
          stop(proof.state === 'failed' ? 'checks-failed' : 'checks-not-run', `${id}: ${proofWords(proof)}${proof.dirty.length > 1 ? `: ${proof.dirty.slice(1).join(', ')}` : ''}. ${bent && proof.state === 'green' ? 'A program that ran from a temp folder, the project or another place than the launch check found it in is not counted as green overnight: run the checks with the PATH as it was' : proof.state === 'failed' ? `It is not handed in as built: fix it, commit, and run the checks again${fork && proof.runs.some((x) => x.was === 'unknown') ? `. Whether it failed before this task is not on record: only a run of the checks in the main checkout, with nothing uncommitted but the kit's own records, says so (the night's launch makes one; by day: node .claude/tools/isolate.mjs check there), and none is on record for ${fork.slice(0, 7)} or a commit before it` : ''}${proof.runs.some((x) => x.was === 'disagree') ? '. Two runs there that agree settle it: by day, node .claude/tools/isolate.mjs check in the main checkout' : ''}` : `🔧 BUILT is taken once the tool itself has run the project's checks (${proof.runs.map((x) => x.name).join(', ')}) on the commit handed in, in the builder's worktree, with nothing uncommitted`}. ${tail}`);
        }
        proof.waived = { reason, at: nowIso() };
      }
      if (proof !== open.proof) ctx.rowAdd = proofWords(proof);
      if (st.pass && st.pass.sha !== head) st.pass = null; // a PASS is for the commit it checked
      Object.assign(open, { sha: head, built: nowIso(), patches: null, print: null, change, proof }, fp || {}, by ? { handedInBy: by } : {});
      return true;
    }
    const who = `${id} is held by attempt ${open.n} (${whereOf(ctx, open)})${head ? ': 🔧 BUILT is set from that worktree, after its last commit' : ', and that worktree is gone'}`;
    ctx.next = head ? `from ${whereOf(ctx, open).split(',')[0]}: registry.mjs status ${id} "🔧 BUILT"` : null;
    if (isNightRun()) stop(head ? 'not-holder' : 'holder-gone', `${who}. Overnight no exception is made`, 3);
    stop(head ? 'not-holder' : 'holder-gone', `${who}. By day --reason "<why>" hands it in from here${head ? '' : ': the HEAD of this checkout is then recorded as the hand-in'}`);
  }
  if (to === 'VERIFIED' && from !== 'VERIFIED' && !st.legacy && open) {
    const named = [...String(a._[2] || '').matchAll(/([A-Z]+-\d+-verify-([0-9a-f]{7,40})(?:-[A-Za-z0-9]{1,12})?\.md)/gi)].map((m) => ({ name: m[1], sha: m[2].toLowerCase() }));
    // the report is read again: the PASS on record is for the file as it was (its content hash), not for what it says now
    const asRead = () => { try { const [rel, hash] = String(st.pass.file).split('#'); return sha(fs.readFileSync(path.join(ctx.root, rel), 'utf8')).slice(0, 12) === hash; } catch { return false; } };
    if (st.pass && st.pass.sha === open.sha && named.some((r) => r.name === st.pass.report) && !asRead()) { ctx.next = null; stop('no-verdict', `${id}: ${st.pass.report} has changed since the tool read its PASS, so that PASS closes nothing. A new check writes a new report name (a label such as -r2), and registry.mjs verdict ${id} reads it`); }
    if (!st.pass || st.pass.sha !== open.sha || !named.some((r) => r.name === st.pass.report)) {
      // NEXT names `verdict` only for a report on the commit handed in: that one the tool takes
      const fits = open.sha ? named.find((r) => open.sha.startsWith(r.sha)) : null;
      ctx.next = fits ? `registry.mjs verdict ${id} ${ctx.cfg.registryDir}/reports/${fits.name}${isNightRun() ? '' : '   (visual work: add --look-owed, and close with this status after the user\'s look)'}` : null;
      stop('no-verdict', `${id}: ✅ VERIFIED is set by the tool when it reads the verifier's report (registry.mjs verdict ${id} <the verdict file>): no PASS is on record for ${open.sha ? `the commit handed in (${open.sha.slice(0, 7)})${fits ? '' : `, and ${named.map((r) => r.name).join(', ') || 'this status'} is not a report on that commit`}` : 'a commit handed in'}`);
    }
    Object.assign(open, { end: 'passed', ended: nowIso() }); Object.assign(st.pass, { lookOwed: false, closed: nowIso() });
    return true;
  }
  if (to !== 'OPEN' || from === 'OPEN') return false;
  const hadPass = !!st.pass; st.pass = null; // a PASS does not outlive the row going back to OPEN
  if (st.legacy) { st.legacy = false; return true; }
  if (open?.sha) {
    Object.assign(open, { end: 'returned', ended: nowIso() });
    ctx.next = `the builder that goes on with it first runs: registry.mjs start ${id} (from its worktree)`;
    return true;
  }
  return hadPass;
}
