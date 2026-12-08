// guard-bash source: PowerShell: the same checks for Windows commands, and what is refused by category. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build-guard.mjs.
import { parseShell } from './parse-shell.mjs';
import { SHELLS, progName } from './normalize.mjs';
import { flatten, keepRedirs } from './flatten.mjs';
import { git } from './git.mjs';
import { S } from './production-helpers.mjs';

// ---------------------------------------------------------------- PowerShell (cross-check A-1)
// On Windows Claude Code routes shell commands through the PowerShell tool, and without Git Bash it has no Bash tool
// at all (https://code.claude.com/docs/en/hooks, "PowerShell", read 2026-11-17: "A hook that matches only `Bash` never
// fires there"). Its input is the same as Bash's: tool_input.command. There is no PowerShell parser here, so the text
// is brought close enough to shell words for the same checks to apply, and what cannot be read is refused by category:
//  - `\` becomes `/` (Windows takes both in paths; PowerShell has no backslash escape), a backtick escape is dropped
//    (git add -`A is git add -A), program names lose case and `.exe` (GIT.exe add -A).
//  - Same checks as Bash on the commands found: git sweeps, stash, --no-verify, force-push to main, overnight
//    production, registry writes (plus the cmdlets that write: Set-Content, Add-Content, Out-File, Remove-Item, …).
//  - Nested text is read like bash -c: pwsh/powershell -Command, cmd /c, Invoke-Expression/iex of a literal string.
//  - Refused by category instead of parsed: -EncodedCommand (base64, never readable: denied), and commands that run
//    text the guard cannot see (Invoke-Expression of a variable, Start-Process, Invoke-Command, [scriptblock]::Create:
//    asked by day, denied overnight). Every other PowerShell command runs as usual.
//  - Blocks (verify-g1 N3): `if (…) { … }`, `ForEach-Object { … }`, `& { … }`, `try { … } catch { }`: a block brace becomes a
//    command separator, so the commands inside are judged and a closing "}" is never read as a path. A block right after
//    a condition `(…) {` is joined with && (it runs only when the condition holds). Hash tables @{ } and ${var} keep
//    their braces; text in quotes and here-strings is left alone.
export function psBlocks(src) {
  const n = src.length; const stack = [];
  let out = '', i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '`') { out += src.slice(i, i + 2); i += 2; continue; }
    if (c === '@' && (src[i + 1] === "'" || src[i + 1] === '"') && /^\r?\n/.test(src.slice(i + 2, i + 4))) { // here-string
      const end = src.indexOf(`\n${src[i + 1]}@`, i + 2);
      const stop = end < 0 ? n : end + 3;
      out += src.slice(i, stop); i = stop; continue;
    }
    if (c === "'") { let j = i + 1; while (j < n) { if (src[j] === "'" && src[j + 1] === "'") { j += 2; continue; } if (src[j] === "'") break; j++; } out += src.slice(i, j + 1); i = j + 1; continue; }
    if (c === '"') { let j = i + 1; while (j < n && src[j] !== '"') j += src[j] === '`' ? 2 : 1; out += src.slice(i, j + 1); i = j + 1; continue; }
    if (c === '{') {
      const kind = src[i - 1] === '@' ? 'hash' : src[i - 1] === '$' ? 'var' : 'block';
      stack.push(kind);
      out += kind !== 'block' ? c : /\)\s*$/.test(out) ? ' && ' : ' ; ';
      i++; continue;
    }
    if (c === '}') { const kind = stack.pop(); out += kind && kind !== 'block' ? c : ' ; '; i++; continue; }
    out += c; i++;
  }
  return out;
}
// The call operator (`& vercel --prod`, `& "C:\…\vercel.cmd" --prod`) and dot-sourcing (`. .\x.ps1`) at the start of a
// command: dropped, so the next word is read as the program (verify-g1 N10; before, `&` was read as a background
// separator and only denied by accident).
const PS_CALL_OP = /(^|[;|\n]|&&|\|\|)([ \t]*)[&.][ \t]+(?=\S)/g;
export function psNormalize(src) {
  return psBlocks(String(src)).replace(/`\r?\n/g, ' ').replace(/`(.)/g, '$1').replace(PS_CALL_OP, '$1$2').replace(/\\/g, '/');
}
export const PS_SHELLS = new Set(['powershell', 'pwsh']);
const PS_VALUE_OPTS = /^-(executionpolicy|ep|ex|exec|windowstyle|w|workingdirectory|wd|configurationname|outputformat|of|o|inputformat|if|version|v|psconsolefile|settingsfile|custompipename)$/i;
export const PS_CD = new Set(['set-location', 'sl', 'chdir', 'push-location']);
const PS_OPAQUE = new Set(['start-process', 'saps', 'start', 'invoke-command', 'icm', 'start-job', 'sajb']);
export const PS_WRITERS = { 'set-content': 'all', sc: 'all', 'add-content': 'all', ac: 'all', 'clear-content': 'all', clc: 'all', 'out-file': 'all', 'tee-object': 'all',
  'remove-item': 'all', ri: 'all', del: 'all', erase: 'all', rd: 'all', rmdir: 'all', 'new-item': 'all', ni: 'all', 'move-item': 'all', mi: 'all', move: 'all',
  'rename-item': 'all', ren: 'all', rni: 'all', 'copy-item': 'last', cpi: 'last', copy: 'last' };
export const PS_NET_WRITE = /\[(?:System\.)?IO\.(?:File|Directory)\]::(?:Write|Append|Delete|Move|Copy|Replace|Create|Open)\w*/i;
export const PS_OPAQUE_TEXT = /\[scriptblock\]::Create|\[(?:System\.)?Diagnostics\.Process\]::Start/i;
export const opaque = (what) => `"${what}" runs PowerShell text this guard cannot read, so it could not be checked (git sweeps, deploys, registry writes). Run the command itself instead, written out in full.`;
// In PowerShell: the program, or a marker entry for nested or unreadable text. Returns true when handled.
export function psFlatten(prog, args, c, ctx, res, state, depth) {
  const sub = (text) => { keepRedirs(c, ctx, res, state); flatten(parseShell(psNormalize(text), c.sep, depth + 1), ctx, res, state, depth + 1); };
  const mark = (why, hard = false) => res.push({ prog, args: args.map((a) => a.s), argw: args, sep: c.sep, assigns: [], vdir: state.vdir, redirs: [], ps: true, opaque: { why, hard } });
  if (PS_SHELLS.has(prog)) {
    const i = args.findIndex((a) => /^-(c|co|com|comm|comma|comman|command)$/i.test(a.s));
    if (args.some((a) => /^-(e|ec|en|enc|enco|encod|encode|encoded|encodedc\w*)$/i.test(a.s))) { mark(`${prog} -EncodedCommand`, true); return true; }
    if (i >= 0) { const rest = args.slice(i + 1); if (rest.some((a) => a.dyn)) mark(`${prog} -Command`); else sub(rest.map((a) => a.s).join(' ')); return true; }
    if (args.some((a) => /^-(f|fi|fil|file)$/i.test(a.s))) return false; // a script file: not read (as bash script.sh)
    // No -Command: the words after the options are the command text (verify-g1 N3: powershell "git add -A").
    let k = 0;
    while (k < args.length && args[k].s.startsWith('-')) { if (PS_VALUE_OPTS.test(args[k].s)) k++; k++; }
    const rest = args.slice(k);
    if (!rest.length || (rest.length === 1 && /\.ps1$/i.test(rest[0].s))) return false; // pwsh x.ps1 runs a file
    if (rest.some((a) => a.dyn)) mark(prog); else sub(rest.map((a) => a.s).join(' '));
    return true;
  }
  if (prog === 'cmd') {
    const i = args.findIndex((a) => /^\/[ck]$/i.test(a.s));
    if (i >= 0) { sub(args.slice(i + 1).map((a) => a.s).join(' ')); return true; }
    return false;
  }
  if (prog === 'invoke-expression' || prog === 'iex') {
    const rest = args.filter((a) => !/^-command$/i.test(a.s));
    if (!rest.length || rest.length > 1 || rest.some((a) => a.dyn)) mark(prog); else sub(rest.map((a) => a.s).join(' '));
    return true;
  }
  // Start-Process <file> [-ArgumentList a,b]: readable when both are written out (verify-g4: `Start-Process notepad`
  // was refused). The file and its arguments are judged as the command they start.
  if (['start-process', 'saps', 'start'].includes(prog)) {
    const VALUE = /^-(filepath|f|argumentlist|args|a|workingdirectory|wd|verb|windowstyle|redirectstandard\w+|credential|environment)$/i;
    let file = null, list = null; const pos = [];
    for (let k = 0; k < args.length; k++) {
      const x = args[k];
      if (/^-(filepath|f)$/i.test(x.s)) { file = args[++k]; continue; }
      if (/^-(argumentlist|args|a)$/i.test(x.s)) { list = args[++k]; continue; }
      if (VALUE.test(x.s)) { k++; continue; }
      if (x.s.startsWith('-')) continue;
      pos.push(x);
    }
    file = file || pos[0]; list = list || pos[1];
    const fp = file && !file.dyn ? progName(file.s) : '';
    if (!fp || (list && list.dyn) || SHELLS.has(fp) || PS_SHELLS.has(fp) || ['cmd', 'wsl', 'iex', 'invoke-expression'].includes(fp)) { mark(prog); return true; }
    const words = list ? list.s.split(/[,\s]+/).filter(Boolean) : [];
    res.push({ prog: fp, args: words, argw: words.map((w) => ({ s: w, dyn: false, quoted: false })), sep: c.sep, assigns: [], vdir: state.vdir, redirs: [], ps: true });
    return true;
  }
  if (PS_OPAQUE.has(prog)) { mark(prog); return true; }
  return false;
}

