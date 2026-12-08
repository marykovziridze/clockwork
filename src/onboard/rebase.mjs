// onboard source: rebase: taking in what changed in the project since staging. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { BIG, DEFAULT_PREFIXES, ID_RE, MANIFEST, PRISTINE, WORKDIR, exists, gitEnv, now, readText, real, refuse, sha, stamp, walk, within, writeAtomic } from './common.mjs';
import { SECRET, registryInfo } from './registries.mjs';
import { census } from './census.mjs';
import { loadConfig } from './compare.mjs';
import { transformRegistry } from './migrate.mjs';
import { out } from './cli.mjs';

// ── rebase ───────────────────────────────────────────────────────────────────
// The real project moved on while onboarding ran (a live session minted C-147). Instead of a full redo: files
// staging never touched are re-copied; files both sides changed are 3-way merged (git merge-file; registries also
// through migrate, so a v1 counter line does not clash with its migrated form). Any conflict → nothing written.
// --taken: files that clashed and that the session merged by hand in staging (the project's change moved to where
// onboarding put that content). Their project version becomes the new "before"; staging keeps its hand merge, and
// census/compare then prove every new line landed somewhere.
export function rebase(stagingArg, projectArg, { taken = [] } = {}) {
  const st = real(path.resolve(stagingArg)), proj = real(path.resolve(projectArg));
  if (!exists(path.join(st, MANIFEST))) refuse(`${st} has no ${MANIFEST}; not a staging copy made by "onboard.mjs stage"`);
  const man = JSON.parse(readText(path.join(st, MANIFEST)));
  if (real(man.project) !== proj) refuse(`this staging copy was made from ${man.project}, not ${proj}`);
  if (within(proj, st) || within(st, proj)) refuse('staging and project folders overlap');
  const pr = path.join(st, PRISTINE);
  if (!exists(pr)) refuse(`${st} has no ${PRISTINE} (staged by an older onboard.mjs), so there is no common base to merge from; re-stage instead`);
  const readOr = (p) => { try { return fs.lstatSync(p).isFile() ? fs.readFileSync(p) : null; } catch { return null; } };
  const binary = (b) => b.includes(0);
  const { cfg } = loadConfig(st);
  const idPrefixes = cfg?.idPrefixes && typeof cfg.idPrefixes === 'object' ? cfg.idPrefixes : DEFAULT_PREFIXES;
  const allMax = {};
  for (const f of walk(st, 'census').files) if (registryInfo(path.posix.basename(f.rel))) for (const m of readText(path.join(st, f.rel)).matchAll(ID_RE)) allMax[m[1]] = Math.max(allMax[m[1]] || 0, Number(m[2]));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-rebase-'));
  const merge3 = (ours, base, theirs) => {
    const [o, b, t] = ['ours', 'base', 'theirs'].map((n) => path.join(tmp, n));
    fs.writeFileSync(o, ours); fs.writeFileSync(b, base); fs.writeFileSync(t, theirs);
    const r = spawnSync('git', ['merge-file', '-p', '-L', 'staging', '-L', 'at stage time', '-L', 'project now', o, b, t], { encoding: 'buffer', env: gitEnv(), maxBuffer: 256 * 1024 * 1024 });
    return r.error || r.status < 0 || r.status === null ? { err: r.error?.message || `git merge-file exit ${r.status}` } : { conflicts: r.status, out: r.stdout };
  };
  const plan = [], conflicts = [], notChecked = [];
  const tk = new Set(taken.map((x) => x.replace(/^\.\//, '')));
  const unknownTaken = [...tk].filter((x) => !man.files[x]);
  if (unknownTaken.length) refuse(`--taken names file(s) that were not staged: ${unknownTaken.join(', ')}`);
  const clash = (rel, why, theirs) => { if (tk.has(rel) && theirs) plan.push({ rel, kind: 'taken', buf: theirs }); else conflicts.push(`${rel}: ${why}`); };
  try {
    for (const [rel, e] of Object.entries(man.files)) {
      const abs = path.join(proj, rel);
      if (e.symlink !== undefined) { let ok = false; try { ok = fs.lstatSync(abs).isSymbolicLink() && sha(`symlink:${fs.readlinkSync(abs)}`) === e.sha256; } catch { /* gone */ } if (!ok) conflicts.push(`${rel}: a symlink that changed in the project (fix by hand)`); continue; }
      if (offloadState(abs) === 'offloaded') { conflicts.push(`${rel}: ${offloadNote(abs)} (rebase cannot tell whether it changed)`); continue; }
      const theirs = readOr(abs), ours = readOr(path.join(st, rel));
      if (!theirs) { if (ours && sha(ours) === e.sha256) plan.push({ rel, kind: 'removed' }); else conflicts.push(`${rel}: deleted in the project, changed in staging`); continue; }
      const th = sha(theirs); if (th === e.sha256) continue;
      const oh = ours ? sha(ours) : null;
      if (oh === e.sha256) { plan.push({ rel, kind: 'recopied', buf: theirs }); continue; }
      if (oh === th) { plan.push({ rel, kind: 'same', buf: theirs }); continue; }
      const base = readOr(path.join(pr, rel));
      if (!ours || !base || binary(ours) || binary(base) || binary(theirs)) { clash(rel, `changed in the project and ${ours ? 'in staging' : 'removed in staging'}${ours && base ? ' (binary)' : ''}; merge by hand`, theirs); continue; }
      let m = merge3(ours, base, theirs);
      if (!m.err && m.conflicts && registryInfo(path.posix.basename(rel)) && !registryInfo(path.posix.basename(rel)).conflict) {
        // Staging holds the MIGRATED file: merge the project's change in its migrated form too.
        const ctx = { idPrefixes, allMax, archiveRows: null };
        const b2 = transformRegistry(rel, base.toString('utf8'), ctx).text, t2 = transformRegistry(rel, theirs.toString('utf8'), ctx).text;
        const m2 = merge3(ours, Buffer.from(b2), Buffer.from(t2));
        if (!m2.err && m2.conflicts < m.conflicts) m = m2;
      }
      if (m.err) conflicts.push(`${rel}: ${m.err}`);
      else if (m.conflicts) clash(rel, `changed in the project AND in staging; ${m.conflicts} part(s) clash (e.g. both minted the same ID); merge the project's change into staging by hand, then rebase again with --taken`, theirs);
      else plan.push({ rel, kind: 'merged', buf: theirs, merged: m.out });
    }
    // New files in the project since stage
    for (const f of walk(proj, 'stage').files) {
      if (man.files[f.rel] || f.link || SECRET(f.rel) || f.size > BIG) continue;
      if (f.offloaded) { notChecked.push(offloadNote(path.join(proj, f.rel))); continue; } // never read; not taken in
      const buf = fs.readFileSync(path.join(proj, f.rel)), ours = readOr(path.join(st, f.rel));
      if (ours && sha(ours) !== sha(buf)) { conflicts.push(`${f.rel}: created in the project AND in staging with different content`); continue; }
      plan.push({ rel: f.rel, kind: ours ? 'same' : 'added', buf, mode: f.mode });
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  const count = (k) => plan.filter((x) => x.kind === k).length;
  const result = { recopied: count('recopied'), merged: count('merged'), added: count('added'), removed: count('removed'), same: count('same'), taken: count('taken'), files: plan.map((x) => `${x.kind} ${x.rel}`), conflicts, notChecked, censusBefore: null };
  if (conflicts.length) return result;
  if (!plan.length) return result;
  const putPristine = (rel, buf) => { const p = path.join(pr, rel); if (exists(p)) fs.chmodSync(p, 0o644); writeAtomic(p, buf, 0o444); };
  for (const x of plan) {
    const s = path.join(st, x.rel);
    if (x.kind === 'removed') { fs.rmSync(s, { force: true }); const p = path.join(pr, x.rel); if (exists(p)) fs.rmSync(p, { force: true }); delete man.files[x.rel]; continue; }
    if (x.kind === 'recopied' || x.kind === 'added') writeAtomic(s, x.buf, exists(s) ? fs.statSync(s).mode & 0o777 : x.mode || 0o644);
    if (x.kind === 'merged') writeAtomic(s, x.merged, fs.statSync(s).mode & 0o777);
    // 'taken': staging keeps the hand merge; only the "before" (pristine + manifest hash) moves to the project's version.
    putPristine(x.rel, x.buf);
    man.files[x.rel] = { sha256: sha(x.buf), bytes: x.buf.length };
  }
  man.rebased = [...(man.rebased || []), { at: now().toISOString(), recopied: result.recopied, merged: result.merged, added: result.added, removed: result.removed, taken: plan.filter((x) => x.kind === 'taken').map((x) => x.rel) }];
  man.fileCount = Object.keys(man.files).length;
  writeAtomic(path.join(st, MANIFEST), JSON.stringify(man, null, 1) + '\n');
  // The "before" census moves with the project: rebuilt from the updated before-copy (the old one is kept).
  const cb = path.join(st, WORKDIR, 'census-before.json');
  if (exists(cb)) fs.renameSync(cb, path.join(st, WORKDIR, `census-before-${stamp()}-pre-rebase.json`));
  writeAtomic(cb, JSON.stringify(census(pr)) + '\n');
  result.censusBefore = path.relative(st, cb);
  return result;
}

