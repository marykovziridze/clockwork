import './home.mjs'; // Tests for install.mjs (CONTRACT §1, §3, §4). Offline; fake templates tree + projects in os.tmpdir().
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const INSTALL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'install.mjs');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw installer test ')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const put = (p, s, mode) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); if (mode) fs.chmodSync(p, mode); };
const read = (p) => fs.readFileSync(p, 'utf8');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const DOCTOR_CMD = 'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/clockwork-doctor.mjs';
const START_CMD = 'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/session-start.mjs';

let n = 0;
function kit() {
  const k = path.join(TMP, `kit ${++n}`);
  const t = path.join(k, 'templates');
  put(path.join(k, 'VERSION'), '2.0.0\n');
  put(path.join(t, 'AGENTS.md'), '# Agents v1\n');
  put(path.join(t, 'CLAUDE.md'), '@AGENTS.md\n');
  put(path.join(t, 'clockwork.json'), JSON.stringify({ clockworkVersion: '0.0.0', project: 'Acme', stack: 'nextjs', registryDir: '.claude', overnight: { stopAt: '06:00', sessionName: 'acme-overnight' } }));
  put(path.join(t, 'worktreeinclude'), '# comment\n.env\n.env.*\n');
  put(path.join(t, 'registries', 'TASKS.md'), '# TASKS\n');
  put(path.join(t, 'claude', 'settings.json'), JSON.stringify({ hooks: {
    SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [{ type: 'command', command: START_CMD, timeout: 45 }] }],
    Stop: [{ hooks: [{ type: 'command', command: DOCTOR_CMD, timeout: 60 }] }],
  } }));
  put(path.join(t, 'claude', 'hooks', 'clockwork-doctor.mjs'), '// doctor v2\n');
  put(path.join(t, 'claude', 'hooks', 'session-start.mjs'), '// start v2\n');
  put(path.join(t, 'claude', 'tools', 'overnight.sh'), '#!/usr/bin/env bash\n', 0o755);
  put(path.join(t, 'claude', 'tools', 'registry.mjs'), '// registry\n');
  put(path.join(t, 'claude', 'tools', 'registry 2.mjs'), '// icloud dup\n');
  put(path.join(t, 'claude', 'rules', 'stack-nextjs.md'), '# next\n');
  put(path.join(t, 'claude', 'rules', 'stack-wordpress.md'), '# wp\n');
  put(path.join(t, 'claude', 'rules', 'registries.md'), '# registries\n');
  put(path.join(t, 'claude', 'rules', 'design-system.md'), '# design\n');
  put(path.join(t, 'claude', 'skills', 'intake', 'SKILL.md'), '# intake\n');
  put(path.join(t, 'claude', 'skills', 'intake', 'routing.md'), '# routing\n');
  return t;
}
function proj(name = 'Client Proj') {
  const p = path.join(TMP, `${name} ${++n}`);
  fs.mkdirSync(p, { recursive: true });
  return p;
}
function run(tpl, args, env = {}) {
  const r = spawnSync(process.execPath, [INSTALL, ...args], { env: { ...process.env, CLOCKWORK_TEMPLATES: tpl, CLOCKWORK_SYNCED_ROOTS: '', ...env }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}
function snapshot(dir) {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { const s = fs.statSync(p); out[path.relative(dir, p)] = `${sha(p)}:${s.mtimeMs}`; } } };
  walk(dir);
  return out;
}
const row = (out, file) => out.split('\n').find((l) => l.split(/\s+/)[1] === file) || '';
const manifest = (p) => JSON.parse(read(path.join(p, '.claude', '.clockwork-manifest.json')));

test('dry run (the default) writes nothing and prints the plan', () => {
  const t = kit(); const p = proj();
  put(path.join(p, 'package.json'), JSON.stringify({ dependencies: { next: '16' } }));
  const before = snapshot(p);
  const r = run(t, [p]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /DRY RUN/);
  assert.match(row(r.out, 'AGENTS.md'), /^create/);
  assert.match(r.out, /stack nextjs \(package\.json lists next\)/);
  assert.deepEqual(snapshot(p), before);
});

test('fresh install: mapping, owned vs managed, stack profile, gitignore, manifest, exec bit', () => {
  const t = kit(); const p = proj();
  const r = run(t, [p, '--apply', '--stack', 'nextjs', '--project', 'Acme Hotel']);
  assert.equal(r.code, 0, r.out);
  for (const f of ['AGENTS.md', 'CLAUDE.md', '.worktreeinclude', '.claude/TASKS.md', '.claude/settings.json', '.claude/hooks/clockwork-doctor.mjs',
    '.claude/rules/stack-nextjs.md', '.claude/rules/design-system.md', '.claude/skills/intake/routing.md', '.claude/tools/overnight.sh']) assert.ok(fs.existsSync(path.join(p, f)), f);
  assert.ok(!fs.existsSync(path.join(p, '.claude/rules/stack-wordpress.md')), 'other stack profile skipped');
  assert.ok(!fs.existsSync(path.join(p, '.claude/tools/registry 2.mjs')), 'iCloud dup in kit skipped');
  const cfg = JSON.parse(read(path.join(p, '.claude/clockwork.json')));
  assert.equal(cfg.project, 'Acme Hotel'); assert.equal(cfg.stack, 'nextjs'); assert.equal(cfg.clockworkVersion, '2.0.0');
  assert.equal(cfg.overnight.sessionName, 'acme-hotel-overnight');
  const m = manifest(p);
  assert.equal(m.version, '2.0.0');
  assert.ok(m.files['.claude/hooks/clockwork-doctor.mjs'] && m.files['.claude/skills/intake/SKILL.md'] && m.files['.claude/rules/stack-nextjs.md']);
  for (const owned of ['AGENTS.md', '.claude/clockwork.json', '.claude/skills/intake/routing.md', '.claude/rules/design-system.md', '.claude/TASKS.md', '.claude/settings.json'])
    assert.equal(m.files[owned], undefined, `${owned} not managed`);
  const gi = read(path.join(p, '.gitignore'));
  for (const l of ['.claude/.state/', '.claude/worktrees/', '.claude/.clockwork-backups/', 'PM/.scratch/']) assert.ok(gi.includes(l), l);
  assert.ok(fs.statSync(path.join(p, '.claude/tools/overnight.sh')).mode & 0o100, 'exec bit kept');
});

test('re-run is idempotent: nothing changes on disk', () => {
  const t = kit(); const p = proj();
  assert.equal(run(t, [p, '--apply', '--stack', 'python']).code, 0);
  const before = snapshot(p);
  const r = run(t, [p, '--apply']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /0 create · 0 replace · 0 merge · \d+ keep · 0 conflict/);
  assert.match(r.out, /stack python \(clockwork\.json\)/);
  assert.deepEqual(snapshot(p), before);
});

test('upgrade: unchanged managed files replaced, project-owned files never overwritten', () => {
  const t = kit(); const p = proj();
  run(t, [p, '--apply', '--stack', 'nextjs']);
  put(path.join(p, 'AGENTS.md'), '# our own rules\n');
  put(path.join(t, 'AGENTS.md'), '# Agents v2\n');
  put(path.join(t, 'claude', 'hooks', 'session-start.mjs'), '// start v3\n');
  put(path.join(t, 'claude', 'agents', 'verifier.md'), '# verifier\n');
  const r = run(t, [p, '--apply']);
  assert.equal(r.code, 0, r.out);
  assert.match(row(r.out, '.claude/hooks/session-start.mjs'), /^replace/);
  assert.match(row(r.out, '.claude/agents/verifier.md'), /^create/);
  assert.equal(read(path.join(p, '.claude/hooks/session-start.mjs')), '// start v3\n');
  assert.equal(read(path.join(p, 'AGENTS.md')), '# our own rules\n');
  assert.equal(manifest(p).files['.claude/hooks/session-start.mjs'], sha(path.join(p, '.claude/hooks/session-start.mjs')));
});

test('conflict: a locally edited managed file is left alone; --force-managed backs it up then replaces', () => {
  const t = kit(); const p = proj();
  run(t, [p, '--apply', '--stack', 'nextjs']);
  const f = path.join(p, '.claude/hooks/clockwork-doctor.mjs');
  put(f, '// local fix\n');
  put(path.join(t, 'claude', 'hooks', 'clockwork-doctor.mjs'), '// doctor v3\n');
  const r = run(t, [p, '--apply']);
  assert.equal(r.code, 1, r.out);
  assert.match(row(r.out, '.claude/hooks/clockwork-doctor.mjs'), /^conflict .*edited locally/);
  assert.equal(read(f), '// local fix\n');
  const r2 = run(t, [p, '--apply', '--force-managed']);
  assert.equal(r2.code, 0, r2.out);
  assert.equal(read(f), '// doctor v3\n');
  const bdir = path.join(p, '.claude/.clockwork-backups');
  const [stamp] = fs.readdirSync(bdir);
  assert.equal(read(path.join(bdir, stamp, '.claude/hooks/clockwork-doctor.mjs')), '// local fix\n');
});

test('D15: a project with its own root or docs/ task list is refused (no second, empty .claude/TASKS.md); AGENTS.md alone is a new project', () => {
  const t = kit();
  for (const rec of ['TASKS.md', 'docs/tasks.md', 'docs/DECISIONS.md']) {
    const p = proj('Case B');
    put(path.join(p, 'CLAUDE.md'), '# Own rules\n- use pnpm\n'); put(path.join(p, rec), '| ID | Task | Status |\n|---|---|---|\n| T-1 | x | open |\n');
    const before = snapshot(p);
    const r = run(t, [p, '--apply', '--stack', 'other']);
    assert.equal(r.code, 1, r.out); assert.match(r.out, /ERR refused: existing project — onboard it with \/clockwork-onboard \(decision D15\)/);
    assert.ok(r.out.includes(rec), `names ${rec}`);
    assert.deepEqual(snapshot(p), before, `${rec}: nothing written`);
  }
  const fresh = proj('Next app'); put(path.join(fresh, 'AGENTS.md'), '<!-- BEGIN:nextjs-agent-rules -->\n# This is NOT the Next.js you know\n'); put(path.join(fresh, 'CLAUDE.md'), '@AGENTS.md\n');
  const ok = run(t, [fresh, '--apply', '--stack', 'nextjs']);
  assert.equal(ok.code, 0, ok.out); assert.ok(fs.existsSync(path.join(fresh, '.claude/TASKS.md')));
});

test('AGENTS.md names the stack profile only when one ships: other/python get no dead pointer; the doctor sees no dead path (final round)', () => {
  const REAL = path.resolve(path.dirname(INSTALL), 'templates');
  for (const [stack, want] of [['other', null], ['python', null], ['nextjs', 'stack-nextjs.md'], ['wordpress', 'stack-wordpress.md']]) {
    const p = proj(`Stack ${stack}`);
    const r = run(REAL, [p, '--stack', stack, '--apply']);
    assert.equal(r.code, 0, r.out);
    const row = read(path.join(p, 'AGENTS.md')).split('\n').find((l) => l.startsWith('| Code rules'));
    if (want) { assert.ok(row.includes(`\`.claude/rules/${want}\``), row); assert.ok(fs.existsSync(path.join(p, '.claude/rules', want))); }
    else assert.doesNotMatch(row, /stack-/, row);
    assert.doesNotMatch(row, /if shipped/);
    const d = spawnSync(process.execPath, [path.join(p, '.claude/hooks/clockwork-doctor.mjs'), '--report', '--json', '--root', p], { encoding: 'utf8', env: Object.assign({}, process.env, { CLAUDE_PROJECT_DIR: '' }) });
    assert.ok(!JSON.parse(d.stdout).warns.some((w) => w.code === 'DEADREF' && /stack-/.test(w.item)), `${stack}: ${d.stdout.slice(0, 400)}`);
  }
});

test('v1 project: refused without --adopt; --adopt backs up, replaces, merges settings without duplicates', () => {
  const t = kit(); const p = proj('Casa Lumen');
  put(path.join(p, '.claude/hooks/clockwork-doctor.mjs'), '// v1 doctor\n');
  put(path.join(p, 'CLAUDE.md'), '# Casa Lumen\n');
  const v1Stop = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/clockwork-doctor.mjs"';
  put(path.join(p, '.claude/settings.json'), JSON.stringify({ hooks: {
    PreToolUse: [{ matcher: 'Write|Edit', hooks: [{ type: 'command', command: 'node guard.mjs' }] }],
    Stop: [{ hooks: [{ type: 'command', command: v1Stop }] }] } }));
  const before = snapshot(p);
  const r = run(t, [p, '--apply', '--stack', 'wordpress']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /needs --adopt/);
  assert.deepEqual(snapshot(p), before, 'nothing written without --adopt');
  const live = run(t, [p, '--apply', '--adopt', '--stack', 'wordpress']);
  assert.equal(live.code, 1, live.out); assert.match(live.out, /ERR refused: existing project — onboard it with \/clockwork-onboard \(decision D15\)/);
  assert.deepEqual(snapshot(p), before, 'D15: a live folder is never adopted in place');
  put(path.join(p, '.clockwork-onboard', 'discover.json'), '{}'); // onboarding's staging copy
  const r2 = run(t, [p, '--apply', '--adopt', '--stack', 'wordpress']);
  assert.equal(r2.code, 0, r2.out);
  assert.equal(read(path.join(p, '.claude/hooks/clockwork-doctor.mjs')), '// doctor v2\n');
  const bdir = path.join(p, '.claude/.clockwork-backups');
  assert.equal(read(path.join(bdir, fs.readdirSync(bdir)[0], '.claude/hooks/clockwork-doctor.mjs')), '// v1 doctor\n');
  const s = JSON.parse(read(path.join(p, '.claude/settings.json')));
  assert.equal(s.hooks.Stop.flatMap((g) => g.hooks).length, 1, 'doctor not wired twice');
  assert.equal(s.hooks.Stop[0].hooks[0].command, v1Stop);
  assert.equal(s.hooks.SessionStart[0].hooks[0].command, START_CMD);
  assert.equal(read(path.join(p, 'CLAUDE.md')), '# Casa Lumen\n', 'CLAUDE.md not edited');
  assert.match(r2.out, /FIX {3}CLAUDE\.md: make line 1 exactly "@AGENTS\.md"/);
  assert.ok(fs.existsSync(path.join(p, '.claude/rules/stack-wordpress.md')));
  assert.ok(fs.existsSync(path.join(p, '.claude/.clockwork-manifest.json')));
});

test('settings merge adds missing hooks by command, never removes or reorders', () => {
  const t = kit(); const p = proj();
  const cur = { permissions: { allow: ['Bash(ls:*)'] }, model: 'opus', hooks: {
    Stop: [{ hooks: [{ type: 'command', command: 'node other.mjs' }] }],
    SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [{ type: 'command', command: 'echo hi' }] }] } };
  put(path.join(p, '.claude/settings.json'), JSON.stringify(cur));
  const r = run(t, [p, '--apply']);
  assert.equal(r.code, 0, r.out);
  assert.match(row(r.out, '.claude/settings.json'), /^merge/);
  const s = JSON.parse(read(path.join(p, '.claude/settings.json')));
  assert.deepEqual(s.permissions, cur.permissions); assert.equal(s.model, 'opus');
  assert.deepEqual(s.hooks.Stop.flatMap((g) => g.hooks).map((h) => h.command), ['node other.mjs', DOCTOR_CMD], 'existing first, kit hook appended');
  assert.deepEqual(s.hooks.SessionStart[0].hooks.map((h) => h.command), ['echo hi', START_CMD], 'added into the same matcher group, after existing');
  assert.match(row(run(t, [p]).out, '.claude/settings.json'), /^keep/);
});

test('existing .gitignore and .worktreeinclude get only the missing lines appended', () => {
  const t = kit(); const p = proj();
  put(path.join(p, '.gitignore'), 'node_modules/\n/.claude/worktrees');
  put(path.join(p, '.worktreeinclude'), '.env\nconfig/secrets.json\n');
  assert.equal(run(t, [p, '--apply']).code, 0);
  assert.equal(read(path.join(p, '.gitignore')), 'node_modules/\n/.claude/worktrees\n# Clockwork\n.claude/.state/\n.claude/.clockwork-backups/\nPM/.scratch/\n');
  assert.equal(read(path.join(p, '.worktreeinclude')), '.env\nconfig/secrets.json\n.env.*\n');
});

test('synced folder: --apply refused and nothing written; --allow-synced proceeds with a loud warning', () => {
  const t = kit(); const p = proj('Desktop Proj');
  const env = { CLOCKWORK_SYNCED_ROOTS: TMP };
  const before = snapshot(p);
  const dry = run(t, [p], env);
  assert.equal(dry.code, 0);
  assert.match(dry.out, /WARNING: this project is inside a synced folder/);
  const r = run(t, [p, '--apply'], env);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /git can hang/); assert.match(r.out, /'name 2\.md' duplicate/);
  assert.match(r.out, /ERR refused: synced folder/);
  assert.deepEqual(snapshot(p), before);
  const r2 = run(t, [p, '--apply', '--allow-synced'], env);
  assert.equal(r2.code, 0, r2.out);
  assert.match(r2.out, /--allow-synced given/);
  assert.ok(fs.existsSync(path.join(p, 'AGENTS.md')));
});

test('bad arguments exit 1 with usage', () => {
  const t = kit();
  assert.equal(run(t, []).code, 1);
  assert.equal(run(t, [proj(), '--stack', 'rails']).code, 1);
  assert.equal(run(t, [proj(), '--bogus']).code, 1);
  assert.equal(run(t, [path.join(TMP, 'missing dir')]).code, 1);
});

test('project iCloud conflict copies are reported, not touched', () => {
  const t = kit(); const p = proj();
  put(path.join(p, '.claude/TASKS.md'), '# T\n'); put(path.join(p, '.claude/TASKS 2.md'), '# T old\n');
  const r = run(t, [p]);
  assert.match(r.out, /\.claude\/TASKS 2\.md looks like an iCloud conflict copy of TASKS\.md/);
  assert.match(row(r.out, '.claude/TASKS.md'), /^keep/);
});

test('new AGENTS.md gets its {{…}} placeholders filled from clockwork.json; empty values stay as placeholders', () => {
  const t = kit(); const p = proj();
  put(path.join(t, 'AGENTS.md'), '# {{project}}\nStack {{stack}} in `{{registryDir}}/` · build `{{commands.build}}` · {{no.such}}\n');
  const r = run(t, [p, '--stack', 'wordpress', '--project', 'Acme Web', '--apply']);
  assert.equal(r.code, 0, r.out);
  assert.equal(read(path.join(p, 'AGENTS.md')), '# Acme Web\nStack wordpress in `.claude/` · build `{{commands.build}}` · {{no.such}}\n');
  put(path.join(p, 'AGENTS.md'), 'mine\n');
  assert.equal(run(t, [p, '--apply']).code, 0);
  assert.equal(read(path.join(p, 'AGENTS.md')), 'mine\n', 'an existing AGENTS.md is never rewritten');
});

test('registries already in a sub-repo: --apply refuses to create a second copy; --registry-dir installs into them', () => {
  const t = kit(); const p = proj();
  put(path.join(p, 'site', '.claude', 'TASKS.md'), '# TASKS live\n');
  put(path.join(p, 'staging-manifest.json'), '{}'); // an onboarding staging copy (D15)
  const dry = run(t, [p]);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /Registries found in site\/\.claude/);
  const r = run(t, [p, '--apply']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /ERR refused: registries already exist in site\/\.claude/);
  assert.ok(!fs.existsSync(path.join(p, '.claude', 'TASKS.md')), 'nothing written');
  const ok = run(t, [p, '--registry-dir', 'site/.claude', '--site-dir', 'site', '--apply']);
  assert.equal(ok.code, 0, ok.out);
  const cfg = JSON.parse(read(path.join(p, '.claude', 'clockwork.json')));
  assert.equal(cfg.registryDir, 'site/.claude'); assert.equal(cfg.siteDir, 'site');
  assert.equal(read(path.join(p, 'site', '.claude', 'TASKS.md')), '# TASKS live\n', 'the live registry is kept');
  assert.ok(!fs.existsSync(path.join(p, '.claude', 'TASKS.md')));
  assert.equal(run(t, [p, '--registry-dir', '../x']).code, 1);
});

test('a registry skeleton is not created when that registry already lives in another .claude folder', () => {
  const t = kit(); const p = proj();
  put(path.join(t, 'registries', 'FACTS.md'), '# FACTS skeleton\n');
  put(path.join(p, '.claude', 'FACTS.md'), '# FACTS live at root\n');
  put(path.join(p, 'site', '.claude', 'TASKS.md'), '# TASKS live\n');
  put(path.join(p, '.clockwork-onboard', 'discover.json'), '{}');
  const r = run(t, [p, '--registry-dir', 'site/.claude', '--apply']);
  assert.equal(r.code, 0, r.out);
  assert.match(row(r.out, 'site/.claude/FACTS.md'), /^skip .*\.claude\/FACTS\.md exists — one copy only/);
  assert.ok(!fs.existsSync(path.join(p, 'site', '.claude', 'FACTS.md')));
});

test('after --apply it prints the exact commit command (git init when needed, push when origin exists); running it commits the install', () => {
  const GENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const t = kit(); const p = proj();
  const r = run(t, [p, '--apply', '--stack', 'nextjs']);
  assert.equal(r.code, 0, r.out);
  const cmd = r.out.split('\n').filter((l) => l.startsWith('NEXT  ')).map((l) => l.slice(6)).find((l) => l.includes(' commit -m '));
  assert.ok(cmd, r.out);
  assert.match(cmd, /git -C ".*" init && /); assert.doesNotMatch(cmd, /push/);
  const sh = spawnSync('bash', ['-c', cmd], { env: GENV, encoding: 'utf8' });
  assert.equal(sh.status, 0, sh.stderr);
  const files = spawnSync('git', ['-C', p, 'ls-files'], { env: GENV, encoding: 'utf8' }).stdout;
  for (const f of ['.claude/clockwork.json', '.claude/settings.json', 'AGENTS.md', 'CLAUDE.md', '.claude/hooks/clockwork-doctor.mjs', '.claude/.clockwork-manifest.json', '.gitignore']) assert.ok(files.includes(f), f);
  // a repo with an origin remote: no init, and push is part of the command
  const q = proj();
  for (const a of [['init', '-q', '-b', 'main'], ['remote', 'add', 'origin', 'https://example.invalid/x.git']]) spawnSync('git', ['-C', q, ...a], { env: GENV });
  const r2 = run(t, [q, '--apply', '--stack', 'nextjs']);
  const cmd2 = r2.out.split('\n').find((l) => l.startsWith('NEXT  ') && l.includes(' commit -m '));
  assert.doesNotMatch(cmd2, / init /); assert.match(cmd2, /&& git -C ".*" push$/);
  assert.match(r2.out, /push too/);
});

test('a v1 DESIGN-SYSTEM.md gets a FIX line; a stack with no profile gets a plain notice', () => {
  const t = kit(); const p = proj();
  put(path.join(p, '.claude', 'DESIGN-SYSTEM.md'), '# old design\n'.repeat(100));
  const r = run(t, [p, '--stack', 'python']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /FIX {3}\.claude\/DESIGN-SYSTEM\.md \(v1 design file, [\d.]+ KB\) is not read by verifiers/);
  assert.match(r.out, /NOTE {2}no stack profile ships for "python" \(only nextjs and wordpress\)/);
  const r2 = run(t, [proj(), '--stack', 'nextjs']);
  assert.doesNotMatch(r2.out, /no stack profile|DESIGN-SYSTEM/);
});

test('a .gitignore that ignores .claude/ on purpose (D13): a NOTE, exit 0, never "un-ignore"; the commit command leaves those paths out', () => {
  const t = kit(); const p = proj();
  fs.writeFileSync(path.join(p, '.gitignore'), 'node_modules/\n.claude/\n');
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: p });
  const dry = run(t, [p, '--stack', 'wordpress']);
  assert.equal(dry.code, 0, dry.out); assert.match(dry.out, /NOTE {2}\d+ kit path\(s\) are gitignored by \.gitignore:2 "\.claude\/"/);
  const r = run(t, [p, '--stack', 'wordpress', '--apply']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Keeping them ignored is fine \(decision D13\): \.worktreeinclude copies them/);
  assert.doesNotMatch(r.out, /un-ignore|"\.claude\/\*"|!\.claude/i);
  assert.match(r.out.trim().split('\n').pop(), /^OK applied/);
  const next = r.out.split('\n').find((l) => l.includes(' add -- '));
  assert.ok(next, r.out); assert.doesNotMatch(next, /"\.claude\//, 'no ignored path in the commit command'); assert.match(next, /"AGENTS\.md"/);
});

test('check-ignore "!pattern" lines re-include a path: an un-ignored kit path is not reported as ignored', () => {
  const t = kit(); const p = proj();
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: p });
  fs.writeFileSync(path.join(p, '.gitignore'), '.claude/*\n!.claude/settings.json\n!.claude/clockwork.json\n!.claude/hooks/\n!.claude/tools/\n!.claude/rules/\n!.claude/skills/\n!.claude/.clockwork-manifest.json\n');
  const r = run(t, [p, '--stack', 'wordpress', '--apply']);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /gitignored by .*"!/, 'a negation line is never named as the ignoring rule');
  const r2 = run(t, [p, '--stack', 'wordpress', '--apply']);
  assert.equal(r2.code, 0, r2.out); assert.doesNotMatch(r2.out, /kit path\(s\) are gitignored/);
});

test('the kit .worktreeinclude carries the kit files (not the registries) into worktrees of a project that ignores .claude/', () => {
  const lines = read(path.resolve(path.dirname(INSTALL), 'templates', 'worktreeinclude')).split('\n').filter((l) => l && !l.startsWith('#'));
  for (const l of ['.claude/settings.json', '.claude/clockwork.json', '.claude/hooks/**', '.claude/tools/**', '.claude/rules/**']) assert.ok(lines.includes(l), l);
  assert.ok(!lines.some((l) => /TASKS|CLIENT|\.state|worktrees/.test(l)), 'registries, state and worktrees are never copied');
});

// ── --global-skill: /clockwork-onboard for every project on this Mac (D16) ──────────────────────────────────
test('--global-skill copies the onboarding skill into ~/.claude/skills with the kit path and a version stamp, backing up a changed copy', () => {
  const REAL = path.dirname(INSTALL);
  const k = path.join(TMP, `global kit ${++n}`);
  fs.mkdirSync(k, { recursive: true });
  fs.copyFileSync(INSTALL, path.join(k, 'install.mjs')); fs.copyFileSync(path.join(REAL, 'VERSION'), path.join(k, 'VERSION'));
  fs.cpSync(path.join(REAL, 'onboard'), path.join(k, 'onboard'), { recursive: true });
  const tool = path.join('templates', 'claude', 'tools', 'registry.mjs'); fs.mkdirSync(path.dirname(path.join(k, tool)), { recursive: true }); fs.copyFileSync(path.join(REAL, tool), path.join(k, tool)); // install.mjs imports it
  const home = path.join(TMP, `home ${n}`); fs.mkdirSync(home);
  const env = { ...process.env, HOME: home }; delete env.CLOCKWORK_KIT;
  const run = (...a) => { const r = spawnSync(process.execPath, [path.join(k, 'install.mjs'), ...a], { env, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };
  const dest = path.join(home, '.claude', 'skills', 'clockwork-onboard');
  // dry run writes nothing
  let r = run('--global-skill');
  assert.equal(r.code, 0, r.out); assert.match(r.out, /OK dry run/); assert.ok(!fs.existsSync(dest));
  // a project folder or another flag is refused
  assert.equal(run('--global-skill', home).code, 1);
  assert.equal(run('--global-skill', '--adopt').code, 1);
  r = run('--global-skill', '--apply');
  assert.equal(r.code, 0, r.out); assert.match(r.out, /OK installed \/clockwork-onboard/);
  for (const f of ['SKILL.md', 'mapping.md', 'plan-template.md', 'workflows/onboard.js', 'clockwork-kit.json']) assert.ok(fs.existsSync(path.join(dest, f)), f);
  assert.equal(read(path.join(dest, 'mapping.md')), read(path.join(k, 'onboard', 'mapping.md')));
  const skill = read(path.join(dest, 'SKILL.md'));
  assert.ok(skill.includes(`prints, if not \`undefined\`; else \`${k}\``), 'the copy records this kit as its default (Fix 22: no shell variable)');
  assert.ok(!skill.includes('/path/to/clockwork'), 'the source default is replaced everywhere');
  assert.ok(skill.includes(`onboard.mjs" version\` prints \`OK ${read(path.join(REAL, 'VERSION')).trim()} …\``) && !skill.includes('0.0.0-unstamped'), 'Fix 6 (E-24): the copy carries its version, which step 0 compares with the kit\'s');
  const stamp = JSON.parse(read(path.join(dest, 'clockwork-kit.json')));
  assert.equal(stamp.clockworkVersion, read(path.join(REAL, 'VERSION')).trim()); assert.equal(stamp.kit, k);
  // the skill's own shell line finds the kit: the recorded path, or $CLOCKWORK_KIT when set
  // Fix 22: the skill's KIT rule is one node line (any shell), with the recorded default when it prints "undefined"
  const dflt = /prints, if not `undefined`; else `([^`]+)`/.exec(skill)[1];
  const sh = (extra) => { const o = spawnSync(process.execPath, ['-p', 'process.env.CLOCKWORK_KIT'], { env: { ...env, ...extra }, encoding: 'utf8' }).stdout.trim(); return o === 'undefined' ? dflt : o; };
  assert.equal(sh({}), k); assert.equal(sh({ CLOCKWORK_KIT: '/elsewhere/kit' }), '/elsewhere/kit');
  assert.ok(fs.existsSync(path.join(sh({}), 'onboard', 'onboard.mjs')));
  // re-run: nothing to do, no backup
  r = run('--global-skill', '--apply');
  assert.match(r.out, /already current/); assert.ok(!fs.existsSync(path.join(home, '.claude', 'clockwork-backups')));
  // a hand-edited copy is backed up OUTSIDE ~/.claude/skills, then replaced; no stray file survives
  fs.writeFileSync(path.join(dest, 'SKILL.md'), 'hand edit\n'); fs.writeFileSync(path.join(dest, 'old-note.md'), 'x\n');
  r = run('--global-skill', '--apply');
  assert.equal(r.code, 0, r.out);
  const backups = fs.readdirSync(path.join(home, '.claude', 'clockwork-backups'));
  assert.equal(backups.length, 1); assert.match(backups[0], /^clockwork-onboard-/);
  assert.equal(read(path.join(home, '.claude', 'clockwork-backups', backups[0], 'SKILL.md')), 'hand edit\n');
  assert.equal(read(path.join(dest, 'SKILL.md')), skill); assert.ok(!fs.existsSync(path.join(dest, 'old-note.md')));
  assert.deepEqual(fs.readdirSync(path.join(home, '.claude', 'skills')), ['clockwork-onboard'], 'no second skill folder');
});

// ── 2026-10-01: one version, and nothing from the kit's own .claude/ ever reaches a project ──────────────────────
test('the version lives in VERSION: the doctor constant, the clockwork.json template and the CHANGELOG head agree; README names no number', () => {
  const KITDIR = path.dirname(INSTALL);
  const v = read(path.join(KITDIR, 'VERSION')).trim();
  assert.match(v, /^\d+\.\d+\.\d+$/);
  assert.equal(/const VERSION = '([^']+)'/.exec(read(path.join(KITDIR, 'templates', 'claude', 'hooks', 'clockwork-doctor.mjs')))?.[1], v, 'clockwork-doctor.mjs VERSION');
  assert.equal(JSON.parse(read(path.join(KITDIR, 'templates', 'clockwork.json'))).clockworkVersion, v, 'templates/clockwork.json clockworkVersion');
  assert.equal(/^## (\d+\.\d+\.\d+) /m.exec(read(path.join(KITDIR, '..', 'CHANGELOG.md')))?.[1], v, 'newest CHANGELOG entry');
  assert.doesNotMatch(read(path.join(KITDIR, '..', 'README.md')).split('\n')[0], /\d/, 'README title carries no version to go stale');
});

test('install copies only templates/: a .claude/ folder at the kit root (a live session\'s lock file) never reaches a project', () => {
  const t = kit(); const k = path.dirname(t);
  put(path.join(k, '.claude', 'scheduled_tasks.lock'), '{"sessionId":"live"}');
  put(path.join(k, '.claude', 'settings.local.json'), '{"permissions":{}}');
  const p = proj();
  const r = run(t, [p, '--apply', '--stack', 'nextjs', '--project', 'Lock Test']);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /scheduled_tasks|settings\.local/);
  assert.ok(!fs.existsSync(path.join(p, '.claude', 'scheduled_tasks.lock')));
  assert.ok(!fs.existsSync(path.join(p, '.claude', 'settings.local.json')));
  assert.ok(!Object.keys(manifest(p).files).some((f) => /scheduled_tasks|settings\.local/.test(f)));
  // the real kit (templates/ next to this kit's install.mjs), dry run: its plan never names a kit-root .claude/ file
  const real = run(path.join(path.dirname(INSTALL), 'templates'), [proj('Real Kit Dry'), '--stack', 'nextjs']);
  assert.equal(real.code, 0, real.out);
  assert.doesNotMatch(real.out, /scheduled_tasks/);
});

// ── Fix 1 (cross-check E-9, A-18): an upgrade updates a kit hook entry that still equals an earlier kit default ───
// hook-history.json (next to VERSION) lists every kit default the hook files have had; a project entry equal to one of
// them is the kit's, untouched, so --apply brings it to the current template. An entry the user changed is kept.
const OLD_START = { type: 'command', command: START_CMD, timeout: 45 };
function kitWithHistory() {
  const t = kit(); const k = path.dirname(t);
  const old = { SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [OLD_START] }], Stop: [{ hooks: [{ type: 'command', command: DOCTOR_CMD, timeout: 60 }] }] };
  const cur = { SessionStart: [{ matcher: 'startup|resume|clear|compact|fork', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/hooks/session-start.mjs'], timeout: 45, onFailure: 'block' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/hooks/clockwork-doctor.mjs'], timeout: 60 }] }] };
  put(path.join(t, 'claude', 'settings.json'), JSON.stringify({ hooks: cur }));
  put(path.join(k, 'hook-history.json'), JSON.stringify({ settings: [{ kit: 'old', hooks: old }, { kit: 'new', hooks: cur }], codex: [] }));
  return { t, cur };
}

test('Fix 1: an entry equal to an earlier kit default is updated (matcher, command form, new fields); a user-changed one is kept and reported', () => {
  const { t, cur } = kitWithHistory();
  const p = proj();
  put(path.join(p, '.claude/settings.json'), JSON.stringify({ hooks: {
    SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [OLD_START] }],
    Stop: [{ hooks: [{ type: 'command', command: DOCTOR_CMD, timeout: 5 }] }] } })); // timeout changed by the user
  const r = run(t, [p, '--apply', '--stack', 'nextjs']);
  assert.equal(r.code, 0, r.out);
  assert.match(row(r.out, '.claude/settings.json'), /^merge .*updates SessionStart session-start\.mjs/);
  const s = JSON.parse(read(path.join(p, '.claude/settings.json')));
  assert.deepEqual(s.hooks.SessionStart, cur.SessionStart, 'old kit default replaced by the current one');
  assert.deepEqual(s.hooks.Stop, [{ hooks: [{ type: 'command', command: DOCTOR_CMD, timeout: 5 }] }], 'user-changed entry kept');
  assert.match(r.out, /NOTE {2}settings\.json: Stop runs clockwork-doctor\.mjs with your own settings — kept yours/);
  const again = run(t, [p, '--apply']);
  assert.match(row(again.out, '.claude/settings.json'), /^keep/, again.out);
});

test('Fix 1: a kit entry sharing a group with the user\'s own handler moves to the new matcher; the user\'s handler is untouched', () => {
  const { t, cur } = kitWithHistory();
  const p = proj();
  const mine = { type: 'command', command: 'echo mine' };
  put(path.join(p, '.claude/settings.json'), JSON.stringify({ hooks: {
    SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [mine, OLD_START] }] } }));
  const r = run(t, [p, '--apply', '--stack', 'nextjs']);
  assert.equal(r.code, 0, r.out);
  const s = JSON.parse(read(path.join(p, '.claude/settings.json')));
  assert.deepEqual(s.hooks.SessionStart, [{ matcher: 'startup|resume|clear|compact', hooks: [mine] }, cur.SessionStart[0]]);
});

test('Fix 1: without a hook-history.json the merge behaves as before (nothing is treated as a kit default)', () => {
  const { t } = kitWithHistory(); fs.rmSync(path.join(path.dirname(t), 'hook-history.json'));
  const p = proj();
  put(path.join(p, '.claude/settings.json'), JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [OLD_START] }] } }));
  const r = run(t, [p, '--apply', '--stack', 'nextjs']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(JSON.parse(read(path.join(p, '.claude/settings.json'))).hooks.SessionStart[0].hooks, [OLD_START]);
  assert.match(r.out, /SessionStart runs session-start\.mjs with your own settings — kept yours/);
});

test('Fix 1: the real kit\'s hook-history.json ends with the current templates (append a new entry whenever a hook template changes)', () => {
  const KITDIR = path.dirname(INSTALL);
  const h = JSON.parse(read(path.join(KITDIR, 'hook-history.json')));
  assert.deepEqual(h.settings.at(-1).hooks, JSON.parse(read(path.join(KITDIR, 'templates', 'claude', 'settings.json'))).hooks, 'settings: last entry = templates/claude/settings.json');
  assert.deepEqual(h.codex.at(-1).hooks, JSON.parse(read(path.join(KITDIR, 'templates', 'codex', 'hooks.json'))).hooks, 'codex: last entry = templates/codex/hooks.json');
  for (const e of [...h.settings, ...h.codex]) assert.ok(e.kit && e.hooks, 'each entry names the kit versions it covers');
});

test('Fix 1: the real kit upgrades a project that holds an earlier default of the real settings.json (Codex file too)', () => {
  const KITDIR = path.dirname(INSTALL);
  const h = JSON.parse(read(path.join(KITDIR, 'hook-history.json')));
  const p = proj('Real Upgrade');
  put(path.join(p, '.claude/settings.json'), JSON.stringify({ hooks: h.settings[0].hooks }));
  put(path.join(p, '.codex/hooks.json'), JSON.stringify({ hooks: h.codex[0].hooks }));
  const r = run(path.join(KITDIR, 'templates'), [p, '--apply', '--stack', 'nextjs', '--project', 'Real Upgrade']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(JSON.parse(read(path.join(p, '.claude/settings.json'))).hooks, JSON.parse(read(path.join(KITDIR, 'templates/claude/settings.json'))).hooks);
  assert.deepEqual(JSON.parse(read(path.join(p, '.codex/hooks.json'))).hooks, JSON.parse(read(path.join(KITDIR, 'templates/codex/hooks.json'))).hooks);
  assert.doesNotMatch(r.out, /kept yours/);
});

// ── Fix 5 (E-1): install.mjs <project> --remove ─────────────────────────────────────────────────────────────────
const contentOf = (dir) => { const s = snapshot(dir); return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.split(':')[0]])); };
const REAL_TPL = path.join(path.dirname(INSTALL), 'templates');

test('Fix 5: --remove on a real install brings the project back to what it was; the user\'s own lines and hooks stay', () => {
  const p = proj('Remove Real');
  put(path.join(p, '.gitignore'), 'node_modules/\n');
  put(path.join(p, '.claude/settings.json'), JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }, null, 2));
  put(path.join(p, 'src/app.js'), 'x\n');
  const before = contentOf(p);
  const inst = run(REAL_TPL, [p, '--apply', '--stack', 'nextjs', '--codex']);
  assert.equal(inst.code, 0, inst.out);
  const m = manifest(p);
  assert.ok(m.owned['AGENTS.md'] && m.owned['.claude/TASKS.md'].registry, 'the manifest records project-owned files the kit created');
  assert.deepEqual(m.lines['.gitignore'], ['# Clockwork', '.claude/.state/', '.claude/worktrees/', '.claude/.clockwork-backups/', 'PM/.scratch/']);
  assert.ok(m.lines['.worktreeinclude'].includes('.claude/hooks/**'));
  const installed = contentOf(p);
  const dry = run(REAL_TPL, [p, '--remove']);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /DRY RUN/);
  assert.match(dry.out, /registry: your records, kept/);
  assert.deepEqual(contentOf(p), installed, 'a dry run changes nothing');
  const r = run(REAL_TPL, [p, '--remove', '--yes']);
  assert.equal(r.code, 0, r.out);
  const after = contentOf(p);
  const backups = Object.keys(after).filter((f) => f.startsWith('.clockwork-removed-'));
  assert.ok(backups.length > 20, 'every changed or removed file is backed up first');
  const regs = Object.keys(after).filter((f) => !f.startsWith('.clockwork-removed-') && !(f in before));
  assert.deepEqual(regs.sort(), Object.keys(m.owned).filter((f) => m.owned[f].registry).sort(), 'only the registries are left beyond what was there');
  for (const f of Object.keys(before).filter((x) => x !== '.claude/settings.json')) assert.equal(after[f], before[f], `${f} is back as it was`);
  assert.deepEqual(JSON.parse(read(path.join(p, '.claude/settings.json'))), { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }, 'settings: the same JSON as before (rewritten, so the layout is the kit\'s)');
  assert.ok(!fs.existsSync(path.join(p, '.codex')) && !fs.existsSync(path.join(p, '.claude/hooks')) && !fs.existsSync(path.join(p, '.worktreeinclude')), 'kit folders and files are gone');
  assert.ok(!fs.existsSync(path.join(p, '.claude/.clockwork-manifest.json')));
});

test('Fix 5: --remove keeps an edited kit file and an edited AGENTS.md and names them; --include-data takes the registries with a copy', () => {
  const t = kit(); const p = proj('Remove Edited');
  assert.equal(run(t, [p, '--apply', '--stack', 'nextjs']).code, 0);
  fs.appendFileSync(path.join(p, '.claude/tools/registry.mjs'), '// mine\n');
  fs.appendFileSync(path.join(p, 'AGENTS.md'), 'My rule\n');
  fs.appendFileSync(path.join(p, '.claude/TASKS.md'), '| T-1 | real work |\n');
  const r = run(t, [p, '--remove', '--yes', '--include-data']);
  assert.equal(r.code, 0, r.out);
  assert.match(row(r.out, '.claude/tools/registry.mjs'), /^keep .*edited since install/);
  assert.match(row(r.out, 'AGENTS.md'), /^keep .*edited since/);
  assert.match(r.out, /2 kit path\(s\) kept because they changed/);
  assert.ok(fs.existsSync(path.join(p, '.claude/tools/registry.mjs')) && fs.existsSync(path.join(p, 'AGENTS.md')));
  assert.ok(!fs.existsSync(path.join(p, '.claude/TASKS.md')) && !fs.existsSync(path.join(p, 'CLAUDE.md')) && !fs.existsSync(path.join(p, '.claude/settings.json')));
  const b = fs.readdirSync(p).find((f) => f.startsWith('.clockwork-removed-'));
  assert.match(read(path.join(p, b, '.claude/TASKS.md')), /real work/, 'the removed registry is in the backup folder');
});

test('Fix 5: --remove keeps a kit hook the user changed, removes the unchanged one, and drops the kit\'s permission rules', () => {
  const t = kit(); const p = proj('Remove Hooks');
  const tplSettings = JSON.parse(read(path.join(t, 'claude/settings.json')));
  tplSettings.permissions = { allow: ['Bash(node .claude/tools/registry.mjs:*)'] };
  put(path.join(t, 'claude/settings.json'), JSON.stringify(tplSettings));
  put(path.join(p, '.claude/settings.json'), JSON.stringify({ permissions: { allow: ['Read'] } }));
  assert.equal(run(t, [p, '--apply', '--stack', 'nextjs']).code, 0);
  const s = JSON.parse(read(path.join(p, '.claude/settings.json')));
  s.hooks.Stop[0].hooks[0].timeout = 5; // the user's own change to a kit hook
  put(path.join(p, '.claude/settings.json'), JSON.stringify(s));
  fs.appendFileSync(path.join(p, '.claude/hooks/clockwork-doctor.mjs'), '// mine\n'); // its script stays too (verify-g2 N1: else the entry goes)
  const r = run(t, [p, '--remove', '--yes']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Stop clockwork-doctor\.mjs: a kit hook you changed, kept/);
  const after = JSON.parse(read(path.join(p, '.claude/settings.json')));
  assert.deepEqual(after.permissions, { allow: ['Read'] }, 'only the kit\'s rule goes');
  assert.equal(after.hooks.Stop[0].hooks[0].timeout, 5);
  assert.equal(after.hooks.SessionStart, undefined, 'the unchanged kit hook is gone');
});

test('Fix 5: --remove refuses without a manifest, with --apply, and --yes or --include-data without --remove', () => {
  const t = kit(); const p = proj('Remove Refuse');
  put(path.join(p, '.claude/hooks/guard-bash.mjs'), '// someone\'s\n');
  const before = snapshot(p);
  const r = run(t, [p, '--remove', '--yes']);
  assert.equal(r.code, 1); assert.match(r.out, /manifest\.json not found.*nothing was removed/);
  assert.deepEqual(snapshot(p), before);
  assert.match(run(t, [p, '--remove', '--apply']).out, /--remove takes only --include-data and --yes, not --apply/);
  assert.match(run(t, [p, '--yes']).out, /--yes and --include-data belong to --remove/);
  assert.match(run(t, ['--global-skill', '--remove']).out, /--global-skill takes only --apply/);
});

// ── Fix 14 (B-4, E-10, F-14): env files reach .worktreeinclude only by opt-in ──────────────────────────────────
const wtLines = (p) => read(path.join(p, '.worktreeinclude')).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

test('Fix 14: a new install puts no env file in .worktreeinclude; --worktree-env adds .env and .env.local and is kept in clockwork.json', () => {
  const p = proj('WT Env Off');
  assert.equal(run(REAL_TPL, [p, '--apply', '--stack', 'other']).code, 0);
  assert.ok(!wtLines(p).some((l) => l.startsWith('.env')), wtLines(p).join(' '));
  assert.equal(JSON.parse(read(path.join(p, '.claude/clockwork.json'))).worktreeEnv, undefined);
  const q = proj('WT Env On');
  const r = run(REAL_TPL, [q, '--apply', '--stack', 'other', '--worktree-env']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(wtLines(q).filter((l) => l.startsWith('.env')), ['.env', '.env.local'], '.env.production stays out even then');
  assert.equal(JSON.parse(read(path.join(q, '.claude/clockwork.json'))).worktreeEnv, true);
  const again = run(REAL_TPL, [q, '--apply']);
  assert.equal(again.code, 0, again.out);
  assert.match(row(again.out, '.worktreeinclude'), /^keep/, 'the opt-in holds on upgrade, from clockwork.json');
});

test('Fix 14: an upgrade adds no env line to an older install and names the ones still there with how to remove them', () => {
  const p = proj('WT Env Legacy');
  assert.equal(run(REAL_TPL, [p, '--apply', '--stack', 'other']).code, 0);
  fs.writeFileSync(path.join(p, '.worktreeinclude'), `.env\n.env.*\n${read(path.join(p, '.worktreeinclude'))}`); // what kits up to 2.5.0 wrote
  const before = read(path.join(p, '.worktreeinclude'));
  const r = run(REAL_TPL, [p, '--apply']);
  assert.equal(r.code, 0, r.out);
  assert.equal(read(path.join(p, '.worktreeinclude')), before, 'nothing added, nothing removed');
  assert.match(r.out, /NOTE {2}\.worktreeinclude still has \.env and \.env\.\*: .*delete those lines from \.worktreeinclude; to keep them on purpose, set "worktreeEnv": true/);
  const cfg = path.join(p, '.claude/clockwork.json');
  fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(read(cfg)), worktreeEnv: true }, null, 2));
  assert.doesNotMatch(run(REAL_TPL, [p]).out, /still has \.env/, 'an explicit opt-in silences the note');
  assert.match(run(REAL_TPL, [proj('WT Env Flag'), '--worktree-env']).out, /DRY RUN/);
  const q = proj('WT Env Late');
  assert.equal(run(REAL_TPL, [q, '--apply', '--stack', 'other']).code, 0);
  assert.match(run(REAL_TPL, [q, '--worktree-env']).out, /--worktree-env ignored: clockwork\.json is project-owned\. Set "worktreeEnv": true there/);
});

// ── verify-g1 N13, N14: a script wired twice; a missing or broken hook-history.json ─────────────────────────────────
test('N13: a kit script wired twice is updated in every place; two kit-default copies become one', () => {
  const { t, cur } = kitWithHistory();
  const p = proj();
  put(path.join(p, '.claude/settings.json'), JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [OLD_START, OLD_START] }] } }));
  const r = run(t, [p, '--apply', '--stack', 'nextjs']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(JSON.parse(read(path.join(p, '.claude/settings.json'))).hooks.SessionStart, cur.SessionStart, 'same group twice: one current entry');
  assert.doesNotMatch(r.out, /kept yours/);
  assert.match(row(run(t, [p, '--apply']).out, '.claude/settings.json'), /^keep/);
  // The verifier's case: also wired under a matcher of the user's own (guard-bash under "Bash|Monitor" and "Bash").
  const p2 = proj();
  put(path.join(p2, '.claude/settings.json'), JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [OLD_START] }, { matcher: 'startup', hooks: [OLD_START] }] } }));
  const r2 = run(t, [p2, '--apply', '--stack', 'nextjs']);
  assert.equal(r2.code, 0, r2.out);
  const h = cur.SessionStart[0].hooks[0];
  assert.deepEqual(JSON.parse(read(path.join(p2, '.claude/settings.json'))).hooks.SessionStart, [cur.SessionStart[0], { matcher: 'startup', hooks: [h] }], 'both copies brought up to date, the user\'s matcher kept');
  assert.match(r2.out, /NOTE .*SessionStart runs session-start\.mjs a second time under your matcher "startup".*runs twice/);
  assert.match(row(run(t, [p2, '--apply']).out, '.claude/settings.json'), /^keep/);
});

test('N13: a script wired twice, once as an old kit default and once changed by the user: the old copy goes, the user\'s stays', () => {
  const { t } = kitWithHistory();
  const p = proj();
  const mine = { ...OLD_START, timeout: 99 };
  put(path.join(p, '.claude/settings.json'), JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [OLD_START] }, { matcher: 'startup', hooks: [mine] }] } }));
  const r = run(t, [p, '--apply', '--stack', 'nextjs']);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(JSON.parse(read(path.join(p, '.claude/settings.json'))).hooks.SessionStart, [{ matcher: 'startup', hooks: [mine] }]);
  assert.match(r.out, /SessionStart runs session-start\.mjs with your own settings — kept yours/);
});

test('N14: a missing hook-history.json is a visible warning; one that is there but unreadable stops the installer and writes nothing', () => {
  const { t } = kitWithHistory();
  const hist = path.join(path.dirname(t), 'hook-history.json');
  fs.rmSync(hist);
  const p = proj();
  const miss = run(t, [p, '--stack', 'nextjs']);
  assert.equal(miss.code, 0, miss.out);
  assert.match(miss.out, /WARN {2}hook-history\.json not found .*every kit hook entry an earlier version wrote counts as your own/);
  put(hist, '{"settings": [');
  const p2 = proj();
  put(path.join(p2, '.claude/settings.json'), JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [OLD_START] }] } }));
  const before = snapshot(p2);
  const bad = run(t, [p2, '--apply', '--stack', 'nextjs']);
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /ERR .*hook-history\.json is not valid JSON/);
  assert.deepEqual(snapshot(p2), before, 'nothing written');
  const rm = run(t, [p2, '--remove']);
  assert.match(rm.out, /hook-history\.json is not valid JSON/);
});

// ── verify-g2 N1, N7, N8: --remove never leaves a hook on a deleted script, never leaves the project, never crashes ──
const scriptsWired = (p) => { const s = JSON.parse(read(path.join(p, '.claude/settings.json'))); return Object.values(s.hooks || {}).flat().flatMap((g) => g.hooks || []).map((h) => /\.claude\/hooks\/([\w.-]+)/.exec([h.command, ...(h.args || [])].join(' '))?.[1]).filter(Boolean); };

test('N1: --remove takes out a changed kit hook entry whose script it deletes, and keeps one whose script stays', () => {
  const p = proj('Remove Orphan');
  put(path.join(p, '.claude/settings.json'), JSON.stringify({ model: 'opus' }));
  assert.equal(run(REAL_TPL, [p, '--apply', '--stack', 'nextjs']).code, 0);
  const s = JSON.parse(read(path.join(p, '.claude/settings.json')));
  const edit = s.hooks.PreToolUse.flatMap((g) => g.hooks).find((h) => (h.args || []).join(' ').includes('guard-edit.mjs'));
  assert.equal(edit.onFailure, 'block');
  edit.timeout = 99; // the verifier's change: the entry is now the user's
  const stop = s.hooks.Stop.flatMap((g) => g.hooks)[0]; stop.timeout = 7; // changed too, but its script is edited and kept
  put(path.join(p, '.claude/settings.json'), JSON.stringify(s));
  const doctor = /clockwork-doctor\.mjs/.test(JSON.stringify(stop)) ? 'clockwork-doctor.mjs' : /\.claude\/hooks\/([\w.-]+)/.exec(JSON.stringify(stop))[1];
  fs.appendFileSync(path.join(p, '.claude/hooks', doctor), '// mine\n');
  const r = run(REAL_TPL, [p, '--remove', '--yes']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\n(edit|remove) +\.claude\/settings\.json .*removes PreToolUse guard-edit\.mjs \(your changed entry: it runs a script this removal deletes/);
  const left = scriptsWired(p);
  assert.ok(!left.includes('guard-edit.mjs'), 'no entry points at the deleted guard');
  for (const f of left) assert.ok(fs.existsSync(path.join(p, '.claude/hooks', f)), `${f} is wired and still there`);
  assert.deepEqual(left, [doctor], 'the changed entry whose script stays is kept');
  const b = fs.readdirSync(p).find((f) => f.startsWith('.clockwork-removed-'));
  assert.match(read(path.join(p, b, '.claude/settings.json')), /"timeout": ?99/, 'the backup keeps the user\'s entry');
});

test('N7: --remove refuses a manifest path outside the project (.., absolute, through a symlinked folder) and removes nothing', () => {
  const t = kit();
  const outsideDir = proj('Outside Victim');
  put(path.join(outsideDir, 'victim.txt'), 'keep me\n');
  const vhash = crypto.createHash('sha256').update('keep me\n').digest('hex');
  for (const bad of [`../${path.basename(outsideDir)}/victim.txt`, path.join(outsideDir, 'victim.txt'), 'linked/victim.txt']) {
    const p = proj('Remove Escape');
    assert.equal(run(t, [p, '--apply', '--stack', 'nextjs']).code, 0);
    fs.symlinkSync(outsideDir, path.join(p, 'linked'));
    const m = manifest(p);
    m.files[bad] = vhash; m.owned[bad] = { hash: vhash, registry: true };
    put(path.join(p, '.claude/.clockwork-manifest.json'), JSON.stringify(m));
    const r = run(t, [p, '--remove', '--yes', '--include-data']);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /path\(s\) outside the project .*nothing was removed/);
    assert.ok(fs.existsSync(path.join(outsideDir, 'victim.txt')), `${bad}: the file outside is still there`);
    assert.ok(fs.existsSync(path.join(p, '.claude/.clockwork-manifest.json')) && fs.existsSync(path.join(p, '.claude/hooks/session-start.mjs')), 'nothing in the project was removed either');
    assert.ok(!fs.readdirSync(p).some((f) => f.startsWith('.clockwork-removed-')), 'no backup folder: nothing started');
  }
});

test('N8: --remove keeps a folder where the manifest names a file, and does not crash', () => {
  const t = kit(); const p = proj('Remove Folder');
  assert.equal(run(t, [p, '--apply', '--stack', 'nextjs']).code, 0);
  fs.rmSync(path.join(p, '.claude/tools/registry.mjs'));
  put(path.join(p, '.claude/tools/registry.mjs/inner.txt'), 'x\n');
  const r = run(t, [p, '--remove', '--yes']);
  assert.equal(r.code, 0, r.out);
  assert.match(row(r.out, '.claude/tools/registry.mjs'), /^keep .*a folder where the kit installed a file/);
  assert.ok(fs.existsSync(path.join(p, '.claude/tools/registry.mjs/inner.txt')));
});

// ── verify-g2 N2, N9, N11: --remove on a 2.5.0 install; what stays ignored after removal ─────────────────────────
// A 2.5.0 install, simulated: the manifest had only version and files, and .worktreeinclude held .env and .env.*.
function install250(name) {
  const p = proj(name);
  assert.equal(run(REAL_TPL, [p, '--apply', '--stack', 'other']).code, 0);
  const m = manifest(p);
  put(path.join(p, '.claude/.clockwork-manifest.json'), JSON.stringify({ version: '2.5.0', files: m.files }, null, 2));
  fs.writeFileSync(path.join(p, '.worktreeinclude'), `${read(path.join(p, '.worktreeinclude'))}.env\n.env.*\n`);
  fs.rmSync(path.join(p, '.gitattributes')); // 2.5.0 wrote none
  return p;
}

test('N2: --remove on a 2.5.0 install names and removes the .env lines; an upgrade first records them', () => {
  for (const upgrade of [false, true]) {
    const p = install250(`Remove 250 ${upgrade}`);
    if (upgrade) {
      const u = run(REAL_TPL, [p, '--apply']);
      assert.equal(u.code, 0, u.out);
      assert.ok(manifest(p).lines['.worktreeinclude'].includes('.env.*'), 'the upgrade records the kit lines already there');
    }
    const dry = run(REAL_TPL, [p, '--remove']);
    assert.match(row(dry.out, '.worktreeinclude'), /^remove .*\.env and \.env\.\*: put there by Clockwork 2\.5\.0 and earlier/, dry.out);
    assert.equal(run(REAL_TPL, [p, '--remove', '--yes']).code, 0);
    assert.ok(!fs.existsSync(path.join(p, '.worktreeinclude')), `upgrade=${upgrade}: no .env line left behind`);
  }
});

test('N11: --remove on a 2.5.0 install names the registries and the other seeded files; --include-data removes the registries', () => {
  const p = install250('Remove 250 regs');
  const r = run(REAL_TPL, [p, '--remove']);
  for (const f of ['.claude/TASKS.md', '.claude/FACTS.md']) assert.match(row(r.out, f), /^keep .*registry: your records/, r.out);
  for (const f of ['.claude/rules/design-system.md', '.claude/skills/intake/routing.md', 'AGENTS.md']) assert.match(row(r.out, f), /^keep .*installed before the kit recorded/);
  assert.equal(run(REAL_TPL, [p, '--remove', '--yes', '--include-data']).code, 0);
  assert.ok(!fs.existsSync(path.join(p, '.claude/TASKS.md')) && fs.existsSync(path.join(p, 'AGENTS.md')));
});

test('N9: after --remove, folders left in place and the backup folder stay git-ignored', () => {
  const p = proj('Remove Ignored');
  spawnSync('git', ['-C', p, 'init', '-q']);
  assert.equal(run(REAL_TPL, [p, '--apply', '--stack', 'other']).code, 0);
  put(path.join(p, '.claude/.state/claims.json'), '{}\n');
  const r = run(REAL_TPL, [p, '--remove', '--yes']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /NOTE {2}\.gitignore keeps \.claude\/\.state\/: .*Delete the folder, then its line/);
  const b = fs.readdirSync(p).find((f) => f.startsWith('.clockwork-removed-'));
  const ig = spawnSync('git', ['-C', p, 'check-ignore', '.claude/.state/claims.json', `${b}/.claude/settings.json`], { encoding: 'utf8' });
  assert.deepEqual(ig.stdout.trim().split('\n'), ['.claude/.state/claims.json', `${b}/.claude/settings.json`]);
  assert.doesNotMatch(read(path.join(p, '.gitignore')), /PM\/\.scratch/, 'a line for a folder that is not there goes');
});

// ── verify-g2 N3: a 2.5.0 install written from a CRLF kit (simulated on macOS) upgrades and removes cleanly ─────────
test('N3: a manifest holding the raw hash of CRLF files (2.5.0 from a CRLF kit) gives no false conflicts on upgrade or removal', () => {
  for (const convertedToLf of [false, true]) {
    const t = kit(); const p = proj(`CRLF 250 ${convertedToLf}`);
    assert.equal(run(t, [p, '--apply', '--stack', 'nextjs']).code, 0);
    // What 2.5.0 left on Windows: CRLF files, and the manifest holding sha256 of those CRLF bytes.
    const m = manifest(p);
    for (const f of Object.keys(m.files)) {
      const fp = path.join(p, f);
      const crlf = read(fp).replace(/\r?\n/g, '\r\n');
      fs.writeFileSync(fp, crlf);
      m.files[f] = crypto.createHash('sha256').update(crlf).digest('hex');
      if (convertedToLf) fs.writeFileSync(fp, crlf.replace(/\r\n/g, '\n')); // the file went back to LF since (a renormalising checkout)
    }
    put(path.join(p, '.claude/.clockwork-manifest.json'), JSON.stringify({ version: '2.5.0', files: m.files }, null, 2));
    // The new kit (newer than 2.5.0) changes two files.
    put(path.join(path.dirname(t), 'VERSION'), '2.6.0\n');
    put(path.join(t, 'claude/hooks/session-start.mjs'), '// start v3\n');
    put(path.join(t, 'claude/tools/registry.mjs'), '// registry v3\n');
    const r = run(t, [p, '--apply']);
    assert.equal(r.code, 0, r.out);
    assert.match(row(r.out, '.claude/hooks/session-start.mjs'), /^replace .*kit update, no local edits/);
    assert.doesNotMatch(r.out, /\nconflict /, `converted=${convertedToLf}: no false conflict`);
    // A file the user really edited is still a conflict.
    fs.appendFileSync(path.join(p, '.claude/tools/registry.mjs'), '// mine\n');
    put(path.join(t, 'claude/tools/registry.mjs'), '// registry v4\n');
    assert.match(row(run(t, [p]).out, '.claude/tools/registry.mjs'), /^conflict /);
  }
  // Removal of such an install: every untouched kit file goes.
  const t = kit(); const p = proj('CRLF 250 remove');
  assert.equal(run(t, [p, '--apply', '--stack', 'nextjs']).code, 0);
  const m = manifest(p);
  for (const f of Object.keys(m.files)) { const crlf = read(path.join(p, f)).replace(/\r?\n/g, '\r\n'); fs.writeFileSync(path.join(p, f), crlf); m.files[f] = crypto.createHash('sha256').update(crlf).digest('hex'); }
  put(path.join(p, '.claude/.clockwork-manifest.json'), JSON.stringify({ version: '2.5.0', files: m.files }, null, 2));
  const r = run(t, [p, '--remove']);
  assert.doesNotMatch(r.out, /kit file you edited since install/, r.out);
});

// ── verify-g2 N4, N5: an older kit never rolls a newer project back; testable with kit copies at any VERSION ─────
test('N4: install.mjs refuses to apply an older kit over a newer project unless --allow-downgrade', () => {
  const t = kit(); const p = proj('Newer Project');
  assert.equal(run(t, [p, '--apply', '--stack', 'nextjs']).code, 0);
  const mf = path.join(p, '.claude/.clockwork-manifest.json');
  fs.writeFileSync(mf, JSON.stringify({ ...manifest(p), version: '2.10.0' })); // kit() is 2.0.0; 2.10.0 sorts above 2.9 too
  put(path.join(t, 'claude/hooks/session-start.mjs'), '// start, older\n');
  const before = contentOf(p);
  const dry = run(t, [p]);
  assert.equal(dry.code, 0, dry.out);
  assert.match(dry.out, /!!! This project runs Clockwork 2\.10\.0, newer than this kit \(2\.0\.0\).*--apply refuses unless you add --allow-downgrade/);
  const r = run(t, [p, '--apply']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /ERR refused: the project runs Clockwork 2\.10\.0, newer than this kit/);
  assert.deepEqual(contentOf(p), before, 'nothing written');
  const forced = run(t, [p, '--apply', '--allow-downgrade']);
  assert.equal(forced.code, 0, forced.out);
  assert.equal(manifest(p).version, '2.0.0');
  // Same or older project: no warning.
  assert.doesNotMatch(run(t, [p]).out, /newer than this kit/);
  assert.match(run(t, [p, '--remove', '--allow-downgrade']).out, /--remove takes only/);
});
