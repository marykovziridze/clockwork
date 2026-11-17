// Fix 21 (cross-check D-6, D-15, F-15, C-19 and the D5 ruling "agents by role: fails in part"): agents that read
// untrusted source text get it in the prompt and have no file, shell or web tool; the shipped settings deny Read on
// env files; quote checks are code, not agents; the unwired `checker` agent and the verify "pin" relay are gone.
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

// https://code.claude.com/docs/en/permissions "Read and Edit" (read 2026-11-17): gitignore patterns; a bare file name
// matches at any depth under the project, and a "!" pattern carves files out of the deny rules listed before it.
test('Fix 21: the shipped settings deny Read on .env files (examples and templates carved out), and an install merges the rules into existing settings', () => {
  const s = JSON.parse(read(path.join(TPL, 'claude', 'settings.json')));
  assert.deepEqual(s.permissions.deny.slice(0, 2), ['Read(.env)', 'Read(.env.*)']);
  for (const x of ['Read(!.env.example)', 'Read(!.env.sample)', 'Read(!.env.template)']) assert.ok(s.permissions.deny.indexOf(x) > 1, `${x} comes after the rules it carves from`);
  const p = path.join(TMP, 'merge'); fs.mkdirSync(path.join(p, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(p, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(npm test)'] }, model: 'opus' }));
  const r = node([path.join(KIT, 'install.mjs'), p, '--stack', 'other', '--apply']);
  assert.equal(r.code, 0, r.out);
  const got = JSON.parse(read(path.join(p, '.claude', 'settings.json')));
  assert.deepEqual(got.permissions.allow, ['Bash(npm test)'], 'the user\'s own rules stay');
  for (const x of s.permissions.deny) assert.ok(got.permissions.deny.includes(x), x);
  const man = JSON.parse(read(path.join(p, '.claude', '.clockwork-manifest.json')));
  assert.ok(man.permissions['.claude/settings.json'].deny.includes('Read(.env)'), '--remove knows the rule is the kit\'s');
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
