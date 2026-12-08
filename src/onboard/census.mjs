// onboard source: census: every ID and a hash of every doc line in a folder. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { ID_RE, MANIFEST, PLAN, cut, dupOf, exists, now, readText, real, refuse, sha, walk } from './common.mjs';
import { docKind, fileClass, isTextDoc, keyOf, lineHash, normLine, parseRegistry, registryInfo } from './registries.mjs';
import { out } from './cli.mjs';

// ── census ───────────────────────────────────────────────────────────────────
export function census(dirArg) {
  const root = real(path.resolve(dirArg));
  if (!exists(root) || !fs.statSync(root).isDirectory()) refuse(`folder does not exist: ${root}`);
  const w = walk(root, 'census');
  const files = {}, ids = {}, counters = [], notChecked = [];
  if (w.truncated) notChecked.push(`stopped after ${w.files.length} files`);
  const docMentions = new Set();
  for (const f of w.files) {
    if (f.link || f.rel === MANIFEST || (f.rel === PLAN)) continue;
    const kind = docKind(f.rel);
    if (!kind) continue;
    const cls = fileClass(f.rel);
    // Offloaded by iCloud: recorded (so compare knows it exists and never counts it as lost), never read.
    if (f.offloaded) { files[f.rel] = { kind, class: cls, bytes: f.size, offloaded: true, lines: [] }; notChecked.push(offloadNote(path.join(root, f.rel))); continue; }
    if (!isTextDoc(f.rel)) { files[f.rel] = { kind, class: cls, bytes: f.size, binary: true, lines: [] }; continue; }
    let text; try { text = readText(path.join(root, f.rel)); } catch (e) { notChecked.push(`${f.rel}: unreadable (${e.code || e.message})`); continue; }
    const lines = [];
    text.split('\n').forEach((l, i) => { const n = normLine(l); if (n) lines.push([i + 1, lineHash(n), cut(l, 90)]); });
    files[f.rel] = { kind, class: cls, bytes: f.size, sha256: sha(text), lines };
    if (cls === 'live' || cls === 'onboarding-report') for (const m of text.matchAll(ID_RE)) docMentions.add(keyOf(m[1], m[2]));
    const info = registryInfo(path.posix.basename(f.rel));
    if (!info) continue;
    files[f.rel].registry = { name: info.name, archive: info.archive, conflict: info.conflict };
    const p = parseRegistry(text);
    for (const r of p.rows) for (const k of r.ids) {
      const e = (ids[k] ??= { rows: [], mentions: {}, counter: false });
      e.rows.push({ file: f.rel, line: r.line + 1, struck: r.struck, bold: r.bold, stub: r.stub, class: cls });
    }
    for (const [k, n] of p.mentions) { const e = (ids[k] ??= { rows: [], mentions: {}, counter: false }); e.mentions[f.rel] = n; }
    for (const c of p.counters) for (const x of c.ids) {
      counters.push({ file: f.rel, line: c.line + 1, prefix: x.prefix, next: x.num, format: c.shape, class: cls, archive: info.archive });
      (ids[keyOf(x.prefix, x.num)] ??= { rows: [], mentions: {}, counter: false }).counter = true;
    }
  }
  const registryPrefixes = [...new Set([...Object.entries(ids).filter(([, e]) => e.rows.length).map(([k]) => k.split('-')[0]), ...counters.map((c) => c.prefix)])].sort();
  for (const [k, e] of Object.entries(ids)) {
    e.prefix = k.split('-')[0];
    e.struck = e.rows.some((r) => r.struck);
    e.counterOnly = !e.rows.length; // mentioned (header note, counter, prose) but no row anywhere
  }
  const summary = { files: Object.keys(files).length, lines: Object.values(files).reduce((n, f) => n + f.lines.length, 0), registries: Object.values(files).filter((f) => f.registry).length, prefixes: {} };
  for (const p of registryPrefixes) {
    const es = Object.entries(ids).filter(([k]) => k.split('-')[0] === p).map(([, e]) => e);
    summary.prefixes[p] = { withRows: es.filter((e) => e.rows.length).length, struck: es.filter((e) => e.struck).length, counterOrMentionOnly: es.filter((e) => e.counterOnly).length, counter: Math.max(0, ...counters.filter((c) => c.prefix === p && !c.archive && c.class === 'live').map((c) => c.next)) || null };
  }
  return { version: 1, tool: 'clockwork onboard.mjs census', root, createdAt: now().toISOString(), summary, registryPrefixes, files, ids, counters, docMentions: [...docMentions].filter((k) => registryPrefixes.includes(k.split('-')[0])).sort(), notChecked };
}

// ── compare ──────────────────────────────────────────────────────────────────
export function planAccounted(planText) {
  // Items in the plan's "Archived verbatim" section: `path` (whole file) or `path:12` / `path:12-40` (those lines),
  // or an ID in backticks (`T-12`: its row may live only in the archive).
  const out = [], ids = new Set();
  if (!planText) return { ranges: out, ids };
  // HTML comments (the template's instructions, even across lines) name nothing.
  const lines = planText.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, '')).split('\n'); let inSec = false, level = 0, fence = false;
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; continue; }
    const h = fence ? null : /^(#{1,6})\s+(.*)$/.exec(l);
    if (h) { if (inSec && h[1].length <= level) inSec = false; if (/archived verbatim/i.test(h[2])) { inSec = true; level = h[1].length; } continue; }
    if (!inSec) continue;
    for (const m of l.matchAll(/`([^`]+?)(?::(\d+)(?:-(\d+))?)?`/g)) {
      if (/^[A-Z]+-\d+$/.test(m[1])) { ids.add(keyOf(...m[1].split('-'))); continue; }
      out.push({ file: m[1], from: m[2] ? Number(m[2]) : 1, to: m[3] ? Number(m[3]) : m[2] ? Number(m[2]) : Infinity });
    }
  }
  return { ranges: out, ids };
}
// "TASKS 2.md" next to "TASKS.md" in the same census = an iCloud conflict copy (moved aside by migrate, never merged).
export const isCopyIn = (c, f) => { const d = dupOf(path.posix.basename(f)); return !!d && !!c.files[path.posix.join(path.posix.dirname(f), d)]; };
