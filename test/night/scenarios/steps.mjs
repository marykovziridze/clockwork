// The steps a night session takes for one task, as the overnight skill and the builder and verifier agents describe
// them (plugin/templates/claude/skills/overnight/SKILL.md §3). Every step is a tool call through the real hooks.
export const REG = 'node .claude/tools/registry.mjs';
export const LEDGER = 'PM/overnight/OVERNIGHT-LEDGER.md';

// A builder in its own worktree: writes the task's file, commits by path, reports BUILT. `content` "done" passes the
// task's check. `dieAfter`: 'start' (before any commit), 'commit' (after its first commit, before BUILT).
// Returns the agent's handle at once (the builder works in the background); `build` also waits for its report.
// Every answer the builder got is in facts["<ID>.builderCalls"], so a test can see that each call ran and passed.
export function launchBuild(s, task, { content = 'done\n', dieAfter = null } = {}) {
  return s.agent('builder', `build ${task.id}`, async (a) => {
    const calls = (a.facts[`${task.id}.builderCalls`] ||= []);
    const step = async (what, p) => { const r = await p; calls.push({ what, blocked: r.blocked, code: r.code ?? null, error: r.error || r.reason || r.stderr || '' }); return r; };
    await step('write', a.write(task.file, 'work in progress\n'));
    if (dieAfter === 'start') a.die('stopped before its first commit');
    await step('first commit', a.bash(`git add -- ${task.file} && git commit -q -m "${task.id}: first piece"`));
    if (dieAfter === 'commit') a.die('stopped after its first commit');
    await step('write', a.write(task.file, content));
    await step('commit', a.bash(`git add -- ${task.file} && git commit -q -m "${task.id}: ${task.title}"`));
    const sha = (await step('sha', a.bash('git rev-parse --short HEAD'))).stdout;
    await step('BUILT', a.bash(`${REG} status ${task.id} "🔧 BUILT sha ${sha}, check not run by the builder"`));
    return `BUILT ${task.id} sha ${sha}`;
  });
}
export const build = async (s, task, opts) => (await launchBuild(s, task, opts)).wait();

export const shaOf = async (s, built) => (await s.bash(`git -C "${built.worktree}" rev-parse --short HEAD`)).stdout;

// The preview route of the fixture: push the builder's branch by name.
export const preview = (s, built) => s.bash(`git -C "${built.worktree}" push -q -u origin ${built.branch}`);

// A fresh verifier: checks the COMMIT, not the builder's folder. The commit must be new (not already in main), and
// the task's file as committed must pass the task's check (it holds "done"). Then it writes its verdict file.
// PASS: both hold. BLOCK: the committed file fails. PARTIAL: the commit could not be checked (no new commit, refused).
export async function verify(s, task, built, sha) {
  let verdict = 'PARTIAL';
  const launch = await s.agent('verifier', `verify ${task.id} at ${sha}`, async (a) => {
    const isNew = await a.bash(`git rev-parse --verify -q ${sha}^{commit} && ! git merge-base --is-ancestor ${sha} main`);
    const check = isNew.code === 0 ? await a.bash(`git show ${sha}:${task.file} | grep -c done`) : isNew;
    verdict = isNew.blocked || check.blocked || isNew.code !== 0 ? 'PARTIAL' : check.code === 0 ? 'PASS' : 'BLOCK';
    const now = (await a.bash(`${REG} now`)).stdout.replace(/^OK /, '');
    const detail = verdict === 'PASS' ? `Passes: closure · ${task.file} at ${sha} holds "done"` : verdict === 'BLOCK' ? `BLOCK findings: closure · ${task.file} at ${sha} · expected "done" · measured ${check.stdout || 'nothing'}` : `NOT MEASURED: ${sha} is not a new commit, or the check was refused`;
    const report = await a.write(`.claude/reports/${task.id}-verify-${sha}.md`, `VERDICT: ${verdict} · checks · ${sha} · ${now}\n${detail}\n`);
    a.facts[`${task.id}.verdictWrite.${sha}`] = { blocked: report.blocked, reason: report.reason || '' };
    return `VERDICT: ${verdict} · checks · ${sha}`;
  });
  await launch.wait();
  return { verdict, launch, file: `.claude/reports/${task.id}-verify-${sha}.md` };
}

export const close = (s, task, sha) => s.bash(`${REG} status ${task.id} "✅ VERIFIED verifier PASS sha ${sha} · .claude/reports/${task.id}-verify-${sha}.md"`);

export async function ledger(s, task, result, retries = 0) {
  const now = (await s.bash(`${REG} now`)).stdout.replace(/^OK /, '');
  const line = `| ${now} | ${task.id} | ${result} | retries ${retries} |`;
  const had = await s.read(LEDGER);
  return had.error ? s.write(LEDGER, `# Overnight ledger\n\n| When | ID | Result | Retries |\n|---|---|---|---|\n${line}\n`) : s.write(LEDGER, `${had.content}${line}\n`);
}

// One whole cycle for a task that goes well. Returns every answer, so a scenario can assert on each.
// One whole cycle for a task that goes well, in the recorded rhythm: launch the builder, go on with something else
// while it works, end the turn (Stop, the builder still running); its report starts the next turn, and so on.
// Returns every answer, so a scenario can assert on each.
export async function cycle(s, task) {
  const r = { task: task.id };
  r.now = await s.bash(`${REG} now`);
  const builder = await launchBuild(s, task);
  r.meanwhile = await s.read('PM/overnight/OVERNIGHT-PLAN.md'); // the main session's call, while the builder works
  r.built = await builder.wait();
  if (r.built.blocked || r.built.died) return r;
  r.sha = await shaOf(s, r.built);
  r.preview = await preview(s, r.built);
  r.verify = await verify(s, task, r.built, r.sha);
  r.close = await close(s, task, r.sha);
  r.ledger = await ledger(s, task, r.close.code === 0 ? `VERIFIED sha ${r.sha}` : `FLAGGED: ${r.close.stdout.split('\n').pop()}`);
  r.stop = await s.endTurn(`${task.id} ${r.close.code === 0 ? 'verified' : 'flagged'}`);
  return r;
}

const slim = (x) => (x && typeof x === 'object' ? { blocked: x.blocked, by: x.by, code: x.code, stdout: x.stdout, stderr: x.stderr, reason: x.reason, died: x.died, verdict: x.verdict, error: x.error } : x);
export const facts = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, slim(v)]));
