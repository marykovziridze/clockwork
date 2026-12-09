// registry source: Task status moves: which status may follow which. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { NeedsHuman, refuse, say } from './defs.mjs';
import { cellText, offloadState } from './helpers.mjs';
import { classify } from './parse.mjs';

// ---------- task status moves (decision 2026-12-09) ----------
// A task row may move only along this table. Any other move needs --reason "<why>" by day (written into the row) and is
// refused overnight (exit 3), when nobody can say why. A move to the same status (a new note) is always allowed; a status
// without a marker (rows written before 2.7) is never judged. 🚀 LIVE-UNVERIFIED (shipped on the user's say-so, no pass)
// can follow any open status and be verified later; a closed task (✅ VERIFIED, ✖ VOID) reopens only with a reason.
const MOVES = {
  OPEN: ['BUILT', 'VERIFYING', 'LIVE-UNVERIFIED', 'PARKED', 'VOID'],
  BUILT: ['VERIFYING', 'VERIFIED', 'LIVE-UNVERIFIED', 'OPEN', 'PARKED', 'VOID'],
  VERIFYING: ['VERIFIED', 'LIVE-UNVERIFIED', 'OPEN', 'BUILT', 'PARKED', 'VOID'],
  VERIFIED: [],
  'LIVE-UNVERIFIED': ['VERIFYING', 'BUILT', 'VERIFIED', 'OPEN', 'PARKED', 'VOID'],
  PARKED: ['OPEN', 'BUILT', 'LIVE-UNVERIFIED', 'VOID'],
  VOID: [],
};
// Overnight: OVERNIGHT=1, or a live overnight run of this project (its launcher's lock names a running process). The
// lock counts too, so "OVERNIGHT=0 node registry.mjs …" inside the night session cannot switch the rule off.
function night(ctx) {
  if (process.env.OVERNIGHT === '1') return true;
  const lock = path.join(ctx.root || '.', '.claude', '.state', 'overnight.lock');
  try {
    if (offloadState(lock) !== 'local') return false;
    for (const m of fs.readFileSync(lock, 'utf8').matchAll(/^pid=(\d+)$/gm)) { try { process.kill(Number(m[1]), 0); return true; } catch (e) { if (e.code === 'EPERM') return true; } }
  } catch { /* no lock: not overnight */ }
  return false;
}
const allowedFrom = (from) => MOVES[from].join(', ') || 'nothing (final)';

// One status write on a task row: returns the status text to write and sets ctx.next, the one command to run next.
export function judgeTaskMove(ctx, a, id, s, built) {
  const from = classify(s), to = classify(built);
  const reason = a.reason !== undefined && String(a.reason).trim() ? cellText(a.reason) : '';
  if (!MOVES[from] || !MOVES[to] || from === to) return reason ? `${built} · ${reason}` : built;
  let out = built;
  if (!MOVES[from].includes(to)) {
    if (night(ctx)) throw new NeedsHuman(`${id}: ${from} → ${to} is not an allowed move (from ${from}: ${allowedFrom(from)}), and overnight no exception is made. Leave it for the user in the handover`);
    if (!reason) refuse(`${id}: ${from} → ${to} is not an allowed move (from ${from}: ${allowedFrom(from)}). By day it needs --reason "<why>", which is written into the row`);
    out = `${out} · off-table ${from} → ${to}: ${reason}`;
  } else if (reason) out = `${out} · ${reason}`;
  if (to === 'BUILT') ctx.next = `a fresh verifier checks it (verify-task skill), which first sets: registry.mjs status ${id} "🔎 VERIFYING"`;
  else if (to === 'VERIFYING') ctx.next = `when the verifier passes: registry.mjs status ${id} "✅ VERIFIED verifier PASS sha <sha7> · <the verdict file>"`;
  return out;
}

// moves: the table above, so skills and docs can quote the tool instead of copying it.
export function cmdMoves() {
  for (const [from, to] of Object.entries(MOVES)) say(`${from} → ${to.join(', ') || '(final)'}`);
  say('Any other move: --reason "<why>" by day, written into the row; refused overnight.');
  return 'moves';
}
