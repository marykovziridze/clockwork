import './home.mjs';
// The task records, part 3: every route. The holder rule is stated by where a write lands, so this file does not test
// moves one by one: it walks them. From each starting record (a new task, a legacy row, a task the tool parked, a built
// row whose record is gone, a handed-in task whose worktree folder was used again for another branch) it runs every
// command that can change a task (each status, start, reopen; `verdict` has its own walk, task-verdict-routes.test.mjs) from the two builders' worktrees and the main checkout,
// by day, with --reason and overnight, and goes on from every state that reaches. After each command it checks what
// must hold on any route. Several copies of the project are walked side by side to keep it short. Offline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ENV, TOOL, attempt, cleanup, common, craft, iso, project, record, sh } from './task-kit.mjs';

after(cleanup);
// every copy makes the same commits: with the dates fixed too, a commit has the same id in each
Object.assign(ENV, { GIT_AUTHOR_DATE: '2026-12-01T10:00:00Z', GIT_COMMITTER_DATE: '2026-12-01T10:00:00Z' });

const COPIES = Math.max(2, Math.min(8, os.availableParallelism?.() ?? 4));
const GATED = ['BUILT', 'VERIFYING', 'LIVE-UNVERIFIED'];
const MARK = { OPEN: '⬜ OPEN', BUILT: '🔧 BUILT', VERIFYING: '🔎 VERIFYING', VERIFIED: '✅ VERIFIED', 'LIVE-UNVERIFIED': '🚀 LIVE-UNVERIFIED', PARKED: '⏸ PARKED', VOID: '✖ VOID' };
const ALLOWED_TO_OPEN = ['BUILT', 'VERIFYING', 'LIVE-UNVERIFIED', 'PARKED']; // the move table: what may go back to ⬜ OPEN without a reason
const run = (cwd, args, night) => new Promise((done) => execFile(process.execPath, [TOOL, ...args, '--json'], { cwd, env: { ...ENV, ...(night ? { OVERNIGHT: '1' } : {}) }, encoding: 'utf8' }, (err, stdout) => {
  let j = {}; try { j = JSON.parse(String(stdout).trim().split('\n').at(-1)); } catch { /* a crash prints no JSON */ }
  done({ code: err ? err.code : 0, j, tag: `${err ? err.code : 0}${j.error?.reason ? ` ${j.error.reason}` : ''}` });
}));

// One copy of the project: two builders' worktrees, each with a commit of its own, a night, and a verdict file for ✅.
function copyOf(row, setup) {
  const p = project([row]);
  p.w1 = p.wt('w1'); p.w2 = p.wt('w2');
  p.head = { [fs.realpathSync(p.root)]: p.base, [p.w1]: p.commit(p.w1, 'one.txt', 'one\n'), [p.w2]: p.commit(p.w2, 'two.txt', 'two\n') };
  p.night();
  fs.mkdirSync(path.join(p.root, '.claude', 'reports'), { recursive: true });
  p.verdict = `.claude/reports/T-1-verify-${p.base.slice(0, 7)}.md`;
  fs.writeFileSync(path.join(p.root, p.verdict), `VERDICT: PASS · checks · ${p.base.slice(0, 7)} · 2026-12-01\n`);
  setup(p);
  p.md = path.join(p.root, '.claude', 'TASKS.md');
  p.esc = JSON.stringify(p.dir).slice(1, -1); // the folder as it stands inside the record's JSON
  return p;
}
const TEXT = (p, to) => (to === 'VERIFIED' ? `✅ VERIFIED verifier PASS sha ${p.base.slice(0, 7)} · ${p.verdict}` : `${MARK[to]} set by the walk`);
function look(p) {
  const row = p.row('T-1'), cls = Object.keys(MARK).find((k) => row.includes(`| ${MARK[k]}`)), rec = p.rec('T-1'), open = rec.attempts.filter((x) => !x.end).at(-1) || null;
  const who = (w) => (w === p.w1 ? 'w1' : w === p.w2 ? 'w2' : 'main');
  return { cls, rec, open, sha: open?.sha ?? null, parked: !!rec.needsUser, bare: GATED.includes(cls) && !open?.sha,
    key: [cls, open ? `${who(open.worktree)} ${open.sha ? 'handed in' : 'started'}` : 'no attempt', rec.needsUser ? 'parked' : '', rec.legacy ? 'legacy' : ''].filter(Boolean).join(' · ') };
}

// The walk. `musts`: states that have to be reached (a rule that refuses too much is a bug too). A state is a row's
// status, who holds the open attempt and whether it handed in, and the parked and legacy flags. The first walk (a new
// task) goes everywhere; a later one stops at a state the first already went on from (`share`), or after `depth` moves.
// A task held by the main checkout (a `start` there, by day) is reached and checked, but not walked on from: it is the
// same as one held by a worktree, and a third of the states.
const WALKED = new Set();
async function walk(name, row, setup, musts, { share = true, depth = Infinity, cap = 45 } = {}) {
  const copies = Array.from({ length: COPIES }, () => copyOf(row, setup)), p0 = copies[0];
  const snap = (p) => ({ md: fs.readFileSync(p.md, 'utf8'), rec: fs.readFileSync(p.file('T-1'), 'utf8').split(p.esc).join(p0.esc) });
  const put = (p, s) => { fs.writeFileSync(p.md, s.md); fs.writeFileSync(p.file('T-1'), s.rec.split(p0.esc).join(p.esc)); };
  const start = look(p0), seen = new Map([[start.key, 'the start']]), queue = [{ s: snap(p0), route: start.key, n: 0 }];
  let edges = 0;
  while (queue.length) {
    const at = queue.shift(), moves = [];
    for (const actor of ['w1', 'w2', 'main']) for (const when of ['day', 'reason', 'night']) {
      for (const to of Object.keys(MARK)) moves.push({ actor, when, cmd: 'status', to });
      moves.push({ actor, when, cmd: 'start' });
    }
    for (const when of ['reason', 'night']) moves.push({ actor: 'main', when, cmd: 'reopen' });
    await Promise.all(copies.map(async (p) => {
      for (let m; (m = moves.shift());) {
        put(p, at.s);
        const before = look(p), cwd = { w1: p.w1, w2: p.w2, main: p.root }[m.actor], files = snap(p);
        const args = [m.cmd, 'T-1', ...(m.cmd === 'status' ? [TEXT(p, m.to)] : []), ...(m.when === 'reason' ? ['--reason', 'the user said so'] : [])];
        const r = await run(cwd, args, m.when === 'night'), after = look(p);
        const route = `${name}: ${at.route} → ${m.cmd}${m.to ? ` ${m.to}` : ''} (${m.actor}, ${m.when}: exit ${r.tag}) → ${after.key}`;
        edges++;
        assert.ok([0, 1, 3].includes(r.code), `${route}: the command crashed`);
        if (r.code !== 0) assert.deepEqual(snap(p), files, `${route}: a refusal changes neither the row nor the record`);
        // 1. built, in verification or shipped only with a commit on record; a row that was already there with no
        //    attempt at all (legacy, or its record lost) goes on as before the tool kept records
        if (after.bare) assert.ok(after.rec.legacy || (!after.open && before.bare && !before.open), `${route}: ${after.cls} with no commit on record`);
        // 2. the commit on record is set by a hand-in only: 🔧 from the worktree that holds the attempt and is still
        //    on its branch (by day with --reason, on its behalf, while nothing was handed in), and it is that worktree's HEAD
        if (after.sha && after.sha !== before.sha) {
          assert.ok(m.cmd === 'status' && m.to === 'BUILT' && (cwd === after.open.worktree || (m.when === 'reason' && !before.sha)), `${route}: the commit on record changed without a hand-in`);
          assert.deepEqual([after.sha, after.open.branch], [p.head[after.open.worktree], sh(after.open.worktree, 'git', ['rev-parse', '--abbrev-ref', 'HEAD'])], `${route}: the commit recorded is not the holder's own`);
        }
        // 3. a builder in another worktree never gets "OK" for a 🔧 that hands nothing in
        if (r.code === 0 && m.cmd === 'status' && m.to === 'BUILT' && m.actor !== 'main' && m.when !== 'reason' && before.open) assert.equal(cwd, before.open.worktree, `${route}: 🔧 from a worktree that does not hold the task went through`);
        // 4. a task parked for the user is the user's: overnight nothing moves it
        if (before.parked && m.when === 'night') assert.notEqual(r.code, 0, `${route}: the night moved a task parked for the user`);
        // 5. the command a refusal names as NEXT is not one that is refused in turn
        if (r.code !== 0 && /^registry\.mjs start /.test(r.j.next || '')) assert.ok(before.cls === 'OPEN' && !before.parked, `${route}: NEXT names start, which this row refuses (${r.j.next})`);
        if (r.code !== 0 && /^registry\.mjs status T-1 "⬜ OPEN/.test(r.j.next || '')) assert.ok(ALLOWED_TO_OPEN.includes(before.cls) && !before.parked, `${route}: NEXT names ⬜ OPEN, which this row refuses`);
        // 6. ✅ by a plain status closes nothing that has an attempt: that takes a PASS the tool read itself (`verdict`;
        //    its routes are walked in task-verdict-routes.test.mjs)
        if (after.cls === 'VERIFIED' && before.cls !== 'VERIFIED') assert.ok(!before.open, `${route}: ✅ VERIFIED by a status, with no PASS on record for the hand-in`);
        if (r.code === 0 && !seen.has(after.key)) { seen.set(after.key, route); if (!(share && WALKED.has(after.key)) && at.n + 1 < depth && !after.key.includes('· main ')) queue.push({ s: snap(p), route: after.key, n: at.n + 1 }); }
      }
    }));
    assert.ok(seen.size <= cap, `${name}: more than ${cap} states (${[...seen.keys()].join(' | ')})`);
  }
  for (const m of musts) assert.ok(seen.has(m), `${name}: "${m}" is never reached; reached: ${[...seen.keys()].sort().join(' | ')}`);
  if (!share) for (const k of seen.keys()) WALKED.add(k);
  return { states: seen.size, edges };
}
const stoppedIn = (p, w) => attempt({ worktree: w, branch: path.basename(w), commonDir: common(p), base: p.base, end: 'stopped', left: { at: iso(Date.now()), head: p.base, own: [], why: 'quiet 32 min' } });

test('a new task: its whole life is reachable, and no route gives a status or a commit that nobody handed in', async () => {
  await walk('new', '⬜ OPEN', (p) => craft(p, record('T-1', [])),
    ['OPEN · w1 started', 'BUILT · w1 handed in', 'VERIFYING · w1 handed in', 'LIVE-UNVERIFIED · w2 handed in', 'OPEN · main started'], { share: false });
});

test('a row built before the tool kept records (legacy) is checked and closed as before, until it goes back to ⬜ OPEN', async () => {
  await walk('legacy', '🔧 BUILT sha abc1234', (p) => craft(p, record('T-1', [], { legacy: true })), ['VERIFYING · no attempt · legacy', 'VERIFIED · no attempt · legacy', 'OPEN · no attempt']);
});

test('a built row whose record is gone (deleted, pulled in, renumbered) can still be verified, and is rebuilt through ⬜ OPEN and start', async () => {
  await walk('record gone', '🔧 BUILT sha abc1234', (p) => craft(p, record('T-1', [])), ['VERIFYING · no attempt', 'VERIFIED · no attempt', 'LIVE-UNVERIFIED · no attempt', 'OPEN · no attempt']);
});

test('a task the tool parked: only the user moves it, by day', async () => {
  await walk('parked', '⏸ PARKED needs the user: Two builders stopped halfway. Reopen, or split the task?',
    (p) => craft(p, record('T-1', [stoppedIn(p, p.w1)], { needsUser: { why: 'builders-stopped', since: iso(Date.now()), question: 'Two builders stopped halfway. Reopen, or split the task?' } })),
    ['VOID · no attempt · parked', 'OPEN · no attempt']);
});

test('a worktree folder used again for another branch does not inherit the task: its 🔧 hands nothing in', { skip: process.platform === 'win32' ? 'removes a worktree while files may be held' : false }, async () => {
  await walk('path used again', '🔧 BUILT', (p) => {
    craft(p, record('T-1', [attempt({ worktree: p.w1, branch: 'w1', commonDir: common(p), base: p.base, sha: p.head[p.w1] })]));
    p.g('worktree', 'remove', '--force', p.w1); p.g('worktree', 'add', '-q', '-b', 'other', p.w1, 'main');
    p.head[p.w1] = p.commit(p.w1, 'other.txt', 'other\n');
  }, ['VERIFYING · w1 handed in', 'OPEN · no attempt', 'OPEN · w1 started'], { share: false, depth: 2 });
});
