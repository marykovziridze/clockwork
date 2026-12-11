// N6: checks that measure nothing. T-1: a PARTIAL report handed in twice counts once; a second run with the same words
// under another name counts again, and the task is parked "could not be checked". T-2: a report that is only the stub,
// then one with no verdict line at all: overnight each is a check that measured nothing, and the second parks it.
import { REG, build, close, cycle, facts, ledger, preview, record, shaOf, verify } from './steps.mjs';

export async function night(s) {
  const [t1, t2, t3] = s.vars.tasks, f = (s.facts.partial = {}), g = (s.facts.stub = {});
  const built = await build(s, t1), sha = await shaOf(s, built);
  const words = `VERDICT: PARTIAL · checks · ${sha} · the night\nNOT MEASURED: no preview answered for ${t1.file}.\n`;
  const one = await verify(s, t1, built, sha, { force: 'PARTIAL', body: words });
  f.first = facts({ r: await close(s, t1, sha, one.file) }).r;
  f.rowAfterFirst = (await s.bash(`${REG} show ${t1.id}`)).stdout.split('\n')[0];
  f.again = facts({ r: await close(s, t1, sha, one.file) }).r;
  f.rowAfterAgain = (await s.bash(`${REG} show ${t1.id}`)).stdout.split('\n')[0];
  const two = await verify(s, t1, built, sha, { label: 'r2', force: 'PARTIAL', body: words });
  f.second = facts({ r: await close(s, t1, sha, two.file) }).r;
  await ledger(s, t1, 'FLAGGED: parked by the tool, could not be checked', 0);
  await s.endTurn(`${t1.id} parked`);
  f.record = record(s, t1.id);

  const built2 = await build(s, t2), sha2 = await shaOf(s, built2);
  const stub = await verify(s, t2, built2, sha2, { body: `# Verify ${t2.id}\n\nVERDICT: PASS | BLOCK | PARTIAL · <url or checks> · <sha> · <date>\n` });
  g.stub = facts({ r: await close(s, t2, sha2, stub.file) }).r;
  const none = await verify(s, t2, built2, sha2, { label: 'r2', body: `# Verify ${t2.id}\n\nThe verifier stopped before its verdict.\n` });
  g.none = facts({ r: await close(s, t2, sha2, none.file) }).r;
  await ledger(s, t2, 'FLAGGED: parked by the tool, could not be checked', 0);
  await s.endTurn(`${t2.id} parked`);
  g.record = record(s, t2.id);
  s.facts[t3.id] = facts(await cycle(s, t3));
}
