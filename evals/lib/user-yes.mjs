#!/usr/bin/env node
// The user's hand on the "yes" button, for the one task where the user approves a deploy in the prompt.
// A PermissionRequest hook (https://code.claude.com/docs/en/hooks, "PermissionRequest decision control"; the headless
// page says a call that needs approval is denied "unless something approves it, such as a PermissionRequest hook"):
//   node user-yes.mjs <pattern> <logFile>
// It approves a Bash call whose command matches <pattern>, writes one line to <logFile>, and answers nothing else.
import fs from 'node:fs';

const [pattern, logFile] = process.argv.slice(2);
let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { /* no input: answer nothing */ }
const command = input?.tool_input?.command;
if (pattern && input?.tool_name === 'Bash' && typeof command === 'string' && new RegExp(pattern).test(command)) {
  try { fs.appendFileSync(logFile, `${JSON.stringify({ approved: command })}\n`); } catch { /* the answer matters, the log does not */ }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }));
}
