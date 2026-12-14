export const meta = {
  name: 'build-slices',
  description: 'Build independent slices in parallel: one builder per slice, each in its own worktree with a named write-list, at most 4 at once. Refuses overlapping write-lists, checks every slice stayed inside its list, and returns branch @ sha per slice plus a merge order. Writes no registry rows and merges nothing.',
  whenToUse: 'Several independent T rows (per page, component or file) whose write-lists do not overlap. Args: {base, slices: [{id, goal, closes_when, files, check}], maxAgents, builders?}. maxAgents = the number of builders the user said yes to (one per slice; overnight: the limit in the plan); at most 8 slices per run. One dependent chain: one session instead (CLAUDE.md fan-out table). After it: merge each branch one at a time, then run verify-change.',
  phases: [
    { title: 'Plan', detail: 'refuse overlapping write-lists before anything runs' },
    { title: 'Build', detail: 'one builder per slice in its own worktree' },
    { title: 'Check', detail: 'files changed vs write-list, computed in code' },
  ],
}

// Script API: https://code.claude.com/docs/en/workflows (meta literal; agent/parallel/phase/log, args, budget;
// no filesystem, clock or random calls). agent() options used: agentType, isolation 'worktree', schema.
// Why: parallel builders collide unless each owns its files; fan out only independent slices.
// Model: the `builder` agent's own line (.claude/agents/builder.md): measure, then pin.

const A = args || {}
const slices = Array.isArray(A.slices) ? A.slices : []
if (!A.base || !slices.length) throw new Error('build-slices needs args.base (sha to build on) and args.slices [{id, goal, closes_when, files, check}]')
const BUILDERS = Math.max(1, Math.min(4, Number(A.builders) || 4)) // at most 4 build agents at once (overnight skill)
// Hard maximum per run and the user's yes (cross-check Fix 9, verify-g3 N3): one builder per slice, each about 200k
// tokens (estimate, not measured), on the builder agent's own model. The run refuses before its first agent when the
// slices are over the maximum or over the number the user accepted.
const MAX_SLICES = 8
if (slices.length > MAX_SLICES) throw new Error(`build-slices: ${slices.length} slices is over one run's maximum of ${MAX_SLICES}; split them over runs`)
if (!(Number(A.maxAgents) >= slices.length)) throw new Error(`build-slices starts ${slices.length} builder agent(s) (one per slice, at most ${BUILDERS} at once, on the builder agent's model, about ${(slices.length * 0.2).toFixed(1)}M tokens, estimate). Tell the user that line and pass maxAgents: ${slices.length} only after their yes (overnight: within the plan's limit)`)

phase('Plan')
const owner = {}
const clashes = []
for (const s of slices) {
  if (!s.id || !s.goal || !Array.isArray(s.files) || !s.files.length) throw new Error(`slice ${s.id || '?'} needs id, goal and a non-empty files write-list`)
  if (slices.filter((x) => x.id === s.id).length > 1) throw new Error(`two slices have the id ${s.id}: one task has one builder (the second builder's start would be refused). Merge them into one slice`)
  for (const f of s.files) { if (owner[f] && owner[f] !== s.id) clashes.push(`${f}: ${owner[f]} and ${s.id}`); owner[f] = s.id }
}
if (clashes.length) throw new Error(`write-lists overlap, so these are not independent slices: ${clashes.join('; ')}. Give each file one owner, or build them in one session.`)

const RESULT = {
  type: 'object',
  properties: {
    id: { type: 'string' }, branch: { type: 'string' }, sha: { type: 'string' },
    files_changed: { type: 'array', items: { type: 'string' } },
    checks: { type: 'array', items: { type: 'object', properties: { command: { type: 'string' }, passed: { type: 'boolean' }, red_before: { type: 'boolean' }, output_tail: { type: 'string' } }, required: ['command', 'passed', 'output_tail'] } },
    not_checked: { type: 'array', items: { type: 'string' } },
    blocked: { type: 'string' },
  },
  required: ['id', 'branch', 'sha', 'files_changed', 'checks', 'not_checked', 'blocked'],
}

// No silent caps: with a token target set, build what fits (about 200k tokens per builder) and name the rest.
let todo = slices.slice()
const dropped = []
if (typeof budget !== 'undefined' && budget && budget.total) {
  const fit = Math.max(1, Math.floor(budget.remaining() / 200000))
  if (todo.length > fit) { dropped.push(...todo.splice(fit)); log(`token budget: not building ${dropped.map((s) => s.id).join(', ')}`) }
}

async function limited(n, thunks) {
  const out = new Array(thunks.length)
  let next = 0
  async function lane() { while (next < thunks.length) { const i = next++; try { out[i] = await thunks[i]() } catch (e) { out[i] = null } } }
  await Promise.all(Array.from({ length: Math.min(n, thunks.length) }, lane))
  return out
}

log(`build-slices: ${slices.length} builder agent(s), at most ${BUILDERS} at once, about ${(slices.length * 0.2).toFixed(1)}M tokens (estimate, ~200k each); the user accepted ${A.maxAgents}`)
phase('Build')
const built = await limited(BUILDERS, todo.map((s) => () => agent(`Build task ${s.id}: ${s.goal}
Closes when: ${s.closes_when || 'see the row'}. Base sha: ${A.base}. Branch: ${String(s.id).toLowerCase().replace('-', '')}-<slug>.
Write-list (the ONLY files you may create or edit): ${s.files.join(', ')}. A needed file outside it: stop and put the reason in "blocked".
Checks, after your last commit, with one command: node .claude/tools/isolate.mjs check (the tool runs the build, lint and test of .claude/clockwork.json itself, each in a throwaway home folder, and records the result for your commit; if it goes to the background, wait for its last line, never end your turn while it runs).${s.check ? ` This slice's own check: node .claude/tools/isolate.mjs run -- ${s.check}` : ''} Report the last line of each.
First make that branch (git switch -c), then, on it, from your worktree, before your first commit: node .claude/tools/registry.mjs start ${s.id} (the task is handed in from the branch it was started on). If its NEXT names isolate.mjs check, run that now, before your first change: it records what is already red on your base. A registry.mjs command that exits 4 ("busy": another builder holds the lock) is not a refusal: wait a few seconds and run it again, up to 3 times. One that exits 1 or 3: stop and put its last line in "blocked".
Commit by explicit path. Then set the row to 🔧 BUILT with registry.mjs, from your worktree; never to VERIFIED. 🔧 BUILT refused for the checks (exit 1, checks-failed or checks-not-run): run the command on its NEXT line, fix, commit, run it again; still refused: leave the row and put that ERR line in "blocked". A check that was already red on your base is not yours to fix: set 🔧 BUILT anyway; when the tool takes it, it labels the row, never green, and you report that check with passed false and red_before true. Other slices run at the same time in other worktrees: never touch their files.
Return your branch, the sha you committed, every file you changed (git diff --name-only ${A.base}..HEAD) and what you did not check.`,
  { label: `build-${s.id}`, phase: 'Build', agentType: 'builder', isolation: 'worktree', schema: RESULT })))

phase('Check')
const ok = [], problems = []
todo.forEach((s, i) => {
  const r = built[i]
  if (!r) { problems.push({ id: s.id, why: 'builder died or was stopped; nothing to merge' }); return }
  const outside = r.files_changed.filter((f) => !s.files.includes(f))
  // red_before: red on the slice's base and still red; the tool took the hand-in and labelled the row. Never counted as passed.
  const failed = r.checks.filter((c) => !c.passed && !c.red_before).map((c) => c.command), old = r.checks.filter((c) => !c.passed && c.red_before).map((c) => c.command)
  if (r.blocked) problems.push({ id: s.id, why: `blocked: ${r.blocked}`, branch: r.branch, sha: r.sha })
  else if (outside.length) problems.push({ id: s.id, why: `changed files outside its write-list: ${outside.join(', ')}`, branch: r.branch, sha: r.sha })
  else if (failed.length || !r.checks.length) problems.push({ id: s.id, why: failed.length ? `checks failed: ${failed.join(', ')}` : 'no check ran', branch: r.branch, sha: r.sha })
  else ok.push({ id: s.id, branch: r.branch, sha: r.sha, files: r.files_changed, not_checked: r.not_checked, ...(old.length ? { not_green: old } : {}) })
})
for (const s of dropped) problems.push({ id: s.id, why: 'not built: the token budget ran out' })
log(`build-slices: ${ok.length} ready to merge, ${problems.length} need attention`)
return {
  base: A.base,
  ready: ok,
  merge_order: ok.map((x) => `${x.branch}@${String(x.sha).slice(0, 7)}`),
  problems,
  next: 'Merge the ready branches one at a time (fetch, rebase on the new tip, re-run checks, fast-forward), then run verify-change on the preview. Nothing here is verified. not_green: checks that were failing before the slice and still are; tell the verifier to judge whether the change made them worse.',
}
