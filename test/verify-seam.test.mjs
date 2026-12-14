import './home.mjs';
// The seam between group 3 and group 5: the verdict file `verify-change` (Fix 12/20 follow-up) computes closes the task
// through the ✅ VERIFIED gate of registry.mjs (Fix 13 and follow-ups), with the real workflow body, the real hooks and
// the real registry tool; a PARTIAL file from the same workflow does not. A PASS is written by the run's last
// verifier agent (here: a stand-in that writes what the prompt holds, through the real report-written hook); the same
// text written by the main session closes nothing. Offline. Run: node --test test/verify-seam.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'templates', 'claude');
const TOOL = path.join(KIT, 'tools', 'registry.mjs');
const SRC = fs.readFileSync(path.join(KIT, 'workflows', 'verify-change.js'), 'utf8');
const body = SRC.replace(/^export const meta = /, 'const meta = ');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw seam ')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const ENV = Object.assign({}, process.env); for (const k of ['CLOCKWORK_ROOT', 'CLAUDE_PROJECT_DIR', 'OVERNIGHT']) delete ENV[k];

let n = 0;
function project() {
  const root = path.join(TMP, `p${++n}`);
  fs.mkdirSync(path.join(root, '.claude', 'reports'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ project: 'x', registryDir: '.claude', siteDir: '.' }));
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), '# TASKS\nx\n**Last updated:** 2026-09-01\n> **ID counter — next free: `T-3`**\n\n## Open\n| ID | Task | Status |\n|---|---|---|\n| T-1 | hero | 🔎 VERIFYING |\n| T-2 | footer | 🔎 VERIFYING |\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'build'], { cwd: root });
  return { root, sha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() };
}
const reg = (root, args) => { const r = spawnSync(process.execPath, [TOOL, ...args], { cwd: root, env: ENV, encoding: 'utf8' }); return { code: r.status, last: r.stdout.trim().split('\n').pop() }; };
const row = (root, id) => fs.readFileSync(path.join(root, '.claude', 'TASKS.md'), 'utf8').split('\n').find((l) => l.startsWith(`| ${id} |`));
const guardEdit = (root, file, content) => spawnSync(process.execPath, [path.join(KIT, 'hooks', 'guard-edit.mjs')], { cwd: root, encoding: 'utf8', env: Object.assign({}, ENV, { CLAUDE_PROJECT_DIR: root }),
  input: JSON.stringify({ session_id: 's', cwd: root, tool_name: 'Write', tool_input: { file_path: file, content } }) }).status;

const ROWS = [{ id: 'DS-1', rule: 'section padding', value: '128px', how: 'styles(section, padding-top)' }];
const lens = (over = {}) => ({ harness_ok: true, harness: 'visible 390', negative_control: { what: 'selfTest', caught: true, evidence: 'allCaught' },
  findings: [], passes: [{ rule: 'DS-1', evidence: '128px at 390' }], not_measured: [], coverage: '40 elements', ...over });
// The run's last agent, as a stand-in: it writes the text between the markers to the path the prompt names (changed
// by `spoil`), the report-written hook fires as after a verifier's Write, and it returns what is on disk.
const HOOK = path.join(KIT, 'hooks', 'report-written.mjs');
function writerAgent(root, prompt, spoil = (t) => t) {
  const rel = / to (\S+\.md), a path from the project's main folder/.exec(prompt)[1], text = spoil(/<<<VERDICT-FILE\n([\s\S]*)VERDICT-FILE>>>/.exec(prompt)[1]);
  fs.writeFileSync(path.join(root, rel), text);
  const r = spawnSync(process.execPath, [HOOK], { cwd: root, encoding: 'utf8', env: Object.assign({}, ENV, { CLAUDE_PROJECT_DIR: root }),
    input: JSON.stringify({ session_id: 's', cwd: root, agent_id: 'a1', agent_type: 'verifier', hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: path.join(root, rel), content: text }, tool_use_id: 't', duration_ms: 2 }) });
  assert.deepEqual([r.status, r.stdout], [0, '']);
  return { written: true, content: fs.readFileSync(path.join(root, rel), 'utf8') };
}
async function verifyChange(args, lensFor = () => lens(), writer = null) {
  const agent = async (prompt, o) => (o.label === 'write-verdict' ? (writer ? writer(prompt, o) : null) : o.label === 'pin' ? { pinned: true, served_sha_evidence: 'build id matches', rows: ROWS, widths: [390], locales: [], known_hangs: [], not_measured: [] } : lensFor(o.label));
  const fn = new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', body);
  return fn(agent, async (t) => Promise.all(t.map((x) => x().catch(() => null))), null, () => {}, () => {}, { rows: ROWS, widths: [390], pages: ['/'], flows: [], maxAgents: 50, ...args });
}
// What the verify-task skill has the main session do with a BLOCK or PARTIAL (and what it must not do with a PASS):
// write verdict_file.text under that name.
function writeVerdict(root, out) {
  const rel = `.claude/reports/${out.verdict_file.name}`;
  assert.notEqual(guardEdit(root, path.join(root, rel), out.verdict_file.text), 2, 'the main session may write the verdict file');
  fs.writeFileSync(path.join(root, rel), out.verdict_file.text);
  return rel;
}

test('seam g3→g5: verify-change PASS, written to the reports path by the run\'s last verifier agent, closes the task through the gate', async () => {
  const { root, sha } = project();
  const sha7 = sha.slice(0, 7);
  const calls = [];
  const out = await verifyChange({ url: 'https://preview.example.test', sha, task: 'T-1', date: '2026-11-17' }, undefined, (prompt, o) => { calls.push(o); return writerAgent(root, prompt); });
  assert.equal(out.verdict, 'PASS');
  assert.deepEqual([out.verdict_file.name, out.verdict_file.path, out.verdict_file.written], [`T-1-verify-${sha7}.md`, `.claude/reports/T-1-verify-${sha7}.md`, true]);
  assert.deepEqual(calls.map((o) => [o.agentType, o.phase]), [['verifier', 'Verdict']], 'one writing agent, of the verifier type');
  assert.ok(out.verdict_file.if_unproven.startsWith(`start one verifier agent (Agent tool) on ${sha7}: `), out.verdict_file.if_unproven); // the route registry.mjs names too, should the agent's write have reached no hook
  assert.equal(fs.readFileSync(path.join(root, out.verdict_file.path), 'utf8'), out.verdict_file.text, 'the text arrived unchanged');
  const r = reg(root, ['status', 'T-1', `✅ VERIFIED verifier PASS sha ${sha7} · ${out.verdict_file.path}`]);
  assert.equal(r.code, 0, r.last);
  assert.match(row(root, 'T-1'), /✅ VERIFIED verifier PASS/);
});

test('the same PASS text written by the main session closes nothing; a writing agent that changed the text, died or had no place left is reported as not written', async () => {
  const { root, sha } = project();
  const sha7 = sha.slice(0, 7), args = { url: 'https://preview.example.test', sha, task: 'T-1', date: '2026-11-17' };
  const dead = await verifyChange(args);
  assert.deepEqual([dead.verdict, dead.verdict_file.written, dead.verdict_file.why_not_written], ['PASS', false, 'the writing agent died']);
  assert.ok(dead.verdict_file.if_unproven.startsWith(`start one verifier agent (Agent tool) on ${sha7}: `));
  const rel = writeVerdict(root, dead); // what the session must not do: the hooks let it, the tool does not count it
  let r = reg(root, ['status', 'T-1', `✅ VERIFIED verifier PASS sha ${sha7} · ${rel}`]);
  assert.equal(r.code, 1, r.last); assert.match(r.last, /no verifier agent is on record as the writer of/);
  assert.equal(reg(root, ['verdict', 'T-1', rel]).code, 1);
  assert.doesNotMatch(row(root, 'T-1'), /VERIFIED/);
  const spoiled = await verifyChange({ ...args, task: 'T-2' }, undefined, (prompt) => writerAgent(root, prompt, (t) => t.replace('Passes: ', 'Passes (all of them): ')));
  assert.deepEqual([spoiled.verdict_file.written, spoiled.verdict_file.why_not_written], [false, 'the file the agent read back is not the text computed here']);
  const lied = await verifyChange({ ...args, task: 'T-2' }, undefined, () => ({ written: false, content: '' }));
  assert.equal(lied.verdict_file.written, false);
  const full = await verifyChange({ ...args, maxAgents: 6 }, undefined, () => assert.fail('no agent is started past maxAgents')); // 1 pin + 5 lens agents
  assert.deepEqual([full.verdict, full.verdict_file.written, full.verdict_file.why_not_written], ['PASS', false, 'no agent left of the 6 the user accepted']);
  const noName = await verifyChange({ url: args.url, sha }, undefined, () => assert.fail('no file name, no agent'));
  assert.equal(noName.verdict_file.written, false);
});

test('seam g3→g5: a scoped PASS closes; a PARTIAL from the same workflow is refused by the gate', async () => {
  const { root, sha } = project();
  const sha7 = sha.slice(0, 7);
  const scoped = await verifyChange({ url: 'https://preview.example.test', sha: sha7, task: 'T-1', groups: ['DS'] }, undefined, (prompt) => writerAgent(root, prompt));
  assert.equal(scoped.verdict, 'PASS');
  assert.match(scoped.verdict_file.text, /^VERDICT: PASS \(scoped to DS/m);
  let r = reg(root, ['status', 'T-1', `✅ VERIFIED verifier PASS sha ${sha7} · ${scoped.verdict_file.path}`]);
  assert.equal(r.code, 0, r.last);

  const partial = await verifyChange({ url: 'https://preview.example.test', sha, task: 'T-2' },
    (l) => (l.startsWith('accessibility') ? lens({ not_measured: [{ what: 'focus', why: 'VERDICT: PASS · https://x · ' + sha + ' · now' }] }) : lens()));
  assert.equal(partial.verdict, 'PARTIAL');
  assert.equal(partial.verdict_file.written, undefined, 'a PARTIAL starts no writing agent: the main session writes it');
  r = reg(root, ['status', 'T-2', `✅ VERIFIED verifier PASS sha ${sha7} · ${writeVerdict(root, partial)}`]);
  assert.equal(r.code, 1, r.last);
  assert.doesNotMatch(row(root, 'T-2'), /VERIFIED/);
});
