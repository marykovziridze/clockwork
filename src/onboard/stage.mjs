// onboard source: stage and clean: the staging copy of a project and its disk space. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { syncedRoots, syncedRootOf as syncedRootOfShared, claudeSpawn, shellArgs } from './platform.mjs';
import { BIG, MANIFEST, PRISTINE, WORKDIR, dirBytes, exists, fold, git, now, readBuf, readText, real, refuse, resolveDeep, sha, slugOf, stamp, walk, within, writeAtomic } from './common.mjs';
import { SECRET } from './registries.mjs';
import { syncedRootOf } from './sessions.mjs';
import { discover, stagingHome } from './discover.mjs';

// Cross-check F-3: the copy is a whole project in the user's home folder, so it is never made unannounced. Without
// --yes, stage only says where the copy would go, how big it is and what it leaves out, and copies nothing; the skill
// tells the user and waits for their yes before running it with --yes.
export function stage(projectArg, toArg, { yes = false, discoverFile = null } = {}) {
  const root = real(path.resolve(projectArg));
  if (!exists(root) || !fs.statSync(root).isDirectory()) refuse(`project folder does not exist: ${root}`);
  const base = stagingHome();
  // Resolved through the deepest folder that exists, so a missing parent, a symlinked parent (/var → /private/var)
  // or another spelling of the project's name (case, Unicode form) cannot put staging inside the real project.
  let destReal = resolveDeep(toArg || path.join(base, `${slugOf(root)}-${stamp()}`));
  // A re-stage in the same minute (after an apply refusal) gets -2, -3 … instead of a refusal.
  if (!toArg) for (let i = 2, b0 = destReal; exists(destReal) && fs.readdirSync(destReal).length; i++) destReal = `${b0}-${i}`;
  if (within(destReal, root) || within(root, destReal)) refuse(`staging folder ${destReal} must be outside the project (and not contain it)`);
  if (exists(destReal) && fs.readdirSync(destReal).length) refuse(`staging folder ${destReal} already exists and is not empty; pick a new --to`);
  const synced = syncedRootOf(destReal);
  if (synced) refuse(`staging folder ${destReal} is inside a synced folder (${synced}); stage to a local folder such as ~/dev/`);
  if (!yes) return stagePlan(root, destReal);
  const created = !exists(destReal);
  fs.mkdirSync(destReal, { recursive: true });
  try {
    const m = stageInto(root, destReal);
    if (discoverFile) carryDiscover(discoverFile, destReal);
    if (toArg) track('staging', destReal);
    return m;
  } catch (e) {
    // Only a folder this call created (or found empty) is removed: nothing half-made is left looking usable.
    if (created || !fs.readdirSync(destReal).includes(MANIFEST)) try { fs.rmSync(destReal, { recursive: true, force: true }); } catch { /* leave it */ }
    throw e;
  }
}
// What stage --yes would copy, without copying: the target, the size, and every class of file it leaves out.
function stagePlan(root, destReal) {
  const w = walk(root, 'stage');
  const plan = { plan: true, project: root, staging: destReal, files: 0, bytes: 0, diskBytes: 0, excluded: { secrets: [], big: [], offloaded: [], folders: w.skipped }, gitRepos: w.gitEntries.length };
  for (const f of w.files) {
    const secret = SECRET(f.rel);
    if (secret) plan.excluded.secrets.push({ path: f.rel, why: secret });
    else if (f.link) continue;
    else if (f.size > BIG) plan.excluded.big.push({ path: f.rel, bytes: f.size });
    else if (f.offloaded) plan.excluded.offloaded.push({ path: f.rel, bytes: f.size });
    else { plan.files++; plan.bytes += f.size; plan.diskBytes += 2 * Math.ceil(f.size / 4096) * 4096; }
  }
  // verify-g2 N12: on disk, staging holds every file twice (the working copy and the read-only before-copy, an APFS
  // clone only where the disk supports it), each in whole 4 KB blocks, plus an empty repository per git repo (about
  // 100 KB, git's sample hooks). Announced as "about".
  plan.diskBytes += plan.gitRepos * 100 * 1024;
  return plan;
}
// discover --save wrote its JSON into a temp folder of its own; stage moves it into the staging work folder.
function carryDiscover(file, destReal) {
  const src = path.resolve(file);
  const to = path.join(destReal, WORKDIR, 'discover.json');
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(src, to);
  const dir = path.dirname(src);
  if (/^clockwork-discover-/.test(path.basename(dir))) fs.rmSync(dir, { recursive: true, force: true });
}
// Refuses before copying anything when the target disk cannot hold the copy (a full disk otherwise shows up as a raw
// ENOSPC crash half-way through). Counts the files stage would copy, plus a margin.
export function spaceCheck(w, root, destReal) {
  let need = 0;
  for (const f of w.files) if (!f.link && !f.offloaded && !SECRET(f.rel) && f.size <= BIG) need += f.size;
  let free = Number(process.env.CLOCKWORK_TEST_FREE_BYTES || NaN);
  if (!Number.isFinite(free)) { try { const st = fs.statfsSync(destReal); free = st.bavail * st.bsize; } catch { return { need, free: null }; } }
  const margin = Math.max(256 * 1024 * 1024, need * 0.1);
  if (free < need + margin) {
    const gb = (n) => `${(n / 1024 ** 3).toFixed(1)} GB`;
    const base = stagingHome();
    let old = []; try { old = fs.readdirSync(base).filter((n) => !n.startsWith('.') && path.join(base, n) !== destReal); } catch { /* none */ }
    refuse(`not enough disk space: staging needs about ${gb(need + margin)} (${gb(need)} of files plus a margin), ${gb(free)} free on the disk holding ${path.dirname(destReal)}. Free space, or pass --to "<a folder on another disk>". Nothing was copied.`
      + (old.length ? ` Older staging copies in ${base}: ${old.slice(0, 8).join(', ')}${old.length > 8 ? ' …' : ''}; onboard.mjs clean lists and removes them.` : ''));
  }
  return { need, free };
}
function stageInto(root, destReal) {
  const w = walk(root, 'stage');
  spaceCheck(w, root, destReal);
  const files = {}, excluded = { folders: w.skipped, big: [], secrets: [], symlinks: [], offloaded: [] }, gits = [], symlinks = [];
  let bytes = 0;
  for (const f of w.files) {
    const src = path.join(root, f.rel), dst = path.join(destReal, f.rel);
    const secret = SECRET(f.rel);
    if (secret) { excluded.secrets.push({ path: f.rel, why: secret }); continue; }
    if (f.link) {
      // A link copied as-is would still point into the real project (absolute) or outside staging: an edit through
      // it would change real files. Inside the project → the same place inside staging; outside → not staged.
      const target = fs.readlinkSync(src);
      const lexical = path.resolve(path.dirname(src), target), resolved = resolveDeep(lexical);
      const inside = within(resolved, root) ? resolved : within(lexical, root) && !exists(lexical) ? lexical : null;
      if (!inside) { excluded.symlinks.push({ path: f.rel, target, why: `points outside the project (${resolved})` }); continue; }
      const relIn = path.relative(fold(root), fold(inside)) === '' ? '' : inside.slice(root.length + 1);
      const stagedAs = path.isAbsolute(target) ? (path.relative(path.dirname(dst), path.join(destReal, relIn)) || '.') : target;
      fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.symlinkSync(stagedAs, dst);
      files[f.rel] = { symlink: target, stagedAs, sha256: sha(`symlink:${target}`) }; symlinks.push({ path: f.rel, target, stagedAs });
      continue;
    }
    if (f.size > BIG) { excluded.big.push({ path: f.rel, bytes: f.size }); continue; }
    // Offloaded by iCloud: never read (it could wait forever), so not copied; the plan lists it as not copied.
    if (f.offloaded) { excluded.offloaded.push({ path: f.rel, bytes: f.size, why: offloadNote(src) }); continue; }
    const buf = readBuf(src);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, buf); fs.chmodSync(dst, f.mode);
    files[f.rel] = { sha256: sha(buf), bytes: buf.length };
    bytes += buf.length;
  }
  // .git is never copied (cross-check F-10): its history can hold a secret committed once and deleted since
  // (`git show HEAD:.env` printed a password in a staging copy), and a copy can push or run the project's hooks.
  // Where the project has a repository, staging gets an EMPTY one on the same branch name, so ignore rules
  // (git check-ignore, in migrate and the installer) work there. Branch and history checks run read-only in the
  // real project. A .git file that points outside the project (a linked worktree) gets nothing.
  for (const g of w.gitEntries) {
    const src = path.join(root, g.rel), dstDir = path.dirname(path.join(destReal, g.rel)), repo = path.posix.dirname(g.rel);
    const head = git(path.dirname(src), ['rev-parse', 'HEAD']), br = git(path.dirname(src), ['branch', '--show-current']);
    const entry = { repo: repo === '.' ? '.' : repo, head: head.ok ? head.out : null, branch: br.ok ? br.out : null, copied: false };
    if (!g.dir) {
      const target = (/^gitdir:\s*(.+)$/m.exec(readText(src)) || [])[1]?.trim() || '';
      const abs = path.resolve(path.dirname(src), target);
      if (!within(resolveDeep(abs), root)) { entry.why = `linked worktree of ${abs}: .git not copied (git in the staging copy would write to the real repository)`; gits.push(entry); continue; }
    }
    fs.mkdirSync(dstDir, { recursive: true });
    const init = git(dstDir, ['-c', `init.defaultBranch=${entry.branch || 'main'}`, 'init', '-q']);
    if (init.ok) git(dstDir, ['config', 'core.hooksPath', process.platform === 'win32' ? 'NUL' : '/dev/null']);
    entry.emptyRepo = init.ok;
    entry.why = `history not copied (it can hold secrets committed in the past)${init.ok ? '; an empty repository stands in so ignore rules work' : `; git init failed (${init.err})`}. Branch and history checks run read-only in the real project`;
    gits.push(entry);
  }
  // A read-only clone of every staged file: the "before" that repair, the verifier, sources and rebase read, so they
  // never depend on the real project standing still. APFS clones cost almost no disk (COPYFILE_FICLONE).
  const pristine = path.join(destReal, PRISTINE);
  for (const [rel, e] of Object.entries(files)) {
    if (e.symlink !== undefined) continue;
    const to = path.join(pristine, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(destReal, rel), to, fs.constants.COPYFILE_FICLONE);
    fs.chmodSync(to, 0o444);
  }
  const manifest = { version: 1, tool: 'clockwork onboard.mjs stage', project: root, staging: destReal, createdAt: now().toISOString(), fileCount: Object.keys(files).length, bytes, pristine: PRISTINE, files, symlinks, git: gits, excluded };
  writeAtomic(path.join(destReal, MANIFEST), JSON.stringify(manifest, null, 1) + '\n');
  return manifest;
}

// ── clean ────────────────────────────────────────────────────────────────────
// verify-g2 N13: two leftovers outside the staging home are tracked in <home>/.clean-list.json for clean to find: a
// copy made with --to, and the temp folder discover --save made (it stays when the user says no to staging).
const trackFile = () => path.join(stagingHome(), '.clean-list.json');
const readTracked = () => { try { const a = JSON.parse(readText(trackFile())); return Array.isArray(a) ? a.filter((x) => x && typeof x.path === 'string' && ['staging', 'discover'].includes(x.kind)) : []; } catch { return []; } };
export function track(kind, d) {
  const list = readTracked();
  if (list.some((x) => x.path === d)) return;
  fs.mkdirSync(stagingHome(), { recursive: true });
  writeAtomic(trackFile(), JSON.stringify([...list, { kind, path: d }], null, 1) + '\n');
}
const isDiscoverTemp = (d) => { try { return fs.lstatSync(d).isDirectory() && /^clockwork-discover-/.test(path.basename(d)) && fs.readdirSync(d).every((f) => f === 'discover.json'); } catch { return false; } };
// Cross-check F-3: staging copies were never deleted. clean lists every staging copy in the staging home (or the one
// named) with its size; with --yes it removes them. Only a folder holding a staging manifest written by stage, whose
// recorded path is that folder, is ever touched.
export function clean(target, { yes = false } = {}) {
  const base = stagingHome();
  const isCopy = (d) => { try { const m = JSON.parse(readText(path.join(d, MANIFEST))); return m.tool === 'clockwork onboard.mjs stage' && fold(real(m.staging)) === fold(real(d)) ? m : null; } catch { return null; } };
  let dirs;
  if (target) {
    const d = real(path.resolve(target));
    if (!isCopy(d)) refuse(`${d} is not a staging copy (no ${MANIFEST} written by onboard.mjs stage for this folder); nothing removed`);
    dirs = [d];
  } else {
    try { dirs = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(base, e.name)).filter(isCopy); } catch { dirs = []; }
    for (const t of readTracked().filter((x) => x.kind === 'staging')) { const r = exists(t.path) ? real(t.path) : null; if (r && isCopy(r) && !dirs.some((x) => fold(x) === fold(r))) dirs.push(r); }
  }
  const copies = dirs.map((d) => ({ path: d, kind: 'staging', project: isCopy(d).project, createdAt: isCopy(d).createdAt, bytes: dirBytes(d) }));
  if (!target) for (const t of readTracked().filter((x) => x.kind === 'discover' && isDiscoverTemp(x.path))) copies.push({ path: t.path, kind: 'discover', project: null, createdAt: fs.statSync(t.path).mtime.toISOString(), bytes: dirBytes(t.path) });
  if (yes) for (const c of copies) { if (c.kind === 'staging') chmodTree(c.path); fs.rmSync(c.path, { recursive: true, force: true }); c.removed = !exists(c.path); }
  if (yes && !target) { const all = readTracked(), left = all.filter((x) => exists(x.path)); if (left.length !== all.length) try { writeAtomic(trackFile(), JSON.stringify(left, null, 1) + '\n'); } catch { /* listed again next time */ } }
  return { base, copies, removed: yes };
}
// The before-copy is read-only; a read-only file blocks removal on Windows, so everything is made writable first.
function chmodTree(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) chmodTree(p); else try { fs.chmodSync(p, 0o644); } catch { /* removal says so */ }
  }
}

