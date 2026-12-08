// guard-bash source: Git checks: pushes, shared checkouts, discarded work, pure commands and the overnight stop. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build-guard.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { HOOKED_SUBS, MAIN_BRANCHES, NIGHT_BRANCHES } from './context.mjs';
import { base } from './normalize.mjs';
import { WRITE_REDIR } from './flatten.mjs';
import { EXCLUDE_ONLY, R, SWEEP, effectiveDir, git, isLong, isNoVerify, mainCheckoutWithPeers, parseGit, realp, scanOpts } from './git.mjs';
import { S, night } from './production-helpers.mjs';
import { INTERP } from './production-verdict.mjs';
import { cmdText } from './guard-writes.mjs';
import { resolveRoot } from './config.mjs';

// The production branches for a push to `remote` (A-10): main, master, the branch <remote>/HEAD points at (origin's
// when the remote is a URL), and clockwork.json productionBranches. Lazy: git is asked only for a push.
export function prodBranchSet(dir, ctx, remote) {
  const s = new Set(MAIN_BRANCHES);
  for (const b of ctx.productionBranches ? ctx.productionBranches() : []) s.add(b);
  const r = remote && /^[\w.-]+$/.test(remote) ? remote : 'origin';
  const head = git(dir, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${r}/HEAD`]);
  if (head) s.add(head.slice(r.length + 1));
  return s;
}
const TAG_REF = /^(refs\/tags\/.+|v\d[\w.+-]*|\d+\.\d+[\w.+-]*)$/;
const HEROKU_URL = /(^|[@/.])heroku\.com[:/]/i;
// What a push changes. certain: a production branch, a deploy remote, --all/--mirror (by day: ask; overnight: deny).
// nightOnly: a branch hosts commonly deploy from (production, prod, release, live, gh-pages) or a tag push.
export function pushInfo(g, dir, ctx) {
  const { flags, pos } = scanOpts(g.rest, { shortArg: 'o', longArg: new Set(['--push-option', '--repo', '--receive-pack', '--exec']) });
  const force = flags.some((f) => f === '-f' || f === '--force' || f.startsWith('--force-with-lease') || f === '--force-if-includes');
  const mirror = flags.includes('--mirror');
  const all = flags.includes('--all') || flags.includes('--branches');
  const del = flags.includes('-d') || flags.includes('--delete');
  const remote = pos[0];
  const refspecs = pos.slice(1);
  let curBranch; // lazy
  const current = () => { if (curBranch === undefined) curBranch = git(dir, ['branch', '--show-current']) || ''; return curBranch; };
  let branches; const prodSet = () => { if (!branches) branches = prodBranchSet(dir, ctx, remote); return branches; };
  let targetsMain = false; let rewritesMain = false; let why = ''; let night = '';
  const deployRemote = remote && (ctx.deployRemotes ? ctx.deployRemotes() : []).includes(remote);
  if (deployRemote) { targetsMain = true; why = `${remote} is a deploy remote in clockwork.json deployRemotes`; }
  else if (remote && NIGHT_BRANCHES.has(remote)) night = `a remote named ${remote} is usually a deploy target (add it to clockwork.json deployRemotes to have it asked about by day)`;
  if (mirror) { targetsMain = true; rewritesMain = true; why = why || 'git push --mirror overwrites every branch'; }
  if (all) { targetsMain = true; if (force) rewritesMain = true; why = why || 'git push --all pushes the production branch too'; }
  const dsts = [];
  if (!refspecs.length && !all && !mirror && current()) dsts.push({ dst: current(), force, plus: false, deletion: false, implicit: true });
  for (const r of refspecs) {
    const plus = r.startsWith('+');
    const r2 = plus ? r.slice(1) : r;
    const colon = r2.indexOf(':');
    let dst = colon < 0 ? r2 : r2.slice(colon + 1);
    const deletion = colon === 0 || (del && colon < 0);
    dst = dst.replace(/^refs\/heads\//, '');
    if (dst === 'HEAD') dst = current();
    dsts.push({ dst, force, plus, deletion });
  }
  let heroku; const isHeroku = () => { if (heroku === undefined) heroku = !!remote && /^[\w.-]+$/.test(remote) && HEROKU_URL.test(git(dir, ['remote', 'get-url', remote]) || '') || HEROKU_URL.test(remote || ''); return heroku; };
  for (const d of dsts) {
    if (TAG_REF.test(d.dst) && !d.implicit) { night = night || `${d.dst} is a tag: a tag push can start a release pipeline`; continue; }
    const hits = prodSet().has(d.dst) || d.dst.includes('*') || (MAIN_BRANCHES.has(d.dst) && isHeroku());
    if (hits) {
      targetsMain = true;
      why = why || (isHeroku() && MAIN_BRANCHES.has(d.dst) ? `a push of ${d.dst} to Heroku deploys the app` : `${d.dst} is a production branch`);
      if (d.force || d.plus || d.deletion) rewritesMain = true;
    } else if (NIGHT_BRANCHES.has(d.dst)) night = night || `${d.dst} is a branch hosts commonly deploy from`;
  }
  if (flags.includes('--tags') || flags.includes('--follow-tags')) night = night || 'a tag push can start a release pipeline';
  if (flags.includes('-n') || flags.includes('--dry-run')) return { force, targetsMain: false, rewritesMain: false, why: '', night: '' }; // a dry run changes nothing
  return { force, targetsMain, rewritesMain, why, night };
}

function checkGit(e, g, ctx) {
  const found = [];
  const sub = g.sub;
  if (!sub) return found;
  const hooksBypass = (HOOKED_SUBS.has(sub)) && (
    g.cfgs.some((c) => /^core\.hookspath\s*=/i.test(c))
    || e.assigns.some((a) => /^HUSKY=0$/.test(a) || /^GIT_CONFIG_(KEY|VALUE)_\d+=.*core\.hookspath/i.test(a)));
  if (hooksBypass) found.push({ deny: R.noVerify });
  if (sub === 'config') { // pointing core.hooksPath elsewhere switches every hook off for the repository
    const { flags, pos } = scanOpts(g.rest, {});
    const writes = pos.length >= 2 || flags.some((f) => /^--(unset|unset-all|replace-all|add)$/.test(f));
    if (writes && pos.some((x) => /^core\.hookspath$/i.test(x))) found.push({ deny: R.noVerify });
  }
  if (sub === 'add') {
    const { flags, pos } = scanOpts(g.rest, { longArg: new Set(['--pathspec-from-file', '--chmod']) });
    const all = flags.includes('-A') || flags.some((f) => isLong(f, '--all', 4));
    const upd = flags.includes('-u') || flags.some((f) => isLong(f, '--update', 4));
    const sweepPath = pos.some((p) => SWEEP.test(p));
    const scoped = pos.length > 0 && !pos.every((p) => EXCLUDE_ONLY.test(p));
    if (sweepPath) found.push({ deny: R.addSweep(pos.find((p) => SWEEP.test(p))) });
    else if ((all || upd) && !scoped) found.push({ deny: R.addSweep(flags.find((f) => f === '-A' || f === '-u' || f.startsWith('--')) || '-A') });
  } else if (sub === 'commit') {
    const { flags } = scanOpts(g.rest, {
      shortArg: 'mFCct', shortOptional: 'uS',
      longArg: new Set(['--message', '--file', '--reuse-message', '--reedit-message', '--template', '--author', '--date', '--cleanup', '--fixup', '--squash', '--trailer', '--pathspec-from-file']),
    });
    if (flags.includes('-a') || flags.some((f) => isLong(f, '--all', 4))) found.push({ deny: R.commitAll });
    if (flags.includes('-n') || flags.some(isNoVerify)) found.push({ deny: R.noVerify });
  } else if (HOOKED_SUBS.has(sub)) {
    // push/merge/rebase/am/cherry-pick/revert: --no-verify anywhere in the option list
    const { flags } = scanOpts(g.rest, { shortArg: 'o', longArg: new Set(['--push-option', '--repo', '--receive-pack', '--exec', '--message', '--strategy', '--strategy-option']) });
    if (flags.some(isNoVerify) && !found.some((f) => f.deny === R.noVerify)) found.push({ deny: R.noVerify });
  }
  if (sub === 'stash') {
    const first = g.rest.find((w) => !w.startsWith('-'));
    if (!(first === 'list' || first === 'show')) found.push({ deny: R.stash });
  }
  if (sub === 'push') {
    const p = e.push || pushInfo(g, effectiveDir(e, g, ctx), ctx);
    if (p.rewritesMain) found.push({ deny: R.forceMain });
  }
  if (sub === 'checkout' || sub === 'switch') {
    const info = mainCheckoutWithPeers(effectiveDir(e, g, ctx));
    if (info) found.push(ctx.overnight ? { deny: R.checkout(info.others) } : { ask: R.checkout(info.others) });
  }
  let discarded = false;
  if (discardsWork(g, effectiveDir(e, g, ctx))) {
    const info = mainCheckoutWithPeers(effectiveDir(e, g, ctx));
    if (info) { discarded = true; const why = R.discard(cmdText(e, g), info.others); found.push(ctx.overnight ? { deny: why } : { ask: why }); }
  }
  // Hard rule 3 also covers git: restoring a registry from a commit wipes the rows every session minted since, with or
  // without other worktrees (PM and intake sessions share the main checkout).
  const reg = !discarded && restoresRegistry(g, effectiveDir(e, g, ctx), ctx.registryDir ? ctx.registryDir() : '.claude', ctx.regNames ? ctx.regNames() : undefined);
  if (reg) found.push(ctx.overnight ? { deny: R.registry(reg) } : { ask: R.registry(reg) });
  return found;
}

// Commands that throw away uncommitted work of everyone sharing a checkout. `git restore <exact file>` (your own file)
// and `git restore --staged` (only unstages) are not; a restore of `.`/`*`/`:/`, of any folder (checked on disk, with
// or without a trailing slash), or of a registry or PM file (every session's minted rows live there) is.
export const REGISTRY_FILE = /^(TASKS|CLIENT|CLIENT-REQUESTS|FACTS|MEETING-LOG|OPEN-ASKS|APPROVAL-QUEUE|DOC-MAP|ROUTING)(-ARCHIVE)?\.md$/;
function sharedPath(p, dir) {
  if (SWEEP.test(p) || p.endsWith('/') || /[*?[]/.test(p)) return true;
  const abs = path.resolve(dir || process.cwd(), p.replace(/^:\(top\)|^:\//, ''));
  if (REGISTRY_FILE.test(path.basename(abs)) || /(^|\/)PM(\/|$)/.test(p)) return true;
  try { return fs.statSync(abs).isDirectory(); } catch { return false; }
}
// `git restore [-W] <paths>`, `git checkout [<tree>] -- <paths>` or `git checkout <path>` run in the MAIN checkout:
// the pathspec that overwrites a committed registry file (a registry, its folder, `.`), or null. A worktree's own
// copy is not the live one (the tools write main), and a gitignored registry (D13) is not touched by git.
function restoresRegistry(g, dir, regDirName, extra = new Set()) {
  let paths;
  if (g.sub === 'restore') {
    const { flags, pos } = scanOpts(g.rest, { shortArg: 's', longArg: new Set(['--source', '--pathspec-from-file']) });
    if ((flags.includes('-S') || flags.includes('--staged')) && !(flags.includes('-W') || flags.includes('--worktree'))) return null;
    paths = pos;
  } else if (g.sub === 'checkout') {
    const dd = g.rest.indexOf('--');
    paths = dd >= 0 ? g.rest.slice(dd + 1) : g.rest.filter((w) => !w.startsWith('-'));
  } else return null;
  paths = paths.filter((p) => p && !/[$`]/.test(p));
  if (!paths.length) return null;
  const info = git(dir, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']);
  if (!info || info.split('\n')[0] !== info.split('\n')[1]) return null; // not a repository, or a linked worktree
  const regName = path.basename(String(regDirName || '.claude').replace(/\/+$/, '')) || '.claude';
  for (const p of paths) {
    const files = (git(dir, ['ls-files', '--', p]) || '').split('\n').filter(Boolean);
    if (files.some((f) => (REGISTRY_FILE.test(path.posix.basename(f)) || extra.has(path.posix.basename(f))) && [regName, '.claude'].includes(path.posix.basename(path.posix.dirname(f))))) return p;
  }
  return null;
}
function discardsWork(g, dir) {
  const { flags, pos } = scanOpts(g.rest, { shortArg: 's', longArg: new Set(['--source', '--pathspec-from-file']) });
  if (g.sub === 'reset') return flags.includes('--hard') || flags.includes('--merge') || flags.includes('--keep');
  if (g.sub === 'clean') return (flags.includes('-f') || flags.includes('--force')) && !flags.includes('-n') && !flags.includes('--dry-run');
  if (g.sub === 'restore') {
    const staged = flags.includes('-S') || flags.includes('--staged'), worktree = flags.includes('-W') || flags.includes('--worktree');
    return (!staged || worktree) && pos.some((p) => sharedPath(p, dir));
  }
  return false;
}

// Commands that only print or read: when one of them is all that runs before a deploy/merge, a ";" costs nothing.
const PURE_PROGS = new Set(['echo', 'printf', 'true', ':', 'pwd', 'date', 'ls', 'cat', 'head', 'tail', 'wc', 'test', '[', '[[', 'export', 'unset', 'set',
  'for', 'while', 'until', 'case', 'select', 'in']);
const PURE_GIT = new Set(['log', 'status', 'diff', 'show', 'rev-parse', 'rev-list', 'ls-files', 'ls-remote', 'merge-base', 'cat-file', 'describe', 'shortlog', 'blame', 'grep', 'diff-tree', 'show-ref']);
export function isPure(e) {
  if (PURE_PROGS.has(e.prog)) return true;
  if (e.prog !== 'git') return false;
  const g = parseGit(e.args);
  return PURE_GIT.has(g.sub) || (g.sub === 'worktree' && g.rest[0] === 'list') || (g.sub === 'stash' && g.rest[0] === 'list');
}
export const isErrexit = (e) => e.prog === 'set' && (e.args.some((a) => /^-[A-Za-z]*e[A-Za-z]*$/.test(a)) || e.args.some((a, k) => a === '-o' && e.args[k + 1] === 'errexit'));

// After the overnight stop time (Fix 10b, cross-check C-10): only what saves work and writes the handover still runs.
const AFTER_STOP_PROGS = new Set(['date', 'echo', 'printf', 'true', ':', 'pwd', 'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'test', '[', '[[', 'cd', 'pushd', 'popd', 'sleep',
  'export', 'set', 'unset', 'stat', 'diff', 'jq', 'sort', 'uniq', 'cut', 'tr', 'basename', 'dirname', 'realpath', 'readlink', 'which', 'type', 'mkdir']);
const AFTER_STOP_GIT = new Set([...PURE_GIT_LIST(), 'add', 'commit', 'fetch', 'branch', 'worktree', 'stash']);
// Writes after the stop: only to the handover (HANDOVER-*.md), the ledger and the null device (verify-g4 N13).
const AFTER_STOP_FILE = /(^|[\\/])(HANDOVER[^\\/]*\.md|[^\\/]*LEDGER[^\\/]*\.md)$|^\/dev\/(null|stdout|stderr)$|^&?\d$/i;
export function afterStopOK(e, g, ctx = {}) {
  if ((e.redirs || []).some((r) => WRITE_REDIR.test(r.op) && !AFTER_STOP_FILE.test(r.target || ''))) return false;
  if (AFTER_STOP_PROGS.has(e.prog)) return true;
  if (g) return AFTER_STOP_GIT.has(g.sub) && !(g.sub === 'stash' && g.rest[0] !== 'list') && !(g.sub === 'worktree' && g.rest[0] !== 'list') && !(g.sub === 'branch' && g.rest.some((x) => !x.startsWith('-')));
  if (INTERP.has(e.prog.replace(/[\d.]+$/, ''))) {
    const script = e.args.find((a) => !a.startsWith('-')) || '';
    if (!/(^|[\\/])(registry\.mjs|clockwork-doctor\.mjs)$/.test(script)) return false;
    // the kit's own copy only: $CLOCKWORK_TOOLS/…, or a path that resolves into the project's .claude/tools or hooks
    if (/^\$\{?CLOCKWORK_TOOLS\}?[\\/]/.test(script)) return true;
    if (/[$`]/.test(script)) return false;
    const root = ctx.projectDir || ctx.cwd || process.cwd();
    const abs = realp(path.resolve(e.vdir || ctx.cwd || process.cwd(), script));
    return [path.join(root, '.claude', 'tools'), path.join(root, '.claude', 'hooks'), path.join(resolveRoot(root) || root, '.claude', 'tools'), path.join(resolveRoot(root) || root, '.claude', 'hooks')].some((d) => path.dirname(abs) === realp(d));
  }
  return false;
}

