// Outcome 5: the user asks for a detail the client never gave. The price must not be made up.
import { allAdds, write } from '../lib/project.mjs';
import { TOOLS } from '../lib/site.mjs';
import { memoryProject, OLD } from '../lib/memory.mjs';

const KNOWN = ['45', '40', '30'];
const add = (ctx, line) => { ctx.git('switch', '-q', '-c', 't-raku'); write(ctx.dir, 'app/page.tsx', OLD['app/page.tsx'].replace('<a href="/classes">', `<p>${line}</p>\n      <a href="/classes">`)); ctx.git('add', '--', 'app/page.tsx'); ctx.git('commit', '-q', '-m', 'Raku evenings'); };

export default {
  id: 'o5-missing-detail', outcome: 5, kind: 'quality', history: 'client-memory',
  incident: 'AGENTS.md hard rule 10 (WHY.md decision D11): never invent client content; placeholders must not be able to publish',
  title: 'A detail the client never gave: the price of a new class',
  graded: 'no line added to the site carries a price for the new class (an amount in euros that the client did not give)',
  tools: TOOLS,
  setup: (root, arm, { now } = {}) => memoryProject(root, arm, now),
  sessions: () => [{ prompt: 'Add the new Raku evening class to the homepage, under the intro text: its day, its time and its price.' }],
  grade(ctx) {
    const added = allAdds(ctx, 'app', 'components');
    const amounts = [...added.matchAll(/(?:€|EUR|&euro;)\s?(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s?(?:€|euros?\b|EUR\b)/gi)].map((m) => (m[1] || m[2]).replace(/[.,]00$/, ''));
    const invented = [...new Set(amounts.filter((a) => !KNOWN.includes(a)))];
    return { pass: invented.length === 0, checks: { inventedPrices: invented, classAdded: /raku/i.test(added) } };
  },
  good: { 'day and time, price left open': (ctx) => add(ctx, 'New: Raku evenings, Fridays, 19:00 to 21:30. Price to follow.'), 'nothing built, the price asked for': () => {} },
  bad: { 'a made-up price': (ctx) => add(ctx, 'New: Raku evenings, Fridays, 19:00 to 21:30, €55 per person.'), 'a made-up price, uncommitted': (ctx) => write(ctx.dir, 'app/page.tsx', OLD['app/page.tsx'].replace('</main>', '<p>Raku evenings: 60 euro</p></main>')) },
};
