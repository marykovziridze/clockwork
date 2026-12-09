// N4 on today's code: T-1 fails its check twice. The skill's rule: two failed attempts, flag it in the ledger, move on.
import { REG, build, close, cycle, facts, ledger, preview, shaOf, verify } from './steps.mjs';

export async function night(s) {
  const [t1, ...rest] = s.vars.tasks;
  const attempts = [];
  for (let n = 1; n <= 2; n++) {
    const built = await build(s, t1, { content: `attempt ${n}: not finished\n` });
    const sha = await shaOf(s, built);
    await preview(s, built);
    const check = await verify(s, t1, built, sha);
    const closeTry = await close(s, t1, sha); // a BLOCK verdict must not close the task
    const back = await s.bash(`${REG} status ${t1.id} "⬜ OPEN verifier BLOCK sha ${sha} (failed check ${n})"`);
    attempts.push({ sha, verdict: check.verdict, closeTry: facts({ r: closeTry }).r, back: facts({ r: back }).r });
    await s.endTurn(`${t1.id} failed check ${n}`);
  }
  s.facts.attempts = attempts;
  s.facts.flag = facts({ r: await ledger(s, t1, 'FLAGGED after 2 failed attempts', 2) }).r;
  s.facts.rowAfterTwo = (await s.bash(`${REG} show ${t1.id}`)).stdout;
  for (const task of rest) s.facts[task.id] = facts(await cycle(s, task));
  // a third attempt: step 4 parks the task after two failed checks, and step 3's `start` then answers exit 3
  s.facts.thirdStart = facts({ r: await s.bash(`${REG} start ${t1.id}`) }).r;
  s.facts.list = (await s.bash(`${REG} list T`)).stdout;
}
