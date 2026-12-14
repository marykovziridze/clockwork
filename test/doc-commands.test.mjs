import './home.mjs';
// Every `registry.mjs status|append T-<n> "…"` and `verdict T-<n> <report>` line the kit's markdown tells a session to
// run is run here against a fixture, with its placeholders filled. A documented command the tool refuses (a bare
// "✅ VERIFIED") fails the test.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifierWrote } from './verifier-wrote.mjs'; // a verifier agent wrote this report (the hook's record)

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const TOOL = path.join(KIT, 'templates', 'claude', 'tools', 'registry.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cw doc commands '));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const mdFiles = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? mdFiles(path.join(d, e.name)) : e.name.endsWith('.md') ? [path.join(d, e.name)] : []));
const FILL = [[/<sha7>/g, 'abc1234'], [/<their reason>/g, 'user: ship it before the client call'], [/<one evidence line>/g, 'verifier PASS reports/T-1-verify-abc1234.md'],
  [/reports\/T-<n>-verify-abc1234\.md/g, 'reports/T-1-verify-abc1234.md'], [/<n>/g, '1'], [/…/g, 'x'], [/<[^>]+>/g, 'x']];
const fill = (t) => FILL.reduce((s, [re, v]) => s.replace(re, v), t);

function commands() {
  const out = [];
  for (const f of mdFiles(path.join(KIT, 'templates'))) {
    const text = fs.readFileSync(f, 'utf8'), rel = path.relative(KIT, f);
    for (const m of text.matchAll(/\bstatus T-<n> "([^"]*)"/g)) if (!/<marker>/.test(m[1])) out.push({ rel, kind: 'status', text: m[1] });
    for (const m of text.matchAll(/\bappend T-<n> --text "([^"]*)"/g)) out.push({ rel, kind: 'append', text: m[1] });
    for (const m of text.matchAll(/\bverdict T-<n> (<report>|<registryDir>\/reports\/T-<n>-verify-<sha7>\.md)/g)) out.push({ rel, kind: 'verdict', text: '.claude/reports/T-1-verify-abc1234.md' });
  }
  return out;
}

function fixture(i) {
  const root = path.join(TMP, `p${i}`);
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ project: 'x', registryDir: '.claude', siteDir: '.' }));
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), '# TASKS\nx\n**Last updated:** 2026-09-01\n> **ID counter — next free: `T-2`**\n\n## Open\n| ID | Task | Status |\n|---|---|---|\n| T-1 | a | 🔧 BUILT · sha abc1234 |\n');
  fs.mkdirSync(path.join(root, '.claude', 'reports'), { recursive: true }); // the verifier's report exists: ✅ VERIFIED checks it
  fs.writeFileSync(path.join(root, '.claude', 'reports', 'T-1-verify-abc1234.md'), '# verify T-1\nVERDICT: PASS · https://preview.example · abc1234 · 2026-09-01\n'); verifierWrote(root, path.join(root, '.claude', 'reports', 'T-1-verify-abc1234.md'));
  return root;
}

test('the kit documents status and append commands (the scan finds them)', () => {
  const c = commands();
  assert.ok(c.filter((x) => x.kind === 'status').length >= 5, JSON.stringify(c));
  assert.ok(c.some((x) => x.text.startsWith('✅ VERIFIED')), 'a VERIFIED closing step is documented');
  assert.ok(c.filter((x) => x.kind === 'verdict').length >= 2, 'the verdict command is documented (the verify-task skill, the registry rules)');
});

test('every documented status/append command is accepted by registry.mjs on a BUILT row', () => {
  commands().forEach((c, i) => {
    const root = fixture(i);
    const args = c.kind === 'status' ? ['status', 'T-1', fill(c.text)] : c.kind === 'verdict' ? ['verdict', 'T-1', c.text] : ['append', 'T-1', '--text', fill(c.text)];
    const r = spawnSync(process.execPath, [TOOL, ...args], { cwd: root, encoding: 'utf8', env: Object.assign({}, process.env, { CLOCKWORK_ROOT: '' }) });
    assert.equal(r.status, 0, `${c.rel}: ${c.kind} "${c.text}" → ${r.stdout.trim().split('\n').pop()}`);
  });
});

// ---------------------------------------------------------------- the same commands in a git project, by every writer
// In a git project the tool keeps a record per task: a builder takes the task with `start` from its worktree and sets
// 🔧 BUILT from there; every other documented status is the main session's. Each writer the kit has is run here: the
// agents' and skills' markdown, the build-slices prompt, the steps of AGENTS.md (which do not name `start`), and the
// two tools that mint rows with a status passed through from their source (intake.mjs, the onboarding workflow).
const GIT_ENV = (() => { const e = { ...process.env, CLOCKWORK_ROOT: '', GIT_AUTHOR_NAME: 'doc-test', GIT_AUTHOR_EMAIL: 'doc@example.invalid', GIT_COMMITTER_NAME: 'doc-test', GIT_COMMITTER_EMAIL: 'doc@example.invalid', GIT_CONFIG_NOSYSTEM: '1' }; for (const k of Object.keys(e)) if (/^(GIT_DIR|GIT_WORK_TREE|OVERNIGHT|CLAUDE_PROJECT_DIR)$/.test(k)) delete e[k]; return e; })();
const sh = (cwd, cmd, args) => { const r = spawnSync(cmd, args, { cwd, env: GIT_ENV, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stdout}${r.stderr}`); return r.stdout.trim(); };
const tool = (cwd, args, env = {}) => { const r = spawnSync(process.execPath, [TOOL, ...args], { cwd, encoding: 'utf8', env: { ...GIT_ENV, ...env } }); return { code: r.status, out: r.stdout, last: r.stdout.trim().split('\n').pop() }; };
let gits = 0;
// A git project with one open task and a builder's worktree that holds one commit of its own.
function gitFixture() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `g${++gits}-`))), root = path.join(dir, 'main'), wt = path.join(dir, 't1-builder');
  fs.mkdirSync(path.join(root, '.claude', 'reports'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ project: 'x', registryDir: '.claude', siteDir: '.' }));
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), '# TASKS\nx\n**Last updated:** 2026-09-01\n> **ID counter — next free: `T-2`**\n\n## Open\n| ID | Task | Status |\n|---|---|---|\n| T-1 | a | ⬜ OPEN |\n');
  fs.writeFileSync(path.join(root, '.gitignore'), '.claude/.state/\n');
  sh(root, 'git', ['init', '-q', '-b', 'main']); sh(root, 'git', ['add', '-A']); sh(root, 'git', ['commit', '-q', '-m', 'Start']);
  sh(root, 'git', ['worktree', 'add', '-q', '-b', 't1-builder', wt]);
  fs.writeFileSync(path.join(wt, 'page.txt'), 'done\n'); sh(wt, 'git', ['add', '--', 'page.txt']); sh(wt, 'git', ['commit', '-q', '-m', 'T-1: the page']);
  const sha7 = sh(wt, 'git', ['rev-parse', '--short=7', 'HEAD']);
  fs.writeFileSync(path.join(root, '.claude', 'reports', `T-1-verify-${sha7}.md`), `# verify T-1\nVERDICT: PASS · https://preview.example · ${sha7} · 2026-09-01\n`); verifierWrote(root, path.join(root, '.claude', 'reports', `T-1-verify-${sha7}.md`));
  return { root, wt, sha7, row: () => fs.readFileSync(path.join(root, '.claude', 'TASKS.md'), 'utf8').split('\n').find((l) => l.startsWith('| T-1 |')) };
}
const srcFiles = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? srcFiles(path.join(d, e.name)) : /\.(md|js|mjs)$/.test(e.name) && e.name !== 'registry.mjs' ? [path.join(d, e.name)] : []));

test('the kit tells builders to run start: the builder agent, the build-slices prompt and the overnight skill name it', () => {
  const named = srcFiles(path.join(KIT, 'templates')).filter((f) => /registry\.mjs start (T-<n>|\$\{s\.id\})|`start T-<n>`/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(KIT, f).split(path.sep).join('/'));
  for (const f of ['templates/claude/agents/builder.md', 'templates/claude/workflows/build-slices.js', 'templates/claude/skills/overnight/SKILL.md']) assert.ok(named.includes(f), `${f} names start (found in: ${named.join(', ')})`);
  const g = gitFixture();
  assert.match(tool(g.wt, ['start', 'T-1']).last, /^OK T-1 attempt 1 started \(t1-builder, branch t1-builder\)$/);
});

test('the kit tells builders the one check command, not three, and no longer tells them to type the result themselves', () => {
  const read = (f) => fs.readFileSync(path.join(KIT, f), 'utf8');
  for (const f of ['templates/claude/agents/builder.md', 'templates/claude/workflows/build-slices.js', 'templates/claude/skills/overnight/SKILL.md']) assert.match(read(f), /node \.claude\/tools\/isolate\.mjs check\b/, f);
  for (const f of ['templates/AGENTS.md', 'templates/solo/AGENTS.md']) assert.match(read(f), /isolate\.mjs check\b/, f);
  for (const f of srcFiles(path.join(KIT, 'templates'))) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /build ok · lint ok|Run build, lint and test\b/, f);
  assert.ok(Buffer.byteLength(read('templates/claude/skills/overnight/SKILL.md')) <= 10240 && Buffer.byteLength(read('templates/AGENTS.md')) < 7000 && Buffer.byteLength(read('templates/solo/AGENTS.md')) < 7000);
});

test('a healthy start is told where it is acted on: builders hand in a check that was red on their base and are asked for no run of their own on it, the night and build-slices never count that as green, the verifier judges it, and the config has a place for setup', () => {
  const read = (f) => fs.readFileSync(path.join(KIT, f), 'utf8');
  for (const f of ['templates/claude/agents/builder.md', 'templates/claude/workflows/build-slices.js']) {
    assert.doesNotMatch(read(f), /before your first change/, `${f}: a builder's own run on its base is no evidence`);
    assert.match(read(f), /already (red|failing) on your base[^.]*never green/, f);
    assert.doesNotMatch(read(f), /cannot be made green/, `${f}: a check that was red before the work is not the builder's to make green`);
  }
  assert.match(read('templates/claude/workflows/build-slices.js'), /red_before/);
  assert.match(read('templates/claude/skills/overnight/SKILL.md'), /red on the base[^.;]*never green/);
  assert.match(read('templates/claude/agents/verifier.md'), /already failing before this task[^.]*worse[^.]*BLOCK/);
  assert.equal(JSON.parse(read('templates/clockwork.json')).commands.setup, '');
  assert.ok(Buffer.byteLength(read('templates/claude/skills/overnight/SKILL.md')) <= 10240 && Buffer.byteLength(read('templates/claude/agents/builder.md')) <= 5120 && Buffer.byteLength(read('templates/claude/agents/verifier.md')) <= 6144);
});

test('in a git project every documented status/append command is accepted from the place the kit names: 🔧 BUILT from the builder\'s worktree after start, the rest from the main checkout', () => {
  const all = commands();
  assert.ok(all.some((c) => c.kind === 'status' && c.text.startsWith('🔧 BUILT')), 'a BUILT hand-in is documented');
  for (const c of all) {
    const g = gitFixture(), text = fill(c.text).replace(/abc1234/g, g.sha7);
    assert.equal(tool(g.wt, ['start', 'T-1']).code, 0);
    const built = c.kind === 'status' && c.text.startsWith('🔧 BUILT');
    if (!built) assert.equal(tool(g.wt, ['status', 'T-1', '🔧 BUILT']).code, 0);
    // ✅ by status is the close after the user's look: the skill runs `verdict … --look-owed` before it
    if (c.kind === 'status' && c.text.startsWith('✅')) assert.equal(tool(g.root, ['verdict', 'T-1', `.claude/reports/T-1-verify-${g.sha7}.md`, '--look-owed']).code, 0);
    const r = tool(built ? g.wt : g.root, c.kind === 'status' ? ['status', 'T-1', text] : c.kind === 'verdict' ? ['verdict', 'T-1', text] : ['append', 'T-1', '--text', text]);
    assert.equal(r.code, 0, `${c.rel}: ${c.kind} "${c.text}" → ${r.last}`);
  }
});

test('AGENTS.md and solo/AGENTS.md name start before the first commit and BUILT from the same place, under their byte limit; a session that skips start is told the command', () => {
  for (const f of ['templates/AGENTS.md', 'templates/solo/AGENTS.md']) {
    const text = fs.readFileSync(path.join(KIT, f), 'utf8'), step = (n) => text.split('\n').find((l) => l.startsWith(`${n}. `));
    assert.match(step(5), /`git switch -c t<n>-<slug>` \(mint first\), then `registry\.mjs start T-<n>`\.$/, f);
    assert.match(step(8), /^8\. Build\. Commit by explicit path/, `${f}: start (step 5) comes before the first commit (step 8)`);
    assert.match(step(9), /^9\. Set `🔧 BUILT` there\..* `verdict` sets `✅ VERIFIED`; on BLOCK, `start` again\.$/, `${f}: after a BLOCK the way back is start, not "back to 8"`);
    assert.ok(Buffer.byteLength(text) < 7000, `${f} is ${Buffer.byteLength(text)} bytes`);
  }
  for (const from of ['wt', 'root']) { // a builder in its worktree; a solo session working in the main checkout by day
    const g = gitFixture(), refused = tool(g[from], ['status', 'T-1', '🔧 BUILT']);
    assert.equal(refused.code, 1); assert.match(refused.out, /(^|\n)NEXT: registry\.mjs start T-1 .*\nERR T-1: no attempt is open/); assert.match(g.row(), /\| ⬜ OPEN \|$/);
    assert.equal(tool(g[from], ['start', 'T-1']).code, 0);
    assert.equal(tool(g[from], ['status', 'T-1', '🔧 BUILT']).code, 0); assert.match(g.row(), /\| 🔧 BUILT · checks: none set up \|$/);
  }
});

test('builders are told that a busy lock is not a refusal: exit 4 is run again, up to 3 times; only exit 1 or 3 stops them', () => {
  for (const f of ['templates/claude/agents/builder.md', 'templates/claude/workflows/build-slices.js']) {
    const text = fs.readFileSync(path.join(KIT, f), 'utf8');
    assert.match(text, /exits 4 \("busy": .*\)[^.]*: wait a few seconds and run it again, up to 3 times\. One that exits 1 or 3: stop and/, f);
    assert.match(text, /before your first commit/, f);
    assert.doesNotMatch(text, /answers `?ERR`?[:,]? ?stop|command answers ERR, stop/, `${f} no longer says to stop on any ERR`);
  }
  // exit 4 is what the tool answers when the lock is held
  const g = gitFixture(), lock = path.join(g.root, '.claude', '.state', 'locks', 'registry.lock');
  fs.mkdirSync(lock, { recursive: true }); fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, host: os.hostname(), token: 'held-by-the-test', cmd: 'test', since: new Date().toISOString() }));
  const busy = tool(g.wt, ['start', 'T-1'], { CLOCKWORK_LOCK_TIMEOUT_MS: '300' });
  assert.equal(busy.code, 4, busy.out); assert.match(busy.last, /^ERR registry lock busy/);
  fs.rmSync(lock, { recursive: true });
  assert.equal(tool(g.wt, ['start', 'T-1']).code, 0, 'the same command, run again');
});

test('intake.mjs and the onboarding workflow mint rows with a status from their source: no task status makes the mint drop a row it took before, and none lands as built', () => {
  assert.match(fs.readFileSync(path.join(KIT, 'templates', 'claude', 'skills', 'intake', 'intake.mjs'), 'utf8'), /run\(\['mint', it\.prefix, .*'--status', it\.status\]\)/);
  assert.match(fs.readFileSync(path.join(KIT, 'onboard', 'workflows', 'onboard.js'), 'utf8'), /mint <prefix> --file <file> --section "<section>" --title "<title>" --cells "<cells>" --status "<status>" --opened none/);
  const g = gitFixture(), minted = {};
  for (const status of ['⬜ OPEN', '🔎 VERIFYING', '🔧 BUILT sha abc1234', '🚀 LIVE-UNVERIFIED shipped on the user\'s say-so', '⏸ PARKED waits for the client', '✖ VOID dropped', '✅ VERIFIED abc1234']) {
    const r = tool(g.root, ['mint', 'T', '--title', 'from a source', '--status', status, '--opened', 'none']);
    minted[status.split(' ')[1]] = r.code === 0 ? fs.readFileSync(path.join(g.root, '.claude', 'TASKS.md'), 'utf8').split('\n').find((l) => l.startsWith(`| ${r.last.slice(3)} |`)).split(' | ').at(-1).split(' ').slice(0, 2).join(' ') : `refused (${r.code})`;
  }
  assert.deepEqual(minted, { OPEN: '⬜ OPEN', VERIFYING: '⬜ OPEN', BUILT: '⬜ OPEN', 'LIVE-UNVERIFIED': '⬜ OPEN', PARKED: '⏸ PARKED', VOID: '✖ VOID', VERIFIED: 'refused (1)' }, 'VERIFIED was refused before this rule too');
});

test('the night\'s stop-time writes: the main session may add a note and park a task, never hand in a builder\'s task', () => {
  const g = gitFixture(), night = { OVERNIGHT: '1' };
  assert.equal(tool(g.wt, ['start', 'T-1'], night).code, 0);
  assert.equal(tool(g.root, ['append', 'T-1', '--text', 'stop time: the builder was still working'], night).code, 0);
  const built = tool(g.root, ['status', 'T-1', '🔧 BUILT at the stop time'], night);
  assert.equal(built.code, 3, built.last); assert.match(built.last, /^ERR T-1 is held by attempt 1 \(t1-builder, branch t1-builder\): 🔧 BUILT is set from that worktree/);
  assert.match(built.out, /(^|\n)NEXT: from t1-builder: registry\.mjs status T-1 "🔧 BUILT"\n/, 'the refusal names the place to run it from');
  assert.equal(tool(g.root, ['status', 'T-1', '⏸ PARKED not finished at the stop time'], night).code, 0);
});
