// registry source: Safety copies of worktree branches that lost their folder. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

// ---------- saved work ----------
// Why: `claude -w <name>` works on branch worktree-<name>, and after `git worktree remove` the same name again
// overwrites that branch "without checking for unmerged commits" (code.claude.com/docs/en/worktrees, "Reuse a worktree
// name", read 2026-12-14). So a worktree-* branch that holds commits not on the default branch gets a second name that
// nothing overwrites: refs/clockwork/saved/<branch>-<sha7>. Local (a plain push or fetch carries no such ref; `git push
// --mirror` would), written once per commit, never moved and never deleted by the kit; no branch and no file is touched.
// What is saved, each only when it holds commits that are on no default-branch ref:
//   1. a worktree-* branch checked out in no worktree (the state a reuse overwrites)
//   2. with `removing` (the text of a `git worktree remove` command the guard is about to let run): the worktree-*
//      branch of every worktree whose folder name stands in that text, or that the command runs in, while the
//      folder is still there
//   3. the tip a worktree-* branch had before git reset it ("branch: Reset to …" in its reflog: what `git worktree
//      add -B`, `git checkout -B` and `git branch -f` write), when the branch no longer holds it: a reuse that already
//      happened. A branch that was deleted and made anew has no such line; then only 1 or 2, run earlier, saved it.
// The default branch: origin/HEAD and the local branch of that name; else main or master; else the main checkout's branch.
// Cost: a fixed handful of git calls however many branches there are (one for-each-ref --no-merged over the branches
// and the copies, the reflogs read as files), plus a few per copy it names. All of it inside one deadline (`deadline`,
// ms): a git that does not answer ends the pass with what it has. Never throws.
// Told (`lines`, at most three): copies made by this call, once; and a copy whose commits are on no branch and not on
// the default branch, neither as they are nor as the same patches (git cherry) nor as one squashed commit. With `tell`
// (session-start) each such copy is named at 3 session starts and then no more; the count, and what was already
// judged against which tip of the default branch, is kept in <git common dir>/clockwork-saved.json. Without `tell` (cleanup.mjs) every one counts, and nothing is counted off.
const SAVED = 'refs/clockwork/saved/', TELL_TIMES = 3, LOG_CAP = 200;
const quoted = (s) => (/^[A-Za-z0-9_.\/@+-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);
export function saveWork(dir, { removing = '', deadline = 4000, tell = false } = {}) {
  const out = { saved: [], lost: [], lines: [] }, end = Date.now() + deadline;
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }; for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']) delete env[k];
  let dead = false;
  const g = (args, input) => {
    const left = end - Date.now();
    if (dead || left < 30) { dead = true; return null; }
    try { return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'], timeout: left, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024, env }).trim(); }
    catch (e) { if (e?.code === 'ETIMEDOUT' || e?.signal) dead = true; return null; }
  };
  const rows = (text) => (text || '').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)]);
  try {
    const wts = (g(['worktree', 'list', '--porcelain']) || '').split(/\n\n+/).filter((b) => b.startsWith('worktree '));
    if (!wts.length) return out;
    const held = new Map();
    for (const b of wts) { const br = /^branch refs\/heads\/(.+)$/m.exec(b); if (br && !/^prunable/m.test(b)) held.set(br[1], /^worktree (.+)$/m.exec(b)[1]); }
    const known = new Map(rows(g(['for-each-ref', '--format=%(refname) %(symref)', 'refs/remotes/origin/HEAD', 'refs/heads/main', 'refs/heads/master', 'refs/remotes/origin/main', 'refs/remotes/origin/master'])));
    const viaOrigin = (known.get('refs/remotes/origin/HEAD') || '').replace(/^refs\/remotes\/origin\//, '');
    const name = viaOrigin || ['main', 'master'].find((b) => known.has(`refs/heads/${b}`)) || (/^branch refs\/heads\/(.+)$/m.exec(wts[0]) || [])[1];
    const all = rows(g(['for-each-ref', '--sort=-committerdate', '--format=%(objectname) %(refname)', 'refs/heads', SAVED, 'refs/remotes/origin']));
    const tipOf = new Map(all.map(([sha, ref]) => [ref, sha]));
    const base = [viaOrigin ? `refs/remotes/origin/${viaOrigin}` : name && known.has(`refs/remotes/origin/${name}`) ? `refs/remotes/origin/${name}` : null, name ? `refs/heads/${name}` : null].filter((r) => r && (tipOf.has(r) || known.has(r)));
    const heads = all.filter(([, ref]) => ref.startsWith('refs/heads/worktree-')).map(([sha, ref]) => ({ sha, name: ref.slice(11) }));
    if (!base.length) {
      if (heads.length) out.lines.push('Saved work: not checked. No default branch was found (no origin/HEAD, no main or master, and the main checkout is on no branch), so commits that are on no default branch cannot be told from merged ones.');
      return out;
    }
    const baseName = base[0].replace(/^refs\/(heads|remotes)\//, '');
    const open = new Set(rows(g(['for-each-ref', '--format=%(objectname) %(refname)', ...base.map((b) => `--no-merged=${b}`), 'refs/heads', SAVED])).map(([, ref]) => ref));
    const have = new Set(all.filter(([, ref]) => ref.startsWith(SAVED)).map(([, ref]) => ref));
    const want = [], here = (() => { try { return fs.realpathSync(dir); } catch { return path.resolve(dir); } })();
    const inFolder = (f) => { const r = path.relative(f, here); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); }; // `git worktree remove .`
    const keep = (branch, sha, why) => { const ref = `${SAVED}${branch}-${sha.slice(0, 7)}`; if (!have.has(ref)) { have.add(ref); want.push({ ref, branch, sha, why }); } };
    for (const h of heads) {
      if (!open.has(`refs/heads/${h.name}`)) continue;
      const folder = held.get(h.name);
      if (!folder) keep(h.name, h.sha, 'no-folder');
      else if (removing && (removing.includes(path.basename(folder)) || inFolder(folder))) keep(h.name, h.sha, 'removing');
    }
    // 3: reflogs, read as files (a git call per branch is what made a project with many branches slow)
    const common = g(['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const olds = [];
    let gitLogs = 0;
    for (const h of heads.slice(0, LOG_CAP)) {
      let log = null;
      try { log = fs.readFileSync(path.join(common || '', 'logs', 'refs', 'heads', h.name), 'utf8').split('\n').filter((l) => /\tbranch: Reset to/.test(l)).map((l) => l.slice(0, l.indexOf(' '))); }
      catch { if (held.has(h.name) && gitLogs++ < 12) { const r = rows(g(['reflog', 'show', '--format=%H %gs', `refs/heads/${h.name}`])); log = r.map(([, what], k) => (what.startsWith('branch: Reset to') ? r[k + 1]?.[0] : null)).filter(Boolean); } }
      for (const old of new Set(log || [])) if (/^[0-9a-f]{40,}$/.test(old) && !/^0+$/.test(old) && old !== h.sha && !have.has(`${SAVED}${h.name}-${old.slice(0, 7)}`)) olds.push({ h, old });
    }
    if (olds.length) {
      const unmerged = new Set((g(['rev-list', '--stdin'], [...new Set(olds.map((o) => o.old))].join('\n') + '\n' + base.map((b) => `^${b}`).join('\n') + '\n') || '').split('\n'));
      for (const { h, old } of olds) if (unmerged.has(old) && g(['rev-list', '--count', '--max-count=1', old, `^${h.sha}`, ...base.map((b) => `^${b}`)]) === '1') keep(h.name, old, 'reused');
    }
    if (want.length) {
      const made = g(['update-ref', '--stdin'], want.map((w) => `create ${w.ref} ${w.sha}\n`).join('')) !== null;
      for (const w of want) if (made || g(['update-ref', w.ref, w.sha, '']) !== null) { out.saved.push(w); tipOf.set(w.ref, w.sha); open.add(w.ref); }
    }
    const count = (sha) => Number(g(['rev-list', '--count', sha, ...base.map((b) => `^${b}`)])) || 0;
    // Copies whose commits are on no branch: one rev-list for all of them.
    const cand = [...out.saved.filter((w) => w.why === 'reused').map((w) => w.ref), ...all.map(([, ref]) => ref).filter((ref) => ref.startsWith(SAVED) && open.has(ref))];
    const stateFile = common && path.join(common, 'clockwork-saved.json');
    let state = { shown: {}, merged: {}, seen: {} }; try { const j = JSON.parse(fs.readFileSync(stateFile, 'utf8')); state = { shown: j.shown || {}, merged: j.merged || {}, seen: j.seen || {} }; } catch { /* none yet */ }
    const before = JSON.stringify(state);
    let lost = [];
    if (cand.length) {
      const loose = new Set((g(['rev-list', '--stdin'], [...new Set(cand.map((r) => tipOf.get(r)))].join('\n') + '\n--not\n--branches\n') || '').split('\n'));
      lost = [...new Set(cand)].filter((ref) => loose.has(tipOf.get(ref)) && !state.merged[ref] && (!tell || (state.shown[ref] || 0) < TELL_TIMES));
    }
    // The same change already on the default branch: every patch (git cherry), or all of them as one squashed commit.
    // Asked again only when the default branch has moved (`seen`); the squash question only for the copy that is named.
    const landed = (sha, full) => {
      const ch = g(['cherry', base[0], sha]);
      if (ch !== null && !/^\+/m.test(ch)) return true;
      if (!full) return false;
      const mb = g(['merge-base', base[0], sha]), diff = mb && g(['diff', mb, sha]), id = diff && (g(['patch-id', '--stable'], diff + '\n') || '').split(' ')[0];
      const log = id && g(['log', '-p', '--no-merges', '--max-count=300', '--format=commit %H', `${mb}..${base[0]}`]);
      return !!log && (g(['patch-id', '--stable'], log + '\n') || '').split('\n').some((l) => l.split(' ')[0] === id);
    };
    const baseTip = tipOf.get(base[0]) || '';
    for (const ref of lost.slice(0, 20)) {
      const sha = tipOf.get(ref), full = !out.lost.length, mark = state.seen[ref] || '';
      if (!(baseTip && mark.slice(1) === baseTip && (!full || mark[0] === 'f'))) {
        if (landed(sha, full)) { if (!dead) state.merged[ref] = true; continue; }
        if (!dead && baseTip) state.seen[ref] = `${full ? 'f' : 'c'}${baseTip}`;
      }
      const branch = ref.slice(SAVED.length, -8);
      out.lost.push({ ref, branch, sha, reused: tipOf.has(`refs/heads/${branch}`) });
    }
    const more = out.lost.length - 1 + Math.max(0, lost.length - 20);
    if (out.lost.length) {
      const l = out.lost[0]; l.n = count(l.sha);
      if (tell) state.shown[l.ref] = (state.shown[l.ref] || 0) + 1;
      const left = TELL_TIMES - (state.shown[l.ref] || 0);
      out.lines.push(`Saved work: ${l.n} commit(s) of ${l.branch} are on no branch any more${l.reused ? ' (the worktree name was used again, and Claude Code overwrites the branch of a reused name)' : ''}. A copy is kept. Bring it back: git branch ${quoted(`restored-${l.branch.replace(/^worktree-/, '')}-${l.sha.slice(0, 7)}`)} ${quoted(l.ref)}   Not needed: git update-ref -d ${quoted(l.ref)}${more > 0 ? `   (${more} more: git for-each-ref ${SAVED})` : ''}${tell ? (left > 0 ? ` Named at ${left} more session start(s), then no longer.` : ' Named here for the last time; the copy stays.') : ''} Use a worktree name once: claude -w t<n>-<word>.`);
    }
    for (const k of ['shown', 'merged', 'seen']) for (const ref of Object.keys(state[k])) if (!tipOf.has(ref)) delete state[k][ref];
    if (stateFile && JSON.stringify(state) !== before) { try { const tmp = `${stateFile}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(state)); fs.renameSync(tmp, stateFile); } catch { /* told again next time */ } }
    const fresh = out.saved.filter((s) => s.why !== 'reused');
    if (fresh.length) out.lines.push(`Safety copy: ${fresh.slice(0, 3).map((s) => `${s.branch} (${s.n = count(s.sha)} commit(s) not on ${baseName}${s.why === 'removing' ? '' : ', checked out in no worktree'}) kept as ${s.ref}`).join('; ')}${fresh.length > 3 ? ` and ${fresh.length - 3} more` : ''}. Starting claude -w with that name again overwrites the branch; the copy stays.`);
    if (heads.length > LOG_CAP) out.lines.push(`Saved work: ${heads.length - LOG_CAP} worktree-* branch(es), the oldest, were not checked for a name used again (the newest ${LOG_CAP} were).`);
  } catch { /* what it has */ }
  return out;
}
