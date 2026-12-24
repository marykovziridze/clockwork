#!/usr/bin/env node
// Clockwork guard-edit (PreToolUse, matcher "Edit|Write|NotebookEdit"). A matcher of letters and "|" is a list of
// exact tool names (https://code.claude.com/docs/en/hooks, "Matcher patterns", read 2026-11-17), so NotebookEdit is
// named. Managed file: do not edit in a project.
//
// Formats (verified 2026-09-30 against https://code.claude.com/docs/en/hooks.md, PreToolUse input "Write"/"Edit"):
//  - stdin: { session_id, cwd, hook_event_name:"PreToolUse", tool_name, tool_input:{ file_path, ... } }
//    (NotebookEdit's path field is read as notebook_path or file_path; unsure which, both are accepted.)
//  - stdout: { hookSpecificOutput:{ hookEventName:"PreToolUse", permissionDecision:"ask"|"deny", permissionDecisionReason } }
//
// What it does (AGENTS.md hard rule 5): a code edit in the MAIN checkout while other worktrees exist is asked
// about (denied overnight, when nobody can answer). Registry and project files under .claude/, PM/ and reports/
// are edited in the main copy on purpose and pass. A session isolated in a worktree is already blocked from
// the main checkout by Claude Code itself (docs: worktrees.md, "How Claude Code enforces isolation").
// Claims: an edit of a file another session holds (`registry.mjs claim`, any worktree, any spelling) is asked about
// (denied overnight). "Another session" = a different session_id (registry.mjs records CLAUDE_CODE_SESSION_ID,
// which docs env-vars.md say equals the hook's session_id), or a different worktree for a claim made by hand.
// D13 worktree copies: an Edit/Write of a gitignored kit file inside a linked worktree is asked about (denied overnight):
// the edit would be lost with the worktree; it belongs in the main copy.
// Registries (hard rule 3): an Edit/Write of a registry file of THIS project (main copy or a worktree copy) is asked
// about (denied overnight): rows go through registry.mjs under its lock. Another project's files (an onboarding staging
// copy) are not judged here.
// Path-scoped rules load only when Claude READS a matching file (docs memory.md), so a Write that creates a new file
// gets additionalContext naming the rule files that apply (PreToolUse additionalContext: docs hooks.md).
// It never crashes the session: in the day an internal error is a visible warning and the edit goes ahead; overnight
// (OVERNIGHT=1) nobody is there to see the warning, so the edit is denied instead (cross-check A-2, fail closed).
// A clockwork.json that is there but not valid JSON is an error, not "defaults" (A-5): in the day every check runs with
// the defaults and the warning names the file; overnight every edit is denied.
// Overnight, the guards' own files (.claude/hooks/, .claude/tools/, settings files, clockwork.json, .codex/hooks.json) are not edited
// (A-16): changing them could switch the guards off with nobody there to notice.
// iCloud offload: this hook reads .claude/clockwork.json and the .claude/rules/*.md frontmatter on every Edit/Write.
// An offloaded ("dataless") file is never read, since that read can wait forever and freeze every edit. Instead it
// fails OPEN with a one-line warning: clockwork.json → the default registry folder (.claude) and default claims
// settings, every check still runs; an offloaded rule file → left out of the path-rules list, named in the warning.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The kit's one offload check is registry.mjs offloadState (loaded only if registry.mjs itself is local; otherwise
// the same rule inline: a file with size but no blocks).
const REG_TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'registry.mjs');
const bareOffload = (p) => { try { const s = fs.statSync(p); return s.isFile() && process.platform === 'darwin' && s.size > 0 && s.blocks === 0 ? 'offloaded' : 'local'; } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'missing' : 'unreadable'; } };
let REG = null;
if (bareOffload(REG_TOOL) === 'local') { try { REG = await import(pathToFileURL(REG_TOOL).href); } catch { /* inline rule below */ } }
const offloadState = REG?.offloadState || bareOffload;
const offloadNote = REG?.offloadNote || ((p) => (process.platform === 'darwin' ? `not checked: ${p} is offloaded by iCloud — open it in Finder or run \`brctl download "${p}"\`, then re-run` : `not checked: ${p} is not stored on this disk (a cloud or sync placeholder) — make it available offline, then re-run`));
const notes = []; // one-line offload warnings, added to whatever this hook prints
const note = (msg) => { if (!notes.includes(msg)) notes.push(msg); };
const cfgNote = (f) => `${offloadNote(f)} (this edit was checked with the default settings: registry folder .claude)`;

const EXEMPT_TOP = new Set(['.claude', 'PM', 'reports']);
const REGISTRY_FILE = /^(TASKS|CLIENT|CLIENT-REQUESTS|FACTS|MEETING-LOG|OPEN-ASKS|APPROVAL-QUEUE|DOC-MAP|ROUTING)(-ARCHIVE)?\.md$/;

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
// Overnight only, for the morning report (registry.mjs night): every call sets the night's activity marks, and a
// refusal adds one line to the night's journal. Best effort: a mark or a line that cannot be written changes neither
// the answer nor what is printed.
let nightCall = null;
function nightSeen(input, root, cwd) {
  try { if (process.env.OVERNIGHT !== '1' || !REG?.nightMark) return; nightCall = { root, input }; REG.nightMark(root, cwd); } catch { /* best effort */ }
}
function nightRefused(reason) {
  try { if (nightCall) REG.nightJournal(nightCall.root, { k: 'guard', tool: nightCall.input.tool_name || 'Edit', input: nightCall.input.tool_input, why: reason, agent: nightCall.input.agent_type }); } catch { /* best effort */ }
}
const out = (obj) => {
  if (notes.length && !obj.systemMessage) obj.systemMessage = `clockwork guard-edit: ${notes.join('; ')}`;
  if (obj.hookSpecificOutput?.permissionDecision === 'deny') nightRefused(obj.hookSpecificOutput.permissionDecisionReason);
  fs.writeSync(1, JSON.stringify(obj)); process.exit(0);
};
const deny = (reason) => {
  nightRefused(reason);
  fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  fs.writeSync(2, `${reason}\n`); process.exit(2);
};
const warn = (msg) => (process.env.OVERNIGHT === '1'
  ? deny(`Blocked during an overnight run: Clockwork guard-edit could not check this edit (${msg}), and overnight nobody can review it, so it does not happen. Queue it for the user with node .claude/tools/registry.mjs mint A.`)
  : out({ systemMessage: `clockwork guard-edit: ${msg}. This edit was NOT checked.` }));
// The guards' own files and what they depend on (A-16; verify-g1 N1, N2), as a path relative to anything:
// .claude/hooks/…, .claude/tools/… (registry.mjs, which both guards import), .claude/*settings*.json,
// .claude/clockwork.json, .codex/hooks.json, the night's own state (.claude/.state/overnight*) and what only registry.mjs
// and the hooks write: the task records (.claude/.state/tasks/) and the night's journal and marks (.claude/.state/night/).
// .claude/agents/ too: the file named verifier there is the agent whose reports close tasks (registry.mjs passProof).
// Resolved, not spelled: a symlinked folder is followed (real path of the
// part that exists), and letter case is ignored where the disk ignores it (macOS, Windows: .claude/HOOKS is the folder).
const CI_FS = process.platform === 'darwin' || process.platform === 'win32';
const GUARD_FILE = new RegExp(String.raw`(^|/)\.claude/(hooks|tools|agents)/.+$|(^|/)\.claude/[^/]*settings[^/]*\.json$|(^|/)\.claude/clockwork\.json$|(^|/)\.codex/hooks\.json$|(^|/)\.claude/\.state/(overnight[^/]*|(tasks|night)/.+)$`, CI_FS ? 'i' : '');
function realish(abs) {
  const tail = [];
  for (let head = abs; ;) {
    try { const r = fs.realpathSync(head); return tail.length ? path.join(r, ...tail.reverse()) : r; } catch { /* go up */ }
    const up = path.dirname(head);
    if (up === head) return abs;
    tail.push(path.basename(head)); head = up;
  }
}
export const isGuardFile = (abs) => [path.resolve(abs), realish(path.resolve(abs))].some((p) => GUARD_FILE.test(p.split(path.sep).join('/')));
// Time budget (verify-g1 N4). The hook's own limit is 10 s (settings.json) and a timeout BLOCKS the edit (onFailure
// "block"), with Claude Code's text that names no cause. So git is asked as little as possible (one rev-parse per
// folder, one worktree list per repository, both cached for this run) and all git calls together get GIT_BUDGET_MS.
// When git has not answered within it: by day the edit goes ahead with a visible notice (a person is there, and a
// slow git must not block every edit); overnight it is refused with this guard's own reason.
const HOOK_START = Date.now();
const GIT_BUDGET_MS = Number(process.env.CLOCKWORK_GIT_BUDGET_MS) > 0 ? Number(process.env.CLOCKWORK_GIT_BUDGET_MS) : 6000;
let gitSlow = null; // set when the budget ran out: the checks that needed git are incomplete
const gitCache = new Map();
function git(cwd, args) {
  const key = `${cwd}\0${args.join('\0')}`;
  if (gitCache.has(key)) return gitCache.get(key);
  const left = GIT_BUDGET_MS - (Date.now() - HOOK_START);
  let v = null;
  const slow = (what) => `git did not answer in time (${GIT_BUDGET_MS / 1000} s for all its calls in this check; stuck on git ${what})`;
  if (left < 100) gitSlow = gitSlow || slow(args[0]);
  else {
    const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: Math.min(3000, left), env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } });
    if (r.error && r.error.code === 'ETIMEDOUT') gitSlow = gitSlow || slow(args[0]);
    v = r.status === 0 ? r.stdout.trim() : null;
  }
  gitCache.set(key, v);
  return v;
}
// One git call per repository: { top, gitdir, common } (absolute), or null outside a repository. A folder inside a
// checkout already asked about (no .git of its own on the way up) reuses that answer.
const probes = new Map();
function probe(dir) {
  const d = real(dir);
  if (probes.has(d)) return probes.get(d);
  for (const p of probes.values()) {
    if (!p || !(d === p.top || d.startsWith(p.top + path.sep))) continue;
    let nested = false;
    for (let x = d; x !== p.top && path.dirname(x) !== x; x = path.dirname(x)) if (fs.existsSync(path.join(x, '.git'))) { nested = true; break; }
    if (!nested) { probes.set(d, p); return p; }
  }
  const info = git(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir']);
  const [top, gitdir, common] = (info || '').split('\n');
  const p = info ? { top: real(top), gitdir, common } : null;
  probes.set(d, p);
  return p;
}
// One worktree list per repository (keyed by its common git dir): the worktree paths, main checkout first.
const wtCache = new Map();
function worktrees(dir) {
  const p = probe(dir);
  if (!p) return [];
  if (!wtCache.has(p.common)) {
    const list = git(p.top, ['worktree', 'list', '--porcelain']) || '';
    wtCache.set(p.common, list.split(/\n\s*\n/).filter((b) => b.startsWith('worktree ')).map((b) => ({ path: b.split('\n')[0].slice(9), prunable: /^prunable/m.test(b) })));
  }
  return wtCache.get(p.common);
}
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// Returns null (allow) or { others: [..] } when the file is inside a main checkout that has other worktrees.
export function mainCheckoutEdit(file, registryDir = '.claude') {
  let dir = path.dirname(path.resolve(file));
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const p = probe(dir);
  if (!p) return null; // not in a repository
  const { top, gitdir, common } = p;
  if (gitdir !== common) return null; // a linked worktree: this is the right place for code
  const rel = path.relative(real(top), path.join(real(dir), path.basename(file)));
  if (rel.startsWith('..')) return null;
  const first = rel.split(path.sep)[0];
  if (EXEMPT_TOP.has(first) || rel.startsWith(registryDir.replace(/\/+$/, '') + path.sep)) return null;
  const others = worktrees(dir).filter((w) => !w.prunable).map((w) => w.path).filter((x) => real(x) !== real(top));
  return others.length ? { others, rel } : null;
}

// D13: in a linked worktree of a project that gitignores .claude/, the kit files there are a .worktreeinclude copy.
// An edit to that copy (a design-system.md row, routing.md) is invisible to git and deleted with the worktree.
// Returns null, or { rel, main } with the main copy's absolute path.
const KIT_COPY = /(^|\/)\.claude\/(settings\.json|clockwork\.json|(hooks|tools|rules|skills|agents|workflows)\/.+)$/;
export function worktreeKitCopy(file) {
  let dir = path.dirname(path.resolve(file));
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const p = probe(dir);
  if (!p) return null;
  const { top, gitdir, common } = p;
  if (gitdir === common) return null; // the main checkout
  const rel = path.relative(real(top), path.join(real(dir), path.relative(dir, path.resolve(file)))).split(path.sep).join('/');
  if (rel.startsWith('..') || !KIT_COPY.test(rel)) return null;
  if (git(top, ['check-ignore', '--', rel]) === null) return null; // committed: merged like code
  const first = worktrees(dir)[0];
  return first ? { rel, main: path.join(first.path, rel) } : null;
}

// Claims of other sessions covering this file. The helpers live in registry.mjs next to this hook's folder.
async function heldByOthers(file, sessionId) {
  const R = REG;
  if (!R) { if (bareOffload(REG_TOOL) === 'offloaded') note(`${offloadNote(REG_TOOL)} (claims were not checked)`); return []; }
  let dir = path.dirname(path.resolve(file));
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const root = clockworkRoot(dir);
  if (!root) return []; // not in a Clockwork project
  const worktree = probe(dir)?.top || '';
  // registry.mjs loadConfig refuses an offloaded clockwork.json; the claims then use its defaults (siteDir '.').
  const cfgFile = path.join(root, '.claude', 'clockwork.json');
  const off = offloadState(cfgFile) === 'offloaded';
  if (off) note(cfgNote(cfgFile));
  let cfg = {};
  if (!off) try { cfg = R.loadConfig(root); } catch { /* broken: main() already named it; claims use the defaults */ }
  // The worktree roots from this run's cached git answers (registry.mjs would ask git again, with its own 10 s limit).
  const roots = new Set([real(root)]);
  for (const d of new Set([root, path.resolve(root, typeof cfg.siteDir === 'string' ? cfg.siteDir : '.')])) for (const w of fs.existsSync(d) ? worktrees(d) : []) roots.add(real(w.path));
  return R.claimsHolding(root, cfg, file, { sessionId, worktree, roots: [...roots].sort((x, y) => y.length - x.length) });
}
// registry.mjs resolveRoot, on this run's cached git answers: the folder with .claude/clockwork.json, mapped from a
// linked worktree to the main checkout. null outside a Clockwork project.
function clockworkRoot(start) {
  if (process.env.CLOCKWORK_ROOT) { const r = path.resolve(process.env.CLOCKWORK_ROOT); return fs.existsSync(path.join(r, '.claude', 'clockwork.json')) ? r : null; }
  let d = real(start);
  while (!fs.existsSync(path.join(d, '.claude', 'clockwork.json'))) { const up = path.dirname(d); if (up === d) return null; d = up; }
  const p = probe(d);
  if (!p || p.gitdir === p.common) return d;
  const main = worktrees(d)[0];
  if (!main) return null;
  const mapped = path.join(real(main.path), path.relative(real(p.top), d));
  return fs.existsSync(path.join(mapped, '.claude', 'clockwork.json')) ? mapped : null;
}

// This project's registry file? (the session's own project, resolved to the main copy, or a worktree copy of it)
// Registry files beyond the built-in names: whatever this project's clockwork.json idPrefixes names (solo: DECISIONS.md),
// each with the archive `registry.mjs rotate` writes beside it.
function idPrefixFiles(projectDir) {
  try {
    const f = path.join(projectDir, '.claude', 'clockwork.json');
    if (offloadState(f) === 'offloaded') return new Set();
    const p = JSON.parse(fs.readFileSync(f, 'utf8')).idPrefixes;
    return new Set(Object.values(p && typeof p === 'object' ? p : {}).filter((x) => typeof x === 'string').flatMap((x) => [x, x.replace(/(?:-ARCHIVE)?\.md$/, '-ARCHIVE.md')]));
  } catch { return new Set(); }
}
export function registryOfProject(file, projectDir, registryDir = '.claude') {
  if (!REGISTRY_FILE.test(path.basename(file)) && !idPrefixFiles(projectDir).has(path.basename(file))) return false;
  const d = real(path.dirname(path.resolve(file)));
  const want = registryDir.replace(/\/+$/, '');
  const roots = new Set([real(projectDir)]);
  for (const w of worktrees(projectDir)) roots.add(real(w.path));
  const top = probe(projectDir)?.top;
  const sub = top ? path.relative(real(top), real(projectDir)) : '';
  return [...roots].some((r) => d === real(path.join(r, want)) || d === real(path.join(r, sub, want)));
}

// Rule files whose `paths:` globs match this file (frontmatter list of quoted globs, {a,b} braces, ** and *).
function globRe(g) {
  const alts = (x) => { const m = /\{([^{}]*)\}/.exec(x); return m ? m[1].split(',').flatMap((o) => alts(x.slice(0, m.index) + o + x.slice(m.index + m[0].length))) : [x]; };
  return alts(g).map((a) => new RegExp(`^${a.split(/(\*\*\/|\*\*|\*|\?)/).map((t) => (t === '**/' ? '(?:.*/)?' : t === '**' ? '.*' : t === '*' ? '[^/]*' : t === '?' ? '[^/]' : t.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('')}$`));
}
// An offloaded rule file is never read: its path goes into `skipped` and it is not listed.
export function rulesFor(rel, rulesDir, skipped = []) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(rulesDir).filter((n) => n.endsWith('.md')); } catch { return out; }
  for (const n of names) {
    if (offloadState(path.join(rulesDir, n)) === 'offloaded') { skipped.push(path.join(rulesDir, n)); continue; }
    // CRLF read as LF: a rule file checked out with Windows line endings is still found (cross-check A-13).
    let text; try { text = fs.readFileSync(path.join(rulesDir, n), 'utf8').replace(/\r\n/g, '\n'); } catch { continue; }
    const fm = /^---\n([\s\S]*?)\n---/.exec(text);
    if (!fm) continue;
    const globs = [...fm[1].matchAll(/^\s*-\s*["']?([^"'\n]+?)["']?\s*$/gm)].map((m) => m[1]);
    if (globs.some((g) => globRe(g).some((re) => re.test(rel)))) out.push(n);
  }
  return out;
}

// Codex (CLOCKWORK_HOST=codex, set by .codex/hooks.json) edits through apply_patch: tool_input.command holds the patch,
// whose "*** Add/Update/Delete File: <path>" and "*** Move to: <path>" lines name every file it touches (paths relative
// to cwd). Codex has no "ask" (docs learn.chatgpt.com/docs/hooks: an "ask" makes the hook fail and the edit goes ahead),
// so every ask is a deny there, with a reason that sends the agent to the user.
const CODEX = process.env.CLOCKWORK_HOST === 'codex';
export function patchFiles(patch) {
  const files = [];
  for (const m of String(patch || '').matchAll(/^\*\*\* (Add File|Update File|Delete File|Move to): (.+?)\s*$/gm)) files.push({ file: m[2], added: m[1] === 'Add File' || m[1] === 'Move to' });
  return files;
}
const CODEX_NOTE = 'Codex cannot pause for the user\'s OK, so Clockwork blocked this. Ask the user in chat; go ahead only on their explicit yes, by the route they choose. ';
const decide = (reason, overnight) => out({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: overnight || CODEX ? 'deny' : 'ask', permissionDecisionReason: CODEX && !overnight ? CODEX_NOTE + reason : reason } });

// A verdict file is known by its NAME (<ID>-verify-<sha>.md), wherever the path points: "./", "//", "x/../" and a
// symlinked folder all reach the same file (verify-g5 N-6). The real path is checked too, for a symlinked file.
export const VERDICT_NAME_RE = /^[A-Z]+-\d+-verify-[0-9a-f]{7,40}(?:-[A-Za-z0-9]{1,12})?\.md$/i; // with a label: …-refuter.md, …-r2.md
export function isVerdictFile(file, cwd = process.cwd()) {
  const abs = path.resolve(cwd, String(file));
  if (VERDICT_NAME_RE.test(path.basename(abs))) return true;
  try { return VERDICT_NAME_RE.test(path.basename(fs.realpathSync(abs))); } catch { return false; }
}
// Only the kit's own verifier: "verifier" (project agent) or "clockwork-sessions:verifier" (plugin), not any
// plugin's agent that happens to be called verifier (verify-g5 N-8).
export const isVerifierAgent = (t) => /^(?:clockwork-sessions:)?verifier$/.test(String(t || ''));
// A subagent is told apart by agent_id: agent_type is ALSO set in a main session started with --agent
// (https://code.claude.com/docs/en/hooks, common input fields, read 2026-11-17: agent_id is the "Unique identifier for
// the subagent or in-process teammate the hook fires in"; agent_type is "Present when the session uses --agent or the
// hook fires inside a subagent"). unsure: the page does not say outright that a --agent main session has no agent_id.
export const subagentOf = (input) => (input && typeof input.agent_id === 'string' && input.agent_id ? String(input.agent_type || 'unnamed') : '');
// The stop time has passed (same rule as guard-bash nightStopped): the stop file, or the clock past stopEpoch.
const AFTER_STOP_EDIT = /^(HANDOVER[^/\\]*\.md|[^/\\]*LEDGER[^/\\]*\.md)$/i;
export function nightStopped(dir, now = Date.now()) {
  try {
    if (fs.existsSync(path.join(dir, 'overnight-stop'))) return true;
    let lim = null;
    try { lim = JSON.parse(fs.readFileSync(path.join(dir, 'overnight-limits.json'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') return true; }
    return !!lim && Number(lim.stopEpoch) > 0 && now / 1000 >= Number(lim.stopEpoch);
  } catch { return true; }
}
async function main() {
  if (process.stdin.isTTY) process.exit(0);
  const got = await readStdin();
  if (got.why) return warn(`could not read the hook input (${got.why})`);
  let input;
  try { input = JSON.parse(got.raw || '{}'); } catch { return warn('the hook input was not JSON'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return warn('the hook input was not a JSON object');
  const ti = input?.tool_input || {};
  let targets;
  if (input?.tool_name === 'apply_patch') {
    targets = patchFiles(ti.command ?? ti.input ?? ti.patch);
    if (!targets.length) return warn('apply_patch named no file this hook could read');
  } else {
    const file = ti.file_path || ti.notebook_path;
    if (typeof file !== 'string' || !file) return warn('the hook input named no file');
    targets = [{ file, added: input.tool_name === 'Write' }];
  }
  const overnight = process.env.OVERNIGHT === '1';
  // verify-g1 N16: a cwd that is not text is not used (path.join would throw: exit 1, neither allow nor deny).
  const inCwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const projectDir = process.env.CLAUDE_PROJECT_DIR || inCwd;
  if (overnight) { let root = projectDir; try { root = clockworkRoot(projectDir) || projectDir; } catch { /* the folder as given */ } nightSeen(input, root, inCwd); }
  // Hard rule 8 (cross-check B-3, C-12): a verifier's verdict file closes a task (registry.mjs status), so inside a
  // subagent only the verifier writes one. The main session (no agent_id, with or without --agent) is not checked: it
  // copies the verifier's returned report, and AGENTS.md rule 8 says that part is text only.
  const agentType = subagentOf(input);
  const verdict = agentType && !isVerifierAgent(agentType) && targets.find((t) => isVerdictFile(t.file, input.cwd || process.cwd()));
  if (verdict) return deny(`Blocked: ${verdict.file} is a verifier's verdict file (reports/<ID>-verify-<sha7>.md), which closes a task. Only the verifier agent writes it; this is the ${agentType} agent (AGENTS.md hard rule 8). Report what you did and stop; a fresh verifier checks it.`);
  let registryDir = '.claude';
  let broken = null;
  try {
    const cfgFile = path.join(projectDir, '.claude', 'clockwork.json');
    if (offloadState(cfgFile) === 'offloaded') note(cfgNote(cfgFile));
    else {
      let text = null;
      try { text = fs.readFileSync(cfgFile, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') broken = `${cfgFile} could not be read (${e.code || e.message})`; }
      if (text !== null) {
        let j;
        try { j = JSON.parse(text); } catch (e) { broken = `${cfgFile} is not valid JSON (${e.message})`; }
        if (!broken && (!j || typeof j !== 'object' || Array.isArray(j))) broken = `${cfgFile} is not a JSON object`; // [] as well (N16)
        else if (!broken) registryDir = typeof j.registryDir === 'string' && j.registryDir ? j.registryDir : '.claude';
      }
    }
  } catch (e) { return warn(`internal error (${e && e.message})`); }
  if (broken && overnight) return deny(`Blocked during an overnight run: ${broken}, so this project's rules cannot be read and no edit can be cleared. Overnight nobody can fix it, so every edit is blocked. Stop the run; the user fixes the file and starts the night again.`);
  if (broken) note(`${broken}: this edit was checked with the defaults (registry folder .claude); fix the file. Overnight every edit is blocked until it is fixed`);
  // Fix 10b follow-up (verify-g4 N13): after the stop time only the handover and the ledger are written; registry rows
  // go through registry.mjs (a Bash command, which guard-bash still lets through).
  if (overnight && nightStopped(path.join(clockworkRoot(projectDir) || projectDir, '.claude', '.state'))) {
    const other = targets.find((t) => !AFTER_STOP_EDIT.test(path.basename(t.file)));
    if (other) return deny(`Blocked: the overnight stop time has passed, so ${other.file} is not edited: no new work starts after it. Save what you have (git add <file> && git commit), update the registry rows with node .claude/tools/registry.mjs, and write the handover (HANDOVER-<date>-<slug>.md, then registry.mjs report). Only the handover and the ledger are written now.`);
  }
  if (overnight) {
    const g = targets.map((t) => (path.isAbsolute(t.file) ? t.file : path.join(inCwd, t.file))).find(isGuardFile);
    if (g) return deny(`Blocked during an overnight run: ${g} is one of Clockwork's own guard files or something they depend on (.claude/hooks/, .claude/tools/, a settings file, clockwork.json, .codex/hooks.json). Changing it overnight could switch the guards off with nobody there to notice. Queue the change for the user: node .claude/tools/registry.mjs mint A --title "<exact change, and why>", then carry on with other work.`);
  }
  const allRules = [];
  for (const t of targets) {
    let hit = null, held = [], regFile = false, rules = [], wtCopy = null;
    const abs = path.isAbsolute(t.file) ? t.file : path.join(inCwd, t.file);
    try {
      held = await heldByOthers(abs, input.session_id || '');
      hit = mainCheckoutEdit(abs, registryDir);
      regFile = registryOfProject(abs, projectDir, registryDir);
      if (!regFile) wtCopy = worktreeKitCopy(abs);
      if (t.added && !fs.existsSync(abs)) {
        let dir = path.dirname(abs); while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
        const top = probe(dir)?.top || projectDir;
        const rulesDir = [path.join(top, '.claude', 'rules'), path.join(projectDir, '.claude', 'rules')].find((d) => fs.existsSync(d));
        const skipped = [];
        if (rulesDir) rules = rulesFor(path.relative(real(top), path.join(real(dir), path.relative(dir, abs))).split(path.sep).join('/'), rulesDir, skipped).map((n) => path.join(rulesDir, n));
        for (const p of skipped) note(`${offloadNote(p)} (its path rules were not checked for this new file)`);
      }
    } catch (e) { return warn(`internal error (${e && e.message})`); }
    if (gitSlow && overnight) return deny(`Blocked during an overnight run: Clockwork guard-edit could not check this edit because ${gitSlow} (the hook has 10 s in all). Overnight nobody can review it, so it does not happen. Queue it for the user with node .claude/tools/registry.mjs mint A, then carry on with other work.`);
    if (gitSlow) note(`${gitSlow}, so this edit was NOT fully checked (main checkout, claims, worktree copies); it goes ahead. A git this slow is often iCloud fetching files: run git status in the project to see. Overnight such an edit is refused`);
    if (regFile) {
      decide(`${path.basename(abs)} is a registry file: registries are written only with registry.mjs, under its lock, so parallel sessions never overwrite each other's rows (AGENTS.md hard rule 3). `
        + 'Use node .claude/tools/registry.mjs mint/append/status for rows, line <FILE> --section "## …" --text "…" [--replace "<old line>"] for other lines, dedupe <ID> for a duplicate. Approve only a hand edit the user asked for.', overnight);
    }
    if (held.length) {
      const c = held[0];
      decide(`${path.basename(abs)} is claimed by session ${c.session} (${c.hit.join(', ')}; branch ${c.branch || '-'}; until ${c.until || c.expires}). `
        + 'Never edit a file another session holds: send that session the change you need (SendMessage), or ask the user. See the holders: node .claude/tools/registry.mjs claims', overnight);
    }
    if (wtCopy) {
      decide(`${wtCopy.rel} here is this worktree's gitignored copy (.claude/ is gitignored on purpose, D13): git never sees an edit to it and removing the worktree deletes it. `
        + `Make the change in the main copy, ${wtCopy.main}, from a session in the main checkout (Claude Code blocks edits to the main checkout from a worktree), or ask the user. Approve only a throwaway change.`, overnight);
    }
    if (hit) {
      decide(`${hit.rel} is in the MAIN checkout while ${hit.others.length} other worktree(s) exist (${hit.others.slice(0, 3).map((p) => path.basename(p)).join(', ')}). `
        + `Code is edited only in your own worktree (AGENTS.md hard rule 5): ${CODEX ? 'create one with `git worktree add`' : 'start one with `claude -w <task>` or use EnterWorktree'}, then edit there. `
        + 'Registry lines go through node .claude/tools/registry.mjs.', overnight);
    }
    for (const r of rules) if (!allRules.includes(r)) allRules.push(r);
  }
  const names = targets.map((t) => path.basename(t.file)).join(', ');
  if (allRules.length) out({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `Path-scoped rules apply to ${names} and load only when a matching file is READ, so a new file does not load them: ${allRules.join(', ')}. If you have not read them in this session, read them now and check this file against them before you go on.` } });
  if (notes.length) out({}); // fail open, but never silently
  process.exit(0);
}

// Any error main() did not catch is a warning by day and a deny overnight, never exit 1 (verify-g1 N16).
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) main().catch((e) => warn(`internal error (${e && e.message})`));
