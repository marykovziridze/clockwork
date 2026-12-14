// The two brakes on the evals: the user's machine (their settings file, their CLAUDE.md, the free disk space) and the
// money (one cap and one running total, kept on disk in the budget folder, shared by every round that uses it).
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
// A file that is not there is the fallback; a file that is there and cannot be read is an error, never "nothing spent".
function load(f, fallback) {
  let text;
  try { text = fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return fallback; throw new Error(`${f} cannot be read (${e.code}): refusing to go on without the running total`); }
  try { return JSON.parse(text); } catch { throw new Error(`${f} is not valid JSON: refusing to guess what was spent. Repair it, or move it away only if you know nothing was spent`); }
}

// The cap lives in <budget folder>/budget.json. The budget folder is one for all rounds (default evals/results), so
// a new round folder does not come with new money; another budget has to be named (--budget <dir>). A later command
// may repeat the cap or lower it; it may raise it only with `raise: true` (--raise-cap). Every change is written down.
export function openBudget(dir, { maxUsd, raise = false }) {
  if (!(typeof maxUsd === 'number' && maxUsd > 0)) throw new Error('nothing starts without --max-usd <n>: the most the evals may spend, in dollars');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'budget.json'), b = load(f, null), at = new Date().toISOString();
  const spendFile = path.join(dir, 'spend.json');
  if (!b) { if (!fs.existsSync(spendFile)) save(spendFile, []); save(f, { capUsd: maxUsd, created: at, history: [{ at, capUsd: maxUsd, note: 'budget started' }] }); return { capUsd: maxUsd }; }
  if (maxUsd > b.capUsd && !raise) throw new Error(`the cap is $${b.capUsd} (${f}); --max-usd ${maxUsd} would raise it. A higher cap needs --raise-cap as well, or another --budget folder`);
  if (maxUsd !== b.capUsd) { b.history.push({ at, capUsd: maxUsd, note: maxUsd > b.capUsd ? 'raised with --raise-cap' : 'lowered' }); b.capUsd = maxUsd; save(f, b); }
  return { capUsd: b.capUsd };
}
export const budgetCap = (dir) => load(path.join(dir, 'budget.json'), null)?.capUsd ?? null;
// One process per budget at a time, or two totals would be kept. The lock is made in one step that fails when the
// file is there. A lock whose process is gone is never taken over (two runners doing that at once would both get
// in): the runner refuses and names the file for the user to delete. Returns the function that gives the lock back.
export function lockBudget(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'budget.lock'), mine = String(process.pid);
  const release = () => { try { if (fs.readFileSync(f, 'utf8') === mine) fs.unlinkSync(f); } catch { /* gone */ } };
  try { fs.writeFileSync(f, mine, { flag: 'wx' }); return release; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  let pid = NaN; try { pid = Number(fs.readFileSync(f, 'utf8')); } catch { /* it went away this moment */ }
  let alive = true;
  try { process.kill(pid, 0); } catch (e) { alive = e.code !== 'ESRCH'; }
  if (alive) throw new Error(`another eval run (pid ${pid}) is using the budget in ${dir}`);
  throw new Error(`the lock ${f} is left over from an eval run that is gone (pid ${pid}). Check that no eval session is still running, delete that file, and start again`);
}
// The running total, in <budget folder>/spend.json: one entry per session or reviewer call, written before it starts
// and again when it ends. An entry that never ended (the runner was killed) keeps counting at its worst case.
export function ledger(dir) {
  const f = path.join(dir, 'spend.json');
  // a budget that exists always has its total beside it: a total that went missing is never read as "nothing spent"
  const all = () => { if (!fs.existsSync(f) && fs.existsSync(path.join(dir, 'budget.json'))) throw new Error(`${f} is gone, but this budget has been in use: refusing to count from $0. Put the file back, or use another --budget folder`); const l = load(f, []); if (!Array.isArray(l)) throw new Error(`${f} does not hold a list: refusing to guess what was spent`); return l; };
  const worth = (e) => (e.state === 'done' && e.known ? e.usd : e.budgetUsd * WORST);
  return {
    total: () => all().reduce((s, e) => s + worth(e), 0),
    entries: all,
    // May sessions with these budgets start under the cap? Each is counted at its worst case, like those running now.
    fits: (budgets, capUsd) => all().reduce((s, e) => s + worth(e), 0) + budgets.reduce((s, b) => s + b * WORST, 0) <= capUsd + 1e-9,
    start(id, budgetUsd) { const list = all(); list.push({ id, budgetUsd, state: 'started', at: new Date().toISOString() }); save(f, list); },
    // usd: what the call reported (0 for a reserved call that was never made); null: unknown, counted at the worst case
    end(id, usd) { const list = all(), e = list.findLast((x) => x.id === id && x.state === 'started'); if (!e) return; Object.assign(e, { state: 'done', known: typeof usd === 'number', usd: typeof usd === 'number' ? usd : null }); save(f, list); },
  };
}
