// The route walk that test/task-routes.test.mjs and test/task-routes-checks.test.mjs share: from a starting record it
// runs every command that can change a task (each status, start, reopen) from the two builders' worktrees and the main
// checkout, by day, with --reason and overnight, goes on from every state that reaches, and after each command checks
// what must hold on any route. Several copies of the project are walked side by side to keep it short. Test code only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { CMDS, ENV, TOOL, project, ran, ranMain, sh } from './task-kit.mjs';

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
// `checks`: what the tool's own run of the project's checks says about each builder's commit: null (no check is
// configured), 'green', 'red', 'other commit' (the run was on the commit before), 'dirty' (uncommitted changes) or
// 'red more' (red, and its output names a failing line more than the base's run did).
// `base`: what a run on the commit the work starts from says: null (no such run on record), 'green' or 'red'.
// `by`: who made it. 'main': the main checkout with nothing uncommitted (the night's launch check), the only run that
// can say "already failing"; 'worktree': a builder's own run on the base; 'dirty': the main checkout's, with
// uncommitted changes.
const PROOF = { green: 'green', red: 'failed', 'red more': 'failed', 'other commit': 'not-run', dirty: 'dirty' };
const OLD = ['not ok - the old one'], RED = { red: { exit: 1, fails: OLD }, 'red more': { exit: 1, fails: [...OLD, 'not ok - a new one'] } };
function copyOf(row, setup, checks, base, by) {
  const p = project([row], { config: checks ? { commands: CMDS } : {} });
  p.w1 = p.wt('w1'); p.w2 = p.wt('w2');
  p.head = { [fs.realpathSync(p.root)]: p.base, [p.w1]: p.commit(p.w1, 'one.txt', 'one\n'), [p.w2]: p.commit(p.w2, 'two.txt', 'two\n') };
  for (const w of checks ? [p.w1, p.w2] : []) ran(p, w, checks === 'other commit' ? p.base : p.head[w], { build: 0, test: RED[checks] ?? 0 }, { clean: checks !== 'dirty' });
  const then = { build: 0, test: base === 'red' ? RED.red : 0 };
  if (base && by === 'main') ranMain(p, p.base, then);
  if (base && by === 'worktree') for (const w of [p.w2, p.w1]) ran(p, w, p.base, then);
  if (base && by === 'dirty') ran(p, fs.realpathSync(p.root), p.base, then, { clean: false, dirty: [' M app.txt'] });
  // the state a hand-in of `sha` must go on record with: a builder's commit as the tool found it, and red is
  // 'red-before' only when the base's run failed in the same lines
  p.want = (sha) => (!checks ? 'none' : [p.head[p.w1], p.head[p.w2]].includes(sha) ? (checks === 'red' && base === 'red' && by === 'main' ? 'red-before' : PROOF[checks]) : sha === p.base && base && by === 'dirty' ? (base === 'red' ? 'failed' : 'dirty') : 'not-run');
  p.baseRed = base === 'red' && by === 'main';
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
export async function walk(name, row, setup, musts, { share = true, depth = Infinity, cap = 45, checks = null, base = null, by = 'main' } = {}) {
  const copies = Array.from({ length: COPIES }, () => copyOf(row, setup, checks, base, by)), p0 = copies[0], handIns = { day: 0, reason: 0, night: 0 };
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
        // 7. proof at hand-in: a commit goes on record only with what the tool's own run says about exactly that commit;
        //    not green (failed, not run, uncommitted changes) only on the user's word, by day; the row says which
        if (after.sha && after.sha !== before.sha) {
          const proof = after.open.proof, want = p.want(after.sha);
          handIns[m.when]++;
          assert.deepEqual([proof?.sha, proof?.state], [after.sha, want], `${route}: the hand-in's checks are not on record as the tool found them`);
          assert.equal(!!proof.waived, !['none', 'green', 'red-before'].includes(want), `${route}: ${want} and ${proof.waived ? 'on the user\'s word' : 'not on the user\'s word'}`);
          if (proof.waived) assert.equal(m.when, 'reason', `${route}: checks that are not green were handed in without the user's word by day`);
          assert.ok(p.row('T-1').includes(want === 'none' ? 'checks: none set up' : `on ${after.sha.slice(0, 7)})${proof.waived ? ' · handed in on the user\'s word' : ''}`), `${route}: the row does not say it (${p.row('T-1')})`);
        }
        if (after.open?.proof) assert.equal(after.open.proof.sha, after.sha, `${route}: the checks on record are for another commit than the one on record`);
        // 8. a healthy start: a check that is not ok is never on record or in the row as green. It is handed in without
        //    the user's word only when the main checkout's own run, with nothing uncommitted, on the commit the work left the main branch at failed too, in the same lines
        //    (or neither output names any). That commit is where the work left the main branch, never the builder's own
        //    (in this walk a builder has committed before it runs `start`); the record names it and the row says "already failing before"
        if (after.sha && after.sha !== before.sha) {
          const proof = after.open.proof, red = proof.runs.filter((x) => x.state !== 'ok'), row = p.row('T-1');
          if (red.length) assert.ok(proof.state !== 'green' && !/test ok/.test(row), `${route}: a failed check is on record or in the row as green (${row})`);
          if (red.length && !proof.waived) {
            assert.ok(p.baseRed && proof.state === 'red-before' && red.every((x) => ['same', 'cannot-tell'].includes(x.was)), `${route}: a failed check was handed in without the user's word, and the base's run does not hold the same failure`);
            assert.deepEqual([proof.before?.sha, proof.before?.runs.find((x) => x.name === 'test')?.state], [p.base, 'failed'], `${route}: the record does not name the base's run`);
            assert.ok(row.includes(`was already failing before this task (base ${p.base.slice(0, 7)})`) && row.includes('not green: the verifier judges whether this change made it worse'), `${route}: the row does not say it (${row})`);
          }
          if (proof.state === 'red-before') assert.ok(red.length && !proof.dirty.length, `${route}: red-before with nothing red, or with uncommitted changes`);
        }
        if (r.code === 0 && !seen.has(after.key)) { seen.set(after.key, route); if (!(share && WALKED.has(after.key)) && at.n + 1 < depth && !after.key.includes('· main ')) queue.push({ s: snap(p), route: after.key, n: at.n + 1 }); }
      }
    }));
    assert.ok(seen.size <= cap, `${name}: more than ${cap} states (${[...seen.keys()].join(' | ')})`);
  }
  for (const m of musts) assert.ok(seen.has(m), `${name}: "${m}" is never reached; reached: ${[...seen.keys()].sort().join(' | ')}`);
  if (!share) for (const k of seen.keys()) WALKED.add(k);
  return { states: seen.size, edges, handIns };
}
