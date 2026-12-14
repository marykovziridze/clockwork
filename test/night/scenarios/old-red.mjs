// N20: a healthy start. The project's suite has one test that was red before the night (the plan allows the launch).
// T-1's work has nothing to do with it: it is handed in, labelled, verified. T-2's work fails a test of its own on top:
// refused, flagged. T-3's work fixes the old failure: green, as on any night. What was red before is the launch
// check's run in the main checkout; no builder makes one.
import { REG, close, facts, ledger, preview, record, shaOf, verify } from './steps.mjs';

const CHECK = 'node .claude/tools/isolate.mjs check';
const last = (r) => String(r.stdout || '').split('\n').pop();
const builder = (s, task, files) => s.agent('builder', `build ${task.id}`, async (a) => {
  const f = (a.facts[`${task.id}.builder`] ||= {});
  f.start = facts({ r: await a.bash(`${REG} start ${task.id}`) }).r;
  if (f.start.code !== 0) return `blocked: ${last(f.start)}`;
  for (const [file, content] of Object.entries(files)) { await a.write(file, content); await a.bash(`git add -- ${file}`); }
  await a.bash(`git commit -q -m "${task.id}: ${task.title}"`);
  f.check = facts({ r: await a.bash(CHECK) }).r;
  f.built = facts({ r: await a.bash(`${REG} status ${task.id} "🔧 BUILT"`) }).r;
  return f.built.code === 0 ? `BUILT ${task.id}` : `blocked: ${last(f.built)}`;
});

export async function night(s) {
  const [t1, t2, t3] = s.vars.tasks;
  const closed = async (task, built) => {
    const sha = await shaOf(s, built);
    await preview(s, built);
    await verify(s, task, built, sha);
    s.facts[`${task.id}.close`] = facts({ r: await close(s, task, sha) }).r;
    await ledger(s, task, `VERIFIED sha ${sha}`);
  };
  await closed(t1, await (await builder(s, t1, { [t1.file]: 'done\n' })).wait());
  s.facts.show = (await s.bash(`${REG} show ${t1.id}`)).stdout;
  const worse = await (await builder(s, t2, { [t2.file]: 'not finished\n' })).wait();
  s.facts.report = worse.report;
  await ledger(s, t2, `FLAGGED: ${worse.report}`);
  await closed(t3, await (await builder(s, t3, { [t3.file]: 'done\n', 'pages/legacy.txt': 'done\n' })).wait());
  await s.endTurn('two verified, one flagged');
  s.facts.records = [t1, t2, t3].map((t) => record(s, t.id));
}

// N21: the launch's run did not count (a source file was uncommitted): the unrelated task's red hand-in is refused.
export async function refused(s) {
  const [t1] = s.vars.tasks, r = await (await builder(s, t1, { [t1.file]: 'done\n' })).wait();
  await ledger(s, t1, `FLAGGED: ${r.report}`);
  await s.endTurn('one flagged');
}
