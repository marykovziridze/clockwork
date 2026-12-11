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
//   node isolate.mjs run [--in <dir>] -- <command…>
//                                              runs the command with HOME, USERPROFILE, CLAUDE_CONFIG_DIR, the XDG
//                                              config, cache and data folders, the global git config (an empty file)
//                                              and, on Windows, APPDATA and LOCALAPPDATA pointing into a fresh temp
//                                              folder, deleted afterwards. Output and exit code are the command's own.
// A limit, not a wall: a command can still find the real home another way (os.userInfo().homedir, an absolute path),
// and npm's real cache stays in use so that installs do not download everything again.
//   node isolate.mjs clean [<path>]            removes that checkout (git worktree remove --force, then the folder);
//                                              without a path, only its own folders older than 24 hours.
// Output: its own last stdout line is "OK …" or "ERR …" (as registry.mjs); `run` adds nothing to the command's output
// unless it could not start it. Exit: 0 done, 1 wrong use or a failed step, 2 not enough free disk space.
// Test hook: CLOCKWORK_FAKE_FREE_BYTES replaces the measured free space.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
export function minFreeGb(configFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'clockwork.json')) {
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

function removeCheckout(dir, repo) {
  if (repo) git(['worktree', 'remove', '--force', dir], repo);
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
  if (r.status !== 0) {
    removeCheckout(dir, repo);
    throw new Refusal(`git worktree add failed: ${(r.stderr || r.stdout).trim().split('\n').pop()}`);
  }
  return dir;
}

function clean(args) {
  if (args.length > 1) throw new Refusal('usage: isolate.mjs clean [<path>]');
  let repo = null;
  try { repo = repoRoot(); } catch { /* outside a repository the folder is still deleted */ }
  if (!args.length) return `removed ${removeStale(repo)} folder(s) older than 24 hours`;
  if (!fs.existsSync(args[0])) { if (repo) git(['worktree', 'prune'], repo); return `already gone: ${args[0]}`; }
  const dir = ownFolder(args[0], [CHECKOUT_PREFIX]);
  if (!dir) throw new Refusal(`${args[0]} is not a checkout this tool made (${CHECKOUT_PREFIX}* in ${tmpRoot()}): nothing removed`);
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

function run(args) {
  let cwd = process.cwd();
  if (args[0] === '--in') {
    if (!args[1]) throw new Refusal('usage: isolate.mjs run [--in <dir>] -- <command…>');
    cwd = path.resolve(args[1]); args = args.slice(2);
    if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Refusal(`--in ${cwd}: not a folder`);
  }
  if (args[0] !== '--' || !args[1]) throw new Refusal('usage: isolate.mjs run [--in <dir>] -- <command…>');
  const home = fs.mkdtempSync(path.join(tmpRoot(), HOME_PREFIX));
  const drop = () => { try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 }); } catch { /* the next checkout removes it after 24 hours */ } };
  return new Promise((done) => {
    let child;
    try {
      const env = isolatedEnv(home);
      for (const d of [env.CLAUDE_CONFIG_DIR, env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME, env.XDG_DATA_HOME, env.APPDATA, env.LOCALAPPDATA]) if (d) fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '');
      // Windows: npm, pnpm and the like are .cmd files, which only a shell starts.
      child = spawn(args[1], args.slice(2), { cwd, env, stdio: 'inherit', shell: process.platform === 'win32' });
    } catch (e) { drop(); console.log(`ERR could not start ${args[1]}: ${e.message}`); done(1); return; }
    const forward = (sig) => { try { child.kill(sig); } catch { /* already gone */ } };
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => forward(sig));
    child.on('error', (e) => { drop(); console.log(`ERR could not start ${args[1]}: ${e.message}`); done(127); });
    child.on('close', (code, signal) => { drop(); done(signal ? 1 : code ?? 1); });
  });
}

async function main(argv) {
  const [verb, ...rest] = argv;
  try {
    if (verb === 'run') return await run(rest);
    if (verb === 'checkout') { console.log(`OK ${checkout(rest)}`); return 0; }
    if (verb === 'clean') { console.log(`OK ${clean(rest)}`); return 0; }
    throw new Refusal('usage: isolate.mjs checkout <sha> | run [--in <dir>] -- <command…> | clean [<path>]');
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    console.log(`ERR ${e.message}`);
    return e.exit;
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
