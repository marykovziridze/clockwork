#!/usr/bin/env node
// Guard reference check: runs guard-bash, as Claude Code runs it (a hook process fed JSON on stdin), on every command in
// dev/guard-corpus/commands.jsonl, by day and overnight, inside one fixed project with Clockwork installed. Each answer
// (exit code, decision, full text) is reduced to a short hash and compared with dev/guard-corpus/expected.jsonl.
// Any difference means the guard's behaviour changed. A refactor must change nothing; a deliberate change re-records.
// Usage: node dev/guard-corpus.mjs            compare with expected.jsonl (exit 1 on any difference)
//        node dev/guard-corpus.mjs --write    record expected.jsonl from the current guard
//        [--guard <file>]                     the guard file to run (default: the template in plugin/)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'dev', 'guard-corpus');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const GUARD = path.resolve(arg('--guard') || path.join(ROOT, 'plugin/templates/claude/hooks/guard-bash.mjs'));
const WRITE = process.argv.includes('--write');
const POOL = Math.max(2, Math.min(8, os.cpus().length - 1));

// Inputs no test file should hold verbatim: the parser's depth and size limits.
const GENERATED = [
  '$('.repeat(30000) + 'x' + ')'.repeat(30000),
  Array.from({ length: 12 }).reduce((c) => `bash -c ${JSON.stringify(c)}`, 'git add -A'),
  'echo ' + 'x'.repeat(300000),
];

function fixture() {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-guard-corpus-')));
  const P = path.join(top, 'site');
  const HOME = path.join(top, 'home');
  fs.mkdirSync(P); fs.mkdirSync(HOME);
  const git = (...a) => execFileSync('git', ['-C', P, ...a], { stdio: 'pipe', env: { ...process.env, HOME } });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'corpus'); git('config', 'user.email', 'corpus@example.invalid');
  fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'site', scripts: { build: 'next build', deploy: 'vercel --prod', release: 'node release.js' } }, null, 2));
  fs.writeFileSync(path.join(P, 'deploy.sh'), '#!/bin/sh\nvercel --prod\n', { mode: 0o755 });
  fs.writeFileSync(path.join(P, 'release.js'), "require('child_process').execSync('npm publish')\n");
  git('add', '-A'); git('commit', '-q', '-m', 'site');
  execFileSync(process.execPath, [path.join(ROOT, 'plugin/install.mjs'), P, '--stack', 'nextjs', '--project', 'Corpus', '--apply'], { stdio: 'pipe', env: { ...process.env, HOME } });
  git('add', '-A'); git('commit', '-q', '-m', 'clockwork');
  const WT = path.join(P, '.claude', 'worktrees', 'wt');
  git('worktree', 'add', '-q', '-b', 'feat', WT);
  return { top, P, WT, HOME };
}

function runGuard(command, night, fx) {
  const env = { PATH: process.env.PATH, HOME: fx.HOME, CLAUDE_PROJECT_DIR: fx.P, LANG: 'C' };
  if (night) env.OVERNIGHT = '1';
  const input = JSON.stringify({ session_id: 'corpus', cwd: fx.P, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
  return new Promise((done) => {
    const p = spawn(process.execPath, [GUARD], { cwd: fx.P, env });
    let out = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => done({ code, out: out.split(fx.WT).join('{WT}').split(fx.P).join('{P}').split(fx.HOME).join('{HOME}') }));
    p.stdin.end(input);
  });
}

const decision = (r) => (/"permissionDecision":"(deny|ask|allow)"/.exec(r.out)?.[1] || (/"systemMessage"/.test(r.out) ? 'warn' : r.out.trim() ? 'other' : 'pass'));
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

const commands = [...fs.readFileSync(path.join(DIR, 'commands.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)), ...GENERATED];
const fx = fixture();
const jobs = commands.flatMap((c, i) => [0, 1].map((night) => ({ i, night, command: c.split('{P}').join(fx.P).split('{WT}').join(fx.WT) })));
const results = new Array(jobs.length);
let next = 0;
await Promise.all(Array.from({ length: POOL }, async () => {
  while (next < jobs.length) { const k = next++; const j = jobs[k]; const r = await runGuard(j.command, j.night, fx); results[k] = { c: j.i, n: j.night, x: r.code, d: decision(r), h: hash(r.out), out: r.out }; }
}));
fs.rmSync(fx.top, { recursive: true, force: true });

const EXPECTED = path.join(DIR, 'expected.jsonl');
const lines = results.map(({ out, ...r }) => JSON.stringify(r));
if (WRITE) {
  fs.writeFileSync(EXPECTED, lines.join('\n') + '\n');
  const count = (d) => results.filter((r) => r.d === d).length;
  console.log(`wrote ${results.length} answers (${commands.length} commands, day and night): deny ${count('deny')}, ask ${count('ask')}, warn ${count('warn')}, pass ${count('pass')}, other ${count('other')}`);
} else {
  const want = fs.readFileSync(EXPECTED, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  // expected.jsonl is recorded on macOS. Where Linux answers differ by design, linux.jsonl gives the Linux decision.
  if (process.platform === 'linux') {
    for (const o of fs.readFileSync(path.join(DIR, 'linux.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))) {
      const k = want.findIndex((w) => w.c === o.c && w.n === o.n);
      if (k >= 0) want[k] = { ...want[k], x: o.x, d: o.d, h: null };
    }
  }
  const diffs = results.filter((r, k) => !want[k] || want[k].x !== r.x || (want[k].h === null ? want[k].d !== r.d : want[k].h !== r.h));
  if (want.length !== results.length) console.log(`CORPUS expected ${want.length} answers, got ${results.length}`);
  for (const r of diffs.slice(0, 20)) {
    const w = want[results.indexOf(r)];
    console.log(`CHANGED ${r.n ? 'night' : 'day'} ${JSON.stringify(commands[r.c]).slice(0, 160)}\n  was ${w?.d} exit ${w?.x}, now ${r.d} exit ${r.x}: ${r.out.slice(0, 300)}`);
  }
  if (diffs.length || want.length !== results.length) { console.log(`${diffs.length} of ${results.length} answers differ`); process.exit(1); }
  console.log(`OK all ${results.length} guard answers match (${commands.length} commands, day and night)`);
}
