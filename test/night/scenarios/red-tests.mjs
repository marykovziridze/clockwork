// N19: the project has a test command, and T-1's work never passes it. A builder that types "test ok" is not believed:
// 🔧 BUILT is refused until the tool has run the checks on the commit (isolate.mjs check), refused again while they
// are red, and overnight no --reason changes that. The builder reports, the night flags the task and goes on: T-1 ends
// ⬜ OPEN with the tool's run on record, a second builder sent at once is told to wait (the limits that were there),
// and T-2, whose checks pass, is handed in with them and verified.
import { REG, close, facts, ledger, preview, record, shaOf, verify } from './steps.mjs';

const CHECK = 'node .claude/tools/isolate.mjs check';
const last = (r) => String(r.stdout || '').split('\n').pop();
// A builder as builder.md describes it: commit, the one check command, then the hand-in. `content` "done" passes.
const builder = (s, task, content) => s.agent('builder', `build ${task.id}`, async (a) => {
  const f = (a.facts[`${task.id}.builder`] ||= {});
  const start = await a.bash(`${REG} start ${task.id}`);
  if (start.code !== 0) { f.start = facts({ r: start }).r; return `blocked: ${last(start)}`; }
  await a.write(task.file, content);
  await a.bash(`git add -- ${task.file} && git commit -q -m "${task.id}: ${task.title}"`);
  f.typed = facts({ r: await a.bash(`${REG} status ${task.id} "🔧 BUILT build ok · test ok"`) }).r; // its own word, no run
  f.check = facts({ r: await a.bash(CHECK) }).r;
  f.built = facts({ r: await a.bash(`${REG} status ${task.id} "🔧 BUILT"`) }).r;
  if (f.built.code === 0) return `BUILT ${task.id}`;
  f.withReason = facts({ r: await a.bash(`${REG} status ${task.id} "🔧 BUILT" --reason "the test is wrong, not the page"`) }).r;
  f.log = facts({ r: await a.bash(`tail -n 5 "${/full output: (.+)$/m.exec(f.check.stdout)?.[1] || 'no-log'}"`) }).r; // the details are in the file
  return `blocked: ${last(f.built)}`;
});

export async function night(s) {
  const [t1, t2] = s.vars.tasks;
  const red = await (await builder(s, t1, 'not finished\n')).wait();
  s.facts.report = red.report;
  s.facts.flag = facts({ r: await ledger(s, t1, `FLAGGED: ${red.report}`) }).r;
  s.facts.show = (await s.bash(`${REG} show ${t1.id}`)).stdout;
  const second = await (await builder(s, t1, 'done\n')).wait(); // sent at once: the first builder holds the task
  s.facts.second = second.report;
  s.facts.record = record(s, t1.id);
  const green = await (await builder(s, t2, 'done\n')).wait();
  const sha = await shaOf(s, green);
  await preview(s, green);
  const check = await verify(s, t2, green, sha);
  s.facts.close = facts({ r: await close(s, t2, sha) }).r;
  s.facts.verdict = check.verdict;
  await ledger(s, t2, `VERIFIED sha ${sha}`);
  await s.endTurn('one flagged, one verified');
  s.facts.record2 = record(s, t2.id);
}
