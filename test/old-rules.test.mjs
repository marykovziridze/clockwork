import './home.mjs'; // An AGENTS.md from an older kit: the installer (FIX) and the doctor (OLDRULES) name the steps it misses, and never edit it (src/registry/rules.mjs).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { KIT, TOOL, ENV } from './task-kit.mjs';

const REG = await import(TOOL);
const PLUGIN = path.join(KIT, 'plugin'), TPL = path.join(PLUGIN, 'templates');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-old-rules-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));
const read = (f) => fs.readFileSync(f, 'utf8');
const OLD = JSON.parse(read(path.join(KIT, 'test', 'old-rules', 'released.json')));
const KIT_TEXTS = [path.join(TPL, 'AGENTS.md'), path.join(TPL, 'solo', 'AGENTS.md')];

let n = 0;
function project(version, text) {
  const p = path.join(TMP, `p${++n}`); fs.mkdirSync(path.join(p, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(p, '.claude', 'clockwork.json'), JSON.stringify({ clockworkVersion: version, project: 'Acme', stack: 'nextjs', registryDir: '.claude', siteDir: '.' }));
  fs.writeFileSync(path.join(p, '.claude', '.clockwork-manifest.json'), JSON.stringify({ version, files: {} }));
  fs.writeFileSync(path.join(p, 'AGENTS.md'), text); fs.writeFileSync(path.join(p, 'CLAUDE.md'), '@AGENTS.md\n');
  return p;
}
const install = (p, ...args) => { const r = spawnSync(process.execPath, [path.join(PLUGIN, 'install.mjs'), p, ...args], { env: { ...ENV, CLOCKWORK_SYNCED_ROOTS: '' }, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };
const fixes = (out) => out.split('\n').filter((l) => /^FIX\s+AGENTS\.md does not name/.test(l));

test('the list of steps is the template\'s own: each phrase is in the kit\'s AGENTS.md (client and solo), on the line where an old text has its old step', () => {
  for (const f of KIT_TEXTS) {
    const text = read(f), lines = text.split('\n');
    assert.deepEqual(REG.staleSteps('AGENTS.md', text), [], f);
    for (const [, has, at] of REG.RULE_STEPS) assert.ok(lines.some((l) => at.test(l) && l.includes(has)), `${f}: "${has}" is not on the line ${at}`);
  }
  const old = REG.staleSteps('AGENTS.md', OLD['2.5.0']);
  assert.equal(old.length, 3);
  assert.match(old[0], /^line 18: .*registry\.mjs start T-<n>/); assert.match(old[1], /^line 21: .*isolate\.mjs check/); assert.match(old[2], /^line 22: .*verdict/);
  assert.deepEqual(REG.staleSteps('AGENTS.md', OLD['2.7.0']).map((x) => x.slice(0, 8)), ['line 21:']);
});

test('a file that never held the kit\'s steps, or an empty one, is not called out of date; Windows line ends make no difference', () => {
  for (const t of ['', '# This is NOT the Next.js you know\n', '# Ours\n8. Build the thing\n']) assert.equal(REG.staleNote('AGENTS.md', t), '');
  assert.equal(REG.staleSteps('AGENTS.md', OLD['2.5.0'].replace(/\n/g, '\r\n')).length, 3);
});

test('an upgrade names the missing steps and their lines, in the plan and after --apply, and leaves the file as it is', () => {
  for (const [v, count, own] of [['2.5.0', '3 steps', ''], ['2.5.0', '3 steps', '\n## Ours\n- a rule\n'], ['2.7.0', '1 step', '']]) {
    const text = OLD[v] + own, p = project(v, text);
    for (const r of [install(p), install(p, '--apply')]) {
      assert.equal(r.code, 0, r.out);
      const f = fixes(r.out); assert.equal(f.length, 1, r.out);
      assert.ok(f[0].includes(`does not name ${count} the tools now require`), f[0]); assert.match(f[0], /line 21: .*`isolate\.mjs check`/); assert.match(f[0], /Not edited\.$/);
      assert.equal(read(path.join(p, 'AGENTS.md')), text);
    }
  }
});

test('a new install and a current file get no such line', () => {
  const fresh = path.join(TMP, 'fresh'); fs.mkdirSync(fresh);
  assert.deepEqual(fixes(install(fresh, '--apply').out), []); assert.ok(fs.existsSync(path.join(fresh, 'AGENTS.md')));
  assert.deepEqual(fixes(install(fresh).out), []);
  assert.deepEqual(fixes(install(project('2.7.0', read(KIT_TEXTS[0]))).out), []);
});

test('the doctor says the same, as a warning and never an error, until the lines are there', () => {
  const p = project('2.5.0', OLD['2.5.0']); assert.equal(install(p, '--apply').code, 0);
  const doctor = () => JSON.parse(spawnSync(process.execPath, [path.join(p, '.claude', 'hooks', 'clockwork-doctor.mjs'), '--report', '--json'], { cwd: p, env: { ...ENV, CLOCKWORK_ROOT: p }, encoding: 'utf8' }).stdout);
  const j = doctor(), w = j.warns.filter((x) => x.code === 'OLDRULES');
  assert.equal(w.length, 1); assert.match(w[0].text, /AGENTS\.md does not name 3 steps.*line 18: .*line 21: .*line 22: /);
  assert.ok(!j.errors.some((x) => x.code === 'OLDRULES'));
  fs.writeFileSync(path.join(p, 'AGENTS.md'), read(KIT_TEXTS[0]));
  assert.ok(!doctor().warns.some((x) => x.code === 'OLDRULES'));
});
