// N13: task records that cannot be used. T-1's record is damaged after the hand-in; T-2's is offloaded for the whole
// night (CLOCKWORK_FAKE_OFFLOADED names it); T-3 is parked, and its record is deleted in the night. Each costs its own
// task only: exit 3, FLAGGED, next item. T-4 is built and verified as on any night.
import fs from 'node:fs';
import path from 'node:path';
import { REG, build, close, cycle, facts, ledger, preview, shaOf, verify } from './steps.mjs';

const recordFile = (s, id) => path.join(s.project, '.claude', '.state', 'tasks', `${id}.json`);

export async function night(s) {
  const [t1, t2, t3, t4] = s.vars.tasks, f = (s.facts.broken = {});
  const a = await build(s, t1), sha = await shaOf(s, a);
  await preview(s, a);
  f.verdict = (await verify(s, t1, a, sha)).verdict;
  fs.writeFileSync(recordFile(s, t1.id), '{ "v": 1, "id": "T-1", "attempts": [');
  f.corrupt = facts({ r: await close(s, t1, sha) }).r;
  await ledger(s, t1, 'FLAGGED: its record cannot be used', 0);
  await s.endTurn(`${t1.id} flagged`);

  f.offloaded = (await build(s, t2, { calls: 'offloadedCalls' })).report;
  await ledger(s, t2, 'FLAGGED: its record is not on this disk', 0);

  f.parked = (await build(s, t3, { calls: 'parkedCalls' })).report;
  fs.rmSync(recordFile(s, t3.id));
  f.parkedAgain = (await build(s, t3, { calls: 'parkedAgainCalls' })).report;
  await s.write(`.claude/reports/${t3.id}-verify-${sha}.md`, `VERDICT: PASS · checks · ${sha} · the night\n`);
  f.parkedVerdict = facts({ r: await close(s, t3, sha) }).r;
  await s.endTurn(`${t3.id} is parked`);

  s.facts[t4.id] = facts(await cycle(s, t4));
  f.list = (await s.bash(`${REG} list T`)).stdout;
}
