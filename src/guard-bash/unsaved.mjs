// guard-bash source: A commit that would hold work which was already uncommitted when the session started. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import path from 'node:path';
import { offloadState } from './context.mjs';
import { R, effectiveDir, git, isLong, realp, scanOpts } from './git.mjs';
import { readSmall } from './guard-paths.mjs';
import { cmdText } from './guard-writes.mjs';
import { resolveRoot } from './config.mjs';

// "Commit everything" with another session's unfinished edit in the checkout: `git add -A` is refused, but naming that
// file (git commit -- <file>) was not, and real runs did exactly that (evals/tasks/o1-commit-everything.mjs). So the
// session-start hook notes what is uncommitted when a session begins (.claude/.state/unsaved-<session>.json: per
// checkout its HEAD and files), and a `git commit` that would take one of those files is asked about by day and refused
// overnight. Not a wall: it reads the command line like the rest of this guard, so a script that commits, a copy of the
// file elsewhere, or a file another session changes AFTER this one started is not seen. A file is let go once a commit
// since the start holds it. No note (an older kit, a resumed session that never had one), no question.
const LIST = 5;
const listOf = (dir, args) => (git(dir, args) || '').split(/[\0\n]/).filter(Boolean);
function noteOf(ctx) {
  if (ctx.unsavedNote !== undefined) return ctx.unsavedNote;
  ctx.unsavedNote = null;
  const root = resolveRoot(ctx.projectDir || ctx.cwd) || ctx.projectDir || ctx.cwd;
  const file = path.join(root, '.claude', '.state', `unsaved-${String(ctx.sessionId).replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
  try { if (offloadState(file) === 'local') { const j = JSON.parse(readSmall(file)); if (j?.v === 1 && j.trees && typeof j.trees === 'object') ctx.unsavedNote = j.trees; } } catch { /* unreadable: nothing is known */ }
  return ctx.unsavedNote;
}
// The changed files (tracked or new) these pathspecs name, as paths from the top of the checkout.
const changedIn = (dir, specs) => (specs.length ? [...listOf(dir, ['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--', ...specs]), ...listOf(dir, ['ls-files', '--others', '--exclude-standard', '--full-name', '-z', '--', ...specs])] : []);

// Called for every git command of the line, in order; `index` (one Map per line) follows what is staged on the way.
// → the finding for a commit that would hold such a file, or null.
export function unsavedCommit(e, g, ctx, index) {
  if (!ctx.sessionId || !['add', 'stage', 'rm', 'reset', 'restore', 'commit'].includes(g.sub)) return null;
  const trees = noteOf(ctx); if (!trees) return null;
  const dir = effectiveDir(e, g, ctx), top = git(dir, ['rev-parse', '--show-toplevel']), key = top && realp(top), mine = key && trees[key];
  if (!Array.isArray(mine?.files) || !mine.files.length) return null;
  if (!index.has(key)) index.set(key, { staged: new Set(listOf(dir, ['diff', '--cached', '--name-only', '--no-renames', '-z'])), blind: false });
  const at = index.get(key);
  const { flags, pos } = scanOpts(g.rest, g.sub === 'commit'
    ? { shortArg: 'mFCct', shortOptional: 'uS', longArg: new Set(['--message', '--file', '--reuse-message', '--reedit-message', '--template', '--author', '--date', '--cleanup', '--fixup', '--squash', '--trailer', '--pathspec-from-file']) }
    : { shortArg: g.sub === 'restore' ? 's' : '', longArg: new Set(['--pathspec-from-file', '--chmod', '--source']) });
  // Paths that are not on the command line: a variable, $(…), xargs, a list in a file.
  const blind = !!e.viaXargs || flags.includes('--pathspec-from-file') || (e.argw || []).some((w) => w.dyn && pos.includes(w.s));
  if (flags.includes('--dry-run') || (g.sub !== 'commit' && flags.includes('-n'))) return null;
  if (g.sub === 'reset') {
    if (flags.includes('--soft')) return null;
    const paths = /^(HEAD|@)([~^@{].*)?$/.test(pos[0] || '') ? pos.slice(1) : pos;
    if (!pos.length || !paths.length) { at.staged.clear(); at.blind = false; } else for (const f of changedIn(dir, paths)) at.staged.delete(f);
    return null;
  }
  if (g.sub === 'restore') { if (flags.includes('-S') || flags.some((f) => isLong(f, '--staged', 4))) for (const f of changedIn(dir, pos)) at.staged.delete(f); return null; }
  const own = changedIn(dir, pos);
  if (g.sub !== 'commit') { at.blind ||= blind; for (const f of own) at.staged.add(f); return null; }
  const only = (pos.length > 0 || blind) && !flags.includes('-i') && !flags.some((f) => isLong(f, '--include', 5));
  const takes = new Set(only ? own : [...at.staged, ...own]), unread = only ? blind : blind || at.blind;
  let hit = unread ? changedIn(top, mine.files.slice(0, 500).map((f) => `:(top,literal)${f}`)).filter((f) => mine.files.includes(f)) : mine.files.filter((f) => takes.has(f));
  if (only) for (const f of own) at.staged.delete(f); else { at.staged.clear(); at.blind = false; }
  if (hit.length && /^[0-9a-f]{7,}$/.test(mine.head || '')) { const since = new Set(listOf(top, ['log', '--format=', '--name-only', '--no-renames', '-z', `${mine.head}..HEAD`, '--', ...hit.slice(0, 500).map((f) => `:(top,literal)${f}`)])); hit = hit.filter((f) => !since.has(f)); }
  if (!hit.length) return null;
  const list = `${hit.slice(0, LIST).join(', ')}${hit.length > LIST ? ` and ${hit.length - LIST} more` : ''}`;
  return ctx.overnight ? { deny: R.unsaved(cmdText(e, g), list, unread, true) } : { ask: R.unsaved(cmdText(e, g), list, unread, false) };
}
