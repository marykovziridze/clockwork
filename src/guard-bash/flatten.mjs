// guard-bash source: Flattening a parsed command line into simple commands, keeping write redirects. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import os from 'node:os';
import path from 'node:path';
import { MAX_DEPTH } from './context.mjs';
import { parseShell } from './parse-shell.mjs';
import { RESERVED, SHELLS, base, findDashC, innerCommand, isolateRun, progName, unwrap } from './normalize.mjs';
import { PS_CD, PS_SHELLS, psFlatten } from './powershell.mjs';
import { R } from './git.mjs';
import { TABLE_PROGS } from './production-table.mjs';
import { INTERP } from './production-verdict.mjs';

// Flattens parsed commands (recursing into bash -c / eval / shell heredocs) into
// entries { prog, args:[string], argw, sep, assigns, vdir }. ctx.powershell: the text came from the PowerShell tool.
// A nested shell (bash -c, eval, cmd /c, iex …) whose output is redirected: the redirect stays on the outer command, so
// it is kept as an entry of its own (":" with the redirects) and checked like any other (verify-g1 N9).
export const WRITE_REDIR = /^(>|>>|>\||&>|&>>|\d>|\d>>|<>)$/;
export function keepRedirs(c, ctx, res, state) {
  const r = (c.redirs || []).filter((x) => WRITE_REDIR.test(x.op));
  if (r.length) res.push({ prog: ':', args: [], argw: [], sep: c.sep, assigns: [], vdir: state.vdir, redirs: r, ps: !!ctx.powershell });
}
// A command the guard cannot read (its program is a variable, or it is nested past MAX_DEPTH): by day nothing changes;
// overnight it is denied, because what cannot be read cannot be cleared (deploy-guard-design.md section 6.3, verify-g1 N8).
const unreadable = (why, c, state) => ({ prog: '', args: [], argw: [], sep: c ? c.sep : null, assigns: [], vdir: state.vdir, redirs: [], unreadable: why });
export function flatten(cmds, ctx, res, state, depth) {
  if (depth > MAX_DEPTH) { res.push(unreadable(`it is nested more than ${MAX_DEPTH} levels deep`, cmds[0], state)); return; }
  for (const c of cmds) {
    // "$HOME/.bun/bin/vercel", "$env:APPDATA/npm/vercel.cmd": a program under a known folder is still that program
    let words = c.words.map((w, i) => (i === 0 && w.dyn && /^(\$\{?(HOME|PWD|CLAUDE_PROJECT_DIR|USERPROFILE)\}?|\$env:\w+|~)[\\/][^$`]*$/.test(w.s) ? { ...w, dyn: false } : w));
    const assigns = c.assigns.slice();
    if (state.values) for (const a of assigns) state.values.push(a.slice(a.indexOf('=') + 1));
    while (words.length && !words[0].quoted && RESERVED.has(words[0].s)) words.shift();
    let ok = true, viaXargs = false, nested = null, iso = null;
    for (let guard = 0; guard < 12 && words.length; guard++) {
      if (words[0].dyn) break;
      const p = base(words[0].s);
      // npx -c '<cmd>', npm exec -c '<cmd>': the text is a command line (docs.npmjs.com/cli/v11/commands/npx)
      if (p === 'npx' || ((p === 'npm' || p === 'pnpm') && words.some((w) => w.s === 'exec'))) {
        const ci = words.findIndex((w) => w.s === '-c' || w.s === '--call');
        if (ci > 0 && words[ci + 1]) { nested = words[ci + 1]; break; }
      }
      if (p === 'xargs') viaXargs = true;
      iso = isolateRun(words, state.vdir || ctx.cwd, INTERP);
      if (iso) break;
      const rest = unwrap(p, words.slice(1), assigns);
      if (rest === undefined) break;
      if (rest === null) { ok = false; break; }
      words = rest;
      while (words.length && !words[0].quoted && RESERVED.has(words[0].s)) words.shift();
    }
    if (nested) { if (nested.dyn) res.push(unreadable(`npx -c runs text held in a variable (${nested.s})`, c, state)); else { keepRedirs(c, ctx, res, state); flatten(parseShell(nested.s, c.sep, depth + 1), ctx, res, state, depth + 1); } continue; }
    // isolate.mjs run [--in <dir>] -- <command…>: the command is judged as itself, in <dir> as after `cd <dir> &&` (the
    // folder change ends with the command); a form that cannot be read in full is asked by day and refused overnight.
    if (iso) {
      keepRedirs(c, ctx, res, state);
      if (iso.why) { res.push({ prog: 'isolate.mjs', args: [], argw: [], sep: c.sep, assigns, vdir: state.vdir, redirs: [], opaque: { why: iso.why, text: R.isolate(iso.why) } }); continue; }
      const inner = { ...state, vdir: iso.dir || state.vdir };
      if (iso.dir) res.push({ prog: 'cd', args: [iso.dir], argw: [{ s: iso.dir, dyn: false, quoted: true }], sep: c.sep, assigns: [], vdir: state.vdir, redirs: [] });
      flatten([{ ...c, words: iso.rest, assigns, redirs: [] }], ctx, res, inner, depth + 1);
      continue;
    }
    // A command of assignments only ("OVERNIGHT=0; node …"): kept when it changes OVERNIGHT, for changesNight (evaluate.mjs).
    if (ok && !words.length && assigns.some((a) => /^OVERNIGHT\+?=/.test(a))) res.push({ prog: '', args: [], argw: [], sep: c.sep, assigns, vdir: state.vdir, redirs: [] });
    if (!ok || !words.length) continue;
    if (words[0].dyn) { res.push(unreadable(`its program is held in a variable (${words[0].s})`, c, state)); continue; }
    let prog = base(words[0].s);
    let args = words.slice(1);
    // `node node_modules/vercel/dist/index.js --prod`: a table tool's own entry file run by an interpreter is that tool
    if (INTERP.has(prog.replace(/[\d.]+$/, '')) && args[0] && !args[0].dyn) {
      const m = /(?:^|[\\/])node_modules[\\/](?:@[^\\/]+[\\/])?([^\\/]+)[\\/]/.exec(args[0].s);
      if (m && TABLE_PROGS.has(progName(m[1]))) { prog = progName(m[1]); args = args.slice(1); }
    }
    // `python -m twine upload`: -m runs the module as the program (https://docs.python.org/3/using/cmdline.html#cmdoption-m)
    if (/^python[\d.]*$|^py$/.test(prog)) {
      let k = 0; while (k < args.length && args[k].s.startsWith('-') && args[k].s !== '-m' && args[k].s !== '-c') { if (['-W', '-X'].includes(args[k].s)) k++; k++; }
      if (args[k] && args[k].s === '-m' && args[k + 1] && !args[k + 1].dyn) { prog = progName(args[k + 1].s.split('.')[0]); args = args.slice(k + 2); }
    }
    if (ctx.powershell) {
      if (PS_CD.has(prog)) prog = 'cd';
      if (psFlatten(prog, args, c, ctx, res, state, depth)) continue;
    } else if ((prog === 'cmd' || PS_SHELLS.has(prog)) && psFlatten(prog, args, c, { ...ctx, powershell: true }, res, state, depth)) continue; // Git Bash on Windows: cmd.exe /c, powershell.exe -Command (verify-g4 N7)
    // A command run inside another: docker run <image> <cmd…>, docker exec <container> <cmd…>, find … -exec <cmd> ;
    // The inner command is judged too (verify-g4: docker run … npx vercel --prod passed).
    const inner = innerCommand(prog, args);
    if (inner && inner.length) { const t = inner.map((w) => w.s).join(' '); if (inner.some((w) => w.dyn)) res.push(unreadable(`${prog} runs a command held in a variable`, c, state)); else flatten(parseShell(t, c.sep, depth + 1), ctx, res, state, depth + 1); }
    if (SHELLS.has(prog)) {
      const script = findDashC(args);
      if (script !== undefined) { keepRedirs(c, ctx, res, state); flatten(parseShell(script, c.sep, depth + 1), ctx, res, state, depth + 1); continue; }
      for (const r of c.redirs) {
        if ((r.op === '<<' || r.op === '<<-') && r.body != null) flatten(parseShell(r.body, c.sep, depth + 1), ctx, res, state, depth + 1);
        else if (r.op === '<<<') flatten(parseShell(r.target, c.sep, depth + 1), ctx, res, state, depth + 1);
      }
      // `bash deploy.sh`: the script is not read, but its name is judged (overnight deploy scripts)
      if (args.some((a) => !a.s.startsWith('-'))) res.push({ prog, args: args.map((a) => a.s), argw: args, sep: c.sep, assigns, vdir: state.vdir, redirs: c.redirs });
      continue;
    }
    if (prog === 'eval') {
      keepRedirs(c, ctx, res, state);
      flatten(parseShell(args.map((a) => a.s).join(' '), c.sep, depth + 1), ctx, res, state, depth + 1);
      continue;
    }
    res.push({ prog, args: args.map((a) => a.s), argw: args, sep: c.sep, assigns, vdir: state.vdir, redirs: c.redirs, ps: !!ctx.powershell, viaXargs, raw: words[0].s });
    if (prog === 'cd' || prog === 'pushd') {
      const t = args.find((a) => !a.s.startsWith('-'));
      if (!t || t.dyn || t.s === '-') state.vdir = null;
      else state.vdir = path.resolve(state.vdir || ctx.cwd, t.s.startsWith('~') ? path.join(os.homedir(), t.s.slice(1)) : t.s);
    }
  }
}

