import './home.mjs';
// Fix 4 (cross-check 2026-11-17: B-1, A-7, D-10, F-12): the "offloaded by iCloud" test (a file with a size but 0 disk
// blocks) runs only on macOS. Elsewhere a small or sparse file can report 0 blocks (libuv on Windows sets st_blocks from
// the allocation size), and the kit then refused healthy files with a macOS-only `brctl` hint.
// Other platforms are SIMULATED on macOS: process.platform is replaced before the code runs; the 0-block file is a real
// sparse file. Offline. Run: node --test test/offload-platform.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin');
const HOOKS = path.join(KIT, 'templates', 'claude', 'hooks');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clockwork-offload-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const REAL = process.platform;
const sparse = (p, size = 1500) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, ''); fs.truncateSync(p, size); return p; };
const zeroBlocksHere = (() => { const p = sparse(path.join(TMP, 'probe.txt')); return fs.statSync(p).blocks === 0; })();
const setPlatform = (v) => Object.defineProperty(process, 'platform', { value: v, configurable: true });
const preload = (plat) => ['--import', `data:text/javascript,Object.defineProperty(process,"platform",{value:${JSON.stringify(plat)}})`];
let n = 0;

test('registry.mjs offloadState: a 0-block file is "offloaded" only on macOS; offloadNote names brctl only there', { skip: !zeroBlocksHere && 'this file system gives a sparse file blocks' }, async () => {
  const { offloadState, offloadNote } = await import(pathToFileURL(path.join(KIT, 'templates', 'claude', 'tools', 'registry.mjs')).href);
  const f = sparse(path.join(TMP, 'TASKS.md'));
  try {
    setPlatform('darwin'); assert.equal(offloadState(f), 'offloaded');
    for (const p of ['win32', 'linux']) {
      setPlatform(p);
      assert.equal(offloadState(f), 'local', p);
      assert.doesNotMatch(offloadNote(f), /brctl|Finder/, p);
    }
    setPlatform('darwin'); assert.match(offloadNote(f), /brctl download/);
  } finally { setPlatform(REAL); }
});

// A project whose clockwork.json is a 0-block file, with the hook copied alone (no tools/registry.mjs next to it), so
// the hook's own inline copy of the rule is what runs.
function project(hook) {
  const d = path.join(TMP, `p${++n}`);
  fs.mkdirSync(path.join(d, '.claude', 'hooks'), { recursive: true });
  fs.copyFileSync(path.join(HOOKS, hook), path.join(d, '.claude', 'hooks', hook));
  sparse(path.join(d, '.claude', 'clockwork.json'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: d });
  return d;
}
function runHook(file, plat, input, root) {
  const env = Object.assign({}, process.env, { CLAUDE_PROJECT_DIR: root });
  for (const k of ['OVERNIGHT', 'CLOCKWORK_ROOT', 'CLOCKWORK_FAKE_OFFLOADED', 'CLOCKWORK_HOST']) delete env[k];
  const r = spawnSync(process.execPath, [...preload(plat), file], { input: JSON.stringify(input), encoding: 'utf8', cwd: root, env });
  return r.stdout + r.stderr;
}

for (const [hook, input] of [
  ['guard-bash.mjs', (root) => ({ session_id: 's', cwd: root, tool_name: 'Bash', tool_input: { command: 'ls' } })],
  ['guard-edit.mjs', (root) => ({ session_id: 's', cwd: root, tool_name: 'Edit', tool_input: { file_path: path.join(root, 'a.txt'), old_string: 'a', new_string: 'b' } })],
]) {
  test(`${hook} (inline rule, SIMULATED platforms): a 0-block clockwork.json is "offloaded" on macOS only`, { skip: !zeroBlocksHere && 'no sparse files here' }, () => {
    const root = project(hook);
    const file = path.join(root, '.claude', 'hooks', hook);
    assert.match(runHook(file, 'darwin', input(root), root), /offloaded by iCloud.*brctl/);
    for (const p of ['win32', 'linux']) {
      const out = runHook(file, p, input(root), root);
      assert.doesNotMatch(out, /offloaded|brctl/, `${p}: ${out}`);
    }
  });
}

test('every copy of the 0-blocks rule in the kit is gated on macOS (source check: hooks, tools, onboarding)', () => {
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory() && e.name !== 'node_modules') walk(p); else if (/\.(mjs|js)$/.test(e.name)) files.push(p); } };
  for (const d of ['templates', 'onboard']) walk(path.join(KIT, d));
  walk(path.join(KIT, 'templates')); // (solo templates live inside templates/ too)
  files.push(path.join(KIT, 'install.mjs'));
  let seen = 0;
  for (const f of [...new Set(files)]) {
    for (const [i, line] of fs.readFileSync(f, 'utf8').split('\n').entries()) {
      if (!/blocks === 0/.test(line)) continue;
      seen++;
      assert.match(line, /process\.platform === 'darwin'|DARWIN/, `${path.relative(KIT, f)}:${i + 1} tests 0 blocks without a macOS gate`);
    }
  }
  assert.ok(seen >= 5, `found ${seen} copies (registry.mjs and the four hooks)`);
});
