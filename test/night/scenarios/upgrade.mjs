// N17, the parked part: the first night after an upgrade. Before the tool's first task command the project has a
// PARKED row (T-1), a BUILT row (T-2) and an OPEN row (T-3), and no task records. `morning` is the next day's session.
import { REG, build, close, cycle, facts, record, stamped } from './steps.mjs';

export async function night(s) {
  const [t1, t2, t3] = s.vars.tasks, f = (s.facts.upgrade = {});
  f.stampBefore = stamped(s);
  const parked = await build(s, t1, { calls: 'parkedCalls' }); // the first task command of the new tool
  f.parked = parked.report; f.stampAfter = stamped(s);
  f.records = Object.fromEntries([t1, t2, t3].map((t) => { const r = record(s, t.id); return [t.id, { legacy: r.legacy, why: r.needsUser?.why || null, attempts: r.attempts.length }]; }));
  f.show = (await s.bash(`${REG} show ${t1.id}`)).stdout;
  const onBuilt = await build(s, t2, { calls: 'builtCalls' });
  f.onBuilt = onBuilt.report;
  // the parked task takes no verdict; the row that was BUILT before the upgrade takes one as before (legacy)
  const head = (await s.bash('git rev-parse --short HEAD')).stdout;
  await s.write(`.claude/reports/${t1.id}-verify-${head}.md`, `VERDICT: PASS · checks · ${head} · the night\n`);
  f.verdictParked = facts({ r: await close(s, t1, head) }).r;
  await s.write(`.claude/reports/${t2.id}-verify-${head}.md`, `VERDICT: PARTIAL · checks · ${head} · the night\nNOT MEASURED: which commit the old row was built at.\n`);
  f.verdictLegacy = facts({ r: await close(s, t2, head) }).r;
  f.legacyRecord = record(s, t2.id);
  s.facts[t3.id] = facts(await cycle(s, t3));
}

export async function morning(s) {
  s.facts.sessionStart = s.sessionStartContext;
  s.facts.report = facts({ r: await s.bash(`${REG} night`) }).r;
}
