// N9: the usage limit pauses everything for 3 hours while T-1's builder is truly dead. On the first call after the
// pause the night's wake-up time is stored; no builder is replaced in the 30 minutes after it; then the dead one is.
import { REG, build, close, cycle, facts, ledger, markAge, nightAsleep, preview, record, shaOf, silentFor, verify, wokeAgo } from './steps.mjs';

export async function night(s) {
  const [t1, ...rest] = s.vars.tasks, f = (s.facts.sleep = {});
  const dead = await build(s, t1, { dieAfter: 'commit' });
  f.wakeBefore = markAge(s, 'wake');
  silentFor(s, dead.worktree, 180, [t1.id]); nightAsleep(s, 180); // nobody made a call for 3 hours
  f.now = facts({ r: await s.bash(`${REG} now`) }).r; // the first call after the pause
  f.wakeAfter = markAge(s, 'wake');
  const early = await build(s, t1, { calls: 'earlyCalls' });
  f.early = early.report;
  f.show = (await s.bash(`${REG} show ${t1.id}`)).stdout;
  f.attemptsWhileWaiting = record(s, t1.id).attempts.length;
  wokeAgo(s, 31); // 31 minutes later, the dead builder still silent
  const again = await build(s, t1);
  const sha = await shaOf(s, again);
  await preview(s, again);
  f.verdict = (await verify(s, t1, again, sha)).verdict;
  f.close = facts({ r: await close(s, t1, sha) }).r;
  await ledger(s, t1, `VERIFIED sha ${sha}`, 1);
  await s.endTurn(`${t1.id} retried after the pause`);
  f.record = record(s, t1.id);
  for (const task of rest) s.facts[task.id] = facts(await cycle(s, task));
}
