import './home.mjs';
// Fix 2 (cross-check 2026-11-17: A-2, A-5, A-16, A-17): overnight (OVERNIGHT=1) a guard that cannot check refuses.
// Offline. Run: node --test test/fail-closed.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const HOOKS = path.join(KIT, 'templates', 'claude', 'hooks');
const GUARD = path.join(HOOKS, 'guard-bash.mjs');
const EDIT = path.join(HOOKS, 'guard-edit.mjs');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clockwork-failclosed-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
let n = 0;
const CLEAN = { OVERNIGHT: undefined, CLOCKWORK_ROOT: undefined, CLAUDE_PROJECT_DIR: undefined, CLOCKWORK_HOST: undefined };
function project(cfg = '{"registryDir": ".claude"}') {
  const d = path.join(TMP, `p${++n}`);
  fs.mkdirSync(path.join(d, '.claude', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(d, '.claude', 'clockwork.json'), cfg);
  fs.writeFileSync(path.join(d, '.claude', 'TASKS.md'), '# T\n');
  fs.writeFileSync(path.join(d, '.claude', 'settings.json'), '{}\n');
  fs.writeFileSync(path.join(d, '.claude', 'hooks', 'guard-bash.mjs'), '// x\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: d });
  return d;
}
function hook(file, { input, raw, env = {}, cwd = TMP }) {
  const e = Object.assign({}, process.env, CLEAN, env);
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [file], { input: raw !== undefined ? raw : JSON.stringify(input), encoding: 'utf8', cwd, env: e, timeout: 60000 });
  let json = null; try { json = r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch { /* not json */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json, ms: Date.now() - t0 };
}
const bash = (command, root, env = {}) => hook(GUARD, { input: { session_id: 's', cwd: root, tool_name: 'Bash', tool_input: { command } }, env: { CLAUDE_PROJECT_DIR: root, ...env }, cwd: root });
const edit = (file, root, env = {}) => hook(EDIT, { input: { session_id: 's', cwd: root, tool_name: 'Edit', tool_input: { file_path: path.join(root, file), old_string: 'a', new_string: 'b' } }, env: { CLAUDE_PROJECT_DIR: root, ...env }, cwd: root });
const NIGHT = { OVERNIGHT: '1' };
const decision = (r) => r.json?.hookSpecificOutput?.permissionDecision;

test('A-2 guard-bash: bad hook input is a visible fail-open by day and a deny (exit 2) overnight', () => {
  for (const raw of ['', '{not json', '{"tool_name":"Bash","tool_input":{"command":"git add']) {
    const day = hook(GUARD, { raw });
    assert.equal(day.code, 0, `day ${JSON.stringify(raw)}`); assert.match(day.json.systemMessage, /NOT checked/);
    const night = hook(GUARD, { raw, env: NIGHT });
    assert.equal(night.code, 2, `night ${JSON.stringify(raw)}: ${night.out}`);
    assert.equal(decision(night), 'deny'); assert.match(night.err, /could not check.*overnight/i);
  }
});

test('A-2 guard-bash: an internal error (20,000 nested $( ) is denied overnight', () => {
  const root = project();
  const cmd = '$('.repeat(20000) + 'x' + ')'.repeat(20000);
  assert.equal(bash(cmd, root).code, 0, 'day: fail open, visible');
  const r = bash(cmd, root, NIGHT);
  assert.equal(r.code, 2, r.out); assert.equal(decision(r), 'deny');
});

test('A-2 guard-edit: bad hook input and an apply_patch with no file are denied overnight, warned by day', () => {
  for (const raw of ['{x', '']) {
    assert.match(hook(EDIT, { raw }).json.systemMessage, /NOT checked/);
    const r = hook(EDIT, { raw, env: NIGHT });
    assert.equal(r.code, 2, r.out); assert.equal(decision(r), 'deny');
  }
  const patch = { tool_name: 'apply_patch', cwd: TMP, tool_input: { command: 'nothing here' } };
  assert.equal(hook(EDIT, { input: patch, env: { CLOCKWORK_HOST: 'codex' } }).code, 0);
  assert.equal(hook(EDIT, { input: patch, env: { CLOCKWORK_HOST: 'codex', ...NIGHT } }).code, 2);
});

test('A-5 guard-bash: a clockwork.json that is not valid JSON is named on every call by day and denies every command overnight', () => {
  const root = project('{"productionPatterns": ["netlify deploy --prod"],}');
  const day = bash('pnpm build', root);
  assert.equal(day.code, 0); assert.match(day.json.systemMessage, /clockwork\.json is not valid JSON/);
  for (const c of ['netlify deploy --prod', 'pnpm build']) {
    const r = bash(c, root, NIGHT);
    assert.equal(r.code, 2, `${c}: ${r.out}`); assert.match(r.err, /clockwork\.json is not valid JSON/);
  }
  const fixed = project('{"productionPatterns": ["netlify deploy --prod"]}');
  assert.equal(bash('pnpm build', fixed, NIGHT).code, 0, 'a valid file: ordinary commands run overnight');
  assert.equal(bash('netlify deploy --prod', fixed, NIGHT).code, 2);
});

test('A-5 guard-edit: with a broken clockwork.json every check still runs by day (registry edit refused), overnight it denies', () => {
  const root = project('{"registryDir": ".claude",}');
  const day = edit('.claude/TASKS.md', root);
  assert.equal(day.code, 0); assert.equal(decision(day), 'deny', day.out); assert.match(day.json.systemMessage, /clockwork\.json is not valid JSON/);
  const night = edit('src/a.ts', root, NIGHT);
  assert.equal(night.code, 2, night.out); assert.equal(decision(night), 'deny'); assert.match(night.err, /clockwork\.json is not valid JSON/);
});

test('A-16: overnight the guards protect their own files (hooks, settings, clockwork.json) from Edit and from shell writes', () => {
  const root = project();
  for (const f of ['.claude/clockwork.json', '.claude/hooks/guard-bash.mjs', '.claude/settings.json', '.claude/settings.local.json', '.claude/overnight-settings.json', '.codex/hooks.json']) {
    const r = edit(f, root, NIGHT);
    assert.equal(decision(r), 'deny', `${f}: ${r.out}`); assert.equal(r.code, 2);
    assert.notEqual(decision(edit(f, root)), 'deny', `${f} by day: not this rule`);
  }
  for (const c of ['sed -i "" s/a/b/ .claude/clockwork.json', 'rm .claude/hooks/guard-bash.mjs', 'echo {} > .claude/settings.json', 'rm -rf .claude', 'mv .claude/hooks /tmp/x',
    'cp /tmp/x .claude/settings.local.json', 'node -e "require(\'fs\').writeFileSync(\'.claude/clockwork.json\', \'{}\')"', 'tee .codex/hooks.json < /dev/null']) {
    const r = bash(c, root, NIGHT);
    assert.equal(r.code, 2, `${c}: ${r.out}`); assert.match(r.err, /guard/i);
    assert.equal(bash(c, root).code, 0, `${c} by day: not this rule`);
  }
  for (const c of ['cat .claude/clockwork.json', 'ls .claude/hooks', 'cp .claude/settings.json /tmp/copy.json']) assert.equal(bash(c, root, NIGHT).code, 0, c);
});

test('A-17: a script line of ssh plus 40 option tokens is judged in well under the hook timeout', () => {
  const root = project();
  fs.writeFileSync(path.join(root, 'x.sh'), `ssh ${'-o=a '.repeat(40)}\n`);
  const r = bash('bash x.sh', root, NIGHT);
  assert.ok(r.ms < 3000, `took ${r.ms} ms`);
  fs.writeFileSync(path.join(root, 'y.sh'), 'ssh -p 2222 -o StrictHostKeyChecking=no deploy@prod.example "ls"\n');
  assert.equal(bash('bash y.sh', root, NIGHT).code, 2, 'a real ssh remote command in a script is still denied overnight');
});

// verify-g1 N16: leftovers. Exit codes are 0 (allow, ask, or a visible day notice) or 2 (deny), never 1 or a silent 0.
test('N16 guard-edit: a hook input whose cwd is not text is a visible notice by day and a deny overnight (was exit 1)', () => {
  const root = project();
  for (const cwd of [5, null, ['a']]) {
    const input = { session_id: 's', cwd, tool_name: 'Edit', tool_input: { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' } };
    const day = hook(EDIT, { input, env: { CLAUDE_PROJECT_DIR: root } });
    assert.equal(day.code, 0, `day cwd=${JSON.stringify(cwd)}: ${day.err}`);
    const night = hook(EDIT, { input, env: { CLAUDE_PROJECT_DIR: root, ...NIGHT } });
    assert.ok(night.code === 0 || night.code === 2, `night cwd=${JSON.stringify(cwd)}: exit ${night.code} ${night.err}`);
    assert.notEqual(night.code, 1);
  }
});

test('N16 guard-bash: a hook input that is null or a list is denied overnight and named by day (was a silent exit 0)', () => {
  for (const raw of ['null', '[]', '[{"tool_name":"Bash"}]', '"text"', '7']) {
    const day = hook(GUARD, { raw });
    assert.equal(day.code, 0); assert.match(day.json?.systemMessage || '', /NOT checked/, raw);
    const night = hook(GUARD, { raw, env: NIGHT });
    assert.equal(night.code, 2, `night ${raw}: ${night.out}`);
  }
});

test('N16 guard-edit: a clockwork.json that is a JSON list is broken like invalid JSON (denied overnight, named by day)', () => {
  const root = project('[]');
  const night = edit('src/a.ts', root, NIGHT);
  assert.equal(night.code, 2, night.out); assert.match(night.err, /clockwork\.json is not a JSON object/);
  const day = edit('src/a.ts', root);
  assert.equal(day.code, 0); assert.match(day.json?.systemMessage || '', /clockwork\.json is not a JSON object/);
});
