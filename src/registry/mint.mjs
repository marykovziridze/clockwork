// registry source: mint and next: new rows and the next free ID. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import path from 'node:path';
import { FILE_SECTION, LEAD_RE, PREFIX_SECTION, refuse, say } from './defs.mjs';
import { cellText, chars, git, keyOf, real, today } from './helpers.mjs';
import { archiveOf } from './config.mjs';
import { cellsOf, classify, readReg, statusOf } from './parse.mjs';
import { locked, writeChecked } from './storage.mjs';
import { branchCheck, budgetCheck, bumpLastUpdated, fileFor, insertRow, normStatus, parseId } from './shared.mjs';
import { SEG_SEP, compactCheck } from './compact.mjs';
import { commitTask, holderRule, isTaskId, openTask, prepTask, staleAside } from './attempts.mjs';

// ---------- subcommands ----------
export function cmdMint(ctx, a) {
  const prefix = a._[1];
  if (!/^[A-Z]+$/.test(prefix || '')) refuse('usage: mint <PREFIX> --title "…"');
  if (!a.title || !a.title.trim()) refuse('--title is required');
  const name = fileFor(ctx, prefix, a.file);
  let status = normStatus(a.status || '⬜ OPEN');
  const opened = a.opened === 'none' ? null : !a.opened || a.opened === 'today' ? today() : /^\d{4}-\d{2}-\d{2}$/.test(a.opened) ? a.opened : refuse('--opened takes today, YYYY-MM-DD or none');
  const section = a.section || PREFIX_SECTION[prefix] || FILE_SECTION[path.basename(name)] || refuse(`no default section for ${name}; pass --section "## …"`);
  const extra = a.cells ? a.cells.split(/(?<!\\)\|/).map(cellText) : [];
  if (prefix === 'T' && status.startsWith('✅')) refuse('a task is minted open and closed later by a fresh verifier (status … "✅ VERIFIED <evidence>")');
  // A task is never minted as built: 🔧 BUILT, 🔎 VERIFYING and 🚀 LIVE-UNVERIFIED need an attempt and a hand-in the
  // tool has seen. Such a status is not refused (onboarding and intake pass a status through from their source, and a
  // refusal would drop the row): the row is minted ⬜ OPEN, with its text kept, and a WARN says so.
  const task = isTaskId(ctx, `${prefix}-0`, name), past = task ? ['BUILT', 'VERIFYING', 'LIVE-UNVERIFIED'].find((c) => c === classify(status)) : null;
  if (past) { say(`WARN: a task is minted ⬜ OPEN, never ${past}: this row is minted OPEN and its status text kept. It is built through registry.mjs start <ID>, then 🔧 BUILT from the builder's worktree`); status = `⬜ OPEN (minted OPEN, not ${past})${status.slice(LEAD_RE.exec(status)[0].length)}`; }
  if (prefix === 'T' && (!extra[0] || !/^(preview|ship)\b/i.test(extra[1] || ''))) say('WARN: a T row needs --cells "closes when …|preview or ship|source" (closure criterion and deploy class); this one lacks them');
  // Every git question a task's record needs is asked here, before the lock and the write: a git that does not answer
  // in time stops the command (exit 4, "run it again") while nothing is written, so the second run mints one row, not two.
  if (task) prepTask(ctx, `${prefix}-0`, name);
  return locked(ctx, () => {
    const live = readReg(ctx, name), arch = readReg(ctx, archiveOf(name), { mustExist: false });
    const ctrs = live.p.counters.filter((c) => c.prefix === prefix);
    if (!ctrs.length) refuse(`${name} header has no counter line for ${prefix} (format: > **ID counter — next free: \`${prefix}-1\`**)`);
    if (ctrs.length > 1) refuse(`${name} header has ${ctrs.length} counter lines for ${prefix}; keep exactly one`);
    if (ctrs[0].legacy) refuse(`${name} line ${ctrs[0].line + 1} holds the ${prefix} counter in the old format ("${live.p.lines[ctrs[0].line].trim().slice(0, 80)}"); mint writes only the current format. Onboarding converts it (/clockwork-onboard); by hand, make that line: > **ID counter — next free: \`${prefix}-${ctrs[0].digits}\`**`);
    const c = ctrs[0], id = `${prefix}-${c.digits}`, key = keyOf(prefix, c.num);
    const taken = [live, arch].filter((r) => r.p.rows.some((row) => row.keys.includes(key))).map((r) => r.name);
    if (taken.length) refuse(`${id} already has a row in ${taken.join(' + ')}; the counter is behind. Run check`);
    branchCheck(ctx, prefix, c.num, id, a['claim-branch']);
    const st = opened ? `${status} · opened ${opened}` : status;
    const cells = [id, cellText(a.title), ...extra, st];
    budgetCheck(ctx, id, null, `| ${cells.join(' | ')} |`);
    const lines = live.p.lines;
    const next = String(c.num + 1).padStart(c.digits.length, '0');
    lines[c.line] = lines[c.line].slice(0, c.at) + `next free: \`${prefix}-${next}\`` + lines[c.line].slice(c.at + c.raw.length);
    bumpLastUpdated(lines, live.p.headerEnd);
    insertRow(live, section, cells, id);
    writeChecked(live, lines.join('\n'));
    const rows = live.p.rows.filter((r) => r.key === key);
    const cc = live.p.counters.filter((x) => x.prefix === prefix);
    if (rows.length !== 1 || cc.length !== 1 || cc[0].num !== c.num + 1) throw new Error(`${name}: verify after write failed (rows for ${id}: ${rows.length})`);
    staleAside(ctx, rows[0].key);
    openTask(ctx, a, live, rows[0], { fence: false, minted: true }); // a task's record is made with its row (a row minted ⏸ PARKED is parked in it)
    return id;
  });
}

export function cmdNext(ctx, a) {
  const prefix = a._[1];
  if (!/^[A-Z]+$/.test(prefix || '')) refuse('usage: next <PREFIX>');
  const live = readReg(ctx, fileFor(ctx, prefix, a.file));
  const ctrs = live.p.counters.filter((c) => c.prefix === prefix);
  if (ctrs.length !== 1) refuse(`${live.name} header has ${ctrs.length} counter lines for ${prefix}; expected 1`);
  if (ctrs[0].legacy) say(`NOTICE: ${live.name} line ${ctrs[0].line + 1} holds this counter in the old format; mint refuses until it reads > **ID counter — next free: \`${prefix}-${ctrs[0].digits}\`**`);
  return `${prefix}-${ctrs[0].digits}`;
}

export function findRow(ctx, a) {
  const id = parseId(a._[1]);
  const name = fileFor(ctx, id.prefix, a.file);
  const live = readReg(ctx, name);
  const any = live.p.rows.filter((r) => r.keys.includes(id.key)), rows = any.filter((r) => r.full);
  if (rows.length > 1) refuse(`${a._[1]} matches ${rows.length} rows in ${name} (lines ${rows.map((r) => r.line + 1).join(', ')}); fix the duplicate first: node "${path.join(ctx.root, '.claude', 'tools', 'registry.mjs')}" dedupe ${a._[1]}`);
  if (!rows.length) {
    if (any.length) refuse(`${a._[1]} in ${name} has only a pointer, archive stub, combined-key or "✖ VOID — duplicate of" row (line ${any[0].line + 1}); those are not edited`);
    const arch = readReg(ctx, archiveOf(name), { mustExist: false });
    refuse(arch.p.rows.some((r) => r.keys.includes(id.key)) ? `${a._[1]} is archived in ${arch.name}; archived rows are not edited` : `${a._[1]} has no row in ${name}`);
  }
  return { live, row: rows[0], id: rows[0].id };
}

// The row with its status cell replaced; every other cell byte-identical.
export function withStatus(text, cell, next) {
  const lead = cell.text.match(/^\s*/)[0], trail = cell.text.match(/\s*$/)[0];
  const line = text.replace(/\s+$/, '');
  return line.slice(0, cell.s) + lead + next + (trail || (cell.e < line.length ? ' ' : '')) + line.slice(cell.e);
}
// A command that works pasted from any folder: cd into the main copy (root resolution starts there), then the tool by
// its absolute path (a relative one fails in a worktree of a project that gitignores .claude/, D13).
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// From a linked worktree the `cd` is left out (cross-check B-11): Claude Code blocks a command whose working folder is
// the main checkout, and the tool, given by its absolute path, finds the main copy from the worktree by itself.
const inLinkedWorktree = (ctx) => { try { return real(git(process.cwd(), ['rev-parse', '--show-toplevel'])) !== real(ctx.root); } catch { return false; } };
const compactCmd = (ctx, id, keep) => `${inLinkedWorktree(ctx) ? '' : `cd ${shq(ctx.root)} && `}node ${shq(path.join(ctx.root, '.claude', 'tools', 'registry.mjs'))} compact ${id}${keep > 1 ? ` --keep ${keep}` : ''}`;
// The row's line with its status changed, checked against the row budget (with the compact command when it is over).
export function planStatus(ctx, live, row, id, change) {
  const cell = statusOf(row.text);
  if (!cell || cellsOf(row.text).length < 2) refuse(`${id} row has no status cell`);
  const newLine = withStatus(row.text, cell, change(cell.text.trim()));
  if (chars(newLine) > ctx.cfg.rowBudget) {
    // Over budget: find the smallest --keep that compact accepts AND after which this same write fits, so the
    // caller runs one exact command instead of hand-editing or guessing.
    let keep = 0, moves = false;
    const n = cell.text.trim().split(SEG_SEP).length;
    for (let k = 1; k < n && !keep; k++) {
      const c = compactCheck(ctx, live, row, cell, k, id);
      if (c.nothing) break;
      moves = true;
      if (c.why) continue;
      try { if (chars(withStatus(row.text, cell, change(c.plan.status))) <= ctx.cfg.rowBudget) keep = k; } catch { /* change refused on the compacted text */ }
    }
    budgetCheck(ctx, id, row.text, newLine, keep
      ? `run \`${compactCmd(ctx, id, keep)}\` (moves the older status text to ${ctx.cfg.registryDir}/reports/${id}-history.md), then run this command again`
      : `${moves ? `even after compact ${id} it would not fit; ` : ''}shorten the text: put the detail in reports/${id}-<slug>.md and link it`);
  }
  return newLine;
}
export function putRow(live, row, newLine) {
  live.p.lines[row.line] = newLine;
  writeChecked(live, live.p.lines.join('\n'));
  const after = live.p.rows.filter((r) => r.key === row.key && r.full);
  if (after.length !== 1 || after[0].text.replace(/\r$/, '') !== newLine.replace(/\r$/, '')) throw new Error(`${live.name}: verify after write failed for ${row.id}`);
}
// One write of a row's status cell (status, append). On a task row in a git project the task's record is opened first
// (attempts.mjs): a worktree whose attempt was replaced is refused, and a `status` is judged by who holds the task.
export function editStatus(ctx, a, change, kind = 'status') {
  { const m = /^([A-Z]+)-(\d+)$/.exec(a._[1] || ''); if (m) prepTask(ctx, keyOf(m[1], m[2]), a.file, kind === 'status' ? classify(String(a._[2] || '').replace(/️/g, '')) : ''); }
  return locked(ctx, () => {
    const found = findRow(ctx, a), { live, id } = found;
    const t = openTask(ctx, a, live, found.row), row = t ? t.row : found.row;
    const from = classify(statusOf(row.text)?.text || '');
    const newLine = planStatus(ctx, live, row, id, change);
    ctx.rowAdd = '';
    // a hand-in adds what the tool itself knows about the commit to the status text (attempts.mjs, proofOf)
    if (t && kind === 'status' && holderRule(ctx, a, t, id, from, classify(statusOf(newLine).text))) commitTask(ctx, t.st, live, row, ctx.rowAdd ? planStatus(ctx, live, row, id, (s) => `${change(s)} · ${ctx.rowAdd}`) : newLine);
    else putRow(live, row, newLine);
    return id;
  });
}

