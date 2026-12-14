#!/usr/bin/env node
// Guard reference check: runs guard-bash, as Claude Code runs it (a hook process fed JSON on stdin), on every command in
// dev/guard-corpus/commands.jsonl (Bash) and other-tools.jsonl (PowerShell, Monitor, Bash from a subagent), by day and overnight, inside one
// fixed project with Clockwork installed. Each answer (exit code, stdout, stderr) is reduced to a short hash and compared
// with dev/guard-corpus/expected.jsonl, recorded on macOS; linux.jsonl lists the answers Linux gives differently by design.
// A difference means the guard answers one of these inputs differently: a refactor must change none, and a deliberate
// change re-records. Not covered: the overnight Agent and Workflow launch cap (it needs a night's limits file).
// Usage: node dev/guard-corpus.mjs            compare with expected.jsonl (exit 1 on any difference)
//        node dev/guard-corpus.mjs --write    record expected.jsonl from the current guard (macOS only)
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
const TIMEOUT_MS = 20000;
const jsonl = (f) => fs.readFileSync(path.join(DIR, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

if (WRITE && process.platform !== 'darwin') { console.log('CORPUS record expected.jsonl on macOS only: the Linux differences are kept in linux.jsonl'); process.exit(1); }

// Inputs no test file should hold verbatim: the parser's depth and size limits.
const GENERATED = [
  '$('.repeat(30000) + 'x' + ')'.repeat(30000),
  Array.from({ length: 12 }).reduce((c) => `bash -c ${JSON.stringify(c)}`, 'git add -A'),
  'echo ' + 'x'.repeat(300000),
];
const inputs = [...jsonl('commands.jsonl').map((command) => ({ tool: 'Bash', command })), ...GENERATED.map((command) => ({ tool: 'Bash', command })), ...jsonl('other-tools.jsonl')];
const label = (x) => `${x.tool === 'Bash' ? '' : `${x.tool}: `}${x.agent ? `(${x.agent} subagent) ` : ''}${JSON.stringify(x.command ?? x.ws)}`;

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

const fill = (s, fx) => (typeof s === 'string' ? s.split('{P}').join(fx.P).split('{WT}').join(fx.WT) : s);
const clean = (s, fx) => s.split(fx.WT).join('{WT}').split(fx.P).join('{P}').split(fx.HOME).join('{HOME}');

function runGuard(x, night, fx) {
  const env = { PATH: process.env.PATH, HOME: fx.HOME, CLAUDE_PROJECT_DIR: fx.P, LANG: 'C' };
  if (night) env.OVERNIGHT = '1';
  const toolInput = x.ws ? { ws: x.ws } : { command: fill(x.command, fx) };
  // "agent" in other-tools.jsonl: the call comes from a subagent of that type (agent_id and agent_type, as Claude Code sends them)
  const input = JSON.stringify({ session_id: 'corpus', cwd: fx.P, hook_event_name: 'PreToolUse', tool_name: x.tool, tool_input: toolInput, ...(x.agent ? { agent_id: 'corpus-agent', agent_type: x.agent } : {}) });
  return new Promise((done) => {
    const p = spawn(process.execPath, [GUARD], { cwd: fx.P, env });
    const out = [], err = [];
    let failure = null;
    const timer = setTimeout(() => { failure = `no answer within ${TIMEOUT_MS / 1000} s`; p.kill('SIGKILL'); }, TIMEOUT_MS);
    p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => err.push(d));
    p.on('error', (e) => { failure = `could not start: ${e.message}`; });
    p.stdin.on('error', () => { /* the guard exited before reading all input: its answer still counts */ });
    p.on('close', (code) => {
      clearTimeout(timer);
      const stdout = clean(Buffer.concat(out).toString('utf8'), fx), stderr = clean(Buffer.concat(err).toString('utf8'), fx);
      done({ code: failure ? `failed: ${failure}` : code, stdout, stderr });
    });
    p.stdin.end(input);
  });
}

const decision = (r) => (/"permissionDecision":"(deny|ask|allow)"/.exec(r.stdout)?.[1] || (/"systemMessage"/.test(r.stdout) ? 'warn' : (r.stdout + r.stderr).trim() ? 'other' : 'pass'));
const hash = (r) => crypto.createHash('sha256').update(`${r.stdout}\0${r.stderr}`).digest('hex').slice(0, 16);

const fx = fixture();
const results = [];
try {
  const jobs = inputs.flatMap((x, i) => [0, 1].map((night) => ({ i, night, x })));
  let next = 0;
  await Promise.all(Array.from({ length: POOL }, async () => {
    while (next < jobs.length) {
      const k = next++; const j = jobs[k];
      const r = await runGuard(j.x, j.night, fx);
      results[k] = { c: j.i, n: j.night, x: r.code, d: decision(r), h: hash(r), text: (r.stdout + r.stderr).slice(0, 300) };
    }
  }));
} finally {
  fs.rmSync(fx.top, { recursive: true, force: true });
}

const EXPECTED = path.join(DIR, 'expected.jsonl');
if (WRITE) {
  fs.writeFileSync(EXPECTED, results.map(({ text, ...r }) => JSON.stringify(r)).join('\n') + '\n');
  const count = (d) => results.filter((r) => r.d === d).length;
  console.log(`wrote ${results.length} answers (${inputs.length} inputs, day and night): deny ${count('deny')}, ask ${count('ask')}, warn ${count('warn')}, pass ${count('pass')}, other ${count('other')}`);
} else {
  const want = jsonl('expected.jsonl');
  // Linux: file names are case-sensitive, so some answers differ by design; linux.jsonl names them by their input.
  if (process.platform === 'linux') {
    for (const o of jsonl('linux.jsonl')) {
      const i = inputs.findIndex((x) => x.tool === (o.tool || 'Bash') && x.command === o.command);
      const k = want.findIndex((w) => w.c === i && w.n === o.n);
      if (i < 0 || k < 0) { console.log(`CORPUS linux.jsonl names an input that is not in the corpus: ${JSON.stringify(o.command)}`); process.exit(1); }
      want[k] = { ...want[k], x: o.x, d: o.d, h: null };
    }
  }
  const differs = (r, w) => !w || w.c !== r.c || w.n !== r.n || w.x !== r.x || (w.h === null ? w.d !== r.d : w.h !== r.h);
  const diffs = results.filter((r, k) => differs(r, want[k]));
  if (want.length !== results.length) console.log(`CORPUS expected ${want.length} answers, got ${results.length}`);
  for (const r of diffs.slice(0, 20)) {
    const w = want[results.indexOf(r)];
    console.log(`CHANGED ${r.n ? 'night' : 'day'} ${label(inputs[r.c]).slice(0, 160)}\n  was ${w?.d} exit ${w?.x}, now ${r.d} exit ${r.x}: ${r.text}`);
  }
  if (diffs.length || want.length !== results.length) { console.log(`${diffs.length} of ${results.length} answers differ`); process.exit(1); }
  console.log(`OK all ${results.length} guard answers match (${inputs.length} inputs, day and night)`);
}
