// registry source: Pieces the subcommands share: IDs, statuses and row edits. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import path from 'node:path';
import { MARKERS, refuse, say } from './defs.mjs';
import { cellText, chars, git, keyOf, today } from './helpers.mjs';
import { cellsOf } from './parse.mjs';

// ---------- shared pieces ----------
export function normStatus(s) {
  const v = String(s).replace(/️/g, '').trim();
  const m = MARKERS.find((k) => v === k || v.startsWith(k + ' '));
  if (!m) refuse(`status must open with one of: ${MARKERS.join(' · ')}`);
  if (m === '🚀 LIVE-UNVERIFIED' && v.slice(m.length).replace(/[\s—–:·-]/g, '').length < 3) refuse('🚀 LIVE-UNVERIFIED needs the user\'s reason after the marker');
  return cellText(v);
}
export function parseId(id) { const m = /^([A-Z]+)-(\d+)$/.exec(id || ''); if (!m) refuse(`not an ID: "${id ?? ''}" (expected like T-12)`); return { prefix: m[1], num: Number(m[2]), key: keyOf(m[1], m[2]) }; }
export function fileFor(ctx, prefix, override) {
  const f = override || ctx.cfg.idPrefixes[prefix];
  if (!f) refuse(`unknown prefix ${prefix}; clockwork.json idPrefixes has: ${Object.keys(ctx.cfg.idPrefixes).join(', ')}`);
  return f;
}
export function bumpLastUpdated(lines, headerEnd) {
  for (let i = 0; i < headerEnd; i++) {
    if (/\*\*Last updated:\*\*\s*\d{4}-\d{2}-\d{2}/.test(lines[i])) { lines[i] = lines[i].replace(/(\*\*Last updated:\*\*\s*)\d{4}-\d{2}-\d{2}/, `$1${today()}`); return; }
  }
}
// `hint` (status and append): what to run instead, worked out by editStatus from what compact would leave.
export function budgetCheck(ctx, id, before, after, hint = '') {
  const b = ctx.cfg.rowBudget, n = chars(after);
  if (n <= b) return;
  if (before !== null && chars(before) > b) { say(`WARN: ${id} row is ${n} chars (rowBudget ${b}); ${hint || `move detail to reports/${id}-<slug>.md and link it`}`); return; }
  refuse(`${id} row would be ${n} chars (rowBudget ${b}); ${hint || `put the detail in reports/${id}-<slug>.md and link it`}`);
}

export function branchCheck(ctx, prefix, num, id, claim) {
  const site = path.resolve(ctx.root, ctx.cfg.siteDir || '.');
  let refs, wts;
  try {
    git(site, ['rev-parse', '--is-inside-work-tree']);
    refs = git(site, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']).split('\n');
    wts = git(site, ['worktree', 'list', '--porcelain']).split('\n');
  } catch { say(`NOTICE: git not available in ${site}; branch/worktree name check skipped`); return; }
  const names = new Set();
  for (const r of refs) { const m = /^refs\/(?:heads|remotes\/[^/]+)\/(.+)$/.exec(r); if (m) names.add(m[1]); }
  for (const l of wts) { if (l.startsWith('worktree ')) names.add(path.basename(l.slice(9))); if (l.startsWith('branch refs/heads/')) names.add(l.slice(18)); }
  // `claude -w <name>` makes branch worktree-<name> under .claude/worktrees/<name> (docs: code.claude.com/docs/en/worktrees)
  const re = new RegExp(`^(?:worktree-)?${prefix.toLowerCase()}0*${num}-`, 'i');
  const hits = [...names].filter((n) => re.test(n) && n !== claim && n !== `worktree-${claim}`);
  if (hits.length) refuse(`${id}: branch/worktree ${hits.join(', ')} already exists with no row. Its owner registers it, or re-run with --claim-branch <that name> to write its row`);
}

export function insertRow(reg, sectionName, cells, id) {
  const { lines, sections } = reg.p;
  const sec = sections.find((s) => s.heading === sectionName.trim());
  if (!sec) refuse(`section "${sectionName}" not found in ${reg.name}; it has: ${sections.map((s) => s.heading).join(' / ') || 'no ## sections'}. Pass --section`);
  let tStart = -1, tEnd = -1;
  for (let i = sec.start + 1; i < sec.end; i++) {
    if (lines[i].startsWith('|')) { if (i === 0 || !lines[i - 1].startsWith('|')) tStart = i; tEnd = i; }
  }
  let at, out;
  if (tStart >= 0) {
    const width = cellsOf(lines[tStart]).length;
    if (cells.length > width) refuse(`${id} row has ${cells.length} cells but the table in "${sectionName}" has ${width}; fewer --cells`);
    while (cells.length < width) cells.splice(cells.length - 1, 0, '');
    at = tEnd + 1; out = [`| ${cells.join(' | ')} |`];
  } else {
    const head = ['ID', 'Title', ...cells.slice(2, -1).map((_, i) => `Detail ${i + 1}`), 'Status'];
    at = sec.end; while (at > sec.start + 1 && lines[at - 1].trim() === '') at--;
    out = ['', `| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, `| ${cells.join(' | ')} |`];
    if (at < lines.length) out.push('');
  }
  lines.splice(at, 0, ...out);
}

