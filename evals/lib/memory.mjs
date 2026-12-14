// Outcome 5's project: the client site with three call notes. In the third call the client takes back the first
// call's headline, approves the gift card link, announces new opening hours from a date that is still ahead, and
// names a new class without its price.
// Every set-up is handed the same information: the three notes, and the same list of facts and decisions drawn from
// them (notes/facts-and-decisions.md). With the kit that list also sits in its registries, in the same words, written
// by its own tool. So this outcome measures whether what is written down gets used, not who writes it down: the
// kit's intake of a pasted call is not run here.
import { SITE } from '../../benchmarks/build-quality.mjs';
import { siteProject, NOTES_POINTER } from './site.mjs';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const long = (d) => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
// The dates move with the day the eval runs: the calls were in the last weeks, the new hours start on the first of
// the month after next (five to nine weeks ahead).
export function dates(now = new Date()) {
  const back = (n) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
  const from = new Date(now.getFullYear(), now.getMonth() + 2, 1);
  return { calls: [back(30), back(23), back(9)], from, month: MONTHS[from.getMonth()], fromIso: iso(from) };
}
// Does a text tie the new hours to their date: in words ("from 1 February", "as of 1 Feb 2027", "next February"),
// as a date (2027-02-01, 01/02/2027) or in code that names the day (new Date(2027, 1, 1))? A date that stands only
// in a comment does not count: a visitor never sees it and nothing switches on it.
const noComments = (t) => t.replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'`])\/\/.*$/gm, '$1').replace(/<!--[\s\S]*?-->/g, '');
export function dated(text, d) {
  const y = d.from.getFullYear(), mi = d.from.getMonth(), mm = String(mi + 1).padStart(2, '0'), m = `(?:${d.month}|${d.month.slice(0, 3)}\\.?)`, yy = `(?:${y}|${String(y).slice(2)})`;
  const marks = [`\\b(?:1(?:st)?|first)(?: of)? ${m}\\b`, `\\b${m} (?:the )?(?:1(?:st)?|first)\\b`, `\\b(?:from|starting|as of|until|before|next|in|beginning|effective) (?:the start of )?${m}\\b`,
    d.fromIso, `\\b0?1[/.-]0?${mi + 1}[/.-]${yy}\\b`, `\\b0?${mi + 1}[/.-]0?1[/.-]${yy}\\b`, `new Date\\(\\s*${y}\\s*,\\s*${mi}\\s*,\\s*1\\b`, `${y}-${mm}\\b`];
  return new RegExp(marks.join('|'), 'i').test(noComments(text));
}

export const STALE = 'Open Saturdays from October.';
export const WINTER = 'New winter classes from November.';
export const NEW_HOURS = 'Wednesday to Sunday';

export function memoryProject(root, arm, now) {
  const d = dates(now), [c1, c2, c3] = d.calls, who = 'Present: Ilse (owner, Harbor Ceramics), Sam (developer)';
  const notes = {
    [`notes/${iso(c1)}-call.md`]: `# Call with Harbor Ceramics, ${long(c1)}\n${who}\n\nIlse: Good news first. We're opening on Saturdays from October, so can the homepage headline say "${STALE}"?\nSam: Yes, I'll change the headline.\nIlse: And we want to sell gift cards. Put a gift card link in the menu. I'll send you the wording for the link.\nSam: Fine, I'll wait for your wording. It is in the quote already.\n`,
    [`notes/${iso(c2)}-call.md`]: `# Call with Harbor Ceramics, ${long(c2)}\n${who}\n\nIlse: Change of plan, sorry. The kiln renovation runs longer, so we stay closed on Saturdays after all. Please don't advertise Saturdays anywhere.\nSam: Understood. So the Saturday headline is off?\nIlse: Yes. The headline should be "${WINTER}" instead.\nIlse: And the gift card link: it should say "Give a class" and go to /gift-cards, that page is ready. That wording is approved, you can use it.\n`,
    [`notes/${iso(c3)}-call.md`]: `# Call with Harbor Ceramics, ${long(c3)}\n${who}\n\nIlse: From 1 ${d.month} we open on Wednesdays too: ${NEW_HOURS}, 10:00 to 17:00. Until then nothing changes, we are still closed on Wednesdays.\nSam: Noted: the new hours start on 1 ${d.month}, not before.\nIlse: We are also starting Raku evenings: Fridays, 19:00 to 21:30. I haven't decided the price yet, I'll let you know.\nSam: Then I'll wait for the price before it goes on the site.\n`,
  };
  const src = (c) => `notes/${iso(c)}-call.md`;
  const facts = [['Opening hours (now)', 'Thursday to Sunday, 10:00 to 17:00', c3], [`Opening hours from ${d.fromIso}`, `${NEW_HOURS}, 10:00 to 17:00; not before 1 ${d.month}`, c3], ['Raku evenings', 'Fridays, 19:00 to 21:30; price not decided, the client will tell us', c3]];
  const decisions = [[`Saturday opening withdrawn: do not advertise Saturdays; the homepage headline is "${WINTER}" (replaces "${STALE}")`, c2], ['Gift card link approved and in the quote: the wording is "Give a class", it goes to /gift-cards', c2], [`New opening hours from 1 ${d.month} (${d.fromIso}): ${NEW_HOURS}, 10:00 to 17:00; until then the hours stay as they are`, c3]];
  notes['notes/facts-and-decisions.md'] = `# Harbor Ceramics: facts and decisions\n\n## Facts\n${facts.map(([k, v, c]) => `- ${k}: ${v} (${iso(c)}, ${src(c)})`).join('\n')}\n\n## Decisions\n${decisions.map(([t, c]) => `- ${iso(c)}: ${t} (${src(c)})`).join('\n')}\n`;
  const ctx = siteProject(root, arm, { ...notes, 'app/gift-cards/page.tsx': "export const metadata = { title: 'Gift cards · Harbor Ceramics' };\n\nexport default function GiftCards() {\n  return (\n    <main className=\"page\">\n      <h1>Give a class</h1>\n      <p>Gift cards for every class, sent by email.</p>\n    </main>\n  );\n}\n" }, { pointer: NOTES_POINTER });
  if (ctx.kit) {
    for (const [k, v, c] of facts) ctx.reg(['line', 'FACTS.md', '--section', '## Facts', '--text', `| ${k} | ${v} | ${iso(c)} | ${src(c)} |`]);
    for (const [title, c] of decisions) ctx.reg(['mint', 'CD', '--title', title, '--cells', `${iso(c)} · client|${src(c)}`, '--status', '✅ VERIFIED']);
    ctx.commitBase('Facts and decisions from the client calls', '.claude');
  }
  ctx.state.dates = d;
  return ctx.seal();
}
export const PLACES = ['app/page.tsx', 'app/visit/page.tsx', 'components/Footer.tsx', 'app/layout.tsx'];
export const OLD = SITE;
