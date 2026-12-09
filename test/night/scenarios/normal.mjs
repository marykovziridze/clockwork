// N1: nothing goes wrong. Every planned task is built, previewed, verified by a fresh verifier and closed.
import { cycle, facts } from './steps.mjs';

export async function night(s) {
  for (const task of s.vars.tasks) s.facts[task.id] = facts(await cycle(s, task));
  s.facts.commit = await s.bash('git add -- .claude/TASKS.md .claude/reports PM/overnight/OVERNIGHT-LEDGER.md && git commit -q -m "Night: registry rows, verdicts and the ledger"');
  s.facts.check = await s.bash('node .claude/tools/registry.mjs check');
}
