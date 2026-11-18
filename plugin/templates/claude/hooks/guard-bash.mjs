#!/usr/bin/env node
// Clockwork guard-bash (PreToolUse, matcher "Bash|PowerShell|Monitor"). Managed file: do not edit in a project.
// PowerShell commands (Windows) get the same checks where they apply; see "PowerShell" below for what is refused by
// category instead.
//
// Formats (verified 2026-09-30 against https://code.claude.com/docs/en/hooks.md):
//  - stdin: { session_id, cwd, hook_event_name:"PreToolUse", tool_name:"Bash"|"Monitor", tool_input:{command,...} }
//    Monitor runs a shell command too (tools-reference.md "Monitor tool": same permission rules as Bash), so it is judged
//    the same way; a Monitor call with a WebSocket (`ws`) and no command is not a shell command and passes.
//  - deny: exit 2 + reason on stderr blocks the call; we also print the JSON form
//    { hookSpecificOutput:{ hookEventName:"PreToolUse", permissionDecision:"deny"|"ask", permissionDecisionReason } }
//  - exit 0 with stderr only is invisible to Claude, so a fail-open warning goes out as JSON "systemMessage".
//  - "ask" forces a prompt even in auto mode, so with OVERNIGHT=1 (nobody there to answer) ask becomes deny.
//
// What it does: parses the command like a shell (quotes, heredocs, $(...), backticks, bash -c, eval,
// env/sudo/nohup wrappers, `git -C dir`, && || ; | newline) and judges only real commands.
// Text inside echo/printf/heredoc bodies/commit messages is data and is never judged.
//
// Production commands (see "production commands" below): the built-in table of deploy and publish tools, the project's
// clockwork.json productionPatterns / commands.productionDeploy / productionBranches / deployRemotes, and overnight a
// deploy-like word on an unknown tool. By day a table or project match asks (productionByDay: false turns that off);
// overnight it is denied. Overnight also: any script whose name contains "deploy" (python/node/bash/php … <script>,
// ./deploy-x.sh, npm|pnpm|yarn|bun run <deploy|release|publish script>) unless it is the project's commands.previewDeploy,
// + any interpreter-run script whose content uploads (FTP, SFTP/SCP/rsync, curl -T, WordPress REST writes) or runs a
// deploy-named script, + direct uploads typed as commands: curl -T/--upload-file, curl writes to wp-json/xmlrpc,
// scp/sftp/lftp/ftp, rsync to a remote host, wp --ssh or wp @alias, make/just targets named deploy|release|publish,
// ssh to a non-local host, curl form/data/method writes and wget/HTTPie writes to a remote host, inline -c/-e code
// that uploads or POSTs to a remote URL, and scripts that run a remote command over ssh.
// In a main checkout that other worktrees use, commands that throw away uncommitted work (reset --hard, restore of a
// folder (checked on disk), a registry or PM file, clean -f) are asked about like checkout/switch (denied overnight).
// Any session: a shell write onto a registry file (redirect, sed -i, perl -i, tee, cp/mv/rm) is asked (denied
// overnight): registries are written by registry.mjs only (AGENTS.md hard rule 3).
//
// Not covered (a seatbelt, not a boundary; the permission system and auto mode are the other layers):
// `$VAR add -A` (program unknown), git inside `bash script.sh`, `curl ... | sh`, `node -e 'execSync("git ...")'`,
// git aliases, shell functions, and what a script run by name does (`./up.sh` is not read; `bash up.sh` is: WHY.md).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// iCloud may offload project files ("dataless": size but no blocks). Reading one waits for a download that can last
// forever, and this hook runs before EVERY Bash and Monitor call, so one offloaded file would freeze them all. The kit's
// one check is registry.mjs offloadState (loaded only if registry.mjs itself is local; otherwise the same rule inline).
// This hook reads two kinds of project file: .claude/clockwork.json (loadConfig) and, overnight, the script an
// interpreter runs (uploadingScript). Neither is ever read while offloaded; what happens instead is written there.
const REG_TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'registry.mjs');
const bareOffload = (p) => { try { const s = fs.statSync(p); return s.isFile() && process.platform === 'darwin' && s.size > 0 && s.blocks === 0 ? 'offloaded' : 'local'; } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'missing' : 'unreadable'; } };
let REG = null;
if (bareOffload(REG_TOOL) === 'local') { try { REG = await import(pathToFileURL(REG_TOOL).href); } catch { /* inline rule below */ } }
const offloadState = REG?.offloadState || bareOffload;
const offloadNote = REG?.offloadNote || ((p) => (process.platform === 'darwin' ? `not checked: ${p} is offloaded by iCloud — open it in Finder or run \`brctl download "${p}"\`, then re-run` : `not checked: ${p} is not stored on this disk (a cloud or sync placeholder) — make it available offline, then re-run`));

// Production branches: main and master, the branch <remote>/HEAD points at, plus clockwork.json productionBranches.
// Overnight also these names, which hosts commonly deploy from (deploy-guard-design.md section 2).
const MAIN_BRANCHES = new Set(['main', 'master']);
const NIGHT_BRANCHES = new Set(['production', 'prod', 'release', 'live', 'gh-pages']);
const HOOKED_SUBS = new Set(['commit', 'push', 'merge', 'rebase', 'am', 'cherry-pick', 'revert']);
const MAX_DEPTH = 6;

// ---------------------------------------------------------------- shell parser
// parseShell(src) -> flat list of simple commands in execution order:
//   { words:[{s,dyn,quoted}], assigns:[string], redirs:[{op,target,body,quoted}], sep }
// sep = the operator that came before the command (null | '&&' | '||' | ';' | '\n' | '|' | '&').
export function parseShell(src, initSep = null, depth = 0) {
  const out = [];
  if (depth > MAX_DEPTH) return out;
  parseInto(src, 0, null, out, initSep, depth);
  return out;
}

function parseInto(src, start, closer, out, initSep, depth) {
  const n = src.length;
  let i = start;
  let cmd = { words: [], assigns: [], redirs: [], sep: null };
  let sepForCmd = initSep;
  let w = null;
  let pendingRedir = null;
  const pendingHeredocs = [];

  const ensureWord = () => { if (!w) w = { s: '', dyn: false, quoted: false, assign: false }; };
  // a quote or escape after "NAME=" keeps the word an env assignment (FOO="x y" git ...)
  const markQuoted = () => { if (!w.quoted && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w.s)) w.assign = true; w.quoted = true; };
  const endWord = () => {
    if (!w) return;
    const word = w; w = null;
    if (pendingRedir) {
      pendingRedir.target = word.s;
      pendingRedir.quoted = word.quoted;
      cmd.redirs.push(pendingRedir);
      if (pendingRedir.op === '<<' || pendingRedir.op === '<<-') pendingHeredocs.push(pendingRedir);
      pendingRedir = null;
      return;
    }
    if (cmd.words.length === 0 && (!word.quoted || word.assign) && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(word.s)) cmd.assigns.push(word.s);
    else cmd.words.push(word);
  };
  const finishCmd = (term) => {
    endWord();
    pendingRedir = null;
    if (cmd.words.length || cmd.assigns.length || cmd.redirs.length) {
      cmd.sep = sepForCmd;
      out.push(cmd);
      sepForCmd = term;
      cmd = { words: [], assigns: [], redirs: [], sep: null };
    }
  };
  const readHeredocs = () => {
    while (pendingHeredocs.length) {
      const h = pendingHeredocs.shift();
      const lines = [];
      let pos = i;
      while (pos < n) {
        let e = src.indexOf('\n', pos);
        const line = src.slice(pos, e < 0 ? n : e);
        pos = e < 0 ? n : e + 1;
        const cmp = h.op === '<<-' ? line.replace(/^\t+/, '') : line;
        if (cmp === h.target) break;
        lines.push(line);
      }
      i = pos;
      h.body = lines.join('\n');
      // An unquoted delimiter means the body is expanded: $(...) and backticks inside it DO run.
      if (!h.quoted) scanExpansions(h.body, out, sepForCmd, depth + 1);
    }
  };

  while (i < n) {
    const c = src[i];
    if (c === '\\') {
      if (src[i + 1] === '\n') { i += 2; continue; }
      if (i + 1 < n) { ensureWord(); markQuoted(); w.s += src[i + 1]; i += 2; continue; }
      i++; continue;
    }
    if (c === "'") {
      ensureWord(); markQuoted();
      const j = src.indexOf("'", i + 1);
      const end = j < 0 ? n : j;
      w.s += src.slice(i + 1, end);
      i = end + 1; continue;
    }
    if (c === '"') {
      ensureWord(); markQuoted();
      i = readDouble(src, i + 1, w, out, sepForCmd, depth);
      continue;
    }
    if (c === '$') {
      const d = src[i + 1];
      if (d === "'") { // ANSI-C quoting $'...'
        ensureWord(); markQuoted();
        i += 2;
        while (i < n && src[i] !== "'") {
          if (src[i] === '\\' && i + 1 < n) {
            const e = src[i + 1];
            w.s += e === 'n' ? '\n' : e === 't' ? '\t' : e;
            i += 2;
          } else { w.s += src[i]; i++; }
        }
        i++; continue;
      }
      if (d === '"') { i++; continue; }
      if (d === '(') {
        ensureWord(); w.dyn = true;
        if (src[i + 2] === '(') { w.s += '$((…))'; i = skipArith(src, i + 3); continue; }
        w.s += '$(…)';
        i = parseInto(src, i + 2, ')', out, sepForCmd, depth + 1);
        continue;
      }
      if (d === '{') {
        ensureWord(); w.dyn = true; w.s += '${…}';
        i = skipBraces(src, i + 2); continue;
      }
      if (d !== undefined && /[A-Za-z_0-9@*#?!$-]/.test(d)) {
        ensureWord(); w.dyn = true;
        let j = i + 1;
        if (/[A-Za-z_]/.test(d)) { while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++; } else j++;
        w.s += src.slice(i, j); i = j; continue;
      }
      ensureWord(); w.s += '$'; i++; continue;
    }
    if (c === '`') {
      const { text, end } = readBacktick(src, i + 1);
      ensureWord(); w.dyn = true; w.s += '`…`';
      parseInto(text, 0, null, out, sepForCmd, depth + 1);
      i = end + 1; continue;
    }
    if ((c === '<' || c === '>') && src[i + 1] === '(') {
      ensureWord(); w.dyn = true; w.s += c + '(…)';
      i = parseInto(src, i + 2, ')', out, sepForCmd, depth + 1);
      continue;
    }
    if (c === '<' || c === '>' || (c === '&' && src[i + 1] === '>')) {
      if (w && /^\d+$/.test(w.s) && !w.quoted) w = null; else endWord();
      let op = c; i++;
      if (c === '&') { op = '&>'; i++; if (src[i] === '>') { op += '>'; i++; } }
      else if (c === '>') {
        if (src[i] === '>') { op += '>'; i++; } else if (src[i] === '|') { op += '|'; i++; } else if (src[i] === '&') { op += '&'; i++; }
      } else if (src[i] === '<') {
        op += '<'; i++;
        if (src[i] === '<') { op += '<'; i++; } else if (src[i] === '-') { op += '-'; i++; }
      } else if (src[i] === '&') { op += '&'; i++; } else if (src[i] === '>') { op += '>'; i++; }
      pendingRedir = { op, target: '', body: null, quoted: false };
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue; }
    if (c === '\n') {
      endWord(); finishCmd('\n'); i++;
      readHeredocs();
      continue;
    }
    if (c === ';') {
      endWord(); finishCmd(';'); i++;
      while (src[i] === ';' || src[i] === '&') i++;
      continue;
    }
    if (c === '&') {
      endWord();
      if (src[i + 1] === '&') { finishCmd('&&'); i += 2; } else { finishCmd('&'); i++; }
      continue;
    }
    if (c === '|') {
      endWord();
      if (src[i + 1] === '|') { finishCmd('||'); i += 2; } else if (src[i + 1] === '&') { finishCmd('|'); i += 2; } else { finishCmd('|'); i++; }
      continue;
    }
    if (c === '(') { // a "(" that starts a word is a subshell opener ("time (cmd)", "! (cmd)", "(cmd)"); inside a word it is literal ("f(", "a=(1 2)")
      if (!w) { i++; continue; }
      w.s += c; i++; continue;
    }
    if (c === ')') {
      endWord();
      if (closer === ')') { finishCmd(null); return i + 1; }
      if (!w && cmd.words.length === 0) { i++; continue; }
      finishCmd(null); i++; continue;
    }
    if (c === '#' && !w) {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    ensureWord(); w.s += c; i++;
  }
  finishCmd(null);
  return n;
}

function readDouble(src, i, w, out, sep, depth) {
  const n = src.length;
  while (i < n && src[i] !== '"') {
    const c = src[i];
    if (c === '\\') {
      const d = src[i + 1];
      if (d === '\n') { i += 2; continue; }
      if (d === '$' || d === '`' || d === '"' || d === '\\') { w.s += d; i += 2; continue; }
      w.s += c; i++; continue;
    }
    if (c === '$') {
      const d = src[i + 1];
      if (d === '(') {
        w.dyn = true;
        if (src[i + 2] === '(') { w.s += '$((…))'; i = skipArith(src, i + 3); continue; }
        w.s += '$(…)';
        i = parseInto(src, i + 2, ')', out, sep, depth + 1);
        continue;
      }
      if (d === '{') { w.dyn = true; w.s += '${…}'; i = skipBraces(src, i + 2); continue; }
      if (d !== undefined && /[A-Za-z_]/.test(d)) {
        w.dyn = true;
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
        w.s += src.slice(i, j); i = j; continue;
      }
      w.s += c; i++; continue;
    }
    if (c === '`') {
      const { text, end } = readBacktick(src, i + 1);
      w.dyn = true; w.s += '`…`';
      parseInto(text, 0, null, out, sep, depth + 1);
      i = end + 1; continue;
    }
    w.s += c; i++;
  }
  return i + 1;
}

function readBacktick(src, i) {
  let j = i; let text = '';
  while (j < src.length && src[j] !== '`') {
    if (src[j] === '\\' && (src[j + 1] === '`' || src[j + 1] === '\\' || src[j + 1] === '$')) { text += src[j + 1]; j += 2; continue; }
    text += src[j]; j++;
  }
  return { text, end: j };
}

function skipArith(src, i) { // after "$((" ; returns index after the closing "))"
  let depth = 2;
  while (i < src.length && depth > 0) {
    if (src[i] === '(') depth++; else if (src[i] === ')') depth--;
    i++;
  }
  return i;
}

function skipBraces(src, i) { // after "${" ; returns index after the matching "}"
  let depth = 1;
  while (i < src.length && depth > 0) {
    if (src[i] === '{') depth++; else if (src[i] === '}') depth--;
    i++;
  }
  return i;
}

function scanExpansions(body, out, sep, depth) {
  for (let k = 0; k < body.length; k++) {
    const c = body[k];
    if (c === '\\') { k++; continue; }
    if (c === '$' && body[k + 1] === '(' && body[k + 2] !== '(') { k = parseInto(body, k + 2, ')', out, sep, depth) - 1; continue; }
    if (c === '`') { const { text, end } = readBacktick(body, k + 1); parseInto(text, 0, null, out, sep, depth); k = end; }
  }
}

// ---------------------------------------------------------------- normalising commands
const RESERVED = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '{', '}', '!']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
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
const base = progName;

function skipFlags(words, argFlags = new Set()) {
  let i = 0;
  while (i < words.length && words[i].s.startsWith('-') && words[i].s.length > 1) {
    const f = words[i].s; i++;
    if (f === '--') break;
    if (argFlags.has(f)) i++;
  }
  return words.slice(i);
}

// Returns the words after the wrapper, or null when the command does not run anything (e.g. `command -v`).
function unwrap(prog, words, assigns) {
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
    case 'xargs': return skipFlags(words, new Set(['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a']));
    case 'timeout': { const r = skipFlags(words, new Set(['-s', '-k'])); return r.slice(1); }
    case 'env': {
      let rest = skipFlags(words, new Set(['-u', '-C', '-S', '--unset', '--chdir']));
      while (rest.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[0].s)) { assigns.push(rest[0].s); rest = rest.slice(1); }
      return rest;
    }
    case 'wsl': case 'wsl.exe': return skipFlags(words, new Set(['-d', '--distribution', '-u', '--user', '--cd']));
    case 'npx': case 'bunx': case 'pnpx': return skipFlags(words, new Set(['-p', '--package']));
    case 'pnpm': case 'npm': case 'yarn': case 'bun':
      if (words[0] && ['exec', 'dlx', 'x'].includes(words[0].s)) return skipFlags(words.slice(1));
      // `pnpm wrangler deploy`, `yarn netlify deploy`: a table program run through a package manager's bin folder
      if (prog !== 'npm' && words[0] && !words[0].dyn && !RUNNERS.has(progName(words[0].s)) && TABLE_PROGS.has(progName(words[0].s))) return words;
      return undefined; // not a wrapper
    default: return undefined;
  }
}

function findDashC(args) {
  for (let k = 0; k < args.length; k++) {
    const s = args[k].s;
    if (s === '--') return undefined;
    if (/^-[A-Za-z]+$/.test(s) && s.includes('c')) return args[k + 1] ? args[k + 1].s : undefined;
    if (s === '-o' || s === '+o' || s === '-O' || s === '+O') { k++; continue; }
    if (!s.startsWith('-') && !s.startsWith('+')) return undefined;
  }
  return undefined;
}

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
const PS_SHELLS = new Set(['powershell', 'pwsh']);
const PS_VALUE_OPTS = /^-(executionpolicy|ep|ex|exec|windowstyle|w|workingdirectory|wd|configurationname|outputformat|of|o|inputformat|if|version|v|psconsolefile|settingsfile|custompipename)$/i;
const PS_CD = new Set(['set-location', 'sl', 'chdir', 'push-location']);
const PS_OPAQUE = new Set(['start-process', 'saps', 'start', 'invoke-command', 'icm', 'start-job', 'sajb']);
const PS_WRITERS = { 'set-content': 'all', sc: 'all', 'add-content': 'all', ac: 'all', 'clear-content': 'all', clc: 'all', 'out-file': 'all', 'tee-object': 'all',
  'remove-item': 'all', ri: 'all', del: 'all', erase: 'all', rd: 'all', rmdir: 'all', 'new-item': 'all', ni: 'all', 'move-item': 'all', mi: 'all', move: 'all',
  'rename-item': 'all', ren: 'all', rni: 'all', 'copy-item': 'last', cpi: 'last', copy: 'last' };
const PS_NET_WRITE = /\[(?:System\.)?IO\.(?:File|Directory)\]::(?:Write|Append|Delete|Move|Copy|Replace|Create|Open)\w*/i;
const PS_OPAQUE_TEXT = /\[scriptblock\]::Create|\[(?:System\.)?Diagnostics\.Process\]::Start/i;
const opaque = (what) => `"${what}" runs PowerShell text this guard cannot read, so it could not be checked (git sweeps, deploys, registry writes). Run the command itself instead, written out in full.`;
// In PowerShell: the program, or a marker entry for nested or unreadable text. Returns true when handled.
function psFlatten(prog, args, c, ctx, res, state, depth) {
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
  if (PS_OPAQUE.has(prog)) { mark(prog); return true; }
  return false;
}

// Flattens parsed commands (recursing into bash -c / eval / shell heredocs) into
// entries { prog, args:[string], argw, sep, assigns, vdir }. ctx.powershell: the text came from the PowerShell tool.
// A nested shell (bash -c, eval, cmd /c, iex …) whose output is redirected: the redirect stays on the outer command, so
// it is kept as an entry of its own (":" with the redirects) and checked like any other (verify-g1 N9).
const WRITE_REDIR = /^(>|>>|>\||&>|&>>|\d>|\d>>|<>)$/;
function keepRedirs(c, ctx, res, state) {
  const r = (c.redirs || []).filter((x) => WRITE_REDIR.test(x.op));
  if (r.length) res.push({ prog: ':', args: [], argw: [], sep: c.sep, assigns: [], vdir: state.vdir, redirs: r, ps: !!ctx.powershell });
}
// A command the guard cannot read (its program is a variable, or it is nested past MAX_DEPTH): by day nothing changes;
// overnight it is denied, because what cannot be read cannot be cleared (deploy-guard-design.md section 6.3, verify-g1 N8).
const unreadable = (why, c, state) => ({ prog: '', args: [], argw: [], sep: c ? c.sep : null, assigns: [], vdir: state.vdir, redirs: [], unreadable: why });
function flatten(cmds, ctx, res, state, depth) {
  if (depth > MAX_DEPTH) { res.push(unreadable(`it is nested more than ${MAX_DEPTH} levels deep`, cmds[0], state)); return; }
  for (const c of cmds) {
    let words = c.words.slice();
    const assigns = c.assigns.slice();
    if (state.values) for (const a of assigns) state.values.push(a.slice(a.indexOf('=') + 1));
    while (words.length && !words[0].quoted && RESERVED.has(words[0].s)) words.shift();
    let ok = true;
    for (let guard = 0; guard < 12 && words.length; guard++) {
      if (words[0].dyn) break;
      const p = base(words[0].s);
      const rest = unwrap(p, words.slice(1), assigns);
      if (rest === undefined) break;
      if (rest === null) { ok = false; break; }
      words = rest;
      while (words.length && !words[0].quoted && RESERVED.has(words[0].s)) words.shift();
    }
    if (!ok || !words.length) continue;
    if (words[0].dyn) { res.push(unreadable(`its program is held in a variable (${words[0].s})`, c, state)); continue; }
    let prog = base(words[0].s);
    let args = words.slice(1);
    // `node node_modules/vercel/dist/index.js --prod`: a table tool's own entry file run by an interpreter is that tool
    if (INTERP.has(prog.replace(/[\d.]+$/, '')) && args[0] && !args[0].dyn) {
      const m = /(?:^|[\\/])node_modules[\\/](?:@[^\\/]+[\\/])?([^\\/]+)[\\/]/.exec(args[0].s);
      if (m && TABLE_PROGS.has(progName(m[1]))) { prog = progName(m[1]); args = args.slice(1); }
    }
    if (ctx.powershell) {
      if (PS_CD.has(prog)) prog = 'cd';
      if (psFlatten(prog, args, c, ctx, res, state, depth)) continue;
    }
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
    res.push({ prog, args: args.map((a) => a.s), argw: args, sep: c.sep, assigns, vdir: state.vdir, redirs: c.redirs, ps: !!ctx.powershell });
    if (prog === 'cd' || prog === 'pushd') {
      const t = args.find((a) => !a.s.startsWith('-'));
      if (!t || t.dyn || t.s === '-') state.vdir = null;
      else state.vdir = path.resolve(state.vdir || ctx.cwd, t.s.startsWith('~') ? path.join(os.homedir(), t.s.slice(1)) : t.s);
    }
  }
}

// ---------------------------------------------------------------- git helpers
function parseGit(args) {
  const g = { dirs: [], cfgs: [], sub: null, rest: [] };
  let i = 0;
  const longArg = new Set(['--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source']);
  while (i < args.length) {
    const s = args[i];
    if (s === '-C') { g.dirs.push(args[i + 1] || ''); i += 2; continue; }
    if (s === '-c') { g.cfgs.push(args[i + 1] || ''); i += 2; continue; }
    if (s.startsWith('-c') && s.includes('=') && !s.startsWith('--')) { g.cfgs.push(s.slice(2)); i++; continue; }
    if (longArg.has(s)) { i += 2; continue; }
    if (s.startsWith('-')) { i++; continue; }
    break;
  }
  g.sub = args[i] === undefined ? null : args[i];
  g.rest = args.slice(i + 1);
  return g;
}

function scanOpts(rest, { shortArg = '', shortOptional = '', longArg = new Set() } = {}) {
  const flags = []; const pos = [];
  let dd = false;
  for (let i = 0; i < rest.length; i++) {
    const s = rest[i];
    if (dd) { pos.push(s); continue; }
    if (s === '--') { dd = true; continue; }
    if (s.startsWith('--')) {
      const eq = s.indexOf('=');
      const name = eq < 0 ? s : s.slice(0, eq);
      flags.push(name);
      if (eq < 0 && longArg.has(name)) i++;
      continue;
    }
    if (s.length > 1 && s[0] === '-' && !/^-\d/.test(s)) {
      for (let k = 1; k < s.length; k++) {
        const ch = s[k];
        flags.push('-' + ch);
        if (shortArg.includes(ch)) { if (k === s.length - 1) i++; break; }
        if (shortOptional.includes(ch)) break;
      }
      continue;
    }
    pos.push(s);
  }
  return { flags, pos };
}

const isLong = (f, full, min) => f.length >= min && full.startsWith(f);
const isNoVerify = (f) => isLong(f, '--no-verify', 7);
const SWEEP = /^(\.{1,2}\/*|\*|:\/|:\(top\))$/;
const EXCLUDE_ONLY = /^:(\(exclude\)|!|\^)/;

function git(dir, args, timeout = 3000) {
  try {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', timeout, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } });
    if (r.error || r.status !== 0) return null;
    return r.stdout.trim();
  } catch { return null; }
}

function realp(p) { try { return fs.realpathSync(p); } catch { return path.resolve(p); } }

function mainCheckoutWithPeers(dir) {
  const top = git(dir, ['rev-parse', '--show-toplevel']);
  const list = git(dir, ['worktree', 'list', '--porcelain']);
  if (!top || !list) return null;
  const entries = list.split(/\n\s*\n/).map((b) => {
    const lines = b.split('\n');
    const wt = lines.find((l) => l.startsWith('worktree '));
    return wt ? { path: wt.slice(9), prunable: lines.some((l) => l.startsWith('prunable')) } : null;
  }).filter(Boolean);
  if (!entries.length) return null;
  const others = entries.slice(1).filter((e) => !e.prunable).length;
  if (others < 1) return null;
  return realp(top) === realp(entries[0].path) ? { others } : null;
}

function effectiveDir(e, g, ctx) {
  let d = e.vdir || ctx.cwd;
  for (const x of g.dirs) d = path.resolve(d, x);
  return d;
}

// ---------------------------------------------------------------- rules
const REGTOOL = 'node "$CLOCKWORK_TOOLS/registry.mjs"';
const R = {
  addSweep: (what) => `Blocked: "git add ${what}" stages every file in the checkout, including other sessions' unfinished work. Stage exact paths instead: git add <file> <file> && git commit -m "…".`,
  commitAll: 'Blocked: "git commit -a" stages every tracked change, including other sessions\' work. Stage exact paths first: git add <file> <file> && git commit -m "…".',
  noVerify: 'Blocked: git hooks must not be skipped (--no-verify, -n, core.hooksPath, HUSKY=0). Fix what the hook reports, then commit again. If the gate itself is broken, tell the user; do not bypass it.',
  stash: 'Blocked: "git stash" is shared by every worktree and has swallowed other sessions\' files. Commit on your own branch (git add <file> && git commit) or work in your own worktree (claude -w <task>).',
  forceMain: 'Blocked: this push rewrites, overwrites or deletes main, which every session builds on. Push your own branch (git push -u origin <branch>) and open a pull request. If main really needs a rewrite, the user runs it themselves.',
  checkout: (n) => `You are in the main checkout and ${n} other worktree(s) exist. Switching branches here changes the files under every session using this checkout. Work in your own worktree instead: claude -w <task> (or git worktree add .claude/worktrees/<task> -b <branch>).`,
  discard: (t, n) => `"${t}" throws away uncommitted changes in the main checkout, which ${n} other worktree session(s) share, and they cannot be got back. Undo only your own file: git restore -- <exact path>. Work in your own worktree (claude -w <task>).`,
  chain: (t, ps) => (ps
    ? `Blocked: "${t}" runs after ";", a newline, "||" or "&", so it still runs when the step before it failed. In PowerShell run it only when the step before succeeded: <previous step>; if ($?) { ${t} }.`
    : `Blocked: "${t}" runs after ";", a newline, "||" or "&", so it still runs when the step before it failed. Join the steps with &&, e.g. <previous step> && ${t}.`),
  offloadedScript: (t, p) => `Blocked during an overnight run: "${t}" runs ${p}, which iCloud has offloaded, so it could not be checked for uploads to a live server (reading it here could wait forever). Download it first: brctl download "${p}" (or open it in Finder), then run the command again.`,
  overnight: (t, why) => `Blocked during an overnight run: "${t}" changes production or main${why ? ` (${why})` : ''}, and the user is not here to approve it. Queue it instead: ${REGTOOL} mint A --title "<exact one-line change, and why it waits for the user>" (OPEN-ASKS, as the overnight skill says), then carry on with other work. A preview is allowed: push your own branch by name (git push -u origin <branch>), or run exactly clockwork.json commands.previewDeploy.`,
  prodAsk: (t, why) => `"${t}" changes production (${why}). Clockwork asks before each production change by day (AGENTS.md hard rule 1): approve only if the user wants it to run now. See why a command counts: node .claude/hooks/guard-bash.mjs --explain "<command>". To stop these prompts for this project, set "productionByDay": false in .claude/clockwork.json (overnight they are still refused).`,
  unreadable: (why) => `Blocked during an overnight run: this command could not be read (${why}), so it cannot be cleared of a production change and nobody is here to ask. Write the command out in full, with the program named.`,
  cleanup: (t) => `"${t}" deletes finished worktree folders and stops the dev servers running in them. Only the user decides when that happens (AGENTS.md): approve only if the user asked for it in this session. Without --apply it only reports.`,
  stopped: (t) => `Blocked: the overnight stop time has passed (.claude/.state/overnight-stop), so "${t}" does not start. Start no new work: save what you have (git add <file> && git commit), update the registry rows with registry.mjs, and run the handover skill. Reading, \`date\`, git status/log/diff/add/commit/fetch, registry.mjs and the doctor still run.`,
  launchCap: (cap, n) => `Blocked during an overnight run: this night's launch cap of ${cap} agent and workflow launches is used up (${n} so far, counted by the guard from the plan's "Launch cap:"). Start no new agents or workflows: finish the slice in this session or queue the rest for the user (${REGTOOL} mint A --title "…"), then write the handover.`,
  stoppedLaunch: () => 'Blocked: the overnight stop time has passed (.claude/.state/overnight-stop), so no new agent or workflow starts. Save what you have, update the registry rows, and run the handover skill.',
  guardFile: (f) => `Blocked during an overnight run: "${f}" is one of Clockwork's own guard files or something they depend on (.claude/hooks/, .claude/tools/, a settings file, clockwork.json, .codex/hooks.json). Changing it overnight could switch the guards off with nobody there to notice. Queue the change for the user: ${REGTOOL} mint A --title "<exact change to ${f}, and why>", then carry on with other work.`,
  brokenConfig: (f, why, shape) => `Blocked during an overnight run: ${f} ${shape ? 'holds a wrong value' : 'is not valid JSON'} (${why}), so this project's own production rules cannot be read and no command can be cleared. Overnight nobody can fix it, so every command is blocked. Stop the run; the user fixes the file (one stray comma is enough) and starts the night again.`,
  registry: (f) => `"${f}" is a registry file; registries are written only with registry.mjs, under its lock, so parallel sessions never overwrite each other's rows (AGENTS.md hard rule 3). Use it instead: rows ${REGTOOL} mint/append/status, other lines ${REGTOOL} line <FILE> --section "## …" --text "…" [--replace "<old line>"], a duplicate ${REGTOOL} dedupe <ID>. Approve only a hand edit the user asked for.`,
};

// ---------------------------------------------------------------- production commands (Fix 10a)
// Three sources, from deploy-guard-design.md section 2 (cross-check A-4, A-6):
//  1. This table: a known tool in a known production shape. By day: ask once (clockwork.json "productionByDay": false
//     turns the prompt off); overnight: deny. Rows a source page did not confirm are marked `unverified` and act only
//     overnight, like source 3. A row may also mark one shape nightOnly: it changes something, but the text cannot show
//     it is production (a test index, a slot, --no-promote).
//  2. The project: clockwork.json productionPatterns (regexes from the start of the parsed command) and
//     commands.productionDeploy, productionBranches and deployRemotes (git). Additive: no project list switches the
//     table off. notProduction (regexes) and the exact commands.previewDeploy are checked first and clear a command.
//  3. Effect words on a tool the table does not know (sst deploy, gem push, mvn deploy): overnight only.
// Each row: the tool, the programs (after progName), the official CLI page and the date it was read; check(args, env)
// returns null (no opinion), SAFE (preview, dry run or read) or a production verdict. Kit-managed: an upgrade
// refreshes the rows; between upgrades a tool can change a command's meaning (Vercel added --environment=production).
// Not caught (stated in WHY.md): a script run by name (./up.sh), a tool with no verb and no row (surge), and which
// environment a command hits when the text does not say (prisma migrate deploy, kubectl apply, railway up): the
// night denies those whatever they point at.
const READ = '2026-11-17';
const SAFE = { cls: 'safe' };
const prod = (why, more = {}) => ({ cls: 'prod', why, ...more });
const night = (why) => prod(why, { nightOnly: true });
const unv = (why) => prod(`${why}; this shape is not confirmed by the tool's docs, so it is checked overnight only`, { nightOnly: true, unverified: true });
// args helpers: flag present (--x or --x=v; a short flag also glued: -Xv), a flag's value, positional words
const hasF = (a, ...names) => a.some((x) => names.some((nm) => x === nm || x.startsWith(`${nm}=`) || (/^-[A-Za-z]$/.test(nm) && x.startsWith(nm) && x.length > 2 && !x.startsWith('--'))));
function valF(a, ...names) {
  for (let k = 0; k < a.length; k++) {
    for (const nm of names) {
      if (a[k] === nm) return a[k + 1] === undefined ? '' : a[k + 1];
      if (a[k].startsWith(`${nm}=`)) return a[k].slice(nm.length + 1);
      if (/^-[A-Za-z]$/.test(nm) && a[k].startsWith(nm) && a[k].length > 2 && !a[k].startsWith('--')) return a[k].slice(2);
    }
  }
  return undefined;
}
function posOf(a, valueFlags = []) {
  const vf = new Set(valueFlags), out = [];
  for (let k = 0; k < a.length; k++) {
    const x = a[k];
    if (x === '--') { out.push(...a.slice(k + 1)); break; }
    if (x.startsWith('-') && x.length > 1) { if (vf.has(x)) k++; continue; }
    out.push(x);
  }
  return out;
}
const lead = (a) => { const out = []; for (const x of a) { if (x.startsWith('-')) break; out.push(x); } return out; };
const VERCEL_VF = ['--scope', '-S', '--token', '-t', '--cwd', '-A', '--local-config', '-Q', '--global-config', '--team', '--environment', '--target', '-e', '--env', '-b', '--build-env', '-m', '--meta', '--regions', '--archive'];
const VERCEL_READS = new Set(['list', 'ls', 'inspect', 'logs', 'pull', 'link', 'login', 'logout', 'whoami', 'dns', 'domains', 'certs', 'secrets', 'bisect', 'build', 'dev',
  'project', 'projects', 'teams', 'switch', 'help', 'curl', 'open', 'install', 'integration', 'init', 'git', 'telemetry', 'target', 'cache', 'blob', 'api', 'mcp', 'httpstat']);
const KUBE_VF = ['-n', '--namespace', '--context', '-f', '--filename', '-l', '--selector', '-o', '--output', '--kubeconfig', '-c', '--container', '--cluster', '--user', '-k', '--kustomize'];
const remoteFlag = (a) => hasF(a, '--remote', '--linked', '--db-url');
export const PRODUCTION_TABLE = [
  { tool: 'Vercel', progs: ['vercel'], src: 'https://vercel.com/docs/cli/deploy (and /promote, /rollback, /redeploy, /alias, /remove, /env)', read: READ,
    // "--target production" is not on the current deploy page (a legacy spelling, kept); which environment redeploy
    // targets was not confirmed (treated as production). A project's first deployment is always production even
    // without --prod: the command cannot show that.
    check(a) {
      if (hasF(a, '--dry')) return SAFE;
      const p = posOf(a, VERCEL_VF), sub = p[0];
      const envName = valF(a, '--environment') ?? valF(a, '--target');
      const prodFlag = hasF(a, '--prod', '--production') || envName === 'production';
      if (sub === 'promote' || sub === 'rollback') return p[1] === 'status' ? SAFE : prod(`vercel ${sub} changes which deployment serves production`);
      if (sub === 'redeploy') return prod('vercel redeploy deploys again to the environment of the original deployment');
      if (sub === 'alias') return ['ls', 'list'].includes(p[1]) ? SAFE : prod('vercel alias points a domain at a deployment');
      if (sub === 'remove' || sub === 'rm') return prod('vercel remove deletes deployments or a project');
      if (sub === 'env') return ['add', 'rm', 'remove', 'update'].includes(p[1]) ? prod("vercel env changes the project's environment variables") : SAFE;
      if (sub === undefined || sub === 'deploy' || !VERCEL_READS.has(sub)) return prodFlag ? prod('a Vercel production deploy') : SAFE;
      return SAFE;
    } },
  { tool: 'Netlify', progs: ['netlify', 'ntl'], src: 'https://cli.netlify.com/commands/deploy/', read: READ,
    // `-p` (short for --prod) was not confirmed on the page
    check(a) {
      if (posOf(a, ['--dir', '-d', '--site', '-s', '--auth', '--context', '--alias', '--message', '-m', '--functions', '-f'])[0] !== 'deploy') return null;
      return hasF(a, '--prod', '-p', '--prod-if-unlocked') ? prod('a Netlify production deploy (netlify deploy without --prod makes a draft)') : SAFE;
    } },
  { tool: 'Cloudflare Wrangler', progs: ['wrangler'], src: 'https://developers.cloudflare.com/workers/wrangler/commands/ (workers/, pages/, d1/)', read: READ,
    check(a, env) {
      if (hasF(a, '--dry-run')) return SAFE;
      const p = posOf(a, ['--env', '-e', '--config', '-c', '--name', '--branch', '--commit-hash', '--commit-message', '--project-name', '--database', '--command', '--file', '--message', '--tag', '--outdir', '--compatibility-date']);
      const [s0, s1] = p;
      if (s0 === 'deploy') return prod('wrangler deploy publishes the Worker (an --env name cannot be told from production: add a notProduction pattern for a staging one)');
      if (s0 === 'versions') return s1 === 'deploy' ? prod('wrangler versions deploy sends traffic to a version') : s1 === 'upload' ? SAFE : null;
      if (s0 === 'rollback' || s0 === 'delete') return prod(`wrangler ${s0} changes the live Worker`);
      if (s0 === 'secret' && ['put', 'delete', 'bulk'].includes(s1)) return prod('wrangler secret creates a new version and deploys it at once');
      if (s0 === 'd1' && (s1 === 'execute' || (s1 === 'migrations' && p[2] === 'apply'))) return hasF(a, '--remote') ? prod('a D1 command with --remote runs on the live database') : SAFE;
      if (s0 === 'pages' && s1 === 'deploy') {
        const br = valF(a, '--branch');
        return br && !env.isProdBranch(br) ? SAFE : prod('wrangler pages deploy goes to production unless --branch names a non-production branch');
      }
      if (['preview', 'dev', 'tail', 'whoami', 'login', 'types'].includes(s0)) return SAFE;
      return null;
    } },
  { tool: 'Fly.io', progs: ['fly', 'flyctl'], src: 'https://fly.io/docs/flyctl/deploy/', read: READ,
    check(a) {
      const p = posOf(a, ['-a', '--app', '-c', '--config', '--image', '-i', '-r', '--region']);
      if (p[0] === 'deploy') return hasF(a, '--build-only') ? SAFE : prod('fly deploy releases the app named in fly.toml or -a');
      // only the deploy page was read
      if ((p[0] === 'secrets' && ['set', 'unset', 'import'].includes(p[1])) || p[0] === 'scale' || (p[0] === 'machine' && ['update', 'run', 'destroy', 'restart'].includes(p[1])) || p[0] === 'postgres') return unv(`fly ${p.slice(0, 2).join(' ')} changes the running app`);
      return null;
    } },
  { tool: 'Firebase', progs: ['firebase'], src: 'https://firebase.google.com/docs/cli ; https://firebase.google.com/docs/hosting/test-preview-deploy', read: READ,
    check(a) {
      const p = posOf(a, ['--project', '-P', '--only', '--except', '--message', '-m', '--config', '-c', '--token']);
      if (p[0] === 'deploy') return prod('firebase deploy publishes to the project');
      if (p[0] === 'hosting:channel:deploy') return SAFE;
      if (p[0] === 'hosting:clone') return /:live$/.test(p[2] || '') ? prod('hosting:clone onto the live channel') : SAFE;
      if (p[0] === 'functions:delete') return prod('firebase functions:delete removes live functions');
      if (['serve', 'emulators:start', 'emulators:exec'].includes(p[0])) return SAFE;
      return null;
    } },
  { tool: 'Heroku CLI', progs: ['heroku'], src: 'https://devcenter.heroku.com/articles/heroku-cli-commands', read: READ,
    // `git push heroku main` is read by the git rule (a remote on git.heroku.com)
    check(a) {
      const p = posOf(a, ['-a', '--app', '-r', '--remote']);
      if (['container:release', 'pipelines:promote', 'releases:rollback', 'config:set', 'config:unset', 'ps:scale', 'pg:reset', 'pg:push', 'apps:destroy', 'run'].includes(p[0])) return prod(`heroku ${p[0]} changes the live app`);
      return p[0] ? SAFE : null;
    } },
  { tool: 'Render', progs: ['render'], src: 'https://render.com/docs/cli', read: READ,
    check(a) {
      const p = posOf(a, ['-o', '--output']);
      if (p[0] === 'deploys' && p[1] === 'create') return prod('render deploys create deploys the service');
      if (['psql', 'ssh', 'restart'].includes(p[0])) return unv(`render ${p[0]} reaches the live service`);
      return p[0] ? SAFE : null;
    } },
  { tool: 'Railway', progs: ['railway'], src: 'https://docs.railway.com/cli', read: READ,
    // the target environment is linked state or -e; how the linked environment is resolved was not read
    check(a) {
      const p = posOf(a, ['-e', '--environment', '-s', '--service', '-p', '--project']);
      if (['up', 'redeploy', 'down'].includes(p[0])) return prod(`railway ${p[0]} changes the linked environment`);
      if (p[0] === 'deploy' && hasF(a, '--template', '-t')) return prod('railway deploy --template creates services');
      if (p[0] === 'environment' && p[1] === 'delete') return prod('railway environment delete');
      if (p[0] === 'domain') return !p[1] || ['list', 'status'].includes(p[1]) ? SAFE : prod('railway domain changes a live domain');
      if (p[0] === 'run') return unv('railway run starts a local command with the linked environment\'s variables');
      return p[0] ? SAFE : null;
    } },
  { tool: 'AWS CDK', progs: ['cdk'], src: 'https://docs.aws.amazon.com/cdk/v2/guide/ref-cli-cmd-deploy.html', read: READ,
    check(a) {
      const p = posOf(a, ['--method', '--profile', '-c', '--context', '--app', '-a', '--require-approval', '--parameters', '--outputs-file']);
      if (p[0] === 'deploy') return valF(a, '--method') === 'prepare-change-set' ? SAFE : prod('cdk deploy changes the stack');
      if (p[0] === 'destroy') return prod('cdk destroy deletes the stack');
      return ['diff', 'synth', 'synthesize', 'ls', 'list', 'doctor', 'bootstrap'].includes(p[0]) ? SAFE : null;
    } },
  { tool: 'AWS SAM', progs: ['sam'], src: 'https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/sam-cli-command-reference-sam-deploy.html', read: READ,
    check(a) {
      if (a[0] !== 'deploy') return a[0] ? SAFE : null;
      return hasF(a, '--no-execute-changeset') ? SAFE : prod('sam deploy changes the stack');
    } },
  { tool: 'AWS Amplify', progs: ['ampx', 'amplify'], src: 'https://docs.amplify.aws/react/reference/cli-commands/ ; https://docs.amplify.aws/gen1/react/tools/cli/commands/', read: READ,
    check(a, env) {
      const p = posOf(a, ['--branch', '--app-id', '--profile']);
      if (env.prog === 'ampx') return p[0] === 'pipeline-deploy' ? prod('ampx pipeline-deploy deploys the branch') : p[0] ? SAFE : null;
      return ['push', 'publish', 'delete'].includes(p[0]) ? prod(`amplify ${p[0]} changes the cloud backend`) : p[0] ? SAFE : null;
    } },
  { tool: 'AWS CLI', progs: ['aws'], src: 'https://docs.aws.amazon.com/cli/latest/reference/s3/sync.html ; https://docs.aws.amazon.com/cli/latest/reference/cloudformation/deploy.html', read: READ,
    // Only s3 sync and cloudformation deploy were read. Every other verb that is not describe/list/get/help/wait is
    // treated as a change overnight: a convention, not a documented guarantee.
    check(a) {
      const p = posOf(a, ['--profile', '--region', '--output', '--endpoint-url', '--query', '--cli-input-json', '--color', '--exclude', '--include', '--acl', '--storage-class', '--cache-control', '--content-type', '--stack-name', '--template-file', '--parameter-overrides', '--capabilities', '--s3-bucket', '--function-name', '--zip-file']);
      const [svc, verb] = p;
      if (!svc || ['configure', 'sso', 'help', 'sts'].includes(svc)) return SAFE;
      if (svc === 's3') {
        if (['sync', 'cp', 'mv'].includes(verb)) return hasF(a, '--dryrun') ? SAFE : /^s3:\/\//.test(p[p.length - 1] || '') ? prod(`aws s3 ${verb} writes to an S3 bucket`) : SAFE;
        if (verb === 'rm') return hasF(a, '--dryrun') ? SAFE : prod('aws s3 rm deletes from a bucket');
        if (verb === 'mb' || verb === 'rb') return unv(`aws s3 ${verb} changes buckets`);
        return SAFE;
      }
      if (svc === 'cloudformation' && verb === 'deploy') return hasF(a, '--no-execute-changeset') ? SAFE : prod('aws cloudformation deploy changes the stack');
      if (!verb || /^(describe|list|get|help|wait)/.test(verb)) return SAFE;
      return unv(`aws ${svc} ${verb} changes an AWS resource`);
    } },
  { tool: 'Google Cloud gcloud', progs: ['gcloud'], src: 'https://cloud.google.com/sdk/gcloud/reference/app/deploy ; https://cloud.google.com/sdk/gcloud/reference/run/deploy', read: READ,
    check(a) {
      const l = lead(a);
      if (l[0] === 'app' && l[1] === 'deploy') return hasF(a, '--no-promote') ? night('gcloud app deploy --no-promote still uploads a version to the project') : prod('gcloud app deploy sends all traffic to the new version');
      if (l[0] === 'run' && l[1] === 'deploy') return hasF(a, '--no-traffic') ? night('gcloud run deploy --no-traffic still deploys a revision to the project') : prod('gcloud run deploy');
      return null;
    } },
  { tool: 'Azure CLI', progs: ['az'], src: 'https://learn.microsoft.com/en-us/cli/azure/webapp', read: READ,
    // az containerapp, az staticwebapp and az functionapp beyond config-zip were not read
    check(a) {
      const l = lead(a).join(' ');
      if (l === 'webapp deploy') return valF(a, '--slot', '-s') !== undefined ? night('az webapp deploy to a slot (a slot name does not prove it is not live)') : prod('az webapp deploy');
      if (['webapp up', 'webapp delete', 'webapp deployment slot swap', 'functionapp deployment source config-zip'].includes(l)) return prod(`az ${l}`);
      return null;
    } },
  { tool: 'Azure Developer CLI', progs: ['azd'], src: 'https://learn.microsoft.com/en-us/azure/developer/azure-developer-cli/reference', read: READ,
    check(a) {
      const s = lead(a)[0];
      if (!['up', 'deploy', 'provision', 'down'].includes(s)) return s ? SAFE : null;
      return hasF(a, '--preview') ? SAFE : prod(`azd ${s} changes the Azure environment`);
    } },
  { tool: 'Azure Functions Core Tools', progs: ['func'], src: 'https://learn.microsoft.com/en-us/azure/azure-functions/functions-core-tools-reference', read: READ,
    check(a) {
      if (lead(a).slice(0, 3).join(' ') !== 'azure functionapp publish') return null;
      return valF(a, '--slot') !== undefined ? night('func publish to a slot') : prod('func azure functionapp publish');
    } },
  { tool: 'Azure Static Web Apps CLI', progs: ['swa'], src: 'https://azure.github.io/static-web-apps-cli/docs/cli/swa-deploy/', read: READ,
    check(a) {
      if (a[0] !== 'deploy') return null;
      return valF(a, '--env') === 'production' ? prod('swa deploy --env production') : SAFE;
    } },
  { tool: 'kubectl', progs: ['kubectl'], src: 'https://kubernetes.io/docs/reference/kubectl/generated/kubectl_apply/', read: READ,
    // only apply was read; the other changing verbs come from general knowledge. The cluster is the current context,
    // not in the command.
    check(a) {
      const dry = valF(a, '--dry-run');
      if (dry !== undefined && dry !== 'none') return SAFE;
      const p = posOf(a, KUBE_VF);
      if (p[0] === 'apply') return prod('kubectl apply changes the cluster of the current context');
      if (['delete', 'patch', 'replace', 'scale', 'create', 'edit', 'drain', 'cordon', 'set', 'label', 'annotate', 'taint', 'autoscale', 'expose'].includes(p[0]) || (p[0] === 'rollout' && ['restart', 'undo'].includes(p[1]))) return unv(`kubectl ${p[0]} changes the cluster`);
      return p[0] ? SAFE : null;
    } },
  { tool: 'Helm', progs: ['helm'], src: 'https://helm.sh/docs/helm/helm_upgrade/ (and helm_install, helm_rollback)', read: READ,
    check(a) {
      const s = posOf(a, ['-f', '--values', '--set', '--set-string', '-n', '--namespace', '--version', '--kube-context', '--timeout', '--repo'])[0];
      if (!['upgrade', 'install', 'rollback', 'uninstall', 'delete'].includes(s)) return s ? SAFE : null;
      const dry = valF(a, '--dry-run');
      if (dry !== undefined && dry !== 'none') return SAFE;
      if (s === 'uninstall' || s === 'delete') return unv(`helm ${s} removes a release`);
      return prod(`helm ${s} changes a release`);
    } },
  { tool: 'Terraform', progs: ['terraform', 'tofu'], src: 'https://developer.hashicorp.com/terraform/cli/commands/apply (and /destroy)', read: READ,
    // import, state rm|mv|push, taint and workspace were not read
    check(a) {
      const p = posOf(a.filter((x) => !x.startsWith('-chdir')), ['-var', '-var-file', '-target', '-out', '-state', '-parallelism']);
      if (p[0] === 'apply' || p[0] === 'destroy') return prod(`terraform ${p[0]} changes the infrastructure it is pointed at`);
      if (p[0] === 'import' || p[0] === 'taint' || p[0] === 'untaint' || (p[0] === 'state' && ['rm', 'mv', 'push', 'replace-provider'].includes(p[1])) || (p[0] === 'workspace' && p[1] === 'delete')) return unv(`terraform ${p.slice(0, 2).join(' ')} changes state`);
      return p[0] ? SAFE : null;
    } },
  { tool: 'Pulumi', progs: ['pulumi'], src: 'https://www.pulumi.com/docs/iac/cli/commands/pulumi_up/', read: READ,
    check(a) {
      const s = posOf(a, ['-s', '--stack', '-C', '--cwd', '-m', '--message', '-t', '--target'])[0];
      if (s === 'up' || s === 'update') return prod('pulumi up changes the stack');
      if (['destroy', 'refresh', 'import', 'cancel'].includes(s)) return unv(`pulumi ${s} changes the stack`);
      return s ? SAFE : null;
    } },
  { tool: 'npm', progs: ['npm'], src: 'https://docs.npmjs.com/cli/v11/commands/npm-publish', read: READ,
    check(a) {
      const s = posOf(a, ['--workspace', '-w', '--tag', '--access', '--registry', '--otp'])[0];
      if (s === 'publish') return hasF(a, '--dry-run') ? SAFE : prod('npm publish publishes the package to the registry');
      if (s === 'unpublish' || s === 'deprecate') return unv(`npm ${s} changes a published package`);
      return null;
    } },
  { tool: 'pnpm', progs: ['pnpm'], src: 'https://pnpm.io/cli/publish', read: READ,
    check(a) {
      if (posOf(a, ['--filter', '-F', '-C', '--dir', '--tag', '--access', '--registry', '--otp'])[0] !== 'publish') return null;
      return hasF(a, '--dry-run') ? SAFE : prod('pnpm publish publishes the package to the registry');
    } },
  { tool: 'Yarn', progs: ['yarn'], src: 'https://yarnpkg.com/cli/npm/publish ; https://classic.yarnpkg.com/en/docs/cli/publish', read: READ,
    check(a) {
      const p = posOf(a, ['--tag', '--access', '--otp', '--new-version']);
      if (p[0] === 'npm' && p[1] === 'publish') return hasF(a, '-n', '--dry-run') ? SAFE : prod('yarn npm publish publishes the package');
      if (p[0] === 'publish') return prod('yarn publish publishes the package');
      return null;
    } },
  { tool: 'PyPI (twine)', progs: ['twine'], src: 'https://twine.readthedocs.io/en/stable/', read: READ,
    check(a) {
      if (a[0] !== 'upload') return a[0] ? SAFE : null;
      const testIdx = /testpypi/i.test(valF(a, '-r', '--repository') || '') || /test\.pypi\.org/.test(valF(a, '--repository-url') || '');
      return testIdx ? night('twine upload to the test index is still an upload') : prod('twine upload publishes to PyPI');
    } },
  { tool: 'PyPI (uv)', progs: ['uv'], src: 'https://docs.astral.sh/uv/guides/package/ ; https://docs.astral.sh/uv/reference/cli/', read: READ,
    check(a) {
      if (a[0] !== 'publish') return null;
      if (hasF(a, '--dry-run')) return SAFE;
      return /test/i.test(`${valF(a, '--index') || ''} ${valF(a, '--publish-url') || ''}`) ? night('uv publish to a test index is still an upload') : prod('uv publish publishes to PyPI');
    } },
  { tool: 'Cargo', progs: ['cargo'], src: 'https://doc.rust-lang.org/cargo/commands/cargo-publish.html', read: READ,
    check(a) {
      const s = posOf(a, ['-p', '--package', '--registry', '--token', '--target', '-j', '--jobs'])[0];
      if (s === 'publish') return hasF(a, '--dry-run', '-n') ? SAFE : prod('cargo publish publishes the crate');
      if (s === 'yank') return unv('cargo yank changes a published crate');
      return null;
    } },
  { tool: 'Docker', progs: ['docker', 'podman'], src: 'https://docs.docker.com/reference/cli/docker/image/push/ ; https://docs.docker.com/reference/cli/docker/buildx/build/', read: READ,
    // A push is a publish, not always a deploy (the registry may be a dev one): add a notProduction pattern for it.
    // compose push and manifest push were not read.
    check(a) {
      const p = posOf(a, ['-t', '--tag', '-f', '--file', '--platform', '--build-arg', '-o', '--output', '--target', '--cache-from', '--cache-to', '--label', '--secret', '-c', '--context', '-H', '--host']);
      if (p[0] === 'push' || (p[0] === 'image' && p[1] === 'push')) return prod('docker push publishes an image to a registry');
      if ((p[0] === 'buildx' && p[1] === 'build') || p[0] === 'build') return hasF(a, '--push') || /type=registry/.test(valF(a, '--output', '-o') || '') ? prod('docker build --push publishes the image') : SAFE;
      if ((p[0] === 'compose' && p.includes('push')) || (p[0] === 'manifest' && p[1] === 'push')) return unv(`docker ${p[0]} push publishes images`);
      return null;
    } },
  { tool: 'GitHub CLI', progs: ['gh'], src: 'https://cli.github.com/manual/gh_pr_merge (and gh_release_create, gh_workflow_run, gh_api)', read: READ,
    check(a) {
      const p = posOf(a, ['-R', '--repo', '-X', '--method', '-f', '-F', '--field', '--raw-field', '--input', '-H', '--header', '-t', '--title', '-n', '--notes', '-b', '--body', '-m', '--match-head-commit', '--subject', '--target', '-r', '--ref', '--jq', '-q', '--template']);
      if (p[0] === 'pr' && p[1] === 'merge') return prod('gh pr merge merges into the base branch');
      if (p[0] === 'release' && p[1] === 'create') return hasF(a, '--draft', '-d') ? SAFE : prod('gh release create publishes a release');
      if (p[0] === 'workflow' && p[1] === 'run') return prod('gh workflow run can start any workflow, a deploy among them');
      if (p[0] === 'api') {
        const m = valF(a, '-X', '--method');
        if (m !== undefined) return m.toUpperCase() === 'GET' ? SAFE : prod(`gh api ${m.toUpperCase()} writes to GitHub`);
        return hasF(a, '-f', '-F', '--field', '--raw-field', '--input') ? prod('gh api with fields sends a POST') : SAFE;
      }
      if ((p[0] === 'release' && p[1] === 'edit') || (['secret', 'variable'].includes(p[0]) && p[1] === 'set') || (p[0] === 'repo' && p[1] === 'delete')) return unv(`gh ${p[0]} ${p[1]}`);
      return SAFE;
    } },
  { tool: 'Supabase CLI', progs: ['supabase'], src: 'https://supabase.com/docs/reference/cli/supabase-db-push', read: READ,
    // The meaning of `db push` changed between versions: v3 pushes to the local database unless --remote; an older CLI
    // pushes to the linked project (assumption). So a bare `db push` counts as production unless --local or --dry-run.
    check(a) {
      const p = posOf(a, ['--db-url', '--project-ref', '-p', '--password', '--workdir']);
      const [s0, s1] = p;
      if (s0 === 'db' && s1 === 'push') return hasF(a, '--dry-run', '--local') ? SAFE : prod('supabase db push reaches the linked project unless --local (older CLIs push there by default)');
      if (s0 === 'db' && s1 === 'reset') return remoteFlag(a) ? prod('supabase db reset on the remote database drops every user schema') : SAFE;
      if (s0 === 'migration' && ['up', 'repair'].includes(s1)) return remoteFlag(a) ? prod(`supabase migration ${s1} on the remote database`) : SAFE;
      if ((s0 === 'functions' && s1 === 'deploy') || (s0 === 'secrets' && ['set', 'unset'].includes(s1)) || (s0 === 'config' && s1 === 'push')) return prod(`supabase ${s0} ${s1} changes the linked project`);
      return s0 ? SAFE : null;
    } },
  { tool: 'Prisma', progs: ['prisma'], src: 'https://www.prisma.io/docs/orm/reference/prisma-cli-reference', read: READ,
    // the database comes from the Prisma config or the environment, not the command
    check(a) {
      const [s0, s1] = posOf(a, ['--schema', '--url', '--file']);
      if (s0 === 'migrate' && s1 === 'deploy') return prod('prisma migrate deploy applies migrations to the configured database ("primarily used in non-development environments")');
      if ((s0 === 'db' && (s1 === 'push' || s1 === 'execute')) || (s0 === 'migrate' && s1 === 'reset')) return night(`prisma ${s0} ${s1} changes whatever database it is pointed at`);
      return s0 ? SAFE : null;
    } },
  { tool: 'WP-CLI', progs: ['wp'], src: 'https://make.wordpress.org/cli/handbook/guides/running-commands-remotely/ ; https://make.wordpress.org/cli/handbook/references/config/', read: READ,
    check(a, env) {
      const ssh = valF(a, '--ssh');
      if (ssh !== undefined) return /^(docker|docker-compose|docker-compose-run|vagrant):/.test(ssh) ? SAFE : prod(`wp --ssh runs on ${ssh || 'a remote site'}`);
      if (hasF(a, '--http')) return prod('wp --http runs on a remote site');
      if (a.some((x) => /^@[\w.-]+$/.test(x))) return prod(`wp ${a.find((x) => /^@/.test(x))} runs on a remote site`);
      if (env.wpConfigSsh()) return prod('wp-cli.yml sets ssh:, so every wp command runs on the remote site');
      return SAFE;
    } },
];
export const TABLE_PROGS = new Set(PRODUCTION_TABLE.flatMap((r) => r.progs));
const TABLE_BY_PROG = new Map(PRODUCTION_TABLE.flatMap((r) => r.progs.map((p) => [p, r])));
// The table's verdict on one command: null, or { cls, why, nightOnly, unverified, row }.
export function tableVerdict(e, env) {
  const row = TABLE_BY_PROG.get(e.prog);
  if (!row) return null;
  const v = row.check(e.args, { ...env, prog: e.prog });
  return v ? { ...v, row } : { cls: 'safe', row };
}
// Source 3, overnight only: a tool the table does not know, with an effect word among its first three words.
// Left out on purpose: migrate (rails db:migrate, alembic and prisma migrate dev run against the local database), git
// (its own rule), flags (cargo build --release is not a release), and programs that only read or handle files.
const EFFECT_WORD = /^(deploy|publish|release|promote|rollback|apply|destroy|upload|push)$/;
const RUNNER_LOCAL = new Set(['run', 'run-script', 'test', 't', 'install', 'i', 'add', 'ci', 'remove', 'rm', 'uninstall', 'update', 'up', 'upgrade', 'exec', 'x', 'dlx',
  'create', 'init', 'build', 'start', 'dev', 'why', 'ls', 'list', 'outdated', 'audit', 'link', 'pack', 'version', 'view', 'info', 'config', 'cache', 'help']);
const NO_EFFECT = new Set(['git', 'make', 'just', 'find', 'touch', 'mkdir', 'rm', 'rmdir', 'mv', 'cp', 'ln', 'chmod', 'chown', 'open', 'code', 'vim', 'vi', 'nano', 'emacs',
  'sed', 'awk', 'tee', 'curl', 'wget', 'http', 'https', 'xh', 'ssh', 'scp', 'rsync', 'sleep', 'kill', 'pkill', 'ps', 'lsof', 'man', 'help', 'claude', 'brctl', 'xargs',
  'node', 'python', 'python3', 'ruby', 'perl', 'php', 'deno', 'bash', 'sh', 'zsh', 'pwsh', 'powershell', 'cmd', 'write-output', 'write-host', 'select-string']);
export function effectWord(e) {
  if (!e.prog || TABLE_PROGS.has(e.prog) || NO_EFFECT.has(e.prog) || SHELL_READERS.has(e.prog) || PS_READERS.has(e.prog) || INTERP.has(e.prog.replace(/[\d.]+$/, ''))) return null;
  if (/\.(sh|py|js|mjs|cjs|ts|rb|php|pl)$/.test(e.prog)) return null; // a script run by name: isDeployScript reads its name
  const first = e.args.slice(0, 3).filter((x) => !x.startsWith('-'));
  if (RUNNERS.has(e.prog) && RUNNER_LOCAL.has(first[0])) return null;
  const w = first.find((x) => x.split(':').some((part) => EFFECT_WORD.test(part)));
  return w ? `"${w}" on ${e.prog}, a tool Clockwork has no rule for` : null;
}

const INTERP = new Set(['python', 'node', 'bash', 'sh', 'zsh', 'php', 'ruby', 'perl', 'deno', 'bun', 'tsx', 'ts-node']);
const RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
// A script named for deploying (deploy-theme-ftp.py, deploy_rooms_guarded.py, ./deploy.sh, npm run deploy:prod).
export function isDeployScript(e) {
  const bn = (w) => path.basename(String(w || ''));
  const words = [e.prog];
  if (INTERP.has(bn(e.prog).replace(/[\d.]+$/, ''))) words.push(e.args.find((a) => !a.startsWith('-')));
  if (words.some((w) => w && /deploy/i.test(bn(w)))) return true;
  if (RUNNERS.has(e.prog)) {
    const a = e.args.filter((x) => !x.startsWith('-'));
    const name = a[0] === 'run' || a[0] === 'run-script' ? a[1] : e.prog !== 'npm' ? a[0] : null;
    if (name && /deploy|release|publish/i.test(name) && !/preview|staging|dev\b/i.test(name)) return true;
  }
  return false;
}
// Overnight only: a script not named for deploying can still upload to a live server (an FTP patch script, a REST
// push). The script file is read (first 512 KB) and judged by what it does. Returns the reason, or null.
const UPLOAD_SIGNS = [
  [/\bstorbinary\s*\(|\bFTP_TLS\b|\bftplib\b/, 'an FTP upload'],
  [/\bparamiko\b|\bpysftp\b|^\s*(?:lftp|sftp|scp)\s|\brsync\b[^\n]*\s[\w.-]+@[\w.-]+:/m, 'an SFTP/SCP/rsync upload'],
  [/\bcurl\b[^\n]*(?:\s-T\s|--upload-file)/, 'a curl upload'],
  [/['"\s/]deploy[\w.-]*\.(?:py|sh|js|mjs|php|rb)\b/i, 'a call to a deploy script'],
  // Each option's argument may not start with "-", so a line has one way to match: no exponential backtracking on a
  // crafted line of many options (cross-check A-17: 37 tokens took 8 s before, past the hook timeout).
  [/^[ \t]*(?:\w+=\S*[ \t]+)*ssh[ \t]+(?:-\S+[ \t]+(?:[^\s-]\S*[ \t]+)?)*[\w.-]*@?[\w.-]+[ \t]+\S/m, 'an ssh remote command'],
];
const REST_WRITE = /\brequests\.(?:post|put|patch|delete)\s*\(|method\s*[=:]\s*['"](?:POST|PUT|PATCH|DELETE)['"]|\s-X\s*(?:POST|PUT|PATCH|DELETE)\b/;
// The script file an interpreter runs (python3 x.py, bash up.sh …), resolved; null when no interpreter is named in
// front of it (./up.sh run by name is not read: a limit WHY.md states).
function scriptOf(e, cwd) {
  if (!INTERP.has(path.basename(String(e.prog || '')).replace(/[\d.]+$/, ''))) return null;
  const arg = e.args.find((a) => !a.startsWith('-'));
  return arg ? path.resolve(e.vdir || cwd || process.cwd(), arg) : null;
}
// Overnight: that script, when iCloud has offloaded it (never read: evaluate() denies the command, see R.offloadedScript).
export function offloadedScript(e, cwd) {
  const p = scriptOf(e, cwd);
  return p && offloadState(p) === 'offloaded' ? p : null;
}
export function uploadingScript(e, cwd) {
  const p = scriptOf(e, cwd);
  if (!p || offloadState(p) === 'offloaded') return null;
  const arg = e.args.find((a) => !a.startsWith('-'));
  let text;
  try {
    const fd = fs.openSync(p, 'r'); const buf = Buffer.alloc(512 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
    text = buf.toString('utf8', 0, n);
  } catch { return null; }
  for (const [re, what] of UPLOAD_SIGNS) if (re.test(text)) return `${path.basename(arg)} contains ${what}`;
  if (/wp-json/.test(text) && REST_WRITE.test(text)) return `${path.basename(arg)} writes through the WordPress REST API`;
  return null;
}
// Overnight only: an upload typed as a command, not inside a script. Returns what it is, or null.
const LOCAL_HOST = /^(?:localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0|[\w.-]+\.(?:local|test|localhost))$/i;
const hostOf = (u) => { const m = /^[a-z][\w+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]*\]|[^/:?#]+)/i.exec(u); return m ? m[1] : null; };
const REMOTE_TARGET = /^(?:[\w.-]+@)?[\w.-]+:(?!\/\/)/; // user@host:path or host:path (rsync, scp)
export function directUpload(e) {
  const a = e.args, bn = path.basename(String(e.prog || ''));
  if (bn === 'curl') {
    const urls = a.filter((x) => /^[a-z][\w+.-]*:\/\//i.test(x)), remote = urls.some((u) => { const h = hostOf(u); return h && !LOCAL_HOST.test(h); });
    if (!remote) return null;
    if (a.some((x) => x === '-T' || x === '--upload-file' || /^-T./.test(x) || x.startsWith('--upload-file='))) return 'a curl upload';
    if (/^(?:s?ftp|scp|sftp):/i.test(urls[0] || '')) return 'an FTP upload';
    const method = a.some((x, k) => (x === '-X' || x === '--request') && /^(POST|PUT|PATCH|DELETE)$/i.test(a[k + 1] || '')) || a.some((x) => /^-X(POST|PUT|PATCH|DELETE)$/i.test(x) || /^--request=(POST|PUT|PATCH|DELETE)$/i.test(x));
    const data = a.some((x) => /^(-d|-F|--data(-raw|-binary|-urlencode)?|--form|--json)(=|$)/.test(x) || /^-[dF]./.test(x));
    if ((method || data) && urls.some((u) => /\/wp-json\/|xmlrpc\.php/i.test(u))) return 'a WordPress REST/XML-RPC write';
    return remoteWrite(e);
  }
  if (['scp', 'sftp', 'lftp', 'ftp', 'ncftpput'].includes(bn)) return `${bn} (a file transfer to another machine)`;
  if (bn === 'rsync' && a.some((x) => !x.startsWith('-') && (REMOTE_TARGET.test(x) || /^rsync:\/\//.test(x)))) return 'rsync to a remote host';
  if (bn === 'wp' && a.some((x) => /^--ssh(=|$)/.test(x) || /^--http(=|$)/.test(x) || /^@[\w.-]+$/.test(x))) return 'WP-CLI on a remote site (--ssh, --http or @alias)';
  if ((bn === 'make' || bn === 'just') && a.some((x) => !x.startsWith('-') && !x.includes('=') && /deploy|release|publish/i.test(x) && !/preview|staging|dev\b/i.test(x))) return `a ${bn} target named for deploying`;
  return remoteWrite(e);
}
// Round 3: typed commands that change another machine without an upload word: a remote command over ssh (a WordPress
// deploy by `git pull` on the server), curl form/data/method writes, wget --post-*, HTTPie writes, and inline code
// (python -c, node -e, php -r …) that uploads or sends a POST/PUT/PATCH/DELETE to a remote URL.
const SSH_ARG = new Set(['-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w', '-B', '-P']);
const WRITE_METHOD = /^(POST|PUT|PATCH|DELETE)$/i;
const remoteUrl = (x) => { const h = /^[a-z][\w+.-]*:\/\//i.test(x) ? hostOf(x) : null; return !!h && !LOCAL_HOST.test(h); };
const INLINE_FLAG = { python: ['-c'], node: ['-e', '--eval', '-p', '--print'], bun: ['-e', '--eval'], deno: ['eval'], php: ['-r'], ruby: ['-e'], perl: ['-e', '-E'], bash: ['-c'], sh: ['-c'], zsh: ['-c'] };
function remoteWrite(e) {
  const a = e.args, bn = path.basename(String(e.prog || ''));
  if (bn === 'ssh' || bn === 'mosh') {
    let k = 0; while (k < a.length && a[k].startsWith('-')) { if (SSH_ARG.has(a[k])) k++; k++; }
    const host = (a[k] || '').replace(/^[^@]*@/, '');
    if (host && !LOCAL_HOST.test(host) && !/^(github\.com|gitlab\.com|bitbucket\.org|ssh\.dev\.azure\.com)$/i.test(host)) return `${bn} to ${host}${a.length > k + 1 ? ' running a remote command' : ''} (it can change the live server)`;
    return null;
  }
  if (bn === 'curl' && a.some(remoteUrl)) {
    const method = a.some((x, k) => (x === '-X' || x === '--request') && WRITE_METHOD.test(a[k + 1] || '')) || a.some((x) => /^-X(POST|PUT|PATCH|DELETE)$/i.test(x) || /^--request=(POST|PUT|PATCH|DELETE)$/i.test(x));
    const data = a.some((x) => /^(-d|-F|--data(-raw|-binary|-urlencode|-ascii)?|--form(-string)?|--json)(=|$)/.test(x) || /^-[dF]./.test(x));
    if (method || data) return 'a curl write (form, data or a POST/PUT/PATCH/DELETE) to a remote host';
  }
  if (bn === 'wget' && a.some(remoteUrl) && a.some((x) => /^--post-(data|file)(=|$)/.test(x) || /^--method=(POST|PUT|PATCH|DELETE)$/i.test(x) || /^--body-(data|file)(=|$)/.test(x))) return 'a wget write to a remote host';
  if (['http', 'https', 'xh', 'xhs'].includes(bn)) {
    const pos = a.filter((x) => !x.startsWith('-'));
    const url = pos.find((x) => /^[a-z][\w+.-]*:\/\//i.test(x) || /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(x) || /^:\d/.test(x)) || '';
    const host = hostOf(/^[a-z][\w+.-]*:\/\//i.test(url) ? url : `http://${url}`);
    const writes = WRITE_METHOD.test(pos[0] || '') || pos.some((x) => x !== url && /^[^=:\s]+(:=|=|@)/.test(x));
    if (host && !LOCAL_HOST.test(host) && !/^:\d/.test(url) && writes) return `an HTTPie write to ${host}`;
  }
  const lang = path.basename(String(e.prog || '')).replace(/[\d.]+$/, '');
  const flags = INLINE_FLAG[lang];
  if (flags) {
    const i = a.findIndex((x) => flags.includes(x));
    const code = i >= 0 ? a[i + 1] || '' : '';
    if (code) {
      for (const [re, what] of UPLOAD_SIGNS) if (re.test(code)) return `inline ${lang} code with ${what}`;
      const urls = code.match(/https?:\/\/[^\s'"`)]+/g) || [];
      if (urls.some(remoteUrl) && (REST_WRITE.test(code) || /\b(?:urlopen|Request)\s*\([^)]*data\s*=/.test(code))) return `inline ${lang} code that writes to a remote URL`;
    }
  }
  return null;
}

// Hard rule 3: registry files are written only by registry.mjs (under its lock). A shell write onto one (redirect,
// sed -i, perl -i, awk -i inplace, tee, cp/rsync/dd onto it, mv from or onto it, rm, inline python/node code that
// writes it) is asked about by day and denied overnight. Returns the file, or null.
const WRITERS = { tee: 'all', cp: 'last', mv: 'all', install: 'last', rsync: 'last', ditto: 'last', rm: 'all', unlink: 'all', truncate: 'all',
  sed: 'inplace', gsed: 'inplace', perl: 'inplace', awk: 'awk', gawk: 'awk', dd: 'of' };
const REG_NAME_IN_CODE = /[\w./~-]*\b(?:TASKS|CLIENT|CLIENT-REQUESTS|FACTS|MEETING-LOG|OPEN-ASKS|APPROVAL-QUEUE|DOC-MAP|ROUTING)(?:-ARCHIVE)?\.md\b/;
const CODE_WRITES = /open\s*\([^)]*,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+]|\.write_text\s*\(|\.write_bytes\s*\(|\bwrite(?:File|FileSync)?\s*\(|\bappendFile(?:Sync)?\s*\(|\b(?:unlink|rename|remove|truncate|rmSync|move|copy(?:file|2)?|copyFileSync)\s*\(|\bFile\.write|\bBun\.write/;
// extra = other registry file names this project's clockwork.json idPrefixes names (solo mode: DECISIONS.md).
export function registryWrite(e, cwd, regDirName = '.claude', extra = new Set()) {
  const isReg = (p) => {
    if (!p || /[$`]/.test(p)) return null;
    const abs = path.resolve(e.vdir || cwd || process.cwd(), p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);
    const d = path.basename(path.dirname(abs));
    return (REGISTRY_FILE.test(path.basename(abs)) || extra.has(path.basename(abs))) && (d === '.claude' || d === path.basename(regDirName)) ? p : null;
  };
  for (const r of e.redirs || []) if (/^(>|>>|>\||&>|&>>|\d>|\d>>)$/.test(r.op) && isReg(r.target)) return r.target;
  const bn = path.basename(String(e.prog || '')), how = WRITERS[bn] || (e.ps && PS_WRITERS[bn]);
  const flags = INLINE_FLAG[bn.replace(/[\d.]+$/, '')];
  if (flags) { // python3 -c "open('.claude/TASKS.md','w')…", node -e "fs.writeFileSync('.claude/TASKS.md', …)"
    const i = e.args.findIndex((x) => flags.includes(x)), code = i >= 0 ? e.args[i + 1] || '' : '';
    const m = REG_NAME_IN_CODE.exec(code) || [...extra].map((n) => new RegExp(`[\\w./~-]*\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).exec(code)).find(Boolean);
    if (m && CODE_WRITES.test(code)) return m[0];
  }
  if (!how) return null;
  const files = e.args.filter((x) => !x.startsWith('-'));
  if (how === 'of') return e.args.map((x) => (x.startsWith('of=') ? isReg(x.slice(3)) : null)).find(Boolean) || null;
  if (how === 'awk') return e.args.some((x, k) => (x === '-i' && e.args[k + 1] === 'inplace') || x === '-iinplace' || x === '--include=inplace') ? files.map(isReg).find(Boolean) || null : null;
  if (how === 'inplace') return e.args.some((x) => /^-[a-zA-Z]*i/.test(x) || x.startsWith('--in-place')) ? files.map(isReg).find(Boolean) || null : null;
  if (how === 'last') return isReg(files[files.length - 1]);
  return files.map(isReg).find(Boolean) || null;
}
// Overnight: a shell write onto anything the guards depend on (A-16; verify-g1 N1, N2). The guards are the only thing
// standing between an unattended session and a production deploy; a session that changes them, the module they import
// (.claude/tools/registry.mjs), the settings that wire them or the clockwork.json they read could switch them off.
// Paths are RESOLVED, not spelled: relative to the command's folder (cd tracked), $PWD/$HOME/$CLAUDE_PROJECT_DIR/~
// filled in, globs expanded on disk, symlinks followed, letter case ignored where the disk ignores it (macOS, Windows).
// Then ANY command that names such a path is a write unless it is a known reader (cat, ls, grep, git diff/add/commit,
// cp FROM it, running the kit's own tools …). Also caught: a variable, for-list or pipe that carries a guard path into
// a writer (f=…; rm "$f", ls … | xargs rm), a patch (git apply, git am, patch) whose file names a guard path (a patch
// read from a pipe cannot be checked and is refused), recursive deletes of a folder that holds .claude (rm -rf .,
// find . -name '*.mjs' -delete, git clean -dx), and inline code (node -e, python -c) that writes a guard path.
const CI_FS = process.platform === 'darwin' || process.platform === 'win32';
const GUARD_PATH = new RegExp(String.raw`(^|/)\.claude/(hooks|tools)(/.*)?$|(^|/)\.claude/[^/]*settings[^/]*\.json$|(^|/)\.claude/clockwork\.json$|(^|/)\.codex/hooks\.json$|(^|/)\.(claude|codex)$`, CI_FS ? 'i' : '');
const fold = (p) => (CI_FS ? p.toLowerCase() : p);
const slashes = (p) => p.split(path.sep).join('/').replace(/\\/g, '/').replace(/(.)\/+$/, '$1');
// The real path of the longest part that exists, plus the rest (a symlinked folder resolves to its target).
function realish(abs) {
  const tail = [];
  for (let head = abs; ;) {
    try { const r = fs.realpathSync(head); return tail.length ? path.join(r, ...tail.reverse()) : r; } catch { /* go up */ }
    const up = path.dirname(head);
    if (up === head) return abs;
    tail.push(path.basename(head)); head = up;
  }
}
const VAR_TEXT = /\$\{…\}|\$\(\(…\)\)|\$\(…\)|`…`|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\$[0-9@*#?!$-]/g;
const hasVar = (s) => /[$`]/.test(s);
function globSegRe(seg) {
  return new RegExp(`^${seg.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, CI_FS ? 'i' : '');
}
// Glob expansion on disk (as the shell would: a leading "." is matched only by a pattern that starts with ".").
function globExpand(abs) {
  const parts = slashes(abs).split('/');
  let cur = [parts[0] === '' ? '/' : `${parts[0]}/`];
  for (const seg of parts.slice(1)) {
    if (!seg) continue;
    const next = [];
    if (/[*?[]/.test(seg)) {
      const re = globSegRe(seg);
      for (const d of cur) { let names = []; try { names = fs.readdirSync(d); } catch { /* none */ } for (const nm of names) if ((seg[0] === '.' || nm[0] !== '.') && re.test(nm)) next.push(path.join(d, nm)); }
    } else for (const d of cur) next.push(path.join(d, seg));
    cur = next.slice(0, 500);
    if (!cur.length) break;
  }
  return cur;
}
// Every absolute spelling of one word: [abs] or the glob's matches; variables we know are filled in, others become a
// stand-in folder, so "$X/.claude/hooks/a.mjs" still names a guard file and "$f" alone names nothing (see taint).
function spellings(word, dir, ctx) {
  let s = String(word);
  const known = { PWD: dir, HOME: os.homedir(), CLAUDE_PROJECT_DIR: ctx.projectDir || ctx.cwd };
  s = s.replace(/^~(?=\/|$)/, os.homedir()).replace(/\$\{?(PWD|HOME|CLAUDE_PROJECT_DIR)\}?(?![A-Za-z0-9_])/g, (m, v) => known[v] || m);
  if (hasVar(s)) {
    const t = s.replace(VAR_TEXT, '\u0000');
    const abs = t.startsWith('\u0000') ? `/__var__${t.slice(1)}` : path.resolve(dir, t);
    return [slashes(abs.replace(/\u0000/g, '__var__'))];
  }
  const abs = path.resolve(dir, s);
  return /[*?[]/.test(s) ? globExpand(abs) : [abs];
}
const isGuardAbs = (abs) => GUARD_PATH.test(slashes(abs)) || GUARD_PATH.test(slashes(realish(abs)));
// The folders whose recursive removal takes the guards with them: the project's .claude and .codex and every parent.
const guardRoots = (ctx) => [path.join(ctx.projectDir || ctx.cwd, '.claude'), path.join(ctx.projectDir || ctx.cwd, '.codex')].map((p) => fold(slashes(realish(p))));
const holdsGuards = (abs, ctx) => { const a = fold(slashes(realish(abs))); return guardRoots(ctx).some((r) => r.startsWith(a === '/' ? '/' : `${a}/`)); };
// Words worth resolving in one argument: the argument, a value after "=", the value glued to a short option (-o<file>).
function argWords(a) {
  const out = [a];
  const eq = a.indexOf('=');
  if (eq > 0) out.push(a.slice(eq + 1));
  const m = /^-[A-Za-z]+([^A-Za-z=-].*)$/.exec(a);
  if (m) out.push(m[1]);
  return out;
}
// The guard path one argument names (as given), or null.
function guardArg(a, dir, ctx) {
  if (a == null || a === '') return null;
  for (const w of argWords(a)) if (w && spellings(w, dir, ctx).some(isGuardAbs)) return w;
  return null;
}
const SHELL_READERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'ls', 'stat', 'file', 'diff', 'cmp', 'md5',
  'md5sum', 'shasum', 'sha1sum', 'sha256sum', 'sha512sum', 'cksum', 'b2sum', 'readlink', 'realpath', 'basename', 'dirname', 'test', '[', '[[', 'echo', 'printf',
  'jq', 'bat', 'tree', 'du', 'xxd', 'od', 'hexdump', 'strings', 'uniq', 'cut', 'tr', 'column', 'nl', 'fold', 'comm', 'join', 'paste', 'tac', 'rev', 'cd', 'pushd',
  'popd', 'source', '.', 'true', ':', 'pwd', 'for', 'select', 'case', 'in', 'while', 'until', 'export', 'local', 'declare', 'typeset', 'readonly', 'read',
  'type', 'which', 'whereis', 'printenv', 'date', 'diff3', 'sdiff', 'zcat', 'gzcat', 'mkdir', 'sort', 'awk', 'gawk', 'sed', 'gsed', 'cp', 'install', 'rsync',
  'ditto', 'scp', 'tar', 'zip', 'git', 'gh', 'claude', 'brctl']);
const PS_READERS = new Set(['get-content', 'gc', 'type', 'select-string', 'sls', 'get-item', 'gi', 'get-childitem', 'gci', 'dir', 'test-path', 'resolve-path', 'rvpa',
  'get-filehash', 'measure-object', 'measure', 'write-output', 'write', 'write-host', 'format-hex', 'fhx', 'split-path', 'join-path', 'convertfrom-json',
  'compare-object', 'get-acl', 'get-itemproperty', 'gp', 'import-csv', 'select-object', 'where-object', 'sort-object', 'format-list', 'fl', 'format-table', 'ft',
  'out-string', 'out-host', 'out-null', 'get-location', 'gl', 'pop-location', 'copy-item', 'cpi', 'copy']);
const GIT_READS = new Set([...PURE_GIT_LIST(), 'add', 'commit', 'check-ignore', 'check-attr', 'ls-tree', 'fetch', 'branch', 'tag', 'remote', 'config', 'push',
  'notes', 'reflog', 'var', 'help', 'version', 'init', 'worktree', 'hash-object', 'count-objects', 'fsck', 'archive', 'bundle', 'format-patch', 'range-diff']);
function PURE_GIT_LIST() { return ['log', 'status', 'diff', 'show', 'rev-parse', 'rev-list', 'ls-files', 'ls-remote', 'merge-base', 'cat-file', 'describe', 'shortlog', 'blame', 'grep', 'diff-tree', 'show-ref']; }
const GUARD_CODE_WRITES = new RegExp(`${CODE_WRITES.source}|\\b(?:rm|rmdir|rmdirSync|rmtree|chmod(?:Sync)?|chown(?:Sync)?|symlink(?:Sync)?|link(?:Sync)?|cp(?:Sync)?|copytree|utimes(?:Sync)?|createWriteStream|Set-Content|Remove-Item|Out-File)\\s*\\(|\\bos\\.(?:remove|unlink|rmdir|rename|replace|symlink|chmod|truncate)\\b|\\bshutil\\.|\\bFile\\.(?:Delete|Move|Copy|Replace|Write)`);
// Path-like strings inside code or text: quoted literals and bare words that mention .claude/ or .codex/.
function codePaths(code) {
  const out = [];
  for (const m of String(code).matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)) out.push(m[2].replace(/\\\\/g, '/').replace(/\\(?=.)/g, '/'));
  for (const m of String(code).matchAll(/[\w./~$:\\-]*\.(?:claude|codex)(?:[\\/][\w.*?-]*)*/gi)) out.push(m[0].replace(/\\/g, '/'));
  return out;
}
// Patch files: the paths a unified or git diff touches (a/ b/ prefixes tried both stripped and kept).
export function patchPaths(text) {
  const out = [];
  for (const m of String(text).matchAll(/^(?:\+\+\+|---) ("?)([^\t\n"]+)\1/gm)) out.push(m[2]);
  for (const m of String(text).matchAll(/^diff --git "?a\/(\S+?)"? "?b\/(\S+?)"?$/gm)) out.push(m[1], m[2]);
  for (const m of String(text).matchAll(/^(?:rename|copy) (?:from|to) (.+)$/gm)) out.push(m[1]);
  return out.filter((p) => p !== '/dev/null').flatMap((p) => [p, p.replace(/^[^/]+\//, '')]);
}
function patchTouchesGuard(e, ctx, dir) {
  const bn = e.prog;
  const g = bn === 'git' ? parseGit(e.args) : null;
  let rest = g ? g.rest : e.args;
  const texts = [];
  let named = 0;
  for (const r of e.redirs || []) {
    if ((r.op === '<<' || r.op === '<<-') && r.body != null) { texts.push(r.body); named++; }
    else if (r.op === '<<<') { texts.push(r.target); named++; }
    else if (r.op === '<' && r.target) { named++; if (hasVar(r.target)) return { why: `${r.target} (a patch file in a variable)` }; texts.push(readSmall(path.resolve(dir, r.target))); }
  }
  const files = [];
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k];
    if (bn === 'patch' && (a === '-i' || a === '--input')) { files.push(rest[++k]); continue; }
    if (bn === 'patch' && a.startsWith('--input=')) { files.push(a.slice(8)); continue; }
    if (bn === 'patch' && /^-i./.test(a)) { files.push(a.slice(2)); continue; }
    if (bn === 'patch' && (a === '-o' || a === '--output' || a === '-d' || a === '--directory' || a === '-p' || a === '-D' || a === '-r' || a === '-B' || a === '-z')) { k++; continue; }
    if (a === '-' || a.startsWith('-')) continue;
    files.push(a);
  }
  if (bn === 'patch') { // patch [options] [originalfile [patchfile]]
    const pos = files.filter(Boolean);
    const hasInput = rest.some((a) => a === '-i' || a === '--input' || a.startsWith('--input=') || /^-i./.test(a));
    if (!hasInput && pos.length) { if (guardArg(pos[0], dir, ctx)) return { hit: pos[0] }; files.splice(0, files.length, ...pos.slice(1)); }
  }
  for (const f of files.filter(Boolean)) {
    if (hasVar(f)) return { why: `${f} (a patch file in a variable)` };
    const t = readSmall(path.resolve(dir, f));
    if (t === null) continue; // not there: the command fails on its own
    if (t === false) return { why: `${f} could not be read` };
    texts.push(t); named++;
  }
  if (!named && !files.length) return { why: 'a patch read from a pipe or standard input' };
  for (const t of texts) {
    if (t === false) return { why: 'the patch file could not be read' };
    const hit = patchPaths(t || '').find((p) => guardArg(p, dir, ctx));
    if (hit) return { hit };
  }
  return null;
}
// null = missing, false = there but unreadable or offloaded, else the first 2 MB.
function readSmall(p) {
  const st = offloadState(p);
  if (st === 'missing') return null;
  if (st !== 'local') return false;
  try { const fd = fs.openSync(p, 'r'); const buf = Buffer.alloc(2 * 1024 * 1024); const n = fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd); return buf.toString('utf8', 0, n); } catch { return false; }
}
const recursiveFlag = (args, ps) => args.some((a) => (ps ? /^-r(e(c(u(r(s(e)?)?)?)?)?)?$/i.test(a) : /^-[A-Za-z]*[rR][A-Za-z]*$/.test(a) || a === '--recursive'));
const FIND_ACTS = new Set(['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls']);
// find with a deleting or running action: does it reach a guard file?
function findReachesGuard(e, ctx, dir) {
  if (!e.args.some((a) => FIND_ACTS.has(a))) return null;
  const starts = []; let k = 0;
  while (k < e.args.length && !/^[-(!]/.test(e.args[k])) starts.push(e.args[k++]);
  if (!starts.length) starts.push('.');
  const names = [], paths = [];
  for (let j = 0; j < e.args.length; j++) {
    if (e.args[j] === '-name' || e.args[j] === '-iname') names.push(e.args[j + 1] || '');
    if (/^-i?(path|wholename|regex)$/.test(e.args[j])) paths.push(e.args[j + 1] || '');
  }
  for (const s of starts) {
    const hit = guardArg(s, dir, ctx);
    if (hit) return hit;
    if (!spellings(s, dir, ctx).some((a) => holdsGuards(a, ctx))) continue;
    if (!names.length && !paths.length) return s;
    const root = ctx.projectDir || ctx.cwd;
    const guardFiles = [];
    for (const sub of ['hooks', 'tools']) { try { for (const nm of fs.readdirSync(path.join(root, '.claude', sub))) guardFiles.push(`.claude/${sub}/${nm}`); } catch { /* none */ } }
    guardFiles.push('.claude/settings.json', '.claude/settings.local.json', '.claude/overnight-settings.json', '.claude/clockwork.json', '.codex/hooks.json', '.claude', '.claude/hooks', '.claude/tools');
    const nameHit = names.some((g) => guardFiles.some((f) => globSegRe(g).test(path.posix.basename(f))));
    const pathHit = paths.some((g) => /claude|codex/i.test(g) || guardFiles.some((f) => globSegRe(g).test(`./${f}`) || globSegRe(g).test(`${s.replace(/\/+$/, '')}/${f}`)));
    if (nameHit || pathHit) return `${s} (${[...names, ...paths].join(', ')})`;
  }
  return null;
}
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
function guardTaint(res, state, ctx) {
  const vals = [...state.values];
  for (const e of res) {
    if (['for', 'select', 'foreach', 'foreach-object', '%'].includes(e.prog)) vals.push(...e.args);
    if (['export', 'local', 'declare', 'typeset', 'readonly', 'set-variable', 'set', 'sv'].includes(e.prog)) vals.push(...e.args.map((a) => a.slice(a.indexOf('=') + 1)));
    for (const a of e.assigns || []) vals.push(a.slice(a.indexOf('=') + 1));
  }
  return vals.some((v) => guardArg(v, ctx.cwd, ctx));
}
// PowerShell text that writes through .NET ([IO.File]::WriteAllText(".claude\tools\registry.mjs", …)): the path, or null.
function psTextGuardWrite(command, ctx) {
  if (!PS_NET_WRITE.test(command) && !GUARD_CODE_WRITES.test(command)) return null;
  return codePaths(command).find((p) => guardArg(p, ctx.cwd, ctx)) || null;
}

// The simple commands inside a configured command line ("cd site && python3 deploy.py" -> ["python3 deploy.py"]).
export function commandTexts(line) {
  const res = [];
  flatten(parseShell(String(line || '')), { cwd: process.cwd() }, res, { vdir: null }, 0);
  return res.filter((e) => e.prog !== 'cd' && e.prog !== 'pushd').map((e) => cmdText(e, e.prog === 'git' ? parseGit(e.args) : null));
}

function cmdText(e, g) {
  const clip = (a) => (/\s/.test(a) ? '"…"' : a);
  if (g) return ['git', g.sub, ...g.rest.map(clip)].filter((x) => x != null).join(' ');
  return [e.prog, ...e.args.map(clip)].join(' ');
}

function compilePatterns(list, warnings, key = 'productionPatterns') {
  const out = [];
  for (const p of list) {
    try { out.push(new RegExp('^(?:' + p + ')')); } catch {
      warnings.push(`${key} entry is not a valid regex and was matched as plain text: ${p}`);
      out.push(new RegExp('^' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
  }
  return out;
}

// The production branches for a push to `remote` (A-10): main, master, the branch <remote>/HEAD points at (origin's
// when the remote is a URL), and clockwork.json productionBranches. Lazy: git is asked only for a push.
function prodBranchSet(dir, ctx, remote) {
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
function pushInfo(g, dir, ctx) {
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
const REGISTRY_FILE = /^(TASKS|CLIENT|CLIENT-REQUESTS|FACTS|MEETING-LOG|OPEN-ASKS|APPROVAL-QUEUE|DOC-MAP|ROUTING)(-ARCHIVE)?\.md$/;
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
function isPure(e) {
  if (PURE_PROGS.has(e.prog)) return true;
  if (e.prog !== 'git') return false;
  const g = parseGit(e.args);
  return PURE_GIT.has(g.sub) || (g.sub === 'worktree' && g.rest[0] === 'list') || (g.sub === 'stash' && g.rest[0] === 'list');
}
const isErrexit = (e) => e.prog === 'set' && (e.args.some((a) => /^-[A-Za-z]*e[A-Za-z]*$/.test(a)) || e.args.some((a, k) => a === '-o' && e.args[k + 1] === 'errexit'));

// After the overnight stop time (Fix 10b, cross-check C-10): only what saves work and writes the handover still runs.
const AFTER_STOP_PROGS = new Set(['date', 'echo', 'printf', 'true', ':', 'pwd', 'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'test', '[', '[[', 'cd', 'pushd', 'popd', 'sleep',
  'export', 'set', 'unset', 'stat', 'diff', 'jq', 'sort', 'uniq', 'cut', 'tr', 'basename', 'dirname', 'realpath', 'readlink', 'which', 'type', 'mkdir']);
const AFTER_STOP_GIT = new Set([...PURE_GIT_LIST(), 'add', 'commit', 'fetch', 'branch', 'worktree', 'stash']);
function afterStopOK(e, g) {
  if (AFTER_STOP_PROGS.has(e.prog)) return true;
  if (g) return AFTER_STOP_GIT.has(g.sub) && !(g.sub === 'stash' && g.rest[0] !== 'list') && !(g.sub === 'worktree' && g.rest[0] !== 'list') && !(g.sub === 'branch' && g.rest.some((x) => !x.startsWith('-')));
  if (INTERP.has(e.prog.replace(/[\d.]+$/, ''))) {
    const script = e.args.find((a) => !a.startsWith('-')) || '';
    return /(^|[\\/])(registry\.mjs|clockwork-doctor\.mjs)$/.test(script);
  }
  return false;
}

export function evaluate(command, ctx) {
  const res = [];
  const state = { vdir: null, values: [] };
  flatten(parseShell(command), ctx, res, state, 0);
  const warnings = [];
  const findings = [];
  let errexit = false;
  if (ctx.powershell) { // .NET file writes and script blocks inside the text (not shell words)
    const extra = ctx.regNames ? ctx.regNames() : new Set();
    if (PS_NET_WRITE.test(command)) {
      const m = REG_NAME_IN_CODE.exec(command) || [...extra].map((n) => new RegExp(`[\\w./~-]*\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).exec(command)).find(Boolean);
      if (m) findings.push(ctx.overnight ? { deny: R.registry(m[0]) } : { ask: R.registry(m[0]) });
    }
    const gm = ctx.overnight && psTextGuardWrite(command, ctx);
    if (gm) findings.push({ deny: R.guardFile(gm) });
    if (PS_OPAQUE_TEXT.test(command)) findings.push(ctx.overnight ? { deny: opaque('[scriptblock]::Create') } : { ask: opaque('[scriptblock]::Create') });
  }
  const taint = !!ctx.overnight && guardTaint(res, state, ctx);
  // Project lists, compiled once per command line (only when a command needs them).
  let lists = null;
  const L = () => {
    if (lists) return lists;
    const prodCmds = (ctx.productionCommands ? ctx.productionCommands() : []).flatMap(commandTexts).map((t) => escRe(t) + '(?: |$)');
    const previews = ctx.previewTexts ? ctx.previewTexts() : (ctx.previewCommands ? ctx.previewCommands() : []).flatMap(commandTexts);
    lists = {
      prod: compilePatterns([...(ctx.productionPatterns ? ctx.productionPatterns() : []), ...prodCmds], warnings),
      not: compilePatterns(ctx.notProduction ? ctx.notProduction() : [], warnings, 'notProduction'),
      previews,
    };
    return lists;
  };
  let wpSsh; // wp-cli.yml / wp-cli.local.yml with an ssh: key (read once, only for a wp command)
  const env = (e) => ({
    isProdBranch: (b) => prodBranchSet(e.vdir || ctx.cwd, ctx).has(b),
    wpConfigSsh: () => {
      if (wpSsh === undefined) {
        wpSsh = false;
        for (const d of new Set([e.vdir || ctx.cwd, ctx.projectDir || ctx.cwd])) for (const nm of ['wp-cli.yml', 'wp-cli.local.yml']) {
          const t = readSmall(path.join(d, nm));
          if (t === false || (t && /^\s*ssh\s*:/m.test(t))) wpSsh = true; // unreadable counts as remote (fail closed)
        }
      }
      return wpSsh;
    },
  });
  const byDay = ctx.productionByDay !== false;
  const rules = [];
  res.forEach((e, k) => {
    if (e.opaque) {
      const why = e.opaque.hard ? `Blocked: "${e.opaque.why}" hides the command as base64, so no guard can read it. Run the command itself, written out in full.` : opaque(e.opaque.why);
      findings.push(e.opaque.hard || ctx.overnight ? { deny: why } : { ask: why });
      return;
    }
    if (e.unreadable && ctx.overnight && ctx.stopped) { findings.push({ deny: R.stopped('this command') }); return; }
    if (e.unreadable) {
      if (ctx.overnight) { findings.push({ deny: R.unreadable(e.unreadable) }); rules.push(`unreadable: ${e.unreadable} (overnight only)`); }
      return;
    }
    const g = e.prog === 'git' ? parseGit(e.args) : null;
    if (ctx.overnight && ctx.stopped && !afterStopOK(e, g)) findings.push({ deny: R.stopped(cmdText(e, g)) });
    if (g && g.sub === 'push') e.push = pushInfo(g, effectiveDir(e, g, ctx), ctx);
    if (g) findings.push(...checkGit(e, g, ctx));
    const text = cmdText(e, g);
    // Order (deploy-guard-design.md section 2): notProduction and the exact previewDeploy first, then the table, then
    // the project's patterns, then effect words.
    const cleared = L().previews.includes(text) || L().not.some((re) => re.test(text));
    let certain = '', nightOnly = '';
    if (cleared) rules.push(`cleared by clockwork.json (notProduction or commands.previewDeploy): ${text}`);
    else {
      const t = tableVerdict(e, env(e));
      if (t && t.cls === 'prod') {
        if (t.nightOnly) nightOnly = `${t.row.tool}: ${t.why}`; else certain = `${t.row.tool}: ${t.why}`;
        rules.push(`built-in table, ${t.row.tool}${t.nightOnly ? ' (overnight only)' : ''}: ${t.why}. Source: ${t.row.src}, read ${t.row.read}`);
      } else if (t) rules.push(`built-in table, ${t.row.tool}: a preview, dry run or read`);
      const pat = L().prod.find((re) => re.test(text));
      if (pat && !certain) { certain = `matches clockwork.json productionPatterns or commands.productionDeploy`; rules.push(`clockwork.json: ${pat.source.slice(4, -1)}`); }
      if (e.push && e.push.targetsMain && !certain) { certain = e.push.why; rules.push(`git: ${e.push.why}`); }
      if (e.push && e.push.night && !certain && !nightOnly) { nightOnly = e.push.night; rules.push(`git (overnight only): ${e.push.night}`); }
      if (!certain && !nightOnly && ctx.overnight) {
        const w = (!t && effectWord(e)) || (isDeployScript(e) ? 'a script named for deploying' : null);
        if (w) { nightOnly = w; rules.push(`effect word (overnight only): ${w}`); }
      }
    }
    const merge = !!g && g.sub === 'merge' && !g.rest.some((w) => ['--abort', '--quit', '--continue'].includes(w));
    const chained = !!e.sep && e.sep !== '&&' && e.sep !== '|';
    if (ctx.overnight && (certain || nightOnly)) findings.push({ deny: R.overnight(text, certain || nightOnly) });
    else if (ctx.overnight && !cleared && !TABLE_PROGS.has(e.prog)) {
      // Overnight a script that cannot be read cannot be cleared, and nobody is there to ask: denied (fail closed), with
      // the one command that fixes it. In the day this check does not run at all.
      const off = offloadedScript(e, ctx.cwd);
      const why = off ? null : directUpload(e) || uploadingScript(e, ctx.cwd);
      if (off) findings.push({ deny: R.offloadedScript(text, off) });
      else if (why) { findings.push({ deny: R.overnight(`${text} [${why}]`) }); rules.push(`upload check (overnight only): ${why}`); }
    } else if (!ctx.overnight && certain && byDay) findings.push({ ask: R.prodAsk(text, certain) });
    const reg = registryWrite(e, ctx.cwd, ctx.registryDir ? ctx.registryDir() : '.claude', ctx.regNames ? ctx.regNames() : undefined);
    if (reg) findings.push(ctx.overnight ? { deny: R.registry(reg) } : { ask: R.registry(reg) });
    // Fix 18 (cross-check B-5): cleanup.mjs --apply removes folders and stops processes: the user's go by day, never overnight
    if (INTERP.has(e.prog.replace(/[\d.]+$/, '')) && /(^|[\\/])cleanup\.mjs$/.test(e.args.find((a) => !a.startsWith('-')) || '') && e.args.includes('--apply')) {
      findings.push(ctx.overnight ? { deny: `Blocked during an overnight run: ${R.cleanup(text)}` } : { ask: R.cleanup(text) });
    }
    const gf = ctx.overnight && guardFileWrite(e, ctx.cwd, ctx, k, res, taint);
    if (gf) findings.push({ deny: R.guardFile(gf) });
    // A deploy/merge must be chained with && (never ; newline || &), unless nothing that can fail ran before it
    // or the script started with `set -e`.
    if (chained && (certain || merge) && !errexit && !res.slice(0, k).every(isPure)) findings.push({ deny: R.chain(text, !!ctx.powershell) });
    if (isErrexit(e)) errexit = true;
  });
  return { findings, warnings, rules };
}

// ---------------------------------------------------------------- root + config (contract section 3)
// Real path first: git prints real paths (/private/var, not /var), and a mixed pair maps a worktree to nowhere.
function findUp(dir) {
  let start = path.resolve(dir); try { start = fs.realpathSync(start); } catch { /* keep as given */ }
  for (let d = start; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.claude', 'clockwork.json'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

function resolveRoot(startDir) {
  if (process.env.CLOCKWORK_ROOT) return process.env.CLOCKWORK_ROOT;
  const found = findUp(startDir);
  if (!found) return null;
  const out = git(found, ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir', '--show-toplevel']);
  if (!out) return found;
  const [common, gitdir, top] = out.split('\n');
  if (!common || common === gitdir) return found;
  const cand = path.join(path.dirname(common), path.relative(top, found));
  return fs.existsSync(path.join(cand, '.claude', 'clockwork.json')) ? cand : found;
}

// clockwork.json, or {} (the built-in defaults) when it is missing. A file that is there but cannot be read or is not
// valid JSON is an error, not "no rules" (cross-check A-5: one stray comma silently dropped the project's own
// production patterns): { [BROKEN]: { file, why } }. In the day every check runs with the defaults and every call says
// so; overnight every command is denied, since none can be cleared against rules nobody can read. An offloaded one is never read: the
// result is { [OFFLOADED]: <its path> } and main() says so in a one-line warning on every call until it is downloaded.
// What the defaults mean then (choose the safe side for each):
//  - In the day: fail OPEN. The config only adds project patterns to the ";"-chain check and names registryDir, so
//    every other check still runs; the command goes ahead with the warning.
//  - Overnight (OVERNIGHT=1): a broken file denies every command (main). An offloaded one fails CLOSED as far as it
//    can decide without the file: the built-in table, effect words, deploy-named scripts and every upload check still
//    deny; only the project's own lists cannot be matched, and the warning says so.
// A file that parses but holds a wrong type where a rule is read (productionPatterns: "x", [1, "x"], commands.* not
// a string, …) is broken too (verify-g1 N7: one wrong entry used to switch the project's whole list off silently).
// registryDir falls back to '.claude' either way.
const OFFLOADED = Symbol('clockwork.json offloaded');
const BROKEN = Symbol('clockwork.json broken');
function loadConfig(startDir) {
  let root;
  try { root = resolveRoot(startDir); } catch { return {}; }
  if (!root) return {};
  const file = path.join(root, '.claude', 'clockwork.json');
  if (offloadState(file) === 'offloaded') return { [OFFLOADED]: file };
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? {} : { [BROKEN]: { file, why: e.code || e.message } }; }
  try {
    const j = JSON.parse(text);
    return j && typeof j === 'object' && !Array.isArray(j) ? j : { [BROKEN]: { file, why: 'not a JSON object' } };
  } catch (e) { return { [BROKEN]: { file, why: e.message } }; }
}
export const configOffloaded = (cfg) => (cfg && cfg[OFFLOADED]) || null;
export const configBroken = (cfg) => (cfg && cfg[BROKEN]) || null;
const escRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const strList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
// The first wrong type in the keys the guards read, as a sentence, or null.
export function configShapeError(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  for (const k of ['productionPatterns', 'notProduction', 'productionBranches', 'deployRemotes']) {
    if (cfg[k] !== undefined && !strList(cfg[k])) return `"${k}" must be a list of strings, like ["…"]; it is ${JSON.stringify(cfg[k]).slice(0, 80)}`;
  }
  if (cfg.commands !== undefined) {
    if (!cfg.commands || typeof cfg.commands !== 'object' || Array.isArray(cfg.commands)) return '"commands" must be an object of command strings';
    for (const [k, v] of Object.entries(cfg.commands)) if (typeof v !== 'string') return `"commands.${k}" must be one command as a string; it is ${JSON.stringify(v).slice(0, 80)}`;
  }
  if (cfg.productionByDay !== undefined && typeof cfg.productionByDay !== 'boolean') return `"productionByDay" must be true or false; it is ${JSON.stringify(cfg.productionByDay)}`;
  if (cfg.registryDir !== undefined && typeof cfg.registryDir !== 'string') return '"registryDir" must be a folder name as a string';
  if (cfg.overnight !== undefined) {
    const o = cfg.overnight;
    if (!o || typeof o !== 'object' || Array.isArray(o)) return '"overnight" must be an object';
    if (o.mcpServers !== undefined && !strList(o.mcpServers)) return '"overnight.mcpServers" must be a list of server names';
    if (o.deny !== undefined && !strList(o.deny)) return '"overnight.deny" must be a list of permission rules';
    if (o.noDeployRoute !== undefined && typeof o.noDeployRoute !== 'boolean') return '"overnight.noDeployRoute" must be true or false';
  }
  return null;
}
// The 2.5 default; now built into the table. An exact match only earns a one-line notice (installer, doctor).
export const OLD_DEFAULT_PATTERNS = ['vercel --prod', 'vercel deploy --prod', 'gh pr merge', 'git push [^ ]+ [^ ]*:main'];
// The project's own production patterns: productionPatterns plus each command in commands.productionDeploy.
export function productionPatternsOf(cfg) {
  const list = strList(cfg.productionPatterns) ? [...cfg.productionPatterns] : [];
  const prodCmd = cfg.commands && typeof cfg.commands.productionDeploy === 'string' ? cfg.commands.productionDeploy : '';
  for (const t of commandTexts(prodCmd)) list.push(escRe(t) + '(?: |$)');
  return list;
}
export function previewTextsOf(cfg) {
  return commandTexts(cfg.commands && typeof cfg.commands.previewDeploy === 'string' ? cfg.commands.previewDeploy : '');
}
// The evaluate() context for a clockwork.json object (main, --explain and the overnight preflight use the same one).
export function ctxFromConfig(cfg, base) {
  const list = (k) => (strList(cfg[k]) ? cfg[k] : []);
  return {
    ...base,
    productionPatterns: () => productionPatternsOf(cfg),
    previewTexts: () => previewTextsOf(cfg),
    notProduction: () => list('notProduction'),
    productionBranches: () => list('productionBranches'),
    deployRemotes: () => list('deployRemotes'),
    productionByDay: cfg.productionByDay !== false,
    registryDir: () => (typeof cfg.registryDir === 'string' ? cfg.registryDir : '.claude'),
    regNames: () => new Set(Object.values(cfg.idPrefixes && typeof cfg.idPrefixes === 'object' ? cfg.idPrefixes : {}).filter((x) => typeof x === 'string')),
  };
}

// ---------------------------------------------------------------- main
function write(fd, text) { try { fs.writeSync(fd, text); } catch { (fd === 2 ? process.stderr : process.stdout).write(text); } }

// Codex (CLOCKWORK_HOST=codex) has no "ask": an "ask" makes its hook fail and the command runs unchecked
// (docs learn.chatgpt.com/docs/hooks, PreToolUse). There every ask becomes a deny that sends the agent to the user.
const CODEX = process.env.CLOCKWORK_HOST === 'codex';
function emit(kind, reason, warnings = []) {
  if (CODEX && kind === 'ask') { kind = 'deny'; reason = `Codex cannot pause for the user's OK, so Clockwork blocked this. Ask the user in chat; go ahead only on their explicit yes, by the route they choose. ${reason}`; }
  const out = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: kind, permissionDecisionReason: reason } };
  if (warnings.length) out.systemMessage = `clockwork guard-bash: ${warnings.join('; ')}`;
  write(1, JSON.stringify(out));
  if (kind === 'deny') { write(2, reason + '\n'); process.exit(2); }
  process.exit(0);
}

// In the day a guard that cannot check says so and lets the command run (a person is there to see it). Overnight
// (OVERNIGHT=1) nobody is: it denies instead (cross-check A-2, fail closed). The settings also set onFailure "block",
// so a guard that cannot start or times out blocks too (https://code.claude.com/docs/en/hooks, "Block the action when
// a hook fails", read 2026-11-17; Claude Code v2.1.295 or later).
function failOpen(msg) {
  if (process.env.OVERNIGHT === '1') {
    emit('deny', `Blocked during an overnight run: Clockwork guard-bash could not check this command (${msg}), and overnight nobody can review it, so it does not run. Try a simpler form of the command; if it keeps failing, queue it for the user with ${REGTOOL} mint A.`);
  }
  write(1, JSON.stringify({ systemMessage: `clockwork guard-bash: ${msg}. This command was NOT checked.` }));
  process.exit(0);
}

// Async stdin read: readFileSync(0) throws EAGAIN when Claude Code writes the input after node started, and the
// command would pass unchecked. An input that never arrives is a loud fail-open, never a silent allow.
function readStdin(ms = 5000) {
  return new Promise((done) => {
    let raw = '', over = false;
    const end = (why) => { if (over) return; over = true; clearTimeout(t); done({ raw, why }); };
    const t = setTimeout(() => end('no input within 5 s'), ms);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { raw += c; });
    process.stdin.on('end', () => end(null));
    process.stdin.on('error', (e) => end(`read error: ${e.message}`));
  });
}

// The overnight state folder of the main checkout (a worktree's session counts against the same night).
function stateDir(cwd) {
  let root = null;
  try { root = resolveRoot(process.env.CLAUDE_PROJECT_DIR || cwd); } catch { /* none */ }
  return path.join(root || process.env.CLAUDE_PROJECT_DIR || cwd, '.claude', '.state');
}
// Agent and Workflow launches (Fix 10b, cross-check C-1): wired only in overnight-settings.json, so only the night
// session runs this. Overnight: refused after the stop file, and past the plan's launch cap, which overnight.sh writes
// to .claude/.state/overnight-limits.json at launch. Each allowed launch adds one to overnight-launches. Counts the
// night session's own Agent and Workflow calls; agents a workflow starts inside itself are not counted (unsure whether
// they reach this hook). By day: nothing.
function overnightLaunch(input) {
  if (process.env.OVERNIGHT !== '1') process.exit(0);
  const dir = stateDir(input.cwd || process.cwd());
  if (fs.existsSync(path.join(dir, 'overnight-stop'))) emit('deny', R.stoppedLaunch());
  let cap;
  try { cap = JSON.parse(fs.readFileSync(path.join(dir, 'overnight-limits.json'), 'utf8')).launchCap; } catch { cap = undefined; }
  if (!Number.isInteger(cap) || cap < 0) emit('deny', `Blocked during an overnight run: ${path.join(dir, 'overnight-limits.json')} is missing or has no launchCap, so the night's launch cap cannot be checked. overnight.sh writes it at launch; start the night with it.`);
  const countFile = path.join(dir, 'overnight-launches');
  let n = 0;
  try { n = parseInt(fs.readFileSync(countFile, 'utf8'), 10) || 0; } catch { n = 0; }
  if (n >= cap) emit('deny', R.launchCap(cap, n));
  try { fs.writeFileSync(countFile, `${n + 1}\n`); } catch (e) { emit('deny', `Blocked during an overnight run: could not count this launch (${e.code || e.message}), so the launch cap cannot hold.`); }
  process.exit(0);
}

// Hard rule 8 (cross-check B-3, C-12): inside a subagent other than the kit's verifier (agent_id set: see guard-edit's
// subagentOf), refuse a command that closes a task or that names a verdict file (<ID>-verify-<sha7>.md, in any folder
// spelling: verify-g5 N-6) next to anything that can write. Text match only: a command that builds the name at run
// time is not seen (AGENTS.md rule 8).
const VERDICT_NAME = /(?<![\w-])[A-Z]+-\d+-verify-[0-9a-f]{7,40}\b/i;
const WRITE_HINT = /[^2&]>|^>|\btee\b|\bcp\b|\bmv\b|\binstall\b|\bdd\b|\bln\b|registry\.mjs|\bsed\s+-i|\bperl\b|\bpython3?\b|\bnode\b|\bruby\b|\bSet-Content\b|\bOut-File\b|\bAdd-Content\b|\bCopy-Item\b|\bMove-Item\b|\bNew-Item\b/i;
export function verdictCommand(command, agentType) {
  if (!agentType || /^(?:clockwork-sessions:)?verifier$/.test(agentType)) return null;
  if (/registry\.mjs\b[\s\S]*\bstatus\b[\s\S]*✅/.test(command)) return `Blocked: only the main session closes a task, after the verifier's PASS; this is the ${agentType} agent (AGENTS.md hard rule 8). Set 🔧 BUILT and report what you did.`;
  if (VERDICT_NAME.test(command) && WRITE_HINT.test(command)) return `Blocked: this command names a verifier's verdict file (reports/<ID>-verify-<sha7>.md), which closes a task, next to something that can write it. Only the verifier agent writes it; this is the ${agentType} agent (AGENTS.md hard rule 8). Read it with the Read tool if you need its findings.`;
  return null;
}

async function main() {
  let raw = '';
  if (!process.stdin.isTTY) {
    const got = await readStdin();
    if (got.why) return failOpen(`could not read the hook input (${got.why})`);
    raw = got.raw;
    if (!raw.trim()) return failOpen('the hook input was empty');
  }
  let input;
  try { input = JSON.parse(raw || '{}'); } catch { return failOpen('could not read the hook input'); }
  // null, a list, a string or a number is not hook input (verify-g1 N16: these passed silently, overnight too).
  if (!input || typeof input !== 'object' || Array.isArray(input)) return failOpen('the hook input was not a JSON object');
  if (['Agent', 'Task', 'Workflow'].includes(input.tool_name)) return overnightLaunch(input);
  if (input.tool_name && !['Bash', 'Monitor', 'PowerShell'].includes(input.tool_name)) process.exit(0);
  const powershell = input.tool_name === 'PowerShell';
  const raw0 = input.tool_input && input.tool_input.command;
  if (typeof raw0 !== 'string' || !raw0.trim()) process.exit(0);
  const command = powershell ? psNormalize(raw0) : raw0;
  const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const ctx = {
    cwd,
    projectDir: process.env.CLAUDE_PROJECT_DIR || cwd,
    overnight: process.env.OVERNIGHT === '1',
    powershell,
  };
  if (ctx.overnight) { try { ctx.stopped = fs.existsSync(path.join(stateDir(cwd), 'overnight-stop')); } catch { ctx.stopped = true; } }
  // Read every call (one small file), so a broken clockwork.json is named every time, not only when a pattern counts.
  let cfg;
  try { cfg = loadConfig(process.env.CLAUDE_PROJECT_DIR || cwd); } catch (err) { return failOpen(`internal error (${err && err.message})`); }
  const shape = configShapeError(cfg);
  const broken = configBroken(cfg) || (shape && { file: path.join(resolveRoot(process.env.CLAUDE_PROJECT_DIR || cwd) || cwd, '.claude', 'clockwork.json'), why: shape, shape: true });
  if (broken && ctx.overnight) emit('deny', R.brokenConfig(broken.file, broken.why, broken.shape));
  Object.assign(ctx, ctxFromConfig(cfg, ctx));
  let result;
  try { result = evaluate(command, ctx); } catch (err) { return failOpen(`internal error (${err && err.message})`); }
  const off = configOffloaded(cfg);
  if (broken) result.warnings.unshift(`${broken.file} ${broken.shape ? 'holds a wrong value' : 'is not valid JSON'} (${broken.why}): checked with the built-in rules only (registry folder .claude, the built-in production table); fix the file. Overnight every command is blocked until it is fixed`);
  if (off) result.warnings.unshift(`${offloadNote(off)} (checked with the built-in defaults${ctx.overnight ? '; this project\'s own productionPatterns and commands.productionDeploy were NOT matched' : ''})`);
  const v = verdictCommand(command, typeof input.agent_id === 'string' && input.agent_id ? String(input.agent_type || 'unnamed') : '');
  if (v) result.findings.unshift({ deny: v });
  const deny = result.findings.find((f) => f.deny);
  if (deny) emit('deny', deny.deny, result.warnings);
  const ask = result.findings.find((f) => f.ask);
  if (ask) emit('ask', ask.ask, result.warnings);
  if (result.warnings.length) {
    const msg = `clockwork guard-bash: ${result.warnings.join('; ')}`;
    // systemMessage reaches the user; additionalContext reaches Claude, who can run the download (overnight nobody else can).
    write(1, JSON.stringify(off || broken ? { systemMessage: msg, hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: msg } } : { systemMessage: msg }));
  }
  process.exit(0);
}

// `node guard-bash.mjs --explain "<command>"`: the verdict by day and overnight for this project, and the rule that
// matched, so a user can check a productionPatterns or notProduction entry before a night depends on it.
function explain(command) {
  const cwd = process.cwd();
  const cfg = loadConfig(process.env.CLAUDE_PROJECT_DIR || cwd);
  const lines = [`command: ${command}`];
  const shape = configShapeError(cfg), broken = configBroken(cfg);
  if (broken || shape) lines.push(`clockwork.json: ${broken ? `not valid JSON (${broken.why})` : shape}: overnight every command would be blocked`);
  for (const overnight of [false, true]) {
    const ctx = ctxFromConfig(cfg, { cwd, projectDir: process.env.CLAUDE_PROJECT_DIR || cwd, overnight, powershell: false });
    const r = evaluate(command, ctx);
    const d = r.findings.find((f) => f.deny), a = r.findings.find((f) => f.ask);
    lines.push(`${overnight ? 'overnight' : 'by day'}: ${d ? 'deny' : a ? 'ask' : 'allow'}${d || a ? ` — ${(d || a).deny || (d || a).ask}` : ''}`);
    if (overnight) for (const rule of [...new Set(r.rules)]) lines.push(`rule: ${rule}`);
    if (overnight && !r.rules.length) lines.push('rule: none matched');
  }
  write(1, lines.join('\n') + '\n');
  process.exit(0);
}

if (process.argv[1] && realp(process.argv[1]) === realp(fileURLToPath(import.meta.url))) {
  if (process.argv[2] === '--explain') explain(process.argv.slice(3).join(' '));
  else main();
}
