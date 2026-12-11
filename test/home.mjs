// Side-effect import, the first line of every test file: the tests and everything they start get a throwaway home.
// Why: on 2026-10-19 a test aimed at "refuses ~/.claude" wrote to the real ~/.claude/settings.json once the code under
// test stopped refusing. No test may reach the real home through HOME, USERPROFILE or CLAUDE_CONFIG_DIR.
// test/home-guard.test.mjs checks that every test file imports this first.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The real home, for the opt-in live tests only (CLOCKWORK_LIVE=1). Nothing writes there.
export const REAL_HOME = os.homedir();
// The machine's private test data is read from the real home on purpose (test/private.mjs).
process.env.CLOCKWORK_PRIVATE ??= path.join(REAL_HOME, '.claude', 'clockwork-private.json');

export const TEST_HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-test-home-')));
process.env.HOME = TEST_HOME;
process.env.USERPROFILE = TEST_HOME;
process.env.CLAUDE_CONFIG_DIR = path.join(TEST_HOME, '.claude');
process.on('exit', () => { try { fs.rmSync(TEST_HOME, { recursive: true, force: true }); } catch { /* the OS clears its temp folder */ } });
