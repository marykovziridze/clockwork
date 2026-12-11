import './home.mjs';
// Fix 19 (cross-check F-8, F-9, F-6, F-7, F-11, F-23): onboarding's proof and recovery. compare accepts a line the
// plan names only when a copy holds it (tested in onboard.test.mjs and onboard-skill.test.mjs); apply re-runs compare
// itself and needs the plan file even with --yes; a failed step still leaves a result file; a run can be come back to
// with --staging; the allow rules for a run are printed so a default-permission session is not prompted per action.
// Offline, in temp folders, with stub agents.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const OB = path.join(KIT, 'onboard', 'onboard.mjs');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw onboard recovery ')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const read = (p) => fs.readFileSync(p, 'utf8');
// `claude agents --json` stub: no live session in the project.
const STUB = path.join(TMP, 'claude stub.mjs');
fs.writeFileSync(STUB, '#!/usr/bin/env node\nprocess.stdout.write("[]");\n'); fs.chmodSync(STUB, 0o755);
const ENV = { ...process.env, CLOCKWORK_ONBOARD_HOME: path.join(TMP, 'home'), CLOCKWORK_CLAUDE_BIN: STUB, CLOCKWORK_SYNCED_ROOTS: '' };
const run = (args) => { const r = spawnSync(process.execPath, [OB, ...args], { encoding: 'utf8', env: ENV }); const out = r.stdout + r.stderr; return { code: r.status, out, last: out.trim().split('\n').pop() }; };
const put = (root, files) => { for (const [rel, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); } return root; };
const tree = (root) => { const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(`${path.relative(root, p)}:${crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')}`); } }; walk(root); return out.sort().join('\n'); };
let n = 0;
function staged() {
  const p = put(path.join(TMP, `proj ${++n}`), { 'CLAUDE.md': '# Rules\n- Never deploy on Fridays.\n', 'docs/notes.md': 'line one\nThe launch is on 1 December.\nline three\n' });
  const to = path.join(TMP, `staging ${n}`);
  assert.equal(run(['stage', '--yes', p, '--to', to]).code, 0);
  return { p, to };
}

test('Fix 19 (F-9): apply re-runs compare and refuses on LOST, --yes included, writing nothing', () => {
  const { p, to } = staged();
  assert.equal(run(['census', to, '--out', path.join(to, '.clockwork-onboard', 'census-before.json')]).code, 0);
  put(to, { 'docs/notes.md': 'line one\nline three\n', 'AGENTS.md': '# Rules\n- Never deploy on Fridays.\n' });
  // the plan names the dropped line, but no copy holds it (F-8): still LOST
  put(to, { 'ONBOARDING-PLAN.md': '---\napproved: true\n---\n# Plan\n## Archived verbatim\n- `docs/notes.md:2` → .claude/reports/onboarding-2026-11-17/originals/docs/notes.md\n' });
  const snap = tree(p);
  const r = run(['apply', to, p, '--yes']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.last, /^ERR compare finds 1 item\(s\) LOST \(docs\/notes\.md:2\).*Nothing written\./);
  assert.equal(tree(p), snap);
  // with the verbatim copy the plan names, the same apply goes through
  put(to, { '.claude/reports/onboarding-2026-11-17/originals/docs/notes.md': 'line one\nThe launch is on 1 December.\nline three\n' });
  const ok = run(['apply', to, p, '--yes']);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /compare re-run before writing: nothing lost/);
});

test('Fix 19 (F-9, F-23): apply needs the plan file and the before-census, even with --yes', () => {
  const { p, to } = staged();
  const snap = tree(p);
  let r = run(['apply', to, p, '--yes']);
  assert.equal(r.code, 1); assert.match(r.last, /^ERR no ONBOARDING-PLAN\.md in the staging folder; apply needs the plan the user read, --yes included/);
  put(to, { 'ONBOARDING-PLAN.md': '---\napproved: false\n---\n# Plan\n' });
  r = run(['apply', to, p, '--yes']);
  assert.equal(r.code, 1); assert.match(r.last, /^ERR \.clockwork-onboard\/census-before\.json is missing or not a census/);
  assert.equal(tree(p), snap);
});

// ── the workflow: a failed step still leaves a result ────────────────────────
const WF = read(path.join(KIT, 'onboard', 'workflows', 'onboard.js'));
function schemaDefault(s) {
  if (!s) return null; if (s.enum) return s.enum[0];
  switch (s.type) { case 'object': return Object.fromEntries(Object.entries(s.properties || {}).map(([k, v]) => [k, schemaDefault(v)])); case 'array': return []; case 'string': return ''; case 'integer': case 'number': return 0; case 'boolean': return false; default: return null; }
}
async function simulate(throwAt) {
  const calls = [], logs = [];
  const agent = async (prompt, opts = {}) => {
    calls.push({ prompt, ...opts });
    if (opts.label === throwAt) throw new Error('agent stalled on all 6 attempts');
    if (opts.label === 'inventory') return { sources: [{ path: 'PM/n.md', bytes: 100, lens: 'comms', reader: 'text', textPath: 'PM/n.md', units: [{ label: '1', from: 1, to: 10 }], registeredInV1DocMap: false, sweep: true, why: '' }], notRead: [], notChecked: [] };
    if (opts.label === 'map') return { ...schemaDefault(opts.schema), registryDir: '.claude', stack: 'other', install: { adopt: false, allowSynced: false }, condense: [{ id: 'instr', kind: 'instructions', sources: ['CLAUDE.md'], targets: ['AGENTS.md'], brief: '' }], sweepSources: ['PM/n.md'] };
    if (opts.label === 'install+migrate') return { ...schemaDefault(opts.schema), installLast: 'OK', migrateLast: 'OK' };
    return schemaDefault(opts.schema);
  };
  const parallel = async (th) => Promise.all(th.map(async (t) => { try { return await t(); } catch { return null; } }));
  const pipeline = async (items, ...st) => Promise.all(items.map(async (it, i) => { let p = it; try { for (const s of st) p = await s(p, it, i); return p; } catch { return null; } }));
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const fn = new AsyncFunction('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', WF.replace(/^export const meta =/m, 'const meta ='));
  await fn(agent, parallel, pipeline, () => {}, (m) => logs.push(m), { kit: '/kit', project: '/p/proj', staging: '/s/stage', date: '2026-11-17', case: 'B', discoverJson: '/s/d.json', censusBefore: '/s/c.json', maxAgents: 100 });
  return { calls, logs };
}

test('Fix 19 (F-6): a step that fails (an agent awaited directly) still ends with the report agent writing workflow-result.json', async () => {
  for (const at of ['map', 'install+migrate', 'check']) {
    const { calls, logs } = await simulate(at);
    const report = calls.find((c) => c.label === 'report');
    assert.ok(report, `${at}: the report agent ran`);
    assert.match(report.prompt, /Write the DATA below, verbatim as JSON, to ".*workflow-result\.json"/);
    const data = JSON.parse(report.prompt.slice(report.prompt.indexOf('DATA: ') + 6));
    assert.equal(data.status, 'stopped', at);
    assert.match(data.why, /agent stalled on all 6 attempts/);
    assert.ok(logs.some((l) => /a step failed and ended the run/.test(l)));
  }
  const { calls } = await simulate('check');
  assert.equal(JSON.parse(calls.find((c) => c.label === 'report').prompt.split('DATA: ')[1]).stoppedAt, 'Check');
});

test('Fix 19 (F-6): condense archives from the before-copy and never overwrites an archive copy, so a relaunch cannot archive a condensed file', async () => {
  const { calls } = await simulate(null);
  const c = calls.find((x) => x.label === 'condense-instr');
  assert.match(c.prompt, /FROM THE BEFORE-COPY "\/s\/stage\/\.clockwork-onboard\/pristine\/<its path>"/);
  assert.match(c.prompt, /An archive copy that already exists is never overwritten/);
});

// ── coming back, and the allow rules ─────────────────────────────────────────
test('Fix 19 (F-7): the skill takes --staging to come back to a run, says how, and has a step for a missing result file', () => {
  for (const f of [path.join(KIT, 'onboard', 'SKILL.md'), path.join(KIT, 'skills', 'onboard', 'SKILL.md')]) {
    const s = read(f);
    assert.match(s, /^argument-hint: ".*\[--staging <folder>\]"$/m);
    assert.match(s, /`--staging <folder>` \(coming back\): after step 0, if `<folder>\/\.clockwork-onboard\/workflow-result\.json` exists, `<staging>` = that folder; go to step 6/);
    assert.match(s, /No result file: the run ended early/);
    assert.match(s, /claude --resume`, or `\/clockwork-(sessions:)?onboard <project> --staging <staging>`/);
    assert.match(s, /onboard\.mjs" allow "<staging>"/);
  }
});

test('Fix 19 (F-11): onboard.mjs allow prints rules that allow edits in staging and the kit\'s own steps, never apply or the real project', () => {
  const { p, to } = staged();
  const r = run(['allow', to, '--json']);
  assert.equal(r.code, 0, r.out);
  const j = JSON.parse(r.out.slice(0, r.out.lastIndexOf('\nOK')));
  const rules = j.rules.map((x) => x.rule);
  assert.ok(rules.includes(`Edit(/${to}/**)`), 'an absolute Edit rule (//path) for staging only');
  assert.ok(rules.every((x) => !x.includes(p) || x.includes(to)), 'no rule names the real project');
  assert.ok(!rules.some((x) => / (apply|stage|clean|rebase) \*\)$/.test(x)), 'apply, stage, clean and rebase are never allowed');
  assert.ok(rules.includes(`Bash(node "${OB}" census "${to}" --out "${path.join(to, '.clockwork-onboard', 'census-after.json')}")`), 'verify-g3 N5: census only to the after-count file');
  assert.ok(!rules.some((x) => / census \*\)$/.test(x)) && rules.some((x) => /registry\.mjs" --root "[^"]+" \*\)$/.test(x)), 'Fix 22: registry rows through --root, no env -u prefix');
  for (const x of rules) assert.match(x, /^(Edit|Bash)\(.+\)$/);
  assert.match(r.last, /Add them with \/permissions \(Allow, user settings/);
  assert.equal(run(['allow', p]).code, 1, 'a folder that is not a staging copy is refused');
});

test('verify-g3 N4: the before-count is written once, and apply refuses a baseline taken again after staging changed', () => {
  const { p, to } = staged();
  const cb = path.join(to, '.clockwork-onboard', 'census-before.json');
  assert.equal(run(['census', to, '--out', cb]).code, 0);
  put(to, { 'docs/notes.md': 'line one\nline three\n', 'ONBOARDING-PLAN.md': '---\napproved: true\n---\n# Plan\n' });
  const again = run(['census', to, '--out', cb]);
  assert.equal(again.code, 1); assert.match(again.last, /exists: the before-count is taken once/);
  // a baseline rewritten by other means (not the CLI) no longer matches the before-copy
  const tmpOut = path.join(to, '.clockwork-onboard', 'now.json');
  assert.equal(run(['census', to, '--out', tmpOut]).code, 0);
  fs.copyFileSync(tmpOut, cb);
  const snap = tree(p);
  const r = run(['apply', to, p, '--yes']);
  assert.equal(r.code, 1); assert.match(r.last, /does not match the before-copy .*the baseline was taken again after staging changed/);
  assert.equal(tree(p), snap, 'the project keeps its line');
});

test('verify-g3 N5: census --out never writes outside the staging copy\'s .clockwork-onboard/ or over a file that is not a census', () => {
  const { p, to } = staged();
  const before = read(path.join(p, 'CLAUDE.md'));
  const r = run(['census', to, '--out', path.join(p, 'CLAUDE.md')]);
  assert.equal(r.code, 1); assert.match(r.last, /--out for a staging copy must be inside/);
  assert.equal(read(path.join(p, 'CLAUDE.md')), before);
  const inside = path.join(to, '.clockwork-onboard', 'notes.json'); fs.writeFileSync(inside, 'not a census');
  assert.equal(run(['census', to, '--out', inside]).code, 1, 'an existing non-census file is not overwritten');
  assert.equal(run(['census', to, '--out', path.join(to, '.clockwork-onboard', 'census-after.json')]).code, 0);
});
