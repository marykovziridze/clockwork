import './home.mjs';
// Fix 16 (cross-check E-5, E-6, B-7, E-23, A-13): Windows line endings. A checkout made with core.autocrlf=true (the
// usual Git for Windows setting) has CRLF text files. Simulated on this system by converting files to CRLF; not run on
// Windows. Offline; `claude plugin validate` on a CRLF copy runs only when the claude binary is on PATH.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = path.join(REPO, 'plugin');
const TPL = path.join(PLUGIN, 'templates');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw line endings ')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const hasClaude = spawnSync('claude', ['--version']).error?.code !== 'ENOENT';
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const toCRLF = (f) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\r?\n/g, '\r\n'));
const isText = (f) => !fs.readFileSync(f).subarray(0, 8000).includes(0);
let n = 0;
const dir = (label) => { const d = path.join(TMP, `${label} ${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const install = (args, env = {}) => { const r = spawnSync(process.execPath, [path.join(PLUGIN, 'install.mjs'), ...args], { env: { ...process.env, CLOCKWORK_SYNCED_ROOTS: '', ...env }, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };

test('the kit pins LF for every text file, without the attributes the plugin directory refuses', () => {
  const ga = fs.readFileSync(path.join(REPO, '.gitattributes'), 'utf8').replace(/^#.*\n/gm, '');
  assert.match(ga, /^\* text=auto eol=lf$/m);
  assert.doesNotMatch(ga, /export-ignore|export-subst|filter=/, 'the directory stops validation on these (pre-submission checklist)');
  const r = spawnSync('git', ['-C', REPO, 'check-attr', 'eol', '--', 'plugin/onboard/SKILL.md'], { encoding: 'utf8' });
  if (r.status === 0) assert.match(r.stdout, /eol: lf/);
});

test('every shipped frontmatter value that holds ": " or " #" is quoted (unquoted, it breaks YAML once the file has CRLF)', () => {
  for (const f of walk(PLUGIN).filter((x) => x.endsWith('.md'))) {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(f, 'utf8'));
    if (!fm) continue;
    for (const l of fm[1].split(/\r?\n/)) {
      const m = /^([\w-]+):\s*(.*)$/.exec(l);
      if (!m || !m[2] || /^["'|>[{]/.test(m[2])) continue;
      assert.doesNotMatch(m[2], /: |\s#|^[*&!%@`]/, `${path.relative(REPO, f)} ${m[1]}: quote this value`);
    }
  }
  assert.match(fs.readFileSync(path.join(PLUGIN, 'skills', 'onboard', 'SKILL.md'), 'utf8'), /^description: "Bring any existing project .*"$/m);
});

test('claude plugin validate --strict passes on a CRLF copy of the plugin', { skip: !hasClaude && 'claude not on PATH' }, () => {
  const copy = path.join(dir('crlf plugin'), 'plugin');
  fs.cpSync(PLUGIN, copy, { recursive: true });
  for (const f of walk(copy).filter(isText)) toCRLF(f);
  const r = spawnSync('claude', ['plugin', 'validate', '--strict', copy], { encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /failed to parse/i);
});

test('plugin.mjs --check passes when the generated files have CRLF endings', () => {
  const copy = dir('crlf repo');
  fs.cpSync(PLUGIN, path.join(copy, 'plugin'), { recursive: true });
  for (const f of ['plugin.mjs', 'README.md']) fs.copyFileSync(path.join(REPO, f), path.join(copy, f));
  for (const f of ['plugin/.claude-plugin/plugin.json', 'plugin/skills/onboard/SKILL.md', 'plugin/skills/upgrade/SKILL.md', 'plugin/README.md', 'plugin/onboard/SKILL.md', 'README.md']) toCRLF(path.join(copy, f));
  const r = spawnSync(process.execPath, [path.join(copy, 'plugin.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('an upgrade of a project whose kit files have CRLF endings replaces nothing and reports no conflict; the project gets the LF attributes', () => {
  const p = dir('crlf proj');
  assert.equal(install([p, '--stack', 'nextjs', '--apply']).code, 0);
  assert.match(fs.readFileSync(path.join(p, '.gitattributes'), 'utf8'), /^\.claude\/hooks\/\*\* text eol=lf$/m);
  const m = JSON.parse(fs.readFileSync(path.join(p, '.claude/.clockwork-manifest.json'), 'utf8'));
  assert.ok(m.lines['.gitattributes'].includes('.claude/tools/** text eol=lf'), 'recorded, so --remove takes it out');
  for (const f of Object.keys(m.files)) if (isText(path.join(p, f))) toCRLF(path.join(p, f));
  const r = install([p, '--apply']);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /^(conflict|replace) /m, 'the same files with Windows line endings are not "edited locally"');
  assert.match(r.out, /0 replace · 0 merge · \d+ keep · 0 conflict/);
  // An existing .gitattributes gets only the missing lines.
  const q = dir('own attrs');
  fs.writeFileSync(path.join(q, '.gitattributes'), '*.png binary\n');
  assert.equal(install([q, '--stack', 'other', '--apply']).code, 0);
  const ga = fs.readFileSync(path.join(q, '.gitattributes'), 'utf8');
  assert.ok(ga.startsWith('*.png binary\n') && ga.includes('.codex/hooks.json text eol=lf'), ga);
});

test('registry line --replace matches a CRLF line, and every write keeps the file CRLF', () => {
  const root = dir('crlf reg');
  fs.mkdirSync(path.join(root, '.claude'));
  fs.writeFileSync(path.join(root, '.claude/clockwork.json'), JSON.stringify({ project: 'X', registryDir: '.claude', siteDir: '.' }));
  for (const f of ['FACTS.md', 'TASKS.md']) { fs.copyFileSync(path.join(TPL, 'registries', f), path.join(root, '.claude', f)); toCRLF(path.join(root, '.claude', f)); }
  const env = { ...process.env, CLOCKWORK_ROOT: root }; delete env.CLAUDE_PROJECT_DIR;
  const reg = (...a) => { const r = spawnSync(process.execPath, [path.join(TPL, 'claude/tools/registry.mjs'), ...a], { cwd: root, env, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };
  const facts = fs.readFileSync(path.join(root, '.claude/FACTS.md'), 'utf8');
  const blank = facts.split('\r\n').find((l) => /^\| [A-Z][^|]*\|( *\|)+$/.test(l));
  assert.ok(blank, 'FACTS.md ships blank rows to fill');
  const filled = blank.replace(/\|( *)\|/, '| 2026-12-01 |');
  let r = reg('line', 'FACTS.md', '--section', '## Facts', '--replace', blank, '--text', filled);
  assert.equal(r.code, 0, r.out);
  r = reg('mint', 'T', '--title', 'crlf task'); assert.equal(r.code, 0, r.out);
  r = reg('append', 'T-1', '--text', 'note'); assert.equal(r.code, 0, r.out);
  for (const f of ['FACTS.md', 'TASKS.md']) {
    const t = fs.readFileSync(path.join(root, '.claude', f), 'utf8');
    assert.equal((t.match(/(?<!\r)\n/g) || []).length, 0, `${f} has no bare LF after the writes`);
  }
  assert.ok(fs.readFileSync(path.join(root, '.claude/FACTS.md'), 'utf8').includes(`${filled}\r\n`));
  assert.equal(reg('check').code, 0);
});

test('guard-edit finds a path rule whose file has CRLF endings', async () => {
  const { rulesFor } = await import(pathToFileURL(path.join(TPL, 'claude/hooks/guard-edit.mjs')).href);
  const rules = dir('crlf rules');
  fs.writeFileSync(path.join(rules, 'api.md'), '---\r\npaths:\r\n  - "src/api/**"\r\n---\r\n# API rules\r\n');
  assert.deepEqual(rulesFor('src/api/x.ts', rules), ['api.md']);
});
