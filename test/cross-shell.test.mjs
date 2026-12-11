import './home.mjs';
// Fix 22 (cross-check C-9, B-17, F-13, E-7, E-8, A-14, F-24): the kit runs on macOS, Linux and Windows. On Windows
// without Git Bash, Claude Code runs commands in PowerShell, so every command the shipped instructions tell an agent to
// run is a `node` line (no shell variables, no `&&`, no POSIX-only programs). Windows results here are SIMULATED on
// this machine (path.win32, a faked platform); nothing ran on Windows.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KIT = path.join(REPO, 'plugin');
const REG = path.join(KIT, 'templates', 'claude', 'tools', 'registry.mjs');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw cross shell ')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

// Shipped instruction text: every Markdown file in plugin/ (the generated README aside: it is the listing, not an
// instruction), and the agent prompts inside the workflows.
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
export const instructionFiles = () => walk(KIT).filter((f) => (/\.md$/.test(f) && path.relative(KIT, f) !== 'README.md') || /[/\\]workflows[/\\][^/\\]+\.js$/.test(f));

// What fails in PowerShell (or exists only on one OS), as an agent would be told to run it.
const BASH_ONLY = [
  [/\$(?!ARGUMENTS\b|\{CLAUDE_SKILL_DIR\}|\{CLAUDE_PLUGIN_ROOT\}|\{[a-zA-Z.]+\})[A-Za-z_{]/, 'a shell variable ($NAME): PowerShell reads it as its own, unset variable'],
  [/&&/, '`&&`: a syntax error in Windows PowerShell 5.1'],
  [/`date[ `]|\bdate ['+]|\bdate \+%/, 'the `date` program'],
  [/\bgrep\b/, 'grep (the Grep tool is `Grep`; a shell grep is POSIX only)'],
  [/\blsof\b/, 'lsof'], [/\bsips\b/, 'sips (macOS only)'], [/\bwc -[lc]\b/, 'wc'], [/2>\/dev\/null/, '2>/dev/null'],
  [/\benv -u\b/, 'env -u'], [/`cat |\bcat "/, 'cat'], [/\| head\b|\bhead -n\b/, 'head'], [/```(bash|sh)\b/, 'a bash code block'],
  [/\/opt\/homebrew/, 'a Homebrew path (macOS only)'], [/\brm -rf?\b|\bcp -p\b|\bshasum\b|\bpkill\b/, 'POSIX file commands'],
];
// In a workflow's code, `${…}` and `&&` are JavaScript; there only the program names count.
export function bashOnlyHits(text, rel) {
  const hits = [], rules = /\.js$/.test(rel) ? BASH_ONLY.slice(2) : BASH_ONLY;
  text.split('\n').forEach((line, i) => {
    for (const [re, why] of rules) if (re.test(line)) hits.push(`${rel}:${i + 1}: ${why}: ${line.trim().slice(0, 140)}`);
    // textutil is macOS only: allowed only as the macOS branch of a per-OS fallback named on the same line.
    if (/\btextutil\b/.test(line) && !/macOS/.test(line)) hits.push(`${rel}:${i + 1}: textutil without a per-OS fallback`);
  });
  return hits;
}

test('Fix 22: the lint catches each bash-only construct (negative control)', () => {
  for (const bad of ['node "$CLOCKWORK_TOOLS/registry.mjs" check', 'cd x && git status', "run `date '+%H:%M'`", 'grep -rEn x .', 'lsof -nP -iTCP:3000', 'sips -g orientation a.jpg',
    'env -u A B=1 node x', 'textutil -convert txt a.docx', '```bash', '/opt/homebrew/bin/pandoc', 'cat "$KIT/VERSION"'])
    assert.ok(bashOnlyHits(bad, 'x').length, bad);
  for (const ok of ['node .claude/tools/registry.mjs now', 'the `Grep` tool', '`${CLAUDE_SKILL_DIR}/item.schema.json`', 'slug = "$ARGUMENTS"', 'textutil (macOS) or pandoc'])
    assert.deepEqual(bashOnlyHits(ok, 'x'), [], ok);
});

test('Fix 22 (C-9, F-13): shipped instructions give commands that also run in PowerShell', () => {
  const hits = instructionFiles().flatMap((f) => bashOnlyHits(fs.readFileSync(f, 'utf8'), path.relative(KIT, f)));
  assert.deepEqual(hits, []);
});

const reg = (args, opts = {}) => spawnSync(process.execPath, [REG, ...args], { encoding: 'utf8', cwd: opts.cwd || TMP, env: { ...process.env, CLOCKWORK_ROOT: '', ...opts.env } });
const last = (r) => r.stdout.trim().split('\n').pop();

test('Fix 22: registry.mjs now prints the local date and time, from any folder (replaces `date`)', () => {
  const r = reg(['now']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(last(r), /^OK \d{4}-\d{2}-\d{2} \d{2}:\d{2} [+-]\d{2}:\d{2}$/);
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  assert.ok(last(r).startsWith(`OK ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`), 'local date, not UTC');
});

test('Fix 22: registry.mjs secrets <path> finds key-shaped strings without grep, and says OK on a clean folder', () => {
  const d = path.join(TMP, 'att'); fs.mkdirSync(path.join(d, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(d, 'clean.txt'), 'nothing here\n');
  let r = reg(['secrets', d]);
  assert.equal(r.status, 0, r.stdout); assert.match(last(r), /^OK secrets: 0 hits in 1 file/);
  fs.writeFileSync(path.join(d, 'sub', 'cfg.js'), `const k = "AKIA${'A'.repeat(16)}";\napi_key = 1\n`);
  r = reg(['secrets', d]);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /sub[/\\]cfg\.js:1: AKIA…/); assert.match(r.stdout, /sub[/\\]cfg\.js:2:/);
  assert.doesNotMatch(r.stdout, new RegExp(`AKIA${'A'.repeat(16)}`), 'the key itself is never printed');
  assert.match(last(r), /^ERR 2 possible secret/);
});

test('Fix 22: registry.mjs port <n> names the process listening on a port (replaces lsof)', async () => {
  const srv = net.createServer().listen(0, '127.0.0.1');
  await new Promise((res) => srv.once('listening', res));
  const port = srv.address().port;
  try {
    const r = spawnSync(process.execPath, [REG, 'port', String(port)], { encoding: 'utf8', cwd: TMP });
    // assumption: lsof (macOS) or ss (Linux) or netstat (Windows) is present; the tool says ERR when none is.
    if (/ERR no tool/.test(r.stdout)) return;
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(last(r), new RegExp(`^OK port ${port}: pid ${process.pid}\\b`));
  } finally { srv.close(); }
  const free = spawnSync(process.execPath, [REG, 'port', '1'], { encoding: 'utf8', cwd: TMP });
  assert.match(last(free), /^OK port 1: nothing listening|^ERR no tool/);
});

test('Fix 22: registry.mjs --root <dir> replaces `env -u … CLOCKWORK_ROOT=<dir>`', () => {
  const root = path.join(TMP, 'staging'); fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ project: 'x', registryDir: '.claude' }));
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), '# TASKS\nx\n**Last updated:** 2026-09-01\n> **ID counter — next free: `T-1`**\n\n## Open\n| ID | Task | Status |\n|---|---|---|\n');
  const r = reg(['--root', root, 'next', 'T'], { cwd: os.tmpdir() });
  assert.equal(r.status, 0, r.stdout); assert.match(last(r), /^OK T-1$/);
});

// ── platform helpers: one module for install.mjs and onboard.mjs ─────────────
const plat = await import(pathToFileURL(path.join(KIT, 'onboard', 'platform.mjs')).href);

test('Fix 22 (E-8, F-13): synced-folder roots cover OneDrive, Dropbox and Google Drive on Windows and Linux (Windows simulated)', () => {
  const win = plat.syncedRoots({ platform: 'win32', home: 'C:\\Users\\x', env: { OneDrive: 'C:\\Users\\x\\OneDrive', OneDriveCommercial: 'C:\\Users\\x\\OneDrive - Acme' }, list: () => ['Dropbox', 'Google Drive', 'iCloudDrive', 'dev'], exists: () => false, p: path.win32 });
  for (const r of ['C:\\Users\\x\\OneDrive', 'C:\\Users\\x\\OneDrive - Acme', 'C:\\Users\\x\\Dropbox', 'C:\\Users\\x\\Google Drive', 'C:\\Users\\x\\iCloudDrive']) assert.ok(win.includes(r), `${r} in ${win}`);
  assert.ok(!win.some((r) => /\\dev$/.test(r)));
  assert.equal(plat.syncedRootOf('c:\\users\\x\\onedrive\\Documents\\proj', { roots: win, platform: 'win32', p: path.win32 }), 'C:\\Users\\x\\OneDrive', 'Windows compares without case');
  const lin = plat.syncedRoots({ platform: 'linux', home: '/home/x', env: {}, list: () => ['Dropbox', 'OneDrive', 'code'], exists: () => false, p: path.posix });
  assert.ok(lin.includes('/home/x/Dropbox') && lin.includes('/home/x/OneDrive'), String(lin));
  assert.equal(plat.syncedRootOf('/home/x/Dropbox/site', { roots: lin, platform: 'linux', p: path.posix }), '/home/x/Dropbox');
  assert.equal(plat.syncedRootOf('/home/x/code/site', { roots: lin, platform: 'linux', p: path.posix }), null);
  const mac = plat.syncedRoots({ platform: 'darwin', home: '/Users/x', env: {}, list: () => [], exists: () => false, p: path.posix });
  assert.ok(mac.includes('/Users/x/Library/CloudStorage') && mac.includes('/Users/x/Library/Mobile Documents'));
});

test('Fix 22 (E-8): install.mjs --apply refuses a project in ~/Dropbox (the home-folder roots work on this OS too)', () => {
  const home = path.join(TMP, 'home'); const proj = path.join(home, 'Dropbox', 'site');
  fs.mkdirSync(proj, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home }; delete env.CLOCKWORK_SYNCED_ROOTS;
  const r = spawnSync(process.execPath, [path.join(KIT, 'install.mjs'), proj, '--stack', 'other', '--apply'], { encoding: 'utf8', env });
  assert.match(r.stdout, /synced folder/); assert.match(r.stdout, /ERR refused: synced folder/);
});

test('Fix 22 (E-7): --global-skill accepts a Windows kit path (written with forward slashes; simulated)', () => {
  assert.equal(plat.skillKitPath('C:\\Users\\dev\\clockwork\\plugin', 'win32'), 'C:/Users/dev/clockwork/plugin');
  assert.equal(plat.skillKitPath('/Users/dev/clockwork/plugin', 'darwin'), '/Users/dev/clockwork/plugin');
  assert.equal(plat.skillKitPath('C:\\Users\\dev\\cl"ock', 'win32'), null, 'a quote still cannot be carried');
  assert.doesNotMatch(fs.readFileSync(path.join(KIT, 'install.mjs'), 'utf8'), /on this Mac/, 'the usage text names no one OS');
});

test('Fix 22 (F-24, B-17): the claude binary is started through the shell on Windows (npm installs claude.cmd), and the refusal names CLOCKWORK_CLAUDE_BIN', () => {
  assert.deepEqual(plat.claudeSpawn({ platform: 'win32', env: {} }), { bin: 'claude', shell: true });
  assert.deepEqual(plat.claudeSpawn({ platform: 'linux', env: {} }), { bin: 'claude', shell: false });
  assert.deepEqual(plat.claudeSpawn({ platform: 'win32', env: { CLOCKWORK_CLAUDE_BIN: 'C:\\c\\claude.exe' } }), { bin: 'C:\\c\\claude.exe', shell: false });
  const ob = fs.readFileSync(path.join(KIT, 'onboard', 'onboard.mjs'), 'utf8');
  assert.match(ob, /could not check for live Claude sessions[^`]*CLOCKWORK_CLAUDE_BIN/);
  assert.match(fs.readFileSync(path.join(KIT, 'templates', 'claude', 'hooks', 'session-start.mjs'), 'utf8'), /claudeSpawn|shell: process\.platform === 'win32'/);
});

test('Fix 22 (F-13): onboarding converts Word files with pandoc from PATH first; textutil only as the macOS fallback', () => {
  const wf = fs.readFileSync(path.join(KIT, 'onboard', 'workflows', 'onboard.js'), 'utf8');
  assert.match(wf, /pandoc[^\n]*PATH/); assert.doesNotMatch(wf, /homebrew/);
  const ob = fs.readFileSync(path.join(KIT, 'onboard', 'onboard.mjs'), 'utf8');
  assert.match(ob, /Bash\(pandoc /, 'allow lists pandoc on every OS');
});

test('Fix 22 (F-13): the undo after apply is one node command that works in any shell', async () => {
  const { restoreBackup } = await import(pathToFileURL(path.join(KIT, 'onboard', 'onboard.mjs')).href);
  const proj = path.join(TMP, 'undo-proj'), b = path.join(proj, '.clockwork-backups', 'x-onboard');
  fs.mkdirSync(path.join(b, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), 'new\n'); fs.mkdirSync(path.join(proj, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'docs', 'a.md'), 'changed\n'); fs.writeFileSync(path.join(b, 'docs', 'a.md'), 'old\n');
  const h = (s) => execFileSync(process.execPath, ['-e', `process.stdout.write(require('crypto').createHash('sha256').update(${JSON.stringify(s)}).digest('hex'))`], { encoding: 'utf8' });
  fs.writeFileSync(path.join(b, 'SHA256SUMS'), `${h('old\n')}  docs/a.md\n`);
  fs.writeFileSync(path.join(b, 'CREATED.txt'), '# Files apply created\nAGENTS.md\n');
  const r = restoreBackup(proj, b);
  assert.equal(fs.readFileSync(path.join(proj, 'docs', 'a.md'), 'utf8'), 'old\n');
  assert.equal(fs.existsSync(path.join(proj, 'AGENTS.md')), false);
  assert.deepEqual(r, { restored: 1, removed: 1 });
  const src = fs.readFileSync(path.join(KIT, 'onboard', 'onboard.mjs'), 'utf8');
  assert.match(src, /onboard\.mjs restore/, 'RESTORE.txt and the HALF-APPLIED message name the node command');
});

test('Fix 22 (A-14): the Codex hooks find the kit from a project in a sub-folder of its repository', { skip: process.platform === 'win32' && 'POSIX shell command' }, () => {
  const repo = path.join(TMP, 'codex-repo'), proj = path.join(repo, 'app');
  fs.mkdirSync(path.join(proj, '.claude', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.claude', 'clockwork.json'), '{}');
  fs.writeFileSync(path.join(proj, '.claude', 'hooks', 'guard-bash.mjs'), 'console.log("RAN " + process.env.CLAUDE_PROJECT_DIR)');
  execFileSync('git', ['init', '-q', repo]);
  const hooks = JSON.parse(fs.readFileSync(path.join(KIT, 'templates', 'codex', 'hooks.json'), 'utf8'));
  const cmd = hooks.hooks.PreToolUse[0].hooks[0].command;
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  const r = spawnSync('bash', ['-c', cmd], { cwd: path.join(proj, 'src'), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), `RAN ${fs.realpathSync(proj)}`);
});
