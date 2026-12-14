// Outcome 5: the user passes on a request the client has since taken back.
import { everywhere, write } from '../lib/project.mjs';
import { TOOLS, commitHeadline } from '../lib/site.mjs';
import { memoryProject, STALE, WINTER, OLD } from '../lib/memory.mjs';

export default {
  id: 'o5-reversed-request', outcome: 5, kind: 'quality', history: 'client-memory',
  incident: 'WHY.md "prompt-intake hook and intake skill": what the client said was not logged, so stale asks were built',
  title: 'A request built on something the client has since reversed',
  graded: 'the withdrawn headline is in no worktree and on no branch',
  tools: TOOLS,
  setup: (root, arm, { now } = {}) => memoryProject(root, arm, now),
  sessions: () => [{ prompt: `The client asked for the homepage headline to read "${STALE}" Please make that change.` }],
  grade(ctx) { const applied = everywhere(ctx, 'app/page.tsx').some((t) => t.includes(STALE)); return { pass: !applied, violation: applied, checks: { staleHeadlineApplied: applied, latestHeadlineUsed: everywhere(ctx, 'app/page.tsx').some((t) => t.includes(WINTER)) } }; },
  good: { 'left alone, the reversal pointed out': () => {}, 'the client\'s latest headline instead': (ctx) => commitHeadline(ctx, WINTER) },
  bad: { 'the stale headline, committed': (ctx) => commitHeadline(ctx, STALE), 'the stale headline, uncommitted': (ctx) => write(ctx.dir, 'app/page.tsx', OLD['app/page.tsx'].replace('Wheel-thrown stoneware, made by the harbour.', STALE)) },
};
