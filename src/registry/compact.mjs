// registry source: compact: moving a row's older status text to a history file. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { Conflict, EVIDENCE_RE, LEAD_RE, LIVE_SIGNAL, NAMED_LOOK, refuse, say } from './defs.mjs';
import { chars, exists, mustBeLocal, stampNow } from './helpers.mjs';
import { cellsOf, classify, isPointer, statusOf } from './parse.mjs';
import { locked, writeChecked } from './storage.mjs';
import { findRow, withStatus } from './mint.mjs';
import { isTaskFile } from './status.mjs';
import { isNightRun, isTaskId, projectPlace, readTask, stop } from './attempts.mjs';

// ---------- compact: move a row's older status text to reports/<ID>-history.md (decision D-32 in the project that asked) ----------
// Why: status and append only ever add to the status cell, so a long-running row reaches rowBudget and then no status
// can be written, not even ✅ VERIFIED. Rows are written only by this tool, so the tool has to make the room.
// THE segment rule: the status cell splits on " · " (space, U+00B7, space). append writes that separator, and so do
// mint (before "opened YYYY-MM-DD") and status on a cell with no marker. status on a cell WITH a marker writes no
// separator: the new marker and text are glued to the text that followed the old marker, so they share one segment.
// Segment 1 opens with the current marker. --keep N keeps the first N segments (default 1). Also kept, wherever they
// stand: any segment holding "opened <date>" or "due <date>" (the doctor's AGE_C, AGE_BUILT fallback and DUE checks read
// those from the row) and the history pointer. Everything else moves, verbatim, in row order. A " · " typed inside
// one note also splits it; nothing is lost either way.
// The doctor ages a BUILT row by the LATEST date anywhere in its status cell (DATE in clockwork-doctor.mjs), so the
// pointer carries the latest date the moved text held: "history reports/T-1-history.md (latest 2026-11-04)". The
// row's latest date, and so its age, is the same before and after.
export const SEG_SEP = ' · ';
const DOCTOR_DATE_RE = /\b(20\d\d-[01]\d-[0-3]\d)\b/g; // = DATE in clockwork-doctor.mjs
const KEEP_DATE_RE = /\bopened:?\s*20\d\d-[01]\d-[0-3]\d|\bdue:?\s*20\d\d-[01]\d-[0-3]\d\b/i; // the doctor's opened and due patterns
const pointerRe = (id) => new RegExp(`^history reports/${id}-history\\.md(?: \\(latest 20\\d\\d-[01]\\d-[0-3]\\d\\))?$`);
function planCompact(status, keep, id) {
  const segs = status.split(SEG_SEP), isPointer = pointerRe(id);
  const kept = [], moved = []; let at = -1;
  segs.forEach((s, i) => {
    if (at < 0 && isPointer.test(s.trim())) { at = kept.length; kept.push(s); return; }
    // Open work stays in the row (cross-check B-10): rotate holds a ✅ row back by these words in its status cell.
    (i < keep || KEEP_DATE_RE.test(s) || LIVE_SIGNAL.test(s) || NAMED_LOOK.test(s) ? kept : moved).push(s);
  });
  if (!moved.length) return { segs, kept, moved, status, at, added: 0 };
  const latest = [...moved, at >= 0 ? kept[at] : ''].flatMap((s) => [...s.matchAll(DOCTOR_DATE_RE)].map((m) => m[1])).sort().pop();
  const pointer = `history reports/${id}-history.md${latest ? ` (latest ${latest})` : ''}`;
  const added = at < 0 ? 1 : 0;
  if (at >= 0) kept[at] = pointer; else { at = kept.length; kept.push(pointer); }
  return { segs, kept, moved, status: kept.join(SEG_SEP), at, added };
}
// What compact would do with --keep `keep`: { nothing } · { why } (a refusal) · { plan, newLine }.
export function compactCheck(ctx, live, row, cell, keep, id) {
  const status = cell.text.trim(), plan = planCompact(status, keep, id);
  if (!plan.moved.length) return { plan, nothing: true };
  // A ✅ VERIFIED task row keeps its evidence in the row: the pointer must never stand in for it (doctor NOEVIDENCE).
  const keptText = plan.kept.filter((_, i) => i !== plan.at).join(SEG_SEP);
  const isTasks = isTaskFile(ctx, live.name);
  if (isTasks && classify(status) === 'VERIFIED' && !EVIDENCE_RE.test(keptText.replace(LEAD_RE, '')))
    return { plan, why: `${id} is ✅ VERIFIED and its evidence is not in the first ${keep} status segment(s); compact with a larger --keep so the evidence stays in the row` };
  const newLine = withStatus(row.text, cell, plan.status);
  if (chars(newLine) >= chars(row.text)) return { plan, why: `${id}: compacting with --keep ${keep} would not shorten the row (${chars(row.text)} → ${chars(newLine)} chars)` };
  return { plan, newLine };
}
export function cmdCompact(ctx, a) {
  const keep = a.keep === undefined ? 1 : Number(a.keep);
  if (!Number.isInteger(keep) || keep < 1) refuse('--keep takes a whole number, 1 or more (how many leading status segments stay in the row)');
  // CLOCKWORK_REGISTRY_FAULT (the kit's tests only): compact-before-swap / compact-after-swap make the registry write fail.
  const fault = ({ 'compact-before-swap': 'before', 'compact-after-swap': 'after' })[process.env.CLOCKWORK_REGISTRY_FAULT || ''] || '';
  return locked(ctx, () => {
    const { live, row, id } = findRow(ctx, a);
    // A task parked for the user is left as it is overnight: its row holds the question. By day the user is there.
    if (isNightRun() && isTaskId(ctx, row.key, a.file) && projectPlace(ctx) && readTask(ctx, row.key)?.needsUser) stop('parked', `${id} is parked and waits for the user; overnight its row is left as it is. Take the next item`, 3);
    const cell = statusOf(row.text);
    if (!cell || cellsOf(row.text).length < 2) refuse(`${id} row has no status cell`);
    const c = compactCheck(ctx, live, row, cell, keep, id), plan = c.plan;
    if (c.nothing) return `${id} (nothing to compact: ${plan.segs.length} status segment(s), ${chars(row.text)} chars)`;
    if (c.why) refuse(c.why);
    const newLine = c.newLine;
    // Nothing lost: every segment is either still in the row or in the moved list.
    if (plan.kept.length + plan.moved.length !== plan.segs.length + plan.added) throw new Error(`${id}: segment count mismatch while compacting`);

    const dir = path.join(ctx.root, ctx.cfg.registryDir, 'reports');
    fs.mkdirSync(dir, { recursive: true });
    const hfile = path.join(dir, `${id}-history.md`), hname = path.relative(ctx.root, hfile);
    let old = null, hstat = null;
    if (exists(hfile)) {
      mustBeLocal(hfile);
      hstat = fs.statSync(hfile); old = fs.readFileSync(hfile, 'utf8');
      const st2 = fs.statSync(hfile);
      if (st2.mtimeMs !== hstat.mtimeMs || st2.size !== hstat.size) throw new Conflict(`${hname} changed while it was being read`);
    }
    // verify-g2 N14: a CRLF registry's row carries a trailing \r; the history file is written with one line ending,
    // its own when it exists, else the registry's.
    const rowText = row.text.replace(/\r$/, '');
    const body = [rowText, ...plan.moved].join('\n');
    const fence = '`'.repeat(Math.max(3, ...[...body.matchAll(/`+/g)].map((m) => m[0].length + 1)));
    const block = `\n## ${stampNow().replace(/-(\d\d)(\d\d)$/, ' $1:$2')}, compact ${id} in ${live.name} (kept ${keep} segment${keep === 1 ? '' : 's'})\n\n`
      + `Moved out of the status cell, verbatim, one segment per line, in row order:\n\n${fence}text\n${plan.moved.join('\n')}\n${fence}\n\n`
      + `The whole row before compaction, verbatim:\n\n${fence}text\n${rowText}\n${fence}\n`;
    const base = old ?? `# ${id} status history\n\nStatus text moved out of the ${id} row in ${live.name} by \`registry.mjs compact\`, verbatim. Append-only: each compaction adds a dated section.\n`;
    const crlf = /\r\n/.test(old ?? live.text ?? '');
    const content = crlf ? (base + (base.endsWith('\n') ? '' : '\n') + block).replace(/\r?\n/g, '\r\n') : base + (base.endsWith('\n') ? '' : '\n') + block;
    const hreg = { file: hfile, name: hname, stat: hstat, text: old };
    // History first: from here on the moved text exists in at least one place at every moment.
    writeChecked(hreg, content);
    try {
      live.p.lines[row.line] = newLine;
      writeChecked(live, live.p.lines.join('\n'), fault);
    } catch (e) {
      // The new section comes back out ONLY while the registry on disk still holds the old row verbatim (then the moved
      // text is still in that row). A write can fail after the new file was swapped in; then the section is the only
      // copy of the moved text and stays. A leftover section loses nothing; deleting it could.
      let onDisk = null;
      try { onDisk = fs.readFileSync(live.file, 'utf8'); } catch { /* unreadable: keep the section */ }
      if (onDisk !== null && onDisk.split('\n').includes(row.text)) { if (old === null) fs.rmSync(hfile, { force: true }); else fs.writeFileSync(hfile, old); }
      else say(`NOTICE: ${hname} keeps its new section: ${live.name} on disk no longer holds the old ${id} row, so that section is where the moved text is`);
      throw e;
    }
    const reHist = fs.readFileSync(hfile, 'utf8');
    if ((old !== null && !reHist.startsWith(old)) || !reHist.includes(rowText) || plan.moved.some((s) => !reHist.includes(s)))
      throw new Error(`${hname}: verify after write failed (earlier history kept, row and moved text present)`);
    const after = live.p.rows.filter((r) => r.key === row.key && r.full);
    if (after.length !== 1 || after[0].text.replace(/\r$/, '') !== newLine.replace(/\r$/, '')) throw new Error(`${live.name}: verify after write failed for ${id}`);
    say(`compact ${id}: ${chars(row.text)} → ${chars(newLine)} chars; ${plan.moved.length} segment(s) moved to ${hname}`);
    return id;
  });
}
