#!/usr/bin/env node
// Recorder hook: appends this hook call's stdin, event and timing to a JSONL file. Sleeps so overlap shows parallel runs.
// The raw file holds this machine's paths and session tokens: never commit it; test/night/scrub.mjs makes the fixture.
import fs from 'node:fs';
const [, , label, out, sleepMs] = process.argv;
const start = Date.now();
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  let input = null; try { input = JSON.parse(raw); } catch { input = { unparsed: raw }; }
  const env = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|OVERNIGHT|CLOCKWORK)/.test(k)) env[k] = process.env[k];
  setTimeout(() => {
    fs.appendFileSync(out, JSON.stringify({ label, start, end: Date.now(), pid: process.pid, ppid: process.ppid, processCwd: process.cwd(), argv: process.argv.slice(2), env, input }) + '\n');
    process.exit(0);
  }, Number(sleepMs) || 0);
});
