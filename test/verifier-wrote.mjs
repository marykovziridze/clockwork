// What the tests share to say "a verifier agent wrote this report": the line the report-written hook adds, made by the
// tool's own writer (registry.mjs reportWritten) from a PostToolUse input of the recorded shape (test/night/fixtures: a
// subagent's Write). The hook itself, and reports the session wrote, are in report-written.test.mjs. Test code only.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REG = await import(pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'templates', 'claude', 'tools', 'registry.mjs')).href);
// root: the project's main folder. rel: the report, from there (or absolute); it is on disk already.
export const verifierWrote = (root, rel, agent = 'verifier') => assert.equal(REG.reportWritten(root, { session_id: 's', cwd: root, permission_mode: 'auto', agent_id: 'a0123456789abcdef', agent_type: agent, hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: path.resolve(root, rel), content: '' }, tool_response: { type: 'create' }, tool_use_id: 'toolu_x', duration_ms: 3 }), 1, `no record was made for ${rel}`);
