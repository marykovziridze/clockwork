// registry source: Task status moves: the allowed moves, attempts and the failed-attempt stop. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import { LEAD_RE, NeedsHuman, refuse, say } from './defs.mjs';
import { cellText } from './helpers.mjs';
import { classify } from './parse.mjs';
import { editStatus } from './mint.mjs';

// ---------- task status moves (decision 2026-12-09) ----------
// A task row may move only along this table. Any other move needs --reason "<why>" by day (written into the row) and is
// refused overnight, when nobody can say why. A move to the same status (a new note) is always allowed; a status without
// a marker (rows written before 2.7) is never judged. 🚀 LIVE-UNVERIFIED (shipped on the user's say-so, no pass) can
// follow any open status; a closed task (✅ VERIFIED, ✖ VOID) reopens only with a reason.
const MOVES = {
  OPEN: ['BUILT', 'LIVE-UNVERIFIED', 'PARKED', 'VOID'],
  BUILT: ['VERIFYING', 'VERIFIED', 'LIVE-UNVERIFIED', 'OPEN', 'PARKED', 'VOID'],
  VERIFYING: ['VERIFIED', 'LIVE-UNVERIFIED', 'OPEN', 'BUILT', 'PARKED', 'VOID'],
  VERIFIED: [],
  'LIVE-UNVERIFIED': ['VERIFIED', 'OPEN'],
  PARKED: ['OPEN', 'VOID'],
  VOID: [],
};
// Attempts: `start T-12` begins attempt n, written into the row as "[attempt n]". A write that names --attempt must match
// the row's current attempt, so a late session cannot overwrite a newer attempt; overnight, every status move of a task
// names it. A verifier's failure (BUILT or VERIFYING back to OPEN) is a failed attempt, written as "[failed n]"; at the
// limit (clockwork.json failedAttemptLimit, default 2: the overnight skill's "two failed attempts") the task is parked
// for the user instead, and overnight no new attempt starts on it.
const night = () => process.env.OVERNIGHT === '1';
const DEFAULT_FAILED_LIMIT = 2;
const failedLimit = (cfg) => (Number.isInteger(cfg?.failedAttemptLimit) && cfg.failedAttemptLimit > 0 ? cfg.failedAttemptLimit : DEFAULT_FAILED_LIMIT);
const countOf = (word) => (s) => { const all = [...String(s).matchAll(new RegExp(`\\[${word} (\\d+)\\]`, 'g'))]; return all.length ? Number(all.at(-1)[1]) : 0; };
export const attemptOf = countOf('attempt');
const failedOf = countOf('failed');
// Writes "[word n]" into a status text: replaces the last "[word <number>]" or adds " · [word n]".
function withCount(s, word, n) {
  const re = new RegExp(`\\[${word} \\d+\\]`, 'g');
  const all = [...String(s).matchAll(re)];
  if (!all.length) return `${s} · [${word} ${n}]`;
  const last = all.at(-1);
  return s.slice(0, last.index) + `[${word} ${n}]` + s.slice(last.index + last[0].length);
}
const PARKED_FOR_USER = 'needs the user:';
const parkedByStop = (s) => /^⏸/u.test(String(s).trim()) && String(s).includes(PARKED_FOR_USER);
const allowedFrom = (from) => (MOVES[from] || []).join(', ') || 'nothing (final)';

// One write on a task row: checks the attempt it names, the move, and counts a verifier's failure. Returns the status text
// to write; sets ctx.next (the one command to run next) and ctx.exitCode 3 when the task is parked for the user.
export function judgeTaskMove(ctx, a, id, s, built) {
  const from = classify(s), to = classify(built), cur = attemptOf(s);
  const named = a.attempt !== undefined;
  if (named && Number(a.attempt) !== cur) refuse(`${id} is at attempt ${cur}; this write names attempt ${a.attempt}, so another attempt owns the task now. Nothing was written: see registry.mjs show ${id}`);
  if (!MOVES[from] || !MOVES[to] || from === to) return built;
  // What only the user can unblock comes first: overnight, naming the attempt would not make these moves possible.
  if (night() && from === 'PARKED' && parkedByStop(s)) throw new NeedsHuman(`${id} is parked for the user after failed attempts; overnight it is not reopened. Leave it in the handover`);
  if (night() && !MOVES[from].includes(to)) throw new NeedsHuman(`${id}: ${from} → ${to} is not an allowed move (from ${from}: ${allowedFrom(from)}), and overnight no exception is made. Leave it for the user in the handover`);
  if (night() && !named) refuse(`overnight, a task's status move names its attempt: add --attempt ${cur} (registry.mjs start ${id} begins one), so a late session cannot overwrite a newer attempt`);
  let out = built;
  if (!MOVES[from].includes(to)) {
    if (!a.reason || !String(a.reason).trim()) refuse(`${id}: ${from} → ${to} is not an allowed move (from ${from}: ${allowedFrom(from)}). By day it needs --reason "<why>", which is written into the row`);
    out = `${out} · off-table ${from} → ${to}: ${cellText(a.reason)}`;
  }
  if ((from === 'BUILT' || from === 'VERIFYING') && to === 'OPEN') {
    const n = failedOf(s) + 1;
    out = withCount(out, 'failed', n);
    if (n >= failedLimit(ctx.cfg)) {
      const lead = LEAD_RE.exec(out);
      out = `⏸ PARKED ${PARKED_FOR_USER} ${n} failed attempts ·${lead ? out.slice(lead[0].length) : ` ${out}`}`;
      ctx.exitCode = 3;
      ctx.next = `ask the user about ${id}: its verification failed ${n} times (the row says why). Reopen it only on their word: registry.mjs status ${id} "⬜ OPEN <what changes>"`;
      return out;
    }
  }
  const at = named ? ` --attempt ${cur}` : '';
  if (to === 'BUILT') ctx.next = `a fresh verifier checks it (verify-task skill), which first sets: registry.mjs status ${id} "🔎 VERIFYING"${at}`;
  else if (to === 'VERIFYING') ctx.next = `when the verifier passes: registry.mjs status ${id} "✅ VERIFIED verifier PASS sha <sha7> · <the verdict file>"${at}`;
  else if (to === 'OPEN') ctx.next = `start the next attempt: registry.mjs start ${id}`;
  return out;
}

// start T-12: begins the next attempt on an open task and prints the number the attempt's writes name.
export function cmdStart(ctx, a) {
  const id = a._[1];
  if (!id) refuse('usage: start <ID>');
  return editStatus(ctx, a, (s) => {
    const cls = classify(s);
    if (cls === 'PARKED' && parkedByStop(s)) throw new NeedsHuman(`${id} is parked for the user after failed attempts: ask them before a new attempt`);
    if (cls !== 'OPEN') refuse(`${id} is ${cls || 'without a status'}: an attempt starts from ⬜ OPEN`);
    const n = attemptOf(s) + 1;
    ctx.next = `build ${id}; every status write of this attempt names it: registry.mjs status ${id} "🔧 BUILT …" --attempt ${n}`;
    return withCount(s, 'attempt', n);
  });
}

// moves: the table above, so skills and docs quote the tool instead of copying it.
export function cmdMoves() {
  for (const [from, to] of Object.entries(MOVES)) say(`${from} → ${to.join(', ') || '(final)'}`);
  say('Any other move: --reason "<why>" by day, written into the row; refused overnight.');
  say(`A verifier's failure (BUILT or VERIFYING → OPEN) counts as a failed attempt; at the limit (failedAttemptLimit, default ${DEFAULT_FAILED_LIMIT}) the task is parked for the user.`);
  return 'moves';
}
