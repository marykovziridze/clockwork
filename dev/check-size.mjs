#!/usr/bin/env node
// File-size ratchet: a code file may have at most 600 lines (a test file 800). Files that were already larger are
// listed in dev/size-baseline.txt with their current count; that count may only go DOWN. When a file shrinks, lower its
// number (or drop the line once it is under the limit), so it can never grow back. Split a large file; never raise a number.
// Usage: node dev/check-size.mjs            check (CI)
//        node dev/check-size.mjs --write    rewrite the baseline to today's counts (only lowers or removes entries)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = path.join(ROOT, 'dev', 'size-baseline.txt');
const CODE = /\.(mjs|cjs|js|sh)$/;
const limitOf = (f) => (/(^|\/)test\//.test(f) ? 800 : 600);
// Lines as an editor counts them: a last line without a newline counts too.
const linesOf = (f) => { const s = fs.readFileSync(path.join(ROOT, f), 'utf8'); const n = s.split('\n').length; return s === '' ? 0 : s.endsWith('\n') ? n - 1 : n; };

const files = execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8' }).split('\n').filter((f) => CODE.test(f));
const base = new Map();
for (const l of fs.readFileSync(BASELINE, 'utf8').split('\n')) {
  const m = /^(\S+)\s+(\d+|generated)\s*$/.exec(l.trim());
  if (m) base.set(m[1], m[2] === 'generated' ? 'generated' : Number(m[2]));
}
const problems = [];
const next = new Map();
for (const f of files) {
  const n = linesOf(f); const limit = limitOf(f); const b = base.get(f);
  if (b === 'generated') { next.set(f, 'generated'); continue; }
  if (n <= limit) { if (b !== undefined) problems.push(`${f}: ${n} lines, under the ${limit} limit now: remove its line from dev/size-baseline.txt`); continue; }
  if (b === undefined) problems.push(`${f}: ${n} lines, over the ${limit}-line limit: split it into focused modules`);
  else if (n > b) problems.push(`${f}: ${n} lines, grew past its baseline of ${b}: split it, do not raise the number`);
  else if (n < b) problems.push(`${f}: ${n} lines, shrank from ${b}: lower its number in dev/size-baseline.txt to ${n}`);
  if (b !== undefined) next.set(f, Math.min(n, b)); // --write never adds a file: a new large file must be split
}
for (const f of base.keys()) if (!files.includes(f)) problems.push(`${f}: listed in dev/size-baseline.txt but not in the repo: remove its line`);

if (process.argv.includes('--write')) {
  const head = fs.readFileSync(BASELINE, 'utf8').split('\n').filter((l) => l.startsWith('#'));
  const body = [...next].filter(([f, v]) => v === 'generated' || v > limitOf(f)).sort(([a], [b]) => a.localeCompare(b)).map(([f, v]) => `${f} ${v}`);
  fs.writeFileSync(BASELINE, [...head, ...body, ''].join('\n'));
  console.log(`wrote ${body.length} entries`);
  const added = problems.filter((p) => / over the \d+-line limit: split it/.test(p));
  if (added.length) { for (const p of added) console.log(`SIZE ${p}`); process.exit(1); }
} else if (problems.length) {
  for (const p of problems) console.log(`SIZE ${p}`);
  process.exit(1);
} else console.log(`OK ${files.length} code files within their size limits`);
