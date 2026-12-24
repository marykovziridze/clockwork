import './home.mjs';
// The faults the review of 2026-12-24 found, one test each: a guard that crashed or read a nested command wrongly, a
// cleanup that took an empty --path for "every worktree", and tools that failed from a worktree or named the wrong place.
// Offline. Run: node --test test/review-fixes.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ENV, KIT, TOOL, cleanup, project, reg } from './task-kit.mjs';

const PLUGIN = path.join(KIT, 'plugin'), CLAUDE = path.join(PLUGIN, 'templates', 'claude');
const HOOK = (n) => path.join(CLAUDE, 'hooks', n), CLEANUP = path.join(CLAUDE, 'tools', 'cleanup.mjs'), OVERNIGHT = path.join(CLAUDE, 'tools', 'overnight.sh');
const { evaluate, ctxFromConfig } = await import(pathToFileURL(HOOK('guard-bash.mjs')).href);
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-review-')));
after(() => { cleanup(); fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }); });
const read = (f) => fs.readFileSync(f, 'utf8');
const node = (cwd, args, env = {}) => { const r = spawnSync(process.execPath, args, { cwd, env: { ...ENV, ...env }, encoding: 'utf8' }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') }; };
const answer = (command, overnight, cfg = {}) => { const f = evaluate(command, ctxFromConfig(cfg, { cwd: TMP, projectDir: TMP, overnight, powershell: false })).findings; return f.some((x) => x.deny) ? 'deny' : f.some((x) => x.ask) ? 'ask' : 'pass'; };
const both = (command, cfg) => `${answer(command, false, cfg)}/${answer(command, true, cfg)}`;

test('guard-bash: eas with no sub-command no longer crashes the check of the whole line', () => {
  for (const c of ['eas', 'eas --help', 'npx eas-cli --non-interactive']) assert.equal(both(c), 'pass/pass', c);
  assert.equal(answer('eas; vercel --prod', true), 'deny'); assert.notEqual(answer('eas; vercel --prod', false), 'pass');
  assert.equal(answer('eas update', true), 'deny');
});

test('guard-bash: a "[" that opens no valid set is an ordinary character, not a crash that refuses the command overnight', () => {
  for (const c of ['grep "foo[" a.txt | wc -l', 'npx jest -t "renders [x"', 'node build.js "a["', 'rm "x[z-a]"']) assert.equal(both(c), 'pass/pass', c);
  fs.mkdirSync(path.join(TMP, '.claude', 'hooks'), { recursive: true }); fs.copyFileSync(HOOK('guard-bash.mjs'), path.join(TMP, '.claude', 'hooks', 'guard-bash.mjs'));
  assert.equal(answer('rm .claude/hooks/[z-ag]uard-bash.mjs', true), 'deny', 'a set JavaScript refuses still matches a guard file');
});

test('guard-bash: a command inside docker or find -exec keeps its quotes, so sh -c "…" is read whole', () => {
  for (const c of ['docker exec web sh -c "npx vercel --prod"', 'docker run --rm img bash -c "cd app && npx vercel --prod"', "find . -name x -exec sh -c 'vercel --prod' \\;", 'docker exec web npx vercel --prod',
    // whatever runs the text inside, and however it is started: also found as one text, after "&&" or ";"
    'docker exec api ash -c "cd /app && npx vercel --prod"', 'docker run --entrypoint sh node:22 -c "cd /app && npx vercel --prod"', 'docker exec -u node api su-exec node sh -c "npm run build && npm publish"',
    'docker compose run --rm app "npm ci && npm publish"', 'docker exec web env -S "npx vercel --prod"', "find . -name x -exec ash -c 'cd a && npx vercel --prod' \\;"]) assert.equal(both(c), 'ask/deny', c);
  for (const c of ['docker exec web sh -c "npm test"', "find . -name '*.log' -exec sh -c 'wc -l' \\;"]) assert.equal(both(c), 'pass/pass', c);
});

test('the guards protect the archive of a registry that only clockwork.json names (solo: DECISIONS-ARCHIVE.md)', () => {
  const idPrefixes = { D: 'DECISIONS.md', T: 'TASKS.md' };
  for (const f of ['DECISIONS.md', 'DECISIONS-ARCHIVE.md', 'TASKS-ARCHIVE.md']) assert.equal(both(`echo x >> .claude/${f}`, { registryDir: '.claude', idPrefixes }), 'ask/deny', f);
  assert.equal(both('echo x >> .claude/NOTES-ARCHIVE.md', { registryDir: '.claude', idPrefixes }), 'pass/pass');
  const p = project([], { config: { mode: 'solo', idPrefixes } });
  const edit = (f) => spawnSync(process.execPath, [HOOK('guard-edit.mjs')], { cwd: p.root, encoding: 'utf8', env: { ...ENV, CLAUDE_PROJECT_DIR: p.root },
    input: JSON.stringify({ session_id: 's', cwd: p.root, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(p.root, '.claude', f), old_string: 'a', new_string: 'b' } }) }).stdout;
  for (const f of ['DECISIONS.md', 'DECISIONS-ARCHIVE.md']) assert.match(edit(f), /"permissionDecision":"ask"/, f);
  assert.doesNotMatch(edit('NOTES-ARCHIVE.md'), /permissionDecision":"(ask|deny)/);
});

test('cleanup.mjs: --path without a folder is refused, never read as "every worktree"', { skip: process.platform === 'win32' }, () => {
  const p = project(), w = p.wt('t1-done');
  const run = (...a) => { const r = node(p.root, [CLEANUP, '--idle-minutes', '0', '--unused-hours', '0', ...a]); assert.ok(fs.existsSync(w)); return r; };
  for (const a of [['--path'], ['--path', ''], ['--path', '--apply'], ['--apply', '--path', '']]) { const r = run(...a); assert.equal(r.code, 2, r.out); assert.match(r.out, /--path needs the folder of one worktree/); }
  for (const a of [[`--path=${w}`], ['--path='], [w], ['--aply']]) { const r = run(...a); assert.equal(r.code, 2, r.out); assert.match(r.out, /unknown argument/); }
  for (const f of ['--idle-minutes', '--unused-hours']) for (const a of [[f, ''], [f]]) { const r = node(p.root, [CLEANUP, ...a]); assert.equal(r.code, 2, r.out); assert.match(r.out, new RegExp(`${f} needs a number`)); }
  assert.equal(run('--path', w).code, 0); assert.equal(run('--summary').code, 0);
});

test('cleanup.mjs: a server whose state can no longer be read counts as running, so its folder stays', { skip: spawnSync('lsof', ['-v']).error?.code === 'ENOENT' && 'lsof not available' }, async () => {
  const p = project(), w = p.wt('t1-served'), bin = path.join(p.dir, 'bin'), count = path.join(p.dir, 'calls'); fs.mkdirSync(bin);
  // lsof answers for the report and for the second look (two calls each), then fails: the look right before the stop
  const real = spawnSync('sh', ['-c', 'command -v lsof'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'lsof'), `#!/bin/sh\necho x >> '${count}'\n[ "$(wc -l < '${count}')" -le 4 ] || exit 1\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const server = spawn(process.execPath, ['-e', 'require("http").createServer().listen(0, "127.0.0.1")'], { cwd: w, stdio: 'ignore' });
  try {
    await new Promise((r) => setTimeout(r, 800));
    const r = node(p.root, [CLEANUP, '--idle-minutes', '0', '--unused-hours', '0', '--apply'], { PATH: `${bin}:${process.env.PATH}` });
    assert.match(r.out, /not stopped: lsof did not give a full process list/); assert.match(r.out, /FAILED .*a server in it is still running/);
    assert.ok(fs.existsSync(w)); assert.equal(server.exitCode, null);
  } finally { server.kill(); }
});

test('intake.mjs: hash, chunks and agents find a root-relative source from a worktree, as every other command does', () => {
  const p = project(), tool = path.join(CLAUDE, 'skills', 'intake', 'intake.mjs'), src = 'PM/meetings/2026-12-01 - kickoff/source.md';
  const w = p.wt('t1-a');
  fs.mkdirSync(path.dirname(path.join(p.root, src)), { recursive: true }); fs.writeFileSync(path.join(p.root, src), '# Source: kickoff\n\nAnn: please make the footer blue.\n');
  for (const cmd of ['hash', 'chunks', 'agents']) {
    const [a, b] = [p.root, w].map((cwd) => node(cwd, [tool, cmd, src]));
    assert.equal(a.code, 0, a.out); assert.equal(b.code, 0, b.out); assert.equal(b.out, a.out, cmd);
  }
});

test('registry.mjs secrets: "sk-" inside an ordinary word is no key; a real shape and a GitHub token are', () => {
  const p = project(), f = path.join(p.root, 'notes.md'), fake = (head) => head + 'Ab1'.repeat(12);
  fs.writeFileSync(f, `branch task-12-pricing-table-on-phones\nrisk-assessment-of-the-new-checkout\n${'task-'.repeat(20000)}\n`); assert.equal(reg(p.root, ['secrets', f]).code, 0);
  for (const key of [fake('sk-'), fake('ghp_'), fake('github_pat_'), fake('a\\nsk-'), fake('a\\u000ask-')]) { fs.writeFileSync(f, `key: ${key}\n`); const r = reg(p.root, ['secrets', f]); assert.equal(r.code, 1, r.out); assert.ok(!r.out.includes(key), 'the key itself is not printed'); }
});

test('overnight.sh looks for the administrator\'s files where each system keeps them, and for user settings in CLAUDE_CONFIG_DIR', () => {
  const s = read(OVERNIGHT), line = s.split('\n').find((l) => l.includes('MANAGED_DIR=')), dir = (os) => spawnSync('bash', ['-c', `OS_NAME=${os}; ${line}\nprintf %s "$MANAGED_MCP"`], { env: ENV, encoding: 'utf8' }).stdout;
  assert.equal(dir('Linux'), '/etc/claude-code/managed-mcp.json'); assert.equal(dir('Darwin'), '/Library/Application Support/ClaudeCode/managed-mcp.json');
  assert.match(s, /MANAGED_SETTINGS="\$\{CLOCKWORK_MANAGED_SETTINGS:-\$MANAGED_DIR\/managed-settings\.json\}"/);
  for (const m of s.matchAll(/^(?!#).*HOME\/\.claude\/?settings\.json|path\.join\(home, "\.claude\/settings\.json"\)/gm)) assert.fail(`reads user settings outside CLAUDE_CONFIG_DIR: ${m[0]}`);
});

test('learn.mjs import after an interrupted collect says what to do instead of crashing', () => {
  const home = path.join(TMP, 'learn'), learn = path.join(PLUGIN, 'learn', 'learn.mjs'), run = (...a) => node(TMP, [learn, ...a, '--home', home]);
  run('init'); fs.mkdirSync(path.join(home, 'data', 'work'), { recursive: true }); fs.writeFileSync(path.join(home, 'data', 'work', 'index.jsonl'), '');
  const r = run('import'); assert.equal(r.code, 1, r.out); assert.match(r.out, /ERR the last collect did not finish .*run discard, then collect again/);
});

test('the doctor without registry.mjs reports the missing tool once and no crashed check', () => {
  const p = project(); fs.mkdirSync(path.join(p.root, '.claude', 'hooks')); fs.copyFileSync(HOOK('clockwork-doctor.mjs'), path.join(p.root, '.claude', 'hooks', 'clockwork-doctor.mjs'));
  fs.writeFileSync(path.join(p.root, '.claude', 'clockwork.json'), JSON.stringify({ project: 'x', registryDir: '.claude', idPrefixes: { T: 'TASKS.md', C: 'CLIENT.md' } }));
  fs.writeFileSync(path.join(p.root, '.claude', 'CLIENT.md'), '# CLIENT\n\n## Confirmed Decisions\n| ID | Decision | Status |\n|---|---|---|\n| C-1 | **Blue footer** | ✅ settled |\n');
  const r = node(p.root, [path.join(p.root, '.claude', 'hooks', 'clockwork-doctor.mjs'), '--report', '--root', p.root]);
  assert.match(r.out, /registry\.mjs could not be loaded/); assert.doesNotMatch(r.out, /CRASHED/);
});

test('install.mjs removes a retired file nobody edited, whichever line endings it has', () => {
  const p = path.join(TMP, 'crlf site'); fs.mkdirSync(p); const inst = (...a) => node(TMP, [path.join(PLUGIN, 'install.mjs'), p, ...a], { CLOCKWORK_SYNCED_ROOTS: '' });
  assert.equal(inst('--apply').code, 0); const mf = path.join(p, '.claude', '.clockwork-manifest.json'), m = JSON.parse(read(mf)), any = '.claude/agents/verifier.md', old = '.claude/agents/checker.md';
  const kit = read(path.join(p, any)); fs.writeFileSync(path.join(p, old), kit.replace(/\n/g, '\r\n')); // as 2.5.0 recorded it: the raw bytes' hash
  m.files[old] = spawnSync(process.execPath, ['-e', 'const c=require("crypto"),f=require("fs");process.stdout.write(c.createHash("sha256").update(f.readFileSync(process.argv[1])).digest("hex"))', path.join(p, old)], { encoding: 'utf8' }).stdout;
  fs.writeFileSync(mf, JSON.stringify(m)); const r = inst(); assert.match(r.out, /REMOVE\s+\.claude\/agents\/checker\.md.*no local edits/i, r.out);
});

test('the onboarding workflow cites a source as path:line everywhere, and knows every hook the kit installs', () => {
  const w = read(path.join(PLUGIN, 'onboard', 'workflows', 'onboard.js'));
  assert.doesNotMatch(w, /\$\{s\.path\} \$\{s\.where\}/);
  const lens = w.split('\n').find((l) => l.startsWith("  tooling: '"));
  for (const h of fs.readdirSync(path.join(CLAUDE, 'hooks')).filter((f) => f.endsWith('.mjs'))) assert.ok(lens.includes(h), `the tooling lens does not name ${h}`);
});

test('each generated plugin skill says which file it comes from', () => {
  for (const [skill, src] of [['onboard', 'onboard/SKILL.md'], ['upgrade', 'onboard/upgrade-skill.md'], ['learn', 'learn/SKILL.md']]) {
    const s = read(path.join(PLUGIN, 'skills', skill, 'SKILL.md'));
    assert.match(s, new RegExp(`\\n---\\n<!-- Generated by plugin\\.mjs from plugin/${src.replace(/\./g, '\\.')}\\.`)); assert.doesNotMatch(s, /Source of the plugin skill/); assert.ok(fs.existsSync(path.join(PLUGIN, src)));
  }
});

test('dev/build.mjs sees a name used after a spread: every module imports it', () => {
  const imports = (f, n) => assert.match(read(path.join(KIT, 'src', f)), new RegExp(`^import \\{[^}]*\\b${n}\\b[^}]*\\} from`, 'm'), `${f} imports ${n}`);
  imports('guard-bash/evaluate.mjs', 'checkGit'); imports('guard-bash/git-checks.mjs', 'PURE_GIT_LIST'); imports('registry/dedupe.mjs', 'REGISTRIES'); imports('onboard/discover.mjs', 'offloadLines');
});
