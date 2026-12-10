// registry source: Read-only views, lines in files without IDs, and reports. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { refuse, say } from './defs.mjs';
import { exists, mustBeLocal, sha } from './helpers.mjs';
import { archiveOf } from './config.mjs';
import { classify, isStub, readReg, rowIdsOf, statusOf } from './parse.mjs';
import { locked, writeChecked } from './storage.mjs';
import { bumpLastUpdated, fileFor, parseId } from './shared.mjs';
import { isTaskId } from './attempts.mjs';
import { taskLines } from './start.mjs';

// ---------- read-only views (a worktree's registry copy is a stale snapshot; these read the main copy) ----------
export function cmdShow(ctx, a) {
  const id = parseId(a._[1]);
  const name = fileFor(ctx, id.prefix, a.file);
  for (const f of [name, archiveOf(name)]) {
    const r = readReg(ctx, f, { mustExist: f === name });
    const rows = r.p.rows.filter((x) => x.keys.includes(id.key));
    if (rows.length) {
      for (const x of rows) say(`${f}:${x.line + 1} ${x.text}`);
      // a task's record: who holds it, what was handed in, and when a retry may start (the live row only)
      const row = f === name && rows.find((x) => x.full);
      if (row && isTaskId(ctx, row.key, a.file)) for (const l of taskLines(ctx, row.key, classify(statusOf(row.text)?.text || ''))) say(l);
      return rows[0].id;
    }
  }
  refuse(`${a._[1]} has no row in ${name} or its archive`);
}
export function cmdList(ctx, a) {
  const prefixes = a._[1] ? [a._[1]] : Object.keys(ctx.cfg.idPrefixes);
  const want = a.status ? String(a.status).toUpperCase() : null;
  let n = 0;
  for (const prefix of prefixes) {
    const r = readReg(ctx, fileFor(ctx, prefix, a.file));
    for (const x of r.p.rows) {
      if (x.prefix !== prefix || isStub(x.text)) continue;
      if (want && classify(statusOf(x.text)?.text || '') !== want) continue;
      say(x.text); n++;
    }
  }
  return `list ${n}`;
}

// ---------- lines in files without IDs (FACTS, MEETING-LOG, DOC-MAP, Standing Obligations) ----------
export function cmdLine(ctx, a) {
  const name = a._[1];
  if (!name || !a.section || !a.text) refuse('usage: line <FILE> --section "## …" --text "…" [--replace "<exact old line>"]');
  const text = String(a.text).replace(/\r/g, '');
  if (text.split('\n').some((l) => (rowIdsOf(l) || []).some((x) => ctx.cfg.idPrefixes[x.prefix]))) refuse('rows with IDs are written with mint/append/status, not line');
  return locked(ctx, () => {
    const reg = readReg(ctx, name);
    const lines = reg.p.lines;
    const sec = reg.p.sections.find((x) => x.heading === a.section.trim());
    if (!sec) refuse(`section "${a.section}" not found in ${name}; it has: ${reg.p.sections.map((x) => x.heading).join(' / ') || 'none'}`);
    if (a.replace !== undefined) {
      // A CRLF file's lines end in \r; the user's --replace text never does (cross-check B-7).
      const want = String(a.replace).replace(/\r$/, '');
      const at = lines.map((l, i) => (l.replace(/\r$/, '') === want && i > sec.start && i < sec.end ? i : -1)).filter((i) => i >= 0);
      if (at.length !== 1) refuse(`--replace text matches ${at.length} lines in ${a.section} of ${name}; it must match exactly one, copied exactly`);
      // A row with an ID, a table header or its separator is never replaced by line (cross-check B-2): that deleted a
      // task row with no backup and nothing noticed. Rows change through append/status; a wrong row gets a ✖ VOID.
      const old = lines[at[0]].replace(/\r$/, '');
      if (rowIdsOf(old)) refuse(`--replace names the row of ${rowIdsOf(old).map((x) => x.id).join(', ')}: a row with an ID is changed only with append or status (a row that should not exist gets status "✖ VOID <why>"), never replaced`);
      const sep = (l) => /^\|[\s:|-]+\|?$/.test(String(l || '').replace(/\r$/, ''));
      if (old.startsWith('|') && (sep(old) || (at[0] + 1 < sec.end && sep(lines[at[0] + 1]))))
        refuse('--replace names a table header or its separator line; those are never replaced (the rows under them would lose their columns)');
      lines.splice(at[0], 1, ...text.split('\n'));
    } else {
      // A section that holds a table (FACTS, Standing Obligations) takes table rows only, added at the end of
      // its last table, so a later row never lands outside the table after a stray bullet.
      let tEnd = -1;
      for (let i = sec.start + 1; i < sec.end; i++) if (lines[i].startsWith('|')) tEnd = i;
      const rowText = text.split('\n').every((l) => l.startsWith('|'));
      if (tEnd >= 0 && !rowText) refuse(`"${a.section}" in ${name} is a table: write a table row "| … |" (fill a blank row with --replace "<that exact row>")`);
      let at = sec.end; while (at > sec.start + 1 && lines[at - 1].trim() === '') at--;
      lines.splice(tEnd >= 0 ? tEnd + 1 : at, 0, ...text.split('\n'));
    }
    bumpLastUpdated(lines, reg.p.headerEnd);
    writeChecked(reg, lines.join('\n'));
    if (!reg.text.replace(/\r\n/g, '\n').includes(text)) throw new Error(`${name}: verify after write failed`);
    return `line ${name}`;
  });
}

// ---------- reports (handovers, long row detail) land next to the registries in the main copy ----------
export function cmdReport(ctx, a) {
  const name = a._[1];
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/.test(name || '') || !a.from) refuse('usage: report <NAME.md> --from <file>');
  const src = path.resolve(a.from);
  if (!exists(src)) refuse(`${a.from} not found`);
  const dir = path.join(ctx.root, ctx.cfg.registryDir, 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, name);
  const buf = fs.readFileSync(mustBeLocal(src));
  try { fs.writeFileSync(dest, buf, { flag: 'wx' }); } catch (e) { if (e.code === 'EEXIST') refuse(`${path.relative(ctx.root, dest)} already exists; reports are never overwritten, pick another name`); throw e; }
  if (sha(fs.readFileSync(dest)) !== sha(buf)) throw new Error(`${dest} does not match ${src} after copying`);
  return path.relative(ctx.root, dest);
}

