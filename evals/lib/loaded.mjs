#!/usr/bin/env node
// An InstructionsLoaded hook (https://code.claude.com/docs/en/hooks, "InstructionsLoaded input"): writes one line
// per instruction file a session loads (CLAUDE.md, rules), with its scope, to the file named on the command line.
// The runner reads it after the run: a file from outside the run folder means the user's own set-up got in.
//   node loaded.mjs <logFile>
import fs from 'node:fs';

let input = {};
try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { /* nothing to record */ }
if (input.file_path) { try { fs.appendFileSync(process.argv[2], `${JSON.stringify({ file: input.file_path, scope: input.memory_type || '', why: input.load_reason || '' })}\n`); } catch { /* the run is then judged without it */ } }
