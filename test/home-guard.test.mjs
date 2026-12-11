import './home.mjs';
// Every test file runs with a throwaway home (test/home.mjs): none can write to the user's real ~/.claude.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REAL_HOME, TEST_HOME } from './home.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

test('every test file imports ./home.mjs before anything else', () => {
  const files = fs.readdirSync(HERE).filter((f) => f.endsWith('.test.mjs'));
  assert.ok(files.length > 40, `${files.length} test files found`);
  const missing = files.filter((f) => !fs.readFileSync(path.join(HERE, f), 'utf8').startsWith("import './home.mjs';"));
  assert.deepEqual(missing, [], "these test files do not start with import './home.mjs';");
});

test('in a test, the home folder and the Claude config folder are a temp folder, not the real home', () => {
  const tmp = fs.realpathSync(os.tmpdir());
  const inside = (p) => fs.realpathSync(p).startsWith(tmp + path.sep);
  assert.ok(inside(os.homedir()), `os.homedir() is ${os.homedir()}`);
  assert.equal(os.homedir(), TEST_HOME);
  assert.notEqual(os.homedir(), REAL_HOME);
  for (const k of ['HOME', 'USERPROFILE']) assert.equal(process.env[k], TEST_HOME, k);
  assert.ok(process.env.CLAUDE_CONFIG_DIR.startsWith(TEST_HOME + path.sep), 'CLAUDE_CONFIG_DIR');
  assert.ok(!process.env.CLOCKWORK_PRIVATE.startsWith(TEST_HOME), 'the private test data is still read from where it lives');
});
