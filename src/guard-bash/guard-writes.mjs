// guard-bash source: Writes onto guard files, configured command texts and production patterns. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import path from 'node:path';
import { parseShell } from './parse-shell.mjs';
import { SHELLS } from './normalize.mjs';
import { PS_NET_WRITE } from './powershell.mjs';
import { flatten } from './flatten.mjs';
import { effectiveDir, parseGit, scanOpts } from './git.mjs';
import { INLINE_FLAG, INTERP } from './production-verdict.mjs';
import { GIT_READS, GUARD_CODE_WRITES, PS_READERS, SHELL_READERS, codePaths, findReachesGuard, guardArg, hasVar, holdsGuards, isGuardAbs, patchTouchesGuard, recursiveFlag, spellings } from './guard-paths.mjs';

// One flattened command: the guard path it writes, or null. k/res: its place in the command line (pipes, taint).
export function guardFileWrite(e, cwd, ctx = { cwd }, k = 0, res = [e], taint = false) {
  ctx = { cwd, ...ctx };
  const dir = e.vdir || cwd || process.cwd();
  for (const r of e.redirs || []) if (/^(>|>>|>\||&>|&>>|\d>|\d>>|<>|>&)$/.test(r.op) && r.target && !/^\d$/.test(r.target)) {
    if (guardArg(r.target, dir, ctx)) return r.target;
    if (taint && hasVar(r.target)) return `${r.target} (a variable that holds a guard path)`;
  }
  let bn = path.basename(String(e.prog || ''));
  if (e.ps) bn = bn.toLowerCase();
  const lang = bn.replace(/[\d.]+$/, '');
  const args = e.args || [];
  const named = () => args.map((a) => guardArg(a, dir, ctx)).find(Boolean) || null;
  // A pipe from a command that names a guard path into a writer (ls .claude/hooks/* | xargs rm).
  const prev = k > 0 ? res[k - 1] : null;
  const fedGuard = e.sep === '|' && prev && (prev.args || []).some((a) => guardArg(a, prev.vdir || cwd, ctx));
  if (bn === 'git' || bn === 'patch') {
    const g = bn === 'git' ? parseGit(args) : null;
    if (bn === 'patch' || (g && (g.sub === 'apply' || g.sub === 'am'))) {
      if (g && g.rest.some((a) => a === '--check' || a === '--stat' || a === '--numstat' || a === '--summary')) return null;
      const p = patchTouchesGuard(e, ctx, dir);
      if (p) return p.hit || p.why;
      return null;
    }
    if (g && g.sub === 'clean') {
      const { flags, pos } = scanOpts(g.rest, {});
      if (flags.includes('-n') || flags.includes('--dry-run') || !(flags.includes('-d') || flags.includes('-x') || flags.includes('-X'))) return null;
      const scope = pos.length ? pos : ['.'];
      const d = effectiveDir(e, g, ctx);
      const hit = scope.find((p) => guardArg(p, d, ctx) || spellings(p, d, ctx).some((a) => holdsGuards(a, ctx)));
      return hit ? `${hit} (git clean removes untracked or ignored files, the guards among them)` : null;
    }
    if (g && GIT_READS.has(g.sub)) return null;
    if (g) { const d = effectiveDir(e, g, ctx); return g.rest.map((a) => guardArg(a, d, ctx)).find(Boolean) || (fedGuard ? `(a guard path piped into git ${g.sub})` : null) || (taint && (e.argw || []).some((w) => w.dyn) ? '(a variable that holds a guard path)' : null); }
  }
  if (bn === 'find') return findReachesGuard(e, ctx, dir);
  if (INTERP.has(lang) || SHELLS.has(lang)) {
    // perl -pi -e '…' file, ruby -pi.bak, perl -0pi: any option that holds "i" edits the named files in place
    if ((lang === 'perl' || lang === 'ruby') && args.some((a) => /^-(?![MmIeErx])[A-Za-z0-9]*i/.test(a))) { const h = named(); if (h) return h; }
    const flags = INLINE_FLAG[lang] || [];
    const ci = args.findIndex((x) => flags.includes(x));
    if (ci >= 0) {
      const code = args[ci + 1] || '';
      if (!GUARD_CODE_WRITES.test(code)) return null;
      return codePaths(code).find((p) => guardArg(p, dir, ctx)) || args.slice(ci + 2).map((a) => guardArg(a, dir, ctx)).find(Boolean) || null;
    }
    const si = args.findIndex((a) => !a.startsWith('-'));
    if (si < 0) return null;
    const script = args[si];
    // Running the kit's own tools or hooks is not a write (node "$CLOCKWORK_TOOLS/registry.mjs" mint A --title "…").
    if (guardArg(script, dir, ctx) || /(^|\/)registry\.mjs$/.test(script)) return null;
    return args.slice(si + 1).map((a) => guardArg(a, dir, ctx)).find(Boolean) || (taint && (e.argw || []).some((w) => w.dyn) ? '(a variable that holds a guard path)' : null);
  }
  const reader = e.ps ? PS_READERS.has(bn) || SHELL_READERS.has(bn) : SHELL_READERS.has(bn);
  if (reader) {
    const files = args.filter((x) => !x.startsWith('-'));
    if (['cp', 'install', 'rsync', 'ditto', 'scp', 'copy-item', 'cpi', 'copy'].includes(bn)) {
      const t = args.findIndex((a) => a === '-t' || a === '--target-directory' || a === '-Destination');
      const dest = t >= 0 ? args[t + 1] : args.find((a) => a.startsWith('--target-directory=')) ? args.find((a) => a.startsWith('--target-directory=')).slice(20) : files[files.length - 1];
      if (files.length >= 2 || t >= 0) { const h = guardArg(dest, dir, ctx); if (h) return h; }
      if (bn === 'rsync' && args.some((a) => a.startsWith('--delete')) && dest && spellings(dest, dir, ctx).some((a) => holdsGuards(a, ctx))) return `${dest} (rsync --delete)`;
      return null;
    }
    if (bn === 'sed' || bn === 'gsed') return args.some((x) => /^-[a-zA-Z]*i/.test(x) || x.startsWith('--in-place')) ? named() : null;
    if (bn === 'awk' || bn === 'gawk') return args.some((x, j) => (x === '-i' && args[j + 1] === 'inplace') || x === '-iinplace' || x === '--include=inplace') ? named() : null;
    if (bn === 'sort') { const o = args.findIndex((a) => a === '-o' || a === '--output'); return o >= 0 ? guardArg(args[o + 1], dir, ctx) : args.map((a) => (a.startsWith('--output=') || /^-o./.test(a) ? guardArg(a, dir, ctx) : null)).find(Boolean) || null; }
    if (bn === 'mkdir') return null;
    if (bn === 'tar' && args.some((a) => /^-?[A-Za-z]*x[A-Za-z]*$/.test(a) || a === '--extract')) { // unpacking where the guards live
      const ci = args.findIndex((a) => a === '-C' || a === '--directory');
      const into = ci >= 0 ? args[ci + 1] : '.';
      return spellings(into, dir, ctx).some((a) => holdsGuards(a, ctx) || isGuardAbs(a)) ? `${into} (tar unpacks over the folder that holds the guard files)` : null;
    }
    return null;
  }
  // Every other program: a write when it names a guard path, deletes a folder that holds the guards, takes a guard path
  // from a pipe, or takes a variable when the command line put a guard path in one.
  const hit = named();
  if (hit) return hit;
  if (['rm', 'rmdir', 'trash', 'chmod', 'chown', 'chgrp', 'remove-item', 'ri', 'del', 'erase', 'rd'].includes(bn) && recursiveFlag(args, e.ps)) {
    const d = args.filter((a) => !a.startsWith('-')).find((a) => spellings(a, dir, ctx).some((x) => holdsGuards(x, ctx)));
    if (d) return `${d} (a folder that holds the guard files)`;
  }
  if (fedGuard) return `(a guard path piped into ${bn})`;
  if (taint && (e.argw || []).some((w) => w.dyn)) return '(a variable that holds a guard path)';
  return null;
}
// A guard path put into a variable or loop list somewhere in this command line (f=.claude/hooks/x; for f in .claude/*).
export function guardTaint(res, state, ctx) {
  const vals = [...state.values];
  for (const e of res) {
    if (['for', 'select', 'foreach', 'foreach-object', '%'].includes(e.prog)) vals.push(...e.args);
    if (['export', 'local', 'declare', 'typeset', 'readonly', 'set-variable', 'set', 'sv'].includes(e.prog)) vals.push(...e.args.map((a) => a.slice(a.indexOf('=') + 1)));
    for (const a of e.assigns || []) vals.push(a.slice(a.indexOf('=') + 1));
  }
  return vals.some((v) => guardArg(v, ctx.cwd, ctx));
}
// PowerShell text that writes through .NET ([IO.File]::WriteAllText(".claude\tools\registry.mjs", …)): the path, or null.
export function psTextGuardWrite(command, ctx) {
  if (!PS_NET_WRITE.test(command) && !GUARD_CODE_WRITES.test(command)) return null;
  return codePaths(command).find((p) => guardArg(p, ctx.cwd, ctx)) || null;
}

// The simple commands inside a configured command line ("cd site && python3 deploy.py" -> ["python3 deploy.py"]).
export function commandTexts(line) {
  const res = [];
  flatten(parseShell(String(line || '')), { cwd: process.cwd() }, res, { vdir: null }, 0);
  return res.filter((e) => e.prog !== 'cd' && e.prog !== 'pushd').map((e) => cmdText(e, e.prog === 'git' ? parseGit(e.args) : null));
}

export function cmdText(e, g) {
  const clip = (a) => (/\s/.test(a) ? '"…"' : a);
  if (g) return ['git', g.sub, ...g.rest.map(clip)].filter((x) => x != null).join(' ');
  return [e.prog, ...e.args.map(clip)].join(' ');
}

export function compilePatterns(list, warnings, key = 'productionPatterns') {
  const out = [];
  for (const p of list) {
    try { out.push(new RegExp('^(?:' + p + ')')); } catch {
      warnings.push(`${key} entry is not a valid regex and was matched as plain text: ${p}`);
      out.push(new RegExp('^' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
  }
  return out;
}

