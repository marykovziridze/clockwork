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
// overnight): registries are written by registry.mjs only (AGENTS.md hard rule 3). So is a commit that also runs when the
// check before it failed, because a pipe hid the result (piped-checks.mjs).
//
// Not covered (a seatbelt, not a boundary; the permission system and auto mode are the other layers):
// `$VAR add -A` (program unknown), git inside `bash script.sh`, `node -e 'execSync("git ...")'`, `echo … | node`,
// git aliases, shell functions, and by day what a script does (`./up.sh`, `bash up.sh`, `npm run x` are read overnight).
// What a program is handed outside its words (xargs input, a shell's standard input, a variable or BASH_ENV set for an
// inner shell, `script`) is read where the command line holds it; where it does not (`curl ... | sh`, `cat x | xargs
// env`) the command is asked about by day and refused overnight (inputs.mjs).
// Overnight, changing OVERNIGHT is refused in the shell forms (evaluate.mjs changesNight), not through node -e, a script,
// exec -c, read, printf -v, a for loop or PowerShell.
// guard-bash source: Hook entry: reads the input, runs evaluate and prints the decision. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REG, offloadNote } from './context.mjs';
import { parseShell } from './parse-shell.mjs';
import { psNormalize } from './powershell.mjs';
import { flatten } from './flatten.mjs';
import { R, REGTOOL, realp } from './git.mjs';
import { S } from './production-helpers.mjs';
import { spellings } from './guard-paths.mjs';
import { evaluate } from './evaluate.mjs';
import { configBroken, configOffloaded, configShapeError, ctxFromConfig, loadConfig, resolveRoot } from './config.mjs';
export { parseShell } from './parse-shell.mjs';
export { progName } from './normalize.mjs';
export { psBlocks, psNormalize } from './powershell.mjs';
export { PRODUCTION_TABLE, TABLE_PROGS } from './production-table.mjs';
export { directUpload, effectWord, isDeployScript, offloadedScript, tableVerdict, uploadingScript } from './production-verdict.mjs';
export { patchPaths, registryWrite } from './guard-paths.mjs';
export { commandTexts, guardFileWrite } from './guard-writes.mjs';
export { scriptBodies } from './scripts.mjs';
export { evaluate } from './evaluate.mjs';
export { OLD_DEFAULT_PATTERNS, configBroken, configOffloaded, configShapeError, ctxFromConfig, deployScriptReport, previewTextsOf, productionPatternsOf } from './config.mjs';

// ---------------------------------------------------------------- main
function write(fd, text) { try { fs.writeSync(fd, text); } catch { (fd === 2 ? process.stderr : process.stdout).write(text); } }

// Codex (CLOCKWORK_HOST=codex) has no "ask": an "ask" makes its hook fail and the command runs unchecked
// (docs learn.chatgpt.com/docs/hooks, PreToolUse). There every ask becomes a deny that sends the agent to the user.
const CODEX = process.env.CLOCKWORK_HOST === 'codex';
// Overnight only, for the morning report (registry.mjs night): every call sets the night's activity marks, and a
// refusal adds one line to the night's journal. Best effort: a mark or a line that cannot be written changes neither
// the answer nor what is printed.
let nightCall = null;
function nightSeen(input, dir, cwd) {
  try { if (!REG?.nightMark) return; nightCall = { root: path.dirname(path.dirname(dir)), input }; REG.nightMark(nightCall.root, cwd); } catch { /* best effort */ }
}
function nightRefused(reason) {
  try { if (nightCall) REG.nightJournal(nightCall.root, { k: 'guard', tool: nightCall.input.tool_name || 'Bash', input: nightCall.input.tool_input, why: reason, agent: nightCall.input.agent_type }); } catch { /* best effort */ }
}
function emit(kind, reason, warnings = []) {
  if (CODEX && kind === 'ask') { kind = 'deny'; reason = `Codex cannot pause for the user's OK, so Clockwork blocked this. Ask the user in chat; go ahead only on their explicit yes, by the route they choose. ${reason}`; }
  nightRefused(reason);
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
export function stateDir(cwd) {
  let root = null;
  try { root = resolveRoot(process.env.CLAUDE_PROJECT_DIR || cwd); } catch { /* none */ }
  return path.join(root || process.env.CLAUDE_PROJECT_DIR || cwd, '.claude', '.state');
}
// Agent and Workflow launches (Fix 10b, cross-check C-1): wired only in overnight-settings.json, so only the night
// session runs this. Overnight: refused after the stop file, and past the plan's launch cap, which overnight.sh writes
// to .claude/.state/overnight-limits.json at launch. Each allowed launch adds one to overnight-launches. Counts the
// night session's own Agent and Workflow calls; agents a workflow starts inside itself are not counted (unsure whether
// they reach this hook). By day: nothing.
// The stop time has passed: the heartbeat's stop file exists, or (verify-g4 N12: the heartbeat can be killed) the clock
// is past overnight-limits.json stopEpoch, which overnight.sh writes at launch. Unreadable state counts as stopped.
export function nightStopped(dir, now = Date.now()) {
  try {
    if (fs.existsSync(path.join(dir, 'overnight-stop'))) return true;
    let lim = null;
    try { lim = JSON.parse(fs.readFileSync(path.join(dir, 'overnight-limits.json'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') return true; }
    return !!lim && Number.isFinite(Number(lim.stopEpoch)) && Number(lim.stopEpoch) > 0 && now / 1000 >= Number(lim.stopEpoch);
  } catch { return true; }
}
// The kit's own workflows take args.maxAgents, the most agents the run starts; a launch of one counts that many
// (verify-g4 N11). Any other workflow counts as 1: what it starts cannot be read from the call.
const KIT_WORKFLOWS = new Set(['build-slices', 'verify-change', 'intake']);
export function launchCost(input) {
  if (input.tool_name !== 'Workflow') return 1;
  const ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  const name = String(ti.name || (ti.scriptPath ? path.basename(String(ti.scriptPath)).replace(/\.[cm]?js$/, '') : '')).replace(/^clockwork-sessions:/, '');
  const ma = Number(ti.args && typeof ti.args === 'object' ? ti.args.maxAgents : NaN);
  return KIT_WORKFLOWS.has(name) && Number.isInteger(ma) && ma > 0 ? ma : 1;
}
function overnightLaunch(input) {
  if (process.env.OVERNIGHT !== '1') process.exit(0);
  const dir = stateDir(input.cwd || process.cwd());
  nightSeen(input, dir, input.cwd || process.cwd());
  if (nightStopped(dir)) emit('deny', R.stoppedLaunch());
  let cap;
  try { cap = JSON.parse(fs.readFileSync(path.join(dir, 'overnight-limits.json'), 'utf8')).launchCap; } catch { cap = undefined; }
  if (!Number.isInteger(cap) || cap < 0) emit('deny', `Blocked during an overnight run: ${path.join(dir, 'overnight-limits.json')} is missing or has no launchCap, so the night's launch cap cannot be checked. overnight.sh writes it at launch; start the night with it.`);
  const countFile = path.join(dir, 'overnight-launches');
  const cost = launchCost(input);
  // One launch at a time (verify-g4 N14: parallel launches over-counted past the cap): a lock folder, 3 s at most.
  const lock = path.join(dir, 'overnight-launches.lock');
  let held = false;
  for (const end = Date.now() + 3000; Date.now() < end;) {
    try { fs.mkdirSync(lock); held = true; break; } catch (e) {
      if (e.code !== 'EEXIST') break;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) { fs.rmdirSync(lock); continue; } } catch { /* gone */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  if (!held) emit('deny', 'Blocked during an overnight run: the launch counter is busy (another launch holds .claude/.state/overnight-launches.lock), so this launch could not be counted. Try again in a moment.');
  const release = () => { try { fs.rmdirSync(lock); } catch { /* gone */ } };
  let n = 0;
  try { n = parseInt(fs.readFileSync(countFile, 'utf8'), 10) || 0; } catch { n = 0; }
  if (n + cost > cap) { release(); emit('deny', R.launchCap(cap, n, cost)); }
  try { fs.writeFileSync(countFile, `${n + cost}\n`); } catch (e) { release(); emit('deny', `Blocked during an overnight run: could not count this launch (${e.code || e.message}), so the launch cap cannot hold.`); }
  release();
  process.exit(0);
}

// Hard rule 8 (cross-check B-3, C-12): inside a subagent other than the kit's verifier (agent_id set: see guard-edit's
// subagentOf), refuse a command that closes a task or that names a verdict file (<ID>-verify-<sha7>.md, in any folder
// spelling: verify-g5 N-6) next to anything that can write. Text match only: a command that builds the name at run
// time is not seen (AGENTS.md rule 8).
const VERDICT_NAME = /(?<![\w-])[A-Z]+-\d+-verify-[0-9a-f]{7,40}\b/i;
const WRITE_HINT = /[^2&]>|^>|\btee\b|\bcp\b|\bmv\b|\binstall\b|\bdd\b|\bln\b|registry\.mjs|\bsed\s+-i|\bperl\b|\bpython3?\b|\bnode\b|\bruby\b|\bSet-Content\b|\bOut-File\b|\bAdd-Content\b|\bCopy-Item\b|\bMove-Item\b|\bNew-Item\b/i;
// The same subagents are refused `registry.mjs verdict` by name (it records a check and can close or park the task),
// and every subagent, the verifier too, is refused `registry.mjs reopen` (un-parking is the user's answer, carried by
// the main session). By day and overnight. The command is the first word after registry.mjs that is not an option, as
// registry.mjs reads it, in every nesting the guard reads. The script is known by its resolved name: a glob is
// expanded on disk, letter case is ignored where the disk ignores it, and (for this check only) a variable the line
// set is filled in on the outer line too. A command the guard cannot read (a variable the line does not set, xargs
// input) is refused to every subagent, as it could be either: '?' in the list.
const REG_BOOLS = new Set(['--dry-run', '--replace-claim', '--json', '--write', '--look-owed']);
const REG_SCRIPT = /(^|[\\/])registry\.mjs$/i;
function registryCommands(command, powershell, cwd) {
  const res = [], out = [], ctx = { cwd: cwd || process.cwd(), powershell };
  try { flatten(parseShell(command), ctx, res, { vdir: null, fill: true }, 0); } catch { return out; }
  const isReg = (a, dir) => { try { return spellings(a, dir, ctx).some((p) => REG_SCRIPT.test(p) && (p.endsWith('registry.mjs') || process.platform === 'darwin' || process.platform === 'win32')); } catch { return REG_SCRIPT.test(a); } };
  for (const e of res) {
    const all = [e.raw || e.prog || '', ...(e.args || [])], dir = e.vdir || ctx.cwd;
    const i = all.findIndex((a) => isReg(a, dir));
    if (i < 0) continue;
    let word = null;
    for (let k = i + 1; k < all.length; k++) { if (!all[k].startsWith('--')) { word = all[k]; break; } if (!REG_BOOLS.has(all[k])) k++; }
    out.push(word === null ? (e.viaXargs ? '?' : '') : /[$`]|[<>]\(…\)/.test(word) && (e.argw || []).some((w) => w.dyn && w.s === word) ? '?' : word);
  }
  return out;
}
export function verdictCommand(command, agentType, powershell = false, cwd = undefined) {
  if (!agentType) return null;
  const verifier = /^(?:clockwork-sessions:)?verifier$/.test(agentType);
  const words = registryCommands(command, powershell, cwd);
  if (words.includes('?')) return `Blocked: the guard cannot read which registry.mjs command this runs (it is held in a variable the line does not set, or comes from xargs's input), and a subagent may not run verdict (unless it is the verifier) or reopen. This is the ${agentType} agent. Write the command out in full.`;
  if (words.includes('reopen')) return `Blocked: registry.mjs reopen un-parks a task, which is the user's answer; the main session runs it on the user's word, never a subagent. This is the ${agentType} agent. Report what you found and leave the task parked.`;
  if (verifier) return null;
  if (/registry\.mjs\b[\s\S]*\bstatus\b[\s\S]*✅/.test(command)) return `Blocked: only the main session closes a task, after the verifier's PASS; this is the ${agentType} agent (AGENTS.md hard rule 8). Set 🔧 BUILT and report what you did.`;
  if (VERDICT_NAME.test(command) && WRITE_HINT.test(command)) return `Blocked: this command names a verifier's verdict file (reports/<ID>-verify-<sha7>.md), which closes a task, next to something that can write it. Only the verifier agent writes it; this is the ${agentType} agent (AGENTS.md hard rule 8). Read it with the Read tool if you need its findings.`;
  if (words.includes('verdict')) return `Blocked: registry.mjs verdict records a check of a task, which can close or park it. Only the verifier agent or the main session runs it; this is the ${agentType} agent (AGENTS.md hard rule 8). Set 🔧 BUILT and report what you did.`;
  return null;
}

// Overnight, the record of who wrote a verdict file (registry.mjs reportWritten, .claude/.state/tasks/.written.jsonl) is
// made by the report-written hook only, which Claude Code runs after a verifier agent's own write. A command that runs
// that hook, or loads its writer, by hand would record a report nobody verified: refused to the main session and to
// every subagent. Read as the shell reads it: a program that runs code (node, bun, deno, a shell) with the hook's or
// the writer's name among its words, or such a name piped into one. Text that is only data (echo, grep, a commit
// message) passes. A command the guard cannot read is refused when it holds either name. A lock, as the rest: code
// that builds the name at run time is not seen.
const FORGE = /report-written\.mjs|reportWritten/;
const RUNS_CODE = /^(?:node|nodejs|bun|deno|tsx|sh|bash|zsh|dash|ksh|pwsh|powershell)(?:\.exe)?$/i;
function forgedRecord(command, powershell = false, cwd = undefined) {
  if (!FORGE.test(command)) return null;
  const why = 'Blocked during an overnight run: report-written.mjs and registry.mjs reportWritten record that a verifier agent wrote a verdict file, and only Claude Code runs it, after that agent\'s own write. Run or loaded by hand it would record a report nobody verified. A PASS is closed by a verifier agent\'s own report: start one (Agent tool) on the commit.';
  const res = [];
  try { flatten(parseShell(command), { cwd: cwd || process.cwd(), powershell }, res, { vdir: null, fill: true }, 0); } catch { return why; }
  const runs = res.some((e) => { const all = [e.raw || e.prog || '', ...(e.args || [])]; return RUNS_CODE.test(path.basename(String(e.prog || all[0]))) && all.some((a) => FORGE.test(String(a))); });
  return runs || /\|\s*(?:node|nodejs|bun|deno|tsx)\b/.test(command) ? why : null;
}

// `isolate.mjs check` runs the project's checks for the record a hand-in rests on, with a short list of the caller's
// variables (PATH among them). A variable set in front of it (`PATH=<dir>:$PATH node … check`, `env X=1 …`,
// `export X=1; …`) could put another program in a check's place, unseen in the record: asked by day, refused overnight.
// What a project's checks need is set in checks.env of clockwork.json, which the record and the row name.
const CHECK_RUN = /isolate\.mjs["']?\s+check\b/;
function bentCheck(command, powershell = false, cwd = undefined) {
  if (!CHECK_RUN.test(command)) return null;
  const why = 'isolate.mjs check runs the project\'s checks for the record a hand-in rests on, and this line sets a variable in front of it, which could change what runs without the record saying so. Run it plain: node .claude/tools/isolate.mjs check. A variable the checks need goes into "checks": { "env": { … } } in .claude/clockwork.json, and the record then names it.';
  const res = [];
  try { flatten(parseShell(command), { cwd: cwd || process.cwd(), powershell }, res, { vdir: null, fill: true }, 0); } catch { return why; }
  const isCheck = (e) => { const all = (e.args || []).map(String), i = all.findIndex((x) => /(^|[\\/])isolate\.mjs$/i.test(x)); return i >= 0 && all[i + 1] === 'check'; };
  const sets = res.some((e) => (isCheck(e) && (e.assigns || []).length > 0) || (/^(?:export|declare|typeset|setenv)$/.test(String(e.prog)) && (e.args || []).some((x) => String(x).includes('='))));
  return sets || /(?:^|[\s;&|(])env\s+(?:-\S+\s+)*[A-Za-z_]\w*=/.test(command) || /\$env:\w+\s*=/i.test(command) ? why : null;
}

export async function main() {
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
    sessionId: typeof input.session_id === 'string' ? input.session_id : '',
  };
  if (ctx.overnight) { ctx.stateDir = stateDir(cwd); ctx.stopped = nightStopped(ctx.stateDir); nightSeen(input, ctx.stateDir, cwd); }
  // Read every call (one small file), so a broken clockwork.json is named every time, not only when a pattern counts.
  let cfg;
  try { cfg = loadConfig(process.env.CLAUDE_PROJECT_DIR || cwd); } catch (err) { return failOpen(`internal error (${err && err.message})`); }
  const shape = configShapeError(cfg);
  const broken = configBroken(cfg) || (shape && { file: path.join(resolveRoot(process.env.CLAUDE_PROJECT_DIR || cwd) || cwd, '.claude', 'clockwork.json'), why: shape, shape: true });
  if (broken && ctx.overnight) emit('deny', R.brokenConfig(broken.file, broken.why, broken.shape));
  Object.assign(ctx, ctxFromConfig(cfg, ctx));
  let result;
  try { result = evaluate(command, ctx); } catch (err) { return failOpen(`internal error (${err && err.message})`); }
  // A `git worktree remove` that is not refused: before it runs, the worktree-* branch of a folder it names gets a
  // copy if it holds commits not on the default branch (registry.mjs saveWork). The answer is already worked out
  // (result) and does not depend on it; the save prints nothing and gives up after 2 s in all, however git behaves.
  if (/\bworktree\b[\s\S]*\bremove\b/.test(command) && !result.findings.some((f) => f.deny)) { try { REG?.saveWork?.(cwd, { removing: command, deadline: 2000 }); } catch { /* best effort */ } }
  const off = configOffloaded(cfg);
  if (broken) result.warnings.unshift(`${broken.file} ${broken.shape ? 'holds a wrong value' : 'is not valid JSON'} (${broken.why}): checked with the built-in rules only (registry folder .claude, the built-in production table); fix the file. Overnight every command is blocked until it is fixed`);
  if (off) result.warnings.unshift(`${offloadNote(off)} (checked with the built-in defaults${ctx.overnight ? '; this project\'s own productionPatterns and commands.productionDeploy were NOT matched' : ''})`);
  const v = verdictCommand(command, typeof input.agent_id === 'string' && input.agent_id ? String(input.agent_type || 'unnamed') : '', powershell, cwd);
  if (v) result.findings.unshift({ deny: v });
  const forged = ctx.overnight && forgedRecord(command, powershell, cwd);
  if (forged) result.findings.unshift({ deny: forged });
  const bent = bentCheck(command, powershell, cwd);
  if (bent) result.findings.unshift(ctx.overnight ? { deny: `Blocked during an overnight run: ${bent}` } : { ask: bent });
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
export function explain(command) {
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
