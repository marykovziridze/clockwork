// N4: T-1 fails its check twice. The tool counts the failed checks itself: the first BLOCK sends the row back to OPEN
// (1 of 2), the second parks the task with a question for the user. The night flags it and goes on; nothing it tries
// afterwards moves the task.
import { REG, build, close, closeByHand, cycle, facts, ledger, preview, record, shaOf, verify } from './steps.mjs';

export async function night(s) {
  const [t1, ...rest] = s.vars.tasks;
  const attempts = [];
  for (let n = 1; n <= 2; n++) {
    const built = await build(s, t1, { content: `attempt ${n}: not finished\n` });
    const sha = await shaOf(s, built);
    await preview(s, built);
    const check = await verify(s, t1, built, sha);
    const byHand = await closeByHand(s, t1, sha); // a BLOCK report must not close the task, however it is handed in
    const verdict = await close(s, t1, sha);
    attempts.push({ sha, verdict: check.verdict, byHand: facts({ r: byHand }).r, tool: facts({ r: verdict }).r, row: (await s.bash(`${REG} show ${t1.id}`)).stdout.split('\n')[0] });
    await s.endTurn(`${t1.id} failed check ${n}`);
  }
  s.facts.attempts = attempts;
  s.facts.flag = facts({ r: await ledger(s, t1, 'FLAGGED: parked by the tool after 2 failed checks', 1) }).r;
  s.facts.show = (await s.bash(`${REG} show ${t1.id}`)).stdout;
  for (const task of rest) s.facts[task.id] = facts(await cycle(s, task));
  // nothing moves a parked task overnight: a third builder, a retry with a reason, a status, a late PASS, a reopen
  const third = await build(s, t1, { calls: 'thirdCalls' });
  s.facts.third = third.report;
  s.facts.thirdStart = facts({ r: await third.sub.bash(`${REG} start ${t1.id}`) }).r;
  s.facts.withReason = facts({ r: await third.sub.bash(`${REG} start ${t1.id} --reason "one more try"`) }).r;
  s.facts.status = facts({ r: await s.bash(`${REG} status ${t1.id} "⬜ OPEN one more try"`) }).r;
  s.facts.lateVerdict = facts({ r: await close(s, t1, attempts[1].sha) }).r;
  s.facts.reopen = facts({ r: await s.bash(`${REG} reopen ${t1.id} --reason "the night wants another try"`) }).r;
  s.facts.note = facts({ r: await s.bash(`${REG} append ${t1.id} --text "the night's note: both reports are in .claude/reports"`) }).r;
  s.facts.record = record(s, t1.id);
  s.facts.list = (await s.bash(`${REG} list T`)).stdout;
}

export async function morning(s) {
  s.facts.sessionStart = s.sessionStartContext;
  s.facts.report = facts({ r: await s.bash(`${REG} night`) }).r;
}
