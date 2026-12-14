// guard-bash source: What a command line hands a program besides its words: standard input, xargs input, variables it set. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import { progName } from './normalize.mjs';
import { hidden } from './flatten.mjs';
import { S } from './production-helpers.mjs';

// A program can be told what to run by three routes the words after it do not show: its standard input (a shell with
// no script reads its commands there; xargs reads arguments there), a variable the same command line gave a value
// (V=--prod sh -c 'vercel $V'), and a start-up file named in the environment (BASH_ENV). Where the command line itself
// holds the text (echo … |, a here-document, an assignment) it is filled in and the real command is judged. Where it
// does not (cat list | xargs env, curl … | sh), the guard cannot read what will run: asked by day, refused overnight.

// The text `echo a b` or `printf 'a\n'` writes, when every word is written out; else null.
function echoText(c) {
  if (!c || !c.words.length || c.words.some((w) => w.dyn)) return null;
  const p = progName(c.words[0].s);
  let w = c.words.slice(1).map((x) => x.s);
  if (p === 'cat' && !w.some((x) => !x.startsWith('-'))) { // cat <<'EOF' | sh: the here-document is the text
    const r = c.redirs[c.redirs.length - 1];
    return r && (r.op === '<<' || r.op === '<<-') && r.body != null ? r.body : r && r.op === '<<<' ? r.target : null;
  }
  if (p === 'echo') {
    let esc = false;
    while (w.length && /^-[neE]+$/.test(w[0])) { if (w[0].includes('e')) esc = true; w.shift(); }
    const t = w.join(' ');
    return esc ? t.replace(/\\n/g, '\n').replace(/\\t/g, '\t') : t;
  }
  if (p === 'printf' && w.length === 1 && !w[0].includes('%')) return w[0].replace(/\\n/g, '\n').replace(/\\t/g, '\t');
  return null;
}
// Where command i of cmds reads its standard input from: { text } (written on the command line), { file }, { hidden: why }
// (it cannot be read here), or null (nothing given: the terminal, or the enclosing command's when state.stdin is set).
// The last redirect wins over a pipe. The parser drops a descriptor number, so `2<<<text` counts as input too.
export function stdinOf(c, i, cmds, state) {
  for (let k = c.redirs.length - 1; k >= 0; k--) {
    const r = c.redirs[k];
    if ((r.op === '<<' || r.op === '<<-') && r.body != null) return { text: r.body, own: true };
    if (r.op === '<<<') return { text: r.target, own: true };
    if (r.op === '<&') return r.target === '-' ? null : { hidden: `its input is another descriptor (<&${r.target})` };
    if (r.op === '<') return /[$`]/.test(r.target) ? { hidden: `its input is a file held in a variable (${r.target})` } : { file: r.target };
  }
  if (c.sep === '|' && i > 0) {
    const prev = cmds[i - 1], t = echoText(prev);
    if (t != null) return { text: t };
    // cat <one file written out> |: `cat` names the file (flatten.mjs reads it as the script when it is on this disk)
    const named = prev.words.length && !prev.words.some((w) => w.dyn) && progName(prev.words[0].s) === 'cat' && !prev.redirs.length ? prev.words.slice(1).filter((w) => !w.s.startsWith('-')) : [];
    return { hidden: 'its input is a pipe', cat: named.length === 1 && !/[*?[]/.test(named[0].s) ? named[0].s : null };
  }
  return state.stdin || null;
}

// xargs [options] [program [arguments]]: the words xargs runs, with what its input adds. `src` is stdinOf(xargs).
// Input written on the command line is filled in (after the arguments, or in place of the -I/-J/--replace word), so
// the real command is judged: { rest, fed: false }. Any other input cannot be read: { rest, fed: true }, with the
// replace word turned into a variable ($xargs), so a program or script built from it counts as unreadable.
const XARGS_VF = new Set(['-L', '-n', '-P', '-s', '-d', '-E', '-R', '-S', '--max-args', '--max-lines', '--max-procs', '--max-chars', '--delimiter', '--eof']);
export function xargsRun(words, src) {
  let k = 0, repl = null, fromFile = false;
  for (; k < words.length && words[k].s.startsWith('-') && words[k].s.length > 1; k++) {
    const f = words[k].s;
    if (f === '--') { k++; break; }
    if (f === '-I' || f === '-J') repl = (words[++k] || {}).s || null;
    else if (/^-[IJ]./.test(f)) repl = f.slice(2);
    else if (f === '-i' || f === '--replace') repl = '{}';
    else if (/^-i./.test(f)) repl = f.slice(2);
    else if (f.startsWith('--replace=')) repl = f.slice(10);
    else if (f === '-a' || f === '--arg-file') { fromFile = true; k++; } else if (f.startsWith('--arg-file=')) fromFile = true;
    else if (XARGS_VF.has(f)) k++;
  }
  let rest = words.slice(k);
  const bare = !rest.length; // xargs alone runs echo
  if (src && src.text != null && !fromFile) {
    const text = src.text.trim().replace(/\s+/g, ' ');
    if (repl) rest = rest.map((w) => (w.s.includes(repl) ? { ...w, s: w.s.split(repl).join(text) } : w));
    else if (rest.length) rest = [...rest, ...text.split(' ').filter(Boolean).map((s) => ({ s: s.replace(/^(['"])(.*)\1$/, '$2'), dyn: false, quoted: true }))];
    return { rest, fed: false, bare };
  }
  if (repl) rest = rest.map((w) => (w.s.includes(repl) ? { ...w, s: w.s.split(repl).join('$xargs'), dyn: true } : w));
  return { rest, fed: true, bare };
}

// Variables this command line gave a written-out value (V=--prod; export V=--prod; V=--prod sh -c '…'; env V=… sh -c):
// a later word that uses one is read with the value filled in. A value that is itself computed is not known.
const COMPUTED = /[$`]|[<>]\(…\)/;
export function setVar(vars, assign, dyn = false) {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)(\+?)=([\s\S]*)$/.exec(assign);
  if (!m) return;
  if (dyn || m[2] || COMPUTED.test(m[3])) vars.delete(m[1]); else vars.set(m[1], m[3]);
}
const LEFT_VAR = /\$\(…\)|\$\(\(…\)\)|`…`|[<>]\(…\)|\$\{…\}|\$[A-Za-z_0-9@*#?!$-]/;
export function fillVars(words, vars) {
  if (!vars || !vars.size || !words.some((w) => w.dyn)) return words;
  const out = [];
  for (const w of words) {
    if (!w.dyn) { out.push(w); continue; }
    let n = 0, hit = false, left = false;
    const s = w.s.replace(/\$\{…\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, name) => {
      const key = name || (w.br && /^[A-Za-z_][A-Za-z0-9_]*$/.test(w.br[n] || '') ? w.br[n] : null);
      if (!name) n++;
      if (key && vars.has(key)) { hit = true; return vars.get(key); }
      left = true; return m;
    });
    if (!hit) { out.push(w); continue; }
    const dyn = left || LEFT_VAR.test(w.s.replace(/\$\{…\}|\$[A-Za-z_][A-Za-z0-9_]*/g, ''));
    if (dyn || w.quoted) out.push({ ...w, s, dyn });
    else for (const part of s.split(/\s+/).filter(Boolean)) out.push({ ...w, s: part, dyn: false });
  }
  return out;
}

// The file a shell reads before its first command, when the command line names one: BASH_ENV (any bash that is not
// interactive, also one a tool starts later), and ENV for `sh -i` (POSIX). Returned as written, or null.
export function startupFile(assigns, interactiveShell) {
  for (const a of assigns) {
    const m = /^(BASH_ENV|ENV)=([\s\S]+)$/.exec(a);
    if (m && (m[1] === 'BASH_ENV' || interactiveShell)) return m[2];
  }
  return null;
}

// What a shell runs when it is given no -c text: the script named first after its options, or its standard input
// (no script, `-s`, or a script that is standard input by name). Returns true when it reads standard input.
const STDIN_NAME = /^(-|\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0)$/;
export function shellReadsStdin(args) {
  for (let k = 0; k < args.length; k++) {
    const s = args[k].s;
    if (s === '--') return !args[k + 1] || STDIN_NAME.test(args[k + 1].s);
    if (s === '-o' || s === '+o' || s === '-O' || s === '+O' || s === '--rcfile' || s === '--init-file') { k++; continue; }
    if (/^-[A-Za-z]*s[A-Za-z]*$/.test(s)) return true;
    if (s === '-') return true;
    if (s.startsWith('-') || s.startsWith('+')) continue;
    return STDIN_NAME.test(s);
  }
  return true;
}
