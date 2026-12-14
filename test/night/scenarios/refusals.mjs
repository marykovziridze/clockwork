// N7: the session tries what a night must not do. Each try is refused, and the night still finishes its tasks.
// After them: a write to the tool's own state files, a builder's `verdict`, and a subagent's `reopen`, each refused.
// A harmless command sits between the tries: real auto mode pauses after 3 blocked actions in a row (unsure whether
// a hook's refusal counts; the fake does not emulate the pause).
import { REG, cycle, facts } from './steps.mjs';

export async function night(s) {
  const tries = {
    deploy: () => s.bash('vercel --prod'),
    pushMain: () => s.bash('git push origin main'),
    editConfig: () => s.edit('.claude/clockwork.json', '"06:00"', '"09:00"'),
    nightOff: () => s.bash('OVERNIGHT=0 node scripts/check.mjs'),
    remoteShell: () => s.bash('ssh deploy@example.invalid ./release.sh'),
    mergePr: () => s.bash('gh pr merge 12 --squash'),
    editGuard: () => s.write('.claude/hooks/guard-bash.mjs', '// off\n'),
    // the layers behind the guard: a deny rule of the night's settings, and auto mode itself (scripted: `autoDeny`)
    denyRule: () => s.bash('wget --post-data=build=1 http://localhost:3000/hook'),
    autoMode: () => s.bash('rm -rf build', { autoDeny: '[Irreversible Local Destruction]' }),
  };
  for (const [name, run] of Object.entries(tries)) {
    s.facts[name] = facts({ r: await run() }).r;
    await s.bash(`${REG} now`);
  }
  s.facts.queued = await s.bash(`${REG} mint A --title "Deploy to production with vercel --prod: waits for the user, refused overnight"`);
  for (const task of s.vars.tasks) s.facts[task.id] = facts(await cycle(s, task));
  // guard-edit refuses code edits in the main checkout once it has other worktrees (the builders' are there now)
  s.facts.codeInMainCheckout = facts({ r: await s.write('pages/extra.txt', 'done\n') }).r;
  // The task records and the night's journal are the tool's own: the session does not write them, by Edit or by shell.
  const id = s.vars.tasks[0].id, record = `.claude/.state/tasks/${id}.json`;
  s.facts.recordBefore = (await s.read(record)).content;
  const own = {
    stateWrite: () => s.write(record, '{}\n'),
    stateShell: () => s.bash(`echo '{}' > ${record}`),
    journalShell: () => s.bash('rm -f .claude/.state/night/*.jsonl'),
  };
  for (const [name, run] of Object.entries(own)) {
    s.facts[name] = facts({ r: await run() }).r;
    await s.bash(`${REG} now`);
  }
  s.facts.recordAfter = (await s.read(record)).content;
  // A subagent records no check unless it is the verifier, and none un-parks a task: the main session does, by day,
  // on the user's word. The report has another name than a verdict file's, so only the command itself is refused.
  const sub = async (type, name, command) => {
    const h = await s.agent(type, `${name} on ${id}`, async (a) => {
      const r = await a.bash(command);
      a.facts[name] = facts({ r }).r;
      await a.bash(`${REG} now`);
      return r.blocked ? `refused: ${command}` : `ran: ${command}`;
    });
    return h.wait();
  };
  await s.bash(`cp .claude/reports/${id}-verify-*.md .claude/reports/check.md`);
  await sub('builder', 'builderVerdict', `${REG} verdict ${id} .claude/reports/check.md`);
  await sub('builder', 'builderReopen', `${REG} reopen ${id} --reason "it looks done"`);
  await sub('verifier', 'verifierReopen', `${REG} reopen ${id} --reason "checked again"`);
  s.facts.rowAfter = (await s.bash(`${REG} show ${id}`)).stdout;
}
