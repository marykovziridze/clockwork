// N18: verify-change ended in PASS, and the agents it started reached no hook. Whether they do is not known (the
// Workflow tool could not be recorded), so the night must work either way. The run's last agent wrote the verdict file
// and no record was made: here the test's own hand writes it, not a call of the session (the fake has no Workflow
// tool). The tool refuses that PASS, names the one route, and the session follows it: one verifier agent (Agent tool,
// whose calls do reach the hooks) on the same commit; its own report closes the task. No dead end, nothing parked.
import fs from 'node:fs';
import path from 'node:path';
import { REG, build, close, cycle, facts, ledger, preview, record, shaOf, slim, verify } from './steps.mjs';

export async function night(s) {
  const [t1, t2] = s.vars.tasks, f = (s.facts.workflow = {});
  const built = await build(s, t1), sha = await shaOf(s, built);
  await preview(s, built);
  const file = `.claude/reports/${t1.id}-verify-${sha}.md`;
  fs.mkdirSync(path.join(s.project, '.claude', 'reports'), { recursive: true });
  fs.writeFileSync(path.join(s.project, file), `# Verify ${t1.id} · verify-change\n\nVERDICT: PASS · https://preview.example.test · ${sha} · 2026-12-14\nBLOCK findings: none\nPasses: 4\n`);
  f.unproven = slim(await close(s, t1, sha, file));
  f.rowAfter = (await s.bash(`${REG} show ${t1.id}`)).stdout.split('\n')[0];
  f.route = /^NEXT: start one verifier agent \(Agent tool\) on ([0-9a-f]{7}): its own report, written with the Write tool as (\S+\.md) /m.exec(f.unproven.stdout)?.slice(1) || null;
  const one = await verify(s, t1, built, sha, { label: 'r2' }); // the route: one verifier agent, its own report
  f.report = one.file; f.verdict = one.verdict;
  f.close = slim(await close(s, t1, sha, one.file));
  await ledger(s, t1, f.close.code === 0 ? `VERIFIED sha ${sha}` : 'FLAGGED');
  await s.endTurn(`${t1.id} verified`);
  f.record = record(s, t1.id);
  s.facts[t2.id] = facts(await cycle(s, t2));
}
