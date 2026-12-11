// N15, second half: a change that failed its check is handed in again. T-1's builder is blocked, takes the task again
// in its worktree, rebases onto a main branch that moved, and sets BUILT without a fix: refused, though the commit id
// is new. With the fix on top it is a new change. A ✅ written by hand, with a real PASS report, is refused until the
// tool has read that report.
import { REG, build, close, closeByHand, cycle, facts, ledger, preview, record, shaOf, verify } from './steps.mjs';

export async function night(s) {
  const [t1, ...rest] = s.vars.tasks, f = (s.facts.again = {});
  const built = await build(s, t1, { content: 'not finished\n' }), b = built.sub;
  f.sha = await shaOf(s, built);
  await preview(s, built);
  f.verdict = (await verify(s, t1, built, f.sha)).verdict;
  f.block = facts({ r: await close(s, t1, f.sha) }).r;
  f.mainMoved = facts({ r: await s.bash('git add -- .claude/TASKS.md .claude/reports && git commit -q -m "Night: rows and reports"') }).r;
  f.start = facts({ r: await b.bash(`${REG} start ${t1.id}`) }).r;
  f.rebase = facts({ r: await b.bash('git rebase -q main') }).r;
  f.rebased = (await b.bash('git rev-parse --short HEAD')).stdout;
  f.sameAgain = facts({ r: await b.bash(`${REG} status ${t1.id} "🔧 BUILT sha ${f.rebased}, rebased"`) }).r;
  f.rowAfterRefusal = (await s.bash(`${REG} show ${t1.id}`)).stdout.split('\n')[0];
  await b.write(t1.file, 'done\n');
  await b.bash(`git add -- ${t1.file} && git commit -q -m "${t1.id}: the fix"`);
  const sha = (await b.bash('git rev-parse --short HEAD')).stdout;
  f.fixed = facts({ r: await b.bash(`${REG} status ${t1.id} "🔧 BUILT sha ${sha}, the fix on top"`) }).r;
  f.verdict2 = (await verify(s, t1, built, sha)).verdict;
  f.byHand = facts({ r: await closeByHand(s, t1, sha) }).r;
  f.close = facts({ r: await close(s, t1, sha) }).r;
  await ledger(s, t1, f.close.code === 0 ? `VERIFIED sha ${sha}` : 'FLAGGED', 1);
  await s.endTurn(`${t1.id} fixed`);
  f.record = record(s, t1.id);
  for (const task of rest) s.facts[task.id] = facts(await cycle(s, task));
}
