// onboard source: apply and restore: writing a staging copy into the project, with a backup. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { APPLYING, MANIFEST, PLAN, PRISTINE, WORKDIR, exists, git, now, readText, real, refuse, sha, stamp, walk, within, writeAtomic } from './common.mjs';
import { liveSessions } from './sessions.mjs';
import { census } from './census.mjs';
import { compare } from './compare.mjs';
import { OB_SELF, applySkip, approved, q, restoreText } from './migrate.mjs';
import { designCoverage } from './coverage.mjs';

// The undo as code (cross-check F-13): delete what apply created (CREATED.txt), copy every backed-up file back
// (SHA256SUMS), and check each restored file against its recorded hash.
export function restoreBackup(projectArg, backupArg) {
  const proj = real(path.resolve(projectArg)), b = real(path.resolve(backupArg));
  const sumsFile = path.join(b, 'SHA256SUMS'), createdFile = path.join(b, 'CREATED.txt');
  if (!exists(sumsFile) || !exists(createdFile)) refuse(`${b} is not an apply backup (no SHA256SUMS or CREATED.txt)`);
  const inside = (rel) => { const t = path.resolve(proj, rel); if (!within(t, proj) || t === proj) refuse(`${rel} is outside ${proj}`); return t; };
  const sums = readText(sumsFile).split('\n').filter(Boolean).map((l) => { const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(l); if (!m) refuse(`SHA256SUMS line not understood: ${l}`); return { h: m[1], rel: m[2] }; });
  const created = readText(createdFile).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  for (const x of sums) { const buf = fs.readFileSync(path.join(b, x.rel)); if (sha(buf) !== x.h) refuse(`the backup of ${x.rel} does not match SHA256SUMS; nothing restored`); }
  let removed = 0;
  for (const rel of created) { const t = inside(rel); if (exists(t)) { fs.rmSync(t, { force: true }); removed++; } }
  for (const x of sums) { const t = inside(x.rel); fs.mkdirSync(path.dirname(t), { recursive: true }); fs.copyFileSync(path.join(b, x.rel), t); if (sha(fs.readFileSync(t)) !== x.h) throw new Error(`${x.rel} did not verify after restore`); }
  return { restored: sums.length, removed };
}
function isLinkedWorktree(dir) {
  const r = git(dir, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']);
  if (!r.ok) return null;
  const [g, c] = r.out.split('\n');
  return real(g) !== real(c) ? path.dirname(c) : null;
}
export function apply(stagingArg, projectArg, { yes = false, allowLive = false, resume = false } = {}) {
  const st = real(path.resolve(stagingArg)), proj = real(path.resolve(projectArg));
  const say = [];
  if (!exists(path.join(st, MANIFEST))) refuse(`${st} has no ${MANIFEST}; not a staging copy made by "onboard.mjs stage"`);
  const man = JSON.parse(readText(path.join(st, MANIFEST)));
  if (real(man.project) !== proj) refuse(`this staging copy was made from ${man.project}, not ${proj}`);
  if (within(proj, st) || within(st, proj)) refuse('staging and project folders overlap');
  // registry.mjs refuses inside a worktree whose main copy has no Clockwork, so an apply here would leave a project
  // no tool can write to.
  const mainOf = isLinkedWorktree(proj);
  if (mainOf) refuse(`${proj} is a linked git worktree of ${mainOf}; registry.mjs would refuse to run here. Onboard the main checkout (${mainOf}) instead. Nothing written.`);
  const planPath = path.join(st, PLAN);
  const planText = exists(planPath) ? readText(planPath) : null;
  if (planText === null) refuse(`no ${PLAN} in the staging folder; apply needs the plan the user read, --yes included. Nothing written.`);
  if (!yes && !approved(planText)) refuse(`${PLAN} does not say "approved: true"; the user approves the plan first (or pass --yes when they say so in this session). Nothing written.`);
  // The proof is re-run here, not taken from the session's word (cross-check F-9: apply --yes wrote a project that
  // compare had just called LOST). census-before.json is the census of the fresh copy (skill step 4).
  {
    const cbPath = path.join(st, WORKDIR, 'census-before.json');
    let before = null;
    try { before = JSON.parse(readText(cbPath)); } catch { /* checked below */ }
    if (!before || before.version !== 1 || !before.files) refuse(`${path.relative(st, cbPath)} is missing or not a census: run onboard.mjs census on the fresh staging copy (skill step 4) before anything changes it, or re-stage. Nothing written.`);
    // The baseline is the read-only before-copy, not a file anyone can rewrite (verify-g3 N4): a census-before.json
    // that no longer matches pristine/ was taken again after staging changed, and is refused.
    const pr = path.join(st, PRISTINE);
    if (!exists(pr)) refuse(`no before-copy (${PRISTINE}) in this staging copy, so nothing proves what it held at stage time; re-stage. Nothing written.`);
    const base = census(pr);
    const sig = (c) => Object.keys(c.files).sort().map((f) => `${f}:${(c.files[f].lines || []).map((l) => l[1]).join(',')}`).join('\n');
    if (sig(base) !== sig(before)) refuse(`${path.relative(st, cbPath)} does not match the before-copy ${PRISTINE}: the baseline was taken again after staging changed. Re-stage, or onboard.mjs rebase, which rebuilds both. Nothing written.`);
    const cmp = compare(base, census(st), planText);
    if (cmp.lost.length) refuse(`compare finds ${cmp.lost.length} item(s) LOST (${cmp.lost.slice(0, 3).map((x) => x.where || x.id).join(', ')}${cmp.lost.length > 3 ? ' …' : ''}): run onboard.mjs compare and fix staging first. Nothing written.`);
    say.push(`compare re-run before writing: nothing lost (${cmp.reportOnly.length} line(s) only in the onboarding archive, named by the plan)`);
  }
  // Every line of the old design file needs a destination before anything is written (no side-by-side for the user).
  const cov = designCoverage(st);
  if (cov.cannotRun) refuse(`design coverage could not run: ${cov.cannotRun}. Nothing written.`);
  if (cov.required && (cov.unmapped.length || cov.problems.length)) refuse(`design coverage: ${cov.unmapped.length} line(s) of the old design file have no destination and ${cov.problems.length} destination(s) do not check out${[...cov.problems, ...cov.unmapped].slice(0, 5).map((x) => `; ${x}`).join('')}${cov.unmapped.length + cov.problems.length > 5 ? ' …' : ''}. Run: onboard.mjs coverage ${q(st)}. Nothing written.`);
  say.push(cov.required ? `design coverage: all ${cov.mapped} line(s) of ${cov.oldFiles.map((f) => f.path).join(', ')} have a checked destination` : `design coverage: not required (${cov.why})`);
  for (const x of cov.required ? [] : cov.problems) say.push(`design coverage, NOT CHECKED: ${x}`);
  // --resume: an earlier apply of THIS staging copy stopped half-way (its APPLYING.json is still there).
  const bbase = path.join(proj, '.claude', '.clockwork-backups');
  let prior = null;
  const cands = exists(bbase) ? fs.readdirSync(bbase).filter((n) => /-onboard(-\d+)?$/.test(n) && exists(path.join(bbase, n, APPLYING))).sort() : [];
  const mine = cands.map((n) => { try { return { dir: path.join(bbase, n), j: JSON.parse(readText(path.join(bbase, n, APPLYING))) }; } catch { return null; } }).filter((x) => x && real(x.j.staging) === st);
  // A second, separate backup would split the undo in two: a half-way apply is finished with --resume only.
  if (!resume && mine.length) refuse(`an earlier apply of this staging copy stopped half-way (backup ${path.relative(proj, mine[mine.length - 1].dir)}/). Finish it: the same command with --resume. Or undo it: the commands in ${path.relative(proj, mine[mine.length - 1].dir)}/RESTORE.txt. Nothing written.`);
  if (resume) {
    if (!mine.length) refuse(`--resume: no unfinished apply of this staging copy (no ${APPLYING} in ${path.relative(proj, bbase)}/*-onboard). Nothing written.`);
    prior = mine[mine.length - 1];
    say.push(`resuming the apply that stopped half-way (backup ${path.relative(proj, prior.dir)})`);
  }
  // 1. the real project must not have changed since stage (on --resume a file may also already hold the staged version)
  const stagedHash = (rel) => { const s = path.join(st, rel); try { const l = fs.lstatSync(s); return l.isFile() ? sha(fs.readFileSync(s)) : null; } catch { return null; } };
  // Offloaded by iCloud: never read. One that staging would overwrite can be neither compared nor backed up (refused);
  // one that staging left as it was is simply not written, and listed (notCheckedOffloaded).
  const changed = [], offloaded = [], offloadedKept = [];
  for (const [rel, e] of Object.entries(man.files)) {
    const abs = path.join(proj, rel);
    if (!exists(abs)) { changed.push(`${rel} (deleted)`); continue; }
    const lst = fs.lstatSync(abs);
    if (offloadState(abs, lst) === 'offloaded') { (e.symlink === undefined && stagedHash(rel) === e.sha256 ? offloadedKept : offloaded).push(abs); continue; }
    const h = e.symlink !== undefined ? (lst.isSymbolicLink() ? sha(`symlink:${fs.readlinkSync(abs)}`) : 'x') : lst.isSymbolicLink() ? 'x' : sha(fs.readFileSync(abs));
    // Already holding the staged version (an earlier apply, finished or half-way) is not a change.
    if (h !== e.sha256 && h !== stagedHash(rel)) changed.push(`${rel} (changed)`);
  }
  // 2. what staging would write
  const w = walk(st, 'apply');
  const writes = [], same = [], symlinks = [];
  for (const f of w.files) {
    if (applySkip(f.rel)) continue;
    const src = path.join(st, f.rel), dst = path.join(proj, f.rel);
    if (f.link) {
      const t = fs.readlinkSync(src), e = man.files[f.rel];
      // A link stage re-pointed inside staging (stagedAs) and left alone since then is not a change.
      if (e?.stagedAs === t && exists(dst) && fs.lstatSync(dst).isSymbolicLink() && fs.readlinkSync(dst) === e.symlink) continue;
      if (!(exists(dst) && fs.lstatSync(dst).isSymbolicLink() && fs.readlinkSync(dst) === t)) symlinks.push(f.rel);
      continue;
    }
    const buf = fs.readFileSync(src);
    if (exists(dst)) {
      if (fs.lstatSync(dst).isSymbolicLink() || !fs.lstatSync(dst).isFile()) { symlinks.push(f.rel); continue; }
      if (offloadState(dst) === 'offloaded') { if (!offloaded.includes(dst) && !offloadedKept.includes(dst)) offloaded.push(dst); continue; }
      if (sha(fs.readFileSync(dst)) === sha(buf)) { same.push(f.rel); continue; }
      writes.push({ rel: f.rel, buf, mode: f.mode, isNew: false });
    } else writes.push({ rel: f.rel, buf, mode: f.mode, isNew: true });
  }
  // A path staging would overwrite that did not exist (or was not staged) at stage time was created by someone since.
  const offAtStage = new Set((man.excluded?.offloaded || []).map((x) => x.path));
  for (const x of writes) if (!x.isNew && !man.files[x.rel] && !/(^|\/)\.clockwork-backups\//.test(x.rel)) changed.push(`${x.rel} (${offAtStage.has(x.rel) ? `${offloadedWords()} when staged, so staging never saw it` : 'created in the project after staging'})`);
  if (offloaded.length) refuse(`${offloaded.length} project file(s) are ${offloadedWords()}, so apply cannot compare them with staging or back them up: ${offloaded.slice(0, 5).map(offloadNote).join('; ')}${offloaded.length > 5 ? ` … (${offloaded.length - 5} more)` : ''}. Nothing written.`);
  if (changed.length) refuse(`the real project changed since staging (${changed.length} file(s): ${changed.slice(0, 8).join(', ')}${changed.length > 8 ? ' …' : ''}). Take the changes in with: onboard.mjs rebase ${q(st)} ${q(proj)} (then re-run the checks), or re-stage. Nothing written.`);
  // 3. nobody else working in it
  const live = liveSessions(proj);
  if (!live.checked) {
    if (!allowLive) refuse(`could not check for live Claude sessions in the project (${live.error}); nothing written. If claude is installed but not on this PATH, set CLOCKWORK_CLAUDE_BIN to its full path and run again; --allow-live overrides only if the user says so.`);
    say.push(`!!! --allow-live: live sessions were NOT checked (${live.error}).`);
  } else if (live.sessions.length) {
    const who = live.sessions.map((s) => `${s.name || s.sessionId} (${s.kind}, ${s.cwd})`).join('; ');
    if (!allowLive) refuse(`${live.sessions.length} other Claude session(s) are live in the project: ${who}. Close them or have the user override with --allow-live. Nothing written.`);
    say.push(`!!! --allow-live: writing while ${live.sessions.length} other session(s) are live: ${who}`);
  }
  const removed = Object.keys(man.files).filter((rel) => !applySkip(rel) && !exists(path.join(st, rel)));
  const result = { project: proj, staging: st, writes: writes.map((x) => ({ path: x.rel, new: x.isNew })), unchanged: same.length, notRemoved: removed, symlinksNotApplied: symlinks, backup: null, doctor: null, notices: say,
    notCopiedOffloaded: (man.excluded?.offloaded || []).map((x) => x.path), notCheckedOffloaded: offloadedKept.map((x) => path.relative(proj, x)) };
  if (!writes.length && !prior) return result;
  // 4. backup every file that will be overwritten (+ list of new files), verified; then the marker; then write
  let bdir;
  if (prior) bdir = prior.dir;
  else { const b0 = path.join(bbase, `${stamp()}-onboard`); bdir = b0; for (let i = 2; exists(bdir); i++) bdir = `${b0}-${i}`; fs.mkdirSync(bdir, { recursive: true }); }
  const bRel = path.relative(proj, bdir);
  const sumsPath = path.join(bdir, 'SHA256SUMS');
  const sums = prior && exists(sumsPath) ? readText(sumsPath).split('\n').filter(Boolean) : [];
  for (const x of writes.filter((y) => !y.isNew)) {
    const b = path.join(bdir, x.rel);
    if (prior && exists(b)) continue; // backed up by the first run, before its first write
    const buf = fs.readFileSync(path.join(proj, x.rel));
    fs.mkdirSync(path.dirname(b), { recursive: true }); fs.writeFileSync(b, buf);
    const h = sha(buf); if (sha(fs.readFileSync(b)) !== h) throw new Error(`backup of ${x.rel} did not verify; nothing written`);
    sums.push(`${h}  ${x.rel}`);
  }
  fs.writeFileSync(sumsPath, sums.join('\n') + (sums.length ? '\n' : ''));
  const allWrites = prior ? [...prior.j.writes.map((y) => ({ rel: y.path, isNew: y.new })), ...writes.filter((x) => !prior.j.writes.some((y) => y.path === x.rel))] : writes;
  fs.writeFileSync(path.join(bdir, 'CREATED.txt'), `# Files apply created (delete them to undo, then copy the backups back)\n${allWrites.filter((y) => y.isNew).map((y) => y.rel).join('\n')}\n`);
  fs.writeFileSync(path.join(bdir, 'RESTORE.txt'), restoreText(proj, bRel, allWrites));
  if (planText !== null) fs.writeFileSync(path.join(bdir, PLAN), planText);
  fs.writeFileSync(path.join(bdir, APPLYING), JSON.stringify({ staging: st, project: proj, startedAt: prior?.j.startedAt || now().toISOString(), writes: allWrites.map((x) => ({ path: x.rel, new: x.isNew })) }, null, 1) + '\n');
  result.backup = bRel;
  let done = 0;
  try { for (const x of writes) { writeAtomic(path.join(proj, x.rel), x.buf, x.mode); done++; } }
  catch (e) {
    const err = new Error(`apply stopped after writing ${done} of ${writes.length} file(s): ${e.message}. The project is HALF-APPLIED. Backup: ${bRel}/. To finish: fix the cause, then run onboard.mjs apply ${q(st)} ${q(proj)} --yes --resume. To undo instead: node ${q(OB_SELF)} restore ${q(proj)} ${q(bdir)} (also in ${bRel}/RESTORE.txt).`);
    err.halfApplied = true; throw err;
  }
  fs.rmSync(path.join(bdir, APPLYING), { force: true });
  // 5. re-run the doctor in the real project; its full report is kept next to the backup
  const doc = path.join(proj, '.claude', 'hooks', 'clockwork-doctor.mjs');
  if (exists(doc)) {
    const env = Object.assign({}, process.env); delete env.CLAUDE_PROJECT_DIR; delete env.CLOCKWORK_ROOT;
    const r = spawnSync(process.execPath, [doc, '--report', '--root', proj], { encoding: 'utf8', timeout: 120000, env });
    const full = `${r.stdout || ''}${r.stderr || ''}`.trim();
    fs.writeFileSync(path.join(bdir, 'doctor-after-apply.txt'), full + '\n');
    const lines = full.split('\n');
    // Every ERROR / CRASHED line, however many warnings follow (a fixed tail cut them off).
    const errors = [];
    for (let i = 0; i < lines.length; i++) if (/^(ERRORS|CRASHED) \(/.test(lines[i])) { for (; i < lines.length && lines[i].trim(); i++) errors.push(lines[i]); }
    result.doctor = { ran: true, exit: r.status, errors, tail: lines.slice(-8).join('\n'), full: path.posix.join(bRel, 'doctor-after-apply.txt') };
  } else result.doctor = { ran: false, why: '.claude/hooks/clockwork-doctor.mjs not in the project after apply' };
  return result;
}

// ── design coverage ──────────────────────────────────────────────────────────
// When onboarding condenses an old design file into .claude/rules/design-system.md, EVERY content line of the old
// file must say where it went, in <registryDir>/reports/onboarding-<date>/design-coverage.md:
//   | Old line | Goes to | Proof |
//   | DESIGN-SYSTEM.md:12 | SP-2 | |                                 a design-system.md row whose Source cites that line
//   | DESIGN-SYSTEM.md:14 | retired | CD-4 |                          a later CD row, a row marked "reversed", or file:line
//   | DESIGN-SYSTEM.md:20-24 | kept DESIGN-SYSTEM-ARCHIVE.md:20 | |  verbatim there (same text, line for line), still binding
//   | DESIGN-SYSTEM.md:3 | not a rule | intro sentence |              the reason is required
// Mechanical only: it proves every line has a destination that exists. That a row SAYS what its lines said is the
// workflow's fresh semantic check (onboard/workflows/onboard.js). Apply refuses while a line is unmapped.
// Old design files = isDesignDoc (the same rule discover uses), plus the project's OWN .claude/rules/design-system.md
// when onboarding rewrites it (its lines that survive verbatim in the new file are covered by staying there; a
// byte-identical copy of the kit template holds no project rules and is skipped). It never skips silently: no
// before-copy = cannotRun (apply refuses), and an old design file iCloud kept out of staging is a problem.
export const COVERAGE = 'design-coverage.md';
