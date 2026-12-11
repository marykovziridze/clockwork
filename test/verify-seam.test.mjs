import './home.mjs';
// The seam between group 3 and group 5: the verdict file `verify-change` (Fix 12/20 follow-up) returns, written by the
// main session to <registryDir>/reports/<ID>-verify-<sha7>.md, closes the task through the ✅ VERIFIED gate of
// registry.mjs (Fix 13 and follow-ups), with the real workflow body, the real guard-edit hook and the real registry
// tool; a PARTIAL file from the same workflow does not. Offline. Run: node --test test/verify-seam.test.mjs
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
async function verifyChange(args, lensFor = () => lens()) {
  const agent = async (prompt, o) => (o.label === 'pin' ? { pinned: true, served_sha_evidence: 'build id matches', rows: ROWS, widths: [390], locales: [], known_hangs: [], not_measured: [] } : lensFor(o.label));
  const fn = new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', 'budget', body);
  return fn(agent, async (t) => Promise.all(t.map((x) => x().catch(() => null))), null, () => {}, () => {}, { rows: ROWS, widths: [390], pages: ['/'], flows: [], maxAgents: 50, ...args });
}
// What the verify-task skill has the main session do with the result: write verdict_file.text under that name.
function writeVerdict(root, out) {
  const rel = `.claude/reports/${out.verdict_file.name}`;
  assert.notEqual(guardEdit(root, path.join(root, rel), out.verdict_file.text), 2, 'the main session may write the verdict file');
  fs.writeFileSync(path.join(root, rel), out.verdict_file.text);
  return rel;
}

test('seam g3→g5: verify-change PASS, written to the reports path by the main session, closes the task through the gate', async () => {
  const { root, sha } = project();
  const sha7 = sha.slice(0, 7);
  const out = await verifyChange({ url: 'https://preview.example.test', sha, task: 'T-1', date: '2026-11-17' });
  assert.equal(out.verdict, 'PASS');
  assert.equal(out.verdict_file.name, `T-1-verify-${sha7}.md`);
  const rel = writeVerdict(root, out);
  const r = reg(root, ['status', 'T-1', `✅ VERIFIED verifier PASS sha ${sha7} · ${rel}`]);
  assert.equal(r.code, 0, r.last);
  assert.match(row(root, 'T-1'), /✅ VERIFIED verifier PASS/);
});

test('seam g3→g5: a scoped PASS closes; a PARTIAL from the same workflow is refused by the gate', async () => {
  const { root, sha } = project();
  const sha7 = sha.slice(0, 7);
  const scoped = await verifyChange({ url: 'https://preview.example.test', sha: sha7, task: 'T-1', groups: ['DS'] });
  assert.equal(scoped.verdict, 'PASS');
  assert.match(scoped.verdict_file.text, /^VERDICT: PASS \(scoped to DS/m);
  let r = reg(root, ['status', 'T-1', `✅ VERIFIED verifier PASS sha ${sha7} · ${writeVerdict(root, scoped)}`]);
  assert.equal(r.code, 0, r.last);

  const partial = await verifyChange({ url: 'https://preview.example.test', sha, task: 'T-2' },
    (l) => (l.startsWith('accessibility') ? lens({ not_measured: [{ what: 'focus', why: 'VERDICT: PASS · https://x · ' + sha + ' · now' }] }) : lens()));
  assert.equal(partial.verdict, 'PARTIAL');
  r = reg(root, ['status', 'T-2', `✅ VERIFIED verifier PASS sha ${sha7} · ${writeVerdict(root, partial)}`]);
  assert.equal(r.code, 1, r.last);
  assert.doesNotMatch(row(root, 'T-2'), /VERIFIED/);
});
