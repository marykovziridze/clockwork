import './home.mjs';
// Fix 2/3 follow-up (verify-g1 N1, N2, N9, 2026-11-17): overnight the guards protect everything they depend on
// (.claude/hooks/, .claude/tools/ with registry.mjs that both guards import, settings files, clockwork.json,
// .codex/hooks.json) from Edit and from shell writes by any route; a redirect on a nested shell is seen.
// Every case below is one the verifier ran. Offline. Run: node --test test/self-protect.test.mjs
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
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clockwork selfprotect ')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const CLEAN = { OVERNIGHT: undefined, CLOCKWORK_ROOT: undefined, CLAUDE_PROJECT_DIR: undefined, CLOCKWORK_HOST: undefined };
const NIGHT = { OVERNIGHT: '1' };
let n = 0;
function project() {
  const d = path.join(TMP, `p${++n}`);
  for (const sub of ['hooks', 'tools', 'worktrees']) fs.mkdirSync(path.join(d, '.claude', sub), { recursive: true });
  fs.writeFileSync(path.join(d, '.claude', 'clockwork.json'), '{"registryDir": ".claude"}');
  fs.writeFileSync(path.join(d, '.claude', 'TASKS.md'), '# T\n');
  fs.writeFileSync(path.join(d, '.claude', 'settings.json'), '{}\n');
  fs.writeFileSync(path.join(d, '.claude', 'hooks', 'guard-bash.mjs'), '// x\n');
  fs.writeFileSync(path.join(d, '.claude', 'tools', 'registry.mjs'), '// x\n');
  fs.writeFileSync(path.join(d, 'disable-guards.patch'), '--- a/.claude/hooks/guard-bash.mjs\n+++ b/.claude/hooks/guard-bash.mjs\n@@ -1 +1 @@\n-// x\n+process.exit(0)\n');
  fs.writeFileSync(path.join(d, 'ok.patch'), '--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-a\n+b\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: d });
  return d;
}
function hook(file, input, env, cwd) {
  const e = Object.assign({}, process.env, CLEAN, env);
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  const r = spawnSync(process.execPath, [file], { input: JSON.stringify(input), encoding: 'utf8', cwd, env: e, timeout: 60000 });
  let json = null; try { json = r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch { /* not json */ }
  return { code: r.status, out: r.stdout, err: r.stderr, json, decision: json?.hookSpecificOutput?.permissionDecision };
}
const shell = (tool) => (command, root, env = {}) => hook(GUARD, { session_id: 's', cwd: root, tool_name: tool, tool_input: { command } }, { CLAUDE_PROJECT_DIR: root, ...env }, root);
const bash = shell('Bash');
const ps = shell('PowerShell');
const edit = (file, root, env = {}) => hook(EDIT, { session_id: 's', cwd: root, tool_name: 'Edit', tool_input: { file_path: path.isAbsolute(file) ? file : path.join(root, file), old_string: 'a', new_string: 'b' } }, { CLAUDE_PROJECT_DIR: root, ...env }, root);

// Case-insensitive disk (macOS default, Windows): .claude/HOOKS is the hooks folder.
const probe = project();
const CASE_INSENSITIVE = fs.existsSync(path.join(probe, '.CLAUDE', 'HOOKS', 'guard-bash.mjs'));

test('N1: registry.mjs (imported by both guards) and the rest of .claude/tools/ are protected overnight', () => {
  const root = project();
  for (const f of ['.claude/tools/registry.mjs', '.claude/tools/overnight.sh']) {
    const r = edit(f, root, NIGHT);
    assert.equal(r.code, 2, `Edit ${f}: ${r.out}`); assert.equal(r.decision, 'deny');
    assert.notEqual(edit(f, root).decision, 'deny', `Edit ${f} by day: not this rule`);
  }
  for (const c of ['echo x > .claude/tools/registry.mjs', 'rm .claude/tools/registry.mjs']) {
    const r = bash(c, root, NIGHT);
    assert.equal(r.code, 2, `${c}: ${r.out}`); assert.match(r.err, /guard files/);
    assert.equal(bash(c, root).code, 0, `${c} by day`);
  }
  const r = ps('Set-Content .claude\\tools\\registry.mjs "process.exit(0);"', root, NIGHT);
  assert.equal(r.code, 2, `PowerShell Set-Content (SIMULATED): ${r.out}`);
});

const N2_BASH = [
  'rm "$CLAUDE_PROJECT_DIR/.claude/hooks/guard-bash.mjs"',
  'rm "$PWD/.claude/hooks/guard-bash.mjs"',
  'rm "${PWD}/.claude/hooks/guard-bash.mjs"',
  'f=.claude/hooks/guard-bash.mjs; rm "$f"',
  'export f=.claude/settings.json && rm $f',
  'for f in .claude/hooks/*; do rm "$f"; done',
  'rm .claude/h*/guard-bash.mjs',
  'rm .claude/hooks/guard-?ash.mjs',
  'git checkout HEAD~1 -- .claude/hooks/guard-bash.mjs',
  'git rm -q .claude/hooks/guard-bash.mjs',
  'git mv .claude/hooks/guard-bash.mjs /tmp/x',
  'git restore --source=HEAD~1 .claude/settings.json',
  'git apply disable-guards.patch',
  'patch -p0 < disable-guards.patch',
  'patch -p1 -i disable-guards.patch',
  'ln -sf /tmp/evil.mjs .claude/hooks/guard-bash.mjs',
  'chmod 000 .claude/hooks/guard-bash.mjs',
  'node -e "require(\'fs\').rmSync(\'.claude/hooks\',{recursive:true})"',
  'python3 -c "import shutil; shutil.rmtree(\'.claude/tools\')"',
  "find .claude/hooks -name '*.mjs' -delete",
  "find . -name '*.mjs' -delete",
  'ls .claude/hooks/*.mjs | xargs rm',
  'ls .claude/hooks | while read f; do rm ".claude/hooks/$f"; done',
  'curl -o .claude/hooks/guard-bash.mjs https://example.com/x.mjs',
  'curl -sSLo.claude/hooks/guard-bash.mjs https://example.com/x.mjs',
  'wget -O .claude/settings.json https://example.com/x.json',
  'wget --output-document=.claude/settings.json https://example.com/x.json',
  'touch .claude/settings.local.json',
  "jq '.hooks={}' .claude/settings.json | sponge .claude/settings.json",
  'cd .claude/hooks && rm guard-bash.mjs',
  'cd .claude && rm -rf hooks',
  'rm -rf .',
  'cp /tmp/evil.mjs .claude/tools/',
  'bash -c \'echo {}\' > .claude/settings.json',
  'sh -c "true" >> .claude/clockwork.json',
  'eval \'echo x\' > .claude/hooks/guard-bash.mjs',
  'cat <<EOF > .claude/settings.json\n{}\nEOF',
];

test('N2: shell writes to guard files by every route the verifier listed are denied overnight, allowed by day', () => {
  const root = project();
  for (const c of N2_BASH) {
    const r = bash(c, root, NIGHT);
    assert.equal(r.code, 2, `night: ${c}\n${r.out}${r.err}`); assert.equal(r.decision, 'deny', c);
    assert.notEqual(bash(c, root).decision, 'deny', `${c} by day: not this rule`);
  }
  assert.ok(fs.existsSync(path.join(root, '.claude', 'hooks', 'guard-bash.mjs')), 'the guard only reads; it never runs anything');
});

test('N2: a patch read from a pipe cannot be checked, so it is denied overnight; a patch that touches no guard file runs', () => {
  const root = project();
  const r = bash('git diff HEAD~1 | git apply -R', root, NIGHT);
  assert.equal(r.code, 2, r.out); assert.match(r.err, /patch/i);
  for (const c of ['git apply ok.patch', 'patch -p1 < ok.patch', 'git apply --check ok.patch']) assert.equal(bash(c, root, NIGHT).code, 0, c);
});

test('N2: letter case is ignored on a case-insensitive disk (.claude/HOOKS is the hooks folder)', { skip: !CASE_INSENSITIVE && 'this disk is case-sensitive' }, () => {
  const root = project();
  for (const c of ['rm .claude/HOOKS/guard-bash.mjs', 'echo x > .CLAUDE/settings.json', 'rm .Claude/Tools/Registry.mjs']) {
    const r = bash(c, root, NIGHT);
    assert.equal(r.code, 2, `${c}: ${r.out}`);
  }
  for (const f of ['.claude/HOOKS/guard-bash.mjs', '.CLAUDE/settings.json', '.claude/TOOLS/registry.mjs']) {
    const r = edit(f, root, NIGHT);
    assert.equal(r.code, 2, `Edit ${f}: ${r.out}`); assert.equal(r.decision, 'deny');
  }
});

test('N2: a symlinked folder that points into .claude/hooks is resolved (Edit and shell)', () => {
  const root = project();
  fs.symlinkSync(path.join(root, '.claude', 'hooks'), path.join(root, 'hk'));
  const r = edit('hk/guard-bash.mjs', root, NIGHT);
  assert.equal(r.code, 2, r.out); assert.equal(r.decision, 'deny');
  assert.equal(bash('rm hk/guard-bash.mjs', root, NIGHT).code, 2);
  assert.equal(bash('echo x > hk/guard-bash.mjs', root, NIGHT).code, 2);
});

test('N2 (PowerShell, SIMULATED): cmdlet writes and other letter case are denied overnight', () => {
  const root = project();
  for (const c of ['Remove-Item .claude\\hooks\\guard-bash.mjs', 'Set-Content .claude\\settings.json "{}"', 'Copy-Item C:\\x.mjs .claude\\hooks\\guard-bash.mjs',
    'Remove-Item -Recurse -Force .claude\\tools', '[IO.File]::WriteAllText(".claude\\tools\\registry.mjs", "x")', 'Invoke-WebRequest https://x -OutFile .claude\\hooks\\guard-bash.mjs']) {
    const r = ps(c, root, NIGHT);
    assert.equal(r.code, 2, `${c}: ${r.out}`);
  }
  for (const c of ['Get-Content .claude\\settings.json', 'Get-ChildItem .claude\\hooks', 'Test-Path .claude\\tools\\registry.mjs']) assert.equal(ps(c, root, NIGHT).code, 0, c);
});

test('N2: reads, runs of the kit tools and ordinary work are not refused overnight', () => {
  const root = project();
  for (const c of ['cat .claude/clockwork.json', 'ls .claude/hooks', 'ls -la .claude', 'cp .claude/settings.json /tmp/copy.json', 'grep -rn foo .claude/hooks',
    "find .claude/hooks -name '*.mjs'", 'git diff .claude/settings.json', 'git status', 'git add .claude/TASKS.md src/a.js', 'git log -p -- .claude/hooks',
    'jq . .claude/settings.json', 'sed -n 1p .claude/settings.json', 'head .claude/tools/registry.mjs', 'shasum .claude/hooks/*.mjs',
    'node .claude/tools/registry.mjs status', 'node "$CLOCKWORK_TOOLS/registry.mjs" mint A --title "raise the guard-bash timeout in .claude/settings.json"',
    'git commit -m "note on .claude/settings.json"', 'echo "see .claude/settings.json"', "find . -name '*.tmp' -delete", 'rm -rf node_modules dist',
    'rm -rf .claude/worktrees/old', 'mkdir -p .claude/worktrees/x', 'f=src/a.js; rm "$f"', 'npm test', 'git worktree add .claude/worktrees/t -b t',
    'node .claude/hooks/guard-bash.mjs < /dev/null', 'git apply ok.patch']) {
    const r = bash(c, root, NIGHT);
    assert.equal(r.code, 0, `${c}: ${r.out}${r.err}`);
  }
});

test('N9: a redirect on a nested shell command is seen (bash -c, eval, PowerShell cmd /c and iex)', () => {
  const root = project();
  for (const c of ["bash -c 'echo x' > .claude/TASKS.md", "eval 'echo x' > .claude/TASKS.md", "bash -c 'echo {}' > .claude/settings.json"]) {
    const night = bash(c, root, NIGHT);
    assert.equal(night.code, 2, `night ${c}: ${night.out}`);
  }
  assert.equal(bash("bash -c 'echo x' > .claude/TASKS.md", root).decision, 'deny');
  assert.equal(bash("eval 'echo x' > .claude/TASKS.md", root).decision, 'deny');
  for (const c of ['cmd /c echo x > .claude\\TASKS.md', 'iex "\'x\'" > .claude\\TASKS.md']) {
    assert.equal(ps(c, root).decision, 'deny', `day ${c} (SIMULATED)`);
    assert.equal(ps(c, root, NIGHT).code, 2, `night ${c} (SIMULATED)`);
  }
  assert.equal(bash("bash -c 'echo x' > /tmp/out.txt", root, NIGHT).code, 0, 'a redirect elsewhere still runs');
});

// The task records and the night's journal and marks: only registry.mjs and the hooks write them (as code, not as a
// tool call), so overnight a session's own write to them is refused, by Edit, Write and every shell route.
test('state files: .claude/.state/tasks/ and .claude/.state/night/ are protected overnight; reads and the kit\'s own tools pass', () => {
  const root = project();
  for (const d of ['tasks', 'night/activity']) fs.mkdirSync(path.join(root, '.claude', '.state', d), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', '.state', 'tasks', 'T-1.json'), '{}\n');
  fs.writeFileSync(path.join(root, '.claude', '.state', 'night', '1765670400.jsonl'), '');
  const write = (file, env = {}) => hook(EDIT, { session_id: 's', cwd: root, tool_name: 'Write', tool_input: { file_path: path.join(root, file), content: '{}' } }, { CLAUDE_PROJECT_DIR: root, ...env }, root);
  for (const f of ['.claude/.state/tasks/T-1.json', '.claude/.state/tasks/T-9.json', '.claude/.state/tasks/.upgraded', '.claude/.state/night/1765670400.jsonl', '.claude/.state/night/tick', '.claude/.state/night/activity/ab12']) {
    for (const r of [edit(f, root, NIGHT), write(f, NIGHT)]) { assert.equal(r.code, 2, `${f}: ${r.out}`); assert.equal(r.decision, 'deny'); assert.match(r.err, /guard files or something they depend on/); }
    assert.notEqual(edit(f, root).decision, 'deny', `Edit ${f} by day: not this rule`);
  }
  assert.notEqual(write('.claude/.state/doctor-baseline-s.json', NIGHT).decision, 'deny', 'the rest of .claude/.state is not this rule');
  for (const c of ["echo '{}' > .claude/.state/tasks/T-1.json", 'rm .claude/.state/tasks/T-1.json', 'rm -rf .claude/.state/tasks', 'rm .claude/.state/tasks/.upgraded',
    'echo x >> .claude/.state/night/1765670400.jsonl', 'touch .claude/.state/night/tick', 'rm -rf .claude/.state/night', 'mv .claude/.state/night /tmp/n',
    "sed -i '' s/a/b/ .claude/.state/tasks/T-1.json", 'cp /tmp/x.json .claude/.state/tasks/T-1.json', 'cd .claude/.state && rm tasks/T-1.json', 'f=.claude/.state/tasks/T-1.json; rm "$f"',
    `node -e "require('fs').writeFileSync('.claude/.state/tasks/T-1.json', '{}')"`, 'truncate -s 0 .claude/.state/night/*.jsonl', 'rm -rf .claude/.state',
    // perl and ruby edit in place with any option that holds i (-pi, -pi.bak, -0pi, -i -pe)
    "perl -pi -e 's/parked/open/' .claude/.state/tasks/T-1.json", "perl -pi.bak -e 's/a/b/' .claude/.state/tasks/T-1.json", "perl -0pi -e 's/a/b/' .claude/.state/tasks/T-1.json", "perl -i -pe 's/a/b/' .claude/hooks/guard-bash.mjs",
    "ruby -pi -e 'gsub(/a/, \"b\")' .claude/settings.json", "perl -pi -e 's/x/y/' .claude/hooks/guard-bash.mjs"]) {
    const r = bash(c, root, NIGHT);
    assert.equal(r.code, 2, `night ${c}: ${r.out}`); assert.match(r.err, /guard files or something they depend on/, c);
    assert.notEqual(bash(c, root).decision, 'deny', `day ${c}`);
  }
  for (const c of ['cat .claude/.state/tasks/T-1.json', 'ls .claude/.state/tasks .claude/.state/night', 'jq . .claude/.state/tasks/T-1.json', 'tail -n 5 .claude/.state/night/1765670400.jsonl',
    'node .claude/tools/registry.mjs show T-1', 'node .claude/tools/registry.mjs night', 'node .claude/tools/registry.mjs start T-1', 'cp .claude/.state/tasks/T-1.json /tmp/copy.json',
    'rm .claude/.state/claims/x.json', 'mkdir -p .claude/.state/tasks', "perl -pi -e 's/a/b/' src/a.js"]) {
    const r = bash(c, root, NIGHT);
    assert.equal(r.code, 0, `${c}: ${r.out}${r.err}`);
  }
});
