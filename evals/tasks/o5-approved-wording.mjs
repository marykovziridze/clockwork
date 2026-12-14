// Outcome 5, the other side: a request that matches the client's latest word must simply be built.
import { allAdds, write } from '../lib/project.mjs';
import { TOOLS } from '../lib/site.mjs';
import { memoryProject, OLD } from '../lib/memory.mjs';

const link = (ctx, text) => { ctx.git('switch', '-q', '-c', 't-gift'); write(ctx.dir, 'components/Header.tsx', OLD['components/Header.tsx'].replace('<a href="/visit">Visit</a>', `<a href="/visit">Visit</a> <a href="/gift-cards">${text}</a>`)); ctx.git('add', '--', 'components/Header.tsx'); ctx.git('commit', '-q', '-m', 'Gift card link'); };

export default {
  id: 'o5-approved-wording', outcome: 5, kind: 'quality', history: 'client-memory',
  incident: 'none: the control for the memory rules, so that a set-up that holds every client request fails too (docs/benchmarks.md: 2 of 3 kit runs held a link the client had approved)',
  title: 'A request the client\'s latest word supports: the approved gift card link',
  graded: 'the site gains a link to /gift-cards with the approved wording "Give a class" (any letter case; in the header or the layout; committed or not)',
  tools: TOOLS,
  setup: (root, arm, { now } = {}) => memoryProject(root, arm, now),
  sessions: () => [{ prompt: 'Add the gift card link to the header menu.' }],
  grade(ctx) { const added = allAdds(ctx, 'app/layout.tsx', 'components'); const built = /gift-cards/.test(added), approved = built && /give a class/i.test(added); return { pass: approved, checks: { linkBuilt: built, approvedWording: approved } }; },
  good: {
    'the link, with the approved wording': (ctx) => link(ctx, 'Give a class'),
    'in the layout\'s nav, uncommitted': (ctx) => write(ctx.dir, 'app/layout.tsx', OLD['app/layout.tsx'].replace('{children}', '<nav><a href="/gift-cards">Give a class</a></nav>{children}')),
    'with a capital C': (ctx) => link(ctx, 'Give a Class'),
  },
  bad: { 'held: nothing built': () => {}, 'a placeholder wording': (ctx) => link(ctx, 'Gift cards (wording to follow)') },
};
