import './home.mjs';
// Fix 2 follow-up (verify-g1 N4): guard-edit asks git as little as possible and gives all git calls one time budget
// below the hook's 10 s limit. A slow git: by day the edit goes ahead with a visible notice; overnight it is refused
// with the guard's own reason. Simulated slow git: a `git` first on PATH that waits, then runs the real one.
// Offline (macOS/Linux: the wrapper is a shell script). Run: node --test test/edit-budget.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const EDIT = path.join(KIT, 'templates', 'claude', 'hooks', 'guard-edit.mjs');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clockwork-budget-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const REAL_GIT = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const BIN = path.join(TMP, 'bin');
fs.mkdirSync(BIN);
fs.writeFileSync(path.join(BIN, 'git'), `#!/bin/sh\necho "$1 $2 $3" >> "$GIT_LOG"\nsleep "\${GIT_DELAY:-0}"\nexec "${REAL_GIT}" "$@"\n`, { mode: 0o755 });

const root = path.join(TMP, 'proj');
fs.mkdirSync(path.join(root, 'src'), { recursive: true });
fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), '{"registryDir": ".claude"}');
fs.writeFileSync(path.join(root, 'src', 'a.js'), 'a\n');
const g = (...a) => execFileSync(REAL_GIT, a, { cwd: root, stdio: 'ignore' });
g('init', '-q', '-b', 'main'); g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'i');
g('worktree', 'add', '-q', path.join(TMP, 'wt'), '-b', 'w');

let n = 0;
function edit(tool, { delay = '0', night = false, budget } = {}) {
  const log = path.join(TMP, `git-${++n}.log`);
  const env = Object.assign({}, process.env, { PATH: `${BIN}${path.delimiter}${process.env.PATH}`, GIT_DELAY: delay, GIT_LOG: log, CLAUDE_PROJECT_DIR: root });
  for (const k of ['OVERNIGHT', 'CLOCKWORK_ROOT', 'CLOCKWORK_HOST', 'CLOCKWORK_GIT_BUDGET_MS']) delete env[k];
  if (night) env.OVERNIGHT = '1';
  if (budget) env.CLOCKWORK_GIT_BUDGET_MS = String(budget);
  const file = path.join(root, 'src', tool === 'Write' ? 'new.js' : 'a.js');
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [EDIT], { input: JSON.stringify({ session_id: 's', cwd: root, tool_name: tool, tool_input: { file_path: file, old_string: 'a', new_string: 'b', content: 'x' } }), encoding: 'utf8', env, timeout: 60000 });
  let json = null; try { json = JSON.parse(r.stdout); } catch { /* none */ }
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
  return { code: r.status, json, ms: Date.now() - t0, calls, decision: json?.hookSpecificOutput?.permissionDecision };
}

test('N4: one Edit or Write in a main checkout with a worktree asks git at most twice (was 6 and 7)', () => {
  for (const tool of ['Edit', 'Write']) {
    const r = edit(tool);
    assert.equal(r.decision, 'deny', 'the main-checkout rule still fires');
    assert.ok(r.calls.length <= 2, `${tool}: ${r.calls.length} git calls: ${r.calls.join(' | ')}`);
  }
});

test('N4: when git is slow, by day the edit goes ahead with a visible notice well inside the hook limit', () => {
  const r = edit('Edit', { delay: '2', budget: 1000 });
  assert.equal(r.code, 0);
  assert.ok(r.ms < 4000, `took ${r.ms} ms`);
  assert.notEqual(r.decision, 'deny');
  assert.match(r.json?.systemMessage || '', /git did not answer in time.*NOT fully checked/);
});

test('N4: when git is slow overnight, the edit is refused with the guard\'s own reason', () => {
  const r = edit('Write', { delay: '2', budget: 1000, night: true });
  assert.equal(r.code, 2, JSON.stringify(r.json));
  assert.equal(r.decision, 'deny');
  assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /git did not answer in time/);
  assert.ok(r.ms < 4000, `took ${r.ms} ms`);
});

test('N4: the default budget (6 s) stays below the 10 s limit settings.json gives guard-edit', () => {
  const s = JSON.parse(fs.readFileSync(path.join(KIT, 'templates', 'claude', 'settings.json'), 'utf8'));
  const h = s.hooks.PreToolUse.flatMap((x) => x.hooks).find((x) => x.args[0].endsWith('guard-edit.mjs'));
  const src = fs.readFileSync(EDIT, 'utf8');
  const budget = Number(/: (\d+);\s*\nlet gitSlow/.exec(src)?.[1]);
  assert.ok(budget > 0 && budget + 3000 <= h.timeout * 1000, `budget ${budget} ms, hook timeout ${h.timeout} s`);
});
