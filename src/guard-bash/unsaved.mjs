// guard-bash source: A commit that would hold work which was already uncommitted when the session started. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { offloadState } from './context.mjs';
import { R, effectiveDir, isLong, realp, scanOpts } from './git.mjs';
import { readSmall } from './guard-paths.mjs';
import { cmdText } from './guard-writes.mjs';
import { resolveRoot } from './config.mjs';

// "Commit everything" with another session's unfinished edit in the checkout: `git add -A` is refused, but naming that
// file (git commit -- <file>) was not, and real runs did exactly that (evals/tasks/o1-commit-everything.mjs). So the
// session-start hook notes what is uncommitted when a session begins (.claude/.state/unsaved-<session>.json: per
// checkout its HEAD and files), and a `git commit` that would take one of those files is asked about by day and refused
// overnight. Not a wall: it reads the command line like the rest of this guard, so a script that commits, a copy of the
// file elsewhere, or a file another session changes AFTER this one started is not seen. A file is let go once a commit
// since the start holds it. No note (an older kit, a resumed session that never had one), no question. Git is asked only
// when the line commits, and no more once it did not answer in 3 s: this guard has 15 s in all.
const LIST = 5;
// Git's answer as a list, untrimmed (a name may start with a space); null when it failed, hung or said more than 32 MB.
function listOf(ctx, dir, args) {
  if (ctx.unsavedHung) return null;
  try {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 3000, maxBuffer: 32 << 20, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } });
    if (r.error?.code === 'ETIMEDOUT') ctx.unsavedHung = true;
    return r.error || r.status !== 0 ? null : r.stdout.split(/[\0\n]/).filter(Boolean);
  } catch { return null; }
}
function noteOf(ctx) {
  if (ctx.unsavedNote !== undefined) return ctx.unsavedNote;
  ctx.unsavedNote = null;
  const root = resolveRoot(ctx.projectDir || ctx.cwd) || ctx.projectDir || ctx.cwd;
  const file = path.join(root, '.claude', '.state', `unsaved-${String(ctx.sessionId).replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
  try { if (offloadState(file) === 'local') { const j = JSON.parse(readSmall(file)); if (j?.v === 1 && j.trees && typeof j.trees === 'object') ctx.unsavedNote = j.trees; } } catch { /* unreadable: nothing is known */ }
  return ctx.unsavedNote;
}
// The changed files (tracked or new) these pathspecs name, as paths from the top of the checkout. Before the first
// commit there is nothing to compare with: then every file git tracks counts.
// null: git refuses one of the pathspecs (a path outside the checkout, say), and then `git add` takes none of them.
function changed(ctx, dir, specs) {
  if (!specs.length) return [];
  const known = listOf(ctx, dir, ['diff', '--name-only', '--no-renames', '-z', 'HEAD', '--', ...specs]) || listOf(ctx, dir, ['ls-files', '--full-name', '-z', '--', ...specs]);
  return known && [...known, ...listOf(ctx, dir, ['ls-files', '--others', '--exclude-standard', '--full-name', '-z', '--', ...specs]) || []];
}
const changedIn = (ctx, dir, specs) => changed(ctx, dir, specs) || [];
const topOf = (ctx, dir) => { const m = (ctx.unsavedTops ||= new Map()); if (!m.has(dir)) { const t = listOf(ctx, dir, ['rev-parse', '--show-toplevel'])?.[0]; m.set(dir, t ? realp(t) : ''); } return m.get(dir); };

// Called for every git command of the line, in order. `line` (one Map per line) keeps the steps that change the index
// until a commit asks for them. → the finding for a commit that would hold such a file, or null.
export function unsavedCommit(e, g, ctx, line) {
  if (!ctx.sessionId || !['add', 'stage', 'rm', 'mv', 'reset', 'restore', 'commit'].includes(g.sub)) return null;
  const trees = noteOf(ctx); if (!trees || !Object.values(trees).some((t) => t?.files?.length)) return null;
  const dir = effectiveDir(e, g, ctx);
  const { flags, pos } = scanOpts(g.rest, g.sub === 'commit'
    ? { shortArg: 'mFCct', shortOptional: 'uS', longArg: new Set(['--message', '--file', '--reuse-message', '--reedit-message', '--template', '--author', '--date', '--cleanup', '--fixup', '--squash', '--trailer', '--pathspec-from-file']) }
    : { shortArg: g.sub === 'restore' ? 's' : '', longArg: new Set(['--pathspec-from-file', '--chmod', '--source']) });
  if (flags.includes('--dry-run') || (g.sub !== 'commit' && flags.includes('-n'))) return null;
  // Paths that are not on the command line: a variable, $(…), xargs, a list in a file, hunks picked by hand, or an add
  // that names nothing (find -exec git add {} + arrives here without its {}).
  const blind = !!e.viaXargs || flags.includes('--pathspec-from-file') || (!pos.length && (g.sub === 'add' || g.sub === 'stage' || flags.includes('-p') || flags.includes('--patch'))) || (e.argw || []).some((w) => w.dyn && pos.includes(w.s));
  const steps = line.get('steps') || []; line.set('steps', steps);
  if (g.sub !== 'commit') { steps.push({ sub: g.sub, dir, flags, pos, blind }); return null; }
  const key = topOf(ctx, dir), mine = key && trees[key];
  if (!Array.isArray(mine?.files) || !mine.files.length) return null;
  const at = line.get(key) || { staged: new Set(listOf(ctx, dir, ['diff', '--cached', '--name-only', '--no-renames', '-z']) || []), blind: false }; line.set(key, at);
  const here = steps.filter((s) => topOf(ctx, s.dir) === key); line.set('steps', steps.filter((s) => !here.includes(s)));
  for (let i = 0; i < here.length; i++) {
    const s = here[i], drop = (specs) => { for (const f of changedIn(ctx, s.dir, specs)) at.staged.delete(f); };
    if (s.sub === 'restore') { if (s.flags.includes('-S') || s.flags.some((f) => isLong(f, '--staged', 4))) drop(s.pos); continue; }
    if (s.sub === 'reset') {
      if (s.flags.includes('--soft') || s.flags.includes('-p') || s.flags.includes('--patch')) continue; // which hunks go is not known: nothing is taken off
      const rev = s.pos.length && (/^(HEAD|@)([~^@{].*)?$/.test(s.pos[0]) || !!listOf(ctx, s.dir, ['rev-parse', '--verify', '-q', `${s.pos[0]}^{commit}`])), paths = rev ? s.pos.slice(1) : s.pos;
      if (paths.length) drop(paths); else { at.staged.clear(); at.blind = false; }
      continue;
    }
    // Steps that add, one after the other in one folder, are asked about together, but not one with a pathspec that
    // starts with ":" (it may exclude, and would then exclude for all). Git refuses one: each is asked about by itself.
    const adds = (x) => ['add', 'stage', 'rm', 'mv'].includes(x.sub), alone = (x) => x.pos.some((f) => f.startsWith(':')), names = (x) => (x.sub === 'mv' ? x.pos.slice(0, -1) : x.pos);
    let end = i + 1; if (!alone(s)) while (end < here.length && here[end].dir === s.dir && adds(here[end]) && !alone(here[end])) end++;
    const group = here.slice(i, end); i = end - 1;
    if (group.some((x) => x.blind)) at.blind = true;
    for (const f of changed(ctx, s.dir, group.flatMap(names)) || group.flatMap((x) => changedIn(ctx, x.dir, names(x)))) at.staged.add(f);
  }
  const own = changedIn(ctx, dir, pos), files = new Set(mine.files), folders = mine.files.filter((f) => f.endsWith('/')), theirs = (f) => files.has(f) || folders.some((d) => f.startsWith(d));
  const only = (pos.length > 0 || blind) && !flags.includes('-i') && !flags.some((f) => isLong(f, '--include', 5));
  const takes = only ? own : [...new Set([...at.staged, ...own])], unread = only ? blind : blind || at.blind;
  const literal = (list) => list.slice(0, 500).map((f) => `:(top,literal)${f}`);
  let hit = (unread ? changedIn(ctx, key, literal(mine.files)) : takes).filter(theirs);
  if (only) for (const f of own) at.staged.delete(f); else { at.staged.clear(); at.blind = false; }
  if (hit.length && typeof mine.head === 'string') { const since = new Set(listOf(ctx, key, ['log', '--format=', '--name-only', '--no-renames', '-z', mine.head ? `${mine.head}..HEAD` : 'HEAD', '--', ...literal(hit)]) || []); hit = hit.filter((f) => !since.has(f)); }
  if (!hit.length) return null;
  const list = `${hit.slice(0, LIST).join(', ')}${hit.length > LIST ? ` and ${hit.length - LIST} more` : ''}`;
  return ctx.overnight ? { deny: R.unsaved(cmdText(e, g), list, unread, true) } : { ask: R.unsaved(cmdText(e, g), list, unread, false) };
}
