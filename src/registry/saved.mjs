// registry source: Safety copies of worktree branches that lost their folder. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import path from 'node:path';
import { git, sha } from './helpers.mjs';

// ---------- saved work ----------
// Why: `claude -w <name>` works on branch worktree-<name>, and after `git worktree remove` the same name again
// overwrites that branch "without checking for unmerged commits" (code.claude.com/docs/en/worktrees, "Reuse a worktree
// name", read 2026-12-14). So a worktree-* branch that holds commits not on the default branch gets a second name that
// nothing overwrites: refs/clockwork/saved/<branch>-<sha7>. Local only (git pushes and fetches no such ref by default),
// written once per commit, never moved and never deleted by the kit; no branch and no file is touched.
// What is saved, each only when it holds commits that are on no default-branch ref:
//   1. a worktree-* branch with no worktree folder (the state a reuse overwrites)
//   2. with `removing` (the text of a `git worktree remove` command the guard is about to let run): the worktree-*
//      branch of every worktree whose folder name stands in that text, while the folder is still there
//   3. the tip a worktree-* branch had before git reset it ("branch: Reset to …" in its reflog: what `git worktree
//      add -B`, `git checkout -B` and `git branch -f` write), when the branch no longer holds it: a reuse that already
//      happened. A branch that was deleted and made anew has no such line; then only 1 or 2, run earlier, saved it.
// Returns { saved: the copies made by this call, lost: every copy whose commits are on no branch and not merged,
// lines: at most two lines for the session-start context and cleanup.mjs }. Never throws; a git that does not answer
// ends the pass with what it has.
const SAVED = 'refs/clockwork/saved/';
export function saveWork(dir, { removing = '' } = {}) {
  const out = { saved: [], lost: [], lines: [] };
  let dead = false;
  const g = (args) => { if (dead) return null; try { return git(dir, args); } catch (e) { if (e?.code === 'ETIMEDOUT' || e?.signal) dead = true; return null; } };
  const rows = (args) => (g(args) || '').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)]);
  const origin = g(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  const name = origin ? origin.replace(/^origin\//, '') : ['main', 'master'].find((b) => g(['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]));
  const base = [origin || (name && g(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`]) ? `origin/${name}` : null), name && g(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`]) ? name : null].filter(Boolean);
  if (!base.length) return out;
  const ahead = (sha, ...not) => Number(g(['rev-list', '--count', sha, '--not', ...base, ...not])) || 0;
  const heads = rows(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads']).map(([sha, ref]) => ({ sha, name: ref.slice('refs/heads/'.length) })).filter((h) => h.name.startsWith('worktree-')).slice(0, 60);
  const held = new Map();
  for (const b of (g(['worktree', 'list', '--porcelain']) || '').split(/\n\n+/)) {
    const wt = /^worktree (.+)$/m.exec(b), br = /^branch refs\/heads\/(.+)$/m.exec(b);
    if (wt && br && !/^prunable/m.test(b)) held.set(br[1], wt[1]);
  }
  const have = new Map(rows(['for-each-ref', '--format=%(objectname) %(refname)', SAVED]).map(([sha, ref]) => [ref, sha]));
  const keep = (branch, sha, n, why) => {
    const ref = `${SAVED}${branch}-${sha.slice(0, 7)}`;
    if (have.has(ref) || g(['update-ref', ref, sha]) === null) return;
    have.set(ref, sha);
    out.saved.push({ ref, branch, sha, n, why });
  };
  for (const h of heads) {
    const folder = held.get(h.name);
    if (!folder || (removing && removing.includes(path.basename(folder)))) { const n = ahead(h.sha); if (n) keep(h.name, h.sha, n, folder ? 'removing' : 'no-folder'); }
    const log = rows(['reflog', 'show', '--format=%H %gs', `refs/heads/${h.name}`]);
    log.forEach(([, what], k) => {
      const old = log[k + 1]?.[0];
      if (!old || !what.startsWith('branch: Reset to')) return;
      const n = ahead(old, h.sha);
      if (n) keep(h.name, old, n, 'reused');
    });
  }
  // Told at session start: a copy whose commits are on no branch any more and not on the default branch.
  const open = rows(['for-each-ref', '--format=%(objectname) %(refname)', ...base.map((b) => `--no-merged=${b}`), SAVED]).slice(0, 20);
  for (const [sha, ref] of open) {
    if (g(['for-each-ref', '--count=1', '--format=%(refname)', `--contains=${sha}`, 'refs/heads'])) continue;
    const branch = ref.slice(SAVED.length, -8);
    out.lost.push({ ref, branch, sha, n: ahead(sha), reused: heads.some((h) => h.name === branch) });
  }
  if (out.lost.length) {
    const l = out.lost[0], more = out.lost.length - 1;
    out.lines.push(`Saved work: ${l.n} commit(s) of ${l.branch} are on no branch any more${l.reused ? ' (the worktree name was used again, and Claude Code overwrites the branch of a reused name)' : ''}. A copy is kept: bring it back with git branch restored-${l.branch.replace(/^worktree-/, '')}-${l.sha.slice(0, 7)} ${l.ref}${more ? ` (${more} more: git for-each-ref ${SAVED})` : ''}. This line stops once the commits are on ${base[0]} or the copy is dropped (git update-ref -d <ref>). Use a worktree name once: claude -w t<n>-<word>.`);
  }
  const fresh = out.saved.filter((s) => s.why !== 'reused');
  if (fresh.length) out.lines.push(`Safety copy: ${fresh.slice(0, 3).map((s) => `${s.branch} (${s.n} commit(s) not on ${base[0]}${s.why === 'removing' ? '' : ', no worktree folder'}) kept as ${s.ref}`).join('; ')}${fresh.length > 3 ? ` and ${fresh.length - 3} more` : ''}. Starting claude -w with that name again overwrites the branch; the copy stays.`);
  return out;
}
