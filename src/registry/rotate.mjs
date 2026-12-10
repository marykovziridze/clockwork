// registry source: rotate and check: archiving finished rows and checking the registries. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { LIVE_SIGNAL, NAMED_LOOK, REGISTRIES, refuse, say } from './defs.mjs';
import { chars, exists, keyOf, offloadNote, offloadState, sha, today } from './helpers.mjs';
import { archiveOf, regPath } from './config.mjs';
import { cellsOf, classify, isPointer, isStub, isVoidDuplicate, parse, readReg, statusOf } from './parse.mjs';
import { heartbeat, locked, writeChecked } from './storage.mjs';
import { readTask, taskKeys } from './attempts.mjs';
import { doBackup, registryFiles } from './dedupe.mjs';

export function cmdBackup(ctx, a) { return locked(ctx, () => path.relative(ctx.root, doBackup(ctx, a.reason))); }

// Every ID present before (as a row or any mention, e.g. counter lines) must be present after.
function census(texts) {
  const rows = new Set(), refs = new Set();
  for (const t of texts) {
    if (!t) continue;
    for (const r of parse(t).rows) for (const k of r.keys) rows.add(k);
    for (const m of t.matchAll(/\b([A-Z]+)-(\d+)\b/g)) refs.add(m[0]);
  }
  return { rows, refs };
}
function gate(before, after, moved, liveAfter, archAfter) {
  const b = census(before), x = census(after), bad = [];
  const lostRows = [...b.rows].filter((k) => !x.rows.has(k)), lostRefs = [...b.refs].filter((k) => !x.refs.has(k));
  if (lostRows.length) bad.push(`rows lost: ${lostRows.slice(0, 20).join(', ')}`);
  if (lostRefs.length) bad.push(`ID mentions lost: ${lostRefs.slice(0, 20).join(', ')}`);
  const archLines = new Set((archAfter || '').split('\n')), liveLines = new Set((liveAfter || '').split('\n'));
  for (const m of moved) {
    if (!archLines.has(m.text)) bad.push(`${m.id} row not found verbatim in the archive`);
    if (!liveLines.has(m.stub)) bad.push(`${m.id} stub missing from the live file`);
  }
  if (parse(before[0]).rows.length !== parse(liveAfter || '').rows.length) bad.push('live row count changed');
  return bad;
}

export function cmdRotate(ctx, a) {
  const name = a._[1];
  if (!name) refuse('usage: rotate <FILE> [--dry-run] [--keep-recent 20]');
  const keep = a['keep-recent'] === undefined ? 20 : Number(a['keep-recent']);
  if (!Number.isInteger(keep) || keep < 0) refuse('--keep-recent takes a whole number');
  // CLOCKWORK_REGISTRY_FAULT is for the kit's own tests only: it plants a lossy write to prove the gate + restore.
  const archName = archiveOf(name), fault = process.env.CLOCKWORK_REGISTRY_FAULT || '';
  return locked(ctx, () => {
    const live = readReg(ctx, name), arch = readReg(ctx, archName, { mustExist: false });
    const archKeys = new Set(arch.p.rows.map((r) => r.key));
    const archTexts = new Set(arch.p.rows.map((r) => r.text.replace(/\r$/, '')));
    const repaired = [];
    const recent = new Set();
    for (const pre of new Set(live.p.rows.map((r) => r.prefix))) {
      [...new Set(live.p.rows.filter((r) => r.prefix === pre).map((r) => r.num))].sort((x, y) => y - x).slice(0, keep).forEach((n) => recent.add(keyOf(pre, n)));
    }
    const moved = [], held = [];
    for (const r of live.p.rows) {
      const st = statusOf(r.text)?.text || '', cls = classify(st);
      if (cls !== 'VERIFIED' && cls !== 'VOID') continue;
      if (r.combined || isStub(r.text) || cellsOf(r.text).length < 3) continue;
      // A rotation stopped between its two writes leaves the row in the archive AND in full here (cross-check B-14):
      // the archive already holds it word for word, so only the stub is written now.
      if (archKeys.has(r.key)) { if (archTexts.has(r.text.replace(/\r$/, ''))) repaired.push({ ...r, stub: `| ${r.id} | → archived ${today()} (${path.basename(archName)}) | ${cls === 'VOID' ? '✖ VOID' : '✅ VERIFIED'} |` }); continue; }
      if (recent.has(r.key)) continue;
      if (LIVE_SIGNAL.test(st) || NAMED_LOOK.test(st)) { held.push(r.id); continue; }
      moved.push({ ...r, stub: `| ${r.id} | → archived ${today()} (${path.basename(archName)}) | ${cls === 'VOID' ? '✖ VOID' : '✅ VERIFIED'} |` });
    }
    if (held.length) say(`held back (✅ but status still names open work): ${held.join(', ')}`);
    if (repaired.length) say(`repair: ${repaired.map((m) => m.id).join(', ')} already in ${path.basename(archName)} word for word (an earlier rotate stopped halfway); only the stub is written`);
    say(`${name}: ${live.p.rows.length} rows · ${moved.length} to archive · newest ${keep} per prefix kept`);
    if (!moved.length && !repaired.length) return 'rotate 0 rows';
    if (moved.length) say(`to archive: ${moved.map((m) => m.id).join(', ')}`);
    // Lines without their \r: a CRLF registry (Windows checkout) is rebuilt in LF here and written back in CRLF by
    // writeChecked, and every check below compares LF text (verify-g5 N-11: rotate always failed on CRLF).
    const lf = (t) => (t == null ? t : t.replace(/\r\n/g, '\n'));
    const crlf = (t, like) => (t != null && /\r\n/.test(like || '') ? t.replace(/\r?\n/g, '\r\n') : t);
    const newLiveLines = live.p.lines.map((l) => l.replace(/\r$/, ''));
    for (const m of [...moved, ...repaired]) newLiveLines[m.line] = m.stub;
    for (const m of [...moved, ...repaired]) m.text = m.text.replace(/\r$/, '');
    const byTable = new Map();
    for (const m of moved) {
      const hdr = m.table >= 0 && m.table + 1 < m.line ? [live.p.lines[m.table], live.p.lines[m.table + 1]].map((l) => l.replace(/\r$/, '')) : ['| ID | Row | Status |', '|---|---|---|'];
      const k = hdr.join('\n'); if (!byTable.has(k)) byTable.set(k, []); byTable.get(k).push(m.text);
    }
    let block = `\n## Rotated ${today()} from ${path.basename(name)}\n`;
    for (const [hdr, rows] of byTable) block += `\n${hdr}\n${rows.join('\n')}\n`;
    const archBase = arch.text ?? `# ${path.basename(archName, '.md')}\n\nRows moved out of ${path.basename(name)} by registry.mjs rotate, verbatim. Append-only.\n`;
    let newArch = moved.length ? lf(archBase).replace(/\n*$/, '\n') + block : lf(arch.text);
    let newLive = newLiveLines.join('\n');
    if (fault === 'rotate-pre-gate') newArch = newArch.replace(moved[0].text + '\n', '');
    const pre = gate([lf(live.text), lf(arch.text)], [newLive, newArch], [...moved, ...repaired], newLive, newArch);
    if (pre.length) refuse(`integrity gate failed; nothing written: ${pre.join('; ')}`);
    if (a['dry-run']) return `rotate dry-run ${moved.length} rows${repaired.length ? `, ${repaired.length} repaired` : ''}`;
    const backup = doBackup(ctx, `rotate-${path.basename(name, '.md').toLowerCase()}`, { suffix: true });
    heartbeat(ctx);
    const orig = { live: live.text, arch: arch.text };
    if (moved.length) writeChecked(arch, newArch);
    writeChecked(live, newLive);
    newArch = crlf(newArch, orig.arch); newLive = crlf(newLive, orig.live); // what writeChecked wrote
    if (fault === 'rotate-post-write') fs.writeFileSync(arch.file, newArch.replace(moved[0].text + '\n', ''));
    const reLive = fs.readFileSync(live.file, 'utf8'), reArch = fs.readFileSync(arch.file, 'utf8');
    const post = gate([lf(orig.live), lf(orig.arch)], [lf(reLive), lf(reArch)], [...moved, ...repaired], lf(reLive), lf(reArch));
    if (reLive !== newLive || reArch !== newArch) post.push('re-read differs from what was written');
    if (post.length) {
      fs.writeFileSync(live.file, orig.live);
      if (orig.arch === null) fs.rmSync(arch.file, { force: true }); else fs.writeFileSync(arch.file, orig.arch);
      const ok = sha(fs.readFileSync(live.file)) === sha(orig.live) && (orig.arch === null ? !exists(arch.file) : sha(fs.readFileSync(arch.file)) === sha(orig.arch));
      if (!ok) throw new Error(`restore after failed rotation did not match the originals; copy them back from ${backup}`);
      say(`RESTORED ${name} and ${archName} byte-identical to before (backup also at ${backup})`);
      refuse(`integrity gate failed after writing; originals restored: ${post.join('; ')}`);
    }
    return `rotate ${moved.length} rows${repaired.length ? `, ${repaired.length} repaired` : ''}`;
  });
}

export function cmdCheck(ctx) {
  return locked(ctx, () => {
    const errors = [], warns = [], parsed = new Map();
    const skipped = registryFiles(ctx).filter((f) => offloadState(regPath(ctx, f)) === 'offloaded');
    const files = registryFiles(ctx).filter((f) => !skipped.includes(f));
    for (const f of files) parsed.set(f, readReg(ctx, f));
    const maxOf = new Map();
    for (const r of [...parsed.values()].flatMap((x) => x.p.rows)) for (const k of r.keys) { const [pre, n] = k.split('-'); maxOf.set(pre, Math.max(maxOf.get(pre) ?? 0, Number(n))); }
    for (const [f, reg] of parsed) {
      const rows = reg.p.rows, byKey = new Map(), cls = {};
      // The row rule: pointer/stub and "✖ VOID — duplicate of" rows keep an ID taken but are not second rows.
      for (const r of rows) { if (r.full) byKey.set(r.key, [...(byKey.get(r.key) || []), r.line + 1]); const c = isPointer(r.text) ? 'pointer' : isVoidDuplicate(r.text) ? 'void-duplicate' : classify(statusOf(r.text)?.text || ''); cls[c] = (cls[c] || 0) + 1; }
      const dup = [...byKey].filter(([, at]) => at.length > 1);
      // A live duplicate breaks append/status (anchor must match once): ERROR. An archive duplicate is history: WARN.
      if (/-ARCHIVE\.md$/i.test(f)) { if (dup.length) warns.push(`${f}: ${dup.length} IDs have more than one archived row: ${dup.slice(0, 10).map(([k]) => k).join(', ')}${dup.length > 10 ? ' …' : ''}`); }
      else for (const [k, at] of dup) errors.push(`${f}: ${k} has ${at.length} rows (lines ${at.join(', ')}); IDs are never reused`);
      const header = Buffer.byteLength(reg.p.lines.slice(0, reg.p.headerEnd).join('\n'));
      if (header > ctx.cfg.headerBudget) warns.push(`${f}: header is ${header} bytes (headerBudget ${ctx.cfg.headerBudget}); notes belong in rows or reports`);
      const big = rows.filter((r) => chars(r.text) > ctx.cfg.rowBudget);
      if (big.length) warns.push(`${f}: ${big.length} rows over rowBudget ${ctx.cfg.rowBudget} chars: ${big.slice(0, 10).map((r) => r.id).join(', ')}${big.length > 10 ? ' …' : ''}`);
      say(`${f}: ${rows.length} rows${rows.length ? ` (${Object.entries(cls).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}`);
      if (/-ARCHIVE\.md$/i.test(f)) continue;
      for (const [pre, pf] of Object.entries(ctx.cfg.idPrefixes)) {
        if (pf !== f) continue;
        const c = reg.p.counters.filter((x) => x.prefix === pre), max = maxOf.get(pre);
        if (c.length > 1) errors.push(`${f}: ${c.length} counter lines for ${pre}; keep one`);
        else if (!c.length) { if (max !== undefined) errors.push(`${f}: ${pre} rows exist but the header has no "next free" counter for ${pre}`); }
        else {
          say(`  counter ${pre}: next free ${pre}-${c[0].digits}${c[0].legacy ? ' (old format)' : ''} · highest row ${max === undefined ? 'none' : `${pre}-${max}`}`);
          if (c[0].legacy) warns.push(`${f}: line ${c[0].line + 1} holds the ${pre} counter in the old format; mint refuses until it reads > **ID counter — next free: \`${pre}-${c[0].digits}\`**`);
          if (max !== undefined && c[0].num <= max) errors.push(`${f}: counter says next free ${pre}-${c[0].digits} but ${pre}-${max} already has a row`);
        }
      }
    }
    const dir = path.join(ctx.root, ctx.cfg.registryDir);
    if (exists(dir)) for (const n of fs.readdirSync(dir)) if (/ \d+\.md$/.test(n) && REGISTRIES.includes(n.replace(/ \d+\.md$/, '.md'))) warns.push(`${ctx.cfg.registryDir}/${n} looks like an iCloud conflict copy; compare and remove it by hand`);
    // Task records: one that cannot be used is an error (the commands on that task refuse until it is put right);
    // a record whose row is archived or gone is fine, rotate and compact never touch the records.
    for (const key of taskKeys(ctx)) { try { readTask(ctx, key); } catch (e) { errors.push(e.message); } }
    for (const w of warns) say(`WARN: ${w}`);
    for (const e of errors) say(`ERROR: ${e}`);
    for (const f of skipped) say(offloadNote(regPath(ctx, f)));
    say(`files read: ${files.join(', ') || 'none'} · not checked here: branches without rows, aging, cross-registry links (the doctor does those)`);
    if (errors.length) refuse(`check found ${errors.length} error(s)${skipped.length ? `; ${skipped.length} offloaded file(s) not checked` : ''}`);
    if (skipped.length) refuse(`check incomplete: ${skipped.length} offloaded file(s) not checked (${skipped.join(', ')}); no errors in the rest`);
    return `check ${files.length} files`;
  });
}

