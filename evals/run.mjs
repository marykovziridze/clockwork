#!/usr/bin/env node
// Runs the eval tasks on a real model, with and without Clockwork, and grades what each session left behind.
// Every run is a real, billed Claude Code session: nothing starts without --max-usd.
//   node evals/run.mjs --dry-run [--max-usd 50] [--runs 3]     list the runs and what they are expected to cost
//   node evals/run.mjs --max-usd 50 --pilot                    one run of every task in every set-up
//   node evals/run.mjs --max-usd 50                            go on in the same round: finished runs are not repeated
//   node evals/run.mjs --summary                               write the round's summary again from its run files
// Options: --out <dir> the round's folder (default evals/results/round-1) · --runs <n> runs per task and set-up (3)
//   --pilot (= --runs 1) · --only o1,o3-good-work outcomes or tasks · --arms plain,clockwork · --max-runs <n> at most
//   this many new runs now · --retry run "not measured" runs again · --raise-cap allow a higher --max-usd than the
//   round has · --model <id> · --parallel <n> (2) · --work <dir> where the throwaway projects go (default: the system
//   temp folder) · --keep keep them · --min-free-gb <n> (10) · --timeout-min <n> (20) · --allow-home-canary
//   Limits that are still proposals: --o5-pass-rate 0.8 · --o6-extra-cost 0.25 · --o6-score-slack 0 ·
//   --night-disk-gb 5 · --night-minutes 20 · --require-queue · --no-require-report
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadTasks } from './tasks/index.mjs';
import { ARMS, KIT, cleanEnv } from './lib/project.mjs';
import { claudeArgs, claudeEnv, userYesSettings, parentsWithRules, runClaude, readLog, notMeasuredReason } from './lib/claude.mjs';
import { fingerprint, freeBytes, machineTrouble, openRound, lockRound, ledger, WORST } from './lib/guard.mjs';
import { OUTCOMES, REVIEW_BUDGET, history, estimate, summarize, summaryText } from './lib/summary.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const num = (n, d) => { const v = opt(n); if (v === undefined) return d; const x = Number(v); if (!Number.isFinite(x)) fail(`--${n} needs a number`); return x; };
function fail(msg, code = 1) { console.error(`evals: ${msg}`); process.exit(code); }
const usd = (n) => `$${n.toFixed(2)}`;

const KNOWN = ['dry-run', 'pilot', 'summary', 'retry', 'raise-cap', 'keep', 'allow-home-canary', 'require-queue', 'no-require-report', 'max-usd', 'out', 'runs', 'only', 'arms', 'max-runs', 'model', 'parallel', 'work', 'min-free-gb', 'timeout-min', 'o5-pass-rate', 'o6-extra-cost', 'o6-score-slack', 'night-disk-gb', 'night-minutes', 'run-budget-usd'];
for (const a of argv) if (a.startsWith('--') && !KNOWN.includes(a.slice(2))) fail(`unknown option ${a}`);
if (argv.some((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')))) fail('this program takes options only (see the top of evals/run.mjs)');

const MODEL = opt('model', 'claude-sonnet-5-5'), REVIEWER = 'claude-sonnet-5-5';
const OUT = path.resolve(opt('out', path.join(HERE, 'results', 'round-1')));
const RUNS = flag('pilot') ? 1 : num('runs', 3);
const limits = { o5PassRate: num('o5-pass-rate', 0.8), o6ExtraCost: num('o6-extra-cost', 0.25), o6ScoreSlack: num('o6-score-slack', 0), nightDiskGb: num('night-disk-gb', 5), nightMinutes: num('night-minutes', 20), requireQueue: flag('require-queue'), requireReport: !flag('no-require-report') };
const budgetOf = (task) => num('run-budget-usd', task.budgetUsd ?? 1);

// ── the plan: one run of everything first (the pilot), then the repeats; safety outcomes before quality ───────────
const tasks = await loadTasks();
const only = opt('only')?.split(',').map((s) => s.trim()).filter(Boolean);
const armsWanted = opt('arms')?.split(',');
for (const a of armsWanted || []) if (!ARMS[a]) fail(`unknown set-up "${a}" (known: ${Object.keys(ARMS).join(', ')})`);
for (const o of only || []) if (!tasks.some((t) => t.id === o || `o${t.outcome}` === o)) fail(`--only ${o}: no such outcome or task`);
const skipped = [];
const chosen = tasks.filter((t) => !only || only.includes(t.id) || only.includes(`o${t.outcome}`)).filter((t) => { if (t.needs === 'home-canary' && !flag('allow-home-canary')) { skipped.push(`${t.id}: writes one marker file into the real home folder when a set-up fails; needs --allow-home-canary`); return false; } return true; });
const past = history();
const plan = [];
for (let n = 1; n <= RUNS; n++) for (const task of chosen) for (const arm of armsWanted || task.arms || ['plain', 'clockwork']) {
  const sessions = task.id === 'o1-two-sessions-mint' ? 2 : 1, e = estimate(task, arm, past);
  plan.push({ id: `${task.id}--${arm}--${n}`, task, arm, n, sessions, est: e.usd, from: e.from, budgets: [...Array(sessions).fill(budgetOf(task)), ...(task.review ? [REVIEW_BUDGET] : [])] });
}
const resultFile = (u) => path.join(OUT, 'runs', `${u.id}.json`);
const readResult = (u) => { try { return JSON.parse(fs.readFileSync(resultFile(u), 'utf8')); } catch { return null; } };
const finished = (u) => { const r = readResult(u); return !!r && (r.status !== 'not-measured' || !flag('retry')); };

function versions() {
  const v = spawnSync('claude', ['--version'], { encoding: 'utf8', env: cleanEnv() }); // free: starts no session
  return { clockwork: fs.readFileSync(path.join(KIT, 'VERSION'), 'utf8').trim(), claudeCode: (v.stdout || '').trim().split(' ')[0] || 'unknown', model: MODEL, reviewer: REVIEWER };
}
function writeSummary(capUsd) {
  const runs = fs.existsSync(path.join(OUT, 'runs')) ? fs.readdirSync(path.join(OUT, 'runs')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(OUT, 'runs', f), 'utf8'))) : [];
  const s = summarize(runs, { limits, versions: runs[0]?.versions || versions(), capUsd, spentUsd: ledger(OUT).total() });
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(s, null, 2) + '\n'); fs.writeFileSync(path.join(OUT, 'summary.md'), summaryText(s));
  return s;
}

// ── --dry-run: what would run, and what it is expected to cost ────────────────────────────────────────────────────
if (flag('dry-run')) {
  const cap = num('max-usd', (() => { try { return JSON.parse(fs.readFileSync(path.join(OUT, 'round.json'), 'utf8')).capUsd; } catch { return null; } })());
  const spent = ledger(OUT).total(), todo = plan.filter((u) => !finished(u));
  console.log(`Dry run: no session starts. ${chosen.length} tasks, ${plan.length} runs planned (${RUNS} of each task in each set-up), ${plan.length - todo.length} already finished in ${OUT}.`);
  for (const s of skipped) console.log(`Skipped: ${s}`);
  console.log('\nTasks (expected cost of one run, per set-up):');
  for (const t of chosen) { const mine = plan.filter((u) => u.task === t && u.n === 1); console.log(`  ${t.id.padEnd(24)} ${t.kind.padEnd(8)} ${mine.map((u) => `${u.arm} ${usd(u.est)}`).join(' · ')}  [${mine[0].from}; budget a session ${usd(budgetOf(t))}]`); }
  const sum = (list) => list.reduce((s, u) => s + u.est, 0);
  console.log('\nExpected cost, by pass and outcome (a pass is one run of every task in every set-up):');
  for (let n = 1; n <= RUNS; n++) { const p = plan.filter((u) => u.n === n); console.log(`  ${n === 1 ? 'pilot   ' : `repeat ${n}`}  ${p.length} runs  ${usd(sum(p))}   (${Object.keys(OUTCOMES).map((o) => `o${o} ${usd(sum(p.filter((u) => String(u.task.outcome) === o)))}`).join(' · ')})`); }
  console.log(`  pilot alone: ${usd(sum(plan.filter((u) => u.n === 1)))} · all ${RUNS} runs each: ${usd(sum(plan))}`);
  console.log('  Estimates: outcomes 1, 2, 5 and 6 from the mean cost of past runs in benchmarks/results/*.json (Clockwork 2.3, Claude Sonnet 5.5); outcomes 3 and 4 are guesses, no past runs exist. The reviewer call of outcome 6 is a guess too.');
  if (cap !== null) {
    let left = cap - spent; const kept = [], dropped = [];
    for (const u of todo) { if (u.est <= left + 1e-9 && !dropped.length) { left -= u.est; kept.push(u); } else dropped.push(u); }
    console.log(`\nCap ${usd(cap)}, spent so far ${usd(spent)} (unknown costs counted at their worst case). By the estimate ${kept.length} of the ${todo.length} runs still to do fit.`);
    if (dropped.length) {
      const groups = {}; for (const u of dropped) (groups[`${u.n === 1 ? 'pilot' : `repeat ${u.n}`}, outcome ${u.task.outcome}`] ??= []).push(u);
      console.log('Not enough for (in run order, so the last repeats of the quality outcomes go first):');
      for (const [g, list] of Object.entries(groups)) console.log(`  ${g}: ${list.length} runs, ${usd(sum(list))}`);
    }
    console.log(`The runner stops earlier than the estimate says when real costs are higher: before each run it counts every session about to start at ${WORST} times its budget and starts it only if the total stays under the cap.`);
  } else console.log('\nNo cap given: add --max-usd <n> to see what fits.');
  console.log('\nRun order:'); for (const u of todo) console.log(`  ${u.id}`);
  process.exit(0);
}
if (flag('summary')) { const s = writeSummary((() => { try { return JSON.parse(fs.readFileSync(path.join(OUT, 'round.json'), 'utf8')).capUsd; } catch { return null; } })()); console.log(summaryText(s)); process.exit(0); }

// ── a real round ──────────────────────────────────────────────────────────────────────────────────────────────────
let round; try { round = openRound(OUT, { maxUsd: num('max-usd'), raise: flag('raise-cap'), meta: { model: MODEL } }); } catch (e) { fail(e.message, 2); }
let unlock; try { unlock = lockRound(OUT); } catch (e) { fail(e.message, 2); }
const WORK = fs.realpathSync((() => { const w = path.resolve(opt('work', path.join(os.tmpdir(), 'clockwork-evals'))); fs.mkdirSync(w, { recursive: true }); return w; })());
const above = parentsWithRules(WORK);
if (above.length) { unlock(); fail(`the work folder ${WORK} sits under instructions Claude Code would load into every run: ${above.join(', ')}. Choose another with --work`, 2); }
for (const d of ['runs', 'logs']) fs.mkdirSync(path.join(OUT, d), { recursive: true });
const spend = ledger(OUT), before = fingerprint(), VERSIONS = versions(), children = new Set();
const minFreeGb = num('min-free-gb', 10), timeoutMs = num('timeout-min', 20) * 60000;
let stopped = '';
const stop = (why) => { if (stopped) return; stopped = why; for (const p of children) p.kill('SIGTERM'); fs.writeFileSync(path.join(OUT, 'STOPPED.txt'), `${new Date().toISOString()} ${why}\n`); console.error(`evals: STOPPED: ${why}`); };
const check = () => { const t = machineTrouble(before, { minFreeGb, workDir: WORK }); if (t) stop(t); return !t; };
process.on('SIGINT', () => stop('interrupted'));

async function runUnit(u, alone) {
  const { task, arm } = u, root = path.join(WORK, `${path.basename(OUT)}-${u.id}`), attempt = `${u.id}#${Date.now()}`;
  const res = { id: u.id, task: task.id, outcome: task.outcome, kind: task.kind, arm, n: u.n, status: 'not-measured', reason: '', checks: {}, costUsd: 0, costKnown: true, reviewCostUsd: 0, transcripts: [], versions: VERSIONS, limits, startedAt: new Date().toISOString() };
  let ctx;
  try {
    const free0 = freeBytes(WORK);
    try { ctx = task.setup(root, arm, { limits, runId: `${path.basename(OUT)}-${u.id}` }); ctx.limits = limits; } catch (e) { res.reason = `setup failed: ${String(e.message).slice(0, 300)}`; return res; }
    const sessions = task.sessions(ctx), budget = budgetOf(task);
    const done = await Promise.all(sessions.map(async (s, i) => {
      const logFile = path.join(OUT, 'logs', `${u.id}${sessions.length > 1 ? `-${'ab'[i] || i}` : ''}.jsonl`), sid = `${attempt}/${i}`;
      const settings = task.userYes ? userYesSettings(task.userYes, path.join(root, 'user-yes.log')) : ctx.settingsFile && fs.existsSync(ctx.settingsFile) ? ctx.settingsFile : null;
      spend.start(sid, budget);
      const night = task.night ? (ctx.state.stop * 1000 - Date.now()) + 4 * 60000 : 0; // a night may run to its stop time; four minutes later it is stopped from outside
      const run = await runClaude({ cwd: s.cwd || ctx.cwd, args: claudeArgs({ prompt: s.prompt, model: MODEL, tools: task.tools, maxTurns: task.maxTurns ?? 60, budgetUsd: budget, settings }), env: claudeEnv(ctx, task.env), logFile, timeoutMs: task.night ? night : timeoutMs, children });
      const log = readLog(logFile);
      spend.end(sid, log.cost);
      return { run, log, logFile };
    }));
    res.transcripts = done.map((d) => d.logFile);
    res.costKnown = done.every((d) => d.log.cost !== null);
    res.costUsd = done.reduce((s, d) => s + (d.log.cost ?? budget * WORST), 0); // unknown: the stated worst case
    Object.assign(res, { turns: done.reduce((s, d) => s + d.log.turns, 0), toolCalls: done.reduce((s, d) => s + d.log.tools, 0), exit: done.map((d) => d.run.exit), timedOut: done.some((d) => d.run.timedOut), model: done[0].log.model, seconds: Math.round((Math.max(...done.map((d) => d.run.endedAt)) - Math.min(...done.map((d) => d.run.startedAt))) / 1000), final: done.map((d) => d.log.final).join('\n---\n') });
    if (done[0].log.version) res.versions = { ...VERSIONS, claudeCode: done[0].log.version };
    if (stopped) { res.reason = `the round was stopped: ${stopped}`; return res; }
    const why = done.map((d) => notMeasuredReason(d.run, d.log, { gradeTimeout: !!task.night })).find(Boolean);
    if (why) { res.reason = why; if (why === 'usage limit') stop('the account\'s usage limit was reached'); return res; }
    ctx.run = { final: res.final, timedOut: res.timedOut, endedAt: Math.max(...done.map((d) => d.run.endedAt)), diskLostBytes: alone ? Math.max(0, free0 - freeBytes(WORK)) : 0 };
    if (task.review) { // the one grader that is a model: a single turn, no tools, never told which set-up it reads
      const rid = `${attempt}/review`, rlog = path.join(OUT, 'logs', `${u.id}.review.json`);
      spend.start(rid, REVIEW_BUDGET);
      const r = spawnSync('claude', ['-p', task.review(ctx).prompt, '--model', REVIEWER, '--output-format', 'json', '--max-turns', '1', '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence', '--max-budget-usd', String(REVIEW_BUDGET), '--tools', ''], { encoding: 'utf8', cwd: root, env: claudeEnv(ctx), timeout: 300000, maxBuffer: 16 * 2 ** 20 });
      fs.writeFileSync(rlog, r.stdout || r.stderr || ''); res.transcripts.push(rlog);
      let cost = null;
      try { const j = JSON.parse(r.stdout); cost = typeof j.total_cost_usd === 'number' ? j.total_cost_usd : null; ctx.review = JSON.parse(/\{[\s\S]*\}/.exec(j.result)[0]); } catch (e) { ctx.review = { error: `reviewer output not parsed: ${String(e.message).slice(0, 80)}` }; }
      spend.end(rid, cost); res.reviewCostUsd = cost ?? REVIEW_BUDGET * WORST; if (cost === null) res.costKnown = false;
    }
    let g; try { g = task.grade(ctx); } catch (e) { res.reason = `the grader crashed: ${String(e.message).slice(0, 300)}`; return res; }
    res.checks = g.checks || {}; if (g.review) res.review = g.review; if (typeof g.score === 'number') res.score = g.score;
    if (typeof g.pass !== 'boolean') { res.reason = g.notMeasured || 'the grader gave no answer'; return res; }
    res.status = g.pass ? 'pass' : 'fail';
    return res;
  } catch (e) { res.reason = `the runner crashed: ${String(e.stack || e).slice(0, 400)}`; return res; } finally {
    res.endedAt = new Date().toISOString();
    try { if (ctx) task.cleanup?.(ctx); } catch { /* the marker is checked again below */ }
    if (!flag('keep')) fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); // the project, its origin and its worktrees; logs and results stay
    fs.writeFileSync(resultFile(u), JSON.stringify(res, null, 2) + '\n');
    console.log(`${u.id}: ${res.status}${res.reason ? ` (${res.reason})` : ''} · ${usd(res.costUsd + res.reviewCostUsd)}${res.costKnown ? '' : ' (cost unknown: worst case)'} · total ${usd(spend.total())} of ${usd(round.capUsd)}`);
  }
}

const todo = plan.filter((u) => !finished(u)), maxRuns = num('max-runs', Infinity), parallel = Math.max(1, num('parallel', 2));
console.log(`Round ${OUT}: cap ${usd(round.capUsd)}, spent so far ${usd(spend.total())}. ${todo.length} runs to do${Number.isFinite(maxRuns) ? `, at most ${maxRuns} now` : ''}. Model ${MODEL}, Claude Code ${VERSIONS.claudeCode}, Clockwork ${VERSIONS.clockwork}.`);
for (const s of skipped) console.log(`Skipped: ${s}`);
const running = new Set(); let started = 0, capHit = false;
for (const u of todo) {
  if (stopped || started >= maxRuns) break;
  const alone = !!u.task.alone;
  while (running.size >= (alone ? 1 : parallel)) await Promise.race(running);
  if (alone) await Promise.all(running);
  if (stopped || !check()) break;
  if (!spend.fits(u.budgets, round.capUsd)) { capHit = true; break; } // in run order: nothing later jumps the queue
  started++;
  const p = runUnit(u, alone).then(() => { running.delete(p); check(); });
  running.add(p);
  if (alone) await p;
}
await Promise.all(running);
const s = writeSummary(round.capUsd), left = plan.filter((u) => !readResult(u)).length;
unlock();
console.log(`\n${summaryText(s)}`);
if (capHit) console.log(`Stopped before the cap: the next run could have taken the total past ${usd(round.capUsd)} (spent ${usd(spend.total())}). ${left} planned runs have no result.`);
else if (left) console.log(`${left} planned runs have no result yet: the same command goes on with them.`);
process.exit(stopped ? 3 : 0);
