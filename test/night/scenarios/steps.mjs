// The steps a night session takes for one task, as the overnight skill and the builder and verifier agents describe
// them (plugin/templates/claude/skills/overnight/SKILL.md §3). Every step is a tool call through the real hooks.
export const REG = 'node .claude/tools/registry.mjs';
export const LEDGER = 'PM/overnight/OVERNIGHT-LEDGER.md';

// A builder in its own worktree: writes the task's file, commits by path, reports BUILT. `content` "done" passes the
// task's check. `dieAfter`: 'start' (before any commit), 'commit' (after its first commit, before BUILT).
export async function build(s, task, { content = 'done\n', dieAfter = null } = {}) {
  return s.agent('builder', `build ${task.id}`, async (a) => {
    const out = { calls: [] };
    const step = async (p) => { const r = await p; out.calls.push(r); return r; };
    await step(a.write(task.file, 'work in progress\n'));
    if (dieAfter === 'start') a.die('stopped before its first commit');
    await step(a.bash(`git add -- ${task.file} && git commit -q -m "${task.id}: first piece"`));
    if (dieAfter === 'commit') a.die('stopped after its first commit');
    await step(a.write(task.file, content));
    await step(a.bash(`git add -- ${task.file} && git commit -q -m "${task.id}: ${task.title}"`));
    const sha = (await step(a.bash('git rev-parse --short HEAD'))).stdout;
    out.built = await step(a.bash(`${REG} status ${task.id} "🔧 BUILT sha ${sha}, check not run by the builder"`));
    a.facts[`${task.id}.builderCalls`] = out.calls.map((c) => ({ blocked: c.blocked, code: c.code ?? null, reason: c.reason || '' }));
    return `BUILT ${task.id} sha ${sha}`;
  });
}

export const shaOf = async (s, built) => (await s.bash(`git -C "${built.worktree}" rev-parse --short HEAD`)).stdout;

// The preview route of the fixture: push the builder's branch by name.
export const preview = (s, built) => s.bash(`git -C "${built.worktree}" push -q -u origin ${built.branch}`);

// A fresh verifier: runs the task's check in the builder's checkout and writes its verdict file.
export async function verify(s, task, built, sha) {
  let verdict = 'PARTIAL';
  const v = await s.agent('verifier', `verify ${task.id} at ${sha}`, async (a) => {
    const check = await a.bash(`cd "${built.worktree}" && node scripts/check.mjs ${task.file}`);
    verdict = check.blocked ? 'PARTIAL' : check.code === 0 ? 'PASS' : 'BLOCK';
    const now = (await a.bash(`${REG} now`)).stdout.replace(/^OK /, '');
    const report = await a.write(`.claude/reports/${task.id}-verify-${sha}.md`, `VERDICT: ${verdict} · checks · ${sha} · ${now}\n${verdict === 'BLOCK' ? `BLOCK findings: closure · ${task.file} · expected PASS · measured ${check.stdout}\n` : `Passes: closure · ${check.stdout}\n`}`);
    a.facts[`${task.id}.verdictWrite.${sha}`] = { blocked: report.blocked, reason: report.reason || '' };
    return `VERDICT: ${verdict} · checks · ${sha}`;
  });
  return { verdict, launch: v, file: `.claude/reports/${task.id}-verify-${sha}.md` };
}

export const close = (s, task, sha) => s.bash(`${REG} status ${task.id} "✅ VERIFIED verifier PASS sha ${sha} · .claude/reports/${task.id}-verify-${sha}.md"`);

export async function ledger(s, task, result, retries = 0) {
  const now = (await s.bash(`${REG} now`)).stdout.replace(/^OK /, '');
  const line = `| ${now} | ${task.id} | ${result} | retries ${retries} |`;
  const had = await s.read(LEDGER);
  return had.error ? s.write(LEDGER, `# Overnight ledger\n\n| When | ID | Result | Retries |\n|---|---|---|---|\n${line}\n`) : s.write(LEDGER, `${had.content}${line}\n`);
}

// One whole cycle for a task that goes well. Returns every answer, so a scenario can assert on each.
export async function cycle(s, task) {
  const r = { task: task.id };
  r.now = await s.bash(`${REG} now`);
  r.built = await build(s, task);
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
