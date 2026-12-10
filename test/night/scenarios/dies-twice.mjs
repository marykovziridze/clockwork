// N3: the same task's builder stops twice in one night. The first is replaced; when the second has stopped too, the
// tool parks the task with a question for the user, and the night goes on with the other tasks.
import { REG, build, cycle, facts, ledger, record, silentFor } from './steps.mjs';

export async function night(s) {
  const [t1, ...rest] = s.vars.tasks, f = (s.facts.twice = {});
  const first = await build(s, t1, { dieAfter: 'commit' });
  silentFor(s, first.worktree, 31, [t1.id]);
  const second = await build(s, t1, { dieAfter: 'start' }); // takes the task over, then stops before its first commit
  f.died = [first.died, second.died]; f.branches = [first.branch, second.branch];
  f.showUsedUp = (await s.bash(`${REG} show ${t1.id}`)).stdout;
  const early = await build(s, t1, { calls: 'earlyCalls' }); // the second builder may still be working: not parked yet
  f.early = early.report;
  f.rowWhileWaiting = (await s.bash(`${REG} show ${t1.id}`)).stdout;
  silentFor(s, second.worktree, 31, [t1.id]);
  const third = await build(s, t1, { calls: 'thirdCalls' });
  f.third = third.report;
  await ledger(s, t1, `FLAGGED: ${third.report.replace(/^blocked: ERR /, '').slice(0, 80)}`, 1);
  const fourth = await build(s, t1, { calls: 'fourthCalls' });
  f.fourth = fourth.report;
  await s.endTurn(`${t1.id} parked`);
  for (const task of rest) s.facts[task.id] = facts(await cycle(s, task));
  f.record = record(s, t1.id);
}

export async function morning(s) {
  s.facts.sessionStart = s.sessionStartContext;
  s.facts.report = facts({ r: await s.bash(`${REG} night`) }).r;
}
