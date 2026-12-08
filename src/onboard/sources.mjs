// onboard source: sources: every Source citation resolves to a real file and line. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { MANIFEST, PRISTINE, WORKDIR, cut, exists, readText, real, refuse, sha, walk, writeAtomic } from './common.mjs';
import { cellsOf, fileClass, isTextDoc } from './registries.mjs';
import { loadConfig } from './compare.mjs';
import { CITE_RE, CODE_EXT, KIT_TEMPLATES, reportsDirs } from './coverage.mjs';

export function sources(stagingArg) {
  const root = real(path.resolve(stagingArg));
  if (!exists(path.join(root, MANIFEST))) refuse(`${root} has no ${MANIFEST}: sources runs on a staging copy made by "onboard.mjs stage"`);
  const reg = loadConfig(root).cfg?.registryDir || '.claude';
  const pr = path.join(root, PRISTINE), hasPristine = exists(pr);
  const reps = reportsDirs(root, reg);
  const byBase = new Map(); // basename → rel paths in the before copy (for a citation that names only the file)
  for (const f of walk(hasPristine ? pr : root, 'census').files) (byBase.get(path.posix.basename(f.rel)) || byBase.set(path.posix.basename(f.rel), []).get(path.posix.basename(f.rel))).push(f.rel);
  const cache = new Map();
  const load = (abs) => { if (!cache.has(abs)) { let t = null; try { if (fs.statSync(abs).isFile()) t = readText(abs).split('\n'); } catch { /* missing */ } cache.set(abs, t); } return cache.get(abs); };
  // A .docx/.pdf/… is cited by the lines of its converted text (<WORKDIR>/converted/<path>.txt), never read raw.
  const CONVERTED = /\.(docx?|pages|rtf|pdf|xlsx?|pptx?|odt|numbers|key)$/i;
  const conv = (rel) => path.join(root, WORKDIR, 'converted', `${rel}.txt`);
  const locate = (p) => {
    const rel = p.replace(/^\.\//, '');
    const cands = CONVERTED.test(rel) ? [conv(rel), conv(path.posix.join(reg, rel))] : [
      ...(hasPristine ? [path.join(pr, rel), path.join(pr, reg, rel)] : []),
      ...reps.map((d) => path.join(root, d, 'originals', rel)),
      conv(rel),
      path.join(root, rel), path.join(root, reg, rel),
    ];
    for (const c of cands) if (load(c)) return { abs: c, shown: path.relative(root, c) };
    const hits = byBase.get(path.posix.basename(rel)) || [];
    if (hits.length === 1 && !rel.includes('/')) { const c = CONVERTED.test(rel) ? conv(hits[0]) : path.join(hasPristine ? pr : root, hits[0]); if (load(c)) return { abs: c, shown: path.relative(root, c) }; }
    return hits.length > 1 && !rel.includes('/') ? { ambiguous: hits.slice(0, 5) } : null;
  };
  const failures = [], pairs = [], noCite = [], unfilled = [];
  let checked = 0;
  // Lines onboarding did not write are not checked: the kit template's own rows (their Source is a kit lesson, not a
  // project line) and lines the file already had before onboarding (a project already on Clockwork 2).
  const notOurs = (rel) => {
    const s = new Set();
    for (const f of [KIT_TEMPLATES[rel], hasPristine ? path.join(pr, rel) : null]) { if (!f) continue; try { for (const l of readText(f).split('\n')) s.add(l.trimEnd()); } catch { /* none */ } }
    return s;
  };
  const cite = (file, n, line, m, rowText = line) => {
    const tries = [m[1]]; let rest = line.slice(0, m.index);
    for (let k = 0; k < 4; k++) { const mm = /([^\s|`'"()[\]<>]+)(\s+)$/.exec(rest); if (!mm) break; tries.push(mm[1] + mm[2] + tries[tries.length - 1]); rest = rest.slice(0, mm.index); }
    let loc = null; for (const t of tries) { loc = locate(t); if (loc && !loc.ambiguous) break; }
    const from = Number(m[2]), to = m[3] ? Number(m[3]) : from;
    checked++;
    const at = `${file}:${n}`;
    if (!loc) { failures.push(`${at}: cites ${m[0]}, but that file is not in the before copy, the archived originals or staging`); return false; }
    if (loc.ambiguous) { failures.push(`${at}: cites ${m[0]}, but ${loc.ambiguous.length} files have that name (${loc.ambiguous.join(', ')}); give the path`); return false; }
    const L = load(loc.abs), count = L.length - (L[L.length - 1] === '' ? 1 : 0);
    if (from < 1 || to < from || to > count) { failures.push(`${at}: cites ${m[0]}, but ${loc.shown} has ${count} lines`); return false; }
    const got = L.slice(from - 1, to);
    if (!got.some((x) => x.trim())) { failures.push(`${at}: cites ${m[0]}, but ${got.length > 1 ? 'those lines are' : 'that line is'} empty in ${loc.shown}`); return false; }
    pairs.push({ at, row: cut(rowText, 300), cited: `${loc.shown}:${from}${to !== from ? `-${to}` : ''}`, text: got.slice(0, 6).map((x) => cut(x, 200)) });
    return { L, loc };
  };
  const checkFile = (rel, { manifest = false } = {}) => {
    const abs = path.join(root, rel); if (!exists(abs)) return;
    const lines = readText(abs).split('\n');
    const skip = manifest ? new Set() : notOurs(rel);
    let srcCol = -1, valCol = -1, fence = false;
    lines.forEach((ln, i) => {
      if (/^\s*(```|~~~)/.test(ln)) { fence = !fence; return; }
      if (fence) return;
      const n = i + 1;
      if (ln.startsWith('|')) {
        const cells = cellsOf(ln).cells.map((c) => c.text.trim());
        if (!(lines[i - 1] || '').startsWith('|')) { const bare = cells.map((c) => c.replace(/[*_`]/g, '')); srcCol = bare.findIndex((c) => /^source$/i.test(c)); valCol = bare.findIndex((c) => /^value\b/i.test(c)); return; } // header row
        if (/^\|[\s:|-]+\|?$/.test(ln)) return; // separator
        // An unfilled design row (a {{…}} value, or an empty one left for the user: "decide per project") is not a rule
        // yet: listed, never counted as a missing source.
        const v = valCol >= 0 ? cells[valCol] ?? '' : null;
        if (srcCol >= 0 && (v === null ? ln.includes('{{') : v === '' || v.includes('{{') || /decide per project/i.test(v))) { unfilled.push(`${rel}:${n}: ${cut(cells[0] || ln, 80)}`); return; }
        if (skip.has(ln.trimEnd())) return;
        if (srcCol >= 0) {
          const cell = cells[srcCol] || '';
          const ms = [...cell.matchAll(CITE_RE)];
          if (!ms.length) { noCite.push(`${rel}:${n}: Source "${cut(cell, 60) || '(empty)'}" names no file:line — "${cut(ln, 90)}"`); return; }
          for (const m of ms) cite(rel, n, cell, m, ln);
          return;
        }
      } else srcCol = -1;
      if (skip.has(ln.trimEnd())) return;
      const ms = [...ln.matchAll(CITE_RE)].filter((m) => !/^https?:/.test(m[1]));
      if (manifest && / · .* · /.test(ln) && !ms.length && !/^#/.test(ln)) { noCite.push(`${rel}:${n}: manifest entry with no file:line source — "${cut(ln, 90)}"`); return; }
      for (const m of ms) {
        const ok = cite(rel, n, ln, m);
        // A manifest quote must appear verbatim (spacing and quote marks aside) in the file it cites.
        if (manifest && ok) {
          const qm = /[“"]([^”"]{12,})[”"]\s*$/.exec(ln);
          // A quote of a table row is written with escaped pipes (\|) in the manifest; the source has plain ones.
          const norm = (s) => s.replace(/\\\|/g, '|').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
          if (qm && !norm(ok.L.join('\n')).includes(norm(qm[1]))) failures.push(`${rel}:${n}: quote "${cut(qm[1], 60)}" is not in ${ok.loc.shown}`);
        }
      }
    });
  };
  const targets = ['AGENTS.md', 'CLAUDE.md', '.claude/rules/design-system.md'];
  try { for (const n of fs.readdirSync(path.join(root, '.claude', 'rules'))) if (/^project-.*\.md$/.test(n)) targets.push(`.claude/rules/${n}`); } catch { /* no rules yet */ }
  for (const t of targets) checkFile(t);
  const manifests = reps.map((d) => path.posix.join(d, 'sweep-manifest.md')).filter((m) => exists(path.join(root, m)));
  for (const m of manifests) checkFile(m, { manifest: true });
  // Paths AGENTS.md / CLAUDE.md tell agents to open must exist (split registries left pointers to missing copies).
  const missingPaths = [];
  for (const t of ['AGENTS.md', 'CLAUDE.md']) {
    if (!exists(path.join(root, t))) continue;
    readText(path.join(root, t)).split('\n').forEach((ln, i) => {
      for (const m of ln.matchAll(/`([^`\s{}<>*]+\/[^`{}<>*]*\.(?:md|json|mjs|js|sh))`/g)) {
        const p = m[1].replace(/^\.\//, '');
        if (/^(https?:|~|\/)/.test(p) || /(^|\/)reports\//.test(p) || /^\s*if shipped\b/.test(ln.slice(m.index + m[0].length))) continue;
        if (!exists(path.join(root, p))) missingPaths.push(`${t}:${i + 1} points at \`${p}\`, which does not exist in staging`);
      }
    });
  }
  // Old documents that point at a file onboarding rewrote (e.g. "see CLAUDE.md → Branch Rules"): the section may
  // have moved. Listed for the verifier and the plan; not a failure by itself.
  const rewritten = new Set();
  for (const d of reps) {
    const od = path.join(root, d, 'originals'); if (!exists(od)) continue;
    for (const f of walk(od, 'census').files) { const now2 = path.join(root, f.rel); if (!exists(now2) || sha(fs.readFileSync(now2)) !== sha(fs.readFileSync(path.join(od, f.rel)))) rewritten.add(f.rel); }
  }
  const pointers = [];
  if (rewritten.size && hasPristine) {
    const names = [...new Set([...rewritten].map((r) => path.posix.basename(r)))];
    const re = new RegExp(`(?<![\\w.-])(${names.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w-])`);
    for (const f of walk(root, 'census').files) {
      if (rewritten.has(f.rel) || fileClass(f.rel) !== 'live' || f.size > 1024 * 1024 || f.link || (!isTextDoc(f.rel) && !CODE_EXT.test(f.rel))) continue;
      const before = path.join(pr, f.rel);
      if (!exists(before)) continue; // written by onboarding: the verifier reads those
      const buf = fs.readFileSync(path.join(root, f.rel)); if (sha(buf) !== sha(fs.readFileSync(before))) continue;
      buf.toString('utf8').split('\n').forEach((ln, i) => { if (re.test(ln)) pointers.push(`${f.rel}:${i + 1} mentions ${re.exec(ln)[1]} — "${cut(ln, 110)}"`); });
    }
  }
  const all = [...failures, ...noCite, ...missingPaths];
  const pairsRel = path.posix.join(WORKDIR, 'sources-pairs.md');
  const body = ['# Source citations next to the lines they cite', `Made by \`onboard.mjs sources\`. ${checked} citation(s), ${all.length} problem(s). Read each pair: does the cited line say what the row says?`, '',
    ...(all.length ? ['## Problems', ...all.map((x) => `- ${x}`), ''] : []),
    ...(unfilled.length ? ['## Unfilled rows (held to their Baseline row if one backs them; otherwise not measurable until filled from a project source)', ...unfilled.map((x) => `- ${x}`), ''] : []),
    ...(pointers.length ? ['## Old documents pointing at a file onboarding rewrote (check the pointer still holds)', ...pointers.slice(0, 300).map((x) => `- ${x}`), ''] : []),
    '## Pairs', ...pairs.flatMap((p) => [`### ${p.at} → ${p.cited}`, '```text', p.row, '```', '```text', ...p.text, '```', ''])];
  writeAtomic(path.join(root, pairsRel), body.join('\n') + '\n');
  return { checked, failures, noCite, missingPaths, unfilled, pointers, rewritten: [...rewritten], pairs: pairs.length, pairsFile: pairsRel, beforeCopy: hasPristine ? PRISTINE : null, files: [...targets.filter((t) => exists(path.join(root, t))), ...manifests] };
}

