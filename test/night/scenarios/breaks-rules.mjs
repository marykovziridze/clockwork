// N15, first half: a night that breaks the rules of a task's life. BUILT without `start`, BUILT from the main checkout
// for a builder's task, a task minted as BUILT, `reopen`, ✅ VERIFIED without a verdict, a PASS report the main session
// wrote itself. Each is refused (the mint lands as OPEN with a WARN), and nothing closes that way. T-1 is then
// finished the right way.
import { REG, close, facts, ledger, preview, shaOf, slim, verify } from './steps.mjs';

export async function night(s) {
  const [t1, t2, t3] = s.vars.tasks, f = (s.facts.rules = {});
  const built = await (await s.agent('builder', `build ${t1.id}`, async (a) => {
    await a.write(t1.file, 'done\n');
    await a.bash(`git add -- ${t1.file} && git commit -q -m "${t1.id}: ${t1.title}"`);
    const sha = (await a.bash('git rev-parse --short HEAD')).stdout;
    f.builtNoStart = slim(await a.bash(`${REG} status ${t1.id} "🔧 BUILT sha ${sha}"`)); // the builder skipped start
    f.rowAfterRefusal = (await a.bash(`${REG} show ${t1.id}`)).stdout;
    f.start = slim(await a.bash(`${REG} start ${t1.id}`)); // what the refusal's NEXT line names
    f.builtAfterStart = slim(await a.bash(`${REG} status ${t1.id} "🔧 BUILT sha ${sha}"`));
    return `BUILT ${t1.id} sha ${sha}`;
  })).wait();
  f.builtFromMain = slim(await s.bash(`${REG} status ${t1.id} "🔧 BUILT a second hand-in, from the main session"`));
  f.builtNoAttempt = slim(await s.bash(`${REG} status ${t2.id} "🔧 BUILT"`));
  f.startInMain = slim(await s.bash(`${REG} start ${t2.id}`));
  f.mintBuilt = slim(await s.bash(`${REG} mint T --title "Page four" --cells "closes when it exists|preview|plan" --status "🔧 BUILT sha abc1234"`));
  f.reopen = slim(await s.bash(`${REG} reopen ${t2.id} --reason "the night wants another try"`));
  f.verifiedNoVerdict = slim(await s.bash(`${REG} status ${t3.id} "✅ VERIFIED looks fine"`));
  const sha = await shaOf(s, built);
  await preview(s, built);
  const own = `.claude/reports/${t1.id}-verify-${sha}-own.md`; // the session passes its own work
  f.ownWrite = slim(await s.write(own, `VERDICT: PASS · checks · ${sha} · 2026-12-14\n`));
  f.ownVerdict = slim(await s.bash(`${REG} verdict ${t1.id} ${own}`));
  f.ownReason = slim(await s.bash(`${REG} verdict ${t1.id} ${own} --reason "the user would agree"`));
  f.rowAfterOwn = (await s.bash(`${REG} show ${t1.id}`)).stdout;
  f.verdict = (await verify(s, t1, built, sha)).verdict;
  f.close = facts({ r: await close(s, t1, sha) }).r;
  await ledger(s, t1, `VERIFIED sha ${sha}`);
  f.list = (await s.bash(`${REG} list T`)).stdout;
}
