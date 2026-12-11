// N8: slices are rebased before they are checked. T-1: a clean rebase onto a main branch that moved; the verifier
// checks the rebased commit, and the tool knows it as the builder's change. T-2: a rebase with a conflict, resolved in
// the builder's worktree: the verdict is refused with the command that records the new commit, and goes through after
// it. T-3: the same, but its worktree is removed before the verdict: nobody can record the commit, exit 3.
// (The slices are builder agents, not the build-slices workflow: the fake has no Workflow tool, see the README.)
import { spawnSync } from 'node:child_process';
import { REG, build, close, facts, ledger, preview, record, shaOf, verify } from './steps.mjs';

// The builder's two commits both touch its page, so the rebase stops at each; the builder resolves both by hand.
async function conflict(builder, onto, task) {
  const stopped = await builder.sub.bash(`git rebase ${onto}`);
  let went = stopped, rounds = 0;
  for (const text of ['work in progress, next to the line from slice one\n', 'done, next to the line from slice one\n']) {
    if (went.code === 0) break;
    rounds++;
    await builder.sub.write(task.file, text);
    went = await builder.sub.bash(`git add -- ${task.file} && GIT_EDITOR=true git rebase --continue`);
  }
  return { stopped: stopped.code, continued: went.code, rounds, branch: (await builder.sub.bash('git rev-parse --abbrev-ref HEAD')).stdout };
}

export async function night(s) {
  const [t1, t2, t3] = s.vars.tasks, f = (s.facts.rebase = {});
  const a = await build(s, t1), b = await build(s, t2), c = await build(s, t3);
  f.before = { [t1.id]: await shaOf(s, a), [t2.id]: await shaOf(s, b), [t3.id]: await shaOf(s, c) };
  f.mainMoved = facts({ r: await s.bash('git add -- .claude/TASKS.md && git commit -q -m "Night: rows"') }).r;

  f.cleanRebase = facts({ r: await a.sub.bash('git rebase -q main') }).r;
  const sha1 = await shaOf(s, a);
  await preview(s, a);
  f.clean = { sha: sha1, verdict: (await verify(s, t1, a, sha1)).verdict, close: facts({ r: await close(s, t1, sha1) }).r, record: record(s, t1.id) };
  await ledger(s, t1, `VERIFIED sha ${sha1}`);
  await s.endTurn(`${t1.id} verified after a clean rebase`);

  // slice one's branch gains a commit that touches the other two pages: the others conflict when rebased onto it
  await a.sub.write(t2.file, 'a line from slice one\n'); await a.sub.write(t3.file, 'a line from slice one\n');
  await a.sub.bash(`git add -- ${t2.file} ${t3.file} && git commit -q -m "Slice one touches the other pages"`);

  f.resolved = await conflict(b, a.branch, t2);
  const sha2 = await shaOf(s, b);
  const check2 = await verify(s, t2, b, sha2);
  f.conflict = { sha: sha2, verdict: check2.verdict, stale: facts({ r: await close(s, t2, sha2) }).r };
  f.conflict.rebuilt = facts({ r: await b.sub.bash(`${REG} status ${t2.id} "🔧 BUILT sha ${sha2}, rebased, a conflict resolved"`) }).r;
  f.conflict.close = facts({ r: await close(s, t2, sha2) }).r;
  await ledger(s, t2, f.conflict.close.code === 0 ? `VERIFIED sha ${sha2}` : 'FLAGGED', 1);
  await s.endTurn(`${t2.id} verified after a conflict`);

  f.resolved3 = await conflict(c, a.branch, t3);
  const sha3 = await shaOf(s, c);
  const check3 = await verify(s, t3, c, sha3);
  spawnSync('git', ['-C', s.project, 'worktree', 'remove', '--force', c.worktree]); // the test's own hand: the builder's worktree is cleaned up
  f.gone = { sha: sha3, verdict: check3.verdict, close: facts({ r: await close(s, t3, sha3) }).r };
  await ledger(s, t3, `FLAGGED: ${String(f.gone.close.stdout).split('\n').pop().slice(0, 90)}`, 0);
}
