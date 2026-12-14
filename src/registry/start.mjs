// registry source: start, the takeover of a stopped builder's task, parking, reopen, and the state lines of show. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ID_TOKEN_RE, LEAD_RE, refuse, say } from './defs.mjs';
import { cellText, exists, keyOf, real, stampNow, today } from './helpers.mjs';
import { classify, statusOf } from './parse.mjs';
import { locked } from './storage.mjs';
import { parseId } from './shared.mjs';
import { findRow, planStatus } from './mint.mjs';
import { baseWords, checkCounts, commitTask, forkOf, gitTry, headIn, holds, isAncestor, isNightRun, isTaskId, mine, nightNow, nowIso, openAttempt, openTask, placeKey, prepTask, projectPlace, proofFacts, readTask, samePlace, stop, taskFile, whereOf, writeTask } from './attempts.mjs';
import { activityFile, nightWake, planText, wakeFile } from './night.mjs';

// ---------- a builder that stops halfway ----------
// The tool cannot tell a dead builder from a paused one: both are agents inside the night's one process, with no
// process of their own. So safety does not rest on an "is it in use?" test. It rests on a fence: once an attempt is
// replaced, its worktree can no longer write the task (openTask). The quiet test below is a courtesy that avoids
// throwing away work still in progress, and it is simple on purpose.
//
// Quiet time of an attempt = now − the latest of:
//   its worktree's activity mark   set by the guards on every shell command, edit or agent launch made from inside it
//   git's own files in it          HEAD, index, logs/HEAD: a commit, an add, a checkout
//   the night's wake-up time       set when a call finds the whole night silent for longer than the limit (a usage
//                                  limit, a sleeping machine): a builder that was only paused gets the full time again
//   the attempt's start
// Why both clocks: a recorded session showed that a builder subagent's calls reach the hooks with its worktree as the
// working folder. Builders started inside a workflow could not be recorded, so whether theirs do is not known; for
// them git's own files are the clock. The later of the two counts, so neither case is replaced early.
// Limits: a builder that only reads, or runs one command, for longer than the limit looks quiet and may be replaced.
// The fence makes that safe; the cost is that builder's work.
const fileTime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
function quietOf(ctx, att) {
  let last = Math.max(Date.parse(att.started) || 0, fileTime(activityFile(ctx.root, att.worktree)), fileTime(wakeFile(ctx.root)));
  const gd = headIn(att.worktree) ? gitTry(att.worktree, ['rev-parse', '--absolute-git-dir']) : null; // a slow git stops the command (exit 4): it is never read as "no commits lately"
  if (gd) for (const f of ['HEAD', 'index', path.join('logs', 'HEAD')]) last = Math.max(last, fileTime(path.join(gd, f)));
  return { last, ms: Math.max(0, Date.now() - last) };
}
// Is the attempt's worktree gone? git no longer lists it, lists it as prunable, or its folder is missing.
function goneWhy(ctx, att) {
  if (!exists(att.worktree)) return 'folder gone';
  const list = gitTry(ctx.root, ['worktree', 'list', '--porcelain']);
  if (list === null) return '';
  const block = list.split(/\r?\n\r?\n+/).find((b) => { const m = /^worktree (.+)$/m.exec(b); return m && placeKey(real(m[1].trim())) === placeKey(att.worktree); });
  return !block ? 'worktree removed' : /^prunable\b/m.test(block) ? 'worktree prunable' : '';
}
// Day work is opt-in: the night never takes over an attempt started by day unless the plan lists the task in its line
// "Continue overnight (tasks started by day): T-12, T-15". A missing plan or line counts as none.
function planContinues(ctx) {
  const m = /^\s*(?:[-*]\s+)?Continue overnight \(tasks started by day\)\s*:\s*(.*)$/im.exec(planText(ctx.root) || '');
  return m ? [...m[1].matchAll(ID_TOKEN_RE)].map((x) => keyOf(x[1], x[2])) : [];
}
// Overnight, another worktree holds the task's open attempt: may a fresh builder take over? One table, the first row
// that applies decides; `start` acts on it and `show` prints it as its `retry:` line.
//   the attempt is another machine's                       other-host   exit 3 (its quiet time cannot be judged from here)
//   started by day, and the plan does not list the task    day-started  exit 3, not parked: left exactly as it was
//   its worktree is gone                                   stopped
//   quiet for less than tasks.quietMinutes                 wait         exit 1, with the time a retry may start
//   else                                                   stopped
// stopped → a takeover, unless the task already used its takeovers this night (usedUp): then it is parked.
// The cap is asked last on purpose: a task is parked only when its current builder has really stopped, never while
// that builder may still be working or has handed in.
function retryDecision(ctx, st, open, N, goneAlready = '') {
  const lim = ctx.cfg.tasks, used = st.attempts.filter((x) => x.takeover && x.night === N.night).length;
  const out = { used, usedUp: used >= lim.takeoverLimit };
  if (!mine(ctx, open)) return { ...out, kind: 'other-host' };
  if (open.night == null && !planContinues(ctx).includes(st.id)) return { ...out, kind: 'day-started' };
  const gone = goneAlready || goneWhy(ctx, open);
  if (gone) return { ...out, kind: 'stopped', why: gone };
  const need = lim.quietMinutes * 60_000;
  nightWake(ctx.root, need);
  const q = quietOf(ctx, open);
  return q.ms < need ? { ...out, kind: 'wait', from: q.last + need } : { ...out, kind: 'stopped', why: `quiet ${Math.floor(q.ms / 60_000)} min` };
}
// Every time a person reads is this machine's local time (as the night's stop time is), and `show` says so.
const clock = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}`; };
const dayClock = (iso) => { const d = new Date(iso), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${clock(d.getTime())} local time`; };

// What a replaced attempt leaves: its worktree's HEAD at that moment (its branch's tip when the folder is gone, its
// base when the branch is gone too), and `own`, the commits it made itself: base..head, without anything the new
// builder's starting commit already holds (commits of the main branch the old one had pulled in are not its own).
// An attempt that stopped before its first commit leaves an empty list.
export function leftOf(ctx, att, newHead, why, folderReused = false) {
  let head = folderReused ? null : headIn(att.worktree); // a folder made again for another branch: its HEAD is not this attempt's
  if (!head && att.branch) head = gitTry(ctx.root, ['rev-parse', '--verify', '-q', `refs/heads/${att.branch}^{commit}`]);
  head = head || att.base;
  const own = (gitTry(ctx.root, ['rev-list', '--max-count=500', head, `^${att.base}`, ...(newHead ? [`^${newHead}`] : [])]) || '').split('\n').filter(Boolean);
  return { at: nowIso(), head, own, why };
}
// A new status in front of the row's earlier text, which stays as history after a separator.
export const restatus = (s, next) => { const m = LEAD_RE.exec(s), tail = (m ? s.slice(m[0].length) : s).trim(); return !tail ? next : tail.startsWith('·') ? `${next} ${tail}` : `${next} · ${tail}`; };
const newAttempt = (st, here, N, takeover) => ({ n: st.attempts.length + 1, started: nowIso(), night: N.night, host: here.host, worktree: here.worktree, branch: here.branch, commonDir: here.commonDir,
  base: here.head, sha: null, patches: null, print: null, landed: [], takeover, end: null, left: null });

// start T-12 [--reason "<why>"]: a builder says "this task is mine", from the worktree it builds in. Inside the lock,
// so two builders starting at once are answered one after the other: the first gets the attempt, the second this table.
//   the task is parked (needsUser)                         exit 3
//   overnight, after the stop time                         exit 3  the night is over
//   overnight, from the main checkout                      exit 1  run it from the builder's worktree
//   from a worktree whose attempt was replaced             exit 3  (openTask)
//   the open attempt is this worktree's                    OK, nothing changes (its folder, still on its branch: `holds`)
//   the row is not ⬜ OPEN                                  exit 1  (🔧 BUILT, 🔎 VERIFYING: built, verify it)
//   no open attempt                                        a new attempt, OK
//   another worktree's open attempt, by day                exit 1; with --reason it is taken over at once
//   another worktree's open attempt, overnight             retryDecision above
//   …and its commits are already in the main branch        exit 3  merged before the hand-in: the user settles it by day
// A takeover needs a fresh worktree: one whose HEAD holds the old attempt's own commits is refused (exit 1). One
// exception, by day (so with the user's --reason): those commits are already in the default branch (origin's, or the
// main checkout's HEAD). The work was merged; every worktree made from now on holds it, and that is not a stale copy.
export function cmdStart(ctx, a) {
  const id = parseId(a._[1]);
  if (!isTaskId(ctx, id.key, a.file)) refuse(`usage: start <task ID> [--reason "<why>"]; ${a._[1]} is not a task`);
  prepTask(ctx, id.key, a.file);
  return locked(ctx, () => {
    const found = findRow(ctx, a), { live } = found, key = found.row.key;
    const t = openTask(ctx, a, live, found.row);
    if (!t) return `${key} (not a git project: no attempt is recorded, any session may set 🔧 BUILT)`;
    const { st, here, row } = t, N = nightNow(ctx), cls = classify(statusOf(row.text)?.text || '');
    ctx.task = taskJson(ctx, st, cls);
    if (st.needsUser) stop('parked', `${key} is parked and waits for the user: ${st.needsUser.question} By day: registry.mjs reopen ${key} --reason "<what the user said>"`, 3);
    if (N.stopped) stop('night-over', `the night is over (the stop time has passed): no attempt starts on ${key}. Save what you have and report`, 3);
    if (!here) stop('no-place', `start is run from the checkout the task is built in; this folder is not a checkout of this project`);
    if (N.on && here.main) stop('main-checkout', `run it from the builder's worktree: overnight no task is built in the main checkout`);
    // The attempt's worktree by the rule a hand-in goes by (`holds`): its folder, still on its branch. A folder that
    // was removed and made again for another branch is not it: that attempt's worktree is gone.
    const open = openAttempt(st), reused = !!open && samePlace(ctx, here, open) && !holds(ctx, here, open);
    if (open && !reused && samePlace(ctx, here, open)) return `${key} attempt ${open.n} is already yours (${whereOf(ctx, open)})`;
    // The same folder on another branch whose HEAD still holds what the attempt had (its branch's tip, or its base
    // when that branch is gone): the builder switched or renamed its branch. Its own attempt is not taken over (that
    // would spend the night's one retry); it goes back to the attempt's branch, taking the commits made here along.
    // By day with --reason the user's word decides, as for any takeover.
    if (reused && open.branch && open.branch !== 'HEAD' && here.head && !(!N.on && a.reason !== undefined && String(a.reason).trim())) {
      const had = gitTry(ctx.root, ['rev-parse', '--verify', '-q', `refs/heads/${open.branch}^{commit}`]) || open.base;
      if (had === here.head || isAncestor(ctx.root, had, here.head)) {
        ctx.next = `git switch -C ${open.branch}   (this folder, back on the attempt's branch with the commits made here; then registry.mjs status ${key} "🔧 BUILT")`;
        stop('wrong-branch', `${key} attempt ${open.n} is this folder's own, started on branch ${open.branch}; the folder is on ${here.branch} now, and 🔧 BUILT is taken only from the attempt's branch. Nothing is taken over`);
      }
    }
    if (cls !== 'OPEN') {
      const built = ['BUILT', 'VERIFYING'].includes(cls);
      if (built) ctx.next = `registry.mjs status ${key} "⬜ OPEN <why it is reworked>"   (only for a rework, after a verifier's PARTIAL or BLOCK; then start again)`;
      stop(built ? 'built' : 'not-open', built ? `${key} is built: verify it (the row is ${cls}); nothing to start. A rework starts from ⬜ OPEN` : `${key} is ${cls}, not ⬜ OPEN: an attempt starts on an open task`);
    }
    if (!here.head) stop('no-place', 'this checkout has no commit yet: commit once, then start');
    if (!open) {
      const att = newAttempt(st, here, N, false);
      st.attempts.push(att); st.legacy = false;
      writeTask(ctx, st);
      ctx.task = taskJson(ctx, st, cls);
      const base = baseWords(ctx, forkOf(ctx, att.base) || att.base); // read, never run: `start` holds the lock
      ctx.next = `${base[1]}build, commit by path, then from this worktree: registry.mjs status ${key} "🔧 BUILT"`;
      return `${key} attempt ${att.n} started (${whereOf(ctx, att)})${base[0]}`;
    }
    const held = `${key} is held by attempt ${open.n} (${whereOf(ctx, open)}, started ${dayClock(open.started)})${reused ? `; this folder is on branch ${here.branch} now, so that attempt's worktree is gone` : ''}`;
    let why;
    if (!N.on) {
      if (!(a.reason !== undefined && String(a.reason).trim())) stop('held', `${held}. By day: start ${key} --reason "<why>" from a fresh worktree takes it over, and that worktree can then no longer write the task`);
      why = `by day: ${cellText(a.reason)}`;
    } else {
      const d = retryDecision(ctx, st, open, N, reused ? 'folder used again for another branch' : '');
      if (d.kind === 'other-host') stop('other-host', `${held} on another machine; whether it stopped cannot be judged from here`, 3);
      if (d.kind === 'day-started') stop('day-started', `${key} was started by day, not yours to continue: the plan does not list it under "Continue overnight (tasks started by day)". It is left as it is`, 3);
      if (d.kind === 'wait') stop('quiet-wait', `${held}; builder ${open.n} may still be working. ${d.usedUp ? `The task has used its ${ctx.cfg.tasks.takeoverLimit} takeover(s) this night: if it is still quiet at ${clock(d.from)}, start parks it` : `A retry may start at ${clock(d.from)}`}. Take another item and come back: registry.mjs show ${key} prints the time`);
      // The stopped builder's commits are already in the main branch (merged before the hand-in): every fresh worktree
      // holds them, so no takeover can ever start, and parking would blame a builder that finished. Only the user can
      // say what it is: exit 3, nothing changed.
      const done = leftOf(ctx, open, here.head, d.why, reused);
      if (done.head !== open.base && [gitTry(ctx.root, ['rev-parse', '--verify', '-q', 'refs/remotes/origin/HEAD^{commit}']), projectPlace(ctx).head].some((h) => h && isAncestor(ctx.root, done.head, h)))
        stop('merged', `${held}, and its commits (${done.head.slice(0, 7)}) are already in the main branch, before 🔧 BUILT was set. Overnight it is left as it is: take the next item. By day, from the main checkout: registry.mjs status ${key} "🔧 BUILT" --reason "<why>"`, 3);
      if (d.usedUp) park(ctx, t, live, N, d.why);
      why = d.why;
    }
    const left = leftOf(ctx, open, here.head, why, reused);
    const made = Number(gitTry(ctx.root, ['rev-list', '--count', `${open.base}..${left.head}`]) || 0) > 0;
    const merged = !N.on && [gitTry(ctx.root, ['rev-parse', '--verify', '-q', 'refs/remotes/origin/HEAD^{commit}']), projectPlace(ctx).head].some((h) => h && isAncestor(ctx.root, left.head, h));
    if (made && !merged && (here.head === left.head || isAncestor(ctx.root, left.head, here.head))) stop('not-fresh', `this worktree already holds the commits of attempt ${open.n} (${left.head.slice(0, 7)}): a takeover starts in a fresh worktree from the base, without them`);
    Object.assign(open, { end: 'superseded', ended: left.at, left });
    const att = newAttempt(st, here, N, true);
    st.attempts.push(att); st.legacy = false;
    const note = cellText(`attempt ${att.n} started · attempt ${open.n}${open.branch ? ` (branch ${open.branch})` : ''} replaced: ${why}`);
    commitTask(ctx, st, live, row, planStatus(ctx, live, row, row.id, (s) => `${s} · ${note}`));
    ctx.task = taskJson(ctx, st, cls);
    const base = baseWords(ctx, forkOf(ctx, att.base) || att.base);
    ctx.next = `${base[1]}build, commit by path, then from this worktree: registry.mjs status ${key} "🔧 BUILT"`;
    return `${key} attempt ${att.n} started: took over from attempt ${open.n} (${why}); ${open.branch ? `its branch ${open.branch} is` : 'its work is'} left for the user${base[0]}`;
  });
}
// The task's takeovers for this night are used up and its builder stopped again: park it with a question for the user,
// in the record and in the row, and answer exit 3. The night goes on with the next item.
function park(ctx, t, live, N, why) {
  const { st, row } = t, open = openAttempt(st);
  // the builders that stopped this night: the one open now, and each one replaced by a takeover of this night (an
  // attempt started by day and taken over tonight is one of them, though its own start was not at night)
  const stopped = st.attempts.filter((x) => x === open || (x.end === 'superseded' && st.attempts.some((y) => y.n === x.n + 1 && y.takeover && y.night === N.night))), branches = stopped.map((x) => x.branch).filter(Boolean);
  // the tool's own run on the commit the last builder stopped at says why, when it is red: the question names the checks
  let run = null; try { run = proofFacts(ctx, st)?.[3]; } catch { /* git did not answer: the plain question */ }
  const red = (run?.runs || []).filter((x) => !['ok', 'not-run'].includes(x.state)).map((x) => `${x.name} ${x.state === 'failed' ? `failed (exit ${x.exit})` : x.state === 'timeout' ? 'did not end' : 'stopped'}`);
  const question = cellText(`${red.length ? `The checks stayed red (${red.join(', ')} on ${run.sha.slice(0, 7)}): ${stopped.length} builder${stopped.length === 1 ? '' : 's'} stopped without a hand-in` : `${stopped.length === 2 ? 'Two' : stopped.length} builder${stopped.length === 1 ? '' : 's'} stopped halfway`} (${branches.length ? `${branches.length === 1 ? 'branch' : 'branches'} ${branches.join(', ')} ${branches.length === 1 ? 'is' : 'are'} left for you` : 'no branch is left'}). Reopen, or split the task?`);
  Object.assign(open, { end: 'stopped', ended: nowIso(), left: leftOf(ctx, open, null, why) });
  st.needsUser = { why: 'builders-stopped', since: nowIso(), question };
  commitTask(ctx, st, live, row, planStatus(ctx, live, row, row.id, (s) => restatus(s, `⏸ PARKED needs the user: ${question}`)));
  stop('parked', `${row.key} is parked: ${question} (builder ${open.n}: ${why}). Take the next item; the user reopens it by day`, 3);
}

// reopen T-12 --reason "<what the user said>": the user un-parks a task, by day only. Clears the flag, ends an attempt
// still open, sets the checks so far aside (floor: the count of failed and not-measured checks starts again), and writes "⬜ OPEN reopened <date>: <reason>". A record that cannot be used is moved aside
// (T-12.json.corrupt-<stamp>) and a clean one started. The fences of the attempts ended so far are lifted with the
// flag (fenceOff): the user has put the task back in play, for any worktree.
export function cmdReopen(ctx, a) {
  const id = parseId(a._[1]);
  if (!isTaskId(ctx, id.key, a.file)) refuse(`usage: reopen <task ID> --reason "<what the user said>"; ${a._[1]} is not a task`);
  if (isNightRun()) stop('overnight', `reopen ${id.key} is the user's to run, by day: overnight a parked task stays parked. Take the next item`, 3);
  if (!(a.reason !== undefined && String(a.reason).trim())) refuse('reopen needs --reason "<what the user said>" (it is written into the row)');
  prepTask(ctx, id.key, a.file); // git is asked before anything is moved or written: a slow git (exit 4) leaves the record as it was
  let aside = ''; // outside the lock's function: that is run again after a refused row write, and must still know
  return locked(ctx, () => {
    const found = findRow(ctx, a), { live } = found, key = found.row.key;
    if (!projectPlace(ctx)) refuse(`nothing to reopen: this project is not a git checkout, so the tool keeps no record for ${key}`);
    try { readTask(ctx, key); } catch (e) {
      if (e.reason !== 'state-corrupt') throw e;
      aside = `${taskFile(ctx, key)}.corrupt-${stampNow()}`; fs.renameSync(taskFile(ctx, key), aside);
    }
    const t = openTask(ctx, a, live, found.row, { fence: false }), { st, row } = t;
    if (!st.needsUser && !aside) refuse(`nothing to reopen: ${key} is not parked in its record. A row's status is changed with status ${key} "<marker> …"`);
    const open = openAttempt(st);
    if (open) Object.assign(open, { end: 'reopened', ended: nowIso() });
    for (const x of st.attempts) if (['superseded', 'stopped'].includes(x.end) && !x.fenceOff) x.fenceOff = nowIso();
    Object.assign(st, { needsUser: null, floor: st.checks.length, pass: null }); // the count starts again; a commit that failed stays refused (blockedHit)
    commitTask(ctx, st, live, row, planStatus(ctx, live, row, row.id, (s) => restatus(s, `⬜ OPEN reopened ${today()}: ${cellText(a.reason)}`)));
    if (aside) say(`NOTICE: the unusable record was moved aside as ${path.relative(ctx.root, aside)}`);
    ctx.next = `a builder runs registry.mjs start ${key} from its worktree`;
    return `${key} reopened`;
  });
}

// ---------- what show and --json say about a task's record (read-only: nothing is made or changed) ----------
export function taskJson(ctx, st, cls) {
  const open = openAttempt(st), last = st.attempts.at(-1), n = checkCounts(st, open?.sha ?? st.checks?.at(-1)?.sha);
  return { id: st.id, status: cls, attempt: (open || last)?.n ?? null, holder: open ? { worktree: open.worktree, branch: open.branch, host: open.host } : null, sha: open?.sha ?? null,
    failedChecks: n.failed, failLimit: ctx.cfg.tasks.failLimit, notMeasured: n.notMeasured, partialLimit: ctx.cfg.tasks.partialLimit,
    parked: !!st.needsUser, question: st.needsUser?.question ?? null, retryFrom: null, legacy: !!st.legacy };
}
// The lines `show T-12` adds under the row: the open attempt and who holds it, the checks the tool ran for its hand-in
// (`built:`) or on a commit not handed in (`not handed in:`), a replaced attempt, the parked
// question, and `retry:`, the answer a fresh builder's `start` would get now, so the night's main session can ask
// without spending an agent launch on finding out.
export function taskLines(ctx, key, cls) {
  if (!projectPlace(ctx)) return [];
  let st; try { st = readTask(ctx, key); } catch (e) { return [`state: ${e.message}`]; }
  if (!st) return [];
  const out = [], open = openAttempt(st), N = nightNow(ctx);
  ctx.task = taskJson(ctx, st, cls);
  if (st.needsUser) out.push(`state: parked, needs the user: ${st.needsUser.question}`);
  if (st.legacy) out.push('state: built before the tool kept records (legacy): no attempt on record');
  for (const x of st.attempts.filter((y) => y.left)) out.push(`state: attempt ${x.n}${x.branch ? ` (branch ${x.branch})` : ''} ${x.end === 'superseded' ? 'replaced' : 'stopped'}: ${x.left.why}; ${x.left.own.length} commit(s) of its own, left for the user`);
  if ((st.checks || []).length > (st.floor || 0)) out.push(`checks: ${ctx.task.failedChecks} of ${ctx.task.failLimit} failed · ${ctx.task.notMeasured} of ${ctx.task.partialLimit} not measured${st.floor ? ` (counted since the user's reopen; ${st.floor} earlier set aside)` : ''}`);
  if (st.pass) out.push(`state: ${st.pass.by === 'user' ? `passed on the user's word ("${st.pass.reason}"), no verifier's PASS,` : 'verifier PASS'} on record for ${st.pass.checked.slice(0, 7)} (${st.pass.report})${st.pass.lookOwed ? ' · the user\'s look owed' : ''}`);
  if (open) out.push(`state: attempt ${open.n}${open.takeover ? ' (took over)' : ''} · ${whereOf(ctx, open)} · started ${open.night == null ? 'by day' : 'overnight'} ${dayClock(open.started)} · ${open.sha ? `handed in ${open.sha.slice(0, 7)}` : 'no hand-in yet'}`);
  const proof = proofFacts(ctx, st);
  if (proof) out.push(`${proof[0] ? 'built' : 'not handed in'}: ${proof[1]}`);
  if (proof?.[2]) out.push(`ran: ${proof[2]}`);
  if (!open || open.sha || cls !== 'OPEN' || st.needsUser) return out;
  if (!N.on) { out.push(`retry: by day, registry.mjs start ${key} --reason "<why>" from a fresh worktree takes over`); return out; }
  if (N.stopped) { out.push('retry: no, the night is over'); return out; }
  const d = retryDecision(ctx, st, open, N);
  if (d.kind === 'wait') ctx.task.retryFrom = new Date(d.from).toISOString();
  out.push(`retry: ${d.usedUp ? `used up (${d.used} of ${ctx.cfg.tasks.takeoverLimit} this night)${d.kind === 'stopped' ? `; builder ${open.n} stopped (${d.why}): the next start parks the task` : ''}`
    : d.kind === 'other-host' ? 'no, the attempt is another machine\'s'
      : d.kind === 'day-started' ? 'no, started by day and not listed under "Continue overnight" in the plan'
        : d.kind === 'wait' ? `from ${clock(d.from)} local time (builder ${open.n} may still be working)` : `may start now (${d.why})`}`);
  return out;
}
