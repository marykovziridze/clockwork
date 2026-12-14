// The walk behind the task-verdict-routes*.test.mjs files: every route through `verdict`. It does not test moves one by
// one, it walks them: from a task a builder has taken it runs start, 🔧 BUILT, the statuses a check moves between,
// reopen and `verdict` with PASS, BLOCK and PARTIAL reports on each builder's commit, on an older one, on a merge of
// both builders' commits and on a rebased copy, by day and overnight, and goes on from every state that reaches
// (8 moves deep; a ✖ VOID row is checked and not gone on from). After each command it checks what must hold on any
// route (the list at the top of src/registry/verdict.mjs). Several copies of the project are walked side by side.
// The whole walk is cut into parts, one per test file, so that no file runs long: a part starts from its own states
// (`seeds`: a few commands from the start) and leaves the states of another part alone (`leave`); the command that
// leads into such a state is still run and checked. Test code only.
// Who wrote a report: every PASS report of the walk was written by a verifier agent (the hook's record exists), every
// BLOCK and PARTIAL by the session itself (bad news needs no record). Two more PASS reports on the first builder's
// commit: `main`, written by the session, and `edited`, written by a verifier and changed afterwards. Each is handed
// in by day, by day with --reason and overnight. Two more, by day and overnight: `replayed` (the verifier wrote a
// PASS, then replaced it with a BLOCK, and the session put the PASS bytes back: not the verifier's) and `reformat`
// (a verifier's PASS whose line endings, trailing spaces and blank lines a formatter changed: still the verifier's).
// After every `unproven` refusal the route its NEXT names is followed: one verifier agent's own report on that
// commit, under the name NEXT gives, must close the task, by day and overnight (no dead end, no parking).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ENV, TOOL, attempt, cleanup, common, craft, project, record, sh, verifierWrote } from './task-kit.mjs';

export { attempt, cleanup, common, craft, record };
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
const REPORTS = [['w1', 'PASS', ''], ['w1', 'BLOCK', 'refuter'], ['w1', 'PARTIAL', 'p1'], ['w1', 'PARTIAL', 'p2'], ['w2', 'PASS', ''], ['w2', 'BLOCK', 'refuter'], ['w2', 'PARTIAL', 'p1'], ['w2', 'PARTIAL', 'p2'], ['old', 'PASS', ''], ['old', 'BLOCK', 'refuter'], ['both', 'PASS', ''], ['both', 'BLOCK', 'refuter'],
  ['w1', 'BLOCK', 'late'], ['copy', 'PASS', ''], ['w1', 'PASS', 'main'], ['w1', 'PASS', 'edited'], ['w1', 'PASS', 'replayed'], ['w1', 'PASS', 'reformat']]; // a third verifier's BLOCK on the first builder's commit; `copy`: that commit rebased onto the second builder's

function copyOf(setup = () => {}) {
  const p = project(['⬜ OPEN']);
  p.w1 = p.wt('w1'); p.w2 = p.wt('w2');
  p.sha = { old: p.base, w1: p.commit(p.w1, 'one.txt', 'one\n'), w2: p.commit(p.w2, 'two.txt', 'two\n') };
  const merge = p.wt('both', 'w1'); sh(merge, 'git', ['merge', '-q', '--no-ff', '-m', 'both builders', 'w2']);
  p.sha.both = sh(merge, 'git', ['rev-parse', 'HEAD']);
  p.holds = { [p.sha.old]: [p.sha.old], [p.sha.w1]: [p.sha.w1, p.sha.old], [p.sha.w2]: [p.sha.w2, p.sha.old], [p.sha.both]: [p.sha.both, p.sha.w1, p.sha.w2, p.sha.old] }; // the commits of the walk a report's commit holds
  const pick = p.wt('copy', 'w2'); sh(pick, 'git', ['cherry-pick', p.sha.w1]);
  p.sha.copy = sh(pick, 'git', ['rev-parse', 'HEAD']);
  p.holds[p.sha.copy] = [p.sha.copy, p.sha.w2, p.sha.old];
  p.copies = { [p.sha.copy]: [p.sha.w1] }; // …and the commits it holds a rebased copy of
  p.g('branch', p.sha.old.slice(0, 7), p.sha.w1); // a branch named like the old commit's short id, pointing at the first builder's commit
  p.headOf = { [fs.realpathSync(p.root)]: p.sha.old, [p.w1]: p.sha.w1, [p.w2]: p.sha.w2 };
  p.night();
  fs.mkdirSync(path.join(p.root, '.claude', 'reports'), { recursive: true });
  p.report = {}; p.proven = new Set(); // proven: the reports a verifier is on record for, as they are
  for (const [who, verdict, label] of REPORTS) {
    const s7 = p.sha[who].slice(0, 7), rel = `.claude/reports/T-1-verify-${s7}${label ? `-${label}` : ''}.md`;
    // the second builder's PASS names its checks in words where a URL would stand (a project with no web surface)
    fs.writeFileSync(path.join(p.root, rel), `VERDICT: ${verdict} · ${who === 'w2' ? 'npm test, lint' : 'checks'} · ${s7} · 2026-12-01\n${verdict === 'PARTIAL' ? `NOT MEASURED: run ${label}\n` : ''}`);
    p.report[`${who} ${verdict} ${label}`.trim()] = rel;
    if (verdict === 'PASS' && label !== 'main') verifierWrote(p.root, rel);
    if (label === 'edited') fs.appendFileSync(path.join(p.root, rel), 'a line the session added after the verifier wrote it\n');
    if (label === 'replayed') { const pass = fs.readFileSync(path.join(p.root, rel), 'utf8'); fs.writeFileSync(path.join(p.root, rel), pass.replace('PASS', 'BLOCK')); verifierWrote(p.root, rel); fs.writeFileSync(path.join(p.root, rel), pass); }
    if (label === 'reformat') fs.writeFileSync(path.join(p.root, rel), `\r\n${fs.readFileSync(path.join(p.root, rel), 'utf8').replace(/\n/g, ' \t\r\n\r\n')}`);
    if (verdict === 'PASS' && (!label || label === 'reformat')) p.proven.add(path.basename(rel));
  }
  // a link named as this task's report on the first builder's commit, to another task's PASS for it
  fs.writeFileSync(path.join(p.root, '.claude', 'reports', `T-9-verify-${p.sha.w1.slice(0, 7)}.md`), `VERDICT: PASS · checks · ${p.sha.w1.slice(0, 7)} · 2026-12-01\n`);
  p.report['w1 LINK'] = `.claude/reports/T-1-verify-${p.sha.w1.slice(0, 7)}-ln.md`;
  if (process.platform !== 'win32') fs.symlinkSync(`T-9-verify-${p.sha.w1.slice(0, 7)}.md`, path.join(p.root, p.report['w1 LINK']));
  // the first builder took the task before its commit, so that commit is its own (what a takeover fences)
  craft(p, record('T-1', [attempt({ worktree: p.w1, branch: 'w1', commonDir: common(p), base: p.base })]));
  p.md = path.join(p.root, '.claude', 'TASKS.md');
  setup(p);
  p.esc = JSON.stringify(p.dir).slice(1, -1); // the folder as it stands inside the record's JSON
  return p;
}
const counts = (rec) => { const live = rec.checks.slice(rec.floor); return { failed: new Set(live.filter((c) => c.verdict === 'BLOCK').map((c) => c.sha)).size, blocked: new Set(rec.checks.filter((c) => c.verdict === 'BLOCK').flatMap((c) => [c.sha, c.checked])) }; };
function look(p) {
  const row = p.row('T-1'), cls = Object.keys(MARK).find((k) => row.includes(`| ${MARK[k]}`)), rec = p.rec('T-1'), open = rec.attempts.filter((x) => !x.end).at(-1) || null;
  const who = (w) => (w === p.w1 ? 'w1' : w === p.w2 ? 'w2' : 'main'), n = counts(rec);
  const fenced = rec.attempts.filter((x) => ['superseded', 'stopped'].includes(x.end) && !x.fenceOff).flatMap((x) => x.left?.own || []);
  const inside = (sha) => [...(p.holds[sha] || [sha]), ...(p.copies[sha] || [])]; // what a report's commit holds, as it is or as a copy
  const partial = open?.sha ? new Set(rec.checks.slice(rec.floor).filter((c) => c.verdict === 'PARTIAL' && c.sha === open.sha).map((c) => c.file)).size : 0;
  return { row, cls, rec, open, sha: open?.sha ?? null, parked: !!rec.needsUser, fenced, inside, ...n,
    key: [cls, open ? `${who(open.worktree)} ${open.sha ? 'handed in' : 'started'}` : 'no attempt', rec.needsUser ? `parked ${rec.needsUser.why}` : '', n.failed ? (p.nameFailed ? `failed ${Object.keys(p.sha).filter((k) => rec.checks.some((c) => c.verdict === 'BLOCK' && c.checked === p.sha[k])).join('+')}` : `${n.failed} failed`) : '', partial ? `${partial} not measured` : '',
      rec.pass ? (rec.pass.lookOwed ? 'PASS, look owed' : 'PASS') : '', rec.floor ? 'reopened' : '', fenced.length ? 'a fence' : ''].filter(Boolean).join(' · ') };
}

// One state's moves. Fewer than the first walk's (that one covers who may write which status): every start, 🔧 from
// each place, ⬜ 🔎 ✅ ✖ from the main checkout, reopen, and every report by day, three of them overnight.
function movesOf() {
  const moves = [];
  for (const actor of ['w1', 'w2']) for (const when of ['day', 'reason', 'night']) moves.push({ actor, when, cmd: 'start' });
  moves.push({ actor: 'main', when: 'day', cmd: 'start' }); // a solo session in the main checkout: a hand-in with no commit of its own
  moves.push({ actor: 'main', when: 'day', cmd: 'status', to: 'VERIFIED', tamper: true }); // ✅ after the report on record got a line added
  moves.push({ actor: 'main', when: 'day', cmd: 'verdict', file: 'w1 PARTIAL p1', tamper: true }); // a report handed in again with a line added
  if (process.platform !== 'win32') moves.push({ actor: 'main', when: 'day', cmd: 'verdict', file: 'w1 LINK' });
  for (const [actor, when] of [['w1', 'day'], ['w1', 'night'], ['w2', 'day'], ['w2', 'night'], ['main', 'day'], ['main', 'reason']]) moves.push({ actor, when, cmd: 'status', to: 'BUILT' });
  for (const to of ['OPEN', 'VERIFYING', 'VERIFIED', 'VOID']) moves.push({ actor: 'main', when: 'day', cmd: 'status', to });
  for (const to of ['OPEN', 'VERIFIED']) moves.push({ actor: 'main', when: 'reason', cmd: 'status', to });
  for (const to of ['OPEN', 'VERIFIED', 'VOID']) moves.push({ actor: 'main', when: 'night', cmd: 'status', to });
  for (const when of ['reason', 'night']) moves.push({ actor: 'main', when, cmd: 'reopen' });
  for (const [who, verdict, label] of REPORTS) moves.push({ actor: 'main', when: 'day', cmd: 'verdict', file: `${who} ${verdict} ${label}`.trim() });
  for (const file of ['w1 PASS', 'w1 BLOCK refuter', 'w1 PARTIAL p1']) moves.push({ actor: 'main', when: 'night', cmd: 'verdict', file });
  for (const file of ['w1 PASS', 'w2 PASS']) moves.push({ actor: 'main', when: 'day', cmd: 'verdict', file, look: true });
  for (const when of ['day', 'reason', 'night']) for (const file of ['w1 PASS main', 'w1 PASS edited']) moves.push({ actor: 'main', when, cmd: 'verdict', file });
  for (const when of ['day', 'night']) for (const file of ['w1 PASS replayed', 'w1 PASS reformat']) moves.push({ actor: 'main', when, cmd: 'verdict', file });
  moves.push({ actor: 'main', when: 'reason', cmd: 'verdict', file: 'w1 PASS main', look: true }, { actor: 'main', when: 'reason', cmd: 'verdict', file: 'w1 PASS' }); // the user's word where a verifier's record exists: a verifier's PASS
  return moves;
}

// seeds: [[actor, ...args], …] per seed (or a function of the first copy that returns them), run by day from the start; each seed is a state to go on from (instead of the
// start itself). leave: states whose name matches are reached and checked, and not gone on from here.
export async function walk(setup, { depth = 8, musts = [], least = 0, pick = () => true, seeds = null, leave = null } = {}) {
  const copies = Array.from({ length: COPIES }, () => copyOf(setup)), p0 = copies[0];
  const snap = (p) => ({ md: fs.readFileSync(p.md, 'utf8'), rec: fs.readFileSync(p.file('T-1'), 'utf8').split(p.esc).join(p0.esc) });
  const put = (p, s) => { fs.writeFileSync(p.md, s.md); fs.writeFileSync(p.file('T-1'), s.rec.split(p0.esc).join(p.esc)); };
  const start = look(p0), origin = snap(p0), seen = new Map([[start.key, 'the start']]), queue = seeds ? [] : [{ s: origin, route: start.key, n: 0 }];
  for (const seed of (typeof seeds === 'function' ? seeds(p0) : seeds) || []) {
    put(p0, origin);
    for (const [actor, ...args] of seed) { const r = await run({ w1: p0.w1, w2: p0.w2, main: p0.root }[actor], args, false); assert.equal(r.code, 0, `seed: ${args.join(' ')} → ${r.tag} ${r.j.error?.message || ''}`); }
    const at = look(p0); seen.set(at.key, 'a seed'); queue.push({ s: snap(p0), route: at.key, n: 0 });
  }
  let edges = 0; const tally = { verifier: 0, user: 0, refusedByDay: 0, refusedAtNight: 0, routed: 0, replayRefused: 0, reformatTaken: 0 };
  while (queue.length) {
    const at = queue.shift(), moves = movesOf().filter(pick);
    await Promise.all(copies.map(async (p) => {
      for (let m; (m = moves.shift());) {
        put(p, at.s);
        const before = look(p), cwd = { w1: p.w1, w2: p.w2, main: p.root }[m.actor], files = snap(p), night = m.when === 'night';
        const text = m.cmd === 'status' ? (m.to === 'VERIFIED' ? `✅ VERIFIED the user's look 2026-12-01 · verifier PASS ${p.report['w1 PASS']}` : `${MARK[m.to]} set by the walk`) : null;
        const args = [m.cmd, 'T-1', ...(text ? [text] : []), ...(m.cmd === 'verdict' ? [p.report[m.file], ...(m.look ? ['--look-owed'] : [])] : []), ...(m.when === 'reason' ? ['--reason', 'the user said so'] : [])];
        // `tamper`: the report this move rests on gets a line added first (and is put back afterwards)
        const tampered = m.tamper ? path.join(p.root, m.cmd === 'verdict' ? p.report[m.file] : before.rec.pass ? `.claude/reports/${before.rec.pass.report}` : p.report['w1 PASS']) : null, was = tampered && fs.readFileSync(tampered, 'utf8');
        if (tampered) fs.writeFileSync(tampered, `${was}a line added after the tool read it\n`);
        const r = await run(cwd, args, night), after = look(p);
        if (tampered) fs.writeFileSync(tampered, was);
        const route = `${at.route} → ${m.cmd}${m.to ? ` ${m.to}` : ''}${m.file ? ` ${m.file}${m.look ? ' --look-owed' : ''}` : ''}${m.tamper ? ' (the report changed)' : ''} (${m.actor}, ${m.when}: exit ${r.tag}) → ${after.key}`;
        edges++;
        assert.ok([0, 1, 3].includes(r.code), `${route}: the command crashed`);
        // 1. a refusal changes nothing: neither the row nor the record
        if (r.code !== 0) assert.deepEqual(snap(p), files, `${route}: a refusal wrote something`);
        // 2. ✅ VERIFIED only on a PASS the tool read for the commit on record: that commit never failed a check and
        //    is not a replaced builder's own; a status closes only what `verdict --look-owed` passed
        if (after.cls === 'VERIFIED' && before.cls !== 'VERIFIED') {
          const pass = after.rec.pass;
          assert.ok(pass && before.sha && pass.sha === before.sha && before.inside(pass.checked).includes(before.sha), `${route}: verified without a PASS on record for the commit handed in`);
          assert.ok(!m.tamper, `${route}: verified on a report that changed after the tool read it`);
          assert.ok(m.cmd === 'verdict' ? /PASS/.test(m.file) && !m.look : m.cmd === 'status' && before.rec.pass?.lookOwed === true && before.rec.pass.sha === before.sha, `${route}: verified by something else than a PASS report`);
          assert.ok(!before.blocked.has(pass.checked), `${route}: a commit that failed a check was verified`);
          assert.ok(!before.inside(pass.checked).some((c) => before.fenced.includes(c)), `${route}: a commit that holds a replaced builder's own commit, or a copy of it, was verified`);
        }
        // 3. a PASS on record next to an open attempt is for that attempt's commit (else the task was closed with it)
        if (after.rec.pass && after.open) assert.equal(after.rec.pass.sha, after.sha, `${route}: a PASS outlived its commit`);
        // 4. the checks change only through verdict; each report is on record once; every check is about the commit
        //    an attempt handed in (here nothing is rebased, so that is the commit the report names)
        if (m.cmd !== 'verdict') assert.deepEqual(after.rec.checks, before.rec.checks, `${route}: the checks changed without a verdict`);
        assert.equal(new Set(after.rec.checks.map((c) => c.report)).size, after.rec.checks.length, `${route}: a report is on record twice`);
        for (const c of after.rec.checks.slice(before.rec.checks.length)) {
          assert.ok(before.inside(c.checked).includes(c.sha) && after.rec.attempts.some((x) => x.n === c.attempt && x.sha === c.sha), `${route}: a check on a commit nobody handed in`);
          assert.ok(!before.inside(c.checked).some((x) => before.fenced.includes(x)), `${route}: a check on a replaced builder's own commit was counted`);
          assert.ok(c.checked === p.sha[m.file.split(' ')[0]] && c.report === path.basename(p.report[m.file]) && c.report.startsWith('T-1-verify-'), `${route}: the check is not about the commit, or not from the file, the report's name says`);
          assert.ok(c.verdict !== 'PASS' || !before.blocked.has(c.checked), `${route}: a PASS for a commit that failed was taken`);
        }
        // 8. who says PASS: a PASS goes on record only for a report a verifier is on record for as it is now, or by
        //    day on the user's word, and then it is never called a verifier's PASS; overnight never without the record
        const newPass = after.rec.pass && after.rec.pass.at !== before.rec.pass?.at ? after.rec.pass : null;
        for (const c of [...after.rec.checks.slice(before.rec.checks.length).filter((x) => x.verdict === 'PASS'), ...(newPass ? [newPass] : [])]) {
          if (p.proven.has(c.report)) assert.equal(c.by, 'verifier', `${route}: a verifier's PASS is on record as ${c.by}`);
          else assert.ok(c.by === 'user' && c.reason === 'the user said so' && m.when === 'reason', `${route}: a PASS on record for ${c.report}, which no verifier is on record for (by ${c.by}, ${m.when})`);
          tally[c.by]++; if (/reformat/.test(c.report)) tally.reformatTaken++;
        }
        if (newPass) assert.match(after.row, newPass.by === 'user' ? /\| (✅ VERIFIED|🔎 VERIFYING) passed on the user's word: the user said so · sha / : /\| (✅ VERIFIED|🔎 VERIFYING) verifier PASS /, `${route}: the status does not start with whose PASS it is`);
        if (after.cls === 'VERIFIED' && after.rec.pass?.by === 'user') assert.match(after.row, /passed on the user's word/, `${route}: closed on the user's word, and the row does not say so`);
        if (r.j.error?.reason === 'unproven') {
          assert.ok(m.cmd === 'verdict' && !p.proven.has(path.basename(p.report[m.file])) && m.when !== 'reason', `${route}: refused as unproven`);
          assert.equal(r.code, night ? 3 : 1, `${route}: unproven is exit 1 by day and 3 overnight`);
          assert.equal(/--reason/.test(r.j.next || ''), !night, `${route}: by day NEXT names --reason, overnight it does not (${r.j.next})`);
          // the route NEXT names first, by day and overnight: one verifier agent's own report on that commit closes the task
          const via = /^start one verifier agent \(Agent tool\) on (\w{7}): its own report, written with the Write tool as (T-1-verify-\w{7}-r2\.md) /.exec(r.j.next || '');
          assert.ok(via && p.sha.w1.startsWith(via[1]), `${route}: NEXT does not name the route (${r.j.next})`);
          fs.writeFileSync(path.join(p.root, '.claude', 'reports', via[2]), fs.readFileSync(path.join(p.root, p.report['w1 PASS']), 'utf8')); verifierWrote(p.root, `.claude/reports/${via[2]}`);
          const routed = await run(p.root, ['verdict', 'T-1', `.claude/reports/${via[2]}`, ...(m.look ? ['--look-owed'] : [])], night), end = look(p);
          assert.ok(routed.code === 0 && !end.parked && (before.cls === 'VERIFIED' ? end.cls === 'VERIFIED' : end.rec.pass?.by === 'verifier' && end.cls === (m.look ? 'VERIFYING' : 'VERIFIED')), `${route}: the route NEXT names is a dead end (exit ${routed.tag} ${routed.j.error?.message || ''}, ${end.key})`);
          fs.rmSync(path.join(p.root, '.claude', 'reports', via[2])); put(p, files); tally.routed++;
          tally[night ? 'refusedAtNight' : 'refusedByDay']++; if (/replayed/.test(m.file)) tally.replayRefused++;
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
        //    …and only that: a hand-in is refused as "already failed" only for a commit that did (nothing is rebased here)
        if (r.tag === '1 already-failed' && m.cmd === 'status') assert.ok(before.blocked.has(p.headOf[before.open.worktree]), `${route}: a commit that never failed was refused as the failed change`);
        //    a further report on a commit that failed is that check's second report: never "about another commit"
        if (m.cmd === 'verdict' && before.blocked.has(p.sha[m.file.split(' ')[0]])) assert.ok(!/stale-sha/.test(r.tag), `${route}: a report on a failed commit was sent away as stale`);
        //    a BLOCK that sends the row back to ⬜ OPEN ends the attempt it was about: the next builder starts, no takeover
        if (m.cmd === 'verdict' && after.cls === 'OPEN' && before.cls !== 'OPEN') assert.equal(after.open, null, `${route}: the row is ⬜ OPEN and the blocked attempt still holds the task`);
        // 7. the command a refusal names as NEXT is accepted: start and ⬜ OPEN by the row they need, the others by running them
        if (r.code !== 0 && /^registry\.mjs start /.test(r.j.next || '')) assert.ok(before.cls === 'OPEN' && !before.parked, `${route}: NEXT names start, which this row refuses (${r.j.next})`);
        if (r.code !== 0 && /^registry\.mjs status T-1 "⬜ OPEN/.test(r.j.next || '')) assert.ok(ALLOWED_TO_OPEN.includes(before.cls) && !before.parked, `${route}: NEXT names ⬜ OPEN, which this row refuses`);
        const cd = r.code !== 0 && /^cd "([^"]+)" && node "[^"]+" status T-1 "🔧 BUILT"/.exec(r.j.next || ''), vd = r.code !== 0 && /(?:^| {3}· {3}or, only on the user's word: )registry\.mjs verdict T-1 (\S+)/.exec(r.j.next || '');
        if (cd || vd) {
          const next = cd ? await run(cd[1], ['status', 'T-1', '🔧 BUILT'], night) : await run(p.root, ['verdict', 'T-1', vd[1], ...(/ --look-owed/.test(r.j.next) ? ['--look-owed'] : []), ...(/ --reason /.test(r.j.next) ? ['--reason', 'the user said so'] : [])], night);
          assert.equal(next.code, 0, `${route}: NEXT (${r.j.next}) is refused in turn: ${next.j.error?.message}`);
          if (cd) assert.equal((await run(cwd, args, night)).code, 0, `${route}: after its NEXT (${r.j.next}) the same command is refused again: a circle`);
          put(p, files);
        }
        if (r.code === 0 && !seen.has(after.key)) { seen.set(after.key, route); if (after.cls !== 'VOID' && !/· main .*(reopened|a fence|PASS)/.test(after.key) && !(leave && leave.test(after.key)) && at.n + 1 < depth) queue.push({ s: snap(p), route: after.key, n: at.n + 1 }); }
      }
    }));
    assert.ok(seen.size <= 260, `more than 260 states (${[...seen.keys()].join(' | ')})`);
  }
  for (const m of musts) assert.ok(seen.has(m), `"${m}" is never reached; reached: ${[...seen.keys()].sort().join(' | ')}`);
  assert.ok(edges > least, `${edges} commands`);
  return tally;
}
