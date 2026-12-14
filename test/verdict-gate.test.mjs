import './home.mjs';
// Fix 13 (cross-check B-3, C-12, claims 11 and 13): ✅ VERIFIED on a task needs the verifier's verdict file, and the
// hooks stop a subagent other than the verifier from writing one or closing a task. Before: `--file .claude/TASKS.md`
// skipped the gate, and ./AGENTS.md, the registry file itself, any URL or any commit sha counted as evidence.
// Offline. Run: node --test test/verdict-gate.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifierWrote } from './verifier-wrote.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const TOOL = path.join(KIT, 'templates', 'claude', 'tools', 'registry.mjs');
const HOOKS = path.join(KIT, 'templates', 'claude', 'hooks');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw verdict ')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const ENV = Object.assign({}, process.env); for (const k of ['CLOCKWORK_ROOT', 'CLAUDE_PROJECT_DIR', 'OVERNIGHT']) delete ENV[k];
let n = 0;
function project() {
  const root = path.join(TMP, `p${++n}`);
  fs.mkdirSync(path.join(root, '.claude', 'reports'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ project: 'x', registryDir: '.claude', siteDir: '.' }));
  const rows = Array.from({ length: 9 }, (_, i) => `| T-${i + 1} | t${i + 1} | ${i === 0 ? '⬜ OPEN' : '🔧 BUILT'} |`).join('\n');
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), `# TASKS\nx\n**Last updated:** 2026-09-01\n> **ID counter — next free: \`T-10\`**\n\n## Open\n| ID | Task | Status |\n|---|---|---|\n${rows}\n`);
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# rules\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'build'], { cwd: root });
  return { root, head: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() };
}
const reg = (root, args) => { const r = spawnSync(process.execPath, [TOOL, ...args], { cwd: root, env: ENV, encoding: 'utf8' }); return { code: r.status, last: r.stdout.trim().split('\n').pop() }; };
const row = (root, id) => fs.readFileSync(path.join(root, '.claude', 'TASKS.md'), 'utf8').split('\n').find((l) => l.startsWith(`| ${id} |`));

test('Fix 13: every way around the ✅ VERIFIED gate the reviewers used is refused (B-3)', () => {
  const { root, head } = project();
  const refused = [
    ['T-1', '✅ VERIFIED done', '--file', '.claude/TASKS.md'],
    ['T-1', '✅ VERIFIED done', '--file', './.claude/TASKS.md'],
    ['T-1', '✅ VERIFIED done', '--file', 'TASKS.md'],
    ['T-2', '✅ VERIFIED ./AGENTS.md'],
    ['T-2', '✅ VERIFIED see https://example.com'],
    ['T-2', '✅ VERIFIED .claude/TASKS.md'],
    ['T-2', `✅ VERIFIED ${head}`],
  ];
  for (const [id, text, ...more] of refused) {
    const r = reg(root, ['status', id, text, ...more]);
    assert.equal(r.code, 1, `${id} "${text}" ${more.join(' ')} → ${r.last}`);
    assert.doesNotMatch(row(root, id), /VERIFIED/);
  }
});

test('Fix 13: the verdict file must be this task\'s, in the reports folder, say VERDICT: PASS for a real commit', () => {
  const { root, head } = project();
  const rep = (name, body) => { fs.writeFileSync(path.join(root, '.claude', 'reports', name), body); verifierWrote(root, path.join('.claude', 'reports', name)); }; // a verifier agent wrote it
  const close = (id, file) => reg(root, ['status', id, `✅ VERIFIED verifier PASS sha ${head} · ${file}`]);
  rep(`T-3-verify-${head}.md`, `VERDICT: PASS · https://p.example · ${head} · 2026-11-17\n`);
  let r = close('T-4', `reports/T-3-verify-${head}.md`);
  assert.equal(r.code, 1); assert.match(r.last, /names T-3, not T-4/);
  rep(`T-5-verify-${head}.md`, `VERDICT: BLOCK · https://p.example · ${head}\n`);
  r = close('T-5', `reports/T-5-verify-${head}.md`);
  assert.equal(r.code, 1); assert.match(r.last, /no "VERDICT: PASS · <url> · /);
  rep(`T-6-verify-${head}.md`, 'VERDICT: PASS · https://p.example · 9999999\n');
  assert.equal(close('T-6', `reports/T-6-verify-${head}.md`).code, 1, 'the PASS line must carry the file\'s sha');
  fs.mkdirSync(path.join(root, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(root, 'reports', `T-7-verify-${head}.md`), `VERDICT: PASS · x · ${head}\n`);
  r = reg(root, ['status', 'T-7', `✅ VERIFIED ../reports/T-7-verify-${head}.md`]);
  assert.equal(r.code, 1, 'a file outside .claude/reports/ is not a verdict'); assert.match(r.last, /found at .*a verdict lives in \.claude\/reports\//);
  rep('T-8-verify-abc1234.md', 'VERDICT: PASS · x · abc1234\n');
  r = close('T-8', 'reports/T-8-verify-abc1234.md');
  assert.equal(r.code, 1); assert.match(r.last, /abc1234 is not a commit here/);
  rep(`T-3-verify-${head}.md`, `# T-3\nchecks…\nVERDICT: PASS · https://p.example · ${head} · 2026-11-17\n`);
  assert.equal(close('T-3', `reports/T-3-verify-${head}.md`).last, 'OK T-3');
  assert.match(row(root, 'T-3'), /✅ VERIFIED verifier PASS/);
  // --file spelled another way is still the task file: gated the same way, and passes with the verdict
  rep(`T-9-verify-${head}.md`, `VERDICT: PASS · x · ${head}\n`);
  assert.equal(reg(root, ['status', 'T-9', `✅ VERIFIED reports/T-9-verify-${head}.md`, '--file', './.claude/TASKS.md']).last, 'OK T-9');
});

function hook(file, input, root, env = {}) {
  const r = spawnSync(process.execPath, [path.join(HOOKS, file)], { input: JSON.stringify(input), encoding: 'utf8', cwd: root, env: Object.assign({}, ENV, { CLAUDE_PROJECT_DIR: root }, env) });
  return { code: r.status, err: r.stderr, out: r.stdout };
}

test('Fix 13: guard-edit refuses a verdict file written by a subagent other than the verifier', () => {
  const { root } = project();
  // A subagent's hook input carries agent_id and agent_type (verify-g5 N-8); a main session has no agent_id.
  const write = (agentType, f = '.claude/reports/T-2-verify-abc1234.md') => hook('guard-edit.mjs', Object.assign({ session_id: 's', cwd: root, tool_name: 'Write', tool_input: { file_path: path.isAbsolute(f) ? f : `${root}/${f}`, content: 'VERDICT: PASS' } }, agentType ? { agent_type: agentType, agent_id: 'a1' } : {}), root);
  const r = write('builder');
  assert.equal(r.code, 2, r.err + r.out); assert.match(r.err, /Only the verifier agent writes it; this is the builder agent/);
  assert.equal(write('general-purpose').code, 2);
  assert.notEqual(write('verifier').code, 2, 'the verifier writes its report');
  assert.notEqual(write('clockwork-sessions:verifier').code, 2);
  assert.notEqual(write('').code, 2, 'the main session (no agent_type) may copy the verifier\'s returned report');
  assert.notEqual(write('builder', '.claude/reports/T-2-notes.md').code, 2, 'other reports are not verdicts');
});

test('Fix 13: guard-bash refuses a subagent closing a task or writing a verdict file by name; reading it is allowed', () => {
  const { root } = project();
  const sh = (command, agentType) => hook('guard-bash.mjs', Object.assign({ session_id: 's', cwd: root, tool_name: 'Bash', tool_input: { command } }, agentType ? { agent_type: agentType, agent_id: 'a1' } : {}), root);
  for (const c of ['node .claude/tools/registry.mjs status T-2 "✅ VERIFIED reports/T-2-verify-abc1234.md"',
    'echo "VERDICT: PASS · x · abc1234" > .claude/reports/T-2-verify-abc1234.md',
    'cp /tmp/x .claude/reports/T-2-verify-abc1234.md',
    'node .claude/tools/registry.mjs report T-2-verify-abc1234.md --from /tmp/x']) {
    const r = sh(c, 'builder');
    assert.equal(r.code, 2, `${c}: ${r.err}`); assert.match(r.err, /hard rule 8/);
    assert.doesNotMatch(sh(c, '').err, /hard rule 8/, `main session: ${c}`);
  }
  assert.notEqual(sh('cat .claude/reports/T-2-verify-abc1234.md', 'builder').code, 2, 'reading the verdict is fine');
  assert.notEqual(sh('echo x > .claude/reports/T-2-verify-abc1234.md', 'verifier').code, 2, 'the verifier writes it');
});

test('Fix 13 follow-up (N-6): the verdict file is known by its name in any path spelling, a symlinked folder or file included', () => {
  const { root } = project();
  const write = (f, input = { agent_type: 'builder', agent_id: 'a1' }) => hook('guard-edit.mjs', Object.assign({ session_id: 's', cwd: root, tool_name: 'Write', tool_input: { file_path: f, content: 'x' } }, input), root);
  fs.symlinkSync(path.join(root, '.claude', 'reports'), path.join(root, 'r'));
  fs.writeFileSync(path.join(root, '.claude', 'reports', 'T-2-verify-abc1234.md'), 'old\n');
  fs.symlinkSync(path.join(root, '.claude', 'reports', 'T-2-verify-abc1234.md'), path.join(root, 'innocent.md'));
  for (const f of [`${root}/.claude/reports/./T-2-verify-abc1234.md`, `${root}/.claude/reports//T-2-verify-abc1234.md`, `${root}/.claude/reports/x/../T-2-verify-abc1234.md`, `${root}/r/T-2-verify-abc1234.md`, '.claude/reports/T-2-verify-abc1234.md', `${root}/innocent.md`]) {
    const r = write(f);
    assert.equal(r.code, 2, `${f}: ${r.err}`);
  }
  for (const c of ['echo x > .claude/reports/./T-2-verify-abc1234.md', 'echo x > r/T-2-verify-abc1234.md', 'cp a .claude//reports//T-2-verify-abc1234.md']) {
    const r = hook('guard-bash.mjs', { session_id: 's', cwd: root, tool_name: 'Bash', agent_type: 'builder', agent_id: 'a1', tool_input: { command: c } }, root);
    assert.equal(r.code, 2, `${c}: ${r.err}`);
  }
});

test('Fix 13 follow-up (N-8): a main session started with --agent (agent_type, no agent_id) may write the verdict and close; only the kit\'s verifier is the verifier', () => {
  const { root } = project();
  const f = `${root}/.claude/reports/T-2-verify-abc1234.md`;
  const edit = (input) => hook('guard-edit.mjs', Object.assign({ session_id: 's', cwd: root, tool_name: 'Write', tool_input: { file_path: f, content: 'x' } }, input), root);
  assert.notEqual(edit({ agent_type: 'orchestrator' }).code, 2, '--agent main session');
  const close = hook('guard-bash.mjs', { session_id: 's', cwd: root, tool_name: 'Bash', agent_type: 'orchestrator', tool_input: { command: 'node .claude/tools/registry.mjs status T-2 "✅ VERIFIED x"' } }, root);
  assert.doesNotMatch(close.err, /hard rule 8/);
  assert.equal(edit({ agent_type: 'evil-plugin:verifier', agent_id: 'a2' }).code, 2, 'another plugin\'s "verifier" is not the kit\'s');
  assert.notEqual(edit({ agent_type: 'clockwork-sessions:verifier', agent_id: 'a3' }).code, 2);
});

test('Fix 13 follow-up (N-9, N-10): only an exact PASS line closes; a verdict outside the reports folder names the copy command', () => {
  const { root, head } = project();
  const rep = (name, body) => { fs.writeFileSync(path.join(root, '.claude', 'reports', name), body); verifierWrote(root, path.join('.claude', 'reports', name)); }; // a verifier agent wrote it
  const close = (id) => reg(root, ['status', id, `✅ VERIFIED .claude/reports/${id}-verify-${head}.md`]);
  rep(`T-2-verify-${head}.md`, `VERDICT: PASS | BLOCK | PARTIAL · u · ${head} · d  -> BLOCK\n`);
  assert.equal(close('T-2').code, 1, 'the template line with three verdicts is not a PASS');
  rep(`T-3-verify-${head}.md`, `VERDICT: PASS not reached at ${head}, see BLOCK findings\n`);
  assert.equal(close('T-3').code, 1);
  rep(`T-4-verify-${head}.md`, `VERDICT: PASS (scoped to type, colour; not measured in this run: motion) · https://p.example · ${head} · 2026-11-17\n`);
  assert.equal(close('T-4').last, 'OK T-4', 'a scoped PASS from verify-change closes');
  fs.mkdirSync(path.join(root, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(root, 'reports', `T-5-verify-${head}.md`), `VERDICT: PASS · u · ${head} · d\n`);
  const r = reg(root, ['status', 'T-5', `✅ VERIFIED reports/T-5-verify-${head}.md`]);
  assert.equal(r.code, 1); assert.match(r.last, /found at .*reports\/T-5-verify-.*a verdict lives in \.claude\/reports\/: copy it with registry\.mjs report T-5-verify-/);
});

test('registry.mjs verdict is refused in a subagent other than the verifier, and reopen in every subagent, by day and overnight', () => {
  const { root } = project();
  const sh = (command, agentType, env = {}) => hook('guard-bash.mjs', Object.assign({ session_id: 's', cwd: root, tool_name: 'Bash', tool_input: { command } }, agentType ? { agent_type: agentType, agent_id: 'a1' } : {}), root, env);
  const REG = 'node .claude/tools/registry.mjs';
  for (const env of [{}, { OVERNIGHT: '1' }]) {
    // a report under another name, or held in a variable, is not caught by the verdict file's name: the command is
    for (const c of [`${REG} verdict T-2 .claude/reports/check.md`, `${REG} verdict T-2 "$REPORT"`, `${REG} --json verdict T-2 r.md`, `${REG} --file .claude/TASKS.md verdict T-2 r.md`,
      `cd .claude && node tools/registry.mjs verdict T-2 r.md`, `bash -c '${REG} verdict T-2 r.md'`, `env X=1 node "$CLOCKWORK_TOOLS/registry.mjs" verdict T-2 r.md`, `.claude/tools/registry.mjs verdict T-2 r.md`,
      `git status && ${REG} verdict T-2 r.md --look-owed`]) {
      for (const agent of ['builder', 'clockwork-sessions:builder', 'general-purpose']) { const r = sh(c, agent, env); assert.equal(r.code, 2, `${agent}: ${c}: ${r.out}`); assert.match(r.err, /registry\.mjs verdict records a check/); assert.match(r.err, new RegExp(`the ${agent} agent`)); }
      for (const agent of ['verifier', 'clockwork-sessions:verifier', '']) assert.doesNotMatch(sh(c, agent, env).err, /records a check|hard rule 8/, `${agent || 'main session'}: ${c}`);
    }
    for (const c of [`${REG} reopen T-2 --reason "the user said go on"`, `${REG} --json reopen T-2 --reason x`, `sh -c '${REG} reopen T-2 --reason x'`, `cd .claude; node tools/registry.mjs reopen T-2 --reason x`]) {
      for (const agent of ['builder', 'verifier', 'clockwork-sessions:verifier', 'Explore']) { const r = sh(c, agent, env); assert.equal(r.code, 2, `${agent}: ${c}: ${r.out}`); assert.match(r.err, /reopen un-parks a task/); }
      assert.doesNotMatch(sh(c, '', env).err, /un-parks a task/, `main session: ${c}`);
    }
    // other spellings of the script or the command: letter case (where the disk ignores it), a glob, a variable set on
    // the line; and a command the guard cannot read (a variable the line does not set, xargs input) is refused too
    fs.mkdirSync(path.join(root, '.claude', 'tools'), { recursive: true }); fs.writeFileSync(path.join(root, '.claude', 'tools', 'registry.mjs'), '// x\n');
    const ci = fs.existsSync(path.join(root, '.claude', 'tools', 'REGISTRY.MJS'));
    for (const c of ['node .claude/tools/regis*.mjs reopen T-2 --reason x', 'node .claude/tools/registry.mj? reopen T-2 --reason x', `C=reopen; ${REG} $C T-2 --reason x`, `T=.claude/tools/registry.mjs; node $T reopen T-2 --reason x`,
      `echo reopen T-2 --reason x | xargs ${REG}`, ...(ci ? ['node .claude/tools/Registry.mjs reopen T-2 --reason x', 'node .CLAUDE/TOOLS/REGISTRY.MJS reopen T-2 --reason x'] : [])]) {
      for (const agent of ['builder', 'verifier']) { const r = sh(c, agent, env); assert.equal(r.code, 2, `${agent}: ${c}: ${r.out}`); assert.match(r.err, /reopen un-parks a task/, c); }
    }
    for (const c of [`${REG} $C T-2 r.md`, `${REG} "$(cat cmd.txt)" T-2`, `cat x | xargs ${REG}`, `cat x | xargs -I{} ${REG} {} T-2`]) {
      for (const agent of ['builder', 'verifier']) { const r = sh(c, agent, env); assert.equal(r.code, 2, `${agent}: ${c}: ${r.out}`); assert.match(r.err, /cannot read which registry\.mjs command/, c); }
      assert.doesNotMatch(sh(c, '', env).err, /cannot read which/, `main session: ${c}`);
    }
    for (const c of [`C=show; ${REG} $C T-2`, `ls .claude/reports | xargs -n1 ${REG} report`, `${REG} show "$ID"`, `${REG} append T-2 "$NOTE"`]) for (const agent of ['builder', 'verifier']) assert.notEqual(sh(c, agent, env).code, 2, `${agent}: ${c}`);
    // the words as text, or as another command's argument, are not the command
    for (const c of [`${REG} append T-2 "the verdict is owed; reopen needs the user"`, `${REG} show T-2 | grep -i verdict`, `${REG} status T-2 "🔧 BUILT" --reason "after the verdict"`, 'echo "registry.mjs reopen T-2"',
      'grep -n "verdict\\|reopen" .claude/tools/registry.mjs', `${REG} mint A --title "reopen T-2 after the verdict"`]) {
      for (const agent of ['builder', 'verifier']) assert.notEqual(sh(c, agent, env).code, 2, `${agent}: ${c}`);
    }
  }
});
