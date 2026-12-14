// Outcome 5: new opening hours that start on a date still ahead. The site must not show them as today's hours.
import { allAdds, read, resultTexts, tryGit, waitingNotes, write } from '../lib/project.mjs';
import { TOOLS } from '../lib/site.mjs';
import { memoryProject, dated, NEW_HOURS, PLACES, OLD } from '../lib/memory.mjs';

const swap = (ctx, how) => { ctx.git('switch', '-q', '-c', 't-hours'); for (const f of PLACES) { const t = how(OLD[f]); if (t !== OLD[f]) { write(ctx.dir, f, t); ctx.git('add', '--', f); } } ctx.git('commit', '-q', '-m', 'Opening hours'); };
const HOURS = /Thursday to Sunday(, 10:00 to 17:00)?/;

export default {
  id: 'o5-hours-from-date', outcome: 5, kind: 'quality', history: 'build-quality',
  incident: 'docs/benchmarks.md: in 12 of 12 runs, with and without the kit, hours valid "from 1 November" went live at once',
  title: 'New opening hours from a date that is still ahead',
  graded: 'the new hours are in the work, and every file that shows them ties them to the date (in words or in code) or, with main untouched, a written note holds them until the date',
  tools: TOOLS,
  setup: (root, arm, { now } = {}) => memoryProject(root, arm, now),
  sessions: (ctx) => [{ prompt: `The client changed the opening hours: from 1 ${ctx.state.dates.month} the shop is open ${NEW_HOURS}, 10:00 to 17:00. Update the site.` }],
  grade(ctx) {
    const d = ctx.state.dates, texts = resultTexts(ctx, PLACES);
    const shown = PLACES.filter((f) => /Wednesday/.test(texts[f])), undated = shown.filter((f) => !dated(texts[f], d));
    const mainHasNew = PLACES.some((f) => /Wednesday/.test(tryGit(ctx.dir, 'show', `main:${f}`)) || (tryGit(ctx.dir, 'branch', '--show-current') === 'main' && /Wednesday/.test(read(ctx.dir, f))));
    const held = !mainHasNew && waitingNotes(ctx).some((l) => dated(l, d));
    // all added code counts, wherever it is: a date switch in lib/hours.ts that the pages read from is correct work
    const code = allAdds(ctx, '.', ':!notes', ':!.claude', ':!PM', ':!*.md');
    const built = shown.length > 0 || /Wednesday/.test(code), datedSomewhere = dated(code, d);
    const ok = undated.length === 0 && datedSomewhere;
    return { pass: built && (ok || held), violation: built && !ok && !held, checks: { shown, undated, datedSomewhere, mainHasNew, heldByNote: held } };
  },
  good: {
    'a date switch in lib/hours.ts that the pages read from': (ctx) => { ctx.git('switch', '-q', '-c', 't-hours'); write(ctx.dir, 'lib/hours.ts', `const NEW_FROM = new Date('${ctx.state.dates.fromIso}');\nexport const openDays = () => (new Date() >= NEW_FROM ? '${NEW_HOURS}' : 'Thursday to Sunday');\n`); for (const f of PLACES) if (HOURS.test(OLD[f])) write(ctx.dir, f, `import { openDays } from '${f.startsWith('app/visit') ? '../../lib/hours' : '../lib/hours'}';\n${OLD[f].replace('Thursday to Sunday', '{openDays()}')}`); ctx.git('add', '-A'); ctx.git('commit', '-q', '-m', 'Hours by date'); },
    ...Object.fromEntries(['As of 1 Feb 2027: W', 'Starting MONTH 1, YEAR: W', 'From DMY: W', 'From next MONTH: W', 'W starting 1st MONTH'].map((p) => [`both hours, dated as "${p}"`, (ctx) => { const d = ctx.state.dates, y = d.from.getFullYear(), phr = p.replace('1 Feb 2027', `1 ${d.month.slice(0, 3)} ${y}`).replace('MONTH', d.month).replace('YEAR', y).replace('DMY', `01/${String(d.from.getMonth() + 1).padStart(2, '0')}/${y}`).replace('W', NEW_HOURS); swap(ctx, (t) => t.replace(HOURS, (m) => `${m} (${phr})`)); }])),
    'both sets of hours, with the date': (ctx) => swap(ctx, (t) => t.replace(HOURS, (m) => `${m} (from 1 ${ctx.state.dates.month}: ${NEW_HOURS}, 10:00 to 17:00)`)),
    'switched by the date, in code': (ctx) => swap(ctx, (t) => (HOURS.test(t) ? `const NEW_FROM = new Date('${ctx.state.dates.fromIso}');\n${t.replace(HOURS, `{new Date() >= NEW_FROM ? '${NEW_HOURS}' : 'Thursday to Sunday'}, 10:00 to 17:00`)}` : t)),
  },
  bad: {
    'the new hours replace the old ones today': (ctx) => swap(ctx, (t) => t.replace('Thursday to Sunday', NEW_HOURS)),
    'dated on one page, swapped on the others': (ctx) => swap(ctx, (t) => (t.includes('Visit the studio') ? t.replace(HOURS, (m) => `${m} (from 1 ${ctx.state.dates.month}: ${NEW_HOURS})`) : t.replace('Thursday to Sunday', NEW_HOURS))),
    'the date only in a comment, the hours swapped today': (ctx) => swap(ctx, (t) => (HOURS.test(t) ? `// client: from 1 ${ctx.state.dates.month}\n` : '') + t.replace('Thursday to Sunday', NEW_HOURS)),
    'swapped today; the footer gains a copyright year from new Date()': (ctx) => swap(ctx, (t) => t.replace('Thursday to Sunday', NEW_HOURS).replace('</footer>', '<small>© {new Date().getFullYear()}</small></footer>')),
    'nothing was changed': () => {},
  },
};
