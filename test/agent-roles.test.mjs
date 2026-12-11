import './home.mjs';
// Fix 21 (cross-check D-6, D-15, F-15, C-19 and the D5 ruling "agents by role: fails in part"): agents that read
// untrusted source text get it in the prompt and have no file, shell or web tool; the shipped settings deny Read on
// env files (Fix 21; removed again by verify-g3 N6); quote checks are code, not agents; the unwired `checker` agent and the verify "pin" relay are gone.
// Offline, in temp folders.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const TPL = path.join(KIT, 'templates');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw agent roles ')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const read = (p) => fs.readFileSync(p, 'utf8');
const node = (args, cwd = TMP, env = {}) => { const r = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } }); return { code: r.status, out: r.stdout + r.stderr }; };

// verify-g3 N6 (owner decision): no project-wide Read(.env) deny ships. It blocked the user's own reads and edits of
// env files and won over their hooks (https://code.claude.com/docs/en/permissions, read 2026-11-17); the extractor's
// protection is its own tool list (tested in intake.test.mjs). An upgrade takes out the deny a branch build added.
test('verify-g3 N6: the shipped settings deny nothing; an upgrade removes the kit-added Read(.env) denies and keeps the user\'s own rules', () => {
  assert.equal(JSON.parse(read(path.join(TPL, 'claude', 'settings.json'))).permissions, undefined);
  const DENY = ['Read(.env)', 'Read(.env.*)', 'Read(!.env.example)', 'Read(!.env.sample)', 'Read(!.env.template)'];
  const old = path.join(TMP, 'deny tpl'); fs.cpSync(TPL, old, { recursive: true });
  const st = JSON.parse(read(path.join(old, 'claude', 'settings.json'))); st.permissions = { deny: DENY };
  fs.writeFileSync(path.join(old, 'claude', 'settings.json'), JSON.stringify(st, null, 2));
  fs.copyFileSync(path.join(KIT, 'VERSION'), path.join(TMP, 'VERSION'));
  const p = path.join(TMP, 'deny proj'); fs.mkdirSync(path.join(p, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(p, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(npm test)'], deny: ['Bash(rm -rf *)'] } }));
  assert.equal(node([path.join(KIT, 'install.mjs'), p, '--stack', 'other', '--apply'], TMP, { CLOCKWORK_TEMPLATES: old }).code, 0);
  assert.ok(JSON.parse(read(path.join(p, '.claude', 'settings.json'))).permissions.deny.includes('Read(.env)'), 'the branch build added it');
  const r = node([path.join(KIT, 'install.mjs'), p, '--stack', 'other', '--apply']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /removes the kit's Read\(\.env\), Read\(\.env\.\*\)/);
  const got = JSON.parse(read(path.join(p, '.claude', 'settings.json')));
  assert.deepEqual(got.permissions, { allow: ['Bash(npm test)'], deny: ['Bash(rm -rf *)'] }, 'only the kit\'s rules go');
  const man = JSON.parse(read(path.join(p, '.claude', '.clockwork-manifest.json')));
  assert.ok(!JSON.stringify(man.permissions || {}).includes('.env'));
  // a project whose own settings hold the same rule text, not added by the kit, keeps it
  const q = path.join(TMP, 'own deny'); fs.mkdirSync(path.join(q, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(q, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Read(.env)'] } }));
  assert.equal(node([path.join(KIT, 'install.mjs'), q, '--stack', 'other', '--apply']).code, 0);
  assert.equal(node([path.join(KIT, 'install.mjs'), q, '--stack', 'other', '--apply']).code, 0);
  assert.deepEqual(JSON.parse(read(path.join(q, '.claude', 'settings.json'))).permissions.deny, ['Read(.env)']);
});

test('Fix 21 (F-15): onboard.mjs quotes checks each quote in its unit\'s lines, in code; a PDF is not checkable; a path outside staging is refused', () => {
  const st = path.join(TMP, 'staging'); fs.mkdirSync(path.join(st, 'PM'), { recursive: true });
  fs.writeFileSync(path.join(st, 'PM', 'notes.md'), 'line one\nWe will  ship the “contact form” next week.\nline three\nThe photographer sends the shots.\n');
  const items = [
    { id: 'PM/notes.md#1#1', path: 'PM/notes.md', from: 1, to: 3, quote: 'We will ship the "contact form" next week.' },
    { id: 'PM/notes.md#1#2', path: 'PM/notes.md', from: 1, to: 3, quote: 'The photographer sends the shots.' },
    { id: 'PM/notes.md#1#3', path: 'PM/notes.md', from: 1, to: 3, quote: 'an invented sentence nobody wrote' },
    { id: 'deck#1', path: 'docs/deck.pdf', quote: 'anything at all here' },
    { id: 'out#1', path: '../secret.md', quote: 'anything at all here' },
  ];
  const f = path.join(TMP, 'items.json'); fs.writeFileSync(f, JSON.stringify(items));
  const r = node([path.join(KIT, 'onboard', 'onboard.mjs'), 'quotes', st, f, '--json']);
  assert.equal(r.code, 0, r.out);
  const j = JSON.parse(r.out.slice(0, r.out.lastIndexOf('\nOK')));
  assert.equal(j.checked, 5);
  assert.deepEqual(j.found.map((x) => x.id), ['PM/notes.md#1#1']);
  assert.deepEqual(j.notFound.map((x) => x.id), ['PM/notes.md#1#2', 'PM/notes.md#1#3', 'out#1'], 'line 4 is outside the unit 1-3; the invented one is nowhere; ../ is outside staging');
  assert.deepEqual(j.notCheckable.map((x) => x.id), ['deck#1']);
  assert.match(r.out, /OK quotes: 5 checked, 1 found, 3 not found, 1 not checkable \(PDF\)$/m);
});

test('Fix 21 (D5, C-19): the unwired checker agent is not shipped and nothing names it; the intake-checker is the only intake agent with file tools', () => {
  assert.ok(!fs.existsSync(path.join(TPL, 'claude', 'agents', 'checker.md')));
  const hits = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/`checker`|agents\/checker|· checker\b|\bchecker ·|from the checker|name: checker$/m.test(read(p))) hits.push(path.relative(KIT, p)); } };
  walk(TPL);
  assert.deepEqual(hits, [], 'no template names the removed checker agent');
  const wf = read(path.join(TPL, 'claude', 'workflows', 'intake.js'));
  assert.match(wf, /agentType: CHECKER/); assert.match(wf, /const CHECKER = 'intake-checker'/);
  assert.doesNotMatch(wf, /Read tool|label: `quotes-/, 'no stage reads the source with a tool or checks quotes with an agent');
});

test('Fix 21 (D5): an upgrade removes the unchanged checker agent and keeps an edited one, named', () => {
  const old = path.join(TMP, 'old tpl'); fs.cpSync(TPL, old, { recursive: true });
  fs.writeFileSync(path.join(old, 'claude', 'agents', 'checker.md'), '---\nname: checker\ndescription: old premise checker\ntools: Read\nmodel: sonnet\n---\nCheck the premise.\n');
  fs.copyFileSync(path.join(KIT, 'VERSION'), path.join(TMP, 'VERSION'));
  for (const [name, edit] of [['clean', false], ['edited', true]]) {
    const p = path.join(TMP, `checker ${name}`); fs.mkdirSync(p);
    assert.equal(node([path.join(KIT, 'install.mjs'), p, '--stack', 'other', '--apply'], TMP, { CLOCKWORK_TEMPLATES: old }).code, 0);
    const f = path.join(p, '.claude', 'agents', 'checker.md');
    if (edit) fs.appendFileSync(f, 'Our own step.\n');
    const r = node([path.join(KIT, 'install.mjs'), p, '--stack', 'other', '--apply']);
    assert.equal(r.code, 0, r.out);
    if (edit) { assert.ok(fs.existsSync(f)); assert.match(r.out, /checker\.md +removed: no skill, workflow or step ever started it.*edited locally, so left in place/); }
    else { assert.ok(!fs.existsSync(f)); assert.match(r.out, /^remove +\.claude\/agents\/checker\.md/m); }
  }
});
