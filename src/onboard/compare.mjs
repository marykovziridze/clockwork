// onboard source: compare: what was lost between two censuses, and the project config. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import path from 'node:path';
import { syncedRoots, syncedRootOf as syncedRootOfShared, claudeSpawn, shellArgs } from './platform.mjs';
import { exists, kb, now, readText, refuse } from './common.mjs';
import { keyOf, registryInfo } from './registries.mjs';
import { isCopyIn, planAccounted } from './census.mjs';
import { migrate, q } from './migrate.mjs';

export function compare(before, after, planText = null) {
  for (const [n, c] of [['before', before], ['after', after]]) if (!c || c.version !== 1 || !c.files || !c.ids) refuse(`${n} is not an onboard.mjs census JSON`);
  const lost = [], backupOnly = [], reportOnly = [], planned = [], moved = [], migrated = [], notChecked = [];
  const { ranges: acc, ids: planIds } = planAccounted(planText);
  // A file offloaded (iCloud or another sync placeholder) in either census was never read: nothing in it is compared, and nothing in it counts
  // as lost. Every such file is named under NOT CHECKED instead.
  const offB = Object.keys(before.files).filter((f) => before.files[f].offloaded), offA = Object.keys(after.files).filter((f) => after.files[f].offloaded);
  const skip = new Set([...offB, ...offA]);
  for (const f of offB) notChecked.push(`${f}: ${offloadedWords()} in the before census, never read — its lines and IDs were not counted`);
  for (const f of offA.filter((x) => !offB.includes(x))) notChecked.push(`${f}: ${offloadedWords()} in the after census, not read — its lines and IDs were not compared`);
  if (offA.length) notChecked.push(`${offA.length} file(s) were not read in the after census: a line or ID listed as LOST may sit in one of them`);
  const inPlan = (f, ln) => acc.some((a) => a.file === f && ln >= a.from && ln <= a.to);
  // A file made during onboarding that only keeps a copy of an original is not live: no agent reads it. That is an
  // *-ARCHIVE.md that is not a registry archive (DESIGN-SYSTEM-ARCHIVE.md), anything under a legacy/ archive/ old/
  // originals/ folder, or a new file (not one agents load) that is mostly the lines of one original that lost lines.
  // A line that survives only there is archive-only: LOST unless the plan names it under "Archived verbatim".
  const LOADED = /(^|\/)(AGENTS|CLAUDE)\.md$|(^|\/)\.claude\/(rules|skills|agents)\//;
  const lost0 = (g) => { const now = new Map(); for (const [, h] of after.files[g]?.lines || []) now.set(h, (now.get(h) || 0) + 1);
    const was = new Map(); for (const [, h] of before.files[g].lines) was.set(h, (was.get(h) || 0) + 1);
    return [...was].some(([h, n]) => (now.get(h) || 0) < n); };
  const rewrittenSets = Object.keys(before.files).filter((g) => !skip.has(g) && before.files[g].class === 'live' && before.files[g].lines.length && lost0(g))
    .map((g) => new Set(before.files[g].lines.map((l) => l[1])));
  const madeCopies = new Set(Object.entries(after.files).filter(([f, x]) => !before.files[f] && x.class === 'live' && !registryInfo(path.posix.basename(f)) && (
    /-ARCHIVE\.md$/i.test(f) || /(^|\/)(_?archives?|legacy|old|originals?)\//i.test(f)
    || (!LOADED.test(f) && x.lines.length >= 3 && rewrittenSets.some((set) => x.lines.filter((l) => set.has(l[1])).length >= 0.8 * x.lines.length)))).map(([f]) => f));
  const liveFile = (c, f) => c.files[f]?.class === 'live' && !isCopyIn(c, f) && !(c === after && madeCopies.has(f)) && !skip.has(f);
  // IDs. A row before → a row after in a LIVE file (live registry or its archive). A row that survives only inside
  // reports/onboarding-*/ or a backup made during onboarding is NOT LIVE ANY MORE: agents never read it there.
  const afterMentions = new Set(after.docMentions);
  for (const [k, b] of Object.entries(before.ids)) {
    const a = after.ids[k];
    // Its rows (or, with no rows, its mentions) sat only in files that were not read after: not checked, not lost.
    const where0 = b.rows.length ? b.rows.map((r) => r.file) : Object.keys(b.mentions);
    if (where0.length && where0.every((f) => skip.has(f))) { notChecked.push(`${k}: only in ${[...new Set(where0)].join(', ')}, which was not read after`); continue; }
    if (b.rows.length) {
      const aRows = a?.rows || [];
      if (aRows.some((r) => r.class === 'live')) continue;
      const bLive = b.rows.filter((r) => r.class === 'live' && !isCopyIn(before, r.file));
      const newCopies = aRows.filter((r) => !before.files[r.file]);
      const where = `${b.rows[0].file}:${b.rows[0].line}`;
      if (bLive.length) {
        // The plan names it, but that counts only while a copy still holds its row (F-8: an agent-written plan line is
        // not proof by itself).
        if (planIds.has(k) && aRows.length) planned.push({ type: 'id-row', id: k, where, text: `${k}: its only row after is in ${aRows[0].file} (the plan names it under Archived verbatim)` });
        else if (planIds.has(k)) lost.push({ type: 'id-row', id: k, where, text: `${k} had a row before (${where}); the plan names it under Archived verbatim, but no copy holds it` });
        else if (newCopies.length || aRows.length) lost.push({ type: 'id-not-live', id: k, where, to: `${aRows[0].file}:${aRows[0].line}`, text: `${k} had a live row (${where}); after, its only row is in ${aRows[0].file}:${aRows[0].line}, which no agent reads — NOT LIVE ANY MORE` });
        else lost.push({ type: 'id-row', id: k, where, text: `${k} had a row before (${where}); no row after` });
      } else if (!aRows.length) lost.push({ type: 'id-row', id: k, where, text: `${k} had a row before (${where}); no row after` });
      else backupOnly.push({ type: 'id-row', id: k, where: `${aRows[0].file}:${aRows[0].line}`, text: `${k}: before it had rows only in backups or conflict copies; after, its only row is in ${aRows[0].file}` });
    } else if (Object.keys(b.mentions).length && before.registryPrefixes.includes(b.prefix) && !afterMentions.has(k) && !Object.keys(a?.mentions || {}).some((f) => !before.files[f] || after.files[f]?.class === 'live')) {
      lost.push({ type: 'id-mention', id: k, where: Object.keys(b.mentions)[0], text: `${k} was mentioned before (${Object.keys(b.mentions).join(', ')}); mentioned nowhere after` });
    }
  }
  // Counters never go backwards (IDs are never reused).
  const maxCtr = (c, p) => Math.max(0, ...c.counters.filter((x) => x.prefix === p && !x.archive && x.class === 'live').map((x) => x.next));
  for (const p of new Set(before.counters.filter((x) => !x.archive && x.class === 'live').map((x) => x.prefix))) {
    const b = maxCtr(before, p), a = maxCtr(after, p);
    if (!a && before.counters.some((x) => x.prefix === p && skip.has(x.file))) { notChecked.push(`${p}: counter file not read after (offloaded)`); continue; }
    if (!a) lost.push({ type: 'counter', id: p, where: '', text: `${p}: counter (next free ${p}-${b}) is gone` });
    else if (a < b) lost.push({ type: 'counter', id: p, where: '', text: `${p}: counter went backwards (${p}-${b} → ${p}-${a}); IDs would be reused` });
  }
  // Lines, counted as a multiset. A line is "moved" only if the number of LIVE copies of it did not drop: a rule
  // cut from CLAUDE.md is not hidden by the same sentence in a meeting note. What is not live any more must sit
  // verbatim in a copy made during onboarding AND be named in the plan's "Archived verbatim"; old backups prove
  // nothing (a dropped line would still be in last week's registry backup).
  const counts = (c) => { const per = new Map(), tot = new Map(); for (const [f, x] of Object.entries(c.files)) { if (!liveFile(c, f)) continue; const m = new Map(); for (const [, h] of x.lines) { m.set(h, (m.get(h) || 0) + 1); tot.set(h, (tot.get(h) || 0) + 1); } per.set(f, m); } return { per, tot }; };
  const B = counts(before), A = counts(after);
  const liveAt = new Map(), copies = new Map(), anyAfter = new Set(); // hash → first live place / every copy made during onboarding
  for (const [f, x] of Object.entries(after.files)) {
    for (const [, h] of x.lines) anyAfter.add(h);
    const live = liveFile(after, f);
    if (!live && before.files[f]) continue; // pre-existing backup or report
    for (const [ln, h] of x.lines) {
      if (live) { if (!liveAt.has(h)) liveAt.set(h, { f, ln }); } else (copies.get(h) || copies.set(h, []).get(h)).push({ f, ln, cls: x.class });
    }
  }
  // Prefer the copy of the same file (originals/<path>, conflict-copies/<path>) over any other copy.
  const copyOf = (f, h) => { const c = copies.get(h); return c ? c.find((y) => y.f.endsWith(`/${f}`)) || c.find((y) => /(^|\/)migrate-originals\.md$/.test(y.f)) || c[0] : null; };
  const unmoved = new Map(); for (const [h, n] of B.tot) { const d = n - (A.tot.get(h) || 0); if (d > 0) unmoved.set(h, d); }
  const archived = (f, ln, h, prev) => {
    const hit = copyOf(f, h);
    if (hit && /(^|\/)migrate-originals\.md$/.test(hit.f)) { migrated.push({ type: 'line', where: `${f}:${ln}`, to: `${hit.f}:${hit.ln}`, text: prev }); return; }
    // Named by the plan AND held verbatim by a copy made during onboarding: accounted for. Named but held by no copy:
    // LOST (cross-check F-8: the plan is written by agents, so its word alone proves nothing).
    if (inPlan(f, ln)) { if (hit) reportOnly.push({ type: 'line', where: `${f}:${ln}`, to: `${hit.f}:${hit.ln}`, text: prev }); else lost.push({ type: 'line-plan-no-copy', where: `${f}:${ln}`, text: `${prev} (the plan names it under Archived verbatim, but no copy holds it)` }); return; }
    if (hit) { lost.push({ type: 'line-archive-only', where: `${f}:${ln}`, to: `${hit.f}:${hit.ln}`, text: prev }); return; }
    lost.push({ type: 'line', where: `${f}:${ln}`, text: prev });
  };
  // In a registry, the counter line, the "Last updated" date and a row whose ID still has a live row are not lost
  // lines: mint and append rewrite them (sweep mode, D16). The ID and counter checks above judge those.
  const covered = (x, prev) => {
    if (!x.registry) return false;
    if ((/next[ -]?free/i.test(prev) && /\b[A-Z]+-\d+/.test(prev)) || /^[*_\s]*last updated\b/i.test(prev)) return true;
    const ids = rowIdsOf(prev);
    return !!ids && ids.every((k) => (after.ids[keyOf(k.prefix, k.num)]?.rows || []).some((r) => r.class === 'live'));
  };
  for (const [f, x] of Object.entries(before.files).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0))) {
    if (skip.has(f)) continue; // offloaded before or after: listed under NOT CHECKED
    if (liveFile(before, f)) {
      const af = A.per.get(f) || new Map(), seen = new Map();
      for (const [ln, h, prev] of x.lines) {
        const i = (seen.get(h) || 0) + 1; seen.set(h, i);
        if (i <= (af.get(h) || 0)) continue; // still in place
        if (covered(x, prev)) continue;
        const u = unmoved.get(h) || 0;
        if (!u) { const to = liveAt.get(h); moved.push({ from: `${f}:${ln}`, to: to ? `${to.f}:${to.ln}` : '?' }); continue; }
        unmoved.set(h, u - 1);
        archived(f, ln, h, prev);
      }
    } else {
      // A conflict copy or a backup/report that existed before: its lines must still exist somewhere after.
      const own = new Set((after.files[f]?.lines || []).map((l) => l[1]));
      for (const [ln, h, prev] of x.lines) {
        if (own.has(h) || A.tot.has(h)) continue;
        const hit = copyOf(f, h);
        if (hit) { backupOnly.push({ type: 'line', where: `${f}:${ln}`, to: `${hit.f}:${hit.ln}`, text: prev }); continue; }
        if (!isCopyIn(before, f) && anyAfter.has(h)) continue; // an old backup or report still has it
        lost.push(inPlan(f, ln) ? { type: 'line-plan-no-copy', where: `${f}:${ln}`, text: `${prev} (the plan names it, but no copy holds it)` } : { type: 'line', where: `${f}:${ln}`, text: prev });
      }
    }
    if (x.binary && !after.files[f]) {
      const same = Object.entries(after.files).some(([g, y]) => y.binary && y.bytes === x.bytes && path.posix.basename(g) === path.posix.basename(f));
      if (!same) lost.push({ type: 'file', where: f, text: `document ${f} (${kb(x.bytes)}) is gone${acc.some((a) => a.file === f) ? ' (the plan names it, but no copy of it exists)' : ''}` });
    }
  }
  const archiveOnlyLines = reportOnly.length + lost.filter((x) => x.type === 'line-archive-only').length;
  return {
    lost, backupOnly, reportOnly, planned, notChecked, migrated: migrated.length, migratedSample: migrated.slice(0, 10), moved: moved.length, movedSample: moved.slice(0, 20),
    counts: { beforeFiles: Object.keys(before.files).length, afterFiles: Object.keys(after.files).length, beforeIds: Object.keys(before.ids).length, afterIds: Object.keys(after.ids).length,
      archiveOnlyLines, archiveOnlyNamedByPlan: reportOnly.length, notLiveIds: lost.filter((x) => x.type === 'id-not-live').length },
  };
}

// ── migrate ──────────────────────────────────────────────────────────────────
export const canonCounter = (id) => `> **ID counter — next free: \`${id.prefix}-${id.digits}\`**`;
export const headingCore = (h) => h.replace(/^##\s+/, '').replace(/^[^\p{L}]+/u, '').replace(/\s*\(.*\)\s*$/, '').replace(/\s+[—–:-]\s+.*$/, '').trim().toLowerCase();
// Where registry.mjs mints each default prefix (its FILE_SECTION / PREFIX_SECTION).
export const MINT_SECTION = { T: 'Open', C: 'Client asks', CD: 'Confirmed Decisions', A: 'Open', Q: 'Queue' };
// Columns of the kit's CLIENT.md "## Confirmed Decisions" table (templates/registries/CLIENT.md).
export const CD_TABLE = ['| ID | Decision | Date · who | Source | Status |', '|---|---|---|---|---|'];
export const COLLISION = '⚠ ID collision';
export const titleKey = (r) => (r.cells[1] || '').replace(/[*~_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
export const statusKey = (r) => (r.cells.length > 2 ? r.status : '').replace(/[*~_`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
export function loadConfig(root) {
  const p = path.join(root, '.claude', 'clockwork.json');
  if (!exists(p)) return { path: p, cfg: null };
  try { return { path: p, cfg: JSON.parse(readText(p)) }; } catch (e) { refuse(`${p} is not valid JSON (${e.message})`); }
}
