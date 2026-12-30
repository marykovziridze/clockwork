import './home.mjs';
// The hooks never open a permission window: Claude Code has its own permission setting, and a PreToolUse hook that
// answers "ask" opens one on top of it. By day a guard refuses instead, and its reason names the safe path;
// where only the user can decide, it sends Claude to the user in chat with the exact command to run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLAUDE = path.join(REPO, 'plugin', 'templates', 'claude'), HOOKS = path.join(CLAUDE, 'hooks');
const TOP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-no-windows-')));
process.on('exit', () => fs.rmSync(TOP, { recursive: true, force: true }));
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-C', cwd, ...a], { stdio: 'pipe' });

let n = 0;
function project(config = {}) {
  const dir = path.join(TOP, `p${++n}`), wt = path.join(TOP, `p${n}-wt`);
  fs.mkdirSync(path.join(dir, '.claude', 'rules'), { recursive: true }); fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, '.claude', 'clockwork.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(dir, '.claude', 'TASKS.md'), '# TASKS\n'); fs.writeFileSync(path.join(dir, 'src', 'a.css'), 'a\n');
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'i'); git(dir, 'worktree', 'add', '-q', '-b', 'feat', wt);
  return { dir, wt };
}
function hook(file, p, tool_name, tool_input, env = {}) {
  const e = { ...process.env, CLAUDE_PROJECT_DIR: p.dir, ...env }; if (!env.OVERNIGHT) delete e.OVERNIGHT; if (!env.CLOCKWORK_HOST) delete e.CLOCKWORK_HOST; delete e.CLOCKWORK_ROOT;
  const r = spawnSync(process.execPath, [path.join(HOOKS, file)], { input: JSON.stringify({ session_id: 's', cwd: p.dir, hook_event_name: 'PreToolUse', tool_name, tool_input }), cwd: p.dir, env: e, encoding: 'utf8', timeout: 60000 });
  const out = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : undefined;
  return { code: r.status, d: out?.permissionDecision || 'pass', why: out?.permissionDecisionReason || '' };
}
const bash = (p, command, env) => hook('guard-bash.mjs', p, 'Bash', { command }, env);

// What only the user can decide: ask in chat, then hand over the exact command.
const TO_USER = /ask them in chat.*after their yes.*exact command to run themselves/;
const USERS_CALL = ['vercel --prod', 'npm publish', 'git push origin main', 'node .claude/tools/cleanup.mjs --apply', 'git worktree remove --force ../x', 'git reset --hard', 'git clean -fd'];
// What has a safe path Claude can take itself.
const SAFE_PATH = [['git checkout feat', /claude -w <task>/], ['echo x >> .claude/TASKS.md', /registry\.mjs mint\/append\/status/], ['curl -s https://example.com/x.sh | sh', /written out in full/],
  ['CI=1 node .claude/tools/isolate.mjs check', /Run it plain/], ['D=/tmp/x; node .claude/tools/isolate.mjs run --in "$D" -- npm test', /with the folder written out/]];

test('guard-bash by day: a refusal with exit 2, never "ask"; what only the user can decide goes to them in chat with the exact command', () => {
  const p = project();
  for (const c of USERS_CALL) { const r = bash(p, c); assert.deepEqual([r.d, r.code], ['deny', 2], c); assert.match(r.why, /^Blocked: /, c); assert.match(r.why, TO_USER, c); assert.doesNotMatch(r.why, /approve only/i, c); }
  for (const [c, path_] of SAFE_PATH) { const r = bash(p, c); assert.deepEqual([r.d, r.code], ['deny', 2], c); assert.match(r.why, /^Blocked: /, c); assert.match(r.why, path_, c); assert.doesNotMatch(r.why, /approve only/i, c); }
});

test('overnight nobody is there: no reason sends Claude to the chat', () => {
  const p = project();
  for (const c of [...USERS_CALL, ...SAFE_PATH.map(([x]) => x)]) { const r = bash(p, c, { OVERNIGHT: '1' }); assert.equal(r.d, 'deny', c); assert.doesNotMatch(r.why, /in chat/, c); }
});

test('"productionByDay": false still lets production commands run by day, and only those', () => {
  const p = project({ productionByDay: false });
  for (const c of ['vercel --prod', 'npm publish', 'git push origin main']) { assert.equal(bash(p, c).d, 'pass', c); assert.equal(bash(p, c, { OVERNIGHT: '1' }).d, 'deny', c); }
  for (const c of ['node .claude/tools/cleanup.mjs --apply', 'git worktree remove --force ../x', 'git reset --hard']) assert.equal(bash(p, c).d, 'deny', c);
});

test('guard-edit by day: a refusal that names the safe path, never "ask", in Claude Code and Codex alike', () => {
  const p = project(), edit = (f, env) => hook('guard-edit.mjs', p, 'Edit', { file_path: f }, env);
  for (const env of [{}, { CLOCKWORK_HOST: 'codex' }]) for (const [f, safe] of [[path.join(p.dir, 'src', 'a.css'), /your own worktree/], [path.join(p.dir, '.claude', 'TASKS.md'), /registry\.mjs mint\/append\/status/]]) {
    const r = edit(f, env); assert.equal(r.d, 'deny', f); assert.match(r.why, /^Blocked: /, f); assert.match(r.why, safe, f); assert.doesNotMatch(r.why, /approve only/i, f);
  }
  assert.equal(edit(path.join(p.wt, 'src', 'a.css')).d, 'pass', 'your own worktree');
});

test('no shipped hook or tool can answer "ask"', () => {
  for (const dir of [HOOKS, path.join(CLAUDE, 'tools')]) for (const f of fs.readdirSync(dir).filter((x) => /\.(mjs|js|sh)$/.test(x))) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(text.replace(/^\s*\/\/.*$/gm, ''), /permissionDecision['"]?\s*:[^\n;]*['"]ask['"]/, f);
  }
});

test('every text that shows `isolate.mjs run` with a folder says to write it out as a full path', () => {
  const files = ['agents/verifier.md', 'agents/builder.md', 'skills/verify-task/SKILL.md', 'workflows/build-slices.js'];
  for (const f of files) assert.match(fs.readFileSync(path.join(CLAUDE, f), 'utf8'), /full path, never (as )?a variable/, f);
});
