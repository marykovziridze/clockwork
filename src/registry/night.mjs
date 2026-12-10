// registry source: The night's journal, its activity marks and the morning report. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DEFAULTS, ID_TOKEN_RE, say } from './defs.mjs';
import { exists, keyOf, offloadState, offloadedWords, real, sha } from './helpers.mjs';
import { archiveOf, loadConfig } from './config.mjs';
import { cellsOf, classify, readReg, statusOf } from './parse.mjs';
import { night } from './moves.mjs';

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

// Activity marks (set by both guards on every call overnight). A mark is a file's time, set with no read-then-write,
// so hooks running at the same moment cannot damage it. `tick`: the night is awake. `activity/<hash of the checkout's
// real path>`: a call was made from inside that checkout (a builder's worktree). Never throws; false = nothing set.
export function nightMark(root, cwd = '') {
  try {
    if (!nightOpen(launchOf(root))) return false;
    const dir = nightDir(root);
    fs.mkdirSync(path.join(dir, 'activity'), { recursive: true });
    const touch = (f) => { const t = new Date(); try { fs.utimesSync(f, t, t); } catch { fs.closeSync(fs.openSync(f, 'a')); } };
    touch(path.join(dir, 'tick'));
    let top = cwd ? real(cwd) : '';
    while (top && !exists(path.join(top, '.git'))) { const up = path.dirname(top); top = up === top ? '' : up; }
    if (top) touch(path.join(dir, 'activity', sha(top).slice(0, 16)));
    return true;
  } catch { return false; }
}

// One journal line. `e.k` says who wrote it:
//   'reg'     this tool, for a command on a task run with OVERNIGHT=1: id, cmd, exit, why (error code), text (the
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
// Commands that only read (they never make a task "reached"), and the ones that act on the task row they name.
// `next` and `list` name no task and are not journalled; they are in READS for lines an earlier version wrote.
const READS = new Set(['show', 'next', 'list']);
const ON_A_ROW = new Set(['status', 'append', 'show', 'compact', 'dedupe']);
// One spelling per ID, the one rows and the plan use: T-007 and T-07 are T-7.
const idKey = (id) => { const m = /^([A-Z]+)-(\d+)$/.exec(String(id || '')); return m ? keyOf(m[1], m[2]) : ''; };
const taskPrefix = (cfg, prefix) => !!cfg?.idPrefixes?.T && (prefix === 'T' || cfg.idPrefixes[prefix] === cfg.idPrefixes.T);
// Called by the command line after every command: overnight, a command that acts on a task row (or mints one) leaves
// a journal line.
export function journalCommand(ctx, a, out) {
  if (process.env.OVERNIGHT !== '1' || !ctx.root || !ctx.cfg) return;
  const id = idKey(ON_A_ROW.has(a._[0]) ? a._[1] : a._[0] === 'mint' && typeof out.result === 'string' ? out.result : '');
  if (!id || !taskPrefix(ctx.cfg, id.split('-')[0])) return;
  nightJournal(ctx.root, { k: 'reg', id, cmd: a._[0], exit: out.exit, why: out.code, text: a._[0] === 'append' ? a.text ?? a._.slice(2).join(' ') : a._[2], last: out.last });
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
function planOf(root, cfg, l) {
  const file = l.plan ? path.resolve(root, l.plan) : path.join(root, 'PM', 'overnight', 'OVERNIGHT-PLAN.md');
  const text = localText(file);
  if (text === null) return { ids: null, ledger: l.ledger, note: `The plan (${relOf(root, file)}) could not be read, so what was planned is unknown and 'never reached' cannot be listed.` };
  const lines = text.split(/\r?\n/), from = lines.findIndex((x) => /^##\s+Bucket 1\b/i.test(x));
  const ids = [];
  for (let i = from + 1; from >= 0 && i < lines.length && !/^##\s/.test(lines[i]); i++) for (const m of lines[i].matchAll(ID_TOKEN_RE)) if (taskPrefix(cfg, m[1]) && !ids.includes(`${m[1]}-${Number(m[2])}`)) ids.push(`${m[1]}-${Number(m[2])}`);
  const ledger = l.ledger || /^\s*(?:-\s+)?Ledger\s*:\s*(\S.*?)\s*$/im.exec(text)?.[1] || '';
  return { ids, ledger, note: ids.length ? '' : "The plan names no task IDs in Bucket 1, so 'never reached' cannot be listed." };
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

// One task's state for the report. LIMIT of this version: the tool keeps no state per task yet (no attempts, no count
// of failed checks, no stored question), so the state is worked out from the task's ROW as it is now and from what the
// journal saw this night. When the tool keeps a state file per task, this function is the one place that reads it instead.
// Four facts are worked out first, then one table of rules decides (the first rule that fits):
//   planned    the plan's Bucket 1 names the task
//   now        the row's status now: OPEN, BUILT, VERIFYING, VERIFIED, PARKED, …, 'missing' (no row), or, when the
//              registry could not be read, the last status the night set (else 'unread')
//   before     the status before the night: the same as `now` unless the night moved it (then it is not known)
//   did        what the night did to the row, one of:
//                'refused'  a command on it was refused, with no accepted status after it and no accepted retry of
//                           the same command (`bad`: that refused line)
//                'moved'    it set the status, accepted (`set`: every status it set, in order)
//                'minted'   it minted the row, and at most added accepted notes
//                'notes'    only accepted notes: append, compact, dedupe
//                'nothing'  no command, or only reads
// ev: this task's journal lines; row: its status text, undefined when it has no row. Returns { state, line } with state
// one of done, already, parked, out (void, or shipped without a pass), unfinished, never, minted, touched, or skip
// (nothing to say about it).
function taskState(row, ev, planned = true, readable = true) {
  const writes = ev.filter((e) => !READS.has(e.cmd)), okStatus = writes.filter((e) => e.cmd === 'status' && e.exit === 0);
  const set = okStatus.map((e) => String(e.text || '')), setTo = (cls) => set.some((t) => classify(t) === cls);
  // A refusal still stands when no accepted status came after it and the same command was not accepted on a later try
  // (the same command name; the same text where both lines hold one: `append` answered busy, then went through).
  const tail = writes.slice(writes.lastIndexOf(okStatus.at(-1)) + 1);
  const retried = (e, k) => tail.slice(k + 1).some((x) => x.exit === 0 && x.cmd === e.cmd && (!e.text || !x.text || x.text === e.text));
  const bad = tail.filter((e, k) => e.exit !== 0 && !retried(e, k)).at(-1);
  // what the night itself wrote on the row last: the last status it set and the notes it added after that (all its
  // notes when it set none), accepted ones only. An earlier note is overtaken by a later status.
  const said = [set.at(-1) || '', ...tail.filter((e) => e.exit === 0 && e.cmd === 'append').map((e) => String(e.text || ''))].join(' · ');
  // PASS in the form the verify-task skill writes it, with its sha: "verifier PASS not reached" is not a pass
  const passed = /verifier PASS sha [0-9a-f]{7,40}\b/i.test(said) && /look\b.{0,12}\bowed/i.test(said);
  const did = bad ? 'refused' : set.length ? 'moved' : writes.some((e) => e.cmd === 'mint') ? 'minted' : writes.length ? 'notes' : 'nothing';
  const now = !readable ? (set.length ? classify(set.at(-1)) : 'unread') : row === undefined ? 'missing' : classify(row);
  const before = set.length ? 'unknown' : now;
  const out = now === 'VOID' || now === 'LIVE-UNVERIFIED'; // nothing is left for a night to do on such a row
  const word = now === 'missing' ? 'no row in the task registry' : now === 'unread' ? 'row not read' : `row is ${now}`;
  const shaAt = /\bsha ([0-9a-f]{7,40})\b/i.exec(row || '')?.[1], at = shaAt ? ` at ${shaAt}` : '';
  const verdict = /((?:[\w.~-]+\/)*reports\/[A-Z]+-\d+-verify-[0-9a-f]{7,40}\.md)/i.exec(row || '')?.[1];
  const blocks = set.filter((t) => /\bBLOCK\b/.test(t)).length, last = writes.at(-1);
  // what is left to do, said from the row as it is now
  const open = () => (now === 'BUILT' ? `not finished: built${at}, not checked`
    : now === 'VERIFYING' ? `not finished: its check was started${at}, no verdict recorded`
      : now === 'OPEN' && blocks ? `failed ${many(blocks, 'check', 'checks')} this night, not rebuilt since · ${word}`
        : `not finished: ${word}${last?.text ? ` · last: ${last.cmd} "${cut(last.text, 80)}"` : ''}`);
  const question = () => cut((set.filter((t) => classify(t) === 'PARKED').at(-1) || row || '').trim().replace(/^⏸️?\s*PARKED\s*[—–:·-]*\s*/u, ''), 200) || 'parked with no reason in the row';
  const RULES = [
    // a refused command is never hidden, whatever the row is or was: it is unfinished business, with the refused line
    [did === 'refused', 'unfinished', () => `${open()} · its last command was refused (exit ${bad.exit}): ${cut(bad.last, 120)}`],
    // the night closed it: it set ✅ and the row is ✅ now
    [did === 'moved' && now === 'VERIFIED' && setTo('VERIFIED'), 'done', () => `verified${at}${verdict ? ` · ${verdict}` : ''}`],
    // a row the night minted and did not move stays "added", whatever its status and even with the registry unread
    [did === 'minted', 'minted', () => ''],
    // a planned row that was ✅ before the night: its own section, never counted as this night's work
    [planned && before === 'VERIFIED', 'already', () => ''],
    // The check passed this night and only the user's look is owed: the row is 🔎 VERIFYING now, and the night's OWN
    // last status or a note after it says so. A PASS the row carries from an earlier day does not count, and a note
    // that a later status overtook (a BLOCK, a park) does not either.
    [(did === 'moved' || did === 'notes') && now === 'VERIFYING' && passed, 'done', () => 'passed the check · your look still owed'],
    // ✖ VOID or 🚀 LIVE-UNVERIFIED now, on a planned row or by the night's own move: dealt with, not the night's to finish
    [out && (planned || did === 'moved'), 'out', () => `${word}${did === 'moved' ? ', set this night' : did === 'notes' ? ' · the night only added a note' : ''}`],
    // the night itself parked it: it set ⏸ and the row is ⏸ now. A row parked before the night is not this rule's
    [did === 'moved' && now === 'PARKED' && setTo('PARKED'), 'parked', question],
    // any other status the night set leaves work open
    [did === 'moved', 'unfinished', open],
    // nothing done to it: planned is never reached, unplanned has nothing to say
    [did === 'nothing', planned ? 'never' : 'skip', () => (now === 'OPEN' ? '' : `no record this night · ${word}`)],
    // only notes from here on. Outside the plan, or on a row parked before the night: listed as a note, not as work
    [!planned || before === 'PARKED', 'touched', () => (before === 'PARKED' ? 'row was PARKED before the night' : word)],
    // only notes on a planned row that is still open: the night touched it and did not finish it
    [true, 'unfinished', open],
  ];
  const [, state, line] = RULES.find(([fits]) => fits);
  return { state, line: line(), now };
}

// The morning report for the latest launch, as data and as text. Read-only unless opts.save. A piece that cannot be
// read (the plan, the ledger, the task registry, a journal line) becomes a note in the report, not an error.
//   exists false: no launch on record. Otherwise: start, stop, date, over (the stop time has passed or the window is
//   gone), settled, lastActivity, planned (IDs, or null), done/already/parked/out/unfinished/never/minted/touched ([{ id, line }]), flagged, guard,
//   denied, notes, text (what `registry.mjs night` prints), brief (the lines a day session's start shows), saved.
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
  try { rows = rowsOf(root, cfg); } catch (e) { readable = false; notes.push(`The task registry could not be read (${cut(e.message, 120)}): every state below comes from the journal alone.`); }
  const byId = new Map();
  for (const e of journal.lines) { const id = e.k === 'reg' ? idKey(e.id) : ''; if (!id) continue; if (!byId.has(id)) byId.set(id, []); byId.get(id).push(e); }
  const r = { exists: true, start: l.start, stop: l.stop, date: ymd(l.start), planned: plan.ids, done: [], already: [], parked: [], out: [], unfinished: [], never: [], minted: [], touched: [], notes };
  const ids = [...(plan.ids || []), ...[...byId.keys()].filter((id) => !(plan.ids || []).includes(id))];
  const waiting = new Set(); // planned rows that are ⏸ PARKED, ✖ VOID or 🚀 LIVE-UNVERIFIED now: not the window's to finish
  r.plannedNoted = [];       // planned rows the night only added a note to
  for (const id of ids) {
    const ev = byId.get(id) || [], inPlan = (plan.ids || []).includes(id);
    const s = taskState(rows.get(id), ev, inPlan, readable);
    if (s.state === 'skip') continue;
    if (inPlan && ['PARKED', 'VOID', 'LIVE-UNVERIFIED'].includes(s.now)) waiting.add(id);
    if (inPlan && s.state === 'touched') r.plannedNoted.push(id);
    r[s.state].push({ id, line: s.line + (inPlan || s.state === 'minted' || s.state === 'touched' || s.state === 'out' ? '' : `${s.line ? ' · ' : ''}not in the plan's Bucket 1`) });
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
  // Nothing is left for the night to do: every planned task was closed this night, closed before it began, or is
  // parked, void or shipped without a pass (such a task waits for the user, not for the window), and no task the night
  // touched, planned or not, is unfinished.
  const settledIds = new Set([...[...r.done, ...r.already, ...r.parked].map((x) => x.id), ...waiting]);
  const allDone = !!plan.ids?.length && plan.ids.every((id) => settledIds.has(id)) && !r.unfinished.length;
  if (plan.note) notes.unshift(plan.note);
  if (!r.lastActivity) notes.unshift(`Launched ${hm(l.start)}. Nothing was recorded after the launch: the window probably never started working. ${!plan.ids?.length ? '' : !r.never.length ? 'Every planned task was verified before the night. ' : r.already.length ? 'Every planned task not verified before the night is listed under never reached. ' : 'Every planned task is listed under never reached. '}Look at ${log}.`);
  else if (end - r.lastActivity > 30 * 60 && !allDone) {
    notes.unshift(`${now >= l.stop && l.stop ? `Last activity ${hm(r.lastActivity)}, ${span(l.stop - r.lastActivity)} before the stop time: the window probably stopped.` : `Last activity ${hm(r.lastActivity)}, ${span(now - r.lastActivity)} ago, ${l.stop ? 'with the stop time still ahead' : 'and this night has no stop time on record'}: the window may have stopped.`}`
      + `${journal.lines.at(-1)?.k === 'denied' ? ' Its last recorded events are refusals by Claude Code: it was probably waiting at a prompt.' : ''} Look at ${log}.`);
  }
  if (flag.note) notes.push(flag.note);
  if (journal.bad) notes.push(`${many(journal.bad, 'journal line', 'journal lines')} could not be read and ${journal.bad === 1 ? 'is' : 'are'} left out.`);
  if (flag.undated) notes.push(`${many(flag.undated, 'FLAGGED ledger line has', 'FLAGGED ledger lines have')} no readable time and ${flag.undated === 1 ? 'is' : 'are'} not shown: see the ledger.`);
  const head = `Night ${r.date} ${hm(l.start)} → ${l.stop ? hm(l.stop) : 'no stop time'}${r.over ? '' : ' (still running)'}${r.lastActivity ? ` · last activity ${hm(r.lastActivity)}` : ''} · ${plan.ids ? `${plan.ids.length} planned` : 'plan not read'}`;
  const out = [head, ...notes];
  const section = (title, list, fmt = (x) => `  ${x.id}${x.line ? `  ${x.line}` : ''}`, max = 40) => {
    if (!list.length) return;
    out.push(title, ...list.slice(0, max).map(fmt));
    if (list.length > max) out.push(`  … and ${list.length - max} more: ${path.relative(root, journalFile(root, l.start))}`);
  };
  const refused = (withTool) => (e) => `  ${hm(e.t)}  ${withTool || (e.tool && e.tool !== 'Bash') ? `${e.tool || 'tool'}: ` : ''}${cut(e.what, 90)}${e.why ? ` — ${cut(String(e.why).replace(/^Blocked(?: during an overnight run)?:\s*/, ''), 110)}` : ''}`;
  section(`DONE (${r.done.length})`, r.done);
  section(`ALREADY VERIFIED BEFORE THE NIGHT (${r.already.length})`, r.already);
  section(`PARKED — needs your answer (${r.parked.length})`, r.parked);
  section(`VOID OR SHIPPED WITHOUT A PASS — nothing left for the night (${r.out.length})`, r.out);
  section(`FAILED OR NOT FINISHED (${r.unfinished.length})`, r.unfinished);
  section(`NEVER REACHED (${r.never.length})`, r.never);
  section(`FLAGGED BY THE NIGHT, in its own words (${r.flagged.length})`, r.flagged);
  section(`THE GUARD REFUSED ${many(r.guard.length, 'COMMAND')}`, r.guard, refused(false), 20);
  section(`CLAUDE CODE REFUSED ${many(r.denied.length, 'ACTION')} (the window waits for a person after 3 in a row or 20 in total)`, r.denied, refused(true), 20);
  section(`TASK ROWS THE NIGHT ADDED (${r.minted.length})`, r.minted);
  section(`ROWS THE NIGHT ONLY ADDED A NOTE TO (${r.touched.length})`, r.touched);
  out.push('Done, parked and not finished are read from each task\'s row as it is now and from the night\'s journal; the tool does not count failed checks yet.');
  r.text = out.join('\n');
  const idsOf = (list) => (list.length ? ` (${list.slice(0, 8).map((x) => x.id).join(', ')}${list.length > 8 ? ', …' : ''})` : '');
  r.brief = [`${r.over ? 'The last night' : 'A night is running'} (launched ${r.date} ${hm(l.start)}${l.stop ? `, stop time ${hm(l.stop)}` : ''}): ${r.done.length} done${r.already.length ? ` (${r.already.length} more verified before it)` : ''} · ${r.parked.length} parked${idsOf(r.parked)} · ${r.unfinished.length} failed or not finished${idsOf(r.unfinished)} · ${r.never.length} never reached${idsOf(r.never)}${r.out.length ? ` · ${r.out.length} void or shipped without a pass${idsOf(r.out)}` : ''}${r.plannedNoted.length ? ` · ${r.plannedNoted.length} planned only noted${idsOf(r.plannedNoted.map((id) => ({ id })))}` : ''} · ${r.flagged.length} flagged by the night · the guard refused ${r.guard.length}, Claude Code ${r.denied.length}.`,
    ...notes.slice(0, 2), ...r.parked.slice(0, 8).map((x) => `PARKED ${x.id}: ${x.line}`)];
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
