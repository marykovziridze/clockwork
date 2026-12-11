// N14: four builders at once. Each takes its task, builds and hands in; their registry commands overlap, and the main
// session writes a note on every task meanwhile. Then each task is verified and closed.
import { REG, close, facts, launchBuild, ledger, preview, record, shaOf, verify } from './steps.mjs';

export async function night(s) {
  const tasks = s.vars.tasks;
  const builders = await Promise.all(tasks.map((t) => launchBuild(s, t, { together: true })));
  s.facts.notes = (await Promise.all(tasks.map((t) => s.bash(`${REG} append ${t.id} --text "note from the main session on ${t.id}"`, { together: true })))).map((r) => facts({ r }).r);
  const built = [];
  for (const b of builders) built.push(await b.wait());
  s.facts.records = Object.fromEntries(tasks.map((t) => [t.id, record(s, t.id)]));
  s.facts.heads = {};
  for (const [i, task] of tasks.entries()) {
    const sha = await shaOf(s, built[i]);
    s.facts.heads[task.id] = (await s.bash(`git -C "${built[i].worktree}" rev-parse HEAD`)).stdout;
    await preview(s, built[i]);
    const check = await verify(s, task, built[i], sha);
    const closed = await close(s, task, sha);
    s.facts[task.id] = { verdict: check.verdict, close: facts({ r: closed }).r };
    await ledger(s, task, closed.code === 0 ? `VERIFIED sha ${sha}` : 'FLAGGED');
    await s.endTurn(`${task.id} closed`);
  }
}
