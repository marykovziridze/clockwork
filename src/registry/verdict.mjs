// registry source: verdict: reading a verifier's report, counting the checks, parking a task at the limits. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { Busy, refuse } from './defs.mjs';
import { cellText, exists, keyOf, mustBeLocal, real, sha } from './helpers.mjs';
import { classify, statusOf } from './parse.mjs';
import { locked } from './storage.mjs';
import { parseId } from './shared.mjs';
import { findRow, planStatus, putRow } from './mint.mjs';
import { blockedHit, checkCounts, commitTask, fingerprint, gitTry, headIn, isAncestor, isTaskId, nightNow, nowIso, openAttempt, openTask, patchIds, prepTask, printOf, readTask, stop, whereOf, writeTask } from './attempts.mjs';
import { passProof, textHash } from './written.mjs';
import { leftOf, restatus, taskJson } from './start.mjs';

// ---------- verdict T-12 <report> [<report> …] [--look-owed] [--reason "<what the user said>"] ----------
// The one command that turns a verifier's report into a move: it reads the VERDICT line itself, so no session copies
// a result into a row by hand. What holds on every route (test/task-verdict-routes.test.mjs walks them; keep it green):
//   1. A task with an attempt reaches ✅ VERIFIED only on a PASS this command read for the commit on record (that
//      commit, one that holds it, or its rebased copy), and never for a commit that failed a check or that holds a
//      replaced attempt's own commits. `status … ✅` closes only what this command passed (attempts.mjs, holderRule).
//   2. The counts change only here, and a report counts once: by its path and content. Failed = the different builder
//      commits with a BLOCK since the user's last reopen; not measured = the different PARTIAL reports on the commit
//      on record. The same file again answers "already recorded" and writes nothing.
//   3. At a limit (tasks.failLimit, tasks.partialLimit; default 2) the task is parked with a question: exit 0, and
//      "parked" in the answer. A parked task takes no verdict, by day or overnight; only the user's reopen moves it.
//   4. A refusal writes nothing: neither the row nor the record. Every git question is asked before the first write.
//   5. A commit that failed stays failed: reopen resets the counts, not that.
//   6. A NEXT line names a command the task accepts as it stands (start on an open row, 🔧 BUILT from the holder's
//      worktree while that is still on its branch), or none.
//   7. A PASS goes on record only when a verifier agent is on record as the writer of each PASS report as it is now,
//      or by day on the user's word (--reason); overnight never without the first. The list is in written.mjs. It is
//      the last question asked, so its NEXT (the same command with --reason) is accepted.
// Which task record the report is judged against, by the row's status:
//   🔧 🔎 🚀 with a commit on record      the open attempt
//   🔧 🔎 🚀 legacy, or with no attempt   as before the tool kept records: the report's own commit, no "which commit"
//   ✅ with a passed attempt             that attempt: a BLOCK arriving late reopens the task; PASS, PARTIAL are kept
//   ⬜ and the report's commit failed     the late report of a second verifier: kept, counted once; a PASS is refused
//   anything else                         refused: no hand-in (exit 1 by day, 3 overnight)
const NAME_RE = /^([A-Z]+)-(\d+)-verify-([0-9a-fA-F]{7,40})(?:-([A-Za-z0-9]{1,12}))?\.md$/; // the ID in upper case, as every command takes it
// Strict to close: "VERDICT: PASS · <url or checks> · <sha> · <date>", PASS optionally followed by a parenthesis
// ("PASS (scoped to …)"). Upper case only: verify-change writes an agent's own "VERDICT:" in lower case to defuse it.
const PASS_RE = /^VERDICT:\s*PASS(\s*\([^)]*\))?\s*·[^·]+·\s*([0-9a-fA-F]{7,40})\b/; // the second field: a URL, or the checks in words
const RANK = { PASS: 1, PARTIAL: 2, BLOCK: 3 }, CHECKABLE = ['BUILT', 'VERIFYING', 'LIVE-UNVERIFIED'];
const agree = (x, y) => { const a = x.toLowerCase(), b = y.toLowerCase(); return a.startsWith(b) || b.startsWith(a); };
const worstOf = (list) => list.reduce((w, r) => (RANK[r.verdict] > RANK[w.verdict] ? r : w));

// One report file. Tolerant to fail, strict to close: a verdict line is a line that, after leading spaces and
// markdown marks, starts with "VERDICT:" and whose first field holds exactly one of PASS, BLOCK, PARTIAL (the
// template's "PASS | BLOCK | PARTIAL" holds three and is skipped). Several lines: the worst wins. A PASS line counts
// only in the exact format, with a sha that agrees with the file's name. verdict null: no verdict line (`why`).
function readReport(ctx, key, arg) {
  const reports = real(path.join(ctx.root, ctx.cfg.registryDir, 'reports')), relDir = path.relative(ctx.root, reports) || '.', name = path.basename(String(arg));
  const m = NAME_RE.exec(name);
  if (!m) stop('bad-report', `${arg} is not a verdict file: its name is <ID>-verify-<sha7>.md, or <ID>-verify-<sha7>-<label>.md for a second verifier or a second run (a label: 1 to 12 letters or digits)`);
  if (keyOf(m[1].toUpperCase(), m[2]) !== key) stop('bad-report', `${arg} names ${m[1]}-${m[2]}, not ${key}`);
  const cands = [process.cwd(), ctx.root, path.join(ctx.root, ctx.cfg.registryDir), reports].map((b) => path.resolve(b, String(arg)));
  const file = cands.find((c) => exists(c) && path.dirname(real(c)) === reports), elsewhere = !file && cands.find((c) => exists(c));
  // a verdict file is a real file under its own name: a link could carry another task's or another commit's report
  if (file && (fs.lstatSync(file).isSymbolicLink() || path.basename(real(file)) !== name)) stop('bad-report', `${arg} is a link, not a verdict file: the report is read under its own name`);
  if (!file) stop('bad-report', elsewhere ? `${arg} was found at ${elsewhere}, but a verdict lives in ${relDir}/: copy it with registry.mjs report ${name} --from "${elsewhere}"` : `${arg}: no such file in ${relDir}/`);
  const body = fs.readFileSync(mustBeLocal(file), 'utf8'), named = m[3].toLowerCase();
  const out = { hash: textHash(body), name: path.basename(real(file)), rel: `${relDir}/${path.basename(real(file))}`, sha: named, file: `${relDir}/${path.basename(real(file))}#${sha(body).slice(0, 12)}`, verdict: null, scope: '', why: 'holds no verdict line ("VERDICT: PASS, BLOCK or PARTIAL · …")', notMeasured: '' };
  for (const raw of body.split(/\r?\n/)) {
    const l = raw.replace(/[*`]/g, '').replace(/^[\s#>-]+/, '');
    if (!out.notMeasured) out.notMeasured = /^NOT MEASURED\s*:?\s*(.+)$/i.exec(l)?.[1].trim() || '';
    if (!l.startsWith('VERDICT:')) continue;
    const words = ['PASS', 'BLOCK', 'PARTIAL'].filter((w) => new RegExp(`\\b${w}\\b`).test(l.slice(8).split('·')[0]));
    if (words.length !== 1) continue;
    let scope = '';
    if (words[0] === 'PASS') {
      const p = PASS_RE.exec(l);
      if (!p || !agree(p[2], named)) { out.why = `holds a PASS line that is not "VERDICT: PASS · <url or checks> · ${named.slice(0, 7)}… · <date>" (the sha on the line must be the one in the file's name)`; continue; }
      scope = (p[1] || '').trim();
    }
    if (!out.verdict || RANK[words[0]] > RANK[out.verdict]) Object.assign(out, { verdict: words[0], scope });
  }
  return out;
}

// One answer per question and command: asked once before the lock (the slow git calls), reused inside it.
const memo = (ctx, k, fn) => { const m = (ctx.vmemo ||= new Map()); if (!m.has(k)) m.set(k, fn()); return m.get(k); };
// The commit a report's name carries, read as an object id only (a branch or tag of that name does not stand in):
// the one object with that prefix, when it is a commit. null: no such commit, or the prefix fits several objects.
const commitOf = (ctx, named) => memo(ctx, `commit ${named}`, () => {
  const ids = (gitTry(ctx.root, ['rev-parse', `--disambiguate=${named}`]) || '').split('\n').filter((l) => /^[0-9a-f]{40,}$/.test(l));
  const commits = ids.filter((id) => gitTry(ctx.root, ['cat-file', '-t', id]) === 'commit');
  return commits.length === 1 ? commits[0] : null;
});
// The commit fence: a replaced or stopped attempt's own commits (left.own) can never be verified, nor anything that
// holds them. An attempt that stopped before its first commit left none, so it fences nothing. The user's reopen
// lifts it (fenceOff), with the write fence.
const fencedBy = (ctx, st, R) => memo(ctx, `fence ${R} ${st.attempts.map((x) => `${x.n}${x.end}${x.fenceOff ? 'off' : ''}${x.left?.own?.length || 0}`).join()}`, () =>
  st.attempts.find((x) => ['superseded', 'stopped'].includes(x.end) && !x.fenceOff && (x.left?.own || []).slice(0, 500).some((c) => c === R || isAncestor(ctx.root, c, R))) || null);
// Which commit is the report about? R belongs to the attempt when it is the commit handed in, holds it (merged
// forward), was recognised before (landed), or is its rebased copy: every patch-id of the hand-in is among the
// commits of <the attempt's base>..R (at most 500). Anything else is a stale sha, and nothing is counted.
const belongs = (ctx, att, R) => memo(ctx, `belongs ${att.n} ${att.sha} ${R}`, () => {
  if (R === att.sha || (att.landed || []).includes(R) || isAncestor(ctx.root, att.sha, R)) return { ok: true, landed: false };
  const got = att.patches?.length ? fingerprint(ctx.root, att.base, R) : null;
  return { ok: !!got && att.patches.every((p) => got.patches.includes(p)), landed: true };
});
// …nor a rebased copy of them: a commit beyond the hand-in (among <the attempt's base>..R, and not one of the
// hand-in's own patches) with the patch-id of one of a fenced attempt's own commits. A new builder that writes the
// same patch itself hands it in, so its own work is never fenced.
const copyFencedBy = (ctx, st, att, R) => memo(ctx, `copy ${R} ${att.n} ${att.sha} ${st.attempts.map((x) => `${x.n}${x.end}${x.fenceOff ? 'off' : ''}`).join()}`, () => {
  const old = st.attempts.filter((x) => ['superseded', 'stopped'].includes(x.end) && !x.fenceOff && x.left?.own?.length);
  if (!old.length || R === att.sha) return null;
  const mine = new Set(att.patches || []), beyond = (fingerprint(ctx.root, att.base, R)?.patches || []).filter((p) => !mine.has(p));
  return (beyond.length && old.find((x) => (patchIds(ctx.root, ['--no-walk', ...x.left.own.slice(0, 500)]) || []).some((p) => beyond.includes(p)))) || null;
});
export const tool = (ctx) => path.join(ctx.root, '.claude', 'tools', 'registry.mjs');
const times = (n) => (n === 2 ? 'twice' : `${n} times`);
// How a PASS is named in the row and the answer: a verifier's, or the user's word (never called a verifier's PASS).
export const passed = (proof, scope = '') => (proof.by === 'user' ? `passed on the user's word${scope}: ${proof.reason} ·` : `verifier PASS${scope}`);

export function cmdVerdict(ctx, a) {
  const id = parseId(a._[1]), files = a._.slice(2), look = !!a['look-owed'];
  if (!isTaskId(ctx, id.key, a.file) || !files.length) refuse('usage: verdict <task ID> <report> [<report> …] [--look-owed] [--reason "<what the user said>"]   (a report: <registryDir>/reports/<ID>-verify-<sha7>.md, or …-<sha7>-<label>.md)');
  const reports = [...new Map(files.map((f) => readReport(ctx, id.key, f)).map((r) => [r.rel, r])).values()], named = reports[0].sha;
  if (reports.some((r) => !agree(r.sha, named))) stop('bad-report', `one verdict takes the reports on one commit: ${reports.map((r) => r.name).join(', ')} name different commits`);
  prepTask(ctx, id.key, a.file);
  try { // the slow questions, before the lock
    const st = readTask(ctx, id.key), R = st && commitOf(ctx, named), open = st && openAttempt(st);
    if (R) { fencedBy(ctx, st, R); if (open?.sha) { belongs(ctx, open, R); copyFencedBy(ctx, st, open, R); } }
  } catch (e) { if (e instanceof Busy) throw e; /* the command itself reports the record */ }
  return locked(ctx, () => {
    const found = findRow(ctx, a), { live } = found, key = found.row.key, t = openTask(ctx, a, live, found.row);
    const row = t ? t.row : found.row, st = t?.st || null, cls = classify(statusOf(row.text)?.text || ''), N = nightNow(ctx), lim = ctx.cfg.tasks;
    if (st) ctx.task = taskJson(ctx, st, cls);
    if (st?.needsUser) stop('parked', `${key} is parked and waits for the user: ${st.needsUser.question} No verdict is taken until then. By day: registry.mjs reopen ${key} --reason "<what the user said>"`, 3);
    // a report is on record by its path, once: the same file again is "already recorded"; the same path with other
    // content is refused (a second count, or a changed verdict, takes a new report name)
    const changed = st && reports.map((r) => [r, st.checks.find((c) => c.report === r.name && c.file !== r.file)]).find(([, c]) => c);
    if (changed) { ctx.next = `a new check writes a new report name (a label such as -r2: ${key}-verify-${named.slice(0, 7)}-r2.md)`; stop('report-changed', `${changed[0].rel} is on record already (${changed[1].verdict}) and has changed since: a report counts once, as it was read. Nothing is counted`); }
    const fresh = st ? reports.filter((r) => !st.checks.some((c) => c.file === r.file)) : reports;
    if (!fresh.length) { ctx.next = `a new check writes a new report name (a label such as -r2: ${key}-verify-${named.slice(0, 7)}-r2.md)`; return `${key} already recorded (${reports.map((r) => r.name).join(', ')}): nothing changed`; }
    // No verdict line: by day the report is refused. Overnight it is a check that measured nothing, so a broken
    // report cannot hold a task for ever.
    const mute = reports.filter((r) => !r.verdict);
    if (mute.length && !N.on) stop('bad-report', `${mute[0].rel} ${mute[0].why}`);
    for (const r of mute) Object.assign(r, { verdict: 'PARTIAL', mute: true });
    const top = worstOf(reports), worst = top.verdict, s7 = named.slice(0, 7), at = nowIso();
    const prove = () => passProof(ctx, a, key, reports, `registry.mjs verdict ${key} ${reports.map((r) => r.rel).join(' ')}${look ? ' --look-owed' : ''}`);
    if (!st) { // not a git project: no record, no counting; the row moves by what the report says
      if (!CHECKABLE.includes(cls)) stop('not-built', `${key} is ${cls}: a verdict is taken on a row that is 🔧 BUILT, 🔎 VERIFYING or 🚀 LIVE-UNVERIFIED`);
      const proof = worst === 'PASS' ? prove() : null;
      const to = worst === 'PASS' ? (look ? `🔎 VERIFYING ${passed(proof)} sha ${s7} · ${top.rel} · the user's look owed` : `✅ VERIFIED ${passed(proof, top.scope ? ` ${top.scope}` : '')} sha ${s7} · ${top.rel}`) : worst === 'BLOCK' ? `⬜ OPEN verifier BLOCK sha ${s7} · ${top.rel}` : `🔧 BUILT not measured · ${top.rel}`;
      putRow(live, row, planStatus(ctx, live, row, row.id, (s) => restatus(s, cellText(to))));
      return `${key} ${worst} for ${s7} (not a git project: checks are not counted)`;
    }
    const R = commitOf(ctx, named);
    if (!R) stop('bad-report', `${top.name} names ${named}, which is not a commit in this repository: the report is about another checkout, or the name is wrong`);
    const open = openAttempt(st), refuseFenced = (fenced) => stop('replaced', `${key}: ${s7} holds the commits of attempt ${fenced.n}${fenced.branch ? ` (branch ${fenced.branch})` : ''}, which was ${fenced.end === 'stopped' ? 'stopped' : 'replaced'}: nothing that includes them is verified${open?.sha ? `. The check is run on the commit the new builder handed in (${open.sha.slice(0, 7)})` : ''}`, 3);
    if (fencedBy(ctx, st, R)) refuseFenced(fencedBy(ctx, st, R));
    // which attempt (the table at the top)
    let att = null, late = null;
    const noHandIn = () => {
      ctx.next = open ? `from ${whereOf(ctx, open).split(',')[0]}, after its last commit: registry.mjs status ${key} "🔧 BUILT"` : cls === 'OPEN' ? `registry.mjs start ${key}   (from the worktree the task is built in; then 🔧 BUILT from there)` : null;
      stop('no-hand-in', `${key}: nothing was handed in, so there is nothing a verdict could be about (the row is ${cls}${open ? `; attempt ${open.n} has not set 🔧 BUILT yet` : ''})`, N.on ? 3 : 1);
    };
    if (CHECKABLE.includes(cls)) { if (open?.sha) att = open; else if (open) noHandIn(); }
    // ✅: the attempt the PASS closed; a task closed by a version that left its attempt open: that open attempt
    else if (cls === 'VERIFIED') att = st.attempts.filter((x) => x.end === 'passed').at(-1) || (open?.sha ? open : null);
    else if (cls === 'OPEN') { late = blockedHit(st, [R]); if (!late) noHandIn(); }
    else stop('not-built', `${key} is ${cls}: a verdict is taken on a row that is 🔧 BUILT, 🔎 VERIFYING or 🚀 LIVE-UNVERIFIED`);
    let fit = att ? belongs(ctx, att, R) : { ok: true, landed: false };
    // a report on an earlier commit that failed already (the refuter's, arriving after the rebuild was handed in):
    // it is that failed check's second report, whatever the row says now
    if (!fit.ok && blockedHit(st, [R])) { late = blockedHit(st, [R]); att = null; fit = { ok: true, landed: false }; }
    if (att && fit.ok && copyFencedBy(ctx, st, att, R)) refuseFenced(copyFencedBy(ctx, st, att, R));
    if (!fit.ok) {
      const head = cls !== 'VERIFIED' && headIn(att.worktree), live2 = head && (!att.branch || att.branch === 'HEAD' || gitTry(att.worktree, ['rev-parse', '--abbrev-ref', 'HEAD']) === att.branch);
      // 🔧 BUILT from the builder's worktree helps only when that worktree now holds what the report is about (a
      // rebase, a new commit): then it records that commit and this verdict goes through. Else it is named nowhere.
      const moved = live2 && head !== att.sha && (head === R || isAncestor(ctx.root, head, R)) && !blockedHit(st, [head]);
      const what = `${key}: the report is about ${s7}, and the commit handed in is ${att.sha.slice(0, 7)} (attempt ${att.n}); ${s7} neither holds it nor is its rebased copy, so nothing is counted`;
      if (cls === 'VERIFIED') stop('stale-sha', what);
      if (moved) { ctx.next = `cd "${att.worktree}" && node "${tool(ctx)}" status ${key} "🔧 BUILT"   (records the commit that worktree has now; then this verdict again)`; stop('stale-sha', `${what}. The builder's worktree has moved on to ${head.slice(0, 7)} (a rebase, a new commit): 🔧 BUILT from there records it`); }
      if (live2) { ctx.next = null; stop('stale-sha', `${what}. A report on another commit is not taken: the check is run on ${att.sha.slice(0, 7)}`); }
      if (N.on) stop('stale-sha', `${what}, and the builder's worktree (${whereOf(ctx, att)}) is gone or no longer on its branch, so the commit cannot be recorded again overnight`, 3);
      ctx.next = `registry.mjs status ${key} "⬜ OPEN <why it is handed in again>"   (then registry.mjs start ${key} from the checkout that holds the commit, and 🔧 BUILT from there)`;
      stop('stale-sha', `${what}, and the builder's worktree (${whereOf(ctx, att)}) is gone or no longer on its branch`);
    }
    const mine = att?.sha || late?.sha || R, change = att ? att.change ?? printOf(att) : late?.change ?? null; // printOf: a hand-in recorded before `change` existed
    const failedBefore = worst === 'PASS' && blockedHit(st, [R, mine], [change]);
    if (failedBefore) {
      ctx.next = cls === 'OPEN' && !open ? `registry.mjs start ${key}   (from the worktree the fix is built in; then 🔧 BUILT from there)` : null;
      stop('already-failed', `${key}: ${s7} already failed a check (${failedBefore.report}); a PASS for it is not taken. A changed commit is handed in and checked${N.on ? '' : '; the user can also reopen the task (registry.mjs reopen), which resets the count, not this'}`);
    }
    const proof = worst === 'PASS' ? prove() : null, who = proof ? { by: proof.by, ...(proof.reason ? { reason: proof.reason } : {}) } : {}; // the last question: every refusal above comes first
    for (const r of fresh) st.checks.push({ attempt: att?.n ?? late?.attempt ?? null, sha: mine, change, checked: R, verdict: r.verdict, report: r.name, file: r.file, night: N.night, at, ...(r.mute ? { mute: true } : {}), ...who });
    if (att && fit.landed && !(att.landed ||= []).includes(R)) att.landed.push(R);
    const n = checkCounts(st, mine);
    if (late || (cls === 'VERIFIED' && worst !== 'BLOCK')) { // kept on record; the row does not move
      writeTask(ctx, st); ctx.task = taskJson(ctx, st, cls);
      return `${key} ${worst} for ${s7} recorded; the row stays ${cls}${late ? ` (that commit had failed already: it counts once, ${n.failed} of ${lim.failLimit} failed checks)` : ''}`;
    }
    let to, result, parked = null;
    if (worst === 'PASS') {
      st.pass = { attempt: att?.n ?? null, sha: mine, checked: R, report: top.name, file: top.file, at, night: N.night, lookOwed: look, ...who };
      const word = proof.by === 'user' ? 'passed on the user\'s word (no verifier\'s PASS)' : 'verifier PASS';
      if (look) {
        to = `🔎 VERIFYING ${passed(proof)} sha ${s7} · ${top.rel} · the user's look owed`; result = `${key} ${word} for ${s7} recorded; the user's look is owed, the row stays 🔎 VERIFYING`;
        ctx.next = `after the user's look: registry.mjs status ${key} "✅ VERIFIED the user's look <date> · ${proof.by === 'user' ? 'on the user\'s word' : 'verifier PASS'} ${top.rel}"`;
      } else {
        if (att) Object.assign(att, { end: 'passed', ended: at });
        to = `✅ VERIFIED ${passed(proof, top.scope ? ` ${top.scope}` : '')} sha ${s7} · ${top.rel}`; result = `${key} ✅ VERIFIED: ${word} for ${s7} (${top.name})`;
      }
    } else if (worst === 'BLOCK') {
      st.pass = null; st.legacy = false;
      if (n.failed >= lim.failLimit) {
        const names = [...new Map(st.checks.slice(st.floor || 0).filter((c) => c.verdict === 'BLOCK').map((c) => [c.change || c.sha, c.report])).values()];
        parked = { why: 'failed-checks', note: `failed ${n.failed} checks`, question: `Failed ${n.failed} checks (reports ${names.join(', ')}). Reopen with a changed brief, or void it?` };
      } else {
        if (att) Object.assign(att, { end: 'blocked', ended: at });
        to = `⬜ OPEN verifier BLOCK${cls === 'VERIFIED' ? ' after PASS' : ''} sha ${s7} · ${n.failed} of ${lim.failLimit} failed checks · ${top.rel}`; result = `${key} verifier BLOCK for ${s7}: ${n.failed} of ${lim.failLimit} failed checks; the row is ⬜ OPEN`;
        ctx.next = `a builder reworks it: registry.mjs start ${key} (from its worktree), commits the fix on top, then 🔧 BUILT`;
      }
    } else {
      st.pass = null;
      if (n.notMeasured >= lim.partialLimit) {
        const whyNot = top.mute ? `${top.name} ${top.why.split(' (')[0]}` : top.notMeasured ? [...top.notMeasured].slice(0, 120).join('') : `see ${top.name}`;
        parked = { why: 'not-measured', note: `not measured ${times(n.notMeasured)}`, question: `Could not be checked ${times(n.notMeasured)}: ${whyNot.replace(/[.\s]+$/, '')}. Fix that, then reopen.` };
      } else {
        to = cls === 'LIVE-UNVERIFIED' ? null : `🔧 BUILT not measured (${n.notMeasured} of ${lim.partialLimit}) · ${top.rel}`; result = `${key} not measured for ${s7} (${n.notMeasured} of ${lim.partialLimit}); the row ${to ? 'is 🔧 BUILT' : 'stays 🚀 LIVE-UNVERIFIED'}`;
        ctx.next = `what could not be measured is put right, then a new check writes a new report name (a label such as -r2: ${key}-verify-${s7}-r2.md)`;
      }
    }
    if (parked) {
      const question = cellText(parked.question);
      if (att) Object.assign(att, { end: 'stopped', ended: at, left: leftOf(ctx, att, null, parked.note) });
      st.needsUser = { why: parked.why, since: at, question };
      to = `⏸ PARKED needs the user: ${question}`; result = `${key} parked, needs the user: ${question}`;
      ctx.parked = true; ctx.next = `take the next item; by day the user answers: registry.mjs reopen ${key} --reason "<what the user said>"`;
    }
    const note = cellText(`not measured (${n.notMeasured} of ${lim.partialLimit}) · ${top.rel}`);
    commitTask(ctx, st, live, row, planStatus(ctx, live, row, row.id, (s) => (to ? restatus(s, cellText(to)) : `${s} · ${note}`)));
    ctx.task = taskJson(ctx, st, to ? classify(to) : cls);
    return result;
  });
}
