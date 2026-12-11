import './home.mjs';
// Fix 20 (cross-check C-5): the kit's close-a-task skill is `verify-task`, not `verify`. Claude Code tells Claude to run
// a project skill named `verify` (or `simplify`) right before each commit (https://code.claude.com/docs/en/skills,
// "Run your checks before each commit", read 2026-11-17), and the bundled /verify should stay free. An upgrade removes
// the old installed skill when the manifest says the kit wrote it; an edited copy is backed up first; a skill the kit
// did not write is never touched. Offline, on the real templates, in temp folders.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const TPL = path.join(KIT, 'templates');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw skill rename ')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const read = (p) => fs.readFileSync(p, 'utf8');
const install = (dir, env = {}, ...a) => { const r = spawnSync(process.execPath, [path.join(KIT, 'install.mjs'), dir, '--stack', 'other', ...a], { encoding: 'utf8', env: { ...process.env, ...env } }); return { code: r.status, out: r.stdout + r.stderr }; };

// The templates as the kit shipped them before this fix: the skill in skills/verify/, named verify.
function oldTemplates() {
  const t = path.join(TMP, `old templates ${Math.random().toString(36).slice(2)}`);
  fs.cpSync(TPL, t, { recursive: true });
  fs.renameSync(path.join(t, 'claude', 'skills', 'verify-task'), path.join(t, 'claude', 'skills', 'verify'));
  const f = path.join(t, 'claude', 'skills', 'verify', 'SKILL.md');
  fs.writeFileSync(f, read(f).replace(/^name: verify-task$/m, 'name: verify'));
  for (const c of [path.join(t, 'CLAUDE.md'), path.join(t, 'solo', 'CLAUDE.md')]) fs.writeFileSync(c, read(c).replace('`/verify-task`', '`/verify`'));
  fs.copyFileSync(path.join(KIT, 'VERSION'), path.join(path.dirname(t), 'VERSION'));
  return t;
}
function oldProject(name) {
  const p = path.join(TMP, name); fs.mkdirSync(p);
  const r = install(p, { CLOCKWORK_TEMPLATES: oldTemplates() }, '--apply');
  assert.equal(r.code, 0, r.out);
  assert.ok(fs.existsSync(path.join(p, '.claude/skills/verify/SKILL.md')));
  return p;
}

test('Fix 20: no shipped skill is named verify or simplify (folder or frontmatter name)', () => {
  for (const base of [path.join(TPL, 'claude', 'skills'), path.join(TPL, 'solo', 'claude', 'skills'), path.join(KIT, 'skills')]) {
    if (!fs.existsSync(base)) continue;
    for (const d of fs.readdirSync(base)) {
      assert.ok(!['verify', 'simplify'].includes(d), `${base}/${d}`);
      const f = path.join(base, d, 'SKILL.md');
      if (fs.existsSync(f)) assert.doesNotMatch(read(f), /^name: (verify|simplify)$/m, f);
    }
  }
  assert.match(read(path.join(TPL, 'claude', 'skills', 'verify-task', 'SKILL.md')), /^name: verify-task$/m);
  for (const c of ['CLAUDE.md', 'solo/CLAUDE.md']) { assert.match(read(path.join(TPL, c)), /`\/verify-task`/); assert.doesNotMatch(read(path.join(TPL, c)), /`\/verify`/); }
});

test('Fix 20: an upgrade removes the unchanged old verify skill and installs verify-task; the manifest drops it', () => {
  const p = oldProject('unchanged');
  const dry = install(p);
  assert.match(dry.out, /^remove +\.claude\/skills\/verify\/SKILL\.md +renamed to \.claude\/skills\/verify-task\/.*no local edits$/m);
  assert.ok(fs.existsSync(path.join(p, '.claude/skills/verify/SKILL.md')), 'a dry run removes nothing');
  const r = install(p, {}, '--apply');
  assert.equal(r.code, 0, r.out);
  assert.ok(!fs.existsSync(path.join(p, '.claude/skills/verify')), 'the old folder is gone');
  assert.match(read(path.join(p, '.claude/skills/verify-task/SKILL.md')), /^name: verify-task$/m);
  const man = JSON.parse(read(path.join(p, '.claude/.clockwork-manifest.json')));
  assert.ok(!Object.keys(man.files).some((f) => f.startsWith('.claude/skills/verify/')));
  assert.ok(man.files['.claude/skills/verify-task/SKILL.md']);
  assert.match(r.out, /^FIX {3}CLAUDE\.md lists `\/verify`: the kit skill is now `\/verify-task`/m, 'the project-owned CLAUDE.md is named, not edited');
  assert.match(read(path.join(p, 'CLAUDE.md')), /`\/verify`/);
  assert.doesNotMatch(install(p).out, /^remove /m, 'a second run has nothing left to remove');
});

test('Fix 20: an edited old verify skill is backed up before it is removed; the user\'s own files in that folder stay', () => {
  const p = oldProject('edited');
  const f = path.join(p, '.claude/skills/verify/SKILL.md');
  fs.writeFileSync(f, read(f) + '\nOur own rule: also check the staging site.\n');
  fs.writeFileSync(path.join(p, '.claude/skills/verify/our-notes.md'), 'ours\n');
  const r = install(p, {}, '--apply');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /edited locally: your copy is backed up first/);
  assert.ok(!fs.existsSync(f));
  const backups = path.join(p, '.claude/.clockwork-backups');
  const saved = fs.readdirSync(backups).map((d) => path.join(backups, d, '.claude/skills/verify/SKILL.md')).find((x) => fs.existsSync(x));
  assert.ok(saved, 'the edited copy is in .claude/.clockwork-backups/');
  assert.match(read(saved), /Our own rule: also check the staging site\./);
  assert.equal(read(path.join(p, '.claude/skills/verify/our-notes.md')), 'ours\n', 'a file the kit did not write stays');
});

test('Fix 20: a verify skill the kit never wrote (not in the manifest) is not touched', () => {
  const p = path.join(TMP, 'own'); fs.mkdirSync(p);
  assert.equal(install(p, {}, '--apply').code, 0);
  const own = path.join(p, '.claude/skills/verify/SKILL.md');
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, '---\nname: verify\ndescription: our build check\n---\nnpm test\n');
  const r = install(p, {}, '--apply');
  assert.equal(r.code, 0, r.out);
  assert.equal(read(own), '---\nname: verify\ndescription: our build check\n---\nnpm test\n');
  assert.doesNotMatch(r.out, /^remove /m);
});
