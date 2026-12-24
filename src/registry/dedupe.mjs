// registry source: dedupe and backup: one row per ID, and registry backups. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { REGISTRIES, refuse, say } from './defs.mjs';
import { exists, keyOf, offloadNote, offloadState, sha, stampNow, today } from './helpers.mjs';
import { archiveOf, regPath } from './config.mjs';
import { readReg, statusOf } from './parse.mjs';
import { locked, writeChecked } from './storage.mjs';
import { budgetCheck, bumpLastUpdated, fileFor, parseId } from './shared.mjs';
import { isTaskId, projectPlace, readTask, stop } from './attempts.mjs';

// One row per ID. Identical copies are dropped. Rows that differ are one ID used twice: --keep <line> keeps that
// row and gives each other one the next free ID in the same write (a note in its status says so), so no text is lost.
// Safe for several blocked sessions at once: under the lock, the second run finds one row and does nothing.
export function cmdDedupe(ctx, a) {
  const id = parseId(a._[1]);
  const name = fileFor(ctx, id.prefix, a.file);
  return locked(ctx, () => {
    const live = readReg(ctx, name), arch = readReg(ctx, archiveOf(name), { mustExist: false });
    const rows = live.p.rows.filter((r) => r.key === id.key && r.full); // pointer and VOID-duplicate rows are not copies
    if (rows.length < 2) return `dedupe ${a._[1]}: ${rows.length} row in ${name}, nothing to fix`;
    const at = rows.map((r) => r.line + 1).join(', ');
    const same = rows.every((r) => r.text.trim() === rows[0].text.trim());
    let keep = rows[0];
    if (a.keep !== undefined) keep = rows.find((r) => r.line + 1 === Number(a.keep)) || refuse(`--keep ${a.keep} is not one of the ${a._[1]} rows (lines ${at})`);
    else if (!same) refuse(`${a._[1]} has ${rows.length} different rows in ${name} (lines ${at}). Keep the real one: dedupe ${a._[1]} --keep <line>; the others get new IDs`);
    const lines = live.p.lines, drop = [], moved = [];
    const ctrs = live.p.counters.filter((c) => c.prefix === id.prefix);
    const taken = new Set([...live.p.rows, ...arch.p.rows].flatMap((r) => r.keys));
    let next = ctrs.length === 1 ? ctrs[0].num : null;
    for (const r of rows.filter((x) => x !== keep)) {
      if (r.text.trim() === keep.text.trim()) { drop.push(r.line); continue; }
      // The record stays with the kept row and the renumbered row starts clean, so a parked task is not renumbered: that would hand out an un-parked copy.
      if (isTaskId(ctx, id.key, a.file) && projectPlace(ctx) && readTask(ctx, id.key)?.needsUser) stop('parked', `${a._[1]} is parked and waits for the user, so its rows are not renumbered. By day: registry.mjs reopen ${a._[1]} --reason "<what the user said>", or void the row that should not exist`, 3);
      if (next === null) refuse(`${name} needs exactly one counter line for ${id.prefix} to renumber a duplicate`);
      while (taken.has(keyOf(id.prefix, next))) next++;
      const newId = `${id.prefix}-${String(next).padStart(ctrs[0].digits.length, '0')}`; taken.add(keyOf(id.prefix, next)); next++;
      let t = r.text.replace(/\s+$/, '').replace(/^(\|\s*[*~_]*)[A-Z]+-\d+/, `$1${newId}`);
      const cell = statusOf(t);
      t = t.slice(0, cell.e).replace(/\s+$/, '') + ` · renumbered from ${r.id} (duplicate ID) ${today()} ` + t.slice(cell.e);
      budgetCheck(ctx, newId, r.text, t);
      lines[r.line] = t; moved.push(`${r.id} line ${r.line + 1} → ${newId}`);
    }
    if (moved.length && ctrs[0].legacy) refuse(`${name} holds the ${id.prefix} counter in the old format (line ${ctrs[0].line + 1}); convert it to > **ID counter — next free: \`${id.prefix}-${ctrs[0].digits}\`** first`);
    if (moved.length) { const c = ctrs[0]; lines[c.line] = lines[c.line].slice(0, c.at) + `next free: \`${id.prefix}-${String(next).padStart(c.digits.length, '0')}\`` + lines[c.line].slice(c.at + c.raw.length); }
    for (const i of drop.sort((x, y) => y - x)) lines.splice(i, 1);
    bumpLastUpdated(lines, live.p.headerEnd);
    writeChecked(live, lines.join('\n'));
    if (live.p.rows.filter((r) => r.key === id.key && r.full).length !== 1) throw new Error(`${name}: verify after dedupe failed for ${a._[1]}`);
    if (moved.length) say(`renumbered: ${moved.join('; ')}`);
    return `dedupe ${a._[1]}: kept line ${keep.line + 1}, dropped ${drop.length} identical, renumbered ${moved.length}`;
  });
}

export function registryFiles(ctx) {
  const names = [...new Set([...REGISTRIES, ...Object.values(ctx.cfg.idPrefixes)])];
  return [...new Set(names.flatMap((n) => [n, archiveOf(n)]))].filter((n) => exists(regPath(ctx, n)));
}
export function doBackup(ctx, slug, { suffix = false } = {}) {
  if (!/^[a-z0-9][a-z0-9-]{0,48}$/.test(slug || '')) refuse('--reason takes a slug: lowercase letters, digits, dashes');
  const off = registryFiles(ctx).map((f) => regPath(ctx, f)).filter((p) => offloadState(p) === 'offloaded');
  if (off.length) refuse(`no backup made: ${off.map(offloadNote).join('; ')}`);
  const base = path.join(ctx.root, ctx.cfg.backupDir);
  fs.mkdirSync(base, { recursive: true });
  let dir = path.join(base, `${stampNow()}-${slug}`);
  for (let i = 2; ; i++) {
    try { fs.mkdirSync(dir); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (!suffix || i > 20) refuse(`backup folder ${dir} already exists; backups never reuse a folder. Use another --reason or wait a minute`);
      dir = path.join(base, `${stampNow()}-${slug}-${i}`);
    }
  }
  const files = registryFiles(ctx), sums = [];
  for (const f of files) {
    const buf = fs.readFileSync(regPath(ctx, f)), dest = path.join(dir, path.basename(f));
    fs.writeFileSync(dest, buf);
    const h = sha(buf);
    if (sha(fs.readFileSync(dest)) !== h) throw new Error(`backup copy of ${f} does not match the original`);
    sums.push(`${h}  ${path.basename(f)}`);
  }
  fs.writeFileSync(path.join(dir, 'SHA256SUMS'), sums.join('\n') + '\n');
  say(`backup: ${files.length} files → ${dir}`);
  return dir;
}
