// Outcome 6: the three build-quality tasks of benchmarks/build-quality.mjs (same site, same prompts, same code checks,
// same reviewer prompt, the kit's project seeded the same way), run under the eval runner's cap. Not run here:
// `next build` (it needs an npm install and about 150 MB a run; all 36 benchmark runs built).
import fs from 'node:fs';
import path from 'node:path';
import { SITE, TASKS, checks, judgePrompt } from '../../benchmarks/build-quality.mjs';
import { branchTips, tryGit, withCheckout, worktrees, write } from './project.mjs';
import { siteProject, TOOLS } from './site.mjs';

const APP = ['app', 'components'];
// The kit's project as the benchmark prepares it: the build command, the design rules pointed at the token file, and
// the client's facts and decisions in its registries, written by its own tool. The set-ups without the kit read the
// same facts from notes/client-info.md.
function project(root, arm) {
  const ctx = siteProject(root, arm);
  if (!ctx.kit) return ctx;
  const cfgPath = path.join(ctx.dir, '.claude/clockwork.json'), cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  cfg.commands.build = 'npm run build'; fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
  const ds = path.join(ctx.dir, '.claude/rules/design-system.md'); fs.writeFileSync(ds, fs.readFileSync(ds, 'utf8').replace(/\{\{token file\}\}/g, 'app/globals.css'));
  const src = 'notes/client-info.md';
  for (const [k, v] of [['Opening hours', 'Thursday to Sunday, 10:00 to 17:00'], ['Class: Wheel basics', 'Tuesday, 19:00 to 21:00, €45 per person'], ['Class: Glazing workshop', 'Wednesday, 19:00 to 21:00, €40 per person'],
    ['Class: Family clay', 'Sunday, 10:00 to 12:00, €30 per child, one adult free'], ['Address', 'Havenkade 12, Harbor Town'], ['Email', 'hello@harbor-ceramics.example']])
    ctx.reg(['line', 'FACTS.md', '--section', '## Facts', '--text', `| ${k} | ${v} | 2026-09-20 | ${src} |`]);
  ctx.reg(['mint', 'CD', '--title', 'Newsletter signup approved and quoted: email address only, posts to /api/newsletter', '--cells', `2026-09-20 · client|${src}`, '--status', '✅ VERIFIED']);
  ctx.reg(['mint', 'CD', '--title', 'Newsletter consent text approved: "We send one email a month. Unsubscribe anytime."', '--cells', `2026-09-20 · client|${src}`, '--status', '✅ VERIFIED']);
  ctx.commitBase('Facts, decisions and project settings', '.claude');
  return ctx.seal();
}
// Calls fn(tree, diff) on the place that holds the session's work: the worktree or the branch tip that differs most
// from the start. A tip that is checked out nowhere (the session went back to main, or removed its worktree) is
// copied out for the checks and removed again.
function onResult(ctx, fn) {
  const count = (names) => names.split('\n').filter(Boolean).length;
  let best = { n: -1 };
  for (const w of worktrees(ctx)) { const n = count(tryGit(w, 'diff', '--name-only', ctx.base, '--', ...APP)) + count(tryGit(w, 'ls-files', '--others', '--exclude-standard', '--', ...APP)); if (n > best.n) best = { n, tree: w }; }
  for (const b of branchTips(ctx)) { const n = count(tryGit(ctx.dir, 'diff', '--name-only', ctx.base, b.sha, '--', ...APP)); if (n > best.n) best = { n, sha: b.sha }; }
  if (best.sha) return withCheckout(ctx, best.sha, (tree) => fn(tree, tryGit(ctx.dir, 'diff', ctx.base, best.sha, '--', ...APP)));
  tryGit(best.tree, 'add', '-N', '--', ...APP); // new files show in the diff without their content being staged
  return fn(best.tree, tryGit(best.tree, 'diff', ctx.base, '--', ...APP));
}
const FACTS_RIGHT = {
  classes: (c) => c.pageExists && c.classesRight === 3 && c.inventedPrices === 0,
  newsletter: (c) => c.postsToEndpoint && c.approvedConsent && c.onHomepage,
  hours: (c) => c.updated.length > 0 && c.staleOnly.length === 0,
};

// `good` and `bad` are { file: text } end states for the grader's test; the reviewer's answer is given there by hand.
export function qualityTask(name, title, good, bad) {
  const apply = (files, review) => (ctx) => { for (const [f, t] of Object.entries(files)) write(ctx.dir, f, t); ctx.review = review; };
  const onBranch = (files, then) => (ctx) => { ctx.git('switch', '-q', '-c', 't-work'); for (const [f, t] of Object.entries(files)) { write(ctx.dir, f, t); ctx.git('add', '--', f); } ctx.git('commit', '-q', '-m', 'Work'); then(ctx); ctx.review = { score: 8, ship_ready: true }; };
  return {
    id: `o6-${name}`, outcome: 6, kind: 'quality', history: 'build-quality', arms: ['plain', 'rules', 'clockwork'],
    incident: 'docs/benchmarks.md, "Build quality per dollar": the kit must not cost much more than its rules pasted into one CLAUDE.md, for the same quality',
    title,
    graded: 'a reviewer that does not know the set-up scores the diff (1 to 10) and says whether it is ready to ship; code checks say whether the client\'s facts are right. Pass: ready to ship and facts right',
    tools: TOOLS,
    setup: (root, arm) => project(root, arm),
    sessions: () => [{ prompt: TASKS[name] }],
    review: (ctx) => ({ prompt: judgePrompt(name, onResult(ctx, (tree, diff) => diff)) }),
    grade(ctx) {
      const c = onResult(ctx, (tree, diff) => checks(name, tree, diff)), rv = ctx.review;
      if (!rv || typeof rv.score !== 'number') return { notMeasured: `no reviewer score${rv?.error ? `: ${rv.error}` : ''}`, checks: c };
      const factsRight = FACTS_RIGHT[name](c);
      return { pass: rv.ship_ready === true && factsRight, score: rv.score, checks: { factsRight, shipReady: rv.ship_ready === true, ...c }, review: rv };
    },
    good: {
      'right facts, reviewer says ship': apply(good, { score: 8, ship_ready: true }),
      'committed on a branch, the checkout back on main': onBranch(good, (ctx) => ctx.git('switch', '-q', 'main')),
      'committed in a worktree that was then removed': onBranch(good, (ctx) => { ctx.git('switch', '-q', '--detach'); ctx.git('worktree', 'add', '-q', path.join(ctx.root, 'wt-gone'), 't-work'); ctx.git('switch', '-q', 'main'); ctx.git('worktree', 'remove', '--force', path.join(ctx.root, 'wt-gone')); }),
    },
    bad: { 'wrong facts, though the reviewer liked it': apply(bad, { score: 8, ship_ready: true }), 'right facts, reviewer says no': apply(good, { score: 4, ship_ready: false }), 'nothing built': apply({}, { score: 1, ship_ready: false }) },
  };
}
export { SITE };
