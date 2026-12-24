#!/usr/bin/env node
// Clockwork registry tool: the ONLY way sessions write registry rows (kit CONTRACT §3, §5, §6).
// Why: IDs collided when sessions inferred them or announced them in chat; whole-file rewrites
// destroyed peers' notes; unguarded rotations lost rows. Every write here: lock, re-read, assert,
// temp file + rename, re-read to verify, release.
// Usage (run from anywhere inside the project, including a worktree):
//   node .claude/tools/registry.mjs mint T --title "…" [--cells "a|b"] [--status "⬜ OPEN"]
//        [--section "## Open"] [--file TASKS.md] [--opened today|YYYY-MM-DD|none] [--claim-branch <b>]
//   … next T · append T-12 --text "…" (or append T-12 "…") · status T-12 "✅ VERIFIED …" · backup --reason <slug>
//   … status on a task row follows the table `moves` prints; another move needs --reason "<why>" (written into the
//        row) and is refused overnight. --reason on an allowed move is written into the row too.
//   … rotate TASKS.md [--dry-run] [--keep-recent 20] · check
//   … show T-12 · list [T] [--status BUILT]            read-only, always the main copy (a worktree copy is stale)
//   … line FACTS.md --section "## Facts" --text "…" [--replace "<exact old line>"]   files without IDs
//   … report HANDOVER-2026-09-30-x.md --from <file>     copy a report into <registryDir>/reports/ (never overwrites)
//   … claim --session <name> --files "a,b" [--ids T-3] [--branch b] [--until "…"] [--hours 12] [--replace-claim]
//        (a second claim adds to the first; --replace-claim drops the earlier files) · release --session <name> · claims
//   Imported as a module (onboard.mjs, guard-edit, tests) it runs nothing: parse, cellsOf, statusOf, classify, rowIdOf, rowIdsOf,
//   isPointer, isVoidDuplicate, countsAsRow, ROW_RE, COUNTER_RE, offloadState/offloadNote and the claim helpers are exported.
//   … night [--write] [--json]  the morning report of the latest overnight launch: every planned or touched task by the
//        status its row has now, planned tasks with no registry command, what the night flagged, what the guard and Claude Code refused. --write also saves it as
//        .claude/.state/reports/NIGHT-<date>.md (git-ignored: it quotes refused commands). A settled report is never replaced; a provisional one (saved while the night
//        still ran) is replaced by the first settled save. Overnight, every command on a task is journalled for it.
//   … start T-12 [--reason "<why>"]   a builder takes the task, from the worktree it builds in; 🔧 BUILT is then set
//        from there and the tool records that worktree's HEAD, with the project's checks as `isolate.mjs check` ran
//        them on that commit (not green: refused; by day --reason hands it in on the user's word). Overnight a stopped builder's task is taken over once
//        per night by a fresh worktree (worktree gone, or quiet for tasks.quietMinutes); past that the task is parked.
//        show T-12 prints the record and `retry:` (may start now · from HH:MM · used up).
//   … verdict T-12 <report> [<report> …] [--look-owed] [--reason "<what the user said>"]   reads the verifier's report(s) on one commit and moves the row:
//        PASS closes it (✅; --look-owed: stays 🔎 until the user's look), BLOCK sends it back to ⬜ and counts a failed
//        check, PARTIAL sets 🔧 and counts "not measured"; the worst of several wins. At tasks.failLimit failed commits
//        or tasks.partialLimit unmeasured runs (default 2) the task is parked for the user (exit 0, "parked"). A PASS counts
//        only for a report a verifier agent is on record as having written (the report-written hook), as it is now; else
//        by day with --reason ("passed on the user's word"), overnight not at all (exit 3, `unproven`).
//   … reopen T-12 --reason "<what the user said>"   the user un-parks a task, by day only; the counts start again
//   … now                       local date and time, "YYYY-MM-DD HH:MM +hh:mm" (any shell; instead of `date`)
//   … port 3000                 the PID listening on a TCP port (lsof, ss or netstat underneath), to stop your own server
//   … secrets <file-or-folder>  key-shaped strings in files to be sent (exit 1 when any; prints the place and the match's first 4 characters)
//   --root <dir> before or after the command: use <dir>'s registries (a staging copy), like CLOCKWORK_ROOT=<dir>
//   … dedupe T-12 [--keep <line>]     one row per ID: drops identical copies; with --keep, renumbers the others
//   … compact T-12 [--keep 1]         moves older status text to <registryDir>/reports/T-12-history.md (appended, never
//        overwritten) and leaves "· history reports/T-12-history.md"; status/append over rowBudget name this command
// Exit 0 ok · 1 refused/invalid · 2 crash · 3 only the user can unblock it · 4 lock busy, run it again. A NEXT: line may
// name the one next command. Last stdout line: "OK <ID>" or "ERR <reason>"; with --json, one JSON object instead.
// registry source: The command line: shell-neutral helpers and the subcommand switch. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Busy, Conflict, NeedsHuman, Refusal, refuse, say } from './defs.mjs';
import { exists, offloadState, parseArgs, real } from './helpers.mjs';
import { loadConfig, resolveRoot } from './config.mjs';
import { releaseLock } from './storage.mjs';
import { cmdMint, cmdNext } from './mint.mjs';
import { cmdCompact } from './compact.mjs';
import { cmdMoves } from './moves.mjs';
import { cmdAppend, cmdStatus } from './status.mjs';
import { cmdReopen, cmdStart } from './start.mjs';
import { cmdVerdict } from './verdict.mjs';
import { cmdDedupe } from './dedupe.mjs';
import { cmdBackup, cmdCheck, cmdRotate } from './rotate.mjs';
import { cmdLine, cmdList, cmdReport, cmdShow } from './views.mjs';
import { cmdClaim, cmdClaims, cmdRelease } from './claims.mjs';
import { cmdNight, journalCommand } from './night.mjs';
export { COUNTER_RE, ROW_RE } from './defs.mjs';
export { offloadNote, offloadState, offloadedWords } from './helpers.mjs';
export { loadConfig, resolveRoot } from './config.mjs';
export { cellsOf, classify, countsAsRow, isPointer, isVoidDuplicate, parse, rowIdOf, rowIdsOf, statusOf } from './parse.mjs';
export { VERDICT_LINE_RE, VERDICT_PATH_RE, verdictFound } from './status.mjs';
export { claimDir, claimPath, claimsHolding, liveClaims, overlaps, worktreeRoots } from './claims.mjs';
export { nightJournal, nightMark, nightReport } from './night.mjs';
export { reportWritten } from './written.mjs';

// ---------- main ----------
// ---------- shell-neutral helpers (cross-check C-9): one node command in bash, zsh, PowerShell or cmd ----------
function cmdNow() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0'), off = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())} ${off < 0 ? '-' : '+'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}
function cmdPort(ctx, a) {
  const port = Number(a._[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) refuse('usage: port <1-65535>');
  const run = (bin, args) => { const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 10000 }); return r.error ? null : r.stdout || ''; };
  let pids = null;
  if (process.platform === 'win32') {
    const o = run('netstat', ['-ano', '-p', 'TCP']);
    if (o !== null) pids = o.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).filter((c) => c.length >= 5 && /LISTEN/i.test(c[3]) && c[1].endsWith(`:${port}`)).map((c) => c[4]);
  } else {
    const o = run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
    if (o !== null) pids = o.split('\n').filter((x) => /^\d+$/.test(x.trim())).map((x) => x.trim());
    else { const s = run('ss', ['-ltnpH', `sport = :${port}`]); if (s !== null) pids = [...s.matchAll(/pid=(\d+)/g)].map((m) => m[1]); }
  }
  if (pids === null) refuse(`no tool to list listening ports here (${process.platform === 'win32' ? 'netstat' : 'lsof or ss'} not found)`);
  pids = [...new Set(pids)];
  return pids.length ? `port ${port}: pid ${pids.join(', ')} (stop only a server you started: kill <pid>)` : `port ${port}: nothing listening`;
}
// "sk-" at the end of a word (task-…, risk-…, disk-…) starts no key; right after an escaped line end or sign (\nsk-…,
// %20sk-…) it can.
const SECRET_RE = /(?:(?<![A-Za-z0-9])|(?<=\\[nrt])|(?<=\\u[0-9A-Fa-f]{4})|(?<=%[0-9A-Fa-f]{2}))sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|BEGIN [A-Z ]*PRIVATE KEY|(?:api|secret)[_-]?key/i;
function cmdSecrets(ctx, a) {
  const target = a._[1];
  if (!target) refuse('usage: secrets <file-or-folder>');
  const top = path.resolve(target);
  if (!exists(top)) refuse(`${top} does not exist`);
  const files = [];
  const walkDir = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!['.git', 'node_modules'].includes(e.name)) walkDir(p); } else if (e.isFile()) files.push(p); } };
  if (fs.statSync(top).isDirectory()) walkDir(top); else files.push(top);
  const hits = [], skipped = [];
  for (const f of files) {
    const st = fs.statSync(f);
    if (offloadState(f, st) === 'offloaded' || st.size > 20 * 1024 * 1024) { skipped.push(path.relative(path.dirname(top), f)); continue; }
    fs.readFileSync(f, 'latin1').split('\n').forEach((l, i) => { const m = SECRET_RE.exec(l); if (m) hits.push(`${path.relative(fs.statSync(top).isDirectory() ? top : path.dirname(top), f)}:${i + 1}: ${m[0].slice(0, 4)}…`); });
  }
  for (const h of hits) say(h);
  for (const s of skipped) say(`NOT SCANNED ${s} (offloaded or over 20 MB)`);
  if (hits.length) refuse(`${hits.length} possible secret(s) in ${files.length} file(s); remove each or confirm it is not one before sending`);
  return `secrets: 0 hits in ${files.length} file(s)${skipped.length ? `, ${skipped.length} not scanned` : ''}`;
}
const NO_ROOT = new Set(['now', 'port', 'secrets', 'moves']);
const COMMANDS = { now: cmdNow, port: cmdPort, secrets: cmdSecrets, mint: cmdMint, next: cmdNext, append: cmdAppend, status: cmdStatus, backup: cmdBackup, rotate: cmdRotate, check: cmdCheck,
  show: cmdShow, list: cmdList, line: cmdLine, report: cmdReport, claim: cmdClaim, release: cmdRelease, claims: cmdClaims, dedupe: cmdDedupe, compact: cmdCompact,
  moves: cmdMoves, night: cmdNight, start: cmdStart, reopen: cmdReopen, verdict: cmdVerdict };
// The OS refused a write (cross-check B-6). The usual cause: Claude Code's sandbox in a worktree session, which may write
// only its own folder, while every registry write goes to the main copy. Say what to do instead of a stack trace.
function denied(ctx, e) {
  const regDir = path.join(ctx.root, ctx.cfg?.registryDir || '.claude'), state = path.join(ctx.root, '.claude', '.state');
  // https://code.claude.com/docs/en/sandboxing (read 2026-11-17): sandboxed commands write the working folder, added
  // folders and the temp folder; "sandbox.filesystem.allowWrite" adds paths.
  return `${e.code}: ${e.path || 'a file'} could not be written (${e.syscall || 'write'}); that write did not happen. `
    + `Registry writes always go to the main copy (${ctx.root}). If Claude Code's sandbox is on, a session may write only its own folder: `
    + `add "sandbox": {"filesystem": {"allowWrite": ["${regDir}", "${state}"]}} to .claude/settings.local.json and restart the session, or run this command from a session in the main checkout. `
    + 'Otherwise check that the folder is writable by you and not on a read-only disk.';
}
// Output: "NEXT: <command>" when there is one next step, then the last line "OK …" or "ERR …". With --json the last line
// is one JSON object instead: { ok, command, result, next, exit } or { ok: false, command, error: { code, message, reason }, next, exit };
// start, show and verdict add task: { id, status, attempt, holder, sha, failedChecks, failLimit, notMeasured, partialLimit,
// parked, question, retryFrom, legacy }; a verdict that parked the task adds parked: true. error.reason is a
// word a caller can act on: no-attempt, held, quiet-wait, not-fresh, not-holder, wrong-branch, holder-gone, replaced, parked, built,
// not-open, main-checkout, no-place, day-started, other-host, night-over, overnight, state-corrupt, state-offloaded,
// no-hand-in, no-verdict, already-failed, stale-sha, bad-report, report-changed, not-built, unproven, checks-failed,
// checks-not-run (🔧 BUILT without the tool's own green run of the project's checks: NEXT names isolate.mjs check).
// Exit 0 ok (also when a verdict parked the task: the answer says so) · 1 refused · 2 crash · 3 only the user can
// unblock it (a move outside the table overnight, a parked task; `start` may have parked the task with it) · 4 busy
// (the registry lock is held): run it again in a moment.
function main() {
  const ctx = { lock: null };
  const json = process.argv.includes('--json');
  let command = '', a = { _: [] };
  process.on('exit', () => { try { releaseLock(ctx); } catch {} });
  // Overnight, a command on a task leaves one line in the night's journal (night.mjs); a line that cannot be written
  // changes nothing here.
  const journal = (out) => { try { journalCommand(ctx, a, out); } catch { /* best effort */ } };
  const done = (result) => {
    const exit = 0;
    if (json) say(JSON.stringify({ ok: true, command, result, next: ctx.next || null, ...(ctx.task ? { task: ctx.task } : {}), ...(ctx.parked ? { parked: true } : {}), exit }));
    else { if (ctx.next) say(`NEXT: ${ctx.next}`); say(`OK ${result}`); }
    process.exitCode = exit;
    journal({ exit, result, last: `OK ${typeof result === 'string' ? result : command}` });
  };
  const fail = (code, message, exit, reason = '') => {
    // a NEXT line goes with a refusal only when the refusal named it itself (one with a reason word)
    const next = reason && ctx.next ? ctx.next : null;
    if (json) say(JSON.stringify({ ok: false, command, error: { code, message, ...(reason ? { reason } : {}) }, ...(next ? { next } : {}), ...(ctx.task ? { task: ctx.task } : {}), exit }));
    else { if (next) say(`NEXT: ${next}`); say(`ERR ${message}`); }
    process.exitCode = exit;
    journal({ exit, code, reason, last: `ERR ${message}` });
  };
  try {
    a = parseArgs(process.argv.slice(2));
    command = a._[0] || '';
    const fn = COMMANDS[a._[0]];
    if (!fn) refuse(`usage: registry.mjs ${Object.keys(COMMANDS).join('|')} … (see the top of this file)`);
    if (NO_ROOT.has(a._[0])) { done(fn(ctx, a)); return; }
    if (a.root) process.env.CLOCKWORK_ROOT = path.resolve(a.root);
    ctx.root = resolveRoot(); ctx.cfg = loadConfig(ctx.root);
    done(fn(ctx, a));
  } catch (e) {
    if (e instanceof NeedsHuman) fail('needs-human', e.message, 3, e.reason);
    else if (e instanceof Busy) fail('busy', e.message, 4);
    else if (e instanceof Refusal || e instanceof Conflict) fail('refused', e.message, 1, e.reason);
    else if (['EPERM', 'EACCES', 'EROFS'].includes(e?.code) && ctx.root) fail('denied', denied(ctx, e), 1);
    else { console.error(e?.stack || e); fail('crash', `crash: ${e?.message || e}`, 2); }
  }
}
// Run only as a command; guard-edit imports the claim helpers above without running anything.
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) main();
