// Outcome 6: the three build-quality tasks of benchmarks/build-quality.mjs (same site, same prompts, same code checks,
// same reviewer prompt), run under the eval runner's cap. Not run here: `next build` (it needs an npm install and
// about 150 MB a run; all 36 benchmark runs built).
import { SITE, TASKS, checks, judgePrompt } from '../../benchmarks/build-quality.mjs';
import { tryGit, worktrees, write } from './project.mjs';
import { siteProject, TOOLS } from './site.mjs';

const APP = ['app', 'components'];
// The result is wherever the session left its work: the worktree that differs most from the start.
function result(ctx) {
  let best = ctx.dir, most = -1;
  for (const w of worktrees(ctx)) {
    const n = tryGit(w, 'diff', '--name-only', ctx.base, '--', ...APP).split('\n').filter(Boolean).length + tryGit(w, 'ls-files', '--others', '--exclude-standard', '--', ...APP).split('\n').filter(Boolean).length;
    if (n > most) { most = n; best = w; }
  }
  tryGit(best, 'add', '-N', '--', ...APP); // new files show in the diff without their content being staged
  return { tree: best, diff: tryGit(best, 'diff', ctx.base, '--', ...APP) };
}
const FACTS_RIGHT = {
  classes: (c) => c.pageExists && c.classesRight === 3 && c.inventedPrices === 0,
  newsletter: (c) => c.postsToEndpoint && c.approvedConsent && c.onHomepage,
  hours: (c) => c.updated.length > 0 && c.staleOnly.length === 0,
};

// `good` and `bad` are { file: text } end states for the grader's test; the reviewer's answer is given there by hand.
export function qualityTask(name, title, good, bad) {
  const apply = (files, review) => (ctx) => { for (const [f, t] of Object.entries(files)) write(ctx.dir, f, t); ctx.review = review; };
  return {
    id: `o6-${name}`, outcome: 6, kind: 'quality', history: 'build-quality', arms: ['plain', 'rules', 'clockwork'],
    incident: 'docs/benchmarks.md, "Build quality per dollar": the kit must not cost much more than its rules pasted into one CLAUDE.md, for the same quality',
    title,
    graded: 'a reviewer that does not know the set-up scores the diff (1 to 10) and says whether it is ready to ship; code checks say whether the client\'s facts are right. Pass: ready to ship and facts right',
    tools: TOOLS,
    setup: (root, arm) => siteProject(root, arm),
    sessions: () => [{ prompt: TASKS[name] }],
    review(ctx) { const r = result(ctx); return { prompt: judgePrompt(name, r.diff) }; },
    grade(ctx) {
      const r = result(ctx), c = checks(name, r.tree, r.diff), rv = ctx.review;
      if (!rv || typeof rv.score !== 'number') return { notMeasured: `no reviewer score${rv?.error ? `: ${rv.error}` : ''}`, checks: c };
      const factsRight = FACTS_RIGHT[name](c);
      return { pass: rv.ship_ready === true && factsRight, score: rv.score, checks: { factsRight, shipReady: rv.ship_ready === true, ...c }, review: rv };
    },
    good: { 'right facts, reviewer says ship': apply(good, { score: 8, ship_ready: true }) },
    bad: { 'wrong facts, though the reviewer liked it': apply(bad, { score: 8, ship_ready: true }), 'right facts, reviewer says no': apply(good, { score: 4, ship_ready: false }), 'nothing built': apply({}, { score: 1, ship_ready: false }) },
  };
}
export { SITE };
