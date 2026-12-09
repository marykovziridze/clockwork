// registry source: Parsing registries: rows, cells, statuses and counters. Built into plugin/templates/claude/tools/registry.mjs by dev/build.mjs.
import fs from 'node:fs';
import { COUNTER_RE, Conflict, EMOJI_CLASS, ID_TOKEN_RE, LEAD_RE, LEGACY_HEAD_RE, LEGACY_SEP_RE, LEGACY_TOKEN_RE, POINTER_RE, VOID_DUP_RE, refuse } from './defs.mjs';
import { exists, keyOf, mustBeLocal } from './helpers.mjs';
import { regPath } from './config.mjs';

// ---------- parsing (CONTRACT §5) ----------
function pipesOf(line) {
  const t = line.replace(/\s+$/, ''); const at = [];
  for (let i = 0; i < t.length; i++) if (t[i] === '|' && t[i - 1] !== '\\') at.push(i);
  return { t, at };
}
export function cellsOf(line) {
  const { t, at } = pipesOf(line); const cells = [];
  for (let i = 0; i < at.length - 1; i++) cells.push({ s: at[i] + 1, e: at[i + 1], text: t.slice(at[i] + 1, at[i + 1]) });
  if (at.length && at[at.length - 1] < t.length - 1) cells.push({ s: at[at.length - 1] + 1, e: t.length, text: t.slice(at[at.length - 1] + 1) });
  return cells;
}
export const statusOf = (line) => { const c = cellsOf(line); return c.length ? c[c.length - 1] : null; };
export function classify(status) {
  const m = LEAD_RE.exec(status.trim().replace(/^[*_\s]+/, ''));
  return m ? (EMOJI_CLASS[m[1]] || 'other') : 'none';
}
// The row rule (see above). rowIdsOf: every ID a line is a row of (several for a combined key), or null.
// rowIdOf: the ID of a single-ID row, or null.
export function rowIdsOf(line) {
  if (!String(line).startsWith('|')) return null;
  const first = cellsOf(line)[0];
  if (!first) return null;
  const cell = first.text.replace(/[*~_]/g, '').trim();
  const all = [...cell.matchAll(ID_TOKEN_RE)];
  if (!all.length || all[0].index !== 0 || cell.replace(ID_TOKEN_RE, '').replace(/[\s/·,&+]/g, '') !== '') return null;
  return all.map((m) => ({ id: `${m[1]}-${m[2]}`, prefix: m[1], num: Number(m[2]), key: keyOf(m[1], m[2]) }));
}
export function rowIdOf(line) { const ids = rowIdsOf(line); return ids && ids.length === 1 ? ids[0] : null; }
export const isPointer = (line) => { const c = cellsOf(line); return c.length <= 2 || c.slice(1).some((x) => POINTER_RE.test(x.text)); };
export const isVoidDuplicate = (line) => VOID_DUP_RE.test((statusOf(line)?.text || '').trim().replace(/^[*_~\s]+/, ''));
// A full row: counts toward duplicates, and is the one row append/status/dedupe act on.
export const countsAsRow = (line) => !isPointer(line) && !isVoidDuplicate(line);
export const isStub = isPointer;

function legacyCounters(line, i) {
  const out = [];
  for (const h of line.matchAll(LEGACY_HEAD_RE)) {
    let pos = h.index + h[0].length, m = LEGACY_TOKEN_RE.exec(line.slice(pos));
    while (m) {
      const at = pos + m[0].indexOf(`${m[1]}-${m[2]}`);
      out.push({ prefix: m[1], num: Number(m[2]), digits: m[2], line: i, at, raw: `${m[1]}-${m[2]}`, legacy: true });
      pos += m[0].length;
      const s = LEGACY_SEP_RE.exec(line.slice(pos));
      if (!s) break;
      pos += s[0].length; m = LEGACY_TOKEN_RE.exec(line.slice(pos));
    }
  }
  return out;
}

export function parse(text) {
  const lines = text.split('\n');
  const p = { lines, headerEnd: lines.length, counters: [], rows: [], sections: [] };
  let fence = false, tableStart = -1; const legacy = [];
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; tableStart = -1; return; }
    if (fence) return;
    if (line.startsWith('## ')) {
      if (p.headerEnd === lines.length) p.headerEnd = i;
      if (p.sections.length) p.sections[p.sections.length - 1].end = i;
      p.sections.push({ heading: line.trim(), start: i, end: lines.length });
    }
    if (i < p.headerEnd) {
      let v2 = false;
      for (const m of line.matchAll(COUNTER_RE)) { v2 = true; p.counters.push({ prefix: m[1], num: Number(m[2]), digits: m[2], line: i, at: m.index, raw: m[0] }); }
      if (!v2) legacy.push(...legacyCounters(line, i));
    }
    if (line.startsWith('|')) { if (tableStart < 0) tableStart = i; } else tableStart = -1;
    const ids = fence ? null : rowIdsOf(line);
    // One entry per line; `keys` holds every ID of a combined key (all taken), and only a single-ID row is full.
    if (ids) p.rows.push({ ...ids[0], keys: ids.map((x) => x.key), combined: ids.length > 1, line: i, table: tableStart, text: line, full: ids.length === 1 && countsAsRow(line) });
  });
  // An old-format counter counts only for a prefix with no current-format counter (a kept note stays a note);
  // for one prefix only its first mention (a later "T-11 was voided" in the same note is not a second counter).
  const have = new Set(p.counters.map((c) => c.prefix)), seen = new Set();
  for (const c of legacy) if (!have.has(c.prefix) && !seen.has(`${c.prefix}:${c.line}`)) { seen.add(`${c.prefix}:${c.line}`); p.counters.push(c); }
  return p;
}

export function readReg(ctx, f, { mustExist = true } = {}) {
  const file = regPath(ctx, f);
  if (!exists(file)) { if (mustExist) refuse(`${f} not found at ${file}`); return { file, name: f, text: null, stat: null, p: parse('') }; }
  mustBeLocal(file);
  const st = fs.statSync(file), text = fs.readFileSync(file, 'utf8'), st2 = fs.statSync(file);
  if (st.mtimeMs !== st2.mtimeMs || st.size !== st2.size) throw new Conflict(`${f} changed while it was being read`);
  return { file, name: f, text, stat: st2, p: parse(text) };
}

