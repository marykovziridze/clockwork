// The record the tool keeps per task (src/registry/attempts.mjs, start.mjs): `start`, who may hand in, the takeover
// of a stopped builder's task, parking, `reopen`, the upgrade, and a change that crashes between its two files.
// Real git repositories and real worktrees in os.tmpdir(); offline. "Time passing" is a test back-dating files: the
// shipped code fakes no clock. The decision tables are written out here first and then run over every combination.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = path.join(KIT, 'plugin', 'templates', 'claude', 'tools', 'registry.mjs');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-attempts-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 }));

const ENV = { ...process.env };
for (const k of Object.keys(ENV)) if (/^(CLAUDE_|CLAUDECODE$|CLOCKWORK_|OVERNIGHT$|GIT_)/.test(k)) delete ENV[k];
Object.assign(ENV, { GIT_AUTHOR_NAME: 'attempts-test', GIT_AUTHOR_EMAIL: 'attempts@example.invalid', GIT_COMMITTER_NAME: 'attempts-test', GIT_COMMITTER_EMAIL: 'attempts@example.invalid', GIT_CONFIG_NOSYSTEM: '1' });
const sh = (cwd, cmd, args) => { const r = spawnSync(cmd, args, { cwd, env: ENV, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stdout}${r.stderr}`); return r.stdout.trim(); };
const HOST = os.hostname();
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();

let count = 0;
// A git project with task rows T-1… (one per status text) and the kit's config. git: false leaves it a plain folder.
function project(rows = ['⬜ OPEN'], { git = true, config = {} } = {}) {
  const dir = path.join(TMP, `p${++count}`), root = path.join(dir, 'main');
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(root, 'PM', 'overnight'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ project: 'x', registryDir: '.claude', siteDir: '.', ...config }));
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), `# TASKS\n**Last updated:** 2026-12-01\n> **ID counter — next free: \`T-${rows.length + 1}\`**\n\n## Open\n| ID | Task | Status |\n|---|---|---|\n${rows.map((s, i) => `| T-${i + 1} | task ${i + 1} | ${s} |`).join('\n')}\n`);
  fs.writeFileSync(path.join(root, '.gitignore'), '.claude/.state/\n');
  fs.writeFileSync(path.join(root, 'app.txt'), 'base\n');
  const p = { dir, root, state: path.join(root, '.claude', '.state'), g: (...a) => sh(root, 'git', a) };
  if (git) { p.g('init', '-q', '-b', 'main'); p.g('add', '-A'); p.g('commit', '-q', '-m', 'Start'); p.base = p.g('rev-parse', 'HEAD'); }
  p.row = (id) => fs.readFileSync(path.join(root, '.claude', 'TASKS.md'), 'utf8').split('\n').find((l) => l.startsWith(`| ${id} |`)) || '';
  p.file = (id) => path.join(p.state, 'tasks', `${id}.json`);
  p.rec = (id) => JSON.parse(fs.readFileSync(p.file(id), 'utf8'));
  // a linked worktree on its own branch, from `base` (default: main's HEAD)
  p.wt = (name, base = 'HEAD') => { const w = path.join(dir, name); p.g('worktree', 'add', '-q', '-b', name, w, base); return fs.realpathSync(w); };
  p.commit = (wt, file, text, msg = `change ${file}`) => { fs.writeFileSync(path.join(wt, file), text); sh(wt, 'git', ['add', '--', file]); sh(wt, 'git', ['commit', '-q', '-m', msg]); return sh(wt, 'git', ['rev-parse', 'HEAD']); };
  // the night's launch record, as overnight.sh writes it; returns the night (its stop time)
  p.night = ({ stopIn = 8 * 3600, plan = '' } = {}) => {
    const now = Math.floor(Date.now() / 1000);
    fs.mkdirSync(path.join(p.state, 'night', 'activity'), { recursive: true });
    fs.writeFileSync(path.join(p.state, 'overnight-limits.json'), JSON.stringify({ launchCap: 20, stopEpoch: now + stopIn, startEpoch: now - 60 }) + '\n');
    fs.writeFileSync(path.join(root, 'PM', 'overnight', 'OVERNIGHT-PLAN.md'), `# Overnight plan\n\nStop time: 06:00\n${plan}\n## Bucket 1: has a pass/fail\n- T-1\n`);
    return now + stopIn;
  };
  return p;
}
// One command. Always --json: the last line is the tool's answer. night: OVERNIGHT=1.
function reg(cwd, args, { night = false, env = {} } = {}) {
  const r = spawnSync(process.execPath, [TOOL, ...args, '--json'], { cwd, env: { ...ENV, ...(night ? { OVERNIGHT: '1' } : {}), ...env }, encoding: 'utf8' });
  const lines = (r.stdout || '').trim().split('\n');
  let j = {}; try { j = JSON.parse(lines.at(-1)); } catch { /* a crash prints no JSON */ }
  return { code: r.status, j, lines: lines.slice(0, -1), out: (r.stdout || '') + (r.stderr || ''), tag: `${r.status}${j.error?.reason ? ` ${j.error.reason}` : ''}`, result: typeof j.result === 'string' ? j.result : '' };
}
// The activity mark of a worktree, as the guards set it (letter case ignored where the disk ignores it).
const markOf = (p, wt) => path.join(p.state, 'night', 'activity', crypto.createHash('sha256').update(['darwin', 'win32'].includes(process.platform) ? wt.toLowerCase() : wt).digest('hex').slice(0, 16));
const setTime = (f, ms) => { try { fs.utimesSync(f, new Date(ms), new Date(ms)); } catch { /* no such file */ } };
const touch = (f, ms = Date.now()) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.closeSync(fs.openSync(f, 'a')); setTime(f, ms); };
// "The builder in `wt` has been silent for `min` minutes": its attempt's start, its activity mark and git's own files.
function silent(p, wt, min, ids = []) {
  const t = Date.now() - min * MIN;
  for (const id of ids) { const st = p.rec(id); for (const a of st.attempts) if (a.worktree === wt && !a.end) a.started = iso(Math.min(Date.parse(a.started), t)); fs.writeFileSync(p.file(id), JSON.stringify(st)); }
  setTime(markOf(p, wt), t);
  if (fs.existsSync(wt)) { const gd = sh(wt, 'git', ['rev-parse', '--absolute-git-dir']); for (const f of ['HEAD', 'index', 'logs/HEAD']) setTime(path.join(gd, f), t); }
}
const attempt = (o) => ({ n: 1, started: iso(Date.now()), night: null, host: HOST, worktree: '', branch: 'b', commonDir: '', base: '', sha: null, patches: null, print: null, landed: [], takeover: false, end: null, left: null, ...o });
const record = (id, attempts, more = {}) => ({ v: 1, id, legacy: false, attempts, checks: [], floor: 0, pass: null, needsUser: null, pending: null, ...more });
function craft(p, st) { fs.mkdirSync(path.dirname(p.file(st.id)), { recursive: true }); fs.writeFileSync(p.file(st.id), JSON.stringify(st, null, 1) + '\n'); fs.writeFileSync(path.join(p.state, 'tasks', '.upgraded'), '{}\n'); }
const common = (p) => fs.realpathSync(path.join(p.root, '.git'));

// ---------------------------------------------------------------- one task's life
test('start, build, hand in: the attempt is recorded with its place, and BUILT records the worktree\'s own HEAD and fingerprint', () => {
  const p = project(), a = p.wt('t1-a');
  const s = reg(a, ['start', 'T-1']);
  assert.equal(s.code, 0, s.out); assert.match(s.result, /^T-1 attempt 1 started \(.*t1-a, branch t1-a\)$/); assert.match(s.j.next, /status T-1 "🔧 BUILT"/);
  const one = p.rec('T-1').attempts[0];
  assert.deepEqual({ ...one, started: '' }, attempt({ started: '', worktree: a, branch: 't1-a', commonDir: common(p), base: p.base }));
  assert.equal(reg(a, ['start', 'T-1']).result, 'T-1 attempt 1 is already yours (t1-a, branch t1-a)');
  assert.equal(p.rec('T-1').attempts.length, 1, 'a second start from the same place changes nothing');
  const head = p.commit(a, 'app.txt', 'built\n');
  const b = reg(a, ['status', 'T-1', '🔧 BUILT sha 0000000 is what the builder typed']);
  assert.equal(b.code, 0, b.out);
  const built = p.rec('T-1').attempts[0];
  assert.equal(built.sha, head, 'from git, never from the row text'); assert.equal(built.patches.length, 1); assert.match(built.print, /^[0-9a-f]{12}$/); assert.equal(p.rec('T-1').pending, null);
  // BUILT again with no new commit: the same fingerprint. After a rebase onto a moved main: a new sha, the old patch still in the list.
  reg(a, ['status', 'T-1', '🔧 BUILT again']);
  assert.deepEqual(p.rec('T-1').attempts[0].patches, built.patches);
  p.commit(p.root, 'other.txt', 'main moved\n');
  sh(a, 'git', ['rebase', '-q', 'main']);
  assert.equal(reg(a, ['status', 'T-1', '🔧 BUILT rebased']).code, 0);
  const rebased = p.rec('T-1').attempts[0];
  assert.notEqual(rebased.sha, head); assert.ok(rebased.patches.includes(built.patches[0]), 'the patch-id survives the rebase');
  // show: the record under the row, and the same as data
  const show = reg(p.root, ['show', 'T-1']);
  assert.match(show.lines.at(-1), /^state: attempt 1 · .*t1-a, branch t1-a · started by day \d{4}-\d\d-\d\d \d\d:\d\d UTC · handed in [0-9a-f]{7}$/);
  assert.deepEqual({ ...show.j.task, holder: show.j.task.holder.branch }, { id: 'T-1', status: 'BUILT', attempt: 1, holder: 't1-a', sha: rebased.sha, parked: false, question: null, retryFrom: null, legacy: false });
});

test('a row sent back to OPEN ends a handed-in attempt: the next builder starts a new attempt at once, not a takeover', () => {
  const p = project(), a = p.wt('t1-a'), b = p.wt('t1-b');
  p.night();
  assert.equal(reg(a, ['start', 'T-1'], { night: true }).code, 0);
  p.commit(a, 'app.txt', 'wrong\n');
  assert.equal(reg(a, ['status', 'T-1', '🔧 BUILT'], { night: true }).code, 0);
  assert.equal(reg(b, ['start', 'T-1'], { night: true }).tag, '1 built', 'a built task is verified, not started again');
  const back = reg(p.root, ['status', 'T-1', '⬜ OPEN verifier BLOCK sha abc1234'], { night: true });
  assert.equal(back.code, 0, back.out); assert.match(back.j.next, /start T-1/);
  assert.equal(p.rec('T-1').attempts[0].end, 'returned');
  const again = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(again.code, 0, again.out);
  const [, two] = p.rec('T-1').attempts;
  assert.deepEqual([two.n, two.takeover, two.worktree], [2, false, b]);
  assert.equal(reg(a, ['append', 'T-1', '--text', 'a note from the first builder'], { night: true }).code, 0, 'an attempt that was sent back is not fenced');
});

// ---------------------------------------------------------------- the table of `start`
// Every row of the table at cmdStart, by day and overnight. Expected: "<exit>[ <reason>]".
const START = {
  //                                      by day            overnight
  'parked':                             ['3 parked',       '3 parked'],
  'after the stop time':                ['0',              '3 night-over'],
  'main checkout, no attempt':          ['0',              '1 main-checkout'],
  'worktree, no attempt':               ['0',              '0'],
  'the open attempt is mine':           ['0',              '0'],
  'row BUILT, another\'s':              ['1 built',        '1 built'],
  'row VERIFIED':                       ['1 not-open',     '1 not-open'],
  'row VOID':                           ['1 not-open',     '1 not-open'],
  'another\'s open attempt':            ['1 held',         '1 quiet-wait'],
  'another\'s open attempt, --reason':  ['0',              '1 quiet-wait'],
  'my attempt was replaced':            ['3 replaced',     '3 replaced'],
  'outside the project\'s checkouts':   ['1 no-place',     '1 no-place'],
};
test('start by table: every situation, by day and overnight', () => {
  const got = {};
  for (const [name] of Object.entries(START)) {
    got[name] = [false, true].map((night) => {
      const status = name.includes('BUILT') ? '🔧 BUILT sha abc1234' : name.includes('VERIFIED') ? '✅ VERIFIED verifier PASS' : name.includes('VOID') ? '✖ VOID dropped' : '⬜ OPEN';
      const p = project([status]), a = p.wt('t1-a'), b = p.wt('t1-b'), other = attempt({ worktree: a, branch: 't1-a', commonDir: common(p), base: p.base, night: night ? 1 : null });
      if (night) p.night({ stopIn: name === 'after the stop time' ? -60 : 8 * 3600 });
      const st = record('T-1', name.includes('another') ? [{ ...other, night: night ? p.night() : null }] : name.includes('mine') ? [{ ...other, worktree: b, branch: 't1-b' }]
        : name.includes('replaced') ? [{ ...other, worktree: b, end: 'superseded', left: { at: iso(Date.now()), head: p.base, own: [], why: 'quiet 31 min' } }, { ...other, n: 2, takeover: true }] : []);
      if (name === 'parked') st.needsUser = { why: 'builders-stopped', since: iso(Date.now()), question: 'Two builders stopped halfway. Reopen, or split the task?' };
      craft(p, st);
      const outside = path.join(p.dir, 'elsewhere'); fs.mkdirSync(outside);
      const from = name.startsWith('main') ? p.root : name.startsWith('outside') ? outside : b;
      const r = reg(from, ['start', 'T-1', ...(name.includes('--reason') ? ['--reason', 'the first session was closed'] : [])], { night, env: name.startsWith('outside') ? { CLOCKWORK_ROOT: p.root } : {} });
      if (r.code !== 0 && !name.includes('replaced')) assert.deepEqual(p.rec('T-1').attempts.length, st.attempts.length, `${name}: a refused start records no attempt`);
      return r.tag;
    });
  }
  assert.deepEqual(got, START);
});

// ---------------------------------------------------------------- the takeover table (overnight)
// Another worktree holds the open attempt. Rows: whose machine × how the attempt started × its worktree now.
// Columns: the task's takeover for this night is free | used. Expected: `start` from a fresh worktree.
const RETRY = {
  //                              takeover free       takeover used
  'same night fresh':           ['1 quiet-wait',     '1 quiet-wait'],
  'same night quiet':           ['0',                '3 parked'],
  'same night gone':            ['0',                '3 parked'],
  'same day fresh':             ['3 day-started',    '3 day-started'],
  'same day quiet':             ['3 day-started',    '3 day-started'],
  'same day gone':              ['3 day-started',    '3 day-started'],
  'same listed fresh':          ['1 quiet-wait',     '1 quiet-wait'],
  'same listed quiet':          ['0',                '3 parked'],
  'same listed gone':           ['0',                '3 parked'],
  'other night fresh':          ['3 other-host',     '3 other-host'],
  'other night quiet':          ['3 other-host',     '3 other-host'],
  'other night gone':           ['3 other-host',     '3 other-host'],
  'other day fresh':            ['3 other-host',     '3 other-host'],
  'other day quiet':            ['3 other-host',     '3 other-host'],
  'other day gone':             ['3 other-host',     '3 other-host'],
  'other listed fresh':         ['3 other-host',     '3 other-host'],
  'other listed quiet':         ['3 other-host',     '3 other-host'],
  'other listed gone':          ['3 other-host',     '3 other-host'],
};
// What `show` prints as its retry line before that start, from the main checkout.
const RETRY_LINE = {
  '1 quiet-wait': /^retry: from \d\d:\d\d \(builder 2 may still be working\)$/, '0': /^retry: may start now \((quiet 4\d min|folder gone)\)$/,
  '3 day-started': /^retry: no, started by day and not listed under "Continue overnight" in the plan$/, '3 other-host': /^retry: no, the attempt is another machine's$/,
  '3 parked': /^retry: used up \(1 of 1 this night\); builder 2 stopped \((quiet 4\d min|folder gone)\): the next start parks the task$/,
};
test('the takeover by table: machine × started by night, by day, by day and listed in the plan × worktree fresh, quiet, gone × takeover free or used', () => {
  const cells = Object.keys(RETRY).flatMap((k) => [0, 1].map((used) => ({ k, used, id: '' })));
  const p = project(cells.map(() => '⬜ OPEN')), fresh = p.wt('t-fresh'), quiet = p.wt('t-quiet'), fresh2 = p.wt('t-new'), gone = path.join(p.dir, 't-gone');
  cells.forEach((c, i) => { c.id = `T-${i + 1}`; });
  const night = p.night({ plan: `Continue overnight (tasks started by day): ${cells.filter((c) => c.k.includes('listed')).map((c) => c.id).join(', ')}\n` });
  touch(markOf(p, fresh)); touch(markOf(p, quiet)); touch(path.join(p.state, 'night', 'tick'));
  for (const c of cells) {
    const [host, started, wt] = c.k.split(' ');
    const open = attempt({ n: 2, host: host === 'same' ? HOST : 'another-machine.invalid', night: started === 'night' ? night : null, worktree: { fresh, quiet, gone }[wt], branch: `t-${wt}`, commonDir: common(p), base: p.base,
      started: iso(Date.now() - (wt === 'fresh' ? 0 : 45 * MIN)) });
    craft(p, record(c.id, [attempt({ n: 1, worktree: path.join(p.dir, 'long-gone'), commonDir: common(p), base: p.base, night, takeover: !!c.used, end: 'returned' }), open]));
  }
  silent(p, quiet, 45);
  const got = {}, wrongLine = [];
  for (const c of cells) {
    const before = fs.readFileSync(p.file(c.id), 'utf8'), want = RETRY[c.k][c.used];
    const line = reg(p.root, ['show', c.id], { night: true }).lines.at(-1);
    const wantLine = c.used && want !== '3 parked' ? /^retry: used up \(1 of 1 this night\)$/ : RETRY_LINE[want];
    if (!wantLine.test(line)) wrongLine.push(`${c.k} ${c.used ? 'used' : 'free'}: ${line}`);
    assert.equal(fs.readFileSync(p.file(c.id), 'utf8'), before, 'show writes nothing');
    const r = reg(fresh2, ['start', c.id], { night: true });
    (got[c.k] ||= [])[c.used] = r.tag;
    const st = p.rec(c.id);
    if (r.tag === '0') { assert.deepEqual([st.attempts.length, st.attempts[2].takeover, st.attempts[2].night, st.attempts[1].end], [3, true, night, 'superseded'], c.k); assert.match(p.row(c.id), /⬜ OPEN · attempt 3 started · attempt 2 \(branch t-\w+\) replaced: (quiet 4\d min|folder gone) \|$/); }
    else if (r.tag === '3 parked') { assert.equal(st.needsUser.why, 'builders-stopped', c.k); assert.equal(st.attempts[1].end, 'stopped'); assert.match(p.row(c.id), /\| ⏸ PARKED needs the user: 1 builder stopped halfway \(branch t-(quiet|gone) is left for you\)\. Reopen, or split the task\? \|$/); }
    else { assert.equal(fs.readFileSync(p.file(c.id), 'utf8'), before, `${c.k}: a refused start writes nothing`); assert.match(p.row(c.id), /\| ⬜ OPEN \|$/); }
  }
  assert.deepEqual(got, RETRY);
  assert.deepEqual(wrongLine, []);
  assert.equal(reg(p.root, ['check']).code, 0);
});

// ---------------------------------------------------------------- who may write
// A `status` or `append` on a task with an open attempt held by worktree A. Columns: by day, by day with --reason,
// overnight. Expected: "<exit>[:<reason>]".
const WHO = ['the holder', 'another worktree', 'the main checkout', 'a replaced worktree'];
const HOLDER = {
  //                    the holder    another worktree                    the main checkout                   a replaced worktree
  'OPEN→BUILT':       ['0 0 0',      '1:not-holder 0 3:not-holder',      '1:not-holder 0 3:not-holder',      '3:replaced 3:replaced 3:replaced'],
  'BUILT→BUILT':      ['0 0 0',      '1:not-holder 0 3:not-holder',      '1:not-holder 0 3:not-holder',      '3:replaced 3:replaced 3:replaced'],
  'BUILT→OPEN':       ['0 0 0',      '0 0 0',                            '0 0 0',                            '3:replaced 3:replaced 3:replaced'],
  'OPEN→VERIFYING':   ['0 0 0',      '0 0 0',                            '0 0 0',                            '3:replaced 3:replaced 3:replaced'],
  'BUILT→VERIFYING':  ['0 0 0',      '0 0 0',                            '0 0 0',                            '3:replaced 3:replaced 3:replaced'],
  'OPEN→PARKED':      ['0 0 0',      '0 0 0',                            '0 0 0',                            '3:replaced 3:replaced 3:replaced'],
  'append':           ['0 0 0',      '0 0 0',                            '0 0 0',                            '3:replaced 3:replaced 3:replaced'],
};
test('who may write, by table: move × who × by day, with --reason, overnight', () => {
  const cells = Object.keys(HOLDER).flatMap((move) => WHO.flatMap((who, w) => ['day', 'reason', 'night'].map((when) => ({ move, who, w, when, id: '' }))));
  const p = project(cells.map((c) => (c.move.startsWith('BUILT') ? '🔧 BUILT sha abc1234' : '⬜ OPEN')));
  const a = p.wt('t-a'), b = p.wt('t-b'), old = p.wt('t-old'), head = p.commit(a, 'app.txt', 'built\n');
  const TEXT = { BUILT: '🔧 BUILT handed in', OPEN: '⬜ OPEN sent back', VERIFYING: '🔎 VERIFYING', PARKED: '⏸ PARKED waits for the client' };
  const got = {};
  for (const [i, c] of cells.entries()) {
    c.id = `T-${i + 1}`;
    const handedIn = c.move.startsWith('BUILT');
    craft(p, record(c.id, [attempt({ worktree: old, branch: 't-old', commonDir: common(p), base: p.base, end: 'superseded', left: { at: iso(Date.now()), head: p.base, own: [], why: 'quiet 31 min' } }),
      attempt({ n: 2, takeover: true, worktree: a, branch: 't-a', commonDir: common(p), base: p.base, sha: handedIn ? p.base : null })]));
    const before = [p.row(c.id), fs.readFileSync(p.file(c.id), 'utf8')];
    const args = c.move === 'append' ? ['append', c.id, '--text', 'a note'] : ['status', c.id, TEXT[c.move.split('→')[1]]];
    const r = reg([a, b, p.root, old][c.w], [...args, ...(c.when === 'reason' ? ['--reason', 'the user said so'] : [])], { night: c.when === 'night' });
    ((got[c.move] ||= [])[c.w] ||= []).push(r.tag.replace(' ', ':'));
    const st = p.rec(c.id), open = st.attempts[1], to = c.move.split('→')[1];
    if (r.code !== 0) assert.deepEqual([p.row(c.id), fs.readFileSync(p.file(c.id), 'utf8')], before, `${c.move} by ${c.who} (${c.when}): a refusal changes neither file`);
    else if (to === 'BUILT') assert.deepEqual([open.sha, st.pending], [head, null], `${c.move} by ${c.who} (${c.when}): the commit recorded is the holder's worktree HEAD, whoever wrote`);
    else if (c.move === 'BUILT→OPEN') assert.equal(open.end, 'returned', `${c.move} by ${c.who} (${c.when})`);
    else assert.equal(fs.readFileSync(p.file(c.id), 'utf8'), before[1], `${c.move} by ${c.who} (${c.when}): the record is untouched`);
    if (r.code === 0 && c.when === 'reason' && c.move !== 'append') assert.match(p.row(c.id), /· the user said so \|$/);
  }
  assert.deepEqual(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v.map((x) => x.join(' '))])), HOLDER);
});

test('with no attempt open: OPEN → BUILT is refused with the start command, by day, with --reason and overnight; a legacy BUILT row takes a note from anyone', () => {
  const p = project(['⬜ OPEN', '🔧 BUILT sha abc1234', '⬜ OPEN']), a = p.wt('t-a');
  for (const [from, opts, extra] of [[a, {}, []], [p.root, {}, ['--reason', 'no time for start']], [a, { night: true }, []]]) {
    const r = reg(from, ['status', 'T-1', '🔧 BUILT', ...extra], opts);
    assert.equal(r.tag, '1 no-attempt', r.out); assert.match(r.j.next, /^registry\.mjs start T-1/); assert.match(p.row('T-1'), /\| ⬜ OPEN \|$/);
  }
  assert.equal(p.rec('T-2').legacy, true, 'the upgrade pass marked the row that was already BUILT');
  assert.equal(reg(p.root, ['status', 'T-2', '🔧 BUILT a note'], { night: true }).code, 0);
  assert.equal(reg(a, ['status', 'T-2', '🔎 VERIFYING']).code, 0);
  // the plain-text answer carries the same NEXT line
  const plain = spawnSync(process.execPath, [TOOL, 'status', 'T-3', '🔧 BUILT'], { cwd: a, env: ENV, encoding: 'utf8' });
  assert.match(plain.stdout, /\nNEXT: registry\.mjs start T-3 .*\nERR T-3: no attempt is open/);
});

// ---------------------------------------------------------------- a builder that stops halfway
test('a builder stops after its first commit: wait with a time, then one takeover in a fresh worktree; the old worktree can no longer write', () => {
  const p = project(), a = p.wt('t1-a'), b = p.wt('t1-b');
  const night = p.night();
  assert.equal(reg(a, ['start', 'T-1'], { night: true }).code, 0);
  const own = p.commit(a, 'app.txt', 'first piece\n');
  touch(markOf(p, a)); touch(path.join(p.state, 'night', 'tick'));
  const wait = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(wait.tag, '1 quiet-wait'); const at = /A retry may start at (\d\d:\d\d)/.exec(wait.j.error.message)?.[1]; assert.ok(at, wait.j.error.message);
  const show = reg(p.root, ['show', 'T-1'], { night: true });
  assert.equal(show.lines.at(-1), `retry: from ${at} (builder 1 may still be working)`, 'show prints the same time, from the main session');
  assert.ok(Math.abs(Date.parse(show.j.task.retryFrom) - (Date.now() + 30 * MIN)) < 2 * MIN);
  // git's own files are a clock too: the mark is old, but the builder committed a minute ago
  { const st = p.rec('T-1'); st.attempts[0].started = iso(Date.now() - 45 * MIN); fs.writeFileSync(p.file('T-1'), JSON.stringify(st)); }
  setTime(markOf(p, a), Date.now() - 45 * MIN);
  assert.equal(reg(b, ['start', 'T-1'], { night: true }).tag, '1 quiet-wait', 'started 45 minutes ago, its mark 45 minutes old, but it committed a minute ago: a builder whose calls set no mark is still seen through its commits');
  silent(p, a, 34, ['T-1']);
  assert.equal(reg(p.root, ['show', 'T-1'], { night: true }).lines.at(-1), 'retry: may start now (quiet 34 min)');
  const take = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(take.code, 0, take.out); assert.equal(take.result, 'T-1 attempt 2 started: took over from attempt 1 (quiet 34 min); its branch t1-a is left for the user');
  const [one, two] = p.rec('T-1').attempts;
  assert.deepEqual([one.end, one.left.head, one.left.own, one.left.why], ['superseded', own, [own], 'quiet 34 min']);
  assert.deepEqual([two.n, two.takeover, two.night, two.worktree, two.base], [2, true, night, b, p.base]);
  assert.match(p.row('T-1'), /\| ⬜ OPEN · attempt 2 started · attempt 1 \(branch t1-a\) replaced: quiet 34 min \|$/);
  // the fence: every write from the old worktree, by day and overnight
  for (const night2 of [true, false]) for (const args of [['status', 'T-1', '🔧 BUILT late report'], ['append', 'T-1', '--text', 'late note'], ['start', 'T-1'], ['start', 'T-1', '--reason', 'it is mine'], ['status', 'T-1', '⏸ PARKED']]) {
    const r = reg(a, args, { night: night2 });
    assert.equal(r.tag, '3 replaced', `${args.join(' ')}: ${r.out}`); assert.match(r.j.error.message, /your attempt was replaced by a new builder; stop and report/);
  }
  assert.doesNotMatch(p.row('T-1'), /late/);
  assert.equal(reg(p.root, ['append', 'T-1', '--text', 'a note from the main session'], { night: true }).code, 0, 'the main checkout is never fenced');
  p.commit(b, 'app.txt', 'done\n');
  assert.equal(reg(b, ['status', 'T-1', '🔧 BUILT'], { night: true }).code, 0);
  assert.deepEqual(reg(p.root, ['show', 'T-1'], { night: true }).lines.slice(1).map((l) => l.replace(/started overnight .* UTC/, 'started overnight').replace(/[0-9a-f]{7}$/, 'SHA')),
    ['state: attempt 1 (branch t1-a) replaced: quiet 34 min; 1 commit(s) of its own, left for the user', 'state: attempt 2 (took over) · t1-b, branch t1-b · started overnight · handed in SHA']);
});

// left.own: what a replaced attempt made itself. Rows: what the old branch held; expected: its own commits.
test('what a replaced attempt leaves, by case: no commit, one commit, the main branch pulled in, the worktree removed, the branch gone too', () => {
  const cases = {
    'stopped before its first commit': { make: () => [], own: 0, head: 'base' },
    'one commit of its own': { make: (p, a) => [p.commit(a, 'app.txt', 'one\n')], own: 1, head: 'tip' },
    'pulled in the main branch': { make: (p, a) => { const c1 = p.commit(a, 'app.txt', 'one\n'); p.commit(p.root, 'main.txt', 'main moved\n'); sh(a, 'git', ['merge', '-q', '--no-edit', 'main']); return [sh(a, 'git', ['rev-parse', 'HEAD']), c1]; }, own: 2, head: 'tip' },
    'the worktree removed, the branch kept': { make: (p, a) => { const c = p.commit(a, 'app.txt', 'one\n'); p.g('worktree', 'remove', '--force', a); return [c]; }, own: 1, head: 'tip', why: 'folder gone' },
    'the folder deleted by hand': { make: (p, a) => { const c = p.commit(a, 'app.txt', 'one\n'); fs.rmSync(a, { recursive: true, force: true }); return [c]; }, own: 1, head: 'tip', why: 'folder gone' },
    'worktree and branch both gone': { make: (p, a) => { p.commit(a, 'app.txt', 'one\n'); p.g('worktree', 'remove', '--force', a); p.g('branch', '-q', '-D', 't1-a'); return []; }, own: 0, head: 'base', why: 'folder gone' },
  };
  for (const [name, c] of Object.entries(cases)) {
    const p = project(), a = p.wt('t1-a');
    p.night();
    assert.equal(reg(a, ['start', 'T-1'], { night: true }).code, 0, name);
    const own = c.make(p, a), tip = own[0];
    if (fs.existsSync(a)) silent(p, a, 40, ['T-1']);
    const b = p.wt('t1-b'); // made after main moved: a fresh worktree from the new base
    const r = reg(b, ['start', 'T-1'], { night: true });
    assert.equal(r.code, 0, `${name}: ${r.out}`);
    const left = p.rec('T-1').attempts[0].left;
    assert.deepEqual([left.own.length, left.head, left.why], [c.own, c.head === 'base' ? p.base : tip, c.why || 'quiet 40 min'], name);
    assert.deepEqual([...left.own].sort(), [...own].sort(), `${name}: only its own commits (the main branch's commits it pulled in are not listed)`);
  }
});

test('a takeover needs a fresh worktree: one that holds the old attempt\'s commits is refused; with no commits there is nothing to hold', () => {
  const p = project(['⬜ OPEN', '⬜ OPEN']), a = p.wt('t1-a'), c = p.wt('t2-a');
  p.night();
  reg(a, ['start', 'T-1'], { night: true }); reg(c, ['start', 'T-2'], { night: true });
  p.commit(a, 'app.txt', 'one\n');
  const onTop = p.wt('t1-b', 't1-a'), same = p.wt('t2-b');
  silent(p, a, 40, ['T-1']); silent(p, c, 40, ['T-2']);
  const r = reg(onTop, ['start', 'T-1'], { night: true });
  assert.equal(r.tag, '1 not-fresh', r.out); assert.equal(p.rec('T-1').attempts.length, 1);
  assert.equal(reg(onTop, ['start', 'T-1', '--reason', 'continue from its work']).tag, '1 not-fresh', 'by day too');
  assert.equal(reg(same, ['start', 'T-2'], { night: true }).code, 0, 'the old builder made no commit: every worktree holds its base, and that is fine');
  assert.deepEqual(p.rec('T-2').attempts[0].left.own, []);
});

test('the per-night cap: a second stopped builder parks the task with the question; a relaunch in the same night gets no new retry; limits come from clockwork.json', () => {
  const p = project(['⬜ OPEN', '⬜ OPEN'], { config: { tasks: { takeoverLimit: 2, quietMinutes: 10 } } }), wts = ['a', 'b', 'c', 'd'].map((n) => p.wt(`t1-${n}`));
  const night = p.night();
  const next = (i, quietMin) => { silent(p, wts[i - 1], quietMin, ['T-1']); return reg(wts[i], ['start', 'T-1'], { night: true }); };
  assert.equal(reg(wts[0], ['start', 'T-1'], { night: true }).code, 0);
  assert.equal(next(1, 9).tag, '1 quiet-wait', 'quietMinutes 10: 9 minutes is not enough');
  assert.equal(next(1, 11).code, 0, 'quietMinutes 10');
  assert.equal(next(2, 11).code, 0, 'takeoverLimit 2: a second takeover');
  assert.equal(reg(p.root, ['show', 'T-1'], { night: true }).lines.at(-1), 'retry: used up (2 of 2 this night)');
  const waits = next(3, 5);
  assert.equal(waits.tag, '1 quiet-wait'); assert.match(waits.j.error.message, /has used its 2 takeover\(s\) this night: if it is still quiet at \d\d:\d\d, start parks it/);
  assert.match(p.row('T-1'), /\| ⬜ OPEN /, 'not parked while its builder may still be working');
  // a relaunch in the same night (a new launch record, the same stop time) hands out nothing new
  fs.writeFileSync(path.join(p.state, 'overnight-limits.json'), JSON.stringify({ launchCap: 20, stopEpoch: night, startEpoch: Math.floor(Date.now() / 1000) }) + '\n');
  const parked = next(3, 12);
  assert.equal(parked.tag, '3 parked', parked.out);
  const st = p.rec('T-1');
  assert.equal(st.needsUser.question, '3 builders stopped halfway (branches t1-a, t1-b, t1-c are left for you). Reopen, or split the task?');
  assert.deepEqual(st.attempts.map((x) => x.end), ['superseded', 'superseded', 'stopped']);
  assert.match(p.row('T-1'), /\| ⏸ PARKED needs the user: 3 builders stopped halfway \(branches t1-a, t1-b, t1-c are left for you\)\. Reopen, or split the task\? · attempt 2 started · /);
  assert.equal(reg(wts[3], ['start', 'T-1'], { night: true }).tag, '3 parked'); assert.equal(reg(wts[3], ['start', 'T-1', '--reason', 'try again']).tag, '3 parked', 'by day too, until the user reopens');
  assert.equal(reg(p.root, ['show', 'T-1']).lines[1], `state: parked, needs the user: ${st.needsUser.question}`);
  // limits outside their range fall back to the defaults: 1 takeover, 30 quiet minutes
  for (const tasks of [{ takeoverLimit: 0, quietMinutes: 5 }, { takeoverLimit: 11, quietMinutes: 121 }, { takeoverLimit: '2', quietMinutes: 12.5 }, 'x']) {
    const q = project(['⬜ OPEN'], { config: { tasks } }), [x, y, z] = ['x', 'y', 'z'].map((n) => q.wt(`t1-${n}`));
    q.night(); reg(x, ['start', 'T-1'], { night: true });
    silent(q, x, 29, ['T-1']); assert.equal(reg(y, ['start', 'T-1'], { night: true }).tag, '1 quiet-wait', JSON.stringify(tasks));
    silent(q, x, 31, ['T-1']); assert.equal(reg(y, ['start', 'T-1'], { night: true }).code, 0, JSON.stringify(tasks));
    silent(q, y, 31, ['T-1']); assert.equal(reg(z, ['start', 'T-1'], { night: true }).tag, '3 parked', JSON.stringify(tasks));
    assert.equal(q.rec('T-1').needsUser.question, 'Two builders stopped halfway (branches t1-x, t1-y are left for you). Reopen, or split the task?');
  }
});

test('a night that slept: the wake-up time is stored, and no builder is replaced in the quiet time after it', async () => {
  const p = project(), a = p.wt('t1-a'), b = p.wt('t1-b');
  p.night();
  reg(a, ['start', 'T-1'], { night: true });
  silent(p, a, 180, ['T-1']);
  const tick = path.join(p.state, 'night', 'tick'), wake = path.join(p.state, 'night', 'wake');
  touch(tick, Date.now() - 180 * MIN); // the whole night was silent for 3 hours: the usage limit
  const r = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(r.tag, '1 quiet-wait', r.out);
  assert.ok(Date.now() - fs.statSync(wake).mtimeMs < 5000, 'the wake-up time is stored'); assert.ok(Date.now() - fs.statSync(tick).mtimeMs < 5000);
  assert.ok(Math.abs(Date.parse(reg(p.root, ['show', 'T-1'], { night: true }).j.task.retryFrom) - (Date.now() + 30 * MIN)) < 2 * MIN, 'a full 30 minutes from the wake-up');
  setTime(wake, Date.now() - 29 * MIN); assert.equal(reg(b, ['start', 'T-1'], { night: true }).tag, '1 quiet-wait');
  setTime(wake, Date.now() - 31 * MIN);
  const take = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(take.code, 0, take.out); assert.equal(p.rec('T-1').attempts[0].left.why, 'quiet 31 min', 'counted from the wake-up, not from the 3 hours');
  // the guards' mark sets the wake-up time the same way, and leaves it alone while the night is awake
  const { nightMark } = await import(pathToFileURL(TOOL).href);
  fs.rmSync(wake); touch(tick, Date.now() - 31 * MIN);
  assert.equal(nightMark(p.root, a), true); assert.ok(fs.existsSync(wake), 'a guard call after 31 silent minutes stores the wake-up');
  const was = fs.statSync(wake).mtimeMs; setTime(wake, was - 5000); touch(tick, Date.now() - 20 * MIN);
  nightMark(p.root, a); assert.ok(Math.abs(fs.statSync(wake).mtimeMs - (was - 5000)) < 10, '20 quiet minutes are not a sleep');
});

test('day work is opt-in: the night leaves a task started by day exactly as it was, unless the plan lists it', () => {
  const p = project(['⬜ OPEN', '⬜ OPEN', '⬜ OPEN']), mine = p.wt('day-work'), b = p.wt('t-b');
  for (const id of ['T-1', 'T-2', 'T-3']) assert.equal(reg(mine, ['start', id]).code, 0);
  silent(p, mine, 600, ['T-1', 'T-2', 'T-3']);
  const before = ['T-1', 'T-2'].map((id) => [p.row(id), fs.readFileSync(p.file(id), 'utf8')]);
  p.night({ plan: 'Continue overnight (tasks started by day): none\n' });
  const r = reg(b, ['start', 'T-1'], { night: true });
  assert.equal(r.tag, '3 day-started'); assert.match(r.j.error.message, /started by day, not yours to continue/);
  p.night({ plan: '' }); // no line at all counts as none
  assert.equal(reg(b, ['start', 'T-2'], { night: true }).tag, '3 day-started');
  fs.rmSync(path.join(p.root, 'PM', 'overnight', 'OVERNIGHT-PLAN.md')); // no plan file at all
  assert.equal(reg(b, ['start', 'T-2'], { night: true }).tag, '3 day-started');
  assert.deepEqual(['T-1', 'T-2'].map((id) => [p.row(id), fs.readFileSync(p.file(id), 'utf8')]), before, 'not parked, not counted, not touched');
  const night = p.night({ plan: '- Continue overnight (tasks started by day): T-3 (the user: carry on with it tonight)\n' });
  const take = reg(b, ['start', 'T-3'], { night: true });
  assert.equal(take.code, 0, take.out);
  assert.deepEqual([p.rec('T-3').attempts[1].takeover, p.rec('T-3').attempts[1].night, p.rec('T-3').attempts[0].left.why], [true, night, 'quiet 600 min']);
  // opted in, but the user worked on it 5 minutes ago: the quiet time counts from the attempt's own clocks
  const q = project(), day = q.wt('day-work'), nb = q.wt('t-b');
  reg(day, ['start', 'T-1']); q.night({ plan: 'Continue overnight (tasks started by day): T-1\n' });
  assert.equal(reg(nb, ['start', 'T-1'], { night: true }).tag, '1 quiet-wait');
});

// ---------------------------------------------------------------- concurrency and crashes
const regAsync = (cwd, args, env = {}) => new Promise((done) => {
  const c = spawn(process.execPath, [TOOL, ...args, '--json'], { cwd, env: { ...ENV, ...env } }); let out = '';
  c.stdout.on('data', (d) => { out += d; }); c.on('close', (code) => { let j = {}; try { j = JSON.parse(out.trim().split('\n').at(-1)); } catch { /* crash */ } done({ code, j, out }); });
});
test('four builders at once: one start wins a task, the others are told who holds it; four tasks started and handed in at once lose no write', async () => {
  const p = project(['⬜ OPEN', '⬜ OPEN', '⬜ OPEN', '⬜ OPEN', '⬜ OPEN']), wts = [1, 2, 3, 4].map((n) => p.wt(`t-${n}`));
  const race = await Promise.all(wts.map((w) => regAsync(w, ['start', 'T-5'])));
  assert.deepEqual(race.map((r) => r.code).sort(), [0, 1, 1, 1], JSON.stringify(race.map((r) => r.out)));
  assert.deepEqual(race.filter((r) => r.code === 1).map((r) => r.j.error.reason), ['held', 'held', 'held']);
  assert.equal(p.rec('T-5').attempts.length, 1); assert.equal(p.rec('T-5').attempts[0].worktree, wts[race.findIndex((r) => r.code === 0)]);
  const starts = await Promise.all(wts.map((w, i) => regAsync(w, ['start', `T-${i + 1}`])));
  assert.deepEqual(starts.map((r) => r.code), [0, 0, 0, 0], 'no exit 4: every start waited for the lock');
  const heads = wts.map((w, i) => p.commit(w, `f${i}.txt`, 'done\n'));
  const built = await Promise.all(wts.flatMap((w, i) => [regAsync(w, ['status', `T-${i + 1}`, `🔧 BUILT by builder ${i + 1}`]), regAsync(p.root, ['append', `T-${i + 1}`, '--text', `note ${i + 1} from the main session`])]));
  assert.deepEqual(built.map((r) => r.code), Array(8).fill(0), JSON.stringify(built.filter((r) => r.code).map((r) => r.out)));
  for (const [i, head] of heads.entries()) {
    assert.equal(p.rec(`T-${i + 1}`).attempts[0].sha, head); assert.equal(p.rec(`T-${i + 1}`).pending, null);
    assert.match(p.row(`T-${i + 1}`), new RegExp(`BUILT by builder ${i + 1}`)); assert.match(p.row(`T-${i + 1}`), new RegExp(`note ${i + 1} from the main session`));
  }
  assert.equal(reg(p.root, ['check']).code, 0);
  assert.deepEqual(fs.readdirSync(path.join(p.state, 'tasks')).filter((f) => f.includes('.tmp-')), [], 'no temp file is left');
});

test('a crash between the two writes is finished by the next command on that task; a row someone changed in between is left alone', () => {
  // hand-in: the record is written, the row is not
  const p = project(['⬜ OPEN', '⬜ OPEN', '⬜ OPEN']), a = p.wt('t-a'), b = p.wt('t-b');
  for (const id of ['T-1', 'T-2', 'T-3']) reg(a, ['start', id]);
  const head = p.commit(a, 'app.txt', 'done\n');
  const crash = reg(a, ['status', 'T-1', '🔧 BUILT handed in'], { env: { CLOCKWORK_REGISTRY_FAULT: 'task-after-state' } });
  assert.equal(crash.code, 2, crash.out);
  assert.match(p.row('T-1'), /\| ⬜ OPEN \|$/); assert.deepEqual([p.rec('T-1').attempts[0].sha, p.rec('T-1').pending], [head, { from: '⬜ OPEN', to: '🔧 BUILT handed in' }]);
  assert.equal(reg(p.root, ['show', 'T-1']).code, 0, 'a read finishes nothing');
  assert.match(p.row('T-1'), /\| ⬜ OPEN \|$/);
  assert.equal(reg(p.root, ['append', 'T-1', '--text', 'the next command']).code, 0);
  assert.match(p.row('T-1'), /\| 🔧 BUILT handed in · the next command \|$/); assert.equal(p.rec('T-1').pending, null);
  // the row is written, the record not settled: nothing is written twice
  assert.equal(reg(a, ['status', 'T-2', '🔧 BUILT handed in'], { env: { CLOCKWORK_REGISTRY_FAULT: 'task-after-row' } }).code, 2);
  assert.match(p.row('T-2'), /\| 🔧 BUILT handed in \|$/); assert.notEqual(p.rec('T-2').pending, null);
  assert.equal(reg(a, ['status', 'T-2', '🔧 BUILT once more']).code, 0);
  assert.match(p.row('T-2'), /\| 🔧 BUILT once more handed in \|$/); assert.equal(p.rec('T-2').pending, null);
  // a takeover that crashed: the row gets its segment from the next command, and the new builder holds the task
  silent(p, a, 40, ['T-3']); p.night({ plan: 'Continue overnight (tasks started by day): T-3\n' });
  assert.equal(reg(b, ['start', 'T-3'], { night: true, env: { CLOCKWORK_REGISTRY_FAULT: 'task-after-state' } }).code, 2);
  assert.match(p.row('T-3'), /\| ⬜ OPEN \|$/); assert.equal(p.rec('T-3').attempts.length, 2);
  const again = reg(b, ['start', 'T-3'], { night: true });
  assert.equal(again.result, 'T-3 attempt 2 is already yours (t-b, branch t-b)');
  assert.match(p.row('T-3'), /\| ⬜ OPEN · attempt 2 started · attempt 1 \(branch t-a\) replaced: quiet 40 min \|$/);
  // someone wrote the row between the crash and the next command: their text stays, the half-done change is dropped
  const q = project(), qa = q.wt('t-a');
  reg(qa, ['start', 'T-1']); q.commit(qa, 'app.txt', 'done\n');
  reg(qa, ['status', 'T-1', '🔧 BUILT handed in'], { env: { CLOCKWORK_REGISTRY_FAULT: 'task-after-state' } });
  const tasks = path.join(q.root, '.claude', 'TASKS.md');
  fs.writeFileSync(tasks, fs.readFileSync(tasks, 'utf8').replace('| ⬜ OPEN |', '| ⬜ OPEN edited by hand |'));
  assert.equal(reg(q.root, ['append', 'T-1', '--text', 'a note']).code, 0);
  assert.match(q.row('T-1'), /\| ⬜ OPEN edited by hand · a note \|$/); assert.equal(q.rec('T-1').pending, null);
});

// ---------------------------------------------------------------- the upgrade, and records that cannot be used
test('the upgrade: the first task command writes a record for every task row and the stamp; only then is a built row legacy; a parked row stays parked', () => {
  const p = project(['⬜ OPEN', '🔧 BUILT sha abc1234', '⏸ PARKED waits for the client', '✅ VERIFIED verifier PASS', '🔎 VERIFYING', '🚀 LIVE-UNVERIFIED shipped on the user\'s say-so', '✖ VOID dropped', 'in progress']), a = p.wt('t-a');
  assert.equal(reg(p.root, ['show', 'T-1']).code, 0); assert.equal(reg(p.root, ['list', 'T']).code, 0);
  assert.equal(fs.existsSync(path.join(p.state, 'tasks')), false, 'reading writes nothing');
  assert.equal(reg(p.root, ['append', 'T-1', '--text', 'the first task command']).code, 0);
  const stamp = JSON.parse(fs.readFileSync(path.join(p.state, 'tasks', '.upgraded'), 'utf8'));
  assert.equal(stamp.format, 1); assert.ok(Date.parse(stamp.at) > 0);
  assert.deepEqual(Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, [p.rec(`T-${n}`).legacy, p.rec(`T-${n}`).needsUser?.why || null]])),
    { 1: [false, null], 2: [true, null], 3: [false, 'parked-before'], 4: [false, null], 5: [true, null], 6: [true, null], 7: [false, null], 8: [false, null] });
  assert.equal(fs.readFileSync(path.join(p.root, '.claude', 'TASKS.md'), 'utf8').split('\n').filter((l) => /^\| T-[2-8] /.test(l)).length, 7, 'no other row was touched');
  // parked before the upgrade: parked through start, by day and overnight
  for (const night of [false, true]) { const r = reg(a, ['start', 'T-3'], { night }); assert.equal(r.tag, '3 parked'); assert.match(r.j.error.message, /Parked before the tool kept state: see the row\. Reopen, or void it\?/); }
  // after the stamp nothing is legacy: a record that went missing starts from the row, and a parked row's is parked again
  fs.rmSync(p.file('T-2')); fs.rmSync(p.file('T-3'));
  assert.equal(reg(p.root, ['append', 'T-2', '--text', 'a note']).code, 0); assert.equal(reg(p.root, ['append', 'T-3', '--text', 'a note']).code, 0);
  assert.equal(p.rec('T-2').legacy, false, 'a BUILT row whose record was deleted is not legacy');
  assert.equal(p.rec('T-3').needsUser.why, 'parked-before', 'deleting a parked task\'s record does not un-park it');
  assert.equal(reg(a, ['start', 'T-3']).tag, '3 parked');
  assert.equal(reg(a, ['start', 'T-2']).tag, '1 built', 'no attempt and no hand-in: nothing to start on a BUILT row');
  // a row minted later gets its record with it
  const m = reg(p.root, ['mint', 'T', '--title', 'new']);
  assert.equal(m.result, 'T-9'); assert.deepEqual([p.rec('T-9').legacy, p.rec('T-9').attempts], [false, []]);
});

test('not a git project: no record is kept, start says so, and BUILT needs no start; a non-task row never gets a record', () => {
  const p = project(['⬜ OPEN'], { git: false });
  assert.equal(reg(p.root, ['start', 'T-1']).result, 'T-1 (not a git project: no attempt is recorded, any session may set 🔧 BUILT)');
  assert.equal(reg(p.root, ['status', 'T-1', '🔧 BUILT'], { night: true }).code, 0);
  assert.equal(fs.existsSync(path.join(p.state, 'tasks')), false);
  assert.match(reg(p.root, ['reopen', 'T-1', '--reason', 'x']).j.error.message, /nothing to reopen: this project is not a git checkout/);
  const q = project(['⬜ OPEN']);
  fs.writeFileSync(path.join(q.root, '.claude', 'OPEN-ASKS.md'), '# OPEN ASKS\n> **ID counter — next free: `A-2`**\n\n## Open\n| ID | Ask | Status |\n|---|---|---|\n| A-1 | an ask | ⬜ OPEN |\n');
  assert.equal(reg(q.root, ['status', 'A-1', '🔧 BUILT']).code, 0); assert.equal(reg(q.root, ['start', 'A-1']).code, 1);
  assert.equal(fs.existsSync(path.join(q.state, 'tasks')), false);
});

test('a git that does not answer in time is not "not a git project": the command stops with exit 4 and writes nothing', { skip: process.platform === 'win32' ? 'the slow git stand-in is a shell script' : false }, () => {
  const p = project(), bin = path.join(p.dir, 'bin'), real = sh(p.root, 'sh', ['-c', 'command -v git']);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in *"--show-toplevel --git-common-dir"*) sleep 12;; esac\nexec "${real}" "$@"\n`); fs.chmodSync(path.join(bin, 'git'), 0o755);
  const r = reg(p.root, ['status', 'T-1', '🔧 BUILT'], { env: { PATH: `${bin}${path.delimiter}${ENV.PATH}` } });
  assert.equal(r.code, 4, r.out); assert.equal(r.j.error.code, 'busy'); assert.match(r.j.error.message, /git did not answer in time/);
  assert.match(p.row('T-1'), /\| ⬜ OPEN \|$/, 'no hand-in without a record');
});

test('a record that cannot be used is never overwritten: exit 1 by day, exit 3 overnight, for that task only; check names it; reopen moves it aside', () => {
  const p = project(['⬜ OPEN', '⬜ OPEN', '⬜ OPEN', '⬜ OPEN']), a = p.wt('t-a');
  reg(a, ['start', 'T-4']);
  const bad = { 'T-1': '{ not json', 'T-2': JSON.stringify({ ...record('T-2', []), v: 2 }), 'T-3': JSON.stringify(record('T-9', [])) };
  for (const [id, text] of Object.entries(bad)) fs.writeFileSync(p.file(id), text);
  for (const id of Object.keys(bad)) for (const [args, from] of [[['start', id], a], [['status', id, '🔎 VERIFYING'], p.root], [['append', id, '--text', 'x'], p.root]]) {
    assert.equal(reg(from, args).tag, '1 state-corrupt', `${args.join(' ')} by day`); assert.equal(reg(from, args, { night: true }).tag, '3 state-corrupt', `${args.join(' ')} overnight`);
  }
  for (const [id, text] of Object.entries(bad)) { assert.equal(fs.readFileSync(p.file(id), 'utf8'), text, `${id} is not overwritten`); assert.match(p.row(id), /\| ⬜ OPEN \|$/); }
  assert.equal(reg(p.root, ['show', 'T-1']).lines.at(-1).startsWith('state: T-1: its record .claude/.state/tasks/T-1.json cannot be used'), true);
  assert.equal(reg(a, ['status', 'T-4', '🔧 BUILT'], { night: true }).code, 0, 'the other tasks go on');
  const check = reg(p.root, ['check']);
  assert.equal(check.code, 1); assert.equal(check.lines.filter((l) => /^ERROR: T-[123]: its record \.claude\/\.state\/tasks\/T-[123]\.json cannot be used/.test(l)).length, 3);
  // offloaded: never read
  const off = reg(a, ['start', 'T-4'], { env: { CLOCKWORK_FAKE_OFFLOADED: p.file('T-4') } });
  assert.equal(off.tag, '1 state-offloaded'); assert.equal(reg(a, ['start', 'T-4'], { night: true, env: { CLOCKWORK_FAKE_OFFLOADED: p.file('T-4') } }).tag, '3 state-offloaded');
  // by day the user puts it right
  assert.equal(reg(p.root, ['reopen', 'T-1', '--reason', 'the file was damaged'], { night: true }).tag, '3 overnight');
  const r = reg(p.root, ['reopen', 'T-1', '--reason', 'the file was damaged']);
  assert.equal(r.code, 0, r.out); assert.match(r.lines.join('\n'), /NOTICE: the unusable record was moved aside as \.claude\/\.state\/tasks\/T-1\.json\.corrupt-\d{4}-\d\d-\d\d-\d{4}/);
  assert.equal(fs.readdirSync(path.join(p.state, 'tasks')).filter((f) => f.startsWith('T-1.json.corrupt-')).length, 1);
  assert.deepEqual(p.rec('T-1').attempts, []); assert.match(p.row('T-1'), /\| ⬜ OPEN reopened \d{4}-\d\d-\d\d: the file was damaged \|$/);
  assert.equal(reg(a, ['start', 'T-1']).code, 0);
});

test('check accepts a record whose row is archived or gone, and compact leaves the record alone', () => {
  const p = project([`⬜ OPEN · opened 2026-12-01 · ${'a long first note '.repeat(6)}· ${'a long second note '.repeat(6)}`]), a = p.wt('t-a');
  reg(a, ['start', 'T-1']);
  craft(p, record('T-77', [attempt({ worktree: a, commonDir: common(p), base: p.base, end: 'returned' })]));
  const before = fs.readFileSync(p.file('T-1'), 'utf8');
  const c = reg(p.root, ['compact', 'T-1']);
  assert.equal(c.code, 0, c.out); assert.match(p.row('T-1'), /· history reports\/T-1-history\.md/);
  assert.equal(fs.readFileSync(p.file('T-1'), 'utf8'), before);
  const check = reg(p.root, ['check']);
  assert.equal(check.code, 0, check.out);
});

// ---------------------------------------------------------------- reopen, mint, dedupe
test('reopen: the user un-parks a task by day; refused overnight, without a reason, and when nothing is parked', () => {
  const p = project(['⏸ PARKED needs the user: Two builders stopped halfway. Reopen, or split the task? · opened 2026-12-01', '⬜ OPEN']), a = p.wt('t-a'), b = p.wt('t-b');
  craft(p, record('T-1', [attempt({ worktree: a, commonDir: common(p), base: p.base, end: 'stopped' })], { needsUser: { why: 'builders-stopped', since: iso(Date.now()), question: 'Two builders stopped halfway. Reopen, or split the task?' } }));
  assert.equal(reg(p.root, ['reopen', 'T-1', '--reason', 'go on'], { night: true }).tag, '3 overnight');
  assert.equal(reg(p.root, ['reopen', 'T-1']).code, 1); assert.equal(reg(p.root, ['reopen', 'T-1', '--reason', '  ']).code, 1);
  assert.match(reg(p.root, ['reopen', 'T-2', '--reason', 'x']).j.error.message, /nothing to reopen: T-2 is not parked in its record/);
  assert.equal(reg(p.root, ['reopen', 'C-1', '--reason', 'x']).code, 1);
  assert.equal(p.rec('T-1').needsUser.why, 'builders-stopped', 'nothing changed so far');
  // a plain status does not clear the flag: PARKED → OPEN in the row, and start is still refused
  assert.equal(reg(p.root, ['status', 'T-1', '⬜ OPEN']).code, 0); assert.equal(reg(b, ['start', 'T-1']).tag, '3 parked');
  const r = reg(p.root, ['reopen', 'T-1', '--reason', 'the user: split off the footer, try again']);
  assert.equal(r.code, 0, r.out); assert.match(r.j.next, /start T-1/);
  assert.match(p.row('T-1'), /\| ⬜ OPEN reopened \d{4}-\d\d-\d\d: the user: split off the footer, try again · needs the user: Two builders stopped halfway\. Reopen, or split the task\? · opened 2026-12-01 \|$/);
  assert.deepEqual([p.rec('T-1').needsUser, p.rec('T-1').floor, p.rec('T-1').pending], [null, 0, null]);
  const s = reg(b, ['start', 'T-1']);
  assert.equal(s.code, 0, s.out); assert.deepEqual([p.rec('T-1').attempts[1].n, p.rec('T-1').attempts[1].takeover], [2, false]);
});

test('mint: a task is never minted as built (it lands ⬜ OPEN with a WARN and its text kept); PARKED is minted parked; other files are untouched', () => {
  const p = project(['⬜ OPEN']), a = p.wt('t-a');
  fs.writeFileSync(path.join(p.root, '.claude', 'APPROVAL-QUEUE.md'), '# QUEUE\n> **ID counter — next free: `Q-1`**\n\n## Queue\n');
  const mint = (status, prefix = 'T') => reg(p.root, ['mint', prefix, '--title', 'x', '--status', status, '--opened', 'none']);
  for (const [status, word] of [['🔧 BUILT sha abc1234 from the old board', 'BUILT'], ['🔎 VERIFYING', 'VERIFYING'], ['🚀 LIVE-UNVERIFIED shipped on the user\'s say-so', 'LIVE-UNVERIFIED']]) {
    const r = mint(status);
    assert.equal(r.code, 0, r.out); assert.ok(r.lines.some((l) => l.startsWith(`WARN: a task is minted ⬜ OPEN, never ${word}:`)), r.out);
    assert.ok(p.row(r.result).endsWith(`| ⬜ OPEN (minted OPEN, not ${word})${status.replace(/^\S+ \S+/, '')} |`), p.row(r.result));
    assert.deepEqual([p.rec(r.result).legacy, p.rec(r.result).needsUser], [false, null]);
    assert.equal(reg(a, ['start', r.result]).code, 0, 'it is built through start');
  }
  const parked = mint('⏸ PARKED waits for the client');
  assert.match(p.row(parked.result), /\| ⏸ PARKED waits for the client \|$/); assert.equal(p.rec(parked.result).needsUser.why, 'minted-parked'); assert.equal(reg(a, ['start', parked.result]).tag, '3 parked');
  assert.match(p.row(mint('✖ VOID duplicate of another board\'s row').result), /\| ✖ VOID duplicate/);
  assert.equal(mint('✅ VERIFIED abc1234').code, 1, 'as before');
  const q = mint('🔎 VERIFYING', 'Q');
  assert.equal(q.code, 0, q.out); assert.ok(!q.lines.some((l) => l.startsWith('WARN: a task is minted')));
});

test('dedupe: a parked task\'s rows are not renumbered', () => {
  const p = project(['⏸ PARKED waits', '⏸ PARKED waits']);
  const tasks = path.join(p.root, '.claude', 'TASKS.md');
  fs.writeFileSync(tasks, fs.readFileSync(tasks, 'utf8').replace('| T-2 | task 2 | ⏸ PARKED waits |', '| T-1 | another task with the same ID | ⬜ OPEN |'));
  craft(p, record('T-1', [], { needsUser: { why: 'builders-stopped', since: iso(Date.now()), question: 'q' } }));
  assert.equal(reg(p.root, ['dedupe', 'T-1', '--keep', '8']).tag, '3 parked');
  assert.match(fs.readFileSync(tasks, 'utf8'), /\| T-1 \| another task with the same ID \| ⬜ OPEN \|/);
});

// ---------------------------------------------------------------- the night's journal and the morning report
test('overnight a start leaves a journal line with its reason word; the morning report adds the record\'s facts to the task\'s line', async () => {
  const p = project(['⬜ OPEN', '⬜ OPEN', '⬜ OPEN', '⬜ OPEN', '⬜ OPEN']), wts = ['a', 'b', 'c'].map((n) => p.wt(`t1-${n}`)), day = p.wt('day-work'), other = p.wt('t5-a');
  reg(day, ['start', 'T-3']);
  p.night();
  fs.writeFileSync(path.join(p.root, 'PM', 'overnight', 'OVERNIGHT-PLAN.md'), '# Overnight plan\n\n## Bucket 1: has a pass/fail\n- T-1\n- T-2\n- T-3\n- T-4\n- T-5\n');
  // T-1: replaced once, then parked. T-2: replaced once, handed in. T-3: started by day. T-4: its record is damaged. T-5: built in one go.
  reg(wts[0], ['start', 'T-1'], { night: true }); silent(p, wts[0], 31, ['T-1']);
  reg(wts[1], ['start', 'T-1'], { night: true }); silent(p, wts[1], 32, ['T-1']);
  assert.equal(reg(wts[2], ['start', 'T-1'], { night: true }).tag, '3 parked');
  reg(wts[0], ['start', 'T-2'], { night: true }); silent(p, wts[0], 33, ['T-2']);
  assert.equal(reg(wts[2], ['start', 'T-2'], { night: true }).code, 0);
  const head = p.commit(wts[2], 'app.txt', 'done\n');
  assert.equal(reg(wts[2], ['status', 'T-2', '🔧 BUILT'], { night: true }).code, 0);
  assert.equal(reg(wts[2], ['start', 'T-3'], { night: true }).tag, '3 day-started');
  reg(p.root, ['append', 'T-4', '--text', 'a note'], { night: true }); fs.writeFileSync(p.file('T-4'), 'damaged');
  reg(other, ['start', 'T-5'], { night: true });
  const journal = fs.readFileSync(path.join(p.state, 'night', fs.readdirSync(path.join(p.state, 'night')).find((f) => f.endsWith('.jsonl'))), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(journal.filter((l) => l.cmd === 'start').map((l) => [l.id, l.exit, l.why || '']), [['T-1', 0, ''], ['T-1', 0, ''], ['T-1', 3, 'parked'], ['T-2', 0, ''], ['T-2', 0, ''], ['T-3', 3, 'day-started'], ['T-5', 0, '']]);
  const { nightReport } = await import(pathToFileURL(TOOL).href);
  const r = nightReport(p.root), line = (id) => [...r.open, ...r.built, ...r.parked].find((x) => x.id === id).line;
  assert.match(line('T-1'), /^planned · touched tonight, last accepted: start · attempt 1 replaced tonight \(quiet 31 min\), branch t1-a left for you · retry used up \(1 of 1\) · parked by the tool: builders stopped · ⚠ 1 refused \(last: start exit 3 T-1 is parked: Two builders stopped halfway .*…\) — Two builders stopped halfway \(branches t1-a, t1-b are left for you\)\. Reopen, or split the task\?$/);
  assert.equal(line('T-2'), `planned · touched tonight, last accepted: status "🔧 BUILT" · attempt 1 replaced tonight (quiet 33 min), branch t1-a left for you · retry used up (1 of 1) · attempt 2: handed in ${head.slice(0, 7)}`);
  assert.match(line('T-3'), /^planned · touched tonight, nothing accepted · started by day, not touched · ⚠ 1 refused \(last: start exit 3 T-3 was started by day, not yours to continue/);
  assert.equal(line('T-4'), 'planned · touched tonight, last accepted: append "a note" · its record could not be read');
  assert.equal(line('T-5'), 'planned · touched tonight, last accepted: start · attempt 1: no hand-in');
  assert.deepEqual(r.brief.filter((l) => l.startsWith('PARKED ')), ['PARKED T-1: Two builders stopped halfway (branches t1-a, t1-b are left for you). Reopen, or split the task?']);
  // an earlier night's attempts are not "tonight"
  fs.writeFileSync(path.join(p.state, 'overnight-limits.json'), JSON.stringify({ launchCap: 20, stopEpoch: Math.floor(Date.now() / 1000) + 9 * 3600, startEpoch: Math.floor(Date.now() / 1000) }) + '\n');
  const next = nightReport(p.root);
  assert.equal([...next.open, ...next.built, ...next.parked, ...next.never].find((x) => x.id === 'T-2').line, 'planned · row is BUILT');
});
