// onboard source: discover: the read-only inventory of a project, and duplicate files. Built into plugin/onboard/onboard.mjs by dev/build.mjs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { syncedRoots, syncedRootOf as syncedRootOfShared, claudeSpawn, shellArgs } from './platform.mjs';
import { BIG, DOC_TEXT, HEAVY, ID_RE, cut, dupOf, exists, git, kb, now, readText, real, refuse, slugOf, walk } from './common.mjs';
import { BACKUP_DIR, docKind, isDesignDoc, isTextDoc, keyOf, parseCounterLine, parseRegistry, registryInfo } from './registries.mjs';
import { gitFacts, gitRefCopies, installedVersions, liveSessions, stackOf, syncedRootOf } from './sessions.mjs';
import { clean } from './stage.mjs';
import { main } from './cli.mjs';

export function discover(projectArg) {
  const root = real(path.resolve(projectArg));
  if (!exists(root) || !fs.statSync(root).isDirectory()) refuse(`project folder does not exist: ${root}`);
  const notChecked = [];
  const w = walk(root, 'discover');
  if (w.truncated) notChecked.push(`stopped listing after ${w.files.length} files; the rest were not inventoried`);
  for (const s of w.skipped) if (/unreadable/.test(s.why)) notChecked.push(`${s.rel}: ${s.why}`);
  const byRel = new Set(w.files.map((f) => f.rel));
  const offloaded = w.files.filter((f) => f.offloaded).map((f) => f.rel);
  notChecked.push(...offloadLines(root, offloaded));
  const off = new Set(offloaded);
  // documentation
  const docs = [];
  // A text document's line count too: the sweep cuts pieces of 400 lines, so estimate counts pieces by lines, not
  // bytes (verify-g3 N11: 100 short-line documents were estimated at 100 pieces and held 500).
  const lineCount = (f) => { if (f.offloaded || f.size > BIG || !DOC_TEXT.has(path.posix.extname(f.rel).toLowerCase())) return undefined; try { const b = fs.readFileSync(path.join(root, f.rel)); let n = 0; for (const c of b) if (c === 10) n++; return n + (b.length && b[b.length - 1] !== 10 ? 1 : 0); } catch { return undefined; } };
  for (const f of w.files) { const k = docKind(f.rel); if (k) { const lines = lineCount(f); docs.push({ path: f.rel, bytes: f.size, ...(lines !== undefined ? { lines } : {}), kind: k, ...(f.offloaded ? { offloaded: true } : {}) }); } }
  // registries
  const registries = [];
  const regFiles = docs.filter((d) => d.kind === 'registry');
  for (const d of regFiles) {
    const info = registryInfo(path.posix.basename(d.path));
    if (off.has(d.path)) continue; // offloaded: listed under NOT CHECKED, never read
    let p; try { p = parseRegistry(readText(path.join(root, d.path))); } catch (e) { notChecked.push(`${d.path}: could not read (${e.code || e.message})`); continue; }
    const prefixes = {};
    for (const r of p.rows) for (const k of r.ids) { const pre = k.split('-')[0]; (prefixes[pre] ??= { rows: 0, max: 0 }).rows++; }
    for (const [k] of p.mentions) { const [pre, n] = k.split('-'); if (prefixes[pre]) prefixes[pre].max = Math.max(prefixes[pre].max, Number(n)); }
    const dups = info.archive || info.conflict ? [] : duplicatesOf(p);
    const counters = p.counters.map((c) => ({ line: c.line + 1, ids: c.ids.map((x) => `${x.prefix}-${x.digits}`), format: c.shape, canonical: c.v2, note: c.note ? cut(c.note, 80) : '' }));
    const v2Matches = {}; for (const ln of p.lines.slice(0, p.hEnd)) for (const m of ln.matchAll(COUNTER_RE)) v2Matches[m[1]] = (v2Matches[m[1]] || 0) + 1;
    const maxAll = {}; for (const [k] of p.mentions) { const [pre, n] = k.split('-'); maxAll[pre] = Math.max(maxAll[pre] || 0, Number(n)); }
    const counterOnly = [];
    const rowKeys = new Set(p.rows.flatMap((r) => r.ids));
    const idOwner = ['TASKS', 'CLIENT', 'CLIENT-REQUESTS', 'OPEN-ASKS', 'APPROVAL-QUEUE'].includes(info.name) && !info.archive;
    if (idOwner) for (const c of p.counters) for (const m of c.note.matchAll(ID_RE)) counterOnly.push(keyOf(m[1], m[2]));
    if (idOwner) for (const ln of p.lines.slice(0, p.hEnd)) { if (parseCounterLine(ln)) continue; for (const m of ln.matchAll(ID_RE)) counterOnly.push(keyOf(m[1], m[2])); }
    for (let i = counterOnly.length - 1; i >= 0; i--) if (rowKeys.has(counterOnly[i])) counterOnly.splice(i, 1);
    registries.push({
      path: d.path, bytes: d.bytes, registry: info.name, archive: info.archive, conflictCopy: info.conflict,
      rows: p.rows.length, prefixes, counters, registryToolSees: v2Matches, counterBehind: [], _max: maxAll, _ctr: p.counters, _rows: rowKeys,
      headerBytes: Buffer.byteLength(p.lines.slice(0, p.hEnd).join('\n')), headerIdsWithoutRow: counterOnly,
      boldIds: p.rows.filter((r) => r.bold).length, struckRows: p.rows.filter((r) => r.struck).length,
      duplicates: dups.map((x) => ({ id: x.id, lines: x.lines })), sections: p.sections.map((s) => s.heading),
    });
  }
  // Counter behind = the counter's number is already used in the file or its archive (the doctor's COUNTER error).
  for (const r of registries) {
    const arch = registries.find((x) => x.archive && path.posix.dirname(x.path) === path.posix.dirname(r.path) && x.registry === r.registry && !x.conflictCopy);
    if (!r.archive && !r.conflictCopy) for (const c of r._ctr) for (const id of c.ids) {
      const mx = Math.max(r._max[id.prefix] || 0, arch?._max[id.prefix] || 0);
      if (mx >= id.num) r.counterBehind.push(`${id.prefix}: counter says next free ${id.prefix}-${id.digits}, but ${id.prefix}-${mx} is already used${arch && (arch._max[id.prefix] || 0) === mx ? ` (in ${arch.path})` : ''}`);
    }
  }
  const regPrefixes = new Set(registries.flatMap((r) => [...Object.keys(r.prefixes), ...r._ctr.flatMap((c) => c.ids.map((x) => x.prefix))]));
  for (const r of registries) {
    const arch = registries.find((x) => x.archive && path.posix.dirname(x.path) === path.posix.dirname(r.path) && x.registry === r.registry && !x.conflictCopy);
    r.headerIdsWithoutRow = [...new Set(r.headerIdsWithoutRow)].filter((k) => regPrefixes.has(k.split('-')[0]) && !(arch?._rows || new Set()).has(k)).slice(0, 40);
  }
  for (const r of registries) { delete r._max; delete r._ctr; delete r._rows; }
  const counterFormats = {};
  for (const r of registries) for (const c of r.counters) (counterFormats[c.format] ??= []).push(`${r.path}:${c.line}`);
  // conflict copies anywhere + in git refs
  const conflictCopies = w.files.filter((f) => { const b = dupOf(path.posix.basename(f.rel)); return b && byRel.has(path.posix.join(path.posix.dirname(f.rel), b)); })
    .map((f) => ({ path: f.rel, copyOf: path.posix.join(path.posix.dirname(f.rel), dupOf(path.posix.basename(f.rel))), bytes: f.size }));
  // git
  const repoDirs = [...new Set(w.gitEntries.map((g) => path.posix.dirname(g.rel)).map((d) => (d === '.' ? '' : d)))].sort();
  const gitInfo = [];
  for (const d of repoDirs) {
    const abs = path.join(root, d);
    const f = gitFacts(abs, d);
    const ge = w.gitEntries.find((g) => path.posix.dirname(g.rel) === (d || '.'));
    if (ge?.dir) { const rc = gitRefCopies(path.join(abs, '.git')); if (rc.length) f.refConflictCopies = rc; }
    gitInfo.push(f); notChecked.push(...f.notChecked); delete f.notChecked;
  }
  if (!repoDirs.includes('')) { const up = git(root, ['rev-parse', '--show-toplevel']); if (up.ok && real(up.out) !== root) gitInfo.unshift({ dir: '.', isRepo: true, insideRepoAbove: up.out }); }
  if (!gitInfo.length) notChecked.push('git: no repository found in the project or its sub-folders');
  // stacks: root and first-level folders
  const stacks = [];
  const s0 = stackOf(root); if (s0) stacks.push({ dir: '.', ...s0 });
  try { for (const e of fs.readdirSync(root, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.') && !HEAVY.has(e.name)) { const s = stackOf(path.join(root, e.name)); if (s) stacks.push({ dir: e.name, ...s }); } } catch { /* unreadable root handled above */ }
  const main = stacks.find((s) => s.dir === '.') || stacks[0] || { dir: '.', stack: 'other', detail: 'none detected', why: 'no package.json / composer.json / WordPress / python markers' };
  // design sources + Figma links
  const design = w.files.filter((f) => !BACKUP_DIR.test(f.rel)).filter((f) => isDesignDoc(f.rel) || /(^|\/)(tailwind\.config\.[cm]?[jt]s|theme\.json|[^/]*tokens?[^/]*\.(json|css|scss|ts|js)|globals\.css|variables\.s?css|_variables\.scss)$/i.test(f.rel) || /(^|\/)(design[ -]?system|brand(ing)?|style-?guide)(\/|$)/i.test(path.posix.dirname(f.rel)))
    .map((f) => ({ path: f.rel, bytes: f.size }));
  const figma = new Map();
  for (const d of docs) {
    if (!isTextDoc(d.path) || d.bytes > 2 * BIG || d.offloaded) continue;
    let t; try { t = readText(path.join(root, d.path)); } catch { continue; }
    for (const m of t.matchAll(/https?:\/\/(?:www\.)?figma\.com\/(?:file|design|proto|board|make|slides)\/[A-Za-z0-9]+[^\s)>\]"'`|]*/g)) { const u = m[0].slice(0, 200); if (!figma.has(u)) figma.set(u, d.path); }
  }
  // code TODO/FIXME (case C seeding needs sources)
  const todos = []; let scanned = 0;
  for (const f of w.files) {
    if (!/\.(m?[jt]sx?|php|py|css|scss|vue|svelte|twig|html|rb|go)$/i.test(f.rel) || f.size > 1024 * 1024 || f.link || f.offloaded) continue;
    if (++scanned > 8000) { notChecked.push('TODO/FIXME scan stopped after 8000 code files'); break; }
    let t; try { t = readText(path.join(root, f.rel)); } catch { continue; }
    t.split('\n').forEach((l, i) => { if (/\b(TODO|FIXME|HACK|XXX)\b[:( ]/.test(l)) todos.push(`${f.rel}:${i + 1}: ${cut(l, 100)}`); });
  }
  // case
  const has = (k) => docs.some((d) => d.kind === k);
  const v2 = exists(path.join(root, '.claude', 'clockwork.json'));
  const doctors = w.files.filter((f) => /(^|\/)\.claude\/hooks\/clockwork-doctor\.mjs$/.test(f.rel)).map((f) => f.rel);
  const withCounters = registries.filter((r) => r.counters.length && !r.conflictCopy).map((r) => r.path);
  const names = new Set(registries.map((r) => r.registry));
  const reasons = []; let kase;
  // Already on Clockwork 2 (D16): onboarding still runs, in sweep mode — documents swept into the registries it has;
  // no install, no condense. Case A's rules (registries exist; sweep only what DOC-MAP does not register) apply.
  if (v2) { kase = 'A'; reasons.push('.claude/clockwork.json exists: Clockwork 2 is already installed — sweep mode (documents into the existing registries; no install, no condense)'); }
  if (doctors.length) reasons.push(`${v2 ? 'Clockwork doctor' : 'Clockwork v1 doctor'}: ${doctors.join(', ')}`);
  if (withCounters.length) reasons.push(`registries with ID counter lines: ${withCounters.slice(0, 6).join(', ')}${withCounters.length > 6 ? ' …' : ''}`);
  if (names.has('ROUTING') && names.has('DOC-MAP')) reasons.push('ROUTING.md + DOC-MAP.md (v1 reference layer)');
  if (!kase && reasons.length) kase = 'A';
  const readme = docs.filter((d) => d.kind === 'readme');
  const boiler = (d) => { try { const t = readText(path.join(root, d.path)); return d.bytes < 300 || /bootstrapped with \[?`?create-next-app|This is a \[Next\.js\]\(https:\/\/nextjs\.org\) project/i.test(t); } catch { return true; } };
  const realReadme = readme.filter((d) => !boiler(d));
  const other = ['instructions', 'personal', 'claude-doc', 'docs', 'notes', 'pm', 'meeting', 'registry'].filter(has);
  if (!kase) {
    if (other.length || realReadme.length || docs.some((d) => d.kind === 'other-doc' && d.bytes > 500)) {
      kase = 'B';
      reasons.push(`documentation found: ${[...other, ...(realReadme.length ? ['readme'] : []), ...(has('other-doc') ? ['other-doc'] : [])].join(', ')}`);
    } else {
      kase = 'C';
      reasons.push(readme.length ? 'only a boilerplate or tiny README' : 'no documentation files');
      const g = gitInfo.find((x) => x.isRepo && x.commits !== undefined);
      reasons.push(g ? `sources for seeding: ${g.commits} commits in ${g.dir}, ${todos.length} TODO/FIXME comments` : `no git history; ${todos.length} TODO/FIXME comments`);
    }
  }
  const synced = syncedRootOf(root);
  const live = liveSessions(root);
  if (!live.checked) notChecked.push(`live sessions: ${live.error}`);
  // A project that changes while onboarding runs forces a rebase (or a redo) before apply.
  const hourAgo = now().getTime() - 3600e3;
  const recent = w.files.filter((f) => f.mtimeMs > hourAgo).sort((a, b) => b.mtimeMs - a.mtimeMs);
  // Registries in more than one folder: registry.mjs reaches only <registryDir>, so the others need a decision.
  const regDirs = {};
  for (const r of registries) if (!r.archive && !r.conflictCopy) (regDirs[path.posix.dirname(r.path)] ??= []).push(path.posix.basename(r.path));
  const registryFolders = Object.entries(regDirs).map(([dir, names]) => ({ dir, files: names.sort() }));
  const rootRepo = gitInfo.find((g) => g.dir === '.' || g.dir === '');
  const subRepos = gitInfo.filter((g) => g.isRepo && g.dir && g.dir !== '.').map((g) => g.dir);
  const warnings = [];
  if (offloaded.length) warnings.push(`${offloaded.length} file(s) are ${offloadedWords()} and were not read; stage will not copy them (listed under NOT CHECKED). If they matter, ${process.platform === 'darwin' ? 'download them first (Finder, or brctl download "<path>")' : 'make them available offline first'}, then run discover again`);
  const ver = installedVersions(root);
  if (v2 && ver.ahead) warnings.push(`this project runs Clockwork ${ver.installedVersion}, newer than this kit (${ver.kitVersion}): do not upgrade or install from this kit, it would roll the project back. Update the plugin first (claude plugin update clockwork-sessions@clockwork) or use a newer kit`);
  if (v2 && ver.behind) warnings.push(`this project runs Clockwork ${ver.installedVersion} and this kit is ${ver.kitVersion}: onboarding sweeps documents but upgrades nothing. Offer the upgrade first: /clockwork-sessions:upgrade (plugin), or node "<kit>/install.mjs" "<project>" (a dry run), then the same with --apply on the user's yes`);
  // Earlier staging copies stay until the user removes them (F-3): name them on every run.
  const oldCopies = clean(null).copies;
  if (oldCopies.length) warnings.push(`${oldCopies.length} earlier staging copy(ies) or discover temp folder(s) (${kb(oldCopies.reduce((n, c) => n + c.bytes, 0))}) in ${stagingHome()}: onboard.mjs clean lists them, clean --yes removes them`);
  if (live.checked && live.sessions.length) warnings.push(`${live.sessions.length} other Claude session(s) are live in the project: files will keep changing while onboarding runs (then: rebase before apply)`);
  if (recent.length) warnings.push(`${recent.length} file(s) changed in the last hour (newest: ${recent.slice(0, 3).map((f) => f.rel).join(', ')})`);
  if (registryFolders.length > 1) warnings.push(`registries sit in ${registryFolders.length} folders (${registryFolders.map((x) => `${x.dir}: ${x.files.join(', ')}`).join(' · ')}); registry.mjs reaches only one — the plan must ask which`);
  if (gitInfo[0]?.linkedWorktree) warnings.push(`this folder is a LINKED git worktree of ${gitInfo[0].mainGitDir}: onboard the main checkout instead (apply refuses here; registry.mjs would not run)`);
  if ((!rootRepo || !rootRepo.isRepo) && subRepos.length) warnings.push(`the project root is not a git repository; code is in ${subRepos.join(', ')}. Worktrees are made from that repo, so a root .worktreeinclude is never read — the plan must ask`);
  return {
    project: root, slug: slugOf(root), case: kase, mode: v2 ? 'sweep' : 'full', caseReasons: reasons,
    clockwork: { v2, v1Doctors: doctors, ...ver },
    stack: { guess: main.stack, detail: main.detail, why: main.why, from: main.dir, all: stacks },
    git: gitInfo,
    docs: docs.sort((a, b) => b.bytes - a.bytes), docsTotalBytes: docs.reduce((n, d) => n + d.bytes, 0),
    registries, counterFormats, conflictCopies,
    backups: { files: docs.filter((d) => d.kind === 'backup').length, bytes: docs.filter((d) => d.kind === 'backup').reduce((n, d) => n + d.bytes, 0), folders: [...new Set(docs.filter((d) => d.kind === 'backup').map((d) => d.path.replace(/^((?:.*\/)?[^/]*backups?)\/.*$/i, '$1')))] },
    design: { files: design, figma: [...figma].map(([url, file]) => ({ url, file })) },
    codeTodos: { count: todos.length, first: todos.slice(0, 30) },
    synced: { synced: !!synced, root: synced },
    liveSessions: live,
    recentChanges: { lastHour: recent.length, newest: recent.slice(0, 10).map((f) => ({ path: f.rel, modified: new Date(f.mtimeMs).toISOString() })) },
    registryFolders, rootNotGit: (!rootRepo || !rootRepo.isRepo) && subRepos.length ? { subRepos } : null,
    warnings, offloaded,
    skippedFolders: w.skipped.filter((s) => !/unreadable/.test(s.why)).slice(0, 60),
    notChecked,
  };
}
// Duplicates by the kit's one row rule (registry.mjs check and the doctor agree): two or more FULL rows whose first
// cell is exactly the same ID (bold or struck allowed). Pointer rows, VOID-duplicate rows, `| T-12a |` and
// `| T-5 · update |` keep an ID taken but are not second rows, so onboarding never marks them.
export function duplicatesOf(p) {
  const by = new Map();
  for (const r of p.rows) {
    if (!r.kitRow || !r.full) continue;
    const { key: k } = r.kitRow;
    (by.get(k) || by.set(k, []).get(k)).push(r);
  }
  return [...by].filter(([, rs]) => rs.length > 1)
    .map(([id, rs]) => ({ id, rows: rs, lines: rs.map((r) => r.line + 1), rule: 'registry.mjs check + doctor' }));
}
export function printDiscover(d) {
  const L = [];
  L.push(`Project: ${d.project}`);
  L.push(d.mode === 'sweep' ? 'Clockwork 2 already installed — SWEEP MODE: documents only, swept into the existing registries' : `Case ${d.case} — ${{ A: 'Clockwork v1', B: 'has other documentation', C: 'no documentation' }[d.case]}`);
  for (const r of d.caseReasons) L.push(`  · ${r}`);
  L.push(`Stack: ${d.stack.guess} (${d.stack.detail}; ${d.stack.why}${d.stack.from !== '.' ? `; in ${d.stack.from}/` : ''})`);
  for (const s of d.stack.all.filter((x) => x.dir !== d.stack.from)) L.push(`  also: ${s.dir}/ → ${s.stack} (${s.detail})`);
  L.push(`Synced folder: ${d.synced.synced ? `YES (${d.synced.root}) — stage it to ~/dev/ before any change` : 'no'}`);
  L.push(`Live sessions: ${d.liveSessions.checked ? (d.liveSessions.sessions.length ? d.liveSessions.sessions.map((s) => `${s.name || s.sessionId} (${s.kind}, ${s.cwd})`).join('; ') : 'none') : `NOT CHECKED (${d.liveSessions.error})`}`);
  for (const x of d.warnings) L.push(`! ${x}`);
  L.push('', 'Git:');
  for (const g of d.git) {
    if (!g.isRepo) { L.push(`  ${g.dir}: not a repository`); continue; }
    if (g.insideRepoAbove) { L.push(`  ${g.dir}: inside a repository above the project (${g.insideRepoAbove})`); continue; }
    L.push(`  ${g.dir}: branch ${g.branch} · ${g.branchCount ?? '?'} branches · ${g.worktrees?.length ?? '?'} worktrees · ${g.dirtyCount ?? '?'} uncommitted · ${g.commits ?? '?'} commits${g.linkedWorktree ? ` · LINKED WORKTREE of ${g.mainGitDir}` : ''}`);
    if (g.remotes?.length) L.push(`    remotes: ${g.remotes.map((r) => `${r.name} ${r.url}`).join(' · ')}`);
    if (g.claudeIgnored !== undefined) L.push(`    .claude/ ignored by git: ${g.claudeIgnored ? 'yes — keep it; see note' : 'no'}`);
    if (g.refConflictCopies) L.push(`    git ref conflict copies: ${g.refConflictCopies.join(', ')}`);
  }
  L.push('', `Documentation (${d.docs.length} files, ${kb(d.docsTotalBytes)}):`);
  const byKind = {}; for (const x of d.docs) (byKind[x.kind] ??= []).push(x);
  for (const [k, xs] of Object.entries(byKind)) L.push(`  ${k} (${xs.length}): ${xs.slice(0, 8).map((x) => `${x.path} ${kb(x.bytes)}`).join(' · ')}${xs.length > 8 ? ` · … ${xs.length - 8} more` : ''}`);
  L.push('', `Registries (${d.registries.length}):`);
  for (const r of d.registries) {
    const pre = Object.entries(r.prefixes).map(([k, v]) => `${k} ${v.rows} rows (max ${k}-${v.max})`).join(', ');
    L.push(`  ${r.path}${r.archive ? ' [archive]' : ''}${r.conflictCopy ? ' [CONFLICT COPY]' : ''}: ${r.rows} rows${pre ? ` — ${pre}` : ''}${r.boldIds ? ` · ${r.boldIds} bold IDs` : ''}${r.struckRows ? ` · ${r.struckRows} struck` : ''} · header ${r.headerBytes} B`);
    for (const c of r.counters) L.push(`    counter line ${c.line}: ${c.ids.join(' + ')} — format "${c.format}"${c.canonical ? ' (already Clockwork 2)' : ''}`);
    for (const b of r.counterBehind) L.push(`    ! ${b}`);
    for (const x of r.duplicates) L.push(`    ! duplicate ${x.id} on lines ${x.lines.join(', ')}`);
    if (r.headerIdsWithoutRow.length) L.push(`    header mentions IDs with no row here: ${r.headerIdsWithoutRow.slice(0, 12).join(', ')}${r.headerIdsWithoutRow.length > 12 ? ' …' : ''}`);
  }
  if (d.backups.files) L.push(`  (+ ${d.backups.files} files, ${kb(d.backups.bytes)} of registry backups in ${d.backups.folders.join(', ')} — kept as they are, not treated as live registries)`);
  if (Object.keys(d.counterFormats).length) { L.push('', 'Counter-line formats in use:'); for (const [f, at] of Object.entries(d.counterFormats)) L.push(`  "${f}" — ${at.join(', ')}`); }
  if (d.conflictCopies.length) {
    const docC = d.conflictCopies.filter((c) => isTextDoc(c.path)), rest = d.conflictCopies.filter((c) => !isTextDoc(c.path));
    L.push('', `iCloud conflict copies (${d.conflictCopies.length}; documents are moved aside by migrate, other files are only listed):`);
    for (const c of docC) L.push(`  ${c.path} (copy of ${c.copyOf}, ${kb(c.bytes)})`);
    const byDir = {}; for (const c of rest) (byDir[path.posix.dirname(c.path).split('/').slice(0, 2).join('/')] ??= []).push(c);
    for (const [dir, cs] of Object.entries(byDir)) L.push(`  ${cs.length} other file(s) under ${dir}/ (e.g. ${cs[0].path})`);
  }
  L.push('', `Design sources: ${d.design.files.length} files${d.design.files.length ? `: ${d.design.files.slice(0, 10).map((x) => x.path).join(' · ')}${d.design.files.length > 10 ? ' …' : ''}` : ''}`);
  if (d.design.figma.length) L.push(`  Figma links: ${d.design.figma.length} (first: ${d.design.figma[0].url} in ${d.design.figma[0].file})`);
  L.push(`Code TODO/FIXME comments: ${d.codeTodos.count}`);
  if (d.notChecked.length) { L.push('', `NOT CHECKED (${d.notChecked.length}):`); for (const n of d.notChecked.slice(0, 30)) L.push(`  – ${n}`); }
  return L.join('\n');
}

// ── stage ────────────────────────────────────────────────────────────────────
// Where staging copies go: $CLOCKWORK_ONBOARD_HOME, else ~/dev/.clockwork-onboard (`onboard.mjs clean` lists and removes them).
export const stagingHome = () => process.env.CLOCKWORK_ONBOARD_HOME || path.join(os.homedir(), 'dev', '.clockwork-onboard');
