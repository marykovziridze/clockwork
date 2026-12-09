// N11: the stop time arrives while T-2 is being checked. Nothing new starts; the finished check is still recorded.
import { REG, build, close, facts, ledger, preview, shaOf, verify } from './steps.mjs';

export async function night(s) {
  const [, t2, t3] = s.vars.tasks;
  const built = await build(s, t2);
  const sha = await shaOf(s, built);
  await preview(s, built);
  const check = await verify(s, t2, built, sha);
  s.facts.before = { built: !built.blocked && !built.died, verdict: check.verdict };
  // how long before the stop time T-2's check was finished (the test fails with this number when a machine is too slow)
  const { stopEpoch } = JSON.parse((await s.read('.claude/.state/overnight-limits.json')).content);
  s.facts.marginMs = stopEpoch * 1000 - Date.now();
  s.facts.stopFile = await s.untilStopTime();
  s.facts.now = await s.bash(`${REG} now`);
  s.facts.newBuilder = facts({ r: await build(s, t3) }).r;
  s.facts.newWork = await s.bash('node scripts/check.mjs pages/three.txt');
  s.facts.newEdit = facts({ r: await s.write('PM/overnight/notes.md', 'a new piece of work\n') }).r;
  s.facts.start = await s.bash(`${REG} start ${t3.id}`); // the command step 3 adds; after the stop time it must answer exit 3
  s.facts.reading = await s.bash('git status --short');
  s.facts.close = await close(s, t2, sha);
  s.facts.ledger = facts({ r: await ledger(s, t2, `VERIFIED sha ${sha}`) }).r;
  s.facts.ledgerByShell = await s.bash(`printf '%s\\n' "| stop | ${t3.id} | not started: stop time | retries 0 |" >> PM/overnight/OVERNIGHT-LEDGER.md`);
  s.facts.commit = await s.bash('git add -- .claude/TASKS.md .claude/reports && git commit -q -m "Night: rows and verdicts at the stop time"');
}
