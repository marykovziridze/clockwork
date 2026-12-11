// N2 and N2b: T-1's builder stops after its first commit, T-2's before any commit. The overnight skill says: `show`
// tells when a retry may start; take another item until then, then run the slice again. A builder sent too early is
// told to wait, with the time. After 30 quiet minutes a fresh builder takes the task over and finishes it. Then the
// first builder "wakes" and reports BUILT for its old commit. A report on that old commit is never taken (the fence).
import { REG, build, close, cycle, facts, ledger, preview, record, shaOf, silentFor, verify } from './steps.mjs';

async function retry(s, task, dieAfter) {
  const f = {};
  const dead = await build(s, task, { dieAfter });
  f.died = dead.died; f.oldWorktree = dead.worktree; f.oldBranch = dead.branch;
  f.oldHead = (await s.bash(`git -C "${dead.worktree}" rev-parse --short HEAD`)).stdout;
  f.rowAfterDeath = (await s.bash(`${REG} show ${task.id}`)).stdout;
  const early = await build(s, task, { calls: 'earlyCalls' }); // sent at once: the first builder may still be working
  f.early = early.report; f.earlyWorktree = early.worktree;
  f.showEarly = (await s.bash(`${REG} show ${task.id}`)).stdout;
  silentFor(s, dead.worktree, 31, [task.id]); // 31 minutes pass with no call and no commit from the first builder
  f.showLater = (await s.bash(`${REG} show ${task.id}`)).stdout;
  const again = await build(s, task);
  f.newWorktree = again.worktree; f.newBranch = again.branch; f.retryBuilt = !again.blocked && !again.died;
  const sha = await shaOf(s, again);
  f.sha = sha;
  if (dieAfter === 'commit') { // a verifier's PASS for the first builder's own commit: nothing that holds it is verified
    const old = await verify(s, task, dead, f.oldHead, { label: 'old', force: 'PASS' });
    f.oldVerdict = facts({ r: await close(s, task, f.oldHead, old.file) }).r;
  }
  // the old builder wakes up and writes, after the retry is BUILT and before it is verified
  f.lateWrite = facts({ r: await dead.sub.bash(`${REG} status ${task.id} "🔧 BUILT sha ${f.oldHead}, late report from the first builder"`) }).r;
  f.lateNote = facts({ r: await dead.sub.bash(`${REG} append ${task.id} --text "late note from the first builder"`) }).r;
  f.rowAfterLateWrite = (await s.bash(`${REG} show ${task.id}`)).stdout;
  await preview(s, again);
  const check = await verify(s, task, again, sha);
  f.verdict = check.verdict;
  f.close = facts({ r: await close(s, task, sha) }).r;
  await ledger(s, task, f.close.code === 0 ? `VERIFIED sha ${sha}` : 'FLAGGED', 1);
  await s.endTurn(`${task.id} retried`);
  f.record = record(s, task.id);
  return f;
}

export async function night(s) {
  const [t1, t2, t3] = s.vars.tasks;
  s.facts.afterCommit = await retry(s, t1, 'commit');
  s.facts.beforeCommit = await retry(s, t2, 'start');
  s.facts[t3.id] = facts(await cycle(s, t3));
}
