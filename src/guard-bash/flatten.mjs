// guard-bash source: Flattening a parsed command line into simple commands, keeping write redirects. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import os from 'node:os';
import path from 'node:path';
import { MAX_DEPTH, offloadState } from './context.mjs';
import { parseShell } from './parse-shell.mjs';
import { RESERVED, SHELLS, base, findDashC, innerCommand, isolateRun, progName, shellOptions, unwrap } from './normalize.mjs';
import { fillVars, setVar, shellReadsStdin, startupFile, stdinOf, xargsRun } from './inputs.mjs';
import { PS_CD, PS_SHELLS, psFlatten } from './powershell.mjs';
import { groupTracker } from './groups.mjs';
import { R } from './git.mjs';
import { TABLE_PROGS } from './production-table.mjs';
import { INTERP, NO_EFFECT, tableVerdict } from './production-verdict.mjs';
import { SHELL_READERS } from './guard-paths.mjs';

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
// What will run is given to the program outside its words (inputs.mjs) and is not on the command line: asked by day,
// refused overnight.
export const hidden = (prog, why, c, state) => ({ prog, args: [], argw: [], sep: c.sep, assigns: [], vdir: state.vdir, redirs: [], opaque: { why, text: R.hidden(why) } });
// "$@", "$1": inside double quotes the parser keeps a positional parameter as text; under xargs it is xargs's input.
export const POSITIONAL = /\$[@*0-9]/;
const DECLARES = new Set(['export', 'declare', 'typeset', 'local', 'readonly']);
// A deploy tool's production command, or a shell with -c, behind a program that runs its arguments as a command: one
// of the wrappers named here (flock f vercel --prod, op run -- terraform apply, flock f sh -c '…'), or any program the
// guard has no rule for once a "--" has ended its own options (sometool -- vercel --prod). The words from the tool on
// are judged as a command of their own. A program that only names the tool (tldr npm publish) is no wrapper.
const CARRIERS = new Set(['flock', 'op', 'doppler', 'aws-vault', 'mise', 'asdf', 'direnv', 'infisical', 'chronic', 'retry', 'arch', 'gtimeout', 'chrt', 'taskset', 'strace', 'ltrace', 'torsocks', 'busybox', 'chamber', 'sops', 'with-contenv']);
function carried(prog, args, e, ctx) {
  if (!prog || TABLE_PROGS.has(prog) || NO_EFFECT.has(prog) || SHELL_READERS.has(prog) || SHELLS.has(prog) || INTERP.has(prog.replace(/[\d.]+$/, '')) || prog === 'eval' || ctx.powershell) return null;
  const from = CARRIERS.has(prog) ? 0 : args.findIndex((w) => !w.quoted && w.s === '--') + 1;
  if (!CARRIERS.has(prog) && !from) return null;
  for (let k = from; k < args.length; k++) {
    const w = args[k];
    if (w.dyn || w.quoted || w.s.startsWith('-')) continue;
    const p = base(w.s), rest = args.slice(k + 1);
    if (SHELLS.has(p) && (findDashC(rest) !== undefined || (CARRIERS.has(prog) && shellReadsStdin(rest)))) return args.slice(k);
    if (TABLE_PROGS.has(p) && !rest.some((x) => x.dyn) && tableVerdict({ ...e, prog: p, args: rest.map((x) => x.s) }, { cwd: e.vdir || ctx.cwd })?.cls === 'prod') return args.slice(k);
  }
  return null;
}
export function flatten(cmds, ctx, res, state, depth) {
  if (depth > MAX_DEPTH) { res.push(unreadable(`it is nested more than ${MAX_DEPTH} levels deep`, cmds[0], state)); return; }
  state.vars ||= new Map();
  // Text run by an inner shell: the variables, standard input and xargs input it starts with are the launching command's.
  // Variables are filled in only there (state.fill): on the outer line a variable stays unread, as before.
  const nest = (text, c, over = {}) => {
    const keep = { vars: state.vars, stdin: state.stdin, viaXargs: state.viaXargs, fill: state.fill };
    Object.assign(state, over, { fill: true });
    try { flatten(parseShell(text, c.sep, depth + 1), ctx, res, state, depth + 1); } finally { Object.assign(state, keep); }
  };
  const groups = groupTracker(res);
  for (let ci = 0; ci < cmds.length; ci++) {
    const c = cmds[ci];
    groups.enter(c);
    // "$HOME/.bun/bin/vercel", "$env:APPDATA/npm/vercel.cmd": a program under a known folder is still that program
    let words = fillVars(c.words, state.fill ? state.vars : null).map((w, i) => (i === 0 && w.dyn && /^(\$\{?(HOME|PWD|CLAUDE_PROJECT_DIR|USERPROFILE)\}?|\$env:\w+|~)[\\/][^$`]*$/.test(w.s) ? { ...w, dyn: false } : w));
    const assigns = c.assigns.slice();
    if (state.values) for (const a of assigns) state.values.push(a.slice(a.indexOf('=') + 1));
    while (words.length && !words[0].quoted && RESERVED.has(words[0].s)) words.shift();
    let ok = true, viaXargs = false, xargsBare = false, nested = null, iso = null;
    for (let guard = 0; guard < 12 && words.length; guard++) {
      if (words[0].dyn) break;
      const p = base(words[0].s);
      // npx -c '<cmd>', npm exec -c '<cmd>': the text is a command line (docs.npmjs.com/cli/v11/commands/npx)
      if (p === 'npx' || ((p === 'npm' || p === 'pnpm') && words.some((w) => w.s === 'exec'))) {
        const ci = words.findIndex((w) => w.s === '-c' || w.s === '--call');
        if (ci > 0 && words[ci + 1]) { nested = words[ci + 1]; break; }
      }
      if (p === 'xargs') {
        const x = xargsRun(words.slice(1), stdinOf(c, ci, cmds, state));
        viaXargs = x.fed; xargsBare = x.bare; words = x.rest;
        while (words.length && !words[0].quoted && RESERVED.has(words[0].s)) words.shift();
        continue;
      }
      iso = isolateRun(words, state.vdir || ctx.cwd, INTERP);
      if (iso) break;
      const rest = unwrap(p, words.slice(1), assigns);
      if (rest === undefined) break;
      if (rest === null) { ok = false; break; }
      words = rest;
      while (words.length && !words[0].quoted && RESERVED.has(words[0].s)) words.shift();
    }
    if (nested) { if (nested.dyn) res.push(unreadable(`npx -c runs text held in a variable (${nested.s})`, c, state)); else { keepRedirs(c, ctx, res, state); flatten(parseShell(nested.s, c.sep, depth + 1), ctx, res, state, depth + 1); } continue; }
    const under = viaXargs || !!state.viaXargs; // this command, or the shell text it is in, takes words from xargs's unread input
    // Variables for what follows on the line, and for the text an inner shell is given (its own prefix included).
    const innerVars = new Map(state.vars);
    for (const a of assigns) setVar(innerVars, a);
    if (!words.length) for (const a of assigns) setVar(state.vars, a);
    else if (!words[0].dyn && DECLARES.has(base(words[0].s))) for (const w of words.slice(1)) setVar(state.vars, w.s, w.dyn);
    else if (!words[0].dyn && ['read', 'unset', 'for', 'select', 'getopts', 'mapfile', 'readarray'].includes(base(words[0].s))) for (const w of words.slice(1)) state.vars.delete(w.s);
    // BASH_ENV=<file> (and ENV=<file> for sh -i): the shell runs that file first, so it is judged as `bash <file>`.
    const shellWord = words.length && !words[0].dyn && SHELLS.has(base(words[0].s));
    const first = startupFile(words.length && !words[0].dyn && DECLARES.has(base(words[0].s)) ? words.slice(1).map((w) => w.s) : assigns, shellWord && words.some((w) => /^-[A-Za-z]*i[A-Za-z]*$/.test(w.s)));
    if (first) res.push({ prog: 'bash', args: [first], argw: [{ s: first, dyn: /[$`]/.test(first), quoted: true }], sep: c.sep, assigns: [], vdir: state.vdir, redirs: [] });
    // xargs <wrapper only> (xargs env, xargs sudo, xargs npx): the program itself comes from xargs's input.
    if (ok && viaXargs && !words.length && !xargsBare) { res.push(hidden('xargs', 'xargs takes the program to run from its input', c, state)); continue; }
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
    if (under && (words[0].dyn || POSITIONAL.test(words[0].s))) { res.push(hidden('xargs', 'xargs builds the program to run from its input', c, state)); continue; }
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
    // The inner command is judged too (verify-g4: docker run … npx vercel --prod passed), in two readings, so the
    // stricter one counts. As one text: finds a deploy after "&&" whatever runs the text (gosu node sh -c). With its words kept whole: sh -c "npx vercel --prod", which as one text reads as `sh -c npx`.
    // It reads this command's standard input (echo '…' | docker exec -i web sh), unless docker was not given -i.
    const sin = stdinOf(c, ci, cmds, state);
    const within = (list, st, stdin) => { const keep = st.stdin; st.stdin = stdin && { ...stdin, own: false }; try { flatten(list, ctx, res, st, depth + 1); } finally { st.stdin = keep; } };
    const { lists = [], fed } = innerCommand(prog, args) || {}, start = { ...state };
    for (const inner of lists) if (inner.length) { if (inner.some((w) => w.dyn)) res.push(unreadable(`${prog} runs a command held in a variable`, c, state)); else {
      within(parseShell(inner.map((w) => w.s).join(' '), c.sep, depth + 1), inner === lists[0] ? state : { ...start }, fed ? sin : null);
      if (inner.some((w) => /[\s;&|<>()]/.test(w.s))) within([{ ...c, words: inner, assigns: [], redirs: [] }], { ...start }, fed ? sin : null);
    } }
    const tail = carried(prog, args, { assigns, vdir: state.vdir }, ctx);
    if (tail) within([{ ...c, words: tail, assigns: [], redirs: [] }], state, sin);
    if (SHELLS.has(prog)) {
      const script = findDashC(args);
      const into = { vars: innerVars, stdin: sin && { ...sin, own: false }, viaXargs: under };
      if (script !== undefined) {
        keepRedirs(c, ctx, res, state);
        const own = shellOptions(args), at = res.length;
        nest(script, c, into);
        for (const x of res.slice(at)) x.fresh = own;
        continue;
      }
      for (const r of c.redirs) {
        if ((r.op === '<<' || r.op === '<<-') && r.body != null) nest(r.body, c, { vars: innerVars });
        else if (r.op === '<<<') nest(r.target, c, { vars: innerVars });
      }
      // No -c text and no script file: the shell runs its standard input (echo '…' | sh, sh < file, sh <&3), or under
      // xargs the file xargs's input names. A here-document of its own was read just above.
      const piped = sin && sin.cat && offloadState(path.resolve(state.vdir || ctx.cwd, sin.cat)) === 'local' ? { file: sin.cat } : sin; // cat <file> | sh, the file on disk: sh <file>
      if (shellOptions(args).n) { /* sh -n reads the script and runs nothing */ } else if (shellReadsStdin(args) && !(sin && sin.own)) {
        if (viaXargs) res.push(hidden(prog, `xargs gives ${prog} the script to run from its input`, c, state));
        else if (sin && sin.text != null) nest(sin.text, c, { vars: innerVars, stdin: null });
        else if (piped && piped.file) res.push({ prog, args: [piped.file], argw: [{ s: piped.file, dyn: false, quoted: true }], sep: c.sep, assigns, vdir: state.vdir, redirs: [] });
        else if (sin && sin.hidden) res.push(hidden(prog, `${prog} runs the commands on its standard input, and ${sin.hidden}`, c, state));
      }
      // `bash deploy.sh`: the script is not read, but its name is judged (overnight deploy scripts)
      if (args.some((a) => !a.s.startsWith('-'))) res.push({ prog, args: args.map((a) => a.s), argw: args, sep: c.sep, assigns, vdir: state.vdir, redirs: c.redirs });
      continue;
    }
    if (prog === 'eval') {
      keepRedirs(c, ctx, res, state);
      nest(args.map((a) => a.s).join(' '), c, { vars: innerVars });
      continue;
    }
    res.push({ prog, args: args.map((a) => a.s), argw: args, sep: c.sep, assigns, vdir: state.vdir, redirs: c.redirs, ps: !!ctx.powershell, viaXargs: viaXargs || (!!state.viaXargs && args.some((a) => a.dyn || POSITIONAL.test(a.s))), raw: words[0].s });
    if (prog === 'cd' || prog === 'pushd') {
      const t = args.find((a) => !a.s.startsWith('-'));
      if (!t || t.dyn || t.s === '-') state.vdir = null;
      else state.vdir = path.resolve(state.vdir || ctx.cwd, t.s.startsWith('~') ? path.join(os.homedir(), t.s.slice(1)) : t.s);
    }
  }
  groups.settle();
}

