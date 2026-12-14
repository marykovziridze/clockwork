// registry source: The night's journal, its activity marks and the morning report. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DEFAULTS, ID_TOKEN_RE, TASK_LIMITS, say } from './defs.mjs';
import { exists, keyOf, offloadState, offloadedWords, real, sha } from './helpers.mjs';
import { archiveOf, loadConfig } from './config.mjs';
import { cellsOf, classify, readReg, statusOf } from './parse.mjs';
import { openAttempt, placeKey, proofFacts, readTask } from './attempts.mjs';
import { tool } from './verdict.mjs';

// ---------- the night: journal, marks, report ----------
// Rule: the morning report never depends on the night session writing anything. It is worked out from files that
// the launcher, this tool and the hooks wrote as things happened:
//   .claude/.state/overnight-limits.json   overnight.sh, at launch: startEpoch, stopEpoch, the plan and ledger paths.
//                                          A night exists for the report as soon as this file has a startEpoch.
//   .claude/.state/night/<startEpoch>.jsonl  the journal: one appended line per event (below)
//   .claude/.state/night/tick, activity/<hash>   marks: files whose time says "a tool call happened just now"
//   the plan's "## Bucket 1"               what was planned: every task ID in it
//   the ledger                              the night's own words for a FLAGGED item (shown, never read as state)
// The limits file holds the latest launch only; an earlier night's report survives when it was saved (--write).
const stateDir = (root) => path.join(root, '.claude', '.state');
const nightDir = (root) => path.join(stateDir(root), 'night');
const journalFile = (root, start) => path.join(nightDir(root), `${start}.jsonl`);
function launchOf(root) {
  try {
    const f = path.join(stateDir(root), 'overnight-limits.json');
    if (offloadState(f) !== 'local') return null;
    const j = JSON.parse(fs.readFileSync(f, 'utf8')), start = Number(j.startEpoch);
    if (!Number.isInteger(start) || start <= 0) return null;
    return { start, stop: Number(j.stopEpoch) > 0 ? Number(j.stopEpoch) : 0, plan: typeof j.plan === 'string' ? j.plan : '', ledger: typeof j.ledger === 'string' ? j.ledger : '' };
  } catch { return null; }
}
// Marks and journal lines are written only for a night that can still be running: up to 12 hours past its stop time.
// OVERNIGHT=1 set by hand next to an old limits file then adds nothing to that old night.
const nightOpen = (l) => !!l && Date.now() / 1000 <= (l.stop || l.start) + 12 * 3600;

// Activity marks (set by both guards on every call they see overnight: shell commands, edits, agent launches; a tool
// no guard is wired to, such as Read or Grep, sets none). A mark is a file's time, set with no read-then-write,
// so hooks running at the same moment cannot damage it. `tick`: the night is awake. `activity/<hash of the checkout's
// real path>`: a call was made from inside that checkout (a builder's worktree). Never throws; false = nothing set.
// `wake`: set when a call finds `tick` older than the quiet limit (tasks.quietMinutes): the whole night was silent
// until now (a usage limit, a sleeping machine, a prompt nobody answered), so no builder's silence counts from before it.
const touchMark = (f) => { const t = new Date(); try { fs.utimesSync(f, t, t); } catch { fs.closeSync(fs.openSync(f, 'a')); } };
export const activityFile = (root, worktree) => path.join(nightDir(root), 'activity', sha(placeKey(worktree)).slice(0, 16));
export const wakeFile = (root) => path.join(nightDir(root), 'wake');
// Never throws. quietMs: the limit when the caller has it; else it is read from clockwork.json, and only when the
// tick is older than the smallest limit there can be (10 minutes), so an ordinary call reads nothing.
export function nightWake(root, quietMs = 0) {
  try {
    const tick = path.join(nightDir(root), 'tick'), age = Date.now() - fs.statSync(tick).mtimeMs;
    if (age <= 10 * 60_000) return;
    if (!quietMs) { try { quietMs = loadConfig(root).tasks.quietMinutes * 60_000; } catch { quietMs = TASK_LIMITS.quietMinutes[0] * 60_000; } }
    if (age > quietMs) { touchMark(wakeFile(root)); touchMark(tick); }
  } catch { /* no tick yet: nothing was asleep */ }
}
export function nightMark(root, cwd = '') {
  try {
    if (!nightOpen(launchOf(root))) return false;
    const dir = nightDir(root);
    fs.mkdirSync(path.join(dir, 'activity'), { recursive: true });
    nightWake(root);
    touchMark(path.join(dir, 'tick'));
    let top = cwd ? real(cwd) : '';
    while (top && !exists(path.join(top, '.git'))) { const up = path.dirname(top); top = up === top ? '' : up; }
    if (top) touchMark(activityFile(root, top));
    return true;
  } catch { return false; }
}

// One journal line. `e.k` says who wrote it:
//   'reg'     this tool, for a command on a task run with OVERNIGHT=1: id, cmd, exit, why (the refusal's reason word, else the error code), text (the
//             status or note given), last (the last output line)
//   'guard'   guard-bash or guard-edit refused a call: tool, what (the command or file), why, agent
//   'denied'  Claude Code itself refused a call (the PermissionDenied hook): tool, what, why
// Parallel writers need no lock: each line is one write of under 512 bytes (the smallest PIPE_BUF) to a file opened
// for appending, so lines never mix. Long fields are cut to fit, and key-shaped strings are masked, because a refused
// command is shown in the report and in chat. Never throws; false = not written (no night, or the disk refused).
const MAX_LINE = 500;
const SAVE_GRACE = 30 * 60;
const KEYISH = /sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|((?:authorization["']?\s*[:=]\s*["']?(?:bearer|basic|token)?\s*|(?:token|secret|passw(?:or)?d|api[_-]?key|bearer)["']?\s*[=: ]\s*["']?))[^\s"'&]{6,}/gi;
const cut = (s, n) => { const c = [...String(s ?? '').replace(/\s+/g, ' ').trim()]; return c.length > n ? c.slice(0, n - 1).join('') + '…' : c.join(''); };
function whatOf(root, tool, input) {
  const i = input && typeof input === 'object' ? input : {};
  if (typeof i.command === 'string') return i.command;
  const f = i.file_path || i.notebook_path;
  if (typeof f === 'string') { const rel = path.relative(root, f); return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : f; }
  if (tool === 'Agent' || tool === 'Task') return `${i.subagent_type || 'agent'}: ${i.description || ''}`;
  if (tool === 'Workflow') return String(i.name || i.scriptPath || '');
  try { return JSON.stringify(i); } catch { return ''; }
}
export function nightJournal(root, e) {
  try {
    const l = launchOf(root);
    if (!nightOpen(l) || !e || !e.k) return false;
    const line = { t: Math.floor(Date.now() / 1000), k: String(e.k) };
    for (const k of ['id', 'cmd', 'tool', 'agent']) if (e[k]) line[k] = cut(e[k], 40);
    if (Number.isInteger(e.exit)) line.exit = e.exit;
    const what = e.what ?? (e.tool ? whatOf(root, e.tool, e.input) : '');
    // The project's own path and the home folder are shortened for readability. That is cosmetic, not a promise: the
    // journal and the saved report may still hold absolute paths and command text, and both live only under the
    // git-ignored .claude/.state/ on this machine. Key-shaped strings are masked all the same: a line is shown in chat.
    // One rule, for the project's folder and the home folder, each in its real and its given spelling, longest first:
    //  - left: no path-name character (a letter, digit, _ . ~ -) comes right before it, so /backup<root> and
    //    /Volumes/Disk<home> are other folders and stay whole, while @<root> and file://<root> are shortened; a short
    //    option glued to the path (-I<root>, -o<root>: a dash and one letter) is the one exception;
    //  - right: a separator, the end, or a character that is not a path-name character follows; a full stop counts as
    //    the end when the text, a space or a quote comes after it (so <root>-backup and <root>.old stay whole);
    //  - <root>/ before a path-name character is dropped (<root>/a.js is a.js); anything else of the project is
    //    written <project>; the home folder is written ~, with its / kept.
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), sep = esc(path.sep), NAME = '[\\w.~-]';
    const dirs = [[real(root), '<project>'], [root, '<project>'], [real(os.homedir()), '~'], [os.homedir(), '~']].filter(([d], k, all) => d.length > 1 && all.findIndex(([x]) => x === d) === k).sort((a, b) => b[0].length - a[0].length);
    const strip = (x, dir, to) => x.replace(new RegExp(`(?:(?<!${NAME})|(?<=(?:^|\\s)-[A-Za-z]))${esc(dir)}(?:(${sep})(?=${NAME})|(?=${sep}|$|[^\\w.~-]|\\.(?:$|[\\s"'\`])))`, 'g'), (m, slash) => (!slash ? to : to === '~' ? to + path.sep : ''));
    const tidy = (v) => dirs.reduce((x, [dir, to]) => strip(x, dir, to), String(v)).replace(KEYISH, (m, lead) => `${lead || ''}<hidden>`);
    for (const [k, v, n] of [['what', what, 200], ['why', e.why, 200], ['text', e.text, 200], ['last', e.last, 120]]) if (v) line[k] = cut(tidy(v), n);
    let text = JSON.stringify(line);
    while (Buffer.byteLength(text) > MAX_LINE) {
      const k = ['what', 'why', 'text', 'last'].filter((x) => line[x]).sort((a, b) => line[b].length - line[a].length)[0];
      if (!k || [...line[k]].length < 8) return false;
      line[k] = cut(line[k], Math.floor([...line[k]].length * 0.7)); text = JSON.stringify(line);
    }
    const file = journalFile(root, l.start);
    if (offloadState(file) === 'offloaded') return false; // a write could wait on the download for ever
    fs.mkdirSync(nightDir(root), { recursive: true });
    fs.appendFileSync(file, text + '\n');
    return true;
  } catch { return false; }
}
// Commands that only read, and the ones that act on the task row they name. A read is not "touched tonight" and does
// not list a task outside the plan; a journalled read (`show`) still takes a planned task out of NO REGISTRY COMMAND TONIGHT, which
// means "no journal line at all".
// `next` and `list` name no task and are not journalled; they are in READS for lines an earlier version wrote.
const READS = new Set(['show', 'next', 'list']);
const ON_A_ROW = new Set(['status', 'append', 'show', 'compact', 'dedupe', 'start', 'reopen', 'verdict']);
// One spelling per ID, the one rows and the plan use: T-007 and T-07 are T-7.
const idKey = (id) => { const m = /^([A-Z]+)-(\d+)$/.exec(String(id || '')); return m ? keyOf(m[1], m[2]) : ''; };
const taskPrefix = (cfg, prefix) => !!cfg?.idPrefixes?.T && (prefix === 'T' || cfg.idPrefixes[prefix] === cfg.idPrefixes.T);
// Called by the command line after every command: overnight, a command that acts on a task row (or mints one) leaves
// a journal line.
export function journalCommand(ctx, a, out) {
  if (process.env.OVERNIGHT !== '1' || !ctx.root || !ctx.cfg) return;
  const id = idKey(ON_A_ROW.has(a._[0]) ? a._[1] : a._[0] === 'mint' && typeof out.result === 'string' ? out.result : '');
  if (!id || !taskPrefix(ctx.cfg, id.split('-')[0])) return;
  nightJournal(ctx.root, { k: 'reg', id, cmd: a._[0], exit: out.exit, why: out.reason || out.code, text: a._[0] === 'append' ? a.text ?? a._.slice(2).join(' ') : a._[2], last: out.last });
}

// ---------- reading the night back ----------
const p2 = (n) => String(n).padStart(2, '0');
const ymd = (s) => { const d = new Date(s * 1000); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const hm = (s) => { const d = new Date(s * 1000); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
const span = (secs) => { const m = Math.max(0, Math.round(secs / 60)); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
const many = (n, one, more = `${one}S`) => `${n} ${n === 1 ? one : more}`;
// A path for the report: relative inside the project, only the file's name outside it (never an absolute path).
const relOf = (root, f) => { const r = path.relative(root, f); return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : path.basename(f); };
const localText = (f) => { try { return offloadState(f) === 'local' ? fs.readFileSync(f, 'utf8') : null; } catch { return null; } };
function readJournal(root, start) {
  const out = { lines: [], bad: 0 };
  for (const l of (localText(journalFile(root, start)) || '').split('\n')) {
    if (!l.trim()) continue;
    try { const j = JSON.parse(l); if (j && Number.isFinite(j.t) && typeof j.k === 'string') out.lines.push(j); else out.bad++; } catch { out.bad++; }
  }
  return out;
}
// "Planned" = every task ID in the plan's "## Bucket 1" section, in order. ids: null when the plan could not be read.
const planFile = (root, l) => (l?.plan ? path.resolve(root, l.plan) : path.join(root, 'PM', 'overnight', 'OVERNIGHT-PLAN.md'));
// The plan of the latest launch (PM/overnight/OVERNIGHT-PLAN.md in the main checkout unless the launch named another), or null.
export const planText = (root) => localText(planFile(root, launchOf(root)));
function planOf(root, cfg, l) {
  const file = planFile(root, l);
  const text = localText(file);
  if (text === null) return { ids: null, ledger: l.ledger, note: `The plan (${relOf(root, file)}) could not be read, so what was planned is unknown and tasks without a registry command cannot be listed.` };
  const lines = text.split(/\r?\n/), from = lines.findIndex((x) => /^##\s+Bucket 1\b/i.test(x));
  const ids = [];
  for (let i = from + 1; from >= 0 && i < lines.length && !/^##\s/.test(lines[i]); i++) for (const m of lines[i].matchAll(ID_TOKEN_RE)) if (taskPrefix(cfg, m[1]) && !ids.includes(`${m[1]}-${Number(m[2])}`)) ids.push(`${m[1]}-${Number(m[2])}`);
  const ledger = l.ledger || /^\s*(?:-\s+)?Ledger\s*:\s*(\S.*?)\s*$/im.exec(text)?.[1] || '';
  return { ids, ledger, note: ids.length ? '' : "The plan names no task IDs in Bucket 1, so tasks without a registry command cannot be listed." };
}
// The ledger's FLAGGED lines of this night: `| <date HH:MM> | <ID> | <result> | retries <n> |` with FLAGGED in the result.
function flaggedOf(root, ledger, start) {
  const out = { lines: [], undated: 0, note: '' };
  const file = path.resolve(root, ledger || 'PM/overnight/OVERNIGHT-LEDGER.md'), text = localText(file);
  if (text === null) out.note = offloadState(file) === 'missing' ? `The ledger (${relOf(root, file)}) does not exist, so no FLAGGED line of the night can be shown.` : `The ledger (${relOf(root, file)}) could not be read, so the night's FLAGGED lines are not shown.`;
  for (const row of (text || '').split(/\r?\n/)) {
    const c = row.startsWith('|') ? cellsOf(row).map((x) => x.text.trim()) : [];
    if (c.length < 3 || !/\bFLAGGED\b/.test(c[2])) continue;
    const m = /(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?:\s*([+-]\d\d:\d\d))?/.exec(c[0]);
    const at = m ? (m[6] ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00${m[6]}`) : new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]).getTime()) / 1000 : NaN;
    if (!Number.isFinite(at)) { out.undated++; continue; }
    if (at >= start - 60) out.lines.push({ id: c[1] || '—', line: `${hm(at)} ${cut(c[2], 200)}` });
  }
  return out;
}
function rowsOf(root, cfg) {
  const ctx = { root, cfg }, name = cfg.idPrefixes.T, rows = new Map();
  if (!name) return rows;
  for (const f of [archiveOf(name), name]) for (const x of readReg(ctx, f, { mustExist: false }).p.rows) if (x.full) for (const k of x.keys) rows.set(k, (statusOf(x.text)?.text || '').trim());
  return rows;
}

// ---------- the report ----------
// The report does not tell the story of a task ("done tonight", "passed, your look owed", "verified before the
// night"): every guess of that kind from row or note text went wrong somewhere. It sorts each task by the status its
// row has NOW, and adds only facts: what the journal holds, and what the task's record holds about its attempts
// (recordFacts): its attempts, and the checks `verdict` recorded this night.
// Listed: every planned task (the plan's Bucket 1) and every task the night wrote to (a journal line that is not a read).
// One section per task: NO REGISTRY COMMAND TONIGHT for a planned task with no journal line at all, else the section of its status.
// That title is the fact the journal holds; whether the night looked at the task some other way is not known, so it is not said.
const SECTIONS = [['verified', 'VERIFIED'], ['verifying', 'VERIFYING — being checked or waiting for your look'], ['built', 'BUILT'], ['open', 'OPEN'],
  ['parked', 'PARKED — needs your answer'], ['out', 'VOID OR LIVE-UNVERIFIED'], ['nostatus', 'ROW HAS NO KNOWN STATUS'], ['unknown', 'ROW MISSING OR NOT READ'], ['never', 'NO REGISTRY COMMAND TONIGHT']];
const SECTION_OF = { VERIFIED: 'verified', VERIFYING: 'verifying', BUILT: 'built', OPEN: 'open', PARKED: 'parked', VOID: 'out', 'LIVE-UNVERIFIED': 'out' };
// One task: its section and its line. The facts on a line, and no others: planned or not; "minted tonight" (the
// journal has the mint); "touched tonight" with the night's last accepted command; the status the night last set, when
// that is not the last command; and ⚠ with how many of the night's commands on the task did not go through, by kind
// (refused: exit 1 or 3; busy: exit 4, the lock was held and the command is simply run again; crashed: exit 2), and
// the last of them (counted whether or not a later try went through: nothing is judged). A parked row also shows its
// own text: that is the question.
// row: the status text, undefined when there is no row. ev: the task's journal lines. null: nothing to list.
// What a task's record (attempts.mjs) says about this night: exact facts the tool wrote as they happened.
//   attempt <n> replaced tonight (<the evidence>), branch <b> left for you   a stopped builder's task was taken over
//   retry used up (<n> of <limit>)                                           no further takeover this night
//   parked by the tool: builders stopped · failed checks · could not be checked   with the stored question
//   checks tonight: 1 BLOCK, 1 PARTIAL                                       the reports `verdict` read that did not pass
//   PASS tonight for <sha7> (attempt <n>)[, your look owed]                  the PASS on record
//   attempt <n>: handed in <sha7> · attempt <n>: no hand-in                  the attempt open now, when it is tonight's
//   …, checks: build ok, test failed (exit 1) (tool ran them on <sha7>)      with it, the project's checks as the tool ran them:
//                                                                            for the hand-in, else on the commit not handed in
//   checks: test failed (exit 1), was already failing before this task (base <sha7>) …   a task closed tonight whose
//                                                                            hand-in was not green
// "Tonight" = the attempt's night is this launch's stop time. A record that cannot be read is said so, not guessed at.
function recordFacts(root, cfg, id, l) {
  const out = { facts: [], question: '' };
  let st; try { st = readTask({ root, cfg }, id); } catch { out.facts.push('its record could not be read'); return out; }
  if (!st || !(l.stop > 0)) return out;
  const tonight = (x) => x.night === l.stop, used = st.attempts.filter((x) => x.takeover && tonight(x)).length;
  for (const x of st.attempts) if (x.left && x.end === 'superseded' && st.attempts.some((y) => y.n === x.n + 1 && y.takeover && tonight(y))) out.facts.push(`attempt ${x.n} replaced tonight (${cut(x.left.why, 40)})${x.branch ? `, branch ${cut(x.branch, 60)} left for you` : ''}`);
  if (used && used >= cfg.tasks.takeoverLimit) out.facts.push(`retry used up (${used} of ${cfg.tasks.takeoverLimit})`);
  const parkedWhy = { 'builders-stopped': 'builders stopped', 'failed-checks': 'failed checks', 'not-measured': 'could not be checked' }[st.needsUser?.why];
  if (parkedWhy && Date.parse(st.needsUser.since) / 1000 >= l.start) { out.facts.push(`parked by the tool: ${parkedWhy}`); out.question = st.needsUser.question; }
  const bad = ['BLOCK', 'PARTIAL'].map((v) => [v, (st.checks || []).filter((c) => c.night === l.stop && c.verdict === v).length]).filter(([, n]) => n);
  if (bad.length) out.facts.push(`checks tonight: ${bad.map(([v, n]) => `${n} ${v}`).join(', ')}`);
  if (st.pass?.night === l.stop) out.facts.push(`PASS tonight for ${String(st.pass.checked).slice(0, 7)}${st.pass.attempt ? ` (attempt ${st.pass.attempt})` : ''}${st.pass.lookOwed ? ', your look owed' : ''}`);
  const open = openAttempt(st);
  let proof = null; try { proof = open && tonight(open) && proofFacts({ root, cfg }, st); } catch { /* git did not answer: no fact */ }
  if (open && tonight(open)) out.facts.push(`attempt ${open.n}: ${open.sha ? `handed in ${open.sha.slice(0, 7)}` : 'no hand-in'}${proof ? `, ${proof[1]}` : ''}`);
  // a task closed tonight on checks that were not green (red before the task, or the user's word) is never listed as plainly passed
  let shut = null; try { shut = !open && st.pass?.night === l.stop && proofFacts({ root, cfg }, st); } catch { /* no fact */ }
  if (shut?.[3] && !['green', 'none'].includes(shut[3].state)) out.facts.push(shut[1]);
  return out;
}
const kindOf = (e) => (e.exit === 4 || e.why === 'busy' ? 'busy' : e.exit === 2 || e.why === 'crash' ? 'crashed' : 'refused');
// The question of a parked row: its text without the marker, bold or not ("**⏸ PARKED** — …", "⏸ **PARKED** — …",
// "⏸ waits …"). A hyphen counts as a separator only before a space ("- why", never "-5 °C"), and a closing bold or
// italic mark is dropped only when it has no opening one left in the question (the row's own wrapper).
function parkedQuestion(row) {
  let q = String(row).replace(/^[*_\s]*⏸️?[*_\s]*(?:PARKED(?![\w-]))?[*_\s]*(?:(?:[—–:·]|-(?=\s))\s*)*/u, '').trim();
  for (const mark of ['**', '__', '*', '_']) if (q.endsWith(mark) && (q.split(mark).length - 1) % 2 === 1) { q = q.slice(0, -mark.length).trim(); break; }
  return q;
}
function taskEntry(id, row, ev, planned, readable, rec = { facts: [], question: '' }) {
  const writes = ev.filter((e) => !READS.has(e.cmd)), ok = writes.filter((e) => e.exit === 0), lastOk = ok.at(-1), lastSet = ok.filter((e) => e.cmd === 'status' || e.cmd === 'verdict').at(-1);
  if (!planned && !writes.length) return null;
  const now = !readable ? 'unread' : row === undefined ? 'missing' : classify(row);
  const bad = writes.filter((e) => e.exit !== 0), known = !!SECTION_OF[now];
  const rowWord = now === 'missing' ? 'no row in the task registry' : now === 'unread' ? 'the task registry could not be read' : known ? `row is ${now}` : 'the row has no known status';
  const section = planned && !ev.length ? 'never' : SECTION_OF[now] || (now === 'missing' || now === 'unread' ? 'unknown' : 'nostatus');
  const facts = [planned ? 'planned' : 'not in the plan'];
  if (ok.some((e) => e.cmd === 'mint')) facts.push('minted tonight');
  if (writes.length) facts.push(lastOk ? `touched tonight, last accepted: ${lastOk.cmd}${lastOk.text ? ` "${cut(lastOk.text, 60)}"` : ''}` : 'touched tonight, nothing accepted');
  if (lastSet && lastSet !== lastOk) facts.push(lastSet.cmd === 'verdict' ? `the night's last verdict read ${cut(String(lastSet.text || '').split('/').pop(), 60)}` : `the night last set ${classify(String(lastSet.text || ''))}`);
  if (section === 'unknown' || (section === 'never' && now !== 'OPEN')) facts.push(rowWord);
  facts.push(...rec.facts);
  // the night's `start` was answered "started by day": the task was left exactly as the user had it
  if (ev.some((e) => e.cmd === 'start' && e.why === 'day-started')) facts.push('started by day, not touched');
  const kinds = ['refused', 'busy', 'crashed'].map((k) => [k, bad.filter((e) => kindOf(e) === k).length]).filter(([, n]) => n);
  if (bad.length) facts.push(`⚠ ${kinds.map(([k, n]) => `${n} ${k}`).join(', ')} (last: ${bad.at(-1).cmd} exit ${bad.at(-1).exit} ${cut(String(bad.at(-1).last || '').replace(/^ERR\s*/, ''), 100)})`);
  const question = section === 'parked' ? cut(rec.question || parkedQuestion(row), 160) || 'no reason in the row' : '';
  return { id, section, now, planned, touched: writes.length > 0, refused: bad.some((e) => kindOf(e) === 'refused'), crashed: bad.some((e) => kindOf(e) === 'crashed'), question, line: facts.join(' · ') + (question ? ` — ${question}` : '') };
}

// The morning report for the latest launch, as data and as text. Read-only unless opts.save. A piece that cannot be
// read (the plan, the ledger, the task registry, a journal line) becomes a note in the report, not an error.
//   exists false: no launch on record. Otherwise: start, stop, date, over (the stop time has passed or the window is
//   gone), settled, lastActivity, planned (IDs, or null), one list per section (verified, verifying, built, open,
//   parked, out, nostatus, unknown, never: [{ id, line, now, planned, touched, refused, question }]), flagged, guard, denied,
//   notes, text (what `registry.mjs night` prints), brief (the lines a day session's start shows), saved.
// opts.save: true writes .claude/.state/reports/NIGHT-<date>.md if this night has none; 'over' only once the night is
// settled. A settled report is never replaced; a provisional one (saved before the night was settled) is replaced by
// the first settled save.
export function nightReport(root, opts = {}) {
  const l = launchOf(root);
  if (!l) return { exists: false, text: 'No night on record here: overnight.sh has not launched one (or an older Clockwork did, which wrote no start time).' };
  let cfg = opts.cfg;
  if (!cfg) { try { cfg = loadConfig(root); } catch { cfg = Object.assign({}, DEFAULTS); } }
  const now = Date.now() / 1000, notes = [];
  const journal = readJournal(root, l.start), plan = planOf(root, cfg, l), flag = flaggedOf(root, plan.ledger, l.start);
  let rows = new Map(), readable = true;
  try { rows = rowsOf(root, cfg); } catch (e) { readable = false; notes.push(`The task registry could not be read (${cut(e.message, 120)}), so no task's status is known.`); }
  const byId = new Map();
  for (const e of journal.lines) { const id = e.k === 'reg' ? idKey(e.id) : ''; if (!id) continue; if (!byId.has(id)) byId.set(id, []); byId.get(id).push(e); }
  const r = { exists: true, start: l.start, stop: l.stop, date: ymd(l.start), planned: plan.ids, notes };
  for (const [key] of SECTIONS) r[key] = [];
  const planned = new Set(plan.ids || []), listed = [];
  for (const id of [...planned, ...[...byId.keys()].filter((x) => !planned.has(x))]) {
    const t = taskEntry(id, rows.get(id), byId.get(id) || [], planned.has(id), readable, cfg.tasks ? recordFacts(root, cfg, id, l) : undefined);
    if (t) { listed.push(t); r[t.section].push(t); }
  }
  r.flagged = flag.lines;
  r.guard = journal.lines.filter((e) => e.k === 'guard');
  r.denied = journal.lines.filter((e) => e.k === 'denied');
  let tick = 0; try { tick = fs.statSync(path.join(nightDir(root), 'tick')).mtimeMs / 1000; } catch { /* no call was marked */ }
  r.lastActivity = journal.lines.reduce((m, e) => (e.t > m ? e.t : m), tick >= l.start ? tick : 0) || null;
  // over: the stop time has passed or the window is gone. settled: nothing more will change, so the report may be
  // saved for good: the window is gone (its lock is released), or SAVE_GRACE has passed since the stop time (a window
  // still closing tasks at the stop time keeps its lock).
  const locked = exists(path.join(stateDir(root), 'overnight.lock'));
  r.over = (l.stop > 0 && now >= l.stop) || !locked;
  r.settled = !locked || (l.stop > 0 && now >= l.stop + SAVE_GRACE);
  const log = `.claude/.state/overnight-${r.date}.log`, end = l.stop ? Math.min(now, l.stop) : now;
  if (plan.note) notes.unshift(plan.note);
  // A long silence before the stop time is stated as a fact, with no verdict: whether it matters is read from the
  // sections below (a night that finished early is silent too). "Activity" is what the marks and the journal record:
  // shell commands, edits and agent launches (the guards see those), task commands and refusals. A window that only
  // read or searched files leaves no mark, so the line says what was recorded, not that the window stood still.
  if (!r.lastActivity) notes.unshift(`Launched ${hm(l.start)}. Nothing was recorded after the launch: no shell command, edit or agent launch, no task command, no refusal${plan.ids ? ` (${many(plan.ids.length, 'planned task', 'planned tasks')})` : ''}. Look at ${log}.`);
  else if (end - r.lastActivity > 30 * 60) {
    notes.unshift(`Last activity ${hm(r.lastActivity)}, ${now >= l.stop && l.stop ? `${span(l.stop - r.lastActivity)} before the stop time` : `${span(now - r.lastActivity)} ago, ${l.stop ? 'with the stop time still ahead' : 'and this night has no stop time on record'}`}.`
      + `${journal.lines.at(-1)?.k === 'denied' && journal.lines.at(-1).t >= r.lastActivity - 1 ? ' The last recorded event is a refusal by Claude Code; no shell command, edit or agent launch came after it (reads and searches are not recorded).' : ''} The night's window ${locked ? 'still holds its lock' : 'is gone: its lock is released'}. The heartbeat log: ${log}.`);
  }
  if (flag.note) notes.push(flag.note);
  if (journal.bad) notes.push(`${many(journal.bad, 'journal line', 'journal lines')} could not be read and ${journal.bad === 1 ? 'is' : 'are'} left out.`);
  if (flag.undated) notes.push(`${many(flag.undated, 'FLAGGED ledger line has', 'FLAGGED ledger lines have')} no readable time and ${flag.undated === 1 ? 'is' : 'are'} not shown: see the ledger.`);
  const counts = SECTIONS.filter(([key]) => r[key].length).map(([key, title]) => `${r[key].length} ${title.split(' — ')[0].toLowerCase()}`);
  const head = `Night ${r.date} ${hm(l.start)} → ${l.stop ? hm(l.stop) : 'no stop time'}${r.over ? '' : ' (still running)'}${r.lastActivity ? ` · last activity ${hm(r.lastActivity)}` : ''} · ${plan.ids ? `${plan.ids.length} planned` : 'plan not read'}${counts.length ? ` · by status now: ${counts.join(', ')}` : ''}`;
  const out = [head, ...notes];
  const section = (title, list, fmt = (x) => `  ${x.id}${x.line ? `  ${x.line}` : ''}`, max = 40) => {
    if (!list.length) return;
    out.push(title, ...list.slice(0, max).map(fmt));
    if (list.length > max) out.push(`  … and ${list.length - max} more: ${path.relative(root, journalFile(root, l.start))}`);
  };
  const refused = (withTool) => (e) => `  ${hm(e.t)}  ${withTool || (e.tool && e.tool !== 'Bash') ? `${e.tool || 'tool'}: ` : ''}${cut(e.what, 90)}${e.why ? ` — ${cut(String(e.why).replace(/^Blocked(?: during an overnight run)?:\s*/, ''), 110)}` : ''}`;
  for (const [key, title] of SECTIONS) section(`${title} (${r[key].length})`, r[key]);
  section(`FLAGGED BY THE NIGHT, in its own words (${r.flagged.length})`, r.flagged);
  section(`THE GUARD REFUSED ${many(r.guard.length, 'COMMAND')}`, r.guard, refused(false), 20);
  section(`CLAUDE CODE REFUSED ${many(r.denied.length, 'ACTION')} (the window waits for a person after 3 in a row or 20 in total)`, r.denied, refused(true), 20);
  out.push('Each task is listed by the status its row has now, with what the tool recorded about its attempts and its checks.');
  r.text = out.join('\n');
  const idsOf = (list) => (list.length ? ` (${list.slice(0, 8).map((x) => x.id).join(', ')}${list.length > 8 ? ', …' : ''})` : '');
  const stuck = listed.filter((t) => t.refused), crashed = listed.filter((t) => t.crashed);
  r.brief = [`${r.over ? 'The last night' : 'A night is running'} (launched ${r.date} ${hm(l.start)}${l.stop ? `, stop time ${hm(l.stop)}` : ''}), tasks by their status now: ${SECTIONS.filter(([key]) => r[key].length).map(([key, title]) => `${r[key].length} ${title.split(' — ')[0].toLowerCase()}${idsOf(r[key])}`).join(' · ') || 'no task listed'}${stuck.length ? ` · ⚠ ${stuck.length} with a refused command${idsOf(stuck)}` : ''}${crashed.length ? ` · ⚠ ${crashed.length} with a crashed command${idsOf(crashed)}` : ''} · ${r.flagged.length} flagged by the night · the guard refused ${r.guard.length}, Claude Code ${r.denied.length}.`,
    ...notes.slice(0, 2), ...r.parked.slice(0, 8).map((x) => `PARKED ${x.id}: ${x.question}`)];
  r.saved = null;
  if (opts.save === true || (opts.save === 'over' && r.settled)) { try { r.saved = saveNight(root, r); } catch (e) { r.saveError = e.message; } }
  r.brief.push(`Full report: node .claude/tools/registry.mjs night${r.saved ? ` (saved: ${r.saved.path})` : ''}`);
  return r;
}

// .claude/.state/reports/NIGHT-<date>.md: next to the journal, in the folder the installer git-ignores, because a report
// quotes refused commands and may hold absolute paths; it is not for a commit. (The registry's own reports folder,
// <registryDir>/reports/, is commonly committed.) A report saved once the night is settled is never overwritten: that night keeps
// its file (the file names its launch), and a second launch on the same date gets NIGHT-<date>-<HHMM>.md.
// A report saved before the night is settled (`night --write` from the night's own window) is provisional: its first
// line says so, and a later save of the same launch replaces it, until the first settled save, which stays.
const PROVISIONAL = 'Provisional: saved while the night was still running. The first save after the night is settled replaces this file.';
function saveNight(root, r) {
  const dir = path.join(stateDir(root), 'reports'), mark = `Launch: ${r.start}`, provisional = !r.settled;
  const body = `${provisional ? `${PROVISIONAL}\n\n` : ''}# Night report ${r.date}\n\n${mark} · saved ${ymd(Date.now() / 1000)} ${hm(Date.now() / 1000)} by \`registry.mjs night --write\`${provisional ? '' : '; this file is not updated afterwards'}.\n\n\`\`\`\n${r.text}\n\`\`\`\n`;
  fs.mkdirSync(dir, { recursive: true });
  // temp copies a killed save left behind (older than 10 minutes: no save takes that long) are cleared first
  try { for (const f of fs.readdirSync(dir)) if (/^\.NIGHT-.*\.tmp-/.test(f) && Date.now() - fs.statSync(path.join(dir, f)).mtimeMs > 10 * 60 * 1000) fs.unlinkSync(path.join(dir, f)); } catch { /* best effort */ }
  const mine = (text) => text.includes(mark) && text.startsWith(PROVISIONAL);
  const tmp = path.join(dir, `.NIGHT-${r.start}.tmp-${process.pid}`);
  // A new file appears whole or not at all: the text is written to a temp file, which is then linked to its name (a
  // link never replaces a file that is there). So a session saving at the same moment never reads a half-written
  // report and takes it for another launch's. Where the disk has no hard links, the file is created directly.
  const create = (file) => {
    fs.writeFileSync(tmp, body);
    try { fs.linkSync(tmp, file); } catch (e) {
      if (e.code === 'EEXIST') return false;
      try { fs.writeFileSync(file, body, { flag: 'wx' }); } catch (e2) { if (e2.code === 'EEXIST') return false; throw e2; }
    }
    return true;
  };
  try {
    for (const name of [`NIGHT-${r.date}.md`, `NIGHT-${r.date}-${hm(r.start).replace(':', '')}.md`]) {
      const file = path.join(dir, name), rel = path.relative(root, file);
      let other = false;
      for (let tries = 0; tries < 3 && !other; tries++) {
        if (create(file)) return { path: rel, wrote: true, provisional };
        // The name is taken. A file that is not on this disk is never read (that could wait for ever), and is not
        // passed over for the next name either: it may be this very night's report.
        const st = offloadState(file);
        if (st === 'missing') continue; // it went away in between: write it again
        if (st === 'offloaded') throw new Error(`${rel} exists but is ${offloadedWords()}: make it available on this disk first, then run registry.mjs night --write`);
        const had = st === 'local' ? localText(file) : null;
        if (had === null) throw new Error(`${rel} exists but cannot be read, so it is not known whether it is this night's report: look at the file, then run registry.mjs night --write`);
        if (!had.includes(mark)) { other = true; continue; } // another launch's file: the next name
        if (!mine(had)) return { path: rel, wrote: false, provisional: false };
        // Replacing a provisional file: it is read again right before the swap, so a settled report another session
        // saved in between is kept (no lock: what is left is the moment between that read and the rename).
        fs.writeFileSync(tmp, body);
        if (!mine(localText(file) || '')) return { path: rel, wrote: false, provisional: false };
        fs.renameSync(tmp, file);
        return { path: rel, wrote: true, provisional, replaced: true };
      }
      // the name kept being taken and gone again: stop here, not under the second name (that is another launch's)
      if (!other) throw new Error(`${rel} could not be written: the name was taken and gone again ${3} times. Run registry.mjs night --write again`);
    }
  } finally { try { if (exists(tmp)) fs.unlinkSync(tmp); } catch { /* best effort: the temp copy never outlives a save */ } }
  throw new Error(`.claude/.state/reports/NIGHT-${r.date}*.md exist for other launches; a settled report is never overwritten`);
}

// night [--write] [--json]: the report for the latest launch. --write also saves it (see saveNight).
export function cmdNight(ctx, a) {
  const r = nightReport(ctx.root, { cfg: ctx.cfg, save: !!a.write });
  if (a.json) return r;
  for (const line of r.text.split('\n')) say(line);
  if (r.saved) say(r.saved.wrote ? `saved ${r.saved.path}${r.saved.provisional ? ' (provisional: the night is still running; a save after it is settled replaces it)' : ''}` : `already saved: ${r.saved.path} (a settled report is never overwritten)`);
  if (r.saveError) say(`WARN: the report was not saved (${r.saveError})`);
  return r.exists ? `night ${r.date}` : 'night none';
}
