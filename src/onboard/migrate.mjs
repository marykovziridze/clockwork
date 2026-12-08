// onboard source: migrate: the mechanical fixes to registries in a staging copy. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncedRoots, syncedRootOf as syncedRootOfShared, claudeSpawn, shellArgs } from './platform.mjs';
import { DEFAULT_PREFIXES, ID_RE, MANIFEST, OWNER_SECTIONS, PLAN, VOID_DUP, WORKDIR, WTI_LINES, cut, dupOf, exists, git, isoDate, readText, real, refuse, sha, stamp, walk, writeAtomic } from './common.mjs';
import { cellsOf, fileClass, isTextDoc, normLine, parseRegistry, registryInfo } from './registries.mjs';
import { duplicatesOf } from './discover.mjs';
import { CD_TABLE, COLLISION, MINT_SECTION, canonCounter, headingCore, loadConfig, statusKey, titleKey } from './compare.mjs';
import { out } from './cli.mjs';

// One live registry file → its migrated text. Pure (no fs): migrate and rebase both use it.
// ctx: { idPrefixes, allMax, archiveRows (Map key → archive line, same folder) }; results are pushed into sink.
export function transformRegistry(rel, text, ctx, sink = { changes: [], questions: [], originals: [], addPrefixes: {}, sectionDefaults: [], collisions: [] }) {
  const info = registryInfo(path.posix.basename(rel));
  const p = parseRegistry(text);
  const out = p.lines.map((l) => [l]); // each original line → replacement lines
  const note = (i, kind, why) => { const after = out[i]; sink.changes.push({ file: rel, line: i + 1, kind, why, before: p.lines[i], after: [...after] }); const bn = normLine(p.lines[i]); if (bn && !after.some((x) => normLine(x) === bn)) sink.originals.push({ file: rel, line: i + 1, kind, text: p.lines[i] }); };
  const owner = !info.archive && OWNER_SECTIONS[info.name];
  const { idPrefixes, allMax } = ctx;
  const mapped = Object.entries(idPrefixes).filter(([, v]) => path.posix.basename(v) === `${info.name}.md`).map(([k]) => k);
  const hasSection = (name) => p.sections.some((s) => s.heading === `## ${name}` || headingCore(s.heading) === name.toLowerCase());
  if (!info.archive) {
    // counters
    const seen = {};
    for (const c of p.counters) {
      for (const id of c.ids) (seen[id.prefix] ??= []).push({ line: c.line + 1, num: id.num });
      if (c.v2) continue;
      out[c.line] = [...c.ids.map(canonCounter), ...(c.note ? [`> ${c.note}`] : [])];
      note(c.line, 'counter', `legacy counter "${c.shape}" → Clockwork 2 format${c.ids.length > 1 ? ' (one line per prefix)' : ''}${c.note ? '; the rest of the line kept as a note below it' : ''}`);
    }
    for (const [pre, at] of Object.entries(seen)) if (new Set(at.map((x) => x.num)).size > 1)
      sink.questions.push(`${rel}: ${at.length} counter lines for ${pre} disagree (${at.map((x) => `line ${x.line}: ${pre}-${x.num}`).join(', ')}). Which is right? Default: the highest, so no ID is reused.`);
    else if (at.length > 1) sink.questions.push(`${rel}: ${at.length} counter lines for ${pre} (lines ${at.map((x) => x.line).join(', ')}); registry.mjs needs exactly one. Default: keep the first, archive the rest verbatim.`);
    // A missing counter for a prefix this file owns: added when the file already has its rows, or has the
    // section registry.mjs mints it into (a v1 CLIENT.md with "Confirmed Decisions" but no CD rows yet).
    if (owner) {
      const rowPre = new Set(p.rows.flatMap((r) => r.ids.map((k) => k.split('-')[0])));
      const missing = mapped.filter((pre) => !seen[pre] && (rowPre.has(pre) || (MINT_SECTION[pre] && OWNER_SECTIONS[info.name].includes(MINT_SECTION[pre]) && hasSection(MINT_SECTION[pre]))));
      if (missing.length) {
        const lastCtr = p.counters.length ? Math.max(...p.counters.map((c) => c.line)) : -1;
        const lu = p.lines.slice(0, p.hEnd).findIndex((l) => /Last updated/i.test(l));
        let at = lastCtr >= 0 ? lastCtr : lu >= 0 ? lu : p.hEnd - 1;
        while (at > 0 && !p.lines[at].trim()) at--; // after the last header text, not after trailing blank lines
        const add = missing.map((pre) => canonCounter({ prefix: pre, digits: String((allMax[pre] || 0) + 1) }));
        if (at < 0) out[0] = [...add, '', ...out[0]]; else out[at] = [...out[at], ...add];
        sink.changes.push({ file: rel, line: Math.max(at, 0) + 1, kind: 'counter-added', why: `no counter for ${missing.join(', ')} (${missing.map((pre) => (rowPre.has(pre) ? `${pre} rows exist` : `the "## ${MINT_SECTION[pre]}" section registry.mjs mints ${pre} into exists`)).join('; ')}); next free = highest number mentioned anywhere in the registries (counters included) + 1, so nothing is reused`, before: '', after: add });
      }
      for (const pre of Object.keys(seen)) if (!Object.keys(idPrefixes).includes(pre)) sink.addPrefixes[pre] = `${info.name}.md`;
      for (const pre of rowPre) if (!Object.keys(idPrefixes).includes(pre) && !seen[pre] && p.rows.filter((r) => r.ids[0].startsWith(`${pre}-`)).length >= 3)
        sink.questions.push(`${rel}: ${pre}- rows have no counter and ${pre} is not in clockwork.json idPrefixes. Register ${pre} → ${info.name}.md with next free ${pre}-${(allMax[pre] || 0) + 1}? Default: yes.`);
    }
  }
  // bold IDs → plain (archives and mirrors too)
  for (const r of p.rows) {
    if (!r.bold) continue;
    const { t, cells } = cellsOf(out[r.line][0]);
    const c = cells[0];
    const plain = c.text.replace(/\*\*\s*([A-Z]+-\d+)\s*\*\*/, '$1');
    out[r.line] = [t.slice(0, c.s) + plain + t.slice(c.e), ...out[r.line].slice(1)];
    note(r.line, 'bold-id', 'bold row ID → plain (registry.mjs writes plain IDs)');
  }
  // sections
  if (owner) {
    for (const name of owner) {
      if (p.sections.some((s) => s.heading === `## ${name}`)) continue;
      const cands = p.sections.filter((s) => headingCore(s.heading) === name.toLowerCase());
      if (cands.length === 1) {
        const s = cands[0], textH = s.heading.replace(/^##\s+/, '');
        const onlyDecor = textH.replace(/^[^\p{L}]+/u, '').trim().toLowerCase() === name.toLowerCase();
        out[s.line] = [`## ${name}`, ...(onlyDecor ? [] : [`### ${textH}`]), ...out[s.line].slice(1)];
        note(s.line, 'section', `section renamed to the Clockwork 2 name "## ${name}"${onlyDecor ? '' : '; the old heading kept as a sub-heading'}`);
      } else {
        // Rows for this section still need a home: default = the first heading that starts with the same word.
        const near = cands.length ? cands : p.sections.filter((s) => headingCore(s.heading).startsWith(name.toLowerCase().split(' ')[0]));
        const use = near[0]?.heading || null;
        sink.sectionDefaults.push({ file: rel, want: `## ${name}`, use });
        sink.questions.push(`${rel}: ${cands.length ? `${cands.length} sections could be "## ${name}" (${cands.map((s) => `line ${s.line + 1} "${s.heading}"`).join(', ')})` : `no section maps to "## ${name}" (sections: ${p.sections.map((s) => s.heading.replace(/^##\s+/, '')).slice(0, 8).join(' / ') || 'none'})`}. Default: ${use ? `rows meant for "## ${name}" go to --section "${use}"` : `rows meant for "## ${name}" are NOT written; they wait for your answer`} until you pick.`);
      }
    }
    // A v1 "Confirmed Decisions" table without an ID column cannot take CD-n rows: a kit-shaped table is added
    // below it (last table in the section = where registry.mjs mints); the old table stays verbatim.
    if (mapped.includes('CD')) {
      const sec = p.sections.find((s) => s.heading === '## Confirmed Decisions' || headingCore(s.heading) === 'confirmed decisions');
      if (sec) {
        const end = (p.sections.find((s) => s.line > sec.line) || { line: p.lines.length }).line;
        const body = p.lines.slice(sec.line + 1, end);
        const heads = body.filter((l, i) => l.startsWith('|') && !(body[i - 1] || '').startsWith('|'));
        const idTable = heads.some((h) => /^(id|#|no\.?|ref)$/i.test((cellsOf(h).cells[0]?.text || '').replace(/[*_`]/g, '').trim()));
        const cdRows = p.rows.some((r) => r.line > sec.line && r.line < end);
        if (heads.length && !idTable && !cdRows) {
          let at = end - 1; while (at > sec.line && !p.lines[at].trim()) at--;
          out[at] = [...out[at], '', 'Decisions with IDs (Clockwork 2; minted with registry.mjs). The table above is kept as it was.', '', ...CD_TABLE];
          sink.changes.push({ file: rel, line: at + 1, kind: 'table-added', why: 'the Confirmed Decisions table has no ID column, so CD-n rows cannot go into it; a kit-shaped table added below it (the old table untouched)', before: '', after: CD_TABLE });
          sink.questions.push(`${rel}: "Confirmed Decisions" had no ID column; new CD rows now go into a new table under the old one. Default: keep both tables (old rows are not renumbered).`);
        }
      }
    }
  }
  // duplicates in a live registry: never renumbered, never hidden
  if (!info.archive) {
    for (const d of duplicatesOf(p)) {
      const full = d.rows.filter((r) => !r.stub);
      const firstRow = full.find((r) => !r.struck) || full[0] || d.rows[0];
      const rawId = firstRow.first.replace(/[*~\s]/g, '').replace(/[^A-Z0-9-].*$/, '');
      const keptAt = out.slice(0, firstRow.line).reduce((k, x) => k + x.length, 0) + 1; // its line number after this migrate
      const at = `${path.posix.basename(rel)}:${keptAt}`;
      const said = [];
      for (const r of d.rows.filter((x) => x !== firstRow)) {
        const cur = out[r.line][0];
        if (cur.includes(VOID_DUP) || cur.includes(COLLISION)) continue;
        const { t, cells } = cellsOf(cur);
        if (titleKey(r) && titleKey(r) === titleKey(firstRow) && statusKey(r) === statusKey(firstRow)) {
          // Same item written twice (same title AND status): the copy is voided, its old status kept after the marker.
          // A same-title row with another status may be a reopened item: that is a collision, never voided.
          const c = cells[cells.length - 1], lead = c.text.match(/^\s*/)[0];
          const newCell = `${lead || ' '}${VOID_DUP} ${rawId}, see ${at} · ${c.text.trim()}${c.e < t.length ? ' ' : ''}`;
          out[r.line] = [t.slice(0, c.s) + newCell + t.slice(c.e), ...out[r.line].slice(1)];
          note(r.line, 'duplicate', `${rawId} is written twice with the same title; this copy is marked VOID (line ${keptAt} kept), not renumbered`);
          said.push(`line ${r.line + 1} has the same title and is marked "${VOID_DUP}"`);
        } else {
          // Two DIFFERENT items share an ID: both stay open with their status; the later one needs a new ID.
          const c = cells[1] || cells[cells.length - 1];
          const newCell = `${c.text.replace(/\s+$/, '')} ${COLLISION} with ${at}: needs a new ID (plan question) `;
          out[r.line] = [t.slice(0, c.s) + newCell + t.slice(c.e), ...out[r.line].slice(1)];
          note(r.line, 'collision', `${rawId} is also a different item at line ${keptAt}; marked ${COLLISION}, status kept, not voided or renumbered`);
          sink.collisions.push({ file: rel, id: rawId, keptLine: firstRow.line + 1, line: r.line + 1, title: cut(r.cells[1] || '', 80) });
          said.push(`line ${r.line + 1} is ${titleKey(r) && titleKey(r) === titleKey(firstRow) ? `the same title with another status ("${cut(r.status, 30)}", maybe reopened)` : `a different item ("${cut(r.cells[1] || '', 50)}")`} and is marked "${COLLISION}", status kept`);
        }
      }
      if (said.length) sink.questions.push(`${rel}: ${rawId} has ${d.rows.length} rows (lines ${d.lines.join(', ')}; counted by ${d.rule}). Kept line ${firstRow.line + 1}; ${said.join('; ')}. Default: nothing is renumbered or dropped; a different item keeps its status until you say "give it a new ID" (then: registry.mjs mint + a pointer in the old row); a pointer row stays until you remove it by hand.`);
    }
    // A full row in the live file AND in its archive (the doctor warns): listed, never changed.
    for (const r of p.rows) if (!r.stub && r.ids.length === 1 && ctx.archiveRows?.has(r.ids[0]))
      sink.questions.push(`${rel}: ${r.ids[0]} has a full row here (line ${r.line + 1}) and in the archive (${ctx.archiveRows.get(r.ids[0])}). Default: both left as they are; if it is one item, the live row should become a stub "→ archived".`);
  }
  return { text: out.flat().join('\n'), sink };
}
// The folder's archive rows, for the live-vs-archive check.
function archiveRowsFor(root, rel) {
  const info = registryInfo(path.posix.basename(rel));
  const a = path.posix.join(path.posix.dirname(rel), `${info.name}-ARCHIVE.md`);
  const m = new Map();
  if (!exists(path.join(root, a))) return m;
  for (const r of parseRegistry(readText(path.join(root, a))).rows) if (!r.stub && r.ids.length === 1 && !m.has(r.ids[0])) m.set(r.ids[0], `${a}:${r.line + 1}`);
  return m;
}
// .claude/ ignored by git on purpose (Casa Lumen): worktrees then get the Clockwork files only via .worktreeinclude.
function claudeIgnored(root) {
  if (exists(path.join(root, '.git'))) { const r = git(root, ['check-ignore', '-q', '--no-index', '.claude/clockwork-probe']); if (r.code === 0) return true; if (r.code === 1) return false; }
  try { return readText(path.join(root, '.gitignore')).split('\n').some((l) => /^\/?\.claude(\/(\*\*?)?)?\s*$/.test(l.trim())); } catch { return false; }
}
export function migrate(stagingArg, { dryRun = false, reportsDir = null } = {}) {
  const root = real(path.resolve(stagingArg));
  if (!exists(path.join(root, MANIFEST))) refuse(`${root} has no ${MANIFEST}: migrate only runs on a staging copy made by "onboard.mjs stage"`);
  const man = JSON.parse(readText(path.join(root, MANIFEST)));
  if (man.project && real(man.project) === root) refuse('this folder is the real project, not a staging copy');
  const date = isoDate(), ts = stamp();
  const sink = { changes: [], questions: [], originals: [], addPrefixes: {}, sectionDefaults: [], collisions: [] };
  const { changes, questions, originals } = sink;
  const moves = [], written = new Set();
  const w = walk(root, 'census');
  const { path: cfgPath, cfg } = loadConfig(root);
  const idPrefixes = cfg?.idPrefixes && typeof cfg.idPrefixes === 'object' ? cfg.idPrefixes : DEFAULT_PREFIXES;
  const regDirCfg = cfg?.registryDir || null;
  const live = (f) => fileClass(f.rel) === 'live';

  // 1. iCloud conflict copies of documents → .claude/.clockwork-backups/conflict-copies/ (never merged).
  const relSet = new Set(w.files.map((f) => f.rel));
  const copies = w.files.filter((f) => live(f) && isTextDoc(f.rel) && dupOf(path.posix.basename(f.rel)) && relSet.has(path.posix.join(path.posix.dirname(f.rel), dupOf(path.posix.basename(f.rel)))));
  for (const f of copies) {
    const to = `.claude/.clockwork-backups/conflict-copies/${f.rel}`;
    const baseRel = path.posix.join(path.posix.dirname(f.rel), dupOf(path.posix.basename(f.rel)));
    const bst = fs.statSync(path.join(root, baseRel));
    moves.push({ from: f.rel, to, copyOf: baseRel, bytes: f.size, sha256: sha(fs.readFileSync(path.join(root, f.rel))), copyModified: new Date(f.mtimeMs).toISOString(), baseModified: new Date(bst.mtimeMs).toISOString() });
  }
  const moving = new Set(moves.map((m) => m.from));

  // 2. registries: counters, bold IDs, sections, duplicates.
  const regs = w.files.filter((f) => live(f) && !moving.has(f.rel) && registryInfo(path.posix.basename(f.rel)) && !registryInfo(path.posix.basename(f.rel)).conflict);
  const allMax = {}; // prefix → highest number mentioned in any registry (live, archive, copy) — the floor for a new counter
  for (const f of w.files.filter((x) => registryInfo(path.posix.basename(x.rel)))) {
    for (const m of readText(path.join(root, f.rel)).matchAll(ID_RE)) allMax[m[1]] = Math.max(allMax[m[1]] || 0, Number(m[2]));
  }
  const newText = new Map();
  for (const f of regs) {
    const text = readText(path.join(root, f.rel));
    const { text: next } = transformRegistry(f.rel, text, { idPrefixes, allMax, archiveRows: registryInfo(path.posix.basename(f.rel)).archive ? null : archiveRowsFor(root, f.rel) }, sink);
    if (next !== text) newText.set(f.rel, next);
  }
  const addPrefixes = sink.addPrefixes;
  if (Object.keys(addPrefixes).length) {
    if (cfg) changes.push({ file: path.relative(root, cfgPath), line: 0, kind: 'id-prefixes', why: `prefixes with a counter but not in idPrefixes: ${Object.entries(addPrefixes).map(([k, v]) => `${k} → ${v}`).join(', ')}`, before: '', after: [] });
    else questions.push(`No .claude/clockwork.json yet: after install, add to idPrefixes: ${JSON.stringify(addPrefixes)}.`);
  }
  // 3. worktrees: .claude/ gitignored on purpose → the Clockwork files reach a worktree only through .worktreeinclude.
  let wti = null;
  const rootRepo = exists(path.join(root, '.git'));
  if (claudeIgnored(root)) {
    const cur = exists(path.join(root, '.worktreeinclude')) ? readText(path.join(root, '.worktreeinclude')) : '';
    const have = new Set(cur.split('\n').map((l) => l.trim()));
    const miss = WTI_LINES.filter((l) => !have.has(l));
    if (miss.length) {
      const add = ['# Clockwork: .claude/ is gitignored here on purpose, so worktrees get these copied (registries stay in the main copy).', ...miss];
      wti = cur + (cur && !cur.endsWith('\n') ? '\n' : '') + add.join('\n') + '\n';
      changes.push({ file: '.worktreeinclude', line: cur ? cur.split('\n').length : 1, kind: 'worktreeinclude', why: '.claude/ is gitignored (kept, CONTRACT-ONBOARD §1.5): without these lines a worktree has no Clockwork hooks, rules, tools or settings', before: '', after: add });
    }
    if (!rootRepo) questions.push('.claude/ is listed in .gitignore but the project root has no .git in staging (not a repository, or .git was too big to stage): check that worktrees are made from this folder. Default: .worktreeinclude lines added anyway.');
  } else if (!rootRepo) {
    const repos = [...new Set(fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && exists(path.join(root, e.name, '.git'))).map((e) => e.name))];
    if (repos.length) questions.push(`The project root is not a git repository; the code repo is ${repos.join(', ')}. Worktrees are made from that repo, so the root .worktreeinclude and .gitignore are never read by git. Default: nothing changed; worktrees of ${repos[0]} find Clockwork by walking up to the root.`);
  }
  // where the verbatim originals go
  let regDir = reportsDir ? null : regDirCfg;
  if (!reportsDir && !regDir) {
    const tasks = regs.filter((f) => registryInfo(path.posix.basename(f.rel)).name === 'TASKS' && !registryInfo(path.posix.basename(f.rel)).archive);
    regDir = tasks.length === 1 ? path.posix.dirname(tasks[0].rel) : '.claude';
  }
  const repDir = reportsDir || path.posix.join(regDir, 'reports', `onboarding-${date}`);
  const origRel = path.posix.join(repDir, 'migrate-originals.md');
  const result = { dryRun, changes, moves, questions, sectionDefaults: sink.sectionDefaults, collisions: sink.collisions, originals: originals.length ? origRel : null, written: [] };
  if (dryRun) return result;
  // write: originals first (so nothing is ever only in memory), then files, then moves.
  if (originals.length) {
    const abs = path.join(root, origRel);
    const head = exists(abs) ? readText(abs).replace(/\n*$/, '\n') : `# Migrate originals — ${date}\nEvery line \`onboard.mjs migrate\` rewrote, verbatim, so nothing is lost. The live files hold the new form.\n`;
    const body = originals.map((o) => `\n## ${o.file}:${o.line} (${o.kind}) — ${ts}\n\`\`\`text\n${o.text}\n\`\`\`\n`).join('');
    writeAtomic(abs, head + body); written.add(origRel);
  }
  for (const [rel, t] of newText) { const abs = path.join(root, rel); writeAtomic(abs, t, fs.statSync(abs).mode & 0o777); written.add(rel); }
  if (cfg && Object.keys(addPrefixes).length) { cfg.idPrefixes = { ...idPrefixes, ...addPrefixes }; writeAtomic(cfgPath, JSON.stringify(cfg, null, 2) + '\n'); written.add(path.relative(root, cfgPath)); }
  if (wti !== null) { writeAtomic(path.join(root, '.worktreeinclude'), wti); written.add('.worktreeinclude'); }
  if (moves.length) {
    const noteRel = '.claude/.clockwork-backups/conflict-copies/NOTE.md';
    const noteAbs = path.join(root, noteRel);
    let nt = exists(noteAbs) ? readText(noteAbs).replace(/\n*$/, '\n') : '# iCloud conflict copies\nMoved here by `onboard.mjs migrate`, never merged. Compare each with the file it copies and merge by hand if it holds anything the original lacks. To undo, move it back.\n\n| Copy (original path) | Copy of | Bytes | SHA-256 | Copy modified | Original modified |\n|---|---|---|---|---|---|\n';
    for (const m of moves) {
      const dst = path.join(root, m.to);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      if (exists(dst)) refuse(`${m.to} already exists; not overwriting a kept copy`);
      fs.renameSync(path.join(root, m.from), dst);
      if (sha(fs.readFileSync(dst)) !== m.sha256) throw new Error(`${m.to} does not match the copy it was moved from`);
      nt += `| \`${m.from}\` | \`${m.copyOf}\` | ${m.bytes} | ${m.sha256.slice(0, 16)}… | ${m.copyModified} | ${m.baseModified} |\n`;
      written.add(m.to);
    }
    writeAtomic(noteAbs, nt); written.add(noteRel);
  }
  result.written = [...written];
  const log = path.join(root, WORKDIR, `migrate-${ts}.json`);
  writeAtomic(log, JSON.stringify(result, null, 1) + '\n');
  // A stable name for the workflow: which heading takes rows meant for a Clockwork section, and the collisions.
  writeAtomic(path.join(root, WORKDIR, 'migrate-latest.json'), JSON.stringify(result, null, 1) + '\n');
  result.log = path.relative(root, log);
  return result;
}

// ── apply ────────────────────────────────────────────────────────────────────
export function approved(planText) {
  if (!planText) return false;
  // Frontmatter decides when it has an approved: key (so an example line in the body can never approve a plan).
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(planText);
  const key = fm && /^approved:\s*(\S+)\s*$/m.exec(fm[1]);
  if (key) return key[1] === 'true';
  return /^\s*\**approved:?\**\s*:?\s*true\s*$/im.test(planText);
}
export const applySkip = (rel) => rel === MANIFEST || rel === PLAN || rel.split('/')[0] === WORKDIR;
export const q = (s) => `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`;
// Undo: one node command for any shell, then the same steps by hand for a POSIX shell (macOS, Linux), written before
// the first write so a crash cannot lose them.
export const OB_SELF = fileURLToPath(import.meta.url);
export function restoreText(proj, bdirRel, writes) {
  const L = ['# Undo this apply (any shell: bash, zsh, PowerShell, cmd):', `node ${q(OB_SELF)} restore ${q(proj)} ${q(path.join(proj, bdirRel))}`, '',
    '# Or by hand in a POSIX shell (macOS, Linux):', `cd ${q(proj)}`];
  for (const x of writes) L.push(x.isNew ? `rm -f ${q(x.rel)}   # apply created it` : `cp -p ${q(path.posix.join(bdirRel, x.rel))} ${q(x.rel)}`);
  L.push(`shasum -a 256 -c ${q(path.posix.join(bdirRel, 'SHA256SUMS'))}   # every restored file must say OK`);
  return L.join('\n') + '\n';
}
