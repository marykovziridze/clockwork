// guard-bash source: Normalising commands: wrappers (env, sudo, nohup, npx...), package binaries and inner commands. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import os from 'node:os';
import path from 'node:path';
import { S } from './production-helpers.mjs';
import { TABLE_PROGS } from './production-table.mjs';
import { RUNNERS, RUNNER_BUILTIN } from './production-verdict.mjs';

// ---------------------------------------------------------------- normalising commands
export const RESERVED = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '{', '}', '!']);
export const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ash', 'ksh']);
// One normaliser for a program name, on every platform and for both tools (deploy-guard-design.md section 6, verify-g1
// N10): the last path segment (split on / and \), lower case (default macOS and Windows disks ignore case), one trailing
// .exe/.cmd/.bat/.com/.ps1 removed (npm writes .cmd and .ps1 shims on Windows), and a name@version suffix removed
// (npx vercel@latest). Arguments keep their case: flags and branch names are case-sensitive.
export function progName(s) {
  let p = String(s).replace(/[\\/]+$/, '').split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, '');
  const at = p.indexOf('@', 1);
  if (at > 0) p = p.slice(0, at);
  return p;
}
export const base = progName;

function skipFlags(words, argFlags = new Set()) {
  let i = 0;
  while (i < words.length && words[i].s.startsWith('-') && words[i].s.length > 1) {
    const f = words[i].s; i++;
    if (f === '--') break;
    if (argFlags.has(f)) i++;
  }
  return words.slice(i);
}

// env -S '<text>' (-S<text>, -iS …, --split-string=…): env splits the text into words, which take its place. Quotes
// group, and ${NAME} is env's own variable (GNU coreutils manual, "env invocation"; the macOS one works the same).
const ENV_SPLIT = /^(?:-[0iv]*S|--split-string(?:=|$))/;
function splitEnvText(w) {
  const out = [];
  for (const m of w.s.matchAll(/(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"\\])+/gs)) {
    const s = m[0].replace(/'([^']*)'|"((?:\\.|[^"\\])*)"|\\(.)/gs, (x, one, two, esc) => one ?? (two !== undefined ? two.replace(/\\(.)/gs, '$1') : esc));
    out.push({ s, dyn: w.dyn ? /[$`]/.test(s) : /\$\{/.test(m[0]), quoted: false });
  }
  return out;
}

// Returns the words after the wrapper, or null when the command does not run anything (e.g. `command -v`).
export function unwrap(prog, words, assigns) {
  switch (prog) {
    case 'command': case 'builtin':
      if (words[0] && (words[0].s === '-v' || words[0].s === '-V')) return null;
      return skipFlags(words);
    case 'exec': case 'nohup': case 'setsid': case 'time': case 'caffeinate': case 'unbuffer': case 'coproc':
      return skipFlags(words);
    case 'sudo': case 'doas':
      return skipFlags(words, new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U', '-r', '-t']));
    case 'nice': return skipFlags(words, new Set(['-n']));
    case 'ionice': return skipFlags(words, new Set(['-c', '-n', '-p']));
    case 'stdbuf': return skipFlags(words, new Set(['-i', '-o', '-e']));
    case 'watch': return skipFlags(words, new Set(['-n', '-d']));
    // script [-adkpqr] [-F pipe] [-t time] [file [command …]] (BSD, macOS) and script [options] -c '<command>' [file]
    // (util-linux): the command is run in a pseudo-terminal. With no command it starts a shell: not a wrapper.
    case 'script': {
      let k = 0, text = null;
      for (; k < words.length && words[k].s.startsWith('-') && words[k].s.length > 1; k++) {
        const f = words[k].s;
        if (f === '--') { k++; break; }
        if (f.startsWith('--command=')) text = { ...words[k], s: f.slice(10) };
        else if (f === '--command' || /^-[A-Za-z]*c$/.test(f)) text = words[++k] || null;
        else if (['-F', '-t', '-T', '-I', '-O', '-B', '-m', '-E', '-o'].includes(f)) k++;
      }
      if (text) return [{ s: 'sh', dyn: false, quoted: false }, { s: '-c', dyn: false, quoted: false }, text];
      return words.length > k + 1 ? words.slice(k + 1) : undefined;
    }
    case 'timeout': { const r = skipFlags(words, new Set(['-s', '-k'])); return r.slice(1); }
    case 'env': {
      // env's OWN options only (before the program): -u NAME / -uNAME / --unset[=]NAME removes a variable and -i / - removes
      // all of them; recorded as "NAME=" so changesNight (evaluate.mjs) sees OVERNIGHT go. The program's arguments are
      // never read here (grep -i is not env -i).
      for (let k = 0; k < words.length && (words[k].s.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[k].s)); k++) {
        const w = words[k], m = ENV_SPLIT.exec(w.s);
        if (!m) { if (/^(-u|-C|-P|-a|--unset|--chdir|--argv0)$/.test(w.s)) k++; continue; }
        const glued = w.s.length > m[0].length || m[0].endsWith('='), text = glued ? { ...w, s: w.s.slice(m[0].length) } : words[k + 1];
        words = [...words.slice(0, k), ...(/^-[0v]*i/.test(m[0]) ? [{ s: '-i', dyn: false, quoted: false }] : []), ...(text ? splitEnvText(text) : []), ...words.slice(k + (glued ? 1 : 2))];
        k--;
      }
      for (let k = 0; k < words.length; k++) {
        const w = words[k].s;
        if ((w === '-u' || w === '--unset') && words[k + 1]) { assigns.push(`${words[k + 1].s}=`); k++; }
        else if (/^-u./.test(w)) assigns.push(`${w.slice(2)}=`);
        else if (/^--unset=/.test(w)) assigns.push(`${w.slice(8)}=`);
        else if (/^(-i|--ignore-environment|-)$/.test(w)) assigns.push('OVERNIGHT=');
        else if (/^(-C|-P|-a|--chdir|--argv0)$/.test(w)) k++;
        else if (!w.startsWith('-') && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) break;
      }
      let rest = skipFlags(words, new Set(['-u', '-C', '-P', '-a', '--unset', '--chdir', '--argv0']));
      while (rest.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0].s)) { assigns.push(rest[0].s); rest = rest.slice(1); }
      return rest;
    }
    case 'wsl': case 'wsl.exe': return skipFlags(words, new Set(['-d', '--distribution', '-u', '--user', '--cd']));
    case 'npx': case 'bunx': case 'pnpx': return pkgBin(skipFlags(words, new Set(['-p', '--package'])));
    case 'uvx': return skipFlags(words, new Set(['--from', '--with', '-w', '--python', '-p', '--index', '--with-requirements']));
    case 'uv': { // uv run <cmd>, uv tool run <cmd> (https://docs.astral.sh/uv/reference/cli/)
      const k = words.findIndex((w) => !w.s.startsWith('-'));
      if (k >= 0 && words[k].s === 'run') return skipFlags(words.slice(k + 1), new Set(['--with', '-w', '--python', '-p', '--package', '--directory', '--project', '--group', '--extra', '--env-file', '--index']));
      if (k >= 0 && words[k].s === 'tool' && words[k + 1] && words[k + 1].s === 'run') return skipFlags(words.slice(k + 2), new Set(['--from', '--with', '-w', '--python', '-p']));
      return undefined;
    }
    case 'poetry': case 'pipenv': case 'pdm': case 'pipx': case 'hatch':
      return words[0] && words[0].s === 'run' ? skipFlags(words.slice(1)) : undefined;
    case 'bundle': case 'bundler':
      return words[0] && ['exec', 'ex'].includes(words[0].s) ? skipFlags(words.slice(1)) : undefined;
    case 'cross-env': case 'dotenv': case 'dotenvx': {
      let rest = words; if (prog === 'dotenvx' && rest[0] && rest[0].s === 'run') rest = rest.slice(1);
      rest = skipFlags(rest, new Set(['-e', '-f', '--env-file', '-c', '-v']));
      while (rest.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0].s)) { assigns.push(rest[0].s); rest = rest.slice(1); }
      return rest;
    }
    case 'pnpm': case 'npm': case 'yarn': case 'bun': {
      // the package manager's own options come first (npm --prefix a exec …, pnpm -r --filter x exec …)
      const vf = new Set(['--prefix', '-C', '--dir', '--cwd', '-w', '--workspace', '--filter', '-F', '--workspace-dir', '--loglevel']);
      let k = 0; while (k < words.length && words[k].s.startsWith('-')) { if (vf.has(words[k].s)) k++; k++; }
      const w0 = words[k];
      if (w0 && ['exec', 'dlx', 'x'].includes(w0.s)) return pkgBin(skipFlags(words.slice(k + 1), new Set(['-p', '--package', '-c', '--call', '--shell-mode'])));
      // yarn workspace <name> <command…>, yarn workspaces foreach [options] <command…> (yarnpkg.com/cli/workspace,
      // /cli/workspaces/foreach, read 2026-11-18): the command is a yarn command run in that workspace
      if (prog === 'yarn' && w0 && w0.s === 'workspace' && words[k + 2]) return [{ s: 'yarn', dyn: false, quoted: false }, ...words.slice(k + 2)];
      if (prog === 'yarn' && w0 && w0.s === 'workspaces' && words[k + 1] && words[k + 1].s === 'foreach') {
        const rest = skipFlags(words.slice(k + 2), new Set(['--from', '-j', '--jobs', '--include', '--exclude']));
        return rest.length ? [{ s: 'yarn', dyn: false, quoted: false }, ...rest] : null;
      }
      // `pnpm wrangler deploy`, `yarn netlify deploy`: a table program run through a package manager's bin folder
      if (prog !== 'npm' && w0 && !w0.dyn && !RUNNERS.has(progName(w0.s)) && TABLE_PROGS.has(progName(w0.s)) && !RUNNER_BUILTIN[prog]?.has(w0.s)) return words.slice(k);
      return undefined; // not a wrapper
    }
    default: return undefined;
  }
}
// The kit's own wrapper: node .claude/tools/isolate.mjs run [--in <dir>] -- <command…> runs the command with a throwaway
// home. `all` is the whole command (program first), `cwd` the folder it runs in. Returns null when the command does not
// run something named isolate.mjs with `run`; { rest, dir } when it is the kit's tool in a form read in full (the
// command is then judged as itself, in <dir> as after `cd <dir> &&`); else { why }: it cannot be read, so the caller
// asks by day and refuses overnight. The script is found behind node's flags, its path resolved against cwd (//, ./
// and .. collapse) and compared without case, as default macOS and Windows disks do.
const ISOLATE_NAME = /(^|[\\/])isolate\.mjs$/i;
export function isolateRun(all, cwd, interps) {
  if (!all.length || all[0].dyn) return null;
  const p = progName(all[0].s);
  let k = 0;
  if (!ISOLATE_NAME.test(all[0].s)) {
    if (!interps.has(p.replace(/[\d.]+$/, '')) || SHELLS.has(p)) return null;
    k = all.findIndex((w, i) => i > 0 && ISOLATE_NAME.test(w.s));
  }
  if (k < 0 || !all[k + 1] || all[k + 1].s !== 'run') return null;
  const direct = k === 0 || ((p === 'node' || p === 'nodejs') && all.slice(1, k).every((w) => w.s.startsWith('-')));
  const abs = path.resolve(cwd || process.cwd(), all[k].s).replace(/\\/g, '/').toLowerCase();
  if (!direct || !abs.endsWith('/.claude/tools/isolate.mjs')) return { why: 'it is not run as node .claude/tools/isolate.mjs' };
  let r = all.slice(k + 2), dir = null;
  if (r[0] && r[0].s === '--in') {
    if (!r[1] || r[1].dyn) return { why: 'the folder after --in is missing or held in a variable' };
    dir = path.resolve(cwd || process.cwd(), r[1].s.startsWith('~') ? path.join(os.homedir(), r[1].s.slice(1)) : r[1].s);
    r = r.slice(2);
  }
  if (!r[0] || r[0].s !== '--' || !r[1]) return { why: 'no command follows a "--"' };
  return { rest: r.slice(1), dir };
}

// npx and friends run a PACKAGE's binary: the package name is not always the program (https://docs.npmjs.com/cli/v11/
// commands/npx, read 2026-11-18: a single bin entry is used, else the one matching "the unscoped portion of the name").
// The packages of the table's tools, by name; another scoped package @x/cli runs x.
const PKG_BIN = { 'netlify-cli': 'netlify', 'firebase-tools': 'firebase', 'aws-cdk': 'cdk', '@railway/cli': 'railway', '@azure/static-web-apps-cli': 'swa', '@aws-amplify/backend-cli': 'ampx',
  '@changesets/cli': 'changeset', 'eas-cli': 'eas', '@expo/eas-cli': 'eas', 'azure-functions-core-tools': 'func', '@render/cli': 'render', 'heroku-cli': 'heroku', '@pulumi/pulumi': 'pulumi' };
function pkgBin(words) {
  if (!words || !words.length || words[0].dyn) return words;
  const raw = words[0].s, m = /^(@[^/@\s]+\/[^/@\s]+|[^@\s]+)(@.*)?$/.exec(raw);
  if (!m) return words;
  const name = m[1].toLowerCase();
  const bin = PKG_BIN[name] || (/^@([^/]+)\/cli$/.exec(name) || [])[1];
  return bin ? [{ ...words[0], s: bin }, ...words.slice(1)] : words;
}

const DOCKER_RUN_VF = new Set(['-v', '--volume', '-w', '--workdir', '-e', '--env', '-p', '--publish', '--name', '--network', '--net', '--entrypoint', '-u', '--user', '--env-file', '--mount', '--platform', '-l', '--label',
  '--add-host', '--cpus', '-m', '--memory', '--restart', '-h', '--hostname', '--device', '--gpus', '--pull', '--cap-add', '--cap-drop', '--security-opt', '--tmpfs', '--ulimit', '--log-driver', '--log-opt', '--shm-size',
  '--ipc', '--pid', '--dns', '--link', '--volumes-from', '--cidfile', '--stop-signal', '--stop-timeout', '--expose', '--group-add', '--runtime', '-a', '--attach', '--detach-keys', '-c', '--cpu-shares', '--memory-swap']);
// { lists, fed }: the inner command, and whether what this one reads on its standard input reaches it. With --entrypoint
// there are two: that program with the words after the image (sh … -c "<text>"), and those words alone, which is what an
// entry script (docker-entrypoint.sh npm publish) or tini (-- npm publish) runs; options without a "--" are the program's.
export function innerCommand(prog, args) {
  if (prog === 'find') {
    const k = args.findIndex((a) => ['-exec', '-execdir', '-ok', '-okdir'].includes(a.s));
    if (k < 0) return null;
    const end = args.findIndex((a, j) => j > k && (a.s === ';' || a.s === '+' || a.s === '\\;'));
    return { lists: [args.slice(k + 1, end < 0 ? undefined : end).filter((a) => a.s !== '{}')], fed: true };
  }
  if (prog !== 'docker' && prog !== 'podman') return null;
  let k = 0;
  while (k < args.length && args[k].s.startsWith('-')) { if (['-H', '--host', '-c', '--context', '--config', '-l', '--log-level'].includes(args[k].s)) k++; k++; }
  let sub = args[k] && args[k].s, fed = false;
  if (sub === 'container') sub = args[++k] && args[k].s;
  if (sub === 'compose') { k++; while (k < args.length && args[k].s.startsWith('-')) { if (['-f', '--file', '-p', '--project-name', '--profile', '--env-file'].includes(args[k].s)) k++; k++; } sub = args[k] && args[k].s; if (!['run', 'exec'].includes(sub)) return null; fed = true; }
  if (sub !== 'run' && sub !== 'exec') return null;
  k++;
  let entry = null;
  for (; k < args.length && args[k].s.startsWith('-'); k++) {
    const f = args[k].s;
    if (/^-[a-z]*i[a-z]*$/.test(f) || /^--interactive(=true)?$/.test(f)) fed = true;
    if (f === '--entrypoint') entry = args[k + 1] || null; else if (f.startsWith('--entrypoint=')) entry = { ...args[k], s: f.slice(13) };
    if (DOCKER_RUN_VF.has(f)) k++;
  }
  const rest = args.slice(k + 1); // after the image (run) or the container (exec)
  if (!entry || !entry.s) return { lists: [rest], fed };
  const alone = rest[0]?.s.startsWith('-') ? rest.slice(rest.findIndex((w) => w.s === '--') + 1 || rest.length) : rest;
  return { lists: [[entry, ...rest], alone], fed };
}

// A shell's own options, read as the shell does: every "o" or "O" in a cluster takes the next word (-eo pipefail), and
// with a "c" the first word after all the options is the text to run. bash takes its long options with one dash too
// (-login, -posix). { at: where that word stands, c, s, n, e: the letters set, pipefail }.
const SHELL_LONG = /^--?(?:debug|debugger|dump-strings|dump-po-strings|help|init-file|login|noediting|noprofile|norc|posix|pretty-print|rcfile|restricted|verbose|version|wordexp)$/;
export function shellOptions(args) {
  const o = { c: false, s: false, n: false, e: false, pipefail: false };
  let k = 0;
  for (; k < args.length; k++) {
    const w = args[k].s;
    if (w === '--' || w === '-') { k++; break; }
    if (!/^[-+]./.test(w)) break;
    if (SHELL_LONG.test(w) || w.startsWith('--')) { if (/^--?(rcfile|init-file)$/.test(w)) k++; continue; }
    const named = args.slice(k + 1, k + 1 + (w.match(/[oO]/g) || []).length).map((a) => a.s);
    if (w[0] === '-') { for (const f of 'csne') o[f] ||= w.includes(f); o.pipefail ||= named.includes('pipefail'); o.e ||= named.includes('errexit'); }
    k += named.length;
  }
  return { at: k, ...o };
}
export function findDashC(args) {
  const o = shellOptions(args);
  return o.c && args[o.at] ? args[o.at].s : undefined;
}
