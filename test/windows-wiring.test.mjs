import './home.mjs';
// Fix 3 (cross-check 2026-11-17: A-1, A-3, A-12, B-17 first point, D-20): hook wiring that works on Windows.
// Windows is not available here: what Windows does is SIMULATED (exec form spawned with no shell; PowerShell-shaped
// hook input fed to the guard). Offline. Run: node --test test/windows-wiring.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const CLAUDE_DIR = path.join(KIT, 'templates', 'claude');
const GUARD = path.join(CLAUDE_DIR, 'hooks', 'guard-bash.mjs');
const EDIT = path.join(CLAUDE_DIR, 'hooks', 'guard-edit.mjs');
const settings = JSON.parse(fs.readFileSync(path.join(CLAUDE_DIR, 'settings.json'), 'utf8'));
const codex = JSON.parse(fs.readFileSync(path.join(KIT, 'templates', 'codex', 'hooks.json'), 'utf8'));
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "clockwork win it's ")));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const handlers = (s) => Object.values(s.hooks).flat().flatMap((g) => g.hooks);
const SCRIPTS = ['clockwork-doctor.mjs', 'guard-bash.mjs', 'guard-edit.mjs', 'prompt-intake.mjs', 'session-start.mjs'];

// Hook matchers made of letters, digits, _ and | are lists of exact tool names
// (https://code.claude.com/docs/en/hooks, "Matcher patterns", read 2026-11-17).
const matches = (matcher, tool) => (/^[\w|]+$/.test(matcher) ? matcher.split('|').includes(tool) : new RegExp(matcher).test(tool));

test('A-3, B-17, D-20: every hook uses exec form (command "node", the script in args with ${CLAUDE_PROJECT_DIR}), no shell syntax', () => {
  for (const h of handlers(settings)) {
    assert.equal(h.command, 'node', JSON.stringify(h));
    assert.equal(h.args.length, 1, JSON.stringify(h));
    assert.match(h.args[0], /^\$\{CLAUDE_PROJECT_DIR\}\/\.claude\/hooks\/[\w-]+\.mjs$/);
    assert.doesNotMatch(JSON.stringify(h), /"\$CLAUDE_PROJECT_DIR|\\"/, 'no bare $CLAUDE_PROJECT_DIR, no shell quoting');
  }
  assert.deepEqual(handlers(settings).map((h) => path.posix.basename(h.args[0])).sort(), [...SCRIPTS, 'report-written.mjs'].sort()); // the sixth: Claude Code only (PostToolUse inside a verifier agent)
});

test('A-1, A-12: the shell guard matches Bash, PowerShell and Monitor; the edit guard matches Edit, Write and NotebookEdit', () => {
  const [shell, edit] = settings.hooks.PreToolUse;
  for (const t of ['Bash', 'PowerShell', 'Monitor']) assert.ok(matches(shell.matcher, t), t);
  for (const t of ['Edit', 'Write', 'NotebookEdit']) assert.ok(matches(edit.matcher, t), t);
  assert.ok(!matches(edit.matcher, 'Read'));
  assert.equal(shell.hooks[0].args[0].endsWith('guard-bash.mjs'), true);
  assert.equal(edit.hooks[0].args[0].endsWith('guard-edit.mjs'), true);
});

test('Codex file stays consistent: same five scripts; shell commands match as Bash on every platform (Codex hooks docs)', () => {
  const names = handlers(codex).map((h) => /\.claude\/hooks\/([\w-]+\.mjs)/.exec(h.command)[1]).sort();
  assert.deepEqual(names, SCRIPTS);
  assert.deepEqual(codex.hooks.PreToolUse.map((g) => g.matcher), ['^Bash$', '^apply_patch$']);
});

test('SIMULATED exec form: the template handler, spawned with no shell, runs the guard from a project path with spaces and an apostrophe', () => {
  const proj = path.join(TMP, "my 'proj");
  fs.mkdirSync(path.join(proj, '.claude', 'hooks'), { recursive: true });
  fs.copyFileSync(GUARD, path.join(proj, '.claude', 'hooks', 'guard-bash.mjs'));
  const h = settings.hooks.PreToolUse[0].hooks[0];
  const args = h.args.map((a) => a.replaceAll('${CLAUDE_PROJECT_DIR}', proj)); // Claude Code substitutes the placeholder as plain text
  const cmd = h.command === 'node' ? process.execPath : h.command;
  const env = Object.assign({}, process.env, { CLAUDE_PROJECT_DIR: proj }); delete env.OVERNIGHT;
  const r = spawnSync(cmd, args, { shell: false, input: JSON.stringify({ tool_name: 'PowerShell', cwd: proj, tool_input: { command: 'git add -A' } }), encoding: 'utf8', env });
  assert.equal(r.status, 2, r.stdout + r.stderr);
});

// ---------------------------------------------------------------- guard-bash on PowerShell input (SIMULATED)
function repo() {
  const d = fs.mkdtempSync(path.join(TMP, 'r'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: d });
  fs.mkdirSync(path.join(d, '.claude', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(d, '.claude', 'clockwork.json'), '{"registryDir": ".claude"}');
  fs.writeFileSync(path.join(d, '.claude', 'TASKS.md'), '# T\n');
  return d;
}
function ps(command, root, env = {}) {
  const e = Object.assign({}, process.env, { CLAUDE_PROJECT_DIR: root }, env);
  for (const k of ['OVERNIGHT', 'CLOCKWORK_ROOT', 'CLOCKWORK_HOST']) if (!(k in env)) delete e[k];
  const r = spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ session_id: 's', cwd: root, tool_name: 'PowerShell', tool_input: { command } }), encoding: 'utf8', cwd: root, env: e });
  let json = null; try { json = r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch { /* none */ }
  return { code: r.status, kind: r.status === 2 ? 'deny' : json?.hookSpecificOutput?.permissionDecision || 'allow', out: r.stdout + r.stderr };
}

test('A-1 SIMULATED: PowerShell commands get the same git checks as Bash', () => {
  const root = repo();
  for (const c of ['git add -A', 'git stash', 'git push -f origin main', 'git commit -am x --no-verify', 'git.exe add -A', 'GIT add .', 'git add -`A',
    'Set-Location C:\\proj; git add --all', 'git status; git stash', 'pwsh -NoProfile -Command "git add -A"', 'powershell.exe -c \'git stash\'', 'cmd /c "git add -A"',
    'Invoke-Expression "git add -A"', 'iex \'git stash\'', '& git add -A']) {
    assert.equal(ps(c, root).kind, 'deny', c);
  }
  for (const c of ['git status', 'Get-ChildItem -Recurse', 'npm test', 'git add src\\a.ts; git commit -m "fix: a"', 'git log --oneline | Select-Object -First 5', 'Write-Output "git add -A"'])
    assert.equal(ps(c, root).kind, 'allow', c);
});

test('A-1 SIMULATED: PowerShell writes onto a registry are asked about by day and denied overnight; reads pass', () => {
  const root = repo();
  for (const c of ['Set-Content .claude\\TASKS.md "x"', 'Add-Content -Path .claude/TASKS.md -Value x', '"x" | Out-File .claude\\TASKS.md', 'Remove-Item .claude\\TASKS.md',
    '[IO.File]::WriteAllText(".claude/TASKS.md", "x")', 'echo x > .claude\\TASKS.md', 'Move-Item .claude\\TASKS.md old.md']) {
    assert.equal(ps(c, root).kind, 'ask', c);
    assert.equal(ps(c, root, { OVERNIGHT: '1' }).kind, 'deny', `${c} overnight`);
  }
  for (const c of ['Get-Content .claude\\TASKS.md', 'Select-String -Path .claude/TASKS.md -Pattern T-1', 'node .claude/tools/registry.mjs status T-1 BUILT'])
    assert.equal(ps(c, root).kind, 'allow', c);
});

test('A-1 SIMULATED: overnight, PowerShell production commands and guard-file writes are denied; unreadable PowerShell is denied', () => {
  const root = repo();
  const N = { OVERNIGHT: '1' };
  for (const c of ['vercel --prod', '& vercel --prod', 'gh pr merge 3', 'git push origin main', 'Remove-Item .claude\\hooks\\guard-bash.mjs', 'Set-Content .claude/settings.json "{}"'])
    assert.equal(ps(c, root, N).kind, 'deny', c);
  assert.equal(ps('Remove-Item .claude\\hooks\\guard-bash.mjs', root).kind, 'allow', 'by day: not this rule');
  // A command whose text the guard cannot read at all (base64) is denied day and night; Invoke-Expression of a variable
  // and Start-Process of git hide the command: asked by day, denied overnight.
  assert.equal(ps('powershell -EncodedCommand ZwBpAHQAIABhAGQAZAAgAC0AQQA=', root).kind, 'deny');
  for (const c of ['Invoke-Expression $cmd', 'iex $c', 'Start-Process pwsh -ArgumentList $a', 'Invoke-Command -ScriptBlock ([scriptblock]::Create($s))']) {
    assert.equal(ps(c, root).kind, 'ask', c);
    assert.equal(ps(c, root, N).kind, 'deny', `${c} overnight`);
  }
  // verify-g4: Start-Process of a written-out program and arguments is read as that command (git add -A: the sweep rule)
  assert.equal(ps('Start-Process git -ArgumentList "add","-A"', root).kind, 'deny');
});

test('A-12 SIMULATED: guard-edit judges a NotebookEdit (notebook_path) like an Edit', () => {
  const root = repo();
  fs.writeFileSync(path.join(root, 'a.txt'), 'a'); execFileSync('git', ['add', 'a.txt'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'i'], { cwd: root });
  execFileSync('git', ['worktree', 'add', '-q', path.join(TMP, `wt-${path.basename(root)}`), '-b', `b-${path.basename(root)}`], { cwd: root });
  const e = Object.assign({}, process.env, { CLAUDE_PROJECT_DIR: root }); delete e.OVERNIGHT;
  const r = spawnSync(process.execPath, [EDIT], { input: JSON.stringify({ session_id: 's', cwd: root, tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(root, 'nb.ipynb'), new_source: 'x' } }), encoding: 'utf8', cwd: root, env: e });
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'ask', r.stdout);
});

// verify-g1 N3: script blocks hid the command (the closing "}" was read as a path, so "git add -A }" was "add one file").
test('N3 SIMULATED: PowerShell blocks and scriptblocks are read as their inner commands; braces are never paths', () => {
  const root = repo();
  for (const c of ['if ($ok) { git add -A }', 'if ($ok) { git add --all }', 'Get-ChildItem | ForEach-Object { git add -A }', '& { git add -A }',
    'try { git add -A } catch {}', 'if ($ok) { git add -A; }', 'if ($ok) {\n  git add -A\n}', 'if ($a) { if ($b) { git stash } }', '. { git add . }',
    'while ($true) { git add -A; break }', 'if ($x) { "ok" } else { git add -A }', 'foreach ($f in $files) { git add -A }',
    'powershell "git add -A"', 'powershell.exe git add -A', 'pwsh -NoProfile "git add -A"', 'powershell -NoProfile -ExecutionPolicy Bypass "git stash"',
    'powershell -Command { git add -A }', 'pwsh -c { git add -A }', 'wsl git add -A']) {
    assert.equal(ps(c, root).kind, 'deny', JSON.stringify(c));
  }
  for (const c of ['if ($ok) { git add src\\a.ts }', 'Get-ChildItem | ForEach-Object { $_.Name }', '$h = @{ a = 1; b = "{x}" }; $h.a', 'Write-Output "{ git add -A }"',
    "Write-Output '{ git add -A }'", 'echo ${env:PATH}', '& { npm test }', 'powershell -File build.ps1', 'pwsh -NoProfile -Command "npm test"'])
    assert.equal(ps(c, root).kind, 'allow', JSON.stringify(c));
  const night = ps('if ($ok) { vercel --prod }', root, { OVERNIGHT: '1' });
  assert.equal(night.kind, 'deny', 'overnight: a deploy inside a block is still a deploy');
});
