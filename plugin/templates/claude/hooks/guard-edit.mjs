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
const out = (obj) => {
  if (notes.length && !obj.systemMessage) obj.systemMessage = `clockwork guard-edit: ${notes.join('; ')}`;
  fs.writeSync(1, JSON.stringify(obj)); process.exit(0);
};
const deny = (reason) => {
  fs.writeSync(1, JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
  fs.writeSync(2, `${reason}\n`); process.exit(2);
};
const warn = (msg) => (process.env.OVERNIGHT === '1'
  ? deny(`Blocked during an overnight run: Clockwork guard-edit could not check this edit (${msg}), and overnight nobody can review it, so it does not happen. Queue it for the user with node "$CLOCKWORK_TOOLS/registry.mjs" mint A.`)
  : out({ systemMessage: `clockwork guard-edit: ${msg}. This edit was NOT checked.` }));
// The guards' own files and what they depend on (A-16; verify-g1 N1, N2), as a path relative to anything:
// .claude/hooks/…, .claude/tools/… (registry.mjs, which both guards import), .claude/*settings*.json,
// .claude/clockwork.json, .codex/hooks.json. Resolved, not spelled: a symlinked folder is followed (real path of the
// part that exists), and letter case is ignored where the disk ignores it (macOS, Windows: .claude/HOOKS is the folder).
const CI_FS = process.platform === 'darwin' || process.platform === 'win32';
const GUARD_FILE = new RegExp(String.raw`(^|/)\.claude/(hooks|tools)/.+$|(^|/)\.claude/[^/]*settings[^/]*\.json$|(^|/)\.claude/clockwork\.json$|(^|/)\.codex/hooks\.json$`, CI_FS ? 'i' : '');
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
function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 3000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return r.status === 0 ? r.stdout.trim() : null;
}
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// Returns null (allow) or { others: [..] } when the file is inside a main checkout that has other worktrees.
export function mainCheckoutEdit(file, registryDir = '.claude') {
  let dir = path.dirname(path.resolve(file));
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const info = git(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir']);
  if (!info) return null; // not in a repository
  const [top, gitdir, common] = info.split('\n');
  if (gitdir !== common) return null; // a linked worktree: this is the right place for code
  const rel = path.relative(real(top), path.join(real(dir), path.basename(file)));
  if (rel.startsWith('..')) return null;
  const first = rel.split(path.sep)[0];
  if (EXEMPT_TOP.has(first) || rel.startsWith(registryDir.replace(/\/+$/, '') + path.sep)) return null;
  const list = git(top, ['worktree', 'list', '--porcelain']) || '';
  const others = list.split(/\n\s*\n/).filter((b) => b.startsWith('worktree ') && !/^prunable/m.test(b))
    .map((b) => b.split('\n')[0].slice(9)).filter((p) => real(p) !== real(top));
  return others.length ? { others, rel } : null;
}

// D13: in a linked worktree of a project that gitignores .claude/, the kit files there are a .worktreeinclude copy.
// An edit to that copy (a design-system.md row, routing.md) is invisible to git and deleted with the worktree.
// Returns null, or { rel, main } with the main copy's absolute path.
const KIT_COPY = /(^|\/)\.claude\/(settings\.json|clockwork\.json|(hooks|tools|rules|skills|agents|workflows)\/.+)$/;
export function worktreeKitCopy(file) {
  let dir = path.dirname(path.resolve(file));
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  const info = git(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir']);
  if (!info) return null;
  const [top, gitdir, common] = info.split('\n');
  if (gitdir === common) return null; // the main checkout
  const rel = path.relative(real(top), path.join(real(dir), path.relative(dir, path.resolve(file)))).split(path.sep).join('/');
  if (rel.startsWith('..') || !KIT_COPY.test(rel)) return null;
  if (spawnSync('git', ['-C', top, 'check-ignore', '-q', '--', rel], { timeout: 3000 }).status !== 0) return null; // committed: merged like code
  const first = (git(top, ['worktree', 'list', '--porcelain']) || '').split('\n').find((l) => l.startsWith('worktree '));
  return first ? { rel, main: path.join(first.slice(9), rel) } : null;
}

// Claims of other sessions covering this file. The helpers live in registry.mjs next to this hook's folder.
async function heldByOthers(file, sessionId) {
  const R = REG;
  if (!R) { if (bareOffload(REG_TOOL) === 'offloaded') note(`${offloadNote(REG_TOOL)} (claims were not checked)`); return []; }
  let dir = path.dirname(path.resolve(file));
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  let root;
  try { root = R.resolveRoot(dir, { quiet: true }); } catch { return []; } // not in a Clockwork project
  const worktree = git(dir, ['rev-parse', '--show-toplevel']) || '';
  // registry.mjs loadConfig refuses an offloaded clockwork.json; the claims then use its defaults (siteDir '.').
  const cfgFile = path.join(root, '.claude', 'clockwork.json');
  const off = offloadState(cfgFile) === 'offloaded';
  if (off) note(cfgNote(cfgFile));
  let cfg = {};
  if (!off) try { cfg = R.loadConfig(root); } catch { /* broken: main() already named it; claims use the defaults */ }
  return R.claimsHolding(root, cfg, file, { sessionId, worktree });
}

// This project's registry file? (the session's own project, resolved to the main copy, or a worktree copy of it)
// Registry files beyond the built-in names: whatever this project's clockwork.json idPrefixes names (solo: DECISIONS.md).
function idPrefixFiles(projectDir) {
  try {
    const f = path.join(projectDir, '.claude', 'clockwork.json');
    if (offloadState(f) === 'offloaded') return new Set();
    const p = JSON.parse(fs.readFileSync(f, 'utf8')).idPrefixes;
    return new Set(Object.values(p && typeof p === 'object' ? p : {}).filter((x) => typeof x === 'string'));
  } catch { return new Set(); }
}
export function registryOfProject(file, projectDir, registryDir = '.claude') {
  if (!REGISTRY_FILE.test(path.basename(file)) && !idPrefixFiles(projectDir).has(path.basename(file))) return false;
  const d = real(path.dirname(path.resolve(file)));
  const want = registryDir.replace(/\/+$/, '');
  const roots = new Set([real(projectDir)]);
  const list = git(projectDir, ['worktree', 'list', '--porcelain']) || '';
  for (const l of list.split('\n')) if (l.startsWith('worktree ')) roots.add(real(l.slice(9)));
  const top = git(projectDir, ['rev-parse', '--show-toplevel']);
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

async function main() {
  if (process.stdin.isTTY) process.exit(0);
  const got = await readStdin();
  if (got.why) return warn(`could not read the hook input (${got.why})`);
  let input;
  try { input = JSON.parse(got.raw || '{}'); } catch { return warn('the hook input was not JSON'); }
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
  const projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  let registryDir = '.claude';
  let broken = null;
  try {
    const cfgFile = path.join(projectDir, '.claude', 'clockwork.json');
    if (offloadState(cfgFile) === 'offloaded') note(cfgNote(cfgFile));
    else {
      let text = null;
      try { text = fs.readFileSync(cfgFile, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') broken = `${cfgFile} could not be read (${e.code || e.message})`; }
      if (text !== null) {
        try { registryDir = JSON.parse(text).registryDir || '.claude'; } catch (e) { broken = `${cfgFile} is not valid JSON (${e.message})`; }
      }
    }
  } catch (e) { return warn(`internal error (${e && e.message})`); }
  if (broken && overnight) return deny(`Blocked during an overnight run: ${broken}, so this project's rules cannot be read and no edit can be cleared. Overnight nobody can fix it, so every edit is blocked. Stop the run; the user fixes the file and starts the night again.`);
  if (broken) note(`${broken}: this edit was checked with the defaults (registry folder .claude); fix the file. Overnight every edit is blocked until it is fixed`);
  if (overnight) {
    const g = targets.map((t) => (path.isAbsolute(t.file) ? t.file : path.join(input.cwd || process.cwd(), t.file))).find(isGuardFile);
    if (g) return deny(`Blocked during an overnight run: ${g} is one of Clockwork's own guard files or something they depend on (.claude/hooks/, .claude/tools/, a settings file, clockwork.json, .codex/hooks.json). Changing it overnight could switch the guards off with nobody there to notice. Queue the change for the user: node "$CLOCKWORK_TOOLS/registry.mjs" mint A --title "<exact change, and why>", then carry on with other work.`);
  }
  const allRules = [];
  for (const t of targets) {
    let hit = null, held = [], regFile = false, rules = [], wtCopy = null;
    const abs = path.isAbsolute(t.file) ? t.file : path.join(input.cwd || process.cwd(), t.file);
    try {
      held = await heldByOthers(abs, input.session_id || '');
      hit = mainCheckoutEdit(abs, registryDir);
      regFile = registryOfProject(abs, projectDir, registryDir);
      if (!regFile) wtCopy = worktreeKitCopy(abs);
      if (t.added && !fs.existsSync(abs)) {
        let dir = path.dirname(abs); while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
        const top = git(dir, ['rev-parse', '--show-toplevel']) || projectDir;
        const rulesDir = [path.join(top, '.claude', 'rules'), path.join(projectDir, '.claude', 'rules')].find((d) => fs.existsSync(d));
        const skipped = [];
        if (rulesDir) rules = rulesFor(path.relative(real(top), path.join(real(dir), path.relative(dir, abs))).split(path.sep).join('/'), rulesDir, skipped).map((n) => path.join(rulesDir, n));
        for (const p of skipped) note(`${offloadNote(p)} (its path rules were not checked for this new file)`);
      }
    } catch (e) { return warn(`internal error (${e && e.message})`); }
    if (regFile) {
      decide(`${path.basename(abs)} is a registry file: registries are written only with registry.mjs, under its lock, so parallel sessions never overwrite each other's rows (AGENTS.md hard rule 3). `
        + 'Use node "$CLOCKWORK_TOOLS/registry.mjs" mint/append/status for rows, line <FILE> --section "## …" --text "…" [--replace "<old line>"] for other lines, dedupe <ID> for a duplicate. Approve only a hand edit the user asked for.', overnight);
    }
    if (held.length) {
      const c = held[0];
      decide(`${path.basename(abs)} is claimed by session ${c.session} (${c.hit.join(', ')}; branch ${c.branch || '-'}; until ${c.until || c.expires}). `
        + 'Never edit a file another session holds: send that session the change you need (SendMessage), or ask the user. See the holders: node "$CLOCKWORK_TOOLS/registry.mjs" claims', overnight);
    }
    if (wtCopy) {
      decide(`${wtCopy.rel} here is this worktree's gitignored copy (.claude/ is gitignored on purpose, D13): git never sees an edit to it and removing the worktree deletes it. `
        + `Make the change in the main copy, ${wtCopy.main}, from a session in the main checkout (Claude Code blocks edits to the main checkout from a worktree), or ask the user. Approve only a throwaway change.`, overnight);
    }
    if (hit) {
      decide(`${hit.rel} is in the MAIN checkout while ${hit.others.length} other worktree(s) exist (${hit.others.slice(0, 3).map((p) => path.basename(p)).join(', ')}). `
        + `Code is edited only in your own worktree (AGENTS.md hard rule 5): ${CODEX ? 'create one with `git worktree add`' : 'start one with `claude -w <task>` or use EnterWorktree'}, then edit there. `
        + 'Registry lines go through node "$CLOCKWORK_TOOLS/registry.mjs".', overnight);
    }
    for (const r of rules) if (!allRules.includes(r)) allRules.push(r);
  }
  const names = targets.map((t) => path.basename(t.file)).join(', ');
  if (allRules.length) out({ hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: `Path-scoped rules apply to ${names} and load only when a matching file is READ, so a new file does not load them: ${allRules.join(', ')}. If you have not read them in this session, read them now and check this file against them before you go on.` } });
  if (notes.length) out({}); // fail open, but never silently
  process.exit(0);
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) main();
