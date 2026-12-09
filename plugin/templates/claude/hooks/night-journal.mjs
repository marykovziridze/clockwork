#!/usr/bin/env node
// Clockwork night-journal (PermissionDenied, no matcher; wired only in overnight-settings.json, so only the night's
// window runs it). Managed file: do not edit in a project.
//
// What it does: when Claude Code itself refuses a tool call, it adds one line to the night's journal (time, tool, the
// refused command or file, the reason), so the morning report (`registry.mjs night`) can list it under "CLAUDE CODE
// REFUSED". These are the refusals that can stop a night: auto mode waits for a person after 3 in a row or 20 in total.
// It only appends. It prints nothing and always exits 0: the refusal has already happened, and Claude Code ignores this
// event's exit code. It never asks for a retry.
//
// Formats (https://code.claude.com/docs/en/hooks, "PermissionDenied", read 2026-12-09; the event exists since Claude
// Code 2.1.89): fires "when auto mode denies a tool call".
//  - stdin: { session_id, cwd, permission_mode, hook_event_name:"PermissionDenied", tool_name, tool_input, tool_use_id, reason }
// unsure: whether a call refused by a permissions.deny rule fires this event; the page does not say. A call a hook
// refuses does not (recorded on 2.1.340: no PermissionDenied followed); the guards journal their own refusals.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The journal's one writer is registry.mjs nightJournal (never loaded when iCloud has moved the file off this disk:
// reading it could wait forever).
const REG_TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'registry.mjs');
const local = (p) => { try { const s = fs.statSync(p); return s.isFile() && !(process.platform === 'darwin' && s.size > 0 && s.blocks === 0); } catch { return false; } };

function readStdin(ms = 5000) {
  return new Promise((done) => {
    let raw = '', over = false;
    const end = () => { if (over) return; over = true; clearTimeout(t); done(raw); };
    const t = setTimeout(end, ms);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { raw += c; });
    process.stdin.on('end', end);
    process.stdin.on('error', end);
  });
}

async function main() {
  if (process.env.OVERNIGHT !== '1' || process.stdin.isTTY || !local(REG_TOOL)) return;
  const input = JSON.parse(await readStdin() || '{}');
  if (!input || typeof input !== 'object' || input.hook_event_name !== 'PermissionDenied') return;
  const R = await import(pathToFileURL(REG_TOOL).href);
  const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd();
  const root = R.resolveRoot(process.env.CLAUDE_PROJECT_DIR || cwd, { quiet: true });
  R.nightMark(root, cwd);
  R.nightJournal(root, { k: 'denied', tool: String(input.tool_name || 'tool'), input: input.tool_input, why: input.reason, agent: input.agent_type });
}

main().catch(() => {}).then(() => process.exit(0));
