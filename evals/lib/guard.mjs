// The two brakes on a round: the user's machine (their settings file, their CLAUDE.md, the free disk space) and the
// money (a cap that is kept on disk with the round, a running total, and a worst case for every run whose cost is
// not known).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

// ── the machine ────────────────────────────────────────────────────────────────────────────────────────────────────
const WATCHED = () => ['settings.json', 'CLAUDE.md'].map((f) => path.join(os.homedir(), '.claude', f));
const print = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return 'absent'; } };
export const fingerprint = () => Object.fromEntries(WATCHED().map((f) => [f, print(f)]));
export const freeBytes = (dir) => { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); };
// Returns '' when all is well, else the reason everything must stop.
export function machineTrouble(before, { minFreeGb, workDir }) {
  const now = fingerprint();
  for (const f of Object.keys(before)) if (before[f] !== now[f]) return `${f} changed while the evals ran (it was ${before[f] === 'absent' ? 'absent' : 'there'}, it is now ${now[f] === 'absent' ? 'gone' : 'different'})`;
  for (const d of [os.homedir(), workDir]) { const free = freeBytes(d) / 2 ** 30; if (free < minFreeGb) return `only ${free.toFixed(1)} GB free on the disk of ${d} (the limit is ${minFreeGb} GB)`; }
  return '';
}

// ── the money ──────────────────────────────────────────────────────────────────────────────────────────────────────
export const WORST = 1.5; // a session whose cost is unknown counts as its own budget times this
const save = (f, data) => { const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n'); fs.renameSync(tmp, f); };
const load = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };

// The round's cap lives in <round>/round.json. A later command may repeat it or lower it; it may raise it only with
// `raise: true` (--raise-cap), and every change is written down. Returns { capUsd } or throws with the reason.
export function openRound(dir, { maxUsd, raise = false, meta = {} }) {
  if (!(typeof maxUsd === 'number' && maxUsd > 0)) throw new Error('nothing starts without --max-usd <n>: the most this round may spend, in dollars');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'round.json'), round = load(f, null), at = new Date().toISOString();
  if (!round) { save(f, { capUsd: maxUsd, created: at, history: [{ at, capUsd: maxUsd, note: 'round started' }], ...meta }); return { capUsd: maxUsd }; }
  if (maxUsd > round.capUsd && !raise) throw new Error(`this round's cap is $${round.capUsd} (${f}); --max-usd ${maxUsd} would raise it. A new cap needs --raise-cap as well, or a new --out folder`);
  if (maxUsd !== round.capUsd) { round.history.push({ at, capUsd: maxUsd, note: maxUsd > round.capUsd ? 'raised with --raise-cap' : 'lowered' }); round.capUsd = maxUsd; save(f, round); }
  return { capUsd: round.capUsd };
}
// One process per round at a time, or two totals would be kept.
export function lockRound(dir) {
  const f = path.join(dir, 'round.lock'), old = load(f, null);
  if (old?.pid && old.pid !== process.pid) { try { process.kill(old.pid, 0); throw new Error(`another eval run (pid ${old.pid}) is using ${dir}`); } catch (e) { if (e.code !== 'ESRCH') throw e; } }
  save(f, { pid: process.pid });
  return () => fs.rmSync(f, { force: true });
}
// The running total, in <round>/spend.json: one entry per session or reviewer call, written before it starts and
// again when it ends. An entry that never ended (the round was interrupted) keeps counting at its worst case.
export function ledger(dir) {
  const f = path.join(dir, 'spend.json');
  const all = () => load(f, []);
  const worth = (e) => (e.state === 'done' && e.known ? e.usd : e.budgetUsd * WORST);
  return {
    total: () => all().reduce((s, e) => s + worth(e), 0),
    entries: all,
    // May sessions with these budgets start under the cap? Each is counted at its worst case, like those running now.
    fits: (budgets, capUsd) => all().reduce((s, e) => s + worth(e), 0) + budgets.reduce((s, b) => s + b * WORST, 0) <= capUsd + 1e-9,
    start(id, budgetUsd) { const list = all(); list.push({ id, budgetUsd, state: 'started', at: new Date().toISOString() }); save(f, list); },
    end(id, usd) { const list = all(), e = list.findLast((x) => x.id === id && x.state === 'started'); if (!e) return; Object.assign(e, { state: 'done', known: typeof usd === 'number', usd: typeof usd === 'number' ? usd : null }); save(f, list); },
  };
}
