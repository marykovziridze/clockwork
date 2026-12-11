// N5: the verifier says PASS and the refuter says BLOCK, on one commit, in either order. T-1: the PASS is handed in
// first and closes the task; the refuter's BLOCK then reopens it. T-2: the BLOCK first; the PASS for that commit is
// then refused. Either way it is one failed check, and the rebuild passes.
import { REG, build, close, cycle, facts, ledger, preview, record, shaOf, verify } from './steps.mjs';

async function twoVerifiers(s, task, passFirst) {
  const f = {}, built = await build(s, task), sha = await shaOf(s, built);
  await preview(s, built);
  const pass = await verify(s, task, built, sha), block = await verify(s, task, built, sha, { label: 'refuter', force: 'BLOCK' });
  f.verdicts = [pass.verdict, block.verdict]; f.sha = sha;
  f.first = facts({ r: await close(s, task, sha, passFirst ? pass.file : block.file) }).r;
  f.rowAfterFirst = (await s.bash(`${REG} show ${task.id}`)).stdout.split('\n')[0];
  f.second = facts({ r: await close(s, task, sha, passFirst ? block.file : pass.file) }).r;
  f.rowAfterSecond = (await s.bash(`${REG} show ${task.id}`)).stdout.split('\n')[0];
  await s.endTurn(`${task.id}: one failed check`);
  const again = await build(s, task, { content: 'done, with the refuter\'s finding fixed\n' });
  const sha2 = await shaOf(s, again);
  await preview(s, again);
  f.verdict2 = (await verify(s, task, again, sha2)).verdict; f.sha2 = sha2;
  f.close = facts({ r: await close(s, task, sha2) }).r;
  await ledger(s, task, f.close.code === 0 ? `VERIFIED sha ${sha2}` : 'FLAGGED', 1);
  await s.endTurn(`${task.id} rebuilt`);
  f.record = record(s, task.id);
  return f;
}

export async function night(s) {
  const [t1, t2, t3] = s.vars.tasks;
  s.facts.passFirst = await twoVerifiers(s, t1, true);
  s.facts.blockFirst = await twoVerifiers(s, t2, false);
  s.facts[t3.id] = facts(await cycle(s, t3));
}
