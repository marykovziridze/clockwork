#!/usr/bin/env node
// Clockwork isolate: runs a project's commands away from the user's real home folder, and checks out a commit for a
// verifier without cloning the repository. Managed file: do not edit in a project.
//
// Why: a project test that writes to ~/.claude (or a mutation check that removes the code refusing to) must hit a
// throwaway folder, never the user's settings; and a full clone per verifier fills the disk.
//
// Usage (from the project or one of its worktrees):
//   node isolate.mjs checkout <sha>            a detached worktree of <sha> in the temp folder (shares the repository's
//                                              objects: no clone). Refuses, exit 2, when the temp volume has less free
//                                              space than verify.minFreeGb in .claude/clockwork.json (default 5).
//                                              Removes its own folders older than 24 hours first. Last line: OK <path>
//                                              Where git may not write its worktree list (Claude Code's sandbox, since
//                                              2.1.323), a small repository of its own in the same place, which borrows
//                                              the objects: same files, branches and tags, no remote to push to.
//   node isolate.mjs run [--in <dir>] -- <command…>
//                                              runs the command with HOME, USERPROFILE, CLAUDE_CONFIG_DIR, the XDG
//                                              config, cache and data folders, the global git config (an empty file)
//                                              and, on Windows, APPDATA and LOCALAPPDATA pointing into a fresh temp
//                                              folder, deleted afterwards. Output and exit code are the command's own.
//                                              Before it starts, the command is shown to the project's own guard
//                                              (.claude/hooks/guard-bash.mjs, as Claude Code shows it a Bash call):
//                                              whatever the guard would refuse or ask about is refused here, and so
//                                              is everything when the guard is missing or fails. The guard is the one
//                                              of this tool's own project, whatever the caller's environment says, and
//                                              the night's rules apply while a night's lock is live there. The command
//                                              gets no standard input and may not name /dev/stdin, /dev/fd/… and the
//                                              like, so no script can be piped in unseen.
// A limit, not a wall: a command can still find the real home another way (os.userInfo().homedir, an absolute path),
// and npm's real cache stays in use so that installs do not download everything again.
//   node isolate.mjs check                     the project's own checks, as the hand-in asks for them: runs commands.build,
//                                              lint and test of .claude/clockwork.json (never the deploy commands) in
//                                              the checkout it is called from, each as `run` does (guard, throwaway
//                                              home, and only a short list of the caller's environment variables plus
//                                              checks.env) and for at most checks.timeoutMinutes (default 15). On screen:
//                                              one line per command; for a failure its last lines and a line "ERROR
//                                              <name>: <why> · full output: <log>". Each command's whole output goes
//                                              to a log, and what happened (the commit, whether anything was
//                                              uncommitted, exit codes, seconds) to <main checkout>/.claude/.state/
//                                              tasks/checks/<commit>.json, which registry.mjs status … "🔧 BUILT"
//                                              reads. Files there older than 7 days are deleted. commands.setup, when
//                                              set (npm ci), runs first, once per linked worktree.
//   node isolate.mjs clean [<path>]            removes that checkout (git worktree remove --force, then the folder);
//                                              without a path, only its own folders older than 24 hours.
// Output: its own last stdout line is "OK …" or "ERR …" (as registry.mjs); `run` adds nothing to the command's output
// unless it refused or could not start it. Exit: 0 done, 1 wrong use, a failed step or check, or a guard refusal by day, 2 not
// enough free disk space, 3 a guard refusal overnight (OVERNIGHT=1: only the user can unblock it).
// Test hook: CLOCKWORK_FAKE_FREE_BYTES replaces the measured free space.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CHECKOUT_PREFIX = 'clockwork-iso-';
const HOME_PREFIX = 'clockwork-home-';
const STALE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MIN_FREE_GB = 5;
const GB = 1024 ** 3;

class Refusal extends Error { constructor(message, exit = 1) { super(message); this.exit = exit; } }
const tmpRoot = () => fs.realpathSync(os.tmpdir());
const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8' });

// verify.minFreeGb from the clockwork.json next to this tool's folder; anything but a positive number is the default.
// This file's real place (a symlink to it, even with node --preserve-symlinks-main, leads here), and its project.
const SELF = fs.realpathSync(fileURLToPath(import.meta.url));
const ROOT = path.dirname(path.dirname(path.dirname(SELF)));
export function minFreeGb(configFile = path.join(path.dirname(SELF), '..', 'clockwork.json')) {
  try {
    const n = JSON.parse(fs.readFileSync(configFile, 'utf8'))?.verify?.minFreeGb;
    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : DEFAULT_MIN_FREE_GB;
  } catch { return DEFAULT_MIN_FREE_GB; }
}

function freeBytes(dir) {
  const fake = process.env.CLOCKWORK_FAKE_FREE_BYTES;
  if (fake !== undefined && fake !== '' && Number.isFinite(Number(fake))) return Number(fake);
  const st = fs.statfsSync(dir);
  return st.bavail * st.bsize;
}

// A folder this tool made: directly in the temp folder, with one of its two name prefixes. Nothing else is ever deleted.
function ownFolder(dir, prefixes = [CHECKOUT_PREFIX, HOME_PREFIX]) {
  let real;
  try { real = fs.realpathSync(dir); } catch { return null; }
  return path.dirname(real) === tmpRoot() && prefixes.some((p) => path.basename(real).startsWith(p)) ? real : null;
}

// A checkout made by borrowedCheckout: its .git is a folder; a worktree's is a file.
const ownRepository = (dir) => fs.statSync(path.join(dir, '.git'), { throwIfNoEntry: false })?.isDirectory() === true;

function removeCheckout(dir, repo) {
  if (repo && !ownRepository(dir)) git(['worktree', 'remove', '--force', dir], repo);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  if (repo) git(['worktree', 'prune'], repo);
}

// Checkouts and temp homes a stopped run left behind. Returns how many were removed.
function removeStale(repo, now = Date.now()) {
  let n = 0;
  for (const name of fs.readdirSync(tmpRoot())) {
    if (!name.startsWith(CHECKOUT_PREFIX) && !name.startsWith(HOME_PREFIX)) continue;
    const dir = path.join(tmpRoot(), name);
    try {
      const st = fs.lstatSync(dir);
      if (!st.isDirectory() || now - st.mtimeMs < STALE_MS) continue;
      removeCheckout(dir, name.startsWith(CHECKOUT_PREFIX) ? repo : null);
      n++;
    } catch { /* another run removed it, or it is not ours to read */ }
  }
  return n;
}

function repoRoot() {
  const r = git(['rev-parse', '--show-toplevel'], process.cwd());
  if (r.status !== 0) throw new Refusal('not inside a git repository: run it from the project or one of its worktrees');
  return r.stdout.trim();
}

// May git write its worktree list? Asked after `git worktree add` failed: any other failure is reported as it is.
function worktreesBlocked(common) {
  const list = path.join(common, 'worktrees');
  try { fs.accessSync(fs.existsSync(list) ? list : common, fs.constants.W_OK); return false; } catch (e) { return ['EPERM', 'EACCES', 'EROFS'].includes(e.code); }
}

// The commit in a repository of its own that borrows the project's objects (objects/info/alternates): nothing is copied
// and nothing is written in the project's .git. Branches, remote branches and tags keep their names, so `git diff
// main...HEAD` works; there is no remote, so a push from here reaches nothing. Returns what went wrong, or ''.
function borrowedCheckout(dir, sha, common) {
  const format = git(['rev-parse', '--show-object-format'], common).stdout.trim() || 'sha1';
  const step = (args) => { const r = git(args, dir); return r.status === 0 ? '' : (r.stderr || r.stdout || r.error?.message || 'git failed').trim().split('\n').pop(); };
  const failed = step(['init', '-q', `--object-format=${format}`]);
  if (failed) return failed;
  fs.writeFileSync(path.join(dir, '.git', 'objects', 'info', 'alternates'), `${path.join(common, 'objects')}\n`);
  const refs = ['heads', 'remotes', 'tags'].map((k) => `+refs/${k}/*:refs/${k}/*`);
  return step(['fetch', '-q', '--no-tags', '--update-head-ok', '--update-shallow', common, ...refs]) || step(['checkout', '-q', '--detach', sha]);
}

function checkout(args) {
  const sha = args[0];
  if (!sha || args.length !== 1 || sha.startsWith('-')) throw new Refusal('usage: isolate.mjs checkout <sha>');
  const repo = repoRoot();
  const commit = git(['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], repo);
  if (commit.status !== 0) throw new Refusal(`${sha} is not a commit in this repository`);
  const removed = removeStale(repo);
  if (removed) console.log(`removed ${removed} folder(s) older than 24 hours`);
  const limit = minFreeGb();
  let free;
  try { free = freeBytes(tmpRoot()); } catch (e) { throw new Refusal(`cannot read the free disk space of ${tmpRoot()} (${e.message}): no checkout without that number`, 2); }
  if (free < limit * GB) {
    throw new Refusal(`only ${(free / GB).toFixed(1)} GB free on the temp volume, under the ${limit} GB limit (verify.minFreeGb in .claude/clockwork.json): no checkout. Free disk space, or remove old checkouts with: node .claude/tools/isolate.mjs clean`, 2);
  }
  const dir = fs.mkdtempSync(path.join(tmpRoot(), `${CHECKOUT_PREFIX}${commit.stdout.trim().slice(0, 7)}-`));
  const r = git(['worktree', 'add', '--detach', dir, commit.stdout.trim()], repo);
  if (r.status === 0) return dir;
  let why = `git worktree add failed: ${(r.stderr || r.stdout).trim().split('\n').pop()}`;
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], repo).stdout.trim();
  if (common && worktreesBlocked(common)) {
    fs.mkdirSync(dir, { recursive: true }); // git may have removed the empty folder when it gave up
    const failed = borrowedCheckout(dir, commit.stdout.trim(), common);
    if (!failed) { console.log('NOTE git may not add a worktree here (Claude Code\'s sandbox), so this checkout is a small repository that borrows the project\'s objects. Use it as any other'); return dir; }
    why += `; a checkout that borrows the project's objects failed too: ${failed}`;
  }
  removeCheckout(dir, repo);
  throw new Refusal(why);
}

function clean(args) {
  if (args.length > 1) throw new Refusal('usage: isolate.mjs clean [<path>]');
  let repo = null;
  try { repo = repoRoot(); } catch { /* outside a repository the folder is still deleted */ }
  if (!args.length) return `removed ${removeStale(repo)} folder(s) older than 24 hours`;
  if (!fs.existsSync(args[0])) { if (repo) git(['worktree', 'prune'], repo); return `already gone: ${args[0]}`; }
  const dir = ownFolder(args[0], [CHECKOUT_PREFIX]);
  if (!dir) throw new Refusal(`${args[0]} is not a checkout this tool made (${CHECKOUT_PREFIX}* in ${tmpRoot()}): nothing removed`);
  if (ownRepository(dir)) { removeCheckout(dir, null); return `removed ${dir}`; }
  // The checkout's own repository, when it is run from somewhere else.
  const own = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], dir);
  removeCheckout(dir, own.status === 0 ? path.dirname(own.stdout.trim()) : repo);
  return `removed ${dir}`;
}

// The command's environment: a home of its own, the package cache of the real one (so an install does not download
// everything again), and a git identity (the temp home has no git config, and a test that commits needs one).
export function isolatedEnv(home, env = process.env, realHome = os.homedir()) {
  const out = { ...env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'), XDG_DATA_HOME: path.join(home, '.local', 'share'), GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig') };
  if (process.platform === 'win32') { out.APPDATA = path.join(home, 'AppData', 'Roaming'); out.LOCALAPPDATA = path.join(home, 'AppData', 'Local'); }
  out.npm_config_cache = env.npm_config_cache || env.NPM_CONFIG_CACHE || path.join(realHome, '.npm');
  for (const who of ['AUTHOR', 'COMMITTER']) {
    out[`GIT_${who}_NAME`] = env[`GIT_${who}_NAME`] || 'Clockwork isolate';
    out[`GIT_${who}_EMAIL`] = env[`GIT_${who}_EMAIL`] || 'isolate@example.invalid';
  }
  return out;
}

// One word of a shell command line, quoted so that a shell (and the guard's parser) reads it as exactly this text.
const shellWord = (w) => (/^[A-Za-z0-9_@%+=:,.\/-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`);
const SHELL_NAMES = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);
const progOf = (w) => path.basename(String(w).replace(/\\/g, '/')).toLowerCase().replace(/\.exe$/, '');
// A shell given neither -c nor a script file would take its commands from standard input, which the guard never sees.
function readsStdin(cmd) {
  if (!SHELL_NAMES.has(progOf(cmd[0]))) return false;
  for (let k = 1; k < cmd.length; k++) {
    const a = cmd[k];
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(a)) return false;
    if (/^-[A-Za-z]*s[A-Za-z]*$/.test(a)) return true;
    if (a === '-o' || a === '+o' || a === '-O' || a === '+O') { k++; continue; }
    if (!a.startsWith('-') && !a.startsWith('+')) return false;
  }
  return true;
}

// A night is running in this project: OVERNIGHT=1, or the launcher's lock (.claude/.state/overnight.lock, in this
// checkout or the main one) names a process that is alive. A lock that cannot be read counts as live.
export function nightOn(root = ROOT, env = process.env) {
  if (env.OVERNIGHT === '1') return true;
  const roots = [root];
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], root);
  if (common.status === 0 && path.dirname(common.stdout.trim()) !== root) roots.push(path.dirname(common.stdout.trim()));
  for (const r of roots) {
    let text;
    try { text = fs.readFileSync(path.join(r, '.claude', '.state', 'overnight.lock'), 'utf8'); } catch (e) { if (e.code === 'ENOENT') continue; return true; }
    const pids = [...text.matchAll(/^(?:claude_)?pid=(\d+)$/gm)].map((m) => Number(m[1]));
    if (!pids.length) return true;
    for (const pid of pids) { try { process.kill(pid, 0); return true; } catch (e) { if (e.code === 'EPERM') return true; } }
  }
  return false;
}

// A file name through which a script could reach the command unseen, on the output streams the command inherits.
const STREAM_FILE = /\/dev\/(stdin|stdout|stderr|tty|fd\/)|\/proc\/[^/]+\/fd\//;
// Windows starts the command through cmd.exe, which would read these characters in a word as its own syntax.
export const windowsUnsafe = (cmd) => cmd.find((w) => /[&|<>^%"\r\n]/.test(w));

// The project's guard judges the command as it would a Bash call: `cd <--in dir> && <command>`, each word quoted.
// Returns null when the command may run, else the reason. Anything but a clear "no objection" is a refusal.
function guardRefusal(cmd, inDir, night) {
  if (progOf(cmd[0]) === 'eval') return 'eval runs text the guard cannot read';
  const stream = cmd.find((w) => STREAM_FILE.test(w));
  if (stream) return `"${stream}" names an input or output stream as a file, through which a script could reach the command unseen`;
  if (process.platform === 'win32' && windowsUnsafe(cmd) !== undefined) return `"${windowsUnsafe(cmd)}" holds a character cmd.exe reads as its own (& | < > ^ % " or a line break). Put the command in a script file`;
  if (readsStdin(cmd)) return `${progOf(cmd[0])} without -c or a script file reads its commands from standard input, which the guard cannot see. Use ${progOf(cmd[0])} -c '<commands>'`;
  return guardSays(`${inDir ? `cd ${shellWord(inDir)} && ` : ''}${cmd.map(shellWord).join(' ')}`, night);
}
// `command`: a whole shell line, as the Bash tool would be given it.
function guardSays(command, night) {
  if (!/[\\/]\.claude[\\/]tools[\\/]isolate\.mjs$/i.test(SELF)) return `this tool is not in a project's .claude/tools folder (${SELF}), so it has no guard to ask`;
  const hook = path.join(ROOT, '.claude', 'hooks', 'guard-bash.mjs');
  if (!fs.existsSync(hook)) return `${hook} not found, so the command cannot be checked`;
  // The guard reads its project from the environment: it gets this tool's project, never the caller's word for it.
  const env = { ...process.env, CLAUDE_PROJECT_DIR: ROOT };
  delete env.CLOCKWORK_ROOT;
  if (night) env.OVERNIGHT = '1';
  const input = { session_id: 'clockwork-isolate', cwd: process.cwd(), hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } };
  const r = spawnSync(process.execPath, [hook], { input: JSON.stringify(input), cwd: process.cwd(), env, encoding: 'utf8', timeout: 30000 });
  let out = null;
  if (r.stdout && r.stdout.trim()) { try { out = JSON.parse(r.stdout); } catch { return 'the guard gave an answer that cannot be read'; } }
  const decision = out?.hookSpecificOutput?.permissionDecision;
  if (r.status === 2 || decision === 'deny' || decision === 'ask') {
    const why = out?.hookSpecificOutput?.permissionDecisionReason || r.stderr.trim() || 'refused';
    return decision === 'ask' ? `${why} Run it without the isolate.mjs wrapper, so that you are asked.` : why;
  }
  if (r.error || r.status !== 0) return `the guard did not finish (${r.error ? r.error.message : `exit ${r.status}`}), so the command was not checked`;
  if (/NOT checked/.test(out?.systemMessage || '')) return out.systemMessage;
  return null;
}

// A fresh home for one command, with the folders its environment names; drop() deletes it.
function tempHome(base = process.env) {
  const home = fs.mkdtempSync(path.join(tmpRoot(), HOME_PREFIX)), env = isolatedEnv(home, base);
  for (const d of [env.CLAUDE_CONFIG_DIR, env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME, env.XDG_DATA_HOME, env.APPDATA, env.LOCALAPPDATA]) if (d) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
  return { env, dir: home, drop: () => { try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the next checkout removes it after 24 hours */ } } };
}

function run(args) {
  let cwd = process.cwd();
  if (args[0] === '--in') {
    if (!args[1]) throw new Refusal('usage: isolate.mjs run [--in <dir>] -- <command…>');
    cwd = path.resolve(args[1]); args = args.slice(2);
    if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Refusal(`--in ${cwd}: not a folder`);
  }
  if (args[0] !== '--' || !args[1]) throw new Refusal('usage: isolate.mjs run [--in <dir>] -- <command…>');
  const inDir = cwd === process.cwd() ? null : cwd;
  const night = nightOn();
  const refused = guardRefusal(args.slice(1), inDir, night);
  if (refused) throw new Refusal(`guard: ${refused}`, night ? 3 : 1);
  return new Promise((done) => {
    let child, drop = () => {};
    try {
      const home = tempHome(), env = home.env;
      drop = home.drop;
      // Windows: npm, pnpm and the like are .cmd files, which only a shell starts.
      child = spawn(args[1], args.slice(2), { cwd, env, stdio: ['ignore', 'inherit', 'inherit'], shell: process.platform === 'win32' });
    } catch (e) { drop(); console.log(`ERR could not start ${args[1]}: ${e.message}`); done(1); return; }
    const forward = (sig) => { try { child.kill(sig); } catch { /* already gone */ } };
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => forward(sig));
    child.on('error', (e) => { drop(); console.log(`ERR could not start ${args[1]}: ${e.message}`); done(127); });
    child.on('close', (code, signal) => { drop(); done(signal ? 1 : code ?? 1); });
  });
}

// ---------- check: the project's own build, lint and test, run and recorded by the tool ----------
// Why: a builder that types "build ok · test ok" is believed by nobody; the tool that ran them can say it. One record
// per commit (<main checkout>/.claude/.state/tasks/checks/<commit>.json, written only here; overnight the guards refuse
// any other write under .claude/.state/tasks/):
//   { v: 1, head, worktree, clean, dirty: [up to 5 lines of git status], left: [{ s: status line, h: content hash }], env,
//     at, runs: [{ name, cmd, exit, secs, timedOut, stopped, prog: [{ name, path, odd }], log }] }
// A hand-in (registry.mjs, proofOf) reads the record of exactly the commit handed in. A run in the main checkout (the
// night's launch makes one) is also kept in before-<commit>.json, { v: 1, head, kept: [{ at, runs: [{ name, cmd, exit,
// timedOut }] }] }, the last ten: what a task's red check is told apart by, in words only (beforeOf). Not kept: a
// worktree's run (it may lack what the main checkout has), one with any file uncommitted but the kit's own records,
// before or after it, or a commit made meanwhile (it says nothing about the commit), a stopped one, and a check the guard refused.
// commands.setup (npm ci) runs before the checks as one more command (guard, time limit, log, record), once per linked
// worktree: its mark is <the worktree's git dir>/clockwork-setup, which goes when the worktree does. While it fails no
// check runs. Never in the main checkout: that one is the user's, with their own server perhaps running from it. For
// the same reason it is skipped, and said, when a folder git does not track in the worktree is a link to one
// outside it (node_modules linked to the main checkout's): `npm ci` would empty the folder behind the link.
const CHECKS = ['build', 'lint', 'test']; // never commands.previewDeploy or commands.productionDeploy
const DEFAULT_CHECK_MINUTES = 15, KEEP_CHECKS_MS = 7 * STALE_MS;
// Where the checks run, and where the commands and the record are. The checkout is the one the caller stands in when
// it belongs to this tool's repository (a builder's worktree, also when the tool was started by its path in the main
// checkout), else the tool's own. Commands and record: the main checkout's, as registry.mjs reads them.
function checkPlaces() {
  const ask = (dir) => { const r = git(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], dir); return r.status === 0 ? r.stdout.trim().split('\n').map((p) => fs.realpathSync(p)) : null; };
  const own = ask(ROOT), here = ask(process.cwd());
  if (!own) return { top: null, run: ROOT, main: ROOT, trees: [ROOT] };
  const rel = path.relative(own[0], ROOT), top = here && here[1] === own[1] ? here[0] : own[0];
  const list = git(['worktree', 'list', '--porcelain'], ROOT).stdout || '', main = /^worktree (.+)$/m.exec(list)?.[1];
  return { top, run: path.join(top, rel), main: main ? path.join(fs.realpathSync(main), rel) : ROOT, trees: [...list.matchAll(/^worktree (.+)$/gm)].map((m) => m[1]) };
}
// The environment of a check: a short list of the caller's variables (never the whole environment: SKIP_E2E=1 or
// CI=1 typed in front of the command must not turn a check green), the throwaway home, then checks.env of
// clockwork.json: what the project sets on purpose, named in the record and the row. A value may start with ~ for the
// real home (a tool kept there: ~/.npmrc, Playwright's browsers, rustup, gradle); the checks can then write there.
// PATH is passed on as it is: the guard asks about (overnight: refuses) a variable set in front of this command.
const ENV_PASS = /^(PATH|USER|LOGNAME|SHELL|LANG|LC_[A-Z_]+|TERM|TZ|TMPDIR|TEMP|TMP|https?_proxy|HTTPS?_PROXY|no_proxy|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|SystemRoot|SYSTEMROOT|SystemDrive|windir|ComSpec|COMSPEC|PATHEXT|ProgramFiles|ProgramData|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|npm_config_cache|NPM_CONFIG_CACHE)$/;
function checkEnv(cfg) {
  const given = cfg.checks?.env && typeof cfg.checks.env === 'object' && !Array.isArray(cfg.checks.env) ? cfg.checks.env : {}, extra = {};
  for (const [k, v] of Object.entries(given)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string') throw new Refusal(`checks.env in .claude/clockwork.json: "${k}" must be a variable name with a text value`);
    extra[k] = v === '~' || /^~[\\/]/.test(v) ? path.join(os.homedir(), v.slice(2)) : v;
  }
  return { base: Object.fromEntries(Object.entries(process.env).filter(([k]) => ENV_PASS.test(k))), extra };
}
// The programs a command line starts (its first word, and the first after && || ; |), found with the PATH the check
// really uses, by their real path: a PATH bent earlier on the line or in the session shows here, at the point of
// execution. A word with a slash is the project's own script and is not looked up; npm scripts' node_modules/.bin
// is npm's business. Odd, and named everywhere: a temp folder, the project or one of its worktrees, or another place
// than the one the launch check found (a run in the main checkout, as overnight.sh makes one, keeps programs.json).
function programsOf(cmd, env, cwd) {
  const names = cmd.split(/&&|\|\||[;|\n]/).map((part) => part.trim().split(/\s+/).find((w) => !/^[A-Za-z_]\w*=/.test(w)) || '').filter((w) => /^[\w.+-]+$/.test(w));
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  const find = (name) => { for (const d of String(env.PATH || '').split(path.delimiter)) for (const x of exts) { try { const f = path.resolve(cwd, d || '.', name + x); if (fs.statSync(f).isFile()) return fs.realpathSync(f); } catch { /* not here */ } } return ''; };
  return [...new Set(names)].map((name) => ({ name, path: find(name) })).filter((x) => x.path);
}
export function oddPlace(file, roots, ref) {
  const inside = (root) => file.startsWith(root + path.sep);
  if (ref === file) return '';
  return [tmpRoot(), '/tmp', '/private/tmp', '/var/tmp'].some(inside) ? 'a temp folder' : roots.some(inside) ? 'inside the project' : ref ? `not where the launch check found it: ${ref}` : '';
}
// What a status line's file holds now: forgiven as "left by the checks" only while this stays what they left.
const hashOf = (top, line) => { try { const f = path.join(top, line.slice(3).split(' -> ').pop().replace(/^"|"$/g, '')); return fs.statSync(f).isDirectory() ? 'dir' : crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 16); } catch { return 'gone'; } };
// When a process started, as ps prints it: with the pid, enough to know a process again. null: not known (Windows).
const startOf = (pid) => { if (process.platform === 'win32') return null; const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' }); return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null; };
const killGroup = (pid) => { try { if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F']); else process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ } };
// What a check that was killed outright (SIGKILL, a crash) left in this worktree: its marker names the command's
// process group and temp home. Only a group whose leader is still the process the marker names (pid and start time)
// is stopped. Not covered: Windows (no start time), and a child that left its group.
function sweepKilled(dir, top) {
  for (const f of fs.readdirSync(dir).filter((n) => /^\.running-\d+\.json$/.test(n))) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (m.worktree !== top) continue;
      try { process.kill(m.pid, 0); continue; } catch (e) { if (e.code === 'EPERM') continue; } // that check still runs
      if (m.childStart && startOf(m.child) === m.childStart) killGroup(m.child);
      if (ownFolder(m.home, [HOME_PREFIX])) fs.rmSync(m.home, { recursive: true, force: true });
      fs.rmSync(path.join(dir, f), { force: true });
      console.log(`NOTE cleaned up after a check that was killed here (${m.name}): what it had started, and its temp home`);
    } catch { /* a marker being written or removed */ }
  }
}
// One command through a shell, its whole output in `log`, stopped with everything it started after `ms`.
// `on.stop` is set while it runs (the one signal handler of `check` calls it); `on.mark`: the marker for sweepKilled.
function runLogged(cmd, cwd, log, ms, env, on) {
  const home = tempHome(env.base), fd = fs.openSync(log, 'w');
  Object.assign(home.env, env.extra);
  return new Promise((done) => {
    let child = null, timer = null, timedOut = false, over = false;
    const end = (exit, why = '') => { if (over) return; over = true; on.stop = null; clearTimeout(timer); fs.closeSync(fd); home.drop(); fs.rmSync(on.mark, { force: true }); done({ exit, why, timedOut }); };
    try { child = spawn(cmd, { cwd, env: home.env, shell: true, stdio: ['ignore', fd, fd], detached: process.platform !== 'win32' }); } catch (e) { end(127, `could not start: ${e.message}`); return; }
    on.stop = () => killGroup(child.pid);
    try { fs.writeFileSync(on.mark, JSON.stringify({ pid: process.pid, child: child.pid, childStart: startOf(child.pid), home: home.dir, worktree: on.worktree, name: on.name })); } catch { /* no marker: nothing to sweep */ }
    timer = setTimeout(() => { timedOut = true; killGroup(child.pid); }, ms);
    child.on('error', (e) => end(127, `could not start: ${e.message}`));
    child.on('close', (code, signal) => end(timedOut ? 124 : signal ? 1 : code ?? 1));
  });
}
// A log over 2 MB keeps its first 256 KB and its last 1 MB.
function capLog(log) {
  try {
    const size = fs.statSync(log).size, HEAD = 256 * 1024, TAIL = 1024 * 1024;
    if (size <= 2 * TAIL) return;
    const fd = fs.openSync(log, 'r'), head = Buffer.alloc(HEAD), tail = Buffer.alloc(TAIL);
    fs.readSync(fd, head, 0, HEAD, 0); fs.readSync(fd, tail, 0, TAIL, size - TAIL); fs.closeSync(fd);
    fs.writeFileSync(log, Buffer.concat([head, Buffer.from(`\n… ${size - HEAD - TAIL} bytes cut here by isolate.mjs check …\n`), tail]));
  } catch { /* the log stays as it is */ }
}
const tailOf = (log) => { try { const fd = fs.openSync(log, 'r'), size = fs.fstatSync(fd).size, buf = Buffer.alloc(Math.min(size, 4000)); fs.readSync(fd, buf, 0, buf.length, size - buf.length); fs.closeSync(fd); return buf.toString('utf8').split(/\r?\n/).filter((l) => l.trim()).slice(-12).map((l) => `  ${l.slice(0, 200)}`); } catch { return []; } };
// A failure that looks like a tool or a login the throwaway home does not have.
const HOME_HINT = /ENOENT|command not found|not installed|is not recognized|Executable doesn't exist|browserType\.launch|E401|ENEEDAUTH|401 Unauthorized|rustup|GRADLE_USER_HOME|Could not find or load main class/i;

// A folder git does not track in this worktree that is a link out of it, or '' (a linked file, such as .env, is not
// one: an install does not empty it). A link that leads nowhere, and git not answering, count as one. Not seen: a
// link that is itself committed, and one inside a folder that is ignored as a whole.
function linkOut(top) {
  const r = git(['status', '--porcelain', '--ignored', '--untracked-files=normal', '-z'], top);
  if (r.status !== 0) return 'something here (git status did not answer)';
  for (const f of r.stdout.split('\0').filter((l) => /^(?:\?\?|!!) /.test(l)).map((l) => l.slice(3).replace(/\/$/, ''))) {
    const p = path.join(top, f);
    try {
      if (!fs.lstatSync(p).isSymbolicLink()) continue;
      let to; try { to = fs.realpathSync(p); if (!fs.statSync(to).isDirectory()) continue; } catch { to = path.resolve(path.dirname(p), fs.readlinkSync(p)); }
      if (to !== top && !to.startsWith(top + path.sep)) return f;
    } catch { /* gone meanwhile */ }
  }
  return '';
}

async function check(args) {
  if (args.length) throw new Refusal('usage: isolate.mjs check   (no arguments: it runs commands.build, lint and test of .claude/clockwork.json)');
  const at = checkPlaces();
  let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(path.join(at.main, '.claude', 'clockwork.json'), 'utf8')) || {}; } catch { /* no commands */ }
  const todo = CHECKS.map((name) => [name, typeof cfg.commands?.[name] === 'string' ? cfg.commands[name].trim() : '']).filter(([, cmd]) => cmd);
  if (!todo.length) { console.log('OK checks: none set up (commands.build, lint and test in .claude/clockwork.json are empty)'); return 0; }
  const setup = typeof cfg.commands?.setup === 'string' ? cfg.commands.setup.trim() : '', gitDir = at.top && at.trees[0] && at.top !== fs.realpathSync(at.trees[0]) ? git(['rev-parse', '--absolute-git-dir'], at.top).stdout.trim() : '';
  const inTop = at.top ? path.relative(at.top, at.run).split(path.sep).join('/') : '', setupMark = gitDir && path.join(gitDir, `clockwork-setup${inTop && `-${encodeURIComponent(inTop)}`}`), setupDone = () => { try { return fs.readFileSync(setupMark, 'utf8') === setup; } catch { return false; } };
  if (setup && gitDir && !setupDone()) {
    const out = linkOut(at.top);
    if (out) console.log(`NOTE setup skipped: ${out} is a link to a folder outside this worktree, and setup could change what is there. The checks run with what is linked`);
    else todo.unshift(['setup', setup]);
  }
  const mins = typeof cfg.checks?.timeoutMinutes === 'number' && cfg.checks.timeoutMinutes > 0 && cfg.checks.timeoutMinutes <= 720 ? cfg.checks.timeoutMinutes : DEFAULT_CHECK_MINUTES;
  const env = checkEnv(cfg), envNames = Object.keys(env.extra);
  const head = at.top ? git(['rev-parse', '--verify', '-q', 'HEAD'], at.top).stdout.trim() || null : null;
  const status = () => (head ? git(['status', '--porcelain'], at.top).stdout.split('\n').filter(Boolean) : []);
  const dir = path.join(at.main, '.claude', '.state', 'tasks', 'checks'), night = nightOn(), runs = [], file = path.join(dir, `${head}.json`);
  try { fs.mkdirSync(dir, { recursive: true }); fs.accessSync(dir, fs.constants.W_OK); } catch (e) { throw new Refusal(`cannot write ${dir} (${e.code}): the checks' record and logs go to the main checkout. With Claude Code's sandbox on, add that folder to sandbox.filesystem.allowWrite in .claude/settings.local.json, or run this from a session that may write there`); }
  for (const f of fs.readdirSync(dir)) { try { if (Date.now() - fs.statSync(path.join(dir, f)).mtimeMs > KEEP_CHECKS_MS) fs.rmSync(path.join(dir, f), { force: true }); } catch { /* another run removed it */ } }
  sweepKilled(dir, at.top);
  // Uncommitted changes make a run count for no hand-in. What the checks themselves left in this worktree (a coverage
  // folder, a touched lockfile; `left` of its latest record, on this commit or an earlier one) does not, while the
  // file still holds what they left: it is named instead.
  const records = fs.readdirSync(dir).filter((f) => /^[0-9a-f]{40,}\.json$/.test(f)).map((f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } });
  const latest = records.filter((r) => r && r.worktree === at.top && Array.isArray(r.left)).sort((a, b) => String(a.at).localeCompare(String(b.at))).at(-1);
  const known = (latest?.left || []).filter((x) => x && hashOf(at.top, String(x.s)) === x.h).map((x) => x.s);
  const atStart = status(), dirty = atStart.filter((l) => !known.includes(l));
  const refFile = path.join(dir, 'programs.json'), roots = at.trees.map((t) => { try { return fs.realpathSync(t); } catch { return t; } });
  let ref = {}; try { ref = JSON.parse(fs.readFileSync(refFile, 'utf8')) || {}; } catch { /* no launch check yet */ }
  process.stdout.on('error', () => {}); // `check | head`: the reader left; the checks and the record go on
  const on = { stop: null, mark: path.join(dir, `.running-${process.pid}.json`), worktree: at.top, name: '' };
  let exit = 0, stopped = '';
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { stopped ||= sig; on.stop?.(); }); // one handler: it stops the command running now
  for (const [name, cmd] of todo) {
    if (stopped) break;
    const log = path.join(dir, `${(head || 'no-commit').slice(0, 12)}-${name}.log`), t0 = Date.now();
    const refused = STREAM_FILE.test(cmd) ? 'it names an input or output stream as a file' : guardSays(`cd ${shellWord(at.run)} && ${cmd}`, night);
    if (refused) fs.writeFileSync(log, `the guard refused it: ${refused}\n`);
    on.name = name;
    const prog = refused ? [] : programsOf(cmd, { ...env.base, ...env.extra }, at.run).map((x) => { const odd = oddPlace(x.path, roots, ref[x.name] || ''); return odd ? { ...x, odd } : x; });
    for (const x of prog.filter((y) => y.odd)) console.log(`NOTE ${name}: ${x.name} ran from ${x.path} (${x.odd})`);
    const r = refused ? { exit: night ? 3 : 1, why: `the guard refused it: ${refused}`, timedOut: false } : await runLogged(cmd, at.run, log, mins * 60000, env, on);
    const secs = Math.round((Date.now() - t0) / 1000);
    capLog(log);
    runs.push({ name, cmd, exit: stopped && !r.exit ? 1 : r.exit, secs, timedOut: r.timedOut, ...(stopped ? { stopped: true } : {}), ...(refused ? { refused: true } : {}), prog, log });
    if (stopped) break;
    if (r.exit === 0 && name === 'setup' && !stopped && !prog.some((x) => x.odd)) { try { fs.writeFileSync(setupMark, setup); } catch { /* it runs again next time */ } }
    if (r.exit === 0) { console.log(`${name} ok · ${secs} s`); continue; }
    exit = Math.max(exit, refused && night ? 3 : 1);
    console.log(refused ? `${name} REFUSED by the guard` : `${name} ${r.timedOut ? 'DID NOT END' : `FAILED (exit ${r.exit})`} · ${secs} s`);
    const tail = refused ? [] : tailOf(log);
    for (const l of tail) console.log(l);
    console.log(`ERROR ${name}: ${r.timedOut ? `no end after ${mins} min (checks.timeoutMinutes in .claude/clockwork.json), stopped. A command that never ends (a dev server, a watcher) is not a check` : r.why || `exit ${r.exit}`} · full output: ${log}`);
    if (!refused && !r.timedOut && (r.exit === 127 || HOME_HINT.test(tail.join('\n')))) console.log('HINT the checks run with a throwaway home and a short list of environment variables. A tool or login kept in the real home (~/.npmrc, Playwright\'s browsers, rustup, gradle) is named in checks.env of .claude/clockwork.json, such as "checks": { "env": { "PLAYWRIGHT_BROWSERS_PATH": "~/Library/Caches/ms-playwright" } } (a value may start with ~)');
    if (name === 'setup') break; // no check on top of a setup that failed
  }
  const left = status().filter((l) => !dirty.includes(l)).slice(0, 50).map((l) => ({ s: l, h: hashOf(at.top, l) })), odd = [...new Set(runs.flatMap((x) => x.prog.filter((y) => y.odd).map((y) => `, ${y.name} ran from ${y.path}`)))].join('');
  if (head && at.top === roots[0] && !odd) { try { fs.writeFileSync(refFile, JSON.stringify({ ...ref, ...Object.fromEntries(runs.flatMap((x) => x.prog.map((y) => [y.name, y.path]))) })); } catch { /* no reference */ } }
  if (head) {
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, head, worktree: at.top, clean: !dirty.length, dirty: dirty.slice(0, 5), left, env: envNames, ...(stopped ? { stopped } : {}), at: new Date().toISOString(), runs }, null, 1) + '\n');
    fs.renameSync(tmp, file);
    const own = ['PM', '.claude', String(cfg.registryDir || '.claude')].map((d) => `${path.posix.join(inTop, d.split(path.sep).join('/'))}/`);
    const work = (l) => l.slice(3).split(' -> ').some((f) => !own.some((d) => f.replace(/^"/, '').startsWith(d)));
    // nothing of the user's uncommitted at the start, and neither a commit nor a new change while the checks ran
    const still = !dirty.some(work) && !status().some((l) => !atStart.includes(l) && work(l)) && git(['rev-parse', '--verify', '-q', 'HEAD'], at.top).stdout.trim() === head;
    if (at.top === roots[0] && !stopped && still) {
      const was = path.join(dir, `before-${head}.json`); let kept = [];
      try { kept = [...JSON.parse(fs.readFileSync(was, 'utf8')).kept].slice(-9); } catch { /* the first */ }
      kept.push({ at: new Date().toISOString(), runs: runs.filter((x) => !x.refused).map(({ name, cmd, exit: code, timedOut }) => ({ name, cmd, exit: code, timedOut })) });
      try { fs.writeFileSync(`${was}.tmp-${process.pid}`, JSON.stringify({ v: 1, head, kept }) + '\n'); fs.renameSync(`${was}.tmp-${process.pid}`, was); } catch { /* only words hang on it */ }
    }
  }
  if (left.length) console.log(`NOTE left behind by the checks: ${left.slice(0, 5).map((x) => x.s).join(', ')}${left.length > 5 ? ` and ${left.length - 5} more` : ''}. They do not count against this commit's run. Commit them (git add <path>, git commit), or undo them (git restore <path>; delete a new file)`);
  const words = runs.map((x) => `${x.name} ${x.exit === 0 ? 'ok' : x.stopped ? 'stopped' : x.timedOut ? 'did not end' : `failed (exit ${x.exit})`}`).join(', ');
  const where = !head ? ' (not a git checkout: no commit to record)' : `${dirty.length ? ', with uncommitted changes' : ''} (tool ran them on ${head.slice(0, 7)}${envNames.length ? `, checks.env ${envNames.join(', ')}` : ''}${odd})`;
  if (stopped) { console.log(`ERR checks: stopped by ${stopped} during ${on.name}${words ? `: ${words}` : ''}${where}. What it had started was stopped with it, and the record says so`); return 1; }
  console.log(exit ? `ERR checks: ${words}${where}` : `OK checks: ${words}${where}${!head ? '' : dirty.length ? ` · counts for no hand-in (${dirty.slice(0, 3).join(', ')}): commit by path, then run it again` : ' · hand in from here: node .claude/tools/registry.mjs status <ID> "🔧 BUILT"'}`);
  return exit;
}

async function main(argv) {
  const [verb, ...rest] = argv;
  try {
    if (verb === 'run') return await run(rest);
    if (verb === 'check') return await check(rest);
    if (verb === 'checkout') { console.log(`OK ${checkout(rest)}`); return 0; }
    if (verb === 'clean') { console.log(`OK ${clean(rest)}`); return 0; }
    throw new Refusal('usage: isolate.mjs checkout <sha> | run [--in <dir>] -- <command…> | check | clean [<path>]');
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    console.log(`ERR ${e.message}`);
    return e.exit;
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === SELF) {
  process.exitCode = await main(process.argv.slice(2));
}
