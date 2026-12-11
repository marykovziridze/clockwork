import './home.mjs';
// The task records, part 5: every route through `verdict`. Like task-routes.test.mjs this file does not test moves one
// by one, it walks them: from a task a builder has taken it runs start, 🔧 BUILT, the statuses a check moves between,
// reopen and `verdict` with PASS, BLOCK and PARTIAL reports on each builder's commit, on an older one and on a merge
// of both builders' commits, by day and overnight, and goes on from every state that reaches (8 moves deep; a ✖ VOID row is checked and not gone on from). On the way the reports become reports on the commit on record, on a commit that failed, and on
// a replaced builder's own commit. After each command it checks what must hold on any route (the list at the top of
// src/registry/verdict.mjs). Several copies of the project are walked side by side to keep it short. Offline.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ENV, TOOL, attempt, cleanup, common, craft, project, record, sh } from './task-kit.mjs';

after(cleanup);
// every copy makes the same commits: with the dates fixed too, a commit has the same id in each
Object.assign(ENV, { GIT_AUTHOR_DATE: '2026-12-01T10:00:00Z', GIT_COMMITTER_DATE: '2026-12-01T10:00:00Z' });

const COPIES = Math.max(2, Math.min(8, os.availableParallelism?.() ?? 4));
const MARK = { OPEN: '⬜ OPEN', BUILT: '🔧 BUILT', VERIFYING: '🔎 VERIFYING', VERIFIED: '✅ VERIFIED', 'LIVE-UNVERIFIED': '🚀 LIVE-UNVERIFIED', PARKED: '⏸ PARKED', VOID: '✖ VOID' };
const ALLOWED_TO_OPEN = ['BUILT', 'VERIFYING', 'LIVE-UNVERIFIED', 'PARKED'];
const run = (cwd, args, night) => new Promise((done) => execFile(process.execPath, [TOOL, ...args, '--json'], { cwd, env: { ...ENV, ...(night ? { OVERNIGHT: '1' } : {}) }, encoding: 'utf8' }, (err, stdout) => {
  let j = {}; try { j = JSON.parse(String(stdout).trim().split('\n').at(-1)); } catch { /* a crash prints no JSON */ }
  done({ code: err ? err.code : 0, j, tag: `${err ? err.code : 0}${j.error?.reason ? ` ${j.error.reason}` : ''}` });
}));
// The reports of the walk: on each builder's commit a PASS, a BLOCK and two PARTIALs (two runs); a PASS and a BLOCK
// on the base commit, which is older than anything handed in, and on `both`, a merge that holds both builders' commits
// (merged forward for either of them, and fenced once one of them was replaced).
const REPORTS = [['w1', 'PASS', ''], ['w1', 'BLOCK', 'refuter'], ['w1', 'PARTIAL', 'p1'], ['w1', 'PARTIAL', 'p2'], ['w2', 'PASS', ''], ['w2', 'BLOCK', 'refuter'], ['w2', 'PARTIAL', 'p1'], ['w2', 'PARTIAL', 'p2'], ['old', 'PASS', ''], ['old', 'BLOCK', 'refuter'], ['both', 'PASS', ''], ['both', 'BLOCK', 'refuter']];

function copyOf() {
  const p = project(['⬜ OPEN']);
  p.w1 = p.wt('w1'); p.w2 = p.wt('w2');
  p.sha = { old: p.base, w1: p.commit(p.w1, 'one.txt', 'one\n'), w2: p.commit(p.w2, 'two.txt', 'two\n') };
  const merge = p.wt('both', 'w1'); sh(merge, 'git', ['merge', '-q', '--no-ff', '-m', 'both builders', 'w2']);
  p.sha.both = sh(merge, 'git', ['rev-parse', 'HEAD']);
  p.holds = { [p.sha.old]: [p.sha.old], [p.sha.w1]: [p.sha.w1], [p.sha.w2]: [p.sha.w2], [p.sha.both]: [p.sha.both, p.sha.w1, p.sha.w2] }; // the commits of the walk a report's commit holds
  p.night();
  fs.mkdirSync(path.join(p.root, '.claude', 'reports'), { recursive: true });
  p.report = {};
  for (const [who, verdict, label] of REPORTS) {
    const s7 = p.sha[who].slice(0, 7), rel = `.claude/reports/T-1-verify-${s7}${label ? `-${label}` : ''}.md`;
    fs.writeFileSync(path.join(p.root, rel), `VERDICT: ${verdict} · checks · ${s7} · 2026-12-01\n${verdict === 'PARTIAL' ? `NOT MEASURED: run ${label}\n` : ''}`);
    p.report[`${who} ${verdict} ${label}`.trim()] = rel;
  }
  // the first builder took the task before its commit, so that commit is its own (what a takeover fences)
  craft(p, record('T-1', [attempt({ worktree: p.w1, branch: 'w1', commonDir: common(p), base: p.base })]));
  p.md = path.join(p.root, '.claude', 'TASKS.md');
  p.esc = JSON.stringify(p.dir).slice(1, -1); // the folder as it stands inside the record's JSON
  return p;
}
const counts = (rec) => { const live = rec.checks.slice(rec.floor); return { failed: new Set(live.filter((c) => c.verdict === 'BLOCK').map((c) => c.sha)).size, blocked: new Set(rec.checks.filter((c) => c.verdict === 'BLOCK').flatMap((c) => [c.sha, c.checked])) }; };
function look(p) {
  const row = p.row('T-1'), cls = Object.keys(MARK).find((k) => row.includes(`| ${MARK[k]}`)), rec = p.rec('T-1'), open = rec.attempts.filter((x) => !x.end).at(-1) || null;
  const who = (w) => (w === p.w1 ? 'w1' : w === p.w2 ? 'w2' : 'main'), n = counts(rec);
  const fenced = rec.attempts.filter((x) => ['superseded', 'stopped'].includes(x.end) && !x.fenceOff).flatMap((x) => x.left?.own || []);
  const partial = open?.sha ? new Set(rec.checks.slice(rec.floor).filter((c) => c.verdict === 'PARTIAL' && c.sha === open.sha).map((c) => c.file)).size : 0;
  return { row, cls, rec, open, sha: open?.sha ?? null, parked: !!rec.needsUser, fenced, ...n,
    key: [cls, open ? `${who(open.worktree)} ${open.sha ? 'handed in' : 'started'}` : 'no attempt', rec.needsUser ? `parked ${rec.needsUser.why}` : '', n.failed ? `${n.failed} failed` : '', partial ? `${partial} not measured` : '',
      rec.pass ? (rec.pass.lookOwed ? 'PASS, look owed' : 'PASS') : '', rec.floor ? 'reopened' : '', fenced.length ? 'a fence' : ''].filter(Boolean).join(' · ') };
}

// One state's moves. Fewer than the first walk's (that one covers who may write which status): every start, 🔧 from
// each place, ⬜ 🔎 ✅ ✖ from the main checkout, reopen, and every report by day, three of them overnight.
function movesOf() {
  const moves = [];
  for (const actor of ['w1', 'w2']) for (const when of ['day', 'reason', 'night']) moves.push({ actor, when, cmd: 'start' });
  for (const [actor, when] of [['w1', 'day'], ['w1', 'night'], ['w2', 'day'], ['w2', 'night'], ['main', 'day'], ['main', 'reason']]) moves.push({ actor, when, cmd: 'status', to: 'BUILT' });
  for (const to of ['OPEN', 'VERIFYING', 'VERIFIED', 'VOID']) moves.push({ actor: 'main', when: 'day', cmd: 'status', to });
  for (const to of ['OPEN', 'VERIFIED']) moves.push({ actor: 'main', when: 'reason', cmd: 'status', to });
  for (const to of ['OPEN', 'VERIFIED', 'VOID']) moves.push({ actor: 'main', when: 'night', cmd: 'status', to });
  for (const when of ['reason', 'night']) moves.push({ actor: 'main', when, cmd: 'reopen' });
  for (const [who, verdict, label] of REPORTS) moves.push({ actor: 'main', when: 'day', cmd: 'verdict', file: `${who} ${verdict} ${label}`.trim() });
  for (const file of ['w1 PASS', 'w1 BLOCK refuter', 'w1 PARTIAL p1']) moves.push({ actor: 'main', when: 'night', cmd: 'verdict', file });
  for (const file of ['w1 PASS', 'w2 PASS']) moves.push({ actor: 'main', when: 'day', cmd: 'verdict', file, look: true });
  return moves;
}

test('every route through verdict: nothing is verified, counted, parked or un-parked except as the rules say', async () => {
  const copies = Array.from({ length: COPIES }, () => copyOf()), p0 = copies[0];
  const snap = (p) => ({ md: fs.readFileSync(p.md, 'utf8'), rec: fs.readFileSync(p.file('T-1'), 'utf8').split(p.esc).join(p0.esc) });
  const put = (p, s) => { fs.writeFileSync(p.md, s.md); fs.writeFileSync(p.file('T-1'), s.rec.split(p0.esc).join(p.esc)); };
  const start = look(p0), seen = new Map([[start.key, 'the start']]), queue = [{ s: snap(p0), route: start.key, n: 0 }];
  let edges = 0;
  while (queue.length) {
    const at = queue.shift(), moves = movesOf();
    await Promise.all(copies.map(async (p) => {
      for (let m; (m = moves.shift());) {
        put(p, at.s);
        const before = look(p), cwd = { w1: p.w1, w2: p.w2, main: p.root }[m.actor], files = snap(p), night = m.when === 'night';
        const text = m.cmd === 'status' ? (m.to === 'VERIFIED' ? `✅ VERIFIED the user's look 2026-12-01 · verifier PASS ${p.report['w1 PASS']}` : `${MARK[m.to]} set by the walk`) : null;
        const args = [m.cmd, 'T-1', ...(text ? [text] : []), ...(m.cmd === 'verdict' ? [p.report[m.file], ...(m.look ? ['--look-owed'] : [])] : []), ...(m.when === 'reason' ? ['--reason', 'the user said so'] : [])];
        const r = await run(cwd, args, night), after = look(p);
        const route = `${at.route} → ${m.cmd}${m.to ? ` ${m.to}` : ''}${m.file ? ` ${m.file}${m.look ? ' --look-owed' : ''}` : ''} (${m.actor}, ${m.when}: exit ${r.tag}) → ${after.key}`;
        edges++;
        assert.ok([0, 1, 3].includes(r.code), `${route}: the command crashed`);
        // 1. a refusal changes nothing: neither the row nor the record
        if (r.code !== 0) assert.deepEqual(snap(p), files, `${route}: a refusal wrote something`);
        // 2. ✅ VERIFIED only on a PASS the tool read for the commit on record: that commit never failed a check and
        //    is not a replaced builder's own; a status closes only what `verdict --look-owed` passed
        if (after.cls === 'VERIFIED' && before.cls !== 'VERIFIED') {
          const pass = after.rec.pass;
          assert.ok(pass && before.sha && pass.sha === before.sha && p.holds[pass.checked].includes(before.sha), `${route}: verified without a PASS on record for the commit handed in`);
          assert.ok(m.cmd === 'verdict' ? /PASS/.test(m.file) && !m.look : m.cmd === 'status' && before.rec.pass?.lookOwed === true && before.rec.pass.sha === before.sha, `${route}: verified by something else than a PASS report`);
          assert.ok(!before.blocked.has(pass.checked), `${route}: a commit that failed a check was verified`);
          assert.ok(!p.holds[pass.checked].some((c) => before.fenced.includes(c)), `${route}: a commit that holds a replaced builder's own commit was verified`);
        }
        // 3. a PASS on record next to an open attempt is for that attempt's commit (else the task was closed with it)
        if (after.rec.pass && after.open) assert.equal(after.rec.pass.sha, after.sha, `${route}: a PASS outlived its commit`);
        // 4. the checks change only through verdict; each report is on record once; every check is about the commit
        //    an attempt handed in (here nothing is rebased, so that is the commit the report names)
        if (m.cmd !== 'verdict') assert.deepEqual(after.rec.checks, before.rec.checks, `${route}: the checks changed without a verdict`);
        assert.equal(new Set(after.rec.checks.map((c) => c.file)).size, after.rec.checks.length, `${route}: a report is on record twice`);
        for (const c of after.rec.checks.slice(before.rec.checks.length)) {
          assert.ok(p.holds[c.checked].includes(c.sha) && after.rec.attempts.some((x) => x.n === c.attempt && x.sha === c.sha), `${route}: a check on a commit nobody handed in`);
          assert.ok(!p.holds[c.checked].some((x) => before.fenced.includes(x)), `${route}: a check on a replaced builder's own commit was counted`);
          assert.ok(c.verdict !== 'PASS' || !before.blocked.has(c.checked), `${route}: a PASS for a commit that failed was taken`);
        }
        if (m.cmd !== 'reopen') assert.equal(after.rec.floor, before.rec.floor, `${route}: the count was reset without the user's reopen`);
        if (r.code === 0 && m.cmd === 'verdict') assert.deepEqual([r.j.task.failedChecks, r.j.task.failLimit], [after.failed, 2], `${route}: the count the tool reports`);
        // 5. parked exactly at a limit, by verdict, with exit 0 and "parked"; then only the user moves the task, by day
        if (after.parked && !before.parked) assert.ok(m.cmd === 'verdict' && r.code === 0 && r.j.parked === true && after.cls === 'PARKED' && (after.failed === 2 || after.rec.needsUser.why === 'not-measured'), `${route}: parked off the rules`);
        if (!after.parked && after.failed >= 2) assert.fail(`${route}: ${after.failed} failed commits and not parked`);
        if (before.parked) assert.ok(r.code !== 0 || (!night && (m.cmd === 'reopen' || (m.cmd === 'status' && m.to === 'VOID'))), `${route}: a parked task was moved`);
        if (before.parked && !after.parked) assert.ok(m.cmd === 'reopen' && m.when === 'reason', `${route}: un-parked by something else than the user's reopen`);
        // 6. a commit that failed stays failed, also after a reopen
        for (const sha of before.blocked) assert.ok(after.blocked.has(sha), `${route}: a failed commit was forgotten`);
        if (after.sha && after.sha !== before.sha) assert.ok(!before.blocked.has(after.sha), `${route}: a failed commit was handed in again`);
        // 7. the command a refusal names as NEXT is accepted: start and ⬜ OPEN by the row they need, the others by running them
        if (r.code !== 0 && /^registry\.mjs start /.test(r.j.next || '')) assert.ok(before.cls === 'OPEN' && !before.parked, `${route}: NEXT names start, which this row refuses (${r.j.next})`);
        if (r.code !== 0 && /^registry\.mjs status T-1 "⬜ OPEN/.test(r.j.next || '')) assert.ok(ALLOWED_TO_OPEN.includes(before.cls) && !before.parked, `${route}: NEXT names ⬜ OPEN, which this row refuses`);
        const cd = r.code !== 0 && /^cd "([^"]+)" && node "[^"]+" status T-1 "🔧 BUILT"/.exec(r.j.next || ''), vd = r.code !== 0 && /^registry\.mjs verdict T-1 (\S+)/.exec(r.j.next || '');
        if (cd || vd) {
          const next = cd ? await run(cd[1], ['status', 'T-1', '🔧 BUILT'], night) : await run(p.root, ['verdict', 'T-1', vd[1]], night);
          assert.equal(next.code, 0, `${route}: NEXT (${r.j.next}) is refused in turn: ${next.j.error?.message}`);
          put(p, files);
        }
        if (r.code === 0 && !seen.has(after.key)) { seen.set(after.key, route); if (after.cls !== 'VOID' && at.n + 1 < 8) queue.push({ s: snap(p), route: after.key, n: at.n + 1 }); }
      }
    }));
    assert.ok(seen.size <= 220, `more than 220 states (${[...seen.keys()].join(' | ')})`);
  }
  // what has to be reachable (a rule that refuses too much is a bug too)
  const musts = ['VERIFIED · no attempt · PASS', 'VERIFYING · w1 handed in · PASS, look owed', 'OPEN · no attempt · 1 failed', 'BUILT · w1 handed in · 1 not measured',
    'PARKED · no attempt · parked failed-checks · 2 failed', 'PARKED · no attempt · parked not-measured', 'OPEN · no attempt · reopened', 'BUILT · w2 handed in · a fence', 'VERIFIED · no attempt · PASS · a fence', 'VERIFIED · no attempt · 1 failed · PASS'];
  for (const m of musts) assert.ok(seen.has(m), `"${m}" is never reached; reached: ${[...seen.keys()].sort().join(' | ')}`);
  assert.ok(edges > 1000, `${edges} commands`);
});
